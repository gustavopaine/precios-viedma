// Cálculo puro del "changuito ideal", separado de la DB para testearlo con
// datos fijos. `filas` son filas de `precios` ya filtradas a lo vigente.
// `cantidades` (opcional) es { producto_id: n } - antes el changuito no
// tenía cantidades y "3 leches" se calculaba como 1.
const { precioParaCantidad } = require('./precio');

function cantidadDe(cantidades, id) {
  const n = Number(cantidades?.[id]);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 99) : 1;
}

function calcularChanguito(filas, ids, cantidades = {}) {
  const porSucursal = {};
  const mejorGlobal = {};

  for (const fila of filas) {
    // Promos "llevando 2" solo si en el changuito hay esa cantidad.
    const precio = precioParaCantidad(fila, cantidadDe(cantidades, fila.producto_id));
    if (precio === undefined) continue;

    const key = `${fila.cadena}|${fila.direccion}`;
    if (!porSucursal[key]) porSucursal[key] = { cadena: fila.cadena, direccion: fila.direccion, precios: {} };
    const actual = porSucursal[key].precios[fila.producto_id];
    if (actual === undefined || precio < actual) porSucursal[key].precios[fila.producto_id] = precio;

    const global = mejorGlobal[fila.producto_id];
    if (!global || precio < global.precio) {
      mejorGlobal[fila.producto_id] = { precio, cadena: fila.cadena, direccion: fila.direccion };
    }
  }

  const totales = Object.values(porSucursal)
    .map((s) => {
      const encontrados = ids.filter((id) => s.precios[id] !== undefined);
      const total = encontrados.reduce((sum, id) => sum + s.precios[id] * cantidadDe(cantidades, id), 0);
      return {
        cadena: s.cadena,
        direccion: s.direccion,
        total,
        disponibles: encontrados.length,
        de: ids.length,
        faltantes: ids.filter((id) => s.precios[id] === undefined),
        items: encontrados.map((id) => ({ producto_id: id, precio: s.precios[id], cantidad: cantidadDe(cantidades, id) })),
      };
    })
    .sort((a, b) => b.disponibles - a.disponibles || a.total - b.total);

  const idsEncontrados = ids.filter((id) => mejorGlobal[id]);
  const dividido = {
    total: idsEncontrados.reduce((sum, id) => sum + mejorGlobal[id].precio * cantidadDe(cantidades, id), 0),
    disponibles: idsEncontrados.length,
    de: ids.length,
    faltantes: ids.filter((id) => !mejorGlobal[id]),
    detalle: idsEncontrados.map((id) => ({ producto_id: id, cantidad: cantidadDe(cantidades, id), ...mejorGlobal[id] })),
    // Cuántas sucursales distintas hay que visitar para el dividido.
    paradas: new Set(idsEncontrados.map((id) => `${mejorGlobal[id].cadena}|${mejorGlobal[id].direccion}`)).size,
  };

  // El "ahorro" de dividir solo tiene sentido contra una sucursal que cubra
  // LA MISMA cantidad de productos - si no, se comparan canastas distintas.
  const mejorUnaSola = totales[0] && totales[0].disponibles === dividido.disponibles ? totales[0] : null;
  const ahorro = mejorUnaSola
    ? {
        monto: mejorUnaSola.total - dividido.total,
        porcentaje: mejorUnaSola.total ? ((mejorUnaSola.total - dividido.total) / mejorUnaSola.total) * 100 : 0,
        contra: { cadena: mejorUnaSola.cadena, direccion: mejorUnaSola.direccion },
      }
    : null;

  // Repartir en 8 súper no es práctico: se busca también la mejor
  // combinación de DOS sucursales (la que cubre más productos y, entre esas,
  // la más barata), y solo se muestra si ahorra algo respecto de una sola.
  let enDos = null;
  const sucs = Object.values(porSucursal);
  for (let i = 0; i < sucs.length; i++) {
    for (let j = i + 1; j < sucs.length; j++) {
      const a = sucs[i];
      const b = sucs[j];
      const detalle = [];
      for (const id of ids) {
        const pa = a.precios[id];
        const pb = b.precios[id];
        if (pa === undefined && pb === undefined) continue;
        const usaA = pb === undefined || (pa !== undefined && pa <= pb);
        const s = usaA ? a : b;
        detalle.push({ producto_id: id, cantidad: cantidadDe(cantidades, id), precio: usaA ? pa : pb, cadena: s.cadena, direccion: s.direccion });
      }
      // Si una de las dos no aporta nada, no es una combinación real.
      if (new Set(detalle.map((d) => d.direccion + d.cadena)).size < 2) continue;
      const total = detalle.reduce((sum, d) => sum + d.precio * d.cantidad, 0);
      const cand = { total, disponibles: detalle.length, de: ids.length, detalle, sucursales: [a, b].map((x) => ({ cadena: x.cadena, direccion: x.direccion })) };
      if (!enDos || cand.disponibles > enDos.disponibles || (cand.disponibles === enDos.disponibles && cand.total < enDos.total)) enDos = cand;
    }
  }
  if (enDos) {
    enDos.faltantes = ids.filter((id) => !enDos.detalle.some((d) => d.producto_id === id));
    const base = totales[0];
    enDos.ahorro = base && base.disponibles === enDos.disponibles ? base.total - enDos.total : null;
    // Solo vale la pena si cubre más productos o ahorra.
    if (!(enDos.disponibles > (base?.disponibles || 0) || (enDos.ahorro && enDos.ahorro > 0.5))) enDos = null;
  }

  return { totales, dividido, ahorro, enDos };
}

module.exports = { calcularChanguito, cantidadDe };
