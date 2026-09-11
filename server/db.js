const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', 'precios.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS precios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha TEXT NOT NULL,
    cadena TEXT NOT NULL,
    direccion TEXT NOT NULL,
    tipo TEXT NOT NULL,
    producto_id TEXT,
    producto_nombre TEXT,
    producto_marca TEXT,
    presentacion TEXT,
    precio_lista REAL,
    precio_promo1 REAL,
    precio_promo2 REAL,
    rubro TEXT,
    UNIQUE(fecha, cadena, direccion, producto_id)
  );

  CREATE INDEX IF NOT EXISTS idx_precios_nombre ON precios(producto_nombre);
  CREATE INDEX IF NOT EXISTS idx_precios_fecha ON precios(fecha);
  CREATE INDEX IF NOT EXISTS idx_precios_historico ON precios(producto_id, direccion, fecha);

  -- Productos que el usuario quiere que le avisen por mail si bajan de
  -- precio. App de un solo usuario (sin cuentas), así que no hace falta
  -- una columna de "quién sigue esto".
  CREATE TABLE IF NOT EXISTS seguidos (
    producto_id TEXT PRIMARY KEY,
    producto_nombre TEXT NOT NULL,
    agregado_en TEXT NOT NULL
  );
`);

// Migración liviana para DBs creadas antes de que existiera la columna
// `rubro` (CREATE TABLE IF NOT EXISTS no la agrega a una tabla ya
// existente, así que el `rubro TEXT` de arriba no alcanza solo). Falla con
// "duplicate column name" si ya está, así que se ignora ese caso puntual.
// Tiene que correr ANTES del índice de abajo, o el índice falla contra una
// tabla vieja que todavía no tiene la columna.
try {
  db.exec('ALTER TABLE precios ADD COLUMN rubro TEXT');
} catch (err) {
  if (!/duplicate column name/i.test(err.message)) throw err;
}

db.exec('CREATE INDEX IF NOT EXISTS idx_precios_rubro ON precios(rubro)');

module.exports = db;
