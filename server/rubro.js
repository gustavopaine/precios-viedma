// Clasificador heurístico de rubro por palabras clave. SEPA no trae ningún
// campo de categoría en productos.csv (confirmado bajando un CSV real de
// producción: id_comercio|id_bandera|id_sucursal|id_producto|productos_ean|
// productos_descripcion|... - no hay rubro/categoría en ninguna columna),
// así que se infiere del nombre/marca del producto. "Almacén" es el
// default: la gran mayoría de lo que reportan los supermercados de Viedma
// es comida/bebida, así que solo vale la pena detectar las categorías
// minoritarias explícitamente - todo lo que no matchea ninguna cae ahí.
const RUBROS = [
  {
    nombre: 'Construcción',
    // "CEMENTO" solo no alcanza como señal: en textil/menaje se usa como
    // nombre de color (gris cemento) - confirmado con falsos positivos
    // reales ("TOALLA ROSTRO CEMENTO", "AUTORRIEGO 3 CEMENTO" - macetas).
    // Se exige una frase más específica del material.
    keywords: ['CEMENTO PORTLAND', 'CEMENTO ALBANIL', 'BOLSA DE CEMENTO', 'CAL HIDRATADA', 'LADRILLO', 'CHAPA ACANALADA', 'PINTURA LATEX', 'PINTURA SINTETICA', 'ESMALTE SINTETICO', 'MEMBRANA ASFALTICA', 'PORCELANATO', 'CANO PVC', 'TALADRO', 'AMOLADORA', 'SOLDADORA', 'HORMIGON'],
  },
  {
    nombre: 'Electrodomésticos',
    keywords: ['HELADERA', 'LAVARROPA', 'LAVASECARROPA', 'FREEZER', 'MICROONDAS', 'TELEVISOR', 'TV LED', 'SMART TV', 'AIRE ACONDICIONADO', 'CALEFACTOR', 'TOSTADORA', 'PAVA ELECTRICA', 'LICUADORA', 'BATIDORA', 'ASPIRADORA', 'SECADOR DE PELO', 'CAFETERA ELECTRICA', 'ANAFE ELECTRICO', 'TERMOTANQUE'],
  },
  {
    nombre: 'Higiene y Perfumería',
    keywords: ['SHAMPOO', 'ACONDICIONADOR CAPILAR', 'PASTA DENTAL', 'CREMA DENTAL', 'CEPILLO DE DIENTES', 'DESODORANTE', 'PROTECTOR DIARIO', 'TOALLA FEMENINA', 'TOALLITA HUMEDA', 'HISOPOS', 'MAQUILLAJE', 'PERFUME', 'PROTECTOR SOLAR', 'MAQUINITA DE AFEITAR', 'PAPEL HIGIENICO', 'JABON DE TOCADOR'],
    // "PAÑAL" (con tilde) se chequea sin sacar la tilde: sin ella es
    // indistinguible de "PANAL" (galletita forma panal de abeja) - falso
    // positivo real encontrado contra la DB ("GALL PANAL VAINILLA").
    keywordsConTilde: ['PAÑAL'],
  },
  {
    nombre: 'Limpieza',
    keywords: ['LAVANDINA', 'DETERGENTE', 'JABON EN POLVO', 'SUAVIZANTE PARA ROPA', 'LIMPIADOR', 'DESINFECTANTE', 'LUSTRAMUEBLES', 'LAVAVAJILLA', 'QUITAMANCHAS', 'CERA PARA PISO', 'INSECTICIDA', 'REPELENTE'],
  },
];

function normalizar(texto) {
  return (texto || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, ''); // saca tildes para no depender de que SEPA las escriba siempre igual
}

function clasificarRubro(nombre, marca) {
  const crudo = `${nombre || ''} ${marca || ''}`.toUpperCase();
  const texto = normalizar(crudo);
  for (const rubro of RUBROS) {
    if (rubro.keywords.some((k) => texto.includes(k))) return rubro.nombre;
    if (rubro.keywordsConTilde?.some((k) => crudo.includes(k))) return rubro.nombre;
  }
  return 'Almacén';
}

module.exports = { clasificarRubro };
