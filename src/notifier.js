const TelegramBot = require('node-telegram-bot-api');
const https = require('https');
const pdfParse = require('pdf-parse');

let bot = null;
const ADMIN_CHAT_ID = process.env.TELEGRAM_CHAT_ID; // pour sendStatus (admin seulement)

// Callbacks enregistrés depuis index.js — tous reçoivent chatId en premier arg
let _cb = {};

// Machine d'état par utilisateur : chatId → 'idle' | 'waiting_cv' | 'waiting_location' | 'waiting_broadcast'
const userStates = new Map();

// Stockage temporaire du message broadcast en attente de confirmation
const pendingBroadcasts = new Map();

// Cache des admins DB (complète le super-admin de l'env)
const adminIds = new Set();

function isSuperAdmin(chatId) {
  return ADMIN_CHAT_ID && String(chatId) === String(ADMIN_CHAT_ID);
}

function isAdmin(chatId) {
  return isSuperAdmin(chatId) || adminIds.has(String(chatId));
}

// ─── Initialisation ───────────────────────────────────────────────────────────

function init(callbacks = {}) {
  _cb = callbacks;

  if (!process.env.TELEGRAM_TOKEN) {
    console.warn('[Notifier] TELEGRAM_TOKEN absent — notifications désactivées.');
    return;
  }

  bot = new TelegramBot(process.env.TELEGRAM_TOKEN, { polling: true });
  console.log('[Notifier] Telegram initialisé ✓ (polling actif — multi-utilisateurs)');

  // Charger les admins DB au démarrage
  if (_cb.onAdminGetAdminIds) {
    _cb.onAdminGetAdminIds().then(ids => {
      ids.forEach(id => adminIds.add(String(id)));
      if (ids.length) console.log(`[Notifier] ${ids.length} admin(s) DB chargé(s)`);
    }).catch(() => {});
  }

  // /pause [jours] → suspension des alertes
  bot.onText(/\/pause(?:\s+(\d+))?/, async (msg, match) => {
    const chatId = String(msg.chat.id);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    if (!user?.profile_json) { bot.sendMessage(chatId, '⚠️ Inscrivez-vous d\'abord en envoyant votre CV.'); return; }
    const days = Math.min(parseInt(match?.[1] || '1', 10) || 1, 30);
    const pausedUntil = Math.floor(Date.now() / 1000) + days * 86400;
    if (_cb.onPause) await _cb.onPause(chatId, pausedUntil);
    const dateStr = new Date(pausedUntil * 1000).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    await bot.sendMessage(chatId,
      `⏸️ *Alertes suspendues pendant ${days} jour${days > 1 ? 's' : ''}*\n\n` +
      `Reprise automatique le *${dateStr}*.\nTapez /reprendre pour réactiver à tout moment.`,
      {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [[{ text: '▶️ Reprendre maintenant', callback_data: 'resume_alerts' }]] },
      }
    );
  });

  // /reprendre → réactivation immédiate
  bot.onText(/\/reprendre/, async (msg) => {
    const chatId = String(msg.chat.id);
    if (_cb.onResume) await _cb.onResume(chatId);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await bot.sendMessage(chatId,
      '▶️ *Alertes réactivées !*\nVous recevrez à nouveau les offres correspondant à votre profil.',
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] } }
    );
  });

  // /cv → mise à jour du CV
  bot.onText(/\/cv$/, async (msg) => {
    const chatId = String(msg.chat.id);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    if (!user?.profile_json) { await sendOnboarding(chatId); return; }
    userStates.set(chatId, 'waiting_cv_update');
    await bot.sendMessage(chatId,
      '📤 Envoyez votre *nouveau CV en PDF* pour mettre à jour votre profil.\n_Vos préférences actuelles seront conservées._',
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '❌ Annuler', callback_data: 'menu' }]] } }
    );
  });

  // /admin → panel admin (restreint à ADMIN_CHAT_ID)
  bot.onText(/\/admin/, async (msg) => {
    const chatId = String(msg.chat.id);
    if (!isAdmin(chatId)) {
      bot.sendMessage(chatId, '⛔ Accès refusé.');
      return;
    }
    await sendAdminMenu(chatId);
  });

  // /start → onboarding ou menu principal
  bot.onText(/\/start/, async (msg) => {
    const chatId = String(msg.chat.id);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    if (user && user.profile_json) {
      await sendMainMenu(chatId, user.nom);
    } else {
      await sendOnboarding(chatId);
    }
  });

  // Document PDF → traitement CV
  bot.on('document', async (msg) => {
    const chatId = String(msg.chat.id);
    const doc = msg.document;

    if (doc.mime_type !== 'application/pdf') {
      bot.sendMessage(chatId, '⚠️ Envoyez votre CV au format PDF uniquement.');
      return;
    }
    await handleCvUpload(chatId, doc);
  });

  // Texte libre → état utilisateur
  bot.on('message', async (msg) => {
    if (!msg.text || msg.text.startsWith('/') || msg.document) return;
    const chatId = String(msg.chat.id);
    const state = userStates.get(chatId);
    if (state === 'waiting_location') {
      userStates.delete(chatId);
      const lieux = msg.text.split(',').map(l => l.trim()).filter(Boolean);
      if (_cb.onUpdateLieux) await _cb.onUpdateLieux(chatId, lieux);
      const user = _cb.getUser ? await _cb.getUser(chatId) : null;
      await bot.sendMessage(chatId, `✅ Lieux mis à jour: *${lieux.join(', ')}*`, { parse_mode: 'Markdown' });
      await sendPrefsMenu(chatId, user);
    } else if (state === 'waiting_broadcast') {
      userStates.delete(chatId);
      pendingBroadcasts.set(chatId, msg.text);
      const users = _cb.onAdminGetAllChatIds ? await _cb.onAdminGetAllChatIds() : [];
      await bot.sendMessage(chatId,
        `📢 *Confirmer l'envoi du broadcast ?*\n\n"${esc(msg.text)}"\n\n→ Sera envoyé à *${users.length} utilisateur(s)*`,
        {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [[
            { text: '✅ Envoyer', callback_data: 'admin_broadcast_confirm' },
            { text: '❌ Annuler', callback_data: 'admin_broadcast_cancel' },
          ]] },
        }
      );
    } else if (state === 'waiting_excluded_keywords') {
      userStates.delete(chatId);
      const mots = msg.text.split(',').map(m => m.trim().toLowerCase()).filter(Boolean);
      if (_cb.onUpdateMotsClesExclus) await _cb.onUpdateMotsClesExclus(chatId, mots);
      const user = _cb.getUser ? await _cb.getUser(chatId) : null;
      await bot.sendMessage(chatId,
        mots.length
          ? `🚫 Mots-clés exclus mis à jour: *${mots.join(', ')}*`
          : `🚫 Mots-clés exclus effacés.`,
        { parse_mode: 'Markdown' }
      );
      await sendPrefsMenu(chatId, user);
    } else if (state === 'waiting_cv') {
      bot.sendMessage(chatId, '📤 Envoyez votre CV au format *PDF*.', { parse_mode: 'Markdown' });
    }
  });

  // Clic sur un bouton inline
  bot.on('callback_query', async (query) => {
    const chatId = String(query.message.chat.id);
    bot.answerCallbackQuery(query.id);
    await handleCallback(chatId, query.data, query.message.message_id);
  });

  bot.on('polling_error', (err) => {
    console.error('[Notifier] Polling error:', err.message);
  });
}

