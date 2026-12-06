// v2.7: folletos y revistas de varias páginas desde un enlace.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const os = require('os');
const path = require('path');

process.env.DB_PATH = path.join(os.tmpdir(), `pv-folletos-test-${process.pid}.db`);
process.env.RED_PERMITIR_LOCAL = '1';
process.env.BOT_PAUSA_MS = '0';
const { candidatosDePagina, tipoDe } = require('../server/folletos');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
let sitio;
let base;
let app;
let api;
test.before(async () => {
  sitio = http.createServer((req, res) => {
    if (req.url === '/robots.txt') return res.end(req.headers.host.includes('prohibido') ? 'User-agent: *\nDisallow: /' : '');
    if (req.url === '/folleto.pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      return res.end(PDF);
    }
    if (req.url === '/ofertas') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><meta property="og:image" content="/img/tapa.jpg"></head><body>
        <a href="/revista-diciembre.pdf">Descargá la revista</a>
        <img src="/img/logo.png" width="120"><img src="/img/pagina-1.jpg" width="900"><img data-src="/img/pagina-2.jpg">
        <img src="/img/icono-whatsapp.png"></body></html>`);
    }
    if (req.url === '/vacia') return res.end('<html><body>Hola</body></html>');
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => sitio.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${sitio.address().port}`;
  app = require('../server/app').listen(0);
  await new Promise((r) => app.once('listening', r));
  api = `http://127.0.0.1:${app.address().port}`;
});
test.after(() => {
  sitio.close();
  app.close();
});

const T = 'tokenfolletos-1234567890';
const traer = (url) => fetch(`${api}/api/folletos/traer`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dispositivo-Token': T }, body: JSON.stringify({ url }) });

test('reconoce el tipo de archivo por su contenido', () => {
  assert.equal(tipoDe(PDF), 'application/pdf');
  assert.equal(tipoDe(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(tipoDe(Buffer.from('<!DOCTYPE html><html>')), 'text/html');
  assert.equal(tipoDe(Buffer.from('hola')), null);
});

test('en una página encuentra el PDF y las imágenes del folleto (sin logos ni íconos)', () => {
  const c = candidatosDePagina('<a href="revista.pdf">x</a><meta property="og:image" content="https://x.com/tapa.jpg"><img src="logo.png"><img src="p1.jpg" width="1200"><img src="mini.jpg" width="80">', 'https://x.com/ofertas/');
  assert.deepEqual(c.pdfs, ['https://x.com/ofertas/revista.pdf']);
  assert.deepEqual(c.imagenes, ['https://x.com/tapa.jpg', 'https://x.com/ofertas/p1.jpg']);
});

test('trae un PDF desde un enlace', async () => {
  const r = await traer(`${base}/folleto.pdf`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await r.arrayBuffer()).slice(0, 5).toString(), '%PDF-');
});

test('de una página web devuelve las opciones para elegir', async () => {
  const r = await traer(`${base}/ofertas`);
  const d = await r.json();
  assert.equal(d.pagina, true);
  assert.deepEqual(d.pdfs, [`${base}/revista-diciembre.pdf`]);
  assert.deepEqual(d.imagenes, [`${base}/img/tapa.jpg`, `${base}/img/pagina-1.jpg`, `${base}/img/pagina-2.jpg`]);
  assert.equal((await traer(`${base}/vacia`)).status, 422);
});

test('rechaza redes sociales, enlaces inválidos y pedidos sin dispositivo', async () => {
  const fb = await traer('https://www.facebook.com/hipertehuelche/photos/123');
  assert.equal(fb.status, 400);
  assert.match((await fb.json()).error, /captura/);
  assert.equal((await traer('ftp://x.com/a.pdf')).status, 400);
  assert.equal((await fetch(`${api}/api/folletos/traer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"url":"https://x.com"}' })).status >= 400, true);
});

test('sirve pdf.js para leer PDF en el navegador', async () => {
  const r = await fetch(`${api}/vendor/pdfjs/pdf.min.mjs`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /javascript/);
});
