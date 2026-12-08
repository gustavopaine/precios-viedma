// Tiendas online nacionales (Frávega, Carrefour, Easy, Naldo, Vea…) con el
// precio PUESTO EN TU CIUDAD: producto + envío al código postal de Viedma,
// Patagones, San Antonio Oeste o Las Grutas.
//
// Todas usan VTEX, que publica dos APIs abiertas que usa su propia web:
//   - catálogo:   GET  /api/catalog_system/pub/products/search?ft=<texto>
//   - envío:      POST /api/checkout/pub/orderForms/simulation (por código postal)
// Se respeta robots.txt de cada tienda, se cachea (búsqueda 6 h, envío 24 h)
// y se guarda un historial diario de cada precio para detectar descuentos
// inflados ("antes $X" que nunca existió).
const db = require('./db');
const red = require('./red');
const { normalizarTexto, fechaHoyUTC } = require('./precio');

const TIENDAS_POR_DEFECTO = [
  { id: 'fravega', nombre: 'Frávega', base: 'https://www.fravega.com' },
  { id: 'carrefour', nombre: 'Carrefour', base: 'https://www.carrefour.com.ar' },
  { id: 'easy', nombre: 'Easy', base: 'https://www.easy.com.ar' },
  { id: 'naldo', nombre: 'Naldo', base: 'https://www.naldo.com.ar' },
  { id: 'vea', nombre: 'Vea', base: 'https://www.vea.com.ar' },
];

// ONLINE_TIENDAS=fravega,easy limita la lista; ONLINE_TIENDAS_JSON la
// reemplaza entera (para agregar otra tienda VTEX o para tests).
function tiendas() {
  let lista = TIENDAS_POR_DEFECTO;
  if (process.env.ONLINE_TIENDAS_JSON) {
    try {
      lista = JSON.parse(process.env.ONLINE_TIENDAS_JSON);
    } catch {
      /* se ignora un JSON roto */
    }
  }
  const solo = (process.env.ONLINE_TIENDAS || '').split(',').map((x) => x.trim()).filter(Boolean);
  return solo.length ? lista.filter((t) => solo.includes(t.id)) : lista;
}

const CP_POR_CIUDAD = { viedma: '8500', patagones: '8504', sao: '8520', 'las-grutas': '8521' };
const HORAS_CACHE_BUSQUEDA = 6;
const HORAS_CACHE_ENVIO = 24;
const POR_TIENDA = 20;

db.exec(`
CREATE TABLE IF NOT EXISTS online_cache (clave TEXT PRIMARY KEY, json TEXT NOT NULL, creado_en TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS online_historial (
  tienda TEXT NOT NULL, sku TEXT NOT NULL, fecha TEXT NOT NULL, precio REAL NOT NULL, precio_lista REAL,
  PRIMARY KEY (tienda, sku, fecha)
);
CREATE TABLE IF NOT EXISTS online_productos (
  tienda TEXT NOT NULL, sku TEXT NOT NULL, nombre TEXT NOT NULL, busqueda TEXT, marca TEXT, ean TEXT, url TEXT, imagen TEXT,
  actualizado_en TEXT NOT NULL, PRIMARY KEY (tienda, sku)
);
CREATE INDEX IF NOT EXISTS idx_online_prod_ean ON online_productos(ean);
`);

// ───────────────────────── Parseo VTEX ─────────────────────────

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null);

// Máximo de cuotas sin interés (con la tarjeta que las da).
function cuotasSinInteres(oferta, precio) {
  let mejor = null;
  for (const c of oferta?.Installments || []) {
    const n = Number(c.NumberOfInstallments);
    if (!(n > 1) || Number(c.InterestRate) !== 0) continue;
    const total = Number(c.TotalValuePlusInterestRate ?? c.Value * n);
    if (precio && Math.abs(total - precio) > precio * 0.01) continue; // con recargo encubierto
    if (!mejor || n > mejor.cuotas) mejor = { cuotas: n, valor: Math.round((precio / n) * 100) / 100, medio: c.PaymentSystemName || c.Name || null };
  }
  return mejor;
}

