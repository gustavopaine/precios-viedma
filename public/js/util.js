// Utilidades compartidas por las páginas.

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const fmtPesos = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtEntero = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });

export function pesos(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  return `$${fmtPesos.format(n)}`;
}

// Precio "de etiqueta": entero grande + centavos chicos.
export function precioEtiqueta(n) {
  if (n == null || !Number.isFinite(n)) return '<span class="p-ent">—</span>';
  const [ent, dec] = fmtPesos.format(n).split(',');
  return `<span class="p-sig">$</span><span class="p-ent">${ent}</span><span class="p-dec">,${dec}</span>`;
}

export function entero(n) {
  return fmtEntero.format(n);
}

export function pct(n, decimales = 0) {
  return `${n.toLocaleString('es-AR', { maximumFractionDigits: decimales, minimumFractionDigits: decimales })}%`;
}

export function fechaCorta(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}${y !== String(new Date().getFullYear()) ? `/${y.slice(2)}` : ''}`;
}

export function fechaLarga(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
}

export function diasEntre(a, b) {
  return Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
}

export function capitalizar(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/(^|[\s(/-])([a-záéíóúñü])/g, (m, p, l) => p + l.toUpperCase())
    .replace(/\b(\d+)\s?(Gr|Grs|G|Kg|Cc|Ml|Lt|L|Un|Uni|Cm|Mt|M)\b/g, (m, n, u) => `${n} ${u.toLowerCase()}`)
    .replace(/\bX\b/g, 'x');
}

// "LLEVANDO 2, EL 2DO AL 50%" -> "Llevando 2, el 2do al 50%"
export function oracion(s) {
  const t = String(s || '').trim().toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export class ErrorApi extends Error {
  constructor(msg, status) {
    super(msg);
    this.status = status;
  }
}

// fetch JSON con timeout, mensaje de error claro y abort opcional.
export async function api(url, { method = 'GET', body, headers = {}, signal, timeout = 15000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), timeout);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(signal.reason), { once: true });
  try {
    const res = await fetch(url, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const datos = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    if (!res.ok) throw new ErrorApi(datos?.error || `El servidor respondió ${res.status}`, res.status);
    return datos;
  } catch (err) {
    if (err.name === 'AbortError' && signal?.aborted) throw err;
    if (err.name === 'AbortError' || err.name === 'TimeoutError') throw new ErrorApi('El servidor tardó demasiado en responder. Probá de nuevo.', 0);
    if (err instanceof TypeError) throw new ErrorApi('No hay conexión con el servidor. Revisá tu internet.', 0);
    throw err;
  } finally {
    clearTimeout(t);
  }
}

export function guardar(clave, valor) {
  try {
    localStorage.setItem(clave, JSON.stringify(valor));
  } catch {
    /* modo privado o cuota llena: sigue en memoria */
  }
}

export function leer(clave, def) {
  try {
    const v = localStorage.getItem(clave);
    return v == null ? def : JSON.parse(v);
  } catch {
    return def;
  }
}

// Gráfico de líneas SVG accesible (una serie por sucursal/cadena).
export function graficoLineas(series, { alto = 180, formato = pesos, etiquetaX = fechaCorta, ancho = Math.min(640, Math.max(340, (window.innerWidth || 640) - 48)) } = {}) {
  const puntos = series.flatMap((s) => s.puntos);
  if (!puntos.length) return '';
  const fechas = [...new Set(puntos.map((p) => p.x))].sort();
  if (fechas.length < 2) return '';
  const ys = puntos.map((p) => p.y);
  let min = Math.min(...ys);
  let max = Math.max(...ys);
  const margen = (max - min) * 0.12 || max * 0.05 || 1;
  min -= margen;
  max += margen;
  const W = ancho;
  const H = alto;
  const izq = 64;
  const der = 12;
  const arr = 10;
  const abj = 26;
  const x = (f) => izq + (fechas.indexOf(f) / (fechas.length - 1)) * (W - izq - der);
  const y = (v) => arr + (1 - (v - min) / (max - min)) * (H - arr - abj);

  const ticksY = [0, 0.5, 1].map((t) => min + (max - min) * t);
  const grid = ticksY
    .map((v) => `<line x1="${izq}" x2="${W - der}" y1="${y(v)}" y2="${y(v)}" class="g-grid"/><text x="${izq - 8}" y="${y(v) + 4}" class="g-eje" text-anchor="end">${esc(formato(v).replace(/,\d+$/, ''))}</text>`)
    .join('');
  const paso = Math.max(1, Math.ceil(fechas.length / 6));
  const ticksX = fechas
    .filter((_, i) => i % paso === 0 || i === fechas.length - 1)
    .map((f) => `<text x="${x(f)}" y="${H - 6}" class="g-eje" text-anchor="middle">${esc(etiquetaX(f))}</text>`)
    .join('');

  const lineas = series
    .map((s, i) => {
      const ps = s.puntos.slice().sort((a, b) => a.x.localeCompare(b.x));
      if (!ps.length) return '';
      const d = ps.map((p, j) => `${j ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`).join('');
      const ult = ps[ps.length - 1];
      const dots = ps
        .map((p) => `<circle cx="${x(p.x).toFixed(1)}" cy="${y(p.y).toFixed(1)}" r="3" class="g-dot"><title>${esc(s.nombre)}, ${esc(etiquetaX(p.x))}: ${esc(formato(p.y))}</title></circle>`)
        .join('');
      return `<g class="g-serie s${i % 6}"><path d="${d}" class="g-linea"/>${ps.length <= 40 ? dots : `<circle cx="${x(ult.x)}" cy="${y(ult.y)}" r="3.5" class="g-dot"/>`}</g>`;
    })
    .join('');

  const leyenda = series
    .map((s, i) => `<li class="s${i % 6}"><i aria-hidden="true"></i>${esc(s.nombre)}</li>`)
    .join('');
  return `<figure class="grafico"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución del precio">${grid}${ticksX}${lineas}</svg><ul class="leyenda">${leyenda}</ul></figure>`;
}
