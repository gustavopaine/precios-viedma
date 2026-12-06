// Descargas desde sitios de terceros (tiendas online, OpenStreetMap,
// Precios Testigos) con las precauciones de un buen vecino de la web:
//
// - Solo https/http a hosts públicos: nunca a la red local ni a la propia
//   máquina (las URLs de tiendas las puede sugerir cualquiera, así que se
//   valida cada salto de redirección contra IPs privadas: anti-SSRF).
// - Respeta robots.txt.
// - Se identifica con un User-Agent propio y espera entre pedidos al mismo
//   sitio para no cargarlo.
// - Tope de tamaño y de tiempo por respuesta.
const dns = require('dns').promises;
const net = require('net');
const fetch = require('node-fetch');

const UA = process.env.BOT_USER_AGENT || 'PreciosViedmaBot/2.6 (comparador de precios comunitario; +https://github.com/gustavopaine/precios-viedma)';
const PAUSA_MS = Number(process.env.BOT_PAUSA_MS ?? 1500);
const TIMEOUT_MS = 25_000;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECCIONES = 4;

function ipPrivada(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  const x = ip.toLowerCase();
  if (x.startsWith('::ffff:')) return ipPrivada(x.slice(7));
  return x === '::' || x === '::1' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb') || x.startsWith('ff');
}

// Normaliza y valida una URL que sugirió un usuario. Devuelve URL o lanza.
function normalizarUrl(texto) {
  let s = String(texto || '').trim();
  if (!s) throw new Error('Falta la dirección web');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error('La dirección web no es válida');
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('La dirección tiene que empezar con https://');
  if (u.username || u.password) throw new Error('La dirección web no es válida');
  u.hash = '';
  if (process.env.RED_PERMITIR_LOCAL === '1') return u; // solo para tests
  if (u.port && !['80', '443'].includes(u.port)) throw new Error('La dirección web no es válida');
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost' || net.isIP(host.replace(/^\[|\]$/g, ''))) {
    throw new Error('La dirección web no es válida');
  }
  u.hash = '';
  return u;
}

async function hostPublico(hostname) {
  if (process.env.RED_PERMITIR_LOCAL === '1') return; // solo para tests
  const ips = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!ips.length || ips.some((x) => ipPrivada(x.address))) throw new Error(`${hostname} no es un sitio público`);
}

const ultimoPedido = new Map(); // host -> timestamp
async function esperarTurno(host) {
  const espera = (ultimoPedido.get(host) || 0) + PAUSA_MS - Date.now();
  if (espera > 0) await new Promise((r) => setTimeout(r, espera));
  ultimoPedido.set(host, Date.now());
}

// GET con validación de cada redirección. Devuelve { status, url, headers, texto }.
async function traer(url, { aceptar = 'text/html,application/json;q=0.9,*/*;q=0.5', metodo = 'GET', cuerpo, headers = {}, binario = false, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
  let actual = url instanceof URL ? url : normalizarUrl(url);
  for (let salto = 0; salto <= MAX_REDIRECCIONES; salto++) {
    await hostPublico(actual.hostname);
    await esperarTurno(actual.host);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(actual.href, {
        method: metodo,
        body: cuerpo,
        redirect: 'manual',
        signal: ctrl.signal,
        size: maxBytes,
        compress: true,
        headers: { 'User-Agent': UA, Accept: aceptar, 'Accept-Language': 'es-AR,es;q=0.9', ...headers },
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const destino = res.headers.get('location');
        if (!destino) throw new Error('Redirección sin destino');
        actual = normalizarUrl(new URL(destino, actual).href);
        continue;
      }
      const datos = binario ? await res.buffer() : await res.text();
      clearTimeout(t);
      return { status: res.status, url: actual, headers: res.headers, [binario ? 'buffer' : 'texto']: datos };
    } catch (e) {
      if (e.name === 'AbortError') throw new Error(`${actual.hostname} tardó más de ${Math.round(timeoutMs / 1000)} segundos en responder`);
      throw e;
    } finally {
      clearTimeout(t);
    }
  }
  throw new Error('Demasiadas redirecciones');
}

async function traerJson(url, opciones) {
  const r = await traer(url, { aceptar: 'application/json', ...opciones });
  if (r.status !== 200) return { ...r, json: null };
  try {
    return { ...r, json: JSON.parse(r.texto) };
  } catch {
    return { ...r, json: null };
  }
}

// ── robots.txt ──
function reglasRobots(texto, ua = 'PreciosViedmaBot') {
  const grupos = [];
  let actual = null;
  let ultimaFueAgente = false;
  for (const crudo of String(texto || '').split(/\r?\n/)) {
    const linea = crudo.replace(/#.*/, '').trim();
    const m = linea.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const campo = m[1].toLowerCase();
    const valor = m[2].trim();
    if (campo === 'user-agent') {
      if (!ultimaFueAgente) grupos.push((actual = { agentes: [], reglas: [] }));
      actual.agentes.push(valor.toLowerCase());
      ultimaFueAgente = true;
    } else {
      ultimaFueAgente = false;
      if (!actual) continue;
      if (campo === 'disallow' || campo === 'allow') actual.reglas.push({ permitir: campo === 'allow', ruta: valor });
    }
  }
  const nuestro = ua.toLowerCase();
  const propio = grupos.filter((g) => g.agentes.some((a) => a !== '*' && nuestro.includes(a)));
  const elegidos = propio.length ? propio : grupos.filter((g) => g.agentes.includes('*'));
  return elegidos.flatMap((g) => g.reglas).filter((r) => r.ruta || r.permitir === false);
}

function coincideRuta(patron, ruta) {
  if (!patron) return false;
  const re = new RegExp(`^${patron.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$|\$$/, '$')}`);
  return re.test(ruta);
}

// Regla más específica gana (la más larga); a igual largo, Allow.
function permitidoPorRobots(reglas, ruta) {
  let mejor = null;
  for (const r of reglas) {
    if (!r.ruta) continue; // "Disallow:" vacío = permite todo
    if (coincideRuta(r.ruta, ruta) && (!mejor || r.ruta.length > mejor.ruta.length || (r.ruta.length === mejor.ruta.length && r.permitir))) mejor = r;
  }
  return !mejor || mejor.permitir;
}

const cacheRobots = new Map();
async function robotsPermite(url) {
  const u = url instanceof URL ? url : normalizarUrl(url);
  let reglas = cacheRobots.get(u.origin);
  if (!reglas) {
    try {
      const r = await traer(new URL('/robots.txt', u.origin), { aceptar: 'text/plain' });
      reglas = r.status === 200 ? reglasRobots(r.texto) : [];
    } catch {
      reglas = [];
    }
    cacheRobots.set(u.origin, reglas);
  }
  return permitidoPorRobots(reglas, `${u.pathname}${u.search}`);
}

module.exports = { traer, traerJson, normalizarUrl, ipPrivada, reglasRobots, permitidoPorRobots, robotsPermite, UA };
