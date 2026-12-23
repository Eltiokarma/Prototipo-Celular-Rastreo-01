// Los avisos con sonido de la app del chofer (9/12).
//
// Lo pidió el probador: que funcione con la pantalla apagada y se comunique
// con sonido; cuatro tonos distintos, no una voz; el rojo cada vez que se
// entra, aunque sea varias veces por minuto; prendidos de fábrica y que se
// puedan apagar. El 21/12 pidió tres modos: sonido, sólo zumbido, y apagado
// del todo (queda lo que se ve en pantalla).
//
// Sin servidor y sin teléfono: la decisión de cuándo suena es JavaScript puro
// (`hud.js`), y lo demás se mira en el código. Que se OIGA con la pantalla
// apagada sólo se comprueba en el teléfono (PRUEBAS-TELEFONO-DICIEMBRE.md).
const RAIZ = require('path').join(__dirname, '..');
const fs = require('fs');
const { alertaDesdeRespuesta, avisoDesdeRespuesta } = require(RAIZ + '/app/hud.js');

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : ''));
};

// Una respuesta de POST /gps, como la manda el servidor
const brecha = (adelante, atras, extra = {}) => ({
  toAhead: adelante, aheadUnit: adelante !== undefined ? 'M-02' : null,
  toBehind: atras, behindUnit: atras !== undefined ? 'M-04' : null,
  objetivoMin: 2, ...extra,
});

console.log('\nCUÁNDO SUENA EL ROJO');
ok('la de adelante se escapa (3:30 con objetivo 2:00): apura', alertaDesdeRespuesta(brecha('03:30')) === 'apura');
ok('la de adelante muy cerca (1:00): afloja', alertaDesdeRespuesta(brecha('01:00')) === 'afloja');
ok('la de atrás encima (1:00): apura', alertaDesdeRespuesta(brecha(undefined, '01:00')) === 'apura');
ok('la de atrás lejos (4:00): afloja', alertaDesdeRespuesta(brecha(undefined, '04:00')) === 'afloja');
ok('en verde (2:05) no suena', alertaDesdeRespuesta(brecha('02:05')) === null);
ok('en ámbar (2:30, un 25 %) no suena', alertaDesdeRespuesta(brecha('02:30')) === null);
ok('sin brecha en la respuesta no suena', alertaDesdeRespuesta(null) === null);
ok('sola en la ruta no suena', alertaDesdeRespuesta(brecha(undefined, undefined)) === null);
ok('con la de adelante en tráfico no pide apurar', alertaDesdeRespuesta(brecha('04:00', undefined,
  { aheadEnTrafico: true, aheadTraficoDesde: Date.now() - 5 * 60_000 })) === null);
ok('con la de adelante sin señal tampoco', alertaDesdeRespuesta(brecha('04:00', undefined, { aheadSinSenal: true })) === null);
ok('y dice lo mismo que la notificación', /^Apura/.test(avisoDesdeRespuesta(brecha('03:30')).detalle) &&
  /^Afloja/.test(avisoDesdeRespuesta(brecha('01:00')).detalle));

console.log('\nLOS CUATRO SONIDOS');
const DIR = RAIZ + '/app/assets/sonidos/';
const durs = {};
for (const n of ['apura', 'afloja', 'despacho', 'sinsenal']) {
  const b = fs.existsSync(DIR + n + '.wav') ? fs.readFileSync(DIR + n + '.wav') : null;
  const valido = !!b && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE' &&
    b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === 1;
  const seg = valido ? b.readUInt32LE(40) / b.readUInt32LE(28) : null;
  durs[n] = seg;
  ok(`${n}.wav existe, es WAV y dura menos de un segundo y medio`, valido && seg > 0.3 && seg < 1.5, seg);
}
const firmas = ['apura', 'afloja', 'despacho', 'sinsenal']
  .map(n => fs.readFileSync(DIR + n + '.wav').subarray(44, 44 + 4000).toString('base64'));
