// Los cuatro avisos de la app del chofer (9/12) y los tres ruidos del reloj
// marcador (23/12), generados acá: sin
// archivos bajados de ningún lado, sin licencias, y se rehacen con
//   node herramientas/sonidos.js
// Salen a app/assets/sonidos/, WAV mono de 16 bits a 22 050 Hz.
//
// Tienen que distinguirse SIN mirar, con el motor y la radio encima:
//   apura     tres pitidos cortos que SUBEN: urgencia, «más rápido».
//   afloja    dos tonos largos que BAJAN: calma, «más despacio».
//   despacho  un «ding-dong» de campana: alguien te habla.
//   sinsenal  tres zumbidos graves e iguales: algo se cortó.
'use strict';
const fs = require('fs');
const path = require('path');

const TASA = 22050;
const SALIDA = path.join(__dirname, '..', 'app', 'assets', 'sonidos');

// Un tono: frecuencia, duración, forma de onda y envolvente
function tono({ hz, ms, forma = 'seno', ataque = 8, caida = 40, campana = false, volumen = 0.8 }) {
  const n = Math.round(TASA * ms / 1000);
  const out = new Float32Array(n);
  const nAtaque = Math.round(TASA * ataque / 1000);
  const nCaida = Math.round(TASA * caida / 1000);
  for (let i = 0; i < n; i++) {
    const t = i / TASA;
    const fase = 2 * Math.PI * hz * t;
    let v;
    if (forma === 'cuadrada') {
      // Cuadrada suavizada (los tres primeros armónicos impares): áspera
      // sin chirriar en el parlante chico del teléfono
      v = (Math.sin(fase) + Math.sin(3 * fase) / 3 + Math.sin(5 * fase) / 5) * 0.8;
    } else {
      v = Math.sin(fase);
      // Un armónico suave: en el parlante del teléfono un seno puro suena flojo
      v += 0.25 * Math.sin(2 * fase);
      v /= 1.25;
    }
    let env = 1;
    if (i < nAtaque) env = i / nAtaque;
    if (campana) env *= Math.exp(-3.2 * t / (ms / 1000));
    else if (i > n - nCaida) env *= (n - i) / nCaida;
    out[i] = v * env * volumen;
  }
  return out;
}
// Un golpe de máquina: chasquido de ruido y unas resonancias que se apagan
// rápido. Las graves de verdad no salen por el parlante de un teléfono: el
// cuerpo está entre 400 y 3000 Hz. El ruido lleva semilla: sale siempre igual.
let semilla = 23;
const azar = () => { semilla = (semilla * 16807) % 2147483647; return semilla / 1073741824 - 1; };
function golpe({ ms, ruido, chasquido, modos }) {
  const out = new Float32Array(Math.round(TASA * ms / 1000));
  let antes = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / TASA, r = azar();
    out[i] = (r - 0.6 * antes) * ruido * Math.exp(-t * 1000 / chasquido);
    antes = r;
    for (const [hz, fuerza, dura] of modos) out[i] += fuerza * Math.sin(2 * Math.PI * hz * t) * Math.exp(-t * 1000 / dura);
  }
  return out;
}
// Pone cada golpe en su momento, y deja el más fuerte en `pico`. Un golpe es
// una punta altísima y casi nada detrás: con la punta en el tope, el resto
// quedaba hasta 14 dB por debajo de los avisos, y en el parlante del teléfono
// no se oyó (23/12). `EMPUJE` achata la punta y sube el cuerpo.
// `sube`: desde ese ms crece del 55 al 100 %, porque achatar emparejaba la cuerda.
const EMPUJE = 4;
function maquina(ms, pico, golpes, sube = null) {
  const out = new Float32Array(Math.round(TASA * ms / 1000));
  for (const [cuando, g] of golpes) {
    const desde = Math.round(TASA * cuando / 1000);
    for (let i = 0; i < g.length && desde + i < out.length; i++) out[desde + i] += g[i];
  }
  const alto = out.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
  const nFin = Math.round(TASA * 0.02);
  const rampa = (t) => (sube === null || t < sube ? 1 : 0.55 + 0.45 * (t - sube) / (ms - sube));
  return out.map((v, i) => Math.tanh(v / alto * EMPUJE) / Math.tanh(EMPUJE) * pico * rampa(i / TASA * 1000) * Math.min(1, (out.length - i) / nFin));
}
function cuerda(desde, hasta) {
  const dientes = [];
  for (let t = desde; t < hasta;) {
    const p = (t - desde) / (hasta - desde), f = 0.35 + 0.5 * p;
    dientes.push([t, golpe({ ms: 40, ruido: 0.5 * f, chasquido: 1.8,
      modos: [[1300 + 900 * p, 0.55 * f, 6], [650 + 350 * p, 0.45 * f, 9]] })]);
    t += 62 - 30 * p;
  }
  return dientes;
}
const silencio = (ms) => new Float32Array(Math.round(TASA * ms / 1000));

