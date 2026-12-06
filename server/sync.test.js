const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DB_PATH = path.join(os.tmpdir(), `pv-sync-test-${process.pid}.db`);
const { parsePrecio, elegirRecursoMasReciente, procesarZipExterior } = require('./sync');
const { generarZipSepa } = require('../test/fixture-sepa');
const { parseCsvTexto, pickColumn, bandCoincideConCadena, matchTrackedSucursal, fechaDelDataset, COLUMNS } = require('./sync');

// Fixtures fijos con los nombres de columna reales de SEPA, confirmados
// bajando un CSV real de producción (ver ROADMAP Fase 0/7). Si SEPA cambia
// el formato, estos tests fallan ACÁ en vez de silenciosamente en
// producción (pickColumn() devolviendo null fila por fila).
const PRODUCTOS_HEADER =
  'id_comercio|id_bandera|id_sucursal|id_producto|productos_ean|productos_descripcion|productos_cantidad_presentacion|productos_unidad_medida_presentacion|productos_marca|productos_precio_lista|productos_precio_referencia|productos_cantidad_referencia|productos_unidad_medida_referencia|productos_precio_unitario_promo1|productos_leyenda_promo1|productos_precio_unitario_promo2|productos_leyenda_promo2';

const PRODUCTOS_FIXTURE = [
  PRODUCTOS_HEADER,
  '10|1|1|7791720048313|1|MIX CROCANTE CARREFOUR CLASSIC X 40 GRS|1|UNI|CARREFOUR CLASSIC|1950.00|48750.00|40|GRM||||',
  '10|1|1|7798316700815|1|ACEITE GIRASOL LEGITIMO|900|CC|COCINERO|2500.00|2777.78|900|CC|2100.00|Precio promo|||',
].join('\n');

const SUCURSALES_FIXTURE = [
  'id_sucursal|sucursales_calle|sucursales_numero|sucursales_localidad|sucursales_provincia',
  '1|Tierra del Fuego|514|VIEDMA|AR-R',
].join('\n');

test('parseCsvTexto parsea productos.csv real (pipe-delimited) con las columnas esperadas', () => {
  const filas = parseCsvTexto(PRODUCTOS_FIXTURE);
  assert.equal(filas.length, 2);
  assert.equal(filas[0].id_producto, '7791720048313');
  assert.equal(filas[0].productos_descripcion, 'MIX CROCANTE CARREFOUR CLASSIC X 40 GRS');
  assert.equal(filas[1].productos_precio_unitario_promo1, '2100.00');
});

test('parseCsvTexto saca el BOM UTF-8 si está presente', () => {
  const filas = parseCsvTexto('﻿' + PRODUCTOS_FIXTURE);
  assert.equal(filas.length, 2);
  assert.equal(filas[0].id_producto, '7791720048313');
});

test('parseCsvTexto no rompe con una línea final casi vacía (relax_column_count)', () => {
  const filas = parseCsvTexto(PRODUCTOS_FIXTURE + '\n \n');
  assert.equal(filas.length, 2);
});

// Caso real encontrado en producción (comercio_id 68, TADICOR S.A.): el CSV
// termina con una línea suelta "Última actualización: ..." en vez de un CSV
// limpio - sin filtrarla, quedaba como una fila de datos corrupta.
test('parseCsvTexto descarta la línea de pie "Última actualización" sin generar una fila corrupta', () => {
  const conFooter = PRODUCTOS_FIXTURE + '\n\nÚltima actualización: 2026-09-09T19:30:33-03:00\n';
  const filas = parseCsvTexto(conFooter);
  assert.equal(filas.length, 2); // no debe aparecer una tercera fila corrupta
});

test('parseCsvTexto de un archivo vacío devuelve array vacío sin tirar error', () => {
  assert.deepEqual(parseCsvTexto(''), []);
  assert.deepEqual(parseCsvTexto('   \n  '), []);
});

test('pickColumn devuelve null si ningún alias matchea (detecta drift de columnas de SEPA)', () => {
  const fila = { columna_que_no_existe: 'x' };
  assert.equal(pickColumn(fila, COLUMNS.producto.productoId), null);
});

test('pickColumn encuentra la columna real de id_producto', () => {
  const filas = parseCsvTexto(PRODUCTOS_FIXTURE);
  assert.equal(pickColumn(filas[0], COLUMNS.producto.productoId), '7791720048313');
});

test('bandCoincideConCadena compara sin importar mayúsculas/minúsculas', () => {
  assert.equal(bandCoincideConCadena('la anonima', 'LA ANONIMA'), true);
  assert.equal(bandCoincideConCadena('DIARCO SA', 'DIARCO'), true);
  assert.equal(bandCoincideConCadena('MAKRO', 'DIARCO'), false);
});

