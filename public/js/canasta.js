import { esc, pesos, precioEtiqueta, pct, fechaCorta, fechaLarga, api, graficoLineas } from './util.js';

const $ = (s) => document.querySelector(s);

let zona = (() => { try { return localStorage.getItem('zona') || 'comarca'; } catch { return 'comarca'; } })();

async function prepararZonas() {
  try {
    const c = await api('/api/config-publica');
    const sel = $('#zona-canasta');
    sel.innerHTML = [
      ...c.zonas.map((z) => `<option value="${esc(z.id)}">${esc(z.nombre)}</option>`),
      ...c.ciudades.map((x) => `<option value="${esc(x.id)}">Solo ${esc(x.nombre)}</option>`),
      '<option value="todas">Todas las ciudades</option>',
    ].join('');
    sel.value = zona;
    if (!sel.value) sel.value = zona = 'comarca';
    sel.addEventListener('change', () => {
      zona = sel.value;
      prepararZonas().then(cargar);
    });
  } catch { /* sin selector: muestra todo */ }
}

function q() {
  return zona && zona !== 'todas' ? `?ciudades=${encodeURIComponent(zona)}` : '';
}

async function cargar() {
  let d;
  $('#descarga-csv').href = `/api/canasta.csv${q()}`;
  for (const id of ['#resumen', '#grafico']) $(id).innerHTML = '';
  $('#nota-comparable').textContent = '';
  $('#sin-datos').hidden = true;
  try {
    d = await api(`/api/canasta${q()}`);
  } catch (e) {
    $('#fuente').textContent = e.message;
    return;
  }
  $('#fuente').textContent = `Fuente: ${d.fuente}. Datos al ${d.actualizado ? fechaLarga(d.actualizado) : 'sin datos todavía'}.`;
  const total = d.canasta.length;

  // Resumen comparable del último día
  const ultimaFecha = d.comparable.reduce((m, c) => (c.fecha > m ? c.fecha : m), '');
  const hoy = d.comparable.filter((c) => c.fecha === ultimaFecha).sort((a, b) => a.total - b.total);
  const variacion = Object.fromEntries((d.variacion || []).map((v) => [v.cadena, v]));
  if (hoy.length) {
    $('#nota-comparable').textContent = `Comparando los ${hoy[0].comunes} productos que informaron todas las cadenas el ${fechaCorta(ultimaFecha)}.`;
    $('#resumen').innerHTML = hoy
      .map((c, i) => {
        const v = variacion[c.cadena];
        const varTxt = v?.variacion_pct != null
          ? `<span class="${v.variacion_pct > 0 ? 'var-sube' : 'var-baja'}">${v.variacion_pct > 0 ? '+' : ''}${esc(pct(v.variacion_pct, 1))}</span> desde el ${esc(fechaCorta(v.desde))}`
          : '';
        const dif = i > 0 ? `${esc(pesos(c.total - hoy[0].total))} más que la más barata` : 'La más barata hoy';
        return `<div class="cadena-resumen${i === 0 ? ' mas-barata' : ''}">
          <p>${esc(c.cadena)}</p>
          <p>${i === 0 ? `<span class="etiqueta">${precioEtiqueta(c.total)}</span>` : `<span class="precio">${esc(pesos(c.total))}</span>`}</p>
          <p class="ayuda">${dif}</p>
          ${varTxt ? `<p class="ayuda">${varTxt}</p>` : ''}
        </div>`;
      })
      .join('');
  } else {
    $('#nota-comparable').textContent = 'Todavía no hay un día en que dos o más cadenas hayan informado los mismos productos de la canasta.';
  }

  // Gráfico: total por cadena (solo puntos con la cobertura más frecuente de cada cadena, para no mezclar canastas)
  const porCadena = {};
  for (const s of d.serie) (porCadena[s.cadena] ||= []).push(s);
  const series = Object.entries(porCadena).map(([nombre, ps]) => ({ nombre, puntos: ps.map((p) => ({ x: p.fecha, y: p.total })) }));
  const g = graficoLineas(series, { alto: 220 });
  if (g) $('#grafico').innerHTML = g;
  else $('#sin-datos').hidden = false;

  // Detalle por producto
  const cadenas = [...new Set(d.serie.map((s) => s.cadena))].sort();
  $('#tabla-detalle thead').innerHTML = `<tr><th scope="col">Producto</th>${cadenas.map((c) => `<th scope="col" class="num">${esc(c)}</th>`).join('')}</tr>`;
  $('#tabla-detalle tbody').innerHTML = d.detalle
    .map((p) => {
      const vals = cadenas.map((c) => p.precios[c]).filter((x) => x != null);
      const min = vals.length ? Math.min(...vals) : null;
      return `<tr><th scope="row"><b>${esc(p.nombre_generico)}</b>${p.producto_nombre ? `<small>${esc(p.producto_nombre)}</small>` : ''}</th>${cadenas
        .map((c) => {
          const v = p.precios[c];
          return v == null ? '<td class="num ayuda">—</td>' : `<td class="num${v === min && vals.length > 1 ? ' mejor-celda' : ''}">${esc(pesos(v))}</td>`;
        })
        .join('')}</tr>`;
    })
    .join('');

  // Tabla histórica
  const fechas = [...new Set(d.serie.map((s) => s.fecha))].sort().reverse();
  const idx = Object.fromEntries(d.serie.map((s) => [`${s.fecha}|${s.cadena}`, s]));
  $('#tabla-canasta thead').innerHTML = `<tr><th scope="col">Fecha</th>${cadenas.map((c) => `<th scope="col" class="num">${esc(c)}</th>`).join('')}</tr>`;
  $('#tabla-canasta tbody').innerHTML = fechas
    .map((f) => `<tr><th scope="row">${esc(fechaCorta(f))}</th>${cadenas
      .map((c) => {
        const s = idx[`${f}|${c}`];
        if (!s) return '<td class="num ayuda">—</td>';
        return `<td class="num">${esc(pesos(s.total))}${s.disponibles < total ? ` <small>(${s.disponibles}/${total})</small>` : ''}</td>`;
      })
      .join('')}</tr>`)
    .join('');
}

prepararZonas().then(cargar);