function unir(partes) {
  const total = partes.reduce((a, p) => a + p.length, 0);
  const out = new Float32Array(total);
  let i = 0;
  for (const p of partes) { out.set(p, i); i += p.length; }
  return out;
}

function wav(muestras) {
  const datos = Buffer.alloc(muestras.length * 2);
  for (let i = 0; i < muestras.length; i++) {
    const v = Math.max(-1, Math.min(1, muestras[i]));
    datos.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const cab = Buffer.alloc(44);
  cab.write('RIFF', 0); cab.writeUInt32LE(36 + datos.length, 4); cab.write('WAVE', 8);
  cab.write('fmt ', 12); cab.writeUInt32LE(16, 16); cab.writeUInt16LE(1, 20); cab.writeUInt16LE(1, 22);
  cab.writeUInt32LE(TASA, 24); cab.writeUInt32LE(TASA * 2, 28); cab.writeUInt16LE(2, 32); cab.writeUInt16LE(16, 34);
  cab.write('data', 36); cab.writeUInt32LE(datos.length, 40);
  return Buffer.concat([cab, datos]);
}

const SONIDOS = {
  apura: unir([
    tono({ hz: 784, ms: 110, caida: 25 }), silencio(60),
    tono({ hz: 988, ms: 110, caida: 25 }), silencio(60),
    tono({ hz: 1319, ms: 160, caida: 40 }),
  ]),
  afloja: unir([
    tono({ hz: 880, ms: 380, ataque: 20, caida: 120 }), silencio(80),
    tono({ hz: 587, ms: 520, ataque: 20, caida: 220 }),
  ]),
  despacho: unir([
    tono({ hz: 1047, ms: 450, ataque: 4, campana: true }),
    tono({ hz: 784, ms: 650, ataque: 4, campana: true }),
  ]),
  sinsenal: unir([
    tono({ hz: 294, ms: 170, forma: 'cuadrada', caida: 30, volumen: 0.6 }), silencio(110),
    tono({ hz: 294, ms: 170, forma: 'cuadrada', caida: 30, volumen: 0.6 }), silencio(110),
    tono({ hz: 294, ms: 170, forma: 'cuadrada', caida: 30, volumen: 0.6 }),
  ]),
  // El reloj marcador (23/12): clic de la tecla, golpe de la tarjeta al entrar
  // y crac del sello, que son dos golpes pegados y un resto de resorte.
  // La tecla dura lo que hay que mantenerla (MANTENER_MS de app/reloj.js): tras
  // el clic, los dientes de una cuerda, cada vez más juntos, agudos y fuertes.
  'reloj-tecla': maquina(720, 0.85, [
    [4, golpe({ ms: 60, ruido: 0.7, chasquido: 2.5, modos: [[2300, 0.5, 6], [1150, 0.4, 9]] })],
    ...cuerda(90, 690),
  ], 85),
  'reloj-baja': maquina(220, 0.95, [
    [4, golpe({ ms: 180, ruido: 0.6, chasquido: 5, modos: [[430, 0.8, 32], [760, 0.5, 20], [1500, 0.25, 9]] })],
  ]),
  'reloj-sella': maquina(320, 0.95, [
    [4, golpe({ ms: 60, ruido: 0.6, chasquido: 3, modos: [[1700, 0.4, 7], [900, 0.4, 10]] })],
    [38, golpe({ ms: 260, ruido: 1.1, chasquido: 8, modos: [[520, 0.8, 38], [980, 0.5, 22], [2650, 0.16, 60]] })],
  ]),
};

fs.mkdirSync(SALIDA, { recursive: true });
for (const [nombre, muestras] of Object.entries(SONIDOS)) {
  const archivo = path.join(SALIDA, nombre + '.wav');
  fs.writeFileSync(archivo, wav(muestras));
  console.log(`${nombre}.wav  ${(muestras.length / TASA).toFixed(2)} s  ${Math.round(fs.statSync(archivo).size / 1024)} KB`);
}