// ─── Onboarding ───────────────────────────────────────────────────────────────

async function sendOnboarding(chatId) {
  userStates.set(chatId, 'waiting_cv');
  await bot.sendMessage(chatId,
    '👋 *Bienvenue sur JobWatch !*\n\n' +
    'Je surveille des groupes WhatsApp pour vous alerter des offres d\'emploi *adaptées à votre profil*.\n\n' +
    '📤 Pour commencer, envoyez votre *CV en PDF* dans cette conversation.\n' +
    '_Je vais extraire automatiquement vos compétences._',
    { parse_mode: 'Markdown' }
  );
}

async function sendMainMenu(chatId, nom) {
  const prenom = nom ? nom.split(' ')[0] : 'vous';
  await bot.sendMessage(chatId,
    `🤖 *JobWatch* — Bonjour ${prenom} !`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '📊 Mes statistiques', callback_data: 'stats' },
            { text: '💼 Mes offres', callback_data: 'jobs' },
          ],
          [
            { text: '👤 Mon profil', callback_data: 'profile' },
            { text: '⚙️ Mes préférences', callback_data: 'prefs' },
          ],
          [
            { text: '📤 Mettre à jour mon CV', callback_data: 'upload_cv' },
          ],
        ],
      },
    }
  );
}

// ─── Menu Profil ──────────────────────────────────────────────────────────────

async function sendProfileMenu(chatId, user, stats) {
  const profile = user?.profile_json ? JSON.parse(user.profile_json) : {};

  const nom = esc(user?.nom || profile.nom || 'Non renseigné');
  const email = esc(user?.email || profile.email || 'Non renseigné');
  const exp = profile.annees_experience
    ? `${profile.annees_experience} an(s)`
    : 'Non précisée';

  const skills = (profile.competences_techniques || profile.competences || []);
  const skillsStr = skills.length
    ? skills.slice(0, 6).map(esc).join(', ') + (skills.length > 6 ? ` (+${skills.length - 6})` : '')
    : '_Non détectées_';

  const formations = (profile.formations || profile.diplomes || []);
  const formationsStr = formations.length
    ? formations.slice(0, 3).map(f => esc(typeof f === 'string' ? f : f.diplome || f.etablissement || JSON.stringify(f))).join(', ')
    : '_Non précisées_';

  const poste = esc(profile.poste_recherche || profile.poste_actuel || 'Non précisé');

  const inscritLe = user?.created_at
    ? new Date(user.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
    : '?';

  const text =
    `👤 *Mon Profil JobWatch*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n\n` +
    `*Informations personnelles*\n` +
    `👤 *Nom:* ${nom}\n` +
    `📧 *Email:* ${email}\n` +
    `💼 *Poste visé:* ${poste}\n` +
    `📅 *Expérience:* ${exp}\n\n` +
    `*Compétences techniques*\n` +
    `🛠️ ${skillsStr}\n\n` +
    `*Formation*\n` +
    `🎓 ${formationsStr}\n\n` +
    `*Statistiques*\n` +
    `📥 Offres reçues: *${stats?.total_jobs || 0}*\n` +
    `✅ Candidatures: *${stats?.applied || 0}*\n` +
    `⭐ Score moyen: *${stats?.avg_score || 0}/100*\n\n` +
    `📅 _Inscrit le ${inscritLe}_`;

  await bot.sendMessage(chatId, text, {
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '⚙️ Mes préférences', callback_data: 'prefs' },
          { text: '📤 Mettre à jour le CV', callback_data: 'upload_cv' },
        ],
        [{ text: '🏠 Menu principal', callback_data: 'menu' }],
      ],
    },
  });
}

// ─── Panel Admin ──────────────────────────────────────────────────────────────

async function sendAdminMenu(chatId) {
  const keyboard = [
    [
      { text: '👥 Utilisateurs', callback_data: 'admin_users' },
      { text: '📊 Stats globales', callback_data: 'admin_stats' },
    ],
    [
      { text: '🤖 Status bot', callback_data: 'admin_status' },
      { text: '📢 Broadcast', callback_data: 'admin_broadcast' },
    ],
    [
      { text: '📡 Sources WhatsApp', callback_data: 'admin_sources' },
      { text: '📋 Groupes WA', callback_data: 'admin_groups' },
    ],
  ];
  if (isSuperAdmin(chatId)) {
    keyboard.push([{ text: '⭐ Panel Super Admin', callback_data: 'superadmin_menu' }]);
  }
  keyboard.push([{ text: '⬅️ Fermer', callback_data: 'menu' }]);
  await bot.sendMessage(chatId,
    `🔐 *Panel Admin JobWatch*\n_Accessible uniquement à l'administrateur_`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: keyboard } }
  );
}

// ─── Panel Super Admin ────────────────────────────────────────────────────────

async function sendSuperAdminMenu(chatId) {
  const keyboard = [
    [
      { text: '👑 Gérer les admins',      callback_data: 'admin_manage_admins' },
      { text: '⚙️ Configuration sources', callback_data: 'sa_sources_config' },
    ],
    [
      { text: '🗑️ Purger anciennes offres', callback_data: 'sa_purge_confirm' },
      { text: '🔁 Redémarrer le bot',       callback_data: 'sa_restart_confirm' },
    ],
    [
      { text: '🔍 Config système',          callback_data: 'sa_system_config' },
    ],
    [{ text: '⬅️ Admin', callback_data: 'admin_menu' }],
  ];
  await bot.sendMessage(chatId,
    `⭐ *Panel Super Admin*\n_Fonctions réservées au superadministrateur_`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: keyboard } }
  );
}

async function sendAdminUsers(chatId, users) {
  if (!users || users.length === 0) {
    bot.sendMessage(chatId, '👥 Aucun utilisateur inscrit.', { reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] } });
    return;
  }
  const lines = users.map((u, i) => {
    const date = u.created_at ? u.created_at.slice(0, 10) : '?';
    const name = esc(u.nom || 'Anonyme');
    return `${i + 1}. *${name}* — seuil ${u.score_threshold || 60}\n   📅 ${date} | 💼 ${u.total_matches || 0} offres | ✅ ${u.applied_count || 0} candidatures`;
  }).join('\n\n');

  await bot.sendMessage(chatId,
    `👥 *Utilisateurs inscrits (${users.length})*\n\n${lines}`,
    {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] },
    }
  );
}

