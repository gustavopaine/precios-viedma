// Corre `sync.js` + `check-alertas.js` una vez por día DENTRO del mismo
// proceso del server desplegado, contra su volumen persistente (Fly.io -
// ver Fase 5 del ROADMAP). Reemplaza al cron de GitHub Actions, que quedó
// inviable cuando `precios.db` se sacó del repo (ver nota en
// .github/workflows/sync.yml) - un runner de Actions no tiene disco
// persistente entre corridas, así que `seguidos` (Fase 10) se perdería.
//
// Deliberadamente NO se activa con un simple setInterval de 24hs: si el
// proceso se reinicia (deploy, crash, restart de Fly.io) más de una vez en
// el día, un timer relativo perdería la cuenta. En cambio, chequea cada
// hora si "hoy" (fecha UTC) ya corrió, usando la tabla `sync_runs` como
// bandera persistente - sobrevive reinicios del proceso.
const { execFile } = require('child_process');
const path = require('path');
const db = require('./db');

const HORA_UTC_OBJETIVO = 11; // ~08:00 Viedma (UTC-3), igual que el cron viejo de Actions
const CHEQUEO_CADA_MS = 60 * 60 * 1000;

db.exec('CREATE TABLE IF NOT EXISTS sync_runs (fecha TEXT PRIMARY KEY, corrido_en TEXT NOT NULL)');

function hoyUTC() {
  return new Date().toISOString().slice(0, 10);
}

function yaCorrioHoy() {
  return !!db.prepare('SELECT 1 FROM sync_runs WHERE fecha = ?').get(hoyUTC());
}

function marcarCorridoHoy() {
  db.prepare('INSERT OR IGNORE INTO sync_runs (fecha, corrido_en) VALUES (?, ?)').run(hoyUTC(), new Date().toISOString());
}

function correrScript(script) {
  return new Promise((resolve) => {
    execFile('node', [path.join(__dirname, script)], { cwd: path.join(__dirname, '..') }, (err, stdout, stderr) => {
      if (stdout) console.log(stdout.trim());
      if (stderr) console.error(stderr.trim());
      if (err) console.error(`[scheduler] ${script} terminó con error:`, err.message);
      resolve();
    });
  });
}

async function chequearYCorrer() {
  if (new Date().getUTCHours() < HORA_UTC_OBJETIVO || yaCorrioHoy()) return;

  console.log('[scheduler] Corriendo sync diario...');
  await correrScript('sync.js');
  await correrScript('check-alertas.js');
  marcarCorridoHoy();
  console.log('[scheduler] Sync diario terminado.');
}

function iniciar() {
  chequearYCorrer(); // por si el proceso arrancó después de la hora objetivo y hoy todavía no corrió
  setInterval(chequearYCorrer, CHEQUEO_CADA_MS);
  console.log('[scheduler] Activado - chequea cada hora si corresponde sincronizar.');
}

module.exports = { iniciar, yaCorrioHoy, marcarCorridoHoy };
