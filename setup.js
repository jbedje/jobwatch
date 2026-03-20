#!/usr/bin/env node
/**
 * setup.js — Assistant de configuration interactif de JobWatch
 *
 * Utilisation : node setup.js
 *
 * Lit la configuration existante (.env, sources.json),
 * affiche un menu, et permet de modifier chaque section.
 */

const readline = require('readline');
const fs       = require('fs');
const path     = require('path');

const ENV_FILE     = path.join(__dirname, '.env');
const SOURCES_FILE = path.join(__dirname, 'sources.json');

// ── Couleurs ANSI ──────────────────────────────────────────────────────────────
const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  cyan:   '\x1b[36m',
  red:    '\x1b[31m',
  blue:   '\x1b[34m',
  white:  '\x1b[37m',
};

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

// Rôle de la session courante : 'superadmin' | 'admin' | null
let sessionRole = null;

// ── Helpers ────────────────────────────────────────────────────────────────────

function ask(question) {
  return new Promise(resolve => rl.question(question, answer => resolve(answer.trim())));
}

/** Saisie masquée (mot de passe) */
function askSecret(prompt) {
  return new Promise(resolve => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let input = '';
    stdin.on('data', function handler(ch) {
      if (ch === '\r' || ch === '\n') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', handler);
        process.stdout.write('\n');
        resolve(input);
      } else if (ch === '\u0003') { // Ctrl+C
        process.exit();
      } else if (ch === '\u007f' || ch === '\b') { // Backspace
        if (input.length > 0) {
          input = input.slice(0, -1);
          process.stdout.write('\b \b');
        }
      } else {
        input += ch;
        process.stdout.write('*');
      }
    });
  });
}

function print(msg = '') { console.log(msg); }
function bold(s)  { return `${C.bold}${s}${C.reset}`; }
function green(s) { return `${C.green}${s}${C.reset}`; }
function yellow(s){ return `${C.yellow}${s}${C.reset}`; }
function cyan(s)  { return `${C.cyan}${s}${C.reset}`; }
function red(s)   { return `${C.red}${s}${C.reset}`; }
function dim(s)   { return `${C.dim}${s}${C.reset}`; }

function mask(value) {
  if (!value || value.length < 8) return value || '';
  return value.slice(0, 4) + '****' + value.slice(-4);
}

// ── Lecture / écriture .env ───────────────────────────────────────────────────

function readEnv() {
  const env = {};
  if (!fs.existsSync(ENV_FILE)) return env;
  const lines = fs.readFileSync(ENV_FILE, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    env[key] = val;
  }
  return env;
}

function writeEnv(env) {
  // Lire le fichier existant pour préserver les commentaires
  let lines = [];
  if (fs.existsSync(ENV_FILE)) {
    lines = fs.readFileSync(ENV_FILE, 'utf8').split('\n');
  }

  const written = new Set();

  // Mettre à jour les valeurs existantes
  const updated = lines.map(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eq = trimmed.indexOf('=');
    if (eq === -1) return line;
    const key = trimmed.slice(0, eq).trim();
    if (key in env) {
      written.add(key);
      return `${key}=${env[key]}`;
    }
    return line;
  });

  // Ajouter les nouvelles clés à la fin
  const newKeys = Object.keys(env).filter(k => !written.has(k));
  if (newKeys.length > 0) {
    updated.push('');
    updated.push('# ── Nouvelles clés ajoutées par setup.js ──────────────────');
    for (const k of newKeys) {
      updated.push(`${k}=${env[k]}`);
    }
  }

  fs.writeFileSync(ENV_FILE, updated.join('\n'), 'utf8');
}

// ── Lecture / écriture sources.json ──────────────────────────────────────────

