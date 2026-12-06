// Precios reportados por vecinos: cualquier rubro (ropa, ferretería,
// almacenes de barrio…) en cualquier comercio de las 4 ciudades.
//
// Moderación "al instante, marcado": un reporte se ve enseguida con la
// etiqueta "reportado por un vecino". Otros vecinos votan si el precio
// sigue así (👍) o no (👎); con 3 o más 👎 y más 👎 que 👍, se oculta solo.
// Los reportes viejos (más de REPORTES_DIAS, 60 por defecto) dejan de
// mostrarse porque los precios cambian.
const express = require('express');
const db = require('./db');
const config = require('./config');
const fotos = require('./fotos');
const { extractorHabilitado, extraerPrecios, precioValido } = require('./extractor');
const { normalizarTexto, terminosDeBusqueda, escaparLike, fechaHoyUTC } = require('./precio');
const red = require('./red');

// tiendas.js requiere este módulo: se carga al usarlo para evitar el ciclo.
const tiendas = {
  get NO_TIENDA() {
    return require('./tiendas').NO_TIENDA;
  },
};
async function revisarWeb(id) {
  const t = require('./tiendas');
  const c = db.prepare('SELECT * FROM comercios WHERE id = ?').get(id);
  if (!c?.web) return;
  const d = await t.detectar(c.web);
  if (!d.plataforma) {
    db.prepare('UPDATE comercios SET tienda_estado = ?, tienda_detalle = ? WHERE id = ?').run(d.estado, d.detalle, id);
    return;
  }
  db.prepare("UPDATE comercios SET tienda_url = ?, tienda_plataforma = ?, tienda_estado = 'pendiente' WHERE id = ?").run(c.web, d.plataforma, id);
  await t.leerTienda(db.prepare('SELECT * FROM comercios WHERE id = ?').get(id));
}

const RUBROS = [
  'Almacén',
  'Limpieza',
  'Higiene y Perfumería',
  'Ropa y calzado',
  'Ferretería y construcción',
  'Muebles y colchones',
  'Librería',
  'Electrodomésticos y tecnología',
  'Hogar y bazar',
  'Farmacia',
  'Otros',
];
const FUENTES = ['etiqueta', 'ticket', 'publicacion', 'folleto', 'otro'];
const DIAS_VIGENCIA = Number(process.env.REPORTES_DIAS) || 60;
// Un folleto puede traer 50 productos: el tope diario cuenta productos.
const MAX_REPORTES_DIA = Number(process.env.REPORTES_MAX_POR_DIA) || 150;
const MAX_ITEMS_LOTE = 80;
// Un folleto de 16 páginas son 16 fotos y 16 lecturas.
const MAX_FOTOS_DIA = Number(process.env.FOTOS_MAX_POR_DIA) || 60;
const MAX_EXTRACCIONES_DIA = Number(process.env.EXTRACTOR_MAX_POR_DIA) || 40;
const DESMENTIDAS_PARA_OCULTAR = 3;

