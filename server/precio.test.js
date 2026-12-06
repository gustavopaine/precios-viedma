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

const { unidadesMinimasPromo, precioParaCantidad } = require('./precio');

test('unidadesMinimasPromo entiende las leyendas típicas de SEPA', () => {
  assert.equal(unidadesMinimasPromo('Llevando 2, el 2do al 50%'), 2);
  assert.equal(unidadesMinimasPromo('LLEVANDO 3 UN 20% OFF'), 3);
  assert.equal(unidadesMinimasPromo('2x1'), 2);
  assert.equal(unidadesMinimasPromo('3 X 2'), 3);
  assert.equal(unidadesMinimasPromo('2DA UNIDAD AL 70%'), 2);
  assert.equal(unidadesMinimasPromo('Segunda unidad 50%'), 2);
  assert.equal(unidadesMinimasPromo('Precio promo con tarjeta'), 1);
  assert.equal(unidadesMinimasPromo(null), 1);
});

test('precioParaCantidad: la promo "llevando 2" no cuenta si llevás 1', () => {
  const f = { precio_lista: 1000, precio_promo1: 750, leyenda_promo1: 'Llevando 2, el 2do al 50%' };
  assert.equal(precioParaCantidad(f, 1), 1000);
  assert.equal(precioParaCantidad(f, 2), 750);
  const tarjeta = { precio_lista: 1000, precio_promo1: 880, leyenda_promo1: 'Con tarjeta' };
  assert.equal(precioParaCantidad(tarjeta, 1), 880);
});
