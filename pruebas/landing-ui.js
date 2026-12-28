// La landing en un navegador (28/12): lo que ve una cooperativa antes de ser
// cliente, casi siempre desde un celular y con poca señal.
//
// En seis anchos: nada se sale de la pantalla, las imágenes cargan, los
// botones se pueden tocar y todo el texto se lee (tamaño y contraste). El
// peso: el celular baja el recorte chico de la ciudad, no el de escritorio. Y
// el botón de WhatsApp: no existe sin WHATSAPP_VENTAS, y con ella anda.
const RAIZ = require('path').join(__dirname, '..');
const S = __dirname;
const http = require('http');
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const interceptarHttps = require(S + '/cdn.js');
const fs = require('fs');
const zlib = require('zlib');

const DB = S + '/landing-ui.db';
const P = 3187;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : ''));
};

// `fetch` no deja poner el Host, y acá es justo lo que se prueba
const pedir = (ruta, host = 'localhost', mas = {}) => new Promise((si, no) => {
  http.get({ port: P, path: ruta, headers: { Host: host, ...mas } }, r => {
    const partes = [];
    r.on('data', d => partes.push(d));
    r.on('end', () => si({ status: r.statusCode, tipo: r.headers['content-type'] || '', modo: r.headers['content-encoding'] || '', cuerpo: Buffer.concat(partes) }));
  }).on('error', no);
});

// Corre adentro de la página: mide lo que se dibujó, no lo que dice el CSS
function medir() {
  const lin = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  const rgba = t => { const n = t.match(/[\d.]+/g).map(Number); return n.length < 4 ? [...n, 1] : n; };
  const lum = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const fondoDe = el => { for (; el; el = el.parentElement) { const c = rgba(getComputedStyle(el).backgroundColor); if (c[3] === 1) return c; } return [255, 255, 255, 1]; };
  const chicos = [], tenues = [], afuera = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) {
    const texto = w.currentNode.textContent.trim(), el = w.currentNode.parentElement;
    if (!texto || !el.getClientRects().length) continue;
    const e = getComputedStyle(el), px = parseFloat(e.fontSize);
    if (px < 14) chicos.push([texto.slice(0, 30), px]);
    const [a, b] = [lum(rgba(e.color)), lum(fondoDe(el))].sort((x, y) => y - x);
    const razon = (a + 0.05) / (b + 0.05);
    if (razon < 4.5) tenues.push([texto.slice(0, 30), +razon.toFixed(2)]);
    const r = document.createRange(); r.selectNodeContents(w.currentNode);
    const c = r.getBoundingClientRect();
    if (c.right > innerWidth + 1 || c.left < -1) afuera.push([texto.slice(0, 30), Math.round(c.left), Math.round(c.right)]);
  }
  // Los letreros del mapa: ninguno tapa a otro ni se sale del marco
  const cajas = [...document.querySelectorAll('.pin')].map(p => p.getBoundingClientRect());
  const marco = document.querySelector('.mapa').getBoundingClientRect();
  const pisados = cajas.filter((a, i) => cajas.some((b, j) => j > i && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2)
    || a.left < marco.left || a.right > marco.right || a.top < marco.top || a.bottom > marco.bottom).length;
  // Las fichas con los minutos: enteras, y sin taparse entre ellas
  const fichas = [...document.querySelectorAll('.ficha')].map(p => p.getBoundingClientRect());
  const sueltas = fichas.filter((a, i) => a.left < 0 || a.right > innerWidth || fichas.some((b, j) => j > i && a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top)).length;
  const fono = document.querySelector('.fono').getBoundingClientRect();
  return {
    chicos, tenues, afuera, pisados, sueltas,
    ancho: document.documentElement.scrollWidth - innerWidth,
    rotas: [...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => i.getAttribute('src')),
    deformes: [...document.images].filter(i => i.naturalWidth && Math.abs(i.clientWidth / i.clientHeight / (i.naturalWidth / i.naturalHeight) - 1) > 0.02).map(i => i.currentSrc),
    toques: [...document.querySelectorAll('.boton, .entrar, summary, footer a')].map(a => Math.round(a.getBoundingClientRect().height)),
    fono: [Math.round(fono.width), Math.round(fono.height)],
    // El botón de pedir la demostración, sin desplazarse
    boton: Math.round(document.querySelector('.boton').getBoundingClientRect().bottom + scrollY),
    letra: document.fonts.check('800 40px Poppins'),
  };
}

