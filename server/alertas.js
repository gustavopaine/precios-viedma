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
      bajaPct: ((s.ultimo_precio - s.precio_actual) / s.ultimo_precio) * 100,
    }));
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

module.exports = { detectarBajas, formatearCuerpo, enviarAlertaBajas };
