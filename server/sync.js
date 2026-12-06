// Descarga el recurso más reciente (zip de zips, uno por comercio) publicado
// por SEPA (minorista y mayorista), filtra las sucursales de Viedma,
// Patagones, San Antonio Oeste y Las Grutas definidas en config.js y guarda
// los precios en SQLite.
//
//   sepa_<dia>.zip
//   └── <fecha>/
//       └── sepa_N_comercio-sepa-<id>_...zip   (uno por comercio)
//           ├── comercio.csv     -> id_comercio, comercio_bandera_nombre, ...
//           ├── sucursales.csv   -> id_sucursal, sucursales_calle, sucursales_numero,
//           │                       sucursales_localidad, sucursales_provincia, ...
//           └── productos.csv    -> id_sucursal, id_producto, productos_descripcion, ...
//
// Cambios importantes respecto de la versión anterior:
//  - STREAMING: el zip exterior se baja a disco y cada productos.csv se lee
//    como stream filtrando por sucursal al vuelo. Antes se cargaba el zip
//    entero + el CSV nacional completo de cada cadena en memoria (OOM con
//    la VM de 256 MB de Fly.io).
//  - Matching de sucursal más estricto: antes alcanzaba con estar en Río
//    Negro y compartir el primer nombre de calle, así que una sucursal de
//    otra ciudad con la misma calle podía pisar los precios de Viedma.
//  - Guarda unidad de presentación, precio por unidad de referencia y
//    leyendas de promo (SEPA ya los mandaba, se tiraban).
//  - Filas sin id_producto se descartan (con UNIQUE + NULL se duplicaban en
//    cada re-corrida).
//  - Uso: `npm run sync` | `node server/sync.js --archivo sepa.zip --tipo minorista`
require('dotenv').config({ quiet: true });
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pipeline } = require('stream/promises');
const fetch = require('node-fetch');
const yauzl = require('yauzl');
const { parse } = require('csv-parse/sync');
const { parse: parseStream } = require('csv-parse');
const db = require('./db');
const config = require('./config');
const { clasificarRubro } = require('./rubro');
const { normalizarTexto, fechaHoyUTC } = require('./precio');

const webhookUrl = process.env.SYNC_WEBHOOK_URL;
const avisos = [];

// Nombres de columnas reales por archivo (Anexo II Res. 448-E/2016).
const COLUMNS = {
  comercio: {
    bandera: ['comercio_bandera_nombre'],
  },
  sucursal: {
    idSucursal: ['id_sucursal'],
    provincia: ['sucursales_provincia'],
    localidad: ['sucursales_localidad'],
    calle: ['sucursales_calle'],
    numero: ['sucursales_numero'],
  },
  producto: {
    idSucursal: ['id_sucursal'],
    productoId: ['id_producto'],
    productoNombre: ['productos_descripcion'],
    productoMarca: ['productos_marca'],
    presentacion: ['productos_cantidad_presentacion'],
    precioLista: ['productos_precio_lista'],
    precioPromo1: ['productos_precio_unitario_promo1'],
    precioPromo2: ['productos_precio_unitario_promo2'],
  },
  // Opcionales: si faltan no se avisa como drift, simplemente quedan null.
  productoOpcional: {
    unidadPresentacion: ['productos_unidad_medida_presentacion'],
    precioReferencia: ['productos_precio_referencia'],
    cantidadReferencia: ['productos_cantidad_referencia'],
    unidadReferencia: ['productos_unidad_medida_referencia'],
    leyendaPromo1: ['productos_leyenda_promo1'],
    leyendaPromo2: ['productos_leyenda_promo2'],
  },
};

function pickColumn(row, aliases) {
  for (const key of aliases) {
    if (row[key] !== undefined) return row[key];
  }
  return null;
}

