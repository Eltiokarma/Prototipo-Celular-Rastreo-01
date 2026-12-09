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
// Vienen PRENDIDOS; el chofer los apaga en Perfil. La elección se guarda en
// el teléfono y la lee la tarea de fondo, que corre en el mismo JavaScript.
//
// Se tocan con expo-audio, que ya está en la APK por las notas de voz: no
// hace falta compilar. El módulo nativo no pausa lo que empieza a sonar con
// la app atrás (sólo pausa lo que ya sonaba al pasar atrás, y con
// `shouldPlayInBackground` ni eso). Suena por el volumen MULTIMEDIA, el de la
// música: con ese volumen en cero no se oye. Y baja la radio un momento
// (`duckOthers`) en vez de cortarla.
//
// Mejor esfuerzo, como las notificaciones: si algo falla, el GPS ni se entera.

import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import * as SecureStore from 'expo-secure-store';

export const LLAVE_SONIDOS = 'sonidos';

const FUENTES = {
  apura: require('./assets/sonidos/apura.wav'),
  afloja: require('./assets/sonidos/afloja.wav'),
  despacho: require('./assets/sonidos/despacho.wav'),
  sinsenal: require('./assets/sonidos/sinsenal.wav'),
};
export const SONIDOS = Object.keys(FUENTES);

let activos = null;   // null: todavía no se leyó del disco
export async function sonidosActivos() {
  if (activos === null) {
    const v = await SecureStore.getItemAsync(LLAVE_SONIDOS).catch(() => null);
    activos = v !== '0';
  }
  return activos;
}
export async function fijarSonidos(si) {
  activos = !!si;
  await SecureStore.setItemAsync(LLAVE_SONIDOS, si ? '1' : '0').catch(() => {});
}

const reproductores = {};
// `probar`: el botón de Perfil, que suena aunque estén apagados (es para
// saber cómo suena cada uno antes de decidir)
export async function sonar(cual, { probar = false } = {}) {
  if (!FUENTES[cual]) return;
  if (!probar && !(await sonidosActivos())) return;
  try {
    // En cada sonido y no una vez: la nota de voz cambia el modo al grabar
    await setAudioModeAsync({
      playsInSilentMode: true, allowsRecording: true,
      shouldPlayInBackground: true, interruptionMode: 'duckOthers',
    });
    let r = reproductores[cual];
    if (!r) r = reproductores[cual] = createAudioPlayer(FUENTES[cual]);
    await r.seekTo(0);
    r.play();
  } catch {}
}
