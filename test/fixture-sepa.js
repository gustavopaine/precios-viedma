// Genera un zip con la MISMA estructura que publica SEPA (zip de zips, un
// zip por comercio con comercio.csv / sucursales.csv / productos.csv
// separados por "|"), con datos inventados. Lo usan los tests del sync y
// el script `npm run demo` para probar la app sin bajar nada de la red.
const AdmZip = require('adm-zip');

const H_PROD =
  'id_comercio|id_bandera|id_sucursal|id_producto|productos_ean|productos_descripcion|productos_cantidad_presentacion|productos_unidad_medida_presentacion|productos_marca|productos_precio_lista|productos_precio_referencia|productos_cantidad_referencia|productos_unidad_medida_referencia|productos_precio_unitario_promo1|productos_leyenda_promo1|productos_precio_unitario_promo2|productos_leyenda_promo2';
const H_SUC = 'id_comercio|id_bandera|id_sucursal|sucursales_nombre|sucursales_tipo|sucursales_calle|sucursales_numero|sucursales_latitud|sucursales_longitud|sucursales_observaciones|sucursales_barrio|sucursales_codigo_postal|sucursales_localidad|sucursales_provincia';

const PRODUCTOS = [
  // id, descripcion, cant, unidad, marca, precio base, rubro-hint
  ['7798316700815', 'ACEITE GIRASOL', '900', 'CC', 'COCINERO', 2500],
  ['7791120021558', 'ARROZ LARGO FINO 00000', '1000', 'GR', 'GALLO', 1650],
  ['7790070336118', 'FIDEOS TALLARIN', '500', 'GR', 'MATARAZZO', 1390],
  ['7799086000389', 'AZUCAR COMUN TIPO A', '1000', 'GR', 'LEDESMA', 1250],
  ['7793704000805', 'YERBA MATE CON PALO', '1000', 'GR', 'PLAYADITO', 4300],
  ['7790742348302', 'LECHE ENTERA SACHET', '1000', 'CC', 'LA SERENISIMA', 1450],
  ['7798034860570', 'PAN LACTAL BLANCO', '560', 'GR', 'BIMBO', 2900],
  ['7790199000013', 'HARINA DE TRIGO 000', '1000', 'GR', 'PUREZA', 980],
  ['7791828900049', 'PAPEL HIGIENICO HOJA SIMPLE 4 X 30 M', '4', 'UNI', 'HIGIENOL', 2350],
  ['7791290792142', 'JABON EN POLVO MATIC', '800', 'GR', 'ALA', 3900],
  ['7790580120214', 'DULCE DE LECHE CLASICO', '400', 'GR', 'LA SERENISIMA', 2450],
  ['7790040113501', 'GALLETITAS DE AGUA', '300', 'GR', 'CRIOLLITAS', 1150],
  ['7790895000997', 'GASEOSA COLA', '2250', 'CC', 'COCA COLA', 3300],
  ['7791293008004', 'SHAMPOO HIDRATACION', '400', 'CC', 'SEDAL', 3100],
  ['7790990581049', 'LAVANDINA CONCENTRADA', '1000', 'CC', 'AYUDIN', 1350],
  ['7790387013508', 'CAFE MOLIDO TORRADO', '500', 'GR', 'LA MORENITA', 5600],
  ['7790070411617', 'QUESO CREMA', '290', 'GR', 'LA SERENISIMA', 2650],
  ['7622300840017', 'CHOCOLATE CON LECHE', '170', 'GR', 'MILKA', 3450],
  ['7790060233561', 'PURE DE TOMATE', '520', 'GR', 'ARCOR', 990],
  ['7794000598652', 'HELADERA NO FROST 300 LT', '1', 'UNI', 'GAFA', 899000],
];

// Como en SEPA real: precio_referencia es por kg / litro / unidad, y
// cantidad/unidad_referencia repiten la presentación.
const DIVISOR_REF = { CC: 1000, GR: 1000, UNI: 1 };

// Variación determinística por cadena / día para que haya diferencias de
// precio, promos y "evolución" en el histórico.
function precioPara(base, idxCadena, idxProd, dia) {
  const factor = [1.0, 0.94, 1.07, 0.9, 0.97, 1.12][idxCadena] + ((idxProd * 7 + idxCadena * 3) % 9) / 100 - 0.04;
  const inflacion = 1 + dia * 0.004;
  return Math.round(base * factor * inflacion * 100) / 100;
}

