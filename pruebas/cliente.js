// El cliente del protocolo (`app/protocolo/cliente.js`), contra el servidor
// de verdad. Es el módulo que va a usar la app nativa, así que lo que falle
// acá falla arriba de una combi.
//
// Levanta su propio servidor: no depende de que haya uno en 3001.
const RAIZ = require('path').join(__dirname, '..');
const S = __dirname;
const { spawn } = require('child_process');
const WebSocket = require(RAIZ + '/server/node_modules/ws');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');
const { crearCliente } = require(RAIZ + '/app/protocolo/cliente.js');
const fs = require('fs');

const DB = S + '/cliente-test.db';
const P = 3141;
const API = `http://localhost:${P}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : ''));
};

// El mismo anillo que usan los bancos visuales, para que todo el repo hable
// de la misma geografía.
const LAT0 = -15.4904, LNG0 = -70.1333, gr = 1 / 111320;
const anillo = t => ({
  lat: LAT0 + gr * 900 * Math.cos(t * 2 * Math.PI),
  lng: LNG0 + gr * 900 * Math.sin(t * 2 * Math.PI) / Math.cos(LAT0 * Math.PI / 180),
});

let servidor = null;
async function arrancar() {
  servidor = spawn('node', [RAIZ + '/server/index.js'], {
    env: { ...process.env, PORT: String(P), DB_FILE: DB,
           DISPATCH_PASSWORD: 'despacho99', MODO: 'demo', STATE_INTERVAL_MS: '600',
           // Plazos cortos: probar el "sin señal" con los 30 s de producción
           // haría una suite de un minuto para una sola comprobación.
           SIN_SENAL_MS: '2000', OLVIDAR_MS: '60000' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  servidor.stderr.on('data', d => process.stderr.write('[srv] ' + d));
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    try { await fetch(API + '/ping'); return; } catch {}
  }
  throw new Error('el servidor no arrancó');
}

const nuevo = () => crearCliente({ servidor: API, WebSocketImpl: WebSocket });

// Espera a que una condición se cumpla, o se rinde. Las brechas dependen de
// que el servidor emita estado, así que dormir un rato fijo es frágil.
async function hasta(cond, ms = 6000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) { if (cond()) return true; await sleep(120); }
  return false;
}

(async () => {
  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
  await arrancar();

  const despacho = nuevo();
  const d = await despacho.entrar('DESPACHO', 'despacho99');
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + d.token };

  const ida    = Array.from({ length: 30 }, (_, i) => anillo(i / 58));
  const vuelta = Array.from({ length: 30 }, (_, i) => anillo(0.5 + i / 58));
  await fetch(`${API}/admin/routes/R-14/points`, { method: 'PUT', headers: H,
    body: JSON.stringify({ tramos: { ida, vuelta } }) });
  const db = new Database(DB);
  db.prepare("UPDATE routes SET durationMin=50, targetGapMin=2, autoTarget=0 WHERE routeId='R-14'").run();
  db.close();
  const HG = { 'Content-Type': 'application/json',
    Authorization: 'Bearer ' + await require('./gerente.js')(API, DB) };
  for (const [u, n] of [['M-08', 'Rufino Quispe'], ['M-12', 'Elmer Ccama'], ['M-20', 'Ana Colque']]) {
    await fetch(`${API}/admin/users`, { method: 'POST', headers: HG,
      body: JSON.stringify({ unitId: u, name: n, password: 'chofer1234' }) });
  }

  console.log('\nENTRAR');
  const s12 = await nuevo().entrar('M-12', 'chofer1234');
  ok('la sesión trae persona, vehículo y ruta',
     s12.unitId === 'M-12' && s12.vehicleId === 'M-12' && s12.routeId === 'R-14');
  let err = null;
  try { await nuevo().entrar('M-12', 'equivocada'); } catch (e) { err = e; }
  ok('la contraseña mal da 401 y no una excepción cualquiera', err?.status === 401, err?.message);

  console.log('\nCONECTAR');
  const c12 = nuevo();
  await c12.entrar('M-12', 'chofer1234');
  const eventos = [];
  ['rolGps', 'estado', 'geometria', 'historial'].forEach(e => c12.on(e, () => eventos.push(e)));
  c12.conectar(s12.token);
  ok('llega el estado al identificarse', await hasta(() => c12.conectado));
  ok('y también la geometría', await hasta(() => eventos.includes('geometria')), eventos);
  // Entrar no es salir (30/10): el rol de GPS llega al SALIR A RUTA, no al
  // identificarse. La app nativa se conecta en la puerta.
  ok('pero no el rol de GPS: todavía no salió a ruta', !eventos.includes('rolGps') && c12.reportaGps === false, eventos);
  c12.marcarPresencia('ruta');
  ok('al salir a ruta llega el rol de GPS', await hasta(() => eventos.includes('rolGps')), eventos);
  ok('la geometría viene normalizada a {lat,lng}',
     typeof c12.geometria?.tramos?.ida?.[0]?.lat === 'number',
     c12.geometria?.tramos?.ida?.[0]);

  console.log('\nEL ROL DE GPS');
  ok('el chofer que sale primero reporta', c12.reportaGps === true);

  const c20 = nuevo();      // un acompañante en OTRA unidad, para no robar rol
  await c20.entrar('M-20', 'chofer1234');
  c20.conectar((await nuevo().entrar('M-20', 'chofer1234')).token);
  await hasta(() => c20.conectado);

  // La misma cuenta en otro aparato. Entrar no le da el rol (H15, 9/12: los
  // dos teléfonos mandaban y la combi saltaba); SALIR A RUTA en él, sí.
  const relevo = nuevo();
  const sRelevo = await relevo.entrar('M-12', 'chofer1234');
  let perdido = null;
  c12.on('rolGps', r => { if (!r.reporta) perdido = r; });
  relevo.conectar(sRelevo.token);
  await hasta(() => relevo.conectado);
  ok('el otro aparato que entra no se lleva el reporte', relevo.reportaGps === false && c12.reportaGps === true);
  relevo.marcarPresencia('ruta');
  ok('el que sale a ruta después se lleva el reporte', await hasta(() => relevo.reportaGps === true));
  ok('y al anterior se le avisa con motivo', await hasta(() => perdido !== null) && !!perdido.motivo,
     perdido?.motivo);
  // Acá las dos conexiones son de la MISMA cuenta: el motivo tiene que ser
  // el calmo ("tu sesión siguió en otro lado"), no el del relevo real. El
  // cartel de "otro chofer tomó la unidad" apareciéndole al propio chofer
  // en cada reconexión fue un bug de campo, no un caso teórico.
  ok('y como es la misma persona, el motivo no grita «otro chofer»',
     /aparato|dispositivo|pestaña/i.test(perdido?.motivo || '') && !/otro chofer/i.test(perdido?.motivo || ''), perdido?.motivo);
  ok('el relevado deja de creer que reporta', c12.reportaGps === false);
  ok('y su mandarGps se niega en vez de mandar al vacío',
     c12.mandarGps({ lat: LAT0, lng: LNG0 }) === 'sin-rol');
  c12.salir();

  console.log('\nBRECHAS');
  const c08 = nuevo();
  const s08 = await c08.entrar('M-08', 'chofer1234');
  c08.conectar(s08.token);
  await hasta(() => c08.conectado);
  c08.marcarPresencia('ruta');

  // M-08 adelante, el relevo de M-12 atrás, separados 1/25 del anillo.
  const posA = anillo(0.10), posB = anillo(0.06);
  await hasta(() => c08.reportaGps);
  c08.mandarGps({ lat: posA.lat, lng: posA.lng, speed: 24 });
  relevo.mandarGps({ lat: posB.lat, lng: posB.lng, speed: 21 });
  ok('la de atrás ve a la de adelante',
     await hasta(() => relevo.miBrecha().adelante?.unidad === 'M-08'),
     relevo.miBrecha());

  const b = relevo.miBrecha();
  ok('la brecha viene como "MM:SS"', /^\d{2}:\d{2}$/.test(b.adelante?.tiempo || ''), b.adelante);
  ok('y el objetivo de la ruta viaja con ella', b.objetivoMin === 2, b.objetivoMin);

  // Lo que más importa de todo el módulo: sin nadie atrás, null. Ni "00:00",
  // ni un valor de relleno. Es el bug que tuvo la app web.
  ok('sin nadie atrás, el lado viene null y no un tiempo inventado',
     b.atras === null, b.atras);
  ok('y la de adelante tampoco inventa a quién tiene delante',
     c08.miBrecha().adelante === null, c08.miBrecha().adelante);

  ok('la de adelante viene sin marca de sin señal', b.adelante?.sinSenal === false, b.adelante);

  ok('otrasUnidades no me incluye a mí',
     relevo.otrasUnidades().every(u => u.unitId !== 'M-12') &&
     relevo.otrasUnidades().some(u => u.unitId === 'M-08'),
     relevo.otrasUnidades().map(u => u.unitId));
  ok('miUnidad sí soy yo', relevo.miUnidad()?.unitId === 'M-12');

  console.log('\nLA SESIÓN GUARDADA (LA SEGUNDA VEZ QUE SE ABRE LA APP)');
  {
    // El token dura 30 días, así que de la segunda apertura en adelante NADIE
    // llama a `entrar()`: se conecta con la sesión que quedó en el disco. Si
    // el cliente no la recibe, no sabe quién es — y eso NO da ningún error:
    // el HUD dice "sin nadie" para siempre, los mensajes propios del chat se
    // ven como ajenos, y en el mapa ninguna unidad es "yo", así que el chofer
    // no se ve a sí mismo y CENTRARME no tiene a dónde ir.
    const guardada = await nuevo().entrar('M-08', 'chofer1234');

    // Así es como se reabre la app: cliente NUEVO, sin entrar, con lo del disco.
    const reabierto = nuevo();
    reabierto.conectar(guardada.token, guardada);
    ok('conecta con la sesión guardada', await hasta(() => reabierto.conectado));
    ok('y sabe quién es', reabierto.sesion?.vehicleId === 'M-08', reabierto.sesion?.vehicleId);
    ok('así que se encuentra a sí mismo en el estado',
       await hasta(() => reabierto.miUnidad() !== null), reabierto.miUnidad()?.unitId);
    ok('y su brecha no es la de un desconocido',
       reabierto.miBrecha().objetivoMin !== null, reabierto.miBrecha());
    reabierto.salir();

    // Y sin la sesión, que es como estaba: conecta igual, recibe estado
    // igual, y NO se encuentra. Ésta es la trampa, escrita.
    const ciego = nuevo();
    ciego.conectar(guardada.token);
    ok('sin la sesión igual conecta (por eso no se notaba)',
       await hasta(() => ciego.conectado));
    ok('recibe el estado con las unidades adentro',
       await hasta(() => (ciego.estado?.units || []).length > 0),
       (ciego.estado?.units || []).length);
    ok('pero NO se encuentra a sí mismo', ciego.miUnidad() === null, ciego.miUnidad());
    ok('y las otras unidades le parecen todas ajenas, incluida la suya',
       ciego.otrasUnidades().some(u => u.unitId === 'M-08'),
       ciego.otrasUnidades().map(u => u.unitId));
    ciego.salir();
  }

  console.log('\nCUANDO EL DE ADELANTE SE QUEDA SIN SEÑAL');
  // M-08 deja de reportar; el relevo (M-12) sigue quieto donde estaba. Los
  // tres estados de un lado tienen que quedar distinguibles: hay alguien y
  // sé a cuánto / hay alguien y no sé / no hay nadie.
  const sostener = setInterval(() => relevo.mandarGps({ lat: posB.lat, lng: posB.lng, speed: 21 }), 1500);
  ok('el lado pasa a sin señal, no a vacío',
     await hasta(() => relevo.miBrecha().adelante?.sinSenal === true, 9000),
     relevo.miBrecha().adelante);
  const sinSenal = relevo.miBrecha().adelante;
  ok('y conserva a quién tiene adelante', sinSenal?.unidad === 'M-08', sinSenal);
  ok('pero sin tiempo, que es lo que no se sabe', sinSenal?.tiempo === null, sinSenal);
  ok('"sin señal" y "no hay nadie" NO se confunden',
     relevo.miBrecha().atras === null && sinSenal !== null,
     { adelante: sinSenal, atras: relevo.miBrecha().atras });
  clearInterval(sostener);

  console.log('\nEL FRENO DE CADENCIA');
  // El servidor descarta en silencio pasado el cupo: el cliente cree que
  // mandó. El freno existe para que eso no pase nunca sin enterarse.
  const frenado = nuevo();
  const sf = await frenado.entrar('M-20', 'chofer1234');
  frenado.conectar(sf.token);
  await hasta(() => frenado.conectado);
  frenado.marcarPresencia('ruta');
  await hasta(() => frenado.reportaGps);
  let rechazos = 0, aceptados = 0;
  for (let i = 0; i < 60; i++) {
    const r = frenado.mandarGps({ lat: posB.lat, lng: posB.lng, speed: 10 });
    if (r === 'cupo') rechazos++; else if (r === null) aceptados++;
  }
  ok('frena antes del cupo del servidor (40/min)', aceptados <= 35 && aceptados > 0, { aceptados, rechazos });
  ok('y dice que fue por cupo, no en silencio', rechazos > 0, rechazos);
  frenado.salir();

  console.log('\nCHAT Y SOS');
  const recibidos = [];
  c08.on('chat', m => recibidos.push(m));
  relevo.mandarChat('probando el grupo');
  ok('el mensaje de grupo llega a la otra unidad',
     await hasta(() => recibidos.some(m => m.text === 'probando el grupo')),
     recibidos.map(m => m.text));

  const privados = [];
  c08.on('chat', m => { if (m.toVehicleId) privados.push(m); });
  relevo.mandarChat('esto es para Despacho', { privado: true });
  await sleep(900);
  ok('el privado NO le llega a otra unidad', privados.length === 0, privados);

  const sos = [];
  c08.on('sos', a => sos.push(a));
  const rSos = await relevo.mandarSos({ lat: posB.lat, lng: posB.lng });
  ok('el SOS llega a la ruta con quién lo mandó',
     await hasta(() => sos.some(a => a.vehicleId === 'M-12')), sos);
  ok('y `mandarSos` recién resuelve con el ECO: llegó, por el socket, con su id',
     rSos && rSos.ok === true && rSos.via === 'ws' && Number.isInteger(rSos.sosId), rSos);
  // Y el tipo, por el mismo socket, también se da por salido recién con SU
  // eco (repaso del 21/9): un socket abierto no es un socket vivo, y darlo
  // por salido al escribir era perder «accidente» en silencio.
  {
    const t0 = Date.now();
    const rt = await relevo.marcarTipoSos('accidente');
    ok('el tipo por el socket sale y resuelve con el eco, rápido',
       rt === null && Date.now() - t0 < 3000, { rt, ms: Date.now() - t0 });
    ok('y queda contra ese disparo',
       new Database(DB, { readonly: true })
         .prepare('SELECT sosTipo FROM messages WHERE id = ?').get(rSos.sosId)?.sosTipo === 'accidente');
  }

  console.log('\nEL SOS SIN SOCKET SALE POR HTTP');
  // De la revisión del 8/9 (A1): con el socket muerto (pantalla recién
  // desbloqueada, reintento esperando), deslizar no mandaba nada y la
  // pantalla decía «ALERTA ENVIADA». Ahora sale por `POST /sos` y la
  // respuesta es el eco.
  {
    const solo = nuevo();
    const ss = await solo.entrar('M-20', 'chofer1234');
    // Ni se conecta: no hay socket
    const propios = [];
    solo.on('sos', a => propios.push(a));
    const antes = sos.length;
    const r = await solo.mandarSos({ lat: posB.lat, lng: posB.lng });
    ok('sin socket, resuelve ok por HTTP con el id', r.ok === true && r.via === 'http' && Number.isInteger(r.sosId), r);
    ok('la ruta lo recibe igual', await hasta(() => sos.length > antes && sos.at(-1).unitId === 'M-20'), sos.at(-1));
    ok('y el cliente emite el eco él mismo, para que la pantalla abra el «¿qué pasó?»',
       propios.length === 1 && propios[0].sosId === r.sosId, propios);
    // Y el TIPO también sale sin socket (revisión del 10/9, C8): antes se
    // mandaba sólo por el WebSocket y devolvía 'sin-conexion' —justo en el
    // escenario para el que existe el SOS por HTTP—, así que Despacho veía
    // la emergencia sin saber si buscaba una ambulancia o una grúa.
    ok('y con ese id el tipo SALE, por HTTP y sin socket ninguno',
       (await solo.marcarTipoSos('mecanica')) === null);
    ok('y queda guardado contra ESE disparo',
       new Database(DB, { readonly: true })
         .prepare('SELECT sosTipo FROM messages WHERE id = ?').get(r.sosId)?.sosTipo === 'mecanica');
    // Sin ningún SOS propio anotado no hay nada que calificar, y se dice
    ok('sin SOS propio, dice sin-sos en vez de mandar cualquier cosa',
       (await nuevo().marcarTipoSos('mecanica')) === 'sin-sos');
    ok('la presencia sin socket también se puede ESPERAR: «fuera» por HTTP contesta',
       (await solo.marcarPresencia('fuera')) === true);
    // Cerrar sesión de verdad: el token muere en el servidor
    ok('cerrarSesion() revoca el token en el servidor', (await solo.cerrarSesion()) === true);
    const muerto = await fetch(`${API}/sos`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ss.token }, body: '{}' });
    ok('y después de eso el token ya no vale', muerto.status === 401, muerto.status);
    const otra = nuevo();
    ok('sin sesión, mandarSos dice que no salió en vez de mentir',
       (await otra.mandarSos({})).ok === false);
  }

  console.log('\nLA COMBI EN LA PUERTA (habilitaciones, 30/10)');
  {
    // Un suplente de M-08 a quien Despacho le habilita también M-12, que
    // maneja Elmer (el relevo de arriba sigue conectado y reportando)
    await fetch(`${API}/admin/users`, { method: 'POST', headers: HG,
      body: JSON.stringify({ unitId: 'SUP-1', name: 'Rubén Suplente', vehicleId: 'M-08', password: 'chofer1234' }) });
    await fetch(`${API}/admin/users/SUP-1/combis`, { method: 'POST', headers: H,
      body: JSON.stringify({ combis: ['M-08', 'M-12'] }) });
    const sup = nuevo();
    const sSup = await sup.entrar('SUP-1', 'chofer1234');
    sup.conectar(sSup.token, sSup);
    await hasta(() => sup.conectado);
    const lista = await sup.misCombis();
    const m12 = (lista.combis || []).find(c => c.vehicleId === 'M-12');
    ok('misCombis trae las dos, con la de hoy primero', lista.actual === 'M-08' && lista.combis[0].vehicleId === 'M-08' && !!m12,
       lista.combis.map(c => c.vehicleId));
    ok('y dice quién maneja la otra', m12?.estado === 'ocupada' && m12?.quien === 'Elmer Ccama', m12);
    let combiEv = null;
    sup.on('combi', m => { combiEv = m; });
    const r = await sup.elegirCombi('M-12');
    ok('elegirCombi cambia la combi de hoy', r.vehicleId === 'M-12' && sup.sesion.vehicleId === 'M-12', r);
    ok('y el socket avisa con «combi»', await hasta(() => combiEv?.vehicleId === 'M-12'), combiEv);
    ok('elegir no toma nada: sigue reportando el de M-12', relevo.reportaGps === true);
    let err = null;
    try { await sup.elegirCombi('M-20'); } catch (e) { err = e; }
    ok('una que no tiene habilitada: tira con el motivo del servidor', err?.status === 404 && /habilitada/.test(err.message), err?.message);
    sup.salir();
  }

  console.log('\nCAÍDAS');
  const caido = nuevo();
  const sc = await caido.entrar('M-20', 'chofer1234');
  let bajo = false;
  caido.on('conexion', c => { if (!c.conectado) bajo = true; });
  caido.conectar(sc.token);
  await hasta(() => caido.conectado);
  ok('al cortarse, deja de creer que reporta GPS',
     (caido.salir(), caido.reportaGps === false));

  const malo = nuevo();
  let authErr = null;
  malo.on('authError', e => { authErr = e; });
  malo.conectar('token-que-no-existe');
  ok('un token inválido da authError y no reintenta', await hasta(() => authErr !== null), authErr);

  [c08, c20, relevo, malo].forEach(c => { try { c.salir(); } catch {} });
  console.log(fallas === 0 ? '\nTODO EN ORDEN' : `\n${fallas} FALLAS`);
  if (servidor) servidor.kill();
  await sleep(300);
  process.exit(fallas ? 1 : 0);
})().catch(e => {
  console.error('LA SUITE SE CAYÓ:', e.stack);
  if (servidor) servidor.kill();
  process.exit(1);
});
