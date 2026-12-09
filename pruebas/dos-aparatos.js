// La misma cuenta en dos teléfonos (H15, prueba en teléfono del 3/12).
//
// Gerson entró con la misma cuenta en el Poco y en el Redmi, salió a ruta en
// los dos, y el servidor aceptaba las posiciones de ambos para la misma
// combi: Despacho la veía saltar. El mando era de la PERSONA, y la persona
// era la misma. Ahora la combi la reporta el APARATO (la sesión) que salió a
// ruta último; el otro recibe `gpsRole: false` y se apaga.
//
// Lo que se prueba:
//   - el segundo aparato que entra no toma nada: ni al identificarse, ni
//     re-declarando, ni con la salida automática, ni mandando posiciones;
//   - su SALIR DE RUTA no saca del mapa la combi que el otro sigue manejando;
//   - su SALIR A RUTA tocado a mano sí pasa el mando, y el primero queda
//     callado; y vuelve al primero de la misma manera;
//   - si el que manda se calla OLVIDAR_MS, o cierra la sesión, el otro lo
//     toma solo (no queda una combi muda por un teléfono apagado);
//   - por el WebSocket (la web) vale lo mismo;
//   - el relevo entre dos personas sigue como antes.
const RAIZ = require('path').join(__dirname, '..');
const S = __dirname;
const { spawn } = require('child_process');
const WebSocket = require(RAIZ + '/server/node_modules/ws');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');
const fs = require('fs');

const DB = S + '/dos-aparatos.db';
const P = 3253;
const OLVIDAR = 4000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : ''));
};

let servidor = null;
let log = '';
async function arrancar() {
  servidor = spawn('node', [RAIZ + '/server/index.js'], {
    env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo',
      STATE_INTERVAL_MS: '300', OLVIDAR_MS: String(OLVIDAR), SIN_SENAL_MS: '60000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servidor.stdout.on('data', d => { log += d; });
  servidor.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    try { await fetch(`http://localhost:${P}/ping`); return; } catch {}
  }
  throw new Error('el servidor no arrancó');
}

const pedir = (ruta, token, o = {}) => fetch(`http://localhost:${P}${ruta}`,
  { ...o, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } })
  .then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const post = (ruta, token, cuerpo) => pedir(ruta, token, { method: 'POST', body: JSON.stringify(cuerpo) });
const entrar = async (u) => (await post('/auth/login', null, { user: u, password: 'clave12345' })).body.token;

// Cada teléfono manda una posición propia: así se sabe de quién es la que
// quedó en el mapa
let paso = 0;
const gps = (token, lng) => post('/gps', token, {
  presencia: 'ruta', posiciones: [{ lat: -15.49 + (++paso) * 0.0001, lng, speed: 20, timestamp: Date.now() }],
});
const LNG_POCO = -70.1330, LNG_REDMI = -70.1390, LNG_WEB = -70.1450;

async function conectar(token) {
  const ws = new WebSocket(`ws://localhost:${P}`);
  ws.roles = []; ws.estados = [];
  ws.on('message', m => {
    const x = JSON.parse(m);
    if (x.type === 'gps_role') ws.roles.push(x);
    if (x.type === 'state') ws.estados.push(x);
  });
  await new Promise(r => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'identify', token }));
  await sleep(350);
  return ws;
}
const ultimoRol = ws => ws.roles[ws.roles.length - 1] || null;

let desp = null;
const unidad = async (id) => {
  await sleep(450);
  const e = desp.estados[desp.estados.length - 1];
  return e ? (e.units || []).find(u => u.unitId === id) || null : null;
};
const deQuien = (u) => !u ? 'nadie' : u.lng === LNG_POCO ? 'poco' : u.lng === LNG_REDMI ? 'redmi' : u.lng === LNG_WEB ? 'web' : '¿' + u.lng + '?';

