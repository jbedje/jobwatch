/**
 * source-monitor.js
 * Surveille des sources d'offres d'emploi externes :
 *  - Flux RSS  (AfDB, etc.)
 *  - Pages web (scraping générique + suivi de liens)
 *
 * Chaque source est définie dans SOURCES (ou surchargée via sources.json).
 * Le module appelle onJobText(text, sourceName) pour chaque offre nouvelle.
 */

const RssParser = require('rss-parser');
const axios    = require('axios');
const cheerio  = require('cheerio');
const path     = require('path');
const fs       = require('fs');
const { fetchJobDescription } = require('./link-fetcher');

// ── Configuration des sources ──────────────────────────────────────────────────

const DEFAULT_SOURCES = [
  // ── RSS natifs ───────────────────────────────────────────────────────────────

  // AfDB — désactivé par défaut (retourne 403)
  {
    name: 'AfDB Vacancies',
    type: 'rss',
    url: 'https://www.afdb.org/en/about-us/careers/current-vacancies/rss',
    enabled: false,
  },
  {
    name: 'AfDB Consultants',
    type: 'rss',
    url: 'https://www.afdb.org/en/about-us/careers/current-vacancies/consultants/rss',
    enabled: false,
  },

  // ReliefWeb — offres humanitaires & développement international (Afrique++)
  {
    name: 'ReliefWeb Jobs',
    type: 'rss',
    url: 'https://reliefweb.int/jobs/rss.xml',
    enabled: true,
  },

  // World Bank — institutions financières internationales
  {
    name: 'World Bank Jobs',
    type: 'rss',
    url: 'https://jobs.worldbank.org/en/jobs/rss.xml',
    enabled: true,
  },

  // UNjobs.org — agrégateur offres ONU, postes Afrique
  {
    name: 'UN Jobs Africa',
    type: 'rss',
    url: 'https://unjobs.org/duty_stations/africa.rss',
    enabled: true,
  },

  // Indeed — finance & banque Afrique de l'Ouest
  {
    name: 'Indeed Finance Afrique',
    type: 'rss',
    url: 'https://www.indeed.com/rss?q=finance+bank+africa&sort=date&fromage=14',
    enabled: true,
  },
  {
    name: 'Indeed Emploi Abidjan',
    type: 'rss',
    url: 'https://fr.indeed.com/rss?q=banque+finance+ingenieur&l=Abidjan&sort=date&fromage=14',
    enabled: true,
  },

  // ── Pages web à scraper ──────────────────────────────────────────────────────
  {
    name: 'BCEAO Portal',
    type: 'scrape',
    url: 'https://bceao2.tzportal.io',
    enabled: true,
  },
  {
    name: 'AfricaRice Vacancies',
    type: 'scrape',
    url: 'https://vacancies.africarice.org',
    enabled: true,
  },
  {
    name: 'Mansa Bank Recrutement',
    type: 'scrape',
    url: 'https://mansabank.com/recrutement',
    enabled: true,
  },
];

// Intervalle de polling en minutes (par défaut : toutes les 2h)
const POLL_INTERVAL_MIN = parseInt(process.env.SOURCE_POLL_INTERVAL || '120', 10);

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8',
};

// Mots-clés indiquant un lien vers une offre d'emploi
const JOB_KEYWORDS = [
  'emploi', 'poste', 'recrutement', 'offre', 'vacancy', 'vacanci', 'job',
  'career', 'position', 'consultant', 'recruitment', 'apply', 'candidat',
  'ingénieur', 'engineer', 'manager', 'directeur', 'chargé', 'responsable',
  'analyst', 'officer', 'specialist', 'expert', 'technicien',
];

// ── Classe principale ──────────────────────────────────────────────────────────

class SourceMonitor {
  /**
   * @param {function} onJobText - Callback appelé pour chaque offre :
   *   onJobText(text: string, sourceName: string) → Promise<void>
   */
  constructor(onJobText) {
    this.onJobText = onJobText;
    this.running = false;
    this.timers = [];

    // Cache des URLs/IDs déjà traités (persiste en mémoire + fichier)
    this.seenFile = path.join(__dirname, '..', 'data', 'seen_sources.json');
    this.seen = this._loadSeen();

    // Charger les sources (fichier custom ou défaut)
    this.sources = this._loadSources();
  }

