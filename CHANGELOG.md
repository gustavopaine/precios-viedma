# Changelog

## 3.0.0

### Tiendas online nacionales, con el precio puesto en tu ciudad

- Cada búsqueda consulta también **tiendas online nacionales** (Frávega,
  Carrefour, Easy, Naldo y Vea) y las muestra debajo de los precios de la
  zona, en la sección «En tiendas online, puesto en Viedma».
- **Precio puesto en tu ciudad**: se calcula el envío al código postal de
  Viedma (8500), Patagones (8504), San Antonio Oeste (8520) o Las Grutas
  (8521), y también el **retiro en sucursal** cuando la tienda tiene local
  cerca. Si una tienda no envía a la ciudad, se avisa y va al final.
- **Mismo producto, todas las tiendas juntas**: se agrupa por código de
  barras (o nombre) y se ordena por lo que cuesta realmente puesto en casa.
- **Local contra online**: si el producto también está en un súper de la
  zona, se muestra cuál conviene y por cuánto.
- **Cuotas sin interés** reales (se descartan las que tienen recargo).
- **Detector de descuentos inflados**: se guarda un historial diario de cada
  precio online; si el «antes $X» nunca existió en las últimas semanas, se
  avisa. También marca el precio más bajo de los últimos 60 días.
- **Filtros**: tienda, cuotas sin interés, con descuento, rango de precio,
  palabras a excluir (también escribiendo «-funda» en la búsqueda) y orden
  por precio puesto, relevancia o descuento.
- Respeta robots.txt de cada tienda; Megatone, Cetrogar y Mercado Libre no
  permiten lectura automática y no se consultan. Caché de 6 h (búsquedas) y
  24 h (envíos). Variables: ONLINE_TIENDAS para elegir tiendas.

## 2.7.0

### Folletos y revistas de ofertas completos

- Al reportar un precio, nueva opción **«¿Es un folleto o una revista de
  varias páginas?»**: se sube el **PDF** o **varias fotos juntas**, o se pega
  el **enlace** donde está publicado (un PDF, una imagen o la página de
  ofertas del comercio: la app encuentra los PDF e imágenes que tiene).
- Cada página se convierte en foto en el propio celular (pdf.js) y la lee la
  IA; todos los productos quedan en una sola lista, con el número de página,
  para destildar los mal leídos y publicar de una vez con su vencimiento.
- Hasta 24 páginas por folleto. Topes diarios por dispositivo: 60 fotos y
  40 lecturas con IA (configurables con FOTOS_MAX_POR_DIA y
  EXTRACTOR_MAX_POR_DIA).
- Las descargas pasan por las mismas protecciones que el lector de tiendas
  (solo sitios públicos, robots.txt, 30 MB máximo). Facebook e Instagram no
  permiten descargar: se usan capturas de pantalla.

## 2.6.2

- Directorio: Facebook y TikTok de cada comercio (además de web e Instagram).
- `npm run redes -- exportar` arma un CSV con los comercios para buscarles
  web y redes; `npm run redes -- importar archivo.csv` lo vuelve a cargar
  sin pisar lo que ya había.

## 2.6.1

- Directorio: la importación de OpenStreetMap espera hasta 2 minutos por
  ciudad, reintenta y prueba otros servidores públicos si uno está saturado.
- Sin los mensajes «injected env… tip» de dotenv en la consola.

## 2.6.0

### Comercios de toda la zona, de todos los rubros

- La pestaña **Vecinos** pasa a llamarse **Comercios** y suma un
  **directorio de comercios** de Viedma, Patagones, San Antonio Oeste y Las
  Grutas: ropa, calzado, ferreterías, corralones, metalúrgicas, mueblerías,
  librerías, almacenes… con dirección, teléfono, web, Instagram y «Cómo
  llegar». Se importa de **OpenStreetMap** (datos abiertos) una vez por
  semana; los vecinos o el propio comercio pueden sumar la web o el Instagram.
- **Lector de tiendas online**: si un comercio tiene tienda en Tiendanube,
  Shopify, WooCommerce o una web con datos de producto, la app lee sus
  precios **todos los días** y los muestra como «Web del comercio» (en
  Comercios, en la búsqueda y en Mi negocio). Respeta robots.txt, se
  identifica y espera entre pedidos; nunca accede a la red local
  (protección anti-SSRF en cada redirección).
- **Precios Testigos de Río Negro**: importador de los PDF del Gobierno
  provincial (construcción, librería, limpieza, alimentos, tecnología).
  `node server/testigos.js archivo.pdf` o dejarlos en `datos/testigos/`.
  Se muestran como referencia («lo que pagó el Estado») y en Mi negocio van
  en una columna aparte, sin mezclarse con el promedio de la zona.
- Rubros nuevos: **Muebles y colchones** y **Librería**.
- Filtros de origen del precio: webs de comercios, vecinos, precio testigo.
- Google Maps no se usa como fuente: sus condiciones no permiten copiar su
  listado de negocios.

