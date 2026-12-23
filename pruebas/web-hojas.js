// Las hojas de la versión web (23/12): los teléfonos de emergencia y «Tu
// velocidad», que la app ya tenía y la web no.
//
// Lo que se defiende:
//   - los números están en la puerta y en ruta, con el serenazgo y la central
//     al día aunque la sesión guardada sea vieja;
//   - abrirlos no dispara el SOS, y dicen que llamar no avisa a Despacho;
//   - «Tu velocidad» sólo aparece si la cooperativa la mide y la persona lo
//     aceptó, y nunca en ruta.
const RAIZ = require('path').join(__dirname, '..');
const S = __dirname;
const fs = require('fs');
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined && c !== true ? '  → ' + JSON.stringify(e).slice(0, 500) : ''));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DB = S + '/web-hojas.db', P = 3260, API = `http://localhost:${P}`;
const limpiar = () => { for (const b of [DB, DB.replace('.db', '-caja.db')]) for (const f of ['', '-wal', '-shm']) { try { fs.unlinkSync(b + f); } catch {} } };
let srv = null;

(async () => {
  limpiar();
  srv = spawn('node', [RAIZ + '/server/index.js'], {
    env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo' }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 80; i++) { await sleep(250); try { await fetch(API + '/ping'); break; } catch {} }
  const pedir = async (ruta, token, cuerpo) => {
    const r = await fetch(API + ruta, { method: cuerpo ? 'POST' : 'GET', ...(cuerpo && { body: JSON.stringify(cuerpo) }),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) } });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${ruta} → ${r.status} ${JSON.stringify(b)}`);
    return b;
  };
  const G = await require('./gerente.js')(API, DB);
  const D = (await pedir('/auth/login', null, { user: 'DESPACHO', password: 'despacho99' })).token;
  for (const [u, n] of [['CN-01', 'Rosa'], ['CN-02', 'Luis']]) await pedir('/admin/users', G, { unitId: u, name: n, password: 'chofer1234' });
  const base = new Database(DB);
  const empresa = base.prepare('SELECT name FROM companies WHERE companyId = (SELECT companyId FROM users WHERE unitId = ?)').get('CN-01').name;
  const telefonos = (central, serenazgo) => pedir('/admin/company', G, { name: empresa, telefonoCentral: central, telefonoSerenazgo: serenazgo });

  // Rosa aceptó la caja negra y pasó el límite; Luis no firmó
  await pedir('/admin/caja', G, { activa: true });
  const h = new Date(), iso = `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, '0')}-${String(h.getDate()).padStart(2, '0')}`;
  await pedir('/admin/users/CN-01/consentimiento', D, { fecha: iso, caja: true });
  const c1 = (await pedir('/auth/login', null, { user: 'CN-01', password: 'chofer1234' })).token;
  const t0 = Date.now() - 200_000;
  await pedir('/gps', c1, { presencia: 'ruta', posiciones: Array.from({ length: 12 }, (_, i) => ({
    lat: -15.49 + (i < 10 ? i : 10) * 0.0008 + 0.00005 * Math.sin(i * 2), lng: -70.13 + 0.00006 * Math.sin(i * 3),
    speed: i < 10 ? 65 + Math.round(6 * Math.sin(i * 2.3)) : 20, timestamp: t0 + i * 5000, precision: 8 })) });
  await pedir('/presencia', c1, { estado: 'fuera' });

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const errores = [];
  const abrir = async (usuario) => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, permissions: ['geolocation'], geolocation: { latitude: -15.49, longitude: -70.13 } });
    await require('./cdn.js')(ctx);
    const p = await ctx.newPage();
    p.on('pageerror', e => errores.push(e.message));
    await p.goto(API + '/Prototipo.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForSelector('input[type="password"]', { timeout: 30000 });
    await p.fill('input[type="text"]', usuario);
    await p.fill('input[type="password"]', 'chofer1234');
    await p.click('button:has-text("INGRESAR")');
    await p.waitForSelector('button:has-text("SALIR A RUTA")', { timeout: 15000 });
    await p.waitForTimeout(1500);
    return p;
  };
  const enlaces = (p) => p.$$eval('[data-hoja-emergencias] a', as => as.map(a => a.getAttribute('href')));
  const texto = (p, sel) => p.$eval(sel, e => e.innerText).catch(() => '');
  const foto = (p, n) => process.env.SALIDA ? p.screenshot({ path: `${process.env.SALIDA}/${n}.png` }) : null;

  console.log('\nEN LA PUERTA');
  const p = await abrir('CN-01');
  await foto(p, 'puerta');
  await p.click('[data-emergencias]');
  ok('sin teléfonos cargados están los tres de siempre', JSON.stringify(await enlaces(p)) === '["tel:106","tel:116","tel:105"]', await enlaces(p));
  const t = await texto(p, '[data-hoja-emergencias]');
  ok('dice que llamar no avisa a Despacho', /no le avisa a Despacho/.test(t) && /desliza el SOS/.test(t));
  ok('y que falta el de la central', /todavía no cargó el teléfono de la central/.test(t));
  await p.keyboard.press('Escape');
  ok('se cierra con Escape', !(await p.$('[data-hoja-emergencias]')));

  // La gerencia los carga con la sesión del chofer ya abierta
  await telefonos('951234567', '051000000');
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('[data-emergencias]', { timeout: 30000 });
  await p.waitForTimeout(1500);
  await p.click('[data-emergencias]');
  ok('la sesión vieja recibe el serenazgo y la central', JSON.stringify((await enlaces(p)).slice(3)) === '["tel:051000000","tel:951234567"]', await enlaces(p));
  ok('y ya no dice que falta', !/todavía no cargó/.test(await texto(p, '[data-hoja-emergencias]')));
  await foto(p, 'emergencias');
  await p.click('[data-hoja-emergencias] button:has-text("Cerrar")');
  ok('quedan guardados para cuando no haya internet', await p.evaluate(() => {
    const g = JSON.parse(localStorage.getItem('r14_session')); return g.serenazgo === '051000000' && g.central === '951234567'; }));

  console.log('\nTU VELOCIDAD');
  ok('la puerta dice cuántas veces pasó el límite', /pasaste el límite 1 vez/.test(await texto(p, '[data-tu-velocidad]')), await texto(p, '[data-tu-velocidad]'));
  await p.click('[data-tu-velocidad]');
  const v = await texto(p, '[data-hoja-velocidad]');
  ok('dice quién la ve, el límite y que puede errar', /solo la ves tú/.test(v) && /es 50 km\/h/.test(v) && /puede errar/.test(v), v);
  ok('lista el exceso con su duración', /\d+ s\s+\d+ km\/h/.test(v), v);
  await foto(p, 'velocidad');
  await p.click('[data-hoja-velocidad] button:has-text("Cerrar")');
  const luis = await abrir('CN-02');
  ok('a quien no lo aceptó no se le muestra', !(await luis.$('[data-tu-velocidad]')));

  console.log('\nEN RUTA');
  await p.click('button:has-text("SALIR A RUTA")');
  await p.waitForSelector('button[data-tema]', { timeout: 15000 });
  await p.waitForTimeout(1500);
  await foto(p, 'ruta');
  ok('«Tu velocidad» no está manejando', !(await p.$('[data-tu-velocidad]')));
  const caja = await (await p.$('[data-emergencias]')).boundingBox();
  ok('el botón mide 44 o más y entra en la pantalla', caja.width >= 44 && caja.height >= 44 && caja.x >= 0 && caja.y >= 0, caja);
  for (const pagina of ['Chat', 'Mapa', 'Brechas']) {
    await p.click(`button[aria-label="${pagina}"]`); await p.waitForTimeout(600);
    await foto(p, 'ruta-' + pagina);
    await p.click('[data-emergencias]', { timeout: 3000 }).catch(() => {});
    ok(`se abre desde ${pagina}`, (await enlaces(p)).length === 5);
    await p.keyboard.press('Escape');
  }
  ok('nada de esto mandó un SOS', base.prepare("SELECT COUNT(*) n FROM messages WHERE kind = 'sos'").get().n === 0);

  ok('sin errores de la página', errores.length === 0, errores);
  await browser.close(); base.close(); srv.kill(); await sleep(300); limpiar();
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo OK');
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error('LA SUITE SE CAYÓ:', e.stack); if (srv) srv.kill(); process.exit(1); });
