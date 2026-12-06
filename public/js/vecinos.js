// Pestaña "Vecinos": precios reportados por gente de la zona, para todo lo
// que no informa al SEPA (ropa, ferretería, almacenes de barrio…).
import { esc, pesos, api, ErrorApi } from './util.js';

const $ = (s, r = document) => r.querySelector(s);

const ETIQUETA_FUENTE = {
  etiqueta: 'en el comercio',
  ticket: 'en un ticket',
  publicacion: 'en una publicación',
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

export function iniciarVecinos(ctx) {
  const { H, conZona, paramZona, ciudadesDeZona, nombreCiudad, variasCiudades, toast } = ctx;
  const estado = {
    config: { rubros: [], extractor: false, dias_vigencia: 60 },
    rubro: null,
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
    $('#chips-rubros-vecinos').innerHTML = [null, ...estado.config.rubros]
      .map((r) => `<button type="button" class="chip" data-rubro-vecinos="${esc(r || '')}" aria-pressed="${estado.rubro === r}">${esc(r || 'Todos')}</button>`)
      .join('');
  }

  function htmlReporte(r, { compacto = false } = {}) {
    const lugar = [r.comercio.nombre, r.comercio.direccion, variasCiudades() ? nombreCiudad(r.comercio.ciudad) : null].filter(Boolean).join(', ');
    const meta = [r.marca, r.presentacion].filter(Boolean).join(' · ');
    const fuente = ETIQUETA_FUENTE[r.fuente];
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
        <p class="reporte-origen">Reportado por un vecino ${esc(haceCuanto(r.creado_en))}${fuente ? `, ${esc(fuente)}` : ''}</p>
        <div class="reporte-votos">${votos}</div>
      </div>
      <div class="reporte-precio">
        <span class="precio">${esc(pesos(r.precio))}</span>
        ${r.precio_lista ? `<s class="antes">${esc(pesos(r.precio_lista))}</s>` : ''}
      </div>
    </li>`;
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
    if (paramZona()) params.set('ciudades', paramZona());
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
    $('#conteo-vecinos').textContent = n ? `${n} precio${n === 1 ? '' : 's'} reportado${n === 1 ? '' : 's'} en los últimos ${estado.config.dias_vigencia} días` : '';
    $('#lista-reportes').innerHTML = estado.reportes.length
      ? estado.reportes.map((r) => htmlReporte(r)).join('')
      : `<li class="vacio-grande"><p>${estado.q || estado.rubro ? 'Ningún vecino reportó eso todavía.' : 'Todavía no hay precios reportados en tu zona.'}</p><button type="button" class="btn" data-reportar>Sé el primero en reportar uno</button></li>`;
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
      <h2 id="t-res-vecinos">Lo que reportaron los vecinos</h2>
      <ul class="lista-reportes">${d.resultados.map((r) => htmlReporte(r, { compacto: true })).join('')}</ul>
      ${d.total > d.resultados.length ? `<a class="link-fuerte" href="#/vecinos" data-ver-vecinos="${esc(q)}">Ver los ${d.total} reportes</a>` : ''}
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
      sugerirComercio(r.comercio);
      if (!estado.items.length) {
        ex.innerHTML = '<p class="ayuda">No pudimos leer un precio en la foto. Completalo a mano abajo.</p>';
      } else if (estado.items.length === 1) {
        completarCon(estado.items[0], r.tipo);
        ex.innerHTML = '<p class="ok-extraccion">Leímos el precio de la foto. Revisá que esté bien antes de publicar.</p>';
      } else {
        estado.tipo = r.tipo;
        renderItems(`Encontramos ${estado.items.length} precios. Tocá uno para cargarlo:`);
      }
    } catch (e) {
      ex.innerHTML = `<p class="ayuda">${esc(e.message)} Podés cargar el precio a mano.</p>`;
    }
  }

  function renderItems(mensaje) {
    $('#extraccion').innerHTML = `<p class="ok-extraccion">${esc(mensaje)}</p>
      <ul class="items-extraidos">${estado.items
        .map((it, i) => {
          const hecho = estado.publicados.has(i);
          const elegido = estado.itemActual === i;
          return `<li><button type="button" class="item-extraido${hecho ? ' hecho' : ''}${elegido ? ' elegido' : ''}" data-item="${i}" ${hecho ? 'disabled' : ''} aria-pressed="${elegido}">
            <span>${hecho ? '✓ ' : ''}${esc(it.producto)}</span><b>${hecho ? 'publicado' : esc(pesos(it.precio))}</b></button></li>`;
        })
        .join('')}</ul>`;
  }

  async function publicar(ev) {
    ev.preventDefault();
    const f = form();
    const err = $('#error-reporte');
    err.textContent = '';
    let comercioId = f.comercio_id.value;
    try {
      const conLista = estado.items.length > 1;
      if (conLista && !f.producto.value.trim() && !f.precio.value.trim()) throw new Error('Tocá un producto de la lista de arriba para cargarlo.');
      if (!f.producto.value.trim()) throw new Error('Escribí qué producto es.');
      if (!f.precio.value.trim()) throw new Error('Falta el precio.');
      if (!comercioId) throw new Error('Elegí en qué comercio lo viste.');
      if (comercioId === 'nuevo') {
        const c = await api('/api/comercios', {
          method: 'POST',
          headers: H,
          body: { nombre: f.nuevo_nombre.value, ciudad: f.nuevo_ciudad.value, direccion: f.nuevo_direccion.value, rubro: f.rubro.value },
        });
        comercioId = c.id;
      }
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
        },
      });
      toast('Precio publicado. ¡Gracias por ayudar!');
      // Si la foto tenía más precios, ofrecer cargar otro sin volver a subirla.
      if (estado.itemActual != null) estado.publicados.add(estado.itemActual);
      estado.itemActual = null;
      const quedan = estado.items.length > 1 && estado.publicados.size < estado.items.length;
      if (quedan) {
        for (const n of ['producto', 'precio', 'precio_lista', 'marca', 'presentacion']) f[n].value = '';
        if (comercioId) {
          await cargarComercios();
          f.comercio_id.value = String(comercioId);
          $('#comercio-nuevo').hidden = true;
        }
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
  $('#mas-reportes').addEventListener('click', () => {
    estado.offset += 20;
    cargarReportes(false);
  });
  $('#foto-input').addEventListener('change', (e) => {
    const a = e.target.files?.[0];
    if (a) alElegirFoto(a);
  });
  form().addEventListener('submit', publicar);
  form().addEventListener('input', (e) => {
    if (['producto', 'precio'].includes(e.target.name)) form().dataset.ia = '0';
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
      cargarReportes(true);
    } else if (t.dataset.voto) votar(Number(t.dataset.reporte), Number(t.dataset.voto), t);
    else if (t.dataset.borrarReporte) borrar(Number(t.dataset.borrarReporte));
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
      cargarReportes(true);
      cargarComercios();
    },
    alCambiarZona: () => {
      if (!$('#vista-vecinos').hidden) cargarReportes(true);
    },
    buscarParaBusqueda,
    htmlSeccionBusqueda,
  };
}
