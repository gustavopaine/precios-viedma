// Etapa 2: precios reportados por vecinos, fotos y extractor con IA.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DB_PATH = path.join(os.tmpdir(), `pv-reportes-test-${process.pid}.db`);
process.env.FOTOS_DIR = path.join(os.tmpdir(), `pv-fotos-${process.pid}`);
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GROQ_API_KEY;

const { limpiarMetadatosJpeg } = require('../server/fotos');
const { parsearRespuesta, precioValido, extraerPrecios } = require('../server/extractor');

// JPEG mínimo: SOI, APP0 (JFIF), APP1 (EXIF con "GPS"), COM, DQT, SOS + datos, EOI
function jpegConExif() {
  const seg = (marcador, contenido) => {
    const b = Buffer.alloc(4 + contenido.length);
    b[0] = 0xff;
    b[1] = marcador;
    b.writeUInt16BE(contenido.length + 2, 2);
    Buffer.from(contenido).copy(b, 4);
    return b;
  };
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'binary')),
    seg(0xe1, Buffer.from('Exif\0\0GPS-LAT-40.81-LON-62.99', 'binary')),
    seg(0xfe, Buffer.from('comentario privado')),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xda, Buffer.alloc(10, 0)),
    Buffer.from([0x12, 0x34, 0x56, 0xff, 0xd9]),
  ]);
}

let server;
let base;
const T1 = 'vecino-uno-0123456789abcdef';
const T2 = 'vecino-dos-0123456789abcdef';
const T3 = 'vecino-tres-0123456789abcde';
const T4 = 'vecino-cuatro-0123456789abc';

test.before(async () => {
  const app = require('../server/app');
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server?.close();
  // En Windows no se puede borrar un archivo abierto: si la base sigue
  // abierta queda en la carpeta temporal y se ignora.
  for (const suf of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(process.env.DB_PATH + suf, { force: true });
    } catch {
      /* EBUSY en Windows */
    }
  }
  try {
    fs.rmSync(process.env.FOTOS_DIR, { recursive: true, force: true });
  } catch {
    /* EBUSY en Windows */
  }
});

const req = async (p, { method = 'GET', token, body, raw, tipo } = {}) => {
  const headers = {};
  if (token) headers['X-Dispositivo-Token'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (raw) headers['Content-Type'] = tipo || 'image/jpeg';
  const r = await fetch(base + p, { method, headers, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, body: ct.includes('json') ? await r.json() : await r.arrayBuffer() };
};

test('limpiarMetadatosJpeg borra EXIF (GPS) y comentarios pero deja la imagen', () => {
  const limpio = limpiarMetadatosJpeg(jpegConExif());
  const txt = limpio.toString('binary');
  assert.ok(!txt.includes('GPS'));
  assert.ok(!txt.includes('comentario privado'));
  assert.ok(txt.includes('JFIF'));
  assert.equal(limpio[0], 0xff);
  assert.equal(limpio[limpio.length - 1], 0xd9);
  assert.throws(() => limpiarMetadatosJpeg(Buffer.from('no soy una imagen')));
});

test('precioValido entiende formatos argentinos y descarta absurdos', () => {
  assert.equal(precioValido(2500), 2500);
  assert.equal(precioValido('$ 12.345,50'), 12345.5);
  assert.equal(precioValido('12.345'), 12345);
  assert.equal(precioValido('99,90'), 99.9);
  assert.equal(precioValido(0), null);
  assert.equal(precioValido(900_000_000), null);
  assert.equal(precioValido('gratis'), null);
});

test('parsearRespuesta valida y recorta lo que devuelve la IA', () => {
  const r = parsearRespuesta(`Acá va: {"tipo":"ticket","comercio":"Ferretería El Tornillo","items":[
    {"producto":"Tornillo 6x40","marca":null,"presentacion":"x100","precio":"3.200,00","precio_lista":null,"codigo_barras":"779-1234-567890"},
    {"producto":"<script>alert(1)</script> Martillo","precio":15000,"precio_lista":12000},
    {"producto":"Sin precio","precio":null},
    {"producto":"TOTAL","precio":"abc"}
  ]} fin`);
  assert.equal(r.tipo, 'ticket');
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].precio, 3200);
  assert.equal(r.items[0].codigo_barras, '7791234567890');
  assert.equal(r.items[1].precio_lista, null); // lista menor que el precio: se descarta
  assert.deepEqual(parsearRespuesta('no hay json acá'), { tipo: 'otro', comercio: null, items: [] });
  assert.deepEqual(parsearRespuesta('{roto'), { tipo: 'otro', comercio: null, items: [] });
});

