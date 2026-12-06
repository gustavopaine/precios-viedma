// Rutas de "Mi negocio" (ver negocio.js). Las listas son privadas: solo las
// ve el dispositivo que las subió.
const express = require('express');
const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const consultas = require('./consultas');
const negocio = require('./negocio');
const { fechaHoyUTC } = require('./precio');

const MAX_LISTAS = 10;
const MAX_BYTES = 5 * 1024 * 1024;

// Índice de mercado por zona, cacheado hasta que cambien los datos (nuevo
// sync o nuevos reportes) o pasen 10 minutos.
const cacheIndices = new Map();
function indiceMercado(ciudades) {
  const marcaSync = db.prepare('SELECT MAX(corrido_en) AS m FROM sync_log').get().m;
  const marcaRep = db.prepare('SELECT MAX(id) AS m, COUNT(*) AS n FROM reportes').get();
  const clave = `${ciudades ? ciudades.join(',') : 'todas'}|${marcaSync}|${marcaRep.m}|${marcaRep.n}`;
  const hit = cacheIndices.get(clave);
  if (hit && hit.hasta > Date.now()) return hit.indice;

  const vig = consultas.filtroVigente('', ciudades);
  const filasSepa = db
    .prepare(`SELECT producto_id, producto_nombre, producto_marca, presentacion, unidad_presentacion, cadena, direccion, precio_lista, precio_promo1, precio_promo2 FROM precios WHERE ${vig.sql}`)
    .all(...vig.params);
  const condCiudad = ciudades ? `AND c.ciudad IN (${ciudades.map(() => '?').join(',')})` : '';
  const reportes = db
    .prepare(
      `SELECT r.id, r.producto, r.marca, r.presentacion, r.precio, r.precio_lista, r.codigo_barras, r.fuente,
              c.nombre AS comercio_nombre, c.direccion AS comercio_direccion, c.ciudad AS comercio_ciudad
       FROM reportes r JOIN comercios c ON c.id = r.comercio_id
       WHERE r.oculto = 0 AND r.creado_en >= ? AND (r.vence_en IS NULL OR r.vence_en >= ?) ${condCiudad}`
    )
    .all(new Date(Date.now() - 60 * 86400000).toISOString(), fechaHoyUTC(), ...(ciudades || []));
  const indice = negocio.construirIndice({ filasSepa, reportes, ciudadDe: config.ciudadDeSucursal });
  cacheIndices.clear(); // una zona a la vez alcanza (memoria acotada)
  cacheIndices.set(clave, { indice, hasta: Date.now() + 10 * 60_000 });
  return indice;
}

function opcionesDe(q) {
  const estrategias = ['promedio', 'debajo_promedio', 'minimo', 'margen'];
  const pct = Number(q.pct);
  const redondeo = Number(q.redondeo);
  return {
    estrategia: estrategias.includes(q.estrategia) ? q.estrategia : 'promedio',
    pct: Number.isFinite(pct) ? Math.min(Math.max(pct, 0), 300) : 0,
    redondeo: [1, 10, 50, 100].includes(redondeo) ? redondeo : 10,
    limite: ['ambos', 'solo_subir', 'solo_bajar'].includes(q.limite) ? q.limite : 'ambos',
  };
}

function cargarLista(id, token) {
  const l = db.prepare('SELECT * FROM negocio_listas WHERE id = ? AND dispositivo_token = ?').get(String(id), token);
  if (!l) return null;
  return { ...l, columnas: JSON.parse(l.columnas), filas: JSON.parse(l.filas), mapeo: JSON.parse(l.mapeo) };
}

