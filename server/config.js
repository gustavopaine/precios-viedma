// Ciudades, zonas y sucursales que trackea la app.
//
// Las 13 sucursales salen de correr `node scripts/descubrir-sucursales.js`
// contra el dump real de SEPA del 2026-12-05 (sábado). Si una cadena abre
// o cierra una sucursal, volvé a correr ese script y ajustá esta lista.
//
// "bandera": texto que tiene que aparecer (sin tildes ni mayúsculas) en
// comercio_bandera_nombre del CSV de SEPA. Ej: "SuperChangomas" contiene
// CHANGOMAS, "Sup. Unicoop" contiene UNICOOP.
// "direccion": la dirección que se muestra en la app. Para matchear se usan
// sus palabras (calle) dentro de la ciudad; el número desempata si hay dos
// sucursales de la misma cadena en la misma ciudad.

const ciudades = [
  // localidadSepa: texto que tiene que contener sucursales_localidad.
  // provincia: código ISO que usa SEPA (solo se usa si la localidad viene vacía).
  // centro/bbox [sur, oeste, norte, este] y osmNombre: para importar el
  // directorio de comercios de OpenStreetMap (ver server/directorio.js).
  { id: 'viedma', nombre: 'Viedma', localidadSepa: 'VIEDMA', provincia: 'AR-R', zona: 'comarca', centro: [-40.8135, -62.9967], bbox: [-40.86, -63.07, -40.775, -62.93], osmNombre: 'Viedma' },
  { id: 'patagones', nombre: 'Carmen de Patagones', localidadSepa: 'PATAGONES', provincia: 'AR-B', zona: 'comarca', centro: [-40.7987, -62.9817], bbox: [-40.815, -63.03, -40.755, -62.94], osmNombre: 'Carmen de Patagones' },
  { id: 'sao', nombre: 'San Antonio Oeste', localidadSepa: 'SAN ANTONIO OESTE', provincia: 'AR-R', zona: 'golfo', centro: [-40.7316, -64.9475], bbox: [-40.765, -64.99, -40.705, -64.905], osmNombre: 'San Antonio Oeste' },
  { id: 'las-grutas', nombre: 'Las Grutas', localidadSepa: 'GRUTAS', provincia: 'AR-R', zona: 'golfo', centro: [-40.8085, -65.0835], bbox: [-40.845, -65.125, -40.78, -65.045], osmNombre: 'Las Grutas' },
];

const zonas = [
  { id: 'comarca', nombre: 'Viedma y Patagones', ciudades: ['viedma', 'patagones'] },
  { id: 'golfo', nombre: 'San Antonio Oeste y Las Grutas', ciudades: ['sao', 'las-grutas'] },
];

