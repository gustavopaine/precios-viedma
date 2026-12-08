// Definición de la app Express (rutas + middlewares). Separada de index.js
// (que hace el listen y arranca el scheduler) para poder testear la API
// levantándola en un puerto efímero con una DB temporal.
require('dotenv').config({ quiet: true });
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const helmet = require('helmet');
const compression = require('compression');
const db = require('./db');
const config = require('./config');
const consultas = require('./consultas');
const { calcularChanguito } = require('./changuito');
const { CANASTA, calcularCostoCanasta, calcularCanastaComparable, variacionPorCadena } = require('./canasta');
const { enviarMensajeTelegram } = require('./telegram');
const { registrarEvento, resumenMetricas } = require('./metricas');
const { mejorPrecio, numeroValido } = require('./precio');
const { escapeHtml } = require('./alertas');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // detrás del proxy de Fly.io: req.ip = IP real del cliente

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        // https: fotos de productos de las tiendas online (sus CDN).
        'img-src': ["'self'", 'data:', 'blob:', 'https:'],
        'connect-src': ["'self'"],
        'upgrade-insecure-requests': process.env.NODE_ENV === 'production' ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);
app.use(compression());
app.use(express.json({ limit: '50kb' }));

// ---- Rate limit simple en memoria (por IP) para /api ----
// Sin dependencia externa: ventana fija de 60s. Protege la búsqueda (la
// consulta más cara) y los endpoints que escriben en la DB.
const LIMITE_POR_MINUTO = Number(process.env.RATE_LIMIT_POR_MINUTO) || 240;
const contadores = new Map();
setInterval(() => contadores.clear(), 60_000).unref();
function rateLimit(req, res, next) {
  const ip = req.ip || 'desconocida';
  const n = (contadores.get(ip) || 0) + 1;
  contadores.set(ip, n);
  res.set('RateLimit-Limit', String(LIMITE_POR_MINUTO));
  res.set('RateLimit-Remaining', String(Math.max(0, LIMITE_POR_MINUTO - n)));
  if (n > LIMITE_POR_MINUTO) {
    res.set('Retry-After', '60');
    return res.status(429).json({ error: 'Demasiadas consultas, probá de nuevo en un minuto.' });
  }
  next();
}
app.use('/api', rateLimit);

// Los datos cambian una vez por día: un cache corto en las GET públicas
// alivia el server sin mostrar precios viejos.
function cachePublico(segundos) {
  return (req, res, next) => {
    res.set('Cache-Control', `public, max-age=${segundos}`);
    next();
  };
}
function sinCache(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

// ---- Validaciones ----
const RE_TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const RE_PRODUCTO_ID = /^[A-Za-z0-9._-]{1,40}$/;
const RE_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

function tokenDispositivo(req) {
  const t = (req.get('X-Dispositivo-Token') || '').trim();
  return RE_TOKEN.test(t) ? t : null;
}

function requiereToken(req, res, next) {
  const token = tokenDispositivo(req);
  if (!token) return res.status(400).json({ error: 'Falta o es inválido el header X-Dispositivo-Token' });
  req.token = token;
  next();
}

function asegurarDispositivo(token) {
  db.prepare('INSERT OR IGNORE INTO dispositivos (token, creado_en) VALUES (?, ?)').run(token, new Date().toISOString());
}

// ?ciudades=viedma,patagones | ?ciudades=comarca | (nada = todas)
function ciudadesDe(req) {
  return config.resolverCiudades(req.query.ciudades ?? req.body?.ciudades);
}

function entero(v, def, min, max) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(n, min), max);
}

// ---- Salud ----
app.get('/healthz', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message });
  }
});

// ---- Estado / sucursales ----
app.get('/api/estado', cachePublico(60), (req, res) => {
  const vig = consultas.fechasVigentes();
  const fecha = vig.reduce((m, v) => (v.fecha > m ? v.fecha : m), '') || null;
  const { total } = db.prepare('SELECT COALESCE(SUM(filas),0) AS total FROM sync_log s JOIN (SELECT cadena, direccion, MAX(fecha) f FROM sync_log WHERE filas > 0 GROUP BY cadena, direccion) u ON s.cadena=u.cadena AND s.direccion=u.direccion AND s.fecha=u.f').get();
  const ultimoSync = db.prepare('SELECT MAX(corrido_en) AS t FROM sync_log').get().t;
  res.json({ fecha, total, sucursales_vigentes: vig.length, ultimo_sync: ultimoSync });
});

