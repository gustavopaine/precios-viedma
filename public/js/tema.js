// Se carga antes del CSS para aplicar el tema sin parpadeo.
(function () {
  var t = 'auto';
  try { t = localStorage.getItem('tema') || 'auto'; } catch (e) {}
  if (t !== 'auto') document.documentElement.dataset.tema = t;
})();
