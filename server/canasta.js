// "Canasta básica" de Viedma (Fase 11 del ROADMAP): panel público pensado
// para uso ciudadano/municipal, no solo para comparar antes de comprar.
//
// Los 10 productos se eligieron a mano de entre los que SEPA reporta para
// Viedma, priorizando los que aparecen en más de una cadena (verificado
// contra la DB real el 2026-09-11). La granularidad de SEPA es por SKU
// exacto (marca + presentación puntual), no por "tipo de producto" - por
// eso ninguna cadena reporta necesariamente el mismo item de limpieza o
// almacén que otra, y la cobertura entre cadenas no es pareja (ver
// `disponibles`/`de` en cada resultado). Ajustar esta lista si algún
// producto deja de reportarse.
const CANASTA = [
  { producto_id: '7798316700815', nombre_generico: 'Aceite de girasol' },
  { producto_id: '7791120021558', nombre_generico: 'Arroz' },
  { producto_id: '7790070336118', nombre_generico: 'Fideos tallarín' },
  { producto_id: '7799086000389', nombre_generico: 'Azúcar' },
  { producto_id: '7793704000805', nombre_generico: 'Yerba mate' },
  { producto_id: '7790742348302', nombre_generico: 'Leche entera' },
  { producto_id: '7798034860570', nombre_generico: 'Pan lactal' },
  { producto_id: '7790199000013', nombre_generico: 'Harina 000' },
  { producto_id: '7791828900049', nombre_generico: 'Papel higiénico' },
  { producto_id: '7791290792142', nombre_generico: 'Jabón en polvo' },
];

function mejorPrecio(fila) {
  return [fila.precio_lista, fila.precio_promo1, fila.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
}

// `filas`: filas de `precios` para los producto_id de la canasta, de
// TODAS las fechas sincronizadas (no solo la última) - a diferencia de
// changuito.js, acá sí importa el histórico completo.
function calcularCostoCanasta(filas, basketIds) {
  const porFechaCadena = {};
  for (const fila of filas) {
    const precio = mejorPrecio(fila);
    if (precio === undefined) continue;

    const key = `${fila.fecha}|${fila.cadena}`;
    if (!porFechaCadena[key]) porFechaCadena[key] = { fecha: fila.fecha, cadena: fila.cadena, precios: {} };
    const actual = porFechaCadena[key].precios[fila.producto_id];
    if (actual === undefined || precio < actual) porFechaCadena[key].precios[fila.producto_id] = precio;
  }

  return Object.values(porFechaCadena)
    .map((g) => {
      const disponibles = Object.keys(g.precios);
      return {
        fecha: g.fecha,
        cadena: g.cadena,
        total: disponibles.reduce((sum, id) => sum + g.precios[id], 0),
        disponibles: disponibles.length,
        de: basketIds.length,
      };
    })
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.cadena.localeCompare(b.cadena));
}

module.exports = { CANASTA, calcularCostoCanasta };
