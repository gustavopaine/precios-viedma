# Roadmap — Precios Viedma

Objetivo: comparador de precios de Changomás, Cooperativa Obrera (2 suc.),
La Anónima (2 suc.) y Diarco en Viedma, con datos oficiales de SEPA.

Estado actual (2026-09-10): `npm run sync` ya carga datos reales para 5 de
las 6 sucursales trackeadas (Changomás, Cooperativa Obrera x2, La Anónima x2
- >53.000 filas). Diarco (mayorista) sigue en 0: confirmado que no publica a
`datos.produccion.gob.ar` bajo ningún dataset (no es un bug de sync.js, ver
detalle en Fase 0). Corregido además un bug real: `getLatestResourceUrl()`
ordenaba los recursos CKAN por `created` (fecha de alta del recurso, fija
desde 2024/2025) en vez de `last_modified` (cuándo se subió el contenido
actual) - SEPA reutiliza 7 recursos fijos por nombre de día de semana que se
sobreescriben in-place, así que ordenar por `created` podía devolver un zip
de hasta 5 días de atraso.

Instrucción para Claude Code: ejecutar las fases en orden. No pasar a la
siguiente fase sin cumplir el criterio de "Listo cuando" de la anterior.
Cada fase termina con un commit.

---

## Fase 0 — Diagnóstico del sync

**Por qué está vacío:** `server/sync.js` fue escrito sin poder verificar en
vivo la estructura real de los CSV de SEPA (dominio no accesible desde el
sandbox donde se generó). Hay que validar esto en un entorno con acceso real.

Tareas:
1. Correr `npm run sync` con logs verbose y capturar el error o el output
   completo (¿falla el fetch a CKAN? ¿el zip? ¿el parseo? ¿da 0 matches?).
2. Si el fetch a CKAN falla: abrir manualmente
   `https://datos.produccion.gob.ar/api/3/action/package_show?id=sepa-precios`
   en el navegador y confirmar que la URL/estructura de la respuesta JSON
   sigue siendo la misma (`result.resources[].url`, `.format`, `.created`).
   Ajustar `getLatestResourceUrl()` si cambió.
3. Descargar un zip de ejemplo a mano, abrir el CSV y anotar:
   - separador real (`,` vs `;` vs `|`)
   - encoding (UTF-8 vs Latin-1)
   - nombres exactos de columnas (pegarlos en un comentario en `sync.js`)
4. Actualizar `COLUMN_MAP` en `server/sync.js` con los nombres reales.
5. Confirmar cómo aparecen escritas las 6 sucursales de Viedma en el CSV
   (bandera_descripcion y dirección) y ajustar `server/config.js` en
   consecuencia (mayúsculas, tildes, abreviaturas de "Av." vs "Avenida", etc).

**Listo cuando:** `npm run sync` corre sin error y el log final dice
"Guardadas/actualizadas N filas" con N > 0 para **cada una** de las 6
sucursales (agregar un log por sucursal si hace falta para verificarlo).

**Estado (2026-09-10):** 5/6 cumplido. Changomás, Cooperativa Obrera (2
suc.) y La Anónima (2 suc.) tienen precios > 0 con el dataset del día.
Diarco queda en 0 - investigado a fondo, no es un problema de `sync.js`:
- El dataset mayorista (`precios-claros-sepa-mayoristas`) trae solo 8
  comercios por día (NINI, Makro, Maxiconsumo, Mayorista Yaguar,
  Supermayorista Vital, La Agrícola Regional, Basualdo Mayoristas, y un
  comercio #68 con bandera vacía cuyo CUIT 30711393842 pertenece a
  TADICOR S.A. de Córdoba, con `sucursales.csv` vacío/corrupto). Diarco no
  está entre ellos ningún día verificado.
- `package_search?q=diarco` contra `datos.produccion.gob.ar` devuelve 0
  resultados: Diarco no publica a ese portal bajo ningún dataset, no es un
  tema de bandera/dirección mal escrita en `config.js`.