(async () => {
  let servidor;
  const arrancar = async (mas = {}) => {
    for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
    servidor = spawn('node', [RAIZ + '/server/index.js'], {
      env: { ...process.env, PORT: String(P), DB_FILE: DB, DISPATCH_PASSWORD: 'despacho99', MODO: 'demo', DOMINIO_LANDING: 'microstempo.com,www.microstempo.com', WHATSAPP_VENTAS: '', ...mas },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    servidor.stderr.on('data', d => process.stderr.write('[srv] ' + d));
    for (let i = 0; ; i++) {
      await sleep(250);
      try { await pedir('/ping'); break; } catch { if (i > 80) throw new Error('el servidor no arrancó'); }
    }
  };
  const apagar = () => new Promise(r => { servidor.once('exit', r); servidor.kill(); });
  await arrancar();

  console.log('\nLO QUE SIRVE EL SERVIDOR');
  const enRuta = await pedir('/landing');
  const enWww = await pedir('/', 'www.microstempo.com');
  const enApp = await pedir('/', 'app.microstempo.com');
  ok('/landing y la raíz de www dan la misma página', enRuta.status === 200 && enWww.cuerpo.equals(enRuta.cuerpo));
  ok('la raíz de app sigue siendo la app', !enApp.cuerpo.equals(enRuta.cuerpo));
  const webp = await pedir('/landing/chofer.webp', 'www.microstempo.com');
  ok('las imágenes salen con su tipo, también por www', webp.status === 200 && webp.tipo === 'image/webp' && webp.cuerpo.length > 1000);
  const [plano, comprimido] = await Promise.all([pedir('/landing/ciudad-celular.svg'), pedir('/landing/ciudad-celular.svg', undefined, { 'Accept-Encoding': 'gzip' })]);
  ok('los dibujos salen como SVG, y comprimidos a quien lo acepta', plano.tipo.startsWith('image/svg+xml') && plano.modo === '' && comprimido.modo === 'gzip'
    && zlib.gunzipSync(comprimido.cuerpo).equals(plano.cuerpo) && comprimido.cuerpo.length < 15_000, [plano.cuerpo.length, comprimido.cuerpo.length]);
  ok('sin número no hay rastro del botón de WhatsApp', !/wa\.me|WHATSAPP-->|NUMERO/.test(enRuta.cuerpo.toString()));
  const compartir = await pedir('/landing/compartir.jpg');
  ok('la imagen de WhatsApp pesa menos de 300 kB', compartir.status === 200 && compartir.tipo === 'image/jpeg' && compartir.cuerpo.length < 300_000, compartir.cuerpo.length);
  const ajenos = await Promise.all(['/landing/LEEME.md', '/landing/..%2Findex.js', '/landing/%2e%2e%2fbase.js', '/landing/no-existe.webp'].map(r => pedir(r)));
  ok('nada más sale de esa carpeta', ajenos.every(r => r.status === 404), ajenos.map(r => r.status));

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  fs.mkdirSync(S + '/shots', { recursive: true });
  for (const [ancho, alto] of [[320, 640], [360, 760], [768, 1024], [900, 800], [1280, 800], [1920, 1080]]) {
    console.log(`\nA ${ancho} PX`);
    const ctx = await browser.newContext({ viewport: { width: ancho, height: alto } });
    await interceptarHttps(ctx);
    const pagina = await ctx.newPage();
    const errores = [], pesos = {};
    pagina.on('console', m => { if (m.type() === 'error') errores.push(m.text()); });
    pagina.on('pageerror', e => errores.push(String(e)));
    pagina.on('response', async r => { if (/\/landing\//.test(r.url())) pesos[r.url().split('/').pop()] = (await r.request().sizes()).responseBodySize; });
    await pagina.goto(`http://localhost:${P}/landing`, { waitUntil: 'networkidle' });
    // Las imágenes de abajo se piden al acercarse
    for (let y = 0, fin = await pagina.evaluate(() => document.body.scrollHeight); y < fin; y += 500) {
      await pagina.evaluate(v => scrollTo(0, v), y);
      await sleep(60);
    }
    await pagina.waitForLoadState('networkidle');
    await pagina.evaluate(() => scrollTo(0, 0));
    await sleep(200);
    const m = await pagina.evaluate(medir);
    const total = Object.values(pesos).reduce((a, b) => a + b, 0);
    ok('sin errores en la consola', errores.length === 0, errores.length ? errores : undefined);
    ok('nada se sale de la pantalla', m.ancho <= 0 && m.afuera.length === 0, [m.ancho, m.afuera]);
    ok('cargan todas las imágenes, sin deformarse', m.rotas.length === 0 && m.deformes.length === 0, [m.rotas, m.deformes]);
    ok('la letra de la marca cargó', m.letra);
    ok('ningún texto baja de 14 px ni de 4,5:1 de contraste', m.chicos.length === 0 && m.tenues.length === 0, [m.chicos, m.tenues]);
    ok('lo que se toca mide 44 px o más', m.toques.every(h => h >= 44), m.toques);
    ok('en el mapa se leen las ocho combis', m.pisados === 0, m.pisados);
    ok('las fichas de los minutos se ven enteras', m.sueltas === 0, m.sueltas);
    ok('el teléfono se ve entero', Math.abs(m.fono[1] / m.fono[0] - 2.13) < 0.06, m.fono);
    ok('«Pida una demostración» se ve sin desplazarse', m.boton <= alto, [m.boton, alto]);
    if (ancho <= 600) ok('el celular baja menos de 110 kB en imágenes', total > 0 && total < 110_000 && !!pesos['ciudad-celular.svg'] && !pesos['ciudad.svg'], pesos);
    await pagina.screenshot({ path: `${S}/shots/landing-${ancho}.png`, fullPage: true });
    await ctx.close();
  }

  console.log('\nCON EL NÚMERO DE WHATSAPP PUESTO');
  await apagar();
  await arrancar({ WHATSAPP_VENTAS: '+51 987 654 321' });
  for (const [ancho, alto] of [[320, 640], [1280, 800]]) {
    const ctx = await browser.newContext({ viewport: { width: ancho, height: alto } });
    await interceptarHttps(ctx);
    const pagina = await ctx.newPage();
    await pagina.goto(`http://localhost:${P}/landing`, { waitUntil: 'networkidle' });
    const enlaces = await pagina.$$eval('.wa', l => l.map(a => a.href));
    ok(`a ${ancho} px, los dos botones abren el chat con ese número`, enlaces.length === 2 && enlaces.every(h => h.startsWith('https://wa.me/51987654321?text=')), enlaces);
    const m = await pagina.evaluate(medir);
    ok('entran, se leen y se pueden tocar', m.ancho <= 0 && m.afuera.length === 0 && m.tenues.length === 0 && m.toques.every(h => h >= 44), [m.ancho, m.afuera, m.tenues, m.toques]);
    await pagina.screenshot({ path: `${S}/shots/landing-whatsapp-${ancho}.png` });
    await ctx.close();
  }
  await apagar();
  await arrancar({ WHATSAPP_VENTAS: '987 654 321' });
  ok('un número sin código de país no prende el botón', !/wa\.me/.test((await pedir('/landing')).cuerpo.toString()));

  await browser.close();
  servidor.kill();
  console.log(fallas === 0 ? '\nTODO EN ORDEN' : `\n${fallas} FALLAS`);
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error('FALLA', e); process.exit(1); });
