// Utilidades puras compartidas por toda la app (antes `mejorPrecio` estaba
// copiado en index.js, changuito.js, canasta.js y check-alertas.js).

function numeroValido(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

// El precio más barato que se puede pagar hoy por un producto en una
// sucursal: el de lista o cualquiera de las dos promos, el que sea menor.
// Devuelve undefined si la fila no trae ningún precio utilizable.
function mejorPrecio(fila) {
  const candidatos = [fila.precio_lista, fila.precio_promo1, fila.precio_promo2].filter(numeroValido);
  if (!candidatos.length) return undefined;
  return Math.min(...candidatos);
}

// Qué promo (si alguna) es la que da el mejor precio, para poder mostrar su
// leyenda ("2x1", "Llevando 2 el 2do al 50%", etc.).
function promoAplicada(fila) {
  const mejor = mejorPrecio(fila);
  if (mejor === undefined) return null;
  if (numeroValido(fila.precio_promo1) && fila.precio_promo1 === mejor && mejor < (fila.precio_lista || Infinity)) {
    return { precio: mejor, leyenda: fila.leyenda_promo1 || null };
  }
  if (numeroValido(fila.precio_promo2) && fila.precio_promo2 === mejor && mejor < (fila.precio_lista || Infinity)) {
    return { precio: mejor, leyenda: fila.leyenda_promo2 || null };
  }
  return null;
}

// Cuántas unidades hay que llevar para que aplique una promo, según su
// leyenda: "Llevando 2…", "2do al 50%", "2x1", "3x2", "Llevando 3 un 20%".
// 1 = sin condición de cantidad (ej. "con tarjeta X").
function unidadesMinimasPromo(leyenda) {
  const t = normalizarTexto(leyenda);
  if (!t) return 1;
  let m = t.match(/LLEVA(?:NDO|S)?\s*(\d+)/);
  if (m) return Number(m[1]);
  m = t.match(/\b(\d)\s*X\s*(\d)\b/);
  if (m) return Number(m[1]);
  m = t.match(/\b(\d)\s*(?:DO|DA|DA\.|DO\.|ER|RA)?\s*(?:UNIDAD|UNI|U)?\s*AL\s*\d+/);
  if (m && Number(m[1]) >= 2) return Number(m[1]);
  if (/SEGUND[AO]|2DO|2DA/.test(t)) return 2;
  if (/TERCER|3RO|3RA/.test(t)) return 3;
  return 1;
}

// El precio unitario que de verdad se paga llevando `cantidad` unidades:
// la promo solo cuenta si se llega a la cantidad que pide.
function precioParaCantidad(fila, cantidad = 1) {
  const candidatos = [];
  if (numeroValido(fila.precio_lista)) candidatos.push(fila.precio_lista);
  for (const [p, l] of [[fila.precio_promo1, fila.leyenda_promo1], [fila.precio_promo2, fila.leyenda_promo2]]) {
    if (numeroValido(p) && cantidad >= unidadesMinimasPromo(l)) candidatos.push(p);
  }
  if (!candidatos.length) {
    // Sin precio de lista: no queda otra que usar la promo.
    return mejorPrecio(fila);
  }
  return Math.min(...candidatos);
}

// Mayúsculas sin tildes ni signos raros, para comparar y buscar texto sin
// depender de cómo lo escribió cada cadena ("JABÓN" vs "JABON").
function normalizarTexto(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9Ñ.,%/ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Parte una búsqueda libre en términos (máx. 6) para buscar con AND:
// "aceite cocinero" encuentra "ACEITE GIRASOL COCINERO 900ML", cosa que un
// LIKE '%aceite cocinero%' (lo que hacía antes) no encontraba.
function terminosDeBusqueda(q) {
  return normalizarTexto(q)
    .split(' ')
    .filter((t) => t.length >= 2)
    .slice(0, 6);
}

// Escapa los comodines de LIKE para que un "%" o "_" que tipee el usuario se
// busque literal (antes "50%" matcheaba cualquier cosa que empezara con 50).
function escaparLike(t) {
  return t.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const UNIDADES = {
  GR: 'g', GRM: 'g', GRS: 'g', G: 'g',
  KG: 'kg', KGM: 'kg', KGS: 'kg',
  CC: 'ml', ML: 'ml', MLT: 'ml', CM3: 'ml',
  LT: 'l', LTR: 'l', L: 'l', LTS: 'l',
  UN: 'u', UNI: 'u', UNIDAD: 'u', U: 'u',
  MT: 'm', MTR: 'm', M: 'm', MTS: 'm',
  M2: 'm²', MT2: 'm²',
};

function unidadLegible(u) {
  if (!u) return '';
  const k = String(u).trim().toUpperCase();
  return UNIDADES[k] || k.toLowerCase();
}

// "900" + "CC" -> "900 ml"; "1.00" + "UNI" -> "1 u". SEPA manda la cantidad
// como texto con decimales ("900.00"); antes la app mostraba solo el número
// sin la unidad.
function presentacionLegible(cantidad, unidad) {
  let n = parseFloat(cantidad);
  let u = unidadLegible(unidad);
  if (n >= 1000 && (u === 'g' || u === 'ml')) {
    n /= 1000;
    u = u === 'g' ? 'kg' : 'l';
  }
  if (!Number.isFinite(n)) return u || '';
  const num = Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000).replace('.', ',');
  return u ? `${num} ${u}` : num;
}

// SEPA informa productos_precio_referencia por unidad estándar (kg, litro,
// unidad...) y en cantidad/unidad_referencia repite la presentación (ej.
// 2500 por 900 CC -> referencia 2777.78 "por litro"). Se deduce la unidad
// estándar a partir del tipo de medida.
function unidadDeReferencia(unidad) {
  const u = unidadLegible(unidad);
  if (u === 'g' || u === 'kg') return 'kg';
  if (u === 'ml' || u === 'l') return 'litro';
  if (u === 'u') return 'unidad';
  if (u === 'm') return 'metro';
  if (u === 'm²') return 'm²';
  return null;
}

function fechaHoyUTC() {
  return new Date().toISOString().slice(0, 10);
}

module.exports = {
  numeroValido,
  mejorPrecio,
  promoAplicada,
  normalizarTexto,
  terminosDeBusqueda,
  escaparLike,
  unidadLegible,
  presentacionLegible,
  unidadDeReferencia,
  fechaHoyUTC,
  unidadesMinimasPromo,
  precioParaCantidad,
};
