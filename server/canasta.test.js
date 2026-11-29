const test = require('node:test');
const assert = require('node:assert/strict');
const { calcularCostoCanasta } = require('./canasta');

const filas = [
  // 2026-09-08
  { fecha: '2026-09-08', producto_id: 'P1', cadena: 'A', precio_lista: 100, precio_promo1: null, precio_promo2: null },
  { fecha: '2026-09-08', producto_id: 'P2', cadena: 'A', precio_lista: 50, precio_promo1: null, precio_promo2: null },
  { fecha: '2026-09-08', producto_id: 'P1', cadena: 'B', precio_lista: 90, precio_promo1: null, precio_promo2: null },
  // 2026-09-09: sube P1 en A, y P2 no aparece en B ese día
  { fecha: '2026-09-09', producto_id: 'P1', cadena: 'A', precio_lista: 120, precio_promo1: null, precio_promo2: null },
  { fecha: '2026-09-09', producto_id: 'P2', cadena: 'A', precio_lista: 55, precio_promo1: null, precio_promo2: null },
  { fecha: '2026-09-09', producto_id: 'P1', cadena: 'B', precio_lista: 95, precio_promo1: null, precio_promo2: null },
];

test('agrupa por fecha y cadena, sumando el mejor precio de cada producto de la canasta', () => {
  const r = calcularCostoCanasta(filas, ['P1', 'P2']);
  const dia1CadenaA = r.find((x) => x.fecha === '2026-09-08' && x.cadena === 'A');
  assert.equal(dia1CadenaA.total, 150); // 100 + 50
  assert.equal(dia1CadenaA.disponibles, 2);
});

test('si un producto no aparece ese día en esa cadena, no lo suma y baja "disponibles"', () => {
  const r = calcularCostoCanasta(filas, ['P1', 'P2']);
  const dia1CadenaB = r.find((x) => x.fecha === '2026-09-08' && x.cadena === 'B');
  assert.equal(dia1CadenaB.total, 90); // solo P1
  assert.equal(dia1CadenaB.disponibles, 1);
  assert.equal(dia1CadenaB.de, 2);
});

test('devuelve una serie por cadena a lo largo de las fechas, ordenada', () => {
  const r = calcularCostoCanasta(filas, ['P1', 'P2']);
  const fechasCadenaA = r.filter((x) => x.cadena === 'A').map((x) => x.fecha);
  assert.deepEqual(fechasCadenaA, ['2026-09-08', '2026-09-09']);
});

test('usa el mejor precio (promo si es menor) al sumar', () => {
  const filasConPromo = [
    { fecha: '2026-09-08', producto_id: 'P1', cadena: 'A', precio_lista: 100, precio_promo1: 70, precio_promo2: null },
  ];
  const r = calcularCostoCanasta(filasConPromo, ['P1']);
  assert.equal(r[0].total, 70);
});

test('sin filas, devuelve una serie vacía sin tirar error', () => {
  assert.deepEqual(calcularCostoCanasta([], ['P1', 'P2']), []);
});

const { calcularCanastaComparable, variacionPorCadena } = require('./canasta');

test('canasta comparable: usa solo productos presentes en todas las cadenas ese día', () => {
  const r = calcularCanastaComparable(filas, ['P1', 'P2']);
  // 2026-09-08: A tiene P1,P2; B solo P1 -> comparable solo P1
  const a = r.find((x) => x.fecha === '2026-09-08' && x.cadena === 'A');
  const b = r.find((x) => x.fecha === '2026-09-08' && x.cadena === 'B');
  assert.equal(a.total, 100);
  assert.equal(b.total, 90);
  assert.equal(a.comunes, 1);
});

test('variacionPorCadena compara primer y último total con igual cobertura', () => {
  const serie = calcularCostoCanasta(filas, ['P1', 'P2']);
  const v = variacionPorCadena(serie);
  const a = v.find((x) => x.cadena === 'A');
  assert.equal(Math.round(a.variacion_pct * 10) / 10, 16.7); // 150 -> 175
});