ok('son cuatro sonidos distintos', new Set(firmas).size === 4);
// En el parlante del teléfono manda el cuerpo del sonido, no la punta: los 50 ms
// más fuertes de cada uno (23/12: el reloj estaba 14 dB abajo y no se oyó)
const fuerza = (n) => {
  const b = fs.readFileSync(DIR + n + '.wav').subarray(44), m = 1102;
  let mejor = 0;
  for (let i = 0; i + m <= b.length / 2; i += 220) {
    let s = 0;
    for (let j = i; j < i + m; j++) s += b.readInt16LE(j * 2) ** 2;
    mejor = Math.max(mejor, Math.sqrt(s / m));
  }
  return Math.round(mejor);
};
for (const n of ['reloj-tecla', 'reloj-baja', 'reloj-sella']) {
  ok(`${n} suena tan fuerte como los avisos (3 dB de margen con el más bajo)`, fuerza(n) >= 0.7 * Math.min(...Object.keys(durs).map(fuerza)), fuerza(n));
}
ok('el generador está en el repositorio', fs.existsSync(RAIZ + '/herramientas/sonidos.js'));

console.log('\nEL MÓDULO');
const son = fs.readFileSync(RAIZ + '/app/sonidos.js', 'utf8');
ok('se tocan con la app atrás', /shouldPlayInBackground: true/.test(son));
ok('y bajan la radio un momento en vez de cortarla', /interruptionMode: 'duckOthers'/.test(son));
ok('con expo-audio, que ya está en la APK (no hay que compilar)', /from 'expo-audio'/.test(son) &&
  /"expo-audio"/.test(fs.readFileSync(RAIZ + '/app/package.json', 'utf8')));
ok('los cuatro, con su archivo', ['apura', 'afloja', 'despacho', 'sinsenal']
  .every(n => new RegExp(`${n}: require\\('\\./assets/sonidos/${n}\\.wav'\\)`).test(son)));

console.log('\nCUÁNDO LOS TOCA LA TAREA DE FONDO');
const srv = fs.readFileSync(RAIZ + '/app/gps/servicio.js', 'utf8');
ok('el rojo, al ENTRAR, cada vez (sin tope por minuto)',
  /const alerta = sigue === 'ruta' \? alertaDesdeRespuesta\(cuerpo\.brecha\) : null;\s*if \(alerta && alerta !== ultimaAlerta\) avisar\(alerta\)[^\n]*\n\s*ultimaAlerta = alerta;/.test(srv));
ok('y no hay ningún tope de tiempo para el rojo', !/ultimaAlertaEn|MIN_ENTRE_SONIDOS/.test(srv));
ok('Despacho: avisa con cada mensaje nuevo', /avisar\('despacho'\)/.test(srv));
ok('sin señal: una vez por corte, a los 30 s sin que salga nada',
  /const SIN_SENAL_SONIDO_MS = 30_000;/.test(srv) &&
  /!sinSenalSonado && diagnostico\.ultimoEnvio &&\s*Date\.now\(\) - diagnostico\.ultimoEnvio >= SIN_SENAL_SONIDO_MS\) \{\s*sinSenalSonado = true;\s*avisar\('sinsenal'\)/.test(srv));
ok('y vuelve a poder sonar cuando sale un envío', /diagnostico\.ultimoEnvio = Date\.now\(\);\s*sinSenalSonado = false;/.test(srv));
ok('al cerrar sesión no queda nada de la anterior', /vistoHasta = 0;\s*ultimaAlerta = null;\s*sinSenalSonado = false;/.test(srv));

console.log('\nPERFIL');
const app = fs.readFileSync(RAIZ + '/app/App.js', 'utf8');
ok('tiene los tres modos, y elegir uno lo guarda',
  /\[\['sonido', 'Sonido'\], \['zumbido', 'Zumbido'\], \['apagado', 'Apagado'\]\]/.test(app) &&
  /onPress=\{\(\) => \{ setModoAviso\(id\); fijarModoAvisos\(id\); \}\}/.test(app));