const COMERCIOS = [
  { id: 11, bandera: 'SuperChangomas', sucursales: [{ id: 101, calle: 'TIERRA DEL FUEGO', numero: '514', localidad: 'Viedma', prov: 'AR-R' }], idx: 0 },
  {
    id: 12,
    bandera: 'Cooperativa Obrera Limitada de Consumo y Vivienda',
    sucursales: [
      { id: 201, calle: 'Saavedra', numero: '1455', localidad: 'VIEDMA', prov: 'AR-R' },
      { id: 202, calle: 'Moreno', numero: '1036', localidad: 'VIEDMA', prov: 'AR-R' },
      { id: 204, calle: 'Av. Belgrano 1644', numero: '1644', localidad: 'SAN ANTONIO OESTE', prov: 'AR-R' },
      // Misma calle en otra ciudad de Río Negro: NO debe matchear.
      { id: 203, calle: 'Moreno', numero: '50', localidad: 'GENERAL ROCA', prov: 'AR-R' },
    ],
    idx: 1,
  },
  {
    id: 13,
    bandera: 'La Anonima',
    sucursales: [
      { id: 301, calle: 'ALVARO BARROS', numero: '1408', localidad: 'Viedma', prov: 'AR-R' },
      { id: 302, calle: 'RIVADAVIA', numero: '450', localidad: 'Viedma', prov: 'AR-R' },
      { id: 304, calle: 'SAN LORENZO', numero: '59', localidad: 'CARMEN DE PATAGONES', prov: 'AR-B' },
      { id: 305, calle: 'BELGRANO', numero: '651', localidad: 'SAN ANTONIO OESTE', prov: 'AR-R' },
      { id: 306, calle: 'PUNTA VILLARINO', numero: '845', localidad: 'LAS GRUTAS', prov: 'AR-R' },
      // NO deben matchear: otra ciudad de Río Negro y un "San Antonio" de Buenos Aires.
      { id: 303, calle: 'Rivadavia', numero: '1200', localidad: 'SAN CARLOS DE BARILOCHE', prov: 'AR-R' },
      { id: 307, calle: 'Belgrano', numero: '651', localidad: 'SAN ANTONIO DE ARECO', prov: 'AR-B' },
    ],
    idx: 2,
  },
  {
    id: 15,
    bandera: 'Sup. Unicoop',
    sucursales: [
      { id: 1, calle: 'Espana', numero: '143', localidad: 'CARMEN DE PATAGONES', prov: 'AR-B' },
      { id: 2, calle: 'Peron', numero: '326', localidad: 'CARMEN DE PATAGONES', prov: 'AR-B' },
    ],
    idx: 4,
  },
  { id: 16, bandera: 'SIMPLICITY', sucursales: [{ id: 387, calle: 'belgrano', numero: '321', localidad: 'Viedma', prov: 'AR-R' }], idx: 5 },
  { id: 14, bandera: 'Carrefour', sucursales: [{ id: 401, calle: 'Corrientes', numero: '1000', localidad: 'CABA', prov: 'AR-C' }], idx: 3 },
];

function zipComercio(c, dia) {
  const z = new AdmZip();
  z.addFile('comercio.csv', Buffer.from(`id_comercio|id_bandera|comercio_cuit|comercio_razon_social|comercio_bandera_nombre\n${c.id}|1|30000000000|${c.bandera} SA|${c.bandera}\n`));
  const sucs = c.sucursales.map((s) => `${c.id}|1|${s.id}|Suc ${s.id}|Supermercado|${s.calle}|${s.numero}|0|0||Centro|8500|${s.localidad}|${s.prov}`);
  z.addFile('sucursales.csv', Buffer.from('﻿' + [H_SUC, ...sucs].join('\n') + '\n'));
  const lineas = [H_PROD];
  for (const s of c.sucursales) {
    PRODUCTOS.forEach(([id, desc, cant, um, marca, base], ip) => {
      // Cada cadena no tiene todos los productos (cobertura despareja como en SEPA real)
      if ((ip + c.idx + (s.id % 2)) % 6 === 0) return;
      const precio = precioPara(base, c.idx, ip, dia) + (s.id % 2 ? 0 : 15);
      const [cantRef, umRef] = [cant, um];
      const ref = Math.round((precio / Number(cant)) * DIVISOR_REF[um] * 100) / 100;
      let p1 = '';
      let l1 = '';
      if ((ip + dia + c.idx) % 5 === 0) {
        p1 = (Math.round(precio * 0.75 * 100) / 100).toFixed(2);
        l1 = 'Llevando 2, el 2do al 50%';
      } else if ((ip + c.idx) % 7 === 0) {
        p1 = (Math.round(precio * 0.88 * 100) / 100).toFixed(2);
        l1 = 'Precio promo con tarjeta';
      }
      lineas.push(`${c.id}|1|${s.id}|${id}|1|${desc}|${cant}.00|${um}|${marca}|${precio.toFixed(2)}|${ref.toFixed(2)}|${cantRef}|${umRef}|${p1}|${l1}||`);
    });
  }
  // Fila sin id_producto (debe descartarse) y pie "Última actualización".
  lineas.push(`${c.id}|1|${c.sucursales[0].id}||1|PRODUCTO SIN ID|1|UNI|X|100.00||||||`);
  lineas.push('');
  lineas.push('Última actualización: 2026-11-28T19:30:33-03:00');
  z.addFile('productos.csv', Buffer.from(lineas.join('\n')));
  return z.toBuffer();
}

function generarZipSepa(fecha, dia = 0) {
  const outer = new AdmZip();
  for (const c of COMERCIOS) outer.addFile(`${fecha}/sepa_1_comercio-sepa-${c.id}_${fecha}.zip`, zipComercio(c, dia));
  return outer.toBuffer();
}

module.exports = { generarZipSepa, PRODUCTOS };
