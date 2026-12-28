// Dónde se queda sin señal una ruta (28/12).
//
// El servidor ya anota cada corte (`huecos`). Suelto, un corte no dice nada de
// la calle: puede ser la cobertura, el teléfono apagado, la app cerrada o el
// chofer sin saldo. Acá se decide cuáles hablan de la CALLE y se los junta.
//
// ═══ QUÉ CUENTA ═══
//   de red         volvió, y lo que faltaba llegó después: el teléfono siguió
//                  midiendo y lo que no hubo fue por dónde mandarlo.
//   largo          lo mismo, pero de más de LARGO_S. Una combi cruza cualquier
//                  hueco de cobertura de la ciudad en menos: esto es el saldo o
//                  el teléfono, y no se le carga a ninguna calle.
//   sin confirmar  no llegó nada después, o no volvió. No se sabe qué fue, y
//                  se dice así: nunca como falta de cobertura.
// Los que cerró el servidor (un reinicio, un trazado nuevo) no son de nadie, y
// los de una combi ausente son del almuerzo.
//
// ═══ CUÁNDO ES UN TRAMO ═══
// El recorrido se corta en las celdas de 200 m de `ritmo.js`. Una celda entra
// si se cortó en ella al menos MIN_CORTES veces, a MIN_COMBIS combis distintas
// y en MIN_DIAS días, y además el doble que en una celda cualquiera de esa
// ruta. Es lo que separa una calle de un teléfono malo, y es también lo que
// impide que un corte suelto diga dónde estaba una combi: con menos de tres
// combis, el tramo no se entrega.
//
// Lo que todavía no dice es de qué operador es la falla (PENDIENTES 4.25).
//
// JavaScript puro, sin base ni HTTP. Se prueba en `pruebas/senal-calle.js`.

'use strict';

const { CELDA_M, cuandoEs, mediana } = require('./ritmo');

const LARGO_S = 15 * 60;
const MIN_CORTES = 6;        // más de una vez por semana: menos, en un mes de vueltas, es casualidad
const MIN_COMBIS = 3;
const MIN_DIAS = 2;
const VECES_LO_NORMAL = 2;
const CERCA_M = 150;        // más lejos del trazado de hoy que esto, no se sabe en qué calle fue
const ATRAS_M = 300;        // un retroceso así es el GPS que titubea, no otra vuelta
const RAPIDO_MS = 33;       // 120 km/h
const SEMANAS = 4;
const MIN_PASADAS = 20;     // con menos, el porcentaje no dice nada
const TOPE_TRAMOS = 12;

// La misma cuenta que la de `index.js`: el largo de un trazado tiene que dar igual
function metrosEntre(aLat, aLng, bLat, bLng) {
  return Math.hypot((bLat - aLat) * 111_320, (bLng - aLng) * 111_320 * Math.cos((aLat + bLat) / 2 * Math.PI / 180));
}

function puntoEnTramo(tramo, m) {
  let i = 1;
  while (i < tramo.acumulado.length - 1 && tramo.acumulado[i] < m) i++;
  const a = tramo.puntos[i - 1], b = tramo.puntos[i], d = tramo.acumulado[i] - tramo.acumulado[i - 1];
  const f = d > 0 ? Math.max(0, Math.min(1, (m - tramo.acumulado[i - 1]) / d)) : 0;
  return { lat: +(a.lat + (b.lat - a.lat) * f).toFixed(5), lng: +(a.lng + (b.lng - a.lng) * f).toFixed(5) };
}
// El punto del TRAZADO a tantos metros del inicio del circuito
function puntoEnMetros(geo, m) {
  return m > geo.ida.largoM && geo.vuelta ? puntoEnTramo(geo.vuelta, m - geo.ida.largoM) : puntoEnTramo(geo.ida, m);
}
// Un pedazo del trazado como línea. Sale del dibujo de la ruta y va de borde a
// borde de celda: ninguna posición de una combi pasa por acá.
function pedazo(tramo, desdeM, hastaM) {
  const a = puntoEnTramo(tramo, desdeM), b = puntoEnTramo(tramo, hastaM);
  const medio = tramo.puntos.filter((p, i) => tramo.acumulado[i] > desdeM && tramo.acumulado[i] < hastaM);
  return [a, ...medio, b].map(p => [+p.lat.toFixed(5), +p.lng.toFixed(5)]);
}

// El lunes desde el que se mira: esta semana y las tres anteriores. Lunes, para
// que los cortes y las pasadas (que se guardan por semana) hablen de lo mismo.
function desdeCuando(ahora = Date.now()) {
  const d = new Date(cuandoEs(ahora).semana);
  d.setDate(d.getDate() - 7 * (SEMANAS - 1));
  return d.getTime();
}

function claseDe(h) {
  if (h.presencia && h.presencia !== 'ruta') return null;
  if (h.cierre === 'corte' || h.cierre === 'trazado' || (!h.cierre && !h.endedAt)) return null;
  if (h.cierre !== 'volvio' || !(h.recuperadas > 0)) return 'sinConfirmar';
  return h.durationSec > LARGO_S ? 'largo' : 'red';
}

