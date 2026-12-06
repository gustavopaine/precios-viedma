// Tests de integración de la API: levanta la app en un puerto efímero con
// una DB temporal cargada con el zip de ejemplo (misma estructura que SEPA).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DB_PATH = path.join(os.tmpdir(), `pv-api-test-${process.pid}.db`);
delete process.env.METRICAS_TOKEN;
const { procesarZipExterior } = require('../server/sync');
const { generarZipSepa } = require('./fixture-sepa');

let server;
let base;
const TOKEN = 'test-dispositivo-0123456789abcdef';

test.before(async () => {
  // Dos días: el segundo con precios algo más altos (para histórico).
  for (const [fecha, dia] of [['2026-11-27', 0], ['2026-11-28', 1]]) {
    const tmp = path.join(os.tmpdir(), `pv-api-${fecha}-${process.pid}.zip`);
    fs.writeFileSync(tmp, generarZipSepa(fecha, dia));
    await procesarZipExterior(tmp, 'minorista');
    fs.rmSync(tmp, { force: true });
  }
  require('../server/consultas').invalidarCache();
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
});

const get = (p, h = {}) => fetch(base + p, { headers: h });
const json = async (p, opts = {}) => {
  const r = await fetch(base + p, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  return { status: r.status, body: await r.json() };
};

test('GET /api/estado devuelve la última fecha y cantidad', async () => {
  const { body } = await json('/api/estado');
  assert.equal(body.fecha, '2026-11-28');
  assert.ok(body.total > 50);
  assert.equal(body.sucursales_vigentes, 12);
});

test('GET /api/buscar busca con varias palabras y sin tildes', async () => {
  const { body } = await json('/api/buscar?q=' + encodeURIComponent('aceite cocinero'));
  assert.equal(body.resultados[0].producto_id, '7798316700815');
  const r2 = await json('/api/buscar?q=' + encodeURIComponent('jabón polvo'));
  assert.ok(r2.body.resultados.some((p) => p.producto_id === '7791290792142'));
  const p = body.resultados[0];
  assert.equal(p.presentacion, '900 ml');
  assert.ok(p.rango.min <= p.rango.max);
  assert.ok(p.precios.every((x) => x.fecha === '2026-11-28'));
});

test('GET /api/buscar por código de barras', async () => {
  const { body } = await json('/api/buscar?q=7790070336118');
  assert.equal(body.resultados[0].producto_id, '7790070336118');
});

test('GET /api/buscar con % literal no matchea todo', async () => {
  const { body } = await json('/api/buscar?q=' + encodeURIComponent('%%'));
  assert.equal(body.total, 0);
});

test('una sucursal que no reportó el último día sigue apareciendo con su dato anterior', async () => {
  const db = require('../server/db');
  // Simula que Changomás no reportó el 28: borra sus filas de ese día.
  db.prepare("DELETE FROM precios WHERE cadena = 'Changomás' AND fecha = '2026-11-28'").run();
  db.prepare("UPDATE sync_log SET filas = 0, corrido_en = ? WHERE cadena = 'Changomás' AND fecha = '2026-11-28'").run(new Date().toISOString());
  require('../server/consultas').invalidarCache();
  const { body } = await json('/api/producto/7790070336118');
  const ch = body.precios.find((p) => p.cadena === 'Changomás');
  assert.ok(ch, 'Changomás debería seguir apareciendo');
  assert.equal(ch.fecha, '2026-11-27');
});

test('GET /api/producto/:id 404 y 400', async () => {
  assert.equal((await get('/api/producto/0000000000')).status, 404);
  assert.equal((await get('/api/producto/' + encodeURIComponent('<script>'))).status, 400);
});

test('GET /api/historico trae todas las sucursales sin direccion', async () => {
  const { body } = await json('/api/historico?producto_id=7791120021558');
  assert.ok(new Set(body.map((r) => r.direccion)).size >= 3);
  assert.ok(new Set(body.map((r) => r.fecha)).size === 2);
});

test('GET /api/ofertas trae descuentos razonables con leyenda', async () => {
  const { body } = await json('/api/ofertas?limit=10');
  assert.ok(body.length > 0);
  for (const o of body) {
    assert.ok(o.descuento_pct >= 1 && o.descuento_pct <= 85);
    assert.ok(o.precio_promo < o.precio_lista);
  }
  assert.ok(body.some((o) => o.leyenda));
});

test('POST /api/changuito con cantidades', async () => {
  const { status, body } = await json('/api/changuito', {
    method: 'POST',
    body: JSON.stringify({ items: [{ producto_id: '7790742348302', cantidad: 3 }, { producto_id: '7799086000389', cantidad: 1 }] }),
  });
  assert.equal(status, 200);
  assert.ok(body.totales.length >= 3);
  assert.ok(body.nombres['7790742348302']);
  const det = body.dividido.detalle.find((d) => d.producto_id === '7790742348302');
  assert.equal(det.cantidad, 3);
});

test('POST /api/changuito vacío o con JSON roto da 400', async () => {
  assert.equal((await json('/api/changuito', { method: 'POST', body: '{}' })).status, 400);
  assert.equal((await json('/api/changuito', { method: 'POST', body: '{roto' })).status, 400);
});

test('seguidos: alta con precio de hoy, objetivo, listado y baja', async () => {
  const h = { 'X-Dispositivo-Token': TOKEN };
  assert.equal((await json('/api/seguidos', { method: 'POST', headers: h, body: JSON.stringify({ producto_id: '7793704000805', producto_nombre: 'YERBA' }) })).status, 201);
  assert.equal((await json('/api/seguidos/7793704000805', { method: 'PATCH', headers: h, body: JSON.stringify({ precio_objetivo: 3000 }) })).status, 200);
  const { body } = await json('/api/seguidos', { headers: h });
  assert.equal(body.length, 1);
  assert.equal(body[0].precio_objetivo, 3000);
  assert.ok(body[0].ultimo_precio > 0);
  assert.ok(body[0].actual.precio > 0);
  await json('/api/seguidos/7793704000805', { method: 'DELETE', headers: h });
  assert.equal((await json('/api/seguidos', { headers: h })).body.length, 0);
});

test('seguidos sin token válido da 400', async () => {
  assert.equal((await json('/api/seguidos', { headers: { 'X-Dispositivo-Token': 'corto' } })).status, 400);
});

test('dispositivo: valida el mail y permite la baja por link', async () => {
  const h = { 'X-Dispositivo-Token': TOKEN };
  assert.equal((await json('/api/dispositivo', { method: 'POST', headers: h, body: JSON.stringify({ email: 'no-es-mail' }) })).status, 400);
  assert.equal((await json('/api/dispositivo', { method: 'POST', headers: h, body: JSON.stringify({ email: 'Yo@Ejemplo.com' }) })).status, 201);
  assert.equal((await json('/api/dispositivo', { headers: h })).body.email, 'yo@ejemplo.com');
  const baja = await get('/api/baja?t=' + TOKEN);
  assert.equal(baja.status, 200);
  assert.equal((await json('/api/dispositivo', { headers: h })).body.email, null);
});

test('GET /api/canasta incluye serie, comparable y detalle', async () => {
  const { body } = await json('/api/canasta');
  assert.equal(body.canasta.length, 10);
  assert.ok(body.serie.length > 0);
  assert.ok(body.comparable.length > 0);
  assert.equal(body.detalle.length, 10);
  const csv = await get('/api/canasta.csv');
  assert.match(await csv.text(), /fecha,cadena,total/);
});

test('métricas guardan términos normalizados y se protegen con token', async () => {
  const { body } = await json('/api/metricas');
  assert.ok(body.terminosTop.some((t) => t.termino === 'aceite cocinero'));
  process.env.METRICAS_TOKEN = 'secreto123';
  assert.equal((await get('/api/metricas')).status, 401);
  assert.equal((await get('/api/metricas', { Authorization: 'Bearer secreto123' })).status, 200);
  delete process.env.METRICAS_TOKEN;
});

test('headers de seguridad y 404 JSON', async () => {
  const r = await get('/');
  assert.ok(r.headers.get('content-security-policy'));
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.equal((await get('/api/no-existe')).status, 404);
  assert.equal((await get('/healthz')).status, 200);
});

test('webhook de Telegram valida el secreto', async () => {
  process.env.TELEGRAM_WEBHOOK_SECRET = 'abc';
  const r = await json('/api/telegram-webhook', { method: 'POST', body: JSON.stringify({}) });
  assert.equal(r.status, 401);
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
});

test('filtro por ciudad: búsqueda, ofertas, changuito y canasta respetan la zona', async () => {
  const golfo = (await json('/api/buscar?q=aceite&ciudades=golfo')).body.resultados[0];
  assert.ok(golfo.precios.length > 0);
  assert.ok(golfo.precios.every((p) => ['sao', 'las-grutas'].includes(p.ciudad)));

  const comarca = (await json('/api/buscar?q=aceite&ciudades=comarca')).body.resultados[0];
  assert.ok(comarca.precios.every((p) => ['viedma', 'patagones'].includes(p.ciudad)));
  assert.ok(comarca.precios.some((p) => p.cadena === 'Unicoop'));

  const of = (await json('/api/ofertas?ciudades=las-grutas')).body;
  assert.ok(of.every((o) => o.ciudad === 'las-grutas'));

  const ch = (await json('/api/changuito', { method: 'POST', body: JSON.stringify({ items: [{ producto_id: '7790742348302' }], ciudades: ['patagones'] }) })).body;
  assert.ok(ch.totales.every((t) => ['La Anónima', 'Unicoop'].includes(t.cadena)));

  const can = (await json('/api/canasta?ciudades=golfo')).body;
  assert.ok(!can.serie.some((x) => x.cadena === 'Changomás'));
  assert.deepEqual(can.ciudades.sort(), ['las-grutas', 'sao']);
});

test('config pública trae ciudades y zonas; el dispositivo guarda su zona', async () => {
  const c = (await json('/api/config-publica')).body;
  assert.equal(c.ciudades.length, 4);
  assert.equal(c.zonas.length, 2);
  const h = { 'X-Dispositivo-Token': TOKEN };
  await json('/api/dispositivo/ciudades', { method: 'PUT', headers: h, body: JSON.stringify({ ciudades: ['golfo'] }) });
  assert.deepEqual((await json('/api/dispositivo', { headers: h })).body.ciudades.sort(), ['las-grutas', 'sao']);
});

test('GET /api/pedido-canasta arma el pedido con lo más barato por unidad en la zona', async () => {
  const { body } = await json('/api/pedido-canasta?ciudades=comarca');
  assert.ok(body.encontrados >= 8);
  assert.ok(body.total > 0);
  const aceite = body.items.find((i) => i.id === 'aceite');
  assert.ok(aceite.mejor.unitario > 0);
  assert.ok(['viedma', 'patagones'].includes(aceite.mejor.ciudad));
  const golfo = (await json('/api/pedido-canasta?ciudades=golfo')).body;
  for (const i of golfo.items.filter((x) => x.mejor)) assert.ok(['sao', 'las-grutas'].includes(i.mejor.ciudad));
});

test('búsqueda filtrada por cadena y config pública marca sucursales sin datos', async () => {
  const { body } = await json('/api/buscar?q=leche&cadena=' + encodeURIComponent('La Anónima'));
  assert.ok(body.total > 0);
  for (const p of body.resultados) assert.ok(p.precios.every((x) => x.cadena === 'La Anónima'));
  const c = (await json('/api/config-publica')).body;
  assert.equal(c.sucursales.find((s) => s.cadena === 'Diarco').con_datos, false);
  assert.equal(c.sucursales.find((s) => s.cadena === 'La Anónima').con_datos, true);
  const of = (await json('/api/ofertas?cadena=Simplicity&limit=5')).body;
  assert.ok(of.every((o) => o.cadena === 'Simplicity'));
});
