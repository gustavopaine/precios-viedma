const buscador = document.getElementById('buscador');
const buscadorEan = document.getElementById('buscador-ean');
const resultados = document.getElementById('resultados');
const estadoEl = document.getElementById('estado');
const alertaSinDatos = document.getElementById('alerta-sin-datos');
const fechaSticky = document.getElementById('fecha-sticky');
const ofertasSection = document.getElementById('ofertas-destacadas');
const ofertasLista = document.getElementById('ofertas-lista');
const checksCadena = [...document.querySelectorAll('.filtro-cadena')];
const checksRubro = [...document.querySelectorAll('.filtro-rubro')];
const changuitoBar = document.getElementById('changuito-bar');
const changuitoCount = document.getElementById('changuito-count');
const changuitoModal = document.getElementById('changuito-modal');
const changuitoItemsEl = document.getElementById('changuito-items');
const changuitoTotalesEl = document.getElementById('changuito-totales');

// Changuito ideal: lista de productos que el usuario arma para comparar el
// total en cada sucursal. Se persiste en localStorage - es una lista
// personal de un solo dispositivo, no hace falta cuenta de usuario.
let changuito = {};
try {
  changuito = JSON.parse(localStorage.getItem('changuito') || '{}');
} catch {
  changuito = {};
}

function guardarChanguito() {
  try {
    localStorage.setItem('changuito', JSON.stringify(changuito));
  } catch {
    // localStorage puede fallar (modo privado, cuota llena) - el changuito
    // sigue funcionando en memoria durante la sesión, solo no persiste.
  }
  actualizarBarraChanguito();
}

function actualizarBarraChanguito() {
  const n = Object.keys(changuito).length;
  changuitoBar.hidden = n === 0;
  changuitoCount.textContent = `🛒 ${n} producto${n === 1 ? '' : 's'} en tu changuito`;
}

// Seguidos: a diferencia del changuito, esto vive en el server (no
// localStorage) porque check-alertas.js necesita leerlo para saber a quién
// avisar por mail cuando un producto seguido baja de precio - pero cada
// dispositivo ve y controla solo los suyos (Fase 13, X-Dispositivo-Token).
let seguidos = new Set();
async function cargarSeguidos() {
  const res = await fetchDispositivo('/api/seguidos');
  const data = await res.json();
  seguidos = new Set(data.map((s) => s.producto_id));
}

async function toggleSeguir(productoId, productoNombre) {
  if (seguidos.has(productoId)) {
    seguidos.delete(productoId);
    await fetchDispositivo(`/api/seguidos/${encodeURIComponent(productoId)}`, { method: 'DELETE' });
  } else {
    seguidos.add(productoId);
    await fetchDispositivo('/api/seguidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ producto_id: productoId, producto_nombre: productoNombre }),
    });
  }
}

// Mail para alertas (Fase 13): opcional, sin él "seguir" productos sigue
// funcionando, solo no llegan avisos por mail.
async function cargarMailDispositivo() {
  const res = await fetchDispositivo('/api/dispositivo');
  const data = await res.json();
  document.getElementById('mail-dispositivo').value = data.email || '';

  if (data.telegramVinculado) {
    document.getElementById('telegram-link').hidden = true;
    document.getElementById('telegram-vinculado').hidden = false;
  }
}

async function guardarMailDispositivo() {
  const email = document.getElementById('mail-dispositivo').value.trim();
  await fetchDispositivo('/api/dispositivo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const estadoMail = document.getElementById('mail-dispositivo-estado');
  estadoMail.textContent = email ? '✓ Guardado' : '✓ Mail sacado';
  setTimeout(() => (estadoMail.textContent = ''), 2500);
}

// Telegram (Fase 15): deep link "https://t.me/<bot>?start=<token>" - al
// tocarlo y apretar "Iniciar" en Telegram, el bot recibe "/start <token>"
// y el webhook (server/index.js) vincula el chat sin que el usuario tenga
// que copiar/pegar ningún código a mano.
async function cargarLinkTelegram() {
  const res = await fetch('/api/config-publica');
  const data = await res.json();
  if (!data.telegramBotUsername) return; // no hay bot configurado todavía - no mostramos nada roto

  const link = document.getElementById('telegram-link');
  link.href = `https://t.me/${data.telegramBotUsername}?start=${encodeURIComponent(TOKEN_DISPOSITIVO)}`;
  link.hidden = false;
}

// Se guarda el último resultado crudo (sin filtrar) para poder re-renderizar
// al tocar el filtro de cadenas sin tener que pegarle de nuevo al server.
let ultimosProductos = [];
let ultimasOfertas = [];

function cadenasSeleccionadas() {
  return new Set(checksCadena.filter((c) => c.checked).map((c) => c.value));
}

function rubrosSeleccionados() {
  return new Set(checksRubro.filter((c) => c.checked).map((c) => c.value));
}

let timer;
buscador.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(() => buscar(buscador.value), 300);
});

