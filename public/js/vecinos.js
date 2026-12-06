// Pestaña "Comercios" (ruta #/vecinos): precios de todo lo que no informa
// al SEPA (ropa, ferretería, corralones, muebles…), de tres fuentes: la web
// de cada comercio, los vecinos y los precios testigo de la provincia; y el
// directorio de comercios de la zona.
import { esc, pesos, api, ErrorApi, fechaCorta } from './util.js';

const $ = (s, r = document) => r.querySelector(s);

const ETIQUETA_FUENTE = {
  etiqueta: 'en el comercio',
  ticket: 'en un ticket',
  publicacion: 'en una publicación',
  folleto: 'del folleto de ofertas',
  otro: '',
};

function haceCuanto(iso) {
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 2) return 'recién';
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'ayer' : `hace ${d} días`;
}

// Achica la foto a 1568 px (el máximo que usa la IA sin recortar) y la
// re-codifica a JPEG: pesa menos, sube rápido con datos móviles y pierde
// los metadatos (GPS) ya en el celular.
async function prepararFoto(archivo) {
  let img;
  try {
    img = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
  } catch {
    img = await new Promise((ok, mal) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => mal(new Error('No pudimos abrir esa imagen'));
      i.src = URL.createObjectURL(archivo);
    });
  }
  const w = img.width;
  const h = img.height;
  const escala = Math.min(1, 1568 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * escala);
  canvas.height = Math.round(h * escala);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, mal) => canvas.toBlob((b) => (b ? ok(b) : mal(new Error('No pudimos preparar la foto'))), 'image/jpeg', 0.85));
}

// ── Folletos de varias páginas ──
const MAX_PAGINAS_FOLLETO = 24;
let pdfjsCargado = null;
function pdfjs() {
  pdfjsCargado ||= import('/vendor/pdfjs/pdf.min.mjs').then((m) => {
    m.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
    return m;
  });
  return pdfjsCargado;
}

// Cada página del PDF -> JPEG de hasta 1568 px (lo que lee bien la IA).
async function paginasDePdf(datos, alAvanzar) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: datos, isEvalSupported: false }).promise;
  const total = Math.min(doc.numPages, MAX_PAGINAS_FOLLETO);
  const out = [];
  for (let n = 1; n <= total; n++) {
    alAvanzar?.(n, total);
    const pagina = await doc.getPage(n);
    const base = pagina.getViewport({ scale: 1 });
    const escala = Math.min(3, 1568 / Math.max(base.width, base.height));
    const vp = pagina.getViewport({ scale: escala });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const c2d = canvas.getContext('2d');
    c2d.fillStyle = '#fff';
    c2d.fillRect(0, 0, canvas.width, canvas.height);
    await pagina.render({ canvasContext: c2d, viewport: vp }).promise;
    out.push(await new Promise((ok, mal) => canvas.toBlob((b) => (b ? ok(b) : mal(new Error('No pudimos convertir la página'))), 'image/jpeg', 0.85)));
    pagina.cleanup();
  }
  await doc.destroy();
  return { paginas: out, total: doc.numPages };
}

