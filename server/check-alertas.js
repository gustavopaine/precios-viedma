// Chequeo diario de productos seguidos: compara el mejor precio vigente de
// cada producto seguido contra el último visto, agrupa las bajas por
// dispositivo y avisa por los canales que tenga vinculados (mail/Telegram).
//
// Sin SMTP_*/TELEGRAM_BOT_TOKEN corre en modo "dry-run" (loguea).
//
// Correcciones respecto de la versión anterior:
//  - un mail/Telegram que falla para UN dispositivo ya no aborta la corrida
//    entera (antes el throw cortaba el loop, no se actualizaba
//    ultimo_precio y al día siguiente se reenviaba todo a todos);
//  - usa la fecha vigente de cada sucursal (no solo el MAX(fecha) global);
//  - mail en HTML con link para darse de baja.
require('dotenv').config({ quiet: true });
const nodemailer = require('nodemailer');
const db = require('./db');
const { filasVigentesDe } = require('./consultas');
const { mejorPrecio } = require('./precio');
const { detectarBajas, agruparBajasPorDispositivo, enviarAlertaBajas, enviarAlertaTelegram, formatearCuerpo } = require('./alertas');
const { enviarMensajeTelegram } = require('./telegram');

function mejoresPreciosVigentes(ids, ciudades = null) {
  const mejores = {};
  for (const r of filasVigentesDe(ids, ciudades)) {
    const precio = mejorPrecio(r);
    if (precio === undefined) continue;
    const actual = mejores[r.producto_id];
    if (!actual || precio < actual.precio) mejores[r.producto_id] = { precio, cadena: r.cadena, direccion: r.direccion };
  }
  return mejores;
}

function crearTransporter() {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_PORT, SMTP_SECURE } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  const port = Number(SMTP_PORT) || 587;
  return nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: SMTP_SECURE ? SMTP_SECURE === 'true' : port === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
}

async function main() {
  const seguidos = db
    .prepare('SELECT producto_id, dispositivo_token, producto_nombre, ultimo_precio, precio_objetivo FROM seguidos WHERE dispositivo_token != ?')
    .all('legacy');
  if (!seguidos.length) {
    console.log('No hay productos seguidos - nada que chequear.');
    return { bajas: 0, avisados: 0, errores: 0 };
  }

  const ids = [...new Set(seguidos.map((s) => s.producto_id))];
  // Cada dispositivo compara solo contra su zona (alguien de Las Grutas no
  // quiere enterarse de que algo bajó en Viedma). Se calcula una vez por
  // zona distinta, no por dispositivo.
  const zonaDe = new Map(db.prepare('SELECT token, ciudades FROM dispositivos').all().map((d) => [d.token, d.ciudades || '']));
  const mejoresPorZona = new Map();
  const mejoresPara = (token) => {
    const clave = zonaDe.get(token) || '';
    if (!mejoresPorZona.has(clave)) mejoresPorZona.set(clave, mejoresPreciosVigentes(ids, clave ? clave.split(',') : null));
    return mejoresPorZona.get(clave);
  };
  const conPrecioActual = seguidos.map((s) => {
    const m = mejoresPara(s.dispositivo_token)[s.producto_id];
    return { ...s, precio_actual: m ? m.precio : null, cadena: m ? m.cadena : null, direccion: m ? m.direccion : null };
  });

  const minBajaPct = Number(process.env.ALERTA_MIN_BAJA_PCT) || 0;
  const bajas = detectarBajas(conPrecioActual, { minBajaPct });
  console.log(`${seguidos.length} seguimiento(s), ${ids.length} producto(s) distinto(s), ${bajas.length} alerta(s) para mandar.`);

  const transporter = crearTransporter();
  const { SMTP_FROM, SMTP_USER, TELEGRAM_BOT_TOKEN } = process.env;
  const urlApp = (process.env.PUBLIC_URL || '').replace(/\/$/, '') || null;
  const getDispositivo = db.prepare('SELECT email, telegram_chat_id FROM dispositivos WHERE token = ?');

  let avisados = 0;
  let errores = 0;
  for (const [token, bajasDelDispositivo] of Object.entries(agruparBajasPorDispositivo(bajas))) {
    const dispositivo = getDispositivo.get(token);
    let avisado = false;

    if (transporter && dispositivo?.email) {
      try {
        const urlBaja = urlApp ? `${urlApp}/api/baja?t=${encodeURIComponent(token)}` : null;
        await enviarAlertaBajas(transporter, { from: SMTP_FROM || SMTP_USER, to: dispositivo.email, urlApp, urlBaja }, bajasDelDispositivo);
        console.log(`Mail enviado a ${dispositivo.email.replace(/(.).*@/, '$1***@')} (${bajasDelDispositivo.length}).`);
        avisado = true;
      } catch (err) {
        errores++;
        console.error(`No pude mandar el mail del dispositivo ${token.slice(0, 8)}…: ${err.message}`);
      }
    }
    if (TELEGRAM_BOT_TOKEN && dispositivo?.telegram_chat_id) {
      try {
        await enviarAlertaTelegram(enviarMensajeTelegram, dispositivo.telegram_chat_id, bajasDelDispositivo);
        console.log(`Telegram enviado a chat ${dispositivo.telegram_chat_id} (${bajasDelDispositivo.length}).`);
        avisado = true;
      } catch (err) {
        errores++;
        console.error(`No pude mandar el Telegram del dispositivo ${token.slice(0, 8)}…: ${err.message}`);
      }
    }
    if (avisado) avisados++;
    else {
      console.log(`[dry-run] Dispositivo ${token.slice(0, 8)}…: sin canal disponible. Bajas:`);
      console.log(formatearCuerpo(bajasDelDispositivo));
    }
  }

  // Actualiza el "último precio visto" de todos los seguidos con dato hoy.
  const update = db.prepare('UPDATE seguidos SET ultimo_precio = ? WHERE producto_id = ? AND dispositivo_token = ?');
  db.transaction((rows) => {
    for (const r of rows) if (r.precio_actual != null) update.run(r.precio_actual, r.producto_id, r.dispositivo_token);
  })(conPrecioActual);

  if (transporter) transporter.close();
  return { bajas: bajas.length, avisados, errores };
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Error chequeando alertas:', err);
      process.exit(1);
    });
}

module.exports = { main, mejoresPreciosVigentes };
