// Lista TODAS las sucursales que informan al SEPA en las localidades
// indicadas, para saber qué cadenas cargar en server/config.js.
// Solo lee comercio.csv y sucursales.csv de cada cadena (no los precios),
// así que es rápido una vez descargado el zip.
//
//   node scripts/descubrir-sucursales.js
//   node scripts/descubrir-sucursales.js --archivo sepa.zip
//   node scripts/descubrir-sucursales.js --localidades "VIEDMA,PATAGONES,GRUTAS,SAN ANTONIO"
//
// El resultado se muestra en pantalla y se guarda en sucursales-encontradas.csv
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../server/config');
const { normalizarTexto } = require('../server/precio');
const {
  getLatestResourceUrl,
  descargarAArchivo,
  abrirZip,
  listarEntradas,
  leerEntradaTexto,
  streamDeEntrada,
  buscarEntrada,
  parseCsvTexto,
  pickColumn,
  COLUMNS,
} = require('../server/sync');
const { pipeline } = require('stream/promises');

function args() {
  const a = { archivo: null, tipos: ['minorista', 'mayorista'], localidades: ['VIEDMA', 'PATAGONES', 'GRUTAS', 'SAN ANTONIO'] };
  const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '--archivo') {
      a.archivo = v[++i];
      a.tipos = ['minorista'];
    } else if (v[i] === '--localidades') a.localidades = v[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (v[i] === '--tipo') a.tipos = [v[++i]];
  }
  a.localidades = a.localidades.map(normalizarTexto);
  return a;
}

async function revisarZip(ruta, tipo, localidades, salida) {
  const outer = await abrirZip(ruta);
  try {
    const entradas = (await listarEntradas(outer)).filter((e) => e.fileName.toLowerCase().endsWith('.zip'));
    console.log(`[${tipo}] Revisando ${entradas.length} comercios...`);
    for (const entry of entradas) {
      const tmp = path.join(os.tmpdir(), `sepa-desc-${process.pid}-${Math.random().toString(36).slice(2)}.zip`);
      try {
        await pipeline(await streamDeEntrada(outer, entry), fs.createWriteStream(tmp));
        const zip = await abrirZip(tmp);
        try {
          const es = await listarEntradas(zip);
          const eCom = buscarEntrada(es, 'comercio.csv');
          const eSuc = buscarEntrada(es, 'sucursales.csv');
          if (!eCom || !eSuc) continue;
          const com = parseCsvTexto(await leerEntradaTexto(zip, eCom))[0] || {};
          const bandera = pickColumn(com, COLUMNS.comercio.bandera) || '?';
          for (const s of parseCsvTexto(await leerEntradaTexto(zip, eSuc))) {
            const loc = normalizarTexto(pickColumn(s, COLUMNS.sucursal.localidad));
            if (!localidades.some((l) => loc.includes(l))) continue;
            salida.push({
              tipo,
              bandera,
              localidad: pickColumn(s, COLUMNS.sucursal.localidad),
              calle: pickColumn(s, COLUMNS.sucursal.calle),
              numero: pickColumn(s, COLUMNS.sucursal.numero),
              id_sucursal: pickColumn(s, COLUMNS.sucursal.idSucursal),
              nombre: s.sucursales_nombre || '',
            });
          }
        } finally {
          zip.close();
        }
      } catch (err) {
        console.warn(`  (se omite ${entry.fileName}: ${err.message})`);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
  } finally {
    outer.close();
  }
}

async function main() {
  const { archivo, tipos, localidades } = args();
  console.log(`Buscando sucursales en: ${localidades.join(', ')}\n`);
  const salida = [];
  for (const tipo of tipos) {
    if (archivo) {
      await revisarZip(archivo, tipo, localidades, salida);
      continue;
    }
    const tmp = path.join(os.tmpdir(), `sepa-desc-${tipo}-${Date.now()}.zip`);
    try {
      const url = await getLatestResourceUrl(config.ckan[tipo]);
      console.log(`[${tipo}] Descargando ${url}`);
      await descargarAArchivo(url, tmp);
      await revisarZip(tmp, tipo, localidades, salida);
    } catch (err) {
      console.error(`[${tipo}] No pude revisar: ${err.message}`);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  for (const s of salida) s.localidad = normalizarTexto(s.localidad);
  salida.sort((a, b) => a.localidad.localeCompare(b.localidad) || a.bandera.localeCompare(b.bandera));
  console.log(`\nEncontradas ${salida.length} sucursales:\n`);
  let loc = null;
  for (const s of salida) {
    if (s.localidad !== loc) {
      loc = s.localidad;
      console.log(`\n${loc}`);
    }
    console.log(`  ${s.bandera.padEnd(28)} ${`${s.calle || ''} ${s.numero || ''}`.trim().padEnd(36)} (${s.tipo}, id ${s.id_sucursal})`);
  }
  const csv = ['tipo,bandera,localidad,calle,numero,id_sucursal,nombre', ...salida.map((s) => [s.tipo, s.bandera, s.localidad, s.calle, s.numero, s.id_sucursal, s.nombre].map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))];
  fs.writeFileSync('sucursales-encontradas.csv', '﻿' + csv.join('\n'));
  console.log('\nGuardado en sucursales-encontradas.csv');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
