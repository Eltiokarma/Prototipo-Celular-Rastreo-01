// Los cuatro sonidos de la app del chofer (9/12), generados acá: sin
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
};

fs.mkdirSync(SALIDA, { recursive: true });
for (const [nombre, muestras] of Object.entries(SONIDOS)) {
  const archivo = path.join(SALIDA, nombre + '.wav');
  fs.writeFileSync(archivo, wav(muestras));
  console.log(`${nombre}.wav  ${(muestras.length / TASA).toFixed(2)} s  ${Math.round(fs.statSync(archivo).size / 1024)} KB`);
}
