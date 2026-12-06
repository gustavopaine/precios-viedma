// Directorio de comercios de las 4 ciudades, importado de OpenStreetMap
// (datos abiertos, licencia ODbL: se puede guardar y mostrar citando la
// fuente). Trae todos los negocios cargados en el mapa: ropa, calzado,
// ferreterías, corralones, metalúrgicas, mueblerías, librerías, almacenes…
// con dirección, teléfono, web e Instagram cuando los tienen.
//
// Google Maps no se usa: sus condiciones no permiten copiar su listado de
// negocios a otra base de datos. Lo que falte en OpenStreetMap lo pueden
// sumar los vecinos o el propio comercio desde la app (y cualquiera puede
// cargarlo en openstreetmap.org para que aparezca en la próxima importación).
//
// Uso: node server/directorio.js           importa/actualiza las 4 ciudades
//      node server/directorio.js --archivo respuesta.json --ciudad viedma
require('dotenv').config({ quiet: true });
const fs = require('fs');
const db = require('./db');
const config = require('./config');
const red = require('./red');
const { normalizarTexto } = require('./precio');

// Servidores públicos de OpenStreetMap (Overpass). Son gratuitos y a veces
// están saturados (responden 502/503/504 o tardan): se reintenta y se prueba
// con el siguiente. Se puede fijar uno propio con OVERPASS_URL.
const SERVIDORES = process.env.OVERPASS_URL
  ? [process.env.OVERPASS_URL]
  : ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const INTENTOS_POR_SERVIDOR = 2;
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// Etiqueta de OpenStreetMap -> rubro de la app.
const RUBRO_POR_SHOP = {
  'Ropa y calzado': ['clothes', 'shoes', 'boutique', 'fashion', 'fashion_accessories', 'bag', 'sports', 'tailor', 'fabric', 'baby_goods', 'leather', 'jewelry', 'watches'],
  'Ferretería y construcción': ['hardware', 'doityourself', 'trade', 'paint', 'building_materials', 'tiles', 'bathroom_furnishing', 'glaziery', 'flooring', 'electrical', 'plumbing', 'tool_hire', 'windows', 'doors', 'security', 'agrarian', 'garden_centre', 'locksmith', 'gas', 'fuel'],
  'Muebles y colchones': ['furniture', 'bed', 'kitchen', 'interior_decoration', 'curtain', 'carpet', 'lighting'],
  'Hogar y bazar': ['houseware', 'variety_store', 'gift', 'household_linen', 'craft', 'party', 'toys', 'pet', 'florist', 'second_hand', 'general', 'department_store'],
  Librería: ['stationery', 'books', 'copyshop', 'office_supplies', 'art'],
  Almacén: ['supermarket', 'convenience', 'greengrocer', 'butcher', 'bakery', 'deli', 'alcohol', 'beverages', 'dairy', 'frozen_food', 'kiosk', 'pastry', 'confectionery', 'seafood', 'cheese', 'wholesale', 'food', 'spices', 'tea', 'coffee', 'health_food', 'farm', 'nuts'],
  'Higiene y Perfumería': ['chemist', 'cosmetics', 'perfumery', 'beauty', 'hairdresser_supply'],
  'Electrodomésticos y tecnología': ['electronics', 'appliance', 'mobile_phone', 'computer', 'hifi', 'video_games', 'radiotechnics', 'telecommunication'],
  Farmacia: ['medical_supply', 'optician', 'hearing_aids'],
};
const RUBRO_SHOP = new Map(Object.entries(RUBRO_POR_SHOP).flatMap(([rubro, tags]) => tags.map((t) => [t, rubro])));
const RUBRO_CRAFT = { metal_construction: 'Ferretería y construcción', carpenter: 'Muebles y colchones', window_construction: 'Ferretería y construcción', glaziery: 'Ferretería y construcción', joiner: 'Muebles y colchones', upholsterer: 'Muebles y colchones', welder: 'Ferretería y construcción', blacksmith: 'Ferretería y construcción', builder: 'Ferretería y construcción', stonemason: 'Ferretería y construcción', tailor: 'Ropa y calzado', shoemaker: 'Ropa y calzado', dressmaker: 'Ropa y calzado' };

