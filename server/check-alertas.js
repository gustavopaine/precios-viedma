// Corre el chequeo diario de productos seguidos (Fases 10, 13 y 15 del
// ROADMAP): compara el mejor precio de hoy de cada producto seguido contra
// el último precio visto, agrupa las bajas por dispositivo (cada persona
// sigue lo suyo, ver Fase 13) y manda un aviso a cada uno por los canales
// que tenga vinculados (mail, Telegram, o ambos). Pensado para correr
// después de `npm run sync` (mismo día, mismos datos ya cargados) -
// separado de sync.js porque es una responsabilidad distinta.
//
// Sin SMTP_*/TELEGRAM_BOT_TOKEN configurados, corre en modo "dry-run":
// loguea las bajas en vez de mandar el aviso. Un dispositivo sin ningún
// canal vinculado también se loguea y se salta, sin romper el resto.
require('dotenv').config();
const nodemailer = require('nodemailer');
const db = require('./db');
const { detectarBajas, agruparBajasPorDispositivo, enviarAlertaBajas, enviarAlertaTelegram, formatearCuerpo } = require('./alertas');
const { enviarMensajeTelegram } = require('./telegram');

function mejorPrecioDeHoy(productoId) {
  // El mismo producto puede estar en varias sucursales - nos importa la
  // más barata disponible hoy, sea cual sea la cadena.
  const rows = db
    .prepare(
      `SELECT cadena, direccion, precio_lista, precio_promo1, precio_promo2
       FROM precios
       WHERE producto_id = ? AND fecha = (SELECT MAX(fecha) FROM precios)`
    )
    .all(productoId);

  let mejor = null;
  for (const r of rows) {
    const precio = [r.precio_lista, r.precio_promo1, r.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
    if (precio !== undefined && (!mejor || precio < mejor.precio)) {
      mejor = { precio, cadena: r.cadena, direccion: r.direccion };
    }
  }
  return mejor;
}

function crearTransporter() {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_PORT } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  return nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || 587,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
}

async function main() {
  const seguidos = db.prepare('SELECT producto_id, dispositivo_token, producto_nombre, ultimo_precio FROM seguidos').all();
  if (!seguidos.length) {
    console.log('No hay productos seguidos - nada que chequear.');
    return;
  }

  const conPrecioActual = seguidos.map((s) => {
    const mejor = mejorPrecioDeHoy(s.producto_id);
    return {
      producto_id: s.producto_id,
      dispositivo_token: s.dispositivo_token,
      producto_nombre: s.producto_nombre,
      ultimo_precio: s.ultimo_precio,
      precio_actual: mejor ? mejor.precio : null,
      cadena: mejor ? mejor.cadena : null,
      direccion: mejor ? mejor.direccion : null,
    };
  });

  const bajas = detectarBajas(conPrecioActual);
  console.log(`${seguidos.length} producto(s) seguido(s) (todos los dispositivos), ${bajas.length} bajó/bajaron de precio hoy.`);

  const transporter = crearTransporter();
  const { SMTP_FROM, SMTP_USER, TELEGRAM_BOT_TOKEN } = process.env;

  for (const [token, bajasDelDispositivo] of Object.entries(agruparBajasPorDispositivo(bajas))) {
    const dispositivo = db.prepare('SELECT email, telegram_chat_id FROM dispositivos WHERE token = ?').get(token);
    let avisado = false;

    if (transporter && dispositivo?.email) {
      await enviarAlertaBajas(transporter, { from: SMTP_FROM || SMTP_USER, to: dispositivo.email }, bajasDelDispositivo);
      console.log(`Mail de alerta enviado a ${dispositivo.email} (${bajasDelDispositivo.length} baja(s)).`);
      avisado = true;
    }
    if (TELEGRAM_BOT_TOKEN && dispositivo?.telegram_chat_id) {
      await enviarAlertaTelegram(enviarMensajeTelegram, dispositivo.telegram_chat_id, bajasDelDispositivo);
      console.log(`Mensaje de Telegram enviado a chat ${dispositivo.telegram_chat_id} (${bajasDelDispositivo.length} baja(s)).`);
      avisado = true;
    }
    if (!avisado) {
      console.log(`[dry-run] Dispositivo ${token}: sin ningún canal disponible (mail/Telegram configurados y vinculados) - no se avisa. Bajas:`);
      console.log(formatearCuerpo(bajasDelDispositivo));
    }
  }

  // Actualiza el precio "último visto" de TODOS los seguidos chequeados hoy
  // (bajaron o no) - la próxima alerta compara contra el precio de hoy, no
  // contra el precio original de cuando se empezó a seguir el producto.
  const update = db.prepare('UPDATE seguidos SET ultimo_precio = ? WHERE producto_id = ? AND dispositivo_token = ?');
  const tx = db.transaction((rows) => {
    for (const r of rows) {
      if (r.precio_actual != null) update.run(r.precio_actual, r.producto_id, r.dispositivo_token);
    }
  });
  tx(conPrecioActual);
}

main().catch((err) => {
  console.error('Error chequeando alertas:', err);
  process.exit(1);
});
