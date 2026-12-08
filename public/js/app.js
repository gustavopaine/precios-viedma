import { iniciarVecinos } from './vecinos.js';
import { iniciarOnline } from './online.js';
import { esc, pesos, precioEtiqueta, pct, fechaCorta, fechaLarga, diasEntre, capitalizar, oracion, api, guardar, leer, graficoLineas } from './util.js';

// ───────────────────────── Estado ─────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const TOKEN = (() => {
  let t = null;
  try { t = localStorage.getItem('dispositivo_token'); } catch { /* modo privado */ }
  if (!t || !/^[A-Za-z0-9_-]{16,64}$/.test(t)) {
    t = crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  }
  try { localStorage.setItem('dispositivo_token', t); } catch { /* sin persistencia */ }
  return t;
})();
const H = { 'X-Dispositivo-Token': TOKEN };

const RUBROS = ['Almacén', 'Limpieza', 'Higiene y Perfumería', 'Electrodomésticos', 'Construcción'];

const estado = {
  config: {
    cadenas: ['Changomás', 'Cooperativa Obrera', 'La Anónima', 'Unicoop', 'Simplicity', 'Diarco'],
    telegramBotUsername: null,
    mailHabilitado: false,
    ciudades: [],
    zonas: [],
    sucursales: [],
  },
  // 'comarca' | 'golfo' | 'todas' | id de ciudad; null = todavía no eligió
  zona: (() => { try { return localStorage.getItem('zona'); } catch { return null; } })(),
  fechaDatos: null,
  // null = todas; si no, mostrar solo esa cadena. (Antes los botones
  // OCULTABAN la cadena tocada, lo que confundía.)
  cadenaFiltro: null,
  rubro: null,
  busqueda: { q: '', orden: 'relevancia', offset: 0, total: 0, productos: [], ctrl: null },
  ofertas: [],
  ofertasCadena: null,
  ofertasPorCadena: {}, // cadena -> ofertas pedidas al servidor
  changuito: cargarChanguito(),
  seguidos: new Map(), // producto_id -> fila de /api/seguidos
};

function cargarChanguito() {
  const v2 = leer('changuito_v2', null);
  if (v2) return v2;
  // Migración del formato viejo { id: { producto } }
  const viejo = leer('changuito', {});
  const nuevo = {};
  for (const [id, v] of Object.entries(viejo || {})) nuevo[id] = { nombre: v.producto || id, cantidad: 1 };
  return nuevo;
}
// ───────────────────────── Zona / ciudades ─────────────────────────
function ciudadesDeZona(zona = estado.zona) {
  const { zonas, ciudades } = estado.config;
  if (!zona || zona === 'todas') return ciudades.map((c) => c.id);
  const z = zonas.find((x) => x.id === zona);
  if (z) return z.ciudades;
  return ciudades.some((c) => c.id === zona) ? [zona] : ciudades.map((c) => c.id);
}

function paramZona() {
  return estado.zona && estado.zona !== 'todas' ? estado.zona : '';
}

function conZona(url) {
  const z = paramZona();
  if (!z) return url;
  return `${url}${url.includes('?') ? '&' : '?'}ciudades=${encodeURIComponent(z)}`;
}

function nombreZona(zona = estado.zona) {
  if (!zona || zona === 'todas') return 'todas las ciudades';
  return estado.config.zonas.find((z) => z.id === zona)?.nombre || estado.config.ciudades.find((c) => c.id === zona)?.nombre || zona;
}

function nombreCiudad(id) {
  return estado.config.ciudades.find((c) => c.id === id)?.nombre || '';
}

// Mostrar la ciudad al lado de la dirección solo si la zona tiene más de una.
function variasCiudades() {
  return ciudadesDeZona().length > 1;
}

function lugar(direccion, ciudad) {
  return variasCiudades() && ciudad ? `${direccion}, ${nombreCiudad(ciudad)}` : direccion;
}

function cadenasDeZona() {
  const cs = ciudadesDeZona();
  const suc = estado.config.sucursales;
  if (!suc.length) return estado.config.cadenas;
  // Solo cadenas con precios vigentes en la zona (Diarco hoy no informa).
  return [...new Set(suc.filter((s) => cs.includes(s.ciudad) && s.con_datos !== false).map((s) => s.cadena))];
}

function renderZona() {
  const cont = $('#zona');
  if (!estado.config.zonas.length) {
    cont.innerHTML = '';
    return;
  }
  if (!estado.zona) {
    cont.innerHTML = `<div class="elegir-zona">
      <p class="elegir-zona-titulo">¿Dónde hacés las compras?</p>
      <div class="elegir-zona-botones">
        ${estado.config.zonas.map((z) => `<button type="button" class="btn" data-zona="${esc(z.id)}">${esc(z.nombre)}</button>`).join('')}
        <button type="button" class="btn btn-secundario" data-zona="todas">Todas</button>
      </div>
    </div>`;
  } else {
    cont.innerHTML = `<p class="zona-actual">Precios de <strong>${esc(nombreZona())}</strong> <button type="button" class="btn-texto" data-cambiar-zona>Cambiar</button></p>`;
  }
  const sel = $('#zona-select');
  sel.innerHTML = [
    ...estado.config.zonas.map((z) => `<option value="${esc(z.id)}">${esc(z.nombre)}</option>`),
    ...estado.config.ciudades.map((c) => `<option value="${esc(c.id)}">Solo ${esc(c.nombre)}</option>`),
    '<option value="todas">Todas las ciudades</option>',
  ].join('');
  sel.value = estado.zona || 'todas';
}

function cambiarZona(zona) {
  estado.zona = zona;
  try { localStorage.setItem('zona', zona); } catch { /* sin persistencia */ }
  api('/api/dispositivo/ciudades', { method: 'PUT', headers: H, body: { ciudades: zona } }).catch(() => {});
  renderZona();
  renderChipsCadenas();
  renderChipsOfertas();
  cargarOfertas();
  if (estado.busqueda.q.length >= 2) buscar(true);
  if (!$('#vista-changuito').hidden) renderChanguito();
  if (!$('#vista-seguidos').hidden) renderSeguidos();
  vecinos.alCambiarZona();
}

function guardarChanguito() {
  guardar('changuito_v2', estado.changuito);
  actualizarBadge();
}

// ───────────────────────── UI: toasts ─────────────────────────
function toast(mensaje, { accion, alAccion, tipo = '' } = {}) {
  const el = document.createElement('div');
  el.className = `toast ${tipo}`;
  el.innerHTML = `<span>${esc(mensaje)}</span>${accion ? `<button type="button">${esc(accion)}</button>` : ''}`;
  if (accion) el.querySelector('button').addEventListener('click', () => { alAccion?.(); el.remove(); });
  $('#toasts').replaceChildren(el); // uno a la vez: el último reemplaza al anterior
  setTimeout(() => el.classList.add('saliendo'), 4200);
  setTimeout(() => el.remove(), 4600);
}

// ───────────────────────── Router ─────────────────────────
const VISTAS = ['buscar', 'ofertas', 'vecinos', 'changuito', 'seguidos', 'info'];

function parsearHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [ruta, qs] = h.split('?');
  return { vista: VISTAS.includes(ruta) ? ruta : 'buscar', params: new URLSearchParams(qs || '') };
}

