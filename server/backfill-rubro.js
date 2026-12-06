// Recalcula `rubro` para filas ya guardadas en la DB. Hace falta porque
// sync.js solo calcula el rubro de los datos que baja hoy - los días ya
// sincronizados antes de que existiera esta columna (o si el clasificador
// de server/rubro.js mejora más adelante) se quedan con `rubro` viejo/nulo
// hasta correr esto a mano.
require('dotenv').config({ quiet: true });
const db = require('./db');
const { clasificarRubro } = require('./rubro');

function main() {
  const filas = db.prepare('SELECT id, producto_nombre, producto_marca FROM precios').all();
  const update = db.prepare('UPDATE precios SET rubro = ? WHERE id = ?');

  const tx = db.transaction((rows) => {
    for (const fila of rows) {
      update.run(clasificarRubro(fila.producto_nombre, fila.producto_marca), fila.id);
    }
  });
  tx(filas);

  console.log(`Rubro recalculado para ${filas.length} filas.`);
  const resumen = db.prepare('SELECT rubro, COUNT(*) as n FROM precios GROUP BY rubro ORDER BY n DESC').all();
  for (const r of resumen) console.log(`  ${r.rubro}: ${r.n}`);
}

main();