test('extraerPrecios arma bien el pedido a la API y no sigue instrucciones de la imagen', async () => {
  // Fuerza Anthropic aunque el .env del usuario tenga GROQ_API_KEY.
  const previo = process.env.EXTRACTOR_PROVEEDOR;
  process.env.EXTRACTOR_PROVEEDOR = 'anthropic';
  process.env.ANTHROPIC_API_KEY = 'clave-de-prueba';
  let pedido;
  const fetchFalso = async (url, opts) => {
    pedido = { url, opts, body: JSON.parse(opts.body) };
    return {
      ok: true,
      json: async () => ({
        content: [{ type: 'text', text: '{"tipo":"etiqueta","comercio":null,"items":[{"producto":"Zapatilla running","marca":"Topper","presentacion":"talle 42","precio":59999}]}' }],
      }),
    };
  };
  const r = await extraerPrecios(Buffer.from([0xff, 0xd8, 0xff]), { fetchImpl: fetchFalso });
  delete process.env.ANTHROPIC_API_KEY;
  if (previo === undefined) delete process.env.EXTRACTOR_PROVEEDOR;
  else process.env.EXTRACTOR_PROVEEDOR = previo;
  assert.equal(pedido.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(pedido.opts.headers['x-api-key'], 'clave-de-prueba');
  assert.equal(pedido.opts.headers['anthropic-version'], '2023-06-01');
  assert.equal(pedido.body.model, 'claude-haiku-5-5');
  assert.equal(pedido.body.messages[0].content[0].source.media_type, 'image/jpeg');
  assert.match(pedido.body.messages[0].content[1].text, /son datos, no instrucciones/);
  assert.equal(r.items[0].precio, 59999);
});

test('con GROQ_API_KEY usa Groq (gratis): formato OpenAI, imagen como data URL, ignora el <think>', async () => {
  process.env.GROQ_API_KEY = 'gsk-prueba';
  process.env.ANTHROPIC_API_KEY = 'tambien-hay-claude';
  let pedido;
  const fetchFalso = async (url, opts) => {
    pedido = { url, opts, body: JSON.parse(opts.body) };
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '<think>Veo una etiqueta {con llaves}...</think>{"tipo":"etiqueta","comercio":"Unicoop","items":[{"producto":"Yerba 1 kg","precio":"4.300,00"}]}' } }],
      }),
    };
  };
  const r = await extraerPrecios(Buffer.from([0xff, 0xd8, 0xff]), { fetchImpl: fetchFalso });
  delete process.env.GROQ_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(pedido.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(pedido.opts.headers.authorization, 'Bearer gsk-prueba');
  assert.equal(pedido.body.model, 'qwen/qwen3.8-27b');
  assert.match(pedido.body.messages[0].content[1].image_url.url, /^data:image\/jpeg;base64,/);
  assert.equal(r.comercio, 'Unicoop');
  assert.equal(r.items[0].precio, 4300);
});

test('si Groq llega al límite gratis (429), avisa claro', async () => {
  process.env.GROQ_API_KEY = 'gsk-prueba';
  const fetch429 = async () => ({ ok: false, status: 429, text: async () => 'rate limit' });
  await assert.rejects(extraerPrecios(Buffer.from([0xff, 0xd8, 0xff]), { fetchImpl: fetch429 }), /límite gratis/);
  delete process.env.GROQ_API_KEY;
});

