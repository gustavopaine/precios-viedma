import { esc, api, fechaCorta } from './util.js';

const $ = (s) => document.querySelector(s);

async function cargar(token) {
  try {
    const d = await api('/api/metricas', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (token) sessionStorage.setItem('metricas_token', token);
    $('#form-token').hidden = true;
    $('#contenido-metricas').hidden = false;
    const t = d.totales;
    const cajas = [
      ['Búsquedas', t.busqueda], ['Fichas vistas', t.producto_vista], ['Changuitos calculados', t.changuito],
      ['Dispositivos', d.dispositivos.n], ['Con aviso por mail', d.dispositivos.conMail || 0], ['Productos seguidos', d.seguidos],
    ];
    $('#totales').innerHTML = cajas.map(([k, v]) => `<div class="cadena-resumen"><p>${esc(k)}</p><p class="precio">${esc(Number(v || 0).toLocaleString('es-AR'))}</p></div>`).join('');
    $('#tabla-dias tbody').innerHTML = d.porDia.slice().reverse()
      .map((x) => `<tr><td>${esc(fechaCorta(x.fecha))}</td><td class="num">${x.busqueda}</td><td class="num">${x.producto_vista}</td><td class="num">${x.changuito}</td><td class="num">${x.seguir}</td><td class="num">${x.canasta_vista}</td></tr>`)
      .join('') || '<tr><td colspan="6" class="ayuda">Sin eventos todavía.</td></tr>';
    $('#tabla-terminos tbody').innerHTML = d.terminosTop.map((x) => `<tr><td>${esc(x.termino)}</td><td class="num">${x.veces}</td></tr>`).join('') || '<tr><td colspan="2" class="ayuda">Sin búsquedas todavía.</td></tr>';
  } catch (e) {
    $('#form-token').hidden = false;
    $('#error').textContent = e.status === 401 ? (token ? 'Clave incorrecta.' : '') : e.message;
  }
}

$('#form-token').addEventListener('submit', (e) => {
  e.preventDefault();
  cargar($('#token').value.trim());
});
cargar(sessionStorage.getItem('metricas_token') || '');
