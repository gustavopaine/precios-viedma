// Lector de tiendas online: trae los precios publicados en la web de los
// comercios de la zona (ropa, calzado, ferretería, corralones, muebles…).
//
// Reconoce las plataformas que usan casi todos los comercios chicos de
// Argentina, que publican el catálogo de forma estructurada:
//   - Tiendanube (mitiendanube.com o dominio propio)
//   - Shopify (/products.json)
//   - WooCommerce (/wp-json/wc/store/v1/products, la API pública de la tienda)
//   - Cualquier página con datos de producto schema.org (JSON-LD)
//
// Los precios quedan como reportes con fuente "web" (se ven en Vecinos,
// en la búsqueda y en Mi negocio) y se reemplazan en cada lectura.
//
// Uso:
//   node server/tiendas.js                 revisa webs nuevas y lee todas las tiendas
//   node server/tiendas.js --probar URL    muestra qué encuentra, sin guardar
//   node server/tiendas.js --agregar URL --nombre "X" --ciudad viedma --rubro "Ropa y calzado"
//   node server/tiendas.js --descubrir     revisa las webs del directorio y
//                                          detecta cuáles son tiendas
require('dotenv').config({ quiet: true });
const db = require('./db');
const red = require('./red');
const { normalizarTexto } = require('./precio');

const MAX_PAGINAS = Number(process.env.TIENDAS_MAX_PAGINAS) || 60;
const MAX_PRODUCTOS = Number(process.env.TIENDAS_MAX_PRODUCTOS) || 3000;
const DIAS_VIGENCIA_WEB = 4; // se relee a diario; si una tienda deja de responder, sus precios vencen solos

// ───────────────────────── Utilidades de parseo ─────────────────────────

