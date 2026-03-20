/**
 * email-monitor.js
 * Surveille une boîte mail IMAP pour détecter les alertes LinkedIn
 * et extraire les offres d'emploi directement depuis le corps de l'email
 * (sans avoir besoin de cliquer sur les liens)
 */

const Imap = require('imap');
const { simpleParser } = require('mailparser');
const cheerio = require('cheerio');
const { fetchJobDescription } = require('./link-fetcher');

// Longueur minimale du texte envoyé à l'IA pour qu'un scoring soit fiable
const MIN_TEXT_LENGTH = 150;

/**
 * Extrait les offres d'emploi depuis le HTML d'un email LinkedIn Alert
 *
 * Exemple de ligne dans l'email :
 * "General Manager – AfricaWork · Abidjan · On-site"
 *
 * @param {string} htmlBody - Corps HTML de l'email
 * @returns {Array} Liste d'offres extraites
 */
function extractJobsFromLinkedInEmail(htmlBody) {
  const $ = cheerio.load(htmlBody);
  const jobs = [];

  // LinkedIn Alert emails : chaque offre est un lien <a> avec le titre,
  // suivi d'un texte "Entreprise · Lieu · Mode de travail"
  $('a').each((i, el) => {
    const link = $(el);
    const href = link.attr('href') || '';
    const text = link.text().trim();

    // On filtre les liens qui ressemblent à des offres LinkedIn
    if (!href.includes('linkedin.com') && !href.includes('lnkd.in')) return;
    if (!text || text.length < 5) return;

    // Chercher le texte suivant le lien (entreprise · lieu · mode)
    const parentText = link.parent().text().trim();
    const afterLink = parentText.replace(text, '').trim();

    // Parser "AfricaWork · Abidjan · On-site"
    const parts = afterLink.split('·').map(p => p.trim()).filter(Boolean);

    const job = {
      title: text,
      company: parts[0] || null,
      location: parts[1] || null,
      workMode: parts[2] || null,
      sourceUrl: href,
      source: 'linkedin-email',
      rawText: `${text} - ${afterLink}`,
    };

    // Ne garder que si on a au moins le titre et l'entreprise
    if (job.title && job.company) {
      jobs.push(job);
    }
  });

  // Dédoublonnage par titre+entreprise
  const seen = new Set();
  return jobs.filter(j => {
    const key = `${j.title}|${j.company}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Connexion IMAP et surveillance de la boîte mail
 *
 * Configuration dans .env :
 *   EMAIL_HOST=imap.gmail.com
 *   EMAIL_PORT=993
 *   EMAIL_USER=tonmail@gmail.com
 *   EMAIL_PASSWORD=motdepasse_application
 *   EMAIL_FOLDER=INBOX
 */
class EmailMonitor {
  constructor(config, onJobFound) {
    this.config = {
      host: config.host || process.env.EMAIL_HOST || 'imap.gmail.com',
      port: parseInt(config.port || process.env.EMAIL_PORT || '993'),
      user: config.user || process.env.EMAIL_USER,
      password: config.password || process.env.EMAIL_PASSWORD,
      folder: config.folder || process.env.EMAIL_FOLDER || 'INBOX',
      tls: true,
      tlsOptions: { rejectUnauthorized: false },
    };
    this.onJobFound = onJobFound; // callback(jobs, emailMeta)
    this.imap = null;
    this.running = false;
  }

  start() {
    console.log('[EmailMonitor] Démarrage surveillance email...');
    this.running = true;
    this._connect();
  }

  stop() {
    this.running = false;
    if (this.imap) {
      try { this.imap.end(); } catch (e) {}
    }
    console.log('[EmailMonitor] Arrêté.');
  }

  _connect() {
    this.imap = new Imap({
      user: this.config.user,
      password: this.config.password,
      host: this.config.host,
      port: this.config.port,
      tls: this.config.tls,
      tlsOptions: this.config.tlsOptions,
    });

    this.imap.once('ready', () => this._onReady());
    this.imap.once('error', (err) => {
      console.error('[EmailMonitor] Erreur IMAP:', err.message);
      if (this.running) {
        console.log('[EmailMonitor] Reconnexion dans 60s...');
        setTimeout(() => this._connect(), 60000);
      }
    });
    this.imap.once('end', () => {
      console.log('[EmailMonitor] Connexion IMAP fermée.');
      if (this.running) {
        console.log('[EmailMonitor] Reconnexion dans 30s...');
        setTimeout(() => this._connect(), 30000);
      }
    });

    this.imap.connect();
  }

  _onReady() {
    console.log('[EmailMonitor] Connecté au serveur IMAP.');
    this.imap.openBox(this.config.folder, false, (err, box) => {
      if (err) {
        console.error('[EmailMonitor] Impossible d\'ouvrir la boîte:', err.message);
        return;
      }
      console.log(`[EmailMonitor] Boîte "${this.config.folder}" ouverte. ${box.messages.unseen} non lus.`);

      // Traiter les emails non lus existants
      this._fetchUnread();

      // Écouter les nouveaux emails en temps réel
      this.imap.on('mail', () => {
        console.log('[EmailMonitor] Nouvel email détecté.');
        this._fetchUnread();
      });
    });
  }

  _fetchUnread() {
    // Rechercher les emails non lus venant de LinkedIn
    this.imap.search(['UNSEEN', ['FROM', 'linkedin']], (err, uids) => {
      if (err || !uids || uids.length === 0) return;

      console.log(`[EmailMonitor] ${uids.length} email(s) LinkedIn non lu(s).`);
      const fetch = this.imap.fetch(uids, { bodies: '', markSeen: true });

      fetch.on('message', (msg) => {
        let buffer = '';
        msg.on('body', (stream) => {
          stream.on('data', (chunk) => { buffer += chunk.toString('utf8'); });
          stream.once('end', async () => {
            try {
              const parsed = await simpleParser(buffer);
              await this._processEmail(parsed);
            } catch (e) {
              console.error('[EmailMonitor] Erreur parsing email:', e.message);
            }
          });
        });
      });

      fetch.once('error', (err) => {
        console.error('[EmailMonitor] Erreur fetch:', err.message);
      });
    });
  }

  async _processEmail(parsed) {
    const subject = parsed.subject || '';
    const from = parsed.from?.text || '';

    console.log(`[EmailMonitor] Email reçu: "${subject}" de ${from}`);

    // Traiter uniquement les alertes emploi LinkedIn
    if (!from.toLowerCase().includes('linkedin') &&
        !subject.toLowerCase().includes('job alert') &&
        !subject.toLowerCase().includes('alerte emploi')) {
      console.log('[EmailMonitor] Email ignoré (pas une alerte emploi LinkedIn).');
      return;
    }

    const html = parsed.html || parsed.textAsHtml || '';
    if (!html) {
      console.log('[EmailMonitor] Email sans contenu HTML, ignoré.');
      return;
    }

    const jobs = extractJobsFromLinkedInEmail(html);

    if (jobs.length === 0) {
      console.log('[EmailMonitor] Aucune offre extraite de cet email.');
      return;
    }

    console.log(`[EmailMonitor] ${jobs.length} offre(s) détectée(s), enrichissement en cours...`);

    // Enrichir chaque offre en tentant de récupérer la description complète
    const enrichedJobs = [];
    for (const job of jobs) {
      const enriched = await _enrichJob(job);
      if (enriched) {
        enrichedJobs.push(enriched);
      }
    }

    if (enrichedJobs.length === 0) {
      console.log('[EmailMonitor] Toutes les offres ont été ignorées (données insuffisantes pour un scoring fiable).');
      return;
    }

    console.log(`[EmailMonitor] ${enrichedJobs.length} offre(s) prête(s) à scorer.`);

    // Appeler le callback pour chaque offre suffisamment enrichie
    if (this.onJobFound) {
      await this.onJobFound(enrichedJobs, { subject, from, date: parsed.date });
    }
  }
}

/**
 * Tente d'enrichir une offre avec la description complète via son URL.
 * Retourne null si les données sont insuffisantes pour un scoring fiable.
 *
 * @param {object} job - Offre extraite de l'email
 * @returns {object|null} Offre enrichie ou null si ignorée
 */
async function _enrichJob(job) {
  const baseInfo = `${job.title} - ${job.company} - ${job.location} - ${job.workMode}`;
  console.log(`[EmailMonitor] Enrichissement: "${job.title}" @ ${job.company}`);

  // Tenter de récupérer la description complète via l'URL
  if (job.sourceUrl) {
    const result = await fetchJobDescription(job.sourceUrl);

    if (result.success && result.description && result.description.length >= MIN_TEXT_LENGTH) {
      console.log(`  ✓ Description obtenue via ${result.reason} (${result.description.length} caractères)`);

      // Fusionner les données email avec les données fetchées
      const enriched = {
        ...job,
        title: result.extra.title || job.title,
        company: result.extra.company || job.company,
        location: result.extra.location || job.location,
        employmentType: result.extra.employmentType || job.workMode,
        description: result.description,
        // Texte complet envoyé à l'IA pour analyse
        rawText: [
          `Poste: ${result.extra.title || job.title}`,
          `Entreprise: ${result.extra.company || job.company}`,
          `Lieu: ${result.extra.location || job.location}`,
          `Type de contrat: ${result.extra.employmentType || job.workMode || ''}`,
          result.extra.datePosted ? `Date de publication: ${result.extra.datePosted}` : '',
          result.extra.validThrough ? `Date limite: ${result.extra.validThrough}` : '',
          result.extra.skills ? `Compétences: ${result.extra.skills}` : '',
          '',
          'Description:',
          result.description,
        ].filter(Boolean).join('\n'),
      };
      return enriched;
    }

    console.log(`  ✗ ${result.reason}`);
  }

  // Fallback : données email uniquement
  // Ne garder que si le texte de base est suffisant (titre explicite)
  if (baseInfo.length >= MIN_TEXT_LENGTH) {
    console.log(`  → Données email uniquement (${baseInfo.length} car.) — conservé`);
    return { ...job, rawText: baseInfo };
  }

  console.log(`  → Données insuffisantes (${baseInfo.length} car. < ${MIN_TEXT_LENGTH}) — ignoré`);
  return null;
}

module.exports = { EmailMonitor, extractJobsFromLinkedInEmail };
