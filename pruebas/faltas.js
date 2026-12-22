// Lo que el teléfono necesita (permiso, GPS, batería), cómo se dice, y que el
// reloj marcador no selle una salida que no ocurrió.
//   node faltas.js
'use strict';
const fs = require('fs');
const path = require('path');
const RAIZ = path.resolve(__dirname, '..');
const { queFalta, impideSalir, TEXTOS, notificacionDeFalta, avisoDeGps } = require('../app/faltas');

let fallas = 0;
const ok = (n, c, x) => { console.log((c ? '  ok     ' : '  FALLA  ') + n + (c || x === undefined ? '' : '  → ' + JSON.stringify(x))); if (!c) fallas++; };

console.log('QUÉ FALTA');
const bien = { permiso: true, gps: true, bateria: true };
ok('todo bien: nada', queFalta(bien) === null);
ok('sin saber todavía: no se acusa nada', queFalta({ permiso: null, gps: null, bateria: null }) === null && queFalta(null) === null);
ok('GPS apagado', queFalta({ ...bien, gps: false }) === 'gps');
ok('batería limitada', queFalta({ ...bien, bateria: false }) === 'bateria');
ok('primero lo que impide salir', queFalta({ permiso: false, gps: false, bateria: false }) === 'permiso' && queFalta({ ...bien, gps: false, bateria: false }) === 'gps');
ok('la batería avisa pero no impide salir', !impideSalir('bateria') && impideSalir('gps') && impideSalir('permiso'));
for (const f of ['permiso', 'gps', 'bateria']) {
  ok(`«${f}» tiene título, explicación, botón y notificación`, !!(TEXTOS[f].titulo && TEXTOS[f].texto && TEXTOS[f].boton && notificacionDeFalta(f).titulo && notificacionDeFalta(f).detalle));
}
ok('sin falta no hay notificación', notificacionDeFalta(null) === null);

console.log('\nEL GPS EN RUTA, EN UNA FRASE');
const T = 1_700_000_000_000, d = { servicio: 'corriendo', ultimoEnvio: T - 3000 };
ok('andando: nada', avisoDeGps(d, T) === null && avisoDeGps(null, T) === null);
ok('un minuto sin salir: poca señal', /poca señal/.test(avisoDeGps({ ...d, ultimoEnvio: T - 90_000 }, T)));
ok('no arrancó: qué hacer', /recientes/.test(avisoDeGps({ ...d, servicio: 'no arrancó' }, T)));
ok('lo que dice el servidor, tal cual', avisoDeGps({ ...d, motivoNoUsadas: 'pon fecha y hora automáticas' }, T) === 'pon fecha y hora automáticas');
ok('lo apagó un relevo: eso ya tiene su cartel', avisoDeGps({ servicio: 'detenido', detenidoPor: 'relevo' }, T) === null);
ok('ninguna frase lleva números técnicos', [{ ...d, ultimoEnvio: 1 }, { servicio: 'detenido' }, { servicio: 'no arrancó' }].every(x => !/\d/.test(avisoDeGps(x, T))));

console.log('\nEN LA PANTALLA, POR LECTURA');
const app = fs.readFileSync(RAIZ + '/app/App.js', 'utf8');
const reloj = fs.readFileSync(RAIZ + '/app/reloj.js', 'utf8');
ok('la tarjeta de lo que falta está en la puerta, en ausente, en ruta y en Perfil', (app.match(/<Falta C=\{C\} falta=\{falta\}/g) || []).length === 4);
ok('la notificación, sólo en ruta', /const faltaEnRuta = esChofer && presencia === 'ruta' \? falta : null;/.test(app));
ok('con el GPS apagado no se declara la salida', /hasServicesEnabledAsync\(\)[^\n]*=== false\) \{\s*mirarTelefono\(\);\s*setHojaTelefono\('gps'\);\s*return;/.test(app));
ok('el reloj se sella sólo con la salida declarada',
  /salio=\{marcando && presenciaDeVerdad === 'ruta'\}/.test(app) && (reloj.match(/setSello\(hhmm/g) || []).length === 1 && /if \(!salio\) \{[\s\S]{0,650}setSello\(hhmm/.test(reloj));
ok('se le cree a lo que contestó la salida, no a la pantalla (que puede ir atrás)', /salio = \(await onSalirARuta\(\)\) === true/.test(app) && /si !== true && ocupado\.current\) reponer\(\)/.test(reloj));
ok('salir pide mantener apretado, no un toque', /MANTENER_MS = 700/.test(reloj) && /setTimeout\(\(\) => \{ espera\.current = null; disparar\(\); \}, MANTENER_MS\)/.test(reloj) && !/onPress=/.test(reloj));
ok('y el lector de pantalla puede activarlo', /accessibilityActions=\{\[\{ name: 'activate' \}\]\}/.test(reloj));
ok('la ayuda no sale sola en ruta', /setAyuda\('puerta'\)/.test(app) && !/setAyuda\('ruta'\)/.test(app));
// La burbuja de la ayuda no puede quedar debajo de las barras de Android: en el
// teléfono (22/12) «Siguiente» quedó tapado y no se podía tocar.
{
  const ayuda = fs.readFileSync(path.join(RAIZ, 'app/ayuda.js'), 'utf8');
  const dondeVa = new Function(ayuda.match(/export (function dondeVa[\s\S]*?\n\})/)[1] + '; return dondeVa;')();
  let peor = null, casos = 0;
  for (const alto of [560, 640, 732, 800, 915]) for (const abajo of [0, 24, 48]) for (const arriba of [24, 50])
    for (const mide of [150, 220, 300, 700]) for (const y of [4, 90, 180, 400]) for (const h of [44, 120, 260, 380]) {
      if (y + h > alto) continue;
      const r = dondeVa({ y, h, alto, mide, arriba, abajo }); casos++;
      if (r.top < arriba || r.top + Math.min(mide, r.maximo) > alto - abajo) peor = { alto, abajo, arriba, mide, y, h, r };
    }
  ok(`la burbuja entra siempre entre las barras (${casos} casos)`, casos > 500 && !peor, peor);
  const junto = dondeVa({ y: 60, h: 44, alto: 800, mide: 150, arriba: 24, abajo: 48 });
  ok('y si entra, va pegada a lo que señala, sin montarse', junto.top === 120 && !junto.montada, junto);
  ok('las dos pantallas le pasan los bordes del teléfono', (app.match(/<Ayuda [^\n]*margenes=\{insets\}/g) || []).length === 2);
}
ok('los números técnicos sólo se dibujan en Soporte', (app.match(/<DiagnosticoGps /g) || []).length === 1);

console.log(fallas ? `\n${fallas} FALLAS` : '\nTODO EN ORDEN');
process.exit(fallas ? 1 : 0);
