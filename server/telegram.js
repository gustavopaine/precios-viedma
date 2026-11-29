// Llamada real a la API de bots de Telegram (Fase 15). Separado de
// alertas.js para que ese archivo no dependa de node-fetch directamente -
// alertas.js recibe esta función inyectada.
const fetch = require('node-fetch');

async function enviarMensajeTelegram(chatId, texto) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('Falta TELEGRAM_BOT_TOKEN en el entorno');

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: texto, disable_web_page_preview: true }),
    timeout: 15000,
  });
  if (!res.ok) throw new Error(`Telegram respondió ${res.status}`);
  return res.json();
}

module.exports = { enviarMensajeTelegram };
