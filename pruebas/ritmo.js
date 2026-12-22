// El ritmo de la ruta (server/ritmo.js y /admin/ritmo, 19/12): cuánto toma la
// vuelta según la hora, y en qué pedazos se va el tiempo.
//
// Lo que se defiende:
//   - que el tiempo se reparta bien entre las celdas, con cualquier cadencia;
//   - que un semáforo cuente y que una parada larga no se cuente dos veces;
//   - que un corte de señal, un salto o el terminal no inventen tiempo;
//   - que NO quede guardado de qué combi ni de quién fue, y que lo que tiene
//     pocas pasadas no salga del servidor;
//   - que nadie lea la ruta de otra cooperativa.
const RAIZ = require('path').join(__dirname, '..');
const S = __dirname;
const fs = require('fs');
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');
const { crearRitmo, cuandoEs, mediana, CELDA_M } = require(RAIZ + '/server/ritmo.js');

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined && c !== true ? '  → ' + JSON.stringify(e) : ''));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const T0 = new Date(2026, 11, 16, 8, 0, 0).getTime();   // miércoles, 8 de la mañana
const base = { routeId: 'R', variantId: 1, largoM: 10000 };
// Un viaje: [segundos, metros por segundo], cada `cada` segundos
function viaje(r, etapas, { cada = 3, id = 'A', m = 0, t = T0, extra = {} } = {}) {
  r.posicion(id, { ...base, ...extra, cuando: t, recorridoM: m });
  for (const [seg, v] of etapas) for (let s = cada; s <= seg; s += cada) {
    t += cada * 1000; m += v * cada; r.posicion(id, { ...base, ...extra, cuando: t, recorridoM: m });
  }
  return { t, m };
}
const cerca = (a, b, tol = 1) => Math.abs(a - b) <= tol;

console.log('\nEL TIEMPO SE REPARTE ENTRE LAS CELDAS');
for (const cada of [3, 10]) {
  const r = crearRitmo();
  viaje(r, [[150, 8]], { cada });   // 1200 m a 8 m/s: 25 s por celda de 200 m
  const f = r.sacar();
  ok(`cada ${cada} s: la primera celda (entró a la mitad) no cuenta y las otras dan 25 s`,
     !f.some(x => x.celda === 0) && f.length >= 4 && f.every(x => x.pasadas === 1 && cerca(x.segundos, 25)), f.map(x => [x.celda, x.segundos]));
  ok('sin detenciones', f.every(x => x.detenidas === 0));
  ok('y al sacar queda vacío', r.sacar().length === 0);
}

console.log('\nEL SEMÁFORO SÍ, LA PARADA LARGA APARTE');
{
  const de = (quieto) => { const r = crearRitmo(); viaje(r, [[60, 5], [quieto, 0], [90, 5]]); return r.sacar().find(x => x.celda === 1); };
  const s = de(45);
  ok('45 s detenido: una detención de 45 s, dentro de los 85 que tomó', s.detenidas === 1 && cerca(s.segDetenida, 45, 3) && cerca(s.segundos, 85, 3), s);
  ok('9 s (bajó un pasajero) no es una detención', de(9).detenidas === 0);
  const l = de(240);
  ok('4 minutos: cuenta el tiempo, pero no como detención corta (ésa es de «paradas»)', l.detenidas === 0 && l.segundos > 240, l);
  ok('20 minutos no es la calle: esa pasada se tira', de(1200) === undefined);
}

console.log('\nLO QUE NO SE MIDE');
{
  let r = crearRitmo();
  const a = viaje(r, [[60, 5]]);          // hasta 300 m
  r.posicion('A', { ...base, cuando: a.t + 300_000, recorridoM: 700 });   // cinco minutos sin señal
  viaje(r, [[60, 5]], { t: a.t + 303_000, m: 715 });
  ok('un corte de señal no le pone cinco minutos a nadie', r.sacar().every(x => x.segundos < 60));
  r = crearRitmo();
  viaje(r, [[30, 5]]); r.posicion('A', { ...base, cuando: T0 + 33_000, recorridoM: 4000 });
  ok('un salto del GPS no cruza celdas', r.sacar().length === 0);
  r = crearRitmo();
  viaje(r, [[120, 5]], { extra: { cortar: true } });
  ok('en el terminal, fuera de ruta o impreciso: nada', r.sacar().length === 0);
}