- Conclusión: para tener precios de Diarco hace falta otra fuente (ver
  bullet de Diarco en Fase 6, ahora confirmado en vez de hipotético).
  **Decisión del usuario (2026-09-10):** avanzar a Fase 2 sobre las 5
  sucursales con datos reales; Diarco queda documentado como pendiente,
  no bloquea el resto del roadmap.

---

## Fase 1 — Robustecer el sync

Tareas:
1. Manejar el caso de que el CSV venga separado por archivo por sucursal
   o por provincia (algunos dumps de SEPA vienen fragmentados). Si es así,
   iterar todos los CSV dentro del zip, no solo el primero.
2. Agregar manejo de errores por fila (no que un CSV mal formado tire abajo
   todo el sync).
3. Loguear un resumen final: cantidad de precios por cadena y por sucursal,
   para detectar fácilmente si alguna sucursal quedó en 0.
4. Guardar la fecha real del dataset (viene en el nombre del recurso CKAN,
   ej "Precios SEPA Minoristas viernes, 2026-05-01"), no `new Date()` local,
   para que "actualizado al..." sea preciso.
5. Para Diarco (mayorista): confirmar si el precio viene con o sin IVA, y
   si conviene mostrar precio unitario (dividiendo por cantidad de bulto)
   para que sea comparable con los minoristas. Documentarlo en el README.

**Listo cuando:** el sync es idempotente (correrlo dos veces seguidas no
duplica filas, gracias al `ON CONFLICT`), y loguea un resumen claro por
sucursal.

---

## Fase 2 — API y matching de productos

El matching actual agrupa por `producto_nombre` exacto, lo cual va a fallar
mucho porque cada cadena describe el mismo producto distinto
("ACEITE GIRASOL COCINERO 900ML" vs "COCINERO ACEITE GIRASOL X900CC").

Tareas:
1. Normalizar nombres antes de comparar: minúsculas, sacar tildes, sacar
   unidades de medida a un campo separado si es posible.
2. Evaluar agrupar por **EAN/código de barra** en vez de por nombre, si el
   dataset lo trae — es mucho más confiable que el nombre.
