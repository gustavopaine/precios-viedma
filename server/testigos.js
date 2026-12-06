// Importa los "Precios Testigos" que publica el Gobierno de Río Negro
// (Ministerio de Hacienda): cerca de 1000 productos de materiales de
// construcción, librería, limpieza, alimentos, tecnología y neumáticos, con
// el precio al que compra el Estado provincial. Sirven de referencia para
// rubros que no informa ningún supermercado (sobre todo construcción).
//
// Los PDF salen en rionegro.gov.ar/download/archivos/NNNNN.pdf. Uso:
//   node server/testigos.js archivo.pdf [otro.pdf…]
//   node server/testigos.js https://rionegro.gov.ar/download/archivos/00017555.pdf
// O dejá los PDF en la carpeta datos/testigos/ y se importan en el sync diario.
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const db = require('./db');
const red = require('./red');
const { normalizarTexto } = require('./precio');

const CARPETA = process.env.TESTIGOS_DIR || path.join(__dirname, '..', 'datos', 'testigos');
const DIAS_VIGENCIA = 75; // se publican cada mes o dos
const COMERCIO = { nombre: 'Precio testigo provincial (Gob. de Río Negro)', ciudad: 'viedma', direccion: null };

const RUBRO_TESTIGO = [
  [/constru/i, 'Ferretería y construcción'],
  [/librer/i, 'Librería'],
  [/limpieza/i, 'Limpieza'],
  [/aliment/i, 'Almacén'],
  [/tecnol|inform/i, 'Electrodomésticos y tecnología'],
];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// ── PDF -> líneas de texto ──
async function lineasDePdf(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const lineas = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const pagina = await doc.getPage(n);
    const { items } = await pagina.getTextContent();
    // Agrupa por renglón (misma altura, con tolerancia) y ordena por x.
    const filas = [];
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const y = it.transform[5];
      let f = filas.find((r) => Math.abs(r.y - y) < 2.5);
      if (!f) filas.push((f = { y, partes: [] }));
      f.partes.push({ x: it.transform[4], s: it.str });
    }
    filas.sort((a, b) => b.y - a.y);
    for (const f of filas) lineas.push(f.partes.sort((a, b) => a.x - b.x).map((p) => p.s).join(' ').replace(/\s+/g, ' ').trim());
  }
  await doc.destroy();
  return lineas;
}

// Precio al final de un renglón, en los formatos que usaron los distintos
// meses: "-$ 5,297.89-", "$2.000", "6.541,87 6.556,24" (dos meses: el
// último), "51809.53".
const RE_PRECIO_FINAL = /(?:-?\$\s*)?(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*-?\s*$/;
function precioFinal(linea) {
  const m = linea.match(RE_PRECIO_FINAL);
  if (!m) return null;
  // Un número suelto chico al final de una descripción ("X 50", "MEDIDA 4")
  // no es precio: se exige $ o decimales o separador de miles.
  const crudo = m[0];
  if (!/\$|[.,]\d{1,2}\s*-?\s*$|\d[.,]\d{3}/.test(crudo)) return null;
  const { precioDe } = require('./tiendas');
  const valor = precioDe(m[1]);
  // Si hay dos columnas de meses ("6.541,87 6.556,24"), se descarta la anterior.
  const resto = linea.slice(0, m.index).replace(/[\s-]+$/, '').replace(/(\s+-?\$?\s*\d{1,3}(?:[.,]\d{3})*[.,]\d{2}-?)+$/, '').trim();
  return valor ? { valor, resto } : null;
}

function periodoDe(texto) {
  const t = normalizarTexto(texto).toLowerCase();
  let ultimo = null;
  for (const m of t.matchAll(/\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)\s+(?:de\s+)?(\d{2}|\d{4})\b/g)) {
    const mes = MESES.findIndex((x) => x.startsWith(m[1].slice(0, 3).replace('set', 'sep')));
    const anio = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
    if (mes >= 0) ultimo = `${anio}-${String(mes + 1).padStart(2, '0')}`;
  }
  return ultimo;
}

