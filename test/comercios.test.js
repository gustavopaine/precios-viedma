// v2.6: tiendas online, directorio de OpenStreetMap y Precios Testigos.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const os = require('os');
const path = require('path');

process.env.DB_PATH = path.join(os.tmpdir(), `pv-comercios-test-${process.pid}.db`);
process.env.RED_PERMITIR_LOCAL = '1';
process.env.BOT_PAUSA_MS = '0';
process.env.TIENDAS_DESACTIVADAS = '1';

const red = require('../server/red');
const tiendas = require('../server/tiendas');
const directorio = require('../server/directorio');
const testigos = require('../server/testigos');
const db = require('../server/db');

// ── Tiendas falsas ──
const TN_PAGINA = (n) =>
  n > 2
    ? '<html><body>Sin productos</body></html>'
    : `<html><head><script src="https://d26lpennugtm8s.cloudfront.net/x.js"></script></head><body>
  <div class="js-item-product col" data-product-id="${n}01">
    <a href="/productos/jean-recto-${n}/" title="Jean Recto Azul T42 &amp; más"><img></a>
    <div class="js-item-name item-name">Jean Recto Azul T42 &amp; más</div>
    <span class="js-price-display item-price" data-product-price="3200000">$32.000,00</span>
    <span class="js-compare-price-display price-compare">$40.000,00</span>
  </div>
  <div class="js-item-product col" data-product-id="${n}02">
    <a href="/productos/remera-${n}/" title="Remera algodón"></a>
    <form data-variants="[{&quot;product_id&quot;:${n}02,&quot;price_number&quot;:9990,&quot;compare_at_price_number&quot;:null,&quot;available&quot;:true,&quot;barcode&quot;:&quot;7791234567890&quot;},{&quot;price_number&quot;:8500,&quot;available&quot;:false}]"></form>
  </div>
  <div class="js-item-product" data-product-id="${n}03"><div class="item-name">Sin precio</div></div>
</body></html>`;

let servidor;
let base;
test.before(async () => {
  servidor = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const host = req.headers.host;
    const json = (o) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(o));
    };
    if (u.pathname === '/robots.txt') return res.end('User-agent: *\nDisallow: /checkout\n');
    if (u.pathname === '/redirige-privado') {
      res.writeHead(302, { Location: 'http://10.0.0.1/' });
      return res.end();
    }
    // /tn/...: Tiendanube; /sh/...: Shopify; /wc/...: WooCommerce (por prefijo de host simulado vía ruta)
    if (u.pathname === '/' || u.pathname === '/productos/') return res.end(TN_PAGINA(1));
    const pag = u.pathname.match(/^\/productos\/page\/(\d+)\/$/);
    if (pag) return res.end(TN_PAGINA(Number(pag[1])));
    if (u.pathname === '/ficha') {
      return res.end(`<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"Chapa sinusoidal C25 3m","gtin13":"7790000000001","offers":{"@type":"Offer","price":"48500","priceCurrency":"ARS"}}]}</script>`);
    }
    res.statusCode = 404;
    res.end('no');
  });
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
test.after(() => servidor.close());

test('parsea precios argentinos y JSON-LD', () => {
  assert.equal(tiendas.precioDe('$ 12.345,67'), 12345.67);
  assert.equal(tiendas.precioDe('45999.00'), 45999);
  assert.equal(tiendas.precioDe('$1.500'), 1500);
  assert.equal(tiendas.precioDe(''), null);
  const ps = tiendas.productosJsonLd('<script type="application/ld+json">{"@type":"Product","name":"X &amp; Y","offers":[{"price":"10"},{"price":"8"}]}</script>', 'https://a.com/');
  assert.equal(ps.length, 1);
  assert.equal(ps[0].precio, 8);
});

