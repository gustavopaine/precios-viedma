const test = require('node:test');
const assert = require('node:assert/strict');
const { clasificarRubro } = require('./rubro');

test('clasifica un producto de almacén sin keywords como Almacén (default)', () => {
  assert.equal(clasificarRubro('ACEITE GIRASOL COCINERO', 'COCINERO'), 'Almacén');
});

test('clasifica fideos como Almacén', () => {
  assert.equal(clasificarRubro('FIDEOS TALLARIN', 'MATARAZZO'), 'Almacén');
});

test('clasifica lavandina como Limpieza', () => {
  assert.equal(clasificarRubro('LAVANDINA CONCENTRADA', 'AYUDIN'), 'Limpieza');
});

test('clasifica shampoo como Higiene y Perfumería', () => {
  assert.equal(clasificarRubro('SHAMPOO ANTICASPA', 'SEDAL'), 'Higiene y Perfumería');
});

test('clasifica heladera como Electrodomésticos', () => {
  assert.equal(clasificarRubro('HELADERA NO FROST 300L', 'WHIRLPOOL'), 'Electrodomésticos');
});

test('clasifica cemento como Construcción', () => {
  assert.equal(clasificarRubro('CEMENTO PORTLAND X 50KG', 'LOMA NEGRA'), 'Construcción');
});

test('no distingue mayúsculas/minúsculas ni tildes', () => {
  assert.equal(clasificarRubro('shampoo anticaspa', 'sedal'), 'Higiene y Perfumería');
  assert.equal(clasificarRubro('caño pvc 110mm', 'awaduc'), 'Construcción');
});

test('funciona sin marca (marca null/undefined)', () => {
  assert.equal(clasificarRubro('CEMENTO PORTLAND X 50KG', null), 'Construcción');
  assert.equal(clasificarRubro('ACEITE GIRASOL', undefined), 'Almacén');
});

// Bug real encontrado validando contra la DB de producción: "PANAL" sin
// tilde son galletitas (forma de panal de abeja), no tiene nada que ver con
// "PAÑAL" (pañal de bebé) - normalizar() sacaba la tilde de los dos y los
// hacía indistinguibles.
test('no confunde galletitas "panal" (sin tilde) con pañales', () => {
  assert.equal(clasificarRubro('GALL PANAL VAINILLA', 'OKEBON'), 'Almacén');
  assert.equal(clasificarRubro('PAÑAL DISADUL C/GEL G', 'DISADUL'), 'Higiene y Perfumería');
});

// Bug real encontrado validando contra la DB de producción: "cemento" se
// usa como nombre de color (gris cemento) en textil/menaje, no solo como
// material de construcción - "CEMENTO" solo no alcanza como señal.
test('no confunde "cemento" como nombre de color con el material', () => {
  assert.equal(clasificarRubro('TOALLA ROSTRO CEMENTO', 'SIN MARCA'), 'Almacén');
  assert.equal(clasificarRubro('AUTORRIEGO 3 CEMENTO', 'SIN MARCA'), 'Almacén');
});