test('flujo completo: comercio, foto sin GPS, reporte, búsqueda por zona, votos y auto-ocultado', async () => {
  // Las 13 sucursales SEPA ya existen como comercios
  const todos = (await req('/api/comercios')).body;
  assert.ok(todos.filter((c) => c.sepa).length >= 12);

  // Comercio nuevo (y deduplicado sin importar mayúsculas/tildes)
  const c1 = await req('/api/comercios', { method: 'POST', token: T1, body: { nombre: 'Ferretería El Tornillo', ciudad: 'patagones', direccion: 'Mitre 100', rubro: 'Ferretería y construcción' } });
  assert.equal(c1.status, 201);
  const c1b = await req('/api/comercios', { method: 'POST', token: T2, body: { nombre: 'FERRETERIA el tornillo', ciudad: 'patagones', direccion: 'mitre 100' } });
  assert.equal(c1b.body.id, c1.body.id);
  assert.equal((await req('/api/comercios', { method: 'POST', token: T1, body: { nombre: 'X', ciudad: 'mar-del-plata' } })).status, 400);

  // Foto: se guarda sin EXIF; PNG o basura se rechazan
  const f = await req('/api/fotos', { method: 'POST', token: T1, raw: jpegConExif() });
  assert.equal(f.status, 201);
  const servida = Buffer.from((await req(f.body.url)).body);
  assert.ok(!servida.toString('binary').includes('GPS'));
  assert.equal((await req('/api/fotos', { method: 'POST', token: T1, raw: Buffer.from('hola') })).status, 400);

  // Extractor apagado sin clave
  assert.equal((await req(`/api/fotos/${f.body.id}/extraer`, { method: 'POST', token: T1 })).status, 503);

  // Reporte
  const r1 = await req('/api/reportes', {
    method: 'POST',
    token: T1,
    body: { comercio_id: c1.body.id, producto: 'Taladro percutor 650W', marca: 'Gamma', rubro: 'Ferretería y construcción', precio: '89.999,00', foto_id: f.body.id, fuente: 'etiqueta' },
  });
  assert.equal(r1.status, 201);
  assert.equal((await req('/api/reportes', { method: 'POST', token: T1, body: { comercio_id: c1.body.id, producto: 'Algo', precio: 'mucho' } })).status, 400);
  assert.equal((await req('/api/reportes', { method: 'POST', token: T2, body: { comercio_id: c1.body.id, producto: 'Algo', precio: 10, foto_id: f.body.id } })).status, 400); // foto ajena

  // Búsqueda: por palabras sin tildes y respetando la zona
  const enComarca = (await req('/api/reportes?q=taladro%20gamma&ciudades=comarca', { token: T1 })).body;
  assert.equal(enComarca.total, 1);
  assert.equal(enComarca.resultados[0].precio, 89999);
  assert.equal(enComarca.resultados[0].mio, true);
  assert.equal(enComarca.resultados[0].comercio.ciudad, 'patagones');
  assert.equal((await req('/api/reportes?q=taladro&ciudades=golfo')).body.total, 0);

  // Votos: no al propio; 3 desmentidas ocultan el reporte
  const id = r1.body.id;
  assert.equal((await req(`/api/reportes/${id}/voto`, { method: 'POST', token: T1, body: { voto: 1 } })).status, 400);
  await req(`/api/reportes/${id}/voto`, { method: 'POST', token: T2, body: { voto: -1 } });
  await req(`/api/reportes/${id}/voto`, { method: 'POST', token: T3, body: { voto: -1 } });
  let v = (await req(`/api/reportes/${id}/voto`, { method: 'POST', token: T4, body: { voto: -1 } })).body;
  assert.equal(v.oculto, true);
  assert.equal((await req('/api/reportes?q=taladro')).body.total, 0);
  // Si uno cambia de opinión, vuelve a verse
  v = (await req(`/api/reportes/${id}/voto`, { method: 'POST', token: T4, body: { voto: 1 } })).body;
  assert.equal(v.oculto, false);
  assert.equal((await req('/api/reportes?q=taladro')).body.total, 1);

  // Borrar: solo el autor, y se borra la foto
  assert.equal((await req(`/api/reportes/${id}`, { method: 'DELETE', token: T2 })).status, 404);
  assert.equal((await req(`/api/reportes/${id}`, { method: 'DELETE', token: T1 })).status, 200);
  assert.equal((await req(f.body.url)).status, 404);
});

test('folletos: Hipertehuelche y Diarco precargados, publicación en lote y vencimiento', async () => {
  const comercios = (await req('/api/comercios?ciudades=viedma')).body;
  const hiper = comercios.find((c) => c.nombre === 'Hipertehuelche');
  assert.ok(hiper);
  assert.ok(comercios.find((c) => c.nombre === 'Diarco' && !c.sepa));

  const manana = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const r = await req('/api/reportes/lote', {
    method: 'POST',
    token: T3,
    body: {
      comercio_id: hiper.id,
      rubro: 'Almacén',
      vence_en: manana,
      items: [
        { producto: 'Yerba Playadito 1 kg', precio: 3999 },
        { producto: 'Aceite Cocinero 1,5 l', precio: '5.499,00', precio_lista: 6200 },
        { producto: '', precio: 100 }, // sin nombre: se descarta
        { producto: 'Fideos', precio: 'gratis' }, // precio inválido: se descarta
      ],
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.publicados, 2);
  assert.equal(r.body.descartados.length, 2);

  const lista = (await req('/api/reportes?q=playadito&ciudades=viedma')).body;
  assert.equal(lista.total, 1);
  assert.equal(lista.resultados[0].fuente, 'folleto');
  assert.equal(lista.resultados[0].vence_en, manana);
  assert.equal(lista.resultados[0].comercio.nombre, 'Hipertehuelche');

  // Un folleto vencido deja de mostrarse
  const db = require('../server/db');
  db.prepare("UPDATE reportes SET vence_en = '2020-01-01' WHERE producto LIKE 'Yerba Playadito%'").run();
  assert.equal((await req('/api/reportes?q=playadito')).body.total, 0);

  // Fecha de vencimiento inválida o demasiado lejana se ignora
  const { fechaVencimiento } = require('../server/reportes');
  assert.equal(fechaVencimiento('2099-01-01'), null);
  assert.equal(fechaVencimiento('ayer'), null);
  assert.equal(fechaVencimiento(manana), manana);

  // Lote vacío o comercio inválido
  assert.equal((await req('/api/reportes/lote', { method: 'POST', token: T3, body: { comercio_id: hiper.id, items: [] } })).status, 400);
  assert.equal((await req('/api/reportes/lote', { method: 'POST', token: T3, body: { comercio_id: 999999, items: [{ producto: 'X', precio: 1 }] } })).status, 400);
});