test('Tiendanube: lee el listado paginado (precio, tachado, variantes y código de barras)', async () => {
  const r = await tiendas.leerCatalogo(`${base}/`);
  assert.equal(r.plataforma, 'tiendanube');
  assert.equal(r.productos.length, 4); // 2 por página, 2 páginas; el que no tiene precio se descarta
  const jean = r.productos.find((p) => p.nombre.startsWith('Jean'));
  assert.equal(jean.nombre, 'Jean Recto Azul T42 & más');
  assert.equal(jean.precio, 32000);
  assert.equal(jean.precio_lista, 40000);
  assert.match(jean.url, /\/productos\/jean-recto-1\/$/);
  const remera = r.productos.find((p) => p.nombre === 'Remera algodón');
  assert.equal(remera.precio, 9990); // la variante sin stock (más barata) no cuenta
  assert.equal(remera.codigo_barras, '7791234567890');
});

test('robots.txt: se respeta', async () => {
  const reglas = red.reglasRobots('User-agent: *\nDisallow: /productos\nAllow: /productos/ok\n\nUser-agent: OtroBot\nDisallow: /');
  assert.equal(red.permitidoPorRobots(reglas, '/productos/page/2/'), false);
  assert.equal(red.permitidoPorRobots(reglas, '/productos/ok/1'), true);
  assert.equal(red.permitidoPorRobots(reglas, '/'), true);
  assert.equal(red.permitidoPorRobots(red.reglasRobots('User-agent: PreciosViedmaBot\nDisallow: /\n\nUser-agent: *\nDisallow:'), '/x'), false);
});

test('protección de red: no sigue redirecciones a la red local ni acepta URLs raras', async () => {
  assert.equal(red.ipPrivada('10.1.2.3'), true);
  assert.equal(red.ipPrivada('192.168.0.10'), true);
  assert.equal(red.ipPrivada('127.0.0.1'), true);
  assert.equal(red.ipPrivada('169.254.169.254'), true);
  assert.equal(red.ipPrivada('::1'), true);
  assert.equal(red.ipPrivada('200.45.1.1'), false);
  delete process.env.RED_PERMITIR_LOCAL;
  try {
    assert.throws(() => red.normalizarUrl('http://localhost:3000/'), /no es válida/);
    assert.throws(() => red.normalizarUrl('http://192.168.0.1/'), /no es válida/);
    assert.throws(() => red.normalizarUrl('ftp://tienda.com.ar'), /https/);
    assert.equal(red.normalizarUrl('mitienda.com.ar').href, 'https://mitienda.com.ar/');
  } finally {
    process.env.RED_PERMITIR_LOCAL = '1';
  }
});

test('JSON-LD y guardado como precios "web" del comercio (reemplaza, no duplica)', async () => {
  const ficha = await tiendas.leerCatalogo(`${base}/ficha`);
  assert.equal(ficha.plataforma, 'jsonld');
  assert.deepEqual([ficha.productos[0].nombre, ficha.productos[0].precio, ficha.productos[0].codigo_barras], ['Chapa sinusoidal C25 3m', 48500, '7790000000001']);

  const id = db
    .prepare("INSERT INTO comercios (nombre, nombre_norm, ciudad, rubro, clave, creado_en, tienda_url) VALUES ('Tienda Test', 'TIENDA TEST', 'viedma', 'Ropa y calzado', 'tienda-test', ?, ?)")
    .run(new Date().toISOString(), `${base}/`).lastInsertRowid;
  const r1 = await tiendas.leerTienda(db.prepare('SELECT * FROM comercios WHERE id = ?').get(id));
  assert.equal(r1.ok, true);
  const filas = db.prepare("SELECT * FROM reportes WHERE comercio_id = ? AND fuente = 'web'").all(id);
  assert.equal(filas.length, 4);
  assert.equal(filas[0].rubro, 'Ropa y calzado');
  assert.ok(filas[0].vence_en && filas[0].url);
  await tiendas.leerTienda(db.prepare('SELECT * FROM comercios WHERE id = ?').get(id));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reportes WHERE comercio_id = ? AND fuente = 'web'").get(id).n, 4);
  const c = db.prepare('SELECT * FROM comercios WHERE id = ?').get(id);
  assert.deepEqual([c.tienda_estado, c.tienda_plataforma, c.tienda_productos], ['ok', 'tiendanube', 4]);
});