3. Si no hay EAN limpio, implementar un matching aproximado (ej. comparar
   por (marca + primeras N palabras del nombre + presentación similar) o
   usar una librería de similitud de strings (`string-similarity` o
   `fuse.js`) para agrupar variantes del mismo producto entre cadenas.
4. Agregar endpoint `GET /api/producto/:id` con el detalle completo de un
   producto en las 4 cadenas (para una vista de detalle).
5. Agregar endpoint `GET /api/ofertas` que devuelva productos con
   `precio_promo1`/`precio_promo2` cargado, ordenados por % de descuento
   sobre precio de lista (esto es lo que pidió originalmente el usuario:
   destacar promociones).

**Listo cuando:** buscar "aceite" devuelve productos agrupados
correctamente entre cadenas, sin duplicar el mismo producto real como si
fueran distintos.

**Estado (2026-09-10): cumplido.** Al revisar el código, tareas 2, 4 y 5 ya
estaban implementadas en `server/index.js` (`/api/buscar` agrupando por
`producto_id`, `/api/producto/:id`, `/api/ofertas`). Verificado contra
datos reales corriendo el server:
- `producto_id` es un EAN-13 real (confirmado contra la DB: prefijos 779x
  típicos de Argentina) y coincide entre cadenas para el mismo producto
  físico - 6.292 de 34.435 productos del día aparecen en 2+ cadenas con
  igual nombre.
- `GET /api/buscar?q=aceite` devuelve 144 grupos, 0 con la misma cadena
  duplicada dentro de un grupo. 4 nombres se repiten en más de un grupo,
  pero son presentaciones distintas del mismo producto (900ml/1500ml/3000ml)
  que SEPA trunca al mismo nombre - no es un error de matching, es un
  límite de longitud del campo `producto_nombre` en el dataset.
- `GET /api/producto/:id` y `GET /api/ofertas?limit=5` probados en vivo,
  devuelven datos correctos (ver ejemplo Gatorade con 56.6% de descuento).
- Tareas 1 (normalizar nombres) y 3 (matching aproximado/fuzzy) no hicieron
  falta: el sync de hoy no tuvo ninguna fila sin `producto_id` (0
  "sinProductoId" en el log), así que no hay huecos que tapar con
  normalización de texto. Si en el futuro alguna cadena empieza a reportar
  sin EAN limpio, retomar estas dos tareas como fallback.

---

## Fase 3 — Frontend

Tareas:
1. Mostrar mensaje de error claro si `/api/estado` devuelve 0 registros
   (hoy dice "Todavía no hay datos" — mantener pero agregar link/instrucción
   visible para correr el sync).
2. Agregar sección "Ofertas destacadas" en la home usando `/api/ofertas`.
3. Agregar filtro por cadena (checkbox para incluir/excluir alguna de las 4).
4. Mejorar accesibilidad: labels, contraste, tamaño de touch targets para
   mobile (el público objetivo son vecinos usando el celular).
5. Mostrar la fecha de actualización de forma más visible arriba de cada
   resultado, no solo en el header.

**Listo cuando:** funciona bien en un viewport mobile de ~375px de ancho y
muestra ofertas además de la búsqueda simple.

**Estado (2026-09-10): cumplido.** Igual que la Fase 2, ya estaba
implementado en `public/` (probablemente de una sesión anterior no
reflejada en este archivo) - los 5 puntos de la tarea existen: alerta
`#alerta-sin-datos`, sección `#ofertas-destacadas`, checkboxes
`.filtro-cadena` por cadena, `aria-label`/`role`/`min-height:44px` en
controles y botones, y `#fecha-sticky` visible arriba de los resultados en
la barra sticky. Verificado en vivo con Playwright a 375px de ancho
(`browser-automation`):
- 0 errores de consola.
- `/api/estado` → alerta oculta, texto "Precios actualizados al
  2026-09-10 · 154242 precios cargados".
- Ofertas destacadas: 8 tarjetas renderizadas.
- Búsqueda "aceite": 144 tarjetas de producto.
- Filtro por cadena: al destildar Changomás, 0 filas de Changomás quedan
  visibles (funciona).
- Screenshot a 375px sin scroll horizontal, texto legible, tarjetas de
  oferta con scroll horizontal propio contenido.

El frontend además ya tiene el "changuito ideal" (Fase 9), seguimiento de
productos e histórico con sparkline (Fase 10 parcial) y búsqueda por EAN -
adelantado respecto al roadmap. Falta todavía: Fase 7 (filtro por rubro más
allá de almacén) y Fase 8 (cuentas personales) no están en el frontend.

---

## Fase 4 — Automatización del sync diario

Tareas:
1. Agregar un `GitHub Action` (`.github/workflows/sync.yml`) que corra
   `npm run sync` todos los días a la mañana (ej. cron `0 11 * * *` UTC)
   y commitee/pushee la `precios.db` actualizada, **o** que llame a un
   endpoint del server desplegado para disparar el sync remoto.
2. Alternativa más simple si se despliega en un VPS propio: cron job del
   sistema operativo.
3. Agregar logging/alerta (puede ser tan simple como un webhook a un canal
   de Discord/Telegram) si el sync falla o si algún día trae 0 filas para
   alguna sucursal — para detectar cuando una cadena deja de reportar o
   cambia el formato del dataset.

**Listo cuando:** el dato se actualiza solo, sin intervención manual diaria.

**Estado (2026-09-10): código listo, verificación real pendiente.**
`.github/workflows/sync.yml` ya existe y cubre las 3 tareas (cron diario
11:00 UTC / 08:00 Viedma, `workflow_dispatch` manual, usa
`secrets.SYNC_WEBHOOK_URL`, commitea `precios.db` si cambió). No se pudo
verificar en vivo que el cron corra porque **este directorio todavía no es
un repositorio git** (ni remoto de GitHub) - inicializarlo y pushearlo es
una acción con efecto hacia afuera, así que se pospuso a pedido del
usuario. Queda pendiente para cuando se decida dar de alta el repo.

---

## Fase 5 — Deploy

Tareas:
1. Elegir hosting (Railway, Render o Fly.io son las opciones más simples
   para Node + SQLite; si se prevé mucho tráfico, migrar de SQLite a
   Postgres).
2. Variables de entorno para `PORT` y URLs de CKAN (ya soportado vía
   `process.env.PORT`, agregar el resto).
3. Configurar dominio propio si corresponde (ej. preciosviedma.ar) y HTTPS.

**Listo cuando:** la app es accesible públicamente y sobrevive un reinicio
del servidor sin perder los datos ya sincronizados.

---

## Fase 6 — Funcionalidades futuras (backlog, no bloqueante)

- "Changuito ideal": el usuario arma una lista de productos y ve el total
  en cada uno de los 4 supermercados (como hace preciosclaros.gob.ar).
- Historial de precios por producto con gráfico de evolución (requiere
  dejar de sobreescribir precios viejos, o guardarlos en una tabla aparte
  de histórico).
- Búsqueda por código de barra (EAN) con input numérico dedicado.
- Notificación (mail/telegram) cuando un producto que el usuario sigue baja
  de precio.
- Sumar más comercios relevantes de Viedma si en el futuro se detectan.
  **Diarco confirmado (2026-09-10, ver Fase 0):** no publica a
  `datos.produccion.gob.ar` bajo ningún dataset - evaluar scraping directo
  de su sitio como fallback, respetando sus términos de uso, o resignarse a
  mostrarlo como "sin datos disponibles" en el comparador.

---

## Fase 7 — Catálogo completo (más allá de comestibles)

SEPA obliga a informar, además de alimentos/limpieza/higiene, las
categorías **"Electrodomésticos y equipamiento para el hogar"** y
**"Materiales para la construcción"**. Ya están en el dataset público, no
hace falta ninguna cuenta personal para esto.

Tareas:
1. Revisar si `productos.csv` trae un campo de categoría/rubro (ej.
   `id_categoria` o similar) y guardarlo en la tabla `precios`.
2. Sacar cualquier filtro implícito que hoy limite el sync a productos de
   almacén (si lo hay) — traer todo el surtido de cada sucursal trackeada.
3. Agregar filtro por rubro en el frontend (Almacén, Limpieza,
   Electrodomésticos, Construcción, etc.), usando las categorías reales
   del dataset.

**Listo cuando:** buscar un electrodoméstico (ej. "heladera") devuelve
resultados de las cadenas que lo informen, igual que un producto de almacén.

**Estado (2026-09-10): cumplido, las 3 tareas.**
Columnas reales confirmadas de `productos.csv` (bajando un CSV real):
`id_comercio|id_bandera|id_sucursal|id_producto|productos_ean|
productos_descripcion|productos_cantidad_presentacion|
productos_unidad_medida_presentacion|productos_marca|productos_precio_lista|
productos_precio_referencia|productos_cantidad_referencia|
productos_unidad_medida_referencia|productos_precio_unitario_promo1|
productos_leyenda_promo1|productos_precio_unitario_promo2|
productos_leyenda_promo2`. **No hay ningún campo de categoría/rubro** - el
supuesto original de esta fase (usar categorías del dataset) no es viable
tal cual. De paso: `productos_ean` no es el código de barras (viene "1", un
flag), el EAN real está en `id_producto` - confirma que `sync.js` ya usa la
columna correcta.

`sync.js` nunca filtró por categoría, así que el catálogo completo ya entra
sin cambios: confirmado en la DB real "HELADERA" (14), "LAVARROPA" (14),
"TALADRO" (4), "CEMENTO" (7), "PINTURA" (8), "MICROONDAS" (35) resultados
hoy. **Tarea 3 implementada (2026-09-10) con TDD, a pedido del usuario:**
`server/rubro.js` clasifica por palabras clave (Almacén como default,
Limpieza, Higiene y Perfumería, Electrodomésticos, Construcción), con 10
tests (`server/rubro.test.js`, corridos con `npm test` - `node --test`).
Validando contra los ~38.000 productos distintos de la DB real encontré y
arreglé 2 falsos positivos genuinos antes de integrar: "PANAL" sin tilde
(galletitas) se confundía con "PAÑAL" (ahora ese keyword exige la tilde),
y "CEMENTO" solo matcheaba también como nombre de color en textil/menaje
("TOALLA ROSTRO CEMENTO", macetas) - ahora exige frases más específicas
("CEMENTO PORTLAND", etc.). Cableado: columna `rubro` en `precios`
(migración vía `ALTER TABLE` para la DB ya existente, sin perder datos),
calculado en `sync.js` al insertar, backfill de las 154.242 filas ya
sincronizadas (`npm run backfill-rubro`), expuesto en `/api/buscar` y
`/api/producto/:id`, filtro por checkboxes en el frontend (mismo patrón
que el filtro por cadena) con badge de rubro en la tarjeta cuando no es
Almacén. Probado en vivo con Playwright a 375px: buscar "heladera" da 10
resultados con badge "Electrodomésticos", destildar ese rubro los oculta
los 10 con el mensaje correcto, buscar "aceite" da 144 resultados de los
cuales 4 son shampoos con aceite de argán/coco correctamente tageados
Higiene (no un error - son productos reales). Distribución final en la DB:
Almacén 148.980, Higiene y Perfumería 2.844, Limpieza 1.925,
Electrodomésticos 446, Construcción 47. Es un clasificador heurístico, no
perfecto - puede haber casos borde no detectados todavía.

**Nota de verificación pendiente:** el camino de escritura vía
`backfill-rubro.js` está probado a escala real (154.242 filas). El
`INSERT` de `sync.js` con la columna `rubro` nueva pasó `node --check`
(sintaxis válida) pero no se pudo correr un `npm run sync` real de punta a
punta hoy - la máquina se quedó sin memoria dos veces seguidas (procesos
ajenos a esta tarea: varios Firefox, VS Code, Windows Defender, Tor,
dejando <1GB libre de 8GB). Correr `npm run sync` una vez que haya más
memoria libre para confirmar el insert real.

---

## Fase 8 — Integración de cuentas personales (Anónima Plus, Changomás,
Cooperativa Obrera, Diarco)