async function sendAdminStatus(chatId, status) {
  const uptime = status.uptime;
  const h = Math.floor(uptime / 3600);
  const m = Math.floor((uptime % 3600) / 60);
  const memMB = Math.round(status.memory / 1024 / 1024);
  const wa = status.whatsapp.connected
    ? `✅ Connecté${status.whatsapp.phone ? ` (+${status.whatsapp.phone})` : ''}`
    : '❌ Déconnecté';

  await bot.sendMessage(chatId,
    `🤖 *Status JobWatch*\n\n` +
    `⏱️ *Uptime:* ${h}h ${m}min\n` +
    `📱 *WhatsApp:* ${wa}\n` +
    `💬 *Telegram:* ✅ Actif\n` +
    `🗄️ *DB:* ${status.db.total_jobs} offres | ${status.db.total_users} users\n` +
    `💾 *Mémoire:* ${memMB} MB`,
    {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] },
    }
  );
}

// ─── Préférences ──────────────────────────────────────────────────────────────

const ALL_CONTRATS    = ['CDI', 'CDD', 'Stage', 'Alternance', 'Freelance'];
const ALL_SECTEURS    = ['Finance', 'Banque', 'Tech/IT', 'Télécoms', 'NGO/ONG', 'Agro', 'Santé', 'Énergie', 'Commerce', 'Éducation'];
const ALL_MODES       = ['Remote', 'Hybride', 'Présentiel'];
const ALL_NIVEAUX     = ['Junior', 'Confirmé', 'Senior', 'Manager'];
const NOTIF_LABELS    = { immediat: '⚡ Immédiat', quotidien: '📆 Quotidien', hebdo: '📅 Hebdo' };

function buildPrefsContent(user) {
  const profile = user?.profile_json ? JSON.parse(user.profile_json) : {};
  const threshold    = user?.score_threshold || 60;
  const lieuxList    = profile.lieux_acceptes || [];
  const contrats     = profile.contrats_recherches || [];
  const secteurs     = profile.secteurs_preferes || [];
  const modes        = profile.modes_travail || [];
  const niveau       = profile.niveau_poste || null;
  const motsClesExclus = (profile.mots_cles_exclus || []);
  const silenceActif = !!profile.silence_actif;
  const notifMode    = profile.notif_mode || 'immediat';
  const weeklyDigest = profile.weekly_digest_enabled !== false; // défaut true
  const now = Math.floor(Date.now() / 1000);
  const isPaused = user?.paused_until && user.paused_until > now;
  const pauseDateStr = isPaused
    ? new Date(user.paused_until * 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })
    : null;

  const lieuxStr    = lieuxList.length ? lieuxList.map(esc).join(', ') : '_Non défini_';
  const contratsStr = contrats.length  ? contrats.join(', ')           : '_Non défini_';
  const secteursStr = secteurs.length  ? secteurs.join(', ')           : '_Non défini_';
  const modesStr    = modes.length     ? modes.join(', ')              : '_Non défini_';
  const niveauStr   = niveau           ? niveau                        : '_Non défini_';
  const exclStr     = motsClesExclus.length ? motsClesExclus.join(', ') : '_Aucun_';

  const text =
    `⚙️ *Vos préférences*\n\n` +
    `🔔 *Alertes:* ${isPaused ? `⏸️ En pause jusqu'au ${pauseDateStr}` : '✅ Actives'}\n` +
    `📊 *Seuil de score:* ${threshold}/100\n` +
    `📍 *Lieux acceptés:* ${lieuxStr}\n` +
    `📋 *Contrats recherchés:* ${contratsStr}\n` +
    `🏢 *Secteurs préférés:* ${secteursStr}\n` +
    `💻 *Mode de travail:* ${modesStr}\n` +
    `🎯 *Niveau de poste:* ${niveauStr}\n` +
    `🚫 *Mots-clés exclus:* ${exclStr}\n` +
    `🔕 *Mode silencieux (22h-7h):* ${silenceActif ? '✅ Actif' : '⬜ Inactif'}\n` +
    `⚡ *Fréquence alertes:* ${NOTIF_LABELS[notifMode] || notifMode}\n` +
    `📊 *Résumé hebdo:* ${weeklyDigest ? '✅ Activé' : '⬜ Désactivé'}`;

  // Ligne 1 : seuil de score
  const thresholdRow = [50, 60, 70, 80, 90].map(t => ({
    text: t === threshold ? `✔ ${t}` : String(t),
    callback_data: `threshold_set_${t}`,
  }));

  // Ligne 2 : types de contrat
  const contratsRow = ALL_CONTRATS.map(c => ({
    text: `${contrats.includes(c) ? '✅' : '☐'} ${c}`,
    callback_data: `contrat_toggle_${c}`,
  }));

  // Lignes 3-5 : secteurs (2 lignes de 5)
  const secteurRows = [
    ALL_SECTEURS.slice(0, 5).map(s => ({ text: `${secteurs.includes(s) ? '✅' : '☐'} ${s}`, callback_data: `sector_toggle_${s}` })),
    ALL_SECTEURS.slice(5).map(s => ({ text: `${secteurs.includes(s) ? '✅' : '☐'} ${s}`, callback_data: `sector_toggle_${s}` })),
  ];

  // Ligne 6 : mode de travail
  const modesRow = ALL_MODES.map(m => ({
    text: `${modes.includes(m) ? '✅' : '☐'} ${m}`,
    callback_data: `mode_travail_toggle_${m}`,
  }));

  // Ligne 7 : niveau de poste (radio)
  const niveauRow = ALL_NIVEAUX.map(n => ({
    text: n === niveau ? `🔵 ${n}` : n,
    callback_data: `niveau_poste_set_${n}`,
  }));

  // Ligne 8 : fréquence alertes
  const notifRow = Object.entries(NOTIF_LABELS).map(([key, label]) => ({
    text: notifMode === key ? `🔵 ${label}` : label,
    callback_data: `notif_mode_set_${key}`,
  }));

  const keyboard = [
    thresholdRow,
    contratsRow,
    ...secteurRows,
    modesRow,
    niveauRow,
    notifRow,
    [
      { text: '📍 Modifier mes lieux', callback_data: 'lieux_input' },
      { text: `🚫 Mots exclus`, callback_data: 'excl_keywords_input' },
    ],
    [
      { text: silenceActif ? '🔔 Désactiver silence' : '🔕 Activer silence 22h-7h', callback_data: 'silence_toggle' },
      { text: weeklyDigest ? '📊 Désactiver résumé hebdo' : '📊 Activer résumé hebdo', callback_data: 'weekly_digest_toggle' },
    ],
    [isPaused
      ? { text: '▶️ Reprendre les alertes', callback_data: 'resume_alerts' }
      : { text: '⏸️ Pause 7 jours', callback_data: 'pause_7' }],
    [{ text: '⬅️ Menu principal', callback_data: 'menu' }],
  ];

  return { text, keyboard };
}