test('robots.txt que prohíbe el catálogo: no se lee y queda marcado', async () => {
  const s = await new Promise((ok) => {
    const x = http
      .createServer((req, res) => (req.url === '/robots.txt' ? res.end('User-agent: *\nDisallow: /productos\n') : res.end(TN_PAGINA(1))))
      .listen(0, '127.0.0.1', () => ok(x));
  });
  try {
    const id = db
      .prepare("INSERT INTO comercios (nombre, nombre_norm, ciudad, rubro, clave, creado_en, tienda_url) VALUES ('Tienda Robots', 'TIENDA ROBOTS', 'viedma', 'Ropa y calzado', 'tienda-robots', ?, ?)")
      .run(new Date().toISOString(), `http://127.0.0.1:${s.address().port}/`).lastInsertRowid;
    const r = await tiendas.leerTienda(db.prepare('SELECT * FROM comercios WHERE id = ?').get(id));
    assert.equal(r.ok, false);
    assert.equal(db.prepare('SELECT tienda_estado FROM comercios WHERE id = ?').get(id).tienda_estado, 'robots');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reportes WHERE comercio_id = ?").get(id).n, 0);
  } finally {
    s.close();
  }
});

test('lectores de Shopify y WooCommerce', async () => {
  // Se fuerza la plataforma armando un servidor por plataforma.
  const crear = (manejador) =>
    new Promise((ok) => {
      const s = http.createServer(manejador).listen(0, '127.0.0.1', () => ok(s));
    });
  const sShop = await crear((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/robots.txt') return res.end('');
    if (u.pathname === '/') return res.end('<html><script src="https://cdn.shopify.com/s/x.js"></script></html>');
    if (u.pathname === '/products.json') return res.end(JSON.stringify({ products: u.searchParams.get('page') === '1' ? [{ title: 'Zapatilla Running', handle: 'zapa', vendor: 'Topper', variants: [{ price: '45999.00', compare_at_price: '52000.00', available: true }, { price: '43999.00', available: true }] }] : [] }));
    res.statusCode = 404;
    res.end();
  });
  const sWoo = await crear((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/robots.txt') return res.end('');
    if (u.pathname === '/') return res.end('<html><link href="/wp-content/plugins/woocommerce/x.css"></html>');
    if (u.pathname === '/wp-json/wc/store/v1/products') return res.end(JSON.stringify(u.searchParams.get('page') === '1' ? [{ name: 'Cemento Loma Negra 50 kg', permalink: 'https://x/p', prices: { price: '1250000', regular_price: '1300000', currency_minor_unit: 2 } }] : []));
    res.statusCode = 404;
    res.end();
  });
  try {
    const a = await tiendas.leerCatalogo(`http://127.0.0.1:${sShop.address().port}/`);
    assert.equal(a.plataforma, 'shopify');
    assert.deepEqual([a.productos[0].precio, a.productos[0].precio_lista, a.productos[0].marca], [43999, null, 'Topper']);
    const b = await tiendas.leerCatalogo(`http://127.0.0.1:${sWoo.address().port}/`);
    assert.equal(b.plataforma, 'woocommerce');
    assert.deepEqual([b.productos[0].nombre, b.productos[0].precio, b.productos[0].precio_lista], ['Cemento Loma Negra 50 kg', 12500, 13000]);
  } finally {
    sShop.close();
    sWoo.close();
  }
});

