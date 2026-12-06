// Exporta los comercios del directorio a un CSV para buscarles web y redes
// sociales, y vuelve a cargar ese CSV completado.
//
//   npm run redes -- exportar                       -> comercios-para-redes.csv
//   npm run redes -- exportar --rubros "Ropa y calzado,Ferretería y construcción"
//   npm run redes -- importar comercios-redes.csv
//
// Columnas del CSV de importación (separado por ; o ,):
//   id;nombre;web;instagram;facebook;tiktok;telefono
// Solo completa lo que falta: no pisa datos que ya tenía el comercio.
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const db = require('../server/db');
const red = require('../server/red');

function csvCampo(v) {
  const s = v == null ? '' : String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportar(args) {
  const i = args.indexOf('--rubros');
  const rubros = i >= 0 ? args[i + 1].split(',').map((x) => x.trim()).filter(Boolean) : null;
  const cond = ["COALESCE(origen, '') <> 'testigo'", 'sepa = 0'];
  const params = [];
  if (rubros) {
    cond.push(`rubro IN (${rubros.map(() => '?').join(',')})`);
    params.push(...rubros);
  }
  const filas = db
    .prepare(`SELECT id, nombre, rubro, ciudad, direccion, telefono, web, instagram, facebook, tiktok FROM comercios WHERE ${cond.join(' AND ')} ORDER BY rubro, ciudad, nombre`)
    .all(...params);
  const cols = ['id', 'nombre', 'rubro', 'ciudad', 'direccion', 'telefono', 'web', 'instagram', 'facebook', 'tiktok'];
  const salida = path.resolve('comercios-para-redes.csv');
  // BOM para que Excel abra bien las tildes.
  fs.writeFileSync(salida, `﻿${[cols.join(';'), ...filas.map((f) => cols.map((c) => csvCampo(f[c])).join(';'))].join('\r\n')}\r\n`, 'utf8');
  const porRubro = {};
  for (const f of filas) porRubro[f.rubro || 'Sin rubro'] = (porRubro[f.rubro || 'Sin rubro'] || 0) + 1;
  console.log(`${filas.length} comercios exportados a ${salida}`);
  for (const [r, n] of Object.entries(porRubro).sort((a, b) => b[1] - a[1])) console.log(`  ${r}: ${n}`);
}

function parsearCsv(texto) {
  const t = texto.replace(/^﻿/, '');
  const sep = (t.split(/\r?\n/)[0].match(/;/g) || []).length >= (t.split(/\r?\n/)[0].match(/,/g) || []).length ? ';' : ',';
  const filas = [];
  let fila = [];
  let campo = '';
  let comillas = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (comillas) {
      if (ch === '"' && t[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (ch === '"') comillas = false;
      else campo += ch;
    } else if (ch === '"') comillas = true;
    else if (ch === sep) {
      fila.push(campo);
      campo = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      fila.push(campo);
      filas.push(fila);
      fila = [];
      campo = '';
    } else campo += ch;
  }
  if (campo || fila.length) {
    fila.push(campo);
    filas.push(fila);
  }
  const [enc, ...resto] = filas.filter((f) => f.some((x) => x.trim()));
  const cols = enc.map((c) => c.trim().toLowerCase());
  return resto.map((f) => Object.fromEntries(cols.map((c, j) => [c, (f[j] || '').trim()])));
}

// Normaliza cada red a lo que guarda la base.
const usuario = (v, dominio) => {
  if (!v || /^(-|no|ninguno|n\/a)$/i.test(v)) return null;
  const s = v.replace(new RegExp(`^https?://(www\\.|m\\.)?${dominio}/`, 'i'), '').replace(/^@/, '').split(/[?#]/)[0].replace(/\/+$/, '');
  return s || null;
};
function normalizar(f) {
  const ig = usuario(f.instagram, 'instagram\\.com')?.split('/')[0];
  const fb = usuario(f.facebook, '(facebook|fb)\\.com');
  const tt = usuario(f.tiktok, 'tiktok\\.com')?.replace(/^@/, '').split('/')[0];
  let web = null;
  if (f.web && !/^(-|no|ninguno|n\/a)$/i.test(f.web)) {
    try {
      web = red.normalizarUrl(f.web).href;
    } catch {
      web = null;
    }
  }
  return {
    web,
    instagram: ig && /^[A-Za-z0-9._]{1,30}$/.test(ig) ? ig : null,
    facebook: fb && /^[A-Za-z0-9.\-_/%]{2,120}$/.test(fb) ? fb : null,
    tiktok: tt && /^[A-Za-z0-9._]{2,24}$/.test(tt) ? tt : null,
    telefono: f.telefono ? f.telefono.slice(0, 40) : null,
  };
}

function importar(archivo) {
  const filas = parsearCsv(fs.readFileSync(archivo, 'utf8'));
  const upd = db.prepare(
    `UPDATE comercios SET web = COALESCE(web, ?), instagram = COALESCE(instagram, ?), facebook = COALESCE(facebook, ?), tiktok = COALESCE(tiktok, ?),
       telefono = COALESCE(telefono, ?), redes_revisado = ? WHERE id = ?`
  );
  let cargados = 0;
  let sinCambios = 0;
  const hoy = new Date().toISOString().slice(0, 10);
  db.transaction(() => {
    for (const f of filas) {
      const id = Number(f.id);
      if (!Number.isInteger(id)) continue;
      const n = normalizar(f);
      const algo = Object.values(n).some(Boolean);
      const r = upd.run(n.web, n.instagram, n.facebook, n.tiktok, n.telefono, hoy, id);
      if (r.changes && algo) cargados++;
      else sinCambios++;
    }
  })();
  console.log(`Listo: ${cargados} comercios con web o redes cargadas, ${sinCambios} sin datos nuevos.`);
  console.log('Las webs nuevas se revisan en el próximo «npm run tiendas» para ver si son tiendas online.');
}

module.exports = { parsearCsv, normalizar };

if (require.main === module) {
  const [accion, ...args] = process.argv.slice(2);
  if (accion === 'exportar') exportar(args);
  else if (accion === 'importar' && args[0]) importar(args[0]);
  else console.log('Uso: npm run redes -- exportar [--rubros "Ropa y calzado,..."]  |  npm run redes -- importar archivo.csv');
}