async function sendPrefsMenu(chatId, user) {
  const { text, keyboard } = buildPrefsContent(user);
  await bot.sendMessage(chatId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function editPrefsMenu(chatId, messageId, user) {
  const { text, keyboard } = buildPrefsContent(user);
  try {
    await bot.editMessageText(text, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: keyboard },
    });
  } catch (e) { /* message non modifié */ }
}

// ─── Gestion du CV ────────────────────────────────────────────────────────────

async function handleCvUpload(chatId, doc) {
  try {
    const isUpdate = userStates.get(chatId) === 'waiting_cv_update';
    await bot.sendMessage(chatId, '📄 CV reçu ! Analyse en cours...');
    const fileInfo = await bot.getFile(doc.file_id);
    const buffer = await downloadTelegramFile(fileInfo.file_path);
    const pdfData = await pdfParse(buffer);
    userStates.delete(chatId);

    if (_cb.onCv) {
      await _cb.onCv(chatId, pdfData.text);
    }

    const user = _cb.getUser ? await _cb.getUser(chatId) : null;

    if (isUpdate && user?.profile_json) {
      const profile = JSON.parse(user.profile_json);
      const skills = (profile.competences_techniques || profile.competences || []);
      const skillsStr = skills.slice(0, 5).join(', ') + (skills.length > 5 ? ` (+${skills.length - 5})` : '');
      const exp = profile.annees_experience ? `${profile.annees_experience} an(s)` : 'Non précisée';
      await bot.sendMessage(chatId,
        `✅ *Profil mis à jour avec succès !*\n\n` +
        `👤 *${esc(profile.nom || 'Profil')}*\n` +
        `🛠️ Compétences: ${esc(skillsStr || 'Non détectées')}\n` +
        `📅 Expérience: ${esc(exp)}`,
        { parse_mode: 'Markdown' }
      );
    }

    await sendMainMenu(chatId, user?.nom);

  } catch (err) {
    console.error('[Notifier] Erreur traitement CV:', err.message);
    bot.sendMessage(chatId, '❌ Erreur lors du traitement du CV : ' + err.message);
  }
}

// ─── Gestion des boutons ──────────────────────────────────────────────────────

