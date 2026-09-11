async function cargarCanasta() {
  const res = await fetch('/api/canasta');
  const data = await res.json();

  document.getElementById('fuente').textContent = `Fuente: ${data.fuente} · Actualizado: ${data.actualizado || 'sin datos'}`;

  document.getElementById('lista-canasta').innerHTML = data.canasta
    .map((p) => `<li>${p.nombre_generico}</li>`)
    .join('');

  renderTabla(data.serie, data.canasta.length);
}

function renderTabla(serie, totalProductos) {
  if (!serie.length) {
    document.getElementById('sin-datos').hidden = false;
    return;
  }

  const cadenas = [...new Set(serie.map((s) => s.cadena))].sort();
  const fechas = [...new Set(serie.map((s) => s.fecha))].sort();

  const porFechaCadena = {};
  for (const s of serie) porFechaCadena[`${s.fecha}|${s.cadena}`] = s;

  const thead = document.querySelector('#tabla-canasta thead tr');
  thead.innerHTML = '<th>Fecha</th>' + cadenas.map((c) => `<th>${c}</th>`).join('');

  const tbody = document.querySelector('#tabla-canasta tbody');
  tbody.innerHTML = fechas
    .map((fecha) => {
      const celdas = cadenas
        .map((cadena) => {
          const d = porFechaCadena[`${fecha}|${cadena}`];
          if (!d) return '<td class="celda-vacia">—</td>';
          const cobertura = d.disponibles < totalProductos ? ` <span class="cobertura">(${d.disponibles}/${totalProductos})</span>` : '';
          return `<td>$${d.total.toFixed(2)}${cobertura}</td>`;
        })
        .join('');
      return `<tr><td>${fecha}</td>${celdas}</tr>`;
    })
    .join('');
}

cargarCanasta();
