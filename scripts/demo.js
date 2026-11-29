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
  console.log(`\nDemo lista en ${process.env.DB_PATH}. Corré: npm run start:demo`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
