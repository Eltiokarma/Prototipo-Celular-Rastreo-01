// Lo que escribe Despacho llega al chofer con la pantalla apagada (9/12).
//
// En la prueba del 3/12 Despacho le escribió en privado al chofer y el
// teléfono no avisó nada: con la pantalla apagada el socket muere y el chat
// no llega. Ahora la respuesta de POST /gps —el único canal que queda— trae
// lo nuevo de Despacho (`despacho`), y la app lo avisa con una notificación.
//
// Lo que se prueba:
//   - con `vistoHasta: 0` sólo se dice dónde está el último, sin nada viejo;
//   - después llega lo de Despacho al chofer: su privado personal, el de su
//     combi y el canal de la ruta, en orden y con a quién iba;
//   - no llega lo que escriben los choferes, ni el privado de OTRA persona o
//     de OTRA combi, ni lo de otra ruta;
//   - una nota de voz llega como «Nota de voz» (sin el audio);
//   - lo ya visto no vuelve;
//   - la app de antes (sin `vistoHasta`) no recibe nada nuevo en la respuesta;
//   - la app avisa con su tono, y con la notificación sólo con la app atrás.
const RAIZ = require('path').join(__dirname, '..');
const S = __dirname;
const { spawn } = require('child_process');
const WebSocket = require(RAIZ + '/server/node_modules/ws');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');
const fs = require('fs');