ok('no queda nada del interruptor viejo', !/SONIDOS PRENDIDOS|SONIDOS APAGADOS|fijarSonidos|sonidosActivos/.test(app));
ok('los botones de prueba avisan como el modo elegido', /avisar\(id, \{ probar: true \}\)/.test(app));
ok('en apagado no hay botones de prueba: no harían nada', /\{modoAviso !== 'apagado' && \(<>/.test(app));
ok('el texto de los botones va centrado también en dos líneas',
  /\n  botonAnchoTexto: \{[^}]*textAlign: 'center'/.test(app) && /fontWeight: '700', textAlign: 'center' \}\}>\{texto\}/.test(fs.readFileSync(RAIZ + '/app/hojas.js', 'utf8')));
ok('no se le muestra al cobrador (no manda el GPS)', /esChofer && <Fila key="avisos"/.test(app) && /const esChofer = sesion\.role !== 'collector';/.test(app));
ok('está también sin conexión (no espera los datos del servidor)', app.indexOf('    avisos: () =>') > 0 && app.indexOf('    avisos: () =>') < app.indexOf('...(datos ? {') && /\{filasDelTelefono\}/.test(app));

console.log('\nLA NOTIFICACIÓN DE DESPACHO NO SUENA DOS VECES');
const notif = fs.readFileSync(RAIZ + '/app/notificacion.js', 'utf8');
ok('su canal no tiene sonido (el tono es el de `sonidos.js`)', /CANAL_DESPACHO[\s\S]{0,200}sound: null/.test(notif) &&
  /ID_DESPACHO,[\s\S]{0,300}sound: false/.test(notif));

console.log('\nLAS OTRAS VIBRACIONES DE LA APP');
{
  const sinComentarios = app.replace(/^\s*\/\/.*$/gm, '');
  const directas = [...sinComentarios.matchAll(/Vibration\.vibrate\(([^;]*)\);/g)].map(m => m[1]);
  ok('las dos del SOS vibran siempre, sin mirar el modo', directas.join(' | ') === '400 | [0, 200, 100, 200]', directas);
  const reloj = fs.readFileSync(RAIZ + '/app/reloj.js', 'utf8').replace(/^\s*\/\/.*$/gm, '');
  ok('el reloj marcador no vibra por su cuenta', !/Vibration/.test(reloj));
  const conModo = [...(sinComentarios + reloj).matchAll(/vibrarSiSePuede\(([^;]*)\);/g)].map(m => m[1]);
  ok('puerta, tráfico, reloj (al apretar y al marcar), nota de voz y GPS que falta callan en apagado', conModo.length === 6, conModo);
}