test('matchTrackedSucursal matchea por provincia (código ISO, no nombre) y dirección', () => {
  const filas = parseCsvTexto(SUCURSALES_FIXTURE);
  const sucursalesTrackeadas = [{ cadena: 'Changomás', bandera: 'CHANGOMAS', tipo: 'minorista', direccion: 'Tierra del Fuego 514' }];
  const match = matchTrackedSucursal(filas[0], sucursalesTrackeadas);
  assert.ok(match, 'esperaba matchear la sucursal de Viedma');
  assert.equal(match.cadena, 'Changomás');
});

test('matchTrackedSucursal no matchea una sucursal de otra provincia', () => {
  const filaCordoba = parseCsvTexto(
    ['id_sucursal|sucursales_calle|sucursales_numero|sucursales_localidad|sucursales_provincia', '2|Tierra del Fuego|514|CORDOBA|AR-X'].join('\n')
  )[0];
  const sucursalesTrackeadas = [{ cadena: 'Changomás', bandera: 'CHANGOMAS', tipo: 'minorista', direccion: 'Tierra del Fuego 514' }];
  assert.equal(matchTrackedSucursal(filaCordoba, sucursalesTrackeadas), null);
});

test('fechaDelDataset saca la fecha del nombre de la carpeta raíz del zip', () => {
  const outerFalso = { getEntries: () => [{ entryName: '2026-09-10/sepa_1_comercio-sepa-66.zip' }] };
  assert.equal(fechaDelDataset(outerFalso), '2026-09-10');
});

test('fechaDelDataset cae al día de hoy si no encuentra el patrón de fecha', () => {
  const outerFalso = { getEntries: () => [{ entryName: 'sin-fecha/algo.zip' }] };
  const hoy = new Date().toISOString().slice(0, 10);
  assert.equal(fechaDelDataset(outerFalso), hoy);
});

// ---- Nuevos tests ----

test('matchTrackedSucursal NO matchea una sucursal de otra ciudad de Río Negro con la misma calle', () => {
  const fila = parseCsvTexto(
    ['id_sucursal|sucursales_calle|sucursales_numero|sucursales_localidad|sucursales_provincia', '9|Rivadavia|1200|SAN CARLOS DE BARILOCHE|AR-R'].join('\n')
  )[0];
  const trackeadas = [{ cadena: 'La Anónima', bandera: 'LA ANONIMA', tipo: 'minorista', direccion: 'Rivadavia 450' }];
  assert.equal(matchTrackedSucursal(fila, trackeadas), null);
});

test('matchTrackedSucursal usa la provincia como respaldo solo si la localidad viene vacía', () => {
  const fila = parseCsvTexto(['id_sucursal|sucursales_calle|sucursales_numero|sucursales_localidad|sucursales_provincia', '9|Rivadavia|450||AR-R'].join('\n'))[0];
  const trackeadas = [{ cadena: 'La Anónima', bandera: 'LA ANONIMA', tipo: 'minorista', direccion: 'Rivadavia 450' }];
  assert.equal(matchTrackedSucursal(fila, trackeadas).direccion, 'Rivadavia 450');
});

test('matchTrackedSucursal ignora tildes y mayúsculas en la localidad', () => {
  const fila = parseCsvTexto(['id_sucursal|sucursales_calle|sucursales_numero|sucursales_localidad|sucursales_provincia', '1|tierra del fuego|514|Viedma|AR-R'].join('\n'))[0];
  const trackeadas = [{ cadena: 'Changomás', bandera: 'CHANGOMAS', tipo: 'minorista', direccion: 'Tierra del Fuego 514' }];
  assert.ok(matchTrackedSucursal(fila, trackeadas));
});

test('bandCoincideConCadena ignora tildes ("La Anónima" vs "LA ANONIMA")', () => {
  assert.equal(bandCoincideConCadena('La Anónima', 'LA ANONIMA'), true);
  assert.equal(bandCoincideConCadena('Changomás', 'CHANGOMAS'), true);
});

test('parsePrecio entiende punto y coma decimal, y descarta vacíos o ceros', () => {
  assert.equal(parsePrecio('1950.00'), 1950);
  assert.equal(parsePrecio('1.950,50'), 1950.5);
  assert.equal(parsePrecio('99,9'), 99.9);
  assert.equal(parsePrecio(''), null);
  assert.equal(parsePrecio('0.00'), null);
  assert.equal(parsePrecio(null), null);
});

test('elegirRecursoMasReciente ordena por last_modified, no por created', () => {
  const url = elegirRecursoMasReciente([
    { format: 'ZIP', url: 'sabado.zip', created: '2025-01-10', last_modified: '2026-11-21T10:00:00' },
    { format: 'ZIP', url: 'jueves.zip', created: '2025-01-01', last_modified: '2026-11-26T10:00:00' },
    { format: 'CSV', url: 'otra.csv', created: '2026-12-01', last_modified: '2026-12-01' },
  ]);
  assert.equal(url, 'jueves.zip');
});

