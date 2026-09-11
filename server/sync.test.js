const test = require('node:test');
const assert = require('node:assert/strict');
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
