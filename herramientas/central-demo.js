// La central con VEINTE rutas simuladas, para mirarla antes de tenerlas.
//
//   node herramientas/central-demo.js            (abre en http://localhost:3777/central)
//
// Levanta su PROPIO servidor con una base nueva en la carpeta temporal, así
// que no puede tocar la de producción ni aunque quiera: no acepta una
// dirección. Todo es inventado —cooperativas, personas, teléfonos, partes—;
// lo único real son las calles de Juliaca del manual.
//
// La flota entra por la puerta, como en `flota.js`: login de verdad y
// posiciones por `POST /gps`. Lo que la pantalla muestra en vivo es lo que el
// servidor calculó, no un número puesto a mano.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const RAIZ = path.join(__dirname, '..');
const Database = require(RAIZ + '/server/node_modules/better-sqlite3');
const WebSocket = require(RAIZ + '/server/node_modules/ws');
const { hashPassword } = require(RAIZ + '/server/base.js');
const CALLES = require(RAIZ + '/manual/rutas-demo.json');

// Nuevas en cada corrida: una clave escrita acá sería pública
const alAzar = () => require('crypto').randomBytes(5).toString('hex');
const CREADOR = 'creador-' + alAzar(), CLAVE = 'demo-' + alAzar();
const dormir = ms => new Promise(r => setTimeout(r, ms));

// [código, nombre, rutas, encargado, etapa, contacto]
const COOPERATIVAS = [
  ['ALTIPLANO', 'Transportes Altiplano', 'yeny'], ['CELESTE', 'Cooperativa Ruta Celeste', 'yeny'],
  ['CHASQUI', 'El Chasqui Express', 'yeny'], ['TOTORA', 'Cooperativa La Totora', 'yeny'],
  ['NEVADO', 'Nevado Blanco', 'hernan'], ['QORI', 'Cooperativa Qori Inti', 'hernan'],
  ['CERROS', 'Tres Cerros', 'hernan'], ['VIENTOS', 'Vientos del Sur', 'hernan'],
  ['SURCO', 'Cooperativa El Surco', 'gladys'], ['PUENTE', 'Puente Nuevo', 'gladys'],
  ['ESPIGA', 'Cooperativa La Espiga', 'gladys'], ['AURORA', 'Transportes Aurora', 'gladys'],
];
// código, cooperativa, nombre, flota, en ruta, y lo raro
const RUTAS = [
  ['18A', 'ALTIPLANO', 'Norte ⇄ Taparachi', 14, 12], ['18B', 'ALTIPLANO', 'Oeste ⇄ Santa Bárbara', 8, 7, { mudas: 1 }],
  ['5C', 'CELESTE', 'Aeropuerto ⇄ Plaza', 9, 8], ['5D', 'CELESTE', 'La Capilla ⇄ Túpac Amaru', 7, 6, { desorden: 1 }],
  ['22', 'CHASQUI', 'Salida Cusco ⇄ Universidad', 12, 10], ['22R', 'CHASQUI', 'Rancho ⇄ Mercado', 6, 5],
  ['31', 'TOTORA', 'Salida Puno ⇄ Manco Cápac', 11, 9, { desorden: 1 }],
  ['7A', 'NEVADO', 'Villa Médica ⇄ Centro', 9, 7, { sos: 1 }], ['7B', 'NEVADO', 'Mariano Melgar ⇄ Centro', 8, 6],
  ['40', 'QORI', 'Huancané ⇄ Plaza', 10, 8], ['41', 'QORI', 'Cancollani ⇄ Mercado', 6, 5],
  ['12', 'CERROS', 'Escuri ⇄ Terminal', 8, 6, { mudas: 4 }],
  ['15', 'VIENTOS', 'San José ⇄ Cerro Colorado', 7, 0, { nadie: 1 }], ['15X', 'VIENTOS', 'Expreso San José', 5, 4],
  ['9', 'SURCO', 'Santa Adriana ⇄ Centro', 9, 7], ['9N', 'SURCO', 'Nocturno Santa Adriana', 4, 0, { noche: 1 }],
  ['27', 'PUENTE', 'Maravillas ⇄ Plaza', 10, 8], ['28', 'PUENTE', 'Unión ⇄ Terminal', 8, 5, { baja: 1 }],
  ['33', 'ESPIGA', 'Los Choferes ⇄ Mercado', 7, 5, { solos: 1 }],
  ['50', 'AURORA', 'Nueva Esperanza ⇄ Centro', 6, 0, { nueva: 1 }],
];
const CUENTAS = [
  ['direccion', 'Dirección', 'direccion', true], ['yeny', 'Yeny Apaza', 'equipo', true],
  ['hernan', 'Hernán Coaquira', 'equipo', false], ['gladys', 'Gladys Chambi', 'equipo', false],
];

