// Cálculo puro del "changuito ideal" (Fase 9 del ROADMAP), separado de la
// consulta a la DB para poder testearlo con datos fijos. `filas` son filas
// de `precios` ya filtradas por producto_id IN (...) y fecha = hoy.
function mejorPrecio(fila) {
  return [fila.precio_lista, fila.precio_promo1, fila.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
}

function calcularChanguito(filas, ids) {
  const porSucursal = {};
  // mejorGlobal[producto_id] = { precio, cadena, direccion } - el precio
  // más barato de ESE producto en cualquier sucursal, para el dividido.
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
      const encontrados = Object.keys(s.precios);
      const total = encontrados.reduce((sum, id) => sum + s.precios[id], 0);
      return {
        cadena: s.cadena,
        direccion: s.direccion,
        total,
        disponibles: encontrados.length,
        de: ids.length,
        faltantes: ids.filter((id) => s.precios[id] === undefined),
      };
    })
    .sort((a, b) => b.disponibles - a.disponibles || a.total - b.total);

  const idsEncontrados = ids.filter((id) => mejorGlobal[id]);
  const dividido = {
    total: idsEncontrados.reduce((sum, id) => sum + mejorGlobal[id].precio, 0),
    disponibles: idsEncontrados.length,
    de: ids.length,
    faltantes: ids.filter((id) => !mejorGlobal[id]),
    detalle: idsEncontrados.map((id) => ({ producto_id: id, ...mejorGlobal[id] })),
  };

  // El "ahorro" de dividir solo tiene sentido contra una sucursal que cubra
  // LA MISMA cantidad de productos que el dividido - si no, se estarían
  // comparando canastas distintas (dividido cubre más porque combina
  // sucursales, así que va a costar más en total aunque cada producto
  // individual sea más barato). totales ya está ordenado por disponibles
  // desc primero, así que si existe una sucursal con cobertura completa
  // equivalente, es totales[0].
  const mejorUnaSola = totales[0] && totales[0].disponibles === dividido.disponibles ? totales[0] : null;
  const ahorro = mejorUnaSola
    ? {
        monto: mejorUnaSola.total - dividido.total,
        porcentaje: mejorUnaSola.total ? ((mejorUnaSola.total - dividido.total) / mejorUnaSola.total) * 100 : 0,
      }
    : null;

  return { totales, dividido, ahorro };
}

module.exports = { calcularChanguito };
