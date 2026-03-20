const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, '..', 'jobs.db');
const db = new Database(DB_PATH);

// Initialisation du schéma
db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    poste         TEXT,
    entreprise    TEXT,
    lieu          TEXT,
    type_contrat  TEXT,
    deadline      TEXT,
    contact       TEXT,
    resume        TEXT,
    pertinence_score INTEGER DEFAULT 0,
    raison_score  TEXT,
    message_original TEXT,
    draft_path    TEXT,
    notified      INTEGER DEFAULT 0,
    created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS raw_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    content    TEXT,
    sender     TEXT,
    timestamp  INTEGER,
    is_job     INTEGER DEFAULT 0,
    processed  INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS users (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_chat_id  TEXT UNIQUE NOT NULL,
    nom               TEXT,
    email             TEXT,
    profile_json      TEXT,
    cv_text           TEXT,
    score_threshold   INTEGER DEFAULT 60,
    actif             INTEGER DEFAULT 1,
    created_at        DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS user_job_matches (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER NOT NULL,
    job_id           INTEGER NOT NULL,
    pertinence_score INTEGER DEFAULT 0,
    raison_score     TEXT,
    notified         INTEGER DEFAULT 0,
    applied_at       DATETIME,
    draft_path       TEXT,
    created_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, job_id)
  );
`);

// Migrations pour tables existantes
try { db.exec(`ALTER TABLE jobs ADD COLUMN applied_at DATETIME`); } catch(e) {}
try { db.exec(`ALTER TABLE users ADD COLUMN paused_until INTEGER`); } catch(e) {}
try { db.exec(`ALTER TABLE user_job_matches ADD COLUMN feedback TEXT`); } catch(e) {}
try { db.exec(`ALTER TABLE user_job_matches ADD COLUMN feedback_at INTEGER`); } catch(e) {}
try { db.exec(`ALTER TABLE jobs ADD COLUMN source_group TEXT`); } catch(e) {}
try { db.exec(`ALTER TABLE users ADD COLUMN is_admin INTEGER DEFAULT 0`); } catch(e) {}

/**
 * Sauvegarde un message brut reçu de WhatsApp
 */
function saveRawMessage(content, sender, timestamp) {
  const stmt = db.prepare(`
    INSERT INTO raw_messages (content, sender, timestamp)
    VALUES (?, ?, ?)
  `);
  const result = stmt.run(content, sender, timestamp);
  return result.lastInsertRowid;
}

/**
 * Marque un message brut comme traité
 */
function markMessageProcessed(id, isJob) {
  db.prepare(`UPDATE raw_messages SET processed = 1, is_job = ? WHERE id = ?`)
    .run(isJob ? 1 : 0, id);
}

/**
 * Sauvegarde une offre d'emploi extraite
 */
function saveJob(job, originalMessage, sourceGroup) {
  const stmt = db.prepare(`
    INSERT INTO jobs
      (poste, entreprise, lieu, type_contrat, deadline, contact, resume, pertinence_score, raison_score, message_original, source_group)
    VALUES
      (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(
    job.poste        || 'Non précisé',
    job.entreprise   || 'Non précisé',
    job.lieu         || 'Non précisé',
    job.type_contrat || 'Non précisé',
    job.deadline     || 'Non précisé',
    job.contact      || 'Non précisé',
    job.resume       || '',
    job.pertinence_score || 0,
    job.raison_score || '',
    originalMessage,
    sourceGroup      || null
  );
  return result.lastInsertRowid;
}

/**
 * Met à jour le chemin du brouillon de candidature
 */
function updateDraftPath(jobId, draftPath) {
  db.prepare(`UPDATE jobs SET draft_path = ? WHERE id = ?`).run(draftPath, jobId);
}

/**
 * Marque une offre comme notifiée
 */
function markNotified(jobId) {
  db.prepare(`UPDATE jobs SET notified = 1 WHERE id = ?`).run(jobId);
}

/**
 * Récupère les offres non encore notifiées au-dessus d'un seuil
 */
function getPendingNotifications(minScore = 0) {
  return db.prepare(`
    SELECT * FROM jobs WHERE notified = 0 AND pertinence_score >= ?
    ORDER BY pertinence_score DESC
  `).all(minScore);
}

/**
 * Récupère toutes les offres (pour affichage)
 */
function getAllJobs(limit = 50) {
  return db.prepare(`
    SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?
  `).all(limit);
}

/**
 * Stats rapides
 */
function getStats() {
  return {
    total_messages: db.prepare(`SELECT COUNT(*) as c FROM raw_messages`).get().c,
    total_jobs:     db.prepare(`SELECT COUNT(*) as c FROM jobs`).get().c,
    jobs_today:     db.prepare(`SELECT COUNT(*) as c FROM jobs WHERE date(created_at) = date('now')`).get().c,
    avg_score:      db.prepare(`SELECT ROUND(AVG(pertinence_score),1) as a FROM jobs`).get().a || 0,
  };
}

