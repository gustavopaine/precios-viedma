# Precios Viedma

Comparador de precios entre los 4 supermercados grandes de Viedma:
**Changomás, Cooperativa Obrera (2 sucursales), La Anónima (2 sucursales) y Diarco**,
usando datos oficiales del **SEPA** (Sistema Electrónico de Publicidad de Precios
Argentinos), publicados diariamente por el Gobierno Nacional.

- Minoristas (Changomás, Cooperativa Obrera, La Anónima): `datos.produccion.gob.ar/dataset/sepa-precios`
- Mayoristas (Diarco): `datos.produccion.gob.ar/dataset/precios-claros-sepa-mayoristas`

## Cómo correrlo

```bash
npm install
npm run sync    # descarga el dataset del día y filtra Viedma (tarda un rato, son archivos grandes)
npm start        # levanta el servidor en http://localhost:3000
```

## Formato real de los datos de SEPA

El zip que publica SEPA no es un CSV plano: es un zip con un zip por
comercio adentro, y cada comercio trae 3 CSV (`comercio.csv`,
`sucursales.csv`, `productos.csv`) unidos por `id_sucursal`. Los nombres
reales de columna, el mapeo por cadena/sucursal y los casos conocidos
(Diarco ausente del feed mayorista, códigos ISO de provincia, etc.) están
documentados con el detalle completo en [`ROADMAP.md`](./ROADMAP.md) - ahí
también está el historial de qué se probó y qué falta.

Si SEPA vuelve a cambiar el formato, `npm run sync` avisa solo con un
warning (`Ningún alias de "..." matchea las columnas`) - el mapeo de
columnas está en `COLUMNS` dentro de `server/sync.js`.

## Automatizar el sync diario

- **GitHub Actions** (si el repo vive en GitHub): ya hay un workflow en
  [`.github/workflows/sync.yml`](./.github/workflows/sync.yml) que corre
  `npm run sync` todos los días y commitea `precios.db` si cambió. Necesita
  que el proyecto esté en un repo de GitHub con Actions habilitado.
- **Cron en un VPS propio**, alternativa más simple si no se usa GitHub
  Actions:
  ```
  0 8 * * * cd /ruta/al/proyecto && npm run sync >> sync.log 2>&1
  ```
- **Alertas**: si se define la variable de entorno `SYNC_WEBHOOK_URL`
  (compatible con webhooks de Discord), el sync manda un aviso ahí cuando
  falla un tipo o cuando alguna sucursal trackeada da 0 filas ese día -
  útil para detectar sin mirar logs cuando una cadena deja de reportar.

## Próximos pasos

Ver [`ROADMAP.md`](./ROADMAP.md) para el detalle de fases, qué está hecho
y qué sigue.
