require('dotenv').config();

const fs       = require('fs');
const path     = require('path');
const whatsapp      = require('./src/whatsapp');
const ai            = require('./src/ai-processor');
const db            = require('./src/database');
const notifier      = require('./src/notifier');
const draft         = require('./src/draft-builder');
const { EmailMonitor }  = require('./src/email-monitor');
const { SourceMonitor } = require('./src/source-monitor');

// ─── Initialisation ────────────────────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('╔══════════════════════════════════════╗');
  console.log('║       JobWatch Bot — Démarrage       ║');
  console.log('╚══════════════════════════════════════╝');
  console.log('');

  validateConfig();

  // Initialiser Telegram avec tous les callbacks multi-utilisateurs
  notifier.init({

    // Récupère un utilisateur par chatId
    getUser: (chatId) => db.getUserByChatId(chatId),

    // CV reçu → extraction du profil → enregistrement utilisateur
    onCv: async (chatId, cvText) => {
      try {
        console.log(`[Main] Extraction profil CV pour ${chatId}...`);
        const profile = await ai.extractProfileFromCV(cvText);
        db.createOrGetUser(chatId);
        db.updateUserProfile(chatId, { ...profile, cv_text: cvText }, cvText);
        console.log(`[Main] Utilisateur ${chatId} enregistré: ${profile.nom}`);
        const skills = (profile.competences_techniques || []).slice(0, 4).join(', ');
        console.log(`[Main] Profil extrait: ${profile.nom}, compétences: ${skills}`);
      } catch (err) {
        console.error('[Main] Erreur extraction profil CV:', err.message);
      }
    },

    // Stats de l'utilisateur
    onStats: async (chatId) => {
      const user = db.getUserByChatId(chatId);
      if (!user) return { stats: { total_jobs: 0, jobs_today: 0, avg_score: 0, applied: 0 }, jobs: [] };
      return {
        stats: db.getUserStats(user.id),
        jobs: db.getUserJobs(user.id, 5),
      };
    },

    // Liste des offres de l'utilisateur
    onJobs: async (chatId) => {
      const user = db.getUserByChatId(chatId);
      if (!user) return [];
      return db.getUserJobs(user.id, 10);
    },

    // Générer un brouillon → retourne le texte (envoyé dans Telegram par notifier)
    onDraft: async (chatId, jobId) => {
      const user = db.getUserByChatId(chatId);
      if (!user) return null;
      const job = db.getJobById(jobId);
      if (!job) return null;
      const userProfile = user.profile_json ? JSON.parse(user.profile_json) : null;
      if (userProfile && user.cv_text) userProfile.cv_text = user.cv_text;
      const result = await draft.generateApplicationEmail(job, userProfile);
      if (result) {
        db.updateUserJobDraft(user.id, jobId, result.path);
        return result.content;
      }
      return null;
    },

    // ── Admin ──────────────────────────────────────────────────────────────
    onAdminStats: async () => db.getTotalStats(),

    onAdminUsers: async () => db.getAllUsersDetailed(),

    onAdminGetAllChatIds: async () => db.getAllRegisteredChatIds(),

    onAdminStatus: async () => ({
      uptime: process.uptime(),
      memory: process.memoryUsage().heapUsed,
      whatsapp: whatsapp.getStatus(),
      db: db.getTotalStats(),
    }),

    onAdminListGroups: async () => whatsapp.listGroups(),

    onAdminGetAdminIds: async () => db.getAllAdminChatIds(),

    onAdminSetAdmin: async (targetChatId, value) => db.setUserAdmin(targetChatId, value),

    onAdminSources: async () => db.getJobSourceStats(),

    onAdminJobsBySource: async (sourceGroup) => db.getJobsBySource(sourceGroup, 10),

    onAdminPurgeOldJobs: async (days) => db.purgeOldJobs(days),

    // ── Préférences utilisateur ────────────────────────────────────────────
    // Mise à jour du seuil de score
    onUpdateThreshold: async (chatId, threshold) => {
      db.updateUserThreshold(chatId, threshold);
      console.log(`[Main] User ${chatId}: seuil → ${threshold}`);
    },

    // Mise à jour des lieux
    onUpdateLieux: async (chatId, lieux) => {
      db.updateUserLieux(chatId, lieux);
      console.log(`[Main] User ${chatId}: lieux → ${lieux.join(', ')}`);
    },

    // Activation/désactivation d'un type de contrat
    onToggleContrat: async (chatId, contrat) => {
      db.toggleUserContrat(chatId, contrat);
    },

    // ── Nouvelles préférences ──────────────────────────────────────────────
    onToggleSecteur: async (chatId, secteur) => {
      db.toggleUserSecteur(chatId, secteur);
    },

    onToggleModeTravail: async (chatId, mode) => {
      db.toggleUserModeTravail(chatId, mode);
    },

    onUpdateNiveauPoste: async (chatId, niveau) => {
      db.updateUserNiveauPoste(chatId, niveau);
    },

    onUpdateMotsClesExclus: async (chatId, mots) => {
      db.updateUserMotsClesExclus(chatId, mots);
      console.log(`[Main] User ${chatId}: mots exclus → ${mots.join(', ')}`);
    },

    onToggleSilenceHours: async (chatId) => {
      db.toggleUserSilenceHours(chatId);
    },

    onUpdateNotifMode: async (chatId, mode) => {
      db.updateUserNotifMode(chatId, mode);
      console.log(`[Main] User ${chatId}: notif_mode → ${mode}`);
    },

    onToggleWeeklyDigest: async (chatId) => {
      db.toggleUserWeeklyDigest(chatId);
    },

    // Pause des alertes
    onPause: async (chatId, pausedUntil) => {
      db.setUserPause(chatId, pausedUntil);
      console.log(`[Main] User ${chatId}: alertes en pause jusqu'au ${new Date(pausedUntil * 1000).toISOString()}`);
    },

    // Reprise des alertes
    onResume: async (chatId) => {
      db.clearUserPause(chatId);
      console.log(`[Main] User ${chatId}: alertes réactivées`);
    },

    // Feedback 👍/👎 sur une offre
    onFeedback: async (chatId, jobId, feedback) => {
      const user = db.getUserByChatId(chatId);
      if (user) {
        db.setJobFeedback(user.id, jobId, feedback);
        console.log(`[Main] User ${user.nom || chatId}: feedback "${feedback}" sur offre #${jobId}`);
      }
    },

    // Marquer comme postulé
    onApplied: async (chatId, jobId) => {
      const user = db.getUserByChatId(chatId);
      if (user) db.markUserJobApplied(user.id, jobId);
    },

    // Voir détails d'une offre
    onView: async (chatId, jobId) => {
      const user = db.getUserByChatId(chatId);
      if (!user) return null;
      return db.getUserJobMatch(user.id, jobId);
    },
  });

  // Démarrer le listener WhatsApp
  whatsapp.init(handleWhatsAppMessage);

  // Démarrer la surveillance email LinkedIn (si configuré)
  if (process.env.EMAIL_USER && process.env.EMAIL_PASSWORD) {
    const emailMonitor = new EmailMonitor({}, async (jobs, emailMeta) => {
      console.log(`[Main] ${jobs.length} offre(s) extraite(s) de l'email LinkedIn.`);
      for (const jobData of jobs) {
        // Convertir au format attendu par handleWhatsAppMessage
        const text = [
          jobData.title,
          jobData.company ? `Entreprise: ${jobData.company}` : '',
          jobData.location ? `Lieu: ${jobData.location}` : '',
          jobData.workMode ? `Mode: ${jobData.workMode}` : '',
        ].filter(Boolean).join('\n');

        await handleWhatsAppMessage({
          text,
          sender: 'linkedin-email',
          timestamp: Math.floor(Date.now() / 1000),
          chatName: 'LinkedIn Alertes',
        });
      }
    });
    emailMonitor.start();
  } else {
    console.log('[Main] Surveillance email désactivée (EMAIL_USER / EMAIL_PASSWORD non définis)');
  }

  // Démarrer la surveillance des sources externes (RSS + scraping)
  const sourceMonitor = new SourceMonitor(async (text, sourceName) => {
    await handleWhatsAppMessage({
      text,
      sender: sourceName,
      timestamp: Math.floor(Date.now() / 1000),
      chatName: sourceName,
    });
  });
  sourceMonitor.start();

  // Résumés quotidien (admin) et hebdomadaire (tous les users)
  scheduleDailySummary();
  scheduleWeeklySummary();

  // Watchdog WhatsApp + Backup DB quotidien
  scheduleWhatsAppWatchdog();
  scheduleDailyBackup();

  console.log('[Main] Bot démarré. En attente de messages WhatsApp...\n');
}