const DEFAULT_SOURCES = [
  { name: 'AfDB Vacancies',       type: 'rss',    url: 'https://www.afdb.org/en/about-us/careers/current-vacancies/rss',             enabled: true  },
  { name: 'AfDB Consultants',     type: 'rss',    url: 'https://www.afdb.org/en/about-us/careers/current-vacancies/consultants/rss', enabled: true  },
  { name: 'BCEAO Portal',         type: 'scrape', url: 'https://bceao2.tzportal.io',        enabled: true  },
  { name: 'AfricaRice Vacancies', type: 'scrape', url: 'https://vacancies.africarice.org',  enabled: true  },
  { name: 'Mansa Bank',           type: 'scrape', url: 'https://mansabank.com/recrutement', enabled: true  },
];

function readSources() {
  if (fs.existsSync(SOURCES_FILE)) {
    try { return JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8')); } catch {}
  }
  return [...DEFAULT_SOURCES];
}

function writeSources(sources) {
  fs.writeFileSync(SOURCES_FILE, JSON.stringify(sources, null, 2), 'utf8');
}

// ── Affichage du statut ────────────────────────────────────────────────────────

function showStatus(env, sources) {
  print();
  print(bold('═══════════════════════════════════════════════════════'));
  print(bold('              CONFIGURATION JOBWATCH                  '));
  print(bold('═══════════════════════════════════════════════════════'));
  print();

  // Section 1 — Anthropic
  const hasAI = env.ANTHROPIC_API_KEY && !env.ANTHROPIC_API_KEY.includes('VOTRE_CLE');
  print(bold('1. Intelligence Artificielle (Claude)'));
  print(`   Clé API Anthropic : ${hasAI ? green('✓ ' + mask(env.ANTHROPIC_API_KEY)) : red('✗ Non configurée')}`);
  print();

  // Section 2 — WhatsApp
  const groups = (env.WHATSAPP_GROUP_NAMES || env.WHATSAPP_GROUP_NAME || '').split(',').map(s => s.trim()).filter(Boolean);
  print(bold('2. WhatsApp'));
  if (groups.length > 0) {
    print(`   Groupes surveillés : ${green('✓')} ${groups.map(g => cyan(g)).join(', ')}`);
  } else {
    print(`   Groupes surveillés : ${red('✗ Aucun groupe configuré')}`);
  }
  print();

  // Section 3 — Telegram
  const hasToken = env.TELEGRAM_TOKEN && !env.TELEGRAM_TOKEN.includes('VOTRE_TOKEN');
  print(bold('3. Telegram (notifications)'));
  print(`   Token bot  : ${hasToken ? green('✓ ' + mask(env.TELEGRAM_TOKEN)) : red('✗ Non configuré')}`);
  print(`   Admin ID   : ${env.TELEGRAM_CHAT_ID ? green('✓ ' + env.TELEGRAM_CHAT_ID) : yellow('⚠ Non défini')}`);
  print();

  // Section 4 — Email LinkedIn
  const hasEmail = env.EMAIL_USER && env.EMAIL_PASSWORD;
  print(bold('4. Alertes email LinkedIn (optionnel)'));
  if (hasEmail) {
    print(`   Email : ${green('✓ ' + env.EMAIL_USER)}`);
    print(`   Hôte  : ${env.EMAIL_HOST || 'imap.gmail.com'}`);
  } else {
    print(`   ${dim('Non configuré — les alertes LinkedIn email seront ignorées')}`);
  }
  print();

  // Section 5 — Sources externes
  print(bold('5. Sources externes (RSS + scraping)'));
  if (sources.length === 0) {
    print(`   ${dim('Aucune source configurée')}`);
  } else {
    for (const s of sources) {
      const status = s.enabled ? green('✓') : dim('○');
      const type   = s.type === 'rss' ? cyan('[RSS]   ') : yellow('[Scrape]');
      print(`   ${status} ${type} ${s.name.padEnd(25)} ${dim(s.url.slice(0, 50))}`);
    }
  }
  print();

  // Section 6 — Paramètres
  print(bold('6. Paramètres de filtrage'));
  print(`   Score minimum global   : ${cyan(env.SCORE_THRESHOLD || '60')}/100 (en dessous : non sauvegardé)`);
  print(`   Seuil lettre auto      : ${cyan(env.DRAFT_AUTO_THRESHOLD || '80')}/100`);
  print(`   Résumé quotidien à     : ${cyan(env.SUMMARY_HOUR || '20')}h00`);
  print(`   Polling sources (min)  : ${cyan(env.SOURCE_POLL_INTERVAL || '120')} min`);
  print();
}

// ── Menus de configuration ─────────────────────────────────────────────────────

async function configureAI(env) {
  print();
  print(bold('─── Configuration : Intelligence Artificielle ───'));
  print(dim('Obtenez votre clé sur : https://console.anthropic.com'));
  print();
  const current = env.ANTHROPIC_API_KEY || '';
  const val = await ask(`Clé API Anthropic [${mask(current) || 'vide'}] : `);
  if (val) env.ANTHROPIC_API_KEY = val;
  print(green('✓ Sauvegardé.'));
}

async function configureWhatsApp(env) {
  print();
  print(bold('─── Configuration : WhatsApp ───'));
  print(dim('Entrez le ou les noms EXACTS des groupes WhatsApp à surveiller.'));
  print(dim('Séparés par des virgules si plusieurs groupes.'));
  print();
  const current = env.WHATSAPP_GROUP_NAMES || env.WHATSAPP_GROUP_NAME || '';
  print(`Groupes actuels : ${current || dim('(aucun)')}`);
  const val = await ask(`Noms des groupes [Entrée pour conserver] : `);
  if (val) {
    env.WHATSAPP_GROUP_NAMES = val;
    env.WHATSAPP_GROUP_NAME  = val.split(',')[0].trim(); // compatibilité
  }
  print(green('✓ Sauvegardé.'));
}

async function configureTelegram(env) {
  print();
  print(bold('─── Configuration : Telegram ───'));
  print(dim('1. Ouvrez Telegram et cherchez @BotFather'));
  print(dim('2. Tapez /newbot et suivez les instructions'));
  print(dim('3. Copiez le token reçu ci-dessous'));
  print();

  const currentToken = env.TELEGRAM_TOKEN || '';
  const token = await ask(`Token du bot [${mask(currentToken) || 'vide'}] : `);
  if (token) env.TELEGRAM_TOKEN = token;

  print();
  print(dim('Pour trouver votre Chat ID :'));
  const t = token || env.TELEGRAM_TOKEN || 'VOTRE_TOKEN';
  print(dim(`  1. Démarrez votre bot dans Telegram`));
  print(dim(`  2. Visitez : https://api.telegram.org/bot${t}/getUpdates`));
  print(dim(`  3. Cherchez "chat":{"id": XXXXXXX}`));
  print();

  const currentId = env.TELEGRAM_CHAT_ID || '';
  const chatId = await ask(`Votre Chat ID admin [${currentId || 'vide'}] : `);
  if (chatId) env.TELEGRAM_CHAT_ID = chatId;

  print(green('✓ Sauvegardé.'));
}

async function configureEmail(env) {
  print();
  print(bold('─── Configuration : Alertes email LinkedIn ───'));
  print(dim('Permet de lire les alertes emploi LinkedIn reçues par email.'));
  print(dim('Pour Gmail : créez un "Mot de passe d\'application" (pas votre mot de passe habituel).'));
  print(dim('  → Compte Google › Sécurité › Mots de passe des applications'));
  print();

  const enable = await ask('Activer la surveillance email ? (o/n) [n] : ');
  if (!enable || enable.toLowerCase() === 'n') {
    env.EMAIL_USER = '';
    env.EMAIL_PASSWORD = '';
    print(dim('Surveillance email désactivée.'));
    return;
  }

  const currentUser = env.EMAIL_USER || '';
  const user = await ask(`Adresse email [${currentUser || 'vide'}] : `);
  if (user) env.EMAIL_USER = user;

  const pass = await ask(`Mot de passe d'application [${env.EMAIL_PASSWORD ? '****' : 'vide'}] : `);
  if (pass) env.EMAIL_PASSWORD = pass;

  const hosts = { gmail: 'imap.gmail.com', outlook: 'outlook.office365.com', yahoo: 'imap.mail.yahoo.com' };
  print();
  print(`Hôte IMAP : ${dim('gmail')} / ${dim('outlook')} / ${dim('yahoo')} / ou entrez manuellement`);
  const hostInput = await ask(`Hôte [${env.EMAIL_HOST || 'gmail'}] : `);
  if (hostInput) {
    env.EMAIL_HOST = hosts[hostInput.toLowerCase()] || hostInput;
  } else if (!env.EMAIL_HOST) {
    env.EMAIL_HOST = 'imap.gmail.com';
  }
  env.EMAIL_PORT = '993';

  print(green('✓ Sauvegardé.'));
}

async function configureSources(sources) {
  print();
  print(bold('─── Configuration : Sources externes ───'));
  print();

  while (true) {
    // Afficher la liste
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      const status = s.enabled ? green('✓') : dim('○');
      const type   = s.type === 'rss' ? cyan('[RSS]') : yellow('[Scrape]');
      print(`  ${bold(String(i + 1).padStart(2))}. ${status} ${type} ${s.name.padEnd(25)} ${dim(s.url.slice(0, 45))}`);
    }

    print();
    print(dim('  a  = Ajouter une source'));
    print(dim('  1-N = Modifier/activer/désactiver/supprimer une source'));
    print(dim('  r  = Réinitialiser aux sources par défaut'));
    print(dim('  q  = Retour au menu principal'));
    print();

    const choice = await ask('Choix : ');

    if (choice === 'q' || choice === '') break;

    if (choice === 'a') {
      await addSource(sources);
      continue;
    }

    if (choice === 'r') {
      const confirm = await ask('Réinitialiser aux sources par défaut ? (o/n) : ');
      if (confirm.toLowerCase() === 'o') {
        sources.splice(0, sources.length, ...DEFAULT_SOURCES);
        print(green('✓ Sources réinitialisées.'));
      }
      continue;
    }

    const idx = parseInt(choice) - 1;
    if (isNaN(idx) || idx < 0 || idx >= sources.length) {
      print(red('Choix invalide.'));
      continue;
    }

    await editSource(sources, idx);
  }
}

