// Lógica de alertas de precio (Fase 10 del ROADMAP), separada del envío de
// mail real y de la consulta a la DB para poder testearla con datos fijos.
// `enviarAlertaBajas` recibe el transporter de nodemailer inyectado (no lo
// crea acá) para poder testear la composición del mensaje sin mandar mail
// de verdad - mockear solo en el borde del sistema (el transporter), no la
// lógica propia.

function detectarBajas(seguidos) {
  return seguidos
    .filter((s) => s.ultimo_precio != null && s.precio_actual != null && s.precio_actual < s.ultimo_precio)
    .map((s) => ({
      producto_id: s.producto_id,
      producto_nombre: s.producto_nombre,
      precio_anterior: s.ultimo_precio,
      precio_nuevo: s.precio_actual,
      cadena: s.cadena,
      direccion: s.direccion,
      dispositivo_token: s.dispositivo_token,
      bajaPct: ((s.ultimo_precio - s.precio_actual) / s.ultimo_precio) * 100,
    }));
}

// Fase 13: cada dispositivo (persona) sigue sus propios productos - agrupa
// las bajas detectadas para mandar un mail por dispositivo, no uno global
// que mezcle lo que sigue cada quien.
function agruparBajasPorDispositivo(bajas) {
  const grupos = {};
  for (const b of bajas) {
    if (!grupos[b.dispositivo_token]) grupos[b.dispositivo_token] = [];
    grupos[b.dispositivo_token].push(b);
  }
  return grupos;
}

function formatearCuerpo(bajas) {
  return bajas
    .map(
      (b) =>
        `${b.producto_nombre}: $${b.precio_anterior} -> $${b.precio_nuevo} (-${b.bajaPct.toFixed(1)}%) en ${b.cadena} - ${b.direccion}`
    )
    .join('\n');
}

async function enviarAlertaBajas(transporter, { from, to }, bajas) {
  if (!bajas.length) return { enviado: false };
  await transporter.sendMail({
    from,
    to,
    subject: `🔻 ${bajas.length} producto${bajas.length === 1 ? '' : 's'} bajaron de precio - Precios Viedma`,
    text: formatearCuerpo(bajas),
  });
  return { enviado: true };
}

// Fase 15: mismo patrón que enviarAlertaBajas - `enviarMensaje(chatId,
// texto)` se inyecta (en check-alertas.js llama a la API de Telegram de
// verdad) para poder testear la composición del mensaje sin un bot real.
async function enviarAlertaTelegram(enviarMensaje, chatId, bajas) {
  if (!bajas.length) return { enviado: false };
  await enviarMensaje(chatId, formatearCuerpo(bajas));
  return { enviado: true };
}

module.exports = { detectarBajas, agruparBajasPorDispositivo, formatearCuerpo, enviarAlertaBajas, enviarAlertaTelegram };