app.get('/api/sucursales', cachePublico(300), (req, res) => {
  res.json(consultas.estadoSucursales(config.sucursales));
});

// ---- Búsqueda ----
// GET /api/buscar?q=aceite cocinero&orden=precio&limit=40&offset=0&rubro=Limpieza
app.get('/api/buscar', cachePublico(60), (req, res) => {
  const q = String(req.query.q || '').slice(0, 80).trim();
  if (q.length < 2) return res.json({ total: 0, resultados: [] });
  const orden = String(req.query.orden || 'relevancia');
  const limit = entero(req.query.limit, 40, 1, 100);
  const offset = entero(req.query.offset, 0, 0, 5000);
  const rubro = req.query.rubro ? String(req.query.rubro).slice(0, 40) : null;
  if (offset === 0) registrarEvento(db, 'busqueda', q);
  const cadena = req.query.cadena ? String(req.query.cadena).slice(0, 60) : null;
  res.json(consultas.buscarProductos({ q, orden, limit, offset, rubro, cadena, ciudades: ciudadesDe(req) }));
});

// GET /api/producto/:id -> detalle vigente (o último dato conocido)
app.get('/api/producto/:id', cachePublico(60), (req, res) => {
  const id = String(req.params.id).trim();
  if (!RE_PRODUCTO_ID.test(id)) return res.status(400).json({ error: 'Código de producto inválido' });
  registrarEvento(db, 'producto_vista');
  const p = consultas.productoVigente(id, ciudadesDe(req));
  if (p) return res.json({ ...p, vigente: true });
  const ultimo = consultas.ultimoDatoConocido(id);
  if (ultimo) return res.json({ ...ultimo, precios: [], vigente: false });
  res.status(404).json({ error: 'Producto no encontrado' });
});

// GET /api/historico?producto_id=X[&direccion=Y][&dias=180]
// Sin direccion devuelve todas las sucursales (para graficar comparando).
app.get('/api/historico', cachePublico(300), (req, res) => {
  const productoId = String(req.query.producto_id || '').trim();
  const direccion = req.query.direccion ? String(req.query.direccion).trim().slice(0, 120) : null;
  if (!RE_PRODUCTO_ID.test(productoId)) return res.status(400).json({ error: 'Falta o es inválido producto_id' });
  const dias = entero(req.query.dias, 180, 0, 3650);
  res.json(consultas.historicoProducto(productoId, { dias, direccion, ciudades: ciudadesDe(req) }));
});

// GET /api/ofertas?limit=50&cadena=La Anónima
app.get('/api/ofertas', cachePublico(120), (req, res) => {
  const limit = entero(req.query.limit, 50, 1, 300);
  const cadena = req.query.cadena ? String(req.query.cadena).slice(0, 60) : null;
  res.json(consultas.ofertas({ limit, cadena, ciudades: ciudadesDe(req) }));
});

// ---- Changuito ----
// POST /api/changuito {items: [{producto_id, cantidad}]}  (o el formato viejo {producto_ids: [...]})
app.post('/api/changuito', sinCache, (req, res) => {
  const body = req.body || {};
  let items = [];
  if (Array.isArray(body.items)) items = body.items.map((i) => ({ id: String(i?.producto_id || ''), cantidad: i?.cantidad }));
  else if (Array.isArray(body.producto_ids)) items = body.producto_ids.map((id) => ({ id: String(id || ''), cantidad: 1 }));
  items = items.filter((i) => RE_PRODUCTO_ID.test(i.id));
  const ids = [...new Set(items.map((i) => i.id))].slice(0, 150);
  if (!ids.length) return res.status(400).json({ error: 'El changuito está vacío' });
  const cantidades = Object.fromEntries(items.map((i) => [i.id, i.cantidad]));
  registrarEvento(db, 'changuito');

  const filas = consultas.filasVigentesDe(ids, ciudadesDe(req));
  const resultado = calcularChanguito(filas, ids, cantidades);
  // Nombres para mostrar (el cliente puede no tenerlos si el changuito vino de un link compartido)
  const nombres = {};
  for (const f of filas) if (!nombres[f.producto_id]) nombres[f.producto_id] = f.producto_nombre;
  res.json({ ...resultado, nombres });
});

