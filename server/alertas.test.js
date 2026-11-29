const test = require('node:test');
const assert = require('node:assert/strict');
const { detectarBajas, agruparBajasPorDispositivo, formatearCuerpo, enviarAlertaBajas, enviarAlertaTelegram } = require('./alertas');

test('detecta un producto que bajó de precio', () => {
  const r = detectarBajas([
    { producto_id: 'P1', producto_nombre: 'ACEITE', ultimo_precio: 100, precio_actual: 80, cadena: 'A', direccion: 'Suc A' },
  ]);
  assert.equal(r.length, 1);
  assert.equal(r[0].precio_anterior, 100);
  assert.equal(r[0].precio_nuevo, 80);
  assert.equal(r[0].bajaPct, 20);
});

test('ignora un producto cuyo precio subió o se mantuvo igual', () => {
  const r = detectarBajas([
    { producto_id: 'P1', producto_nombre: 'SUBE', ultimo_precio: 100, precio_actual: 120, cadena: 'A', direccion: 'Suc A' },
    { producto_id: 'P2', producto_nombre: 'IGUAL', ultimo_precio: 100, precio_actual: 100, cadena: 'A', direccion: 'Suc A' },
  ]);
  assert.equal(r.length, 0);
});

test('ignora la primera vez que se chequea un producto (sin precio anterior todavía)', () => {
  const r = detectarBajas([
    { producto_id: 'P1', producto_nombre: 'NUEVO', ultimo_precio: null, precio_actual: 80, cadena: 'A', direccion: 'Suc A' },
  ]);
  assert.equal(r.length, 0);
});

test('ignora un producto que hoy no aparece en ninguna sucursal trackeada', () => {
  const r = detectarBajas([
    { producto_id: 'P1', producto_nombre: 'SIN STOCK HOY', ultimo_precio: 100, precio_actual: null, cadena: null, direccion: null },
  ]);
  assert.equal(r.length, 0);
});

test('de varios seguidos, devuelve solo los que bajaron', () => {
  const r = detectarBajas([
    { producto_id: 'P1', producto_nombre: 'BAJA', ultimo_precio: 100, precio_actual: 90, cadena: 'A', direccion: 'Suc A' },
    { producto_id: 'P2', producto_nombre: 'SUBE', ultimo_precio: 100, precio_actual: 110, cadena: 'A', direccion: 'Suc A' },
  ]);
  assert.deepEqual(r.map((b) => b.producto_id), ['P1']);
});

// Fase 13: cada dispositivo (persona) sigue sus propios productos - las
// alertas tienen que agruparse por dispositivo para no mezclar lo que
// sigue cada uno en un solo mail.
test('agruparBajasPorDispositivo separa las bajas de distintos dispositivos', () => {
  const bajas = [
    { producto_id: 'P1', dispositivo_token: 'tokenA' },
    { producto_id: 'P2', dispositivo_token: 'tokenB' },
    { producto_id: 'P3', dispositivo_token: 'tokenA' },
  ];
  const grupos = agruparBajasPorDispositivo(bajas);
  assert.deepEqual(Object.keys(grupos).sort(), ['tokenA', 'tokenB']);
  assert.equal(grupos.tokenA.length, 2);
  assert.equal(grupos.tokenB.length, 1);
});

test('agruparBajasPorDispositivo de una lista vacía da un objeto vacío', () => {
  assert.deepEqual(agruparBajasPorDispositivo([]), {});
});

test('formatearCuerpo arma un texto legible con cada baja', () => {
  const cuerpo = formatearCuerpo([
    { producto_id: 'P1', producto_nombre: 'ACEITE GIRASOL', precio_anterior: 100, precio_nuevo: 80, bajaPct: 20, cadena: 'Changomás', direccion: 'Tierra del Fuego 514' },
  ]);
  assert.match(cuerpo, /ACEITE GIRASOL/);
  assert.match(cuerpo, /\$100/);
  assert.match(cuerpo, /\$80/);
  assert.match(cuerpo, /Changomás/);
});

test('enviarAlertaBajas manda un mail con el transporter inyectado cuando hay bajas', async () => {
  const llamadas = [];
  const transporterFalso = { sendMail: async (opts) => { llamadas.push(opts); return { messageId: 'x' }; } };
  const bajas = [{ producto_id: 'P1', producto_nombre: 'ACEITE', precio_anterior: 100, precio_nuevo: 80, bajaPct: 20, cadena: 'A', direccion: 'Suc A' }];

  const r = await enviarAlertaBajas(transporterFalso, { from: 'bot@x.com', to: 'yo@x.com' }, bajas);

  assert.equal(r.enviado, true);
  assert.equal(llamadas.length, 1);
  assert.equal(llamadas[0].to, 'yo@x.com');
  assert.match(llamadas[0].subject, /1/);
});