function rubroDeEtiquetas(t) {
  if (t.amenity === 'pharmacy' || t.healthcare === 'pharmacy') return 'Farmacia';
  if (t.shop === 'trade' && /building|construc/i.test(t.trade || '')) return 'Ferretería y construcción';
  if (t.shop && RUBRO_SHOP.has(t.shop)) return RUBRO_SHOP.get(t.shop);
  if (t.craft && RUBRO_CRAFT[t.craft]) return RUBRO_CRAFT[t.craft];
  if (t.shop) return 'Otros';
  return null;
}

function consulta(ciudad) {
  const [s, o, n, e] = ciudad.bbox;
  const bbox = `(${s},${o},${n},${e})`;
  const filtros = ['nwr["shop"]', 'nwr["amenity"="pharmacy"]', 'nwr["craft"~"^(metal_construction|carpenter|window_construction|glaziery|joiner|upholsterer|welder|blacksmith|builder|stonemason|tailor|shoemaker|dressmaker)$"]'];
  return `[out:json][timeout:90];
(${filtros.map((f) => `${f}["name"]${bbox};`).join('')});
out center tags;`;
}

function instagram(t) {
  const v = t['contact:instagram'] || t.instagram;
  if (!v) return null;
  const usuario = String(v).replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
  return /^[A-Za-z0-9._]{1,30}$/.test(usuario) ? usuario : null;
}

function web(t) {
  const v = t.website || t['contact:website'] || t.url;
  if (!v) return null;
  try {
    return red.normalizarUrl(v).href;
  } catch {
    return null;
  }
}

function direccion(t) {
  const calle = t['addr:street'];
  if (!calle) return null;
  return `${calle}${t['addr:housenumber'] ? ` ${t['addr:housenumber']}` : ''}`.slice(0, 120);
}

function distancia2(a, b) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
}

// Viedma y Patagones están enfrentadas sobre el río y sus cajas se pisan: se
// decide por addr:city si está, y si no por el centro más cercano.
function ciudadDe(el, ciudadConsulta) {
  const t = el.tags || {};
  const texto = normalizarTexto(`${t['addr:city'] || ''} ${t['is_in'] || ''}`);
  for (const c of config.ciudades) if (texto && texto.includes(normalizarTexto(c.localidadSepa))) return c.id;
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (lat == null) return ciudadConsulta.id;
  const zona = config.ciudades.filter((c) => c.zona === ciudadConsulta.zona);
  return zona.sort((a, b) => distancia2([lat, lon], a.centro) - distancia2([lat, lon], b.centro))[0].id;
}

