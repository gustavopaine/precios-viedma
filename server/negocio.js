// "Mi negocio": el comerciante sube su lista de precios (Excel o CSV, tal
// como la exporta su sistema), la app encuentra cada producto en el mercado
// de la zona y le sugiere precios nuevos, devolviéndole el mismo Excel con
// una columna más. La lista es privada: queda asociada a su dispositivo.
//
// Fuentes de mercado: precios vigentes del SEPA en la zona (por código de
// barras exacto o por nombre + tamaño) y precios reportados por vecinos
// (folletos, etiquetas, tickets).
const ExcelJS = require('exceljs');
const { parse } = require('csv-parse/sync');
const { normalizarTexto, numeroValido, mejorPrecio } = require('./precio');

const MAX_FILAS = 5000;
const MAX_COLUMNAS = 40;

// ───────────────────────── Lectura del archivo ─────────────────────────

function textoCelda(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    if ('result' in v) return textoCelda(v.result); // fórmula: su resultado
    if ('text' in v) return String(v.text);
    if ('hyperlink' in v) return String(v.text || v.hyperlink);
    return '';
  }
  return String(v).trim();
}

// Excel de Windows guarda los CSV en Latin-1 (los "ñ" y tildes se rompen si
// se leen como UTF-8): se prueba UTF-8 estricto y si falla, Latin-1.
function decodificarTexto(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('latin1').decode(buf);
  }
}

function detectarSeparador(texto) {
  const primera = texto.split(/\r?\n/).find((l) => l.trim()) || '';
  const cuenta = (c) => primera.split(c).length - 1;
  return [';', ',', '\t', '|'].sort((a, b) => cuenta(b) - cuenta(a))[0];
}

// Devuelve una matriz de textos (filas x columnas).
async function leerMatriz(buf, nombreArchivo = '') {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('El archivo llegó vacío');
  const esXlsx = buf[0] === 0x50 && buf[1] === 0x4b; // "PK": zip -> xlsx
  if (esXlsx) {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buf);
    } catch {
      throw new Error('No pudimos abrir el Excel. Guardalo como .xlsx o .csv y probá de nuevo');
    }
    const hoja = wb.worksheets.find((w) => w.actualRowCount > 0);
    if (!hoja) throw new Error('El Excel no tiene datos');
    const filas = [];
    hoja.eachRow({ includeEmpty: false }, (row) => {
      if (filas.length > MAX_FILAS + 20) return;
      const vals = [];
      for (let c = 1; c <= Math.min(row.cellCount, MAX_COLUMNAS); c++) vals.push(textoCelda(row.getCell(c).value));
      filas.push(vals);
    });
    return filas;
  }
  if (/\.xls$/i.test(nombreArchivo) || (buf[0] === 0xd0 && buf[1] === 0xcf)) {
    throw new Error('Ese es el formato viejo de Excel (.xls). Abrilo en Excel y guardalo como .xlsx o .csv');
  }
  const texto = decodificarTexto(buf);
  const filas = parse(texto, { delimiter: detectarSeparador(texto), relax_column_count: true, skip_empty_lines: true, trim: true, relax_quotes: true, to: MAX_FILAS + 20 });
  return filas.map((f) => f.slice(0, MAX_COLUMNAS).map((v) => String(v ?? '').trim()));
}

// La fila de encabezados es la primera con al menos 2 celdas de texto no numérico.
function separarEncabezado(matriz) {
  const idx = matriz.findIndex((f) => f.filter((c) => c && !/^[\d.,$\s-]+$/.test(c)).length >= 2);
  if (idx < 0) throw new Error('No encontramos la fila de títulos (Código, Descripción, Precio…)');
  const columnas = matriz[idx].map((c, i) => c || `Columna ${i + 1}`);
  const filas = matriz
    .slice(idx + 1)
    .filter((f) => f.some((c) => c))
    .slice(0, MAX_FILAS);
  return quitarColumnasExportadas({ columnas, filas });
}

