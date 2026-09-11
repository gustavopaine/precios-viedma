const express = require('express');
const path = require('path');
const db = require('./db');
const { calcularChanguito } = require('./changuito');
const { CANASTA, calcularCostoCanasta } = require('./canasta');
const { enviarMensajeTelegram } = require('./telegram');
const { registrarEvento, resumenMetricas } = require('./metricas');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(express.json());

// GET /api/buscar?q=fideos  -> agrupa por producto y muestra precio en cada cadena
app.get('/api/buscar', (req, res) => {
  const q = (req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  registrarEvento(db, 'busqueda', q.toLowerCase());

  const rows = db
    .prepare(
      `SELECT * FROM precios
       WHERE producto_nombre LIKE ?
       AND fecha = (SELECT MAX(fecha) FROM precios)
       ORDER BY producto_nombre`
    )
    .all(`%${q}%`);

  // Agrupar por producto_id (EAN real en la mayoría de las cadenas - confirmado
  // contra datos reales: el mismo producto físico en dos cadenas distintas trae
  // el mismo producto_id). Agrupar por nombre fallaba porque cada cadena describe
  // el mismo producto distinto ("ACEITE GIRASOL COCINERO 900ML" vs "COCINERO
  // ACEITE GIRASOL X900CC"). Fallback a nombre solo si falta el id (drift de
  // columnas SEPA) para no perder esas filas de la búsqueda.
  const grupos = {};
  for (const r of rows) {
    const key = r.producto_id || r.producto_nombre;
    if (!grupos[key]) grupos[key] = { producto: r.producto_nombre, marca: r.producto_marca, presentacion: r.presentacion, rubro: r.rubro || 'Almacén', precios: [] };
    const mejorPrecio = [r.precio_lista, r.precio_promo1, r.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
    grupos[key].precios.push({
      cadena: r.cadena,
      direccion: r.direccion,
      precio_lista: r.precio_lista,
      mejor_precio: mejorPrecio,
      producto_id: r.producto_id,
    });
  }

  const resultado = Object.values(grupos).map((g) => {
    const masBarato = g.precios.reduce((min, p) => (p.mejor_precio < (min?.mejor_precio ?? Infinity) ? p : min), null);
    return { ...g, masBarato };
  });

  res.json(resultado);
});

// GET /api/producto/:id -> detalle completo de un producto (por EAN/producto_id)
// en las cadenas donde está disponible hoy.
app.get('/api/producto/:id', (req, res) => {
  const id = req.params.id.trim();
  const rows = db
    .prepare(
      `SELECT * FROM precios
       WHERE producto_id = ?
       AND fecha = (SELECT MAX(fecha) FROM precios)`
    )
    .all(id);

  if (!rows.length) return res.status(404).json({ error: 'Producto no encontrado' });

  const precios = rows.map((r) => {
    const mejorPrecio = [r.precio_lista, r.precio_promo1, r.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
    return {
      cadena: r.cadena,
      direccion: r.direccion,
      precio_lista: r.precio_lista,
      precio_promo1: r.precio_promo1,
      precio_promo2: r.precio_promo2,
      mejor_precio: mejorPrecio,
    };
  });

  res.json({
    producto_id: id,
    producto: rows[0].producto_nombre,
    marca: rows[0].producto_marca,
    presentacion: rows[0].presentacion,
    rubro: rows[0].rubro || 'Almacén',
    precios,
  });
});

// GET /api/ofertas?limit=50 -> productos con promo activa hoy, ordenados por
// % de descuento sobre precio de lista (de mayor a menor).
app.get('/api/ofertas', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);

  const rows = db
    .prepare(
      `SELECT * FROM precios
       WHERE fecha = (SELECT MAX(fecha) FROM precios)
       AND (precio_promo1 IS NOT NULL OR precio_promo2 IS NOT NULL)`
    )
    .all();

  const ofertas = rows
    .map((r) => {
      const promo = [r.precio_promo1, r.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
      const descuentoPct = r.precio_lista ? ((r.precio_lista - promo) / r.precio_lista) * 100 : 0;
      return {
        producto_id: r.producto_id,
        producto: r.producto_nombre,
        marca: r.producto_marca,
        presentacion: r.presentacion,
        cadena: r.cadena,
        direccion: r.direccion,
        precio_lista: r.precio_lista,
        precio_promo: promo,
        descuento_pct: Math.round(descuentoPct * 10) / 10,
      };
    })
    .filter((o) => o.descuento_pct > 0)
    .sort((a, b) => b.descuento_pct - a.descuento_pct)
    .slice(0, limit);

  res.json(ofertas);
});

// GET /api/historico?producto_id=X&direccion=Y -> evolución de precio de un producto
// puntual en una sucursal puntual (direccion identifica la sucursal exacta, no solo
// la cadena, porque Cooperativa Obrera y La Anónima tienen 2 sucursales cada una).
app.get('/api/historico', (req, res) => {
  const productoId = (req.query.producto_id || '').trim();
  const direccion = (req.query.direccion || '').trim();
  if (!productoId || !direccion) return res.status(400).json({ error: 'Faltan los parámetros producto_id y/o direccion' });

  const rows = db
    .prepare(
      `SELECT fecha, precio_lista, precio_promo1, precio_promo2 FROM precios
       WHERE producto_id = ? AND direccion = ?
       ORDER BY fecha ASC`
    )
    .all(productoId, direccion);

  res.json(rows);
});

// POST /api/changuito {producto_ids: [...]} -> "changuito ideal" (Fase 9):
// devuelve tanto el total de comprar todo en una sola sucursal (ordenado del
// más barato al más caro, para el que prefiere comodidad) como el total de
// "dividido" (comprar cada producto donde esté más barato) con el ahorro
// estimado de partir la compra. El cálculo en sí vive en changuito.js, sin
// tocar la DB, para poder testearlo con datos fijos.
app.post('/api/changuito', (req, res) => {
  const ids = Array.isArray(req.body.producto_ids) ? [...new Set(req.body.producto_ids.filter(Boolean))] : [];
  if (!ids.length) return res.status(400).json({ error: 'Falta producto_ids (array no vacío) en el body' });
  registrarEvento(db, 'changuito');

  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT * FROM precios
       WHERE producto_id IN (${placeholders})
       AND fecha = (SELECT MAX(fecha) FROM precios)`
    )
    .all(...ids);

  res.json(calcularChanguito(rows, ids));
});

// Fase 13: cada visitante es un "dispositivo" anónimo (token generado en
// el navegador, ver public/dispositivo.js) - todos los endpoints de
// seguidos necesitan saber de cuál para no mezclar lo que sigue cada uno.
function tokenDispositivo(req) {
  return (req.get('X-Dispositivo-Token') || req.query.token || '').trim();
}

// GET /api/seguidos -> productos que ESTE dispositivo quiere que le avisen si bajan.
app.get('/api/seguidos', (req, res) => {
  const token = tokenDispositivo(req);
  if (!token) return res.status(400).json({ error: 'Falta el header X-Dispositivo-Token' });

  const rows = db
    .prepare('SELECT producto_id, producto_nombre FROM seguidos WHERE dispositivo_token = ? ORDER BY agregado_en DESC')
    .all(token);
  res.json(rows);
});

// POST /api/seguidos {producto_id, producto_nombre}
app.post('/api/seguidos', (req, res) => {
  const token = tokenDispositivo(req);
  if (!token) return res.status(400).json({ error: 'Falta el header X-Dispositivo-Token' });
  const { producto_id, producto_nombre } = req.body || {};
  if (!producto_id || !producto_nombre) return res.status(400).json({ error: 'Falta producto_id o producto_nombre' });

  db.prepare(
    `INSERT INTO seguidos (producto_id, dispositivo_token, producto_nombre, agregado_en)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(producto_id, dispositivo_token) DO NOTHING`
  ).run(producto_id, token, producto_nombre, new Date().toISOString());

  res.status(201).json({ ok: true });
});

// DELETE /api/seguidos/:id
app.delete('/api/seguidos/:id', (req, res) => {
  const token = tokenDispositivo(req);
  if (!token) return res.status(400).json({ error: 'Falta el header X-Dispositivo-Token' });

  db.prepare('DELETE FROM seguidos WHERE producto_id = ? AND dispositivo_token = ?').run(req.params.id, token);
  res.json({ ok: true });
});

// GET /api/dispositivo -> el mail registrado para este dispositivo (o null
// si todavía no cargó ninguno - seguir productos funciona igual, solo no
// llegan alertas hasta que registre un mail).
app.get('/api/dispositivo', (req, res) => {
  const token = tokenDispositivo(req);
  if (!token) return res.status(400).json({ error: 'Falta el header X-Dispositivo-Token' });

  const row = db.prepare('SELECT email, telegram_chat_id FROM dispositivos WHERE token = ?').get(token);
  res.json({ email: row ? row.email : null, telegramVinculado: !!row?.telegram_chat_id });
});

// POST /api/dispositivo {email} -> registra/actualiza el mail de este
// dispositivo para las alertas de precio (Fase 10 + 13). email vacío
// también es válido (el usuario puede querer sacarse el mail).
app.post('/api/dispositivo', (req, res) => {
  const token = tokenDispositivo(req);
  if (!token) return res.status(400).json({ error: 'Falta el header X-Dispositivo-Token' });
  const email = (req.body?.email || '').trim();

  db.prepare(
    `INSERT INTO dispositivos (token, email, creado_en) VALUES (?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET email = excluded.email`
  ).run(token, email || null, new Date().toISOString());

  res.status(201).json({ ok: true });
});

// GET /api/config-publica -> config no sensible que el frontend necesita
// (Fase 15: nombre del bot de Telegram para armar el link de vinculación).
// null si no está configurado - el frontend simplemente no muestra el link.
app.get('/api/config-publica', (req, res) => {
  res.json({ telegramBotUsername: process.env.TELEGRAM_BOT_USERNAME || null });
});

// POST /api/telegram-webhook -> Telegram llama acá cuando alguien le manda
// un mensaje al bot (hay que configurar la URL con setWebhook, ver
// ROADMAP Fase 15). Solo entiende "/start <token>" - el deep link que
// arma el frontend (https://t.me/<bot>?start=<token>) ya manda el mensaje
// con ese formato, así que vincular es un solo tap para el usuario.
app.post('/api/telegram-webhook', (req, res) => {
  const secreto = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (secreto && req.get('X-Telegram-Bot-Api-Secret-Token') !== secreto) {
    return res.status(401).json({ error: 'No autorizado' });
  }

  const mensaje = req.body?.message;
  const match = (mensaje?.text || '').match(/^\/start\s+(\S+)/);
  if (match && mensaje.chat?.id) {
    const dispositivoToken = match[1];
    const chatId = String(mensaje.chat.id);
    db.prepare(
      `INSERT INTO dispositivos (token, telegram_chat_id, creado_en) VALUES (?, ?, ?)
       ON CONFLICT(token) DO UPDATE SET telegram_chat_id = excluded.telegram_chat_id`
    ).run(dispositivoToken, chatId, new Date().toISOString());

    enviarMensajeTelegram(chatId, '✅ Listo, te vamos a avisar acá cuando baje de precio algo que sigas en Precios Viedma.').catch((err) =>
      console.error('No pude confirmar la vinculación de Telegram:', err.message)
    );
  }

  res.json({ ok: true }); // Telegram espera 200 siempre, si no reintenta el mismo update
});

// GET /api/canasta -> "canasta básica" de Viedma (Fase 11): evolución del
// costo de 10 productos representativos en cada cadena a lo largo del
// tiempo, pensado para uso ciudadano/municipal - ver server/canasta.js
// para cómo se eligieron los productos.
app.get('/api/canasta', (req, res) => {
  registrarEvento(db, 'canasta_vista');
  const ids = CANASTA.map((p) => p.producto_id);
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT fecha, cadena, producto_id, precio_lista, precio_promo1, precio_promo2 FROM precios WHERE producto_id IN (${placeholders})`)
    .all(...ids);

  const estado = db.prepare('SELECT MAX(fecha) as fecha FROM precios').get();

  res.json({
    canasta: CANASTA,
    serie: calcularCostoCanasta(rows, ids),
    fuente: 'SEPA (Sistema Electrónico de Publicidad de Precios Argentinos) - Gobierno Nacional',
    actualizado: estado.fecha,
  });
});

// GET /api/estado -> última fecha sincronizada, útil para mostrar "actualizado al..."
app.get('/api/estado', (req, res) => {
  const row = db.prepare('SELECT MAX(fecha) as fecha, COUNT(*) as total FROM precios').get();
  res.json(row);
});

// GET /api/metricas -> uso anónimo y agregado de la app (Fase 16), para
// responder "¿se usa? ¿qué buscan?" sin abrir precios.db a mano. Sin
// autenticación (no hay sistema de cuentas todavía) - no está linkeado
// desde la navegación pública, solo accesible sabiendo la URL.
app.get('/api/metricas', (req, res) => {
  const filas = db.prepare('SELECT fecha, tipo, detalle, veces FROM metricas ORDER BY fecha DESC').all();
  res.json(resumenMetricas(filas));
});

// Rutas /api/* que no matchean ningún endpoint de arriba -> 404 en JSON
// (si no, Express devuelve una página HTML de error, inconsistente con el
// resto de la API).
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Endpoint no encontrado' });
});

// Manejador de errores global: todas las rutas de arriba son síncronas
// (better-sqlite3 no es async), así que Express 4 ya captura solo los
// throws - esto evita que lleguen como página HTML de error en vez de JSON,
// y loguea server-side para poder diagnosticarlos.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('Error no manejado en la API:', err);
  res.status(500).json({ error: 'Error interno del servidor' });
});

app.listen(PORT, () => console.log(`Servidor corriendo en http://localhost:${PORT}`));

// Solo en el server desplegado (ver fly.toml) - en desarrollo local no
// queremos que arrancar el server dispare un sync completo sin pedirlo.
if (process.env.ENABLE_SCHEDULER === 'true') {
  require('./scheduler').iniciar();
}
