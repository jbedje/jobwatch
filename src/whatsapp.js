const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const pdfParse = require('pdf-parse');
const fs   = require('fs');
const path = require('path');

let client = null;
let onMessageCallback = null;
let lastActivityAt = 0;

/**
 * Initialise et démarre le client WhatsApp Web.
 * @param {Function} onMessage - Appelée à chaque nouveau message du groupe cible
 */
function init(onMessage) {
  onMessageCallback = onMessage;

  client = new Client({
    authStrategy: new LocalAuth({ clientId: 'jobwatch' }),
    puppeteer: {
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--no-first-run',
        '--no-zygote',
        '--disable-gpu',
      ],
    },
  });

  client.on('qr', (qr) => {
    console.log('\n📱 Scanner ce QR code avec WhatsApp sur votre téléphone:\n');
    qrcode.generate(qr, { small: true });
    console.log('\nOuvrez WhatsApp > Appareils liés > Lier un appareil\n');
  });

  client.on('authenticated', () => {
    console.log('[WhatsApp] Authentifié ✓');
  });

  client.on('ready', () => {
    lastActivityAt = Date.now();
    const groups = (process.env.WHATSAPP_GROUP_NAMES || process.env.WHATSAPP_GROUP_NAME || '').split(',').map(g => g.trim()).filter(Boolean);
    console.log('[WhatsApp] Client prêt ✓');
    console.log(`[WhatsApp] Écoute des groupes: ${groups.map(g => `"${g}"`).join(', ')}`);
  });

  client.on('disconnected', (reason) => {
    console.warn('[WhatsApp] Déconnecté:', reason);
    console.log('[WhatsApp] Reconnexion dans 15 secondes...');
    setTimeout(() => forceReconnect(), 15000);
  });

  client.on('message', async (msg) => {
    await handleMessage(msg);
  });

  client.on('message_create', async (msg) => {
    // Uniquement les messages envoyés depuis votre propre numéro (déjà couverts par 'message' pour les autres)
    if (!msg.fromMe) return;
    await handleMessage(msg);
  });

  // Supprimer le verrou Chrome laissé par un crash/redémarrage brutal
  const lockFile = path.join(__dirname, '..', '.wwebjs_auth', 'session-jobwatch', 'SingletonLock');
  try {
    if (fs.existsSync(lockFile)) {
      fs.unlinkSync(lockFile);
      console.log('[WhatsApp] Verrou navigateur supprimé ✓');
    }
  } catch (e) { /* ignore */ }

  client.initialize();
  return client;
}

async function handleMessage(msg) {
  try {
    const chat = await msg.getChat();
    const targetGroups = (process.env.WHATSAPP_GROUP_NAMES || process.env.WHATSAPP_GROUP_NAME || '')
      .split(',').map(g => g.trim()).filter(Boolean);

    // Filtre: uniquement les groupes cibles
    if (!chat.isGroup) return;
    if (targetGroups.length > 0 && !targetGroups.includes(chat.name)) return;

    const contact = await msg.getContact();
    const sender = contact.pushname || contact.number;

    // body pour les textes, caption pour les images/vidéos avec légende (flyers d'offres)
    let messageText = msg.body || msg.caption || '';

    // Traitement des pièces jointes (PDF principalement)
    if (msg.hasMedia) {
      const media = await msg.downloadMedia();
      if (media && media.mimetype === 'application/pdf') {
        try {
          const buffer = Buffer.from(media.data, 'base64');
          const pdfData = await pdfParse(buffer);
          messageText += '\n\n[CONTENU PDF]\n' + pdfData.text;
          console.log(`[WhatsApp] PDF extrait (${pdfData.numpages} pages)`);
        } catch (pdfErr) {
          console.warn('[WhatsApp] Impossible de lire le PDF:', pdfErr.message);
        }
      }

      // Si le message n'a que des médias sans texte, on ajoute une note
      if (!msg.body && media) {
        messageText = `[Fichier: ${media.mimetype}] ${messageText}`;
      }
    }

    // Ignore les messages vides après traitement
    if (!messageText.trim()) return;

    lastActivityAt = Date.now();
    console.log(`[WhatsApp] Message reçu de ${sender} dans "${chat.name}"`);

    if (onMessageCallback) {
      await onMessageCallback({
        text: messageText,
        sender,
        timestamp: msg.timestamp,
        chatName: chat.name,
        hasMedia: msg.hasMedia,
      });
    }
  } catch (err) {
    console.error('[WhatsApp] Erreur traitement message:', err.message);
  }
}

/**
 * Retourne la liste des groupes disponibles (utile pour trouver le bon nom)
 */
async function listGroups() {
  if (!client) throw new Error('Client non initialisé');
  const chats = await client.getChats();
  return chats
    .filter(c => c.isGroup)
    .map(c => ({ name: c.name, id: c.id._serialized, participants: c.participants?.length }));
}

function getStatus() {
  if (!client) return { connected: false, phone: null };
  const info = client.info;
  return { connected: !!info, phone: info?.wid?.user || null };
}

/**
 * Vérification fiable de la connexion via getState() (async)
 */
async function checkConnection() {
  if (!client) return { ok: false, reason: 'no_client' };
  try {
    const state = await client.getState();
    return { ok: state === 'CONNECTED', state };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

/**
 * Détruit le client et le réinitialise depuis zéro (utilisé par le watchdog)
 */
async function forceReconnect() {
  console.log('[WhatsApp] Reconnexion forcée — destruction du client...');
  try {
    if (client) await client.destroy().catch(() => {});
  } catch (e) { /* ignore */ }
  client = null;
  init(onMessageCallback);
}

function getLastActivityAt() {
  return lastActivityAt;
}

module.exports = { init, listGroups, getStatus, checkConnection, forceReconnect, getLastActivityAt };
