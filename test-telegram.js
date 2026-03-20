require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');

const token = process.env.TELEGRAM_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;

console.log('--- Diagnostic Telegram ---');
console.log('TELEGRAM_TOKEN:', token ? token.slice(0, 10) + '...' : 'MANQUANT ❌');
console.log('TELEGRAM_CHAT_ID:', chatId || 'MANQUANT ❌');

if (!token || !chatId) {
  console.error('\nConfigurez TELEGRAM_TOKEN et TELEGRAM_CHAT_ID dans votre .env');
  process.exit(1);
}

const bot = new TelegramBot(token, { polling: false });

async function run() {
  // 1. Vérifier que le bot existe
  try {
    const me = await bot.getMe();
    console.log(`\nBot Telegram: @${me.username} ✓`);
  } catch (err) {
    console.error('\nToken invalide ❌:', err.message);
    process.exit(1);
  }

  // 2. Envoyer un message de test
  try {
    await bot.sendMessage(chatId, '✅ *JobWatch* — Test de connexion réussi !', { parse_mode: 'Markdown' });
    console.log('Message de test envoye ✓');
    console.log('\nVerifiez votre Telegram, vous devriez avoir recu un message.');
  } catch (err) {
    console.error('\nImpossible d\'envoyer au chat_id ❌:', err.message);
    console.log('\nSolutions:');
    console.log('  1. Assurez-vous d\'avoir demarré une conversation avec votre bot sur Telegram');
    console.log('  2. Verifiez que TELEGRAM_CHAT_ID est correct');
    console.log('  3. Pour trouver votre chat_id, envoyez un message a votre bot puis visitez:');
    console.log(`     https://api.telegram.org/bot${token}/getUpdates`);
  }
}

run();