async function handleCallback(chatId, data, messageId) {
  // ── Admin callbacks ──────────────────────────────────────────────────────
  if (data === 'admin_menu') {
    if (!isAdmin(chatId)) return;
    await sendAdminMenu(chatId);
    return;
  }

  if (data === 'admin_users') {
    if (!isAdmin(chatId)) return;
    const users = _cb.onAdminUsers ? await _cb.onAdminUsers() : [];
    await sendAdminUsers(chatId, users);
    return;
  }

  if (data === 'admin_stats') {
    if (!isAdmin(chatId)) return;
    const stats = _cb.onAdminStats ? await _cb.onAdminStats() : {};
    await bot.sendMessage(chatId,
      `📊 *Stats globales JobWatch*\n\n` +
      `📩 Messages analysés: ${stats.total_messages || 0}\n` +
      `💼 Offres trouvées: ${stats.total_jobs || 0}\n` +
      `👥 Utilisateurs actifs: ${stats.total_users || 0}\n` +
      `📅 Offres aujourd'hui: ${stats.jobs_today || 0}`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] } }
    );
    return;
  }

  if (data === 'admin_status') {
    if (!isAdmin(chatId)) return;
    const status = _cb.onAdminStatus ? await _cb.onAdminStatus() : {};
    await sendAdminStatus(chatId, status);
    return;
  }

  if (data === 'admin_broadcast') {
    if (!isAdmin(chatId)) return;
    userStates.set(chatId, 'waiting_broadcast');
    await bot.sendMessage(chatId,
      '📢 *Broadcast*\nTapez le message à envoyer à tous les utilisateurs actifs.',
      { parse_mode: 'Markdown' }
    );
    return;
  }

  if (data === 'admin_broadcast_confirm') {
    if (!isAdmin(chatId)) return;
    const message = pendingBroadcasts.get(chatId);
    pendingBroadcasts.delete(chatId);
    if (!message) { bot.sendMessage(chatId, '❌ Aucun message en attente.'); return; }
    const chatIds = _cb.onAdminGetAllChatIds ? await _cb.onAdminGetAllChatIds() : [];
    let sent = 0;
    for (const id of chatIds) {
      try { await bot.sendMessage(id, message); sent++; } catch (e) { /* user blocked bot */ }
    }
    await bot.sendMessage(chatId, `✅ Broadcast envoyé à *${sent}/${chatIds.length}* utilisateurs.`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] } }
    );
    return;
  }

  if (data === 'admin_broadcast_cancel') {
    if (!isAdmin(chatId)) return;
    pendingBroadcasts.delete(chatId);
    await bot.sendMessage(chatId, '❌ Broadcast annulé.');
    await sendAdminMenu(chatId);
    return;
  }

  // ── Super Admin callbacks ─────────────────────────────────────────────────

  if (data === 'superadmin_menu') {
    if (!isSuperAdmin(chatId)) return;
    await sendSuperAdminMenu(chatId);
    return;
  }

  if (data === 'sa_sources_config') {
    if (!isSuperAdmin(chatId)) return;
    const path = require('path');
    const fs   = require('fs');
    const file = path.join(__dirname, '..', 'sources.json');
    let sources = [];
    try { sources = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    if (!sources.length) {
      await bot.sendMessage(chatId, '⚙️ Aucune source externe configurée.\nUtilisez `node setup.js` pour en ajouter.',
        { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅️ Super Admin', callback_data: 'superadmin_menu' }]] } }
      );
      return;
    }
    const lines = sources.map(s => {
      const status = s.enabled ? '✅' : '⏸';
      const type   = s.type === 'rss' ? '📡 RSS' : '🌐 Web';
      return `${status} *${esc(s.name)}* — ${type}\n   \`${s.url.slice(0, 50)}\``;
    }).join('\n\n');
    const keyboard = sources.map(s => [{
      text: s.enabled ? `⏸ Désactiver ${s.name.slice(0, 20)}` : `▶️ Activer ${s.name.slice(0, 20)}`,
      callback_data: `sa_toggle_src|${s.name}`.slice(0, 64),
    }]);
    keyboard.push([{ text: '⬅️ Super Admin', callback_data: 'superadmin_menu' }]);
    await bot.sendMessage(chatId,
      `⚙️ *Sources externes* (${sources.length})\n\n${lines}`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: keyboard } }
    );
    return;
  }

  if (data.startsWith('sa_toggle_src|')) {
    if (!isSuperAdmin(chatId)) return;
    const path = require('path');
    const fs   = require('fs');
    const file = path.join(__dirname, '..', 'sources.json');
    const name = data.slice('sa_toggle_src|'.length);
    try {
      const sources = JSON.parse(fs.readFileSync(file, 'utf8'));
      const src = sources.find(s => s.name === name);
      if (src) {
        src.enabled = !src.enabled;
        fs.writeFileSync(file, JSON.stringify(sources, null, 2));
        await bot.sendMessage(chatId,
          `${src.enabled ? '✅' : '⏸'} Source *${esc(src.name)}* ${src.enabled ? 'activée' : 'désactivée'}.`,
          { parse_mode: 'Markdown' }
        );
      }
    } catch (err) {
      await bot.sendMessage(chatId, `❌ Erreur: ${err.message}`);
    }
    await handleCallback(chatId, 'sa_sources_config', messageId);
    return;
  }

  if (data === 'sa_purge_confirm') {
    if (!isSuperAdmin(chatId)) return;
    await bot.sendMessage(chatId,
      `🗑️ *Purger les anciennes offres*\n\nSupprime les offres de plus de 90 jours de la base de données.\n\n⚠️ Cette action est irréversible.`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
        [{ text: '✅ Confirmer la purge', callback_data: 'sa_purge_do' }],
        [{ text: '❌ Annuler',            callback_data: 'superadmin_menu' }],
      ]}}
    );
    return;
  }

  if (data === 'sa_purge_do') {
    if (!isSuperAdmin(chatId)) return;
    const count = _cb.onAdminPurgeOldJobs ? await _cb.onAdminPurgeOldJobs(90) : 0;
    await bot.sendMessage(chatId,
      `✅ *Purge effectuée* — ${count} offre(s) supprimée(s) (> 90 jours).`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅️ Super Admin', callback_data: 'superadmin_menu' }]] } }
    );
    return;
  }

  if (data === 'sa_restart_confirm') {
    if (!isSuperAdmin(chatId)) return;
    await bot.sendMessage(chatId,
      `🔁 *Redémarrer le bot ?*\n\nLe processus va s'arrêter. Il doit être lancé avec un gestionnaire de processus (PM2, systemd) pour redémarrer automatiquement.`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
        [{ text: '✅ Oui, redémarrer', callback_data: 'sa_restart_do' }],
        [{ text: '❌ Annuler',          callback_data: 'superadmin_menu' }],
      ]}}
    );
    return;
  }

  if (data === 'sa_restart_do') {
    if (!isSuperAdmin(chatId)) return;
    await bot.sendMessage(chatId, '🔁 Redémarrage en cours...');
    setTimeout(() => process.exit(0), 1000);
    return;
  }

  if (data === 'sa_system_config') {
    if (!isSuperAdmin(chatId)) return;
    const env = process.env;
    const mask = v => v ? v.slice(0, 4) + '****' + v.slice(-4) : '—';
    const lines = [
      `🤖 Modèle IA : \`claude-sonnet-4-6\``,
      `📱 WhatsApp  : \`${esc(env.WHATSAPP_GROUP_NAMES || env.WHATSAPP_GROUP_NAME || '—')}\``,
      `🔑 API Key   : \`${mask(env.ANTHROPIC_API_KEY)}\``,
      `🤖 TG Token  : \`${mask(env.TELEGRAM_TOKEN)}\``,
      `📧 Email     : \`${env.EMAIL_USER || '—'}\``,
      `📊 Score min : \`${env.SCORE_THRESHOLD || 60}\``,
      `✍️ Lettre    : \`${env.DRAFT_AUTO_THRESHOLD || 80}\``,
      `⏱ Polling   : \`${env.SOURCE_POLL_INTERVAL || 120} min\``,
      `⏰ Résumé   : \`${env.SUMMARY_HOUR || 20}h00\``,
      `🕒 Uptime    : \`${Math.floor(process.uptime() / 60)} min\``,
    ].join('\n');
    await bot.sendMessage(chatId,
      `🔍 *Configuration système*\n\n${lines}`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅️ Super Admin', callback_data: 'superadmin_menu' }]] } }
    );
    return;
  }

  if (data === 'admin_manage_admins') {
    if (!isSuperAdmin(chatId)) return;
    const users = _cb.onAdminUsers ? await _cb.onAdminUsers() : [];
    if (!users.length) {
      await bot.sendMessage(chatId, '👥 Aucun utilisateur inscrit.',
        { reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] } }
      );
      return;
    }
    const lines = users.map((u, i) => {
      const name = esc(u.nom || 'Anonyme');
      const badge = isSuperAdmin(u.telegram_chat_id) ? ' ⭐ Super-admin' : u.is_admin ? ' 👑 Admin' : '';
      return `${i + 1}. *${name}*${badge}`;
    }).join('\n');
    const keyboard = users
      .filter(u => !isSuperAdmin(u.telegram_chat_id))
      .map(u => {
        const name = (u.nom || 'Anonyme').slice(0, 20);
        return u.is_admin
          ? [{ text: `❌ Révoquer ${name}`, callback_data: `admin_revoke|${u.telegram_chat_id}` }]
          : [{ text: `➕ Promouvoir ${name}`, callback_data: `admin_promote|${u.telegram_chat_id}` }];
      });
    keyboard.push([{ text: '⬅️ Admin', callback_data: 'admin_menu' }]);
    await bot.sendMessage(chatId,
      `👑 *Gestion des admins*\n\n${lines}`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: keyboard } }
    );
    return;
  }

  if (data.startsWith('admin_promote|')) {
    if (!isSuperAdmin(chatId)) return;
    const targetId = data.slice('admin_promote|'.length);
    if (_cb.onAdminSetAdmin) await _cb.onAdminSetAdmin(targetId, true);
    adminIds.add(targetId);
    const user = _cb.getUser ? await _cb.getUser(targetId) : null;
    const name = user?.nom || targetId;
    await bot.sendMessage(chatId, `✅ *${esc(name)}* est maintenant admin.`, { parse_mode: 'Markdown' });
    try { await bot.sendMessage(targetId, '👑 *Vous avez été promu administrateur JobWatch.*\nTapez /admin pour accéder au panel.', { parse_mode: 'Markdown' }); } catch(e) {}
    await handleCallback(chatId, 'admin_manage_admins', messageId);
    return;
  }

  if (data.startsWith('admin_revoke|')) {
    if (!isSuperAdmin(chatId)) return;
    const targetId = data.slice('admin_revoke|'.length);
    if (_cb.onAdminSetAdmin) await _cb.onAdminSetAdmin(targetId, false);
    adminIds.delete(targetId);
    const user = _cb.getUser ? await _cb.getUser(targetId) : null;
    const name = user?.nom || targetId;
    await bot.sendMessage(chatId, `🚫 Droits admin révoqués pour *${esc(name)}*.`, { parse_mode: 'Markdown' });
    try { await bot.sendMessage(targetId, '🚫 Vos droits administrateur JobWatch ont été révoqués.'); } catch(e) {}
    await handleCallback(chatId, 'admin_manage_admins', messageId);
    return;
  }

  if (data === 'admin_groups') {
    if (!isAdmin(chatId)) return;
    try {
      const groups = _cb.onAdminListGroups ? await _cb.onAdminListGroups() : [];
      const configured = (process.env.WHATSAPP_GROUP_NAMES || process.env.WHATSAPP_GROUP_NAME || '')
        .split(',').map(g => g.trim()).filter(Boolean);
      if (!groups.length) {
        await bot.sendMessage(chatId, '⚠️ WhatsApp non connecté ou aucun groupe trouvé.',
          { reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] } }
        );
        return;
      }
      const lines = groups.map(g => {
        const isTarget = configured.includes(g.name) ? '✅' : '⬜';
        return `${isTarget} *${esc(g.name)}* (${g.participants || '?'} membres)`;
      }).join('\n');
      await bot.sendMessage(chatId,
        `📋 *Groupes WhatsApp accessibles*\n_✅ = groupe écouté par le bot_\n\n${lines}`,
        { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] } }
      );
    } catch (err) {
      await bot.sendMessage(chatId, `❌ Erreur: ${err.message}`);
    }
    return;
  }

  if (data === 'admin_sources') {
    if (!isAdmin(chatId)) return;
    const sources = _cb.onAdminSources ? await _cb.onAdminSources() : [];
    if (!sources.length) {
      await bot.sendMessage(chatId, '📡 Aucune offre enregistrée.',
        { reply_markup: { inline_keyboard: [[{ text: '⬅️ Admin', callback_data: 'admin_menu' }]] } }
      );
      return;
    }
    const lines = sources.map(s => {
      const last = s.last_seen ? s.last_seen.slice(0, 10) : '?';
      return `📡 *${esc(s.source_group)}*\n   💼 ${s.total} offres | 📅 Auj: ${s.today} | Sem: ${s.this_week} | Dernier: ${last}`;
    }).join('\n\n');
    const keyboard = sources.map(s => [{
      text: `📡 ${s.source_group} (${s.total})`,
      callback_data: `admin_src|${s.source_group}`.slice(0, 64),
    }]);
    keyboard.push([{ text: '⬅️ Admin', callback_data: 'admin_menu' }]);
    await bot.sendMessage(chatId,
      `📡 *Sources WhatsApp*\n\n${lines}`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: keyboard } }
    );
    return;
  }

  if (data.startsWith('admin_src|')) {
    if (!isAdmin(chatId)) return;
    const sourceGroup = data.slice('admin_src|'.length);
    const jobs = _cb.onAdminJobsBySource ? await _cb.onAdminJobsBySource(sourceGroup) : [];
    if (!jobs.length) {
      await bot.sendMessage(chatId, `📡 Aucune offre de *${esc(sourceGroup)}*.`,
        { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅️ Sources', callback_data: 'admin_sources' }]] } }
      );
      return;
    }
    const lines = jobs.map((j, i) => {
      const date = j.created_at ? j.created_at.slice(0, 10) : '?';
      const users = j.matched_users > 0 ? ` | 👥 ${j.matched_users}` : '';
      return `${i + 1}. *#${j.id}* ${esc(j.poste)} — ${esc(j.entreprise)}\n   📍 ${esc(j.lieu)} · ${esc(j.type_contrat)} · ${date}${users}`;
    }).join('\n\n');
    await bot.sendMessage(chatId,
      `📡 *${esc(sourceGroup)}* — ${jobs.length} dernière(s) offre(s)\n\n${lines}`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅️ Sources', callback_data: 'admin_sources' }]] } }
    );
    return;
  }

  // ── Callbacks utilisateurs ───────────────────────────────────────────────
  if (data === 'menu') {
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await sendMainMenu(chatId, user?.nom);

  } else if (data === 'profile') {
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    if (!user?.profile_json) {
      await bot.sendMessage(chatId,
        '⚠️ Vous n\'avez pas encore de profil. Envoyez votre CV en PDF pour commencer.',
        { reply_markup: { inline_keyboard: [[{ text: '📤 Envoyer mon CV', callback_data: 'upload_cv' }]] } }
      );
      return;
    }
    const statsResult = _cb.onStats ? await _cb.onStats(chatId) : { stats: {} };
    await sendProfileMenu(chatId, user, statsResult.stats);

  } else if (data === 'stats') {
    if (_cb.onStats) {
      const result = await _cb.onStats(chatId);
      await sendStatsMessage(chatId, result.stats, result.jobs);
    }

  } else if (data === 'jobs') {
    if (_cb.onJobs) {
      const jobs = await _cb.onJobs(chatId);
      await sendJobsList(chatId, jobs);
    }

  } else if (data === 'prefs') {
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await sendPrefsMenu(chatId, user);

  } else if (data.startsWith('threshold_set_')) {
    const threshold = parseInt(data.replace('threshold_set_', ''));
    if (_cb.onUpdateThreshold) await _cb.onUpdateThreshold(chatId, threshold);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await editPrefsMenu(chatId, messageId, user);

  } else if (data === 'lieux_input') {
    userStates.set(chatId, 'waiting_location');
    bot.sendMessage(chatId,
      '📍 Envoyez vos lieux préférés séparés par des virgules.\n_Ex: Abidjan, Paris, Remote_',
      { parse_mode: 'Markdown' }
    );

  } else if (data.startsWith('contrat_toggle_')) {
    const contrat = data.replace('contrat_toggle_', '');
    if (_cb.onToggleContrat) await _cb.onToggleContrat(chatId, contrat);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await editPrefsMenu(chatId, messageId, user);

  } else if (data === 'upload_cv') {
    const existingUser = _cb.getUser ? await _cb.getUser(chatId) : null;
    userStates.set(chatId, existingUser?.profile_json ? 'waiting_cv_update' : 'waiting_cv');
    bot.sendMessage(chatId,
      '📤 Envoyez votre *CV en PDF* dans cette conversation.\n_Je vais mettre à jour votre profil automatiquement._',
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '❌ Annuler', callback_data: 'menu' }]] } }
    );

  } else if (data.startsWith('draft_')) {
    const jobId = parseInt(data.replace('draft_', ''));
    await bot.sendMessage(chatId, `✏️ Génération du brouillon en cours...`);
    if (_cb.onDraft) {
      const emailContent = await _cb.onDraft(chatId, jobId);
      if (emailContent) {
        // Envoyer le contenu directement dans Telegram (découpé si > 4096 chars)
        const chunks = splitMessage(emailContent, 4000);
        for (const chunk of chunks) {
          await bot.sendMessage(chatId, `\`\`\`\n${chunk}\n\`\`\``, { parse_mode: 'Markdown' });
        }
        await bot.sendMessage(chatId, '✅ Brouillon généré ! Copiez et adaptez ce texte avant d\'envoyer.', {
          reply_markup: {
            inline_keyboard: [[
              { text: '✅ Marquer postulé', callback_data: `applied_${jobId}` },
              { text: '⬅️ Retour', callback_data: 'jobs' },
            ]],
          },
        });
      } else {
        await bot.sendMessage(chatId, '❌ Erreur lors de la génération du brouillon.');
      }
    }

  } else if (data.startsWith('applied_')) {
    const jobId = parseInt(data.replace('applied_', ''));
    if (_cb.onApplied) await _cb.onApplied(chatId, jobId);
    await bot.sendMessage(chatId, `✅ Offre #${jobId} marquée comme postulée !`);

  } else if (data === 'resume_alerts') {
    if (_cb.onResume) await _cb.onResume(chatId);
    await bot.sendMessage(chatId, '▶️ *Alertes réactivées !*', { parse_mode: 'Markdown' });
    const resumeUser = _cb.getUser ? await _cb.getUser(chatId) : null;
    await sendMainMenu(chatId, resumeUser?.nom);

  } else if (data === 'pause_7') {
    const pausedUntil = Math.floor(Date.now() / 1000) + 7 * 86400;
    if (_cb.onPause) await _cb.onPause(chatId, pausedUntil);
    const dateStr = new Date(pausedUntil * 1000).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    await bot.sendMessage(chatId,
      `⏸️ *Alertes suspendues 7 jours* (jusqu'au ${dateStr}).\nTapez /reprendre pour réactiver.`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '▶️ Reprendre', callback_data: 'resume_alerts' }]] } }
    );

  } else if (data.startsWith('feedback_pos_')) {
    const jobId = parseInt(data.replace('feedback_pos_', ''));
    if (_cb.onFeedback) await _cb.onFeedback(chatId, jobId, 'positive');
    await bot.sendMessage(chatId,
      '👍 *Merci !* Votre retour nous aide à mieux cibler vos prochaines offres.',
      { parse_mode: 'Markdown' }
    );

  } else if (data.startsWith('feedback_neg_')) {
    const jobId = parseInt(data.replace('feedback_neg_', ''));
    if (_cb.onFeedback) await _cb.onFeedback(chatId, jobId, 'negative');
    await bot.sendMessage(chatId,
      '👎 *Noté !* Nous améliorerons le ciblage de vos prochaines offres.',
      { parse_mode: 'Markdown' }
    );

  } else if (data.startsWith('view_')) {
    const jobId = parseInt(data.replace('view_', ''));
    if (_cb.onView) {
      const match = await _cb.onView(chatId, jobId);
      if (match) await sendJobDetail(chatId, match);
    }

  } else if (data.startsWith('sector_toggle_')) {
    const secteur = data.replace('sector_toggle_', '');
    if (_cb.onToggleSecteur) await _cb.onToggleSecteur(chatId, secteur);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await editPrefsMenu(chatId, messageId, user);

  } else if (data.startsWith('mode_travail_toggle_')) {
    const mode = data.replace('mode_travail_toggle_', '');
    if (_cb.onToggleModeTravail) await _cb.onToggleModeTravail(chatId, mode);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await editPrefsMenu(chatId, messageId, user);

  } else if (data.startsWith('niveau_poste_set_')) {
    const niveau = data.replace('niveau_poste_set_', '');
    if (_cb.onUpdateNiveauPoste) await _cb.onUpdateNiveauPoste(chatId, niveau);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await editPrefsMenu(chatId, messageId, user);

  } else if (data.startsWith('notif_mode_set_')) {
    const mode = data.replace('notif_mode_set_', '');
    if (_cb.onUpdateNotifMode) await _cb.onUpdateNotifMode(chatId, mode);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await editPrefsMenu(chatId, messageId, user);

  } else if (data === 'excl_keywords_input') {
    userStates.set(chatId, 'waiting_excluded_keywords');
    const existingUser = _cb.getUser ? await _cb.getUser(chatId) : null;
    const current = existingUser?.profile_json
      ? (JSON.parse(existingUser.profile_json).mots_cles_exclus || []).join(', ')
      : '';
    await bot.sendMessage(chatId,
      `🚫 *Mots-clés à exclure*\nTapez les mots-clés séparés par des virgules.\n_Envoyez un espace pour tout effacer._\n\nActuels: ${current || '_Aucun_'}`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '❌ Annuler', callback_data: 'prefs' }]] } }
    );

  } else if (data === 'silence_toggle') {
    if (_cb.onToggleSilenceHours) await _cb.onToggleSilenceHours(chatId);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await editPrefsMenu(chatId, messageId, user);

  } else if (data === 'weekly_digest_toggle') {
    if (_cb.onToggleWeeklyDigest) await _cb.onToggleWeeklyDigest(chatId);
    const user = _cb.getUser ? await _cb.getUser(chatId) : null;
    await editPrefsMenu(chatId, messageId, user);
  }
}