test('enviarAlertaBajas no manda nada si no hay bajas', async () => {
  let llamado = false;
  const transporterFalso = { sendMail: async () => { llamado = true; } };

  const r = await enviarAlertaBajas(transporterFalso, { from: 'bot@x.com', to: 'yo@x.com' }, []);

  assert.equal(r.enviado, false);
  assert.equal(llamado, false);
});

// Fase 15: mismo patrón que el mail - la función de envío real (llamar a
// la API de Telegram) se inyecta, así se testea la composición del mensaje
// sin pegarle a Telegram de verdad.
test('enviarAlertaTelegram manda un mensaje con la función inyectada cuando hay bajas', async () => {
  const llamadas = [];
  const enviarMensajeFalso = async (chatId, texto) => { llamadas.push({ chatId, texto }); };
  const bajas = [{ producto_id: 'P1', producto_nombre: 'ACEITE', precio_anterior: 100, precio_nuevo: 80, bajaPct: 20, cadena: 'A', direccion: 'Suc A' }];

  const r = await enviarAlertaTelegram(enviarMensajeFalso, '12345', bajas);

  assert.equal(r.enviado, true);
  assert.equal(llamadas.length, 1);
  assert.equal(llamadas[0].chatId, '12345');
  assert.match(llamadas[0].texto, /ACEITE/);
});

test('enviarAlertaTelegram no manda nada si no hay bajas', async () => {
  let llamado = false;
  const enviarMensajeFalso = async () => { llamado = true; };

  const r = await enviarAlertaTelegram(enviarMensajeFalso, '12345', []);

  assert.equal(r.enviado, false);
  assert.equal(llamado, false);
});

test('precio objetivo: alerta cuando el precio llega al objetivo por primera vez', () => {
  const r = detectarBajas([
    { producto_id: 'P1', producto_nombre: 'YERBA', ultimo_precio: 5000, precio_actual: 5000, precio_objetivo: 5200, cadena: 'A', direccion: 'X' },
    { producto_id: 'P2', producto_nombre: 'CAFE', ultimo_precio: 6000, precio_actual: 5900, precio_objetivo: 5500, cadena: 'A', direccion: 'X', dispositivo_token: 't' },
  ], { minBajaPct: 5 });
  // P1: ya estaba por debajo del objetivo ayer -> no repite. P2: bajó 1.7% (< 5%) y no llegó al objetivo -> nada.
  assert.equal(r.length, 0);

  const r2 = detectarBajas([{ producto_id: 'P3', producto_nombre: 'LECHE', ultimo_precio: 1500, precio_actual: 1390, precio_objetivo: 1400, cadena: 'A', direccion: 'X' }]);
  assert.equal(r2.length, 1);
  assert.equal(r2[0].objetivo_alcanzado, true);
  assert.match(formatearCuerpo(r2), /objetivo/);
});

test('minBajaPct filtra bajas chicas', () => {
  const s = [{ producto_id: 'P1', producto_nombre: 'X', ultimo_precio: 100, precio_actual: 99, cadena: 'A', direccion: 'B' }];
  assert.equal(detectarBajas(s, { minBajaPct: 2 }).length, 0);
  assert.equal(detectarBajas(s, { minBajaPct: 0 }).length, 1);
});

test('el mail HTML escapa nombres de producto (sin inyección de HTML)', async () => {
  const llamadas = [];
  const t = { sendMail: async (o) => llamadas.push(o) };
  await enviarAlertaBajas(t, { from: 'a@b.c', to: 'c@d.e', urlApp: 'https://x.app', urlBaja: 'https://x.app/api/baja?t=abc' }, [
    { producto_id: 'P1', producto_nombre: '<script>x</script>', precio_anterior: 100, precio_nuevo: 80, bajaPct: 20, cadena: 'A', direccion: 'B' },
  ]);
  assert.doesNotMatch(llamadas[0].html, /<script>/);
  assert.match(llamadas[0].html, /Dejar de recibir avisos/);
  assert.match(llamadas[0].text, /api\/baja/);
});