// Columnas que agrega nuestra exportación. Si el comerciante vuelve a subir
// un Excel que descargó de acá, se descartan para no confundirlas con las
// suyas (y para no duplicarlas al exportar de nuevo).
const COLUMNAS_EXPORTADAS = ['Precio sugerido', 'Cambio %', 'Frente al mercado', 'Mercado mínimo', 'Mercado promedio', 'Mercado máximo', 'Más barato en', 'Producto comparado', 'Coincidencia', 'Precio testigo provincial'];

function quitarColumnasExportadas({ columnas, filas }) {
  const fuera = new Set(COLUMNAS_EXPORTADAS);
  const quedan = columnas.map((c, i) => (fuera.has(String(c).trim()) ? -1 : i)).filter((i) => i >= 0);
  if (quedan.length === columnas.length) return { columnas, filas };
  return { columnas: quedan.map((i) => columnas[i]), filas: filas.map((f) => quedan.map((i) => f[i] ?? '')) };
}

const PISTAS = {
  ean: [/COD(IGO)?\s*(DE\s*)?BARRA/, /\bEAN\b/, /\bGTIN\b/, /\bBARRAS?\b/],
  costo: [/COSTO/, /\bP(RECIO)?\.?\s*(DE\s*)?COMPRA/],
  precio: [/\bP(RECIO)?\.?\s*(DE\s*)?VENTA/, /\bPVP\b/, /\bP(RECIO)?\.?\s*FINAL/, /\bP(RECIO)?\.?\s*PUBLICO/, /\bP(RECIO)?\.?\s*(DE\s*)?LISTA/, /^PRECIO\b/, /\bPRECIO\b/, /\bIMPORTE\b/, /\bLISTA\s*1\b/],
  nombre: [/DESCRIPCION/, /\bPRODUCTO\b/, /\bARTICULO\b/, /\bNOMBRE\b/, /\bDETALLE\b/, /\bDESCRIP\b/],
  codigo: [/^COD(IGO)?\b(?!.*BARRA)/, /\bSKU\b/, /\bCOD\.?\s*INT/, /^ID\b/, /^ART\b/, /\bREFERENCIA\b/],
  rubro: [/\bRUBRO\b/, /CATEGORIA/, /FAMILIA/, /SECCION/, /\bLINEA\b/],
};