/**
 * Marque une offre comme postulée (compat mono-user)
 */
function markApplied(jobId) {
  db.prepare(`UPDATE jobs SET applied_at = CURRENT_TIMESTAMP WHERE id = ?`).run(jobId);
}

/**
 * Récupère une offre par son ID
 */
function getJobById(jobId) {
  return db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId);
}

// ─── Gestion multi-utilisateurs ───────────────────────────────────────────────

function createOrGetUser(chatId) {
  db.prepare(`INSERT OR IGNORE INTO users (telegram_chat_id) VALUES (?)`).run(String(chatId));
  return db.prepare(`SELECT * FROM users WHERE telegram_chat_id = ?`).get(String(chatId));
}

function updateUserProfile(chatId, profileData, cvText) {
  db.prepare(`
    UPDATE users SET nom = ?, email = ?, profile_json = ?, cv_text = ? WHERE telegram_chat_id = ?
  `).run(
    profileData.nom || null,
    profileData.email || null,
    JSON.stringify(profileData),
    cvText || null,
    String(chatId)
  );
}

function getUserByChatId(chatId) {
  return db.prepare(`SELECT * FROM users WHERE telegram_chat_id = ?`).get(String(chatId));
}

function getAllActiveUsers() {
  return db.prepare(`
    SELECT * FROM users
    WHERE actif = 1 AND profile_json IS NOT NULL
    AND (paused_until IS NULL OR paused_until < ?)
  `).all(Math.floor(Date.now() / 1000));
}

function getAllRegisteredChatIds() {
  return db.prepare(`SELECT telegram_chat_id FROM users WHERE actif = 1 AND profile_json IS NOT NULL`)
    .all().map(u => u.telegram_chat_id);
}

function setUserPause(chatId, pausedUntil) {
  db.prepare(`UPDATE users SET paused_until = ? WHERE telegram_chat_id = ?`).run(pausedUntil, String(chatId));
}

function clearUserPause(chatId) {
  db.prepare(`UPDATE users SET paused_until = NULL WHERE telegram_chat_id = ?`).run(String(chatId));
}

function setJobFeedback(userId, jobId, feedback) {
  db.prepare(`
    UPDATE user_job_matches SET feedback = ?, feedback_at = ?
    WHERE user_id = ? AND job_id = ?
  `).run(feedback, Math.floor(Date.now() / 1000), userId, jobId);
}

function getTopJobsThisWeek(userId, limit = 5) {
  return db.prepare(`
    SELECT m.pertinence_score, m.applied_at, j.poste, j.entreprise, j.lieu, j.type_contrat
    FROM user_job_matches m
    JOIN jobs j ON j.id = m.job_id
    WHERE m.user_id = ? AND m.created_at > datetime('now', '-7 days')
    ORDER BY m.pertinence_score DESC LIMIT ?
  `).all(userId, limit);
}

function getWeeklyStatsForUser(userId) {
  return {
    total_week: db.prepare(`
      SELECT COUNT(*) as c FROM user_job_matches
      WHERE user_id = ? AND created_at > datetime('now', '-7 days')
    `).get(userId).c,
    applied_week: db.prepare(`
      SELECT COUNT(*) as c FROM user_job_matches
      WHERE user_id = ? AND applied_at IS NOT NULL AND created_at > datetime('now', '-7 days')
    `).get(userId).c,
  };
}

function saveUserJobMatch(userId, jobId, score, raison) {
  db.prepare(`
    INSERT OR IGNORE INTO user_job_matches (user_id, job_id, pertinence_score, raison_score)
    VALUES (?, ?, ?, ?)
  `).run(userId, jobId, score, raison || '');
}

function markUserJobNotified(userId, jobId) {
  db.prepare(`UPDATE user_job_matches SET notified = 1 WHERE user_id = ? AND job_id = ?`).run(userId, jobId);
}

function markUserJobApplied(userId, jobId) {
  db.prepare(`UPDATE user_job_matches SET applied_at = CURRENT_TIMESTAMP WHERE user_id = ? AND job_id = ?`).run(userId, jobId);
}

function updateUserJobDraft(userId, jobId, draftPath) {
  db.prepare(`UPDATE user_job_matches SET draft_path = ? WHERE user_id = ? AND job_id = ?`).run(draftPath, userId, jobId);
}

