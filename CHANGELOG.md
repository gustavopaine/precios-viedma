# Changelog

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
