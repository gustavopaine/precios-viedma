import { esc, pesos, pct, api, ErrorApi } from './util.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const TOKEN = (() => {
  let t = null;
  try { t = localStorage.getItem('dispositivo_token'); } catch { /* */ }
  if (!t || !/^[A-Za-z0-9_-]{16,64}$/.test(t)) {
    t = crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
    try { localStorage.setItem('dispositivo_token', t); } catch { /* */ }
  }
  return t;
})();
const H = { 'X-Dispositivo-Token': TOKEN };

const CAMPOS = [
  ['nombre', 'Descripción del producto', true],
  ['precio', 'Tu precio de venta', true],
  ['costo', 'Tu costo (opcional)', false],
  ['ean', 'Código de barras (opcional)', false],
  ['codigo', 'Código interno (opcional)', false],
  ['rubro', 'Rubro (opcional)', false],
];
const ESTADO = { caro: 'Más caro', barato: 'Más barato', en_linea: 'En línea', sin_datos: 'Sin datos' };

const estado = { lista: null, datos: null, filtro: 'todos', config: null };

function toast(msg, tipo = '') {
  const el = document.createElement('div');
  el.className = `toast ${tipo}`;
  el.textContent = msg;
  $('#toasts').replaceChildren(el);
  setTimeout(() => el.remove(), 4500);
}

// ── Listas guardadas ──
async function cargarListas() {
  try {
    const listas = await api('/api/negocio/listas', { headers: H });
    $('#mis-listas').innerHTML = listas.length
      ? `<p class="ayuda">Listas guardadas:</p><ul class="mis-listas">${listas
          .map((l) => `<li><button type="button" class="link-ficha" data-abrir="${esc(l.id)}">${esc(l.nombre)}</button> <span class="ayuda">${l.total_filas} productos</span> <button type="button" class="btn-texto" data-borrar="${esc(l.id)}">Borrar</button></li>`)
          .join('')}</ul>`
      : '';
  } catch { /* sin conexión */ }
}

async function subir(archivo) {
  const est = $('#estado-subida');
  if (archivo.size > 5 * 1024 * 1024) {
    est.textContent = 'El archivo pesa más de 5 MB. Exportá solo las columnas de código, descripción y precios.';
    return;
  }
  est.innerHTML = '<span class="leyendo">Leyendo tu lista…</span>';
  try {
    const res = await fetch('/api/negocio/listas', {
      method: 'POST',
      headers: { ...H, 'Content-Type': 'application/octet-stream', 'X-Nombre-Archivo': encodeURIComponent(archivo.name) },
      body: archivo,
    });
    const d = await res.json();
    if (!res.ok) throw new ErrorApi(d.error || 'No pudimos leer el archivo', res.status);
    est.textContent = `Leímos ${d.total_filas} productos de «${d.nombre}».${d.recortada ? ' (Usamos los primeros 5.000.)' : ''}`;
    estado.lista = d;
    mostrarMapeo();
    cargarListas();
  } catch (e) {
    est.textContent = e.message;
  }
}