// "1.234,56" / "1234.56" / "" -> número o null.
function parsePrecio(v) {
  if (v == null) return null;
  let s = String(v).trim();
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = parseFloat(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function textoONull(v) {
  const s = v == null ? '' : String(v).trim();
  return s ? s : null;
}

async function fetchConReintento(url, intentos = 3) {
  for (let i = 1; i <= intentos; i++) {
    try {
      const res = await fetch(url, { agent: false, timeout: 120_000, headers: { 'User-Agent': 'precios-viedma/1.0 (+https://github.com)' } });
      if (res.status >= 500 && i < intentos) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) {
      if (i === intentos) throw err;
      console.warn(`  (reintento ${i}/${intentos - 1} tras error de red: ${err.message})`);
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
}

// SEPA reutiliza 7 recursos (uno por día de la semana) que se sobreescriben
// in-place: hay que ordenar por `last_modified`, no por `created`.
async function getLatestResourceUrl(ckanPackageUrl) {
  const res = await fetchConReintento(ckanPackageUrl);
  if (!res.ok) throw new Error(`No pude consultar CKAN: ${res.status}`);
  const json = await res.json();
  return elegirRecursoMasReciente(json?.result?.resources || []);
}

function elegirRecursoMasReciente(resources) {
  const zips = resources
    .filter((r) => (r.format && r.format.toLowerCase().includes('zip')) || /\.zip($|\?)/i.test(r.url || ''))
    .sort((a, b) => new Date(b.last_modified || b.created) - new Date(a.last_modified || a.created));
  if (!zips.length) throw new Error('No se encontraron recursos ZIP en el dataset');
  return zips[0].url;
}

async function descargarAArchivo(url, destino) {
  const res = await fetchConReintento(url);
  if (!res.ok) throw new Error(`No pude descargar el zip: ${res.status}`);
  await pipeline(res.body, fs.createWriteStream(destino));
  return fs.statSync(destino).size;
}

// ---- Helpers de yauzl (zip con acceso aleatorio, sin cargar todo) ----
function abrirZip(ruta) {
  return new Promise((resolve, reject) =>
    yauzl.open(ruta, { lazyEntries: true, autoClose: false }, (err, zip) => (err ? reject(err) : resolve(zip)))
  );
}

function listarEntradas(zip) {
  return new Promise((resolve, reject) => {
    const entradas = [];
    zip.on('entry', (e) => {
      entradas.push(e);
      zip.readEntry();
    });
    zip.once('end', () => resolve(entradas));
    zip.once('error', reject);
    zip.readEntry();
  });
}

function streamDeEntrada(zip, entry) {
  return new Promise((resolve, reject) => zip.openReadStream(entry, (err, s) => (err ? reject(err) : resolve(s))));
}

async function leerEntradaTexto(zip, entry) {
  const s = await streamDeEntrada(zip, entry);
  const partes = [];
  for await (const chunk of s) partes.push(chunk);
  return Buffer.concat(partes).toString('utf8');
}

function buscarEntrada(entradas, nombre) {
  return entradas.find((e) => e.fileName.toLowerCase().endsWith(nombre));
}

// ---- Parseo ----
function parseCsvTexto(textoCrudo) {
  const text = textoCrudo.replace(/^﻿/, '');
  if (!text.trim()) return [];
  // Algunos comercios terminan el CSV con "Última actualización: <fecha>".
  const sinFooter = text
    .split(/\r?\n/)
    .filter((linea) => !linea.trim().startsWith('Última actualización'))
    .join('\n');
  // relax_column_count: líneas finales casi vacías. quote: null: comillas
  // sueltas en nombres de producto ("pulgadas") sin escapeo real.
  return parse(sinFooter, { columns: true, skip_empty_lines: true, trim: true, delimiter: '|', relax_column_count: true, quote: null });
}

function crearParserStream() {
  return parseStream({
    columns: true,
    skip_empty_lines: true,
    trim: true,
    delimiter: '|',
    relax_column_count: true,
    quote: null,
    bom: true,
  });
}

function bandCoincideConCadena(bandera, cadenaBandera) {
  return normalizarTexto(bandera).includes(normalizarTexto(cadenaBandera));
}

// La fecha real del dataset viene en el nombre de la carpeta raíz del zip.
// Acepta un objeto tipo AdmZip ({getEntries}) o un array de nombres.
function fechaDelDataset(outer) {
  const nombres = Array.isArray(outer) ? outer : outer.getEntries().map((e) => e.entryName ?? e.fileName);
  for (const n of nombres) {
    const m = String(n).match(/^(\d{4}-\d{2}-\d{2})\//);
    if (m) return m[1];
  }
  return fechaHoyUTC();
}

function sucursalDireccion(row) {
  const calle = pickColumn(row, COLUMNS.sucursal.calle) || '';
  const numero = pickColumn(row, COLUMNS.sucursal.numero) || '';
  return normalizarTexto(`${calle} ${numero}`);
}

// Palabras que identifican la calle (sin "Av.", "Calle", números, etc.).
const PALABRAS_IGNORADAS = new Set(['AV', 'AV.', 'AVDA', 'AVDA.', 'AVENIDA', 'CALLE', 'PRES', 'PRES.', 'PRESIDENTE', 'Y', 'EX', 'DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'GRAL', 'GRAL.', 'GENERAL', 'DR', 'DR.']);
function palabrasDeCalle(direccion) {
  return normalizarTexto(direccion)
    .split(' ')
    .map((p) => p.replace(/[.,]+$/, ''))
    .filter((p) => p.length >= 3 && !/^\d+$/.test(p) && !PALABRAS_IGNORADAS.has(p));
}

function numerosDe(texto) {
  return normalizarTexto(texto).match(/\d+/g) || [];
}

function ciudadDe(s) {
  return config.ciudadPorId[s.ciudad || 'viedma'] || config.ciudades[0];
}

// Matchea una fila de sucursales.csv contra las sucursales trackeadas de UNA
// cadena. Primero filtra por ciudad (la localidad de SEPA tiene que contener
// la de la ciudad: "SAN ANTONIO OESTE" no matchea "SAN ANTONIO DE PADUA"),
// después por nombre de calle y, si quedan varias, por número.
function matchTrackedSucursal(row, sucursalesDeCadena) {
  const provincia = normalizarTexto(pickColumn(row, COLUMNS.sucursal.provincia));
  const localidad = normalizarTexto(pickColumn(row, COLUMNS.sucursal.localidad));
  const enCiudad = sucursalesDeCadena.filter((s) => {
    const c = ciudadDe(s);
    if (localidad) return localidad.includes(normalizarTexto(c.localidadSepa));
    return provincia.includes(normalizarTexto(c.provincia));
  });
  if (!enCiudad.length) return null;

  const direccion = sucursalDireccion(row);
  const palabrasFila = new Set(palabrasDeCalle(direccion));
  const porCalle = enCiudad.filter((s) => palabrasDeCalle(s.direccion).some((p) => palabrasFila.has(p)));
  if (porCalle.length <= 1) return porCalle[0] || null;
  const numerosFila = new Set(numerosDe(direccion));
  return porCalle.find((s) => numerosDe(s.direccion).some((n) => numerosFila.has(n))) || porCalle[0];
}

function verificarColumnas(tipo, columnasSucursal, columnasProducto) {
  const faltantes = [];
  const checks = [
    ['sucursales.csv', COLUMNS.sucursal, columnasSucursal],
    ['productos.csv', COLUMNS.producto, columnasProducto],
  ];
  for (const [archivo, mapa, columnasReales] of checks) {
    for (const [campo, aliases] of Object.entries(mapa)) {
      if (!aliases.some((a) => columnasReales.includes(a))) {
        const msg = `Ningún alias de "${campo}" (${aliases.join(', ')}) matchea las columnas de ${archivo}. Revisá COLUMNS en server/sync.js.`;
        console.warn(`[${tipo}] ⚠️  ${msg}`);
        faltantes.push(msg);
      }
    }
  }
  if (faltantes.length) avisos.push(`[${tipo}] Posible cambio de formato de SEPA: ${faltantes.join(' ')}`);
  return faltantes;
}

function filaAPrecio(row, { fecha, sucursal, tipo }) {
  const productoId = textoONull(pickColumn(row, COLUMNS.producto.productoId));
  if (!productoId) return null;
  const nombre = textoONull(pickColumn(row, COLUMNS.producto.productoNombre));
  const marca = textoONull(pickColumn(row, COLUMNS.producto.productoMarca));
  const op = COLUMNS.productoOpcional;
  return {
    fecha,
    cadena: sucursal.cadena,
    direccion: sucursal.direccion,
    tipo,
    producto_id: productoId,
    producto_nombre: nombre,
    producto_marca: marca,
    presentacion: textoONull(pickColumn(row, COLUMNS.producto.presentacion)),
    unidad_presentacion: textoONull(pickColumn(row, op.unidadPresentacion)),
    precio_lista: parsePrecio(pickColumn(row, COLUMNS.producto.precioLista)),
    precio_promo1: parsePrecio(pickColumn(row, COLUMNS.producto.precioPromo1)),
    precio_promo2: parsePrecio(pickColumn(row, COLUMNS.producto.precioPromo2)),
    precio_referencia: parsePrecio(pickColumn(row, op.precioReferencia)),
    cantidad_referencia: parsePrecio(pickColumn(row, op.cantidadReferencia)),
    unidad_referencia: textoONull(pickColumn(row, op.unidadReferencia)),
    leyenda_promo1: textoONull(pickColumn(row, op.leyendaPromo1)),
    leyenda_promo2: textoONull(pickColumn(row, op.leyendaPromo2)),
    rubro: clasificarRubro(nombre, marca),
    busqueda: normalizarTexto(`${nombre || ''} ${marca || ''}`),
  };
}

const insertSql = `
  INSERT INTO precios (fecha, cadena, direccion, tipo, producto_id, producto_nombre, producto_marca, presentacion, unidad_presentacion,
    precio_lista, precio_promo1, precio_promo2, precio_referencia, cantidad_referencia, unidad_referencia, leyenda_promo1, leyenda_promo2, rubro, busqueda)
  VALUES (@fecha, @cadena, @direccion, @tipo, @producto_id, @producto_nombre, @producto_marca, @presentacion, @unidad_presentacion,
    @precio_lista, @precio_promo1, @precio_promo2, @precio_referencia, @cantidad_referencia, @unidad_referencia, @leyenda_promo1, @leyenda_promo2, @rubro, @busqueda)
  ON CONFLICT(fecha, cadena, direccion, producto_id) DO UPDATE SET
    producto_nombre=excluded.producto_nombre, producto_marca=excluded.producto_marca,
    presentacion=excluded.presentacion, unidad_presentacion=excluded.unidad_presentacion,
    precio_lista=excluded.precio_lista, precio_promo1=excluded.precio_promo1, precio_promo2=excluded.precio_promo2,
    precio_referencia=excluded.precio_referencia, cantidad_referencia=excluded.cantidad_referencia, unidad_referencia=excluded.unidad_referencia,
    leyenda_promo1=excluded.leyenda_promo1, leyenda_promo2=excluded.leyenda_promo2,
    rubro=excluded.rubro, busqueda=excluded.busqueda
`;

// Procesa UN zip de comercio ya extraído a disco. Devuelve estadísticas.
async function procesarComercio(rutaZip, ctx) {
  const { tipo, fecha, sucursalesDeTipo, banderasTipo, insertarLote, estado } = ctx;
  const zip = await abrirZip(rutaZip);
  try {
    const entradas = await listarEntradas(zip);
    const eComercio = buscarEntrada(entradas, 'comercio.csv');
    if (!eComercio) return;
    const comercioRows = parseCsvTexto(await leerEntradaTexto(zip, eComercio));
    if (!comercioRows.length) return;
    const bandera = pickColumn(comercioRows[0], COLUMNS.comercio.bandera) || '';
    const cadenaBandera = banderasTipo.find((b) => bandCoincideConCadena(bandera, b));
    if (!cadenaBandera) return;

    const sucursalesDeCadena = sucursalesDeTipo.filter((s) => s.bandera === cadenaBandera);
    const eSuc = buscarEntrada(entradas, 'sucursales.csv');
    const sucursalRows = eSuc ? parseCsvTexto(await leerEntradaTexto(zip, eSuc)) : [];

    const matcheadas = new Map();
    for (const row of sucursalRows) {
      const s = matchTrackedSucursal(row, sucursalesDeCadena);
      if (!s) continue;
      const idSuc = String(pickColumn(row, COLUMNS.sucursal.idSucursal));
      const yaAsignada = [...matcheadas.values()].includes(s);
      if (yaAsignada) {
        const msg = `Más de una sucursal de SEPA matchea "${s.cadena} - ${s.direccion}" (se usa la primera; revisá config.js).`;
        console.warn(`[${tipo}] ⚠️  ${msg}`);
        avisos.push(`[${tipo}] ${msg}`);
        continue;
      }
      matcheadas.set(idSuc, s);
      estado.encontradas.add(`${s.cadena}|${s.direccion}`);
    }
    if (!matcheadas.size) return;

    const eProd = buscarEntrada(entradas, 'productos.csv');
    if (!eProd) return;
    if (!estado.columnasVerificadas && sucursalRows.length) {
      // Se lee solo el header para verificar columnas.
      estado.verificarHeader = (cols) => verificarColumnas(tipo, Object.keys(sucursalRows[0]), cols);
    }

    const stream = await streamDeEntrada(zip, eProd);
    const parser = stream.pipe(crearParserStream());
    let lote = [];
    for await (const row of parser) {
      if (estado.verificarHeader) {
        estado.verificarHeader(Object.keys(row));
        estado.verificarHeader = null;
        estado.columnasVerificadas = true;
      }
      const sucursal = matcheadas.get(String(pickColumn(row, COLUMNS.producto.idSucursal)));
      if (!sucursal) continue;
      const fila = filaAPrecio(row, { fecha, sucursal, tipo });
      if (!fila) {
        estado.sinProductoId++;
        continue;
      }
      if (fila.precio_lista == null) estado.sinPrecioLista++;
      const key = `${sucursal.cadena}|${sucursal.direccion}`;
      estado.filasPorSucursal.set(key, (estado.filasPorSucursal.get(key) || 0) + 1);
      lote.push(fila);
      if (lote.length >= 5000) {
        insertarLote(lote);
        lote = [];
      }
    }
    if (lote.length) insertarLote(lote);
  } finally {
    zip.close();
  }
}

// Procesa un zip exterior de SEPA (ya en disco).
async function procesarZipExterior(rutaZip, tipo, { tmpDir = os.tmpdir() } = {}) {
  const sucursalesDeTipo = config.sucursales.filter((s) => s.tipo === tipo);
  const banderasTipo = [...new Set(sucursalesDeTipo.map((s) => s.bandera))];

  const outer = await abrirZip(rutaZip);
  const estado = {
    encontradas: new Set(),
    filasPorSucursal: new Map(),
    sinProductoId: 0,
    sinPrecioLista: 0,
    columnasVerificadas: false,
    verificarHeader: null,
    errores: 0,
  };
  let fecha;
  try {
    const entradas = await listarEntradas(outer);
    fecha = fechaDelDataset(entradas.map((e) => e.fileName));
    const comercios = entradas.filter((e) => e.fileName.toLowerCase().endsWith('.zip'));
    console.log(`[${tipo}] ${comercios.length} comercios en el dump. Fecha del dataset: ${fecha}`);

    const insert = db.prepare(insertSql);
    const insertarLote = db.transaction((filas) => {
      for (const f of filas) insert.run(f);
    });
    const ctx = { tipo, fecha, sucursalesDeTipo, banderasTipo, insertarLote, estado };

    for (const entry of comercios) {
      const tmp = path.join(tmpDir, `sepa-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
      try {
        await pipeline(await streamDeEntrada(outer, entry), fs.createWriteStream(tmp));
        await procesarComercio(tmp, ctx);
      } catch (err) {
        estado.errores++;
        console.warn(`[${tipo}] ⚠️  Comercio "${entry.fileName}" falló al procesar (se omite): ${err.message}`);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
  } finally {
    outer.close();
  }

  // Resumen + sync_log
  const total = [...estado.filasPorSucursal.values()].reduce((a, b) => a + b, 0);
  console.log(`[${tipo}] Guardadas/actualizadas ${total} filas de la zona.`);
  const upsertLog = db.prepare(
    `INSERT INTO sync_log (fecha, cadena, direccion, filas, corrido_en) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(fecha, cadena, direccion) DO UPDATE SET filas = max(filas, excluded.filas), corrido_en = excluded.corrido_en`
  );
  const ahora = new Date().toISOString();
  for (const s of sucursalesDeTipo) {
    const key = `${s.cadena}|${s.direccion}`;
    const n = estado.filasPorSucursal.get(key) || 0;
    upsertLog.run(fecha, s.cadena, s.direccion, n, ahora);
    console.log(`[${tipo}]   - ${config.ciudadPorId[s.ciudad]?.nombre || ''}: ${s.cadena} - ${s.direccion}: ${n} filas`);
    if (!estado.encontradas.has(key)) {
      const msg = `"${s.cadena} - ${s.direccion}" no apareció en el dump de ${fecha}.`;
      console.warn(`[${tipo}] ⚠️  ${msg}`);
      if (!s.opcional) avisos.push(`[${tipo}] ${msg}`);
    }
  }
  if (estado.sinProductoId) console.warn(`[${tipo}] ⚠️  ${estado.sinProductoId} fila(s) sin producto_id descartadas.`);
  if (estado.sinPrecioLista) console.warn(`[${tipo}] ⚠️  ${estado.sinPrecioLista} fila(s) sin precio_lista.`);
  return { fecha, total, filasPorSucursal: Object.fromEntries(estado.filasPorSucursal), errores: estado.errores };
}

async function syncTipo(tipo, { archivo = null } = {}) {
  if (archivo) {
    console.log(`\n[${tipo}] Procesando archivo local ${archivo}`);
    return procesarZipExterior(archivo, tipo);
  }
  console.log(`\n[${tipo}] Buscando último recurso...`);
  const zipUrl = await getLatestResourceUrl(config.ckan[tipo]);
  const tmp = path.join(os.tmpdir(), `sepa-${tipo}-${Date.now()}.zip`);
  try {
    console.log(`[${tipo}] Descargando ${zipUrl}`);
    const bytes = await descargarAArchivo(zipUrl, tmp);
    console.log(`[${tipo}] Descargados ${(bytes / 1024 / 1024).toFixed(1)} MB`);
    return await procesarZipExterior(tmp, tipo);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function aplicarRetencion() {
  const dias = Number(process.env.RETENCION_DIAS) || 0;
  if (!dias) return;
  const limite = new Date(Date.now() - dias * 86400000).toISOString().slice(0, 10);
  const { changes } = db.prepare('DELETE FROM precios WHERE fecha < ?').run(limite);
  db.prepare('DELETE FROM sync_log WHERE fecha < ?').run(limite);
  if (changes) console.log(`Retención: borradas ${changes} filas anteriores a ${limite}.`);
}

async function notificarSiHaceFalta(resultados) {
  if (!webhookUrl) return;
  const fallidos = resultados.filter((r) => !r.ok);
  if (!fallidos.length && !avisos.length) return;
  const lineas = [...fallidos.map((r) => `❌ [${r.tipo}] falló: ${r.error}`), ...avisos.map((a) => `⚠️ ${a}`)];
  const contenido = `**Precios Viedma - sync ${fallidos.length ? 'con errores' : 'con avisos'}**\n${lineas.join('\n')}`.slice(0, 1900);
  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: contenido, text: contenido }), // Discord usa content, Slack usa text
    });
  } catch (err) {
    console.error('No pude mandar la notificación webhook:', err.message);
  }
}

function parsearArgs(argv) {
  const args = { archivo: null, tipos: ['minorista', 'mayorista'] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--archivo') args.archivo = argv[++i];
    else if (argv[i] === '--tipo') args.tipos = [argv[++i]];
  }
  if (args.archivo && args.tipos.length > 1) args.tipos = ['minorista'];
  return args;
}

async function main(argv = process.argv.slice(2)) {
  const { archivo, tipos } = parsearArgs(argv);
  const resultados = [];
  for (const tipo of tipos) {
    try {
      const r = await syncTipo(tipo, { archivo });
      resultados.push({ tipo, ok: true, ...r });
    } catch (err) {
      console.error(`[${tipo}] ❌ Falló el sync:`, err.message);
      resultados.push({ tipo, ok: false, error: err.message });
    }
  }
  aplicarRetencion();
  try {
    db.pragma('optimize');
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // no crítico
  }

  const fallidos = resultados.filter((r) => !r.ok);
  if (fallidos.length) console.error(`\n⚠️  Sync terminado con errores en: ${fallidos.map((r) => r.tipo).join(', ')}.`);
  else console.log('\nListo ✅');
  await notificarSiHaceFalta(resultados);
  // Minorista es el que trae 5/6 sucursales; si mayorista (Diarco, que hoy
  // no publica) falla, no se considera un sync fallido.
  const criticoOk = resultados.some((r) => r.tipo === 'minorista' && r.ok) || !tipos.includes('minorista');
  return criticoOk && fallidos.filter((r) => r.tipo === 'minorista').length === 0;
}

if (require.main === module) {
  main()
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((err) => {
      console.error('Error inesperado en sync:', err);
      process.exit(1);
    });
}

module.exports = {
  getLatestResourceUrl,
  descargarAArchivo,
  abrirZip,
  listarEntradas,
  leerEntradaTexto,
  streamDeEntrada,
  buscarEntrada,
  parseCsvTexto,
  pickColumn,
  parsePrecio,
  bandCoincideConCadena,
  matchTrackedSucursal,
  fechaDelDataset,
  elegirRecursoMasReciente,
  procesarZipExterior,
  filaAPrecio,
  main,
  COLUMNS,
};
