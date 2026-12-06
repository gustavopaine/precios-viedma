const test = require('node:test');
const assert = require('node:assert/strict');
const { armarPedido, unidadesDelNombre, cantidadEnUnidad, coincide, CANASTA_PEDIDO } = require('./pedido');

const cat = (id) => CANASTA_PEDIDO.find((c) => c.id === id);
const fila = (o) => ({ cadena: 'A', direccion: 'X', precio_promo1: null, precio_promo2: null, producto_marca: '', ...o });

test('elige la opción más barata POR KILO, no la de menor precio', () => {
  const filas = [
    fila({ producto_id: 'a1', producto_nombre: 'ARROZ LARGO FINO', presentacion: '500', unidad_presentacion: 'GR', precio_lista: 1000 }), // 2000/kg
    fila({ producto_id: 'a2', producto_nombre: 'ARROZ DOBLE CAROLINA', presentacion: '1000', unidad_presentacion: 'GR', precio_lista: 1800 }), // 1800/kg
    fila({ producto_id: 'a3', producto_nombre: 'ARROZ GRANEL', presentacion: '25', unidad_presentacion: 'KG', precio_lista: 20000 }), // fuera de rango
    fila({ producto_id: 'a4', producto_nombre: 'GALLETAS DE ARROZ', presentacion: '100', unidad_presentacion: 'GR', precio_lista: 300 }), // excluido
  ];
  const r = armarPedido(filas, [cat('arroz')]);
  assert.equal(r.items[0].mejor.producto_id, 'a2');
  assert.equal(r.items[0].opciones_evaluadas, 2);
  assert.equal(Math.round(r.items[0].mejor.unitario), 1800);
});

test('cuenta las ofertas: una promo puede ganarle a otra marca más barata de lista', () => {
  const filas = [
    fila({ producto_id: 'y1', producto_nombre: 'YERBA MATE', presentacion: '1000', unidad_presentacion: 'GR', precio_lista: 4000 }),
    fila({ producto_id: 'y2', producto_nombre: 'YERBA MATE SUAVE', presentacion: '1000', unidad_presentacion: 'GR', precio_lista: 4500, precio_promo1: 3600, leyenda_promo1: 'Oferta semanal' }),
    fila({ producto_id: 'y3', producto_nombre: 'YERBA COMPUESTA', presentacion: '1000', unidad_presentacion: 'GR', precio_lista: 2000 }),
  ];
  const r = armarPedido(filas, [cat('yerba')]);
  assert.equal(r.items[0].mejor.producto_id, 'y2');
  assert.equal(r.items[0].mejor.en_oferta, true);
  assert.equal(r.items[0].mejor.leyenda, 'Oferta semanal');
});

test('una promo "2do al 50%" no se usa si el pedido lleva 1 sola unidad', () => {
  const filas = [
    fila({ producto_id: 'y1', producto_nombre: 'YERBA MATE', presentacion: '1000', unidad_presentacion: 'GR', precio_lista: 4000 }),
    fila({ producto_id: 'y2', producto_nombre: 'YERBA MATE SUAVE', presentacion: '1000', unidad_presentacion: 'GR', precio_lista: 4500, precio_promo1: 3375, leyenda_promo1: 'Llevando 2, el 2do al 50%' }),
  ];
  const r = armarPedido(filas, [cat('yerba')]); // yerba: cantidad 1
  assert.equal(r.items[0].mejor.producto_id, 'y1');
  assert.equal(r.items[0].mejor.en_oferta, false);
});

test('el mismo producto en varias sucursales: queda el precio más bajo y su sucursal', () => {
  const filas = [
    fila({ producto_id: 'l1', producto_nombre: 'LECHE ENTERA', presentacion: '1000', unidad_presentacion: 'CC', precio_lista: 1500, cadena: 'A' }),
    fila({ producto_id: 'l1', producto_nombre: 'LECHE ENTERA', presentacion: '1000', unidad_presentacion: 'CC', precio_lista: 1400, cadena: 'B' }),
  ];
  const r = armarPedido(filas, [cat('leche')]);
  assert.equal(r.items[0].mejor.cadena, 'B');
  assert.equal(r.total, 1400 * cat('leche').cantidad);
});

test('productos por unidad sacan la cantidad del nombre (huevos x 12, papel 4 rollos)', () => {
  assert.equal(unidadesDelNombre('HUEVOS BLANCOS X 12'), 12);
  assert.equal(unidadesDelNombre('PAPEL HIGIENICO 4 ROLLOS 30 M'), 4);
  assert.equal(unidadesDelNombre('JABON TOCADOR PACK 3'), 3);
  const r = armarPedido(
    [
      fila({ producto_id: 'h6', producto_nombre: 'HUEVOS X 6', presentacion: '1', unidad_presentacion: 'UNI', precio_lista: 1500 }), // 250/u
      fila({ producto_id: 'h12', producto_nombre: 'HUEVOS X 12', presentacion: '1', unidad_presentacion: 'UNI', precio_lista: 2640 }), // 220/u
    ],
    [cat('huevos')]
  );
  assert.equal(r.items[0].mejor.producto_id, 'h12');
});

test('cantidadEnUnidad convierte g->kg y cc->l', () => {
  assert.equal(cantidadEnUnidad({ presentacion: '900.00', unidad_presentacion: 'CC' }, 'l'), 0.9);
  assert.equal(cantidadEnUnidad({ presentacion: '1.5', unidad_presentacion: 'KG' }, 'kg'), 1.5);
  assert.equal(cantidadEnUnidad({ presentacion: '500', unidad_presentacion: 'GR' }, 'l'), null);
});

test('exclusiones: leche en polvo o chocolatada no cuentan como leche entera', () => {
  assert.equal(coincide({ producto_nombre: 'LECHE ENTERA EN POLVO' }, cat('leche')), false);
  assert.equal(coincide({ producto_nombre: 'LECHE CHOCOLATADA ENTERA' }, cat('leche')), false);
  assert.equal(coincide({ producto_nombre: 'LECHE ENTERA SACHET' }, cat('leche')), true);
});

test('si no hay opciones para un producto, queda sin elegir y no suma al total', () => {
  const r = armarPedido([], [cat('sal')]);
  assert.equal(r.items[0].mejor, null);
  assert.equal(r.total, 0);
  assert.equal(r.encontrados, 0);
});
