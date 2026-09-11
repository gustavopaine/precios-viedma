const test = require('node:test');
const assert = require('node:assert/strict');
const { resumenMetricas } = require('./metricas');

const filas = [
  { fecha: '2026-09-10', tipo: 'busqueda', detalle: 'aceite', veces: 5 },
  { fecha: '2026-09-10', tipo: 'busqueda', detalle: 'fideos', veces: 2 },
  { fecha: '2026-09-10', tipo: 'changuito', detalle: '', veces: 3 },
  { fecha: '2026-09-11', tipo: 'busqueda', detalle: 'aceite', veces: 4 },
  { fecha: '2026-09-11', tipo: 'canasta_vista', detalle: '', veces: 1 },
];

test('cuenta búsquedas totales por día, sumando todos los términos de ese día', () => {
  const r = resumenMetricas(filas);
  const dia1 = r.porDia.find((d) => d.fecha === '2026-09-10');
  assert.equal(dia1.busqueda, 7); // 5 + 2
  assert.equal(dia1.changuito, 3);
  assert.equal(dia1.canasta_vista, 0);
});

test('arma el ranking de términos más buscados sumando entre días', () => {
  const r = resumenMetricas(filas);
  assert.deepEqual(r.terminosTop[0], { termino: 'aceite', veces: 9 }); // 5 + 4
  assert.deepEqual(r.terminosTop[1], { termino: 'fideos', veces: 2 });
});

test('sin filas, devuelve estructura vacía sin tirar error', () => {
  const r = resumenMetricas([]);
  assert.deepEqual(r.porDia, []);
  assert.deepEqual(r.terminosTop, []);
});