let timerEan;
buscadorEan.addEventListener('input', () => {
  clearTimeout(timerEan);
  timerEan = setTimeout(() => buscarPorEan(buscadorEan.value), 300);
});

// Busca por código de barras exacto usando /api/producto/:id - reusa
// renderProductos() envolviendo la respuesta (un solo objeto) en el mismo
// formato que devuelve /api/buscar (array de productos agrupados), así el
// changuito y el resto del render funcionan igual sin duplicar lógica.
async function buscarPorEan(codigo) {
  const limpio = codigo.trim();
  if (limpio.length < 6) {
    // Un EAN real tiene 8+ dígitos - no pegarle al server por cada tecla
    // cuando el usuario recién empieza a escribir.
    if (!limpio) { ultimosProductos = []; resultados.innerHTML = ''; }
    return;
  }
  buscador.value = ''; // búsqueda por EAN y por nombre son excluyentes en pantalla

  const res = await fetch(`/api/producto/${encodeURIComponent(limpio)}`);
  if (res.status === 404) {
    ultimosProductos = [];
    resultados.innerHTML = '<p class="vacio">Ningún producto con ese código de barras hoy.</p>';
    return;
  }
  const p = await res.json();
  ultimosProductos = [{
    producto: p.producto,
    marca: p.marca,
    presentacion: p.presentacion,
    rubro: p.rubro,
    precios: p.precios.map((pr) => ({ ...pr, producto_id: p.producto_id })),
  }];
  renderProductos(ultimosProductos);
}

checksCadena.forEach((c) => c.addEventListener('change', () => {
  renderProductos(ultimosProductos);
  renderOfertas(ultimasOfertas);
}));

checksRubro.forEach((c) => c.addEventListener('change', () => renderProductos(ultimosProductos)));

async function cargarEstado() {
  const res = await fetch('/api/estado');
  const data = await res.json();
  if (data.fecha) {
    estadoEl.textContent = `Precios actualizados al ${data.fecha} · ${data.total} precios cargados`;
    fechaSticky.textContent = `Actualizado: ${data.fecha}`;
    alertaSinDatos.hidden = true;
  } else {
    estadoEl.textContent = 'Todavía no hay datos sincronizados.';
    fechaSticky.textContent = '';
    alertaSinDatos.hidden = false;
  }
}

async function cargarOfertas() {
  const res = await fetch('/api/ofertas?limit=30');
  ultimasOfertas = await res.json();
  renderOfertas(ultimasOfertas);
}

function renderOfertas(ofertas) {
  const cadenas = cadenasSeleccionadas();
  const filtradas = ofertas.filter((o) => cadenas.has(o.cadena)).slice(0, 8);

  if (!filtradas.length) {
    ofertasSection.hidden = true;
    return;
  }
  ofertasSection.hidden = false;
  ofertasLista.innerHTML = filtradas
    .map(
      (o) => `
        <div class="oferta-card">
          <div class="oferta-desc">${o.producto}</div>
          <div class="oferta-cadena">${o.cadena}</div>
          <div class="oferta-precios">
            <span class="oferta-antes">$${o.precio_lista.toFixed(2)}</span>
            <span class="oferta-ahora">$${o.precio_promo.toFixed(2)}</span>
          </div>
          <div class="oferta-descuento">−${o.descuento_pct}%</div>
        </div>
      `
    )
    .join('');
}