// ─── Messages ─────────────────────────────────────────────────────────────────

async function sendStatsMessage(chatId, stats, jobs) {
  if (!bot) return;

  const topJobs = (jobs || []).slice(0, 5)
    .map((j, i) => `${i + 1}. *${esc(j.poste)}* — ${j.pertinence_score}/100${j.applied_at ? ' ✅' : ''}`)
    .join('\n');

  const message =
    `📊 *Mes statistiques JobWatch*\n\n` +
    `💼 Offres reçues: ${stats.total_jobs}\n` +
    `📅 Aujourd'hui: ${stats.jobs_today}\n` +
    `⭐ Score moyen: ${stats.avg_score}/100\n` +
    `✅ Candidatures envoyées: ${stats.applied}\n\n` +
    `🏆 *Dernières offres:*\n${topJobs || '_Aucune offre pour le moment_'}`;

  await bot.sendMessage(chatId, message, {
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [[
        { text: '💼 Voir les offres', callback_data: 'jobs' },
        { text: '🏠 Menu', callback_data: 'menu' },
      ]],
    },
  });
}

async function sendJobsList(chatId, jobs) {
  if (!jobs || jobs.length === 0) {
    bot.sendMessage(chatId,
      '📭 Aucune offre pour votre profil pour le moment.\n_Le bot surveille le groupe WhatsApp en continu._',
      { parse_mode: 'Markdown' }
    );
    return;
  }

  const lines = jobs.slice(0, 10).map((j) => {
    const emoji = j.pertinence_score >= 85 ? '🔥' : j.pertinence_score >= 70 ? '⭐' : '📌';
    const applied = j.applied_at ? ' ✅' : '';
    const poste = (j.poste || '?').slice(0, 40);
    const entreprise = j.entreprise && j.entreprise !== 'Non précisé' ? ` · _${esc(j.entreprise.slice(0, 25))}_` : '';
    return `${emoji} *#${j.job_id}* ${esc(poste)}${entreprise} — ${j.pertinence_score}/100${applied}`;
  });

  const keyboard = jobs.slice(0, 8).map(j => {
    const poste = (j.poste || '?').slice(0, 28);
    const entreprise = j.entreprise && j.entreprise !== 'Non précisé' ? ` (${j.entreprise.slice(0, 15)})` : '';
    return [{ text: `#${j.job_id} ${poste}${entreprise}`, callback_data: `view_${j.job_id}` }];
  });
  keyboard.push([{ text: '🏠 Menu', callback_data: 'menu' }]);

  await bot.sendMessage(chatId, `💼 *Vos offres:*\n\n${lines.join('\n')}`, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function sendJobDetail(chatId, match) {
  const message =
    `📋 *Offre #${match.job_id}*\n\n` +
    `🏢 *Poste:* ${esc(match.poste)}\n` +
    `🏭 *Entreprise:* ${esc(match.entreprise)}\n` +
    `📍 *Lieu:* ${esc(match.lieu)}\n` +
    `📋 *Contrat:* ${esc(match.type_contrat)}\n` +
    `⏰ *Deadline:* ${esc(match.deadline)}\n` +
    `📧 *Contact:* ${esc(match.contact)}\n` +
    `🎯 *Score:* ${match.pertinence_score}/100\n\n` +
    `💬 _${esc(match.resume)}_` +
    (match.applied_at ? '\n\n✅ _Candidature envoyée_' : '');

  const buttons = [];
  if (!match.applied_at) {
    buttons.push([
      { text: '✉️ Générer brouillon', callback_data: `draft_${match.job_id}` },
      { text: '✅ Marquer postulé', callback_data: `applied_${match.job_id}` },
    ]);
  }
  buttons.push([{ text: '⬅️ Retour aux offres', callback_data: 'jobs' }]);

  await bot.sendMessage(chatId, message, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: buttons },
  });
}