## 2.5.0

### Mi negocio (para comerciantes)

- Nueva página **/negocio**: el comerciante sube su lista de precios en
  **Excel (.xlsx) o CSV** tal como la exporta su sistema (incluso los CSV
  de Excel de Windows con «;» y tildes). La app reconoce sola las columnas
  (descripción, precio de venta, costo, código, código de barras, rubro).
- Para cada producto busca el mismo artículo en el mercado de la zona: por
  **código de barras** (exacto) o por **nombre + tamaño** (no confunde 900 ml
  con 1,5 l). Fuentes: precios de lista del SEPA y precios de vecinos y
  folletos de los últimos 60 días.
- Muestra mínimo, promedio y máximo de la zona, dónde está más barato y si
  cada precio está **más caro, más barato o en línea** con la competencia.
- **Precios sugeridos** con estrategia (igualar el promedio, un % debajo
  del promedio, igualar al más barato o margen sobre costo), redondeo
  ($10/$50/$100) y límite (solo subir / solo bajar). Nunca sugiere vender
  por debajo del costo.
- **Descarga de su mismo Excel** con columnas nuevas: precio sugerido,
  cambio %, comparación con el mercado y contra qué producto se comparó.
- Las listas son privadas por dispositivo (hasta 10, de 5.000 productos).

### Seguridad
- Dependencias actualizadas: se corrigen las vulnerabilidades crítica y
  altas que marcaba `npm audit` (express, body-parser, proxy-addr,
  nodemailer, qs) y la de csv-parse.

## 2.4.0

- **Folletos de ofertas**: al subir la foto de un folleto (de Facebook,
  Instagram, WhatsApp o el de papel), la IA lee todos los productos y se
  publican **todos juntos** con un botón. Se puede destildar lo mal leído.
  Cada precio queda marcado "del folleto de ofertas" con su fecha de
  vigencia (la lee del folleto si la trae; si no, 7 días) y **desaparece
  solo al vencer**.
- **Hipertehuelche y Diarco** quedan precargados en la lista de comercios:
  no informan al SEPA, así que sus precios llegan por folletos y reportes.
- Tope diario de reportes por dispositivo: 150 productos (un folleto puede
  traer muchos).

## 2.3.1

- Los botones de cadena en Buscar ahora **muestran solo esa cadena** (con
  "Todos los súper" para volver). Antes la ocultaban, y el navegador lo
  recordaba: por eso Changomás o Simplicity "desaparecían".
- La búsqueda filtrada por cadena la resuelve el servidor (resultados completos).
- Las ofertas de una cadena se piden al servidor: antes salían de las 150
  mejores de la zona y una cadena con descuentos chicos quedaba vacía.
- Las cadenas sin precios vigentes (Diarco, que no informa al SEPA) ya no se
  ofrecen como filtro.

## 2.3.0

- **Pedido de canasta básica**: botón "Armar pedido" en el Changuito. Para
  18 productos básicos (aceite, arroz, fideos, azúcar, yerba, leche, harina,
  pan, huevos, polenta, puré, sal, papel higiénico, jabón en polvo,
  detergente, lavandina, jabón de tocador, pasta dental) elige la marca y el
  tamaño **más baratos por kilo, litro o unidad** en tu zona, contando
  ofertas. Se puede destildar lo que no hace falta y cargarlo al changuito.
- **Promos condicionadas**: "Llevando 2, el 2do al 50%", "2x1", "3x2"… solo
  se aplican si llevás esa cantidad, tanto en el pedido como en el changuito.
- **Comprando en 2 lugares**: el changuito busca la mejor combinación de dos
  súper. El reparto en muchos lugares queda como dato secundario.
- Ofertas: si no hay conexión con el servidor, lo dice en vez de "no hay ofertas".
- El encabezado entra en una línea en pantallas de notebook.

## 2.2.0

### Precios de vecinos

- Nueva pestaña **Vecinos**: precios de ropa, ferretería, almacenes de
  barrio y todo lo que no informa al SEPA, cargados por gente de la zona.
- **Reportar un precio** con foto de la etiqueta, el ticket o una captura de
  una publicación en redes o en una web. Una **IA con visión** (Claude) lee la
  foto y precarga producto, marca, presentación y precio. De un ticket saca
  todos los productos, y se pueden cargar uno tras otro sin volver a subir la
  foto. El vecino siempre revisa antes de publicar.
- Los vecinos pueden sumar **comercios nuevos**, sin duplicados aunque los
  escriban distinto. Las 13 sucursales del SEPA ya están cargadas.
- **Moderación al instante:** cada reporte se marca "reportado por un
  vecino". Si 3 o más vecinos dicen que ya no está a ese precio (y son más que
  los que lo confirman), se oculta solo. A los 60 días deja de mostrarse.
- La **búsqueda** muestra también lo que reportaron los vecinos, y si no hay
  nada invita a reportarlo.
