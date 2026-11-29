// Lógica de alertas de precio, separada del envío real y de la DB para
// poder testearla con datos fijos. Los transportes (nodemailer, Telegram)
// se inyectan.

const formatoPesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2 });
function pesos(n) {
  return formatoPesos.format(n);
}

// Una alerta salta si:
//  - el precio bajó respecto del último visto (al menos `minBajaPct` %), o
//  - el usuario fijó un precio objetivo y hoy se alcanzó por primera vez.
function detectarBajas(seguidos, { minBajaPct = 0 } = {}) {
  const bajas = [];
  for (const s of seguidos) {
    if (s.precio_actual == null) continue;
    const bajo = s.ultimo_precio != null && s.precio_actual < s.ultimo_precio;
    const bajaPct = bajo ? ((s.ultimo_precio - s.precio_actual) / s.ultimo_precio) * 100 : 0;
    const objetivoAlcanzado =
      s.precio_objetivo != null && s.precio_actual <= s.precio_objetivo && (s.ultimo_precio == null || s.ultimo_precio > s.precio_objetivo);

    if ((bajo && bajaPct >= minBajaPct) || objetivoAlcanzado) {
      bajas.push({
        producto_id: s.producto_id,
        producto_nombre: s.producto_nombre,
        precio_anterior: s.ultimo_precio,
        precio_nuevo: s.precio_actual,
        precio_objetivo: s.precio_objetivo ?? null,
        objetivo_alcanzado: objetivoAlcanzado,
        cadena: s.cadena,
        direccion: s.direccion,
        dispositivo_token: s.dispositivo_token,
        bajaPct,
      });
    }
  }
  return bajas;
}

function agruparBajasPorDispositivo(bajas) {
  const grupos = {};
  for (const b of bajas) {
    if (!grupos[b.dispositivo_token]) grupos[b.dispositivo_token] = [];
    grupos[b.dispositivo_token].push(b);
  }
  return grupos;
}

function lineaBaja(b) {
  const lugar = `en ${b.cadena} - ${b.direccion}`;
  if (b.precio_anterior != null && b.precio_nuevo < b.precio_anterior) {
    const objetivo = b.objetivo_alcanzado ? ' 🎯 ¡llegó a tu precio objetivo!' : '';
    return `${b.producto_nombre}: $${b.precio_anterior} -> $${b.precio_nuevo} (-${b.bajaPct.toFixed(1)}%) ${lugar}${objetivo}`;
  }
  return `${b.producto_nombre}: 🎯 ahora $${b.precio_nuevo} (tu objetivo: $${b.precio_objetivo}) ${lugar}`;
}

function formatearCuerpo(bajas) {
  return bajas.map(lineaBaja).join('\n');
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function formatearHtml(bajas, { urlApp, urlBaja } = {}) {
  const filas = bajas
    .map((b) => {
      const antes = b.precio_anterior != null ? `<s style="color:#8a8f98">${pesos(b.precio_anterior)}</s> ` : '';
      const pct = b.bajaPct > 0 ? ` <span style="color:#1a7f45;font-weight:600">−${b.bajaPct.toFixed(1)}%</span>` : '';
      const obj = b.objetivo_alcanzado ? '<div style="color:#b45309;font-size:13px">🎯 Llegó a tu precio objetivo</div>' : '';
      const link = urlApp ? `${urlApp}/?p=${encodeURIComponent(b.producto_id)}` : null;
      const nombre = link ? `<a href="${escapeHtml(link)}" style="color:#111;text-decoration:none">${escapeHtml(b.producto_nombre)}</a>` : escapeHtml(b.producto_nombre);
      return `<tr><td style="padding:12px 0;border-bottom:1px solid #eee">
        <div style="font-weight:600">${nombre}</div>
        <div style="font-size:13px;color:#5b6472">${escapeHtml(b.cadena)} · ${escapeHtml(b.direccion)}</div>${obj}
      </td><td style="padding:12px 0 12px 12px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">
        ${antes}<strong style="font-size:16px">${pesos(b.precio_nuevo)}</strong>${pct}
      </td></tr>`;
    })
    .join('');
  const pie = urlBaja
    ? `<p style="font-size:12px;color:#8a8f98;margin-top:24px">Recibís este mail porque seguís productos en Precios Viedma. <a href="${escapeHtml(urlBaja)}" style="color:#8a8f98">Dejar de recibir avisos</a>.</p>`
    : '';
  return `<!doctype html><html><body style="margin:0;background:#f5f6f4;font-family:-apple-system,Segoe UI,Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:24px">
    <div style="background:#fff;border-radius:14px;padding:24px">
      <h1 style="font-size:20px;margin:0 0 4px">🔻 Bajaron de precio</h1>
      <p style="margin:0 0 12px;color:#5b6472">Productos que seguís en Precios Viedma, con datos oficiales de SEPA.</p>
      <table style="width:100%;border-collapse:collapse">${filas}</table>
      ${urlApp ? `<p style="margin-top:20px"><a href="${escapeHtml(urlApp)}" style="background:#1a8f4c;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Abrir Precios Viedma</a></p>` : ''}
    </div>${pie}
  </div></body></html>`;
}

async function enviarAlertaBajas(transporter, { from, to, urlApp, urlBaja }, bajas) {
  if (!bajas.length) return { enviado: false };
  const texto = formatearCuerpo(bajas) + (urlBaja ? `\n\nDejar de recibir avisos: ${urlBaja}` : '');
  await transporter.sendMail({
    from,
    to,
    subject: `🔻 ${bajas.length} producto${bajas.length === 1 ? '' : 's'} bajaron de precio - Precios Viedma`,
    text: texto,
    html: formatearHtml(bajas, { urlApp, urlBaja }),
  });
  return { enviado: true };
}

async function enviarAlertaTelegram(enviarMensaje, chatId, bajas) {
  if (!bajas.length) return { enviado: false };
  await enviarMensaje(chatId, `🔻 Bajaron de precio:\n\n${formatearCuerpo(bajas)}`);
  return { enviado: true };
}

module.exports = { detectarBajas, agruparBajasPorDispositivo, formatearCuerpo, formatearHtml, enviarAlertaBajas, enviarAlertaTelegram, escapeHtml };