async function buscar(q) {
  if (q.trim().length < 2) {
    ultimosProductos = [];
    resultados.innerHTML = '';
    return;
  }
  buscadorEan.value = ''; // búsqueda por nombre y por EAN son excluyentes en pantalla
  const res = await fetch(`/api/buscar?q=${encodeURIComponent(q)}`);
  ultimosProductos = await res.json();
  renderProductos(ultimosProductos);
}

function renderProductos(productosCrudos) {
  if (!productosCrudos.length) {
    resultados.innerHTML = buscador.value.trim().length >= 2 ? '<p class="vacio">No encontramos productos con ese nombre.</p>' : '';
    return;
  }

  const cadenas = cadenasSeleccionadas();
  const rubros = rubrosSeleccionados();
  const productos = productosCrudos
    .filter((p) => rubros.has(p.rubro || 'Almacén'))
    .map((p) => ({ ...p, precios: p.precios.filter((pr) => cadenas.has(pr.cadena)) }))
    .filter((p) => p.precios.length > 0);

  if (!productos.length) {
    resultados.innerHTML = '<p class="vacio">Ningún resultado con las cadenas o rubros seleccionados - probá tildar alguno más en el filtro.</p>';
    return;
  }

  resultados.innerHTML = productos
    .map((p, cardIdx) => {
      const filas = p.precios
        .sort((a, b) => (a.mejor_precio ?? Infinity) - (b.mejor_precio ?? Infinity))
        .map((precio, i) => {
          // Sin producto_id no podemos pedir histórico de forma confiable
          // (es la clave que identifica el mismo producto entre sincronizaciones).
          if (!precio.producto_id) {
            return `
              <div class="precio-fila ${i === 0 ? 'mejor' : ''}">
                <span>${precio.cadena} — ${precio.direccion}</span>
                <span>$${(precio.mejor_precio ?? 0).toFixed(2)}</span>
              </div>
            `;
          }
          const histId = `hist-${cardIdx}-${i}`;
          return `
            <div
              class="precio-fila clickable ${i === 0 ? 'mejor' : ''}"
              data-producto-id="${escapeAttr(precio.producto_id)}"
              data-direccion="${escapeAttr(precio.direccion)}"
              data-hist-id="${histId}"
              title="Ver histórico de precio"
            >
              <span>${precio.cadena} — ${precio.direccion}</span>
              <span>$${(precio.mejor_precio ?? 0).toFixed(2)}</span>
            </div>
            <div class="historico" id="${histId}" hidden></div>
          `;
        })
        .join('');

      // El id del changuito es el producto_id del grupo (el mismo para todas
      // las cadenas si vino de SEPA correctamente) - si ninguna fila lo trae
      // (drift de columnas) no se puede agregar de forma confiable.
      const idGrupo = p.precios.find((pr) => pr.producto_id)?.producto_id;
      const enChanguito = idGrupo && changuito[idGrupo];
      const botonChanguito = idGrupo
        ? `<button type="button" class="btn-changuito ${enChanguito ? 'activo' : ''}" data-producto-id="${escapeAttr(idGrupo)}" data-producto-nombre="${escapeAttr(p.producto)}">
             ${enChanguito ? '✓ En el changuito' : '🛒 Agregar al changuito'}
           </button>`
        : '';
      const siguiendo = idGrupo && seguidos.has(idGrupo);
      const botonSeguir = idGrupo
        ? `<button type="button" class="btn-seguir ${siguiendo ? 'activo' : ''}" data-seguir-id="${escapeAttr(idGrupo)}" data-seguir-nombre="${escapeAttr(p.producto)}">
             ${siguiendo ? '🔔 Siguiendo (avisamos si baja)' : '🔕 Avisame si baja de precio'}
           </button>`
        : '';

      const rubroBadge = p.rubro && p.rubro !== 'Almacén' ? `<span class="rubro-badge">${p.rubro}</span>` : '';

      return `
        <div class="card">
          <h3>${p.producto} ${rubroBadge}</h3>
          <div class="presentacion">${p.marca || ''} ${p.presentacion || ''}</div>
          ${filas}
          <div class="botones-card">
            ${botonChanguito}
            ${botonSeguir}
          </div>
        </div>
      `;
    })
    .join('');
}