// `filas` son los huecos de UNA ruta; `geo`, su trazado de hoy (o null).
function analizar(filas, geo) {
  const r = { cortes: 0, segundos: 0, largos: 0, sinConfirmar: 0, sinUbicar: 0, enTramos: 0, tramos: [] };
  const largo = geo ? geo.largoTotalM : 0, n = geo ? Math.max(1, Math.ceil(largo / CELDA_M)) : 0;
  const celdas = Array.from({ length: n }, () => []);
  // El punto guardado es una fracción del circuito DE ESE DÍA. Si el trazado
  // cambió, la misma fracción cae en otra calle: se comprueba con las coordenadas.
  const enMetros = (progreso, lat, lng) => {
    if (!geo || progreso == null || lat == null || lng == null) return null;
    const m = Math.max(0, Math.min(largo, progreso * largo)), p = puntoEnMetros(geo, m);
    return metrosEntre(p.lat, p.lng, lat, lng) <= CERCA_M ? m : null;
  };
  const celdaDe = (m) => Math.min(n - 1, Math.floor(m / CELDA_M));

  for (const h of filas) {
    const clase = claseDe(h);
    if (!clase) continue;
    if (clase === 'sinConfirmar') { r.sinConfirmar++; continue; }
    if (clase === 'largo') { r.largos++; continue; }
    r.cortes++; r.segundos += h.durationSec || 0;
    const a = enMetros(h.progresoDesde, h.latDesde, h.lngDesde);
    if (a === null) { r.sinUbicar++; continue; }
    const f = new Date(h.startedAt);
    const corte = { combi: h.vehicleId, seg: h.durationSec || 0, cuando: h.startedAt, dia: `${f.getFullYear()}-${f.getMonth()}-${f.getDate()}` };
    // De dónde a dónde estuvo sin señal, para adelante y dando la vuelta al
    // circuito si hace falta. Si no cierra, vale solo donde empezó.
    const b = enMetros(h.progresoHasta, h.latHasta, h.lngHasta);
    let avance = b === null ? 0 : b - a;
    if (avance < -ATRAS_M) avance += largo;
    if (avance < 0 || avance > RAPIDO_MS * corte.seg + CELDA_M) avance = 0;
    const primera = celdaDe(a), cuantas = Math.min(n - 1, Math.floor((a % CELDA_M + avance) / CELDA_M));
    for (let i = 0; i <= cuantas; i++) celdas[(primera + i) % n].push(corte);
  }
  if (!geo) return r;

  const normal = mediana(celdas.map(c => c.length)) || 0;
  const distintos = (cs, k) => new Set(cs.map(c => c[k])).size;
  const cumple = (cs) => cs.length >= MIN_CORTES && cs.length >= VECES_LO_NORMAL * normal
    && distintos(cs, 'combi') >= MIN_COMBIS && distintos(cs, 'dia') >= MIN_DIAS;
  const pierna = (c) => (c + 0.5) * CELDA_M > geo.ida.largoM && geo.vuelta ? 'vuelta' : 'ida';
  const grupos = [];
  celdas.forEach((cs, c) => {
    if (!cumple(cs)) return;
    const g = grupos[grupos.length - 1];
    if (g && g.hasta === c - 1 && g.leg === pierna(c)) { g.hasta = c; cs.forEach(x => g.cortes.add(x)); }
    else grupos.push({ leg: pierna(c), desde: c, hasta: c, cortes: new Set(cs) });
  });
  const contados = new Set();
  r.tramos = grupos.map(g => {
    const cs = [...g.cortes], tramo = geo[g.leg], corre = g.leg === 'vuelta' ? geo.ida.largoM : 0;
    cs.forEach(c => contados.add(c));
    const desdeM = Math.max(0, g.desde * CELDA_M - corre), hastaM = Math.min(tramo.largoM, (g.hasta + 1) * CELDA_M - corre);
    return { leg: g.leg, desdeM: Math.round(desdeM), hastaM: Math.round(hastaM), cortes: cs.length, combis: distintos(cs, 'combi'), dias: distintos(cs, 'dia'),
      segundos: Math.round(mediana(cs.map(c => c.seg))), linea: pedazo(tramo, desdeM, hastaM),
      medio: puntoEnTramo(tramo, (desdeM + hastaM) / 2), celdas: [g.desde, g.hasta], cuando: cs.map(c => c.cuando) };
  }).sort((a, b) => b.cortes - a.cortes || b.combis - a.combis).slice(0, TOPE_TRAMOS);
  r.enTramos = contados.size;
  return r;
}

// Contra cuántas pasadas. `pasadas` son filas { celda, semana, pasadas } del
// ritmo con ESTE trazado. La primera semana que se midió puede estar a medias
// y daría un porcentaje inflado: si es de dentro del período, no se usa.
function conPasadas(tramos, pasadas, desde) {
  const semanas = [...new Set(pasadas.map(p => p.semana))].sort((a, b) => a - b);
  const buenas = new Set(semanas.filter(s => s >= desde && (semanas[0] < desde || s > semanas[0])));
  return tramos.map(({ celdas: [de, a], cuando, ...t }) => {
    const porCelda = [];
    for (let c = de; c <= a; c++) porCelda.push(pasadas.filter(p => p.celda === c && buenas.has(p.semana)).reduce((s, p) => s + p.pasadas, 0));
    const total = Math.round(mediana(porCelda.filter(Boolean)) || 0);
    const cortadas = cuando.filter(x => buenas.has(cuandoEs(x).semana)).length;
    return { ...t, pasadas: total >= MIN_PASADAS && total >= cortadas ? { total, cortadas } : null };
  });
}

module.exports = { analizar, conPasadas, desdeCuando, puntoEnMetros, metrosEntre, MIN_CORTES, MIN_COMBIS };