test('procesarZipExterior procesa un zip con la estructura real de SEPA en streaming', async () => {
  const tmp = path.join(os.tmpdir(), `pv-fixture-${process.pid}.zip`);
  fs.writeFileSync(tmp, generarZipSepa('2026-11-28', 0));
  const r = await procesarZipExterior(tmp, 'minorista');
  fs.rmSync(tmp, { force: true });

  assert.equal(r.fecha, '2026-11-28');
  assert.equal(r.errores, 0);
  // Las 12 sucursales minoristas de las 4 ciudades tienen filas;
  // Bariloche, Roca, San Antonio de Areco y CABA no.
  const sucs = Object.keys(r.filasPorSucursal);
  assert.equal(sucs.length, 12);
  for (const n of Object.values(r.filasPorSucursal)) assert.ok(n > 10);

  const db = require('./db');
  const fila = db.prepare("SELECT * FROM precios WHERE producto_id = '7798316700815' AND direccion = 'Tierra del Fuego 514'").get();
  assert.equal(fila.unidad_presentacion, 'CC');
  assert.ok(fila.precio_referencia > 0);
  assert.equal(fila.busqueda, 'ACEITE GIRASOL COCINERO');
  // Ni la fila sin id ni el pie "Última actualización" se guardan
  assert.equal(db.prepare("SELECT COUNT(*) n FROM precios WHERE producto_id IS NULL OR producto_nombre LIKE 'PRODUCTO SIN ID'").get().n, 0);
  // Nada de otras ciudades
  const config = require('./config');
  const validas = config.sucursales.map((s) => `'${s.direccion}'`).join(',');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM precios WHERE direccion NOT IN (${validas})`).get().n, 0);
  // La Anónima de Belgrano 651 es la de San Antonio Oeste, no la de San Antonio de Areco (mismos precios = misma sucursal 305)
  assert.ok(db.prepare("SELECT COUNT(*) n FROM precios WHERE cadena = 'La Anónima' AND direccion = 'Belgrano 651'").get().n > 0);
  // sync_log registrado
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sync_log WHERE fecha = '2026-11-28' AND filas > 0").get().n, 12);
});

test('re-procesar el mismo zip no duplica filas', async () => {
  const db = require('./db');
  const antes = db.prepare('SELECT COUNT(*) n FROM precios').get().n;
  const tmp = path.join(os.tmpdir(), `pv-fixture2-${process.pid}.zip`);
  fs.writeFileSync(tmp, generarZipSepa('2026-11-28', 0));
  await procesarZipExterior(tmp, 'minorista');
  fs.rmSync(tmp, { force: true });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM precios').get().n, antes);
});

test.after(() => {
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

test('matchTrackedSucursal distingue ciudades con la misma calle y "San Antonio" de otras provincias', () => {
  const config = require('./config');
  const laAnonima = config.sucursales.filter((s) => s.cadena === 'La Anónima');
  const fila = (calle, numero, localidad, prov) =>
    parseCsvTexto(['id_sucursal|sucursales_calle|sucursales_numero|sucursales_localidad|sucursales_provincia', `9|${calle}|${numero}|${localidad}|${prov}`].join('\n'))[0];
  assert.equal(matchTrackedSucursal(fila('BELGRANO', '651', 'SAN ANTONIO OESTE', 'AR-R'), laAnonima).ciudad, 'sao');
  assert.equal(matchTrackedSucursal(fila('BELGRANO', '651', 'SAN ANTONIO DE ARECO', 'AR-B'), laAnonima), null);
  assert.equal(matchTrackedSucursal(fila('PUNTA VILLARINO', '845', 'LAS GRUTAS', 'AR-R'), laAnonima).ciudad, 'las-grutas');
  assert.equal(matchTrackedSucursal(fila('SAN LORENZO', '59', 'CARMEN DE PATAGONES', 'AR-B'), laAnonima).ciudad, 'patagones');
  const coop = config.sucursales.filter((s) => s.cadena === 'Cooperativa Obrera');
  assert.equal(matchTrackedSucursal(fila('Av. Belgrano 1644', '1644', 'SAN ANTONIO OESTE', 'AR-R'), coop).direccion, 'Av. Belgrano 1644');
  const unicoop = config.sucursales.filter((s) => s.cadena === 'Unicoop');
  assert.equal(matchTrackedSucursal(fila('Espana', '143', 'CARMEN DE PATAGONES', 'AR-B'), unicoop).direccion, 'España 143');
  assert.equal(matchTrackedSucursal(fila('Peron', '326', 'CARMEN DE PATAGONES', 'AR-B'), unicoop).direccion, 'Perón 326');
});

test('resolverCiudades entiende zonas, ciudades y "todas"', () => {
  const { resolverCiudades } = require('./config');
  assert.deepEqual(resolverCiudades('comarca').sort(), ['patagones', 'viedma']);
  assert.deepEqual(resolverCiudades('sao,las-grutas').sort(), ['las-grutas', 'sao']);
  assert.equal(resolverCiudades('todas'), null);
  assert.equal(resolverCiudades(''), null);
  assert.equal(resolverCiudades('comarca,golfo'), null); // las 4 = sin filtro
  assert.equal(resolverCiudades('inventada'), null);
});