// Un producto VTEX -> nuestra forma. Se toma la variante disponible más barata.
function normalizarProducto(p, tienda) {
  let elegido = null;
  for (const it of p.items || []) {
    for (const s of it.sellers || []) {
      const o = s.commertialOffer || {};
      const precio = num(o.Price);
      if (!precio || !(o.AvailableQuantity > 0)) continue;
      if (!elegido || precio < elegido.precio) elegido = { it, s, o, precio };
    }
  }
  if (!elegido) return null;
  const { it, s, o, precio } = elegido;
  const lista = num(o.ListPrice) || num(o.PriceWithoutDiscount);
  const nombre = String(p.productName || it.nameComplete || it.name || '').trim().slice(0, 160);
  if (!nombre) return null;
  return {
    tienda: tienda.id,
    tienda_nombre: tienda.nombre,
    sku: String(it.itemId),
    seller: String(s.sellerId || '1'),
    nombre,
    marca: p.brand || null,
    ean: /^\d{8,14}$/.test(String(it.ean || '')) ? String(it.ean) : null,
    precio,
    precio_lista: lista && lista > precio * 1.005 ? lista : null,
    descuento_pct: lista && lista > precio * 1.005 ? Math.round((1 - precio / lista) * 100) : 0,
    cuotas: cuotasSinInteres(o, precio),
    url: /^https?:\/\//.test(p.link || '') ? p.link : p.linkText ? `${tienda.base}/${p.linkText}/p` : tienda.base,
    imagen: it.images?.[0]?.imageUrl?.replace(/^http:/, 'https:') || null,
  };
}

// ───────────────────────── Búsqueda ─────────────────────────

function leerCache(clave, horas) {
  const f = db.prepare('SELECT json, creado_en FROM online_cache WHERE clave = ?').get(clave);
  if (!f || Date.now() - Date.parse(f.creado_en) > horas * 3600_000) return null;
  try {
    return JSON.parse(f.json);
  } catch {
    return null;
  }
}
function guardarCache(clave, valor) {
  db.prepare('INSERT INTO online_cache (clave, json, creado_en) VALUES (?, ?, ?) ON CONFLICT(clave) DO UPDATE SET json = excluded.json, creado_en = excluded.creado_en').run(
    clave,
    JSON.stringify(valor),
    new Date().toISOString()
  );
}

function registrarHistorial(productos) {
  const hoy = fechaHoyUTC();
  const ahora = new Date().toISOString();
  const h = db.prepare('INSERT INTO online_historial (tienda, sku, fecha, precio, precio_lista) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tienda, sku, fecha) DO UPDATE SET precio = MIN(precio, excluded.precio), precio_lista = excluded.precio_lista');
  const p = db.prepare(
    `INSERT INTO online_productos (tienda, sku, nombre, busqueda, marca, ean, url, imagen, actualizado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tienda, sku) DO UPDATE SET nombre = excluded.nombre, busqueda = excluded.busqueda, marca = excluded.marca, ean = excluded.ean, url = excluded.url, imagen = excluded.imagen, actualizado_en = excluded.actualizado_en`
  );
  db.transaction(() => {
    for (const x of productos) {
      h.run(x.tienda, x.sku, hoy, x.precio, x.precio_lista);
      p.run(x.tienda, x.sku, x.nombre, normalizarTexto(`${x.nombre} ${x.marca || ''}`), x.marca, x.ean, x.url, x.imagen, ahora);
    }
  })();
}

async function buscarEnTienda(tienda, q) {
  const clave = `b|${tienda.id}|${normalizarTexto(q)}`;
  const cache = leerCache(clave, HORAS_CACHE_BUSQUEDA);
  if (cache) return cache;
  const url = new URL(`/api/catalog_system/pub/products/search?ft=${encodeURIComponent(q)}&_from=0&_to=${POR_TIENDA - 1}`, tienda.base);
  if (!(await red.robotsPermite(url))) throw Object.assign(new Error('La tienda no permite lectura automática'), { codigo: 'robots' });
  // VTEX responde 206 (contenido parcial) cuando hay más resultados.
  const r = await red.traer(url, { aceptar: 'application/json', timeoutMs: 12_000 });
  if (r.status === 206 || r.status === 200) {
    let json = [];
    try {
      json = JSON.parse(r.texto);
    } catch {
      throw new Error('respuesta inválida');
    }
    const productos = (Array.isArray(json) ? json : []).map((p) => normalizarProducto(p, tienda)).filter(Boolean);
    registrarHistorial(productos);
    guardarCache(clave, productos);
    return productos;
  }
  throw new Error(`respondió ${r.status}`);
}

// Historial: ¿el "precio de lista" es real? ¿Es el más bajo de los últimos 60 días?
function analizarHistorial(x) {
  const desde = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
  const filas = db.prepare('SELECT fecha, precio FROM online_historial WHERE tienda = ? AND sku = ? AND fecha >= ? ORDER BY fecha').all(x.tienda, x.sku, desde);
  if (filas.length < 2) return { dias: filas.length, desde: filas[0]?.fecha || null };
  const maximo = Math.max(...filas.map((f) => f.precio));
  const minimo = Math.min(...filas.map((f) => f.precio));
  const dias = Math.round((Date.parse(filas[filas.length - 1].fecha) - Date.parse(filas[0].fecha)) / 86400_000) + 1;
  return {
    dias,
    desde: filas[0].fecha,
    minimo,
    maximo,
    serie: filas.map((f) => [f.fecha, f.precio]),
    minimo_60d: x.precio <= minimo,
    // "Antes $X" que no se vio nunca en el historial (con al menos 2 semanas de datos).
    lista_inflada: dias >= 14 && x.precio_lista ? x.precio_lista > maximo * 1.05 : false,
  };
}

