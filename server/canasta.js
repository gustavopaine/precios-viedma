// "Canasta básica" de Viedma: panel público pensado para uso ciudadano /
// municipal / prensa local.
//
// Los 10 productos se eligieron a mano de entre los que SEPA reporta para
// Viedma, priorizando los que aparecen en más de una cadena. SEPA reporta
// por SKU exacto (marca + presentación), no por "tipo de producto", así
// que la cobertura entre cadenas no es pareja. Por eso, además del total
// por cadena, se calcula un índice "comparable" que usa solo los productos
// que reportaron TODAS las cadenas ese día (comparar 6/10 contra 10/10 no
// dice cuál es más barata).
const { mejorPrecio } = require('./precio');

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

// fecha|cadena -> { producto_id: mejor precio (mínimo entre sucursales) }
function preciosPorFechaCadena(filas, basketIds) {
  const ids = new Set(basketIds);
  const map = {};
  for (const fila of filas) {
    if (!ids.has(fila.producto_id)) continue;
    const precio = mejorPrecio(fila);
    if (precio === undefined) continue;
    const key = `${fila.fecha}|${fila.cadena}`;
    if (!map[key]) map[key] = { fecha: fila.fecha, cadena: fila.cadena, precios: {} };
    const actual = map[key].precios[fila.producto_id];
    if (actual === undefined || precio < actual) map[key].precios[fila.producto_id] = precio;
  }
  return map;
}

function calcularCostoCanasta(filas, basketIds) {
  return Object.values(preciosPorFechaCadena(filas, basketIds))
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

// Por fecha: solo los productos presentes en todas las cadenas de ese día.
function calcularCanastaComparable(filas, basketIds) {
  const grupos = Object.values(preciosPorFechaCadena(filas, basketIds));
  const porFecha = {};
  for (const g of grupos) (porFecha[g.fecha] ||= []).push(g);

  const salida = [];
  for (const [fecha, cadenas] of Object.entries(porFecha)) {
    if (cadenas.length < 2) continue;
    const comunes = basketIds.filter((id) => cadenas.every((c) => c.precios[id] !== undefined));
    if (!comunes.length) continue;
    for (const c of cadenas) {
      salida.push({ fecha, cadena: c.cadena, total: comunes.reduce((s, id) => s + c.precios[id], 0), comunes: comunes.length, productos: comunes });
    }
  }
  return salida.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.cadena.localeCompare(b.cadena));
}

// Variación % entre el primer y el último total de cada cadena (solo con
// cobertura igual en ambos extremos, si no la comparación no vale).
function variacionPorCadena(serie) {
  const porCadena = {};
  for (const s of serie) (porCadena[s.cadena] ||= []).push(s);
  return Object.entries(porCadena).map(([cadena, puntos]) => {
    puntos.sort((a, b) => a.fecha.localeCompare(b.fecha));
    const ultimo = puntos[puntos.length - 1];
    const primero = puntos.find((p) => p.disponibles === ultimo.disponibles);
    const valida = primero && primero !== ultimo && primero.total > 0;
    return {
      cadena,
      desde: valida ? primero.fecha : null,
      hasta: ultimo.fecha,
      variacion_pct: valida ? ((ultimo.total - primero.total) / primero.total) * 100 : null,
    };
  });
}

module.exports = { CANASTA, calcularCostoCanasta, calcularCanastaComparable, variacionPorCadena };