async function addSource(sources) {
  print();
  print(bold('Ajouter une source'));

  const name = await ask('Nom de la source : ');
  if (!name) return;

  const url = await ask('URL : ');
  if (!url) return;

  print(`Type : ${cyan('1')} RSS  |  ${cyan('2')} Scraping web (défaut)`);
  const typeChoice = await ask('Type [2] : ');
  const type = typeChoice === '1' ? 'rss' : 'scrape';

  sources.push({ name, type, url, enabled: true });
  print(green(`✓ Source "${name}" ajoutée.`));
}

async function editSource(sources, idx) {
  const s = sources[idx];
  print();
  print(bold(`Source : ${s.name}`));
  print(`  1. ${s.enabled ? 'Désactiver' : 'Activer'} cette source`);
  print(`  2. Modifier le nom`);
  print(`  3. Modifier l'URL`);
  print(`  4. Supprimer cette source`);
  print(`  q. Retour`);
  print();

  const choice = await ask('Choix : ');
  if (choice === '1') {
    s.enabled = !s.enabled;
    print(green(`✓ Source "${s.name}" : ${s.enabled ? 'activée' : 'désactivée'}.`));
  } else if (choice === '2') {
    const name = await ask(`Nouveau nom [${s.name}] : `);
    if (name) s.name = name;
    print(green('✓ Nom modifié.'));
  } else if (choice === '3') {
    const url = await ask(`Nouvelle URL [${s.url}] : `);
    if (url) s.url = url;
    print(green('✓ URL modifiée.'));
  } else if (choice === '4') {
    const confirm = await ask(`Supprimer "${s.name}" ? (o/n) : `);
    if (confirm.toLowerCase() === 'o') {
      sources.splice(idx, 1);
      print(green('✓ Source supprimée.'));
    }
  }
}