  start() {
    this.running = true;
    console.log(`[SourceMonitor] Démarrage — ${this.sources.filter(s => s.enabled).length} source(s) active(s), polling toutes les ${POLL_INTERVAL_MIN} min`);

    // Lancer immédiatement, puis toutes les N minutes
    this._pollAll();
    const timer = setInterval(() => this._pollAll(), POLL_INTERVAL_MIN * 60 * 1000);
    this.timers.push(timer);
  }

  stop() {
    this.running = false;
    this.timers.forEach(t => clearInterval(t));
    this.timers = [];
    console.log('[SourceMonitor] Arrêté.');
  }

  // ── Polling de toutes les sources ───────────────────────────────────────────

  async _pollAll() {
    if (!this.running) return;
    const active = this.sources.filter(s => s.enabled);
    console.log(`[SourceMonitor] Polling de ${active.length} source(s)...`);

    for (const source of active) {
      try {
        if (source.type === 'rss') {
          await this._pollRss(source);
        } else if (source.type === 'scrape') {
          await this._pollScrape(source);
        }
      } catch (err) {
        console.error(`[SourceMonitor] Erreur sur "${source.name}": ${err.message}`);
      }
    }

    this._saveSeen();
  }

  // ── Traitement RSS ───────────────────────────────────────────────────────────

  async _pollRss(source) {
    console.log(`[SourceMonitor] RSS: ${source.name}`);
    const parser = new RssParser({ timeout: 10000, headers: HEADERS });

    let feed;
    try {
      feed = await parser.parseURL(source.url);
    } catch (err) {
      console.warn(`  ✗ Impossible de lire le flux RSS: ${err.message}`);
      return;
    }

    let newCount = 0;
    for (const item of (feed.items || [])) {
      const id = item.guid || item.link || item.title;
      if (!id || this._hasSeen(source.name, id)) continue;

      // Construire le texte de l'offre depuis les champs RSS
      const text = this._buildTextFromRssItem(item, source.name);
      if (text.length < 50) continue;

      this._markSeen(source.name, id);
      newCount++;

      await this.onJobText(text, source.name);
    }

    console.log(`  → ${newCount} nouvelle(s) offre(s) sur ${feed.items?.length || 0} entrées RSS`);
  }

  _buildTextFromRssItem(item, sourceName) {
    const parts = [
      item.title        ? `Poste: ${item.title}`           : '',
      item.author       ? `Entreprise: ${item.author}`     : `Source: ${sourceName}`,
      item.categories?.length ? `Catégorie: ${item.categories.join(', ')}` : '',
      item.pubDate      ? `Date: ${item.pubDate}`          : '',
      item.link         ? `Lien: ${item.link}`             : '',
      '',
      item.contentSnippet || item.content || item.summary || '',
    ];
    return parts.filter(Boolean).join('\n').trim();
  }

  // ── Traitement scraping ──────────────────────────────────────────────────────

  async _pollScrape(source) {
    console.log(`[SourceMonitor] Scrape: ${source.name} — ${source.url}`);

    let html;
    try {
      const res = await axios.get(source.url, { headers: HEADERS, timeout: 15000 });
      html = res.data;
    } catch (err) {
      console.warn(`  ✗ Impossible de charger la page: ${err.message}`);
      return;
    }

    const $ = cheerio.load(html);
    const jobLinks = this._extractJobLinks($, source.url);

    console.log(`  → ${jobLinks.length} lien(s) d'offres détecté(s)`);

    let newCount = 0;
    for (const { href, text } of jobLinks) {
      if (this._hasSeen(source.name, href)) continue;
      this._markSeen(source.name, href);
      newCount++;

      // Tenter de récupérer la description complète de la fiche de poste
      const result = await fetchJobDescription(href);

      let jobText;
      if (result.success && result.description) {
        // On a la description complète
        jobText = [
          result.extra.title || text,
          result.extra.company ? `Entreprise: ${result.extra.company}` : `Source: ${source.name}`,
          result.extra.location ? `Lieu: ${result.extra.location}` : '',
          result.extra.employmentType ? `Contrat: ${result.extra.employmentType}` : '',
          result.extra.validThrough ? `Date limite: ${result.extra.validThrough}` : '',
          `Lien: ${href}`,
          '',
          'Description:',
          result.description,
        ].filter(Boolean).join('\n');
      } else {
        // Pas de description fetchée — on utilise le texte du lien comme base
        // (sera ensuite filtré par GLOBAL_MIN_SCORE dans le pipeline principal)
        jobText = [
          `Poste: ${text}`,
          `Source: ${source.name}`,
          `Lien: ${href}`,
        ].join('\n');
      }

      await this.onJobText(jobText, source.name);
    }

    console.log(`  → ${newCount} nouvelle(s) offre(s) traitée(s)`);
  }