function parsePrecioTexto(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  let s = String(v || '').replace(/[^\d.,-]/g, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) {
    // el último separador es el decimal
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if ((s.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(s)) {
    // "1.234.567" o "1.500": puntos de miles (un precio no tiene 3 decimales)
    s = s.replace(/\./g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

// Propone qué columna es qué, por el título y, si hace falta, por el contenido.
function sugerirMapeo(columnas, filas) {
  const norm = columnas.map((c) => normalizarTexto(c));
  const usado = new Set();
  const mapeo = {};
  for (const campo of ['ean', 'costo', 'precio', 'nombre', 'codigo', 'rubro']) {
    for (const re of PISTAS[campo]) {
      const i = norm.findIndex((c, j) => !usado.has(j) && re.test(c));
      if (i >= 0) {
        mapeo[campo] = i;
        usado.add(i);
        break;
      }
    }
  }
  const muestra = filas.slice(0, 50);
  // Código de barras por contenido: columna con mayoría de 8-14 dígitos
  if (mapeo.ean == null) {
    const i = columnas.findIndex((_, j) => !usado.has(j) && muestra.filter((f) => /^\d{8,14}$/.test(String(f[j] || '').trim())).length > muestra.length * 0.6);
    if (i >= 0) {
      mapeo.ean = i;
      usado.add(i);
    }
  }
  // Nombre por contenido: la columna con textos más largos
  if (mapeo.nombre == null) {
    let mejor = -1;
    let largo = 0;
    columnas.forEach((_, j) => {
      if (usado.has(j)) return;
      const prom = muestra.reduce((s, f) => s + (/[A-Za-z]/.test(f[j] || '') ? String(f[j]).length : 0), 0) / (muestra.length || 1);
      if (prom > largo) {
        largo = prom;
        mejor = j;
      }
    });
    if (mejor >= 0) mapeo.nombre = mejor;
  }
  // Precio por contenido: la última columna mayormente numérica
  if (mapeo.precio == null) {
    for (let j = columnas.length - 1; j >= 0; j--) {
      if (usado.has(j) || j === mapeo.nombre) continue;
      if (muestra.filter((f) => parsePrecioTexto(f[j])).length > muestra.length * 0.6) {
        mapeo.precio = j;
        break;
      }
    }
  }
  return mapeo;
}

function itemsDesdeFilas(filas, mapeo) {
  const get = (f, campo) => (mapeo[campo] != null ? f[mapeo[campo]] : null);
  return filas
    .map((f, fila) => {
      const nombre = String(get(f, 'nombre') || '').trim();
      const eanTxt = String(get(f, 'ean') || '').replace(/\D/g, '');
      return {
        fila,
        nombre,
        codigo: String(get(f, 'codigo') || '').trim() || null,
        ean: eanTxt.length >= 8 && eanTxt.length <= 14 ? eanTxt : null,
        precio: parsePrecioTexto(get(f, 'precio')),
        costo: parsePrecioTexto(get(f, 'costo')),
        rubro: String(get(f, 'rubro') || '').trim() || null,
      };
    })
    .filter((it) => it.nombre || it.ean);
}

// ───────────────────────── Coincidencias ─────────────────────────

const STOP = new Set(['DE', 'LA', 'EL', 'CON', 'SIN', 'X', 'EN', 'Y', 'PARA', 'POR', 'DEL', 'LOS', 'LAS', 'UN', 'UNA', 'A', 'AL', 'S/', 'C/', 'P/', 'TIPO', 'MARCA']);
const UNIDADES = [
  [/^(KG|KGS|KILO|KILOS|K)$/, 'kg', 1],
  [/^(GR|GRS|G|GRM|GRAMOS)$/, 'kg', 0.001],
  [/^(LT|LTS|L|LITRO|LITROS)$/, 'l', 1],
  [/^(ML|CC|CM3|MLT)$/, 'l', 0.001],
  [/^(MT|MTS|M|METRO|METROS)$/, 'm', 1],
  [/^(CM)$/, 'm', 0.01],
  [/^(MM)$/, 'mm', 1],
  [/^(U|UN|UNI|UNID|UNIDADES|UNIDAD)$/, 'u', 1],
];

function unidadDe(txt) {
  const t = String(txt || '').toUpperCase();
  for (const [re, dim, factor] of UNIDADES) if (re.test(t)) return { dim, factor };
  return null;
}

// "ACEITE GIRASOL 1,5LT" -> {cantidad: 1.5, dim: 'l'}
function cantidadDeTexto(texto) {
  const t = normalizarTexto(texto).replace(/(\d),(\d)/g, '$1.$2');
  const re = /(\d+(?:\.\d+)?)\s*(KGS?|KILOS?|K|GRS?|GRM|GRAMOS|G|LTS?|LITROS?|L|ML|CC|CM3|MTS?|METROS?|M|CM|MM|UNID(?:ADES)?|UNI|UN|U)\b/g;
  let m;
  let ultimo = null;
  while ((m = re.exec(t))) {
    const u = unidadDe(m[2]);
    if (u) ultimo = { cantidad: Number(m[1]) * u.factor, dim: u.dim };
  }
  return ultimo;
}

function cantidadSepa(p) {
  const n = parseFloat(p.presentacion);
  const u = unidadDe(String(p.unidad_presentacion || '').replace(/[^A-Z]/gi, ''));
  if (!Number.isFinite(n) || !u) return null;
  return { cantidad: n * u.factor, dim: u.dim };
}

function tokens(texto) {
  return [
    ...new Set(
      normalizarTexto(texto)
        .replace(/(\d),(\d)/g, '$1.$2')
        .split(/[\s/.,-]+/)
        .filter((t) => t.length >= 2 && !STOP.has(t) && !/^\d+(\.\d+)?$/.test(t) && !/^\d+(\.\d+)?(KGS?|GRS?|G|LTS?|L|ML|CC|MTS?|M|CM|MM|U|UN)$/.test(t))
    ),
  ];
}

function mismaCantidad(a, b) {
  if (!a || !b) return null; // no se puede saber
  if (a.dim !== b.dim) return false;
  return Math.abs(a.cantidad - b.cantidad) <= Math.max(a.cantidad, b.cantidad) * 0.03;
}

// Índice de productos del mercado (SEPA vigente + reportes de vecinos) de
// una zona. Se arma una vez y se reutiliza para toda la lista.
function construirIndice({ filasSepa, reportes, ciudadDe }) {
  const productos = [];
  const porEan = new Map();
  const porId = new Map();
  for (const f of filasSepa) {
    let p = porId.get(f.producto_id);
    if (!p) {
      p = {
        tipo: 'sepa',
        id: f.producto_id,
        nombre: f.producto_nombre || '',
        marca: f.producto_marca || '',
        cantidad: cantidadSepa(f) || cantidadDeTexto(f.producto_nombre),
        precios: [],
      };
      p.tokens = tokens(`${p.nombre} ${p.marca}`);
      porId.set(f.producto_id, p);
      productos.push(p);
      if (/^\d{8,14}$/.test(f.producto_id)) porEan.set(f.producto_id, p);
    }
    const lista = numeroValido(f.precio_lista) ? f.precio_lista : mejorPrecio(f);
    if (lista == null) continue;
    p.precios.push({ comercio: f.cadena, direccion: f.direccion, ciudad: ciudadDe(f.cadena, f.direccion), precio: lista, oferta: mejorPrecio(f) < lista ? mejorPrecio(f) : null, fuente: 'SEPA' });
  }
  for (const r of reportes) {
    const tipo = r.fuente === 'testigo' ? 'testigo' : r.fuente === 'web' ? 'web' : 'vecino';
    const FUENTE = { testigo: 'Precio testigo', web: 'Web del comercio', folleto: 'Folleto' };
    const p = {
      tipo,
      id: `r${r.id}`,
      nombre: r.producto,
      marca: r.marca || '',
      cantidad: cantidadDeTexto(`${r.producto} ${r.presentacion || ''}`),
      precios: [{ comercio: r.comercio_nombre, direccion: r.comercio_direccion, ciudad: r.comercio_ciudad, precio: r.precio_lista || r.precio, oferta: r.precio_lista ? r.precio : null, fuente: FUENTE[r.fuente] || 'Vecino' }],
    };
    p.tokens = tokens(`${p.nombre} ${p.marca}`);
    productos.push(p);
    if (r.codigo_barras) porEan.set(r.codigo_barras, porEan.get(r.codigo_barras) || p);
  }
  // Índice invertido + IDF
  const posting = new Map();
  productos.forEach((p, i) => {
    for (const t of p.tokens) {
      if (!posting.has(t)) posting.set(t, []);
      posting.get(t).push(i);
    }
  });
  const N = productos.length || 1;
  const idf = (t) => Math.log(1 + N / ((posting.get(t)?.length || 0) + 1));
  return { productos, porEan, posting, idf };
}

// Puntaje 0..1 entre un producto del comerciante y uno del mercado.
function puntaje(itTokens, itCant, p, idf) {
  const a = new Set(itTokens);
  const b = new Set(p.tokens);
  let comun = 0;
  let union = 0;
  for (const t of new Set([...a, ...b])) {
    const w = idf(t);
    union += w;
    if (a.has(t) && b.has(t)) comun += w;
  }
  if (!union) return 0;
  // Qué parte del nombre del comerciante está cubierta (los nombres del
  // SEPA traen palabras de más: "ACEITE DE GIRASOL COCINERO BOTELLA").
  let cubierto = 0;
  let total = 0;
  for (const t of a) {
    total += idf(t);
    if (b.has(t)) cubierto += idf(t);
  }
  let s = 0.5 * (comun / union) + 0.5 * (total ? cubierto / total : 0);
  const mc = mismaCantidad(itCant, p.cantidad);
  if (mc === true) s = Math.min(1, s + 0.12);
  else if (mc === false) s *= 0.45;
  return s;
}

function buscarCoincidencias(item, indice, { max = 3 } = {}) {
  if (item.ean && indice.porEan.has(item.ean)) {
    return [{ producto: indice.porEan.get(item.ean), puntaje: 1, confianza: 'exacta' }];
  }
  const itTokens = tokens(item.nombre);
  if (!itTokens.length) return [];
  const itCant = cantidadDeTexto(item.nombre);
  // Candidatos: productos que comparten alguna palabra poco común.
  const candidatos = new Set();
  const ordenados = itTokens.filter((t) => indice.posting.has(t)).sort((x, y) => indice.posting.get(x).length - indice.posting.get(y).length);
  for (const t of ordenados.slice(0, 4)) {
    const lista = indice.posting.get(t);
    if (lista.length > 4000) continue;
    for (const i of lista) candidatos.add(i);
  }
  const res = [];
  for (const i of candidatos) {
    const p = indice.productos[i];
    const s = puntaje(itTokens, itCant, p, indice.idf);
    if (s >= 0.55) res.push({ producto: p, puntaje: s, confianza: s >= 0.78 ? 'alta' : 'media' });
  }
  res.sort((a, b) => b.puntaje - a.puntaje);
  return res.slice(0, max);
}

// Resume el mercado de un producto: precios de comercios distintos.
function resumirMercado(coincidencias) {
  if (!coincidencias.length) return null;
  const mejor = coincidencias[0];
  // Se usan los precios del mejor SEPA + reportes de vecinos que sean el
  // mismo producto (puntaje parecido y misma cantidad).
  const precios = [...mejor.producto.precios];
  for (const c of coincidencias.slice(1)) {
    if ((c.producto.tipo === 'vecino' || c.producto.tipo === 'web') && c.puntaje >= mejor.puntaje - 0.08 && mismaCantidad(c.producto.cantidad, mejor.producto.cantidad) !== false) {
      precios.push(...c.producto.precios);
    }
  }
  // Un precio por comercio+dirección (el menor)
  const porComercio = new Map();
  for (const p of precios) {
    const k = `${p.comercio}|${p.direccion || ''}`;
    if (!porComercio.has(k) || p.precio < porComercio.get(k).precio) porComercio.set(k, p);
  }
  const lista = [...porComercio.values()].sort((a, b) => a.precio - b.precio);
  if (!lista.length) return null;
  const valores = lista.map((p) => p.precio);
  const ofertas = lista.map((p) => p.oferta).filter((x) => x != null);
  return {
    producto: `${mejor.producto.nombre}${mejor.producto.marca && !normalizarTexto(mejor.producto.nombre).includes(normalizarTexto(mejor.producto.marca)) ? ` ${mejor.producto.marca}` : ''}`,
    confianza: mejor.confianza,
    puntaje: Math.round(mejor.puntaje * 100) / 100,
    minimo: Math.min(...valores),
    promedio: valores.reduce((s, v) => s + v, 0) / valores.length,
    maximo: Math.max(...valores),
    mejor_oferta: ofertas.length ? Math.min(...ofertas) : null,
    comercios: lista.length,
    mas_barato: lista[0],
    precios: lista.slice(0, 8),
  };
}

// ───────────────────────── Precios sugeridos ─────────────────────────

function redondear(v, paso) {
  if (!paso || paso <= 1) return Math.round(v * 100) / 100;
  return Math.round(v / paso) * paso;
}

// estrategia: promedio | debajo_promedio | minimo | margen
// limite: ambos | solo_subir | solo_bajar
function sugerirPrecio(item, mercado, { estrategia = 'promedio', pct = 0, redondeo = 10, limite = 'ambos' } = {}) {
  let base = null;
  if (estrategia === 'margen') {
    if (!item.costo) return null;
    base = item.costo * (1 + pct / 100);
    // Con mercado, no pasarse del más caro de la zona.
    if (mercado) base = Math.min(base, mercado.maximo);
  } else {
    if (!mercado) return null;
    if (estrategia === 'minimo') base = mercado.minimo;
    else if (estrategia === 'debajo_promedio') base = mercado.promedio * (1 - pct / 100);
    else base = mercado.promedio;
  }
  let sugerido = redondear(base, redondeo);
  if (item.costo && sugerido < item.costo) sugerido = redondear(item.costo * 1.01, redondeo) || item.costo; // nunca por debajo del costo
  if (item.precio) {
    if (limite === 'solo_subir' && sugerido < item.precio) sugerido = item.precio;
    if (limite === 'solo_bajar' && sugerido > item.precio) sugerido = item.precio;
  }
  return sugerido;
}

function estadoFrente(item, mercado) {
  if (!mercado || !item.precio) return 'sin_datos';
  const d = (item.precio - mercado.promedio) / mercado.promedio;
  if (d > 0.1) return 'caro';
  if (d < -0.1) return 'barato';
  return 'en_linea';
}

function compararLista(items, indice, opciones = {}) {
  return items.map((it) => {
    const coincidencias = buscarCoincidencias(it, indice, { max: 8 });
    // El precio testigo (lo que paga el Estado provincial) se muestra aparte:
    // no es un precio de mostrador y no entra en mínimo/promedio/máximo.
    const mercado = resumirMercado(coincidencias.filter((c) => c.producto.tipo !== 'testigo').slice(0, 3));
    const t = coincidencias.find((c) => c.producto.tipo === 'testigo' && c.puntaje >= 0.62);
    const testigo = t ? { precio: t.producto.precios[0].precio, producto: t.producto.nombre, confianza: t.confianza } : null;
    const sugerido = sugerirPrecio(it, mercado, opciones);
    return {
      ...it,
      mercado,
      testigo,
      estado: estadoFrente(it, mercado),
      diferencia_pct: mercado && it.precio ? ((it.precio - mercado.promedio) / mercado.promedio) * 100 : null,
      sugerido,
      cambio_pct: sugerido && it.precio ? ((sugerido - it.precio) / it.precio) * 100 : null,
    };
  });
}

// ───────────────────────── Exportar ─────────────────────────

async function exportarXlsx({ columnas, filas, resultados, nombreHoja = 'Precios' }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Precios Viedma';
  const ws = wb.addWorksheet(nombreHoja.slice(0, 30));
  const extras = COLUMNAS_EXPORTADAS;
  ws.addRow([...columnas, ...extras]);
  ws.getRow(1).font = { bold: true };
  const ESTADO = { caro: 'Más caro', barato: 'Más barato', en_linea: 'En línea', sin_datos: 'Sin datos' };
  const porFila = new Map(resultados.map((r) => [r.fila, r]));
  filas.forEach((f, i) => {
    const r = porFila.get(i);
    const m = r?.mercado;
    const row = ws.addRow([
      // Los textos se escriben como texto (no se interpretan fórmulas). Los
      // números vuelven como números, salvo códigos (ceros adelante o más de
      // 12 dígitos, como un código de barras), que quedan como texto.
      ...columnas.map((_, j) => {
        const v = f[j] ?? '';
        if (/^-?(0|[1-9]\d{0,11})(\.\d+)?$/.test(v)) return Number(v);
        return v;
      }),
      r?.sugerido ?? '',
      r?.cambio_pct != null ? Math.round(r.cambio_pct * 10) / 10 : '',
      r ? ESTADO[r.estado] : '',
      m ? m.minimo : '',
      m ? Math.round(m.promedio * 100) / 100 : '',
      m ? m.maximo : '',
      m ? `${m.mas_barato.comercio}${m.mas_barato.direccion ? ` (${m.mas_barato.direccion})` : ''}` : '',
      m ? m.producto : '',
      m ? m.confianza : '',
      r?.testigo ? r.testigo.precio : '',
    ]);
    const celdaEstado = row.getCell(columnas.length + 3);
    if (r?.estado === 'caro') celdaEstado.font = { color: { argb: 'FFC4381E' }, bold: true };
    if (r?.estado === 'barato') celdaEstado.font = { color: { argb: 'FF0F7A45' }, bold: true };
  });
  ws.columns.forEach((c, i) => {
    c.width = i < columnas.length ? Math.min(40, Math.max(10, String(columnas[i] || '').length + 4)) : 18;
  });
  for (const i of [1, 4, 5, 6, 10]) ws.getColumn(columnas.length + i).numFmt = '#,##0.00';
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return wb.xlsx.writeBuffer();
}

module.exports = {
  leerMatriz,
  separarEncabezado,
  sugerirMapeo,
  itemsDesdeFilas,
  parsePrecioTexto,
  cantidadDeTexto,
  tokens,
  construirIndice,
  buscarCoincidencias,
  resumirMercado,
  sugerirPrecio,
  estadoFrente,
  compararLista,
  exportarXlsx,
  decodificarTexto,
  MAX_FILAS,
};