// ─── Traitement des messages WhatsApp ─────────────────────────────────────────

async function handleWhatsAppMessage({ text, sender, timestamp, chatName }) {
  // 1. Sauvegarder le message brut
  const msgId = db.saveRawMessage(text, sender, timestamp);

  // 2. Pré-filtre rapide (évite les appels API inutiles)
  if (!ai.quickFilter(text)) {
    db.markMessageProcessed(msgId, false);
    console.log(`[Main] Ignoré (hors sujet): "${text.slice(0, 50)}..."`);
    return;
  }

  console.log(`[Main] Analyse IA du message de ${sender}...`);

  // 3. Analyse IA — retourne potentiellement plusieurs postes
  const analysis = await ai.analyzeMessage(text);
  if (!analysis || !analysis.is_job_offer || !analysis.jobs.length) {
    db.markMessageProcessed(msgId, false);
    console.log(`[Main] Pas une offre d'emploi.`);
    return;
  }

  console.log(`[Main] ${analysis.jobs.length} poste(s) détecté(s) dans ce message.`);
  db.markMessageProcessed(msgId, true);

  const GLOBAL_MIN_SCORE = 50;
  const users = db.getAllActiveUsers();

  // Traiter chaque poste individuellement
  for (const jobInfo of analysis.jobs) {
    // 4. Déduplication par poste
    const duplicate = db.findSimilarJob(jobInfo.poste, jobInfo.entreprise, jobInfo.contact);
    if (duplicate) {
      console.log(`[Main] Doublon détecté (offre #${duplicate.id}) — ignoré.`);
      continue;
    }

    // 5. Scorer pour chaque utilisateur
    const matches = [];
    for (const user of users) {
      try {
        const profile = JSON.parse(user.profile_json);
        const match = await ai.scoreJobForUser(jobInfo, profile);
        console.log(`[Main] "${jobInfo.poste}" — User ${user.nom || user.telegram_chat_id}: ${match.pertinence_score}/100`);
        matches.push({ user, match });
      } catch (err) {
        console.error(`[Main] Erreur scoring user ${user.id}:`, err.message);
      }
    }

    const bestScore = matches.length > 0 ? Math.max(...matches.map(m => m.match.pertinence_score)) : 0;
    if (bestScore < GLOBAL_MIN_SCORE) {
      console.log(`[Main] "${jobInfo.poste}" ignoré — score max ${bestScore}/100 < ${GLOBAL_MIN_SCORE}`);
      continue;
    }

    // 6. Sauvegarder
    const jobId = db.saveJob(jobInfo, text, chatName);
    const job = { ...jobInfo, id: jobId };
    console.log(`[Main] ✓ Offre #${jobId}: ${jobInfo.poste} chez ${jobInfo.entreprise} [via ${chatName || '?'}]`);

    // 7. Notifier
    for (const { user, match } of matches) {
      try {
        if (match.pertinence_score < (user.score_threshold || 60)) continue;

        const profile = JSON.parse(user.profile_json);

        // Vérifier les mots-clés exclus
        const motsClesExclus = profile.mots_cles_exclus || [];
        if (motsClesExclus.length > 0) {
          const jobText = `${jobInfo.poste} ${jobInfo.entreprise} ${jobInfo.resume}`.toLowerCase();
          if (motsClesExclus.some(m => jobText.includes(m.toLowerCase()))) {
            console.log(`[Main] User ${user.nom || user.telegram_chat_id}: offre filtrée (mot exclu)`);
            continue;
          }
        }

        // Vérifier le mode silencieux (22h-7h heure locale)
        if (profile.silence_actif) {
          const hourUTC = new Date().getUTCHours();
          if (hourUTC >= 21 || hourUTC < 6) { // approx 22h-7h WAT/CET
            db.saveUserJobMatch(user.id, jobId, match.pertinence_score, match.raison_score);
            console.log(`[Main] User ${user.nom || user.telegram_chat_id}: notification différée (silence nocturne)`);
            continue;
          }
        }

        // Vérifier le mode de notification
        const notifMode = profile.notif_mode || 'immediat';
        if (notifMode !== 'immediat') {
          // Pour quotidien/hebdo, on sauvegarde le match mais on n'envoie pas maintenant
          db.saveUserJobMatch(user.id, jobId, match.pertinence_score, match.raison_score);
          console.log(`[Main] User ${user.nom || user.telegram_chat_id}: match sauvegardé (mode ${notifMode})`);
          continue;
        }

        db.saveUserJobMatch(user.id, jobId, match.pertinence_score, match.raison_score);
        const notified = await notifier.notifyUserJob(user.telegram_chat_id, job, match);
        if (notified) db.markUserJobNotified(user.id, jobId);
      } catch (err) {
        console.error(`[Main] Erreur notification user ${user.id}:`, err.message);
      }
    }
  }
}