// ---- Dispositivo / seguidos ----
app.get('/api/seguidos', sinCache, requiereToken, (req, res) => {
  const rows = db
    .prepare('SELECT producto_id, producto_nombre, agregado_en, ultimo_precio, precio_objetivo FROM seguidos WHERE dispositivo_token = ? ORDER BY agregado_en DESC')
    .all(req.token);
  // Precio vigente de hoy de cada seguido (mejor entre sucursales de su zona).
  const filas = consultas.filasVigentesDe(rows.map((r) => r.producto_id), ciudadesDe(req));
  const mejores = {};
  for (const f of filas) {
    const p = mejorPrecio(f);
    if (p === undefined) continue;
    if (!mejores[f.producto_id] || p < mejores[f.producto_id].precio) mejores[f.producto_id] = { precio: p, cadena: f.cadena, direccion: f.direccion };
  }
  res.json(rows.map((r) => ({ ...r, actual: mejores[r.producto_id] || null })));
});

app.post('/api/seguidos', sinCache, requiereToken, (req, res) => {
  const { producto_id, producto_nombre, precio_objetivo } = req.body || {};
  if (!RE_PRODUCTO_ID.test(String(producto_id || '')) || !producto_nombre) {
    return res.status(400).json({ error: 'Falta producto_id o producto_nombre' });
  }
  const cuantos = db.prepare('SELECT COUNT(*) AS n FROM seguidos WHERE dispositivo_token = ?').get(req.token).n;
  if (cuantos >= 200) return res.status(409).json({ error: 'Llegaste al máximo de 200 productos seguidos' });

  asegurarDispositivo(req.token);
  // Se guarda el precio de hoy como "último visto" para que la primera
  // alerta compare contra hoy (antes el primer día no comparaba nada).
  const filas = consultas.filasVigentesDe([String(producto_id)], ciudadesDe(req));
  const hoy = filas.map(mejorPrecio).filter((x) => x !== undefined);
  const precioHoy = hoy.length ? Math.min(...hoy) : null;
  const objetivo = numeroValido(Number(precio_objetivo)) ? Number(precio_objetivo) : null;

  db.prepare(
    `INSERT INTO seguidos (producto_id, dispositivo_token, producto_nombre, agregado_en, ultimo_precio, precio_objetivo)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(producto_id, dispositivo_token) DO UPDATE SET precio_objetivo = COALESCE(excluded.precio_objetivo, seguidos.precio_objetivo)`
  ).run(String(producto_id), req.token, String(producto_nombre).slice(0, 200), new Date().toISOString(), precioHoy, objetivo);
  registrarEvento(db, 'seguir');
  res.status(201).json({ ok: true });
});

// PATCH /api/seguidos/:id {precio_objetivo: number|null}
app.patch('/api/seguidos/:id', sinCache, requiereToken, (req, res) => {
  const v = req.body?.precio_objetivo;
  const objetivo = v === null || v === '' ? null : Number(v);
  if (objetivo !== null && !numeroValido(objetivo)) return res.status(400).json({ error: 'Precio objetivo inválido' });
  const r = db.prepare('UPDATE seguidos SET precio_objetivo = ? WHERE producto_id = ? AND dispositivo_token = ?').run(objetivo, req.params.id, req.token);
  if (!r.changes) return res.status(404).json({ error: 'No seguís ese producto' });
  res.json({ ok: true });
});

app.delete('/api/seguidos/:id', sinCache, requiereToken, (req, res) => {
  db.prepare('DELETE FROM seguidos WHERE producto_id = ? AND dispositivo_token = ?').run(req.params.id, req.token);
  res.json({ ok: true });
});