  /**
   * Extrait les liens vers des fiches de poste depuis une page listing.
   * Stratégies (dans l'ordre) :
   *  1. Balises <article>, <li>, <tr> contenant un <a>
   *  2. Tous les <a> dont le texte contient des mots-clés emploi
   */
  _extractJobLinks($, baseUrl) {
    const links = new Map(); // href → text (dédupliqué)
    const base = new URL(baseUrl);

    const addLink = (href, text) => {
      if (!href || href.startsWith('mailto:') || href.startsWith('javascript:')) return;
      if (href.startsWith('#')) return;

      try {
        // Résoudre les URLs relatives
        const abs = new URL(href, base).href;
        if (!links.has(abs) && abs.length < 500) {
          links.set(abs, text.trim().replace(/\s+/g, ' ').slice(0, 200));
        }
      } catch { /* URL invalide */ }
    };

    // Stratégie 1 : chercher dans des conteneurs sémantiques de liste
    const containers = ['article a', 'li a', 'tr a', '.job a', '.vacancy a', '.offer a',
      '[class*="job"] a', '[class*="vacancy"] a', '[class*="poste"] a', '[class*="offre"] a'];

    for (const sel of containers) {
      $(sel).each((_, el) => {
        const a = $(el);
        const text = a.text().trim();
        if (text.length > 5) addLink(a.attr('href'), text);
      });
    }

    // Stratégie 2 : tous les liens avec texte contenant des mots-clés emploi
    if (links.size === 0) {
      $('a').each((_, el) => {
        const a = $(el);
        const text = a.text().toLowerCase();
        const href = a.attr('href') || '';
        if (JOB_KEYWORDS.some(k => text.includes(k) || href.toLowerCase().includes(k))) {
          addLink(a.attr('href'), a.text().trim());
        }
      });
    }

    return Array.from(links.entries()).map(([href, text]) => ({ href, text }));
  }

  // ── Cache des éléments déjà vus ─────────────────────────────────────────────

  _hasSeen(sourceName, id) {
    const key = `${sourceName}::${id}`;
    return this.seen.has(key);
  }

  _markSeen(sourceName, id) {
    const key = `${sourceName}::${id}`;
    this.seen.add(key);
  }

  _loadSeen() {
    try {
      if (fs.existsSync(this.seenFile)) {
        const data = JSON.parse(fs.readFileSync(this.seenFile, 'utf8'));
        return new Set(data);
      }
    } catch { /* fichier corrompu, on repart de zéro */ }
    return new Set();
  }

  _saveSeen() {
    try {
      const dir = path.dirname(this.seenFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      // Garder seulement les 5000 derniers pour éviter un fichier trop grand
      const arr = Array.from(this.seen).slice(-5000);
      fs.writeFileSync(this.seenFile, JSON.stringify(arr));
    } catch (err) {
      console.warn('[SourceMonitor] Impossible de sauvegarder le cache seen:', err.message);
    }
  }

  // ── Chargement des sources ───────────────────────────────────────────────────

  _loadSources() {
    const customFile = path.join(__dirname, '..', 'sources.json');
    if (fs.existsSync(customFile)) {
      try {
        const custom = JSON.parse(fs.readFileSync(customFile, 'utf8'));
        console.log(`[SourceMonitor] sources.json chargé (${custom.length} sources)`);
        return custom;
      } catch (err) {
        console.warn('[SourceMonitor] sources.json invalide, utilisation des sources par défaut');
      }
    }
    return DEFAULT_SOURCES;
  }
}

module.exports = { SourceMonitor };