function getUserJobMatch(userId, jobId) {
  return db.prepare(`
    SELECT m.*, j.poste, j.entreprise, j.lieu, j.type_contrat, j.deadline, j.contact, j.resume, j.message_original
    FROM user_job_matches m
    JOIN jobs j ON j.id = m.job_id
    WHERE m.user_id = ? AND m.job_id = ?
  `).get(userId, jobId);
}

function getUserJobs(userId, limit = 10) {
  return db.prepare(`
    SELECT m.*, j.poste, j.entreprise, j.lieu, j.type_contrat, j.deadline, j.contact, j.resume
    FROM user_job_matches m
    JOIN jobs j ON j.id = m.job_id
    WHERE m.user_id = ?
    ORDER BY m.created_at DESC LIMIT ?
  `).all(userId, limit);
}

function getAllUsersDetailed() {
  return db.prepare(`
    SELECT u.*,
      COUNT(m.id) as total_matches,
      SUM(CASE WHEN m.applied_at IS NOT NULL THEN 1 ELSE 0 END) as applied_count
    FROM users u
    LEFT JOIN user_job_matches m ON m.user_id = u.id
    GROUP BY u.id
    ORDER BY u.created_at DESC
  `).all();
}

function updateUserThreshold(chatId, threshold) {
  db.prepare(`UPDATE users SET score_threshold = ? WHERE telegram_chat_id = ?`).run(threshold, String(chatId));
}

function updateUserLieux(chatId, lieux) {
  const user = getUserByChatId(chatId);
  if (!user?.profile_json) return;
  const profile = JSON.parse(user.profile_json);
  profile.lieux_acceptes = lieux;
  db.prepare(`UPDATE users SET profile_json = ? WHERE telegram_chat_id = ?`).run(JSON.stringify(profile), String(chatId));
}

function toggleUserContrat(chatId, contrat) {
  const user = getUserByChatId(chatId);
  if (!user?.profile_json) return;
  const profile = JSON.parse(user.profile_json);
  const contrats = profile.contrats_recherches || [];
  const idx = contrats.indexOf(contrat);
  if (idx === -1) contrats.push(contrat);
  else contrats.splice(idx, 1);
  profile.contrats_recherches = contrats;
  db.prepare(`UPDATE users SET profile_json = ? WHERE telegram_chat_id = ?`).run(JSON.stringify(profile), String(chatId));
}

// ─── Préférences étendues ─────────────────────────────────────────────────────

function _updateProfileField(chatId, updater) {
  const user = getUserByChatId(chatId);
  if (!user?.profile_json) return;
  const profile = JSON.parse(user.profile_json);
  updater(profile);
  db.prepare(`UPDATE users SET profile_json = ? WHERE telegram_chat_id = ?`).run(JSON.stringify(profile), String(chatId));
}

function toggleUserSecteur(chatId, secteur) {
  _updateProfileField(chatId, profile => {
    const list = profile.secteurs_preferes || [];
    const idx = list.indexOf(secteur);
    if (idx === -1) list.push(secteur);
    else list.splice(idx, 1);
    profile.secteurs_preferes = list;
  });
}

function toggleUserModeTravail(chatId, mode) {
  _updateProfileField(chatId, profile => {
    const list = profile.modes_travail || [];
    const idx = list.indexOf(mode);
    if (idx === -1) list.push(mode);
    else list.splice(idx, 1);
    profile.modes_travail = list;
  });
}

function updateUserNiveauPoste(chatId, niveau) {
  _updateProfileField(chatId, profile => {
    profile.niveau_poste = niveau;
  });
}

function updateUserMotsClesExclus(chatId, motsCles) {
  _updateProfileField(chatId, profile => {
    profile.mots_cles_exclus = motsCles;
  });
}

function toggleUserSilenceHours(chatId) {
  _updateProfileField(chatId, profile => {
    profile.silence_actif = !profile.silence_actif;
  });
}

function updateUserNotifMode(chatId, mode) {
  _updateProfileField(chatId, profile => {
    profile.notif_mode = mode;
  });
}

function toggleUserWeeklyDigest(chatId) {
  _updateProfileField(chatId, profile => {
    profile.weekly_digest_enabled = !profile.weekly_digest_enabled;
  });
}

function findSimilarJob(poste, entreprise, contact) {
  if (contact && contact !== 'Non précisé') {
    const found = db.prepare(`
      SELECT id FROM jobs WHERE contact = ? AND poste = ?
      AND created_at > datetime('now', '-7 days') LIMIT 1
    `).get(contact, poste);
    if (found) return found;
  }
  if (poste && entreprise && entreprise !== 'Non précisé') {
    const found = db.prepare(`
      SELECT id FROM jobs WHERE poste = ? AND entreprise = ?
      AND created_at > datetime('now', '-7 days') LIMIT 1
    `).get(poste, entreprise);
    if (found) return found;
  }
  return null;
}