app.get('/api/dispositivo', sinCache, requiereToken, (req, res) => {
  const row = db.prepare('SELECT email, telegram_chat_id, ciudades FROM dispositivos WHERE token = ?').get(req.token);
  res.json({ email: row ? row.email : null, telegramVinculado: !!row?.telegram_chat_id, ciudades: row?.ciudades ? row.ciudades.split(',') : null });
});

// PUT /api/dispositivo/ciudades {ciudades: ['viedma','patagones']} -> zona
// del dispositivo, para que las alertas comparen solo precios de su zona.
app.put('/api/dispositivo/ciudades', sinCache, requiereToken, (req, res) => {
  const ciudades = config.resolverCiudades(req.body?.ciudades);
  const ahora = new Date().toISOString();
  db.prepare(
    `INSERT INTO dispositivos (token, ciudades, creado_en, actualizado_en) VALUES (?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET ciudades = excluded.ciudades, actualizado_en = excluded.actualizado_en`
  ).run(req.token, ciudades ? ciudades.join(',') : null, ahora, ahora);
  res.json({ ok: true, ciudades });
});

app.post('/api/dispositivo', sinCache, requiereToken, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (email && (!RE_EMAIL.test(email) || email.length > 254)) return res.status(400).json({ error: 'El mail no parece válido' });
  const ahora = new Date().toISOString();
  db.prepare(
    `INSERT INTO dispositivos (token, email, creado_en, actualizado_en) VALUES (?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET email = excluded.email, actualizado_en = excluded.actualizado_en`
  ).run(req.token, email || null, ahora, ahora);
  res.status(201).json({ ok: true, email: email || null });
});

// DELETE /api/dispositivo/telegram -> desvincula Telegram
app.delete('/api/dispositivo/telegram', sinCache, requiereToken, (req, res) => {
  db.prepare('UPDATE dispositivos SET telegram_chat_id = NULL WHERE token = ?').run(req.token);
  res.json({ ok: true });
});

