// Cálculo puro del "changuito ideal", separado de la DB para testearlo con
// datos fijos. `filas` son filas de `precios` ya filtradas a lo vigente.
// `cantidades` (opcional) es { producto_id: n } - antes el changuito no
// tenía cantidades y "3 leches" se calculaba como 1.
const { mejorPrecio } = require('./precio');

function cantidadDe(cantidades, id) {
  const n = Number(cantidades?.[id]);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 99) : 1;
}

function calcularChanguito(filas, ids, cantidades = {}) {
  const porSucursal = {};
  const mejorGlobal = {};

  for (const fila of filas) {
    const precio = mejorPrecio(fila);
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

  return { totales, dividido, ahorro };
}

module.exports = { calcularChanguito, cantidadDe };