async function abrir(id) {
  try {
    estado.lista = await api(`/api/negocio/listas/${encodeURIComponent(id)}`, { headers: H });
    mostrarMapeo();
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ── Paso 2: columnas ──
function mostrarMapeo() {
  const l = estado.lista;
  $('#paso-columnas').hidden = false;
  $('#paso-resultados').hidden = true;
  $('#mapeo').innerHTML = CAMPOS.map(
    ([campo, etiqueta, req]) => `<label class="campo"><span>${esc(etiqueta)}${req ? ' <span class="req" aria-hidden="true">*</span>' : ''}</span>
      <select data-campo="${campo}">
        <option value="">${req ? 'Elegí una columna…' : '(no tengo)'}</option>
        ${l.columnas.map((c, i) => `<option value="${i}" ${l.mapeo[campo] === i ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select></label>`
  ).join('');
  $('#muestra').innerHTML = `<thead><tr>${l.columnas.map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${l.muestra.map((f) => `<tr>${l.columnas.map((_, i) => `<td>${esc(f[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
  $('#error-mapeo').textContent = '';
  $('#paso-columnas').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function guardarMapeoYComparar() {
  const mapeo = {};
  for (const s of $$('#mapeo select')) if (s.value !== '') mapeo[s.dataset.campo] = Number(s.value);
  try {
    await api(`/api/negocio/listas/${encodeURIComponent(estado.lista.id)}/mapeo`, { method: 'PUT', headers: H, body: { mapeo } });
    estado.lista.mapeo = mapeo;
    $('#paso-resultados').hidden = false;
    await comparar();
    $('#paso-resultados').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    $('#error-mapeo').textContent = e.message;
  }
}

// ── Paso 3: resultados ──
function params() {
  const p = new URLSearchParams({
    estrategia: $('#estrategia').value,
    pct: $('#pct').value || '0',
    redondeo: $('#redondeo').value,
    limite: $('#limite').value,
  });
  if ($('#zona').value && $('#zona').value !== 'todas') p.set('ciudades', $('#zona').value);
  return p;
}

let ctrl;
async function comparar() {
  ctrl?.abort();
  ctrl = new AbortController();
  $('#tabla-resultados').innerHTML = '<p class="ayuda leyendo">Buscando tus productos en el mercado de la zona…</p>';
  try {
    estado.datos = await api(`/api/negocio/listas/${encodeURIComponent(estado.lista.id)}/comparar?${params()}`, { headers: H, signal: ctrl.signal, timeout: 60000 });
    render();
  } catch (e) {
    if (e.name === 'AbortError') return;
    $('#tabla-resultados').innerHTML = `<p class="error-form">${esc(e.message)}</p>`;
  }
}

function render() {
  const { resumen: r, resultados } = estado.datos;
  $('#resumen').innerHTML = [
    ['Encontrados en el mercado', `${r.con_datos} de ${r.total}`, ''],
    ['Más caros que la zona', r.caros, 'caro'],
    ['Más baratos que la zona', r.baratos, 'barato'],
    ['Precios a cambiar', r.a_cambiar, ''],
  ]
    .map(([k, v, c]) => `<div class="cadena-resumen ${c ? `res-${c}` : ''}"><p>${esc(k)}</p><p class="precio">${esc(String(v))}</p></div>`)
    .join('');
  $('#filtros').innerHTML = [
    ['todos', 'Todos'],
    ['caro', `Más caros (${r.caros})`],
    ['barato', `Más baratos (${r.baratos})`],
    ['en_linea', `En línea (${r.en_linea})`],
    ['sin_datos', `Sin datos (${r.total - r.con_datos})`],
  ]
    .map(([v, t]) => `<button type="button" class="chip" data-filtro="${v}" aria-pressed="${estado.filtro === v}">${esc(t)}</button>`)
    .join('');
  const lista = resultados.filter((x) => estado.filtro === 'todos' || x.estado === estado.filtro);
  if (!lista.length) {
    $('#tabla-resultados').innerHTML = '<div class="vacio-grande"><p>No hay productos en este grupo.</p></div>';
    return;
  }
  const MAX = 300;
  $('#tabla-resultados').innerHTML = `<ul class="resultados-negocio">${lista
    .slice(0, MAX)
    .map((x) => {
      const m = x.mercado;
      const cambio = x.sugerido && x.precio && Math.abs(x.sugerido - x.precio) >= 0.01;
      return `<li class="rn estado-${x.estado}">
        <div class="rn-prod">
          <p class="rn-nombre">${esc(x.nombre || x.ean)}${x.codigo ? ` <span class="ayuda">${esc(x.codigo)}</span>` : ''}</p>
          ${m ? `<p class="ayuda">Comparado con: ${esc(m.producto)} <span class="conf conf-${esc(m.confianza)}">${esc(m.confianza === 'exacta' ? 'código de barras' : `coincidencia ${m.confianza}`)}</span></p>` : '<p class="ayuda">No lo encontramos en el mercado de la zona.</p>'}
        </div>
        <div class="rn-num"><span class="ayuda">Tu precio</span><span class="precio">${esc(pesos(x.precio))}</span>${x.costo ? `<span class="ayuda">costo ${esc(pesos(x.costo))}</span>` : ''}</div>
        <div class="rn-num">${m ? `<span class="ayuda">Zona (${m.comercios} comercio${m.comercios === 1 ? '' : 's'})</span><span>${esc(pesos(m.minimo))} – ${esc(pesos(m.maximo))}</span><span class="ayuda">prom. ${esc(pesos(m.promedio))}</span><span class="ayuda">más barato: ${esc(m.mas_barato.comercio)}</span>` : '<span class="ayuda">—</span>'}${x.testigo ? `<span class="ayuda" title="Lo que pagó el Gobierno de Río Negro: ${esc(x.testigo.producto)}">testigo provincial: ${esc(pesos(x.testigo.precio))}</span>` : ''}</div>
        <div class="rn-num rn-sug"><span class="ayuda">${esc(ESTADO[x.estado])}${x.diferencia_pct != null ? ` (${x.diferencia_pct > 0 ? '+' : ''}${esc(pct(x.diferencia_pct))})` : ''}</span>
          ${x.sugerido ? `<span class="${cambio ? 'etiqueta' : 'precio'}">${esc(pesos(x.sugerido))}</span>${cambio ? `<span class="ayuda">${x.cambio_pct > 0 ? 'subir' : 'bajar'} ${esc(pct(Math.abs(x.cambio_pct), 1))}</span>` : '<span class="ayuda">sin cambio</span>'}` : ''}
        </div>
      </li>`;
    })
    .join('')}</ul>${lista.length > MAX ? `<p class="ayuda">Mostramos los primeros ${MAX}. El Excel trae todos.</p>` : ''}`;
}

async function descargar() {
  const b = $('#btn-excel');
  b.disabled = true;
  b.textContent = 'Preparando tu Excel…';
  try {
    const res = await fetch(`/api/negocio/listas/${encodeURIComponent(estado.lista.id)}/excel?${params()}`, { headers: H });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'No pudimos generar el Excel');
    const blob = await res.blob();
    const nombre = decodeURIComponent((res.headers.get('content-disposition') || '').match(/filename="?([^"]+)"?/)?.[1] || 'precios-sugeridos.xlsx');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nombre;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Excel descargado');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    b.disabled = false;
    b.textContent = 'Descargar mi Excel con precios sugeridos';
  }
}

async function prepararZonas() {
  try {
    const c = await api('/api/config-publica');
    let zona = 'comarca';
    try { zona = localStorage.getItem('zona') || 'comarca'; } catch { /* */ }
    $('#zona').innerHTML = [
      ...c.zonas.map((z) => `<option value="${esc(z.id)}">${esc(z.nombre)}</option>`),
      ...c.ciudades.map((x) => `<option value="${esc(x.id)}">Solo ${esc(x.nombre)}</option>`),
      '<option value="todas">Todas las ciudades</option>',
    ].join('');
    $('#zona').value = zona;
    if (!$('#zona').value) $('#zona').value = 'comarca';
  } catch { /* */ }
}

function actualizarCampoPct() {
  const e = $('#estrategia').value;
  $('#campo-pct').hidden = !['debajo_promedio', 'margen'].includes(e);
  $('#label-pct').textContent = e === 'margen' ? 'Margen sobre costo' : 'Cuánto debajo del promedio';
  if (e === 'margen' && Number($('#pct').value) < 10) $('#pct').value = 40;
  if (e === 'debajo_promedio' && Number($('#pct').value) > 30) $('#pct').value = 3;
}

// ── Eventos ──
$('#archivo').addEventListener('change', (e) => {
  const a = e.target.files?.[0];
  if (a) subir(a);
  e.target.value = '';
});
$('#btn-comparar').addEventListener('click', guardarMapeoYComparar);
$('#btn-excel').addEventListener('click', descargar);
$('#btn-columnas').addEventListener('click', mostrarMapeo);
let deb;
for (const id of ['zona', 'estrategia', 'redondeo', 'limite', 'pct']) {
  $(`#${id}`).addEventListener(id === 'pct' ? 'input' : 'change', () => {
    if (id === 'estrategia') actualizarCampoPct();
    clearTimeout(deb);
    deb = setTimeout(comparar, id === 'pct' ? 400 : 0);
  });
}
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.abrir) abrir(t.dataset.abrir);
  else if (t.dataset.borrar) {
    await api(`/api/negocio/listas/${encodeURIComponent(t.dataset.borrar)}`, { method: 'DELETE', headers: H }).catch(() => {});
    if (estado.lista?.id === t.dataset.borrar) {
      $('#paso-columnas').hidden = true;
      $('#paso-resultados').hidden = true;
    }
    cargarListas();
  } else if (t.dataset.filtro) {
    estado.filtro = t.dataset.filtro;
    render();
  }
});

prepararZonas();
cargarListas();
actualizarCampoPct();
