// Los avisos con sonido (9/12). Con la pantalla apagada el chofer no mira:
// cuatro tonos distintos le dicen qué pasa sin tener que desbloquear.
//
//   apura     la brecha ENTRÓ en rojo y hay que apurar
//   afloja    la brecha ENTRÓ en rojo y hay que aflojar
//   despacho  Despacho (o la gerencia) escribió
//   sinsenal  el teléfono se quedó sin señal: lo que manda no sale
//
// Los decide la tarea de fondo (`gps/servicio.js`), con la respuesta de cada
// POST /gps, así que suenan igual con la pantalla prendida o apagada. El rojo
// suena CADA vez que se entra, aunque sea varias veces por minuto (lo pidió
// el probador, 9/12): no hay tope.
//
// El chofer elige en Perfil cómo le avisan (21/12):
//
//   sonido    el tono de cada uno; el de Despacho, además, vibra. De fábrica
//   zumbido   ningún tono: cada aviso vibra con su patrón
//   apagado   ni tono ni vibración: queda lo que se ve en la pantalla y en
//             las notificaciones
//
// La vibración del SOS no pasa por acá: vibra SIEMPRE, por seguridad.
// El modo se guarda en el teléfono y lo lee la tarea de fondo, que corre en
// el mismo JavaScript.
//
// Se tocan con expo-audio, que ya está en la APK por las notas de voz: no
// hace falta compilar. El módulo nativo no pausa lo que empieza a sonar con
// la app atrás (sólo pausa lo que ya sonaba al pasar atrás, y con
// `shouldPlayInBackground` ni eso). Suena por el volumen MULTIMEDIA, el de la
// música: con ese volumen en cero no se oye. Y baja la radio un momento
// (`duckOthers`) en vez de cortarla.
//
// Mejor esfuerzo, como las notificaciones: si algo falla, el GPS ni se entera.

import { Vibration } from 'react-native';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import * as SecureStore from 'expo-secure-store';

export const LLAVE_MODO = 'avisos_modo';
// La de antes: '1' prendidos, '0' apagados
export const LLAVE_SONIDOS = 'sonidos';

export const MODOS_AVISO = ['sonido', 'zumbido', 'apagado'];

const FUENTES = {
  apura: require('./assets/sonidos/apura.wav'),
  afloja: require('./assets/sonidos/afloja.wav'),
  despacho: require('./assets/sonidos/despacho.wav'),
  sinsenal: require('./assets/sonidos/sinsenal.wav'),
};
export const SONIDOS = Object.keys(FUENTES);

// El reloj marcador (23/12): lo que se oye al picar. Se toca igual que los
// avisos, que ya se oyeron en los dos teléfonos de prueba. La primera versión
// iba sin pedirle a Android el foco del audio (`mixWithOthers`), y no se oyó.
//   tecla  el clic al apoyar el dedo, y la cuerda que se va cargando los 0,7 s
//          que hay que mantenerlo. Si se suelta antes, se corta ahí
//   baja   el golpe, cuando la tarjeta entra
//   sella  el crac del sello: SOLO con la salida ya declarada. Si falta un
//          permiso o la combi es de otro, no se oye
const DEL_RELOJ = {
  tecla: require('./assets/sonidos/reloj-tecla.wav'),
  baja: require('./assets/sonidos/reloj-baja.wav'),
  sella: require('./assets/sonidos/reloj-sella.wav'),
};

// Los zumbidos: espera, vibra, espera, vibra… en milisegundos. Se distinguen
// contando y por el largo, sin mirar: tres cortos, uno largo, dos, tres
// largos. Apura y sin señal copian a su tono (tres pitidos cortos, tres
// zumbidos graves). El de Despacho es el que ya conocen (H46).
export const ZUMBIDOS = {
  apura: [0, 150, 120, 150, 120, 150],
  afloja: [0, 900],
  despacho: [0, 250, 150, 250],
  sinsenal: [0, 600, 300, 600, 300, 600],
};

// Con lo guardado en el teléfono. El que los tenía APAGADOS llega a zumbido:
// es lo que se pidió para «sin sonido», y con apagado perdería la vibración
// de Despacho, que hoy le llega.
export function modoGuardado(modo, sonidosDeAntes) {
  if (MODOS_AVISO.includes(modo)) return modo;
  return sonidosDeAntes === '0' ? 'zumbido' : 'sonido';
}

let elegido = null;   // null: todavía no se leyó del disco
export async function modoAvisos() {
  if (elegido === null) {
    const [modo, antes] = await Promise.all([LLAVE_MODO, LLAVE_SONIDOS]
      .map(k => SecureStore.getItemAsync(k).catch(() => null)));
    // Mientras se leía el disco lo pudo elegir en Perfil: manda eso
    if (elegido === null) elegido = modoGuardado(modo, antes);
  }
  return elegido;
}
export async function fijarModoAvisos(modo) {
  if (!MODOS_AVISO.includes(modo)) return;
  elegido = modo;
  await SecureStore.setItemAsync(LLAVE_MODO, modo).catch(() => {});
  // También la de antes: si se vuelve atrás una actualización
  // (publicar-arreglo.bat, opción 4), el que eligió sin sonido sigue así
  await SecureStore.setItemAsync(LLAVE_SONIDOS, modo === 'sonido' ? '1' : '0').catch(() => {});
}

