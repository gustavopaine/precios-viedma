const test = require('node:test');
const assert = require('node:assert/strict');
const { mejorPrecio, promoAplicada, normalizarTexto, terminosDeBusqueda, escaparLike, presentacionLegible } = require('./precio');

test('mejorPrecio toma el mínimo válido e ignora null/0/NaN', () => {
  assert.equal(mejorPrecio({ precio_lista: 100, precio_promo1: 80, precio_promo2: null }), 80);
  assert.equal(mejorPrecio({ precio_lista: 100, precio_promo1: 0, precio_promo2: NaN }), 100);
  assert.equal(mejorPrecio({ precio_lista: null, precio_promo1: null, precio_promo2: null }), undefined);
});

test('promoAplicada devuelve la leyenda de la promo que gana', () => {
  const p = promoAplicada({ precio_lista: 100, precio_promo1: 90, leyenda_promo1: 'Con tarjeta', precio_promo2: 70, leyenda_promo2: '2x1' });
  assert.deepEqual(p, { precio: 70, leyenda: '2x1' });
  assert.equal(promoAplicada({ precio_lista: 100, precio_promo1: null, precio_promo2: null }), null);
});

test('normalizarTexto saca tildes y unifica mayúsculas', () => {
  assert.equal(normalizarTexto('Jabón  en polvo'), 'JABON EN POLVO');
  assert.equal(normalizarTexto('Café'), 'CAFE');
});

test('terminosDeBusqueda parte la búsqueda en palabras para buscar con AND', () => {
  assert.deepEqual(terminosDeBusqueda('aceite  Cocinero'), ['ACEITE', 'COCINERO']);
  assert.deepEqual(terminosDeBusqueda('a'), []);
});

test('escaparLike escapa % y _', () => {
  assert.equal(escaparLike('50%_x'), '50\\%\\_x');
});

test('presentacionLegible arma cantidad + unidad', () => {
  assert.equal(presentacionLegible('900.00', 'CC'), '900 ml');
  assert.equal(presentacionLegible('1.5', 'KG'), '1,5 kg');
  assert.equal(presentacionLegible('4', 'UNI'), '4 u');
  assert.equal(presentacionLegible(null, null), '');
  assert.equal(presentacionLegible('1000', 'GR'), '1 kg');
  assert.equal(presentacionLegible('2250', 'CC'), '2,25 l');
});