console.log('\nNO QUEDA DE QUIÉN FUE');
{
  const r = crearRitmo();
  viaje(r, [[90, 8]], { id: 'MT-01' }); viaje(r, [[90, 8]], { id: 'MT-02' });
  const f = r.sacar();
  ok('dos combis son una sola suma', f.every(x => x.pasadas === 2), f);
  ok('y no se guarda combi, persona ni hora exacta',
     JSON.stringify(Object.keys(f[0]).sort()) === JSON.stringify(['celda', 'detenidas', 'dia', 'hora', 'largoM', 'pasadas', 'routeId', 'segDetenida', 'segundos', 'semana', 'variantId']));
  const c = cuandoEs(T0);
  ok('de la fecha, sólo la semana, si es día de semana y la hora', c.dia === 'lab' && c.hora === 8 && new Date(c.semana).getDay() === 1);
  ok('sábado y domingo van aparte', cuandoEs(T0 + 3 * 86400_000).dia === 'sab' && cuandoEs(T0 + 4 * 86400_000).dia === 'dom');
  ok('la mediana', mediana([5, 1, 9]) === 5 && mediana([1, 3]) === 2 && mediana([]) === null);
}

const DB = S + '/ritmo-test.db', P = 3217, API = `http://localhost:${P}`;
let srv = null, browser = null;
(async () => {
  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
  srv = spawn('node', [RAIZ + '/server/index.js'], {
    env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo', RITMO_CADA_MS: '300' },
    stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 80; i++) { await sleep(250); try { await fetch(API + '/ping'); break; } catch {} }
  const pedir = (ruta, token, o = {}) => fetch(API + ruta, { ...o, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) } })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const login = async (u, c) => (await pedir('/auth/login', null, { method: 'POST', body: JSON.stringify({ user: u, password: c }) })).body.token;
  const D = await login('DESPACHO', 'despacho99');
  const w = new Database(DB);
  const emp = w.prepare("SELECT companyId FROM routes WHERE routeId = 'R-14'").get().companyId;
  const variante = w.prepare("SELECT variantId FROM route_variants WHERE routeId = 'R-14' AND activa = 1").get().variantId;
  // Una recta de 6 km al norte
  const LAT0 = -15.5, LNG0 = -70.13, G = 1 / 111320;
  const u = await pedir('/admin/users', await require('./gerente.js')(API, DB), { method: 'POST', body: JSON.stringify({ unitId: 'MT-01', name: 'Rosa', password: 'chofer1234' }) });
  if (u.status !== 200) throw new Error(JSON.stringify(u.body));
  const punto = w.prepare('INSERT INTO route_points (variantId, leg, seq, lat, lng) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i <= 60; i++) punto.run(variante, 'ida', i, LAT0 + G * i * 100, LNG0);

  srv.kill(); await new Promise(r => srv.on('exit', r));   // que cargue el trazado
  srv = spawn('node', [RAIZ + '/server/index.js'], {
    env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo', RITMO_CADA_MS: '300' },
    stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 80; i++) { await sleep(250); try { await fetch(API + '/ping'); break; } catch {} }

  console.log('\nDE LAS POSICIONES A LA TABLA');
  const chofer = await login('MT-01', 'chofer1234');
  const ahora = Date.now(), pos = [];
  // 100 s por la recta a unos 10 m/s, arrancando en el metro 1000. Con el
  // vaivén de una combi de verdad: pareja, el servidor la toma por un GPS
  // simulado y no la mide
  for (let s = 0; s <= 100; s += 5) { const n = s / 5;
    pos.push({ lat: LAT0 + G * (1000 + s * 10 + 7 * Math.sin(n * 2)), lng: LNG0 + G * 6 * Math.sin(n * 3), speed: 36 + 8 * Math.sin(n * 2.3), timestamp: ahora - (100 - s) * 1000, precision: 8 }); }
  const g = await pedir('/gps', chofer, { method: 'POST', body: JSON.stringify({ posiciones: pos, presencia: 'ruta' }) });
  await sleep(900);
  const filas = w.prepare('SELECT * FROM ritmo ORDER BY celda').all();
  ok('las celdas que cruzó, con 20 s cada una', g.status === 200 && filas.length >= 3 && filas.every(f => f.pasadas === 1 && Math.abs(f.segundos - 20) <= 3), { g: g.body, filas });

  console.log('\nLO QUE VE DESPACHO');
  const largoM = filas[0] ? filas[0].largoM : 6000;
  w.prepare('DELETE FROM ritmo').run();
  const { semana } = cuandoEs(ahora - 7 * 86400_000);
  const mete = w.prepare("INSERT INTO ritmo VALUES ('R-14', ?, ?, ?, 'lab', ?, ?, ?, ?, ?, ?)");
  for (let c = 2; c < 28; c++) for (const h of [8, 11, 18]) {
    const seg = c === 12 && h === 8 ? 110 : c === 20 && h === 18 ? 75 : 24 + (h === 8 ? 8 : 0);
    mete.run(variante, largoM, c, h, semana, 20, 20 * seg, c === 12 && h === 8 ? 16 : 0, c === 12 && h === 8 ? 16 * 48 : 0);
  }
  mete.run(variante, largoM, 3, 5, semana, 4, 400, 0, 0);              // cuatro pasadas: no alcanza
  mete.run(variante, largoM + 500, 5, 9, semana, 50, 5000, 0, 0);      // de un trazado que ya no es
  const lunes = new Date(semana); lunes.setHours(8, 5, 0, 0);
  const vuelta = w.prepare("INSERT INTO laps (unitId, routeId, variantId, startedAt, finishedAt, durationSec, avgSpeed, parcial) VALUES ('MT-01','R-14',?,?,?,?,20,?)");
  const pon = (h, min, parcial = 0) => { const t = lunes.getTime() + (h - 8) * 3600_000; vuelta.run(variante, t, t + min * 60_000, min * 60, parcial); };
  for (const m of [80, 82, 84, 86, 200]) pon(8, m);                    // una combi malograda no mueve la mediana
  for (const m of [60, 61, 62, 63, 64, 65]) pon(11, m);
  pon(8, 20, 1); pon(15, 70);
  const r = (await pedir('/admin/ritmo?ruta=R-14&dia=lab', D)).body;
  const hora = (h) => (r.vueltas || []).find(v => v.hora === h);
  ok('la vuelta de las 8: 84 min de mediana, sin la parcial', hora(8)?.segundos === 84 * 60 && hora(8)?.vueltas === 5, r.vueltas);
  ok('la de las 11: 62,5', hora(11)?.segundos === 62.5 * 60, hora(11));
  ok('con cuatro pasadas no sale del servidor', !r.tramos.some(t => t.hora === 5));
  ok('ni lo del trazado viejo', !r.tramos.some(t => t.hora === 9));
  const t12 = r.tramos.find(t => t.celda === 12 && t.hora === 8);
  ok('el semáforo: 110 s, 16 de 20 se detienen unos 48 s', t12?.segundos === 110 && t12.detenidas === 16 && t12.segDetenida === 48, t12);
  ok('con su lugar en el mapa', Math.abs(r.lugares[12].lat - (LAT0 + G * 2500)) < 0.0002, r.lugares[12]);
  ok('y nada dice de qué combi', !JSON.stringify(r).includes('MT-01'));
  ok('el sábado está vacío', (await pedir('/admin/ritmo?ruta=R-14&dia=sab', D)).body.tramos.length === 0);
  ok('la ruta de otra cooperativa no existe', (await pedir('/admin/ritmo?ruta=R-99', D)).status === 404);
  ok('ni para un chofer', [401, 403].includes((await pedir('/admin/ritmo?ruta=R-14', chofer)).status));

  console.log('\nEN LA PANTALLA');
  browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1300 } });
  await require(S + '/cdn.js')(ctx);
  const errores = [], p = await ctx.newPage();
  p.on('pageerror', e => errores.push(e.message));
  await p.goto(API + '/despacho.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('input[type="password"]', { timeout: 30000 });
  await (await p.$$('input'))[0].fill('DESPACHO');
  await p.fill('input[type="password"]', 'despacho99');
  await p.click('button:has-text("INGRESAR")');
  await p.click('button:has-text("Gestión")', { timeout: 15000 });
  await p.click('button:has-text("Ritmo de la ruta")');
  await p.waitForSelector('[data-celda-ritmo]', { timeout: 15000 });
  const t = await p.$eval('[data-ritmo]', e => e.innerText);
  ok('dice la hora peor y la mejor', /Saliendo a las 08:00 la vuelta toma 84 min; a las 11:00, 63 min/.test(t.replace(/\s+/g, ' ')), t.slice(0, 300));
  ok('el primero de la lista es el semáforo de las 8', /km 2,4/.test(await p.$eval('[data-pierde]', e => e.innerText)));
  ok('y dice cuántas pasadas se detienen', /80 % de las pasadas, unos 48 s/.test(t));
  ok('sin errores en la página', errores.length === 0, errores);
  if (process.env.FOTO) await p.screenshot({ path: process.env.FOTO });
})().catch(e => { fallas++; console.log('  FALLA  ' + (e.stack || e)); })
  .finally(async () => { try { await browser?.close(); } catch {} srv?.kill(); console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo ok'); process.exit(fallas ? 1 : 0); });
