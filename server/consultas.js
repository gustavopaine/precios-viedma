// Consultas a la DB usadas por la API. Separadas de las rutas (app.js) para
// que la lógica de "qué precios están vigentes hoy" viva en un solo lugar.
const db = require('./db');
const { ciudadDeSucursal } = require('./config');
const { mejorPrecio, promoAplicada, terminosDeBusqueda, escaparLike, presentacionLegible, unidadDeReferencia, numeroValido } = require('./precio');

// Antes, todas las consultas usaban `fecha = (SELECT MAX(fecha) FROM precios)`:
// si UNA cadena no reportaba el último día (pasa seguido con SEPA), esa
// cadena desaparecía por completo de la app aunque tuviera precios de ayer.
// Ahora cada sucursal usa SU última fecha reportada, siempre que no tenga
// más de MAX_ANTIGUEDAD_DIAS de atraso respecto del dato más nuevo.
const MAX_ANTIGUEDAD_DIAS = Number(process.env.MAX_ANTIGUEDAD_DIAS) || 5;

function poblarSyncLogSiVacio() {
  const hay = db.prepare('SELECT 1 FROM sync_log LIMIT 1').get();
  if (hay) return;
  const hayPrecios = db.prepare('SELECT 1 FROM precios LIMIT 1').get();
  if (!hayPrecios) return;
  db.prepare(
    `INSERT OR IGNORE INTO sync_log (fecha, cadena, direccion, filas, corrido_en)
     SELECT fecha, cadena, direccion, COUNT(*), ? FROM precios GROUP BY fecha, cadena, direccion`
  ).run(new Date().toISOString());
}
poblarSyncLogSiVacio();

let cache = { clave: null, valor: null, hasta: 0 };

