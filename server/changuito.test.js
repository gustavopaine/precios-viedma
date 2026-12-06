const test = require('node:test');
const assert = require('node:assert/strict');
const { calcularChanguito } = require('./changuito');

// Fixture fijo: 3 productos, 3 sucursales, precios elegidos a mano para que
// dividir la compra sea más barato que cualquier sucursal sola (P1 más
// barato en B, P2 y P3 más baratos en C).
const filas3x3 = [
  { producto_id: 'P1', cadena: 'A', direccion: 'Suc A', precio_lista: 100, precio_promo1: null, precio_promo2: null },
  { producto_id: 'P2', cadena: 'A', direccion: 'Suc A', precio_lista: 200, precio_promo1: null, precio_promo2: null },
  { producto_id: 'P3', cadena: 'A', direccion: 'Suc A', precio_lista: 300, precio_promo1: null, precio_promo2: null },
  { producto_id: 'P1', cadena: 'B', direccion: 'Suc B', precio_lista: 90, precio_promo1: null, precio_promo2: null },
  { producto_id: 'P2', cadena: 'B', direccion: 'Suc B', precio_lista: 250, precio_promo1: null, precio_promo2: null },
  { producto_id: 'P3', cadena: 'B', direccion: 'Suc B', precio_lista: 280, precio_promo1: null, precio_promo2: null },
  { producto_id: 'P1', cadena: 'C', direccion: 'Suc C', precio_lista: 120, precio_promo1: null, precio_promo2: null },
  { producto_id: 'P2', cadena: 'C', direccion: 'Suc C', precio_lista: 180, precio_promo1: null, precio_promo2: null },
  { producto_id: 'P3', cadena: 'C', direccion: 'Suc C', precio_lista: 260, precio_promo1: null, precio_promo2: null },
];

test('single-store: ordena las sucursales por más productos disponibles y luego por total más barato', () => {
  const r = calcularChanguito(filas3x3, ['P1', 'P2', 'P3']);
  assert.equal(r.totales[0].direccion, 'Suc C');
  assert.equal(r.totales[0].total, 560); // 120+180+260
  assert.equal(r.totales[0].disponibles, 3);
});

test('dividido: suma el precio más barato de cada producto entre todas las sucursales', () => {
  const r = calcularChanguito(filas3x3, ['P1', 'P2', 'P3']);
  assert.equal(r.dividido.total, 530); // P1@B=90 + P2@C=180 + P3@C=260
  assert.equal(r.dividido.disponibles, 3);
  const p1 = r.dividido.detalle.find((d) => d.producto_id === 'P1');
  assert.equal(p1.direccion, 'Suc B');
  assert.equal(p1.precio, 90);
});

test('ahorro: compara el mejor total de una sola sucursal contra el dividido', () => {
  const r = calcularChanguito(filas3x3, ['P1', 'P2', 'P3']);
  assert.equal(r.ahorro.monto, 30); // 560 - 530
  assert.equal(Math.round(r.ahorro.porcentaje * 100) / 100, 5.36); // 30/560*100
});

test('usa el mejor precio (promo si es más barato que el de lista) para el dividido', () => {
  const filas = [
    { producto_id: 'P1', cadena: 'A', direccion: 'Suc A', precio_lista: 100, precio_promo1: 60, precio_promo2: null },
    { producto_id: 'P1', cadena: 'B', direccion: 'Suc B', precio_lista: 90, precio_promo1: null, precio_promo2: null },
  ];
  const r = calcularChanguito(filas, ['P1']);
  assert.equal(r.dividido.total, 60);
  assert.equal(r.dividido.detalle[0].direccion, 'Suc A');
});

test('productos sin ninguna fila quedan en faltantes y no rompen el cálculo', () => {
  const r = calcularChanguito(filas3x3, ['P1', 'P2', 'P3', 'NO_EXISTE']);
  assert.deepEqual(r.dividido.faltantes, ['NO_EXISTE']);
  assert.equal(r.dividido.disponibles, 3);
  assert.equal(r.dividido.de, 4);
  for (const t of r.totales) assert.deepEqual(t.faltantes, ['NO_EXISTE']);
});

