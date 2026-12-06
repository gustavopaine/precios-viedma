// Carga datos de EJEMPLO (inventados, con la misma estructura que SEPA) de
// los últimos N días en una DB aparte, para probar la app sin bajar nada:
//
//   npm run demo          -> crea demo.db con 21 días de datos
//   npm run start:demo    -> levanta la app usando demo.db
//
// No toca precios.db (los datos reales).
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'demo.db');
const { procesarZipExterior } = require('../server/sync');
const { generarZipSepa } = require('../test/fixture-sepa');

async function main() {
  const dias = Number(process.argv[2]) || 21;
  const hoy = new Date();
  for (let i = dias - 1; i >= 0; i--) {
    const d = new Date(hoy);
    d.setUTCDate(d.getUTCDate() - i);
    const fecha = d.toISOString().slice(0, 10);
    const tmp = path.join(os.tmpdir(), `pv-demo-${fecha}.zip`);
    fs.writeFileSync(tmp, generarZipSepa(fecha, dias - 1 - i));
    await procesarZipExterior(tmp, 'minorista');
    fs.rmSync(tmp, { force: true });
  }
  demoComercios();
  console.log(`\nDemo lista en ${process.env.DB_PATH}. Corré: npm run start:demo`);
}

// Comercios de ejemplo (inventados) del directorio, con precios "de su web"
// y precios testigo, para ver la pestaña Comercios y Mi negocio sin internet.
function demoComercios() {
  const directorio = require('../server/directorio');
  const tiendas = require('../server/tiendas');
  const testigos = require('../server/testigos');
  const db = require('../server/db');
  const config = require('../server/config');
  const el = (id, lat, lon, tags) => ({ type: 'node', id, lat, lon, tags });
  directorio.guardar(
    directorio.elementosAComercios(
      [
        el(9001, -40.812, -62.995, { name: 'Corralón Ejemplo', shop: 'trade', trade: 'building_supplies', 'addr:street': 'Av. Ejemplo', 'addr:housenumber': '100', phone: '2920 000000', website: 'https://example.com' }),
        el(9002, -40.814, -62.998, { name: 'Jeans Ejemplo', shop: 'clothes', 'addr:street': 'Calle Falsa', 'addr:housenumber': '123', 'contact:instagram': 'ejemplo' }),
        el(9003, -40.81, -62.99, { name: 'Metalúrgica Ejemplo', craft: 'metal_construction' }),
        el(9004, -40.799, -62.982, { name: 'Mueblería Ejemplo', shop: 'furniture', 'addr:street': 'Mitre', 'addr:housenumber': '50' }),
        el(9005, -40.815, -62.996, { name: 'Librería Ejemplo', shop: 'stationery' }),
      ],
      config.ciudadPorId.viedma
    )
  );
  const cargar = (nombre, productos) => {
    const c = db.prepare('SELECT * FROM comercios WHERE nombre = ?').get(nombre);
    db.prepare("UPDATE comercios SET tienda_url = 'https://example.com/', tienda_plataforma = 'tiendanube', tienda_estado = 'ok', tienda_productos = ? WHERE id = ?").run(productos.length, c.id);
    tiendas.guardarProductos(c, productos.map(([n, p, l]) => ({ nombre: n, precio: p, precio_lista: l || null, url: 'https://example.com/productos/ejemplo/' })));
  };
  cargar('Jeans Ejemplo', [['Jean hombre clásico recto', 29900, 34900], ['Remera algodón lisa', 9990], ['Zapatilla urbana lona', 38500]]);
  cargar('Corralón Ejemplo', [['Cemento de albañilería bolsa 50 kg', 13900], ['Pintura látex interior 4 l', 27500], ['Tornillo autoperforante 8x1/2 x100', 3900], ['Chapa sinusoidal galvanizada C25 3 m', 52000]]);
  testigos.guardar(
    [
      { rubro: 'Material de Construcción', producto: 'CEMENTO DE ALBAÑILERIA; PRESENTACION: BOLSA X 50 Kg', precio: 11604.58 },
      { rubro: 'Material de Construcción', producto: 'LATEX PROFESIONAL EXTERIOR/INTERIOR COLOR BLANCO X 10 LTS', precio: 48869.72 },
      { rubro: 'Librería', producto: 'CUADERNO TAPA DURA 48 HOJAS RAYADO', precio: 1890 },
    ],
    'ejemplo'
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