function registrarRutasNegocio(app, { requiereToken, ciudadesDe, sinCache, asegurarDispositivo }) {
  app.get('/api/negocio/listas', sinCache, requiereToken, (req, res) => {
    res.json(db.prepare('SELECT id, nombre, total_filas, creado_en, actualizado_en FROM negocio_listas WHERE dispositivo_token = ? ORDER BY actualizado_en DESC').all(req.token));
  });

  // POST /api/negocio/listas  (cuerpo: el archivo .xlsx o .csv crudo; header X-Nombre-Archivo)
  app.post('/api/negocio/listas', sinCache, requiereToken, express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
    try {
      const n = db.prepare('SELECT COUNT(*) AS n FROM negocio_listas WHERE dispositivo_token = ?').get(req.token).n;
      if (n >= MAX_LISTAS) return res.status(409).json({ error: `Podés guardar hasta ${MAX_LISTAS} listas. Borrá alguna vieja.` });
      const nombre = decodeURIComponent(String(req.get('X-Nombre-Archivo') || 'lista')).slice(0, 120);
      const matriz = await negocio.leerMatriz(req.body, nombre);
      const { columnas, filas } = negocio.separarEncabezado(matriz);
      if (!filas.length) return res.status(400).json({ error: 'La lista no tiene productos debajo de los títulos' });
      const mapeo = negocio.sugerirMapeo(columnas, filas);
      const id = crypto.randomBytes(9).toString('hex');
      const ahora = new Date().toISOString();
      asegurarDispositivo(req.token);
      db.prepare(
        `INSERT INTO negocio_listas (id, dispositivo_token, nombre, columnas, filas, mapeo, total_filas, creado_en, actualizado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, req.token, nombre, JSON.stringify(columnas), JSON.stringify(filas), JSON.stringify(mapeo), filas.length, ahora, ahora);
      res.status(201).json({ id, nombre, columnas, mapeo, total_filas: filas.length, muestra: filas.slice(0, 5), recortada: filas.length >= negocio.MAX_FILAS });
    } catch (err) {
      res.status(400).json({ error: err.message || 'No pudimos leer el archivo' });
    }
  });

  app.get('/api/negocio/listas/:id', sinCache, requiereToken, (req, res) => {
    const l = cargarLista(req.params.id, req.token);
    if (!l) return res.status(404).json({ error: 'No encontramos esa lista' });
    res.json({ id: l.id, nombre: l.nombre, columnas: l.columnas, mapeo: l.mapeo, total_filas: l.total_filas, muestra: l.filas.slice(0, 5) });
  });

  // PUT /api/negocio/listas/:id/mapeo {mapeo: {nombre, precio, costo, codigo, ean, rubro}}
  app.put('/api/negocio/listas/:id/mapeo', sinCache, requiereToken, (req, res) => {
    const l = cargarLista(req.params.id, req.token);
    if (!l) return res.status(404).json({ error: 'No encontramos esa lista' });
    const entrada = req.body?.mapeo || {};
    const mapeo = {};
    for (const campo of ['nombre', 'precio', 'costo', 'codigo', 'ean', 'rubro']) {
      const v = entrada[campo];
      if (v === null || v === '' || v === undefined) continue;
      const i = Number(v);
      if (Number.isInteger(i) && i >= 0 && i < l.columnas.length) mapeo[campo] = i;
    }
    if (mapeo.nombre == null && mapeo.ean == null) return res.status(400).json({ error: 'Elegí al menos la columna de descripción o la de código de barras' });
    if (mapeo.precio == null) return res.status(400).json({ error: 'Elegí la columna de tu precio de venta' });
    db.prepare('UPDATE negocio_listas SET mapeo = ?, actualizado_en = ? WHERE id = ?').run(JSON.stringify(mapeo), new Date().toISOString(), l.id);
    res.json({ ok: true, mapeo });
  });

  function comparar(req) {
    const l = cargarLista(req.params.id, req.token);
    if (!l) return null;
    const items = negocio.itemsDesdeFilas(l.filas, l.mapeo);
    const indice = indiceMercado(ciudadesDe(req));
    const resultados = negocio.compararLista(items, indice, opcionesDe(req.query));
    return { lista: l, resultados };
  }

  // GET /api/negocio/listas/:id/comparar?ciudades=comarca&estrategia=promedio&pct=0&redondeo=10&limite=ambos
  app.get('/api/negocio/listas/:id/comparar', sinCache, requiereToken, (req, res) => {
    const r = comparar(req);
    if (!r) return res.status(404).json({ error: 'No encontramos esa lista' });
    const cuenta = (e) => r.resultados.filter((x) => x.estado === e).length;
    res.json({
      nombre: r.lista.nombre,
      opciones: opcionesDe(req.query),
      resumen: {
        total: r.resultados.length,
        con_datos: r.resultados.filter((x) => x.mercado).length,
        caros: cuenta('caro'),
        baratos: cuenta('barato'),
        en_linea: cuenta('en_linea'),
        a_cambiar: r.resultados.filter((x) => x.sugerido && x.precio && Math.abs(x.sugerido - x.precio) >= 0.01).length,
      },
      resultados: r.resultados,
    });
  });

  app.get('/api/negocio/listas/:id/excel', sinCache, requiereToken, async (req, res) => {
    const r = comparar(req);
    if (!r) return res.status(404).json({ error: 'No encontramos esa lista' });
    const buf = await negocio.exportarXlsx({ columnas: r.lista.columnas, filas: r.lista.filas, resultados: r.resultados });
    const base = r.lista.nombre.replace(/\.(xlsx|csv|txt)$/i, '').replace(/[^\w\- ]+/g, '').trim() || 'lista';
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment(`${base} - precios sugeridos ${fechaHoyUTC()}.xlsx`).send(Buffer.from(buf));
  });

  app.delete('/api/negocio/listas/:id', sinCache, requiereToken, (req, res) => {
    const r = db.prepare('DELETE FROM negocio_listas WHERE id = ? AND dispositivo_token = ?').run(String(req.params.id), req.token);
    if (!r.changes) return res.status(404).json({ error: 'No encontramos esa lista' });
    res.json({ ok: true });
  });
}

module.exports = { registrarRutasNegocio, indiceMercado };
