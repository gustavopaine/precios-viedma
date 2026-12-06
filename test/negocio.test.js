// "Mi negocio": lectura de listas, coincidencias y precios sugeridos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ExcelJS = require('exceljs');

process.env.DB_PATH = path.join(os.tmpdir(), `pv-negocio-test-${process.pid}.db`);
const negocio = require('../server/negocio');
const { procesarZipExterior } = require('../server/sync');
const { generarZipSepa } = require('./fixture-sepa');

async function xlsx(filas) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Lista');
  filas.forEach((f) => ws.addRow(f));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const LISTA = [
  ['LISTA DE PRECIOS - ALMACÉN DON PEPE', '', '', '', ''], // título arriba de los encabezados
  ['Código', 'Descripción', 'Cód. barras', 'Costo', 'Precio venta'],
  ['A001', 'Aceite girasol Cocinero 900 ml', '', '1800', '3.100,00'],
  ['A002', 'Yerba Playadito 1kg', '', 3000, 5200],
  ['A003', 'Fideos tallarin Matarazzo 500g', '7790070336118', 900, 1300],
  ['A004', 'Leche entera La Serenisima 1 L', '', 1000, 1350],
  ['A005', 'Tornillo autoperforante 8x1/2 x100', '', 1500, 4500],
  ['A006', 'Arroz largo fino Gallo 1kg', '', 1200, 2600],
];

test('lee un Excel con título arriba y detecta las columnas', async () => {
  const m = await negocio.leerMatriz(await xlsx(LISTA), 'lista.xlsx');
  const { columnas, filas } = negocio.separarEncabezado(m);
  assert.deepEqual(columnas, ['Código', 'Descripción', 'Cód. barras', 'Costo', 'Precio venta']);
  assert.equal(filas.length, 6);
  const mapeo = negocio.sugerirMapeo(columnas, filas);
  assert.deepEqual(mapeo, { ean: 2, costo: 3, precio: 4, nombre: 1, codigo: 0 });
  const items = negocio.itemsDesdeFilas(filas, mapeo);
  assert.equal(items[0].precio, 3100);
  assert.equal(items[2].ean, '7790070336118');
});

test('lee un CSV de Excel de Windows (Latin-1, separado por ;)', async () => {
  const csv = Buffer.from('Artículo;Descripción;Precio\r\n1;Jabón en polvo Ala 800 g;$ 4.250,50\r\n2;Pañales Huggies G x 30;12.999\r\n', 'latin1');
  const m = await negocio.leerMatriz(csv, 'lista.csv');
  const { columnas, filas } = negocio.separarEncabezado(m);
  assert.equal(columnas[1], 'Descripción');
  assert.equal(filas[0][1], 'Jabón en polvo Ala 800 g');
  const items = negocio.itemsDesdeFilas(filas, negocio.sugerirMapeo(columnas, filas));
  assert.equal(items[0].precio, 4250.5);
  assert.equal(items[1].precio, 12999);
});

test('rechaza el formato viejo .xls con un mensaje claro', async () => {
  await assert.rejects(negocio.leerMatriz(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]), 'viejo.xls'), /\.xls/);
});

test('parsePrecioTexto entiende los formatos habituales', () => {
  assert.equal(negocio.parsePrecioTexto('$ 1.234,56'), 1234.56);
  assert.equal(negocio.parsePrecioTexto('1,234.56'), 1234.56);
  assert.equal(negocio.parsePrecioTexto('1.500'), 1500);
  assert.equal(negocio.parsePrecioTexto('1500.5'), 1500.5);
  assert.equal(negocio.parsePrecioTexto(2600), 2600);
  assert.equal(negocio.parsePrecioTexto('consultar'), null);
});

test('cantidadDeTexto reconoce tamaños escritos de muchas formas', () => {
  assert.deepEqual(negocio.cantidadDeTexto('Aceite 1,5 LT'), { cantidad: 1.5, dim: 'l' });
  assert.deepEqual(negocio.cantidadDeTexto('Yerba 1kg'), { cantidad: 1, dim: 'kg' });
  assert.deepEqual(negocio.cantidadDeTexto('Leche 900 cc'), { cantidad: 0.9, dim: 'l' });
  assert.equal(negocio.cantidadDeTexto('Tornillo 8x1/2'), null);
});

test('sugerirPrecio: estrategias, redondeo, límites y nunca bajo el costo', () => {
  const m = { minimo: 1000, promedio: 1200, maximo: 1500 };
  const it = { precio: 1100, costo: 800 };
  assert.equal(negocio.sugerirPrecio(it, m, { estrategia: 'promedio', redondeo: 10 }), 1200);
  assert.equal(negocio.sugerirPrecio(it, m, { estrategia: 'debajo_promedio', pct: 5, redondeo: 10 }), 1140);
  assert.equal(negocio.sugerirPrecio(it, m, { estrategia: 'minimo', redondeo: 50 }), 1000);
  assert.equal(negocio.sugerirPrecio(it, m, { estrategia: 'margen', pct: 100, redondeo: 10 }), 1500); // 1600 topeado al máximo del mercado
  assert.equal(negocio.sugerirPrecio(it, m, { estrategia: 'minimo', limite: 'solo_subir' }), 1100);
  assert.equal(negocio.sugerirPrecio({ precio: 900, costo: 1100 }, m, { estrategia: 'minimo', redondeo: 10 }), 1110); // no vende a pérdida
  assert.equal(negocio.sugerirPrecio(it, null, { estrategia: 'promedio' }), null);
});

