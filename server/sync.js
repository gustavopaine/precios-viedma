// Descarga el recurso más reciente (zip de zips, uno por comercio) publicado
// por SEPA (minorista y mayorista), filtra las sucursales de Viedma definidas
// en config.js, y guarda/actualiza los precios en SQLite.
//
// Estructura real confirmada corriendo el sync contra datos en vivo (NO es un
// CSV plano como se asumió originalmente):
//
//   sepa_<dia>.zip
//   └── <fecha>/
//       └── sepa_N_comercio-sepa-<id>_...zip   (uno por comercio, ~18-20 por día)
//           ├── comercio.csv     -> id_comercio, comercio_bandera_nombre, ...
//           ├── sucursales.csv   -> id_sucursal, sucursales_calle, sucursales_numero,
//           │                       sucursales_localidad, sucursales_provincia, ...
//           └── productos.csv    -> id_sucursal, id_producto, productos_descripcion,
//                                    productos_precio_lista, ...
//
// Los 3 CSV de un comercio se unen por id_sucursal (productos <-> sucursales).
// La "bandera" (nombre de cadena) vive en comercio.csv, no en cada fila de
// producto - por eso primero se filtra por comercio antes de mirar productos.
//
// OJO: sucursales_provincia es un código ISO 3166-2:AR (ej "AR-R" = Río Negro),
// no el nombre de la provincia. Si SEPA cambia el formato de nuevo, correr con
// logs y revisar el warning de "Columnas detectadas".

const fetch = require('node-fetch');
const AdmZip = require('adm-zip');
const { parse } = require('csv-parse/sync');
const db = require('./db');
const config = require('./config');
const { clasificarRubro } = require('./rubro');

// Webhook opcional (ej. Discord) para detectar en producción cuando una
// cadena deja de reportar o cambia el formato del dataset, sin tener que
// revisar el log del cron/Action a mano cada día. Sin SYNC_WEBHOOK_URL
// configurada, esto no hace nada - no es un requisito para correr el sync.
const webhookUrl = process.env.SYNC_WEBHOOK_URL;
const avisos = []; // mensajes importantes acumulados durante la corrida

// Nombres de columnas reales por archivo, verificados contra datos en vivo de
// SEPA (Anexo II Res. 448-E/2016). Poné acá alias si tu CSV usa otros.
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
};

function pickColumn(row, aliases) {
  for (const key of aliases) {
    if (row[key] !== undefined) return row[key];
  }
  return null;
}