(async () => {
  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
  await arrancar();
  const D = (await post('/auth/login', null, { user: 'DESPACHO', password: 'despacho99' })).body.token;
  const db0 = new Database(DB);
  const emp = db0.prepare("SELECT companyId FROM routes WHERE routeId = 'R-14'").get().companyId;
  for (const v of ['M-01', 'M-02']) {
    db0.prepare('INSERT OR IGNORE INTO vehicles (vehicleId, label, routeId, companyId, createdAt) VALUES (?,?,?,?,?)')
      .run(v, 'Placa ' + v, 'R-14', emp, Date.now());
  }
  db0.close();
  for (const [u, n, v] of [['gordo', 'El Gordo', 'M-01'], ['pedro', 'Pedro', 'M-01'], ['ana', 'Ana', 'M-02']]) {
    const a = await post('/admin/users', D, { unitId: u, name: n, vehicleId: v, password: 'clave12345', personRole: 'driver' });
    if (a.status !== 200) throw new Error(`alta de ${u}: ${JSON.stringify(a.body)}`);
  }
  desp = await conectar(D);

  console.log('\nEL PRIMER TELÉFONO SALE A RUTA');
  const poco = await entrar('gordo');
  ok('SALIR A RUTA en el Poco', (await post('/presencia', poco, { estado: 'ruta' })).body.ok === true);
  let r = await gps(poco, LNG_POCO);
  ok('y su GPS entra', r.body.gpsRole === true && r.body.aceptadas === 1, r.body);
  ok('Despacho ve la combi en el Poco', deQuien(await unidad('M-01')) === 'poco');

  console.log('\nLA MISMA CUENTA EN UN SEGUNDO TELÉFONO');
  const redmi = await entrar('gordo');
  const wsRedmi = await conectar(redmi);
  ok('al entrar se le dice que la combi la reporta otro aparato suyo',
    ultimoRol(wsRedmi)?.reporting === false && ultimoRol(wsRedmi)?.otroAparato === true, ultimoRol(wsRedmi));
  r = await post('/presencia', redmi, { estado: 'ruta', redeclara: true });
  ok('re-declarar «ruta» no le da la combi', r.body.ignorada === true && r.body.gpsRole === false && r.body.otroAparato === true, r.body);
  r = await post('/presencia', redmi, { estado: 'ruta', motivo: 'auto' });
  ok('la salida automática tampoco', r.body.ignorada === true && r.body.otroAparato === true, r.body);
  r = await gps(redmi, LNG_REDMI);
  ok('sus posiciones no se usan: gpsRole false', r.body.gpsRole === false && r.body.aceptadas === 0, r.body);
  ok('y se le dice por qué', /otro aparato/.test(r.body.motivo || ''), r.body.motivo);
  r = await gps(poco, LNG_POCO);
  ok('el Poco sigue reportando', r.body.gpsRole === true && r.body.aceptadas === 1, r.body);
  ok('y la combi no salta al Redmi', deQuien(await unidad('M-01')) === 'poco');
  r = await post('/presencia', redmi, { estado: 'fuera' });
  ok('SALIR DE RUTA en el Redmi se ignora', r.body.ignorada === true, r.body);
  ok('la combi sigue en el mapa', !!(await unidad('M-01')));
  r = await gps(poco, LNG_POCO);
  ok('y el Poco sigue reportando', r.body.gpsRole === true && r.body.aceptadas === 1, r.body);

  console.log('\nSALIR A RUTA A MANO PASA EL MANDO');
  const wsPoco = await conectar(poco);
  ok('el Poco con la app abierta no recibe aviso mientras reporta', !wsPoco.roles.some(x => x.reporting === false), wsPoco.roles);
  r = await post('/presencia', redmi, { estado: 'ruta' });
  ok('SALIR A RUTA tocado en el Redmi', r.body.ok === true && !r.body.ignorada, r.body);
  await sleep(200);
  ok('a la pantalla del Poco se le dice al toque', ultimoRol(wsPoco)?.reporting === false && ultimoRol(wsPoco)?.otroAparato === true, ultimoRol(wsPoco));
  ok('y al Redmi no', !wsRedmi.roles.slice(1).some(x => x.reporting === false), wsRedmi.roles);
  r = await gps(redmi, LNG_REDMI);
  ok('ahora el Redmi reporta', r.body.gpsRole === true && r.body.aceptadas === 1, r.body);
  r = await gps(poco, LNG_POCO);
  ok('y el Poco recibe gpsRole false', r.body.gpsRole === false && r.body.otroAparato === true, r.body);
  ok('Despacho ve la combi en el Redmi', deQuien(await unidad('M-01')) === 'redmi');
  r = await post('/presencia', poco, { estado: 'ruta' });
  r = await gps(poco, LNG_POCO);
  ok('el Poco lo recupera con SALIR A RUTA', r.body.gpsRole === true, r.body);
  r = await gps(redmi, LNG_REDMI);
  ok('y el Redmi queda callado', r.body.gpsRole === false, r.body);

  console.log('\nEL QUE MANDA SE CALLA');
  await sleep(OLVIDAR + 800);
  r = await gps(redmi, LNG_REDMI);
  ok(`tras ${OLVIDAR / 1000} s sin oír al Poco, el Redmi lo toma solo`, r.body.gpsRole === true && r.body.aceptadas === 1, r.body);
  r = await gps(poco, LNG_POCO);
  ok('y el Poco, si vuelve, ya no', r.body.gpsRole === false, r.body);

  console.log('\nEL QUE MANDA CIERRA LA SESIÓN');
  ok('el Redmi cierra la sesión', (await post('/auth/logout', redmi, {})).status === 200);
  r = await gps(poco, LNG_POCO);
  ok('el Poco reporta enseguida', r.body.gpsRole === true && r.body.aceptadas === 1, r.body);

  console.log('\nPOR EL WEBSOCKET (LA WEB)');
  const web = await entrar('gordo');
  const wsWeb = await conectar(web);
  ok('la web abierta no toma la combi al entrar', ultimoRol(wsWeb)?.reporting === false && ultimoRol(wsWeb)?.otroAparato === true, ultimoRol(wsWeb));
  wsWeb.send(JSON.stringify({ type: 'gps', lat: -15.48, lng: LNG_WEB, speed: 10 }));
  ok('su posición no entra', deQuien(await unidad('M-01')) === 'poco');
  wsWeb.send(JSON.stringify({ type: 'presencia', estado: 'ruta', redeclara: true }));
  await sleep(300);
  ok('ni re-declarando', ultimoRol(wsWeb)?.reporting === false);
  wsWeb.send(JSON.stringify({ type: 'presencia', estado: 'ruta' }));
  await sleep(300);
  ok('SALIR A RUTA en la web sí la toma', ultimoRol(wsWeb)?.reporting === true, ultimoRol(wsWeb));
  wsWeb.send(JSON.stringify({ type: 'gps', lat: -15.48, lng: LNG_WEB, speed: 10 }));
  ok('y su posición entra', deQuien(await unidad('M-01')) === 'web');
  r = await gps(poco, LNG_POCO);
  ok('el Poco queda callado', r.body.gpsRole === false && r.body.otroAparato === true, r.body);
  wsWeb.send(JSON.stringify({ type: 'presencia', estado: 'fuera' }));
  await sleep(300);
  r = await gps(poco, LNG_POCO);
  ok('la web sale de ruta: el Poco vuelve a reportar', r.body.gpsRole === true, r.body);
  wsWeb.close();

  console.log('\nEL RELEVO ENTRE DOS PERSONAS, COMO ANTES');
  const tPedro = await entrar('pedro');
  r = await post('/presencia', tPedro, { estado: 'ruta' });
  r = await gps(tPedro, -70.1500);
  ok('Pedro toma la combi con SALIR A RUTA', r.body.gpsRole === true, r.body);
  r = await gps(poco, LNG_POCO);
  ok('al Gordo se le dice que otro chofer la tomó', r.body.gpsRole === false && !r.body.otroAparato && /Otro chofer/.test(r.body.motivo || ''), r.body);

  console.log('\nOTRA COMBI, OTRA PERSONA: NADA CAMBIA');
  const tAna = await entrar('ana');
  r = await gps(tAna, -70.1200);
  ok('Ana reporta su M-02 sin salir a ruta (cliente viejo)', r.body.gpsRole === true, r.body);

  wsRedmi.close(); wsPoco.close(); desp.close();
  servidor.kill();
  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo bien');
  if (fallas) console.log(log.split('\n').slice(-30).join('\n'));
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error(e); if (servidor) servidor.kill(); process.exit(1); });