function restarDias(fechaISO, dias) {
  const d = new Date(`${fechaISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - dias);
  return d.toISOString().slice(0, 10);
}

// [{cadena, direccion, fecha}] - la fecha vigente de cada sucursal.
function fechasVigentes() {
  const ahora = Date.now();
  const marca = db.prepare('SELECT MAX(corrido_en) AS m, COUNT(*) AS n FROM sync_log').get();
  const clave = `${marca.m}|${marca.n}`;
  if (cache.clave === clave && cache.hasta > ahora) return cache.valor;

  const filas = db
    .prepare('SELECT cadena, direccion, MAX(fecha) AS fecha FROM sync_log WHERE filas > 0 GROUP BY cadena, direccion')
    .all();
  const maxFecha = filas.reduce((m, f) => (f.fecha > m ? f.fecha : m), '');
  const limite = maxFecha ? restarDias(maxFecha, MAX_ANTIGUEDAD_DIAS) : '';
  const valor = filas.filter((f) => f.fecha >= limite);
  cache = { clave, valor, hasta: ahora + 60_000 };
  return valor;
}

function invalidarCache() {
  cache = { clave: null, valor: null, hasta: 0 };
}

// Fragmento SQL + parámetros para filtrar `precios` a lo vigente, y
// opcionalmente a un conjunto de ciudades (ids de config.ciudades).
function vigentesEn(ciudades) {
  const vig = fechasVigentes();
  if (!ciudades || !ciudades.length) return vig;
  return vig.filter((v) => ciudades.includes(ciudadDeSucursal(v.cadena, v.direccion)));
}

function filtroVigente(alias = '', ciudades = null) {
  const vig = vigentesEn(ciudades);
  const p = alias ? `${alias}.` : '';
  if (!vig.length) return { sql: '0', params: [] };
  return {
    sql: `(${p}cadena, ${p}direccion, ${p}fecha) IN (VALUES ${vig.map(() => '(?,?,?)').join(',')})`,
    params: vig.flatMap((v) => [v.cadena, v.direccion, v.fecha]),
  };
}

function precioDeFila(r) {
  const mejor = mejorPrecio(r);
  const promo = promoAplicada(r);
  return {
    cadena: r.cadena,
    direccion: r.direccion,
    ciudad: ciudadDeSucursal(r.cadena, r.direccion),
    fecha: r.fecha,
    producto_id: r.producto_id,
    precio_lista: numeroValido(r.precio_lista) ? r.precio_lista : null,
    precio_promo1: numeroValido(r.precio_promo1) ? r.precio_promo1 : null,
    precio_promo2: numeroValido(r.precio_promo2) ? r.precio_promo2 : null,
    mejor_precio: mejor ?? null,
    promo: promo ? { precio: promo.precio, leyenda: promo.leyenda } : null,
    precio_referencia: numeroValido(r.precio_referencia) ? r.precio_referencia : null,
    unidad_referencia: unidadDeReferencia(r.unidad_referencia || r.unidad_presentacion),
  };
}

// Agrupa filas de `precios` por producto_id (el EAN es el mismo entre
// cadenas para el mismo producto físico) y calcula el resumen de cada uno.
function agruparProductos(rows) {
  const grupos = new Map();
  for (const r of rows) {
    if (!r.producto_id) continue;
    let g = grupos.get(r.producto_id);
    if (!g) {
      g = {
        producto_id: r.producto_id,
        producto: r.producto_nombre,
        marca: r.producto_marca,
        presentacion: presentacionLegible(r.presentacion, r.unidad_presentacion),
        rubro: r.rubro || 'Almacén',
        precios: [],
      };
      grupos.set(r.producto_id, g);
    }
    g.precios.push(precioDeFila(r));
  }

  return [...grupos.values()].map((g) => {
    g.precios.sort((a, b) => (a.mejor_precio ?? Infinity) - (b.mejor_precio ?? Infinity));
    const conPrecio = g.precios.filter((p) => p.mejor_precio != null);
    const min = conPrecio.length ? conPrecio[0].mejor_precio : null;
    const max = conPrecio.length ? conPrecio[conPrecio.length - 1].mejor_precio : null;
    return {
      ...g,
      masBarato: conPrecio[0] || null,
      rango: min != null ? { min, max, diferencia: max - min, diferenciaPct: max ? ((max - min) / max) * 100 : 0 } : null,
      cadenas: new Set(g.precios.map((p) => p.cadena)).size,
    };
  });
}

const ORDENES = {
  relevancia: null, // se calcula aparte
  precio: (a, b) => (a.rango?.min ?? Infinity) - (b.rango?.min ?? Infinity),
  precio_desc: (a, b) => (b.rango?.min ?? -Infinity) - (a.rango?.min ?? -Infinity),
  ahorro: (a, b) => (b.rango?.diferenciaPct ?? 0) - (a.rango?.diferenciaPct ?? 0),
  nombre: (a, b) => a.producto.localeCompare(b.producto, 'es'),
};

function buscarProductos({ q, orden = 'relevancia', limit = 40, offset = 0, rubro = null, ciudades = null, cadena = null }) {
  const terminos = terminosDeBusqueda(q);
  const soloDigitos = /^\d{6,14}$/.test(String(q).trim());
  if (!terminos.length && !soloDigitos) return { total: 0, resultados: [], terminos: [] };

  const vig = filtroVigente('', ciudades);
  const condiciones = [vig.sql];
  const params = [...vig.params];

  if (soloDigitos) {
    condiciones.push('producto_id LIKE ?');
    params.push(`${String(q).trim()}%`);
  } else {
    for (const t of terminos) {
      condiciones.push("busqueda LIKE ? ESCAPE '\\'");
      params.push(`%${escaparLike(t)}%`);
    }
  }
  if (rubro) {
    condiciones.push('rubro = ?');
    params.push(rubro);
  }
  if (cadena) {
    condiciones.push('cadena = ?');
    params.push(cadena);
  }

  // Tope duro de filas para que una búsqueda muy genérica ("de") no traiga
  // la tabla entera a memoria.
  const rows = db.prepare(`SELECT * FROM precios WHERE ${condiciones.join(' AND ')} LIMIT 15000`).all(...params);
  let productos = agruparProductos(rows);

  if (orden === 'relevancia' || !ORDENES[orden]) {
    const primero = terminos[0] || '';
    const puntaje = (p) => {
      const nombre = (p.producto || '').toUpperCase();
      let s = p.cadenas * 10;
      if (primero && nombre.startsWith(primero)) s += 25;
      if (primero && new RegExp(`\\b${primero.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(nombre)) s += 10;
      s -= nombre.length / 20;
      return s;
    };
    productos.forEach((p) => (p._s = puntaje(p)));
    productos.sort((a, b) => b._s - a._s);
    productos.forEach((p) => delete p._s);
  } else {
    productos.sort(ORDENES[orden]);
  }

  const total = productos.length;
  productos = productos.slice(offset, offset + limit);
  return { total, resultados: productos, terminos };
}

function productoVigente(id, ciudades = null) {
  const vig = filtroVigente('', ciudades);
  const rows = db.prepare(`SELECT * FROM precios WHERE producto_id = ? AND ${vig.sql}`).all(id, ...vig.params);
  return agruparProductos(rows)[0] || null;
}

// Si el producto no está vigente hoy, al menos devolvemos su último dato
// conocido (para seguidos o links compartidos de productos discontinuados).
function ultimoDatoConocido(id) {
  const r = db.prepare('SELECT * FROM precios WHERE producto_id = ? ORDER BY fecha DESC LIMIT 1').get(id);
  if (!r) return null;
  return {
    producto_id: r.producto_id,
    producto: r.producto_nombre,
    marca: r.producto_marca,
    presentacion: presentacionLegible(r.presentacion, r.unidad_presentacion),
    rubro: r.rubro || 'Almacén',
    ultima_fecha: r.fecha,
  };
}

