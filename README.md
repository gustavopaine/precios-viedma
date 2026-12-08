# Precios Viedma

Comparador de precios de supermercados de **Viedma, Carmen de Patagones, San
Antonio Oeste y Las Grutas** (13 sucursales de Changomás, Cooperativa Obrera, La
Anónima, Unicoop y Simplicity) con datos oficiales del **SEPA** (Sistema
Electrónico de Publicidad de Precios Argentinos), que publica el Gobierno
Nacional todos los días.

## Qué hace

- **Elegís tu zona** (Viedma y Patagones, o San Antonio Oeste y Las Grutas) y
  todo se filtra por ahí.
- **Precios de vecinos** para todo lo que no está en el SEPA (ropa,
  ferretería, almacenes de barrio): cualquiera reporta un precio con foto, una
  IA lee la foto y los demás confirman o desmienten.
- **Búsqueda** por nombre (varias palabras, sin importar tildes) o por código de
  barras, con **escáner con la cámara** en los celulares que lo soportan.
- El precio más barato se marca con una etiqueta de góndola. Se muestran las promos con su
  condición ("Llevando 2, el 2do al 50%"), el **precio por kg/litro** y cuánto
  más caro es cada súper.
- **Ficha de producto** con un gráfico de la evolución del precio por cadena y un link para compartir.
- **Pedido de canasta básica** automático: lo más barato por kilo o litro de
  hoy en tu zona, contando ofertas, con la mejor combinación de 2 súper.
- **Tiendas online con el precio puesto en tu ciudad** (v3): Frávega,
  Carrefour, Easy, Naldo y Vea con envío o retiro calculado al código postal
  de cada ciudad, cuotas sin interés, comparación con el precio local y
  detector de descuentos inflados.
- **Comercios de la zona**: directorio de comercios de las 4 ciudades
  (OpenStreetMap + vecinos) y precios leídos todos los días de las tiendas
  online de los comercios (Tiendanube, Shopify, WooCommerce), más los
  Precios Testigos del Gobierno de Río Negro.
  Comandos: `npm run directorio`, `npm run tiendas`,
  `npm run tiendas -- --probar https://tienda.com.ar`,
  `npm run testigos -- archivo.pdf`.
- **Folletos y revistas completos**: PDF, varias fotos o el enlace del
  folleto; la IA lee todas las páginas y se publica todo de una vez.
- **Mi negocio** (para comerciantes): subís tu lista de precios en Excel o
  CSV y ves cuánto cobra la competencia de la zona por cada producto, con
  precios sugeridos y tu Excel actualizado para descargar.
- **Changuito con cantidades**: total en cada sucursal, la opción "todo en un
  solo lugar" como ticket, y la **hoja de ruta** si conviene repartir la compra.
  Se puede compartir por link o copiar como texto.
- **Avisos de precio** por mail o Telegram, cuando algo baja o llega al
  **precio objetivo** que elegiste. Los mails traen un link para darse de baja.
- **Ofertas del día**, filtrables por cadena.
- **Índice público de la canasta básica** (`/canasta`): comparación justa entre
  cadenas (solo productos que informaron todas), evolución y descarga en CSV.
- PWA instalable, funciona con mala señal, modo oscuro y accesible.
- Página de **métricas** anónimas (`/metricas`), protegible con clave.

## Cómo correrlo

Requiere Node 20 o más nuevo.

```bash
npm install
npm run sync      # baja el dataset del día de SEPA y filtra Viedma
npm start         # http://localhost:3000
```

### Probar sin bajar nada (datos de ejemplo)

```bash
npm run demo        # crea demo.db con 21 días de datos inventados
npm run start:demo  # levanta la app usando demo.db
```

`demo.db` es independiente de `precios.db` (los datos reales).

### Otros comandos

| Comando | Qué hace |
|---|---|
| `npm test` | 146 tests (lógica, sync contra un zip con la estructura real de SEPA, API completa) |
| `npm run sync -- --archivo sepa.zip` | Procesa un zip de SEPA ya descargado |
| `npm run check-alertas` | Manda los avisos de baja (sin SMTP/Telegram: modo prueba, solo loguea) |
| `npm run backfill-rubro` | Recalcula el rubro de todas las filas |
| `node scripts/descubrir-sucursales.js` | Lista las sucursales que informan al SEPA en las 4 ciudades (para actualizar `server/config.js`) |

## Configuración

Copiá `.env.example` a `.env`. Todo es opcional; las variables más útiles:

- `SMTP_*`: envío de mails de alerta.
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`: avisos por Telegram.
- `PUBLIC_URL`: la URL pública, para los links de los mails.
- `METRICAS_TOKEN`: clave para ver `/metricas`.
- `GROQ_API_KEY` (gratis) o `ANTHROPIC_API_KEY`: activan el lector de precios en fotos (opcional).
- `SYNC_WEBHOOK_URL`: aviso a Discord/Slack cuando el sync falla o una sucursal no aparece.
- `ALERTA_MIN_BAJA_PCT`, `MAX_ANTIGUEDAD_DIAS`, `RETENCION_DIAS`, `SYNC_HORA_UTC`, `RATE_LIMIT_POR_MINUTO`.

## Despliegue (Fly.io)

`fly.toml` y `Dockerfile` ya están listos: volumen persistente en `/data`, health
check en `/healthz` y scheduler interno (`ENABLE_SCHEDULER=true`) que corre el
sync y las alertas una vez por día. Los secretos se cargan con `fly secrets set`.

## Estructura

```
server/
  app.js          rutas de la API y middlewares (seguridad, rate limit, caché)
  index.js        arranque, scheduler y apagado prolijo
  consultas.js    qué precios están vigentes, búsqueda, ofertas, histórico
  sync.js         descarga y procesamiento en streaming de SEPA
  changuito.js    canasta.js  alertas.js  precio.js  rubro.js  metricas.js
public/
  index.html  js/app.js  js/util.js  css/app.css   app principal
  canasta.html  js/canasta.js                       índice público
  metricas.html js/metricas.js                      métricas
test/             tests de API + generador de zips con formato SEPA
```

Detalles del formato real de SEPA y el historial del proyecto: [`ROADMAP.md`](./ROADMAP.md).
Qué cambió en la versión 2: [`CHANGELOG.md`](./CHANGELOG.md).