// ─── Notifications ────────────────────────────────────────────────────────────

/**
 * Envoie une notification personnalisée à un utilisateur spécifique.
 */
async function notifyUserJob(chatId, job, match) {
  if (!bot) return false;

  const scoreEmoji = match.pertinence_score >= 85 ? '🔥' : match.pertinence_score >= 70 ? '⭐' : '📌';

  const message =
    `${scoreEmoji} *Nouvelle offre pour vous* — ${match.pertinence_score}/100\n\n` +
    `🏢 *Poste:* ${esc(job.poste)}\n` +
    `🏭 *Entreprise:* ${esc(job.entreprise)}\n` +
    `📍 *Lieu:* ${esc(job.lieu)}\n` +
    `📋 *Contrat:* ${esc(job.type_contrat)}\n` +
    `⏰ *Deadline:* ${esc(job.deadline)}\n` +
    `📧 *Contact:* ${esc(job.contact)}\n\n` +
    `💬 _${esc(job.resume)}_\n\n` +
    `✅ *Pourquoi:* ${esc(match.raison_score)}`;

  try {
    await bot.sendMessage(chatId, message, {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✉️ Générer brouillon', callback_data: `draft_${job.id}` },
            { text: '✅ Marquer postulé', callback_data: `applied_${job.id}` },
          ],
          [
            { text: '🔍 Voir détails', callback_data: `view_${job.id}` },
            { text: '📊 Mes stats', callback_data: 'stats' },
          ],
          [
            { text: '👍 Pertinent', callback_data: `feedback_pos_${job.id}` },
            { text: '👎 Hors sujet', callback_data: `feedback_neg_${job.id}` },
          ],
        ],
      },
    });
    return true;
  } catch (err) {
    console.error(`[Notifier] Erreur notification user ${chatId}:`, err.message);
    return false;
  }
}

