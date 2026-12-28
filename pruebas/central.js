// El portal de la central: quién entra, qué ve y qué no puede hacer.
//
// Lo que se defiende: los tres mundos no se tocan (la clave del creador, la
// cuenta de una cooperativa y la de un trabajador no sirven una en la puerta
// de la otra), el tablero da CONTEOS y nunca un chofer ni dónde está, lo
// interno no se le filtra a la cooperativa por su propia auditoría, y un
// aviso o un parte mandado dos veces no sale dos veces.
const RAIZ = require('path').join(__dirname, '..');
const { spawn } = require('child_process');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');
const fs = require('fs');
const P = 3196, API = `http://localhost:${P}`, DB = __dirname + '/central-test.db';
const CREADOR = 'clave-larga-del-creador';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : ''));
};
let servidor = null;
async function arrancar(env = {}) {
  servidor = spawn('node', [RAIZ + '/server/index.js'], { env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo', CREATOR_PASSWORD: CREADOR, CENTRAL_HISTORIA_MS: '0', ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  servidor.stderr.on('data', d => process.stderr.write('[srv] ' + d));
  for (let i = 0; i < 80; i++) { await sleep(250); try { await fetch(API + '/ping'); return; } catch {} }
  throw new Error('el servidor no arrancó');
}
const parar = async () => { const s = servidor; const fin = new Promise(r => s.on('exit', r)); s.kill(); await fin; };
const pedir = async (ruta, { m, token, ck, c, tipo, envio } = {}) => {
  const r = await fetch(API + ruta, { method: m || (c ? 'POST' : 'GET'), body: c ? (typeof c === 'string' ? c : JSON.stringify(c)) : undefined, redirect: 'manual',
    headers: { ...(c ? { 'Content-Type': tipo || 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(ck ? { Cookie: ck } : {}), ...(envio ? { 'X-Envio': envio } : {}) } });
  const texto = await r.text(); let body = null; try { body = JSON.parse(texto); } catch {}
  return { s: r.status, b: body || {}, texto, set: r.headers.get('set-cookie') || '', cache: r.headers.get('cache-control') };
};
const limpiar = () => { for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} } };

(async () => {
  limpiar(); await arrancar();
  let cr = (await pedir('/creador/login', { c: { password: CREADOR } })).b.token;
  const cuenta = (c) => pedir('/creador/equipo', { token: cr, c });

  console.log('\nLAS CUENTAS LAS DA EL CREADOR');
  ok('sin la llave del creador no se crea nadie', (await pedir('/creador/equipo', { c: { usuario: 'x', nombre: 'X', rol: 'equipo', clave: 'clave-larga-1' } })).s === 401);
  ok('una clave corta no pasa', (await cuenta({ usuario: 'ana', nombre: 'Ana', rol: 'equipo', clave: '123' })).s === 400);
  ok('una clave que prueba cualquiera, o el propio usuario, tampoco', (await cuenta({ usuario: 'ana', nombre: 'Ana', rol: 'equipo', clave: '12345678' })).s === 400
    && (await cuenta({ usuario: 'ana', nombre: 'Ana', rol: 'equipo', clave: 'demo-central-2026' })).s === 400 && (await cuenta({ usuario: 'ana-maria', nombre: 'Ana', rol: 'equipo', clave: 'Ana-Maria' })).s === 400);
  ok('un rol inventado no pasa', (await cuenta({ usuario: 'ana', nombre: 'Ana', rol: 'jefe', clave: 'clave-larga-1' })).s === 400);
  ok('un nombre reservado no pasa', (await cuenta({ usuario: 'CREADOR', nombre: 'Yo', rol: 'equipo', clave: 'clave-larga-1' })).s === 400);
  await cuenta({ usuario: 'jefa', nombre: 'La Jefa', rol: 'direccion', clave: 'clave-larga-0' });
  const alta = await cuenta({ usuario: 'ana', nombre: 'Ana', rol: 'equipo', clave: 'clave-larga-1' });
  await cuenta({ usuario: 'beto', nombre: 'Beto', rol: 'equipo', clave: 'clave-larga-2', puedeAvisar: true });
  ok('se crean, y la clave no vuelve ni cifrada', alta.s === 200 && !/clave-larga|passHash/.test(alta.texto) && !/passHash/.test((await pedir('/creador/equipo', { token: cr })).texto));

  console.log('\nLA PUERTA');
  const entrar = async (usuario, clave) => { const r = await pedir('/central/login', { c: { usuario, clave } }); return { ...r, ck: r.set.split(';')[0] }; };
  const mala = await entrar('ana', 'no-es-esta'), nadie = await entrar('nadie', 'no-es-esta');
  ok('mala clave y usuario que no existe contestan lo mismo', mala.s === 401 && nadie.s === 401 && mala.texto === nadie.texto);
  const raro = await Promise.race([pedir('/central/login', { c: { usuario: { toString: 1 }, clave: ['x'] } }), sleep(4000).then(() => ({ s: 'colgado' }))]);
  ok('un pedido malformado se contesta, no queda colgado', raro.s === 401, raro.s);
  const jefa = await entrar('jefa', 'clave-larga-0'), ana = await entrar('ana', 'clave-larga-1'), beto = await entrar('beto', 'clave-larga-2');
  ok('la sesión va en una cookie que la página no puede leer', /HttpOnly/.test(ana.set) && /SameSite=Strict/.test(ana.set) && /Path=\/central/.test(ana.set), ana.set.replace(/=[0-9a-f]{20,}/, '=…'));
  ok('y no viaja en el cuerpo', !ana.texto.includes(ana.ck.split('=')[1]));
  const db = new Database(DB); db.pragma('busy_timeout = 4000');
  ok('en la base queda la huella, no el token', !JSON.stringify(db.prepare('SELECT * FROM central_sesiones').all()).includes(ana.ck.split('=')[1]));
  const rutas = ['/yo', '/tablero', '/rutas/R-14', '/senal', '/senal/R-14', '/partes', '/partes/borrador', '/asuntos', '/clientes', '/clientes/1', '/mensajes'];
  const sin = await Promise.all(rutas.map(r => pedir('/central' + r)));
  ok('sin sesión no se lee nada', sin.every(r => r.s === 401), sin.map(r => r.s));
  const con = await Promise.all(rutas.map(r => pedir('/central' + r, { ck: ana.ck })));
  ok('con sesión sí, y nada queda en caché', con.every(r => r.s === 200 && r.cache === 'no-store'), con.map(r => r.s));
  ok('un formulario de otra página no entra', (await pedir('/central/asuntos', { ck: ana.ck, c: 'titulo=hola', tipo: 'application/x-www-form-urlencoded' })).s === 415);

  console.log('\nLOS TRES MUNDOS NO SE TOCAN');
  const desp = (await pedir('/auth/login', { c: { user: 'DESPACHO', password: 'despacho99' } })).b.token, tokAna = ana.ck.split('=')[1];
  ok('la clave del creador no abre la central', (await pedir('/central/tablero', { token: cr })).s === 401);
  ok('ni la cuenta de Despacho', (await pedir('/central/tablero', { token: desp, ck: 'central_sesion=' + desp })).s === 401);
  ok('la sesión de la central no abre el creador', (await pedir('/creador/empresas', { token: tokAna, ck: ana.ck })).s === 401);
  ok('ni Despacho', (await pedir('/admin/users', { token: tokAna, ck: ana.ck })).s === 401 && (await pedir('/admin/audit', { token: tokAna })).s === 401);

  console.log('\nEL TABLERO CUENTA, NO SEÑALA');
  const base = db.prepare('SELECT companyId FROM companies LIMIT 1').get().companyId;
  await pedir(`/creador/empresas/${base}/rutas/R-14/recorrido`, { m: 'PUT', token: cr, c: { tramos: { ida: Array.from({ length: 30 }, (_, i) => ({ lat: -15.50 + i * 0.001, lng: -70.13 })), vuelta: Array.from({ length: 30 }, (_, i) => ({ lat: -15.47 - i * 0.001, lng: -70.128 })) } } });
  const { hashPassword } = require(RAIZ + '/server/base.js');
  db.prepare("INSERT INTO vehicles (vehicleId, label, routeId, createdAt, companyId) VALUES ('ZZ-77', 'Z9Z-999', 'R-14', ?, ?)").run(Date.now(), base);
  db.prepare("INSERT INTO users (unitId, driverName, name, role, passHash, createdAt, routeId, companyId, vehicleId) VALUES ('ch-secreto','Fulano Privado','Fulano Privado','driver',?,?,'R-14',?,'ZZ-77')").run(hashPassword('chofer-1234'), Date.now(), base);
  const ch = (await pedir('/auth/login', { c: { user: 'ch-secreto', password: 'chofer-1234' } })).b.token;
  for (let i = 0; i < 3; i++) { await pedir('/gps', { token: ch, c: { presencia: 'ruta', posiciones: [{ lat: -15.49 + i * 0.0002, lng: -70.13, speed: 20 + i, precision: 8, timestamp: Date.now() }] } }); await sleep(700); }
  db.prepare("INSERT INTO messages (kind, unitId, driverName, routeId, vehicleId, lat, lng, timestamp) VALUES ('sos','ch-secreto','Fulano Privado','R-14','ZZ-77',-15.4901,-70.1302,?)").run(Date.now());
  await sleep(4200);
  const tab = await pedir('/central/tablero', { ck: jefa.ck }), ficha = await pedir('/central/rutas/R-14', { ck: jefa.ck });
  const r14 = tab.b.rutas.find(r => r.routeId === 'R-14');
  ok('ve la combi en ruta', r14.vivo.enRuta === 1 && r14.vivo.flota === 1, r14.vivo);
  ok('el SOS sale primero, en rojo', tab.b.atencion[0].tipo === 'sos' && tab.b.atencion[0].nivel === 1);
  const todo = tab.texto + ficha.texto + (await pedir('/central/partes/borrador', { ck: ana.ck })).texto + (await pedir('/central/clientes/1', { ck: ana.ck })).texto;
  ok('sin nombre, usuario, combi, placa ni coordenadas en ningún lado', !/Fulano|secreto|ZZ-77|Z9Z|-15\.4|-70\.1/.test(todo));

  console.log('\nLA SEÑAL DICE LA CALLE, NO LA COMBI');
  // Diez cortes de cinco combis en el mismo lugar, 22 m al costado del trazado;
  // y uno suelto de la combi secreta en otro
  const hueco = db.prepare(`INSERT INTO huecos (vehicleId, routeId, companyId, startedAt, endedAt, durationSec, latDesde, lngDesde, progresoDesde, latHasta, lngHasta, progresoHasta, presencia, recuperadas, cierre)
    VALUES (?, 'R-14', ?, ?, ?, 77, ?, -70.1302, ?, ?, -70.1302, ?, 'ruta', ?, 'volvio')`);
  const largoIda = 29 * 111.32, circuito = 2 * largoIda, lunes = require(RAIZ + '/server/senal.js').desdeCuando();
  const cortar = (v, dia, m, rec = 5) => { const lat = -15.50 + m / 111320, t = lunes + dia * 86400_000 + 36e5 + 12345; hueco.run(v, base, t, t + 77_000, lat, m / circuito, lat, m / circuito, rec); };
  for (let i = 0; i < 10; i++) cortar(i % 5 ? 'XX-0' + i % 5 : 'ZZ-77', i % 4, 1010 + i);
  cortar('ZZ-77', 5, 2210); cortar('ZZ-77', 6, 2610, 0);
  await parar(); await arrancar(); cr = (await pedir('/creador/login', { c: { password: CREADOR } })).b.token;
  const lista = await pedir('/central/senal', { ck: ana.ck }), sen = await pedir('/central/senal/R-14', { ck: ana.ck });
  ok('los de red y los sin confirmar van aparte', sen.b.cortes === 11 && sen.b.sinConfirmar === 1, [sen.b.cortes, sen.b.sinConfirmar]);
  ok('el lugar que se repite sale con su tramo y a cuántas combis', sen.b.tramos.length === 1 && sen.b.tramos[0].desdeM === 1000 && sen.b.tramos[0].combis === 5, sen.b.tramos[0] && [sen.b.tramos[0].desdeM, sen.b.tramos[0].hastaM, sen.b.tramos[0].combis]);
  ok('el suelto se cuenta, y no se dice dónde fue', sen.b.enTramos === 10);
  ok('sin nombre, combi ni placa', !/Fulano|secreto|ZZ-77|XX-0|Z9Z/.test(lista.texto + sen.texto));
  ok('sin la hora de ningún corte', !db.prepare('SELECT startedAt t, endedAt f FROM huecos').all().some(h => (lista.texto + sen.texto).includes(String(h.t)) || (h.f && sen.texto.includes(String(h.f)))));
  const puntos = [...sen.b.recorrido.ida, ...sen.b.recorrido.vuelta, ...sen.b.tramos.flatMap(t => [...t.linea, [t.medio.lat, t.medio.lng]])];
  ok('y todo punto es del recorrido, ninguno de una combi', puntos.length > 60 && puntos.every(([, lng]) => lng === -70.13 || lng === -70.128), puntos.length);
  ok('una ruta que no existe es 404', (await pedir('/central/senal/NADA', { ck: ana.ck })).s === 404);

  console.log('\nEL PARTE');
  const cid = db.prepare('SELECT id FROM central_clientes WHERE companyId = ?').get(base).id;
  ok('repartir cooperativas es de dirección', (await pedir('/central/clientes/' + cid, { ck: ana.ck, c: { responsable: 'ana' } })).s === 403);
  ok('dirección se la asigna a Ana', (await pedir('/central/clientes/' + cid, { ck: jefa.ck, c: { responsable: 'ana' } })).s === 200);
  const parte = (ck, c) => pedir('/central/partes', { ck, c });
  ok('sin resumen no sale', (await parte(ana.ck, { resumen: ' ', lineas: [{ companyId: base, estado: 'bien' }] })).s === 400);
  ok('un problema sin explicar no sale', (await parte(ana.ck, { resumen: 'Normal', lineas: [{ companyId: base, estado: 'grave', nota: '' }] })).s === 400);
  const p1 = await parte(ana.ck, { resumen: 'Normal', necesito: 'Un cargador', lineas: [{ companyId: base, estado: 'atencion', nota: 'Una combi sola' }] });
  const p2 = await parte(ana.ck, { resumen: 'Normal, corregido', lineas: [{ companyId: base, estado: 'bien' }] });
  ok('mandarlo dos veces lo corrige, no lo duplica', p1.s === 200 && p2.s === 200 && db.prepare('SELECT COUNT(*) c FROM central_partes').get().c === 1);
  const leidos = await pedir('/central/partes', { ck: jefa.ck });
  ok('dirección lo lee, con los números congelados al lado', leidos.b.partes.length === 1 && leidos.b.partes[0].lineas[0].foto.flota === 1, leidos.b.partes[0] && leidos.b.partes[0].lineas[0].foto);
  ok('y sabe quién falta', leidos.b.faltan.length === 1 && leidos.b.faltan[0].usuario === 'beto', leidos.b.faltan);
  ok('un compañero no lee el parte de otro', (await pedir('/central/partes', { ck: beto.ck })).b.partes.length === 0);
  const pid = leidos.b.partes[0].id;
  ok('el equipo no se marca leído su propio parte', (await pedir(`/central/partes/${pid}/leido`, { ck: ana.ck, c: {} })).s === 403);
  const vieja = leidos.b.partes[0].version;
  await sleep(5); await parte(ana.ck, { resumen: 'Normal, corregido otra vez', necesito: 'Un cargador', lineas: [{ companyId: base, estado: 'bien' }] });
  ok('si lo corrigió mientras lo leían, no se da por leído', (await pedir(`/central/partes/${pid}/leido`, { ck: jefa.ck, c: { version: vieja } })).s === 409 && (await pedir('/central/tablero', { ck: jefa.ck })).b.pendientes.partes === 1);
  await pedir(`/central/partes/${pid}/leido`, { ck: jefa.ck, c: { respuesta: 'Va el cargador' } });
  const contestado = (await pedir('/central/partes', { ck: jefa.ck })).b.partes[0]; await sleep(5);
  await parte(ana.ck, { resumen: 'Normal', necesito: 'Ahora dos cargadores', lineas: [{ companyId: base, estado: 'bien' }] });
  ok('si después pide otra cosa, vuelve a esperar respuesta', contestado.pideRespuesta === false && (await pedir('/central/partes', { ck: jefa.ck })).b.partes[0].pideRespuesta === true);
  ok('la respuesta le llega', (await pedir('/central/partes/borrador', { ck: ana.ck })).b.parte.respuesta === 'Va el cargador');

  console.log('\nASUNTOS');
  const as = (await pedir('/central/asuntos', { ck: ana.ck, c: { titulo: 'ASUNTO-INTERNO-XYZ', clienteId: cid, routeId: 'R-14', pideDecision: true } })).b.id;
  ok('la decisión no la puede dar el equipo', (await pedir(`/central/asuntos/${as}/hilo`, { ck: ana.ck, c: { tipo: 'decision', texto: 'Yo decido' } })).s === 403);
  ok('dirección sí, y deja de esperar', (await pedir(`/central/asuntos/${as}/hilo`, { ck: jefa.ck, c: { tipo: 'decision', texto: 'Dale' } })).s === 200 && (await pedir('/central/asuntos/' + as, { ck: ana.ck })).b.asunto.pideDecision === false);

  const a2 = (await pedir('/central/asuntos', { ck: ana.ck, c: { titulo: 'Otro', pideDecision: true } })).b.id;
  await pedir('/central/asuntos/' + a2, { ck: ana.ck, c: { pideDecision: false, responsable: 'beto' } });
  const h2 = (await pedir('/central/asuntos/' + a2, { ck: jefa.ck })).b.hilo;
  ok('sacarlo de la lista de dirección, o pasarlo a otro, queda escrito en el hilo', h2.length === 2 && h2.every(x => x.tipo === 'cambio' && x.autor === 'Ana'), h2.map(x => x.texto));

  const movido = () => db.prepare('SELECT movidoEn m FROM central_asuntos WHERE id = ?').get(a2).m, renglones = () => db.prepare("SELECT COUNT(*) c FROM audit WHERE action = 'asunto_editado'").get().c;
  const antes = [movido(), renglones()];
  for (let i = 0; i < 5; i++) await pedir('/central/asuntos/' + a2, { ck: ana.ck, c: i % 2 ? {} : { responsable: 'beto' } });
  ok('editar sin cambiar nada no deja rastro', movido() === antes[0] && renglones() === antes[1], [movido() - antes[0], renglones() - antes[1]]);
  ok('una fecha a medio escribir no se guarda', (await pedir('/central/asuntos/' + a2, { ck: ana.ck, c: { vence: '0002-01-05' } })).s === 400);
  ok('lo del equipo va en su propia bolsa de la auditoría', JSON.stringify(db.prepare("SELECT DISTINCT clase FROM audit WHERE action LIKE 'asunto_%' OR action LIKE 'parte_%'").all()) === '[{"clase":"central"}]'
    && db.prepare("SELECT clase FROM audit WHERE action = 'equipo_alta'").get().clase === 'gestion');
  await pedir(`/central/asuntos/${a2}/hilo`, { ck: ana.ck, c: { tipo: 'resuelto' } });
  ok('uno resuelto no se cambia ni se comenta sin reabrirlo', (await pedir('/central/asuntos/' + a2, { ck: ana.ck, c: { urgente: true } })).s === 409 && (await pedir(`/central/asuntos/${a2}/hilo`, { ck: ana.ck, c: { texto: 'algo' } })).s === 409);

  console.log('\nAVISOS A LAS COOPERATIVAS');
  const aviso = { companyIds: [base], texto: 'Mantenimiento el domingo' }, envio = 'envio-de-prueba-1';
  ok('sin permiso no sale', (await pedir('/central/mensajes', { ck: ana.ck, c: aviso })).s === 403);
  await Promise.all([0, 1, 2].map(() => pedir('/central/mensajes', { ck: beto.ck, c: aviso, envio })));
  ok('tres toques, un aviso', db.prepare('SELECT COUNT(*) c FROM notices').get().c === 1, db.prepare('SELECT COUNT(*) c FROM notices').get().c);
  await parar(); await arrancar(); cr = (await pedir('/creador/login', { c: { password: CREADOR } })).b.token;
  await pedir('/central/mensajes', { ck: beto.ck, c: aviso, envio });
  const trasReinicio = db.prepare('SELECT COUNT(*) c FROM notices').get().c;
  await pedir('/central/mensajes', { ck: beto.ck, c: { ...aviso, texto: 'Mantenimiento el lunes' }, envio });
  ok('ni con un reinicio en el medio; y si cambió el texto, es otro aviso', trasReinicio === 1 && db.prepare('SELECT COUNT(*) c FROM notices').get().c === 2, trasReinicio);
  db.prepare("DELETE FROM notices WHERE texto LIKE '%lunes%'").run();
  const lleva = (envio) => pedir(`/central/clientes/${cid}/notas`, { ck: ana.ck, c: { tipo: 'nota', texto: 'Una sola' }, envio });
  const [n1, n2] = [await lleva('envio-de-prueba-2'), await lleva('envio-de-prueba-2')];
  ok('reintentar una nota devuelve la misma', n1.s === 200 && n1.b.id === n2.b.id && db.prepare("SELECT COUNT(*) c FROM central_notas WHERE texto = 'Una sola'").get().c === 1);
  const av = (await pedir('/admin/avisos', { token: desp })).b.avisos;
  ok('Despacho lo ve y contesta', av.length === 1 && (await pedir('/admin/central', { token: desp, c: { avisoId: av[0].id, texto: 'Entendido' } })).s === 200);
  const cuantas = () => db.prepare('SELECT COUNT(*) c FROM central_respuestas').get().c, van = cuantas();
  for (let i = 0; i < 2; i++) await pedir('/admin/central', { token: desp, c: { texto: 'De nuevo', envio: 'envio-de-prueba-3' } });
  ok('reintentar desde Despacho tampoco duplica', cuantas() === van + 1);
  db.prepare("DELETE FROM central_respuestas WHERE texto = 'De nuevo'").run();
  const conv = (await pedir('/central/mensajes', { ck: ana.ck })).b.conversaciones.find(c => c.companyId === base);
  ok('la respuesta llega, y el aviso queda visto', conv.porLeer === 1 && conv.hilo.length === 2 && !!conv.hilo.find(m => m.de === 'central').vistoEn, conv.hilo.map(m => m.de));
  ok('un chofer no le escribe a la central', [401, 403].includes((await pedir('/admin/central', { token: ch, c: { texto: 'hola' } })).s));
  const suya = await pedir('/admin/audit', { token: desp });
  ok('la cooperativa ve en su actividad el aviso, y nada de lo interno', suya.s === 200 && /aviso_enviado/.test(suya.texto) && !/ASUNTO-INTERNO|asunto_|parte_|cliente_/.test(suya.texto), suya.s);

  console.log('\nAPAGAR, REINICIAR, CERRAR');
  const mio = (ck) => pedir('/central/partes/borrador', { ck }).then(r => r.b.cooperativas.map(c => c.companyId));
  await pedir('/central/clientes/' + cid, { ck: jefa.ck, c: { responsable: 'beto' } });
  const conBeto = [(await mio(ana.ck)).length, (await pedir('/central/yo', { ck: ana.ck })).b.equipo.length];
  await cuenta({ usuario: 'beto', activa: false });
  ok('si se apaga a quien la llevaba, la cooperativa no queda sin informe', conBeto[0] === 0 && (await mio(ana.ck)).includes(base), conBeto);
  ok('y el tablero trae el equipo al día, sin recargar', (await pedir('/central/tablero', { ck: ana.ck })).b.equipo.length === conBeto[1] - 1);
  ok('apagar una cuenta la saca en el acto', (await pedir('/central/yo', { ck: beto.ck })).s === 401 && (await entrar('beto', 'clave-larga-2')).s === 401);
  await parar(); await arrancar();
  ok('un reinicio no bota a nadie', (await pedir('/central/yo', { ck: ana.ck })).s === 200);
  await pedir('/central/salir', { ck: ana.ck, c: {} });
  const may = await pedir('/Central'); ok('/Central lleva a /central', may.s === 302, may.s);
  ok('salir cierra la sesión de verdad', (await pedir('/central/yo', { ck: ana.ck })).s === 401);
  for (let i = 0; i < 6; i++) await entrar('ana', 'mala-' + i);
  ok('a la séptima clave mala, a esperar', (await entrar('ana', 'clave-larga-1')).s === 429);
  ok('y queda anotado que alguien estuvo probando', db.prepare("SELECT COUNT(*) c FROM audit WHERE action = 'central_bloqueo' AND actor = 'central/ana'").get().c === 1);
  await parar(); await arrancar({ TRUST_PROXY: '1', PROXIES_CONFIABLES: '1' });
  const desde = (ip, usuario, clave) => fetch(API + '/central/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ usuario, clave }) }).then(r => r.status);
  await Promise.all(Array.from({ length: 60 }, (_, i) => desde(`10.0.0.${i % 15}`, 'jefa', 'mala-' + i)));
  ok('repartir los intentos entre muchas direcciones no sirve', await desde('10.0.9.9', 'jefa', 'clave-larga-0') === 429);
  for (let i = 0; i < 29; i++) await desde('10.0.8.8', 'inventado-' + i, 'mala');
  db.prepare("UPDATE central_cuentas SET activa = 1 WHERE usuario = 'beto'").run();
  const entra = await desde('10.0.8.8', 'beto', 'clave-larga-2'); await desde('10.0.8.8', 'otro', 'mala');
  ok('y entrar con una cuenta propia no borra los fallos de esa dirección', entra === 200 && await desde('10.0.8.8', 'otro-mas', 'mala') === 429, entra);
  await parar(); await arrancar({ CREATOR_PASSWORD: '' });
  const apagado = await pedir('/central/yo', { ck: jefa.ck });
  ok('sin panel del creador la central no existe', apagado.s === 404 || !apagado.b.cuenta, apagado.s);
  await parar();

  console.log('\nEL RELOJ Y LAS FECHAS');
  const { crearCentral, diaDe } = require(RAIZ + '/server/central-datos.js');
  const reloj = Date.now, a = new Date(); let ahora = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 1, 23, 50).getTime();
  Date.now = () => ahora;
  try {
    const c = crearCentral(db, { panelesDe: () => 0, vivoDe: () => ({ enRuta: 0, flota: 1, sinSenal: 0, yendo: 0, ausentes: 0, fuera: 0, brechas: { verde: 0, ambar: 0, rojo: 0 }, objetivoMin: 2, sos: [] }) });
    const noche = diaDe(), escribir = (dia, resumen) => c.guardarParte('ana', { dia, resumen, lineas: c.borrador('ana').cooperativas.map(k => ({ companyId: k.companyId, estado: 'bien' })) });
    ahora += 15 * 60_000;
    const tarde = escribir(noche, 'Lo de anoche'), hoy = escribir(diaDe(), 'Lo de hoy');
    ok('el parte de anoche mandado pasada la medianoche no pisa al de hoy', tarde.dia === noche && hoy.dia !== noche
      && c.partes(noche, 'ana').partes[0].resumen === 'Lo de anoche' && c.partes(hoy.dia, 'ana').partes[0].resumen === 'Lo de hoy', [tarde, hoy]);
    ahora += 13 * 3600_000;
    ok('al mediodía ese día ya cerró, y otro día no se inventa', escribir(noche, 'x').status === 409 && escribir('2031-01-01', 'x').status === 409);
    db.prepare("INSERT INTO companies (companyId, name, activa, createdAt) VALUES ('DORMIDA', 'La Dormida', 0, ?)").run(ahora);
    const dormida = c.clientes().find(k => k.companyId === 'DORMIDA');
    db.prepare("UPDATE companies SET activa = 1 WHERE companyId = 'DORMIDA'").run();
    ok('una suspendida que se reactiva vuelve sola a los partes', dormida.suspendida === true && c.borrador('ana').cooperativas.some(k => k.companyId === 'DORMIDA'));
  } finally { Date.now = reloj; }
  db.close(); limpiar();
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTODO OK');
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error('FALLA', e); if (servidor) servidor.kill(); process.exit(1); });