function filasVigentesDe(ids, ciudades = null) {
  if (!ids.length) return [];
  const vig = filtroVigente('', ciudades);
  const placeholders = ids.map(() => '?').join(',');
  return db.prepare(`SELECT * FROM precios WHERE producto_id IN (${placeholders}) AND ${vig.sql}`).all(...ids, ...vig.params);
}

function historicoProducto(id, { dias = 180, direccion = null, ciudades = null } = {}) {
  const params = [id];
  let extra = '';
  if (direccion) {
    extra = ' AND direccion = ?';
    params.push(direccion);
  }
  const maxFecha = db.prepare('SELECT MAX(fecha) AS f FROM sync_log').get().f;
  if (maxFecha && dias) {
    extra += ' AND fecha >= ?';
    params.push(restarDias(maxFecha, dias));
  }
  return db
    .prepare(
      `SELECT fecha, cadena, direccion, precio_lista, precio_promo1, precio_promo2 FROM precios
       WHERE producto_id = ?${extra} ORDER BY fecha ASC`
    )
    .all(...params)
    .map((r) => ({ fecha: r.fecha, cadena: r.cadena, direccion: r.direccion, ciudad: ciudadDeSucursal(r.cadena, r.direccion), precio_lista: r.precio_lista, mejor_precio: mejorPrecio(r) ?? null }))
    .filter((r) => !ciudades || ciudades.includes(r.ciudad));
}

function ofertas({ limit = 50, cadena = null, maxDescuento = 85, ciudades = null }) {
  const vig = filtroVigente('', ciudades);
  const params = [...vig.params];
  let extra = '';
  if (cadena) {
    extra = ' AND cadena = ?';
    params.push(cadena);
  }
  const rows = db
    .prepare(`SELECT * FROM precios WHERE ${vig.sql}${extra} AND (precio_promo1 > 0 OR precio_promo2 > 0) AND precio_lista > 0`)
    .all(...params);

  return rows
    .map((r) => {
      const promo = promoAplicada(r);
      if (!promo) return null;
      const descuentoPct = ((r.precio_lista - promo.precio) / r.precio_lista) * 100;
      return {
        producto_id: r.producto_id,
        producto: r.producto_nombre,
        marca: r.producto_marca,
        presentacion: presentacionLegible(r.presentacion, r.unidad_presentacion),
        rubro: r.rubro || 'Almacén',
        cadena: r.cadena,
        direccion: r.direccion,
        ciudad: ciudadDeSucursal(r.cadena, r.direccion),
        fecha: r.fecha,
        precio_lista: r.precio_lista,
        precio_promo: promo.precio,
        leyenda: promo.leyenda,
        ahorro: r.precio_lista - promo.precio,
        descuento_pct: Math.round(descuentoPct * 10) / 10,
      };
    })
    // Descuentos > maxDescuento% casi siempre son errores de carga en SEPA
    // (precio promo cargado por unidad mínima, etc.) - se descartan para no
    // mostrar "ofertas" falsas.
    .filter((o) => o && o.descuento_pct >= 1 && o.descuento_pct <= maxDescuento)
    .sort((a, b) => b.descuento_pct - a.descuento_pct || b.ahorro - a.ahorro)
    .slice(0, limit);
}

function estadoSucursales(configSucursales) {
  const vig = fechasVigentes();
  const ultimas = db
    .prepare(
      `SELECT s.cadena, s.direccion, s.fecha, s.filas FROM sync_log s
       JOIN (SELECT cadena, direccion, MAX(fecha) AS fecha FROM sync_log WHERE filas > 0 GROUP BY cadena, direccion) u
       USING (cadena, direccion, fecha)`
    )
    .all();
  return configSucursales.map((s) => {
    const u = ultimas.find((x) => x.cadena === s.cadena && x.direccion.toUpperCase() === s.direccion.toUpperCase());
    return {
      cadena: s.cadena,
      direccion: s.direccion,
      ciudad: s.ciudad || 'viedma',
      tipo: s.tipo,
      ultima_fecha: u ? u.fecha : null,
      productos: u ? u.filas : 0,
      vigente: !!vig.find((v) => v.cadena === s.cadena && v.direccion.toUpperCase() === s.direccion.toUpperCase()),
    };
  });
}

module.exports = {
  MAX_ANTIGUEDAD_DIAS,
  fechasVigentes,
  vigentesEn,
  invalidarCache,
  filtroVigente,
  agruparProductos,
  buscarProductos,
  productoVigente,
  ultimoDatoConocido,
  filasVigentesDe,
  historicoProducto,
  ofertas,
  estadoSucursales,
  restarDias,
};