// Términos a excluir: "-funda -vidrio" o parámetro aparte.
function filtrar(lista, { excluir = [], min = null, max = null, cuotas = false, descuento = false, tiendasIds = null }) {
  const ex = excluir.map((t) => normalizarTexto(t)).filter(Boolean);
  return lista.filter((x) => {
    if (tiendasIds && !tiendasIds.includes(x.tienda)) return false;
    if (min != null && x.precio < min) return false;
    if (max != null && x.precio > max) return false;
    if (cuotas && !x.cuotas) return false;
    if (descuento && !x.descuento_pct) return false;
    if (ex.length) {
      const n = normalizarTexto(`${x.nombre} ${x.marca || ''}`);
      if (ex.some((t) => n.includes(t))) return false;
    }
    return true;
  });
}

// Relevancia: cuántas palabras de la búsqueda tiene el nombre, y después precio.
function puntaje(x, terminos) {
  const n = normalizarTexto(`${x.nombre} ${x.marca || ''}`);
  return terminos.filter((t) => n.includes(t)).length / (terminos.length || 1);
}

async function buscar(qCrudo, opciones = {}) {
  // "-palabra" en la búsqueda = excluir
  const partes = String(qCrudo || '').trim().split(/\s+/);
  const excluir = [...partes.filter((p) => p.startsWith('-') && p.length > 1).map((p) => p.slice(1)), ...(opciones.excluir || [])];
  const q = partes.filter((p) => !p.startsWith('-')).join(' ').slice(0, 80);
  if (q.length < 2) return { q, tiendas: [], resultados: [] };
  const lista = tiendas();
  const estados = await Promise.all(
    lista.map(async (t) => {
      try {
        const productos = await buscarEnTienda(t, q);
        return { id: t.id, nombre: t.nombre, ok: true, cantidad: productos.length, productos };
      } catch (e) {
        return { id: t.id, nombre: t.nombre, ok: false, error: e.codigo === 'robots' ? 'no permite lectura automática' : 'no respondió', productos: [] };
      }
    })
  );
  const terminos = normalizarTexto(q).split(/\s+/).filter((t) => t.length > 1);
  let todos = estados.flatMap((e) => e.productos);
  todos = filtrar(todos, { ...opciones, excluir });
  // Solo los que tienen al menos la mitad de las palabras buscadas.
  todos = todos.map((x) => ({ ...x, relevancia: puntaje(x, terminos) })).filter((x) => x.relevancia >= 0.5);
  const orden = opciones.orden || 'relevancia';
  todos.sort((a, b) =>
    orden === 'precio' ? a.precio - b.precio : orden === 'descuento' ? b.descuento_pct - a.descuento_pct || a.precio - b.precio : b.relevancia - a.relevancia || a.precio - b.precio
  );
  const resultados = todos.slice(0, opciones.limit || 60).map((x) => ({ ...x, historial: analizarHistorial(x) }));
  return { q, excluir, tiendas: estados.map(({ productos, ...e }) => e), resultados };
}

// ───────────────────────── Envío por código postal ─────────────────────────

// Una simulación por tienda con todos sus productos juntos.
async function envios(cp, items) {
  if (!/^\d{4}$/.test(cp)) throw new Error('Código postal inválido');
  const porTienda = new Map();
  for (const it of items) {
    const t = tiendas().find((x) => x.id === it.tienda);
    if (!t || !/^\w{1,40}$/.test(String(it.sku)) || !/^[\w-]{1,40}$/.test(String(it.seller || '1'))) continue;
    if (!porTienda.has(t)) porTienda.set(t, []);
    porTienda.get(t).push(it);
  }
  const salida = {};
  await Promise.all(
    [...porTienda].map(async ([t, lista]) => {
      const faltan = [];
      for (const it of lista) {
        const c = leerCache(`e|${t.id}|${it.sku}|${it.seller || '1'}|${cp}`, HORAS_CACHE_ENVIO);
        if (c) salida[`${t.id}|${it.sku}`] = c;
        else faltan.push(it);
      }
      if (!faltan.length) return;
      try {
        const url = new URL('/api/checkout/pub/orderForms/simulation', t.base);
        if (!(await red.robotsPermite(url))) throw new Error('robots');
        const r = await red.traer(url, {
          metodo: 'POST',
          aceptar: 'application/json',
          headers: { 'Content-Type': 'application/json' },
          cuerpo: JSON.stringify({ items: faltan.map((it) => ({ id: String(it.sku), quantity: 1, seller: String(it.seller || '1') })), country: 'ARG', postalCode: cp }),
          timeoutMs: 15_000,
        });
        const d = r.status === 200 ? JSON.parse(r.texto) : null;
        faltan.forEach((it, i) => {
          const res = interpretarSimulacion(d, i);
          salida[`${t.id}|${it.sku}`] = res;
          if (d) guardarCache(`e|${t.id}|${it.sku}|${it.seller || '1'}|${cp}`, res);
        });
      } catch {
        for (const it of faltan) salida[`${t.id}|${it.sku}`] = { estado: 'desconocido' };
      }
    })
  );
  return salida;
}

