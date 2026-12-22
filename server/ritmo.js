// El ritmo de la ruta: cuánto se tarda en cada pedazo del recorrido, a cada
// hora, y dónde se frena (19/12).
//
// «Dónde se traba» sólo ve paradas de más de tres minutos: un semáforo dura
// uno y no aparece nunca. Acá se mide todo lo demás. El recorrido se corta en
// CELDAS de 200 m y por cada pasada se suma cuánto tardó y si se detuvo.
//
// ES DE LA RUTA, NO DE UN CHOFER. Lo que se guarda son sumas por ruta, celda,
// hora, clase de día y semana: ni combi, ni persona, ni la fecha. Y el servidor
// no entrega una celda con menos de MIN_PASADAS: con dos pasadas, el promedio
// casi dice de quién fue.
//
// NO SE CUENTA lo que ensuciaría el promedio: la espera en el terminal, un
// corte de señal, el que entró a la celda por la mitad. Eso lo decide quien
// llama (`cortar`) o se descarta acá.
//
// JavaScript puro, sin base: devuelve sumas y `index.js` las guarda. Se prueba
// en `pruebas/ritmo.js`.

'use strict';

const CELDA_M = 200;
const HUECO_MS = 60_000;      // más que esto sin datos no se sabe qué pasó
const QUIETO_MS = 1;          // m/s sobre la ruta: menos es estar detenido
const DETENIDA_S = 15;        // una bajada rápida de pasajeros no es un semáforo
const PARADA_LARGA_S = 180;   // de ahí para arriba ya lo cuenta `paradas`
const OLVIDADA_S = 15 * 60;    // almorzó sin marcar AUSENTE: no es la calle
const ATRAS_M = 300;          // un retroceso así es otra vuelta, no ruido
const RAPIDO_MS = 33;         // 120 km/h: un salto del GPS

// 'lab' | 'sab' | 'dom', y el lunes de esa semana: es todo lo que se guarda
// de la fecha.
function cuandoEs(ts) {
  const d = new Date(ts), dow = d.getDay();
  const lunes = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((dow + 6) % 7)).getTime();
  return { hora: d.getHours(), dia: dow === 0 ? 'dom' : dow === 6 ? 'sab' : 'lab', semana: lunes };
}

function crearRitmo() {
  const unidades = new Map();   // vehicleId → lo que va midiendo
  let sumas = new Map();        // clave → { …, pasadas, segundos, detenidas, segDetenida }

  function anotar(e) {
    if (!e.entera || e.seg <= 0 || e.seg > OLVIDADA_S) return;
    const { hora, dia, semana } = cuandoEs(e.entro);
    const k = [e.routeId, e.variantId, e.largoM, e.celda, dia, hora, semana].join('|');
    let s = sumas.get(k);
    if (!s) sumas.set(k, s = { routeId: e.routeId, variantId: e.variantId, largoM: e.largoM, celda: e.celda, dia, hora, semana,
      pasadas: 0, segundos: 0, detenidas: 0, segDetenida: 0 });
    s.pasadas++;
    s.segundos += Math.round(e.seg);
    if (e.frenada > 0) { s.detenidas++; s.segDetenida += Math.round(e.frenada); }
  }
  // Se terminó de estar quieto: ¿fue una detención corta?
  function soltar(e) {
    if (e.quieto >= DETENIDA_S && e.quieto < PARADA_LARGA_S) e.frenada += e.quieto;
    e.quieto = 0;
  }
  const empezar = (id, p, celda) => unidades.set(id, { routeId: p.routeId, variantId: p.variantId, largoM: p.largoM,
    t: p.cuando, m: p.recorridoM, celda, entro: p.cuando, seg: 0, quieto: 0, frenada: 0, entera: false });

  // Una posición. `cortar`: no sirve para medir (terminal, fuera de ruta,
  // imprecisa, ausente): se tira la celda a medias y se vuelve a empezar.
  function posicion(id, p) {
    if (p.cortar || !Number.isFinite(p.recorridoM)) { unidades.delete(id); return; }
    const celda = Math.floor(p.recorridoM / CELDA_M);
    const e = unidades.get(id);
    if (!e || e.routeId !== p.routeId || e.variantId !== p.variantId || e.largoM !== p.largoM) return void empezar(id, p, celda);
    const dt = p.cuando - e.t;
    if (dt <= 0) return;
    const avance = p.recorridoM - e.m;
    if (dt > HUECO_MS || avance < -ATRAS_M || avance > RAPIDO_MS * dt / 1000 + 100) return void empezar(id, p, celda);
    // El GPS titubea para atrás: no avanzó, y la marca queda donde estaba
    const adelante = Math.max(0, avance), seg = dt / 1000;
    if (adelante / seg < QUIETO_MS) { e.quieto += seg; e.seg += seg; }
    else {
      soltar(e);
      // El tiempo se reparte entre las celdas que cruzó, según los metros
      let m = e.m, queda = adelante, t = e.t;
      while (queda > 0) {
        const hastaBorde = (e.celda + 1) * CELDA_M - m;
        const paso = Math.min(queda, hastaBorde), ms = dt * paso / adelante;
        e.seg += ms / 1000; m += paso; queda -= paso; t += ms;
        if (paso === hastaBorde) {
          anotar(e);
          Object.assign(e, { celda: e.celda + 1, entro: t, seg: 0, frenada: 0, entera: true });
        }
      }
      e.m = m; e.t = p.cuando;
      return;
    }
    // Avance lento: la marca se corre, y si cruza el borde cambia de celda
    e.t = p.cuando; e.m += adelante;
    while (e.m >= (e.celda + 1) * CELDA_M) {
      soltar(e); anotar(e);
      Object.assign(e, { celda: e.celda + 1, entro: p.cuando, seg: 0, frenada: 0, entera: true });
    }
  }

  return {
    posicion,
    olvidar: (id) => unidades.delete(id),
    // Lo juntado desde la última vez, para guardar todo de una
    sacar() { const v = [...sumas.values()]; sumas = new Map(); return v; },
  };
}

function mediana(ns) {
  if (!ns.length) return null;
  const v = ns.slice().sort((a, b) => a - b), i = v.length >> 1;
  return v.length % 2 ? v[i] : (v[i - 1] + v[i]) / 2;
}

module.exports = { crearRitmo, cuandoEs, mediana, CELDA_M };
