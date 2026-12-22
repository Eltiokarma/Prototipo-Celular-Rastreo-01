// La velocidad y la caja negra (server/velocidad.js, 22/12).
//
// Lo que se defiende:
//   - que «no se sabe» no se guarde como «0 km/h»;
//   - que un pico del GPS no sea un exceso, y uno sostenido sí;
//   - que esté APAGADA de fábrica, y que a quien no firmó no se le mida nada;
//   - que el detalle se borre solo a las 72 horas y no entre en los respaldos;
//   - que lo congelado no se pueda cambiar ni borrar, ni desde la base;
//   - que Despacho no la vea, ni la gerencia de otra cooperativa.
const RAIZ = require('path').join(__dirname, '..');
const S = __dirname;
const fs = require('fs');
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');
const V = require(RAIZ + '/server/velocidad.js');

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined && c !== true ? '  → ' + JSON.stringify(e).slice(0, 600) : ''));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lanza = (f) => { try { f(); return ''; } catch (e) { return e.message; } };
const limpiar = (b) => { for (const f of ['', '-wal', '-shm']) for (const x of [b, b.replace('.db', '-caja.db')]) { try { fs.unlinkSync(x + f); } catch {} } };

console.log('\nLOS EXCESOS SOSTENIDOS');
{
  const correr = (vs, extra = {}, paso = 5000) => {
    const d = V.crearDetectorDeExcesos(), r = [];
    vs.forEach((kmh, i) => { const e = d.posicion('A', { cuando: i * paso, kmh, precision: 8, limite: 50, personId: 'P', lat: i, lng: 0, ...extra }); if (e) r.push(e); });
    const u = d.cerrar('A'); if (u) r.push(u);
    return r;
  };
  ok('un pico de 120 no es un exceso', correr([40, 120, 40, 41]).length === 0);
  ok('dos lecturas tampoco', correr([40, 70, 72, 40]).length === 0);
  const e = correr([40, 62, 64, 90, 63, 61, 40]);
  ok('cinco seguidas sí, y la máxima no es el pico de 90', e.length === 1 && e[0].maxKmh === 63 && e[0].lecturas === 5, e);
  ok('55 con límite de 50 está dentro del margen del aparato', correr([55, 55, 55, 55]).length === 0);
  ok('con mala señal no se juzga', correr([80, 80, 80, 80], { precision: 60 }).length === 0);
  ok('ni sin saber la precisión', correr([80, 80, 80, 80], { precision: undefined }).length === 0);
  ok('ni con un GPS dudoso', correr([80, 80, 80, 80], { dudosa: true }).length === 0);
  ok('lecturas separadas por medio minuto no son «seguidas»', correr([80, 80, 80, 80], {}, 30_000).length === 0);
  ok('sin velocidad es null, no 0', V.velocidadDe(null) === null && V.velocidadDe(undefined) === null && V.velocidadDe(-1) === null && V.velocidadDe(0) === 0);
}

console.log('\nPOR KILÓMETRO');
{
  const f = [];
  for (let i = 0; i <= 60; i++) f.push({ vehicleId: 'A', cuando: i * 5000, recorridoM: i * 50, largoM: 5000, kmh: 36, precision: 8 });
  const r = V.porKilometro(f, 2000);
  ok('36 km/h en la ida y en la vuelta', r.tramos.length === 3 && r.tramos.every(t => t.promedio === 36 && t.maxima === 36) && r.tramos[2].leg === 'vuelta' && r.tramos[2].km === 0, r);
}