// El parseo sincrónico de un productos.csv grande (decenas de miles de filas)
// bloquea el event loop el tiempo suficiente como para que una conexión
// keep-alive a datos.produccion.gob.ar se corte del lado del servidor antes
// del próximo fetch (visto en vivo: "write ECONNABORTED" justo después de
// procesar minorista, dos veces seguidas). agent: false evita reusar una
// conexión potencialmente rota; el reintento cubre la falla en sí.
async function fetchConReintento(url, intentos = 3) {
  for (let i = 1; i <= intentos; i++) {
    try {
      return await fetch(url, { agent: false });
    } catch (err) {
      if (i === intentos) throw err;
      console.warn(`  (reintento ${i}/${intentos - 1} tras error de red: ${err.message})`);
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

// SEPA publica 7 recursos ZIP fijos por dataset (uno por nombre de día de la
// semana - "Lunes", "Martes", etc.) que se SOBREESCRIBEN a diario in-place,
// no recursos nuevos por día. Por eso `created` (fecha de alta del recurso
// en CKAN, de cuando se creó el dataset por primera vez) NO sirve para saber
// cuál es el más reciente - hay que ordenar por `last_modified` (cuándo se
// subió el contenido actual). Confirmado en vivo: ordenar por `created`
// devolvía un zip de hasta 5 días de atraso (ej. "Sábado" en vez de
// "Jueves", el día real más reciente).
async function getLatestResourceUrl(ckanPackageUrl) {
  const res = await fetchConReintento(ckanPackageUrl);
  if (!res.ok) throw new Error(`No pude consultar CKAN: ${res.status}`);
  const json = await res.json();
  const resources = json.result.resources
    .filter((r) => r.format && r.format.toLowerCase().includes('zip'))
    .sort((a, b) => new Date(b.last_modified || b.created) - new Date(a.last_modified || a.created));
  if (!resources.length) throw new Error('No se encontraron recursos ZIP en el dataset');
  return resources[0].url;
}

async function downloadOuterZip(zipUrl) {
  const res = await fetchConReintento(zipUrl);
  if (!res.ok) throw new Error(`No pude descargar el zip: ${res.status}`);
  const buffer = await res.buffer();
  return new AdmZip(buffer);
}

// Separado de parseCsvEntry (que depende de AdmZip) para poder testear el
// parseo en sí contra fixtures de texto fijas, sin necesitar un zip real -
// ver server/sync.test.js.
function parseCsvTexto(textoCrudo) {
  const text = textoCrudo.replace(/^﻿/, ''); // BOM UTF-8 (algunos comercios lo traen, otros no)
  if (!text.trim()) return [];

  // Al menos un comercio (confirmado en vivo: id_comercio 68) termina el CSV
  // con una línea suelta "Última actualización: <fecha>" en vez de un CSV
  // limpio - sin sacarla, relax_column_count la deja pasar como una fila de
  // datos corrupta (un solo campo poblado, el resto vacíos) que sobrevive
  // el parseo aunque no sea una fila real.
  const sinFooter = text
    .split(/\r?\n/)
    .filter((linea) => !linea.trim().startsWith('Última actualización'))
    .join('\n');

  // relax_column_count: los CSV reales de SEPA traen líneas finales casi
  // vacías (un solo espacio, no un salto de línea limpio) que no matchean el
  // conteo de columnas del header y por default tiran "Invalid Record Length".
  // quote: null: son campos de texto libre (ej. nombres de producto) que a
  // veces traen una comilla suelta (" pulgadas", medidas, etc.) sin ningún
  // escapeo CSV real - con quoting activado csv-parse la interpreta como
  // delimitador y tira "Invalid Opening Quote". El archivo separa por "|", no
  // depende de comillas para nada, así que se las trata como texto literal.
  return parse(sinFooter, { columns: true, skip_empty_lines: true, trim: true, delimiter: '|', relax_column_count: true, quote: null });
}

// Algunos comercios traen el CSV con BOM UTF-8 y otros no (inconsistente en
// datos reales) - se lo saca a mano en vez de confiar en detección automática.
function parseCsvEntry(zip, fileName) {
  const entry = zip.getEntries().find((e) => e.entryName.toLowerCase().endsWith(fileName));
  if (!entry) return null;
  return parseCsvTexto(entry.getData().toString('utf8'));
}

function bandCoincideConCadena(bandera, cadenaBandera) {
  return bandera.toUpperCase().includes(cadenaBandera.toUpperCase());
}

// La fecha real del dataset viene en el nombre de la carpeta raíz del zip
// (ej "2026-09-08/..."), no necesariamente coincide con el día local en que
// corre el sync (cron nocturno, huso horario, reintento al día siguiente).
function fechaDelDataset(outer) {
  for (const e of outer.getEntries()) {
    const m = e.entryName.match(/^(\d{4}-\d{2}-\d{2})\//);
    if (m) return m[1];
  }
  return new Date().toISOString().slice(0, 10); // fallback si SEPA cambia el naming
}

function sucursalDireccion(row) {
  const calle = pickColumn(row, COLUMNS.sucursal.calle) || '';
  const numero = pickColumn(row, COLUMNS.sucursal.numero) || '';
  return `${calle} ${numero}`.trim().toUpperCase();
}

// Matchea una fila de sucursales.csv contra las sucursales trackeadas de UNA
// cadena puntual (la bandera ya se filtró un nivel arriba, a nivel comercio).
function matchTrackedSucursal(row, sucursalesDeCadena) {
  const provincia = (pickColumn(row, COLUMNS.sucursal.provincia) || '').toUpperCase();
  const localidad = (pickColumn(row, COLUMNS.sucursal.localidad) || '').toUpperCase();
  if (!provincia.includes(config.provincia.toUpperCase()) && !localidad.includes(config.localidad)) {
    return null;
  }
  const direccion = sucursalDireccion(row);
  return sucursalesDeCadena.find((s) => direccion.includes(s.direccion.split(' ')[0].toUpperCase()));
}

// Chequeo proactivo de drift de columnas (una vez por tipo, contra el primer
// comercio matcheado con datos) - si SEPA renombra una columna, pickColumn()
// devolvería null en silencio para cada fila sin esto.
function verificarColumnas(tipo, columnasSucursal, columnasProducto) {
  const checks = [
    ['sucursales.csv', COLUMNS.sucursal, columnasSucursal],
    ['productos.csv', COLUMNS.producto, columnasProducto],
  ];
  for (const [archivo, mapa, columnasReales] of checks) {
    for (const [campo, aliases] of Object.entries(mapa)) {
      if (!aliases.some((a) => columnasReales.includes(a))) {
        console.warn(
          `[${tipo}] ⚠️  Ningún alias de "${campo}" (${aliases.join(', ')}) matchea las columnas de ${archivo}. ` +
            `Revisá COLUMNS en server/sync.js.`
        );
      }
    }
  }
}

async function syncTipo(tipo) {
  console.log(`\n[${tipo}] Buscando último recurso...`);
  const zipUrl = await getLatestResourceUrl(config.ckan[tipo]);
  console.log(`[${tipo}] Descargando ${zipUrl}`);
  const outer = await downloadOuterZip(zipUrl);

  const sucursalesDeTipo = config.sucursales.filter((s) => s.tipo === tipo);
  const banderasTipo = [...new Set(sucursalesDeTipo.map((s) => s.bandera))];

  const comercioEntries = outer.getEntries().filter((e) => e.entryName.toLowerCase().endsWith('.zip'));
  console.log(`[${tipo}] ${comercioEntries.length} comercios en el dump de hoy.`);

  const fecha = fechaDelDataset(outer);
  console.log(`[${tipo}] Fecha del dataset: ${fecha}`);
  const insert = db.prepare(`
    INSERT INTO precios (fecha, cadena, direccion, tipo, producto_id, producto_nombre, producto_marca, presentacion, precio_lista, precio_promo1, precio_promo2, rubro)
    VALUES (@fecha, @cadena, @direccion, @tipo, @producto_id, @producto_nombre, @producto_marca, @presentacion, @precio_lista, @precio_promo1, @precio_promo2, @rubro)
    ON CONFLICT(fecha, cadena, direccion, producto_id) DO UPDATE SET
      precio_lista=excluded.precio_lista,
      precio_promo1=excluded.precio_promo1,
      precio_promo2=excluded.precio_promo2,
      rubro=excluded.rubro
  `);

  let matched = 0;
  let sinProductoId = 0;
  let sinPrecioLista = 0;
  let columnasVerificadas = false;
  const sucursalesEncontradas = new Set(); // "cadena|direccion" que SÍ aparecieron en sucursales.csv
  const filasPorSucursal = new Map(); // "cadena|direccion" -> cantidad de filas guardadas

  for (const entry of comercioEntries) {
    try {
      const inner = new AdmZip(entry.getData());

      const comercioRows = parseCsvEntry(inner, 'comercio.csv');
      if (!comercioRows || !comercioRows.length) continue;
      const bandera = pickColumn(comercioRows[0], COLUMNS.comercio.bandera) || '';
      const cadenaBandera = banderasTipo.find((b) => bandCoincideConCadena(bandera, b));
      if (!cadenaBandera) continue; // no es ninguna de las cadenas trackeadas

      const sucursalesDeCadena = sucursalesDeTipo.filter((s) => s.bandera === cadenaBandera);
      const sucursalRows = parseCsvEntry(inner, 'sucursales.csv') || [];
      const productoRows = parseCsvEntry(inner, 'productos.csv') || [];

      if (!columnasVerificadas && sucursalRows.length && productoRows.length) {
        verificarColumnas(tipo, Object.keys(sucursalRows[0]), Object.keys(productoRows[0]));
        columnasVerificadas = true;
      }

      const sucursalesMatcheadas = new Map(); // id_sucursal (SEPA) -> config de sucursal trackeada
      for (const row of sucursalRows) {
        const s = matchTrackedSucursal(row, sucursalesDeCadena);
        if (s) {
          sucursalesMatcheadas.set(pickColumn(row, COLUMNS.sucursal.idSucursal), s);
          sucursalesEncontradas.add(`${s.cadena}|${s.direccion}`);
        }
      }
      if (!sucursalesMatcheadas.size) continue; // esta cadena reportó, pero ninguna sucursal es de Viedma

      const tx = db.transaction((rows) => {
        for (const row of rows) {
          const idSucursal = pickColumn(row, COLUMNS.producto.idSucursal);
          const sucursal = sucursalesMatcheadas.get(idSucursal);
          if (!sucursal) continue;
          matched++;
          const key = `${sucursal.cadena}|${sucursal.direccion}`;
          filasPorSucursal.set(key, (filasPorSucursal.get(key) || 0) + 1);
          const productoId = pickColumn(row, COLUMNS.producto.productoId);
          const precioLista = parseFloat(pickColumn(row, COLUMNS.producto.precioLista)) || null;
          if (productoId == null) sinProductoId++;
          if (precioLista == null) sinPrecioLista++;
          const productoNombre = pickColumn(row, COLUMNS.producto.productoNombre);
          const productoMarca = pickColumn(row, COLUMNS.producto.productoMarca);
          insert.run({
            fecha,
            cadena: sucursal.cadena,
            direccion: sucursal.direccion,
            tipo,
            producto_id: productoId,
            producto_nombre: productoNombre,
            producto_marca: productoMarca,
            presentacion: pickColumn(row, COLUMNS.producto.presentacion),
            precio_lista: precioLista,
            precio_promo1: parseFloat(pickColumn(row, COLUMNS.producto.precioPromo1)) || null,
            precio_promo2: parseFloat(pickColumn(row, COLUMNS.producto.precioPromo2)) || null,
            rubro: clasificarRubro(productoNombre, productoMarca),
          });
        }
      });
      tx(productoRows);
    } catch (err) {
      // Un comercio con datos corruptos/inesperados no debe tirar abajo el
      // resto del tipo - son ~18-20 comercios independientes por día.
      console.warn(`[${tipo}] ⚠️  Comercio "${entry.entryName}" falló al procesar (se omite): ${err.message}`);
    }
  }

  console.log(`[${tipo}] Guardadas/actualizadas ${matched} filas de Viedma.`);
  for (const s of sucursalesDeTipo) {
    const key = `${s.cadena}|${s.direccion}`;
    console.log(`[${tipo}]   - ${s.cadena} - ${s.direccion}: ${filasPorSucursal.get(key) || 0} filas`);
  }
  if (sinProductoId > 0) {
    console.warn(`[${tipo}] ⚠️  ${sinProductoId} de ${matched} fila(s) sin producto_id - revisá COLUMNS.producto.productoId.`);
  }
  if (sinPrecioLista > 0) {
    console.warn(`[${tipo}] ⚠️  ${sinPrecioLista} de ${matched} fila(s) sin precio_lista - revisá COLUMNS.producto.precioLista.`);
  }
  for (const s of sucursalesDeTipo) {
    if (!sucursalesEncontradas.has(`${s.cadena}|${s.direccion}`)) {
      const msg = `"${s.cadena} - ${s.direccion}" no apareció en el dump de hoy - revisá bandera/dirección en config.js.`;
      console.warn(`[${tipo}] ⚠️  ${msg}`);
      avisos.push(`[${tipo}] ${msg}`);
    }
  }
}

async function notificarSiHaceFalta(resultados) {
  if (!webhookUrl) return;
  const fallidos = resultados.filter((r) => !r.ok);
  if (!fallidos.length && !avisos.length) return; // corrida limpia - no molestar

  const lineas = [
    ...fallidos.map((r) => `❌ [${r.tipo}] falló: ${r.error}`),
    ...avisos.map((a) => `⚠️ ${a}`),
  ];
  const contenido = `**Precios Viedma - sync ${fallidos.length ? 'con errores' : 'con avisos'}**\n${lineas.join('\n')}`;

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: contenido }),
    });
  } catch (err) {
    // No queremos que un webhook caído tire abajo el exit code del sync -
    // los datos ya se guardaron, esto es solo la notificación.
    console.error('No pude mandar la notificación webhook:', err.message);
  }
}