/**
 * Compat mono-user — délégue vers notifyUserJob avec l'admin chat_id
 */
async function notifyJob(job) {
  if (!ADMIN_CHAT_ID) return false;
  return notifyUserJob(ADMIN_CHAT_ID, job, {
    pertinence_score: job.pertinence_score || 0,
    raison_score: job.raison_score || '',
  });
}

async function sendDailySummary(stats, jobs) {
  if (!bot || !ADMIN_CHAT_ID) return;
  await sendStatsMessage(ADMIN_CHAT_ID, stats, jobs);
}

async function sendWeeklyDigest(chatId, stats, topJobs) {
  if (!bot) return;
  const { total_week, applied_week } = stats;

  if (total_week === 0) return; // Pas d'offres cette semaine → pas de message

  const jobLines = (topJobs || []).map((j, i) => {
    const emoji = j.pertinence_score >= 85 ? '🔥' : j.pertinence_score >= 70 ? '⭐' : '📌';
    const applied = j.applied_at ? ' ✅' : '';
    return `${i + 1}. ${emoji} *${j.pertinence_score}/100* — ${esc(j.poste)} · ${esc(j.entreprise)}${applied}`;
  }).join('\n');

  const message =
    `📊 *Votre semaine JobWatch*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n\n` +
    `📥 *${total_week}* offre${total_week > 1 ? 's' : ''} analysée${total_week > 1 ? 's' : ''} pour vous\n` +
    `✅ *${applied_week}* candidature${applied_week > 1 ? 's' : ''} envoyée${applied_week > 1 ? 's' : ''}\n\n` +
    (jobLines ? `🏆 *Top offres de la semaine :*\n${jobLines}\n\n` : '') +
    `Bonne semaine ! 🚀`;

  try {
    await bot.sendMessage(chatId, message, {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[
          { text: '💼 Voir mes offres', callback_data: 'jobs' },
          { text: '⚙️ Préférences', callback_data: 'prefs' },
        ]],
      },
    });
  } catch (err) {
    console.error(`[Notifier] Erreur résumé hebdo user ${chatId}:`, err.message);
  }
}

async function sendStatus(text) {
  if (!bot || !ADMIN_CHAT_ID) return;
  try {
    await bot.sendMessage(ADMIN_CHAT_ID, text, { parse_mode: 'Markdown' });
  } catch (err) {
    console.error('[Notifier] Erreur statut:', err.message);
  }
}

// ─── Utilitaires ──────────────────────────────────────────────────────────────

function downloadTelegramFile(filePath) {
  return new Promise((resolve, reject) => {
    const url = `https://api.telegram.org/file/bot${process.env.TELEGRAM_TOKEN}/${filePath}`;
    https.get(url, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function esc(text) {
  if (!text) return 'Non précisé';
  // Markdown v1 : seuls _ et * doivent être échappés pour éviter la mise en forme non voulue
  return String(text).replace(/[_*`[]/g, '\\$&');
}

function splitMessage(text, maxLen) {
  const chunks = [];
  let i = 0;
  while (i < text.length) {
    chunks.push(text.slice(i, i + maxLen));
    i += maxLen;
  }
  return chunks;
}

module.exports = { init, notifyJob, notifyUserJob, sendDailySummary, sendWeeklyDigest, sendStatus };
