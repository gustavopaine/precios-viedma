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

  -- Cada visitante es un "dispositivo" anónimo (token generado en el
  -- navegador, guardado en localStorage - mismo patrón que el changuito),
  -- sin pedir cuenta ni contraseña. El mail es opcional: sin él, seguir
  -- productos sigue funcionando, solo no llegan alertas (Fase 13).
  CREATE TABLE IF NOT EXISTS dispositivos (
    token TEXT PRIMARY KEY,
    email TEXT,
    telegram_chat_id TEXT,
    creado_en TEXT NOT NULL
  );

  -- Productos que cada dispositivo quiere que le avisen por mail si bajan
  -- de precio. PRIMARY KEY compuesta (producto_id, dispositivo_token) para
  -- que dos personas puedan seguir el mismo producto sin pisarse (Fase 13
  -- - antes era de un solo usuario global, ver migración más abajo).
  CREATE TABLE IF NOT EXISTS seguidos (
    producto_id TEXT NOT NULL,
    dispositivo_token TEXT NOT NULL DEFAULT 'legacy',
    producto_nombre TEXT NOT NULL,
    agregado_en TEXT NOT NULL,
    ultimo_precio REAL,
    PRIMARY KEY (producto_id, dispositivo_token)
  );

  -- Métricas de uso anónimas y agregadas (Fase 16) - nunca guarda quién
  -- hizo qué, solo cuántas veces pasó cada cosa por día.
  CREATE TABLE IF NOT EXISTS metricas (
    fecha TEXT NOT NULL,
    tipo TEXT NOT NULL,
    detalle TEXT NOT NULL DEFAULT '',
    veces INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (fecha, tipo, detalle)
  );

  -- Marca qué días ya corrió el sync diario del scheduler (server/scheduler.js).
  CREATE TABLE IF NOT EXISTS sync_runs (
    fecha TEXT PRIMARY KEY,
    corrido_en TEXT NOT NULL
  );

  -- Evita mandar el aviso de "el sync de hoy está atrasado" (Fase 16) más
  -- de una vez por día - el scheduler chequea cada hora.
  CREATE TABLE IF NOT EXISTS alertas_infra_enviadas (
    fecha TEXT PRIMARY KEY,
    enviado_en TEXT NOT NULL
  );
`);

// Migraciones livianas para DBs creadas antes de que existieran estas
// columnas (CREATE TABLE IF NOT EXISTS no las agrega a una tabla ya
// existente). Fallan con "duplicate column name" si ya están, así que se
// ignora ese caso puntual. rubro tiene que correr ANTES de su índice, o el
// índice falla contra una tabla vieja que todavía no tiene la columna.
// ultimo_precio tiene que correr ANTES de migrarSeguidosMultiDispositivo()
// de abajo, que asume que la columna ya existe al copiar los datos viejos.
function agregarColumnaSiFalta(tabla, columna, tipo) {
  try {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${tipo}`);
  } catch (err) {
    if (!/duplicate column name/i.test(err.message)) throw err;
  }
}
agregarColumnaSiFalta('precios', 'rubro', 'TEXT');
agregarColumnaSiFalta('seguidos', 'ultimo_precio', 'REAL');
agregarColumnaSiFalta('dispositivos', 'telegram_chat_id', 'TEXT');

db.exec('CREATE INDEX IF NOT EXISTS idx_precios_rubro ON precios(rubro)');

// Migración de "seguidos" de single-usuario (PK solo producto_id) a
// multi-dispositivo (PK compuesta) - SQLite no permite ALTER TABLE para
// cambiar la PRIMARY KEY, así que se reconstruye la tabla. Los seguidos ya
// existentes (de antes de la Fase 13) quedan bajo el token 'legacy' - se
// pierden de vista hasta que alguien los vuelva a seguir desde un
// dispositivo real, pero no se borran.
function migrarSeguidosMultiDispositivo() {
  const columnas = db.prepare('PRAGMA table_info(seguidos)').all().map((c) => c.name);
  if (columnas.includes('dispositivo_token')) return; // ya migrado

  db.exec(`
    CREATE TABLE seguidos_nuevo (
      producto_id TEXT NOT NULL,
      dispositivo_token TEXT NOT NULL DEFAULT 'legacy',
      producto_nombre TEXT NOT NULL,
      agregado_en TEXT NOT NULL,
      ultimo_precio REAL,
      PRIMARY KEY (producto_id, dispositivo_token)
    );
    INSERT INTO seguidos_nuevo (producto_id, dispositivo_token, producto_nombre, agregado_en, ultimo_precio)
      SELECT producto_id, 'legacy', producto_nombre, agregado_en, ultimo_precio FROM seguidos;
    DROP TABLE seguidos;
    ALTER TABLE seguidos_nuevo RENAME TO seguidos;
  `);
}
migrarSeguidosMultiDispositivo();

module.exports = db;
