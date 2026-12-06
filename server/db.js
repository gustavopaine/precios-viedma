const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const { normalizarTexto } = require('./precio');

// DB_PATH permite apuntar a un volumen persistente en producción (Fly.io
// monta el disco en /data - ver fly.toml). En desarrollo local, sin la
// variable definida, usa precios.db en la raíz del proyecto.
const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'precios.db');
if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

// WAL + busy_timeout: el sync corre en un proceso hijo (scheduler.js) que
// escribe decenas de miles de filas mientras el server web sigue leyendo.
// Con el journal por defecto (DELETE) eso daba "database is locked" en las
// búsquedas durante el sync; en WAL lectores y escritor no se bloquean.
if (dbPath !== ':memory:') db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 10000');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

// Función SQL para backfillear la columna de búsqueda normalizada en DBs
// viejas sin reescribir todo en JS.
db.function('normalizar', { deterministic: true }, (t) => normalizarTexto(t));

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

  CREATE INDEX IF NOT EXISTS idx_precios_fecha ON precios(fecha);
  CREATE INDEX IF NOT EXISTS idx_precios_historico ON precios(producto_id, direccion, fecha);
  CREATE INDEX IF NOT EXISTS idx_precios_sucursal_fecha ON precios(cadena, direccion, fecha);

  -- Cada visitante es un "dispositivo" anónimo (token generado en el
  -- navegador, guardado en localStorage), sin cuenta ni contraseña.
  CREATE TABLE IF NOT EXISTS dispositivos (
    token TEXT PRIMARY KEY,
    email TEXT,
    telegram_chat_id TEXT,
    creado_en TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS seguidos (
    producto_id TEXT NOT NULL,
    dispositivo_token TEXT NOT NULL DEFAULT 'legacy',
    producto_nombre TEXT NOT NULL,
    agregado_en TEXT NOT NULL,
    ultimo_precio REAL,
    PRIMARY KEY (producto_id, dispositivo_token)
  );

  CREATE TABLE IF NOT EXISTS metricas (
    fecha TEXT NOT NULL,
    tipo TEXT NOT NULL,
    detalle TEXT NOT NULL DEFAULT '',
    veces INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (fecha, tipo, detalle)
  );

  CREATE TABLE IF NOT EXISTS sync_runs (
    fecha TEXT PRIMARY KEY,
    corrido_en TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS alertas_infra_enviadas (
    fecha TEXT PRIMARY KEY,
    enviado_en TEXT NOT NULL
  );

  -- Resumen de cada corrida del sync por sucursal (nuevo): permite mostrar
  -- en la app cuándo reportó por última vez cada sucursal y cuántos
  -- productos trajo, sin recorrer la tabla precios entera.
  CREATE TABLE IF NOT EXISTS sync_log (
    fecha TEXT NOT NULL,
    cadena TEXT NOT NULL,
    direccion TEXT NOT NULL,
    filas INTEGER NOT NULL,
    corrido_en TEXT NOT NULL,
    PRIMARY KEY (fecha, cadena, direccion)
  );
`);

// Migraciones livianas: CREATE TABLE IF NOT EXISTS no agrega columnas a una
// tabla ya existente. Falla con "duplicate column name" si ya están.
function agregarColumnaSiFalta(tabla, columna, tipo) {
  try {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${tipo}`);
  } catch (err) {
    if (!/duplicate column name/i.test(err.message)) throw err;
  }
}
agregarColumnaSiFalta('precios', 'rubro', 'TEXT');
// Columnas nuevas que SEPA ya mandaba pero la app tiraba:
agregarColumnaSiFalta('precios', 'unidad_presentacion', 'TEXT'); // CC, GR, UNI...
agregarColumnaSiFalta('precios', 'precio_referencia', 'REAL'); // precio por kg/l/u
agregarColumnaSiFalta('precios', 'cantidad_referencia', 'REAL');
agregarColumnaSiFalta('precios', 'unidad_referencia', 'TEXT');
agregarColumnaSiFalta('precios', 'leyenda_promo1', 'TEXT'); // "2x1", "2do al 70%"...
agregarColumnaSiFalta('precios', 'leyenda_promo2', 'TEXT');
agregarColumnaSiFalta('precios', 'busqueda', 'TEXT'); // nombre+marca normalizado (sin tildes)
agregarColumnaSiFalta('seguidos', 'ultimo_precio', 'REAL');
agregarColumnaSiFalta('seguidos', 'precio_objetivo', 'REAL');
agregarColumnaSiFalta('dispositivos', 'telegram_chat_id', 'TEXT');
agregarColumnaSiFalta('dispositivos', 'actualizado_en', 'TEXT');
agregarColumnaSiFalta('dispositivos', 'ciudades', 'TEXT'); // zona del dispositivo (ids separados por coma); null = todas