const sucursales = [
  // ── Viedma ──
  { cadena: 'Changomás', bandera: 'CHANGOMAS', tipo: 'minorista', ciudad: 'viedma', direccion: 'Tierra del Fuego 514' },
  { cadena: 'Cooperativa Obrera', bandera: 'COOPERATIVA OBRERA', tipo: 'minorista', ciudad: 'viedma', direccion: 'Saavedra 1455' },
  // SEPA reporta esta sucursal ("Viedma II") en Moreno 1036.
  { cadena: 'Cooperativa Obrera', bandera: 'COOPERATIVA OBRERA', tipo: 'minorista', ciudad: 'viedma', direccion: 'Moreno 1036' },
  { cadena: 'La Anónima', bandera: 'LA ANONIMA', tipo: 'minorista', ciudad: 'viedma', direccion: 'Alvaro Barros 1408' },
  { cadena: 'La Anónima', bandera: 'LA ANONIMA', tipo: 'minorista', ciudad: 'viedma', direccion: 'Rivadavia 450' },
  { cadena: 'Simplicity', bandera: 'SIMPLICITY', tipo: 'minorista', ciudad: 'viedma', direccion: 'Belgrano 321' },
  {
    cadena: 'Diarco',
    bandera: 'DIARCO',
    tipo: 'mayorista',
    ciudad: 'viedma',
    direccion: 'Ruta 3 y Venezuela',
    // Diarco hoy no publica en SEPA: queda configurada por si empieza a
    // reportar, sin mandar un aviso diario por webhook mientras siga ausente.
    opcional: true,
  },

  // ── Carmen de Patagones ──
  { cadena: 'La Anónima', bandera: 'LA ANONIMA', tipo: 'minorista', ciudad: 'patagones', direccion: 'San Lorenzo 59' },
  { cadena: 'Unicoop', bandera: 'UNICOOP', tipo: 'minorista', ciudad: 'patagones', direccion: 'España 143' },
  { cadena: 'Unicoop', bandera: 'UNICOOP', tipo: 'minorista', ciudad: 'patagones', direccion: 'Perón 326' },

  // ── San Antonio Oeste ──
  { cadena: 'La Anónima', bandera: 'LA ANONIMA', tipo: 'minorista', ciudad: 'sao', direccion: 'Belgrano 651' },
  { cadena: 'Cooperativa Obrera', bandera: 'COOPERATIVA OBRERA', tipo: 'minorista', ciudad: 'sao', direccion: 'Av. Belgrano 1644' },

  // ── Las Grutas ──
  { cadena: 'La Anónima', bandera: 'LA ANONIMA', tipo: 'minorista', ciudad: 'las-grutas', direccion: 'Punta Villarino 845' },
];

// Comercios importantes que NO informan al SEPA: se precargan en la lista de
// comercios para que los vecinos reporten sus precios y suban sus folletos.
const comerciosDestacados = [
  { nombre: 'Hipertehuelche', ciudad: 'viedma', direccion: null, rubro: 'Supermercado' },
  { nombre: 'Diarco', ciudad: 'viedma', direccion: 'Ruta 3 y Venezuela', rubro: 'Supermercado' },
];

const ciudadPorId = Object.fromEntries(ciudades.map((c) => [c.id, c]));

// "cadena|direccion" (en mayúsculas) -> id de ciudad. La DB identifica cada
// sucursal por cadena + dirección, así que la ciudad se deduce de acá sin
// tener que migrar la tabla de precios.
const ciudadDeSucursalMap = new Map(sucursales.map((s) => [`${s.cadena}|${s.direccion}`.toUpperCase(), s.ciudad]));
function ciudadDeSucursal(cadena, direccion) {
  return ciudadDeSucursalMap.get(`${cadena}|${direccion}`.toUpperCase()) || 'viedma';
}

// Acepta "viedma,patagones", "comarca", ["golfo"], etc. Devuelve ids de
// ciudad válidos, o null si no hay filtro (= todas).
function resolverCiudades(entrada) {
  if (entrada == null || entrada === '') return null;
  const partes = (Array.isArray(entrada) ? entrada : String(entrada).split(','))
    .map((p) => String(p).trim().toLowerCase())
    .filter(Boolean);
  const ids = new Set();
  for (const p of partes) {
    if (p === 'todas') return null;
    const zona = zonas.find((z) => z.id === p);
    if (zona) zona.ciudades.forEach((c) => ids.add(c));
    else if (ciudadPorId[p]) ids.add(p);
  }
  return ids.size && ids.size < ciudades.length ? [...ids] : null;
}

module.exports = {
  ciudades,
  zonas,
  sucursales,
  comerciosDestacados,
  ciudadPorId,
  ciudadDeSucursal,
  resolverCiudades,
  // Compatibilidad con código/tests anteriores.
  provincia: 'AR-R',
  localidad: 'VIEDMA',
  // Endpoints CKAN del portal de datos abiertos (configurables por env).
  ckan: {
    minorista: process.env.SEPA_CKAN_MINORISTA_URL || 'https://datos.produccion.gob.ar/api/3/action/package_show?id=sepa-precios',
    mayorista: process.env.SEPA_CKAN_MAYORISTA_URL || 'https://datos.produccion.gob.ar/api/3/action/package_show?id=precios-claros-sepa-mayoristas',
  },
};