function irA(vista, { enfocar = true } = {}) {
  for (const v of VISTAS) $(`#vista-${v}`).hidden = v !== vista;
  for (const a of $$('.tabs a')) {
    if (a.dataset.vista === vista) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = { buscar: 'Precios Viedma · Compará precios de supermercados', ofertas: 'Ofertas de hoy · Precios Viedma', vecinos: 'Precios de vecinos · Precios Viedma', changuito: 'Tu changuito · Precios Viedma', seguidos: 'Avisos de precio · Precios Viedma', info: 'Sobre los datos · Precios Viedma' }[vista];
  if (vista === 'ofertas') renderOfertasVista();
  if (vista === 'vecinos') vecinos.renderVista();
  if (vista === 'changuito') renderChanguito();
  if (vista === 'seguidos') renderSeguidos();
  if (vista === 'info') cargarSucursales();
  if (enfocar && vista !== 'buscar') $(`#t-${vista}`)?.focus?.();
  window.scrollTo({ top: 0 });
}

function alCambiarHash() {
  const { vista, params } = parsearHash();
  if (params.get('l') && vista === 'changuito') importarChanguito(params.get('l'));
  irA(vista);
  if (params.get('p')) abrirFicha(params.get('p'));
  if (vista === 'buscar' && params.get('q') && params.get('q') !== $('#q').value) {
    $('#q').value = params.get('q');
    buscar(true);
  }
}

// ───────────────────────── Estado general ─────────────────────────
async function cargarEstado() {
  try {
    const d = await api('/api/estado');
    estado.fechaDatos = d.fecha;
    $('#estado').innerHTML = d.fecha
      ? `Precios del <time datetime="${esc(d.fecha)}" title="${esc(fechaLarga(d.fecha))}">${esc(new Date(`${d.fecha}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', ''))} ${esc(fechaCorta(d.fecha))}</time>`
      : 'Todavía no hay precios cargados';
    if (!d.fecha && !estado.busqueda.q) {
      $('#resultados').innerHTML = `<div class="vacio-grande"><p><strong>Todavía no hay precios cargados.</strong></p><p>Quien administra el servidor tiene que correr <code>npm run sync</code> (o <code>npm run demo</code> para datos de ejemplo).</p></div>`;
    }
  } catch (e) {
    $('#estado').textContent = 'No pudimos conectar con el servidor';
  }
}

async function cargarConfig() {
  try {
    const c = await api('/api/config-publica');
    estado.config = { ...estado.config, ...c };
  } catch { /* defaults */ }
  renderZona();
  renderChipsCadenas();
  renderChipsRubros();
  renderChipsOfertas();
}

// ───────────────────────── Búsqueda ─────────────────────────
const SUGERENCIAS = ['Yerba', 'Leche', 'Aceite', 'Fideos', 'Café', 'Pañales', 'Detergente', 'Azúcar'];

function renderSugerencias() {
  $('#sugerencias').innerHTML = SUGERENCIAS.map((s) => `<button type="button" class="chip chip-sug" data-sug="${esc(s)}">${esc(s)}</button>`).join('');
}

function renderChipsCadenas() {
  if (estado.cadenaFiltro && !cadenasDeZona().includes(estado.cadenaFiltro)) estado.cadenaFiltro = null;
  $('#chips-cadenas').innerHTML = [null, ...cadenasDeZona()]
    .map((c) => `<button type="button" class="chip" data-cadena-filtro="${esc(c || '')}" aria-pressed="${estado.cadenaFiltro === c}">${esc(c || 'Todos los súper')}</button>`)
    .join('');
}

function renderChipsRubros() {
  $('#chips-rubros').innerHTML = [null, ...RUBROS]
    .map((r) => `<button type="button" class="chip chip-rubro" data-rubro="${esc(r || '')}" aria-pressed="${estado.rubro === r}">${esc(r || 'Todos los rubros')}</button>`)
    .join('');
}

let debounce;
function alEscribir() {
  clearTimeout(debounce);
  debounce = setTimeout(() => buscar(true), 280);
}

async function buscar(reiniciar) {
  const q = $('#q').value.trim();
  const b = estado.busqueda;
  if (reiniciar) {
    b.offset = 0;
    b.productos = [];
  }
  b.q = q;
  history.replaceState(null, '', q ? `#/buscar?q=${encodeURIComponent(q)}` : '#/buscar');

  const hayBusqueda = q.length >= 2;
  $('#portada').hidden = hayBusqueda;
  $('#controles').hidden = !hayBusqueda;
  $('#sugerencias').hidden = hayBusqueda;
  if (reiniciar) online?.buscar(hayBusqueda ? q : '');
  if (!hayBusqueda) {
    b.ctrl?.abort();
    $('#resultados').innerHTML = '';
    $('#cargar-mas').hidden = true;
    return;
  }

  b.ctrl?.abort();
  b.ctrl = new AbortController();
  if (reiniciar) $('#resultados').innerHTML = esqueleto(3);
  $('#resultados').setAttribute('aria-busy', 'true');
  try {
    const params = new URLSearchParams({ q, orden: b.orden, offset: b.offset, limit: 30 });
    if (estado.rubro) params.set('rubro', estado.rubro);
    if (estado.cadenaFiltro) params.set('cadena', estado.cadenaFiltro);
    if (paramZona()) params.set('ciudades', paramZona());
    const [d, dv] = await Promise.all([
      api(`/api/buscar?${params}`, { signal: b.ctrl.signal }),
      reiniciar ? vecinos.buscarParaBusqueda(q, b.ctrl.signal) : Promise.resolve(b.vecinos),
    ]);
    b.vecinos = dv;
    b.total = d.total;
    b.productos = reiniciar ? d.resultados : [...b.productos, ...d.resultados];
    renderResultados();
  } catch (e) {
    if (e.name === 'AbortError') return;
    $('#resultados').innerHTML = `<div class="vacio-grande error"><p>${esc(e.message)}</p><button type="button" class="btn" id="reintentar">Reintentar</button></div>`;
    $('#reintentar').addEventListener('click', () => buscar(true));
  } finally {
    $('#resultados').removeAttribute('aria-busy');
  }
}

// Tiendas online (v3): se cargan aparte para no demorar los resultados de la zona.
let online = null;
function prepararOnline() {
  online = iniciarOnline({
    ciudadPorDefecto: () => ciudadesDeZona()[0] || 'viedma',
    // Precio más barato en la zona del mismo código de barras (el id de SEPA es el EAN).
    preciosLocales: (ean) => {
      const p = estado.busqueda.productos.find((x) => String(x.producto_id) === String(ean));
      const pr = p?.precios?.[0];
      return pr?.mejor_precio ? { precio: pr.mejor_precio, comercio: `${pr.cadena}${pr.ciudad ? ` de ${nombreCiudad(pr.ciudad) || pr.ciudad}` : ''}` } : null;
    },
  });
}

function esqueleto(n) {
  return Array.from({ length: n }, () => '<div class="producto esqueleto" aria-hidden="true"><i></i><i></i><i></i></div>').join('');
}

function renderResultados() {
  const b = estado.busqueda;
  // Con una cadena elegida, el servidor ya filtró: se muestra solo esa cadena.
  const visibles = estado.cadenaFiltro
    ? b.productos.map((p) => ({ ...p, precios: p.precios.filter((x) => x.cadena === estado.cadenaFiltro) })).filter((p) => p.precios.length)
    : b.productos;
  $('#conteo').textContent = b.total
    ? `${b.total} producto${b.total === 1 ? '' : 's'}${estado.cadenaFiltro ? ` en ${estado.cadenaFiltro}` : ''}`
    : '';

  const seccionVecinos = b.vecinos ? vecinos.htmlSeccionBusqueda(b.vecinos, b.q) : '';
  if (!b.total && estado.cadenaFiltro) {
    $('#resultados').innerHTML = `<div class="vacio-grande"><p>${esc(estado.cadenaFiltro)} no informa «${esc(b.q)}» en tu zona.</p><button type="button" class="btn btn-secundario" data-cadena-filtro="">Ver en todos los súper</button></div>`;
    $('#cargar-mas').hidden = true;
    return;
  }
  if (!b.total) {
    $('#resultados').innerHTML = b.vecinos?.total
      ? `<p class="ayuda">Ningún supermercado informa «${esc(b.q)}» al SEPA, pero hay precios reportados por vecinos:</p>${seccionVecinos}`
      : `<div class="vacio-grande"><p>No encontramos «${esc(b.q)}».</p><p class="ayuda">Probá con menos palabras o con la marca (ej: «yerba playadito»). Si es un código de barras, revisá que tenga todos los números.</p></div>${seccionVecinos}`;
    $('#cargar-mas').hidden = true;
    return;
  }
  if (!visibles.length) {
    $('#resultados').innerHTML = '<div class="vacio-grande"><p>Ningún resultado en ese supermercado.</p></div>';
  } else {
    $('#resultados').innerHTML = visibles.map(htmlProducto).join('');
  }
  if (b.productos.length >= b.total) $('#resultados').insertAdjacentHTML('beforeend', seccionVecinos);
  $('#cargar-mas').hidden = b.productos.length >= b.total;
}

function htmlFilaPrecio(pr, mejor, fechaRef, i) {
  const esMejor = i === 0 && pr.mejor_precio != null;
  const dif = !esMejor && mejor && pr.mejor_precio ? ((pr.mejor_precio - mejor) / mejor) * 100 : null;
  const viejo = fechaRef && pr.fecha && pr.fecha < fechaRef ? `<span class="viejo" title="Esta sucursal no informó precios el último día">dato del ${esc(fechaCorta(pr.fecha))}</span>` : '';
  const promo = pr.promo
    ? `<span class="promo-leyenda">${pr.promo.leyenda ? esc(oracion(pr.promo.leyenda)) : 'Promo'}${pr.precio_lista ? ` · lista ${esc(pesos(pr.precio_lista))}` : ''}</span>`
    : '';
  const ref = pr.precio_referencia && pr.unidad_referencia ? `<span class="ref">${esc(pesos(pr.precio_referencia))} por ${esc(pr.unidad_referencia)}</span>` : '';
  return `<li class="fila${esMejor ? ' mejor' : ''}">
    <span class="suc"><b>${esc(pr.cadena)}</b><small>${esc(lugar(pr.direccion, pr.ciudad))}</small>${viejo}</span>
    <span class="valor">
      ${esMejor ? `<span class="etiqueta" aria-label="Más barato: ${esc(pesos(pr.mejor_precio))}">${precioEtiqueta(pr.mejor_precio)}</span>` : `<span class="precio">${esc(pesos(pr.mejor_precio))}</span>`}
      ${dif != null && dif > 0.05 ? `<span class="dif">+${esc(pct(dif))}</span>` : ''}
      ${promo}${ref}
    </span>
  </li>`;
}

function htmlAccionesProducto(p) {
  const enCh = estado.changuito[p.producto_id];
  const sig = estado.seguidos.has(p.producto_id);
  const ch = enCh
    ? `<div class="stepper" data-id="${esc(p.producto_id)}"><button type="button" data-paso="-1" aria-label="Uno menos">−</button><output aria-live="polite">${enCh.cantidad}</output><button type="button" data-paso="1" aria-label="Uno más">+</button></div>`
    : `<button type="button" class="btn btn-chico" data-agregar="${esc(p.producto_id)}" data-nombre="${esc(p.producto)}">Agregar al changuito</button>`;
  return `${ch}
    <button type="button" class="btn-icono seguir" data-seguir="${esc(p.producto_id)}" data-nombre="${esc(p.producto)}" aria-pressed="${sig}" title="${sig ? 'Dejar de seguir' : 'Avisarme si baja'}" aria-label="${sig ? 'Dejar de seguir este producto' : 'Avisarme si baja de precio'}">
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>
    </button>`;
}

function htmlProducto(p) {
  const mejor = p.precios[0]?.mejor_precio;
  const fechaRef = p.precios.reduce((m, x) => (x.fecha > m ? x.fecha : m), '');
  const peor = p.precios[p.precios.length - 1]?.mejor_precio;
  const ahorro = p.precios.length > 1 && mejor && peor > mejor ? `<p class="ahorro-linea">Entre el más caro y el más barato hay <strong>${esc(pesos(peor - mejor))}</strong> de diferencia.</p>` : '';
  const rubro = p.rubro && p.rubro !== 'Almacén' ? `<span class="rubro">${esc(p.rubro)}</span>` : '';
  return `<article class="producto" data-id="${esc(p.producto_id)}">
    <header>
      <h3><button type="button" class="link-ficha" data-ficha="${esc(p.producto_id)}">${esc(capitalizar(p.producto))}</button></h3>
      <p class="meta">${[p.marca && capitalizar(p.marca), p.presentacion].filter(Boolean).map(esc).join(' · ')} ${rubro}</p>
    </header>
    <ol class="precios">${p.precios.map((pr, i) => htmlFilaPrecio(pr, mejor, fechaRef, i)).join('')}</ol>
    ${ahorro}
    <footer class="acciones">${htmlAccionesProducto(p)}<button type="button" class="btn btn-texto" data-ficha="${esc(p.producto_id)}">Ver evolución</button></footer>
  </article>`;
}

function refrescarAcciones(id) {
  for (const art of $$(`.producto[data-id="${CSS.escape(id)}"]`)) {
    const p = estado.busqueda.productos.find((x) => x.producto_id === id) || { producto_id: id, producto: estado.changuito[id]?.nombre || art.querySelector('h3').textContent };
    const acc = art.querySelector('.acciones');
    if (acc) acc.innerHTML = `${htmlAccionesProducto(p)}<button type="button" class="btn btn-texto" data-ficha="${esc(id)}">Ver evolución</button>`;
  }
}

// ───────────────────────── Changuito ─────────────────────────
function actualizarBadge() {
  const n = Object.values(estado.changuito).reduce((s, v) => s + v.cantidad, 0);
  const b = $('#badge-changuito');
  b.hidden = n === 0;
  b.textContent = n > 99 ? '99+' : n;
  b.setAttribute('aria-label', `${n} en el changuito`);
}

function agregarAlChanguito(id, nombre, cantidad = 1) {
  const actual = estado.changuito[id];
  estado.changuito[id] = { nombre: nombre || actual?.nombre || id, cantidad: Math.min((actual?.cantidad || 0) + cantidad, 99) };
  guardarChanguito();
  refrescarAcciones(id);
  if (!actual) toast('Agregado al changuito', { accion: 'Ver', alAccion: () => (location.hash = '#/changuito') });
}

function cambiarCantidad(id, paso) {
  const it = estado.changuito[id];
  if (!it) return;
  it.cantidad += paso;
  if (it.cantidad <= 0) {
    const copia = { ...it, cantidad: 1 };
    delete estado.changuito[id];
    toast('Sacado del changuito', { accion: 'Deshacer', alAccion: () => { estado.changuito[id] = copia; guardarChanguito(); refrescarAcciones(id); if (!$('#vista-changuito').hidden) renderChanguito(); } });
  }
  if (it.cantidad > 99) it.cantidad = 99;
  guardarChanguito();
  refrescarAcciones(id);
}

let calculoCtrl;
async function renderChanguito() {
  const ids = Object.keys(estado.changuito);
  $('#changuito-vacio').hidden = ids.length > 0;
  $('#changuito-contenido').hidden = ids.length === 0;
  if (!ids.length) return;

  $('#changuito-items').innerHTML = ids
    .map((id) => {
      const it = estado.changuito[id];
      return `<li class="item">
        <button type="button" class="link-ficha nombre" data-ficha="${esc(id)}">${esc(capitalizar(it.nombre))}</button>
        <div class="stepper" data-id="${esc(id)}"><button type="button" data-paso="-1" aria-label="Uno menos de ${esc(it.nombre)}">−</button><output>${it.cantidad}</output><button type="button" data-paso="1" aria-label="Uno más de ${esc(it.nombre)}">+</button></div>
      </li>`;
    })
    .join('');

  const res = $('#changuito-resultado');
  res.innerHTML = '<div class="ticket esqueleto" aria-hidden="true"><i></i><i></i><i></i></div>';
  calculoCtrl?.abort();
  calculoCtrl = new AbortController();
  try {
    const d = await api('/api/changuito', {
      method: 'POST',
      body: { items: ids.map((id) => ({ producto_id: id, cantidad: estado.changuito[id].cantidad })), ciudades: paramZona() || undefined },
      signal: calculoCtrl.signal,
    });
    // Actualiza nombres si vinieron de un link compartido
    let cambio = false;
    for (const [id, n] of Object.entries(d.nombres || {})) {
      if (estado.changuito[id] && estado.changuito[id].nombre === id) { estado.changuito[id].nombre = n; cambio = true; }
    }
    if (cambio) guardarChanguito();
    res.innerHTML = htmlResultadoChanguito(d, ids);
  } catch (e) {
    if (e.name === 'AbortError') return;
    res.innerHTML = `<div class="vacio-grande error"><p>${esc(e.message)}</p></div>`;
  }
}

function ciudadDeSuc(cadena, direccion) {
  return estado.config.sucursales.find((s) => s.cadena === cadena && s.direccion.toUpperCase() === String(direccion).toUpperCase())?.ciudad;
}

function nombreDe(id) {
  return capitalizar(estado.changuito[id]?.nombre || id);
}

function htmlResultadoChanguito(d, ids) {
  const { totales, dividido, ahorro } = d;
  if (!totales.length) return '<div class="vacio-grande"><p>Ninguna sucursal tiene precio hoy para estos productos.</p></div>';
  const unidades = ids.reduce((s, id) => s + estado.changuito[id].cantidad, 0);
  const mejor = totales[0];
  const completo = mejor.disponibles === ids.length;

  const ticket = `<div class="ticket">
    <div class="ticket-cab">
      <p class="ticket-titulo">${completo ? 'Todo en un solo lugar' : 'El que más productos tiene'}</p>
      <p class="ticket-suc"><b>${esc(mejor.cadena)}</b> ${esc(lugar(mejor.direccion, ciudadDeSuc(mejor.cadena, mejor.direccion)))}</p>
    </div>
    <ul class="ticket-items">
      ${mejor.items.map((it) => `<li><span>${it.cantidad > 1 ? `${it.cantidad} × ` : ''}${esc(nombreDe(it.producto_id))}</span><span>${esc(pesos(it.precio * it.cantidad))}</span></li>`).join('')}
      ${mejor.faltantes.map((id) => `<li class="falta"><span>${esc(nombreDe(id))}</span><span>no hay</span></li>`).join('')}
    </ul>
    <div class="ticket-total"><span>Total</span><span class="etiqueta grande">${precioEtiqueta(mejor.total)}</span></div>
    <p class="ticket-pie">${mejor.disponibles} de ${ids.length} productos · ${unidades} unidad${unidades === 1 ? '' : 'es'}</p>
  </div>`;

  const otros = totales.slice(1);
  const comparacion = otros.length
    ? `<h3 class="titulo-chico">En otras sucursales</h3>
      <ul class="otras">${otros
        .map((t) => {
          const mismaCob = t.disponibles === mejor.disponibles;
          const dif = mismaCob ? t.total - mejor.total : null;
          return `<li><span class="suc"><b>${esc(t.cadena)}</b><small>${esc(lugar(t.direccion, ciudadDeSuc(t.cadena, t.direccion)))}</small></span>
            <span class="valor"><span class="precio">${esc(pesos(t.total))}</span>
            ${dif != null && dif > 0 ? `<span class="dif">+${esc(pesos(dif))}</span>` : ''}
            ${t.disponibles < ids.length ? `<span class="ref">tiene ${t.disponibles} de ${ids.length}</span>` : ''}</span></li>`;
        })
        .join('')}</ul>`
    : '';

  const htmlRuta = (detalle) => {
    const porSuc = {};
    for (const it of detalle) (porSuc[`${it.cadena}|${it.direccion}`] ||= []).push(it);
    return `<ol class="hoja-ruta">${Object.entries(porSuc)
      .map(([k, its]) => {
        const [cad, dir] = k.split('|');
        const sub = its.reduce((s, i) => s + i.precio * i.cantidad, 0);
        return `<li><p class="parada"><b>${esc(cad)}</b> ${esc(lugar(dir, ciudadDeSuc(cad, dir)))} <span>${esc(pesos(sub))}</span></p>
          <ul>${its.map((i) => `<li>${i.cantidad > 1 ? `${i.cantidad} × ` : ''}${esc(nombreDe(i.producto_id))}</li>`).join('')}</ul></li>`;
      })
      .join('')}</ol>`;
  };

  // Opción práctica: la mejor combinación de 2 súper.
  let enDos = '';
  if (d.enDos) {
    const e = d.enDos;
    const beneficio = e.ahorro && e.ahorro > 0
      ? `ahorrás <strong>${esc(pesos(e.ahorro))}</strong> frente a ${esc(mejor.cadena)}`
      : `conseguís ${e.disponibles} de ${ids.length} productos (en un solo lugar, ${mejor.disponibles})`;
    enDos = `<div class="repartido">
      <h3>Comprando en 2 lugares</h3>
      <p class="repartido-total"><span class="etiqueta">${precioEtiqueta(e.total)}</span><span>${beneficio}</span></p>
      ${htmlRuta(e.detalle)}
    </div>`;
  }

  // El máximo ahorro teórico (repartiendo en todos los súper que haga falta):
  // se muestra plegado, porque con muchas paradas rara vez conviene.
  let repartido = '';
  const valeLaPena = (ahorro && ahorro.monto > 0.5) || dividido.disponibles > mejor.disponibles;
  if (valeLaPena && dividido.paradas > 2) {
    repartido = `<details class="repartido-max">
      <summary>Máximo ahorro posible: ${esc(pesos(dividido.total))} repartiendo en ${dividido.paradas} lugares</summary>
      ${ahorro && ahorro.monto > 0 ? `<p class="ayuda">Ahorrarías ${esc(pesos(ahorro.monto))} (${esc(pct(ahorro.porcentaje, 1))}), pero tendrías que ir a ${dividido.paradas} súper.</p>` : ''}
      ${htmlRuta(dividido.detalle)}
    </details>`;
  } else if (valeLaPena && dividido.paradas === 2 && !d.enDos) {
    repartido = `<div class="repartido"><h3>Comprando en 2 lugares</h3>
      <p class="repartido-total"><span class="etiqueta">${precioEtiqueta(dividido.total)}</span>${ahorro && ahorro.monto > 0 ? `<span>ahorrás <strong>${esc(pesos(ahorro.monto))}</strong></span>` : ''}</p>
      ${htmlRuta(dividido.detalle)}</div>`;
  }

  const faltan = dividido.faltantes.length
    ? `<p class="ayuda">Sin precio hoy en ninguna sucursal: ${dividido.faltantes.map((id) => esc(nombreDe(id))).join(', ')}.</p>`
    : '';
  return ticket + enDos + repartido + comparacion + faltan;
}

function linkChanguito() {
  const l = Object.entries(estado.changuito).map(([id, v]) => `${id}${v.cantidad > 1 ? `:${v.cantidad}` : ''}`).join(',');
  return `${location.origin}/#/changuito?l=${encodeURIComponent(l)}`;
}

function textoChanguito() {
  return Object.values(estado.changuito)
    .map((v) => `• ${v.cantidad > 1 ? `${v.cantidad} × ` : ''}${capitalizar(v.nombre)}`)
    .join('\n');
}

async function compartir({ titulo, texto, url }) {
  try {
    if (navigator.share) {
      await navigator.share({ title: titulo, text: texto, url });
      return;
    }
    await navigator.clipboard.writeText(url ? `${texto}\n${url}` : texto);
    toast('Link copiado');
  } catch (e) {
    if (e.name !== 'AbortError') toast('No pudimos compartir. Copiá el link desde la barra del navegador.', { tipo: 'error' });
  }
}

function importarChanguito(l) {
  const items = {};
  for (const parte of String(l).split(',').slice(0, 150)) {
    const [id, c] = parte.split(':');
    if (/^[A-Za-z0-9._-]{1,40}$/.test(id)) items[id] = { nombre: id, cantidad: Math.min(Math.max(parseInt(c, 10) || 1, 1), 99) };
  }
  history.replaceState(null, '', '#/changuito');
  const n = Object.keys(items).length;
  if (!n) return;
  const tenia = Object.keys(estado.changuito).length;
  if (!tenia) {
    estado.changuito = items;
    guardarChanguito();
    toast(`Cargamos la lista compartida (${n} productos)`);
    return;
  }
  const anterior = { ...estado.changuito };
  estado.changuito = { ...estado.changuito, ...items };
  guardarChanguito();
  toast(`Sumamos ${n} productos de la lista compartida`, {
    accion: 'Deshacer',
    alAccion: () => { estado.changuito = anterior; guardarChanguito(); renderChanguito(); },
  });
}

// ───────────────────────── Pedido de canasta básica ─────────────────────────
let pedidoActual = null;
const UNIDAD_TXT = { kg: 'kg', l: 'litro', u: 'unidad' };

async function armarPedidoCanasta() {
  const panel = $('#pedido-panel');
  panel.hidden = false;
  panel.innerHTML = '<p class="ayuda leyendo">Buscando lo más barato de hoy en ' + esc(nombreZona()) + '…</p>';
  try {
    pedidoActual = await api(conZona('/api/pedido-canasta'), { timeout: 30000 });
  } catch (e) {
    panel.innerHTML = `<p class="error-form">${esc(e.message)}</p>`;
    return;
  }
  const p = pedidoActual;
  const filas = p.items
    .map((it) => {
      if (!it.mejor) return `<li class="pedido-item sin"><span class="pedido-nombre">${esc(it.nombre)}</span><span class="ayuda">Sin precio hoy en tu zona</span></li>`;
      const m = it.mejor;
      const oferta = m.en_oferta ? `<span class="badge-oferta">Oferta${m.leyenda ? `: ${esc(oraciónCorta(m.leyenda))}` : ''}</span>` : '';
      const ahorro = it.ahorro_vs_promedio_pct > 3 ? `<span class="ahorro-chico">${esc(pct(it.ahorro_vs_promedio_pct))} menos que el promedio</span>` : '';
      return `<li class="pedido-item">
        <label class="pedido-check"><input type="checkbox" data-pedido-item="${esc(it.id)}" checked aria-label="Incluir ${esc(it.nombre)}" /></label>
        <div class="pedido-info">
          <span class="pedido-nombre">${esc(it.nombre)}</span>
          <button type="button" class="link-ficha pedido-producto" data-ficha="${esc(m.producto_id)}">${esc(capitalizar(m.producto))}${m.presentacion ? ` · ${esc(m.presentacion)}` : ''}</button>
          <span class="meta">${esc(m.cadena)}, ${esc(lugar(m.direccion, m.ciudad))}</span>
          <span class="pedido-tags">${oferta}${ahorro}</span>
        </div>
        <div class="pedido-precio">
          <span class="precio">${it.cantidad > 1 ? `${it.cantidad} × ` : ''}${esc(pesos(m.precio))}</span>
          <span class="ref">${esc(pesos(m.unitario))} por ${esc(UNIDAD_TXT[it.unidad] || it.unidad)}</span>
        </div>
      </li>`;
    })
    .join('');
  panel.innerHTML = `
    <div class="pedido-cab">
      <h2>Tu pedido de canasta básica</h2>
      <p class="ayuda">${p.encontrados} de ${p.de} productos con precio hoy en ${esc(nombreZona())}. Para cada uno elegimos la marca y el tamaño más baratos por kilo, litro o unidad. Destildá lo que no necesites.</p>
    </div>
    <ul class="pedido-lista">${filas}</ul>
    <div class="pedido-total"><span>Total estimado</span><span class="etiqueta grande" id="pedido-total">${precioEtiqueta(p.total)}</span></div>
    <div class="acciones-fila">
      <button type="button" class="btn" id="pedido-cargar">Cargar al changuito</button>
      <button type="button" class="btn btn-texto" id="pedido-cerrar">Cerrar</button>
    </div>
    <p class="ayuda">Al cargarlo, el changuito te muestra en qué súper conviene comprar todo junto, o cómo repartir la compra para ahorrar más.</p>`;
}

function oraciónCorta(t) {
  const s = String(t).trim().toLowerCase();
  return (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 40);
}

function itemsPedidoElegidos() {
  if (!pedidoActual) return [];
  const marcados = new Set($$('[data-pedido-item]:checked').map((c) => c.dataset.pedidoItem));
  return pedidoActual.items.filter((i) => i.mejor && marcados.has(i.id));
}

function actualizarTotalPedido() {
  const total = itemsPedidoElegidos().reduce((s, i) => s + i.mejor.precio * i.cantidad, 0);
  const el = $('#pedido-total');
  if (el) el.innerHTML = precioEtiqueta(total);
}

function cargarPedidoAlChanguito() {
  const elegidos = itemsPedidoElegidos();
  if (!elegidos.length) {
    toast('Marcá al menos un producto', { tipo: 'error' });
    return;
  }
  const anterior = JSON.parse(JSON.stringify(estado.changuito));
  for (const it of elegidos) {
    const actual = estado.changuito[it.mejor.producto_id];
    estado.changuito[it.mejor.producto_id] = { nombre: it.mejor.producto, cantidad: Math.min((actual?.cantidad || 0) + it.cantidad, 99) };
  }
  guardarChanguito();
  $('#pedido-panel').hidden = true;
  renderChanguito();
  toast(`Cargamos ${elegidos.length} productos al changuito`, {
    accion: 'Deshacer',
    alAccion: () => {
      estado.changuito = anterior;
      guardarChanguito();
      renderChanguito();
    },
  });
  $('#changuito-resultado').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ───────────────────────── Seguidos / avisos ─────────────────────────
async function cargarSeguidos() {
  try {
    const filas = await api(conZona('/api/seguidos'), { headers: H });
    estado.seguidos = new Map(filas.map((f) => [f.producto_id, f]));
  } catch { /* sin conexión: queda vacío */ }
}

async function toggleSeguir(id, nombre) {
  const siguiendo = estado.seguidos.has(id);
  try {
    if (siguiendo) {
      await api(`/api/seguidos/${encodeURIComponent(id)}`, { method: 'DELETE', headers: H });
      estado.seguidos.delete(id);
      toast('Ya no seguís este producto');
    } else {
      await api(conZona('/api/seguidos'), { method: 'POST', headers: H, body: { producto_id: id, producto_nombre: nombre } });
      estado.seguidos.set(id, { producto_id: id, producto_nombre: nombre });
      const sinCanal = !$('#mail').value && !estado.telegramVinculado;
      toast(sinCanal ? 'Listo. Dejá tu mail para recibir los avisos' : 'Te avisamos si baja', sinCanal ? { accion: 'Configurar', alAccion: () => (location.hash = '#/seguidos') } : {});
    }
  } catch (e) {
    toast(e.message, { tipo: 'error' });
  }
  refrescarAcciones(id);
  if (!$('#vista-seguidos').hidden) renderSeguidos();
  const f = $('#ficha');
  if (f.open && f.dataset.id === id) renderAccionesFicha(id, nombre);
}

async function renderSeguidos() {
  await cargarSeguidos();
  const lista = [...estado.seguidos.values()];
  $('#seguidos-vacio').hidden = lista.length > 0;
  $('#lista-seguidos').innerHTML = lista
    .map((s) => {
      const a = s.actual;
      const llego = a && s.precio_objetivo && a.precio <= s.precio_objetivo;
      return `<li class="seguido${llego ? ' llego' : ''}" data-id="${esc(s.producto_id)}">
        <div class="seguido-info">
          <button type="button" class="link-ficha" data-ficha="${esc(s.producto_id)}">${esc(capitalizar(s.producto_nombre))}</button>
          <p class="meta">${a ? `Hoy ${esc(pesos(a.precio))} en ${esc(a.cadena)} (${esc(lugar(a.direccion, ciudadDeSuc(a.cadena, a.direccion)))})` : `Sin precio hoy en ${esc(nombreZona())}`}${llego ? ' · <strong>¡llegó a tu precio!</strong>' : ''}</p>
        </div>
        <label class="objetivo">Avisame si llega a
          <span class="campo-pesos"><span aria-hidden="true">$</span><input type="number" inputmode="decimal" min="1" step="0.01" value="${s.precio_objetivo ?? ''}" placeholder="cualquier baja" data-objetivo="${esc(s.producto_id)}" /></span>
        </label>
        <button type="button" class="btn btn-texto" data-dejar="${esc(s.producto_id)}">Dejar de seguir</button>
      </li>`;
    })
    .join('');
}

async function guardarObjetivo(id, valor) {
  try {
    await api(`/api/seguidos/${encodeURIComponent(id)}`, { method: 'PATCH', headers: H, body: { precio_objetivo: valor === '' ? null : Number(valor) } });
    toast(valor === '' ? 'Te avisamos ante cualquier baja' : `Te avisamos cuando llegue a ${pesos(Number(valor))}`);
  } catch (e) {
    toast(e.message, { tipo: 'error' });
  }
}

async function cargarCanales() {
  try {
    const d = await api('/api/dispositivo', { headers: H });
    $('#mail').value = d.email || '';
    estado.telegramVinculado = d.telegramVinculado;
    renderTelegram();
  } catch { /* offline */ }
  if (!estado.config.mailHabilitado) $('#mail-ayuda').textContent = 'Nota: el servidor todavía no tiene configurado el envío de mails; tu dirección queda guardada para cuando se active.';
}

function renderTelegram() {
  const bot = estado.config.telegramBotUsername;
  $('#canal-telegram').hidden = !bot && !estado.telegramVinculado;
  $('#telegram-estado').textContent = estado.telegramVinculado ? 'Telegram vinculado: te avisamos por ahí.' : 'También podés recibir los avisos por Telegram.';
  $('#telegram-link').hidden = !!estado.telegramVinculado || !bot;
  if (bot) $('#telegram-link').href = `https://t.me/${encodeURIComponent(bot)}?start=${encodeURIComponent(TOKEN)}`;
  $('#telegram-desvincular').hidden = !estado.telegramVinculado;
}

// ───────────────────────── Ofertas ─────────────────────────
async function cargarOfertas() {
  try {
    estado.ofertas = await api(conZona('/api/ofertas?limit=150'));
    estado.errorOfertas = null;
  } catch (e) {
    estado.ofertas = [];
    estado.errorOfertas = e.message;
  }
  renderPortadaOfertas();
  if (!$('#vista-ofertas').hidden) renderOfertasVista();
}

function htmlOferta(o) {
  return `<li class="oferta">
    <button type="button" class="link-ficha oferta-nombre" data-ficha="${esc(o.producto_id)}">${esc(capitalizar(o.producto))}</button>
    <p class="meta">${[o.presentacion, o.cadena, variasCiudades() ? nombreCiudad(o.ciudad) : null].filter(Boolean).map(esc).join(' · ')}</p>
    <div class="oferta-precios">
      <span class="etiqueta">${precioEtiqueta(o.precio_promo)}</span>
      <span class="antes"><s>${esc(pesos(o.precio_lista))}</s> <b>−${esc(pct(o.descuento_pct))}</b></span>
    </div>
    ${o.leyenda ? `<p class="promo-leyenda">${esc(oracion(o.leyenda))}</p>` : ''}
    <button type="button" class="btn btn-chico btn-secundario" data-agregar="${esc(o.producto_id)}" data-nombre="${esc(o.producto)}">Agregar</button>
  </li>`;
}

function renderPortadaOfertas() {
  const vistas = new Set();
  const top = estado.ofertas.filter((o) => !vistas.has(o.producto_id) && vistas.add(o.producto_id)).slice(0, 6);
  $('#portada-ofertas').innerHTML = estado.errorOfertas
    ? `<p class="ayuda">${esc(estado.errorOfertas)}</p>`
    : top.length ? `<ul>${top.map(htmlOferta).join('')}</ul>` : '<p class="ayuda">Hoy no hay ofertas informadas.</p>';
}

function renderChipsOfertas() {
  if (estado.ofertasCadena && !cadenasDeZona().includes(estado.ofertasCadena)) estado.ofertasCadena = null;
  $('#chips-ofertas').innerHTML = [null, ...cadenasDeZona()]
    .map((c) => `<button type="button" class="chip" data-of-cadena="${esc(c || '')}" aria-pressed="${estado.ofertasCadena === c}">${esc(c || 'Todas')}</button>`)
    .join('');
}

// Las ofertas de UNA cadena se piden al servidor: las 150 mejores de toda la
// zona pueden no incluir ninguna de una cadena con descuentos más chicos.
async function cargarOfertasCadena(cadena) {
  const clave = `${paramZona()}|${cadena}`;
  if (!estado.ofertasPorCadena[clave]) {
    $('#lista-ofertas').innerHTML = esqueleto(2);
    try {
      estado.ofertasPorCadena[clave] = await api(conZona(`/api/ofertas?limit=150&cadena=${encodeURIComponent(cadena)}`));
    } catch (e) {
      $('#lista-ofertas').innerHTML = `<div class="vacio-grande error"><p>${esc(e.message)}</p></div>`;
      return;
    }
  }
  if (estado.ofertasCadena === cadena) renderOfertasVista();
}

function renderOfertasVista() {
  const c = estado.ofertasCadena;
  const deCadena = c ? estado.ofertasPorCadena[`${paramZona()}|${c}`] : null;
  if (c && !deCadena) {
    cargarOfertasCadena(c);
    return;
  }
  const l = c ? deCadena : estado.ofertas;
  if (estado.errorOfertas) {
    $('#lista-ofertas').innerHTML = `<div class="vacio-grande error"><p>${esc(estado.errorOfertas)}</p><button type="button" class="btn" id="reintentar-ofertas">Reintentar</button></div>`;
    $('#reintentar-ofertas').addEventListener('click', cargarOfertas);
    return;
  }
  $('#lista-ofertas').innerHTML = l.length
    ? `<ul>${l.map(htmlOferta).join('')}</ul>`
    : `<div class="vacio-grande"><p>${c ? `${esc(c)} no informó ofertas hoy en tu zona.` : 'Hoy no hay ofertas informadas.'}</p>${c ? '<p class="ayuda">Algunas cadenas informan solo el precio de lista al SEPA, sin las promos.</p>' : ''}</div>`;
}

// ───────────────────────── Ficha de producto ─────────────────────────
let fichaCtrl;
async function abrirFicha(id) {
  const f = $('#ficha');
  f.dataset.id = id;
  $('#ficha-titulo').textContent = 'Cargando…';
  $('#ficha-sub').textContent = '';
  $('#ficha-cuerpo').innerHTML = '<div class="esqueleto-bloque" aria-hidden="true"></div>';
  if (!f.open) f.showModal();
  fichaCtrl?.abort();
  fichaCtrl = new AbortController();
  try {
    const [p, hist] = await Promise.all([
      api(conZona(`/api/producto/${encodeURIComponent(id)}`), { signal: fichaCtrl.signal }),
      api(conZona(`/api/historico?producto_id=${encodeURIComponent(id)}&dias=180`), { signal: fichaCtrl.signal }),
    ]);
    $('#ficha-titulo').textContent = capitalizar(p.producto);
    $('#ficha-sub').textContent = [p.marca && capitalizar(p.marca), p.presentacion, `Código ${p.producto_id}`].filter(Boolean).join(' · ');

    // Serie por cadena (mínimo entre sus sucursales cada día)
    const porCadena = {};
    for (const r of hist) {
      if (r.mejor_precio == null) continue;
      const m = (porCadena[r.cadena] ||= {});
      if (m[r.fecha] == null || r.mejor_precio < m[r.fecha]) m[r.fecha] = r.mejor_precio;
    }
    const series = Object.entries(porCadena).map(([nombre, m]) => ({ nombre, puntos: Object.entries(m).map(([x, y]) => ({ x, y })) }));
    const grafico = graficoLineas(series);
    const variaciones = series
      .map((s) => {
        const ps = s.puntos.sort((a, b) => a.x.localeCompare(b.x));
        if (ps.length < 2) return null;
        const v = ((ps[ps.length - 1].y - ps[0].y) / ps[0].y) * 100;
        return `<li><b>${esc(s.nombre)}</b> ${v > 0 ? 'subió' : v < 0 ? 'bajó' : 'se mantuvo'} ${v ? esc(pct(Math.abs(v), 1)) : ''} desde el ${esc(fechaCorta(ps[0].x))}</li>`;
      })
      .filter(Boolean)
      .join('');

    const mejor = p.precios[0]?.mejor_precio;
    const fechaRef = p.precios.reduce((m, x) => (x.fecha > m ? x.fecha : m), '');
    $('#ficha-cuerpo').innerHTML = `
      ${p.vigente ? `<ol class="precios">${p.precios.map((pr, i) => htmlFilaPrecio(pr, mejor, fechaRef, i)).join('')}</ol>` : `<p class="aviso">Este producto no tiene precios vigentes en ${esc(nombreZona())}. Último dato: ${esc(fechaCorta(p.ultima_fecha))}.</p>`}
      <div id="ficha-acciones" class="acciones"></div>
      <h3 class="titulo-chico">Evolución del precio</h3>
      ${grafico || '<p class="ayuda">Todavía no hay suficientes días de datos para mostrar la evolución.</p>'}
      ${variaciones ? `<ul class="variaciones">${variaciones}</ul>` : ''}`;
    renderAccionesFicha(id, p.producto);
    history.replaceState(null, '', `${location.hash.split('?')[0] || '#/buscar'}?p=${encodeURIComponent(id)}`);
  } catch (e) {
    if (e.name === 'AbortError') return;
    $('#ficha-titulo').textContent = e.status === 404 ? 'Producto no encontrado' : 'No pudimos cargar el producto';
    $('#ficha-cuerpo').innerHTML = `<p>${esc(e.status === 404 ? 'Ese código no aparece en ningún supermercado de la zona.' : e.message)}</p>`;
  }
}

function renderAccionesFicha(id, nombre) {
  const cont = $('#ficha-acciones');
  if (!cont) return;
  cont.innerHTML = `${htmlAccionesProducto({ producto_id: id, producto: nombre })}<button type="button" class="btn btn-texto" data-compartir-producto="${esc(id)}" data-nombre="${esc(nombre)}">Compartir</button>`;
}

function cerrarFicha() {
  const f = $('#ficha');
  if (f.open) f.close();
}

// ───────────────────────── Escáner (BarcodeDetector) ─────────────────────────
let streamCamara;
async function abrirEscaner() {
  const d = $('#escaner');
  const video = $('#video-escaner');
  $('#escaner-estado').textContent = 'Pidiendo permiso para usar la cámara…';
  d.showModal();
  try {
    const formatos = await BarcodeDetector.getSupportedFormats();
    const detector = new BarcodeDetector({ formats: formatos.filter((f) => /ean|upc|code_128/.test(f)) });
    streamCamara = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    video.srcObject = streamCamara;
    await video.play();
    $('#escaner-estado').textContent = 'Buscando código…';
    const loop = async () => {
      if (!d.open) return;
      try {
        const codigos = await detector.detect(video);
        const c = codigos.find((x) => /^\d{8,14}$/.test(x.rawValue));
        if (c) {
          navigator.vibrate?.(60);
          cerrarEscaner();
          $('#q').value = c.rawValue;
          location.hash = '#/buscar';
          buscar(true);
          return;
        }
      } catch { /* frame no listo */ }
      setTimeout(loop, 200);
    };
    loop();
  } catch (e) {
    $('#escaner-estado').textContent = e.name === 'NotAllowedError' ? 'Sin permiso para la cámara. Podés escribir el código a mano en el buscador.' : 'No pudimos abrir la cámara en este dispositivo.';
  }
}
function cerrarEscaner() {
  streamCamara?.getTracks().forEach((t) => t.stop());
  streamCamara = null;
  const d = $('#escaner');
  if (d.open) d.close();
}

// ───────────────────────── Info ─────────────────────────
async function cargarSucursales() {
  try {
    const s = await api('/api/sucursales');
    const orden = estado.config.ciudades.map((c) => c.id);
    s.sort((a, b) => orden.indexOf(a.ciudad) - orden.indexOf(b.ciudad));
    $('#tabla-sucursales tbody').innerHTML = s
      .map((x) => {
        const atraso = x.ultima_fecha && estado.fechaDatos ? diasEntre(x.ultima_fecha, estado.fechaDatos) : null;
        return `<tr><th scope="row"><b>${esc(x.cadena)}</b><small>${esc(x.direccion)}</small></th>
          <td>${esc(nombreCiudad(x.ciudad))}</td>
          <td>${x.ultima_fecha ? `${esc(fechaCorta(x.ultima_fecha))}${atraso ? ` <span class="viejo">${atraso} día${atraso === 1 ? '' : 's'} de atraso</span>` : ''}` : '<span class="viejo">No informa a SEPA</span>'}</td>
          <td class="num">${x.productos ? x.productos.toLocaleString('es-AR') : '—'}</td></tr>`;
      })
      .join('');
  } catch (e) {
    $('#tabla-sucursales tbody').innerHTML = `<tr><td colspan="4">${esc(e.message)}</td></tr>`;
  }
}

// ───────────────────────── Eventos ─────────────────────────
function enlazarEventos() {
  window.addEventListener('hashchange', alCambiarHash);
  $('#q').addEventListener('input', alEscribir);
  $('#form-busqueda').addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(debounce);
    buscar(true);
    $('#q').blur();
  });
  $('#orden').addEventListener('change', (e) => {
    estado.busqueda.orden = e.target.value;
    buscar(true);
  });
  $('#cargar-mas').addEventListener('click', () => {
    estado.busqueda.offset += 30;
    buscar(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement.tagName)) {
      e.preventDefault();
      location.hash = '#/buscar';
      $('#q').focus();
    }
  });

  // Delegación global de clicks
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button, a');
    if (!t) return;
    if (t.dataset.zona) {
      cambiarZona(t.dataset.zona);
      toast(`Mostrando precios de ${nombreZona()}`);
    } else if ('cambiarZona' in t.dataset) {
      location.hash = '#/info';
      setTimeout(() => $('#zona-select').focus(), 50);
    } else if (t.dataset.sug) {
      $('#q').value = t.dataset.sug;
      buscar(true);
    } else if ('cadenaFiltro' in t.dataset) {
      estado.cadenaFiltro = t.dataset.cadenaFiltro || null;
      renderChipsCadenas();
      buscar(true);
    } else if (t.classList.contains('chip-rubro')) {
      estado.rubro = t.dataset.rubro || null;
      renderChipsRubros();
      buscar(true);
    } else if ('ofCadena' in t.dataset) {
      estado.ofertasCadena = t.dataset.ofCadena || null;
      renderChipsOfertas();
      renderOfertasVista();
    } else if (t.dataset.agregar) {
      agregarAlChanguito(t.dataset.agregar, t.dataset.nombre);
      if (!$('#ficha').open) return;
      renderAccionesFicha(t.dataset.agregar, t.dataset.nombre);
    } else if (t.dataset.paso) {
      const id = t.closest('.stepper').dataset.id;
      cambiarCantidad(id, Number(t.dataset.paso));
      if (!$('#vista-changuito').hidden) renderChanguito();
      if ($('#ficha').open && $('#ficha').dataset.id === id) renderAccionesFicha(id, estado.changuito[id]?.nombre || $('#ficha-titulo').textContent);
    } else if (t.dataset.seguir) {
      toggleSeguir(t.dataset.seguir, t.dataset.nombre);
    } else if (t.dataset.ficha) {
      abrirFicha(t.dataset.ficha);
    } else if (t.dataset.dejar) {
      toggleSeguir(t.dataset.dejar, '');
    } else if (t.dataset.compartirProducto) {
      compartir({ titulo: capitalizar(t.dataset.nombre), texto: `${capitalizar(t.dataset.nombre)}: compará precios en Viedma`, url: `${location.origin}/#/buscar?p=${encodeURIComponent(t.dataset.compartirProducto)}` });
    } else if ('cerrar' in t.dataset) {
      const d = t.closest('dialog');
      if (d === $('#escaner')) cerrarEscaner();
      else if (d === $('#ficha')) cerrarFicha();
    }
  });

  $('#ficha').addEventListener('close', () => {
    fichaCtrl?.abort();
    if (/[?&]p=/.test(location.hash)) history.replaceState(null, '', location.hash.replace(/[?&]p=[^&]*/, ''));
  });
  $('#ficha').addEventListener('click', (e) => { if (e.target === e.currentTarget) cerrarFicha(); });
  $('#escaner').addEventListener('close', cerrarEscaner);

  $('#btn-pedido').addEventListener('click', armarPedidoCanasta);
  $('#pedido-panel').addEventListener('change', (e) => {
    if (e.target.matches('[data-pedido-item]')) actualizarTotalPedido();
  });
  $('#pedido-panel').addEventListener('click', (e) => {
    if (e.target.closest('#pedido-cargar')) cargarPedidoAlChanguito();
    else if (e.target.closest('#pedido-cerrar')) $('#pedido-panel').hidden = true;
  });

  $('#ch-vaciar').addEventListener('click', () => {
    const copia = estado.changuito;
    estado.changuito = {};
    guardarChanguito();
    renderChanguito();
    toast('Vaciaste el changuito', { accion: 'Deshacer', alAccion: () => { estado.changuito = copia; guardarChanguito(); renderChanguito(); } });
  });
  $('#ch-compartir').addEventListener('click', () => compartir({ titulo: 'Mi changuito', texto: `Mi lista de compras:\n${textoChanguito()}`, url: linkChanguito() }));
  $('#ch-copiar').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(textoChanguito());
      toast('Lista copiada');
    } catch {
      toast('No pudimos copiar la lista', { tipo: 'error' });
    }
  });

  $('#lista-seguidos').addEventListener('change', (e) => {
    const inp = e.target.closest('[data-objetivo]');
    if (inp) guardarObjetivo(inp.dataset.objetivo, inp.value.trim());
  });

  $('#form-mail').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#mail').value.trim();
    try {
      await api('/api/dispositivo', { method: 'POST', headers: H, body: { email } });
      toast(email ? 'Mail guardado' : 'Sacaste tu mail: no te mandamos más avisos por ahí');
      $('#mail-ayuda').textContent = '';
    } catch (err) {
      $('#mail-ayuda').textContent = err.message;
      $('#mail').focus();
    }
  });
  $('#telegram-desvincular').addEventListener('click', async () => {
    await api('/api/dispositivo/telegram', { method: 'DELETE', headers: H }).catch(() => {});
    estado.telegramVinculado = false;
    renderTelegram();
    toast('Telegram desvinculado');
  });

  $('#zona-select').addEventListener('change', (e) => cambiarZona(e.target.value));

  // Tema
  const sel = $('#tema');
  try { sel.value = localStorage.getItem('tema') || 'auto'; } catch { /* */ }
  sel.addEventListener('change', () => {
    try { localStorage.setItem('tema', sel.value); } catch { /* */ }
    if (sel.value === 'auto') delete document.documentElement.dataset.tema;
    else document.documentElement.dataset.tema = sel.value;
  });

  // Instalar PWA
  let promptInstalar;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    promptInstalar = e;
    $('#btn-instalar').hidden = false;
    $('#instalar-ayuda').hidden = true;
  });
  $('#btn-instalar').addEventListener('click', async () => {
    promptInstalar?.prompt();
    await promptInstalar?.userChoice;
    $('#btn-instalar').hidden = true;
  });

  // Conexión
  const conexion = () => ($('#sin-conexion').hidden = navigator.onLine);
  window.addEventListener('online', () => { conexion(); cargarEstado(); });
  window.addEventListener('offline', conexion);
  conexion();

  if ('BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia) {
    $('#btn-escanear').hidden = false;
    $('#btn-escanear').addEventListener('click', abrirEscaner);
  }
}

// ───────────────────────── Vecinos ─────────────────────────
const vecinos = iniciarVecinos({ H, conZona, paramZona, ciudadesDeZona, nombreCiudad, variasCiudades, toast });

// ───────────────────────── Inicio ─────────────────────────
async function iniciar() {
  try { localStorage.removeItem('cadenas_ocultas'); } catch { /* */ }
  renderSugerencias();
  renderChipsCadenas();
  renderChipsRubros();
  renderChipsOfertas();
  actualizarBadge();
  enlazarEventos();
  // La config (ciudades, zonas, cadenas) llega primero: la búsqueda inicial
  // de un link compartido la necesita para mostrar la ciudad de cada sucursal.
  await cargarConfig();
  prepararOnline();
  alCambiarHash();
  await Promise.all([cargarEstado(), cargarSeguidos()]);
  cargarOfertas();
  cargarCanales();
  if (estado.zona) api('/api/dispositivo/ciudades', { method: 'PUT', headers: H, body: { ciudades: estado.zona } }).catch(() => {});
  if (estado.busqueda.productos.length) renderResultados(); // refresca campanitas
}

iniciar();
