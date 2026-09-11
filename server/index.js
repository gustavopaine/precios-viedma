const express = require('express');
const path = require('path');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(express.json());

// GET /api/buscar?q=fideos  -> agrupa por producto y muestra precio en cada cadena
app.get('/api/buscar', (req, res) => {
  const q = (req.query.q || '').trim();
  if (q.length < 2) return res.json([]);

  const rows = db
    .prepare(
      `SELECT * FROM precios
       WHERE producto_nombre LIKE ?
       AND fecha = (SELECT MAX(fecha) FROM precios)
       ORDER BY producto_nombre`
    )
    .all(`%${q}%`);

  // Agrupar por producto_id (EAN real en la mayoría de las cadenas - confirmado
  // contra datos reales: el mismo producto físico en dos cadenas distintas trae
  // el mismo producto_id). Agrupar por nombre fallaba porque cada cadena describe
  // el mismo producto distinto ("ACEITE GIRASOL COCINERO 900ML" vs "COCINERO
  // ACEITE GIRASOL X900CC"). Fallback a nombre solo si falta el id (drift de
  // columnas SEPA) para no perder esas filas de la búsqueda.
  const grupos = {};
  for (const r of rows) {
    const key = r.producto_id || r.producto_nombre;
    if (!grupos[key]) grupos[key] = { producto: r.producto_nombre, marca: r.producto_marca, presentacion: r.presentacion, rubro: r.rubro || 'Almacén', precios: [] };
    const mejorPrecio = [r.precio_lista, r.precio_promo1, r.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
    grupos[key].precios.push({
      cadena: r.cadena,
      direccion: r.direccion,
      precio_lista: r.precio_lista,
      mejor_precio: mejorPrecio,
      producto_id: r.producto_id,
    });
  }

  const resultado = Object.values(grupos).map((g) => {
    const masBarato = g.precios.reduce((min, p) => (p.mejor_precio < (min?.mejor_precio ?? Infinity) ? p : min), null);
    return { ...g, masBarato };
  });

  res.json(resultado);
});

// GET /api/producto/:id -> detalle completo de un producto (por EAN/producto_id)
// en las cadenas donde está disponible hoy.
app.get('/api/producto/:id', (req, res) => {
  const id = req.params.id.trim();
  const rows = db
    .prepare(
      `SELECT * FROM precios
       WHERE producto_id = ?
       AND fecha = (SELECT MAX(fecha) FROM precios)`
    )
    .all(id);

  if (!rows.length) return res.status(404).json({ error: 'Producto no encontrado' });

  const precios = rows.map((r) => {
    const mejorPrecio = [r.precio_lista, r.precio_promo1, r.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
    return {
      cadena: r.cadena,
      direccion: r.direccion,
      precio_lista: r.precio_lista,
      precio_promo1: r.precio_promo1,
      precio_promo2: r.precio_promo2,
      mejor_precio: mejorPrecio,
    };
  });

  res.json({
    producto_id: id,
    producto: rows[0].producto_nombre,
    marca: rows[0].producto_marca,
    presentacion: rows[0].presentacion,
    rubro: rows[0].rubro || 'Almacén',
    precios,
  });
});

// GET /api/ofertas?limit=50 -> productos con promo activa hoy, ordenados por
// % de descuento sobre precio de lista (de mayor a menor).
app.get('/api/ofertas', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);

  const rows = db
    .prepare(
      `SELECT * FROM precios
       WHERE fecha = (SELECT MAX(fecha) FROM precios)
       AND (precio_promo1 IS NOT NULL OR precio_promo2 IS NOT NULL)`
    )
    .all();

  const ofertas = rows
    .map((r) => {
      const promo = [r.precio_promo1, r.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
      const descuentoPct = r.precio_lista ? ((r.precio_lista - promo) / r.precio_lista) * 100 : 0;
      return {
        producto_id: r.producto_id,
        producto: r.producto_nombre,
        marca: r.producto_marca,
        presentacion: r.presentacion,
        cadena: r.cadena,
        direccion: r.direccion,
        precio_lista: r.precio_lista,
        precio_promo: promo,
        descuento_pct: Math.round(descuentoPct * 10) / 10,
      };
    })
    .filter((o) => o.descuento_pct > 0)
    .sort((a, b) => b.descuento_pct - a.descuento_pct)
    .slice(0, limit);

  res.json(ofertas);
});

// GET /api/historico?producto_id=X&direccion=Y -> evolución de precio de un producto
// puntual en una sucursal puntual (direccion identifica la sucursal exacta, no solo
// la cadena, porque Cooperativa Obrera y La Anónima tienen 2 sucursales cada una).
app.get('/api/historico', (req, res) => {
  const productoId = (req.query.producto_id || '').trim();
  const direccion = (req.query.direccion || '').trim();
  if (!productoId || !direccion) return res.json([]);

  const rows = db
    .prepare(
      `SELECT fecha, precio_lista, precio_promo1, precio_promo2 FROM precios
       WHERE producto_id = ? AND direccion = ?
       ORDER BY fecha ASC`
    )
    .all(productoId, direccion);

  res.json(rows);
});

// POST /api/changuito {producto_ids: [...]} -> "changuito ideal": total de esa
// lista de productos en cada sucursal (no por cadena - dentro de la misma
// cadena distintas sucursales pueden tener precios distintos, y el usuario
// compra todo en un solo local), ordenado del más barato al más caro.
app.post('/api/changuito', (req, res) => {
  const ids = Array.isArray(req.body.producto_ids) ? [...new Set(req.body.producto_ids.filter(Boolean))] : [];
  if (!ids.length) return res.json({ totales: [] });

  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT * FROM precios
       WHERE producto_id IN (${placeholders})
       AND fecha = (SELECT MAX(fecha) FROM precios)`
    )
    .all(...ids);

  const porSucursal = {};
  for (const r of rows) {
    const key = `${r.cadena}|${r.direccion}`;
    if (!porSucursal[key]) porSucursal[key] = { cadena: r.cadena, direccion: r.direccion, precios: {} };
    const mejor = [r.precio_lista, r.precio_promo1, r.precio_promo2].filter(Boolean).sort((a, b) => a - b)[0];
    const actual = porSucursal[key].precios[r.producto_id];
    if (actual === undefined || mejor < actual) porSucursal[key].precios[r.producto_id] = mejor;
  }

  const totales = Object.values(porSucursal)
    .map((s) => {
      const encontrados = Object.keys(s.precios);
      const total = encontrados.reduce((sum, id) => sum + s.precios[id], 0);
      return {
        cadena: s.cadena,
        direccion: s.direccion,
        total,
        disponibles: encontrados.length,
        de: ids.length,
        faltantes: ids.filter((id) => s.precios[id] === undefined),
      };
    })
    .sort((a, b) => b.disponibles - a.disponibles || a.total - b.total);

  res.json({ totales });
});

// GET /api/seguidos -> productos que el usuario quiere que le avisen si bajan.
app.get('/api/seguidos', (req, res) => {
  const rows = db.prepare('SELECT producto_id, producto_nombre FROM seguidos ORDER BY agregado_en DESC').all();
  res.json(rows);
});

// POST /api/seguidos {producto_id, producto_nombre}
app.post('/api/seguidos', (req, res) => {
  const { producto_id, producto_nombre } = req.body || {};
  if (!producto_id || !producto_nombre) return res.status(400).json({ error: 'Falta producto_id o producto_nombre' });

  db.prepare(
    `INSERT INTO seguidos (producto_id, producto_nombre, agregado_en)
     VALUES (?, ?, ?)
     ON CONFLICT(producto_id) DO NOTHING`
  ).run(producto_id, producto_nombre, new Date().toISOString());

  res.status(201).json({ ok: true });
});

// DELETE /api/seguidos/:id
app.delete('/api/seguidos/:id', (req, res) => {
  db.prepare('DELETE FROM seguidos WHERE producto_id = ?').run(req.params.id);
  res.json({ ok: true });
});

// GET /api/estado -> última fecha sincronizada, útil para mostrar "actualizado al..."
app.get('/api/estado', (req, res) => {
  const row = db.prepare('SELECT MAX(fecha) as fecha, COUNT(*) as total FROM precios').get();
  res.json(row);
});

app.listen(PORT, () => console.log(`Servidor corriendo en http://localhost:${PORT}`));
