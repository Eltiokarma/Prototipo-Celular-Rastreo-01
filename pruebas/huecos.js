// Señal y presencia (TRUCOS-2026-09-10.md): lo que hasta ahora sólo estaba
// en el log, ahora se puede preguntar.
//
// Lo que se defiende: que cada corte de señal quede con dónde se cortó, dónde
// reapareció y cuánto duró; que se distinga el corte de red (las posiciones
// llegan después) del teléfono apagado (no llegan); que un salto imposible,
// el ausente en marcha y el reloj queden anotados; que los minutos ausente se
// sumen; que todo salga en el resumen del gerente y en dos CSV; y que NADA de
// esto avise ni acuse en vivo. Desde el 28/12, también con qué operador se
// cortó, y que no se le anote al chip lo que se cortó por wifi.
const RAIZ = require('path').join(__dirname, '..');
const { spawn } = require('child_process');
const WebSocket = require(RAIZ + '/server/node_modules/ws');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');
const fs = require('fs');

const S = __dirname;
const DB = S + '/huecos-test.db';
const P = 3165;
const API = `http://localhost:${P}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : ''));
};

const LAT0 = -15.4904, LNG0 = -70.1333, gr = 1 / 111320;
const anillo = t => ({
  lat: LAT0 + gr * 900 * Math.cos(t * 2 * Math.PI),
  lng: LNG0 + gr * 900 * Math.sin(t * 2 * Math.PI) / Math.cos(LAT0 * Math.PI / 180),
});

let servidor = null;
(async () => {
  console.log('\nLA RED Y EL OPERADOR: SÓLO LO QUE SE SABE');
  {
    const { redValida, nombreDeOperador } = require(RAIZ + '/server/operadores.js');
    const da = (r) => { const x = redValida(r); return `${x.red}/${x.operador}`; };
    ok('con datos del chip, el operador vale', da({ tipo: 'movil', operador: '71610' }) === 'movil/71610');
    ok('con wifi no: ese corte no es del chip', da({ tipo: 'wifi', operador: '71610' }) === 'wifi/null');
    ok('sin saber por dónde salían los datos, tampoco', da({ operador: '71610' }) === 'null/null');
    ok('lo raro queda en blanco', [null, 'claro', 7, {}, { tipo: 'movil', operador: 'CLARO' }, { tipo: 'movil', operador: 71610 }, { tipo: 'movil', operador: '7161000' }]
      .every(r => /^(null|movil)\/null$/.test(da(r))));
    ok('los cuatro operadores de Perú, con los dos códigos de Entel',
      ['71606', '71607', '71610', '71615', '71617'].map(nombreDeOperador).join(' ') === 'Movistar Entel Claro Bitel Entel');
    ok('uno desconocido se muestra por su código, y sin código nada', nombreDeOperador('72405') === '724-05' && nombreDeOperador(null) === null);
  }

  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
  servidor = spawn('node', [RAIZ + '/server/index.js'], {
    env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo',
           STATE_INTERVAL_MS: '400',
           // Plazos cortos: el barrido corre cada 10 s fijos; con 30 s / 3 min
           // de producción esta suite duraría diez minutos.
           SIN_SENAL_MS: '2000', OLVIDAR_MS: '15000', REANUDA_MS: '20000',
           AUSENTE_MARCHA_MS: '1500', ARRANQUE_GRACIA_MS: '0' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  servidor.stderr.on('data', d => process.stderr.write('[srv] ' + d));
  for (let i = 0; i < 80; i++) { await sleep(250); try { await fetch(API + '/ping'); break; } catch {} }

  const pedir = (ruta, opts = {}) => fetch(API + ruta, {
    ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const login = async (u, p) =>
    (await pedir('/auth/login', { method: 'POST', body: JSON.stringify({ user: u, password: p }) })).body;

  const d = await login('DESPACHO', 'despacho99');
  const HD = { Authorization: 'Bearer ' + d.token };
  const ida    = Array.from({ length: 30 }, (_, i) => anillo(i / 58));
  const vuelta = Array.from({ length: 30 }, (_, i) => anillo(0.5 + i / 58));
  await pedir('/admin/routes/R-14/points', { method: 'PUT', headers: HD, body: JSON.stringify({ tramos: { ida, vuelta } }) });
  const tokenG = await require('./gerente.js')(API, DB);
  const HG = { Authorization: 'Bearer ' + tokenG };
  const ses = {};
  for (const u of ['M-01', 'M-02', 'M-03', 'M-04']) {
    await pedir('/admin/users', { method: 'POST', headers: HG,
      body: JSON.stringify({ unitId: u, name: 'Chofer ' + u, password: 'chofer1234' }) });
    ses[u] = await login(u, 'chofer1234');
  }
  const gps = (u, t, extra = {}, hace = 0, red = null) => { const q = anillo(t); return pedir('/gps', {
    method: 'POST', headers: { Authorization: 'Bearer ' + ses[u].token },
    body: JSON.stringify({ ...(red ? { telefono: { origen: 'app', bateria: 0.5, red } } : {}), posiciones: [{ lat: q.lat, lng: q.lng, speed: 20, timestamp: Date.now() - hace, ...extra }] }),
  }); };
  const presencia = (u, estado) => pedir('/presencia', { method: 'POST',
    headers: { Authorization: 'Bearer ' + ses[u].token }, body: JSON.stringify({ estado }) });
  const huecos = async () => (await pedir('/admin/huecos?dias=1', { headers: HD })).body.huecos || [];
  const anomalias = async () => (await pedir('/admin/anomalias?dias=1', { headers: HD })).body.anomalias || [];
  const resumen = async () => (await pedir(`/gerencia/resumen?desde=${Date.now() - 3600e3}&hasta=${Date.now()}`, { headers: HG })).body;

  // Un panel mirando, para comprobar que nada de esto avisa en vivo
  const ws = new WebSocket(`ws://localhost:${P}`);
  const avisos = [];
  let alPanel = '';
  ws.on('message', raw => { alPanel += raw; const m = JSON.parse(raw); if (m.type !== 'state') avisos.push(m.type); });
  await new Promise(r => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'identify', token: d.token }));
  await sleep(500);

  console.log('\nEL CORTE DE SEÑAL QUEDA CON DÓNDE Y CUÁNTO');
  {
    // M-01 reporta en el punto 0,10 y se calla
    for (let i = 0; i < 3; i++) { await gps('M-01', 0.10, {}, 0, { tipo: 'movil', operador: '71610' }); await sleep(300); }
    await sleep(11_000);   // un barrido con más de SIN_SENAL_MS (2 s)
    let h = await huecos();
    ok('al quedar sin señal se abre un hueco, con dónde se cortó',
       h.length === 1 && h[0].vehicleId === 'M-01' && h[0].endedAt === null && typeof h[0].latDesde === 'number', h[0]);
    ok('y con la presencia que tenía', h[0] && h[0].presencia === 'ruta', h[0] && h[0].presencia);
    ok('y con qué operador se cortó', h[0] && h[0].red === 'movil' && h[0].operador === '71610' && h[0].operadorNombre === 'Claro', h[0] && [h[0].red, h[0].operador, h[0].operadorNombre]);
    // Reaparece 5 % del anillo más adelante (~280 m), fresca
    const t0 = Date.now();
    await gps('M-01', 0.15);
    await sleep(600);
    h = await huecos();
    ok('con la primera posición fresca se cierra: dónde reapareció y cuánto duró',
       h.length === 1 && h[0].cierre === 'volvio' && typeof h[0].latHasta === 'number' && h[0].durationSec >= 10, h[0]);
    ok('con los metros entre los dos puntos y la velocidad implícita',
       h[0].metros > 200 && h[0].metros < 400 && typeof h[0].kmh === 'number', { metros: h[0].metros, kmh: h[0].kmh });
    ok('y como no llegó ninguna posición DEL corte, «sin datos»', h[0].recuperadas === 0, h[0].recuperadas);
  }

  console.log('\nEL CORTE DE RED SE DISTINGUE: LAS POSICIONES LLEGAN DESPUÉS');
  {
    // M-02 reporta, se corta, y al volver manda la cola del corte (posiciones
    // con la hora real de cuando no había red) junto con la de ahora.
    for (let i = 0; i < 3; i++) { await gps('M-02', 0.30, {}, 0, { tipo: 'wifi', operador: '71606' }); await sleep(300); }
    await sleep(11_000);
    const ahora = Date.now();
    const cola = [9000, 7000, 5000, 3000].map(hace => { const q = anillo(0.30 + (9000 - hace) / 1_000_000);
      return { lat: q.lat, lng: q.lng, speed: 15, timestamp: ahora - hace }; });
    const q = anillo(0.31);
    await pedir('/gps', { method: 'POST', headers: { Authorization: 'Bearer ' + ses['M-02'].token },
      body: JSON.stringify({ posiciones: [...cola, { lat: q.lat, lng: q.lng, speed: 15, timestamp: ahora }] }) });
    await sleep(600);
    const h = (await huecos()).find(x => x.vehicleId === 'M-02');
    ok('el hueco se cierra igual', !!h && h.cierre === 'volvio', h && h.cierre);
    ok('pero cuenta las posiciones del corte que llegaron después: fue la red, no el teléfono apagado',
       !!h && h.recuperadas === 4, h && h.recuperadas);
    ok('estaba en wifi: el corte no se le anota al operador del chip', !!h && h.red === 'wifi' && h.operador === null && h.operadorNombre === null, h && [h.red, h.operador]);
  }

  console.log('\nEL CORTE CORTO TAMBIÉN SE SABE DE QUÉ FUE');
  {
    // Lo que la app juntó durante el corte llega cuando todavía cuenta como
    // «fresco» (menos de SIN_SENAL_MS de viejo). Antes la primera de ésas
    // cerraba el corte: quedaba más corto que el plazo para abrirlo, y sin datos.
    for (let i = 0; i < 3; i++) { await gps('M-04', 0.60); await sleep(300); }
    const callada = Date.now();
    let h = null;
    for (let i = 0; i < 160 && !h; i++) { await sleep(100); h = (await huecos()).find(x => x.vehicleId === 'M-04'); }
    const q = anillo(0.605), ahora = Date.now();
    await pedir('/gps', { method: 'POST', headers: { Authorization: 'Bearer ' + ses['M-04'].token },
      body: JSON.stringify({ posiciones: [1500, 900, 0].map(hace => ({ lat: q.lat, lng: q.lng, speed: 15, timestamp: ahora - hace })) }) });
    await sleep(400);
    h = (await huecos()).find(x => x.vehicleId === 'M-04');
    ok('lo tomado antes de declararse el corte cuenta como recuperado', !!h && h.recuperadas >= 1, h && h.recuperadas);
    ok('y el corte dura lo que duró, no lo que dice la cola', !!h && h.cierre === 'volvio' && h.durationSec >= Math.floor((ahora - callada) / 1000), h && { dura: h.durationSec, real: Math.round((ahora - callada) / 1000) });
  }

  console.log('\nEL SALTO IMPOSIBLE');
  {
    // M-03 en el 0,05 y diez segundos «después» en el 0,55: la otra punta
    // del anillo, 1,8 km en 10 s = 650 km/h. Dos teléfonos, o un GPS que inventa.
    await gps('M-03', 0.05, {}, 10_000);
    await sleep(300);
    await gps('M-03', 0.55);
    await sleep(600);
    const a = (await anomalias()).filter(x => x.tipo === 'salto' && x.vehicleId === 'M-03');
    ok('queda anotado como salto, con la velocidad implícita', a.length === 1 && a[0].valor > 120, a[0]);
    // Otro salto enseguida no se anota de nuevo: uno por minuto
    await sleep(2500);
    await gps('M-03', 0.05);
    await sleep(600);
    ok('y un segundo salto en el mismo minuto no suma otra fila', (await anomalias()).filter(x => x.tipo === 'salto' && x.vehicleId === 'M-03').length === 1);
  }

  console.log('\nAUSENTE Y EN MARCHA SOBRE EL TRAZADO');
  {
    await presencia('M-01', 'ausente');
    await sleep(300);
    // Se mueve por el trazado a 20 km/h durante más de AUSENTE_MARCHA_MS (1,5 s)
    for (let i = 0; i < 6; i++) { await gps('M-01', 0.20 + i * 0.001); await sleep(400); }
    await sleep(500);
    const a = (await anomalias()).filter(x => x.tipo === 'ausente_en_marcha' && x.vehicleId === 'M-01');
    ok('queda anotado: ausente, moviéndose sobre el trazado', a.length === 1, a);
    await presencia('M-01', 'ruta');
    await sleep(300);
  }

  console.log('\nLOS MINUTOS AUSENTE SE SUMAN, Y NADA AVISÓ EN VIVO');
  {
    const r = await resumen();
    const u1 = (r.porUnidad || []).find(u => u.unitId === 'M-01');
    ok('el resumen del gerente trae señal y presencia por unidad', !!u1 && !!u1.senal, u1 && Object.keys(u1.senal || {}));
    ok('con los cortes de M-01 contados, todos sin datos (nunca mandó cola)', u1 && u1.senal.cortes >= 1 && u1.senal.sinDatos === u1.senal.cortes, u1 && u1.senal);
    ok('y su ausencia: una vez, unos segundos', u1 && u1.senal.ausencias === 1 && u1.senal.ausenteSec >= 2 && u1.senal.ausenteSec < 60, u1 && u1.senal);
    ok('y el ausente en marcha', u1 && u1.senal.ausenteEnMarcha === 1);
    // Revisión del 10/9, L19. `registrarPresencia` recibía `u && u.companyId`
    // y los objetos de `units` no llevan `companyId`: la columna quedaba
    // siempre en NULL. Hoy no rompe nada —las lecturas filtran por ruta—,
    // pero cualquier consulta futura que copie el `WHERE companyId =
    // @empresa` de `/admin/huecos` habría devuelto vacío para siempre.
    {
      const base = new Database(DB, { readonly: true });
      const filas = base.prepare('SELECT companyId, estado FROM presencia_log').all();
      base.close();
      ok('cada cambio de presencia queda con la empresa de su ruta, no en NULL',
         filas.length > 0 && filas.every(f => !!f.companyId),
         { filas: filas.length, sinEmpresa: filas.filter(f => !f.companyId).map(f => f.estado) });
    }
    const u2 = (r.porUnidad || []).find(u => u.unitId === 'M-02');
    ok('el de M-02 fue de red: al menos un corte con datos recuperados', u2 && u2.senal.cortes >= 1 && u2.senal.sinDatos < u2.senal.cortes, u2 && { senal: u2.senal, anomalias: (await anomalias()).filter(a => a.vehicleId === 'M-02') });
    const u3 = (r.porUnidad || []).find(u => u.unitId === 'M-03');
    ok('M-03 con su salto', u3 && u3.senal.saltos === 1, u3 && u3.senal);
    ok('y los totales de la cooperativa', r.totales.cortes >= 2 && r.totales.cortesSinDatos >= 1 && r.totales.saltos >= 1, r.totales);
    // `puerta` (30/10) es la lista de los que entraron y no salieron a ruta,
    // `sos_abiertos` (31/10) los SOS sin atender al conectar (vacía acá), y
    // `telefonos` (03/11) cómo está el teléfono de cada uno: estado del
    // panel, no un aviso de señal
    ok('el panel no recibió ningún aviso por nada de esto (sólo estados)', avisos.every(t => ['routes', 'route_geometry', 'chat_history', 'unit_joined', 'unit_left', 'gps_role', 'puerta', 'sos_abiertos', 'telefonos'].includes(t)), [...new Set(avisos)]);
  }

  console.log('\nLOS DOS CSV');
  {
    const csv = await fetch(`${API}/admin/informe/senal.csv?desde=${Date.now() - 3600e3}&hasta=${Date.now()}`, { headers: HD }).then(r => r.text());
    ok('senal.csv existe y trae los cortes', /Informe de senal/.test(csv) && /M-01;R-14;/.test(csv) && /Posiciones del corte que llegaron después/.test(csv), csv.split('\r\n')[6]);
    ok('con «volvió» y los metros', /volvió/.test(csv));
    ok('y con la conexión y el operador al final', /Cómo terminó;Conexión;Operador/.test(csv) && /volvió;datos del chip;Claro/.test(csv) && /volvió;wifi;(\r|$)/m.test(csv), csv.split('\r\n').slice(5, 8));
    const csv2 = await fetch(`${API}/admin/informe/anomalias.csv?desde=${Date.now() - 3600e3}&hasta=${Date.now()}`, { headers: HD }).then(r => r.text());
    ok('anomalias.csv existe y dice qué es cada una', /salto imposible/.test(csv2) && /ausente y en marcha/.test(csv2), csv2.split('\r\n').slice(7, 9));
  }

  console.log('\nSALIR DE RUTA CIERRA EL HUECO, Y EL QUE NO VUELVE QUEDA SIN FIN');
  {
    // M-02 se calla y sale de ruta por HTTP mientras está sin señal
    await sleep(11_000);
    await presencia('M-02', 'fuera');
    await sleep(500);
    const h2 = (await huecos()).filter(x => x.vehicleId === 'M-02').sort((a, b) => b.startedAt - a.startedAt)[0];
    ok('el hueco abierto se cierra como «fuera»', !!h2 && h2.cierre === 'fuera', h2 && h2.cierre);
    // El corte de M-01 de después de volver: volvió con un envío que ya no
    // trae la red (la web, o una app vieja), y lo de antes no se le pega
    const h1 = (await huecos()).filter(x => x.vehicleId === 'M-01').sort((a, b) => b.startedAt - a.startedAt);
    ok('si el que reporta ahora no dice su red, el corte queda en blanco y no con el operador de antes',
       h1.length >= 2 && h1[0].red === null && h1[0].operador === null && h1[h1.length - 1].operador === '71610', h1.map(x => [x.red, x.operador]));
    ok('el operador no viaja a ninguna pantalla en vivo', alPanel.includes('"telefonos"') && !alPanel.includes('71610'));
    // M-03 se calla y no vuelve: el olvido (15 s) y después REANUDA_MS (20 s)
    await sleep(25_000);
    const h3 = (await huecos()).filter(x => x.vehicleId === 'M-03').sort((a, b) => b.startedAt - a.startedAt)[0];
    ok('el que no volvió en el plazo queda «no volvió», sin fin ni duración',
       !!h3 && h3.cierre === 'no_volvio' && h3.endedAt === null && h3.durationSec === null, h3 && { cierre: h3.cierre, fin: h3.endedAt });
    const r = await resumen();
    const u3 = (r.porUnidad || []).find(u => u.unitId === 'M-03');
    ok('y el resumen lo cuenta como corte que no volvió', u3 && u3.senal.noVolvio === 1, u3 && u3.senal);
  }

  // Va al FINAL de la suite a propósito: el bloque de los huecos de más
  // arriba mide contra el olvido (15 s) con un margen de cuatro segundos, y
  // éste suma varios en sus esperas. Puesto antes, hacía que el hueco de
  // M-02 se cerrara por olvido en vez de por el «fuera».
  console.log('\nY LO QUE NO SE SOSTUVO NO SE ANOTA');
  // Revisión del 10/9, L18. Lo que se anota es «ausente y en marcha SOBRE EL
  // TRAZADO, sostenido». La unidad que se salía del trazado no entraba ni al
  // `if` ni al `else if`, así que el `desde` se conservaba: al volver podía
  // superar el plazo de una sin haberse sostenido nunca. Un rato adentro, un
  // rato afuera y otro rato adentro, cada tramo por debajo del plazo, no es
  // haberlo sostenido.
  {
    // 700 m al costado del anillo: fuera del recorrido, pero cerca — un salto
    // de kilómetros sería otra anomalía distinta.
    const afuera = (t) => { const q = anillo(t); return { lat: q.lat + gr * 700, lng: q.lng }; };
    await presencia('M-04', 'ausente');
    await sleep(300);
    for (let i = 0; i < 2; i++) { await gps('M-04', 0.20 + i * 0.001); await sleep(400); }
    const f = afuera(0.203);
    await pedir('/gps', { method: 'POST', headers: { Authorization: 'Bearer ' + ses['M-04'].token },
      body: JSON.stringify({ posiciones: [{ lat: f.lat, lng: f.lng, speed: 20, timestamp: Date.now() }] }) });
    await sleep(400);
    for (let i = 0; i < 2; i++) { await gps('M-04', 0.205 + i * 0.001); await sleep(400); }
    await sleep(500);
    const a4 = (await anomalias()).filter(x => x.tipo === 'ausente_en_marcha' && x.vehicleId === 'M-04');
    ok('salirse del trazado en el medio reinicia la cuenta: no se anota nada', a4.length === 0, a4);
    // Y si DESPUÉS se sostiene de verdad, sí se anota: lo que se arregló es
    // la cuenta, no la detección.
    for (let i = 0; i < 6; i++) { await gps('M-04', 0.21 + i * 0.001); await sleep(400); }
    await sleep(500);
    const a4b = (await anomalias()).filter(x => x.tipo === 'ausente_en_marcha' && x.vehicleId === 'M-04');
    ok('y sostenido de verdad sí se anota', a4b.length === 1, a4b);
    await presencia('M-04', 'ruta');
    await sleep(300);
  }

  console.log(fallas === 0 ? '\nTODO EN ORDEN\n' : `\n${fallas} FALLA(S)\n`);
  try { ws.close(); } catch {}
  servidor.kill();
  await sleep(300);
  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
  process.exit(fallas === 0 ? 0 : 1);
})().catch(e => {
  console.error('LA SUITE SE CAYÓ:', e.stack);
  if (servidor) servidor.kill();
  process.exit(1);
});
