// Pedido automático de canasta básica.
//
// Para cada producto básico (aceite, arroz, leche, yerba…) busca entre TODAS
// las marcas y presentaciones vigentes en la zona y elige la más barata por
// unidad de medida (por kilo, por litro o por unidad), contando ofertas y
// promos. Así "Arroz" no queda atado a una marca: si hoy conviene otra, se
// elige esa.
//
// Para no elegir cosas absurdas (una bolsa de 25 kg o un sobrecito de 50 g)
// cada producto tiene un rango de tamaño razonable para una compra familiar.
const { precioParaCantidad, promoAplicada, normalizarTexto, presentacionLegible, unidadLegible } = require('./precio');

// terminos: tienen que aparecer todos (en nombre o marca, sin tildes).
// excluir: si aparece alguno, se descarta.
// unidad: base de comparación. rango: tamaño aceptado en esa unidad.
// cantidad: cuántos llevar en el pedido sugerido (familia tipo, semana).
const CANASTA_PEDIDO = [
  { id: 'aceite', nombre: 'Aceite de girasol', terminos: ['ACEITE', 'GIRASOL'], excluir: ['OLIVA', 'AEROSOL', 'SPRAY'], unidad: 'l', rango: [0.9, 3], cantidad: 1 },
  { id: 'arroz', nombre: 'Arroz', terminos: ['ARROZ'], excluir: ['GALLETA', 'SNACK', 'OBLEA', 'LISTO', 'PREMEZCLA', 'HARINA', 'BEBIDA', 'CON '], unidad: 'kg', rango: [0.5, 2], cantidad: 1 },
  { id: 'fideos', nombre: 'Fideos secos', terminos: ['FIDEO'], excluir: ['ARROZ', 'SOPA', 'INSTANT', 'LISTO', 'CALDO'], unidad: 'kg', rango: [0.4, 1], cantidad: 3 },
  { id: 'azucar', nombre: 'Azúcar', terminos: ['AZUCAR'], excluir: ['IMPALPABLE', 'EDULC', 'MASCABO', 'STICK', 'SOBRE', 'GLAS', 'MORENA', 'RUBIA', 'ORGANIC', 'CERO', 'SIN AZUCAR', 'LIGHT', 'BAJO'], unidad: 'kg', rango: [1, 2], cantidad: 1 },
  { id: 'yerba', nombre: 'Yerba mate', terminos: ['YERBA'], excluir: ['COMPUESTA', 'SAQUITO', 'COCIDO', 'HIERBAS', 'SABOR', 'NARANJA', 'MENTA', 'LIMON', 'TERERE'], unidad: 'kg', rango: [0.5, 2], cantidad: 1 },
  { id: 'leche', nombre: 'Leche entera', terminos: ['LECHE', 'ENTERA'], excluir: ['POLVO', 'CHOC', 'DULCE', 'CONDENS', 'CHOCOLAT', 'FERMENT', 'BEBIBLE'], unidad: 'l', rango: [0.9, 1.5], cantidad: 6 },
  { id: 'harina', nombre: 'Harina de trigo 000', terminos: ['HARINA', '000'], excluir: ['0000', 'PREMEZCLA', 'MAIZ', 'ARROZ', 'INTEGRAL'], unidad: 'kg', rango: [1, 2], cantidad: 1 },
  { id: 'pan', nombre: 'Pan lactal', terminos: ['PAN', 'LACTAL'], excluir: ['RALLADO', 'INTEGRAL', 'SIN TACC', 'SIN GLUTEN'], unidad: 'kg', rango: [0.3, 0.8], cantidad: 2 },
  { id: 'huevos', nombre: 'Huevos', terminos: ['HUEVO'], excluir: ['PASCUA', 'CHOCOLATE', 'KINDER', 'SORPRESA', 'FIDEO', 'POLVO', 'CODORNIZ'], unidad: 'u', rango: [6, 30], cantidad: 12 },
  { id: 'polenta', nombre: 'Polenta', terminos: ['POLENTA'], excluir: ['INSTANT', 'LISTA'], unidad: 'kg', rango: [0.4, 1], cantidad: 1 },
  { id: 'tomate', nombre: 'Puré de tomate', terminos: ['PURE', 'TOMATE'], excluir: [], unidad: 'kg', rango: [0.3, 1.1], cantidad: 2 },
  { id: 'sal', nombre: 'Sal fina', terminos: ['SAL', 'FINA'], excluir: ['DIET', 'LIGHT', 'BAJO SODIO', 'MARINA', 'PARRILLA'], unidad: 'kg', rango: [0.5, 1], cantidad: 1 },
  // Papel y jabón de tocador: por rollo / por pan (sale del "X 4" del nombre).
  { id: 'papel', nombre: 'Papel higiénico (por rollo)', terminos: ['PAPEL', 'HIGIENICO'], excluir: ['HUMEDO'], unidad: 'u', rango: [4, 48], cantidad: 1 },
  { id: 'jabon-ropa', nombre: 'Jabón en polvo para la ropa', terminos: ['JABON', 'POLVO'], excluir: ['TOCADOR', 'BARRA', 'MANOS'], unidad: 'kg', rango: [0.4, 3], cantidad: 1 },
  { id: 'detergente', nombre: 'Detergente para vajilla', terminos: ['DETERGENTE'], excluir: ['ROPA', 'LAVARROPAS', 'LAVAVAJILLA', 'PISOS', 'AUTOMATICO'], unidad: 'l', rango: [0.3, 1.5], cantidad: 1 },
  { id: 'lavandina', nombre: 'Lavandina', terminos: ['LAVANDINA'], excluir: ['GEL', 'ROPA COLOR', 'AEROSOL', 'SPRAY'], unidad: 'l', rango: [0.9, 4], cantidad: 1 },
  { id: 'jabon', nombre: 'Jabón de tocador (por pan)', terminos: ['JABON', 'TOCADOR'], excluir: ['LIQUIDO', 'INTIMO'], unidad: 'u', rango: [1, 6], cantidad: 1 },
  { id: 'dental', nombre: 'Pasta dental', terminos: ['DENTAL'], excluir: ['CEPILLO', 'HILO', 'ENJUAGUE', 'PROTESIS', 'INFANTIL', 'KIDS', 'NINOS'], unidad: 'kg', rango: [0.05, 0.2], cantidad: 1 },
];