function elementosAComercios(elementos, ciudadConsulta) {
  const out = [];
  for (const el of elementos || []) {
    const t = el.tags || {};
    const nombre = String(t.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (nombre.length < 2) continue;
    const rubro = rubroDeEtiquetas(t);
    if (!rubro) continue;
    out.push({
      osm_id: `${el.type[0]}${el.id}`,
      nombre,
      ciudad: ciudadDe(el, ciudadConsulta),
      direccion: direccion(t),
      rubro,
      telefono: String(t.phone || t['contact:phone'] || t['contact:mobile'] || '').slice(0, 60) || null,
      web: web(t),
      instagram: instagram(t),
      lat: el.lat ?? el.center?.lat ?? null,
      lon: el.lon ?? el.center?.lon ?? null,
    });
  }
  return out;
}

function guardar(comercios) {
  const { claveComercio } = require('./reportes');
  const porOsm = db.prepare('SELECT id FROM comercios WHERE osm_id = ?');
  const porClave = db.prepare('SELECT id, osm_id FROM comercios WHERE clave = ?');
  const actualizar = db.prepare(
    `UPDATE comercios SET osm_id = ?, rubro = COALESCE(rubro, ?), direccion = COALESCE(direccion, ?), telefono = COALESCE(?, telefono),
       web = COALESCE(?, web), instagram = COALESCE(?, instagram), lat = ?, lon = ? WHERE id = ?`
  );
  const insertar = db.prepare(
    `INSERT INTO comercios (nombre, nombre_norm, ciudad, direccion, rubro, clave, sepa, creado_en, origen, osm_id, telefono, web, instagram, lat, lon)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'osm', ?, ?, ?, ?, ?, ?)`
  );
  let nuevos = 0;
  let actualizados = 0;
  const ahora = new Date().toISOString();
  db.transaction(() => {
    for (const c of comercios) {
      const clave = claveComercio(c.nombre, c.ciudad, c.direccion);
      const existente = porOsm.get(c.osm_id) || porClave.get(clave);
      if (existente) {
        if (existente.osm_id && existente.osm_id !== c.osm_id) continue;
        actualizar.run(c.osm_id, c.rubro, c.direccion, c.telefono, c.web, c.instagram, c.lat, c.lon, existente.id);
        actualizados++;
      } else {
        insertar.run(c.nombre, normalizarTexto(c.nombre), c.ciudad, c.direccion, c.rubro, clave, ahora, c.osm_id, c.telefono, c.web, c.instagram, c.lat, c.lon);
        nuevos++;
      }
    }
  })();
  return { nuevos, actualizados };
}

async function importarCiudad(ciudad, informar = () => {}) {
  const cuerpo = new URLSearchParams({ data: consulta(ciudad) }).toString();
  let ultimoError;
  for (const servidor of SERVIDORES) {
    const host = new URL(servidor).hostname;
    for (let intento = 1; intento <= INTENTOS_POR_SERVIDOR; intento++) {
      try {
        const r = await red.traer(servidor, {
          metodo: 'POST',
          cuerpo,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          aceptar: 'application/json',
          timeoutMs: 120_000, // la consulta puede tardar hasta 90 s en el servidor
        });
        if (r.status === 200) {
          const datos = JSON.parse(r.texto);
          if (datos.remark && /error|timed out|runtime/i.test(datos.remark)) throw new Error(datos.remark.slice(0, 120));
          return elementosAComercios(datos.elements, ciudad);
        }
        throw new Error(`${host} respondió ${r.status}${r.status === 429 || r.status >= 502 ? ' (servidor ocupado)' : ''}`);
      } catch (e) {
        ultimoError = e;
        informar(`  ${ciudad.nombre}: ${e.message}. ${intento < INTENTOS_POR_SERVIDOR ? 'Reintentando…' : 'Probando otro servidor…'}`);
        await esperar(intento * 8000);
      }
    }
  }
  throw new Error(`ningún servidor de OpenStreetMap respondió (${ultimoError?.message})`);
}

async function importarTodo(informar = console.log) {
  let total = { nuevos: 0, actualizados: 0 };
  const soloCiudad = process.argv.includes('--ciudad') ? config.ciudadPorId[process.argv[process.argv.indexOf('--ciudad') + 1]] : null;
  for (const ciudad of soloCiudad ? [soloCiudad] : config.ciudades) {
    informar(`${ciudad.nombre}: consultando OpenStreetMap…`);
    try {
      const comercios = await importarCiudad(ciudad, informar);
      const r = guardar(comercios);
      informar(`${ciudad.nombre}: ${comercios.length} comercios en el mapa (${r.nuevos} nuevos, ${r.actualizados} actualizados)`);
      total = { nuevos: total.nuevos + r.nuevos, actualizados: total.actualizados + r.actualizados };
    } catch (e) {
      informar(`${ciudad.nombre}: no se pudo importar (${e.message}). Probá de nuevo más tarde con: npm run directorio`);
    }
  }
  return total;
}

module.exports = { rubroDeEtiquetas, elementosAComercios, guardar, consulta, importarTodo, ciudadDe };

if (require.main === module) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--archivo');
  (async () => {
    if (i >= 0) {
      const ciudad = config.ciudadPorId[args[args.indexOf('--ciudad') + 1]] || config.ciudades[0];
      const comercios = elementosAComercios(JSON.parse(fs.readFileSync(args[i + 1], 'utf8')).elements, ciudad);
      console.log(guardar(comercios));
    } else {
      await importarTodo();
      console.log('Revisando cuáles tienen tienda online…');
      await require('./tiendas').descubrir();
    }
  })().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
