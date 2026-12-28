// La central en un navegador de verdad, con veinte rutas simuladas.
//
// Hace lo que hace una persona del equipo y lo que hace dirección —mandar el
// parte, equivocarse, quedarse sin red, contestar, decidir, avisar— y mira en
// cada pantalla lo que no se ve leyendo el código: que nada se salga de
// costado, que ningún texto baje de 12, que lo que se toca con el dedo mida
// lo que un dedo. De paso deja las capturas en `shots/central/`.
const RAIZ = require('path').join(__dirname, '..');
const fs = require('fs');
const { chromium } = require('playwright-core');
const interceptarHttps = require('./cdn.js');
const { levantar } = require(RAIZ + '/herramientas/central-demo.js');
const SHOT = __dirname + '/shots/central';
const sleep = ms => new Promise(r => setTimeout(r, ms));

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined && c !== true ? '  → ' + JSON.stringify(e) : ''));
};
const paso = async (n, fn) => { try { await fn(); } catch (e) { ok(n, false, e.message.split('\n').slice(0, 3).join(' ')); } };

(async () => {
  fs.mkdirSync(SHOT, { recursive: true });
  const d = await levantar({ puerto: 3194 });
  const vacio = await levantar({ puerto: 3195, vacia: true });
  const listo = sleep(35000);          // que la flota ande y se corten las mudas
  const nav = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  const errores = [];
  const abrir = async (ancho, alto, usuario, { api = d.API, movil = ancho < 900 } = {}) => {
    const ctx = await nav.newContext({ viewport: { width: ancho, height: alto }, deviceScaleFactor: movil ? 2 : 1, isMobile: movil, hasTouch: movil, locale: 'es-PE', timezoneId: d.TZ });
    await interceptarHttps(ctx);
    const p = await ctx.newPage(); p.setDefaultTimeout(8000);
    p.on('pageerror', e => errores.push(`${usuario} ${ancho}: ${e.message}`));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errores.push(`${usuario} ${ancho}: ${m.text().slice(0, 200)}`); });
    await p.goto(api + '/central', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('input[name=usuario], input[autocomplete=username]', { timeout: 60000 });
    if (usuario) {
      await p.locator('input').nth(0).fill(usuario); await p.locator('input').nth(1).fill(d.CLAVE);
      await p.locator('form button.primario').click(); await p.waitForSelector('.marco main h1');
    }
    return p;
  };
  const ir = async (p, donde) => { await p.evaluate(h => { location.hash = h; }, '#/' + donde); await p.waitForTimeout(900); };
  // Lo que se mide en cada pantalla
  const medir = async (p, donde) => {
    const m = await p.evaluate(() => {
      const visible = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && !el.closest('.oculto'); };
      const chicos = [], dedos = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) { const el = w.currentNode.parentElement; if (!w.currentNode.textContent.trim() || !el || ['SCRIPT', 'STYLE'].includes(el.tagName) || !visible(el)) continue; if (parseFloat(getComputedStyle(el).fontSize) < 12) chicos.push(w.currentNode.textContent.trim().slice(0, 30)); }
      if (innerWidth < 900) for (const el of document.querySelectorAll('button, a.boton, a.linea, nav a, select, input:not([type=radio]):not([type=checkbox])')) { const r = el.getBoundingClientRect(); if (visible(el) && r.height < 40 && !el.closest('.columnas')) dedos.push(`${(el.textContent || el.name || '').trim().slice(0, 24)} ${Math.round(r.height)}`); }
      // Texto encimado: dos hojas con texto que ocupan el mismo lugar
      const hojas = [], pisados = [], cortados = [];
      const w2 = document.createTreeWalker(document.querySelector('main') || document.body, NodeFilter.SHOW_TEXT);
      while (w2.nextNode()) { const n = w2.currentNode, el = n.parentElement; if (!n.textContent.trim() || !visible(el) || el.closest('option, select, .enviar, .sinred, dialog') || (el.closest('details:not([open])') && !el.closest('summary'))) continue;
        // Lo que un contenedor recorta no se ve: cuenta solo la parte visible
        const tope = { l: -1e9, t: -1e9, r: 1e9, b: 1e9 };
        for (let c = el; c && c !== document.body; c = c.parentElement) if (getComputedStyle(c).overflowX !== 'visible') { const q = c.getBoundingClientRect(); tope.l = Math.max(tope.l, q.left); tope.r = Math.min(tope.r, q.right); tope.t = Math.max(tope.t, q.top); tope.b = Math.min(tope.b, q.bottom); }
        const g = document.createRange(); g.selectNodeContents(n); for (const q of g.getClientRects()) { const r = { left: Math.max(q.left, tope.l), right: Math.min(q.right, tope.r), top: Math.max(q.top, tope.t), bottom: Math.min(q.bottom, tope.b) }; if (r.right - r.left > 2 && r.bottom - r.top > 2) hojas.push({ r, t: n.textContent.trim().slice(0, 24), el }); } }
      for (let i = 0; i < hojas.length; i++) for (let j = i + 1; j < hojas.length; j++) { const a = hojas[i], b = hojas[j]; if (a.t === b.t && a.el === b.el) continue; const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top); if (x > 3 && y > 6) pisados.push(a.t + ' / ' + b.t); }
      for (const el of document.querySelectorAll('main .boton, main .etiqueta, main select, main textarea')) if (visible(el) && !el.closest('.dias, [style*="overflow"]') && (el.getBoundingClientRect().right > innerWidth + 1 || (el.closest('.panel') && el.getBoundingClientRect().right > el.closest('.panel').getBoundingClientRect().right + 1))) cortados.push('se sale: ' + (el.textContent || el.tagName).trim().slice(0, 30));
      for (const el of document.querySelectorAll('main .etiqueta, main .boton, main .opcion span, main .fila .dato:not(:empty), main dd, main h1, main h2, main th')) if (visible(el) && el.scrollWidth > el.clientWidth + 2 && el.clientWidth) cortados.push(el.textContent.trim().slice(0, 30));
      return { pisados: [...new Set(pisados)], cortados: [...new Set(cortados)], sobra: document.documentElement.scrollWidth - innerWidth, chicos: [...new Set(chicos)], dedos: [...new Set(dedos)] };
    });
    ok(`${donde}: no se sale de costado`, m.sobra <= 0, m.sobra);
    ok(`${donde}: ningún texto se encima ni se corta`, m.pisados.length + m.cortados.length === 0, [...m.pisados.slice(0, 6), ...m.cortados.slice(0, 6)]);
    ok(`${donde}: ningún texto baja de 12`, m.chicos.length === 0, m.chicos.slice(0, 8));
    ok(`${donde}: lo que se toca mide lo que un dedo`, m.dedos.length === 0, m.dedos.slice(0, 8));
  };
  // `PLANO=1` escribe dónde quedó cada bloque: sirve para revisar la
  // composición leyendo, cuando no se pueden abrir las capturas
  const plano = async (p, nombre) => { if (!process.env.PLANO) return; const l = await p.evaluate(() => [...document.querySelectorAll('main h1, main h2, main .panel, main .ficha, main .fila, main .boton, main .pildora, main .etiqueta, main .letrero, main .fila, main select, main input, main textarea, main tr, main .opcion, main .coop, main .columnas, main .pide, main .contesta, main .burbuja')].filter(e => e.getBoundingClientRect().width).slice(0, 70).map(e => { const r = e.getBoundingClientRect(); return `${e.tagName.toLowerCase()}.${String(e.className).split(' ').join('.')} ${Math.round(r.left)},${Math.round(r.top + scrollY)} ${Math.round(r.width)}x${Math.round(r.height)} ${e.children.length < 3 ? e.textContent.trim().slice(0, 40) : ''}`; })); console.log(`PLANO ${nombre}\n` + l.map(x => 'PLANO   ' + x).join('\n')); };
  const foto = async (p, nombre, entera = true) => { await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(150); await p.screenshot({ path: `${SHOT}/${nombre}.png`, fullPage: entera }); await medir(p, nombre); await plano(p, nombre); };

  console.log('\nLA PUERTA');
  await paso('puerta', async () => {
    const [a, b] = await Promise.all([abrir(1440, 900), abrir(390, 844)]);
    await foto(a, 'pc-01-entrar'); await foto(b, 'cel-01-entrar');
    await b.locator('input').nth(0).fill('yeny'); await b.locator('input').nth(1).fill('no-es-esta'); await b.locator('form button.primario').click();
    await b.waitForSelector('[role=alert]'); await foto(b, 'cel-01b-clave-mal');
    ok('una clave mala no entra y lo dice', await b.locator('.marco').count() === 0);
    await a.context().close(); await b.context().close();
  });

  await listo;
  const pantallas = [['hoy', '02-hoy'], ['rutas', '03-rutas'], ['rutas/18A', '04-ruta'], ['senal', '12-senal'], ['senal/18A', '13-senal-ruta'], ['senal/50', '14-senal-sin-recorrido'], ['partes', '05-partes'], ['asuntos', '06-asuntos'], ['asuntos/1', '07-asunto'],
    ['cooperativas', '08-cooperativas'], ['cooperativas/PUENTE', '09-cooperativa'], ['mensajes', '10-mensajes'], ['mensajes/TOTORA', '11-conversacion']];
  const fichas = (await d.pedir('/central/clientes', { metodo: 'GET', cookie: (await d.pedir('/central/login', { cuerpo: { usuario: 'direccion', clave: d.CLAVE } })).cookie })).clientes;
  const resolver = (h) => h === 'cooperativas/PUENTE' ? 'cooperativas/' + fichas.find(k => k.companyId === 'PUENTE').id : h;
  console.log('\nDIRECCIÓN, EN COMPUTADORA Y CELULAR');
  await Promise.all([[1440, 900, 'pc'], [390, 844, 'cel']].map(([w, h, n]) => paso('recorrido ' + n, async () => {
    const p = await abrir(w, h, 'direccion');
    for (const [donde, nombre] of pantallas) { await ir(p, resolver(donde)); await foto(p, `${n}-${nombre}`); }
    await p.context().close();
  })));
  console.log('\nDÓNDE SE QUEDA SIN SEÑAL');
  await paso('señal', async () => {
    const p = await abrir(1440, 900, 'direccion');
    await ir(p, 'senal/18A'); await p.waitForSelector('.mapa .leaflet-marker-icon');
    const n = await p.locator('[role=table] .numero').count();
    ok('cada tramo de la tabla está en el mapa, con el mismo número', n >= 2 && await p.locator('.mapa .numero').count() === n && await p.locator('.mapa path.tramo').count() === n, n);
    ok('el tramo se ve: ámbar y más grueso que el recorrido', await p.evaluate(() => { const v = (q) => getComputedStyle(document.querySelector(q)); return v('.mapa path.tramo').stroke !== v('.mapa path.trazo').stroke && parseFloat(v('.mapa path.tramo').strokeWidth) > 2 * parseFloat(v('.mapa path.trazo').strokeWidth); }));
    const antes = await p.locator('.mapa path.tramo').first().getAttribute('d');
    await p.locator('.mapa .leaflet-marker-icon').first().click(); await p.waitForTimeout(700);
    ok('tocar un número acerca el mapa', await p.locator('.mapa path.tramo').first().getAttribute('d') !== antes);
    await foto(p, 'pc-13b-senal-cerca');
    await p.evaluate(() => window.scrollTo(0, 300)); await p.waitForTimeout(200);
    ok('la cabecera queda encima del mapa', await p.evaluate(() => !!document.elementFromPoint(700, 30).closest('.tope')));
    await p.context().close();
    // Sin Leaflet la página sigue sirviendo
    const q = await abrir(1440, 900, 'direccion'); await q.route('**/vendor/leaflet/**', r => r.abort());
    await ir(q, 'senal/18A'); await q.waitForSelector('text=El mapa no cargó'); ok('si el mapa no carga lo dice, y la tabla queda', await q.locator('[role=table] .numero').count() === n);
    await q.context().close();
  });
  console.log('\nLOS ANCHOS DEL MEDIO');
  await Promise.all([[320, 640], [768, 1024], [1024, 768]].map(([w, h]) => paso('ancho ' + w, async () => {
    const p = await abrir(w, h, 'direccion');
    for (const [donde] of pantallas) { await ir(p, resolver(donde)); await medir(p, `${w} px, ${donde}`); }
    await ir(p, 'hoy'); await p.screenshot({ path: `${SHOT}/ancho-${w}.png`, fullPage: true });
    await p.context().close();
  })));

  console.log('\nEL EQUIPO MANDA SU PARTE');
  let h;
  await paso('parte', async () => {
    h = await abrir(390, 844, 'hernan');
    await foto(h, 'cel-20-equipo-hoy');
    await ir(h, 'partes'); await foto(h, 'cel-21-parte-vacio');
    await h.locator('.enviar button.primario').click(); await h.waitForTimeout(300);
    ok('vacío no sale, y dice cuánto falta', /por completar/.test(await h.innerText('.enviar')));
    await foto(h, 'cel-22-parte-falta');
    const n = await h.locator('.coop').count(); ok('le tocan sus cuatro cooperativas', n === 4, n);
    for (let i = 0; i < n; i++) await h.locator('.coop').nth(i).locator('label.opcion').nth(i === 0 ? 2 : 0).click();
    await h.locator('.coop').nth(0).locator('textarea').fill('Cuatro combis sin datos desde el mediodía. Recargan mañana.');
    await h.locator('textarea').nth(1).fill('Día movido. Llamé a tres de las cuatro cooperativas.');
    await h.reload(); await h.waitForSelector('.coop');
    ok('recargar no pierde lo escrito', /Recargan mañana/.test(await h.locator('.coop').nth(0).locator('textarea').inputValue()));
    await foto(h, 'cel-23-parte-lleno');
    await h.context().setOffline(true); await h.locator('.enviar button.primario').click(); await h.waitForSelector('.enviar [role=alert]');
    ok('sin red no dice que salió', !/enviado/.test(await h.innerText('h1'))); await foto(h, 'cel-24-parte-sin-red');
    await h.context().setOffline(false); await h.waitForTimeout(500);
    await h.locator('.enviar button.primario').click(); await h.waitForSelector('h1:has-text("está enviado")');
    await foto(h, 'cel-25-parte-enviado');
    const pc = await abrir(1440, 900, 'gladys'); await foto(pc, 'pc-20-equipo-hoy'); await ir(pc, 'partes'); await foto(pc, 'pc-21-equipo-parte');
    await pc.locator('button:has-text("Corregir")').click(); await foto(pc, 'pc-22-equipo-corregir'); await pc.context().close();
  });
  console.log('\nDIRECCIÓN CONTESTA Y DECIDE');
  await paso('contestar', async () => {
    const p = await abrir(1440, 900, 'direccion');
    await ir(p, 'partes');
    const suyo = p.locator('article', { hasText: 'Hernán Coaquira' });
    await suyo.locator('button:has-text("Responder")').click(); await suyo.locator('textarea').fill('Bien. Avísame cuando recarguen.');
    await suyo.locator('button:has-text("Responder")').click(); await p.waitForSelector('text=Tu respuesta');
    await h.reload(); await h.waitForSelector('text=Dirección te respondió'); ok('la respuesta le llega a quien mandó el parte', true);
    await foto(h, 'cel-26-parte-respondido');
    await ir(p, 'asuntos/1'); await p.locator('textarea').fill('Reunión el sábado. Sin bono por ahora.'); await p.locator('button:has-text("Dar mi decisión")').click();
    await p.waitForSelector('text=decidió'); await foto(p, 'pc-30-decision');
    ok('decidido, deja de esperar decisión', !/Esperan tu decisión/.test(await p.innerText('main')));
    await ir(p, 'mensajes'); await p.locator('button:has-text("Nuevo aviso")').click(); await p.locator('dialog textarea').fill('Mañana desde las 9 atendemos por teléfono.');
    await p.locator('dialog .marcar').nth(1).click(); await p.locator('dialog .marcar').nth(2).click(); await p.screenshot({ path: SHOT + '/pc-31-aviso.png' });
    await p.locator('dialog button.primario').click(); await p.waitForTimeout(200); await p.screenshot({ path: SHOT + '/pc-32-aviso-confirmar.png' });
    ok('antes de mandar dice a cuántas', /2 cooperativas/.test(await p.innerText('dialog')));
    await p.locator('dialog button.primario').click(); await p.waitForSelector('dialog', { state: 'detached' }); ok('y sale', true);
    await ir(p, 'asuntos'); await p.locator('button:has-text("+ Asunto")').click(); await p.waitForTimeout(400); await p.screenshot({ path: SHOT + '/pc-33-nuevo-asunto.png' });
    await p.keyboard.press('Escape'); await ir(p, 'hoy');
    await p.context().setOffline(true); await p.waitForSelector('text=Sin conexión con el servidor', { timeout: 25000 }); await foto(p, 'pc-34-sin-conexion');
    ok('sin red dice de qué hora es lo que se ve', /es de las \d/.test(await p.innerText('.sinred')));
    await p.context().close();
  });
  if (h) await h.context().close();
  console.log('\nCUANDO ALGO SALE MAL');
  await paso('tropiezos', async () => {
    const p = await abrir(1440, 900, 'gladys');
    // La nota llega, la respuesta se pierde, y la persona vuelve a apretar
    await ir(p, resolver('cooperativas/PUENTE'));
    let perdida = false;
    await p.route('**/central/clientes/*/notas', async (r) => { if (perdida) return r.continue(); perdida = true; await r.fetch(); await r.abort(); });
    await p.locator('main textarea').first().fill('Quedamos para el sábado a las 7'); await p.locator('button:has-text("Anotar")').click();
    await p.waitForSelector('text=no se duplica'); ok('si la respuesta se pierde, no dice ni que sí ni que no', true);
    await p.locator('button:has-text("Anotar")').click(); await p.waitForSelector('[role=table] >> text=Quedamos para el sábado a las 7');
    ok('y mandarla otra vez no la duplica', await p.locator('[role=table] >> text=Quedamos para el sábado a las 7').count() === 1);
    // El campo de fecha pasa por años imposibles mientras se teclea
    await ir(p, 'asuntos/2'); const fecha = p.locator('main input[type=date]');
    await fecha.fill('0002-03-09'); await p.waitForTimeout(1000); const quejas = await p.locator('main [role=alert]').count();
    await fecha.fill('2027-03-09'); await p.waitForTimeout(1500); await p.reload(); await p.waitForSelector('main input[type=date]');
    ok('la fecha se guarda sola, y la que está a medias no', quejas === 0 && await fecha.inputValue() === '2027-03-09', [quejas, await fecha.inputValue()]);
    await p.evaluate(() => { location.hash = '#/%'; }); await p.waitForTimeout(400);
    ok('un enlace mal copiado abre Hoy, no una página en blanco', await p.locator('main h1').count() === 1 && /Hoy/.test(await p.innerText('main h1')));
    await ir(p, 'partes'); await p.locator('button:has-text("Corregir")').click(); await p.locator('main textarea').last().fill('Esto es privado');
    await p.locator('header button:has-text("Salir")').click(); await p.waitForSelector('input[autocomplete=username]');
    ok('al salir no queda el borrador en la computadora', await p.evaluate(() => !JSON.stringify({ ...sessionStorage }).includes('privado')));
    await p.context().close();
  });
  console.log('\nVACÍA, EL PRIMER DÍA');
  await paso('vacía', async () => {
    const [a, b] = await Promise.all([abrir(1440, 900, 'direccion', { api: vacio.API }), abrir(390, 844, 'yeny', { api: vacio.API })]);
    for (const s of ['hoy', 'rutas', 'senal', 'partes', 'asuntos', 'cooperativas', 'mensajes']) { await ir(a, s); await foto(a, 'pc-40-vacia-' + s); await ir(b, s); await foto(b, 'cel-40-vacia-' + s); }
    await a.context().close(); await b.context().close();
  });
  console.log('\nLAS CUENTAS, EN EL PANEL DEL CREADOR');
  await paso('equipo', async () => {
    const ctx = await nav.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-PE', timezoneId: d.TZ }); await interceptarHttps(ctx);
    const p = await ctx.newPage(); p.setDefaultTimeout(8000); p.on('pageerror', e => errores.push('creador: ' + e.message));
    await p.goto(d.API + '/creador', { waitUntil: 'domcontentloaded' }); await p.waitForSelector('input', { timeout: 60000 }); await p.locator('input').first().fill(d.CREADOR); await p.click('button:has-text("Entrar")');
    await p.click('button:has-text("EQUIPO")'); await p.waitForSelector('text=Yeny Apaza'); await p.screenshot({ path: SHOT + '/pc-50-creador-equipo.png' });
    await p.click('button:has-text("+ Nueva cuenta")'); await p.fill('#eq-nombre', 'Nilda Cutipa'); await p.fill('#eq-usuario', 'nilda'); await p.fill('#eq-clave', 'una-clave-larga'); await p.screenshot({ path: SHOT + '/pc-51-creador-cuenta.png' });
    await p.click('button:has-text("Crear cuenta")'); await p.waitForSelector('td:has-text("Nilda Cutipa")'); ok('se crea una cuenta desde el panel', true);
    await ctx.close();
  });
  ok('ninguna página tiró un error', errores.length === 0, errores.slice(0, 6));
  await nav.close(); d.salir(); vacio.salir();
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTODO OK');
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
