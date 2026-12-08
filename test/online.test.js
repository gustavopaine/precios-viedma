// v3: tiendas online nacionales con envío a la ciudad.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.DB_PATH = path.join(os.tmpdir(), `pv-online-test-${process.pid}.db`);
process.env.RED_PERMITIR_LOCAL = '1';
process.env.BOT_PAUSA_MS = '0';
const { crear } = require('./fixtures/vtex-falso');

let tienda;
let app;
let api;
test.before(async () => {
  tienda = crear({ sinEnvio: ['1020'] });
  await new Promise((r) => tienda.listen(0, '127.0.0.1', r));
  process.env.ONLINE_TIENDAS_JSON = JSON.stringify([
    { id: 'falsa', nombre: 'Tienda Falsa', base: `http://127.0.0.1:${tienda.address().port}` },
    { id: 'caida', nombre: 'Tienda Caída', base: 'http://127.0.0.1:1' },
  ]);
  app = require('../server/app').listen(0);
  await new Promise((r) => app.once('listening', r));
  api = `http://127.0.0.1:${app.address().port}`;
});
test.after(() => {
  tienda.close();
  app.close();
  for (const suf of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(process.env.DB_PATH + suf, { force: true });
    } catch {
      /* Windows */
    }
  }
});

const online = () => require('../server/online');

test('normaliza un producto VTEX: precio, lista, descuento, cuotas sin interés reales', () => {
  const { CATALOGO } = require('./fixtures/vtex-falso');
  const x = online().normalizarProducto(CATALOGO[0], { id: 't', nombre: 'T', base: 'https://t.example' });
  assert.equal(x.precio, 999000);
  assert.equal(x.precio_lista, 1299000);
  assert.equal(x.descuento_pct, 23);
  assert.deepEqual([x.cuotas.cuotas, x.cuotas.valor], [12, 83250]); // las 12 de Amex con 40% no cuentan como sin interés
  assert.equal(x.ean, '7790000000101');
  assert.match(x.imagen, /^https:/);
  assert.equal(online().normalizarProducto(CATALOGO[3], { id: 't', nombre: 'T', base: 'x' }), null); // sin stock
});

test('busca en todas las tiendas a la vez; una caída no rompe la búsqueda', async () => {
  const r = await (await fetch(`${api}/api/online/buscar?q=heladera&ciudad=viedma`)).json();
  assert.equal(r.cp, '8500');
  assert.deepEqual(r.tiendas.map((t) => [t.id, t.ok]), [['falsa', true], ['caida', false]]);
  const nombres = r.resultados.map((x) => x.nombre);
  assert.ok(nombres.includes('Heladera No Frost 360 L Inverter'));
  assert.ok(!nombres.includes('Heladera sin stock'));
});

test('filtros: excluir palabras (también con "-palabra"), cuotas, descuento y rango', async () => {
  const q = async (qs) => (await (await fetch(`${api}/api/online/buscar?${qs}`)).json()).resultados.map((x) => x.nombre);
  assert.ok(!(await q('q=heladera -funda')).includes('Funda para heladera'));
  assert.ok(!(await q('q=heladera&excluir=funda')).includes('Funda para heladera'));
  assert.deepEqual(await q('q=heladera&descuento=1'), ['Heladera No Frost 360 L Inverter']);
  assert.deepEqual((await q('q=heladera&cuotas=1&orden=precio')), ['Heladera Cíclica 250 L', 'Heladera No Frost 360 L Inverter']);
  assert.deepEqual(await q('q=heladera&min=600000&max=700000'), ['Heladera Cíclica 250 L']);
});

test('envío al código postal de la ciudad: envío, retiro en sucursal y "no envía"', async () => {
  const pedir = async (ciudad, items) => (await (await fetch(`${api}/api/online/envios`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ciudad, items }) })).json());
  const r = await pedir('viedma', [{ tienda: 'falsa', sku: '1010', seller: '1' }, { tienda: 'falsa', sku: '1020', seller: '1' }]);
  assert.equal(r.cp, '8500');
  assert.deepEqual(r.envios['falsa|1010'].envio, { precio: 15000, plazo: '6 días hábiles', nombre: 'Normal' });
  assert.deepEqual(r.envios['falsa|1010'].retiro, { precio: 0, plazo: '3 días hábiles', lugar: 'Sucursal Viedma', ciudad: 'Viedma' });
  assert.equal(r.envios['falsa|1020'].estado, 'sin_envio');
  const sao = await pedir('sao', [{ tienda: 'falsa', sku: '1010', seller: '1' }]);
  assert.equal(sao.cp, '8520');
  assert.equal(sao.envios['falsa|1010'].envio.precio, 22000);
  // tienda o sku inválidos se ignoran
  const raro = await pedir('viedma', [{ tienda: 'otra', sku: '1' }, { tienda: 'falsa', sku: '../x' }]);
  assert.deepEqual(raro.envios, {});
});

test('historial: detecta un "antes" inflado y el precio más bajo de 60 días', () => {
  const db = require('../server/db');
  const o = online();
  const hace = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
  const ins = db.prepare('INSERT OR REPLACE INTO online_historial (tienda, sku, fecha, precio, precio_lista) VALUES (?, ?, ?, ?, ?)');
  for (const [d, p] of [[30, 1000], [20, 1050], [10, 1020], [0, 990]]) ins.run('h', 's1', hace(d), p, 1800);
  const a = o.analizarHistorial({ tienda: 'h', sku: 's1', precio: 990, precio_lista: 1800 });
  assert.equal(a.lista_inflada, true);
  assert.equal(a.minimo_60d, true);
  assert.equal(a.maximo, 1050);
  const b = o.analizarHistorial({ tienda: 'h', sku: 's1', precio: 990, precio_lista: 1080 });
  assert.equal(b.lista_inflada, false);
  assert.equal(o.analizarHistorial({ tienda: 'h', sku: 'nuevo', precio: 1 }).dias, 0);
});

test('las búsquedas quedan en caché y en el historial de precios', async () => {
  const db = require('../server/db');
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM online_historial WHERE tienda = 'falsa'").get().n >= 2);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM online_cache WHERE clave LIKE 'b|falsa|%'").get().n >= 1);
  assert.equal(db.prepare("SELECT ean FROM online_productos WHERE tienda = 'falsa' AND sku = '1010'").get().ean, '7790000000101');
});