function texto(v, max) {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

function claveComercio(nombre, ciudad, direccion) {
  return `${normalizarTexto(nombre)}|${ciudad}|${normalizarTexto(direccion || '')}`;
}

// Las sucursales que informan al SEPA también son comercios donde un vecino
// puede reportar un precio (por ejemplo una oferta que no figura en SEPA).
function sembrarComerciosSepa() {
  const ins = db.prepare(
    `INSERT OR IGNORE INTO comercios (nombre, nombre_norm, ciudad, direccion, rubro, clave, sepa, creado_en)
     VALUES (?, ?, ?, ?, 'Supermercado', ?, 1, ?)`
  );
  const ahora = new Date().toISOString();
  for (const s of config.sucursales) {
    if (s.opcional) continue;
    ins.run(s.cadena, normalizarTexto(s.cadena), s.ciudad, s.direccion, claveComercio(s.cadena, s.ciudad, s.direccion), ahora);
  }
  const insDest = db.prepare(
    `INSERT OR IGNORE INTO comercios (nombre, nombre_norm, ciudad, direccion, rubro, clave, sepa, creado_en)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  );
  for (const c of config.comerciosDestacados || []) {
    insDest.run(c.nombre, normalizarTexto(c.nombre), c.ciudad, c.direccion, c.rubro, claveComercio(c.nombre, c.ciudad, c.direccion), ahora);
  }
}
sembrarComerciosSepa();

// "2026-12-13" válido, no pasado y a lo sumo 60 días adelante; si no, null.
function fechaVencimiento(v) {
  const s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const hoy = fechaHoyUTC();
  const max = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  return s >= hoy && s <= max ? s : null;
}

function hace(dias) {
  return new Date(Date.now() - dias * 86400000).toISOString();
}

function contarHoy(tabla, columnaFecha, token) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${tabla} WHERE dispositivo_token = ? AND ${columnaFecha} >= ?`).get(token, `${fechaHoyUTC()}T00:00:00`).n;
}

function filaAReporte(r, token) {
  return {
    id: r.id,
    producto: r.producto,
    marca: r.marca,
    presentacion: r.presentacion,
    rubro: r.rubro,
    precio: r.precio,
    precio_lista: r.precio_lista,
    codigo_barras: r.codigo_barras,
    foto_url: r.foto ? `/fotos/${r.foto}.jpg` : null,
    fuente: r.fuente,
    url: r.url || null,
    vence_en: r.vence_en || null,
    extraido_por_ia: !!r.extraido_por_ia,
    creado_en: r.creado_en,
    confirmaciones: r.confirmaciones,
    desmentidas: r.desmentidas,
    mio: !!token && r.dispositivo_token === token,
    mi_voto: r.mi_voto ?? 0,
    comercio: { id: r.comercio_id, nombre: r.comercio_nombre, ciudad: r.comercio_ciudad, direccion: r.comercio_direccion, sepa: !!r.comercio_sepa, web: r.comercio_web || null },
  };
}

// fuente: null (todas) | 'vecinos' | 'web' | 'testigo'
function buscarReportes({ q = '', ciudades = null, rubro = null, comercioId = null, fuente = null, limit = 30, offset = 0, token = null }) {
  const cond = ['r.oculto = 0', 'r.creado_en >= ?', '(r.vence_en IS NULL OR r.vence_en >= ?)'];
  const params = [token || '', hace(DIAS_VIGENCIA), fechaHoyUTC()];
  const terminos = terminosDeBusqueda(q);
  const soloDigitos = /^\d{8,14}$/.test(String(q).trim());
  if (soloDigitos) {
    cond.push('r.codigo_barras = ?');
    params.push(String(q).trim());
  } else {
    for (const t of terminos) {
      cond.push("r.busqueda LIKE ? ESCAPE '\\'");
      params.push(`%${escaparLike(t)}%`);
    }
  }
  if (ciudades?.length) {
    cond.push(`c.ciudad IN (${ciudades.map(() => '?').join(',')})`);
    params.push(...ciudades);
  }
  if (rubro) {
    cond.push('r.rubro = ?');
    params.push(rubro);
  }
  if (comercioId) {
    cond.push('r.comercio_id = ?');
    params.push(comercioId);
  }
  if (fuente === 'vecinos') cond.push("r.fuente NOT IN ('web', 'testigo')");
  else if (fuente === 'web' || fuente === 'testigo') {
    cond.push('r.fuente = ?');
    params.push(fuente);
  }
  const where = cond.join(' AND ');
  const base = `FROM reportes r JOIN comercios c ON c.id = r.comercio_id
    LEFT JOIN votos_reportes v ON v.reporte_id = r.id AND v.dispositivo_token = ?
    WHERE ${where}`;
  const total = db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...params).n;
  const filas = db
    .prepare(
      `SELECT r.*, v.voto AS mi_voto, c.nombre AS comercio_nombre, c.ciudad AS comercio_ciudad, c.direccion AS comercio_direccion, c.sepa AS comercio_sepa, c.web AS comercio_web
       ${base} ORDER BY CASE r.fuente WHEN 'testigo' THEN 2 WHEN 'web' THEN 1 ELSE 0 END, r.creado_en DESC, r.id DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);
  return { total, resultados: filas.map((r) => filaAReporte(r, token)) };
}

function recalcularVotos(reporteId) {
  const { si, no } = db
    .prepare(`SELECT COALESCE(SUM(voto = 1), 0) AS si, COALESCE(SUM(voto = -1), 0) AS no FROM votos_reportes WHERE reporte_id = ?`)
    .get(reporteId);
  const oculto = no >= DESMENTIDAS_PARA_OCULTAR && no > si ? 1 : 0;
  db.prepare('UPDATE reportes SET confirmaciones = ?, desmentidas = ?, oculto = ? WHERE id = ?').run(si, no, oculto, reporteId);
  return { confirmaciones: si, desmentidas: no, oculto: !!oculto };
}

// Registra las rutas en la app. `requiereToken`, `ciudadesDe`, `sinCache`
// y `entero` vienen de app.js para no duplicar validaciones.
function registrarRutas(app, { requiereToken, ciudadesDe, sinCache, entero, asegurarDispositivo }) {
  app.get('/api/reportes/config', (req, res) => {
    res.json({ rubros: RUBROS, fuentes: FUENTES, extractor: extractorHabilitado(), dias_vigencia: DIAS_VIGENCIA });
  });

  // GET /api/comercios?ciudades=comarca&q=ferre&rubro=Ropa y calzado&con_precios=1
  // Sin filtros devuelve la lista para elegir comercio al reportar; con
  // `directorio=1` agrega contacto, web, tienda online y cantidad de precios.
  app.get('/api/comercios', (req, res) => {
    const ciudades = ciudadesDe(req);
    const cond = [];
    const params = [];
    if (ciudades) {
      cond.push(`c.ciudad IN (${ciudades.map(() => '?').join(',')})`);
      params.push(...ciudades);
    }
    for (const t of terminosDeBusqueda(req.query.q || '')) {
      cond.push("c.nombre_norm LIKE ? ESCAPE '\\'");
      params.push(`%${escaparLike(t)}%`);
    }
    if (RUBROS.includes(req.query.rubro)) {
      cond.push('c.rubro = ?');
      params.push(req.query.rubro);
    }
    const vigentes = "r.comercio_id = c.id AND r.oculto = 0 AND r.creado_en >= ? AND (r.vence_en IS NULL OR r.vence_en >= ?)";
    const pv = [hace(DIAS_VIGENCIA), fechaHoyUTC()];
    if (req.query.con_precios === '1') {
      cond.push(`EXISTS (SELECT 1 FROM reportes r WHERE ${vigentes})`);
      params.push(...pv);
    }
    if (req.query.con_web === '1') cond.push('(c.web IS NOT NULL OR c.instagram IS NOT NULL OR c.facebook IS NOT NULL OR c.tiktok IS NOT NULL OR c.tienda_url IS NOT NULL)');
    const directorio = req.query.directorio === '1';
    const limit = entero(req.query.limit, 200, 1, 500);
    const offset = entero(req.query.offset, 0, 0, 100000);
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
    const total = directorio ? db.prepare(`SELECT COUNT(*) AS n FROM comercios c ${where}`).get(...params).n : null;
    const filas = db
      .prepare(
        `SELECT c.id, c.nombre, c.ciudad, c.direccion, c.rubro, c.sepa, c.origen, c.telefono, c.web, c.instagram, c.facebook, c.tiktok, c.lat, c.lon,
          c.tienda_url, c.tienda_plataforma, c.tienda_estado, c.tienda_productos, c.tienda_actualizado,
          (SELECT COUNT(*) FROM reportes r WHERE ${vigentes}) AS reportes
         FROM comercios c ${where}
         ORDER BY ${directorio ? '(c.tienda_estado = \'ok\') DESC, reportes DESC, c.sepa DESC, c.nombre_norm' : 'reportes DESC, c.sepa DESC, c.nombre'} LIMIT ? OFFSET ?`
      )
      .all(...pv, ...params, limit, offset);
    const lista = filas.map((c) => ({ ...c, sepa: !!c.sepa, tienda_ok: c.tienda_estado === 'ok' }));
    res.json(directorio ? { total, resultados: lista } : lista);
  });

  // Un vecino o el propio comercio suma la web / tienda online / Instagram.
  // Solo se puede completar lo que falta (no pisar lo que ya cargó otro).
  const SUGERENCIAS_WEB_DIA = 10;
  app.post('/api/comercios/:id/web', sinCache, requiereToken, (req, res) => {
    const id = entero(req.params.id, 0, 0, 1e9);
    const c = db.prepare('SELECT id, web, instagram, telefono, creado_por FROM comercios WHERE id = ?').get(id);
    if (!c) return res.status(404).json({ error: 'No encontramos ese comercio' });
    const n = db.prepare("SELECT veces FROM limites_diarios WHERE fecha = ? AND dispositivo_token = ? AND tipo = 'web'").get(fechaHoyUTC(), req.token)?.veces || 0;
    if (n >= SUGERENCIAS_WEB_DIA) return res.status(429).json({ error: 'Llegaste al máximo de sugerencias por hoy' });
    const propio = c.creado_por && c.creado_por === req.token;
    const cambios = {};
    if (req.body?.web) {
      if (c.web && !propio) return res.status(409).json({ error: 'Ese comercio ya tiene una web cargada' });
      try {
        cambios.web = red.normalizarUrl(req.body.web).href;
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }
      if (tiendas.NO_TIENDA.test(new URL(cambios.web).hostname)) {
        const h = new URL(cambios.web).hostname;
        if (/instagram/i.test(h)) {
          cambios.instagram = new URL(cambios.web).pathname.split('/').filter(Boolean)[0] || null;
          delete cambios.web;
        }
      }
    }
    if (req.body?.instagram && !c.instagram) {
      const u = String(req.body.instagram).replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
      if (!/^[A-Za-z0-9._]{1,30}$/.test(u)) return res.status(400).json({ error: 'El usuario de Instagram no es válido' });
      cambios.instagram = u;
    }
    if (req.body?.telefono && !c.telefono) cambios.telefono = texto(req.body.telefono, 40);
    if (!Object.keys(cambios).length) return res.status(400).json({ error: 'No hay nada nuevo para cargar' });
    db.prepare(
      `UPDATE comercios SET web = COALESCE(?, web), instagram = COALESCE(?, instagram), telefono = COALESCE(?, telefono),
         tienda_url = CASE WHEN ? IS NOT NULL THEN NULL ELSE tienda_url END,
         tienda_estado = CASE WHEN ? IS NOT NULL THEN NULL ELSE tienda_estado END WHERE id = ?`
    ).run(cambios.web || null, cambios.instagram || null, cambios.telefono || null, cambios.web || null, cambios.web || null, id);
    db.prepare(
      "INSERT INTO limites_diarios (fecha, dispositivo_token, tipo, veces) VALUES (?, ?, 'web', 1) ON CONFLICT(fecha, dispositivo_token, tipo) DO UPDATE SET veces = veces + 1"
    ).run(fechaHoyUTC(), req.token);
    // Si es una web, se revisa enseguida (en segundo plano) si tiene tienda.
    if (cambios.web && process.env.TIENDAS_DESACTIVADAS !== '1') {
      revisarWeb(id).catch(() => {});
    }
    res.json({ ok: true, revisando: !!cambios.web });
  });

  app.post('/api/comercios', sinCache, requiereToken, (req, res) => {
    const nombre = texto(req.body?.nombre, 80);
    const ciudad = String(req.body?.ciudad || '');
    const direccion = texto(req.body?.direccion, 120);
    const rubro = RUBROS.includes(req.body?.rubro) ? req.body.rubro : null;
    if (!nombre || nombre.length < 2) return res.status(400).json({ error: 'Escribí el nombre del comercio' });
    if (!config.ciudadPorId[ciudad]) return res.status(400).json({ error: 'Elegí la ciudad del comercio' });
    const clave = claveComercio(nombre, ciudad, direccion);
    const existente = db.prepare('SELECT id FROM comercios WHERE clave = ?').get(clave);
    if (existente) return res.json({ id: existente.id, existente: true });
    const r = db
      .prepare('INSERT INTO comercios (nombre, nombre_norm, ciudad, direccion, rubro, clave, creado_en, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(nombre, normalizarTexto(nombre), ciudad, direccion, rubro, clave, new Date().toISOString(), req.token);
    res.status(201).json({ id: r.lastInsertRowid });
  });

  // POST /api/fotos  (cuerpo: la imagen JPEG cruda, Content-Type: image/jpeg)
  app.post('/api/fotos', sinCache, requiereToken, express.raw({ type: 'image/jpeg', limit: fotos.MAX_BYTES }), (req, res) => {
    if (contarHoy('fotos', 'creado_en', req.token) >= MAX_FOTOS_DIA) return res.status(429).json({ error: 'Llegaste al máximo de fotos por hoy' });
    try {
      const { id, bytes } = fotos.guardarFoto(req.body);
      db.prepare('INSERT INTO fotos (id, dispositivo_token, bytes, creado_en) VALUES (?, ?, ?, ?)').run(id, req.token, bytes, new Date().toISOString());
      res.status(201).json({ id, url: `/fotos/${id}.jpg` });
    } catch (err) {
      res.status(400).json({ error: err.message === 'No es un JPEG' ? 'La foto tiene que ser JPEG' : err.message });
    }
  });

  // POST /api/fotos/:id/extraer -> productos y precios leídos por la IA
  app.post('/api/fotos/:id/extraer', sinCache, requiereToken, async (req, res) => {
    if (!extractorHabilitado()) return res.status(503).json({ error: 'El lector de fotos no está activado en este servidor' });
    const foto = db.prepare('SELECT id FROM fotos WHERE id = ? AND dispositivo_token = ?').get(req.params.id, req.token);
    const buf = foto && fotos.leerFoto(foto.id);
    if (!buf) return res.status(404).json({ error: 'No encontramos esa foto' });
    const hoy = fechaHoyUTC();
    const uso = db.prepare('SELECT veces FROM uso_extractor WHERE fecha = ? AND dispositivo_token = ?').get(hoy, req.token)?.veces || 0;
    if (uso >= MAX_EXTRACCIONES_DIA) return res.status(429).json({ error: 'Llegaste al máximo de fotos leídas por hoy. Podés cargar el precio a mano.' });
    db.prepare(
      `INSERT INTO uso_extractor (fecha, dispositivo_token, veces) VALUES (?, ?, 1)
       ON CONFLICT(fecha, dispositivo_token) DO UPDATE SET veces = veces + 1`
    ).run(hoy, req.token);
    try {
      res.json(await extraerPrecios(buf));
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // GET /api/reportes?q=zapatillas&ciudades=comarca&rubro=Ropa y calzado
  app.get('/api/reportes', sinCache, (req, res) => {
    const token = String(req.get('X-Dispositivo-Token') || '') || null;
    res.json(
      buscarReportes({
        q: String(req.query.q || '').slice(0, 80),
        ciudades: ciudadesDe(req),
        rubro: RUBROS.includes(req.query.rubro) ? req.query.rubro : null,
        comercioId: req.query.comercio_id ? entero(req.query.comercio_id, 0, 0, 1e9) : null,
        fuente: ['vecinos', 'web', 'testigo'].includes(req.query.fuente) ? req.query.fuente : null,
        limit: entero(req.query.limit, 30, 1, 100),
        offset: entero(req.query.offset, 0, 0, 10000),
        token,
      })
    );
  });

  // Valida comercio y foto (comunes a un reporte suelto y a un folleto).
  function validarContexto(b, token) {
    const comercioId = Number(b.comercio_id);
    const comercio = Number.isInteger(comercioId) && db.prepare('SELECT id FROM comercios WHERE id = ?').get(comercioId);
    if (!comercio) return { error: 'Elegí en qué comercio viste el precio' };
    let foto = null;
    if (b.foto_id) {
      const f = db.prepare('SELECT id FROM fotos WHERE id = ? AND dispositivo_token = ?').get(String(b.foto_id), token);
      if (!f) return { error: 'La foto no es válida' };
      foto = f.id;
    }
    return { comercio, foto };
  }

  const insertReporte = db.prepare(
    `INSERT INTO reportes (comercio_id, producto, busqueda, marca, presentacion, rubro, precio, precio_lista, codigo_barras, foto, fuente, extraido_por_ia, dispositivo_token, creado_en, vence_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  // Valida un producto; devuelve los valores para insertReporte o {error}.
  function filaReporte(it, ctx) {
    const producto = texto(it.producto, 120);
    const precio = precioValido(it.precio);
    if (!producto || producto.length < 2) return { error: 'Escribí qué producto es' };
    if (!precio) return { error: 'El precio no es válido' };
    const lista = precioValido(it.precio_lista);
    const codigo = String(it.codigo_barras || '').replace(/\D/g, '');
    const marca = texto(it.marca, 60);
    return {
      valores: [
        ctx.comercio.id,
        producto,
        normalizarTexto(`${producto} ${marca || ''}`),
        marca,
        texto(it.presentacion, 40),
        RUBROS.includes(it.rubro || ctx.rubro) ? it.rubro || ctx.rubro : 'Otros',
        precio,
        lista && lista > precio ? lista : null,
        codigo.length >= 8 && codigo.length <= 14 ? codigo : null,
        ctx.foto,
        FUENTES.includes(ctx.fuente) ? ctx.fuente : 'otro',
        ctx.extraido_por_ia ? 1 : 0,
        ctx.token,
        new Date().toISOString(),
        ctx.vence_en,
      ],
    };
  }

  app.post('/api/reportes', sinCache, requiereToken, (req, res) => {
    const b = req.body || {};
    const c = validarContexto(b, req.token);
    if (c.error) return res.status(400).json({ error: c.error });
    if (contarHoy('reportes', 'creado_en', req.token) >= MAX_REPORTES_DIA) return res.status(429).json({ error: 'Llegaste al máximo de reportes por hoy. ¡Gracias por ayudar!' });
    const ctx = { ...c, rubro: b.rubro, fuente: b.fuente, extraido_por_ia: b.extraido_por_ia, token: req.token, vence_en: fechaVencimiento(b.vence_en) };
    const f = filaReporte(b, ctx);
    if (f.error) return res.status(400).json({ error: f.error });
    asegurarDispositivo(req.token);
    const r = insertReporte.run(...f.valores);
    res.status(201).json({ id: r.lastInsertRowid });
  });

  // POST /api/reportes/lote: un folleto entero de una vez.
  // {comercio_id, foto_id, fuente, rubro, vence_en, items:[{producto, precio, precio_lista, marca, presentacion}]}
  app.post('/api/reportes/lote', sinCache, requiereToken, (req, res) => {
    const b = req.body || {};
    const items = Array.isArray(b.items) ? b.items.slice(0, MAX_ITEMS_LOTE) : [];
    if (!items.length) return res.status(400).json({ error: 'No hay productos para publicar' });
    const c = validarContexto(b, req.token);
    if (c.error) return res.status(400).json({ error: c.error });
    const hoy = contarHoy('reportes', 'creado_en', req.token);
    if (hoy + items.length > MAX_REPORTES_DIA) return res.status(429).json({ error: `Hoy podés publicar ${Math.max(0, MAX_REPORTES_DIA - hoy)} productos más` });
    const ctx = { ...c, rubro: b.rubro, fuente: b.fuente || 'folleto', extraido_por_ia: true, token: req.token, vence_en: fechaVencimiento(b.vence_en) };
    const filas = [];
    const descartados = [];
    items.forEach((it, i) => {
      const f = filaReporte(it || {}, ctx);
      if (f.error) descartados.push({ indice: i, error: f.error });
      else filas.push(f.valores);
    });
    if (!filas.length) return res.status(400).json({ error: 'Ningún producto tiene nombre y precio válidos', descartados });
    asegurarDispositivo(req.token);
    db.transaction(() => filas.forEach((v) => insertReporte.run(...v)))();
    res.status(201).json({ publicados: filas.length, descartados });
  });

  // POST /api/reportes/:id/voto {voto: 1 | -1 | 0}
  app.post('/api/reportes/:id/voto', sinCache, requiereToken, (req, res) => {
    const id = Number(req.params.id);
    const voto = Number(req.body?.voto);
    if (![1, -1, 0].includes(voto)) return res.status(400).json({ error: 'Voto inválido' });
    const rep = db.prepare('SELECT id, dispositivo_token FROM reportes WHERE id = ?').get(id);
    if (!rep) return res.status(404).json({ error: 'Ese reporte no existe' });
    if (rep.dispositivo_token === req.token) return res.status(400).json({ error: 'No podés votar tu propio reporte' });
    if (voto === 0) db.prepare('DELETE FROM votos_reportes WHERE reporte_id = ? AND dispositivo_token = ?').run(id, req.token);
    else
      db.prepare(
        `INSERT INTO votos_reportes (reporte_id, dispositivo_token, voto, creado_en) VALUES (?, ?, ?, ?)
         ON CONFLICT(reporte_id, dispositivo_token) DO UPDATE SET voto = excluded.voto`
      ).run(id, req.token, voto, new Date().toISOString());
    res.json(recalcularVotos(id));
  });

  app.delete('/api/reportes/:id', sinCache, requiereToken, (req, res) => {
    const rep = db.prepare('SELECT id, foto FROM reportes WHERE id = ? AND dispositivo_token = ?').get(Number(req.params.id), req.token);
    if (!rep) return res.status(404).json({ error: 'Solo podés borrar tus propios reportes' });
    db.prepare('DELETE FROM reportes WHERE id = ?').run(rep.id);
    if (rep.foto && !db.prepare('SELECT 1 FROM reportes WHERE foto = ?').get(rep.foto)) {
      fotos.borrarFoto(rep.foto);
      db.prepare('DELETE FROM fotos WHERE id = ?').run(rep.foto);
    }
    res.json({ ok: true });
  });

  // Fotos públicas de los reportes (sin metadatos).
  app.get('/fotos/:archivo', (req, res) => {
    const m = String(req.params.archivo).match(/^([a-f0-9]{24})\.jpg$/);
    const ruta = m && fotos.rutaFoto(m[1]);
    if (!ruta) return res.status(404).end();
    res.set('Cache-Control', 'public, max-age=2592000, immutable');
    res.type('image/jpeg').sendFile(ruta);
  });
}

module.exports = { registrarRutas, buscarReportes, recalcularVotos, RUBROS, FUENTES, claveComercio, fechaVencimiento, DESMENTIDAS_PARA_OCULTAR };
