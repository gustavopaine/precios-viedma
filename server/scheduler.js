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
const fetch = require('node-fetch');
const db = require('./db');

const HORA_UTC_OBJETIVO = Number(process.env.SYNC_HORA_UTC) || 11; // ~08:00 Viedma (UTC-3)
const HORA_UTC_ALERTA_ATRASO = Math.min(HORA_UTC_OBJETIVO + 4, 23); // margen antes de avisar que el sync no corrió
const CHEQUEO_CADA_MS = 15 * 60 * 1000; // cada 15 min (antes 1h): reintenta antes si SEPA publica tarde
const TIMEOUT_SCRIPT_MS = 50 * 60 * 1000;
let corriendo = false; // evita dos syncs simultáneos si uno tarda más que el intervalo
let intervalo = null;
// sync_runs ya se crea en db.js (también la usa Fase 16 para detectar atrasos)

function hoyUTC() {
  return new Date().toISOString().slice(0, 10);
}

function yaCorrioHoy() {
  return !!db.prepare('SELECT 1 FROM sync_runs WHERE fecha = ?').get(hoyUTC());
}

function marcarCorridoHoy() {
  db.prepare('INSERT OR IGNORE INTO sync_runs (fecha, corrido_en) VALUES (?, ?)').run(hoyUTC(), new Date().toISOString());
}

// Devuelve si el script terminó OK (exit code 0) - importante para no
// marcar el día como "ya corrido" si sync.js en realidad falló (si no, el
// scheduler nunca reintentaría en la próxima hora, y avisarSiAtrasado()
// tampoco se dispararía nunca porque yaCorrioHoy() diría que sí corrió).
function correrScript(script) {
  return new Promise((resolve) => {
    const opciones = { cwd: path.join(__dirname, '..'), maxBuffer: 20 * 1024 * 1024, timeout: TIMEOUT_SCRIPT_MS, env: process.env };
    execFile(process.execPath, [path.join(__dirname, script)], opciones, (err, stdout, stderr) => {
      if (stdout) console.log(stdout.trim());
      if (stderr) console.error(stderr.trim());
      if (err) console.error(`[scheduler] ${script} terminó con error:`, err.message);
      resolve(!err);
    });
  });
}

// Fase 16: si pasaron varias horas de margen desde la hora objetivo y el
// sync de hoy TODAVÍA no corrió (osea, viene fallando en cada reintento
// horario), avisa por el mismo webhook que ya usa sync.js - así no hace
// falta revisar logs de Fly.io a mano para notar que algo está roto. Solo
// detecta "el proceso está vivo pero el sync no cierra nunca" - si el
// proceso entero se cae, nada de este código corre para avisar de eso
// (haría falta un monitor externo, fuera del alcance de esta fase).
async function avisarSiAtrasado() {
  const webhookUrl = process.env.SYNC_WEBHOOK_URL;
  if (!webhookUrl) return;
  if (new Date().getUTCHours() < HORA_UTC_ALERTA_ATRASO || yaCorrioHoy()) return;
  if (db.prepare('SELECT 1 FROM alertas_infra_enviadas WHERE fecha = ?').get(hoyUTC())) return;

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `⚠️ **Precios Viedma**: el sync de hoy (${hoyUTC()}) todavía no corrió pasadas las ${HORA_UTC_ALERTA_ATRASO}:00 UTC - revisar el server desplegado.` }),
    });
    db.prepare('INSERT OR IGNORE INTO alertas_infra_enviadas (fecha, enviado_en) VALUES (?, ?)').run(hoyUTC(), new Date().toISOString());
  } catch (err) {
    console.error('[scheduler] No pude mandar el aviso de atraso:', err.message);
  }
}

async function chequearYCorrer() {
  if (corriendo) return;
  corriendo = true;
  try {
    await chequearYCorrerSinLock();
  } catch (err) {
    console.error('[scheduler] Error inesperado:', err);
  } finally {
    corriendo = false;
  }
}

async function chequearYCorrerSinLock() {
  if (yaCorrioHoy()) return;
  if (new Date().getUTCHours() < HORA_UTC_OBJETIVO) return;

  console.log('[scheduler] Corriendo sync diario...');
  const syncOk = await correrScript('sync.js');
  await correrScript('check-alertas.js'); // corre igual aunque el sync haya fallado - puede haber datos de días anteriores para chequear
  // Comercios con web y Precios Testigos (v2.6). Sus fallas no frenan el sync:
  // cada tienda guarda su propio estado de error.
  if (process.env.TIENDAS_DESACTIVADAS !== '1') {
    const sinDirectorio = !db.prepare("SELECT 1 FROM comercios WHERE origen = 'osm' LIMIT 1").get();
    if (sinDirectorio || new Date().getUTCDay() === 1) await correrScript('directorio.js'); // los lunes
    await correrScript('tiendas.js');
  }
  await correrScript('testigos.js');
  if (syncOk) {
    marcarCorridoHoy();
    console.log('[scheduler] Sync diario terminado.');
  } else {
    console.error('[scheduler] El sync falló - se reintenta en la próxima hora en vez de marcar el día como corrido.');
    await avisarSiAtrasado();
  }
}

function iniciar() {
  // Pequeña demora para no competir con el arranque del server.
  setTimeout(chequearYCorrer, 30_000).unref();
  intervalo = setInterval(chequearYCorrer, CHEQUEO_CADA_MS);
  console.log(`[scheduler] Activado - sync diario desde las ${HORA_UTC_OBJETIVO}:00 UTC, chequeo cada 15 min.`);
}

function detener() {
  if (intervalo) clearInterval(intervalo);
  intervalo = null;
}

module.exports = { iniciar, detener, yaCorrioHoy, marcarCorridoHoy };
