// Tiendas online nacionales en la búsqueda, con el precio puesto en la
// ciudad del usuario (producto + envío a su código postal) y comparado con
// lo que cuesta en los comercios de la zona.
import { esc, pesos, api } from './util.js';

const $ = (s, r = document) => r.querySelector(s);
const NOMBRE_CIUDAD = { viedma: 'Viedma', patagones: 'Carmen de Patagones', sao: 'San Antonio Oeste', 'las-grutas': 'Las Grutas' };

export function iniciarOnline({ ciudadPorDefecto, preciosLocales }) {
  const estado = {
    q: '',
    datos: null,
    envios: {},
    ctrl: null,
    filtros: { orden: 'total', cuotas: false, descuento: false, min: '', max: '', excluir: '', tienda: null },
    ciudad: (() => {
      try {
        return localStorage.getItem('ciudad_envio');
      } catch {
        return null;
      }
    })(),
  };
  const ciudad = () => (NOMBRE_CIUDAD[estado.ciudad] ? estado.ciudad : ciudadPorDefecto());

  function contenedor() {
    return $('#resultados-online');
  }

  // Espera a que el usuario termine de escribir: cada búsqueda online consulta
  // a varias tiendas y no tiene sentido hacerlo letra por letra.
  let espera;
  function buscarDiferido(q) {
    clearTimeout(espera);
    if (!q || q.length < 2) return buscar('');
    contenedor().innerHTML = '';
    espera = setTimeout(() => buscar(q), 900);
  }

  async function buscar(q) {
    estado.q = q;
    estado.envios = {};
    const c = contenedor();
    estado.ctrl?.abort();
    if (!q || q.length < 2) {
      c.innerHTML = '';
      return;
    }
    estado.ctrl = new AbortController();
    c.innerHTML = `<section class="online"><h2>En tiendas online, puesto en ${esc(NOMBRE_CIUDAD[ciudad()])}</h2><p class="ayuda leyendo">Buscando en Frávega, Carrefour, Easy y más…</p></section>`;
    const f = estado.filtros;
    const p = new URLSearchParams({ q, ciudad: ciudad(), orden: f.orden === 'total' ? 'precio' : f.orden });
    if (f.cuotas) p.set('cuotas', '1');
    if (f.descuento) p.set('descuento', '1');
    if (f.min) p.set('min', f.min);
    if (f.max) p.set('max', f.max);
    if (f.excluir) p.set('excluir', f.excluir);
    if (f.tienda) p.set('tiendas', f.tienda);
    try {
      estado.datos = await api(`/api/online/buscar?${p}`, { signal: estado.ctrl.signal, timeout: 30000 });
      render();
      cargarEnvios();
    } catch (e) {
      if (e.name === 'AbortError') return;
      c.innerHTML = `<section class="online"><h2>En tiendas online</h2><p class="ayuda">No pudimos consultar las tiendas online (${esc(e.message)}).</p></section>`;
    }
  }

  async function cargarEnvios() {
    const d = estado.datos;
    if (!d?.resultados.length) return;
    const items = d.resultados.slice(0, 24).map((x) => ({ tienda: x.tienda, sku: x.sku, seller: x.seller }));
    try {
      const r = await api('/api/online/envios', { method: 'POST', body: { ciudad: ciudad(), items }, signal: estado.ctrl.signal, timeout: 40000 });
      Object.assign(estado.envios, r.envios);
    } catch (e) {
      if (e.name === 'AbortError') return;
      for (const it of items) estado.envios[`${it.tienda}|${it.sku}`] ||= { estado: 'desconocido' };
    }
    render();
  }

  // Lo más barato para recibirlo o retirarlo en la ciudad.
  function costoFinal(x) {
    const e = estado.envios[`${x.tienda}|${x.sku}`];
    if (!e) return { total: null, e };
    if (e.estado !== 'ok') return { total: null, e };
    const opciones = [];
    if (e.envio) opciones.push({ total: x.precio + e.envio.precio, tipo: 'envio', ...e.envio });
    if (e.retiro) opciones.push({ total: x.precio + e.retiro.precio, tipo: 'retiro', ...e.retiro });
    opciones.sort((a, b) => a.total - b.total);
    return { total: opciones[0]?.total ?? null, mejor: opciones[0], e };
  }

  function htmlEnvio(x) {
    const { mejor, e } = costoFinal(x);
    const nom = NOMBRE_CIUDAD[ciudad()];
    if (!e) return '<p class="envio ayuda leyendo">Calculando envío…</p>';
    if (e.estado === 'sin_envio') return `<p class="envio sin">No envía a ${esc(nom)}</p>`;
    if (e.estado !== 'ok' || !mejor) return '<p class="envio ayuda">Envío: consultalo en la tienda</p>';
    const costo = mejor.precio ? esc(pesos(mejor.precio)) : 'gratis';
    const texto = mejor.tipo === 'retiro' ? `Retiro ${mejor.lugar ? `en ${esc(mejor.lugar)}` : 'en sucursal'}: ${costo}` : `Envío a ${esc(nom)}: ${costo}`;
    return `<p class="envio">${texto}${mejor.plazo ? ` · ${esc(mejor.plazo)}` : ''}</p>`;
  }

  function htmlHistorial(h, x) {
    if (!h) return '';
    if (h.lista_inflada) return `<p class="alerta-desc" title="En los últimos ${h.dias} días nunca estuvo a ${esc(pesos(x.precio_lista))}">Ojo: el «antes» no es real. En ${h.dias} días el precio más alto fue ${esc(pesos(h.maximo))}.</p>`;
    if (h.minimo_60d && h.dias >= 14) return `<p class="ok-extraccion">Precio más bajo de los últimos ${h.dias} días.</p>`;
    return '';
  }

  function htmlComparacionLocal(x) {
    const local = x.ean ? preciosLocales(x.ean) : null;
    if (!local) return '';
    const { total } = costoFinal(x);
    const online = total ?? x.precio;
    const dif = online - local.precio;
    if (Math.abs(dif) < 1) return `<p class="vs-local">En la zona cuesta lo mismo (${esc(local.comercio)}).</p>`;
    return dif > 0
      ? `<p class="vs-local mejor-local">En la zona está ${esc(pesos(dif))} más barato: ${esc(pesos(local.precio))} en ${esc(local.comercio)}.</p>`
      : `<p class="vs-local">Online sale ${esc(pesos(-dif))} menos que en la zona (${esc(pesos(local.precio))} en ${esc(local.comercio)}).</p>`;
  }

  const normal = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  // Mismo producto en varias tiendas: por código de barras o por nombre igual.
  function agrupar(lista) {
    const grupos = new Map();
    for (const x of lista) {
      const k = x.ean ? `e${x.ean}` : `n${normal(x.nombre)}`;
      if (!grupos.has(k)) grupos.set(k, { clave: k, ofertas: [] });
      grupos.get(k).ofertas.push(x);
    }
    return [...grupos.values()];
  }

  // Lo buscado al principio del nombre ("Heladera…") va antes que un
  // accesorio que lo menciona ("Funda para heladera").
  function nivel(x) {
    const t = normal(estado.datos?.q).split(' ')[0];
    return t && normal(x.nombre).startsWith(t) ? 0 : 1;
  }

  function valorFinal(x) {
    const { total, e } = costoFinal(x);
    if (e?.estado === 'sin_envio') return Infinity;
    return total ?? x.precio;
  }

  function htmlOferta(x) {
    const { total, mejor } = costoFinal(x);
    const gratis = total != null && total - x.precio < 1;
    return `<li class="oferta-online">
      <div class="oo-tienda"><b>${esc(x.tienda_nombre)}</b>
        ${x.cuotas ? `<span class="cuotas">${x.cuotas.cuotas} cuotas sin interés de ${esc(pesos(x.cuotas.valor))}</span>` : ''}
        ${htmlEnvio(x)}
        ${htmlHistorial(x.historial, x)}
      </div>
      <div class="io-precio">
        ${x.precio_lista ? `<span><s class="antes">${esc(pesos(x.precio_lista))}</s> <span class="dif-baja">-${x.descuento_pct}%</span></span>` : ''}
        <span class="precio">${esc(pesos(x.precio))}</span>
        ${total != null ? `<span class="total">${gratis ? (mejor?.tipo === 'retiro' ? 'Retiro sin cargo' : 'Envío sin cargo') : `Total puesto: <b>${esc(pesos(total))}</b>`}</span>` : ''}
        <a class="btn btn-chico btn-secundario" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer nofollow">Ver en ${esc(x.tienda_nombre)}</a>
      </div>
    </li>`;
  }

  function htmlGrupo(g) {
    const ofertas = [...g.ofertas].sort((a, b) => valorFinal(a) - valorFinal(b));
    const x = ofertas[0];
    const img = ofertas.find((o) => o.imagen)?.imagen;
    const mejor = valorFinal(x);
    const varias = ofertas.length > 1;
    return `<li class="item-online">
      ${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" width="88" height="88" />` : '<span class="sin-img" aria-hidden="true"></span>'}
      <div class="io-cuerpo">
        <p class="io-nombre">${esc(x.nombre)}</p>
        ${varias ? `<p class="io-resumen">En ${ofertas.length} tiendas${Number.isFinite(mejor) ? ` · desde <b>${esc(pesos(mejor))}</b> puesto en ${esc(NOMBRE_CIUDAD[ciudad()])}` : ''}</p>` : ''}
        ${htmlComparacionLocal(x)}
        <ul class="ofertas-online">${ofertas.map(htmlOferta).join('')}</ul>
      </div>
    </li>`;
  }

  function render() {
    const d = estado.datos;
    const c = contenedor();
    if (!d) return;
    const f = estado.filtros;
    const caidas = d.tiendas.filter((t) => !t.ok);
    const o = estado.filtros.orden;
    const lista = agrupar(d.resultados).map((g) => ({ ...g, nivel: Math.min(...g.ofertas.map(nivel)), valor: Math.min(...g.ofertas.map(valorFinal)), desc: Math.max(...g.ofertas.map((x) => x.descuento_pct)) }));
    lista.sort((a, b) => a.nivel - b.nivel || (o === 'descuento' ? b.desc - a.desc : 0) || (o === 'relevancia' ? 0 : a.valor - b.valor));
    c.innerHTML = `<section class="online" aria-labelledby="t-online">
      <div class="online-cab">
        <h2 id="t-online">En tiendas online, puesto en ${esc(NOMBRE_CIUDAD[ciudad()])}</h2>
        <label class="campo campo-chico">Envío a
          <select id="online-ciudad">${Object.entries(NOMBRE_CIUDAD).map(([id, n]) => `<option value="${id}" ${id === ciudad() ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
        </label>
      </div>
      <div class="online-filtros">
        <div class="chips" role="group" aria-label="Tiendas">
          <button type="button" class="chip" data-online-tienda="" aria-pressed="${!f.tienda}">Todas</button>
          ${d.tiendas.filter((t) => t.ok).map((t) => `<button type="button" class="chip" data-online-tienda="${esc(t.id)}" aria-pressed="${f.tienda === t.id}">${esc(t.nombre)}</button>`).join('')}
        </div>
        <div class="filtros-fila">
          <label class="check-linea"><input type="checkbox" data-online-f="cuotas" ${f.cuotas ? 'checked' : ''} /> Cuotas sin interés</label>
          <label class="check-linea"><input type="checkbox" data-online-f="descuento" ${f.descuento ? 'checked' : ''} /> Con descuento</label>
          <label class="campo campo-chico">Desde $<input type="number" inputmode="numeric" min="0" data-online-f="min" value="${esc(f.min)}" /></label>
          <label class="campo campo-chico">Hasta $<input type="number" inputmode="numeric" min="0" data-online-f="max" value="${esc(f.max)}" /></label>
          <label class="campo campo-chico">Sin las palabras<input type="text" data-online-f="excluir" value="${esc(f.excluir)}" placeholder="funda, usado" /></label>
          <label class="campo campo-chico">Ordenar
            <select data-online-f="orden">
              <option value="total" ${f.orden === 'total' ? 'selected' : ''}>Más barato puesto en casa</option>
              <option value="relevancia" ${f.orden === 'relevancia' ? 'selected' : ''}>Más relevantes</option>
              <option value="descuento" ${f.orden === 'descuento' ? 'selected' : ''}>Mayor descuento</option>
            </select>
          </label>
        </div>
      </div>
      ${lista.length ? `<ul class="lista-online">${lista.map(htmlGrupo).join('')}</ul>` : `<p class="ayuda">Ninguna tienda online tiene «${esc(d.q)}» con esos filtros.</p>`}
      <p class="ayuda">Precios de las webs de cada tienda, consultados en las últimas horas. El envío se calcula al código postal ${esc(d.cp || '')}; confirmalo antes de comprar.${caidas.length ? ` Sin respuesta ahora: ${caidas.map((t) => esc(t.nombre)).join(', ')}.` : ''}</p>
    </section>`;
  }

  // Eventos (delegados en el contenedor)
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-online-tienda]');
    if (!b) return;
    estado.filtros.tienda = b.dataset.onlineTienda || null;
    buscar(estado.q);
  });
  let deb;
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'online-ciudad') {
      estado.ciudad = t.value;
      try {
        localStorage.setItem('ciudad_envio', t.value);
      } catch {
        /* */
      }
      estado.envios = {};
      render();
      cargarEnvios();
      return;
    }
    const campo = t.dataset?.onlineF;
    if (!campo) return;
    estado.filtros[campo] = t.type === 'checkbox' ? t.checked : t.value.trim();
    clearTimeout(deb);
    if (campo === 'orden' && (t.value === 'total' || estado.datos)) {
      // ordenar por total no necesita volver a buscar
      if (t.value === 'total') return render();
    }
    deb = setTimeout(() => buscar(estado.q), 250);
  });

  // Foto que no carga (CDN caído o bloqueado): se cambia por un recuadro.
  document.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (img.tagName === 'IMG' && img.closest('.item-online')) img.replaceWith(Object.assign(document.createElement('span'), { className: 'sin-img' }));
    },
    true
  );

  return { buscar: buscarDiferido, limpiar: () => buscar('') };
}