const TMP = S + '/caja-mod.db';
console.log('\nLA CAJA, CON EL RELOJ EN LA MANO');
{
  limpiar(TMP);
  const db = new Database(TMP);
  let t = Date.now();
  const c = V.crearCaja({ db, Database, ahora: () => t });
  ok('sin usarla no hay ni archivo', !fs.existsSync(c.archivo));
  const pos = (cuando, extra = {}) => c.posicion({ vehicleId: 'A', personId: 'P', routeId: 'R', companyId: 'C', limite: 50, cuando, lat: -15.5, lng: -70.1, kmh: 30, precision: 8, recorridoM: 100, largoM: 5000, ...extra });
  const T = t;
  for (let i = 60; i >= 0; i--) pos(T - i * 60_000);          // una hora
  pos(T - 100 * 3600_000);                                    // de hace cuatro días: ni entra
  ok('guarda la hora entera, y no lo de hace cuatro días', c.detalleDe('P', 0).length === 61, c.detalleDe('P', 0).length);
  const id = c.congelar({ companyId: 'C', vehicleId: 'A', motivo: 'SOS', cuando: T, por: 'sistema' });
  const puntos = () => db.prepare('SELECT * FROM cajas_puntos WHERE cajaId = ? ORDER BY cuando').all(id);
  ok('congela los 30 minutos de antes', puntos().length === 31, puntos().length);
  t = T + 5 * 60_000; pos(t, { kmh: null });
  ok('y lo de después entra al llegar, con la velocidad vacía si no se sabe', puntos().length === 32 && puntos()[31].kmh === null);
  t = T + 12 * 60_000; pos(t);
  ok('pero no lo de 12 minutos después', puntos().length === 32);
  t = T + 20 * 60_000; pos(T + 8 * 60_000);
  ok('lo que el teléfono traía sin señal todavía entra', puntos().length === 33);
  ok('no se cambia una posición', /no se modifica/.test(lanza(() => db.prepare('UPDATE cajas_puntos SET kmh = 10 WHERE cajaId = ?').run(id))));
  ok('ni se borra', /no se borra/.test(lanza(() => db.prepare('DELETE FROM cajas_puntos WHERE cajaId = ?').run(id))));
  ok('ni se borra la caja', /no se borra/.test(lanza(() => db.prepare('DELETE FROM cajas WHERE id = ?').run(id))));
  ok('ni se le cambia la hora', /no se modifica/.test(lanza(() => db.prepare('UPDATE cajas SET cuando = 1 WHERE id = ?').run(id))));
  ok('ni se le acorta el plazo', /no se modifica/.test(lanza(() => db.prepare('UPDATE cajas SET guardarHasta = 1 WHERE id = ?').run(id))));
  const antes = db.prepare('SELECT guardarHasta g FROM cajas WHERE id = ?').get(id).g;
  c.esAccidente(id);
  ok('como accidente se guarda cinco años', db.prepare('SELECT guardarHasta g FROM cajas WHERE id = ?').get(id).g - antes === 4 * 365 * 86400_000);
  let sellada = null;
  t = T + 41 * 60_000; c.repasar(x => { sellada = x; });
  ok('se sella 30 minutos después, con su huella', /^[0-9a-f]{64}$/.test(sellada?.huella || '') && c.huellaDe(id) === sellada.huella);
  ok('y sellada no acepta nada más', /sellada/.test(lanza(() => db.prepare("INSERT INTO cajas_puntos VALUES (?, 5, 'P', 1, 1, 1, 1, 0)").run(id))));
  ok('ni otra huella', /no se modifica/.test(lanza(() => db.prepare("UPDATE cajas SET huella = 'x' WHERE id = ?").run(id))));
  t = T + 73 * 3600_000; c.podar(120);
  ok('a las 72 horas el detalle se borró', c.detalleDe('P', 0).length === 0 && new Database(c.archivo).prepare('SELECT COUNT(*) n FROM detalle').get().n === 0);
  ok('y lo congelado sigue', puntos().length === 33);
  const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(x => x.name);
  ok('el detalle no vive en la base que se respalda', !tablas.includes('detalle'));
  c.cerrar(); db.close(); limpiar(TMP);
}