// GET /api/baja?t=<token> -> link "dejar de recibir avisos" de los mails.
app.get('/api/baja', sinCache, (req, res) => {
  const t = String(req.query.t || '');
  if (RE_TOKEN.test(t)) db.prepare('UPDATE dispositivos SET email = NULL WHERE token = ?').run(t);
  res
    .type('html')
    .send(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Precios Viedma</title>
      <body style="font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 1rem;text-align:center">
      <h1>Listo 👋</h1><p>No te vamos a mandar más avisos por mail. Podés volver a activarlos desde la app cuando quieras.</p>
      <p><a href="/">Volver a Precios Viedma</a></p></body>`
    );
});

app.get('/api/config-publica', cachePublico(60), (req, res) => {
  res.json({
    telegramBotUsername: process.env.TELEGRAM_BOT_USERNAME || null,
    mailHabilitado: !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
    cadenas: [...new Set(config.sucursales.map((s) => s.cadena))],
    ciudades: config.ciudades.map(({ id, nombre, zona }) => ({ id, nombre, zona })),
    zonas: config.zonas,
    // con_datos: si la sucursal tiene precios vigentes (Diarco hoy no informa
    // al SEPA): la app no ofrece filtrar por cadenas sin datos.
    sucursales: consultas.estadoSucursales(config.sucursales).map(({ cadena, direccion, ciudad, vigente }) => ({ cadena, direccion, ciudad, con_datos: vigente })),
  });
});

// Telegram llama acá cuando alguien le escribe al bot. Entiende
// "/start <token>" (deep link desde la app) y "/stop" (desvincular).
app.post('/api/telegram-webhook', (req, res) => {
  const secreto = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (secreto) {
    const recibido = Buffer.from(req.get('X-Telegram-Bot-Api-Secret-Token') || '');
    const esperado = Buffer.from(secreto);
    if (recibido.length !== esperado.length || !crypto.timingSafeEqual(recibido, esperado)) {
      return res.status(401).json({ error: 'No autorizado' });
    }
  }

  const mensaje = req.body?.message;
  const texto = mensaje?.text || '';
  const chatId = mensaje?.chat?.id != null ? String(mensaje.chat.id) : null;
  const responder = (t) => chatId && enviarMensajeTelegram(chatId, t).catch((err) => console.error('Telegram:', err.message));

  const start = texto.match(/^\/start\s+([A-Za-z0-9_-]{16,64})\s*$/);
  if (start && chatId) {
    db.prepare(
      `INSERT INTO dispositivos (token, telegram_chat_id, creado_en) VALUES (?, ?, ?)
       ON CONFLICT(token) DO UPDATE SET telegram_chat_id = excluded.telegram_chat_id`
    ).run(start[1], chatId, new Date().toISOString());
    responder('✅ Listo, te vamos a avisar acá cuando baje de precio algo que sigas en Precios Viedma.\n\nMandá /stop para dejar de recibir avisos.');
  } else if (/^\/stop\b/.test(texto) && chatId) {
    db.prepare('UPDATE dispositivos SET telegram_chat_id = NULL WHERE telegram_chat_id = ?').run(chatId);
    responder('🔕 Listo, no te mandamos más avisos por acá.');
  } else if (/^\/start\s*$/.test(texto)) {
    responder('Hola 👋 Para vincular tus avisos abrí Precios Viedma y tocá "Vincular Telegram" en Ajustes.');
  }
  res.json({ ok: true }); // Telegram espera 200 siempre
});

// ---- Canasta básica ----
function filasCanasta(ciudades) {
  const ids = CANASTA.map((p) => p.producto_id);
  return db
    .prepare(`SELECT fecha, cadena, direccion, producto_id, producto_nombre, precio_lista, precio_promo1, precio_promo2 FROM precios WHERE producto_id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids)
    .filter((r) => !ciudades || ciudades.includes(config.ciudadDeSucursal(r.cadena, r.direccion)));
}

app.get('/api/canasta', cachePublico(300), (req, res) => {
  registrarEvento(db, 'canasta_vista');
  const ciudades = ciudadesDe(req);
  const ids = CANASTA.map((p) => p.producto_id);
  const rows = filasCanasta(ciudades);

  const serie = calcularCostoCanasta(rows, ids);
  const comparable = calcularCanastaComparable(rows, ids);

  // Detalle del día más reciente: precio de cada producto en cada cadena.
  const vigentes = consultas.filasVigentesDe(ids, ciudades);
  const detalle = CANASTA.map((p) => {
    const precios = {};
    let nombre = null;
    for (const f of vigentes.filter((v) => v.producto_id === p.producto_id)) {
      const mp = mejorPrecio(f);
      if (mp === undefined) continue;
      nombre = nombre || f.producto_nombre;
      if (precios[f.cadena] === undefined || mp < precios[f.cadena]) precios[f.cadena] = mp;
    }
    return { ...p, producto_nombre: nombre, precios };
  });

  const estado = consultas.fechasVigentes().reduce((m, v) => (v.fecha > m ? v.fecha : m), '') || null;
  res.json({
    canasta: CANASTA,
    serie,
    comparable,
    variacion: variacionPorCadena(serie),
    detalle,
    fuente: 'SEPA (Sistema Electrónico de Publicidad de Precios Argentinos) - Gobierno Nacional',
    actualizado: estado,
    ciudades: ciudades || config.ciudades.map((c) => c.id),
  });
});

// GET /api/canasta.csv -> descarga para prensa / municipio
app.get('/api/canasta.csv', cachePublico(300), (req, res) => {
  const ids = CANASTA.map((p) => p.producto_id);
  const ciudades = ciudadesDe(req);
  const serie = calcularCostoCanasta(filasCanasta(ciudades), ids);
  const lineas = ['fecha,cadena,total,productos_disponibles,productos_canasta', ...serie.map((s) => `${s.fecha},"${s.cadena}",${s.total.toFixed(2)},${s.disponibles},${s.de}`)];
  res.type('text/csv; charset=utf-8').attachment(`canasta-${ciudades ? ciudades.join('-') : 'zona'}.csv`).send('﻿' + lineas.join('\n'));
});

// ---- Pedido automático de canasta básica ----
// GET /api/pedido-canasta?ciudades=comarca -> la opción más barata por
// kilo/litro/unidad de cada producto básico, contando ofertas.
app.get('/api/pedido-canasta', cachePublico(120), (req, res) => {
  const { armarPedido, terminosPrefiltro } = require('./pedido');
  const ciudades = ciudadesDe(req);
  const vig = consultas.filtroVigente('', ciudades);
  const terminos = terminosPrefiltro();
  const filas = db
    .prepare(
      `SELECT * FROM precios WHERE ${vig.sql} AND (${terminos.map(() => 'busqueda LIKE ?').join(' OR ')})`
    )
    .all(...vig.params, ...terminos.map((t) => `%${t}%`))
    .map((f) => ({ ...f, ciudad: config.ciudadDeSucursal(f.cadena, f.direccion) }));
  const pedido = armarPedido(filas);
  for (const it of pedido.items) {
    for (const o of [it.mejor, ...it.alternativas].filter(Boolean)) o.ciudad = config.ciudadDeSucursal(o.cadena, o.direccion);
  }
  res.json(pedido);
});

// ---- Precios reportados por vecinos (etapa 2) ----
require('./reportes').registrarRutas(app, { requiereToken, ciudadesDe, sinCache, entero, asegurarDispositivo });

// ---- Mi negocio: comparar la lista de precios de un comercio con el mercado ----
require('./negocio-rutas').registrarRutasNegocio(app, { requiereToken, ciudadesDe, sinCache, asegurarDispositivo });
require('./folletos').registrarRutasFolletos(app, { requiereToken, sinCache });
require('./online').registrarRutasOnline(app, { sinCache });

// ---- Métricas (protegidas con METRICAS_TOKEN si está definido) ----
app.get('/api/metricas', sinCache, (req, res) => {
  const esperado = process.env.METRICAS_TOKEN;
  if (esperado) {
    const dado = req.get('Authorization')?.replace(/^Bearer\s+/i, '') || '';
    const a = Buffer.from(dado);
    const b = Buffer.from(esperado);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Token de métricas inválido' });
  }
  const filas = db.prepare('SELECT fecha, tipo, detalle, veces FROM metricas WHERE fecha >= ? ORDER BY fecha DESC').all(consultas.restarDias(new Date().toISOString().slice(0, 10), 90));
  const dispositivos = db.prepare('SELECT COUNT(*) AS n, SUM(email IS NOT NULL) AS conMail, SUM(telegram_chat_id IS NOT NULL) AS conTelegram FROM dispositivos').get();
  const seguidos = db.prepare("SELECT COUNT(*) AS n FROM seguidos WHERE dispositivo_token != 'legacy'").get().n;
  res.json({ ...resumenMetricas(filas), dispositivos, seguidos, protegido: !!esperado });
});

// ---- Estáticos ----
const publicDir = path.join(__dirname, '..', 'public');
// pdf.js (para leer folletos en PDF en el navegador), servido desde node_modules.
app.use(
  '/vendor/pdfjs',
  express.static(require('path').join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'legacy', 'build'), {
    maxAge: '30d',
    setHeaders: (res, archivo) => {
      if (archivo.endsWith('.mjs')) res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    },
  })
);
app.use(
  express.static(publicDir, {
    extensions: ['html'],
    setHeaders(res, filePath) {
      // HTML, JS, CSS y manifest siempre revalidan con el servidor (ETag: si
      // no cambiaron, la respuesta es un 304 vacío). Antes JS/CSS se
      // guardaban 1 hora y, después de actualizar, el HTML nuevo convivía
      // con el JS viejo. Fuentes e íconos no cambian: 30 días.
      if (/\.(html|js|css|json|webmanifest)$/.test(filePath)) res.set('Cache-Control', 'no-cache');
      else res.set('Cache-Control', 'public, max-age=2592000');
    },
  })
);

app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint no encontrado' }));

app.use((req, res) => {
  res.status(404).type('html').send(`<!doctype html><meta charset="utf-8"><title>No encontrado</title><body style="font-family:system-ui;text-align:center;margin-top:20vh"><h1>404</h1><p>No encontramos ${escapeHtml(req.path)}.</p><p><a href="/">Ir al comparador</a></p></body>`);
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Pedido demasiado grande' });
  console.error('Error no manejado en la API:', err);
  res.status(500).json({ error: 'Error interno del servidor' });
});

module.exports = app;