// ── Precios reportados por vecinos (etapa 2) ──
// Comercios que no informan al SEPA (ropa, ferretería, almacenes de barrio…)
// los cargan los propios vecinos al reportar un precio.
db.exec(`
  CREATE TABLE IF NOT EXISTS comercios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL,
    nombre_norm TEXT NOT NULL,
    ciudad TEXT NOT NULL,
    direccion TEXT,
    rubro TEXT,
    -- nombre normalizado | ciudad | dirección normalizada: evita duplicados
    -- ("Ferretería El Tornillo" y "ferreteria el tornillo" son el mismo).
    clave TEXT NOT NULL UNIQUE,
    sepa INTEGER NOT NULL DEFAULT 0,
    creado_en TEXT NOT NULL,
    creado_por TEXT
  );

  CREATE TABLE IF NOT EXISTS reportes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    comercio_id INTEGER NOT NULL REFERENCES comercios(id),
    producto TEXT NOT NULL,
    busqueda TEXT NOT NULL,
    marca TEXT,
    presentacion TEXT,
    rubro TEXT NOT NULL,
    precio REAL NOT NULL,
    precio_lista REAL,
    codigo_barras TEXT,
    foto TEXT,
    fuente TEXT NOT NULL,
    extraido_por_ia INTEGER NOT NULL DEFAULT 0,
    dispositivo_token TEXT NOT NULL,
    confirmaciones INTEGER NOT NULL DEFAULT 0,
    desmentidas INTEGER NOT NULL DEFAULT 0,
    oculto INTEGER NOT NULL DEFAULT 0,
    creado_en TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_reportes_creado ON reportes(creado_en);
  CREATE INDEX IF NOT EXISTS idx_reportes_comercio ON reportes(comercio_id);

  CREATE TABLE IF NOT EXISTS votos_reportes (
    reporte_id INTEGER NOT NULL REFERENCES reportes(id) ON DELETE CASCADE,
    dispositivo_token TEXT NOT NULL,
    voto INTEGER NOT NULL,
    creado_en TEXT NOT NULL,
    PRIMARY KEY (reporte_id, dispositivo_token)
  );

  -- Fotos subidas (nombre de archivo en FOTOS_DIR) y uso diario del
  -- extractor por dispositivo, para acotar el costo de la IA.
  CREATE TABLE IF NOT EXISTS fotos (
    id TEXT PRIMARY KEY,
    dispositivo_token TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    creado_en TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS uso_extractor (
    fecha TEXT NOT NULL,
    dispositivo_token TEXT NOT NULL,
    veces INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (fecha, dispositivo_token)
  );
`);

agregarColumnaSiFalta('reportes', 'vence_en', 'TEXT');
agregarColumnaSiFalta('reportes', 'url', 'TEXT'); // precios leídos de la web de la tienda