Esto es información que **no** está en SEPA: promociones personalizadas,
puntos y cupones ligados a la tarjeta/cuenta del usuario. Es un módulo
aparte y opcional que complementa el comparador público, no lo reemplaza.

Tareas:
1. Antes de automatizar login: investigar si alguna de las 4 cadenas tiene
   una API o feed de ofertas públicas (sin login) — es más simple y estable
   que scrapear detrás de un login.
2. Para lo que sí requiera login: usar Playwright, con credenciales
   **siempre en variables de entorno** (`.env`), agregar `.env` a
   `.gitignore`, y nunca commitear contraseñas ni tokens.
3. Documentar en el README que esto puede romperse si el sitio cambia su
   HTML o agrega captcha, y que conviene revisar los términos de uso de
   cada cadena antes de automatizar el login.
4. Guardar las promos personales en una tabla separada
   (`promos_personales`), sin mezclarlas con el dato público de SEPA.
5. Sección aparte en el frontend, "Tus promos", con lo que traiga cada
   cuenta conectada.
6. Degradación con gracia: si una cadena bloquea el login automático,
   mostrar "no disponible" para esa cadena sin romper el resto de la app.

**Listo cuando:** al menos una cuenta personal está conectada y sus
promos aparecen en una sección separada del comparador público, y el
fallo de una cuenta no tira abajo el resto de la app.