function escapeAttr(str) {
  return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

resultados.addEventListener('click', async (e) => {
  const botonChanguito = e.target.closest('.btn-changuito');
  if (botonChanguito) {
    const id = botonChanguito.dataset.productoId;
    if (changuito[id]) {
      delete changuito[id];
    } else {
      changuito[id] = { producto: botonChanguito.dataset.productoNombre };
    }
    guardarChanguito();
    // Re-renderizar para actualizar el estado visual de todos los botones
    // de ese mismo producto (puede aparecer en más de una tarjeta si hay
    // resultados con y sin agrupar, aunque no debería ser común).
    renderProductos(ultimosProductos);
    return;
  }

  const botonSeguir = e.target.closest('.btn-seguir');
  if (botonSeguir) {
    await toggleSeguir(botonSeguir.dataset.seguirId, botonSeguir.dataset.seguirNombre);
    renderProductos(ultimosProductos);
    return;
  }

  const fila = e.target.closest('.precio-fila.clickable');
  if (!fila) return;
  const panel = document.getElementById(fila.dataset.histId);
  if (!panel) return;

  if (!panel.hidden) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;

  if (panel.dataset.cargado) return; // ya lo trajimos, no refetchear en cada toggle
  panel.innerHTML = '<p class="hist-vacio">Cargando histórico...</p>';
  const res = await fetch(
    `/api/historico?producto_id=${encodeURIComponent(fila.dataset.productoId)}&direccion=${encodeURIComponent(fila.dataset.direccion)}`
  );
  const rows = await res.json();
  panel.innerHTML = renderSparkline(rows);
  panel.dataset.cargado = '1';
});

function renderSparkline(rows) {
  const puntosValidos = rows.filter((r) => r.precio_lista != null);
  if (puntosValidos.length < 2) {
    return '<p class="hist-vacio">Todavía no hay suficiente histórico para este producto.</p>';
  }

  const precios = puntosValidos.map((r) => r.precio_lista);
  const min = Math.min(...precios);
  const max = Math.max(...precios);
  const rango = max - min || 1;
  const w = 260;
  const h = 60;
  const pad = 6;

  const puntos = puntosValidos.map((r, i) => ({
    x: pad + (i / (puntosValidos.length - 1)) * (w - pad * 2),
    y: h - pad - ((r.precio_lista - min) / rango) * (h - pad * 2),
    fecha: r.fecha,
    precio: r.precio_lista,
  }));

  const linea = puntos.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const circulos = puntos
    .map((p) => `<circle class="spark-dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.5"><title>${p.fecha}: $${p.precio.toFixed(2)}</title></circle>`)
    .join('');

  const primero = precios[0];
  const ultimo = precios[precios.length - 1];
  const delta = primero ? ((ultimo - primero) / primero) * 100 : 0;
  const deltaClase = delta > 0 ? 'sube' : delta < 0 ? 'baja' : '';
  const deltaTxt = `${delta > 0 ? '+' : ''}${delta.toFixed(1)}%`;

  return `
    <div class="hist-header">
      <span>${puntosValidos[0].fecha} → ${puntosValidos[puntosValidos.length - 1].fecha}</span>
      <span class="hist-delta ${deltaClase}">${deltaTxt}</span>
    </div>
    <svg viewBox="0 0 ${w} ${h}" class="spark-svg" preserveAspectRatio="none">
      <polyline class="spark-line" points="${linea}" fill="none" />
      ${circulos}
    </svg>
  `;
}

document.getElementById('changuito-vaciar').addEventListener('click', () => {
  changuito = {};
  guardarChanguito();
  renderProductos(ultimosProductos);
});

document.getElementById('changuito-ver').addEventListener('click', abrirChanguitoModal);
document.getElementById('changuito-cerrar').addEventListener('click', () => (changuitoModal.hidden = true));
changuitoModal.addEventListener('click', (e) => {
  if (e.target === changuitoModal) changuitoModal.hidden = true; // click afuera del modal lo cierra
});

async function abrirChanguitoModal() {
  const ids = Object.keys(changuito);
  if (!ids.length) return;

  changuitoItemsEl.innerHTML = ids
    .map(
      (id) => `
        <div class="changuito-item">
          <span>${changuito[id].producto}</span>
          <button type="button" class="btn-quitar" data-quitar-id="${escapeAttr(id)}" aria-label="Quitar del changuito">✕</button>
        </div>
      `
    )
    .join('');
  changuitoTotalesEl.innerHTML = '<p class="hist-vacio">Calculando...</p>';
  changuitoModal.hidden = false;

  const res = await fetch('/api/changuito', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ producto_ids: ids }),
  });
  const data = await res.json();
  renderChanguitoTotales(data, ids.length);
}

