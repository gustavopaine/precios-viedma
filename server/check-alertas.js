// Corre el chequeo diario de productos seguidos (Fase 10 del ROADMAP):
// compara el mejor precio de hoy de cada producto seguido contra el último
// precio visto, y manda un mail si alguno bajó. Pensado para correr después
// de `npm run sync` (mismo día, mismos datos ya cargados) - separado de
// sync.js porque es una responsabilidad distinta (alertar, no sincronizar).
//
// Sin SMTP_* configurado en el entorno, corre en modo "dry-run": loguea las
// bajas detectadas en vez de mandar mail. Así se puede probar sin
// credenciales reales, y no rompe si todavía no se configuró el envío.
require('dotenv').config();
const nodemailer = require('nodemailer');
const db = require('./db');
const { detectarBajas, enviarAlertaBajas, formatearCuerpo } = require('./alertas');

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

async function main() {
  const seguidos = db.prepare('SELECT producto_id, producto_nombre, ultimo_precio FROM seguidos').all();
  if (!seguidos.length) {
    console.log('No hay productos seguidos - nada que chequear.');
    return;
  }

  const conPrecioActual = seguidos.map((s) => {
    const mejor = mejorPrecioDeHoy(s.producto_id);
    return {
      producto_id: s.producto_id,
      producto_nombre: s.producto_nombre,
      ultimo_precio: s.ultimo_precio,
      precio_actual: mejor ? mejor.precio : null,
      cadena: mejor ? mejor.cadena : null,
      direccion: mejor ? mejor.direccion : null,
    };
  });

  const bajas = detectarBajas(conPrecioActual);
  console.log(`${seguidos.length} producto(s) seguido(s), ${bajas.length} bajó/bajaron de precio hoy.`);

  if (bajas.length) {
    const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, ALERTA_EMAIL_TO } = process.env;
    if (SMTP_HOST && SMTP_USER && SMTP_PASS && ALERTA_EMAIL_TO) {
      const transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: Number(SMTP_PORT) || 587,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
      });
      await enviarAlertaBajas(transporter, { from: SMTP_FROM || SMTP_USER, to: ALERTA_EMAIL_TO }, bajas);
      console.log(`Mail de alerta enviado a ${ALERTA_EMAIL_TO}.`);
    } else {
      console.log('[dry-run] Faltan SMTP_HOST/SMTP_USER/SMTP_PASS/ALERTA_EMAIL_TO en el entorno - no se manda mail real. Bajas detectadas:');
      console.log(formatearCuerpo(bajas));
    }
  }

  // Actualiza el precio "último visto" de TODOS los seguidos chequeados hoy
  // (bajaron o no) - la próxima alerta compara contra el precio de hoy, no
  // contra el precio original de cuando se empezó a seguir el producto.
  const update = db.prepare('UPDATE seguidos SET ultimo_precio = ? WHERE producto_id = ?');
  const tx = db.transaction((rows) => {
    for (const r of rows) {
      if (r.precio_actual != null) update.run(r.precio_actual, r.producto_id);
    }
  });
  tx(conPrecioActual);
}

main().catch((err) => {
  console.error('Error chequeando alertas:', err);
  process.exit(1);
});