const DB = S + '/caja-test.db', P = 3218, API = `http://localhost:${P}`;
let srv = null, browser = null;
(async () => {
  limpiar(DB);
  srv = spawn('node', [RAIZ + '/server/index.js'], {
    env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo' }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 80; i++) { await sleep(250); try { await fetch(API + '/ping'); break; } catch {} }
  const pedir = (ruta, token, cuerpo) => fetch(API + ruta, { method: cuerpo ? 'POST' : 'GET', ...(cuerpo && { body: JSON.stringify(cuerpo) }),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) } })
    .then(async r => { const t = await r.text(); let b = t; try { b = JSON.parse(t); } catch {} return { status: r.status, body: b }; });
  const login = async (user, password) => (await pedir('/auth/login', null, { user, password })).body.token;
  const G = await require('./gerente.js')(API, DB), D = await login('DESPACHO', 'despacho99');
  for (const [u, n] of [['CN-01', 'Rosa'], ['CN-02', 'Luis']]) {
    const r = await pedir('/admin/users', G, { unitId: u, name: n, password: 'chofer1234' });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  }
  const w = new Database(DB);
  const det = () => fs.existsSync(DB.replace('.db', '-caja.db')) ? new Database(DB.replace('.db', '-caja.db')).prepare('SELECT * FROM detalle ORDER BY cuando').all() : [];
  const c1 = await login('CN-01', 'chofer1234'), c2 = await login('CN-02', 'chofer1234');
  let reloj = Date.now() - 470_000;
  // Diez posiciones cada 5 s, a unos 65 km/h con el vaivén de verdad
  const andar = (token, conVelocidad = true) => {
    const posiciones = [];
    for (let i = 0; i < 10; i++) {
      const lat0 = -15.49 + i * 0.0008 + (reloj % 1000) * 1e-7;
      posiciones.push({ lat: lat0 + 0.00005 * Math.sin(i * 2), lng: -70.13 + 0.00006 * Math.sin(i * 3), speed: conVelocidad ? 65 + Math.round(6 * Math.sin(i * 2.3)) : null, timestamp: reloj + i * 5000, precision: 8 });
    }
    reloj += 50_000;
    return pedir('/gps', token, { posiciones, presencia: 'ruta' });
  };

  console.log('\nAPAGADA DE FÁBRICA');
  let r = await andar(c1);
  ok('la posición entra igual', r.status === 200 && r.body.aceptadas === 10, r.body);
  ok('y no se guarda nada', det().length === 0 && !fs.existsSync(DB.replace('.db', '-caja.db')));
  ok('el Perfil no habla de velocidad', (await pedir('/perfil', c1)).body.velocidad === null);
  ok('Despacho no la ve ni la prende', (await pedir('/admin/caja', D)).status === 403 && (await pedir('/admin/caja', D, { activa: true })).status === 403);
  ok('un límite absurdo se rechaza', (await pedir('/admin/caja', G, { limiteKmh: 500 })).status === 400);

  console.log('\nPRENDIDA, SIN FIRMAR');
  await pedir('/admin/caja', G, { activa: true });
  await andar(c1);
  ok('a quien no firmó no se le mide nada', det().length === 0);
  w.prepare("UPDATE users SET consentimientoFecha = '2026-11-20', consentimientoVersion = '2026-11-11' WHERE unitId = 'CN-01'").run();
  await andar(c1);
  ok('ni al que firmó el texto anterior, que no la nombraba', det().length === 0);
  const hoy = new Date(); const iso = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  await pedir('/admin/users/CN-01/consentimiento', D, { fecha: iso });
  await andar(c1);
  ok('ni al que firmó el nuevo sin marcar esa casilla', det().length === 0);
  const firma = await pedir('/admin/users/CN-01/consentimiento', D, { fecha: iso, caja: true });
  ok('se anota la firma con la casilla', firma.status === 200 && firma.body.consentimientoCaja === 1 && firma.body.consentimientoVersion >= '2026-12-22', firma.body);

  console.log('\nPRENDIDA Y FIRMADA');
  await andar(c1); await andar(c1, false); await andar(c2);
  const d = det();
  ok('se guarda lo suyo, y nada de quien no firmó', d.length === 20 && d.every(x => x.personId === 'CN-01'), d.length);
  ok('la velocidad que el teléfono no dio queda vacía', d.slice(10).every(x => x.kmh === null) && d[0].kmh > 50);
  const p1 = (await pedir('/perfil', c1)).body.velocidad;
  ok('en su Perfil ve el exceso: uno, con hora, lugar y precisión', p1?.excesos.length === 1 && p1.excesos[0].maxKmh > 58 && p1.excesos[0].maxKmh < 70 && p1.excesos[0].precision === 8 && p1.excesos[0].lat < -15, p1);
  ok('el otro chofer no ve nada', (await pedir('/perfil', c2)).body.velocidad === null);

  console.log('\nEL SOS CONGELA');
  const sos = await pedir('/sos', c1, { lat: -15.48, lng: -70.13 });
  let est = (await pedir('/admin/caja', G)).body;
  ok('con las posiciones de antes', sos.status === 200 && est.cajas.length === 1 && est.cajas[0].puntos === 20 && est.cajas[0].motivo === 'SOS', { sos: sos.body, est });
  const id = est.cajas[0].id;
  await andar(c1);
  est = (await pedir('/admin/caja', G)).body;
  ok('y siguen entrando las de después', est.cajas[0].puntos === 30, est.cajas[0]);
  ok('dice cuántos firmaron', est.firmaron === 1 && est.choferes >= 2, est);
  await pedir(`/sos/${sos.body.sosId}/tipo`, c1, { tipo: 'accidente' });
  ok('si dice que fue accidente, cinco años', (await pedir('/admin/caja', G)).body.cajas[0].accidente === true);
  ok('la hora de hace cuatro días ya no se puede congelar', (await pedir('/admin/cajas', G, { vehicleId: 'CN-01', cuando: Date.now() - 96 * 3600_000, motivo: 'x' })).status === 400);
  ok('sin motivo tampoco', (await pedir('/admin/cajas', G, { vehicleId: 'CN-01', cuando: Date.now() - 1000 })).status === 400);
  ok('a mano, con motivo, sí', (await pedir('/admin/cajas', G, { vehicleId: 'CN-01', cuando: Date.now() - 1000, motivo: 'Choque en la salida a Puno' })).status === 200);

  console.log('\nQUIÉN LA BAJA');
  const csv = await pedir(`/admin/cajas/${id}.csv`, G);
  ok('la gerencia, con la aclaración adentro', csv.status === 200 && /No dice de quién fue la culpa/.test(csv.body) && /no quiere decir que la combi estuviera detenida/.test(csv.body));
  ok('Despacho no, el chofer tampoco', (await pedir(`/admin/cajas/${id}.csv`, D)).status === 403 && [401, 403].includes((await pedir(`/admin/cajas/${id}.csv`, c1)).status));
  w.prepare("INSERT INTO companies (companyId, name, activa, createdAt) VALUES ('OTRA', 'Otra', 1, 0)").run();
  const G2 = await (async () => {
    const coop = require(RAIZ + '/server/cooperativas.js'); const x = coop.gerente(w, { companyId: 'OTRA', usuario: 'GER-OTRA', clave: 'gerente-otra-1' });
    if (x.error) throw new Error(x.error); return login('GER-OTRA', 'gerente-otra-1');
  })();
  ok('ni la gerencia de otra cooperativa', (await pedir(`/admin/cajas/${id}.csv`, G2)).status === 404 && (await pedir('/admin/caja', G2)).body.cajas.length === 0);
  ok('no hay forma de borrarla', (await fetch(`${API}/admin/cajas/${id}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + G } })).status === 404);
  const acc = w.prepare("SELECT action FROM audit WHERE action LIKE 'caja%'").all().map(x => x.action);
  ok('todo queda en la Actividad', ['caja_config', 'caja_congelada', 'caja_bajada'].every(a => acc.includes(a)), acc);
  const zip = await fetch(API + '/admin/users/CN-01/datos.zip', { headers: { Authorization: 'Bearer ' + D } }).then(async x => Buffer.from(await x.arrayBuffer()).toString('latin1'));
  ok('y está en «todos sus datos»', ['excesos-de-velocidad.csv', 'recorrido-ultimas-72-horas.csv', 'cajas-negras.csv'].every(n => zip.includes(n)));

  console.log('\nEN EL PANEL');
  browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1500 } });
  await require(S + '/cdn.js')(ctx);
  const entrar = async (u, k) => {
    const p = await ctx.newPage(); p.errores = [];
    p.on('pageerror', e => p.errores.push(e.message));
    await p.goto(API + '/despacho.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForSelector('input[type="password"]', { timeout: 30000 });
    await (await p.$$('input'))[0].fill(u); await p.fill('input[type="password"]', k);
    await p.click('button:has-text("INGRESAR")');
    if (!await p.$('button:has-text("Empresa")')) await p.click('button:has-text("Gestión")', { timeout: 15000 }).catch(() => {});
    await p.click('button:has-text("Empresa")', { timeout: 15000 });
    await p.waitForTimeout(1200);
    return p;
  };
  const p = await entrar('GERENTE-PRUEBA', 'gerente-prueba-1');
  const t = await p.$eval('[data-caja-negra]', e => e.innerText).catch(() => '');
  ok('la gerencia la ve, con lo congelado', /Prendida/.test(t) && /Choque en la salida a Puno/.test(t) && /1 de \d+ choferes aceptó/.test(t), t.slice(0, 700));
  if (process.env.FOTO) await (await p.$('[data-caja-negra]')).screenshot({ path: process.env.FOTO });
  await p.click('button:has-text("Personas")'); await p.click('[data-consentimiento-abrir]');
  const casilla = await p.waitForSelector('[data-marco-caja]'); const quien = await casilla.getAttribute('data-marco-caja');
  const cajaDe = () => w.prepare('SELECT consentimientoCaja c FROM users WHERE unitId = ?').get(quien).c;
  if (process.env.FOTO) await (await p.$('[data-consentimiento]')).screenshot({ path: process.env.FOTO.replace('.png', '-firma.png') });
  await casilla.click(); await p.click(`[data-anotar-consentimiento="${quien}"]`); await p.waitForTimeout(1200);
  ok('la firma con la casilla se anota desde Personas', cajaDe() === 1 && /con caja negra/.test(await p.$eval(`[data-consentimiento-de="${quien}"]`, e => e.innerText)));
  await p.click('button:has-text("Empresa")'); await p.waitForSelector('[data-caja-apagar]');
  if (process.env.FOTO) { await p.click('button:has-text("Editar")').catch(() => {}); await p.waitForTimeout(300); await p.screenshot({ path: process.env.FOTO.replace('.png', '-empresa.png') }); }
  await p.click('[data-caja-apagar]'); await p.waitForSelector('[data-caja-prender]');
  ok('se apaga', w.prepare('SELECT cajaNegra n FROM companies WHERE cajaNegra = 1').all().length === 0);
  await p.click('[data-caja-prender]');
  ok('y para prenderla pide confirmar', !!await p.$('[data-caja-confirmar]') && w.prepare('SELECT 1 FROM companies WHERE cajaNegra = 1').all().length === 0);
  ok('sin errores', p.errores.length === 0, p.errores);
  await ctx.clearCookies(); await p.evaluate(() => localStorage.clear()); await p.close();
  const q = await entrar('DESPACHO', 'despacho99');
  ok('Despacho no tiene la sección', !await q.$('[data-caja-negra]'));
})().catch(e => { fallas++; console.log('  FALLA  ' + (e.stack || e)); })
  .finally(async () => { try { await browser?.close(); } catch {} srv?.kill(); console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo ok'); process.exit(fallas ? 1 : 0); });