// ── Directorio de comercios (v2.6) ──
// Datos de contacto y origen (OpenStreetMap, vecinos, el propio comercio) y,
// si el comercio tiene tienda online, de dónde se leen sus precios.
for (const [col, tipo] of [
  ['telefono', 'TEXT'],
  ['web', 'TEXT'],
  ['instagram', 'TEXT'],
  ['facebook', 'TEXT'], // ruta de la página: facebook.com/<esto>
  ['tiktok', 'TEXT'], // usuario sin @
  ['redes_revisado', 'TEXT'], // fecha en que se buscaron sus redes
  ['lat', 'REAL'],
  ['lon', 'REAL'],
  ['osm_id', 'TEXT'],
  ['origen', 'TEXT'], // sepa | osm | vecino | testigo
  ['tienda_url', 'TEXT'], // catálogo online desde donde se leen precios
  ['tienda_plataforma', 'TEXT'], // tiendanube | shopify | woocommerce | jsonld
  ['tienda_estado', 'TEXT'], // ok | sin_catalogo | robots | error | pendiente
  ['tienda_detalle', 'TEXT'],
  ['tienda_productos', 'INTEGER'],
  ['tienda_actualizado', 'TEXT'],
]) {
  agregarColumnaSiFalta('comercios', col, tipo);
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_comercios_osm ON comercios(osm_id) WHERE osm_id IS NOT NULL');
db.exec(`CREATE TABLE IF NOT EXISTS limites_diarios (
  fecha TEXT NOT NULL, dispositivo_token TEXT NOT NULL, tipo TEXT NOT NULL, veces INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (fecha, dispositivo_token, tipo)
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_reportes_fuente ON reportes(comercio_id, fuente)');

// "Mi negocio": listas de precios de comerciantes (privadas por dispositivo).
db.exec(`
  CREATE TABLE IF NOT EXISTS negocio_listas (
    id TEXT PRIMARY KEY,
    dispositivo_token TEXT NOT NULL,
    nombre TEXT NOT NULL,
    columnas TEXT NOT NULL,
    filas TEXT NOT NULL,
    mapeo TEXT NOT NULL,
    total_filas INTEGER NOT NULL,
    creado_en TEXT NOT NULL,
    actualizado_en TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_negocio_token ON negocio_listas(dispositivo_token);
`); // fecha (YYYY-MM-DD) en que deja de valer, para folletos

db.exec('CREATE INDEX IF NOT EXISTS idx_precios_rubro ON precios(rubro)');
db.exec('CREATE INDEX IF NOT EXISTS idx_seguidos_token ON seguidos(dispositivo_token)');
// idx_precios_nombre ya no se usa (la búsqueda va por `busqueda`); se
// elimina para no pagar su costo en cada insert del sync.
db.exec('DROP INDEX IF EXISTS idx_precios_nombre');

// Backfill de `busqueda` para filas viejas (una sola vez, en lotes, para no
// bloquear demasiado el arranque con DBs grandes).
function backfillBusqueda() {
  const pendiente = db.prepare('SELECT 1 FROM precios WHERE busqueda IS NULL LIMIT 1').get();
  if (!pendiente) return;
  const lote = db.prepare(
    `UPDATE precios SET busqueda = normalizar(coalesce(producto_nombre,'') || ' ' || coalesce(producto_marca,''))
     WHERE id IN (SELECT id FROM precios WHERE busqueda IS NULL LIMIT 20000)`
  );
  let total = 0;
  for (;;) {
    const { changes } = lote.run();
    total += changes;
    if (!changes) break;
  }
  if (total) console.log(`[db] Columna de búsqueda completada para ${total} filas existentes.`);
}
backfillBusqueda();

// Migración de "seguidos" single-usuario -> multi-dispositivo (PK compuesta).
function migrarSeguidosMultiDispositivo() {
  const columnas = db.prepare('PRAGMA table_info(seguidos)').all().map((c) => c.name);
  if (columnas.includes('dispositivo_token')) return;
  db.exec(`
    CREATE TABLE seguidos_nuevo (
      producto_id TEXT NOT NULL,
      dispositivo_token TEXT NOT NULL DEFAULT 'legacy',
      producto_nombre TEXT NOT NULL,
      agregado_en TEXT NOT NULL,
      ultimo_precio REAL,
      precio_objetivo REAL,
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
