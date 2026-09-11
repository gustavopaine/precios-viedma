// Métricas mínimas y anónimas de uso (Fase 16 del ROADMAP) - no trackea
// personas, solo cuenta eventos agregados por día (búsquedas, uso del
// changuito, vistas de la canasta pública, etc.) para poder responder
// "¿la app se usa? ¿qué buscan?" sin abrir precios.db a mano.

// Guarda/incrementa un evento del día de hoy. `detalle` es libre según el
// tipo: el término buscado para 'busqueda', vacío para eventos sin
// variantes (changuito, canasta_vista).
function registrarEvento(db, tipo, detalle = '') {
  const fecha = new Date().toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO metricas (fecha, tipo, detalle, veces) VALUES (?, ?, ?, 1)
     ON CONFLICT(fecha, tipo, detalle) DO UPDATE SET veces = veces + 1`
  ).run(fecha, tipo, detalle);
}

// `filas`: filas crudas de la tabla `metricas` (fecha, tipo, detalle, veces).
function resumenMetricas(filas) {
  const porDiaMap = {};
  const terminos = {};

  for (const f of filas) {
    if (!porDiaMap[f.fecha]) porDiaMap[f.fecha] = { fecha: f.fecha };
    porDiaMap[f.fecha][f.tipo] = (porDiaMap[f.fecha][f.tipo] || 0) + f.veces;

    if (f.tipo === 'busqueda' && f.detalle) {
      terminos[f.detalle] = (terminos[f.detalle] || 0) + f.veces;
    }
  }

  // Todos los tipos conocidos en cada día, aunque ese día no haya tenido
  // ningún evento de ese tipo (0 en vez de undefined - más fácil de leer).
  const TIPOS = ['busqueda', 'changuito', 'canasta_vista'];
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

  return { porDia, terminosTop };
}

module.exports = { registrarEvento, resumenMetricas };
