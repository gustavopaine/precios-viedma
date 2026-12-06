// Fotos de los reportes de vecinos.
//
// El navegador ya achica la foto y la re-codifica a JPEG antes de subirla
// (canvas), pero el servidor no confía en eso: acepta solo JPEG válidos y
// les borra los metadatos (EXIF puede traer la ubicación GPS de quien sacó
// la foto, el modelo de celular, etc.) antes de guardarlas en disco.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Por defecto, al lado de la base de datos (en Fly.io: /data/fotos, el volumen persistente).
const dbPath = process.env.DB_PATH && process.env.DB_PATH !== ':memory:' ? process.env.DB_PATH : null;
const FOTOS_DIR = process.env.FOTOS_DIR || (dbPath ? path.join(path.dirname(dbPath), 'fotos') : path.join(__dirname, '..', 'fotos'));
const MAX_BYTES = 3 * 1024 * 1024;
const RE_ID = /^[a-f0-9]{24}$/;

function esJpeg(buf) {
  return Buffer.isBuffer(buf) && buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

// Recorre los segmentos del JPEG y descarta APP1..APP15 (EXIF, XMP, ICC…)
// y comentarios (COM). Deja APP0 (JFIF) y todo lo necesario para decodificar.
function limpiarMetadatosJpeg(buf) {
  if (!esJpeg(buf)) throw new Error('No es un JPEG');
  const partes = [buf.subarray(0, 2)];
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw new Error('JPEG mal formado');
    // Bytes 0xFF de relleno
    while (buf[i + 1] === 0xff) i++;
    const marcador = buf[i + 1];
    // SOS: desde acá son datos de imagen hasta el final; se copian tal cual.
    if (marcador === 0xda) {
      partes.push(buf.subarray(i));
      break;
    }
    // Marcadores sin longitud (RSTn, TEM, EOI)
    if ((marcador >= 0xd0 && marcador <= 0xd7) || marcador === 0x01 || marcador === 0xd9) {
      partes.push(buf.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > buf.length) throw new Error('JPEG truncado');
    const largo = buf.readUInt16BE(i + 2);
    const fin = i + 2 + largo;
    if (largo < 2 || fin > buf.length) throw new Error('JPEG truncado');
    const descartar = (marcador >= 0xe1 && marcador <= 0xef) || marcador === 0xfe;
    if (!descartar) partes.push(buf.subarray(i, fin));
    i = fin;
  }
  return Buffer.concat(partes);
}

function guardarFoto(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('La foto llegó vacía');
  if (buf.length > MAX_BYTES) throw new Error('La foto es demasiado grande (máximo 3 MB)');
  const limpia = limpiarMetadatosJpeg(buf);
  fs.mkdirSync(FOTOS_DIR, { recursive: true });
  const id = crypto.randomBytes(12).toString('hex');
  fs.writeFileSync(path.join(FOTOS_DIR, `${id}.jpg`), limpia);
  return { id, bytes: limpia.length };
}

function rutaFoto(id) {
  if (!RE_ID.test(String(id))) return null;
  const ruta = path.join(FOTOS_DIR, `${id}.jpg`);
  return fs.existsSync(ruta) ? ruta : null;
}

function leerFoto(id) {
  const ruta = rutaFoto(id);
  return ruta ? fs.readFileSync(ruta) : null;
}

function borrarFoto(id) {
  const ruta = rutaFoto(id);
  if (ruta) fs.rmSync(ruta, { force: true });
}

module.exports = { FOTOS_DIR, MAX_BYTES, esJpeg, limpiarMetadatosJpeg, guardarFoto, rutaFoto, leerFoto, borrarFoto, RE_ID };