// Cantidad de la presentación expresada en la unidad base del producto.
function cantidadEnUnidad(fila, unidadBase) {
  const n = parseFloat(fila.presentacion);
  if (!Number.isFinite(n) || n <= 0) return null;
  const u = unidadLegible(fila.unidad_presentacion);
  if (unidadBase === 'kg') return u === 'g' ? n / 1000 : u === 'kg' ? n : null;
  if (unidadBase === 'l') return u === 'ml' ? n / 1000 : u === 'l' ? n : null;
  if (unidadBase === 'u') return u === 'u' ? n : null;
  return null;
}

// Para productos por unidad (huevos, papel, jabón), SEPA suele poner "1 UNI"
// y el contenido real en el nombre ("X 12", "4 ROLLOS", "x3"). Se intenta
// sacar de ahí.
function unidadesDelNombre(nombre) {
  const t = normalizarTexto(nombre);
  const m = t.match(/(?:X|PACK|PAQ)\s*(\d{1,3})\b/) || t.match(/\b(\d{1,3})\s*(?:U|UN|UNID|UNIDADES|ROLLOS?|PANES)\b/);
  return m ? Number(m[1]) : null;
}

function coincide(fila, cat) {
  const texto = ` ${normalizarTexto(`${fila.producto_nombre || ''} ${fila.producto_marca || ''}`)} `;
  if (!cat.terminos.every((t) => texto.includes(t))) return false;
  return !cat.excluir.some((t) => texto.includes(t));
}

// filas: filas vigentes de `precios` (ya filtradas por zona).
// Devuelve, por cada producto de la canasta, la mejor opción y alternativas.
function armarPedido(filas, categorias = CANASTA_PEDIDO) {
  const items = [];
  for (const cat of categorias) {
    // producto_id -> mejor oferta entre sucursales
    const porProducto = new Map();
    for (const f of filas) {
      if (!coincide(f, cat)) continue;
      // Las promos tipo "llevando 2" solo cuentan si el pedido lleva esa cantidad.
      const precio = precioParaCantidad(f, cat.cantidad);
      if (precio === undefined) continue;
      let cant = cantidadEnUnidad(f, cat.unidad);
      if (cat.unidad === 'u' && (!cant || cant === 1)) cant = unidadesDelNombre(f.producto_nombre) || cant;
      if (!cant || cant < cat.rango[0] || cant > cat.rango[1]) continue;
      const actual = porProducto.get(f.producto_id);
      if (actual && actual.precio <= precio) continue;
      const promoFila = promoAplicada(f);
      const promo = promoFila && promoFila.precio === precio ? promoFila : null;
      porProducto.set(f.producto_id, {
        producto_id: f.producto_id,
        producto: f.producto_nombre,
        marca: f.producto_marca,
        presentacion: presentacionLegible(f.presentacion, f.unidad_presentacion),
        precio,
        precio_lista: f.precio_lista,
        en_oferta: !!promo,
        leyenda: promo?.leyenda || null,
        cadena: f.cadena,
        direccion: f.direccion,
        unitario: precio / cant, // por kilo, litro o unidad

        cantidad_unidad: cant,
      });
    }
    const opciones = [...porProducto.values()].sort((a, b) => a.unitario - b.unitario || a.precio - b.precio);
    const mejor = opciones[0] || null;
    const promedio = opciones.length ? opciones.reduce((s, o) => s + o.unitario, 0) / opciones.length : null;
    items.push({
      id: cat.id,
      nombre: cat.nombre,
      unidad: cat.unidad,
      cantidad: cat.cantidad,
      opciones_evaluadas: opciones.length,
      mejor,
      // Cuánto más barato es lo elegido que el promedio de lo que hay hoy.
      ahorro_vs_promedio_pct: mejor && promedio ? ((promedio - mejor.unitario) / promedio) * 100 : null,
      alternativas: opciones.slice(1, 3),
    });
  }
  const conOpcion = items.filter((i) => i.mejor);
  return {
    items,
    total: conOpcion.reduce((s, i) => s + i.mejor.precio * i.cantidad, 0),
    encontrados: conOpcion.length,
    de: items.length,
  };
}

// Primeros términos de cada producto, para prefiltrar en SQL y no traer a
// memoria toda la tabla de precios de la zona.
function terminosPrefiltro(categorias = CANASTA_PEDIDO) {
  return [...new Set(categorias.map((c) => c.terminos[0]))];
}

module.exports = { CANASTA_PEDIDO, terminosPrefiltro, armarPedido, cantidadEnUnidad, unidadesDelNombre, coincide };