// ─── Résumé quotidien ──────────────────────────────────────────────────────────

function scheduleDailySummary() {
  const SUMMARY_HOUR = parseInt(process.env.SUMMARY_HOUR || '20', 10);

  function getNextMs() {
    const now = new Date();
    const target = new Date();
    target.setHours(SUMMARY_HOUR, 0, 0, 0);
    if (target <= now) target.setDate(target.getDate() + 1);
    return target - now;
  }

  async function sendSummary() {
    const stats = db.getTotalStats();
    await notifier.sendStatus(
      `📊 *Résumé quotidien JobWatch*\n\n` +
      `📩 Messages analysés: ${stats.total_messages}\n` +
      `💼 Offres trouvées: ${stats.total_jobs}\n` +
      `👥 Utilisateurs inscrits: ${stats.total_users}\n` +
      `📅 Offres aujourd'hui: ${stats.jobs_today}`
    );
    setTimeout(sendSummary, getNextMs());
  }

  setTimeout(sendSummary, getNextMs());
  console.log(`[Main] Résumé quotidien programmé à ${SUMMARY_HOUR}h00`);
}

// ─── Résumé hebdomadaire ───────────────────────────────────────────────────────

function scheduleWeeklySummary() {
  function getNextMondayMs() {
    const now = new Date();
    const target = new Date();
    target.setHours(9, 0, 0, 0);
    const day = target.getDay(); // 0=Dim, 1=Lun
    const daysToAdd = day === 1 ? (target <= now ? 7 : 0) : (8 - day) % 7 || 7;
    target.setDate(target.getDate() + daysToAdd);
    return target - now;
  }

  async function sendWeeklySummaries() {
    const users = db.getAllRegisteredChatIds();
    console.log(`[Main] Résumé hebdomadaire → ${users.length} utilisateur(s)`);
    for (const chatId of users) {
      try {
        const user = db.getUserByChatId(chatId);
        if (!user) continue;
        // Respecter la préférence weekly_digest_enabled (défaut: true)
        const profile = user.profile_json ? JSON.parse(user.profile_json) : {};
        if (profile.weekly_digest_enabled === false) continue;
        const stats = db.getWeeklyStatsForUser(user.id);
        const topJobs = db.getTopJobsThisWeek(user.id, 5);
        await notifier.sendWeeklyDigest(chatId, stats, topJobs);
      } catch (err) {
        console.error(`[Main] Erreur résumé hebdo user ${chatId}:`, err.message);
      }
    }
    setTimeout(sendWeeklySummaries, getNextMondayMs());
  }

  const msUntilMonday = getNextMondayMs();
  const hoursUntil = Math.round(msUntilMonday / 3600000);
  setTimeout(sendWeeklySummaries, msUntilMonday);
  console.log(`[Main] Résumé hebdomadaire programmé (dans ~${hoursUntil}h)`);
}