// Convierte las líneas en ítems { rubro, producto, precio }.
function parsearLineas(lineas) {
  const items = [];
  let rubro = null;
  let sueltas = []; // texto sin código: descripción partida en varios renglones
  let pendiente = null; // ítem con código que todavía no tiene precio
  const RE_ITEM = /^(\d{1,4})\s+(\d{3}-\d{5}-\d{4})\*?\s*(.*)$/;
  const cerrar = (it) => {
    const producto = it.producto.replace(/\s+/g, ' ').replace(/^[-–\s]+|[-–\s.;]+$/g, '').slice(0, 160);
    if (producto.length >= 3 && it.precio) items.push({ rubro: it.rubro, producto, precio: it.precio, codigo: it.codigo });
  };
  for (const linea of lineas) {
    const r = linea.match(/Rubro\s*:\s*(.+)$/i);
    if (r) {
      rubro = r[1].trim();
      sueltas = [];
      continue;
    }
    if (/^PRECIOS TESTIGOS$|^#\s*Cod|^\d{1,2}\/\d{1,2}\/\d{4}\s+P[aá]gina|^P[aá]gina\s+\d+|^\d{1,3}$/i.test(linea)) continue;
    const m = linea.match(RE_ITEM);
    if (m) {
      if (pendiente) pendiente = null; // quedó sin precio: se descarta
      const pf = precioFinal(m[3]);
      let desc = pf ? pf.resto : m[3];
      if (!desc.trim() && sueltas.length) desc = sueltas.join(' ');
      sueltas = [];
      const it = { rubro, codigo: m[2], producto: desc, precio: pf?.valor ?? null };
      if (it.precio) {
        if (it.producto.trim()) cerrar(it);
        else pendiente = it; // descripción en los renglones siguientes
      } else pendiente = it;
      continue;
    }
    if (pendiente) {
      const pf = precioFinal(linea);
      if (pf) {
        if (pf.resto) pendiente.producto = `${pendiente.producto} ${pf.resto}`;
        if (!pendiente.precio) pendiente.precio = pf.valor;
        cerrar(pendiente);
        pendiente = null;
      } else if (!pendiente.precio || !pendiente.producto.trim()) {
        pendiente.producto = `${pendiente.producto} ${linea}`;
        if (pendiente.precio && pendiente.producto.trim().length > 3) {
          cerrar(pendiente);
          pendiente = null;
        }
      }
      continue;
    }
    sueltas.push(linea);
    if (sueltas.length > 4) sueltas.shift();
  }
  return items;
}

function rubroApp(rubroPdf) {
  for (const [re, r] of RUBRO_TESTIGO) if (re.test(rubroPdf || '')) return r;
  return null; // neumáticos y otros: no se importan
}

function comercioTestigo() {
  const { claveComercio } = require('./reportes');
  const clave = claveComercio(COMERCIO.nombre, COMERCIO.ciudad, COMERCIO.direccion);
  const c = db.prepare('SELECT id FROM comercios WHERE clave = ?').get(clave);
  if (c) return c.id;
  return db
    .prepare("INSERT INTO comercios (nombre, nombre_norm, ciudad, direccion, rubro, clave, sepa, creado_en, origen, web) VALUES (?, ?, ?, NULL, 'Otros', ?, 0, ?, 'testigo', 'https://rionegro.gov.ar')")
    .run(COMERCIO.nombre, normalizarTexto(COMERCIO.nombre), COMERCIO.ciudad, clave, new Date().toISOString()).lastInsertRowid;
}

// Guarda los ítems: reemplaza los testigos anteriores de los mismos rubros.
function guardar(items, periodo, origenUrl) {
  const id = comercioTestigo();
  const ahora = new Date().toISOString();
  const vence = new Date(Date.now() + DIAS_VIGENCIA * 86400000).toISOString().slice(0, 10);
  const porRubro = new Map();
  for (const it of items) {
    const r = rubroApp(it.rubro);
    if (!r) continue;
    if (!porRubro.has(r)) porRubro.set(r, []);
    porRubro.get(r).push(it);
  }
  const ins = db.prepare(
    `INSERT INTO reportes (comercio_id, producto, busqueda, marca, presentacion, rubro, precio, precio_lista, codigo_barras, foto, fuente, extraido_por_ia, dispositivo_token, creado_en, vence_en, url)
     VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, 'testigo', 0, 'sistema', ?, ?, ?)`
  );
  let n = 0;
  db.transaction(() => {
    for (const [rubro, lista] of porRubro) {
      db.prepare("DELETE FROM reportes WHERE comercio_id = ? AND fuente = 'testigo' AND rubro = ?").run(id, rubro);
      for (const it of lista) {
        ins.run(id, it.producto, normalizarTexto(it.producto), periodo ? `Compras del Estado ${periodo}` : null, rubro, it.precio, ahora, vence, origenUrl || null);
        n++;
      }
    }
  })();
  return { guardados: n, rubros: [...porRubro.keys()] };
}

async function importarBuffer(buffer, origen) {
  const lineas = await lineasDePdf(buffer);
  const items = parsearLineas(lineas);
  const periodo = periodoDe(lineas.slice(0, 40).join(' '));
  return { ...guardar(items, periodo, /^https?:/.test(origen) ? origen : null), leidos: items.length, periodo };
}

async function importar(origen) {
  if (/^https?:\/\//i.test(origen)) {
    const u = red.normalizarUrl(origen);
    if (!/(^|\.)rionegro\.gov\.ar$/i.test(u.hostname)) throw new Error('Solo se importan PDF de rionegro.gov.ar');
    const r = await red.traer(u, { aceptar: 'application/pdf', binario: true });
    if (r.status !== 200) throw new Error(`El sitio respondió ${r.status}`);
    return importarBuffer(r.buffer, u.href);
  }
  return importarBuffer(fs.readFileSync(origen), origen);
}

// Importa los PDF nuevos de la carpeta datos/testigos (para el sync diario).
async function importarCarpeta(informar = console.log) {
  if (!fs.existsSync(CARPETA)) return;
  const hechos = path.join(CARPETA, '.importados');
  const ya = new Set(fs.existsSync(hechos) ? fs.readFileSync(hechos, 'utf8').split('\n').filter(Boolean) : []);
  for (const f of fs.readdirSync(CARPETA).filter((x) => /\.pdf$/i.test(x)).sort()) {
    const st = fs.statSync(path.join(CARPETA, f));
    const firma = `${f}|${st.size}|${st.mtimeMs}`;
    if (ya.has(firma)) continue;
    try {
      const r = await importar(path.join(CARPETA, f));
      informar(`Precios testigo ${f}: ${r.guardados} precios (${r.rubros.join(', ')})`);
      fs.appendFileSync(hechos, `${firma}\n`);
    } catch (e) {
      informar(`Precios testigo ${f}: ${e.message}`);
    }
  }
}

module.exports = { parsearLineas, precioFinal, periodoDe, rubroApp, guardar, importar, importarCarpeta, lineasDePdf };

if (require.main === module) {
  const args = process.argv.slice(2);
  (async () => {
    if (!args.length) return importarCarpeta();
    for (const a of args) {
      const r = await importar(a);
      console.log(`${a}: ${r.leidos} ítems leídos, ${r.guardados} guardados${r.periodo ? ` (período ${r.periodo})` : ''} — ${r.rubros.join(', ') || 'sin rubros importables'}`);
    }
  })().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