async function configureParams(env) {
  print();
  print(bold('─── Configuration : Paramètres de filtrage ───'));
  print();

  const threshold = await ask(`Score minimum global (0-100) [${env.SCORE_THRESHOLD || '60'}] : `);
  if (threshold && !isNaN(threshold)) env.SCORE_THRESHOLD = threshold;

  const draft = await ask(`Score minimum pour lettre automatique [${env.DRAFT_AUTO_THRESHOLD || '80'}] : `);
  if (draft && !isNaN(draft)) env.DRAFT_AUTO_THRESHOLD = draft;

  const hour = await ask(`Heure du résumé quotidien (0-23) [${env.SUMMARY_HOUR || '20'}] : `);
  if (hour && !isNaN(hour)) env.SUMMARY_HOUR = hour;

  const poll = await ask(`Fréquence polling sources externes (minutes) [${env.SOURCE_POLL_INTERVAL || '120'}] : `);
  if (poll && !isNaN(poll)) env.SOURCE_POLL_INTERVAL = poll;

  print(green('✓ Sauvegardé.'));
}

// ── Menu principal ─────────────────────────────────────────────────────────────

async function mainMenu() {
  print('\x1b[2J\x1b[H'); // clear screen
  print();
  print(bold('╔══════════════════════════════════════════════════════╗'));
  print(bold('║         JobWatch — Assistant de configuration        ║'));
  print(bold('╚══════════════════════════════════════════════════════╝'));

  const env     = readEnv();
  const sources = readSources();

  showStatus(env, sources);

  const role = isSuperAdmin() ? yellow('⭐ Superadmin') : cyan('👑 Admin');
  print(`${bold('Que voulez-vous configurer ?')}   ${dim('[')}${role}${dim(']')}`);
  print();

  if (isSuperAdmin()) {
    print(`  ${cyan('1')}. Intelligence Artificielle (clé API Claude)`);
    print(`  ${cyan('2')}. WhatsApp (groupes à surveiller)`);
    print(`  ${cyan('3')}. Telegram (notifications)`);
    print(`  ${cyan('4')}. Alertes email LinkedIn`);
  } else {
    print(`  ${dim('1')}. ${dim('Intelligence Artificielle')}   ${dim('[superadmin uniquement]')}`);
    print(`  ${dim('2')}. ${dim('WhatsApp')}                    ${dim('[superadmin uniquement]')}`);
    print(`  ${dim('3')}. ${dim('Telegram')}                    ${dim('[superadmin uniquement]')}`);
    print(`  ${dim('4')}. ${dim('Alertes email LinkedIn')}      ${dim('[superadmin uniquement]')}`);
  }
  print(`  ${cyan('5')}. Sources externes (RSS + sites web)`);
  print(`  ${cyan('6')}. Paramètres de filtrage`);
  if (isSuperAdmin()) {
    print(`  ${cyan('7')}. Tout configurer (assistant complet)`);
    print(`  ${cyan('8')}. Changer les mots de passe setup`);
  } else {
    print(`  ${cyan('8')}. Changer mon mot de passe admin`);
  }
  print();
  print(`  ${dim('s')}. Sauvegarder et quitter`);
  print(`  ${dim('q')}. Quitter sans sauvegarder`);
  print();

  const choice = await ask('Votre choix : ');

  // Sections réservées au superadmin (hors option 8 accessible à tous)
  if (['1','2','3','4','7'].includes(choice) && !isSuperAdmin()) {
    print(red('✗ Accès refusé. Cette section est réservée au superadmin.'));
    await ask('Appuyez sur Entrée...');
    await mainMenu();
    return;
  }

  switch (choice) {
    case '1': await configureAI(env);       break;
    case '2': await configureWhatsApp(env); break;
    case '3': await configureTelegram(env); break;
    case '4': await configureEmail(env);    break;
    case '5': await configureSources(sources); break;
    case '6': await configureParams(env);   break;
    case '7': {
      print();
      print(bold('Assistant de configuration complète'));
      print(dim('Appuyez sur Entrée pour conserver la valeur actuelle.'));
      print();
      await configureAI(env);
      await configureWhatsApp(env);
      await configureTelegram(env);
      await configureEmail(env);
      await configureSources(sources);
      await configureParams(env);
      break;
    }
    case '8': isSuperAdmin() ? await changePasswords(env) : await changeOwnPassword(env); break;
    case 's': {
      writeEnv(env);
      writeSources(sources);
      print();
      print(green('✓ Configuration sauvegardée dans .env et sources.json'));
      print(green('  Vous pouvez démarrer JobWatch avec : node index.js'));
      print();
      rl.close();
      return;
    }
    case 'q': {
      print(dim('\nAucune modification sauvegardée.'));
      rl.close();
      return;
    }
    default:
      print(red('Choix non reconnu.'));
  }

  // Après chaque action : sauvegarder et retourner au menu
  writeEnv(env);
  writeSources(sources);
  print();
  print(dim('(Configuration sauvegardée automatiquement)'));
  await ask('Appuyez sur Entrée pour continuer...');
  await mainMenu();
}