export function iniciarVecinos(ctx) {
  const { H, conZona, paramZona, ciudadesDeZona, nombreCiudad, variasCiudades, toast } = ctx;
  const estado = {
    config: { rubros: [], extractor: false, dias_vigencia: 60 },
    rubro: null,
    fuente: null, // null | vecinos | web | testigo
    comercio: null, // { id, nombre } para ver los precios de un comercio
    modo: 'precios',
    dir: { q: '', offset: 0, total: 0, lista: [], soloWeb: false, ctrl: null },
    q: '',
    offset: 0,
    total: 0,
    reportes: [],
    comercios: [],
    foto: null, // { id, url }
    items: [], // lo que leyó la IA
    itemActual: null, // índice del item elegido de la lista
    publicados: new Set(), // índices ya publicados de esta foto
    ctrl: null,
  };

  // ── Datos ──
  async function cargarConfig() {
    try {
      estado.config = await api('/api/reportes/config');
    } catch { /* defaults */ }
    renderChipsRubros();
    $('#rubro-reporte').innerHTML = estado.config.rubros.map((r) => `<option>${esc(r)}</option>`).join('');
  }

  async function cargarComercios() {
    try {
      estado.comercios = await api(conZona('/api/comercios'));
    } catch {
      estado.comercios = [];
    }
    const porCiudad = {};
    for (const c of estado.comercios) (porCiudad[c.ciudad] ||= []).push(c);
    const sel = $('#comercio-reporte');
    const previo = sel.value;
    sel.innerHTML =
      '<option value="">Elegí el comercio…</option>' +
      Object.entries(porCiudad)
        .map(
          ([ciudad, cs]) =>
            `<optgroup label="${esc(nombreCiudad(ciudad))}">${cs
              .map((c) => `<option value="${c.id}">${esc(c.nombre)}${c.direccion ? ` (${esc(c.direccion)})` : ''}</option>`)
              .join('')}</optgroup>`
        )
        .join('') +
      '<option value="nuevo">+ Otro comercio que no está en la lista</option>';
    if (previo) sel.value = previo;
    $('#ciudad-reporte').innerHTML = ciudadesDeZona()
      .map((id) => `<option value="${esc(id)}">${esc(nombreCiudad(id))}</option>`)
      .join('');
  }

  // ── Listado ──
  function renderChipsRubros() {
    const html = [null, ...estado.config.rubros]
      .map((r) => `<button type="button" class="chip" data-rubro-vecinos="${esc(r || '')}" aria-pressed="${estado.rubro === r}">${esc(r || 'Todos')}</button>`)
      .join('');
    $('#chips-rubros-vecinos').innerHTML = html;
    $('#chips-rubros-directorio').innerHTML = html;
  }

  function htmlReporte(r, { compacto = false } = {}) {
    const lugar = [r.comercio.nombre, r.comercio.direccion, variasCiudades() ? nombreCiudad(r.comercio.ciudad) : null].filter(Boolean).join(', ');
    const meta = [r.marca, r.presentacion].filter(Boolean).join(' · ');
    const fuente = ETIQUETA_FUENTE[r.fuente];
    if (r.fuente === 'web' || r.fuente === 'testigo') return htmlPrecioSistema(r, lugar, meta, compacto);
    const votos = r.mio
      ? `<span class="ayuda">Lo reportaste vos</span> <button type="button" class="btn-texto" data-borrar-reporte="${r.id}">Borrar</button>`
      : `<span class="pregunta-voto">¿Sigue a este precio?</span>
         <button type="button" class="voto" data-voto="1" data-reporte="${r.id}" aria-pressed="${r.mi_voto === 1}">Sí <b>${r.confirmaciones}</b></button>
         <button type="button" class="voto" data-voto="-1" data-reporte="${r.id}" aria-pressed="${r.mi_voto === -1}">No <b>${r.desmentidas}</b></button>`;
    return `<li class="reporte${compacto ? ' compacto' : ''}" data-id="${r.id}">
      ${r.foto_url ? `<a class="reporte-foto" href="${esc(r.foto_url)}" target="_blank" rel="noopener" aria-label="Ver la foto"><img src="${esc(r.foto_url)}" alt="" loading="lazy" width="72" height="72" /></a>` : '<span class="reporte-foto sin-foto" aria-hidden="true"></span>'}
      <div class="reporte-cuerpo">
        <p class="reporte-producto">${esc(r.producto)}</p>
        ${meta ? `<p class="meta">${esc(meta)}</p>` : ''}
        <p class="reporte-lugar">${esc(lugar)}</p>
        <p class="reporte-origen">Reportado por un vecino ${esc(haceCuanto(r.creado_en))}${fuente ? `, ${esc(fuente)}` : ''}${r.vence_en ? `. Válido hasta el ${esc(fechaCorta(r.vence_en))}` : ''}</p>
        <div class="reporte-votos">${votos}</div>
      </div>
      <div class="reporte-precio">
        <span class="precio">${esc(pesos(r.precio))}</span>
        ${r.precio_lista ? `<s class="antes">${esc(pesos(r.precio_lista))}</s>` : ''}
      </div>
    </li>`;
  }

  // Precios que no cargó un vecino: la web del comercio o el precio testigo.
  function htmlPrecioSistema(r, lugar, meta, compacto) {
    const web = r.fuente === 'web';
    const enlace = r.url && /^https?:\/\//.test(r.url) ? `<a class="link-fuerte" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${web ? 'Ver en su web' : 'Ver el listado oficial'}</a>` : '';
    const origen = web
      ? `Publicado en la web del comercio. Actualizado ${esc(haceCuanto(r.creado_en))}.`
      : `Precio testigo: lo que pagó el Gobierno de Río Negro${r.presentacion ? ` (${esc(r.presentacion.replace('Compras del Estado ', ''))})` : ''}. Es una referencia, no un precio de mostrador.`;
    return `<li class="reporte reporte-${web ? 'web' : 'testigo'}${compacto ? ' compacto' : ''}" data-id="${r.id}">
      <span class="reporte-foto sin-foto insignia-fuente" aria-hidden="true">${web ? 'WEB' : 'REF'}</span>
      <div class="reporte-cuerpo">
        <p class="reporte-producto">${esc(r.producto)}</p>
        ${meta && web ? `<p class="meta">${esc(meta)}</p>` : ''}
        <p class="reporte-lugar">${esc(web ? lugar : 'Gobierno de Río Negro')}</p>
        <p class="reporte-origen">${origen}</p>
        ${enlace ? `<div class="reporte-votos">${enlace}</div>` : ''}
      </div>
      <div class="reporte-precio">
        <span class="precio">${esc(pesos(r.precio))}</span>
        ${r.precio_lista ? `<s class="antes">${esc(pesos(r.precio_lista))}</s>` : ''}
      </div>
    </li>`;
  }

  function renderChipsFuente() {
    $('#chips-fuente-vecinos').innerHTML = [
      [null, 'Todos los precios'],
      ['web', 'Webs de comercios'],
      ['vecinos', 'Vecinos'],
      ['testigo', 'Precio testigo'],
    ]
      .map(([v, t]) => `<button type="button" class="chip" data-fuente-vecinos="${v || ''}" aria-pressed="${estado.fuente === v}">${esc(t)}</button>`)
      .join('');
    const f = $('#filtro-comercio');
    f.hidden = !estado.comercio;
    if (estado.comercio) f.innerHTML = `Precios de <strong>${esc(estado.comercio.nombre)}</strong> <button type="button" class="btn-texto" data-quitar-comercio>Ver todos</button>`;
  }

  // ── Directorio ──
  function mapsUrl(c) {
    const q = c.lat != null ? `${c.lat},${c.lon}` : [c.nombre, c.direccion, nombreCiudad(c.ciudad)].filter(Boolean).join(', ');
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  }

  function htmlComercio(c) {
    const datos = [c.rubro, c.direccion, variasCiudades() ? nombreCiudad(c.ciudad) : null].filter(Boolean).join(' · ');
    const acciones = [];
    if (c.reportes) acciones.push(`<button type="button" class="btn btn-chico" data-ver-precios-comercio="${c.id}" data-nombre="${esc(c.nombre)}">Ver ${c.reportes} precio${c.reportes === 1 ? '' : 's'}</button>`);
    if (c.web && /^https?:\/\//.test(c.web)) acciones.push(`<a class="btn btn-secundario btn-chico" href="${esc(c.web)}" target="_blank" rel="noopener noreferrer">Web</a>`);
    if (c.instagram) acciones.push(`<a class="btn btn-secundario btn-chico" href="https://www.instagram.com/${encodeURIComponent(c.instagram)}/" target="_blank" rel="noopener noreferrer">Instagram</a>`);
    if (c.facebook) acciones.push(`<a class="btn btn-secundario btn-chico" href="https://www.facebook.com/${c.facebook.split('/').map(encodeURIComponent).join('/')}" target="_blank" rel="noopener noreferrer">Facebook</a>`);
    if (c.tiktok) acciones.push(`<a class="btn btn-secundario btn-chico" href="https://www.tiktok.com/@${encodeURIComponent(c.tiktok)}" target="_blank" rel="noopener noreferrer">TikTok</a>`);
    if (c.telefono) acciones.push(`<a class="btn btn-secundario btn-chico" href="tel:${esc(c.telefono.replace(/[^\d+]/g, ''))}">Llamar</a>`);
    acciones.push(`<a class="btn btn-secundario btn-chico" href="${esc(mapsUrl(c))}" target="_blank" rel="noopener noreferrer">Cómo llegar</a>`);
    let estadoWeb = '';
    if (c.tienda_ok) estadoWeb = `<p class="ok-extraccion">Leemos los precios de su tienda online todos los días.</p>`;
    else if (c.tienda_estado === 'pendiente') estadoWeb = '<p class="ayuda">Tiene tienda online: sus precios aparecen en la próxima lectura.</p>';
    const sumar = !c.web && !c.instagram && !c.facebook && !c.tiktok && !c.sepa ? `<button type="button" class="btn-texto" data-sumar-web="${c.id}">¿Tiene web, tienda online o Instagram? Sumala</button>` : '';
    return `<li class="comercio" data-comercio="${c.id}">
      <p class="comercio-nombre">${esc(c.nombre)}${c.sepa ? ' <span class="etiqueta-chica">Precios oficiales SEPA</span>' : ''}</p>
      ${datos ? `<p class="meta">${esc(datos)}</p>` : ''}
      ${estadoWeb}
      <div class="acciones-fila">${acciones.join('')}</div>
      ${sumar}
      <form class="form-web" data-form-web="${c.id}" hidden>
        <label class="campo">Web, tienda online o Instagram
          <input name="web" type="text" inputmode="url" autocomplete="off" placeholder="mitienda.com.ar o instagram.com/mitienda" required maxlength="200" />
        </label>
        <button type="submit" class="btn btn-chico">Guardar</button>
      </form>
    </li>`;
  }

  async function cargarDirectorio(reiniciar = true) {
    const d = estado.dir;
    if (reiniciar) {
      d.offset = 0;
      d.lista = [];
    }
    d.ctrl?.abort();
    d.ctrl = new AbortController();
    const params = new URLSearchParams({ directorio: 1, limit: 30, offset: d.offset });
    if (d.q) params.set('q', d.q);
    if (estado.rubro) params.set('rubro', estado.rubro);
    if (d.soloWeb) params.set('con_web', 1);
    if (paramZona()) params.set('ciudades', paramZona());
    try {
      const r = await api(`/api/comercios?${params}`, { signal: d.ctrl.signal });
      d.total = r.total;
      d.lista = [...d.lista, ...r.resultados];
      $('#conteo-directorio').textContent = d.total ? `${d.total} comercio${d.total === 1 ? '' : 's'}` : '';
      $('#lista-comercios').innerHTML = d.lista.length
        ? d.lista.map(htmlComercio).join('')
        : '<li class="vacio-grande"><p>No encontramos comercios con ese filtro en tu zona.</p></li>';
      $('#mas-comercios').hidden = d.lista.length >= d.total;
    } catch (e) {
      if (e.name === 'AbortError') return;
      $('#lista-comercios').innerHTML = `<li class="vacio-grande error"><p>${esc(e.message)}</p></li>`;
    }
  }

  function cambiarModo(modo) {
    estado.modo = modo;
    for (const b of document.querySelectorAll('[data-modo-comercios]')) b.setAttribute('aria-pressed', String(b.dataset.modoComercios === modo));
    $('#panel-precios-comercios').hidden = modo !== 'precios';
    $('#panel-directorio').hidden = modo !== 'directorio';
    renderChipsRubros();
    if (modo === 'directorio') cargarDirectorio(true);
    else cargarReportes(true);
  }

  async function guardarWeb(formWeb) {
    const id = formWeb.dataset.formWeb;
    const valor = formWeb.web.value.trim();
    const cuerpo = /instagram\.com|^@/.test(valor) ? { instagram: valor } : { web: valor };
    try {
      const r = await api(`/api/comercios/${encodeURIComponent(id)}/web`, { method: 'POST', headers: H, body: cuerpo });
      toast(r.revisando ? '¡Gracias! Si es una tienda online, vamos a leer sus precios.' : '¡Gracias! Ya quedó cargado.');
      cargarDirectorio(true);
    } catch (e) {
      toast(e.message, { tipo: 'error' });
    }
  }

  async function cargarReportes(reiniciar = true) {
    if (reiniciar) {
      estado.offset = 0;
      estado.reportes = [];
    }
    estado.ctrl?.abort();
    estado.ctrl = new AbortController();
    const params = new URLSearchParams({ limit: 20, offset: estado.offset });
    if (estado.q) params.set('q', estado.q);
    if (estado.rubro) params.set('rubro', estado.rubro);
    if (estado.fuente) params.set('fuente', estado.fuente);
    if (estado.comercio) params.set('comercio_id', estado.comercio.id);
    if (paramZona() && !estado.comercio) params.set('ciudades', paramZona());
    renderChipsFuente();
    try {
      const d = await api(`/api/reportes?${params}`, { headers: H, signal: estado.ctrl.signal });
      estado.total = d.total;
      estado.reportes = [...estado.reportes, ...d.resultados];
      renderLista();
    } catch (e) {
      if (e.name === 'AbortError') return;
      $('#lista-reportes').innerHTML = `<li class="vacio-grande error"><p>${esc(e.message)}</p></li>`;
    }
  }

  function renderLista() {
    const n = estado.total;
    $('#conteo-vecinos').textContent = n ? `${n} precio${n === 1 ? '' : 's'}` : '';
    $('#lista-reportes').innerHTML = estado.reportes.length
      ? estado.reportes.map((r) => htmlReporte(r)).join('')
      : `<li class="vacio-grande"><p>${estado.q || estado.rubro || estado.fuente || estado.comercio ? 'Todavía no hay precios de eso en tu zona.' : 'Todavía no hay precios cargados en tu zona.'}</p><button type="button" class="btn" data-reportar>Reportá uno que hayas visto</button></li>`;
    $('#mas-reportes').hidden = estado.reportes.length >= n;
  }

  // Para la pestaña Buscar: reportes que coinciden con la búsqueda.
  async function buscarParaBusqueda(q, signal) {
    const params = new URLSearchParams({ q, limit: 6 });
    if (paramZona()) params.set('ciudades', paramZona());
    try {
      return await api(`/api/reportes?${params}`, { headers: H, signal });
    } catch {
      return { total: 0, resultados: [] };
    }
  }

  function htmlSeccionBusqueda(d, q) {
    if (!d.total) {
      return `<div class="invitar-reporte"><p>¿Lo viste en algún comercio de la zona que no aparece acá?</p><button type="button" class="btn btn-secundario" data-reportar data-producto="${esc(q)}">Reportar el precio</button></div>`;
    }
    return `<section class="seccion-vecinos" aria-labelledby="t-res-vecinos">
      <h2 id="t-res-vecinos">En otros comercios de la zona</h2>
      <ul class="lista-reportes">${d.resultados.map((r) => htmlReporte(r, { compacto: true })).join('')}</ul>
      ${d.total > d.resultados.length ? `<a class="link-fuerte" href="#/vecinos" data-ver-vecinos="${esc(q)}">Ver los ${d.total} precios</a>` : ''}
    </section>`;
  }

  // ── Formulario ──
  const form = () => $('#form-reporte');

  function abrirReporte({ producto = '' } = {}) {
    const f = form();
    f.reset();
    estado.foto = null;
    estado.items = [];
    estado.itemActual = null;
    estado.publicados = new Set();
    $('#foto-preview').hidden = true;
    $('#foto-label').textContent = 'Sacar o elegir una foto';
    $('#extraccion').innerHTML = '';
    $('#folleto-estado').innerHTML = '';
    $('#folleto-url').value = '';
    $('#folleto-completo').open = false;
    $('#error-reporte').textContent = '';
    $('#comercio-nuevo').hidden = true;
    if (producto) f.producto.value = producto;
    if (estado.rubro) f.rubro.value = estado.rubro;
    cargarComercios();
    $('#dialogo-reporte').showModal();
  }

  function completarCon(item, tipo) {
    const f = form();
    f.producto.value = item.producto || '';
    f.precio.value = item.precio != null ? String(item.precio).replace('.', ',') : '';
    f.precio_lista.value = item.precio_lista != null ? String(item.precio_lista).replace('.', ',') : '';
    f.marca.value = item.marca || '';
    f.presentacion.value = item.presentacion || '';
    if (tipo && f.fuente.querySelector(`option[value="${tipo}"]`)) f.fuente.value = tipo;
    form().dataset.ia = '1';
  }

  function sugerirComercio(nombre) {
    if (!nombre) return;
    const n = nombre.toLowerCase();
    const c = estado.comercios.find((x) => n.includes(x.nombre.toLowerCase()) || x.nombre.toLowerCase().includes(n));
    if (c && !form().comercio_id.value) form().comercio_id.value = String(c.id);
  }

  async function alElegirFoto(archivo) {
    const ex = $('#extraccion');
    $('#error-reporte').textContent = '';
    try {
      ex.innerHTML = '<p class="ayuda">Preparando la foto…</p>';
      const blob = await prepararFoto(archivo);
      const prev = $('#foto-preview');
      prev.src = URL.createObjectURL(blob);
      prev.hidden = false;
      $('#foto-label').textContent = 'Cambiar foto';
      ex.innerHTML = '<p class="ayuda">Subiendo la foto…</p>';
      const res = await fetch('/api/fotos', { method: 'POST', headers: { ...H, 'Content-Type': 'image/jpeg' }, body: blob });
      const d = await res.json();
      if (!res.ok) throw new ErrorApi(d.error || 'No pudimos subir la foto', res.status);
      estado.foto = d;
      if (!estado.config.extractor) {
        ex.innerHTML = '<p class="ayuda">Foto lista. Completá los datos abajo.</p>';
        return;
      }
      ex.innerHTML = '<p class="ayuda leyendo">Leyendo los precios de la foto…</p>';
      const r = await api(`/api/fotos/${encodeURIComponent(d.id)}/extraer`, { method: 'POST', headers: H, timeout: 60000 });
      estado.items = r.items || [];
      estado.itemActual = null;
      estado.publicados = new Set();
      estado.tipo = r.tipo;
      estado.vigencia = r.vigencia_hasta;
      sugerirComercio(r.comercio);
      if (r.tipo === 'folleto' || r.tipo === 'ticket' || r.tipo === 'publicacion') form().fuente.value = r.tipo;
      if (!estado.items.length) {
        ex.innerHTML = '<p class="ayuda">No pudimos leer un precio en la foto. Completalo a mano abajo.</p>';
      } else if (estado.items.length === 1) {
        completarCon(estado.items[0], r.tipo);
        ex.innerHTML = '<p class="ok-extraccion">Leímos el precio de la foto. Revisá que esté bien antes de publicar.</p>';
      } else {
        renderItems(`Encontramos ${estado.items.length} precios.`);
      }
    } catch (e) {
      ex.innerHTML = `<p class="ayuda">${esc(e.message)} Podés cargar el precio a mano.</p>`;
    }
  }

  function fechaEnDias(d) {
    return new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  }

  // Lee un folleto de varias páginas: cada página se sube como foto y la
  // lee la IA; todos los productos quedan en una sola lista para publicar.
  async function leerFolleto(archivos) {
    const est = $('#folleto-estado');
    const mostrar = (html) => (est.innerHTML = html);
    if (!estado.config.extractor) {
      mostrar('<p class="error-form">El lector de fotos no está activado en este servidor: cargá los precios a mano.</p>');
      return;
    }
    $('#error-reporte').textContent = '';
    try {
      // 1) Todo a imágenes
      const paginas = [];
      let recortado = false;
      for (const a of archivos) {
        if (paginas.length >= MAX_PAGINAS_FOLLETO) {
          recortado = true;
          break;
        }
        if (a.type === 'application/pdf' || /\.pdf$/i.test(a.name || '')) {
          mostrar('<p class="ayuda leyendo">Abriendo el PDF…</p>');
          const r = await paginasDePdf(new Uint8Array(await a.arrayBuffer()), (n, t) => mostrar(`<p class="ayuda leyendo">Preparando la página ${n} de ${t}…</p>`));
          if (r.total > MAX_PAGINAS_FOLLETO) recortado = true;
          paginas.push(...r.paginas);
        } else if (/^image\//.test(a.type)) paginas.push(a);
      }
      paginas.splice(MAX_PAGINAS_FOLLETO);
      if (!paginas.length) throw new Error('No encontramos páginas para leer. Subí un PDF o imágenes.');

      // 2) Cada página: subir y leer
      estado.items = [];
      estado.itemActual = null;
      estado.publicados = new Set();
      estado.foto = null;
      estado.tipo = 'folleto';
      let vigencia = null;
      let fallidas = 0;
      for (let i = 0; i < paginas.length; i++) {
        mostrar(`<p class="ayuda leyendo">Leyendo la página ${i + 1} de ${paginas.length}… (${estado.items.length} productos hasta ahora)</p>`);
        try {
          const blob = await prepararFoto(paginas[i]);
          const res = await fetch('/api/fotos', { method: 'POST', headers: { ...H, 'Content-Type': 'image/jpeg' }, body: blob });
          const foto = await res.json();
          if (!res.ok) throw new ErrorApi(foto.error || 'No pudimos subir la página', res.status);
          const r = await api(`/api/fotos/${encodeURIComponent(foto.id)}/extraer`, { method: 'POST', headers: H, timeout: 90000 });
          for (const it of r.items || []) estado.items.push({ ...it, foto_id: foto.id, pagina: i + 1 });
          if (r.vigencia_hasta && (!vigencia || r.vigencia_hasta < vigencia)) vigencia = r.vigencia_hasta;
          if (i === 0) sugerirComercio(r.comercio);
        } catch (e) {
          if (e.status === 429) {
            mostrar(`<p class="error-form">${esc(e.message)} Leímos ${i} de ${paginas.length} páginas.</p>`);
            break;
          }
          fallidas++;
        }
      }
      estado.vigencia = vigencia;
      form().fuente.value = 'folleto';
      if (!estado.items.length) {
        mostrar('<p class="error-form">No pudimos leer precios en el folleto. Probá con fotos más nítidas o cargalos a mano.</p>');
        return;
      }
      mostrar(`<p class="ok-extraccion">Listo: ${paginas.length} página${paginas.length === 1 ? '' : 's'} leída${paginas.length === 1 ? '' : 's'}${fallidas ? ` (${fallidas} no se pudieron leer)` : ''}${recortado ? `. Leímos solo las primeras ${MAX_PAGINAS_FOLLETO}` : ''}.</p>`);
      renderItems(`Encontramos ${estado.items.length} productos. Elegí el comercio abajo, revisá la lista y publicá.`);
      $('#extraccion').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      mostrar(`<p class="error-form">${esc(e.message)}</p>`);
    }
  }

  // Trae un folleto desde un enlace (PDF, imagen o página con el folleto).
  async function traerFolleto(url, elegidos) {
    const est = $('#folleto-estado');
    if (!elegidos) {
      if (!url) return;
      est.innerHTML = '<p class="ayuda leyendo">Buscando el folleto…</p>';
    }
    try {
      const archivos = [];
      for (const u of elegidos || [url]) {
        if (elegidos) est.innerHTML = `<p class="ayuda leyendo">Descargando ${archivos.length + 1} de ${elegidos.length}…</p>`;
        const res = await fetch('/api/folletos/traer', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: u }) });
        const tipo = res.headers.get('content-type') || '';
        if (/json/.test(tipo)) {
          const d = await res.json();
          if (!res.ok) throw new Error(d.error || 'No pudimos traer el folleto');
          if (d.pagina && !elegidos) {
            mostrarCandidatos(d);
            return;
          }
          continue;
        }
        if (!res.ok) throw new Error('No pudimos traer el folleto');
        const blob = await res.blob();
        archivos.push(new File([blob], /pdf/.test(tipo) ? 'folleto.pdf' : 'pagina.jpg', { type: tipo.split(';')[0] }));
      }
      if (!archivos.length) throw new Error('No pudimos descargar ninguna página.');
      await leerFolleto(archivos);
    } catch (e) {
      est.innerHTML = `<p class="error-form">${esc(e.message)}</p>`;
    }
  }

  function mostrarCandidatos(d) {
    const nombre = (u) => decodeURIComponent(new URL(u).pathname.split('/').pop() || u).slice(0, 60);
    $('#folleto-estado').innerHTML = `<p class="ayuda">En esa página encontramos:</p>
      ${d.pdfs.map((u) => `<p><button type="button" class="btn btn-chico" data-folleto-pdf="${esc(u)}">Leer el PDF «${esc(nombre(u))}»</button></p>`).join('')}
      ${d.imagenes.length ? `<fieldset class="folleto-imagenes"><legend class="ayuda">Imágenes (marcá las páginas del folleto):</legend>
        ${d.imagenes.map((u, i) => `<label class="check-linea"><input type="checkbox" data-folleto-img="${esc(u)}" ${i < 12 ? 'checked' : ''} /> ${esc(nombre(u))}</label>`).join('')}
        <button type="button" class="btn btn-chico" id="folleto-leer-imagenes">Leer las imágenes marcadas</button></fieldset>` : ''}`;
  }

  function renderItems(mensaje) {
    const pendientes = estado.items.filter((_, i) => !estado.publicados.has(i)).length;
    const vig = estado.vigencia && estado.vigencia >= fechaEnDias(0) ? estado.vigencia : fechaEnDias(7);
    $('#extraccion').innerHTML = `<p class="ok-extraccion">${esc(mensaje)}</p>
      ${pendientes > 1 ? `<div class="lote">
        <p class="lote-titulo">Publicar todos de una vez</p>
        <p class="ayuda">Ideal para folletos de ofertas. Destildá los que estén mal leídos; los demás se publican juntos en el comercio que elijas abajo.</p>
        <label class="campo lote-fecha">Las ofertas valen hasta
          <input type="date" id="lote-vence" value="${esc(vig)}" min="${esc(fechaEnDias(0))}" max="${esc(fechaEnDias(60))}" />
        </label>
      </div>` : ''}
      <ul class="items-extraidos">${estado.items
        .map((it, i) => {
          const hecho = estado.publicados.has(i);
          const elegido = estado.itemActual === i;
          return `<li class="item-fila">
            ${hecho ? '<span class="item-check-hecho" aria-hidden="true">✓</span>' : `<input type="checkbox" class="item-check" data-item-check="${i}" checked aria-label="Incluir ${esc(it.producto)}" />`}
            <button type="button" class="item-extraido${hecho ? ' hecho' : ''}${elegido ? ' elegido' : ''}" data-item="${i}" ${hecho ? 'disabled' : ''} aria-pressed="${elegido}" title="Revisar y publicar solo este">
              <span>${esc(it.producto)}${it.presentacion ? ` <small>${esc(it.presentacion)}</small>` : ''}${it.pagina ? ` <small class="pag">pág. ${it.pagina}</small>` : ''}</span><b>${hecho ? 'publicado' : esc(pesos(it.precio))}</b></button></li>`;
        })
        .join('')}</ul>
      ${pendientes > 1 ? `<button type="button" class="btn" id="publicar-lote">Publicar los ${pendientes} marcados</button>
        <p class="ayuda">O tocá un producto para revisarlo y publicarlo solo.</p>` : ''}`;
  }

  // Comercio elegido en el formulario (crea uno nuevo si hace falta).
  async function obtenerComercioId() {
    const f = form();
    let comercioId = f.comercio_id.value;
    if (!comercioId) throw new Error('Elegí en qué comercio lo viste.');
    if (comercioId === 'nuevo') {
      const c = await api('/api/comercios', {
        method: 'POST',
        headers: H,
        body: { nombre: f.nuevo_nombre.value, ciudad: f.nuevo_ciudad.value, direccion: f.nuevo_direccion.value, rubro: f.rubro.value },
      });
      comercioId = String(c.id);
      await cargarComercios();
      f.comercio_id.value = comercioId;
      $('#comercio-nuevo').hidden = true;
    }
    return Number(comercioId);
  }

  async function publicarLote() {
    const err = $('#error-reporte');
    err.textContent = '';
    const marcados = [...document.querySelectorAll('[data-item-check]:checked')].map((c) => Number(c.dataset.itemCheck)).filter((i) => !estado.publicados.has(i));
    try {
      if (!marcados.length) throw new Error('Marcá al menos un producto.');
      const comercioId = await obtenerComercioId();
      const f = form();
      // Un pedido por página del folleto (cada una con su foto), de a 80.
      const grupos = new Map();
      for (const i of marcados) {
        const foto = estado.items[i].foto_id || estado.foto?.id || null;
        if (!grupos.has(foto)) grupos.set(foto, []);
        grupos.get(foto).push(i);
      }
      let publicados = 0;
      for (const [foto, indices] of grupos) {
        for (let k = 0; k < indices.length; k += 80) {
          const parte = indices.slice(k, k + 80);
          const r = await api('/api/reportes/lote', {
            method: 'POST',
            headers: H,
            body: {
              comercio_id: comercioId,
              foto_id: foto,
              fuente: f.fuente.value === 'etiqueta' ? 'folleto' : f.fuente.value,
              rubro: f.rubro.value,
              vence_en: $('#lote-vence')?.value || null,
              items: parte.map((i) => {
                const { foto_id, pagina, ...it } = estado.items[i];
                return it;
              }),
            },
          });
          parte.forEach((i) => estado.publicados.add(i));
          publicados += r.publicados;
        }
      }
      toast(`Publicamos ${publicados} precio${publicados === 1 ? '' : 's'}. ¡Gracias!`);
      if (estado.publicados.size >= estado.items.length || !document.querySelector('[data-item-check]')) {
        $('#dialogo-reporte').close();
      } else {
        renderItems('Publicados. Los que destildaste siguen acá por si querés corregirlos.');
      }
      if (!$('#vista-vecinos').hidden) cargarReportes(true);
    } catch (e) {
      err.textContent = e.message;
      err.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  async function publicar(ev) {
    ev.preventDefault();
    const f = form();
    const err = $('#error-reporte');
    err.textContent = '';
    let comercioId;
    try {
      const conLista = estado.items.length > 1;
      if (conLista && !f.producto.value.trim() && !f.precio.value.trim()) throw new Error('Tocá un producto de la lista de arriba para cargarlo.');
      if (!f.producto.value.trim()) throw new Error('Escribí qué producto es.');
      if (!f.precio.value.trim()) throw new Error('Falta el precio.');
      comercioId = await obtenerComercioId();
      const venceSuelto = f.fuente.value === 'folleto' ? $('#lote-vence')?.value || null : null;
      await api('/api/reportes', {
        method: 'POST',
        headers: H,
        body: {
          comercio_id: Number(comercioId),
          producto: f.producto.value,
          precio: f.precio.value,
          precio_lista: f.precio_lista.value || null,
          marca: f.marca.value,
          presentacion: f.presentacion.value,
          rubro: f.rubro.value,
          fuente: f.fuente.value,
          foto_id: estado.foto?.id || null,
          extraido_por_ia: f.dataset.ia === '1',
          vence_en: venceSuelto,
        },
      });
      toast('Precio publicado. ¡Gracias por ayudar!');
      // Si la foto tenía más precios, ofrecer cargar otro sin volver a subirla.
      if (estado.itemActual != null) estado.publicados.add(estado.itemActual);
      estado.itemActual = null;
      const quedan = estado.items.length > 1 && estado.publicados.size < estado.items.length;
      if (quedan) {
        for (const n of ['producto', 'precio', 'precio_lista', 'marca', 'presentacion']) f[n].value = '';
        const faltan = estado.items.length - estado.publicados.size;
        renderItems(`¡Publicado! Quedan ${faltan} de esta foto: tocá otro para cargarlo, o cerrá si no querés cargar más.`);
        $('#extraccion').scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        $('#dialogo-reporte').close();
      }
      if (!$('#vista-vecinos').hidden) cargarReportes(true);
    } catch (e) {
      err.textContent = e.message;
    }
  }

  async function votar(id, voto, boton) {
    const r = estado.reportes.find((x) => x.id === id);
    const nuevo = r && r.mi_voto === voto ? 0 : voto; // tocar de nuevo = sacar el voto
    try {
      const d = await api(`/api/reportes/${id}/voto`, { method: 'POST', headers: H, body: { voto: nuevo } });
      for (const lista of [estado.reportes]) {
        const x = lista.find((y) => y.id === id);
        if (x) Object.assign(x, { mi_voto: nuevo, confirmaciones: d.confirmaciones, desmentidas: d.desmentidas });
      }
      // Actualiza todos los lugares donde se muestra ese reporte
      for (const li of document.querySelectorAll(`.reporte[data-id="${id}"]`)) {
        li.querySelector('[data-voto="1"]')?.setAttribute('aria-pressed', String(nuevo === 1));
        li.querySelector('[data-voto="-1"]')?.setAttribute('aria-pressed', String(nuevo === -1));
        const [si, no] = li.querySelectorAll('.voto b');
        if (si) si.textContent = d.confirmaciones;
        if (no) no.textContent = d.desmentidas;
      }
      if (d.oculto) toast('Gracias. Varios vecinos dicen que ya no está a ese precio: lo ocultamos.');
      else if (nuevo === 1) toast('Gracias por confirmar');
    } catch (e) {
      toast(e.message, { tipo: 'error' });
    }
    boton?.blur();
  }

  async function borrar(id) {
    try {
      await api(`/api/reportes/${id}`, { method: 'DELETE', headers: H });
      estado.reportes = estado.reportes.filter((r) => r.id !== id);
      estado.total = Math.max(0, estado.total - 1);
      document.querySelectorAll(`.reporte[data-id="${id}"]`).forEach((li) => li.remove());
      toast('Borraste tu reporte');
    } catch (e) {
      toast(e.message, { tipo: 'error' });
    }
  }

  // ── Eventos ──
  let deb;
  $('#q-vecinos').addEventListener('input', () => {
    clearTimeout(deb);
    deb = setTimeout(() => {
      estado.q = $('#q-vecinos').value.trim();
      cargarReportes(true);
    }, 300);
  });
  $('#form-vecinos').addEventListener('submit', (e) => {
    e.preventDefault();
    estado.q = $('#q-vecinos').value.trim();
    cargarReportes(true);
  });
  let debDir;
  $('#q-directorio').addEventListener('input', () => {
    clearTimeout(debDir);
    debDir = setTimeout(() => {
      estado.dir.q = $('#q-directorio').value.trim();
      cargarDirectorio(true);
    }, 300);
  });
  $('#form-directorio').addEventListener('submit', (e) => {
    e.preventDefault();
    estado.dir.q = $('#q-directorio').value.trim();
    cargarDirectorio(true);
  });
  $('#solo-web').addEventListener('change', (e) => {
    estado.dir.soloWeb = e.target.checked;
    cargarDirectorio(true);
  });
  $('#mas-comercios').addEventListener('click', () => {
    estado.dir.offset += 30;
    cargarDirectorio(false);
  });
  $('#lista-comercios').addEventListener('submit', (e) => {
    if (!e.target.matches('[data-form-web]')) return;
    e.preventDefault();
    guardarWeb(e.target);
  });
  $('#mas-reportes').addEventListener('click', () => {
    estado.offset += 20;
    cargarReportes(false);
  });
  $('#folleto-input').addEventListener('change', (e) => {
    const archivos = [...(e.target.files || [])];
    e.target.value = '';
    if (archivos.length) leerFolleto(archivos);
  });
  $('#folleto-traer').addEventListener('click', () => traerFolleto($('#folleto-url').value.trim()));
  $('#folleto-url').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      traerFolleto($('#folleto-url').value.trim());
    }
  });
  $('#folleto-estado').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.folletoPdf) traerFolleto(null, [b.dataset.folletoPdf]);
    else if (b.id === 'folleto-leer-imagenes') {
      const urls = [...document.querySelectorAll('[data-folleto-img]:checked')].map((c) => c.dataset.folletoImg).slice(0, MAX_PAGINAS_FOLLETO);
      if (urls.length) traerFolleto(null, urls);
    }
  });
  $('#foto-input').addEventListener('change', (e) => {
    const a = e.target.files?.[0];
    if (a) alElegirFoto(a);
  });
  form().addEventListener('submit', publicar);
  form().addEventListener('input', (e) => {
    if (['producto', 'precio'].includes(e.target.name)) form().dataset.ia = '0';
  });
  // El botón del lote cuenta cuántos quedan marcados.
  $('#extraccion').addEventListener('change', (e) => {
    if (!e.target.matches('[data-item-check]')) return;
    const n = document.querySelectorAll('[data-item-check]:checked').length;
    const b = $('#publicar-lote');
    if (b) {
      b.textContent = n ? `Publicar ${n === 1 ? 'el marcado' : `los ${n} marcados`}` : 'Marcá al menos uno';
      b.disabled = !n;
    }
  });
  $('#comercio-reporte').addEventListener('change', (e) => {
    $('#comercio-nuevo').hidden = e.target.value !== 'nuevo';
    if (e.target.value === 'nuevo') form().nuevo_nombre.focus();
  });
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button, a');
    if (!t) return;
    if ('reportar' in t.dataset) abrirReporte({ producto: t.dataset.producto || '' });
    else if ('rubroVecinos' in t.dataset) {
      estado.rubro = t.dataset.rubroVecinos || null;
      renderChipsRubros();
      if (estado.modo === 'directorio') cargarDirectorio(true);
      else cargarReportes(true);
    } else if ('fuenteVecinos' in t.dataset) {
      estado.fuente = t.dataset.fuenteVecinos || null;
      cargarReportes(true);
    } else if (t.dataset.modoComercios) cambiarModo(t.dataset.modoComercios);
    else if (t.dataset.verPreciosComercio) {
      estado.comercio = { id: Number(t.dataset.verPreciosComercio), nombre: t.dataset.nombre };
      estado.fuente = null;
      estado.rubro = null;
      estado.q = '';
      $('#q-vecinos').value = '';
      cambiarModo('precios');
    } else if ('quitarComercio' in t.dataset) {
      estado.comercio = null;
      cargarReportes(true);
    } else if (t.dataset.sumarWeb) {
      const f = document.querySelector(`[data-form-web="${t.dataset.sumarWeb}"]`);
      f.hidden = false;
      t.hidden = true;
      f.web.focus();
    } else if (t.dataset.voto) votar(Number(t.dataset.reporte), Number(t.dataset.voto), t);
    else if (t.dataset.borrarReporte) borrar(Number(t.dataset.borrarReporte));
    else if (t.id === 'publicar-lote') publicarLote();
    else if (t.dataset.item) {
      estado.itemActual = Number(t.dataset.item);
      completarCon(estado.items[estado.itemActual], estado.tipo);
      $('#error-reporte').textContent = '';
      renderItems('Revisá los datos abajo y publicá. Después podés seguir con otro.');
      form().producto.focus();
    } else if (t.dataset.verVecinos) {
      $('#q-vecinos').value = t.dataset.verVecinos;
      estado.q = t.dataset.verVecinos;
    } else if ('cerrar' in t.dataset && t.closest('#dialogo-reporte')) {
      $('#dialogo-reporte').close();
    }
  });

  cargarConfig();

  return {
    renderVista: () => {
      if (estado.modo === 'directorio') cargarDirectorio(true);
      else cargarReportes(true);
      cargarComercios();
    },
    alCambiarZona: () => {
      if ($('#vista-vecinos').hidden) return;
      if (estado.modo === 'directorio') cargarDirectorio(true);
      else cargarReportes(true);
    },
    buscarParaBusqueda,
    htmlSeccionBusqueda,
  };
}