// Lo que le falta a un patrón que empezó hace `ms`
export function restoDelZumbido(patron, ms) {
  const resto = [...patron];
  let i = 0;
  while (i < resto.length && ms >= resto[i]) { ms -= resto[i]; resto[i] = 0; i++; }
  if (i === resto.length) return [];
  resto[i] -= ms;
  return resto;
}

// Android corta la vibración en curso cuando llega otra. Una misma respuesta
// del servidor puede traer el rojo Y un mensaje de Despacho: sin esto, el
// segundo zumbido se comía al primero. Se arma un solo patrón con lo que
// falta, una pausa y el nuevo; sin timers, que con la pantalla apagada no
// corren.
const PAUSA_ENTRE_ZUMBIDOS_MS = 700;
let enCurso = { patron: [], desde: 0 };
function zumbar(patron, { reemplaza = false } = {}) {
  const ahora = Date.now();
  const resto = reemplaza ? [] : restoDelZumbido(enCurso.patron, ahora - enCurso.desde);
  const todo = resto.length
    ? [...resto, PAUSA_ENTRE_ZUMBIDOS_MS + patron[0], ...patron.slice(1)] : patron;
  enCurso = { patron: todo, desde: ahora };
  try { Vibration.vibrate(todo); } catch {}
}

// Las otras vibraciones de la app (la puerta, el tráfico, deslizar, la nota
// de voz): como siempre, salvo en apagado. El SOS no usa esto.
export async function vibrarSiSePuede(patron) {
  if (await modoAvisos() === 'apagado') return;
  try { Vibration.vibrate(patron); } catch {}
}

const reproductores = {};
const reproductor = (cual) => reproductores[cual] ||
  (reproductores[cual] = createAudioPlayer(FUENTES[cual] || DEL_RELOJ[cual]));
// Devuelve el error, si hubo: el GPS lo ignora, y la prueba de Perfil lo dice
async function tocar(cual, sigue = () => true) {
  try {
    // En cada sonido y no una vez: la nota de voz cambia el modo al grabar
    await setAudioModeAsync({
      playsInSilentMode: true, allowsRecording: true,
      shouldPlayInBackground: true, interruptionMode: 'duckOthers',
    });
    const r = reproductor(cual);
    await r.seekTo(0);
    if (sigue()) r.play();
    return null;
  } catch (e) { return e; }
}

// Al mostrarse la puerta: con los tres ya cargados, el clic sale con el dedo
// y no un rato después.
export async function prepararReloj() {
  if (await modoAvisos() !== 'sonido') return;
  try { Object.keys(DEL_RELOJ).forEach(reproductor); } catch {}
}
// En zumbido y en apagado el reloj no suena: la vibración va aparte
let vezTecla = 0;
export async function sonarReloj(cual) {
  if (!DEL_RELOJ[cual]) return;
  const vez = cual === 'tecla' ? ++vezTecla : null;
  if (await modoAvisos() !== 'sonido') return;
  // Un toque muy corto puede soltarse antes de que llegue a sonar
  await tocar(cual, () => vez === null || vez === vezTecla);
}
// Se soltó la tecla, o ya picó: la cuerda deja de sonar
export function callarTecla() {
  vezTecla++;
  try { reproductores.tecla?.pause(); } catch {}
}

// El botón de Perfil: la secuencia entera, con sus tiempos. Devuelve '' si el
// teléfono la tocó, o por qué no: así se sabe si es el volumen u otra cosa.
export async function probarReloj(esperar = (ms) => new Promise(r => setTimeout(r, ms))) {
  for (const [cual, dura] of [['tecla', 700], ['baja', 350], ['sella', 150]]) {
    const error = await tocar(cual);
    if (error) return String(error.message || error);
    await esperar(dura);
  }
  const { playing, isLoaded } = reproductor('sella');
  return playing ? '' : isLoaded ? 'el teléfono no lo dejó empezar' : 'el archivo no cargó';
}

// Un aviso, como lo eligió el chofer. `probar`: los botones de Perfil, donde
// el último que se toca corta al anterior en vez de hacer fila.
export async function avisar(cual, { probar = false } = {}) {
  if (!FUENTES[cual]) return;
  const modo = await modoAvisos();
  if (modo === 'apagado') return;
  if (modo === 'zumbido' || cual === 'despacho') zumbar(ZUMBIDOS[cual], { reemplaza: probar });
  if (modo === 'sonido') await tocar(cual);
}