/**
 * Stats par groupe source (pour le menu admin)
 */
function setUserAdmin(chatId, isAdmin) {
  db.prepare(`UPDATE users SET is_admin = ? WHERE telegram_chat_id = ?`).run(isAdmin ? 1 : 0, String(chatId));
}

function getAllAdminChatIds() {
  return db.prepare(`SELECT telegram_chat_id FROM users WHERE is_admin = 1`).all().map(u => u.telegram_chat_id);
}

function getJobSourceStats() {
  return db.prepare(`
    SELECT
      COALESCE(source_group, 'Inconnu') as source_group,
      COUNT(*) as total,
      SUM(CASE WHEN date(created_at) = date('now') THEN 1 ELSE 0 END) as today,
      SUM(CASE WHEN created_at > datetime('now', '-7 days') THEN 1 ELSE 0 END) as this_week,
      MAX(created_at) as last_seen
    FROM jobs
    GROUP BY source_group
    ORDER BY total DESC
  `).all();
}

/**
 * Liste des offres d'un groupe source spécifique
 */
function getJobsBySource(sourceGroup, limit = 10) {
  return db.prepare(`
    SELECT id, poste, entreprise, lieu, type_contrat, created_at,
      (SELECT COUNT(*) FROM user_job_matches m WHERE m.job_id = jobs.id) as matched_users
    FROM jobs
    WHERE COALESCE(source_group, 'Inconnu') = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(sourceGroup, limit);
}

function getUserStats(userId) {
  return {
    total_jobs:   db.prepare(`SELECT COUNT(*) as c FROM user_job_matches WHERE user_id = ?`).get(userId).c,
    jobs_today:   db.prepare(`SELECT COUNT(*) as c FROM user_job_matches WHERE user_id = ? AND date(created_at) = date('now')`).get(userId).c,
    avg_score:    db.prepare(`SELECT ROUND(AVG(pertinence_score),1) as a FROM user_job_matches WHERE user_id = ?`).get(userId).a || 0,
    applied:      db.prepare(`SELECT COUNT(*) as c FROM user_job_matches WHERE user_id = ? AND applied_at IS NOT NULL`).get(userId).c,
  };
}

/**
 * Purge les offres et messages bruts de plus de N jours.
 * Retourne le nombre d'offres supprimées.
 */
function purgeOldJobs(days = 90) {
  const cutoff = `datetime('now', '-${parseInt(days)} days')`;
  // Supprimer d'abord les matches liés aux vieilles offres
  db.prepare(`DELETE FROM user_job_matches WHERE job_id IN (SELECT id FROM jobs WHERE created_at < ${cutoff})`).run();
  const result = db.prepare(`DELETE FROM jobs WHERE created_at < ${cutoff}`).run();
  // Purger aussi les messages bruts anciens
  db.prepare(`DELETE FROM raw_messages WHERE created_at < ${cutoff}`).run();
  return result.changes;
}

function getTotalStats() {
  return {
    total_messages: db.prepare(`SELECT COUNT(*) as c FROM raw_messages`).get().c,
    total_jobs:     db.prepare(`SELECT COUNT(*) as c FROM jobs`).get().c,
    total_users:    db.prepare(`SELECT COUNT(*) as c FROM users WHERE actif = 1`).get().c,
    jobs_today:     db.prepare(`SELECT COUNT(*) as c FROM jobs WHERE date(created_at) = date('now')`).get().c,
  };
}

module.exports = {
  // Messages bruts
  saveRawMessage,
  markMessageProcessed,
  // Offres
  saveJob,
  updateDraftPath,
  markNotified,
  markApplied,
  getJobById,
  getPendingNotifications,
  getAllJobs,
  getStats,
  getTotalStats,
  // Multi-utilisateurs
  createOrGetUser,
  updateUserProfile,
  getUserByChatId,
  getAllActiveUsers,
  saveUserJobMatch,
  markUserJobNotified,
  markUserJobApplied,
  updateUserJobDraft,
  getUserJobMatch,
  getUserJobs,
  getUserStats,
  updateUserThreshold,
  updateUserLieux,
  toggleUserContrat,
  findSimilarJob,
  getAllUsersDetailed,
  getAllRegisteredChatIds,
  setUserPause,
  clearUserPause,
  setJobFeedback,
  getTopJobsThisWeek,
  getWeeklyStatsForUser,
  getJobSourceStats,
  getJobsBySource,
  purgeOldJobs,
  setUserAdmin,
  getAllAdminChatIds,
  toggleUserSecteur,
  toggleUserModeTravail,
  updateUserNiveauPoste,
  updateUserMotsClesExclus,
  toggleUserSilenceHours,
  updateUserNotifMode,
  toggleUserWeeklyDigest,
};