// ---- Con datos de mercado (zip con la estructura de SEPA) ----
let server;
let base;
const TOKEN = 'comerciante-0123456789abcdef';

test.before(async () => {
  const tmp = path.join(os.tmpdir(), `pv-negocio-${process.pid}.zip`);
  fs.writeFileSync(tmp, generarZipSepa(new Date().toISOString().slice(0, 10), 0));
  await procesarZipExterior(tmp, 'minorista');
  fs.rmSync(tmp, { force: true });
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

test('API: subir Excel, comparar con el mercado y descargar el Excel con precios sugeridos', async () => {
  const H = { 'X-Dispositivo-Token': TOKEN };
  const subida = await fetch(`${base}/api/negocio/listas`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/octet-stream', 'X-Nombre-Archivo': encodeURIComponent('lista don pepe.xlsx') },
    body: await xlsx(LISTA),
  });
  const l = await subida.json();
  assert.equal(subida.status, 201);
  assert.equal(l.total_filas, 6);

  // Otro dispositivo no puede ver la lista
  assert.equal((await fetch(`${base}/api/negocio/listas/${l.id}`, { headers: { 'X-Dispositivo-Token': 'otro-dispositivo-0123456789' } })).status, 404);

  const r = await (await fetch(`${base}/api/negocio/listas/${l.id}/comparar?ciudades=comarca&estrategia=promedio&redondeo=10`, { headers: H })).json();
  const por = (cod) => r.resultados.find((x) => x.codigo === cod);
  // Código de barras: coincidencia exacta
  assert.equal(por('A003').mercado.confianza, 'exacta');
  // Por nombre + tamaño
  assert.ok(por('A001').mercado, 'aceite debería encontrarse');
  assert.match(por('A001').mercado.producto, /ACEITE GIRASOL/);
  assert.ok(por('A002').mercado, 'yerba debería encontrarse');
  assert.ok(por('A006').mercado, 'arroz debería encontrarse');
  // Algo que no está en el mercado queda sin datos (no inventa)
  assert.equal(por('A005').mercado, null);
  assert.equal(por('A005').estado, 'sin_datos');
  // Arroz a $2600 contra un mercado de ~$1700: caro, y se sugiere bajarlo
  assert.equal(por('A006').estado, 'caro');
  assert.ok(por('A006').sugerido < 2600);
  assert.ok(r.resumen.con_datos >= 5);

  const xl = await fetch(`${base}/api/negocio/listas/${l.id}/excel?ciudades=comarca`, { headers: H });
  assert.equal(xl.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await xl.arrayBuffer()));
  const ws = wb.worksheets[0];
  assert.equal(ws.getRow(1).getCell(6).value, 'Precio sugerido');
  assert.equal(ws.getRow(2).getCell(2).value, 'Aceite girasol Cocinero 900 ml'); // conserva sus columnas
  assert.ok(Number(ws.getRow(2).getCell(6).value) > 0);
});

test('API: corregir columnas y rechazar archivos inválidos', async () => {
  const H = { 'X-Dispositivo-Token': TOKEN };
  const l = await (
    await fetch(`${base}/api/negocio/listas`, { method: 'POST', headers: { ...H, 'X-Nombre-Archivo': 'b.csv' }, body: 'Producto;Valor\nAzucar Ledesma 1kg;1500\n' })
  ).json();
  const bad = await fetch(`${base}/api/negocio/listas/${l.id}/mapeo`, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ mapeo: { nombre: 0 } }) });
  assert.equal(bad.status, 400); // falta el precio
  const ok = await fetch(`${base}/api/negocio/listas/${l.id}/mapeo`, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ mapeo: { nombre: 0, precio: 1 } }) });
  assert.equal(ok.status, 200);
  const vacio = await fetch(`${base}/api/negocio/listas`, { method: 'POST', headers: H, body: '' });
  assert.equal(vacio.status, 400);
  assert.equal((await fetch(`${base}/api/negocio/listas/${l.id}`, { method: 'DELETE', headers: H })).status, 200);
});

test('reconoce «P. Venta» y descarta columnas de una exportación anterior', () => {
  const n = require('../server/negocio');
  const { columnas, filas } = n.separarEncabezado([
    ['Cod', 'Descripcion', 'Costo', 'P. Venta', 'Precio sugerido', 'Cambio %', 'Frente al mercado'],
    ['1', 'YERBA 1 KG', '3100', '4990', '4580', '-8.2', 'En línea'],
  ]);
  assert.deepEqual(columnas, ['Cod', 'Descripcion', 'Costo', 'P. Venta']);
  assert.equal(filas[0].length, 4);
  const m = n.sugerirMapeo(columnas, filas);
  assert.equal(columnas[m.precio], 'P. Venta');
  assert.equal(columnas[m.costo], 'Costo');
});
