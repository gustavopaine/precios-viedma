// Sucursales de Viedma que queremos trackear.
// "bandera" = nombre de cadena tal como aparece en el dataset SEPA
// (bandera_descripcion). Puede variar la escritura exacta (mayúsculas,
// tildes) según el comercio informante: revisá el CSV real la primera vez
// que corras `npm run sync` y ajustá estos valores si no matchean.
module.exports = {
  // sucursales_provincia en el CSV real de SEPA es un código ISO 3166-2:AR,
  // no el nombre de la provincia (confirmado corriendo el sync contra datos
  // en vivo: Río Negro aparece como "AR-R").
  provincia: 'AR-R',
  localidad: 'VIEDMA',
  // Si SEPA trae la localidad, tiene que contener alguna de estas (sin
  // tildes, mayúsculas). Antes alcanzaba con estar en Río Negro, y una
  // sucursal de otra ciudad con la misma calle podía pisar los precios.
  localidades: ['VIEDMA'],
  sucursales: [
    {
      cadena: 'Changomás',
      bandera: 'CHANGOMAS',
      tipo: 'minorista',
      direccion: 'Tierra del Fuego 514',
    },
    {
      cadena: 'Cooperativa Obrera',
      bandera: 'COOPERATIVA OBRERA',
      tipo: 'minorista',
      direccion: 'Saavedra 1455',
    },
    {
      // SEPA reporta esta sucursal como "Viedma II" en Moreno 1036, no en
      // Periodistas Argentinos 322 (confirmado corriendo el sync contra
      // datos en vivo: es la única otra sucursal de Río Negro en el CSV
      // real de este comercio).
      cadena: 'Cooperativa Obrera',
      bandera: 'COOPERATIVA OBRERA',
      tipo: 'minorista',
      direccion: 'Moreno 1036',
    },
    {
      cadena: 'La Anónima',
      bandera: 'LA ANONIMA',
      tipo: 'minorista',
      direccion: 'Alvaro Barros 1408',
    },
    {
      cadena: 'La Anónima',
      bandera: 'LA ANONIMA',
      tipo: 'minorista',
      direccion: 'Rivadavia 450',
    },
    {
      cadena: 'Diarco',
      bandera: 'DIARCO',
      tipo: 'mayorista',
      direccion: 'Ruta 3 y Venezuela (ex Av. Pres. Juan D. Perón)',
      // Diarco hoy no publica en datos.produccion.gob.ar (ver ROADMAP Fase
      // 0): se deja configurada por si empieza a reportar, pero sin mandar
      // un aviso diario por webhook mientras siga ausente.
      opcional: true,
    },
  ],
  // Endpoints CKAN del portal de datos abiertos donde viven los recursos
  // diarios (zips con CSV adentro) de SEPA. Configurables por env var por si
  // el Gobierno cambia el id del dataset o la URL base sin tener que tocar
  // código en el servidor desplegado.
  ckan: {
    minorista: process.env.SEPA_CKAN_MINORISTA_URL || 'https://datos.produccion.gob.ar/api/3/action/package_show?id=sepa-precios',
    mayorista: process.env.SEPA_CKAN_MAYORISTA_URL || 'https://datos.produccion.gob.ar/api/3/action/package_show?id=precios-claros-sepa-mayoristas',
  },
};
