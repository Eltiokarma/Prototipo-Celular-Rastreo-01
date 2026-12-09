// Los avisos con sonido de la app del chofer (9/12).
//
// Lo pidió el probador: que funcione con la pantalla apagada y se comunique
// con sonido; cuatro tonos distintos, no una voz; el rojo cada vez que se
// entra, aunque sea varias veces por minuto; prendidos de fábrica y que se
// puedan apagar.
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
ok('el generador está en el repositorio', fs.existsSync(RAIZ + '/herramientas/sonidos.js'));

console.log('\nEL MÓDULO');
const son = fs.readFileSync(RAIZ + '/app/sonidos.js', 'utf8');
ok('vienen prendidos: sólo un «0» guardado los apaga', /activos = v !== '0'/.test(son));
ok('apagados no suenan, salvo para probarlos desde Perfil', /if \(!probar && !\(await sonidosActivos\(\)\)\) return;/.test(son));
ok('se tocan con la app atrás', /shouldPlayInBackground: true/.test(son));
ok('y bajan la radio un momento en vez de cortarla', /interruptionMode: 'duckOthers'/.test(son));
ok('con expo-audio, que ya está en la APK (no hay que compilar)', /from 'expo-audio'/.test(son) &&
  /"expo-audio"/.test(fs.readFileSync(RAIZ + '/app/package.json', 'utf8')));
ok('los cuatro, con su archivo', ['apura', 'afloja', 'despacho', 'sinsenal']
  .every(n => new RegExp(`${n}: require\\('\\./assets/sonidos/${n}\\.wav'\\)`).test(son)));

console.log('\nCUÁNDO LOS TOCA LA TAREA DE FONDO');
const srv = fs.readFileSync(RAIZ + '/app/gps/servicio.js', 'utf8');
ok('el rojo, al ENTRAR, cada vez (sin tope por minuto)',
  /const alerta = sigue === 'ruta' \? alertaDesdeRespuesta\(cuerpo\.brecha\) : null;\s*if \(alerta && alerta !== ultimaAlerta\) sonar\(alerta\)[^\n]*\n\s*ultimaAlerta = alerta;/.test(srv));
ok('y no hay ningún tope de tiempo para el rojo', !/ultimaAlertaEn|MIN_ENTRE_SONIDOS/.test(srv));
ok('Despacho: el tono con cada mensaje nuevo', /sonar\('despacho'\)/.test(srv));
ok('sin señal: una vez por corte, a los 30 s sin que salga nada',
  /const SIN_SENAL_SONIDO_MS = 30_000;/.test(srv) &&
  /!sinSenalSonado && diagnostico\.ultimoEnvio &&\s*Date\.now\(\) - diagnostico\.ultimoEnvio >= SIN_SENAL_SONIDO_MS\) \{\s*sinSenalSonado = true;\s*sonar\('sinsenal'\)/.test(srv));
ok('y vuelve a poder sonar cuando sale un envío', /diagnostico\.ultimoEnvio = Date\.now\(\);\s*sinSenalSonado = false;/.test(srv));
ok('al cerrar sesión no queda nada de la anterior', /vistoHasta = 0;\s*ultimaAlerta = null;\s*sinSenalSonado = false;/.test(srv));

console.log('\nPERFIL');
const app = fs.readFileSync(RAIZ + '/app/App.js', 'utf8');
ok('tiene el interruptor', /SONIDOS PRENDIDOS · TOCA PARA APAGAR/.test(app) && /fijarSonidos\(nuevo\)/.test(app));
ok('y un botón para escuchar cada uno', /sonar\(id, \{ probar: true \}\)/.test(app));
ok('no se le muestra al cobrador (no manda el GPS)', /const bloqueSonidos = sesion\.role === 'collector' \? null/.test(app));
ok('está también sin conexión (va con el grabador)', /const bloqueGrabador = \(<>\s*\{bloqueSonidos\}/.test(app));

console.log('\nLA NOTIFICACIÓN DE DESPACHO NO SUENA DOS VECES');
const notif = fs.readFileSync(RAIZ + '/app/notificacion.js', 'utf8');
ok('su canal no tiene sonido (el tono es el de `sonidos.js`)', /CANAL_DESPACHO[\s\S]{0,200}sound: null/.test(notif) &&
  /ID_DESPACHO,[\s\S]{0,300}sound: false/.test(notif));

console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo bien');
process.exit(fallas ? 1 : 0);