// Bug real encontrado probando con datos reales de producción: si ninguna
// sucursal individual cubre TODOS los productos que sí cubre "dividido"
// (combinando sucursales), comparar sus totales daba un "ahorro" negativo
// sin sentido - son conjuntos de productos distintos, no una comparación
// válida ("dividido" cubre más cosas, por eso cuesta más en total).
test('ahorro es null si ninguna sucursal individual cubre tantos productos como el dividido', () => {
  const filas = [
    { producto_id: 'P1', cadena: 'A', direccion: 'Suc A', precio_lista: 10, precio_promo1: null, precio_promo2: null },
    { producto_id: 'P2', cadena: 'B', direccion: 'Suc B', precio_lista: 10, precio_promo1: null, precio_promo2: null },
  ];
  const r = calcularChanguito(filas, ['P1', 'P2']);
  assert.equal(r.dividido.disponibles, 2);
  assert.equal(r.totales.every((t) => t.disponibles < 2), true);
  assert.equal(r.ahorro, null);
});

test('lista vacía de filas da totales vacíos sin tirar error', () => {
  const r = calcularChanguito([], ['P1', 'P2']);
  assert.deepEqual(r.totales, []);
  assert.equal(r.dividido.total, 0);
  assert.deepEqual(r.dividido.faltantes, ['P1', 'P2']);
});

test('cantidades: multiplica el precio por la cantidad en totales y dividido', () => {
  const r = calcularChanguito(filas3x3, ['P1', 'P2'], { P1: 3, P2: 1 });
  const sucC = r.totales.find((t) => t.direccion === 'Suc C');
  assert.equal(sucC.total, 120 * 3 + 180);
  assert.equal(r.dividido.total, 90 * 3 + 180); // P1@B x3 + P2@C
  assert.equal(r.dividido.paradas, 2);
});

test('cantidades inválidas o ausentes cuentan como 1', () => {
  const r = calcularChanguito(filas3x3, ['P1'], { P1: 'abc' });
  assert.equal(r.dividido.total, 90);
  const r2 = calcularChanguito(filas3x3, ['P1'], { P1: -2 });
  assert.equal(r2.dividido.total, 90);
});

test('enDos: mejor combinación de 2 sucursales cuando repartir en más no es práctico', () => {
  const f = (cadena, id, precio) => ({ cadena, direccion: cadena, producto_id: id, precio_lista: precio });
  const filas = [
    f('A', 'P1', 100), f('A', 'P2', 200), f('A', 'P3', 300),
    f('B', 'P1', 80), f('B', 'P2', 210), f('B', 'P3', 310),
    f('C', 'P1', 120), f('C', 'P2', 150), f('C', 'P3', 320),
    f('D', 'P1', 130), f('D', 'P2', 230), f('D', 'P3', 250),
  ];
  const r = calcularChanguito(filas, ['P1', 'P2', 'P3']);
  assert.equal(r.dividido.paradas, 3); // B, C, D
  assert.equal(r.enDos.sucursales.length, 2);
  assert.equal(r.enDos.disponibles, 3);
  // la mejor de 2 es mejor que la mejor de 1 (A: 600)
  assert.ok(r.enDos.total < 600);
  assert.ok(r.enDos.ahorro > 0);
});

test('promo "llevando 2" aplica en el changuito solo con cantidad 2', () => {
  const filas = [{ cadena: 'A', direccion: 'A', producto_id: 'P1', precio_lista: 1000, precio_promo1: 750, leyenda_promo1: 'Llevando 2 el 2do al 50%' }];
  assert.equal(calcularChanguito(filas, ['P1'], { P1: 1 }).dividido.total, 1000);
  assert.equal(calcularChanguito(filas, ['P1'], { P1: 2 }).dividido.total, 1500);
});