// ─── La geometría: las dos calles del manual, repartidas ───────
const rad = g => g * Math.PI / 180;
const metros = (a, b) => {
  const m = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(m));
};
const medir = pts => { const ac = [0]; for (let i = 1; i < pts.length; i++) ac.push(ac[i - 1] + metros(pts[i - 1], pts[i])); return { pts, ac, largo: ac[ac.length - 1] }; };
const puntoEn = (t, d) => {
  const x = Math.max(0, Math.min(d, t.largo)); let i = 1; while (i < t.ac.length - 1 && t.ac[i] < x) i++;
  const s = t.ac[i] - t.ac[i - 1], k = s > 0 ? (x - t.ac[i - 1]) / s : 0, a = t.pts[i - 1], b = t.pts[i];
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
};
const calleDe = (n) => { const c = CALLES[n % 2 ? '18B' : '18A']; return { ida: c.ida, vuelta: c.vuelta }; };
const KMH = 22;

async function levantar(op = {}) {
  let srv;
  try { return await armar(op, (s) => { srv = s; }); } catch (e) { if (srv) srv.kill(); throw e; }
}
async function armar({ puerto = 3777, carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'central-demo-')), hora = 18, vacia = false } = {}, avisar) {
  const API = `http://localhost:${puerto}`, DB = path.join(carpeta, 'demo.db');
  // La hora de la demo no depende de cuándo se corre: se elige un huso donde
  // ahora sea la tarde, que es cuando se manda el parte.
  let mas = hora - new Date().getUTCHours(); if (mas > 12) mas -= 24; if (mas < -11) mas += 24;
  const TZ = `Etc/GMT${mas > 0 ? '-' + mas : '+' + -mas}`;
  process.env.TZ = TZ;
  let log = '';
  const servidor = spawn('node', [RAIZ + '/server/index.js'], {
    env: { ...process.env, PORT: String(puerto), DB_FILE: DB, MODO: 'demo', TZ, STATE_INTERVAL_MS: '1500',
      DISPATCH_PASSWORD: CLAVE, CREATOR_PASSWORD: CREADOR, CREATOR_PATH: '/creador' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  avisar(servidor);
  servidor.stdout.on('data', d => { log += d; }); servidor.stderr.on('data', d => { log += d; });
  const salir = () => { viva = false; servidor.kill(); };
  let viva = true;
  for (let i = 0; ; i++) {
    await dormir(250);
    try { if ((await fetch(API + '/ping')).ok) break; } catch {}
    if (i > 80 || servidor.exitCode !== null) throw new Error('el servidor no arrancó:\n' + log);
  }
  const pedir = async (ruta, { metodo = 'POST', token, cookie, cuerpo } = {}) => {
    const r = await fetch(API + ruta, { method: metodo, headers: { 'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${metodo} ${ruta} → ${r.status} ${JSON.stringify(j)}`);
    j.cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    return j;
  };
  const cr = (await pedir('/creador/login', { cuerpo: { password: CREADOR } })).token;
  for (const [usuario, nombre, rol, puedeAvisar] of CUENTAS) await pedir('/creador/equipo', { token: cr, cuerpo: { usuario, nombre, rol, puedeAvisar, clave: CLAVE } });
  const salida = { API, puerto, TZ, CLAVE, CREADOR, CUENTAS, servidor, salir, pedir, log: () => log };

  // La cooperativa que el servidor crea sola queda apagada: acá sobra
  const base = (await pedir('/creador/empresas', { metodo: 'GET', token: cr })).empresas[0].companyId;
  await pedir(`/creador/empresas/${base}/datos`, { metodo: 'PUT', token: cr, cuerpo: { name: 'Cooperativa Dos de Mayo' } });
  await pedir(`/creador/empresas/${base}/estado`, { token: cr, cuerpo: { activa: false } });
  if (vacia) return salida;

  for (const [companyId, name] of COOPERATIVAS) {
    const suyas = RUTAS.filter(r => r[1] === companyId);
    await pedir('/creador/empresas', { token: cr, cuerpo: { companyId, name, ruta: suyas[0][0], nombreRuta: suyas[0][2], despacho: 'desp-' + companyId.toLowerCase(), clave: CLAVE } });
    for (const r of suyas.slice(1)) await pedir(`/creador/empresas/${companyId}/rutas`, { token: cr, cuerpo: { routeId: r[0], name: r[2] } });
  }
  let n = 0;
  const flota = [];
  const db = new Database(DB); db.pragma('busy_timeout = 5000');
  const hash = hashPassword(CLAVE), ahora = Date.now();
  for (const [routeId, companyId, , combis, enRuta, raro = {}] of RUTAS) {
    const calle = calleDe(n), total = medir(calle.ida).largo + medir(calle.vuelta).largo;
    if (!raro.nueva) await pedir(`/creador/empresas/${companyId}/rutas/${routeId}/recorrido`, { metodo: 'PUT', token: cr,
      cuerpo: { tramos: { ida: calle.ida.map(([lat, lng]) => ({ lat, lng })), vuelta: calle.vuelta.map(([lat, lng]) => ({ lat, lng })) } } });
    // El objetivo que le toca a esta cantidad de combis en esta calle
    const objetivo = +(total / (KMH / 3.6) / 60 / Math.max(1, enRuta || combis)).toFixed(1);
    db.prepare('UPDATE routes SET targetGapMin = ? WHERE routeId = ?').run(objetivo, routeId);
    for (let i = 0; i < combis; i++) {
      const v = `${routeId}-${String(i + 1).padStart(2, '0')}`, u = 'ch-' + v.toLowerCase();
      db.prepare('INSERT INTO vehicles (vehicleId, label, routeId, createdAt, companyId) VALUES (?,?,?,?,?)').run(v, 'Demo ' + v, routeId, ahora - 90 * 864e5, companyId);
      db.prepare(`INSERT INTO users (unitId, driverName, name, role, passHash, createdAt, routeId, companyId, vehicleId) VALUES (?,?,?,'driver',?,?,?,?,?)`)
        .run(u, 'Chofer simulado', 'Chofer simulado', hash, ahora - 90 * 864e5, routeId, companyId, v);
      if (i < enRuta) flota.push({ u, i, n, calle: { ida: medir(calle.ida), vuelta: medir(calle.vuelta) }, total,
        desde: (i + (raro.desorden ? 0.42 * Math.sin(i * 2.3) : 0.06 * Math.sin(i * 1.9 + n))) / enRuta, muda: i < (raro.mudas || 0) });
    }
    n++;
  }
  sembrarHistoria(db, ahora);
  sembrarSenal(db, ahora);
  await sembrarCentral(db, pedir, ahora);
  db.close();

  // Los paneles de Despacho, conectados; el de La Espiga no, a propósito
  for (const [c] of COOPERATIVAS) {
    if (c === 'AURORA') continue;
    const t = await pedir('/auth/login', { cuerpo: { user: 'desp-' + c.toLowerCase(), password: CLAVE } });
    if (c === 'ESPIGA') continue;
    const ws = new WebSocket(`ws://localhost:${puerto}`); ws.on('error', () => {}); ws.on('message', () => {});
    await new Promise(r => ws.on('open', r)); ws.send(JSON.stringify({ type: 'identify', token: t.token }));
  }
  for (const f of flota) f.token = (await pedir('/auth/login', { cuerpo: { user: f.u, password: CLAVE } })).token;
  const epoca = Date.now();
  (async () => {
    while (viva) {
      const t = Date.now(), s = (t - epoca) / 1000;
      await Promise.all(flota.map(async (f) => {
        if (f.muda && s > 20) return;
        const k = f.i + f.n * 3;
        const d = ((f.desde + 1) * f.total + KMH / 3.6 * (s + 3 * Math.sin(s / 23 + k))) % f.total;
        const ida = d < f.calle.ida.largo;
        const [lat, lng] = puntoEn(ida ? f.calle.ida : f.calle.vuelta, ida ? d : d - f.calle.ida.largo);
        await fetch(API + '/gps', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + f.token },
          body: JSON.stringify({ presencia: 'ruta', posiciones: [{ timestamp: t, precision: 9 + k % 7,
            lat: lat + (5 * Math.sin(s * 1.7 + k) + 3 * Math.sin(s * 0.63 + k * 3)) / 111320, lng: lng + 5 * Math.cos(s * 1.3 + k * 2) / 107000,
            speed: Math.round(KMH * (1 + 0.13 * Math.cos(s / 23 + k)) + Math.random() * 2) }] }) }).catch(() => {});
      }));
      await dormir(3000);
    }
  })();
  return salida;
}

// Cuatro semanas de turnos y vueltas
function sembrarHistoria(db, ahora) {
  let sem = 7; const azar = () => { sem = sem * 16807 % 2147483647; return sem / 2147483647; };
  const turno = db.prepare("INSERT INTO shifts (personId, vehicleId, routeId, role, startedAt, lastSeenAt, endedAt) VALUES (?,?,?,'driver',?,?,?)");
  const vuelta = db.prepare('INSERT INTO laps (unitId, routeId, startedAt, finishedAt, durationSec, avgSpeed, brechaProm, objetivoSec, parcial, progresoInicial) VALUES (?,?,?,?,?,?,?,?,0,0.01)');
  const cero = new Date(ahora); cero.setHours(0, 0, 0, 0);
  db.transaction(() => {
    RUTAS.forEach(([routeId, , , combis, , raro = {}], n) => {
      if (raro.nueva) return;
      const obj = Math.round(db.prepare('SELECT targetGapMin FROM routes WHERE routeId = ?').get(routeId).targetGapMin * 60);
      const orden = raro.desorden ? 0.55 : 0.18 + (n % 5) * 0.045;
      for (let d = 27; d >= 0; d--) {
        if (d === 0 && (raro.nadie || raro.noche)) continue;
        const dia = new Date(cero); dia.setDate(dia.getDate() - d);
        const domingo = dia.getDay() === 0, parte = raro.baja && d <= 7 ? 0.45 : domingo ? 0.6 : 0.9;
        for (let i = 0; i < combis; i++) {
          if (azar() > parte) continue;
          const v = `${routeId}-${String(i + 1).padStart(2, '0')}`;
          let t = dia.getTime() + ((raro.noche ? 19 : 5.6) + azar() * 1.4) * 36e5; const ini = t;
          for (let k = 0, c = (raro.noche ? 2 : 5) + Math.floor(azar() * 3); k < c; k++) {
            const dur = Math.round(3300 * (0.9 + azar() * 0.25));
            if (t + dur * 1000 > ahora - 18e5) break;
            const b = Math.round(obj * (1 + (azar() + azar() - 1) * orden));
            vuelta.run(v, routeId, t, t + dur * 1000, dur, 20, b, obj); t += dur * 1000 + 9e5;
          }
          if (t > ini) turno.run('ch-' + v.toLowerCase(), v, routeId, ini - 6e5, t, t);
        }
      }
      if (raro.sos) db.prepare("INSERT INTO messages (kind, unitId, driverName, routeId, vehicleId, timestamp) VALUES ('sos',?,'Chofer simulado',?,?,?)")
        .run('ch-' + routeId.toLowerCase() + '-02', routeId, routeId + '-02', ahora - 7 * 6e4);
    });
  })();
}

// Cuatro semanas de cortes: unas calles donde se repite y ruido por toda la
// ruta (teléfonos apagados, saldo que se acaba, un corte cualquiera). Los
// lugares son de la calle, así que las rutas que la comparten los comparten.
const HUECOS_CALLE = [[0.19, 0.225, 0.16], [0.46, 0.475, 0.08], [0.71, 0.75, 0.11]];   // de dónde a dónde del circuito, y en qué parte de las pasadas
function sembrarSenal(db, ahora) {
  let sem = 11; const azar = () => { sem = sem * 16807 % 2147483647; return sem / 2147483647; };
  const { puntoEnMetros, metrosEntre } = require(RAIZ + '/server/senal.js'), { CELDA_M, cuandoEs } = require(RAIZ + '/server/ritmo.js');
  const corte = db.prepare(`INSERT INTO huecos (vehicleId, routeId, companyId, startedAt, endedAt, durationSec, latDesde, lngDesde, latHasta, lngHasta, progresoDesde, progresoHasta, metros, kmh, presencia, recuperadas, cierre)
    VALUES (@v, @ruta, @coop, @ini, @fin, @seg, @a1, @o1, @a2, @o2, @p1, @p2, 0, 0, 'ruta', @rec, @cierre)`);
  const pasada = db.prepare("INSERT INTO ritmo VALUES (?,?,?,?,?,12,?,?,?,0,0) ON CONFLICT DO UPDATE SET pasadas = pasadas + excluded.pasadas");
  const tramo = (pts) => { const ac = [0]; for (let i = 1; i < pts.length; i++) ac.push(ac[i - 1] + metrosEntre(...pts[i - 1], ...pts[i])); return { puntos: pts.map(([lat, lng]) => ({ lat, lng })), acumulado: ac, largoM: ac[ac.length - 1] }; };
  db.transaction(() => RUTAS.forEach(([routeId, coop, , , , raro = {}], n) => {
    if (raro.nueva) return;
    // Con los metros del servidor: las pasadas se guardan con el largo que él midió
    const c = calleDe(n), geo = { ida: tramo(c.ida), vuelta: tramo(c.vuelta) }, largo = geo.ida.largoM + geo.vuelta.largoM;
    const variante = db.prepare('SELECT variantId FROM route_variants WHERE routeId = ? AND activa = 1').get(routeId).variantId;
    const poner = (v, t, p1, p2, seg, rec, cierre = 'volvio') => {
      const a = puntoEnMetros(geo, p1 * largo), b = puntoEnMetros(geo, p2 * largo), fin = cierre === 'volvio';
      corte.run({ v, ruta: routeId, coop, ini: Math.round(t), fin: fin ? Math.round(t + seg * 1000) : null, seg: fin ? Math.round(seg) : null, a1: a.lat, o1: a.lng, a2: fin ? b.lat : null, o2: fin ? b.lng : null, p1, p2: fin ? p2 : null, rec, cierre });
    };
    // Cada ruta sufre distinto: con otra cantidad de choferes en cada operador
    const mal = [1, .5, .2, .8, .05][n % 5];
    for (const l of db.prepare('SELECT unitId v, startedAt t, durationSec s FROM laps WHERE routeId = ? ORDER BY id').all(routeId)) {
      const { dia, semana } = cuandoEs(l.t);
      for (let k = 0; k * CELDA_M < largo; k++) pasada.run(routeId, variante, Math.round(largo), k, dia, semana, 1, 33);
      HUECOS_CALLE.forEach(([de, a, cuanto], i) => { if (azar() < cuanto * mal && (Number(l.v.split('-').pop()) + i) % 3) {
        const p1 = de + (azar() - .5) * .008, p2 = a + (azar() - .5) * .008; poner(l.v, l.t + p1 * l.s * 1000, p1, p2, (p2 - p1) * l.s * (.9 + azar() * .4) + 20, 4 + Math.floor(azar() * 9)); } });
      if (azar() < .05) { const p = azar() * .95; poner(l.v, l.t + p * l.s * 1000, p, p + .008, 40 + azar() * 50, 3); }
      if (azar() < .06) { const p = azar() * .95; poner(l.v, l.t + p * l.s * 1000, p, p + .01, 60 + azar() * 600, 0, azar() < .3 ? 'no_volvio' : 'volvio'); }
      if (azar() < .008) { const p = azar() * .5; poner(l.v, l.t + p * l.s * 1000, p, p + .3, 1500 + azar() * 3000, 90); }
    }
  }))();
}

// Lo que escribió el equipo: por la API, como lo escribiría una persona. Las
// fechas de atrás se corrigen después, que es lo único que la API no deja.
async function sembrarCentral(db, pedir, ahora) {
  const ck = {};
  for (const [u] of CUENTAS) ck[u] = (await pedir('/central/login', { cuerpo: { usuario: u, clave: CLAVE } })).cookie;
  const como = (u) => (ruta, cuerpo) => pedir('/central' + ruta, { cookie: ck[u], cuerpo, metodo: cuerpo ? 'POST' : 'GET' });
  const dir = como('direccion'), yeny = como('yeny'), hernan = como('hernan'), gladys = como('gladys');
  const ks = (await dir('/clientes')).clientes, id = (c) => ks.find(k => k.companyId === c).id;
  for (const [c, , quien] of COOPERATIVAS) await dir('/clientes/' + id(c), { responsable: quien, etapa: c === 'AURORA' || c === 'ESPIGA' ? 'prueba' : 'servicio' });
  const GENTE = { ALTIPLANO: ['Rosa Ticona', 'Presidenta', '951 000 101'], CELESTE: ['Fredy Cutipa', 'Gerente', '951 000 102'], NEVADO: ['Lucio Vilca', 'Despachador', '951 000 103'],
    CERROS: ['Nilda Arapa', 'Presidenta', '951 000 104'], PUENTE: ['Edwin Larico', 'Gerente', '951 000 105'], AURORA: ['Delia Machaca', 'Presidenta', '951 000 106'] };
  for (const [c, [nombre, cargo, telefono]] of Object.entries(GENTE)) await dir(`/clientes/${id(c)}/contactos`, { nombre, cargo, telefono });
  const notas = [
    [gladys, 'PUENTE', 'visita', 'Fui a su paradero. Dicen que en la 28 varios choferes dejaron de abrir la app porque les gasta batería.', 2],
    [gladys, 'PUENTE', 'llamada', 'Edwin pide una reunión con todos los choferes de la 28 este sábado.', 0.2],
    [gladys, 'AURORA', 'visita', 'Firmaron la prueba de 30 días. Falta dibujar el recorrido con su despachador.', 1],
    [hernan, 'CERROS', 'llamada', 'La mitad de los teléfonos de la 12 se quedó sin datos. Van a recargar mañana temprano.', 0.1],
    [hernan, 'NEVADO', 'visita', 'Capacité al nuevo despachador. Quedó practicando con la 7B.', 3],
    [yeny, 'ALTIPLANO', 'llamada', 'Todo bien. Preguntan si pueden sumar dos combis a la 18A en enero.', 1], [yeny, 'CELESTE', 'visita', 'Revisé las brechas de la 5D con ellos. Salen juntas del paradero en la mañana.', 1],
  ];
  for (const [quien, c, tipo, texto, hace] of notas) { await quien(`/clientes/${id(c)}/notas`, { tipo, texto }); db.prepare('UPDATE central_notas SET creadoEn = ? WHERE id = (SELECT MAX(id) FROM central_notas)').run(ahora - hace * 864e5); }
  const p1 = (await gladys('/clientes', { nombre: 'Cooperativa Lago Azul' })).id; await gladys(`/clientes/${p1}/notas`, { tipo: 'llamada', texto: 'Tienen 3 rutas. Quieren ver una demostración después de Reyes.' });
  await yeny('/clientes', { nombre: 'Transportes Santa Lucía' });
  const dia = (mas) => { const d = new Date(ahora + mas * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const abrir = async (quien, a, hace) => { const r = await quien('/asuntos', a); db.prepare('UPDATE central_asuntos SET creadoEn = ?, vence = COALESCE(?, vence) WHERE id = ?').run(ahora - hace * 864e5, a.vencia || null, r.id); return r.id; };
  const a1 = await abrir(gladys, { titulo: 'La 28 bajó a la mitad de combis: ¿bono de datos o reunión?', detalle: 'Los choferes dicen que la app les gasta batería y datos. Edwin ofrece juntar a todos el sábado. La otra opción es darles un mes de bono de datos.', clienteId: id('PUENTE'), routeId: '28', responsable: 'gladys', pideDecision: true, vence: dia(1) }, 2);
  await hernan(`/asuntos/${a1}/hilo`, { tipo: 'comentario', texto: 'En la 7B pasó lo mismo en octubre y se arregló con la reunión, sin bono.' });
  await abrir(yeny, { titulo: 'Altiplano quiere sumar dos combis a la 18A', detalle: 'Entrarían el 5 de enero. Hay que confirmarles si el objetivo de brecha se mueve.', clienteId: id('ALTIPLANO'), routeId: '18A', responsable: 'yeny', pideDecision: true, vence: dia(6) }, 1);
  await abrir(hernan, { titulo: 'Recargar datos en los teléfonos de la 12', clienteId: id('CERROS'), routeId: '12', responsable: 'hernan', urgente: true, vence: dia(1) }, 0.2);
  await abrir(gladys, { titulo: 'Dibujar el recorrido de la 50 con su despachador', clienteId: id('AURORA'), routeId: '50', responsable: 'gladys', vence: dia(3), vencia: dia(-1) }, 4);
  await abrir(yeny, { titulo: 'La 5D sale amontonada en la mañana', clienteId: id('CELESTE'), routeId: '5D', responsable: 'yeny', vence: dia(4) }, 3);
  const a6 = await abrir(hernan, { titulo: 'Capacitar al despachador nuevo de Nevado Blanco', clienteId: id('NEVADO'), responsable: 'hernan' }, 6);
  await hernan(`/asuntos/${a6}/hilo`, { tipo: 'resuelto', texto: 'Ya maneja el panel solo.' });

  const E = { yeny: { TOTORA: ['atencion', 'En la 31 salen de a dos o tres juntas del paradero de Salida Puno.'], CELESTE: ['atencion', 'La 5D sigue saliendo junta en la mañana. La 5C va muy bien.'] },
    hernan: { CERROS: ['grave', 'Cuatro combis de la 12 sin datos desde el mediodía. No se les ve en el mapa.'], VIENTOS: ['atencion', 'La 15 no salió hoy: están en asamblea. Vuelven mañana.'], NEVADO: ['atencion', 'Hubo un SOS en la 7A y Despacho todavía no lo marca. Ya los llamé.'] },
    gladys: { PUENTE: ['atencion', 'La 28 sigue a la mitad. La 27 trabaja normal.'], AURORA: ['atencion', 'Falta el recorrido para que arranquen.'], ESPIGA: ['atencion', 'Trabajan sin nadie en Despacho por la tarde.'] } };
  const TEXTO = { yeny: 'Día normal en mis cuatro cooperativas. Visité Ruta Celeste y revisamos juntos las salidas de la mañana. El Chasqui y Altiplano sin novedades.',
    hernan: 'Día movido por los Tres Cerros. Llamé a su presidenta y mañana a primera hora recargan los teléfonos. Qori Inti trabajó completo.',
    gladys: 'Estuve en el paradero de Puente Nuevo toda la mañana hablando con los choferes de la 28. Aurora firmó la prueba.' };
  const PIDE = { yeny: '', hernan: '', gladys: 'Que decidas lo de la 28 antes del sábado: o reunión con los choferes o bono de datos. Yo iría por la reunión.' };
  const parte = async (u) => { const b = await como(u)('/partes/borrador'); return como(u)('/partes', { resumen: TEXTO[u], necesito: PIDE[u],
    lineas: b.cooperativas.map(c => { const [estado, nota] = (E[u][c.companyId] || ['bien', '']); return { companyId: c.companyId, estado, nota }; }) }); };
  // Los de los días de atrás: se manda, se le cambia la fecha y se vuelve a mandar
  for (let d = 9; d >= 1; d--) {
    if (new Date(ahora - d * 864e5).getDay() === 0) continue;
    for (const u of ['yeny', 'hernan', 'gladys']) {
      if (d === 4 && u === 'hernan') continue;
      await parte(u);
      const t = ahora - d * 864e5 - 9e5;
      db.prepare(`UPDATE central_partes SET dia = ?, creadoEn = ?, vistoEn = ?, vistoPor = 'direccion', necesito = NULL WHERE dia = ? AND autor = ?`).run(dia(-d), t, t + 72e5, dia(0), u);
    }
  }
  for (const u of ['yeny', 'gladys']) { await parte(u); db.prepare('UPDATE central_partes SET creadoEn = ? WHERE dia = ? AND autor = ?').run(ahora - (u === 'yeny' ? 40 : 15) * 6e4, dia(0), u); }

  await dir('/mensajes', { companyIds: ['PUENTE', 'CERROS', 'SURCO'], texto: 'Este domingo de 2 a 4 de la mañana el sistema estará en mantenimiento. No afecta el servicio del día.' });
  await yeny('/mensajes', { companyIds: ['TOTORA'], texto: 'Hoy la 31 está saliendo amontonada desde Salida Puno. ¿Pueden espaciar las salidas de la tarde?' });
  db.prepare('UPDATE notices SET creadoEn = creadoEn - ?').run(5 * 36e5);
  db.prepare("UPDATE notices SET creadoEn = creadoEn - ? WHERE companyId = 'SURCO'").run(5 * 864e5);
  db.prepare("UPDATE notices SET vistoEn = ?, vistoPor = 'desp-cerros' WHERE companyId = 'CERROS'").run(ahora - 3 * 36e5);
  const t = (await pedir('/auth/login', { cuerpo: { user: 'desp-totora', password: CLAVE } })).token;
  const avisoId = db.prepare("SELECT id FROM notices WHERE companyId = 'TOTORA'").get().id;
  await pedir('/admin/central', { token: t, cuerpo: { avisoId, texto: 'Sí, ya hablé con el del paradero. Desde las 4 salen cada 5 minutos.' } });
}

module.exports = { levantar };

if (require.main === module) {
  levantar({ puerto: Number(process.env.PUERTO || 3777) }).then((d) => {
    console.log(`\nLa central, con datos SIMULADOS:  ${d.API}/central`);
    for (const [u, , rol] of d.CUENTAS) console.log(`  ${u.padEnd(10)} ${rol.padEnd(10)} clave: ${d.CLAVE}`);
    console.log(`Panel del creador:  ${d.API}/creador  clave: ${d.CREADOR}\nCtrl+C para parar.\n`);
    process.on('SIGINT', () => { d.salir(); process.exit(0); });
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