const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#039': "'" };
function desescapar(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9#]+);/gi, (m, e) => ENTIDADES[e.toLowerCase()] ?? m);
}
function sinEtiquetas(s) {
  return desescapar(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// "$ 12.345,67" / "12345.67" / 12345 -> número
function precioDe(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
  let s = String(v ?? '').replace(/[^\d.,]/g, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  else if ((s.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n < 1e9 ? Math.round(n * 100) / 100 : null;
}

function ean(v) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 8 && d.length <= 14 ? d : null;
}

function producto({ nombre, precio, lista, codigo, url, marca }) {
  const n = sinEtiquetas(nombre).slice(0, 120);
  const p = precioDe(precio);
  if (!n || n.length < 2 || !p) return null;
  const l = precioDe(lista);
  return { nombre: n, precio: p, precio_lista: l && l > p ? l : null, codigo_barras: ean(codigo), url: url || null, marca: marca ? sinEtiquetas(marca).slice(0, 60) : null };
}

// ── JSON-LD (schema.org Product / ItemList) ──
function productosJsonLd(html, base) {
  const out = [];
  const visitar = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visitar);
    const tipo = [].concat(n['@type'] || []).map(String);
    if (tipo.includes('Product')) {
      const ofertas = [].concat(n.offers || []).flatMap((o) => (o && o['@type'] === 'AggregateOffer' ? [{ price: o.lowPrice ?? o.price }] : [o]));
      const precios = ofertas.map((o) => precioDe(o?.price ?? o?.priceSpecification?.price)).filter(Boolean);
      if (precios.length) {
        const p = producto({
          nombre: n.name,
          precio: Math.min(...precios),
          codigo: n.gtin13 || n.gtin || n.gtin14 || n.gtin12 || n.gtin8,
          url: n.url ? new URL(n.url, base).href : null,
          marca: typeof n.brand === 'object' ? n.brand?.name : n.brand,
        });
        if (p) out.push(p);
      }
    }
    for (const k of ['@graph', 'itemListElement', 'item', 'mainEntity']) if (n[k]) visitar(n[k]);
  };
  for (const m of String(html).matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visitar(JSON.parse(m[1].trim()));
    } catch {
      /* JSON-LD roto: se ignora */
    }
  }
  return out;
}

// ── Tiendanube ──
// Cada producto del listado es un bloque con data-product-id. Adentro
// están el nombre (title del link o .item-name), el precio
// (data-product-price en centavos, data-variants con price_number, o el
// texto de .js-price-display) y el precio tachado (.js-compare-price-display).
function productosTiendanubeHtml(html, base) {
  const out = [];
  const partes = String(html).split(/(?=<[^>]+data-product-id=["']\d+["'])/i).slice(1);
  const vistos = new Set();
  for (const bloque of partes) {
    const id = bloque.match(/data-product-id=["'](\d+)["']/i)?.[1];
    if (!id || vistos.has(id)) continue;
    let nombre = bloque.match(/class=["'][^"']*\bitem-name\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|h\d|p|span|a)>/i)?.[1];
    const link = bloque.match(/<a[^>]+href=["']([^"']*\/productos\/[^"']+)["'][^>]*>/i);
    if (!nombre && link) nombre = link[0].match(/title=["']([^"']+)["']/i)?.[1];
    if (!nombre) nombre = bloque.match(/itemprop=["']name["'][^>]*content=["']([^"']+)["']/i)?.[1];
    let precio = null;
    let lista = null;
    let codigo = null;
    const variantes = bloque.match(/data-variants=["']([^"']+)["']/i)?.[1];
    if (variantes) {
      try {
        const vs = JSON.parse(desescapar(variantes)).filter((v) => v && v.available !== false);
        const v = vs.sort((a, b) => (a.price_number ?? Infinity) - (b.price_number ?? Infinity))[0];
        if (v) {
          precio = v.price_number ?? v.price_short;
          lista = v.compare_at_price_number ?? v.compare_at_price_short;
          codigo = v.barcode;
        }
      } catch {
        /* sigue con el HTML */
      }
    }
    if (precio == null) {
      const cent = bloque.match(/data-product-price=["'](\d+)["']/i)?.[1];
      if (cent) precio = Number(cent) / 100;
    }
    if (precio == null) precio = sinEtiquetas(bloque.match(/class=["'][^"']*\bjs-price-display\b[^"']*["'][^>]*>([\s\S]*?)<\//i)?.[1]);
    if (lista == null) {
      const t = sinEtiquetas(bloque.match(/class=["'][^"']*\bjs-compare-price-display\b[^"']*["'][^>]*>([\s\S]*?)<\//i)?.[1]);
      if (t) lista = t;
    }
    const p = producto({ nombre, precio, lista, codigo, url: link ? new URL(desescapar(link[1]), base).href : null });
    if (p) {
      vistos.add(id);
      out.push(p);
    }
  }
  return out;
}

function esTiendanube(html, url) {
  return /\.mitiendanube\.com$|\.tiendanube\.com$|\.nuvemshop\.com\.br$/i.test(url.hostname) || /tiendanube|nuvemshop|LS\.store|d26lpennugtm8s\.cloudfront\.net|d2r9epyceweg5n\.cloudfront\.net|mitiendanube\.com|js-item-product[^>]*data-product-id/i.test(html);
}

async function leerTiendanube(base, informar) {
  const productos = new Map();
  for (let pagina = 1; pagina <= MAX_PAGINAS && productos.size < MAX_PRODUCTOS; pagina++) {
    const url = new URL(pagina === 1 ? '/productos/' : `/productos/page/${pagina}/`, base);
    if (!(await red.robotsPermite(url))) {
      if (pagina === 1) throw Object.assign(new Error('robots.txt no permite leer el catálogo'), { estado: 'robots' });
      break;
    }
    const r = await red.traer(url);
    if (r.status !== 200) break;
    let encontrados = productosTiendanubeHtml(r.texto, url);
    if (!encontrados.length) encontrados = productosJsonLd(r.texto, url);
    let nuevos = 0;
    for (const p of encontrados) {
      const k = p.url || p.nombre;
      if (!productos.has(k)) {
        productos.set(k, p);
        nuevos++;
      }
    }
    informar?.(`  página ${pagina}: ${encontrados.length} productos`);
    if (!nuevos) break;
  }
  return [...productos.values()];
}

// ── Shopify ──
async function leerShopify(base, informar) {
  const out = [];
  for (let pagina = 1; pagina <= MAX_PAGINAS && out.length < MAX_PRODUCTOS; pagina++) {
    const url = new URL(`/products.json?limit=250&page=${pagina}`, base);
    if (!(await red.robotsPermite(url))) {
      if (pagina === 1) throw Object.assign(new Error('robots.txt no permite leer el catálogo'), { estado: 'robots' });
      break;
    }
    const { json } = await red.traerJson(url);
    const lista = json?.products;
    if (!Array.isArray(lista) || !lista.length) break;
    for (const pr of lista) {
      const vs = (pr.variants || []).filter((v) => v.available !== false && precioDe(v.price));
      const v = vs.sort((a, b) => precioDe(a.price) - precioDe(b.price))[0];
      if (!v) continue;
      const p = producto({ nombre: pr.title, precio: v.price, lista: v.compare_at_price, codigo: v.barcode, marca: pr.vendor, url: new URL(`/products/${pr.handle}`, base).href });
      if (p) out.push(p);
    }
    informar?.(`  página ${pagina}: ${lista.length} productos`);
    if (lista.length < 250) break;
  }
  return out;
}

// ── WooCommerce (Store API pública) ──
async function leerWoo(base, informar) {
  const out = [];
  for (let pagina = 1; pagina <= MAX_PAGINAS && out.length < MAX_PRODUCTOS; pagina++) {
    const url = new URL(`/wp-json/wc/store/v1/products?per_page=100&page=${pagina}`, base);
    if (!(await red.robotsPermite(url))) {
      if (pagina === 1) throw Object.assign(new Error('robots.txt no permite leer el catálogo'), { estado: 'robots' });
      break;
    }
    const { json } = await red.traerJson(url);
    if (!Array.isArray(json) || !json.length) break;
    for (const pr of json) {
      const pz = pr.prices || {};
      const div = 10 ** (Number(pz.currency_minor_unit) || 0);
      if (pr.is_in_stock === false && pr.is_purchasable === false) continue;
      const p = producto({
        nombre: pr.name,
        precio: Number(pz.price) / div,
        lista: pz.regular_price && pz.regular_price !== pz.price ? Number(pz.regular_price) / div : null,
        codigo: pr.sku,
        url: pr.permalink,
      });
      if (p) out.push(p);
    }
    informar?.(`  página ${pagina}: ${json.length} productos`);
    if (json.length < 100) break;
  }
  return out;
}

// Mira la URL y decide qué plataforma es. Devuelve { plataforma, base } o
// { plataforma: null, detalle }.
async function detectar(urlTexto) {
  const url = red.normalizarUrl(urlTexto);
  const base = new URL('/', url);
  if (!(await red.robotsPermite(url))) return { plataforma: null, estado: 'robots', detalle: 'robots.txt no permite leer este sitio' };
  const r = await red.traer(url);
  if (r.status >= 400) return { plataforma: null, estado: 'error', detalle: `El sitio respondió ${r.status}` };
  const html = r.texto || '';
  const baseFinal = new URL('/', r.url);
  if (esTiendanube(html, r.url)) return { plataforma: 'tiendanube', base: baseFinal };
  if (/cdn\.shopify\.com|Shopify\.theme|myshopify\.com/i.test(html)) return { plataforma: 'shopify', base: baseFinal };
  if (/woocommerce|wp-content\/plugins\/woocommerce|wc-block/i.test(html)) return { plataforma: 'woocommerce', base: baseFinal };
  // Sin pistas en el HTML: se prueban las APIs públicas.
  try {
    const s = await red.traerJson(new URL('/products.json?limit=1', base));
    if (Array.isArray(s.json?.products)) return { plataforma: 'shopify', base: baseFinal };
  } catch {
    /* no es Shopify */
  }
  if (productosJsonLd(html, r.url).length) return { plataforma: 'jsonld', base: r.url };
  return { plataforma: null, estado: 'sin_catalogo', detalle: 'No encontramos un catálogo con precios en esta web' };
}

async function leerCatalogo(urlTexto, informar) {
  const d = await detectar(urlTexto);
  if (!d.plataforma) return { ...d, productos: [] };
  informar?.(`  plataforma: ${d.plataforma}`);
  let productos;
  if (d.plataforma === 'tiendanube') productos = await leerTiendanube(d.base, informar);
  else if (d.plataforma === 'shopify') productos = await leerShopify(d.base, informar);
  else if (d.plataforma === 'woocommerce') productos = await leerWoo(d.base, informar);
  else productos = productosJsonLd((await red.traer(d.base)).texto, d.base);
  return { plataforma: d.plataforma, base: d.base, productos: productos.slice(0, MAX_PRODUCTOS) };
}

// ───────────────────────── Guardado ─────────────────────────

function rubroDe(comercio) {
  const { RUBROS } = require('./reportes');
  return RUBROS.includes(comercio.rubro) ? comercio.rubro : 'Otros';
}

// Reemplaza los precios web del comercio por los recién leídos.
function guardarProductos(comercio, productos) {
  const ahora = new Date().toISOString();
  const vence = new Date(Date.now() + DIAS_VIGENCIA_WEB * 86400000).toISOString().slice(0, 10);
  const rubro = rubroDe(comercio);
  const ins = db.prepare(
    `INSERT INTO reportes (comercio_id, producto, busqueda, marca, presentacion, rubro, precio, precio_lista, codigo_barras, foto, fuente, extraido_por_ia, dispositivo_token, creado_en, vence_en, url)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, 'web', 0, 'sistema', ?, ?, ?)`
  );
  db.transaction(() => {
    db.prepare("DELETE FROM reportes WHERE comercio_id = ? AND fuente = 'web'").run(comercio.id);
    for (const p of productos) {
      ins.run(comercio.id, p.nombre, normalizarTexto(`${p.nombre} ${p.marca || ''}`), p.marca, rubro, p.precio, p.precio_lista, p.codigo_barras, ahora, vence, p.url);
    }
  })();
}

function marcarTienda(id, campos) {
  db.prepare(
    `UPDATE comercios SET tienda_plataforma = COALESCE(?, tienda_plataforma), tienda_estado = ?, tienda_detalle = ?, tienda_productos = COALESCE(?, tienda_productos), tienda_actualizado = ? WHERE id = ?`
  ).run(campos.plataforma ?? null, campos.estado, campos.detalle ?? null, campos.productos ?? null, new Date().toISOString(), id);
}

async function leerTienda(comercio, informar = () => {}) {
  informar(`${comercio.nombre} (${comercio.tienda_url})`);
  try {
    const r = await leerCatalogo(comercio.tienda_url, informar);
    if (!r.plataforma) {
      marcarTienda(comercio.id, { estado: r.estado, detalle: r.detalle });
      informar(`  ${r.detalle}`);
      return { ok: false, ...r };
    }
    if (!r.productos.length) {
      marcarTienda(comercio.id, { plataforma: r.plataforma, estado: 'sin_catalogo', detalle: 'La tienda no tiene productos con precio publicados' });
      return { ok: false, ...r };
    }
    guardarProductos(comercio, r.productos);
    marcarTienda(comercio.id, { plataforma: r.plataforma, estado: 'ok', detalle: null, productos: r.productos.length });
    informar(`  ✓ ${r.productos.length} precios guardados`);
    return { ok: true, ...r };
  } catch (e) {
    marcarTienda(comercio.id, { estado: e.estado || 'error', detalle: String(e.message).slice(0, 200) });
    informar(`  ✗ ${e.message}`);
    return { ok: false, error: e.message };
  }
}

async function leerTodas(informar = console.log) {
  const comercios = db.prepare("SELECT * FROM comercios WHERE tienda_url IS NOT NULL AND COALESCE(tienda_estado, '') NOT IN ('robots') ORDER BY id").all();
  let ok = 0;
  for (const c of comercios) if ((await leerTienda(c, informar)).ok) ok++;
  informar(`Tiendas leídas: ${ok} de ${comercios.length}`);
  return { ok, total: comercios.length };
}

// Revisa las webs del directorio que todavía no se probaron y marca como
// tienda las que tienen catálogo (redes sociales y WhatsApp no se leen).
const NO_TIENDA = /(^|\.)(instagram|facebook|fb|wa|whatsapp|twitter|x|tiktok|linktr|youtube|google|goo)\.(com|me|ee|gl|com\.ar)$/i;
async function descubrir(informar = console.log) {
  const comercios = db.prepare("SELECT * FROM comercios WHERE web IS NOT NULL AND tienda_url IS NULL AND COALESCE(tienda_estado, '') = ''").all();
  for (const c of comercios) {
    let u;
    try {
      u = red.normalizarUrl(c.web);
    } catch {
      marcarTienda(c.id, { estado: 'sin_catalogo', detalle: 'Web inválida' });
      continue;
    }
    if (NO_TIENDA.test(u.hostname)) {
      marcarTienda(c.id, { estado: 'sin_catalogo', detalle: 'Red social: no se lee' });
      continue;
    }
    try {
      const d = await detectar(u);
      if (d.plataforma) {
        db.prepare('UPDATE comercios SET tienda_url = ? WHERE id = ?').run(u.href, c.id);
        marcarTienda(c.id, { plataforma: d.plataforma, estado: 'pendiente', detalle: null });
        informar(`✓ ${c.nombre}: tienda ${d.plataforma}`);
      } else marcarTienda(c.id, { estado: d.estado, detalle: d.detalle });
    } catch (e) {
      marcarTienda(c.id, { estado: 'error', detalle: String(e.message).slice(0, 200) });
    }
  }
}

module.exports = { productosJsonLd, productosTiendanubeHtml, precioDe, detectar, leerCatalogo, leerTienda, leerTodas, descubrir, guardarProductos, NO_TIENDA };

// ───────────────────────── CLI ─────────────────────────
if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : null;
  };
  (async () => {
    if (args.includes('--probar')) {
      const r = await leerCatalogo(opt('--probar'), console.log);
      if (!r.plataforma) return console.log(r.detalle);
      console.log(`${r.productos.length} productos. Primeros:`);
      for (const p of r.productos.slice(0, 15)) console.log(`  $${p.precio}${p.precio_lista ? ` (antes $${p.precio_lista})` : ''}  ${p.nombre}`);
      return;
    }
    if (args.includes('--agregar')) {
      const config = require('./config');
      const { claveComercio, RUBROS } = require('./reportes');
      const url = red.normalizarUrl(opt('--agregar')).href;
      const nombre = opt('--nombre');
      const ciudad = opt('--ciudad');
      const rubro = opt('--rubro');
      if (!nombre || !config.ciudadPorId[ciudad]) throw new Error('Usá --nombre "Nombre" --ciudad viedma|patagones|sao|las-grutas [--rubro "Ropa y calzado"]');
      if (rubro && !RUBROS.includes(rubro)) throw new Error(`Rubro inválido. Opciones: ${RUBROS.join(', ')}`);
      const clave = claveComercio(nombre, ciudad, opt('--direccion'));
      let c = db.prepare('SELECT * FROM comercios WHERE clave = ?').get(clave);
      if (!c) {
        const id = db
          .prepare("INSERT INTO comercios (nombre, nombre_norm, ciudad, direccion, rubro, clave, creado_en, origen, web) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?)")
          .run(nombre, normalizarTexto(nombre), ciudad, opt('--direccion'), rubro, clave, new Date().toISOString(), url).lastInsertRowid;
        c = db.prepare('SELECT * FROM comercios WHERE id = ?').get(id);
      }
      db.prepare("UPDATE comercios SET tienda_url = ?, tienda_estado = 'pendiente', rubro = COALESCE(?, rubro) WHERE id = ?").run(url, rubro, c.id);
      await leerTienda(db.prepare('SELECT * FROM comercios WHERE id = ?').get(c.id), console.log);
      return;
    }
    // Primero revisa las webs nuevas del directorio; después lee las tiendas.
    await descubrir();
    if (!args.includes('--descubrir')) await leerTodas();
  })().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