---

## Fase 9 — "Changuito ideal" avanzado

Tareas:
1. El usuario arma una lista de compras.
2. La app calcula, por cada producto, el mejor precio disponible
   (público SEPA + promo personal si está conectada, Fase 8).
3. Comparar el total de comprar todo en una sola sucursal vs. dividir la
   compra entre varias, mostrando el ahorro estimado de cada estrategia.
4. Dejar elegir al usuario entre "todo en un solo lugar" (más cómodo) o
   "el más barato posible" (puede implicar ir a 2-3 lugares).

**Listo cuando:** con una lista de 10+ productos, la app muestra ambas
opciones (single-store vs. split) con el total y el ahorro de cada una.

**Estado (2026-09-10): parcial.** Ya existe `POST /api/changuito` +
modal en el frontend (tareas 1-2 cubiertas: lista personal en
`localStorage`, mejor precio por producto). Probado en vivo con 2 EAN
reales: devuelve el total correcto por sucursal, ordenado de más barato a
más caro (verificado: Cooperativa Obrera $8.888 vs. La Anónima $16.300 para
los mismos 2 productos). **Falta la tarea 3-4**, que es el corazón de esta
fase: no compara "todo en un lugar" contra "dividido entre sucursales" ni
muestra el ahorro de partir la compra - solo lista sucursales de a una. Eso
es trabajo nuevo, no solo verificación; no lo empecé sin antes charlar
diseño/TDD con el usuario.