function renderChanguitoTotales(data, totalProductos) {
  const { totales, dividido, ahorro } = data;
  if (!totales.length) {
    changuitoTotalesEl.innerHTML = '<p class="vacio">Ninguna sucursal tiene precios de estos productos hoy.</p>';
    return;
  }

  // "Dividido" vale la pena mostrarlo en 2 casos: si ahorra plata contra la
  // mejor sucursal que cubre lo mismo (ahorro != null porque hay una
  // sucursal con cobertura equivalente - ver server/changuito.js), o si
  // ninguna sucursal individual cubre tantos productos como combinando
  // varias (ahorro null pero dividido.disponibles > lo máximo que consigue
  // una sola sucursal - ahí no hay "ahorro" en pesos para comparar, pero sí
  // el beneficio real de completar la lista).
  const mejorCoberturaUnaSola = Math.max(0, ...totales.map((t) => t.disponibles));
  const completaMasQueUnaSola = dividido && dividido.disponibles > mejorCoberturaUnaSola;
  const badge =
    ahorro && ahorro.monto > 0
      ? `<span class="changuito-ahorro-badge">Ahorrás $${ahorro.monto.toFixed(2)} (${ahorro.porcentaje.toFixed(1)}%)</span>`
      : `<span class="changuito-ahorro-badge">Ninguna sucursal sola llega a ${dividido.disponibles}/${totalProductos}</span>`;

  const dividendoBloque =
    dividido && ((ahorro && ahorro.monto > 0) || completaMasQueUnaSola)
      ? `
        <div class="changuito-dividido">
          <div class="changuito-dividido-header">
            <span>🔀 Dividido entre sucursales</span>
            ${badge}
          </div>
          <div class="changuito-dividido-disp">${dividido.disponibles} de ${totalProductos} productos disponibles</div>
          <div class="changuito-dividido-monto">$${dividido.total.toFixed(2)}</div>
          <details class="changuito-dividido-detalle">
            <summary>Ver dónde comprar cada producto</summary>
            ${dividido.detalle
              .map((d) => `<div class="changuito-detalle-fila"><span>${changuito[d.producto_id]?.producto || d.producto_id}</span><span>${d.cadena} — $${d.precio.toFixed(2)}</span></div>`)
              .join('')}
          </details>
        </div>
      `
      : '';

  changuitoTotalesEl.innerHTML =
    dividendoBloque +
    totales
      .map(
        (t, i) => `
        <div class="changuito-total-fila ${i === 0 ? 'mejor' : ''}">
          <div>
            <div class="changuito-total-cadena">${t.cadena} — ${t.direccion}</div>
            <div class="changuito-total-disp">${t.disponibles} de ${totalProductos} productos disponibles</div>
          </div>
          <div class="changuito-total-monto">$${t.total.toFixed(2)}</div>
        </div>
      `
      )
      .join('');
}

changuitoItemsEl.addEventListener('click', (e) => {
  const boton = e.target.closest('.btn-quitar');
  if (!boton) return;
  delete changuito[boton.dataset.quitarId];
  guardarChanguito();
  renderProductos(ultimosProductos);
  if (!Object.keys(changuito).length) {
    changuitoModal.hidden = true;
  } else {
    abrirChanguitoModal();
  }
});

actualizarBarraChanguito();
cargarEstado();
cargarOfertas();
cargarSeguidos();
cargarMailDispositivo();
cargarLinkTelegram();
document.getElementById('mail-dispositivo-guardar').addEventListener('click', guardarMailDispositivo);
