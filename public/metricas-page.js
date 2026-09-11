async function cargarMetricas() {
  const res = await fetch('/api/metricas');
  const data = await res.json();

  if (!data.porDia.length) {
    document.getElementById('sin-datos-dias').hidden = false;
  } else {
    document.querySelector('#tabla-dias tbody').innerHTML = data.porDia
      .slice()
      .reverse()
      .map((d) => `<tr><td>${d.fecha}</td><td>${d.busqueda}</td><td>${d.changuito}</td><td>${d.canasta_vista}</td></tr>`)
      .join('');
  }

  if (!data.terminosTop.length) {
    document.getElementById('sin-datos-terminos').hidden = false;
  } else {
    document.querySelector('#tabla-terminos tbody').innerHTML = data.terminosTop
      .map((t) => `<tr><td>${t.termino}</td><td>${t.veces}</td></tr>`)
      .join('');
  }
}

cargarMetricas();