// ─── Watchdog WhatsApp ─────────────────────────────────────────────────────────

function scheduleWhatsAppWatchdog() {
  const CHECK_INTERVAL = 5 * 60 * 1000; // toutes les 5 min
  let failCount = 0;
  let alertSent = false;

  async function checkHealth() {
    try {
      const { ok, state, reason } = await whatsapp.checkConnection();

      if (ok) {
        if (failCount > 0) {
          console.log('[Watchdog] WhatsApp de nouveau connecté ✓');
          if (alertSent) {
            await notifier.sendStatus('✅ *WhatsApp reconnecté* — La surveillance des groupes a repris.');
            alertSent = false;
          }
        }
        failCount = 0;
      } else {
        failCount++;
        console.warn(`[Watchdog] WhatsApp non connecté (${failCount}x) — ${state || reason}`);

        if (failCount === 2 && !alertSent) {
          const lastSeen = whatsapp.getLastActivityAt();
          const minAgo = lastSeen ? Math.round((Date.now() - lastSeen) / 60000) : '?';
          await notifier.sendStatus(
            `⚠️ *WhatsApp déconnecté* depuis ~${failCount * 5} min\n` +
            `Dernier message reçu: il y a ${minAgo} min\n` +
            `État: \`${state || reason}\`\n` +
            `Tentative de reconnexion en cours...`
          );
          alertSent = true;
        }

        if (failCount >= 2) {
          console.log('[Watchdog] Reconnexion forcée...');
          await whatsapp.forceReconnect();
        }
      }
    } catch (err) {
      console.error('[Watchdog] Erreur:', err.message);
    }

    setTimeout(checkHealth, CHECK_INTERVAL);
  }

  setTimeout(checkHealth, CHECK_INTERVAL);
  console.log('[Main] Watchdog WhatsApp actif (vérification toutes les 5 min)');
}