async function main() {
  const resultados = [];
  for (const tipo of ['minorista', 'mayorista']) {
    try {
      await syncTipo(tipo);
      resultados.push({ tipo, ok: true });
    } catch (err) {
      // No abortar el otro tipo por esto: minorista y mayorista son fuentes
      // independientes (CSVs y endpoints CKAN distintos), así que una falla
      // en uno (SEPA caído, zip corrupto, etc.) no debería dejar sin sincronizar
      // al otro que sí está disponible.
      console.error(`[${tipo}] ❌ Falló el sync:`, err.message);
      resultados.push({ tipo, ok: false, error: err.message });
    }
  }

  const fallidos = resultados.filter((r) => !r.ok);
  if (fallidos.length > 0) {
    console.error(`\n⚠️  Sync terminado con errores en: ${fallidos.map((r) => r.tipo).join(', ')}.`);
  } else {
    console.log('\nListo ✅');
  }
  await notificarSiHaceFalta(resultados);
  // El exit code sigue reflejando si hubo AL MENOS un fallo, para que un cron
  // o GitHub Action pueda alertar - aunque el otro tipo sí haya sincronizado.
  return fallidos.length === 0;
}

// Solo corre main() si el archivo se ejecuta directamente (`node
// server/sync.js` / `npm run sync`), no cuando otro módulo lo requiere
// (ej. los tests de server/sync.test.js) - un require() sin este guard
// dispararía un sync completo contra la red real, algo que ya pasó una vez
// sin querer y colgó la máquina por memoria (ver ROADMAP Fase 7, nota de
// verificación pendiente).
if (require.main === module) {
  main()
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((err) => {
      // Esto solo debería dispararse por un error fuera del loop de syncTipo
      // (ej. falla al inicializar la conexión a la DB).
      console.error('Error inesperado en sync:', err);
      process.exit(1);
    });
}

module.exports = { parseCsvTexto, pickColumn, bandCoincideConCadena, matchTrackedSucursal, fechaDelDataset, COLUMNS };
