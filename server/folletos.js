// Folletos y revistas de ofertas publicados en internet.
//
// El navegador del usuario hace el trabajo pesado (convierte cada página
// del PDF en una foto con pdf.js y la manda al lector de fotos de siempre).
// El servidor solo descarga el enlace, porque el navegador no puede leer
// archivos de otros sitios. La descarga pasa por las mismas protecciones
// que el lector de tiendas: solo sitios públicos, robots.txt, tamaño máximo.
//
// POST /api/folletos/traer {url}
//   - si es un PDF o una imagen: devuelve el archivo tal cual
//   - si es una página web: devuelve {pagina:true, pdfs:[...], imagenes:[...]}
//     con los PDF y las imágenes grandes que encontró, para elegir.
const db = require('./db');
const red = require('./red');
const { fechaHoyUTC } = require('./precio');

const MAX_BYTES = 30 * 1024 * 1024;
const MAX_DESCARGAS_DIA = Number(process.env.FOLLETOS_MAX_POR_DIA) || 80;
const REDES = /(^|\.)(facebook|fb|instagram|whatsapp|wa|tiktok|x|twitter)\.(com|me)$/i;

function tipoDe(buf, contentType = '') {
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (/text\/html|application\/xhtml/i.test(contentType) || /^\s*<(!doctype|html)/i.test(buf.slice(0, 200).toString('utf8'))) return 'text/html';
  return null;
}

// Busca en una página los PDF enlazados y las imágenes que parecen páginas de
// un folleto (se descartan logos, íconos y miniaturas).
function candidatosDePagina(html, base) {
  const abs = (u) => {
    try {
      const x = new URL(u.replace(/&amp;/g, '&').trim(), base);
      return /^https?:$/.test(x.protocol) ? x.href : null;
    } catch {
      return null;
    }
  };
  const pdfs = new Set();
  for (const m of html.matchAll(/href=["']([^"']+\.pdf(?:\?[^"']*)?)["']/gi)) {
    const u = abs(m[1]);
    if (u) pdfs.add(u);
  }
  const imagenes = new Set();
  const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)?.[1];
  if (og && abs(og)) imagenes.add(abs(og));
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = tag.match(/\b(?:data-src|data-lazy-src|src)=["']([^"']+)["']/i)?.[1];
    if (!src || /^data:/i.test(src)) continue;
    const ancho = Number(tag.match(/\bwidth=["']?(\d+)/i)?.[1] || 0);
    if (ancho && ancho < 300) continue;
    if (/logo|icon|sprite|avatar|favicon|banner-?app|whatsapp|facebook|instagram|\.svg(\?|$)|\.gif(\?|$)/i.test(src)) continue;
    const u = abs(src);
    if (u) imagenes.add(u);
  }
  return { pdfs: [...pdfs].slice(0, 10), imagenes: [...imagenes].slice(0, 40) };
}

function registrarRutasFolletos(app, { requiereToken, sinCache }) {
  app.post('/api/folletos/traer', sinCache, requiereToken, async (req, res) => {
    let u;
    try {
      u = red.normalizarUrl(req.body?.url);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    if (REDES.test(u.hostname)) {
      return res.status(400).json({ error: 'Facebook, Instagram y WhatsApp no dejan descargar sus publicaciones. Sacale una captura de pantalla a cada página y subilas como fotos.' });
    }
    const hoy = fechaHoyUTC();
    const n = db.prepare("SELECT veces FROM limites_diarios WHERE fecha = ? AND dispositivo_token = ? AND tipo = 'folleto'").get(hoy, req.token)?.veces || 0;
    if (n >= MAX_DESCARGAS_DIA) return res.status(429).json({ error: 'Llegaste al máximo de descargas de folletos por hoy' });
    db.prepare(
      "INSERT INTO limites_diarios (fecha, dispositivo_token, tipo, veces) VALUES (?, ?, 'folleto', 1) ON CONFLICT(fecha, dispositivo_token, tipo) DO UPDATE SET veces = veces + 1"
    ).run(hoy, req.token);
    try {
      if (!(await red.robotsPermite(u))) return res.status(403).json({ error: 'Ese sitio no permite que lo lean programas automáticos (robots.txt). Descargá el folleto y subilo como archivo.' });
      const r = await red.traer(u, { binario: true, maxBytes: MAX_BYTES, timeoutMs: 60_000, aceptar: 'application/pdf,image/*,text/html;q=0.8,*/*;q=0.5' });
      if (r.status !== 200) return res.status(502).json({ error: `El sitio respondió ${r.status}. Probá descargar el folleto y subirlo como archivo.` });
      const tipo = tipoDe(r.buffer, r.headers.get('content-type') || '');
      if (tipo === 'text/html') {
        const c = candidatosDePagina(r.buffer.toString('utf8'), r.url);
        if (!c.pdfs.length && !c.imagenes.length) return res.status(422).json({ error: 'No encontramos un folleto (PDF o imágenes) en esa página. Si lo ves en pantalla, sacale capturas y subilas como fotos.' });
        return res.json({ pagina: true, url: r.url.href, ...c });
      }
      if (!tipo) return res.status(415).json({ error: 'El enlace no es un PDF ni una imagen.' });
      res.set('Content-Type', tipo);
      res.set('X-Folleto-Url', encodeURIComponent(r.url.href));
      res.send(r.buffer);
    } catch (e) {
      const msg = /max size|over limit/i.test(e.message) ? 'El folleto pesa más de 30 MB.' : e.message;
      res.status(502).json({ error: `No pudimos descargar el folleto: ${msg}` });
    }
  });
}

module.exports = { registrarRutasFolletos, candidatosDePagina, tipoDe };