test('directorio: OpenStreetMap -> comercios por rubro y ciudad', () => {
  const config = require('../server/config');
  const elementos = [
    { type: 'node', id: 1, lat: -40.812, lon: -62.995, tags: { name: 'Corralón El Ladrillo', shop: 'trade', trade: 'building_supplies', 'addr:street': 'Av. Caseros', 'addr:housenumber': '1200', website: 'corralonelladrillo.com.ar', phone: '+54 2920 123456' } },
    { type: 'way', id: 2, center: { lat: -40.799, lon: -62.982 }, tags: { name: 'Jeans Patagones', shop: 'clothes', 'contact:instagram': 'https://www.instagram.com/jeanspatagones/' } },
    { type: 'node', id: 3, lat: -40.81, lon: -62.99, tags: { name: 'Metalúrgica Sur', craft: 'metal_construction' } },
    { type: 'node', id: 4, lat: -40.81, lon: -62.99, tags: { name: 'Mueblería Hogar', shop: 'furniture', 'addr:city': 'Carmen de Patagones' } },
    { type: 'node', id: 5, lat: -40.81, lon: -62.99, tags: { shop: 'clothes' } }, // sin nombre
    { type: 'node', id: 6, lat: -40.81, lon: -62.99, tags: { name: 'Banco', amenity: 'bank' } }, // no es comercio
  ];
  const cs = directorio.elementosAComercios(elementos, config.ciudadPorId.viedma);
  assert.equal(cs.length, 4);
  const [corralon, jeans, metal, muebles] = cs;
  assert.deepEqual([corralon.rubro, corralon.ciudad, corralon.direccion, corralon.web], ['Ferretería y construcción', 'viedma', 'Av. Caseros 1200', 'https://corralonelladrillo.com.ar/']);
  assert.deepEqual([jeans.rubro, jeans.ciudad, jeans.instagram], ['Ropa y calzado', 'patagones', 'jeanspatagones']);
  assert.equal(metal.rubro, 'Ferretería y construcción');
  assert.deepEqual([muebles.rubro, muebles.ciudad], ['Muebles y colchones', 'patagones']); // addr:city manda
  const r = directorio.guardar(cs);
  assert.equal(r.nuevos, 4);
  const r2 = directorio.guardar(cs);
  assert.deepEqual(r2, { nuevos: 0, actualizados: 4 });
  assert.match(directorio.consulta(config.ciudadPorId.sao), /nwr\["shop"\]\["name"\]\(-40\.765,-64\.99,-40\.705,-64\.905\)/);
});

test('Precios Testigos: renglones del PDF -> productos por rubro', () => {
  const lineas = [
    'PRECIOS TESTIGOS',
    'Rubro:  Material de Construcción',
    '# Cod_catg  Item adjudicado_ OC  Agosto 2025',
    '1 222-01629-0009 PARES DE GUANTES NITRILO VERDE -$ 5,297.89-',
    '79 265-08596-0002 CEMENTO DE ALBAÑILERIA; PRESENTACION: BOLSA X 50 Kg 11604.58',
    'CHAPAS DE SINUSOIDAL GALVANIZADAS, MEDIDAS APROXIMADAS 3,50 X 1,10 MTS, ESPESOR',
    '92 271-00331-0017',
    'MINIMO 5 MM, TIPO SIDERAR O SIMILAR -$ 50,384.70-',
    '19/11/2025 Página 2',
    'Rubro: Materiales de la Construcción',
    '1 222-01044-0042 Cinta aisladora. 6.541,87 6.556,24',
    'Rubro: Limpieza',
    '1 291-04784-0058 Limpiador en crema x 750 cc. aprox. tipo "cif" $2.000',
    'Rubro:  Neumáticos',
    '1 244-06818-0025 NEUMATICOS 165/70R13 -$ 80,088.55-',
  ];
  const items = testigos.parsearLineas(lineas);
  const por = Object.fromEntries(items.map((i) => [i.codigo, i]));
  assert.equal(por['222-01629-0009'].precio, 5297.89);
  assert.equal(por['265-08596-0002'].precio, 11604.58);
  assert.match(por['271-00331-0017'].producto, /^CHAPAS DE SINUSOIDAL.*SIDERAR O SIMILAR$/);
  assert.equal(por['271-00331-0017'].precio, 50384.7);
  assert.deepEqual([por['222-01044-0042'].producto, por['222-01044-0042'].precio], ['Cinta aisladora', 6556.24]);
  assert.equal(por['291-04784-0058'].precio, 2000);
  assert.equal(testigos.periodoDe(lineas.join(' ')), '2025-08');
  assert.equal(testigos.rubroApp('Material de Construcción'), 'Ferretería y construcción');
  assert.equal(testigos.rubroApp('Neumáticos'), null);
  const g = testigos.guardar(items, '2025-08');
  assert.equal(g.guardados, 5); // neumáticos no
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reportes WHERE fuente = 'testigo'").get().n, 5);
  testigos.guardar(items, '2025-09'); // reemplaza, no duplica
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reportes WHERE fuente = 'testigo'").get().n, 5);
});