// ─── Backup quotidien de la base de données ────────────────────────────────────

function scheduleDailyBackup() {
  const BACKUP_HOUR = 3;
  const BACKUP_DIR = path.join(__dirname, 'backups');
  const DB_PATH = path.join(__dirname, 'jobs.db');
  const MAX_BACKUPS = 7;

  function getNextMs() {
    const now = new Date();
    const target = new Date();
    target.setHours(BACKUP_HOUR, 0, 0, 0);
    if (target <= now) target.setDate(target.getDate() + 1);
    return target - now;
  }

  async function doBackup() {
    try {
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

      const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const dest = path.join(BACKUP_DIR, `jobs_${date}.db`);
      fs.copyFileSync(DB_PATH, dest);

      // Garder seulement MAX_BACKUPS fichiers
      const files = fs.readdirSync(BACKUP_DIR)
        .filter(f => f.startsWith('jobs_') && f.endsWith('.db'))
        .sort();
      if (files.length > MAX_BACKUPS) {
        files.slice(0, files.length - MAX_BACKUPS).forEach(f => {
          fs.unlinkSync(path.join(BACKUP_DIR, f));
        });
      }

      const sizeMB = (fs.statSync(dest).size / 1048576).toFixed(2);
      console.log(`[Backup] DB sauvegardée: jobs_${date}.db (${sizeMB} MB)`);
      await notifier.sendStatus(`💾 *Backup DB réalisé* — \`jobs_${date}.db\` (${sizeMB} MB)`);
    } catch (err) {
      console.error('[Backup] Erreur:', err.message);
      await notifier.sendStatus(`❌ *Erreur backup DB*: ${err.message}`);
    }

    setTimeout(doBackup, getNextMs());
  }

  const hoursUntil = Math.round(getNextMs() / 3600000);
  setTimeout(doBackup, getNextMs());
  console.log(`[Main] Backup DB quotidien programmé à ${BACKUP_HOUR}h (dans ~${hoursUntil}h)`);
}

// ─── Validation configuration ──────────────────────────────────────────────────

function validateConfig() {
  const required = ['ANTHROPIC_API_KEY', 'WHATSAPP_GROUP_NAME'];
  const missing = required.filter(k => !process.env[k]);
  if (missing.length > 0) {
    console.error(`\n❌ Variables manquantes: ${missing.join(', ')}\n`);
    process.exit(1);
  }
  if (!process.env.TELEGRAM_TOKEN) {
    console.warn('[Config] TELEGRAM_TOKEN absent — notifications désactivées');
  }
  console.log('[Config] Configuration valide ✓');
}

// ─── Gestion des erreurs ───────────────────────────────────────────────────────

process.on('unhandledRejection', (reason) => {
  console.error('[Main] Erreur non gérée:', reason);
});

process.on('SIGINT', async () => {
  console.log('\n[Main] Arrêt du bot...');
  await notifier.sendStatus('⏹ JobWatch Bot arrêté.');
  process.exit(0);
});

// ─── Démarrage ─────────────────────────────────────────────────────────────────

main().catch(err => {
  console.error('[Main] Erreur fatale:', err);
  process.exit(1);
});