---

## Fase 10 — Histórico y alertas de precio

Tareas:
1. Dejar de sobreescribir precios en `UPDATE`: mover a un modelo de
   snapshot diario (tabla `precios_historico` con fecha, sin unique
   constraint que pise el valor anterior).
2. Endpoint y vista de gráfico de evolución de precio por producto.
3. Sistema de "seguir producto": el usuario elige productos a seguir y
   recibe alerta (mail o Telegram) cuando baja de precio o entra en promo.

**Listo cuando:** se puede ver la evolución de al menos 30 días de un
producto trackeado, y una baja de precio dispara una notificación de
prueba.

**Estado (2026-09-10): parcial.** Tarea 1 ya está resuelta de hecho, aunque
no como se describe acá: no hace falta una tabla `precios_historico`
separada porque `UNIQUE(fecha, cadena, direccion, producto_id)` en
`precios` ya guarda una fila por día sin pisar los días anteriores (el
`ON CONFLICT` solo actúa dentro del mismo día, para reintentos del sync).
Tarea 2 (`GET /api/historico` + sparkline SVG en el frontend) ya existe y
la probé en vivo. Todavía solo hay 3 días de datos acumulados (08 al 10 de
septiembre), así que no se puede verificar el criterio de 30 días todavía
- va a cumplirse solo con el tiempo si el sync diario sigue corriendo.
**Tarea 3 (alertas mail/Telegram) NO está implementada:** existe la tabla
`seguidos` y los endpoints para marcar/desmarcar productos seguidos, y
`nodemailer` está instalado en `package.json`, pero no hay ningún código
que lo use (`grep` en `server/` no encontró ninguna referencia) - no hay
ningún proceso que compare precios de seguidos día a día ni dispare un
mail o mensaje de Telegram. Es trabajo nuevo real (elegir mail vs.
Telegram, credenciales, cuándo correr el chequeo) - no lo arranqué sin
antes consultar con el usuario.

---

## Fase 11 — Panel para uso ciudadano/municipal

Tareas:
1. Definir una "canasta básica" de Viedma (lista fija de N productos
   representativos).
2. Vista pública con la evolución del costo de esa canasta en cada una de
   las 4 cadenas a lo largo del tiempo (requiere Fase 10).
3. Pensar esta vista para que sea citable/usable por la comuna o prensa
   local, con fuente de datos clara (SEPA, Gobierno Nacional) y fecha de
   última actualización siempre visible.

**Listo cuando:** existe una URL pública, sin necesidad de buscar nada,
que muestre ese índice de forma clara y con fuente citada.

---

## Fase 12 — Calidad y mantenimiento

Tareas:
1. Tests automáticos del parser de `sync.js` contra un CSV/zip de ejemplo
   fijo guardado en el repo (`fixtures/`), para detectar cambios de formato
   de SEPA sin depender de que falle en producción.
2. Monitoreo del sync diario: alerta (mail/Telegram/webhook) si falla o si
   trae 0 filas para alguna sucursal trackeada.
3. Manejo de errores consistente en toda la API (respuestas 4xx/5xx claras,
   no solo 200 con arrays vacíos en casos de error real).

**Listo cuando:** romper a propósito el formato del CSV de prueba hace
fallar un test, no la producción.

---

## Convenciones para Claude Code

- Commits chicos, uno por tarea completada dentro de cada fase.
- No avanzar de fase sin correr y mostrar el resultado del criterio
  "Listo cuando" de la fase anterior.
- Si algo del dataset SEPA no coincide con lo documentado acá (columnas,
  URLs, formato), actualizar este mismo archivo con la realidad encontrada
  para que quede como documentación viva del proyecto.
