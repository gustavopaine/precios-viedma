// Arranque del servidor: listen + scheduler + apagado prolijo.
require('dotenv').config({ quiet: true });
const app = require('./app');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const server = app.listen(PORT, () => console.log(`Servidor corriendo en http://localhost:${PORT}`));

// Solo en el server desplegado (ver fly.toml): en desarrollo local no
// queremos que arrancar el server dispare un sync completo sin pedirlo.
let scheduler = null;
if (process.env.ENABLE_SCHEDULER === 'true') {
  scheduler = require('./scheduler');
  scheduler.iniciar();
}

// Fly.io manda SIGINT/SIGTERM en cada deploy: cerrar conexiones y la DB
// evita dejar el WAL a medio escribir.
function apagar(senal) {
  console.log(`${senal} recibido, cerrando...`);
  if (scheduler) scheduler.detener();
  server.close(() => {
    try {
      db.close();
    } catch {
      // ya cerrada
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGTERM', () => apagar('SIGTERM'));
process.on('SIGINT', () => apagar('SIGINT'));