const DB = S + '/despacho-escribe.db';
const P = 3254;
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
    env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo', STATE_INTERVAL_MS: '300' },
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
let paso = 0;
const gps = (token, extra = {}) => post('/gps', token, {
  presencia: 'ruta', posiciones: [{ lat: -15.49 + (++paso) * 0.0001, lng: -70.133, speed: 20, timestamp: Date.now() }], ...extra,
});
async function conectar(token, extra = {}) {
  const ws = new WebSocket(`ws://localhost:${P}`);
  await new Promise(r => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'identify', token, ...extra }));
  await sleep(350);
  return ws;
}
const escribir = (ws, m) => ws.send(JSON.stringify({ type: 'chat', timestamp: Date.now(), ...m }));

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
  for (const [u, n, v, rol] of [['gordo', 'El Gordo', 'M-01'], ['rosa', 'Rosa', 'M-01', 'collector'], ['ana', 'Ana', 'M-02']]) {
    const a = await post('/admin/users', D, { unitId: u, name: n, vehicleId: v, password: 'clave12345', personRole: rol || 'driver' });
    if (a.status !== 200) throw new Error(`alta de ${u}: ${JSON.stringify(a.body)}`);
  }
  const wsD = await conectar(D, { watch: 'R-14' });
  const gordo = await entrar('gordo');
  const ana = await entrar('ana');
  const wsAna = await conectar(ana);
  await post('/presencia', gordo, { estado: 'ruta' });

  console.log('\nRECIÉN ARRANCADA, LA APP SÓLO APRENDE DÓNDE ESTÁ EL ÚLTIMO');
  escribir(wsD, { text: 'mensaje viejo a la ruta' });
  await sleep(300);
  let r = await gps(gordo, { vistoHasta: 0 });
  ok('con vistoHasta 0 viene `despacho` con el último id', Number.isInteger(r.body.despacho?.hasta) && r.body.despacho.hasta > 0, r.body.despacho);
  ok('y sin nada que avisar (lo viejo no se avisa)', Array.isArray(r.body.despacho?.nuevos) && r.body.despacho.nuevos.length === 0, r.body.despacho);
  let visto = r.body.despacho.hasta;
  r = await gps(gordo, { vistoHasta: visto });
  ok('sin nada nuevo, la lista vacía', r.body.despacho?.nuevos?.length === 0 && r.body.despacho.hasta === visto, r.body.despacho);

  console.log('\nDESPACHO ESCRIBE');
  escribir(wsD, { text: 'Gordo, pasa por la base', toPerson: 'gordo' });
  await sleep(150);
  escribir(wsD, { text: 'M-01: revisa la llanta', to: 'M-01' });
  await sleep(150);
  escribir(wsD, { text: 'Desvío por obra en la Av. Circunvalación' });
  await sleep(150);
  // Lo que no es para él
  escribir(wsD, { text: 'Ana, a la base', toPerson: 'ana' });
  escribir(wsD, { text: 'M-02: tu llanta', to: 'M-02' });
  escribir(wsAna, { text: 'yo soy Ana, escribiendo en la ruta' });
  await sleep(400);
  r = await gps(gordo, { vistoHasta: visto });
  const n = r.body.despacho?.nuevos || [];
  ok('llegan tres', n.length === 3, n);
  ok('en orden, con a quién iba', n.map(x => x.a).join(',') === 'ti,combi,ruta', n.map(x => x.a));
  ok('y con el texto', n[0]?.texto === 'Gordo, pasa por la base' && /Circunvalación/.test(n[2]?.texto || ''), n.map(x => x.texto));
  ok('no llega el privado de Ana, ni el de M-02, ni lo que escribe Ana',
    !n.some(x => /Ana|M-02|yo soy/.test(x.texto)), n.map(x => x.texto));
  ok('el cursor avanza hasta el último mensaje', r.body.despacho.hasta > visto, r.body.despacho);
  visto = r.body.despacho.hasta;
  r = await gps(gordo, { vistoHasta: visto });
  ok('lo ya visto no vuelve', r.body.despacho?.nuevos?.length === 0, r.body.despacho);

  console.log('\nLA NOTA DE VOZ, SIN EL AUDIO');
  wsD.send(JSON.stringify({ type: 'voice', data: 'data:audio/m4a;base64,AAAA', duration: 3, toPerson: 'gordo', timestamp: Date.now() }));
  await sleep(400);
  r = await gps(gordo, { vistoHasta: visto });
  ok('llega como «Nota de voz»', r.body.despacho?.nuevos?.length === 1 && r.body.despacho.nuevos[0].texto === 'Nota de voz', r.body.despacho);
  ok('y no trae el audio', !JSON.stringify(r.body.despacho || {}).includes('base64'));
  visto = r.body.despacho.hasta;

  console.log('\nLA APP DE ANTES');
  escribir(wsD, { text: 'otro a la ruta' });
  await sleep(300);
  r = await gps(gordo);
  ok('sin vistoHasta no viene `despacho`', r.status === 200 && !('despacho' in r.body), Object.keys(r.body));
  r = await gps(gordo, { vistoHasta: 'abc' });
  ok('ni con un vistoHasta que no es un número', r.status === 200 && !('despacho' in r.body), Object.keys(r.body));

  console.log('\nLA APP');
  const servicio = fs.readFileSync(RAIZ + '/app/gps/servicio.js', 'utf8');
  const notif = fs.readFileSync(RAIZ + '/app/notificacion.js', 'utf8');
  ok('manda vistoHasta en cada POST /gps', /grabando:[^\n]*\n\s*vistoHasta,/.test(servicio));
  const bloqueAviso = (servicio.match(/vistoHasta > 0 && nuevos\.length\) \{([\s\S]*?)\n        \}/) || [])[1] || '';
  ok('avisa si ya sabía dónde estaba: como eligió el chofer, y la notificación sólo con la app atrás',
    /avisar\('despacho'\)/.test(bloqueAviso) && /if \(AppState\.currentState !== 'active'\) notificarDespacho/.test(bloqueAviso));
  // Qué suena y qué vibra en cada modo, en `sonidos.js` (prueba `sonidos`).
  // Acá, que la vibración no volvió al canal ni quedó suelta (sexta ronda, 4.9)
  ok('la vibración la pone `avisar`, no una llamada suelta que ignore el modo',
    !/Vibration/.test(servicio.replace(/^\s*\/\/.*$/gm, '')) && /import \{ avisar \} from '\.\.\/sonidos\.js'/.test(servicio));
  ok('y al cerrar sesión el cursor vuelve a 0', /export function limpiarSesion\(\) \{\s*vaciarCola\(\);\s*vistoHasta = 0;/.test(servicio));
  ok('y su propio identificador: no pisa la brecha', /identifier: ID_DESPACHO/.test(notif) && /const ID_DESPACHO = 'despacho-escribio'/.test(notif));

  console.log('\nLA NOTIFICACIÓN, CON UN ANDROID SIMULADO (sexta ronda, 10/12)');
  {
    const fuente = notif.replace(/^import .*$/gm, '').replace(/^export (async function|function|const)/gm, '$1');
    const hud = require(RAIZ + '/app/hud.js');
    const canales = {}, borrados = [], programadas = [];
    let escucha = null, ultima = null, limpiada = 0;
    const Notifications = {
      AndroidImportance: { LOW: 2, HIGH: 4 },
      setNotificationHandler() {},
      setNotificationChannelAsync: async (id, cfg) => { canales[id] = cfg; },
      deleteNotificationChannelAsync: async (id) => { borrados.push(id); },
      getPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
      requestPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
      scheduleNotificationAsync: async (n) => { programadas.push(n); },
      cancelScheduledNotificationAsync: async () => {}, dismissNotificationAsync: async () => {},
      addNotificationResponseReceivedListener: (f) => { escucha = f; return { remove() { escucha = null; } }; },
      getLastNotificationResponseAsync: async () => ultima,
      clearLastNotificationResponseAsync: async () => { limpiada++; ultima = null; },
    };
    const m = new Function('Notifications', 'avisoDesdeRespuesta', 'avisoSinSenal',
      fuente + '\nreturn { notificarDespacho, alTocarDespacho };')(Notifications, hud.avisoDesdeRespuesta, hud.avisoSinSenal);
    await m.notificarDespacho([{ a: 'ti', texto: 'pasa por la oficina' }]);
    const cfg = canales['despacho-mensaje'];
    ok('canal nuevo, que salta, sin sonido y sin vibrar (vibra la app)',
      cfg && cfg.importance === 4 && cfg.sound === null && cfg.enableVibrate === false, canales);
    ok('y los canales de antes se borran', borrados.includes('despacho') && borrados.includes('despacho-aviso'), borrados);
    ok('la de un privado lleva al chat PERSONAL', programadas[0]?.content?.data?.chat === 'personal', programadas[0]?.content);
    await m.notificarDespacho([{ a: 'combi', texto: 'a' }]);
    await m.notificarDespacho([{ a: 'ruta', texto: 'b' }]);
    ok('la de la combi, a COMBI; la de la ruta, a RUTA',
      programadas[1]?.content?.data?.chat === 'directo' && programadas[2]?.content?.data?.chat === 'grupo');
    ok('los canales viejos se borran una sola vez', borrados.length === 2, borrados);

    const tocada = (identifier, chat) => ({ notification: { request: { identifier, content: { data: chat ? { chat } : {} } } } });
    const abiertos = [];
    ultima = tocada('despacho-escribio', 'directo');      // el toque levantó la app
    const soltar = m.alTocarDespacho((c) => abiertos.push(c));
    await sleep(20);
    ok('con la app levantada por el toque, abre el chat de la notificación', abiertos.join() === 'directo', abiertos);
    ok('y borra ese toque, para no reabrirlo en el próximo arranque', limpiada === 1 && ultima === null, limpiada);
    escucha(tocada('brecha-viva'));
    ok('tocar la de la brecha no abre el chat', abiertos.length === 1, abiertos);
    escucha(tocada('despacho-escribio', 'personal'));
    escucha(tocada('despacho-escribio', 'cualquiera'));
    ok('con la app abierta también: PERSONAL, y uno desconocido va a RUTA', abiertos.join() === 'directo,personal,grupo', abiertos);
    soltar();
    ok('y se puede dejar de escuchar', escucha === null);
  }

  console.log('\nLA APP ABRE EL CHAT Y LA PUERTA NO DICE «SIN SEÑAL»');
  const app = fs.readFileSync(RAIZ + '/app/App.js', 'utf8');
  ok('App escucha el toque y abre el chat cuando ya hay sesión',
    /alTocarDespacho\(\(cual\) => setChatPedido/.test(app)
    && /if \(!chatPedido \|\| !sesion\) return;[\s\S]{0,200}setCanal\(cual\);\s*setPantalla\('chat'\);/.test(app));
  ok('en la puerta nunca «Sin señal»: el reloj dice cómo está el GPS (sexta ronda, observaciones)',
    /const enLaPuertaSinGps = presencia === 'fuera' && rol !== 'collector';/.test(app)
    && /enLaPuertaSinGps\s*\?\s*\(conectado \? null : \{ texto: '○ Sin conexión'/.test(app)
    && /'GPS listo' : 'GPS no listo'/.test(fs.readFileSync(RAIZ + '/app/reloj.js', 'utf8')));

  wsD.close(); wsAna.close();
  servidor.kill();
  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo bien');
  if (fallas) console.log(log.split('\n').slice(-30).join('\n'));
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error(e); if (servidor) servidor.kill(); process.exit(1); });