// ── Changement du mot de passe admin (par l'admin lui-même) ───────────────────

async function changeOwnPassword(env) {
  print();
  print(bold('─── Changer mon mot de passe admin ───'));
  print();

  // Vérifier l'ancien mot de passe avant toute modification
  const current = await askSecret('Mot de passe actuel : ');
  if (current !== (env.SETUP_PASSWORD_ADMIN || '')) {
    print(red('✗ Mot de passe incorrect. Opération annulée.'));
    return;
  }

  let p1, p2;
  do {
    p1 = await askSecret('Nouveau mot de passe (min. 6 caractères) : ');
    if (p1.length < 6) { print(red('Minimum 6 caractères.')); continue; }
    p2 = await askSecret('Confirmez le nouveau mot de passe         : ');
    if (p1 !== p2) print(red('Les mots de passe ne correspondent pas.'));
  } while (p1.length < 6 || p1 !== p2);

  env.SETUP_PASSWORD_ADMIN = p1;
  print(green('✓ Mot de passe admin mis à jour.'));
}

// ── Changement des mots de passe ──────────────────────────────────────────────

async function changePasswords(env) {
  print();
  print(bold('─── Changer les mots de passe setup ───'));
  print(dim('Laissez vide pour conserver le mot de passe actuel.'));
  print();

  // Mot de passe superadmin
  print(bold('Mot de passe superadmin (accès complet) :'));
  let p1 = await askSecret('Nouveau mot de passe [Entrée = inchangé] : ');
  if (p1) {
    if (p1.length < 6) { print(red('Minimum 6 caractères. Annulé.')); }
    else {
      const p2 = await askSecret('Confirmez : ');
      if (p1 === p2) { env.SETUP_PASSWORD_SUPERADMIN = p1; print(green('✓ Mot de passe superadmin mis à jour.')); }
      else { print(red('Ne correspondent pas. Annulé.')); }
    }
  }

  print();

  // Mot de passe admin
  print(bold('Mot de passe admin (accès restreint : sources + paramètres) :'));
  let pa = await askSecret('Nouveau mot de passe [Entrée = inchangé] : ');
  if (pa) {
    if (pa.length < 6) { print(red('Minimum 6 caractères. Annulé.')); }
    else {
      const pa2 = await askSecret('Confirmez : ');
      if (pa === pa2) { env.SETUP_PASSWORD_ADMIN = pa; print(green('✓ Mot de passe admin mis à jour.')); }
      else { print(red('Ne correspondent pas. Annulé.')); }
    }
  }

  const disable = await ask('Désactiver le mot de passe admin (accès restreint) ? (o/n) [n] : ');
  if (disable.toLowerCase() === 'o') {
    env.SETUP_PASSWORD_ADMIN = '';
    print(yellow('⚠ Accès admin désactivé (superadmin uniquement).'));
  }
}