// "5bd" (business days) / "3d" / "2h" -> texto
function plazo(s) {
  const m = String(s || '').match(/^(\d+)(bd|d|h|m)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (m[2] === 'h') return n <= 24 ? 'en el día' : `${Math.ceil(n / 24)} días`;
  if (m[2] === 'm') return 'en el día';
  return `${n} día${n === 1 ? '' : 's'}${m[2] === 'bd' ? ' hábiles' : ''}`;
}

function interpretarSimulacion(d, i) {
  if (!d) return { estado: 'desconocido' };
  const item = d.items?.[i];
  const log = (d.logisticsInfo || []).find((l) => l.itemIndex === i) || d.logisticsInfo?.[i];
  const slas = log?.slas || [];
  if (!item || item.availability === 'withoutStock' || !slas.length) return { estado: 'sin_envio' };
  const envio = slas.filter((s) => s.deliveryChannel !== 'pickup-in-point').sort((a, b) => a.price - b.price)[0];
  const retiro = slas.filter((s) => s.deliveryChannel === 'pickup-in-point').sort((a, b) => a.price - b.price)[0];
  const r = { estado: 'ok' };
  if (envio) r.envio = { precio: Math.round(envio.price) / 100, plazo: plazo(envio.shippingEstimate), nombre: envio.name || null };
  if (retiro) {
    const dir = retiro.pickupStoreInfo?.address;
    r.retiro = { precio: Math.round(retiro.price) / 100, plazo: plazo(retiro.shippingEstimate), lugar: retiro.pickupStoreInfo?.friendlyName || retiro.name || null, ciudad: dir?.city || null };
  }
  if (!r.envio && !r.retiro) return { estado: 'sin_envio' };
  return r;
}

// ───────────────────────── Rutas ─────────────────────────

function registrarRutasOnline(app, { sinCache }) {
  const ciudadValida = (c) => (CP_POR_CIUDAD[c] ? c : 'viedma');
  const numero = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);

  app.get('/api/online/tiendas', (req, res) => res.json(tiendas().map((t) => ({ id: t.id, nombre: t.nombre }))));

  // GET /api/online/buscar?q=heladera no frost -panel&ciudad=viedma&orden=precio&cuotas=1&descuento=1&min=&max=&tiendas=fravega,easy
  app.get('/api/online/buscar', sinCache, async (req, res) => {
    const ciudad = ciudadValida(req.query.ciudad);
    try {
      const r = await buscar(String(req.query.q || '').slice(0, 120), {
        orden: ['relevancia', 'precio', 'descuento'].includes(req.query.orden) ? req.query.orden : 'relevancia',
        cuotas: req.query.cuotas === '1',
        descuento: req.query.descuento === '1',
        min: numero(req.query.min),
        max: numero(req.query.max),
        tiendasIds: req.query.tiendas ? String(req.query.tiendas).split(',').slice(0, 20) : null,
        excluir: req.query.excluir ? String(req.query.excluir).split(/[\s,]+/).slice(0, 10) : [],
      });
      res.json({ ...r, ciudad, cp: CP_POR_CIUDAD[ciudad] });
    } catch (e) {
      res.status(502).json({ error: e.message });
    }
  });

  // POST /api/online/envios {ciudad, items:[{tienda, sku, seller}]}
  app.post('/api/online/envios', sinCache, async (req, res) => {
    const ciudad = ciudadValida(req.body?.ciudad);
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 30) : [];
    try {
      res.json({ ciudad, cp: CP_POR_CIUDAD[ciudad], envios: await envios(CP_POR_CIUDAD[ciudad], items) });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
}

module.exports = { registrarRutasOnline, normalizarProducto, cuotasSinInteres, interpretarSimulacion, buscar, envios, analizarHistorial, filtrar, tiendas, CP_POR_CIUDAD };
