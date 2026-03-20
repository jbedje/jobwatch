require('dotenv').config();
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const client = new Client({
  authStrategy: new LocalAuth({ clientId: 'jobwatch' }), // réutilise la session existante
  puppeteer: {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  },
});

client.on('qr', (qr) => {
  console.log('\nScanner le QR code:\n');
  qrcode.generate(qr, { small: true });
});

client.on('ready', async () => {
  console.log('\nConnecte ! Liste de vos groupes WhatsApp:\n');
  const chats = await client.getChats();
  const groups = chats.filter(c => c.isGroup);

  if (groups.length === 0) {
    console.log('  Aucun groupe trouve.');
  } else {
    groups.forEach((g, i) => {
      const star = g.name === process.env.WHATSAPP_GROUP_NAME ? ' <-- GROUPE CIBLE' : '';
      console.log(`  ${i + 1}. "${g.name}"${star}`);
    });
  }

  console.log('\n--- Test de reception de messages ---');
  console.log('Envoyez un message dans votre groupe cible pour le voir apparaitre ici.\n');
});

client.on('message', async (msg) => {
  const chat = await msg.getChat();
  if (!chat.isGroup) return;
  const contact = await msg.getContact();
  const sender = contact.pushname || contact.number;
  console.log(`[Message recu] Groupe: "${chat.name}" | De: ${sender}`);
  console.log(`  Texte: ${msg.body.slice(0, 100)}`);
  console.log(`  Media: ${msg.hasMedia}`);
  if (chat.name === process.env.WHATSAPP_GROUP_NAME) {
    console.log('  --> GROUPE CIBLE : ce message sera traite par le bot\n');
  } else {
    console.log('  --> Groupe non cible, ignore par le bot\n');
  }
});

client.initialize();