// ── Authentification ───────────────────────────────────────────────────────────

/**
 * Rôles :
 *  superadmin → accès complet (toutes les sections)
 *  admin      → accès restreint (sources externes + paramètres de filtrage uniquement)
 *
 * Mots de passe stockés dans .env :
 *  SETUP_PASSWORD_SUPERADMIN
 *  SETUP_PASSWORD_ADMIN
 */
async function authenticate() {
  const env = readEnv();
  const pwdSuper = env.SETUP_PASSWORD_SUPERADMIN || '';
  const pwdAdmin = env.SETUP_PASSWORD_ADMIN || '';

  // ── Première utilisation : aucun mot de passe défini ──────────────────────
  if (!pwdSuper) {
    print();
    print(bold('╔══════════════════════════════════════════════════════╗'));
    print(bold('║         JobWatch — Première configuration            ║'));
    print(bold('╚══════════════════════════════════════════════════════╝'));
    print();
    print(yellow('Aucun mot de passe superadmin défini.'));
    print(dim('Définissez-en un maintenant pour sécuriser le setup.'));
    print();

    let p1, p2;
    do {
      p1 = await askSecret('Nouveau mot de passe superadmin : ');
      if (p1.length < 6) { print(red('Minimum 6 caractères.')); continue; }
      p2 = await askSecret('Confirmez le mot de passe      : ');
      if (p1 !== p2) print(red('Les mots de passe ne correspondent pas.'));
    } while (p1.length < 6 || p1 !== p2);

    env.SETUP_PASSWORD_SUPERADMIN = p1;

    const wantAdmin = await ask('Définir aussi un mot de passe admin (accès restreint) ? (o/n) : ');
    if (wantAdmin.toLowerCase() === 'o') {
      let pa1, pa2;
      do {
        pa1 = await askSecret('Mot de passe admin : ');
        if (pa1.length < 6) { print(red('Minimum 6 caractères.')); continue; }
        pa2 = await askSecret('Confirmez          : ');
        if (pa1 !== pa2) print(red('Ne correspondent pas.'));
      } while (pa1.length < 6 || pa1 !== pa2);
      env.SETUP_PASSWORD_ADMIN = pa1;
    }

    writeEnv(env);
    print(green('✓ Mots de passe enregistrés dans .env'));
    print();
    sessionRole = 'superadmin';
    return true;
  }

  // ── Vérification du mot de passe ─────────────────────────────────────────
  print();
  print(bold('╔══════════════════════════════════════════════════════╗'));
  print(bold('║         JobWatch — Configuration (accès restreint)  ║'));
  print(bold('╚══════════════════════════════════════════════════════╝'));
  print();
  print(dim('Accès réservé aux administrateurs JobWatch.'));
  print();

  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const input = await askSecret(`Mot de passe (tentative ${attempt}/${MAX_ATTEMPTS}) : `);

    if (input === pwdSuper) {
      sessionRole = 'superadmin';
      print(green('✓ Accès superadmin accordé.'));
      return true;
    }

    if (pwdAdmin && input === pwdAdmin) {
      sessionRole = 'admin';
      print(green('✓ Accès admin accordé.'));
      print(dim('  (accès restreint : sources et paramètres uniquement)'));
      return true;
    }

    if (attempt < MAX_ATTEMPTS) {
      print(red(`✗ Mot de passe incorrect. ${MAX_ATTEMPTS - attempt} tentative(s) restante(s).`));
    }
  }

  print(red('✗ Accès refusé. Trop de tentatives incorrectes.'));
  return false;
}

// ── Menu principal (avec contrôle d'accès par rôle) ──────────────────────────

function isSuperAdmin() { return sessionRole === 'superadmin'; }

// ── Point d'entrée ─────────────────────────────────────────────────────────────

async function run() {
  const granted = await authenticate();
  if (!granted) {
    rl.close();
    process.exit(1);
  }
  await mainMenu();
}

run().catch(err => {
  print(red(`Erreur: ${err.message}`));
  rl.close();
  process.exit(1);
});