test('Precios Testigos: lee un PDF real generado', async () => {
  // PDF mínimo con dos renglones de texto.
  const contenido = 'BT /F1 10 Tf 50 750 Td (Rubro: Limpieza) Tj 0 -20 Td (23 291-00564-0023 Balde de 10 lts. De plastico resistente $1.958) Tj ET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const lineas = await testigos.lineasDePdf(Buffer.from(pdf, 'latin1'));
  const items = testigos.parsearLineas(lineas);
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].producto, items[0].precio], ['Balde de 10 lts. De plastico resistente', 1958]);
});

test('Mi negocio: el precio testigo va aparte y no entra en el promedio', () => {
  const negocio = require('../server/negocio');
  const indice = negocio.construirIndice({
    filasSepa: [],
    reportes: [
      { id: 1, producto: 'Cemento albañilería bolsa 50 kg', precio: 14000, fuente: 'web', comercio_nombre: 'Corralón A', comercio_ciudad: 'viedma' },
      { id: 2, producto: 'Cemento albañilería bolsa 50 kg', precio: 15000, fuente: 'etiqueta', comercio_nombre: 'Corralón B', comercio_ciudad: 'viedma' },
      { id: 3, producto: 'CEMENTO DE ALBAÑILERIA; PRESENTACION: BOLSA X 50 Kg', precio: 11604, fuente: 'testigo', comercio_nombre: 'Precio testigo', comercio_ciudad: 'viedma' },
    ],
    ciudadDe: () => 'viedma',
  });
  const [r] = negocio.compararLista([{ fila: 0, nombre: 'Cemento albañileria 50kg', precio: 16000 }], indice, {});
  assert.equal(r.mercado.minimo, 14000);
  assert.equal(r.mercado.comercios, 2);
  assert.equal(r.testigo.precio, 11604);
});

test('redes: normaliza enlaces de Instagram, Facebook y TikTok del CSV', () => {
  const { parsearCsv, normalizar } = require('../scripts/redes');
  const filas = parsearCsv('﻿id;nombre;web;instagram;facebook;tiktok\r\n1;"Jeans; Ropa";-;https://www.instagram.com/jeans.vdm/?hl=es;https://www.facebook.com/JeansViedma/;@jeansvdm\r\n2;X;mitienda.com.ar;@otro;no;\r\n');
  assert.equal(filas.length, 2);
  assert.equal(filas[0].nombre, 'Jeans; Ropa');
  assert.deepEqual(normalizar(filas[0]), { web: null, instagram: 'jeans.vdm', facebook: 'JeansViedma', tiktok: 'jeansvdm', telefono: null });
  assert.deepEqual(normalizar(filas[1]), { web: 'https://mitienda.com.ar/', instagram: 'otro', facebook: null, tiktok: null, telefono: null });
});
