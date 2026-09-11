const Database = require('better-sqlite3');
const path = require('path');

// DB_PATH permite apuntar a un volumen persistente en producción (ej.
// Fly.io monta el disco en /data - ver fly.toml y Fase 5 del ROADMAP). En
// desarrollo local, sin la variable definida, sigue usando precios.db en
// la raíz del proyecto como siempre.
const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'precios.db');
const db = new Database(dbPath);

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
    agregado_en TEXT NOT NULL,
    ultimo_precio REAL
  );
`);

// Migraciones livianas para DBs creadas antes de que existieran estas
// columnas (CREATE TABLE IF NOT EXISTS no las agrega a una tabla ya
// existente). Fallan con "duplicate column name" si ya están, así que se
// ignora ese caso puntual. rubro tiene que correr ANTES de su índice, o el
// índice falla contra una tabla vieja que todavía no tiene la columna.
function agregarColumnaSiFalta(tabla, columna, tipo) {
  try {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${tipo}`);
  } catch (err) {
    if (!/duplicate column name/i.test(err.message)) throw err;
  }
}
agregarColumnaSiFalta('precios', 'rubro', 'TEXT');
agregarColumnaSiFalta('seguidos', 'ultimo_precio', 'REAL');

db.exec('CREATE INDEX IF NOT EXISTS idx_precios_rubro ON precios(rubro)');

module.exports = db;