- **Privacidad:** las fotos se achican en el celular y se guardan sin
  metadatos (sin la ubicación GPS). Se pide tapar DNI y tarjetas.
- **IA gratis para empezar:** el lector usa **Groq** (plan gratis, sin
  tarjeta) con `GROQ_API_KEY`. Más adelante se puede pasar a Claude
  (`ANTHROPIC_API_KEY`, centavos por foto) sin tocar código. Tope de 20
  fotos por dispositivo por día. Sin ninguna clave, todo funciona igual con
  carga manual.

## 2.1.0

### Cuatro ciudades

- Se suman **Carmen de Patagones, San Antonio Oeste y Las Grutas**: 13
  sucursales en total (antes 5), con dos cadenas nuevas, **Unicoop**
  (Patagones) y **Simplicity** (Viedma). La lista sale del dump real de SEPA.
- **Selector de zona**: al entrar, cada uno elige "Viedma y Patagones",
  "San Antonio Oeste y Las Grutas", una sola ciudad o todas. La búsqueda,
  las ofertas, el changuito, los avisos y la canasta se filtran por zona.
- Las **alertas** comparan solo precios de la zona de cada persona.
- El matching del sync ahora exige la ciudad y la calle. "San Antonio Oeste"
  no se confunde con "San Antonio de Padua" ni con "San Antonio de Areco".
- Nuevo `scripts/descubrir-sucursales.js`: lista todas las sucursales que
  informan al SEPA en las localidades que le pidas.
- API: parámetro `?ciudades=` (zona, ids de ciudad o `todas`) y
  `PUT /api/dispositivo/ciudades`.

## 2.0.0

### Errores corregidos

- **XSS**: nombres de productos, sucursales y términos buscados se insertaban
  como HTML sin escapar. La página de métricas mostraba lo que tipeaba
  cualquier visitante (XSS almacenado). Ahora todo se escapa, y hay
  Content-Security-Policy (helmet).
- **Cadenas que desaparecían**: todas las consultas usaban la última fecha
  global; si una cadena no reportaba ese día, desaparecía de la app. Ahora
  cada sucursal usa su último dato (hasta `MAX_ANTIGUEDAD_DIAS`), con aviso
  de "dato del dd/mm".
- **Precios de otras ciudades**: el sync aceptaba cualquier sucursal de Río
  Negro con el mismo nombre de calle (p. ej. una "Rivadavia" en Bariloche
  pisaba la de Viedma). Ahora exige que la localidad sea Viedma.
- **Memoria del sync**: cargaba el zip entero de SEPA y el CSV nacional de
  cada cadena en memoria (se quedaba sin memoria, ver ROADMAP Fase 7). Ahora
  procesa todo en streaming.
- **"database is locked"** durante el sync: SQLite pasa a modo WAL con busy_timeout.
- **Alertas**: si fallaba el envío a una persona, se cortaba la corrida
  entera y al día siguiente se reenviaba todo a todos. Ahora cada envío
  está aislado.
- **Scheduler**: podía lanzar dos syncs a la vez si uno tardaba más de una hora.
  Que Diarco no publique ya no cuenta como sync fallido.
- **Búsqueda**: "aceite cocinero" no encontraba "ACEITE GIRASOL COCINERO";
  "%" y "_" funcionaban como comodines; una búsqueda genérica traía la tabla
  entera. Ahora busca por palabras sin tildes, con tope y paginación.
- Filas sin código de producto se duplicaban en cada re-sync.
- La presentación mostraba "900.00" sin unidad.
- Ofertas con descuentos imposibles (errores de carga en SEPA) se filtran.
- Las rutas desconocidas devolvían HTML de Express; los errores de JSON roto daban 500.
- El service worker servía el JS viejo después de un deploy.

### Funciones nuevas

- Interfaz rediseñada: pestañas (Buscar, Ofertas, Changuito, Avisos, Más),
  modo oscuro, filtros por cadena y rubro, ordenamiento, ficha de producto
  con gráfico y escáner de código de barras.
- Changuito con cantidades, hoja de ruta para repartir la compra y lista compartible por link.
- Precio objetivo en los avisos, umbral mínimo de baja, mail HTML con link de baja y `/stop` en Telegram.
- Precio por kg/litro y leyendas de promo (SEPA ya los mandaba; se descartaban).
- Canasta: comparación justa entre cadenas, variación, detalle por producto y descarga en CSV.
- Endpoints `/api/sucursales`, `/healthz`, `/api/canasta.csv`, `PATCH /api/seguidos/:id`, `/api/baja`.
- Rate limiting, compresión, caché HTTP, validación de entradas y apagado prolijo.
- `npm run demo` para probar con datos de ejemplo; CI en GitHub Actions (Node 20 y 22).
- Tests: de 49 a 87, incluyendo el sync contra un zip con la estructura real
  de SEPA y la API completa.
