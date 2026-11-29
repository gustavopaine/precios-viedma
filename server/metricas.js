// Métricas mínimas y anónimas de uso - no trackea personas, solo cuenta
// eventos agregados por día.
const { normalizarTexto, fechaHoyUTC } = require('./precio');

const TIPOS = ['busqueda', 'changuito', 'canasta_vista', 'producto_vista', 'seguir', 'compartir'];

// `detalle` se normaliza y recorta: antes se guardaba cualquier texto que
// mandara el cliente tal cual (y la página de métricas lo inyectaba como
// HTML -> XSS almacenado). También evita que la tabla crezca sin límite con
// variantes de mayúsculas/tildes del mismo término.
function registrarEvento(db, tipo, detalle = '') {
  if (!TIPOS.includes(tipo)) return;
  const d = tipo === 'busqueda' ? normalizarTexto(detalle).toLowerCase().slice(0, 60) : String(detalle || '').slice(0, 60);
  if (tipo === 'busqueda' && d.length < 3) return;
  try {
    db.prepare(
      `INSERT INTO metricas (fecha, tipo, detalle, veces) VALUES (?, ?, ?, 1)
       ON CONFLICT(fecha, tipo, detalle) DO UPDATE SET veces = veces + 1`
    ).run(fechaHoyUTC(), tipo, d);
  } catch (err) {
    // Las métricas nunca deben romper una request real (ej. DB ocupada por el sync).
    console.warn('[metricas] no pude registrar evento:', err.message);
  }
}

function resumenMetricas(filas) {
  const porDiaMap = {};
  const terminos = {};

  for (const f of filas) {
    if (!porDiaMap[f.fecha]) porDiaMap[f.fecha] = { fecha: f.fecha };
    porDiaMap[f.fecha][f.tipo] = (porDiaMap[f.fecha][f.tipo] || 0) + f.veces;
    if (f.tipo === 'busqueda' && f.detalle) terminos[f.detalle] = (terminos[f.detalle] || 0) + f.veces;
  }

  const porDia = Object.values(porDiaMap)
    .map((d) => {
      const completo = { fecha: d.fecha };
      for (const t of TIPOS) completo[t] = d[t] || 0;
      return completo;
    })
    .sort((a, b) => a.fecha.localeCompare(b.fecha));

  const terminosTop = Object.entries(terminos)
    .map(([termino, veces]) => ({ termino, veces }))
    .sort((a, b) => b.veces - a.veces)
    .slice(0, 20);

  const totales = {};
  for (const t of TIPOS) totales[t] = porDia.reduce((s, d) => s + d[t], 0);

  return { porDia, terminosTop, totales };
}

module.exports = { registrarEvento, resumenMetricas, TIPOS };