// sonidos.js de verdad, con el teléfono simulado: qué suena y qué vibra
const sinImports = (t) => t.replace(/^import .*$/gm, '').replace(/^export (async function|function|const|let)/gm, '$1');
function telefono(disco = {}, { lento = false, estado = {}, falla = null } = {}) {
  const r = { disco: { ...disco }, tonos: [], cortes: [], cargados: [], zumbidos: [], ahora: 1_000_000, soltar: [] };
  const env = {
    Vibration: { vibrate: (p) => r.zumbidos.push(p) },
    createAudioPlayer: (f) => (r.cargados.push(f), { ...estado, seekTo: async () => {}, play: () => r.tonos.push(f), pause: () => r.cortes.push(f) }),
    setAudioModeAsync: async (m) => { if (falla) throw new Error(falla); r.radio = m.interruptionMode; },
    SecureStore: {
      getItemAsync: (k) => (lento ? new Promise(res => r.soltar.push(() => res(r.disco[k] ?? null)))
        : Promise.resolve(r.disco[k] ?? null)),
      setItemAsync: async (k, v) => { r.disco[k] = v; },
    },
    require: (f) => f.replace(/^.*\/([\w-]+)\.wav$/, '$1'),
    Date: class extends Date { static now() { return r.ahora; } },
  };
  const m = new Function(...Object.keys(env), sinImports(son) +
    '\nreturn { probarReloj, callarTecla, prepararReloj, sonarReloj, modoAvisos, fijarModoAvisos, avisar, vibrarSiSePuede, restoDelZumbido, ZUMBIDOS, SONIDOS, modoGuardado };')(...Object.values(env));
  return { ...m, r };
}
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  console.log('\nLOS TRES MODOS');
  { const t = telefono();
    ok('de fábrica, sonido', await t.modoAvisos() === 'sonido');
    for (const a of t.SONIDOS) { await t.avisar(a); t.r.ahora += 60_000; }
    ok('sonido: suenan los cuatro', igual(t.r.tonos, ['apura', 'afloja', 'despacho', 'sinsenal']), t.r.tonos);
    ok('y sólo vibra Despacho, dos golpes, como antes', igual(t.r.zumbidos, [[0, 250, 150, 250]]), t.r.zumbidos); }
  { const t = telefono({ avisos_modo: 'zumbido' });
    for (const a of t.SONIDOS) { await t.avisar(a); t.r.ahora += 60_000; }
    ok('zumbido: no suena ninguno', t.r.tonos.length === 0, t.r.tonos);
    ok('y vibran los cuatro, cada uno con lo suyo', igual(t.r.zumbidos, t.SONIDOS.map(a => t.ZUMBIDOS[a])), t.r.zumbidos); }
  { const t = telefono({ avisos_modo: 'apagado' });
    for (const a of t.SONIDOS) await t.avisar(a, { probar: true });
    for (const a of t.SONIDOS) await t.avisar(a);
    await t.vibrarSiSePuede(200);
    ok('apagado: ni un tono ni una vibración', t.r.tonos.length === 0 && t.r.zumbidos.length === 0, t.r); }
  { const t = telefono({ avisos_modo: 'zumbido' });
    await t.vibrarSiSePuede(200); await t.fijarModoAvisos('sonido'); await t.vibrarSiSePuede(120);
    ok('las otras vibraciones siguen en sonido y en zumbido', igual(t.r.zumbidos, [200, 120]), t.r.zumbidos); }

  console.log('\nEL RELOJ MARCADOR');
  { const t = telefono();
    await t.prepararReloj();
    ok('al mostrarse la puerta se cargan los tres, sin sonar', igual(t.r.cargados, ['reloj-tecla', 'reloj-baja', 'reloj-sella']) && t.r.tonos.length === 0, t.r.cargados);
    for (const s of ['tecla', 'baja', 'sella']) await t.sonarReloj(s);
    ok('suenan clic, golpe y sello, sin cargarlos de nuevo', igual(t.r.tonos, ['reloj-tecla', 'reloj-baja', 'reloj-sella']) && t.r.cargados.length === 3, t.r.tonos);
    ok('se tocan por el mismo camino que los avisos, que ya se oyeron', t.r.radio === 'duckOthers' && !/interruptionMode: 'mix/.test(son), t.r.radio);
    for (const modo of ['zumbido', 'apagado']) {
      const c = telefono({ avisos_modo: modo });
      await c.prepararReloj(); await c.sonarReloj('sella');
      ok(`en ${modo} el reloj no suena`, c.r.tonos.length === 0 && c.r.cargados.length === 0);
    }
    const reloj = fs.readFileSync(RAIZ + '/app/reloj.js', 'utf8');
    ok('el crac va con el sello, que es la salida ya declarada', /setSello\(hhmm\(new Date\(\)\)\);\s*sonarReloj\('sella'\)/.test(reloj) && reloj.split("sonarReloj('sella')").length === 2);
    for (const n of ['tecla', 'baja', 'sella']) {
      const b = fs.readFileSync(DIR + `reloj-${n}.wav`), seg = b.readUInt32LE(40) / b.readUInt32LE(28);
      let alto = 0, donde = 0;
      for (let i = 44; i < b.length; i += 2) if (Math.abs(b.readInt16LE(i)) > alto) { alto = Math.abs(b.readInt16LE(i)); donde = (i - 44) / 2 / b.readUInt32LE(24); }
      if (n === 'tecla') {
        const mantener = Number(/const MANTENER_MS = (\d+)/.exec(reloj)[1]) / 1000;
        const parte = (a, z) => { let m = 0; for (let t = Math.round(a * 22050); t < z * 22050; t++) m = Math.max(m, Math.abs(b.readInt16LE(44 + t * 2))); return m; };
        ok('reloj-tecla: suena todo lo que se mantiene apretado', seg >= mantener && seg < mantener + 0.1 && [0, 1, 2, 3, 4, 5, 6].every(k => parte(k / 10, k / 10 + 0.1) > 3000), [seg, mantener]);
        ok('y va subiendo', parte(0.55, 0.7) > 1.3 * parte(0.1, 0.25));
      } else ok(`reloj-${n}: corto, y el golpe está al principio`, seg < 0.4 && donde < 0.06 && alto > 15000, [seg, donde, alto]);
    }
    { const s = telefono(); await s.prepararReloj();
      const apretar = s.sonarReloj('tecla'); s.callarTecla(); await apretar;
      ok('un toque que se suelta enseguida no deja la cuerda sonando', s.r.tonos.length === 0, s.r.tonos);
      await s.sonarReloj('tecla'); s.callarTecla();
      ok('y si ya sonaba, se corta', igual(s.r.tonos, ['reloj-tecla']) && s.r.cortes.at(-1) === 'reloj-tecla', s.r); }
    { const s = telefono({}, { estado: { playing: true, isLoaded: true } });
      ok('la prueba de Perfil toca los tres y dice que sonó', await s.probarReloj(async () => {}) === '' && s.r.tonos.length === 3, s.r.tonos);
      ok('si el archivo no carga, lo dice', /no cargó/.test(await telefono({}, { estado: { playing: false, isLoaded: false } }).probarReloj(async () => {})));
      ok('si Android falla, dice con qué', await telefono({}, { falla: 'sin audio' }).probarReloj(async () => {}) === 'sin audio'); }
    ok('se corta al soltar, al picar y al irse de la pantalla', reloj.split('callarTecla()').length === 4); }

  console.log('\nLOS ZUMBIDOS SE DISTINGUEN SIN MIRAR');
  { const { ZUMBIDOS } = telefono();
    const golpes = (p) => p.filter((_, i) => i % 2);
    const dura = (p) => p.reduce((a, b) => a + b, 0);
    ok('cada patrón es espera y golpe, de a pares', Object.values(ZUMBIDOS).every(p => p.length % 2 === 0 && p[0] === 0 && p.slice(1).every(x => x >= 100)));
    ok('se cuentan: 3, 1, 2 y 3 golpes', igual(Object.values(ZUMBIDOS).map(p => golpes(p).length), [3, 1, 2, 3]));
    ok('los dos de tres golpes duran muy distinto (corto y largo)', dura(ZUMBIDOS.sinsenal) >= 3 * dura(ZUMBIDOS.apura), [dura(ZUMBIDOS.apura), dura(ZUMBIDOS.sinsenal)]);
    ok('ninguno pasa de tres segundos', Object.values(ZUMBIDOS).every(p => dura(p) <= 3000)); }

  console.log('\nDOS AVISOS JUNTOS NO SE PISAN');
  { const t = telefono({ avisos_modo: 'zumbido' });
    await t.avisar('apura'); await t.avisar('despacho');   // en la misma respuesta
    ok('el segundo espera a que termine el primero', igual(t.r.zumbidos[1], [0, 150, 120, 150, 120, 150, 700, 250, 150, 250]), t.r.zumbidos[1]);
    t.r.ahora += 60_000; await t.avisar('afloja');
    ok('terminados los dos, el siguiente sale solo', igual(t.r.zumbidos[2], [0, 900]), t.r.zumbidos[2]);
    t.r.ahora += 400; await t.avisar('despacho');
    ok('a mitad de uno, va lo que le faltaba', igual(t.r.zumbidos[3], [0, 500, 700, 250, 150, 250]), t.r.zumbidos[3]);
    await t.avisar('apura', { probar: true });
    ok('al probar en Perfil, el último que se toca corta al anterior', igual(t.r.zumbidos[4], t.ZUMBIDOS.apura), t.r.zumbidos[4]); }

  console.log('\nAL ACTUALIZAR, Y LO QUE SE GUARDA');
  ok('quien los tenía prendidos queda en sonido', await telefono({ sonidos: '1' }).modoAvisos() === 'sonido');
  ok('quien los tenía apagados pasa a zumbido', await telefono({ sonidos: '0' }).modoAvisos() === 'zumbido');
  ok('lo elegido de nuevo manda sobre lo de antes', await telefono({ sonidos: '1', avisos_modo: 'apagado' }).modoAvisos() === 'apagado');
  ok('un valor que no existe no rompe nada', await telefono({ avisos_modo: 'fuerte' }).modoAvisos() === 'sonido');
  { const t = telefono();
    await t.fijarModoAvisos('apagado');
    ok('elegir apagado se guarda, y también para la app de antes (si se vuelve atrás)', igual(t.r.disco, { avisos_modo: 'apagado', sonidos: '0' }), t.r.disco);
    await t.fijarModoAvisos('fuerte');
    ok('y no se puede guardar un modo que no existe', await t.modoAvisos() === 'apagado' && t.r.disco.avisos_modo === 'apagado'); }
  { const t = telefono({ avisos_modo: 'sonido' }, { lento: true });
    const leyendo = t.modoAvisos();
    await t.fijarModoAvisos('apagado');           // lo toca antes de que termine de leer
    t.r.soltar.forEach(f => f());
    ok('elegir mientras se lee el disco: gana lo que se eligió', await leyendo === 'apagado', await t.modoAvisos()); }

  console.log('\n«TU GPS DEJÓ DE FUNCIONAR»: LO AVISA ANDROID, POR EL CANAL DEL MODO');
  for (const [modo, canal, vibra] of [['sonido', 'gps-detenido', undefined], ['zumbido', 'gps-detenido-zumbido', true], ['apagado', 'gps-detenido-callado', false]]) {
    const canales = {}, programadas = [];
    const Notifications = {
      AndroidImportance: { LOW: 2, HIGH: 4 }, setNotificationHandler() {},
      setNotificationChannelAsync: async (id, cfg) => { canales[id] = cfg; },
      getPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
      scheduleNotificationAsync: async (n) => { programadas.push(n); },
      cancelScheduledNotificationAsync: async () => {},
    };
    const m = new Function('Notifications', 'modoAvisos', 'avisoDesdeRespuesta', 'avisoSinSenal',
      sinImports(notif) + '\nreturn { vigilarSilencio };')(Notifications, async () => modo, () => null, () => null);
    await m.vigilarSilencio();
    const c = canales[canal], n = programadas[0];
    ok(`${modo}: canal ${canal}, y sigue saltando en pantalla`, !!c && c.importance === 4 && n?.trigger?.channelId === canal, canales);
    ok(modo === 'sonido' ? '  suena como siempre' : `  sin sonido, y ${vibra ? 'vibra' : 'no vibra'}`,
      !!c && c.enableVibrate === vibra && (modo === 'sonido' ? !('sound' in c) && !('sound' in n.content) : c.sound === null && n.content.sound === false), c);
  }

  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo bien');
  process.exit(fallas ? 1 : 0);
})();
