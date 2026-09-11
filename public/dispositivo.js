// Fase 13: identifica este navegador como un "dispositivo" anónimo, sin
// pedir cuenta ni contraseña - mismo espíritu que el changuito en
// localStorage. El token se genera una sola vez y viaja en el header
// X-Dispositivo-Token en cada request que necesite saber "de quién" son
// los seguidos/alertas.
function obtenerTokenDispositivo() {
  let token = null;
  try {
    token = localStorage.getItem('dispositivo_token');
  } catch {
    // localStorage puede fallar (modo privado, cuota llena) - seguimos con
    // un token en memoria para esta carga de página, aunque no persista.
  }
  if (!token) {
    token = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      localStorage.setItem('dispositivo_token', token);
    } catch {
      // idem arriba
    }
  }
  return token;
}

const TOKEN_DISPOSITIVO = obtenerTokenDispositivo();

function fetchDispositivo(url, opciones = {}) {
  const headers = { ...(opciones.headers || {}), 'X-Dispositivo-Token': TOKEN_DISPOSITIVO };
  return fetch(url, { ...opciones, headers });
}
