// Dónde se queda sin señal una ruta (server/senal.js).
//
// Lo que se defiende: que un teléfono apagado, uno sin saldo o uno malo nunca
// salgan como una calle sin cobertura; que un tramo aparezca solo cuando les
// pasó a varias combis en varios días; que la línea que se entrega sea del
// trazado y no de una combi; y que el porcentaje compare lo mismo con lo mismo.
const { analizar, conPasadas, desdeCuando, puntoEnMetros } = require('../server/senal.js');
let fallas = 0;
const ok = (n, c, e) => { if (c !== true) fallas++; console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : '')); };

// Ida de 4 km al norte y vuelta de 4 km por una calle 300 m al costado
const LAT = -15.5, LNG = -70.13, G = 1 / 111320;
const tramo = (puntos) => {
  const acumulado = [0]; for (let i = 1; i < puntos.length; i++) acumulado.push(acumulado[i - 1] + Math.hypot((puntos[i].lat - puntos[i - 1].lat) / G, (puntos[i].lng - puntos[i - 1].lng) / G * Math.cos(LAT * Math.PI / 180)));
  return { puntos, acumulado, largoM: acumulado[acumulado.length - 1] };
};
const recta = (lng) => Array.from({ length: 41 }, (_, i) => ({ lat: LAT + i * 100 * G, lng }));
const ida = tramo(recta(LNG)), vuelta = tramo(recta(LNG + 0.0028).reverse());
const geo = { ida, vuelta, largoTotalM: ida.largoM + vuelta.largoM, variantId: 1 };
const L = geo.largoTotalM, HOY = new Date(2026, 11, 28, 15).getTime(), DIA = 864e5;
// Un corte de `a` a `b` metros del circuito, con la combi 20 m al costado
const corte = (combi, dia, a, b, mas = {}) => {
  const p = puntoEnMetros(geo, a), q = puntoEnMetros(geo, b % L), seg = 90;
  return { vehicleId: combi, startedAt: HOY - dia * DIA, endedAt: HOY - dia * DIA + seg * 1000, durationSec: seg, presencia: 'ruta', recuperadas: 5, cierre: 'volvio',
    latDesde: p.lat, lngDesde: p.lng + 20 * G, progresoDesde: a / L, latHasta: q.lat, lngHasta: q.lng + 20 * G, progresoHasta: (b % L) / L, ...mas };
};
const varias = (n, a, b, mas) => Array.from({ length: n }, (_, i) => corte('C-' + i % 5, 1 + i % 4, a + i, b + i, mas));

console.log('\nUNA CALLE, NO UN TELÉFONO');
{
  const r = analizar(varias(10, 1010, 1550), geo), t = r.tramos[0];
  ok('diez cortes de cinco combis en cuatro días son un tramo, de donde se corta a donde vuelve', r.tramos.length === 1 && t.leg === 'ida' && t.desdeM === 1000 && t.hastaM === 1600, t && [t.leg, t.desdeM, t.hastaM]);
  ok('con cuántas veces, a cuántas combis, en cuántos días y cuánto dura', t.cortes === 10 && t.combis === 5 && t.dias === 4 && t.segundos === 90, [t.cortes, t.combis, t.dias, t.segundos]);
  ok('un solo teléfono, veinte veces en el mismo lugar, no es la calle', analizar(varias(20, 1010, 1550).map(h => ({ ...h, vehicleId: 'C-1' })), geo).tramos.length === 0);
  ok('ni dos combis: con dos se podría decir cuál fue', analizar(varias(20, 1010, 1550).map((h, i) => ({ ...h, vehicleId: 'C-' + i % 2 })), geo).tramos.length === 0);
  ok('cinco combis el mismo día puede ser la red caída una mañana, no la calle', analizar(varias(10, 1010, 1550).map((h, i) => ({ ...h, startedAt: HOY - i * 60_000 })), geo).tramos.length === 0);
  ok('cinco veces en un mes todavía puede ser casualidad', analizar(varias(5, 1010, 1020), geo).tramos.length === 0);
  const parejo = []; for (let m = 50; m < L; m += 200) parejo.push(...varias(5, m, m));
  const p = analizar(parejo, geo);
  ok('si se corta parejo en toda la ruta, ningún lugar se señala', p.cortes === 200 && p.tramos.length === 0, [p.cortes, p.tramos.length]);
  const pico = analizar([...parejo, ...varias(12, 1010, 1020)], geo);
  ok('y el que se corta el doble que los demás, sí', pico.tramos.length === 1 && pico.tramos[0].desdeM === 1000, pico.tramos.map(x => x.desdeM));
}

console.log('\nLO QUE NO SE SABE, SE DICE');
{
  const apagado = analizar(varias(10, 1010, 1550, { recuperadas: 0 }), geo);
  ok('sin datos después no se culpa a la calle, aunque se repita', apagado.cortes === 0 && apagado.sinConfirmar === 10 && apagado.tramos.length === 0, [apagado.cortes, apagado.sinConfirmar]);
  const noVolvio = analizar(varias(10, 1010, 1550, { cierre: 'no_volvio', endedAt: null, durationSec: null }), geo);
  ok('el que no volvió, tampoco', noVolvio.cortes === 0 && noVolvio.sinConfirmar === 10);
  const saldo = analizar(varias(10, 1010, 1550, { durationSec: 3600 }), geo);
  ok('una hora sin red es el saldo o el teléfono: aparte', saldo.cortes === 0 && saldo.largos === 10 && saldo.tramos.length === 0);
  const nada = analizar([...varias(5, 1010, 1550, { presencia: 'ausente' }), ...varias(5, 1010, 1550, { cierre: 'corte' }), ...varias(5, 1010, 1550, { cierre: 'trazado' }), ...varias(5, 1010, 1550, { cierre: null, endedAt: null })], geo);
  ok('ausente, reinicio del servidor, trazado nuevo y corte abierto no cuentan', nada.cortes + nada.sinConfirmar + nada.largos === 0, nada);
  const otro = analizar(varias(10, 1010, 1550).map(h => ({ ...h, latDesde: h.latDesde + 900 * G })), geo);
  ok('si el trazado cambió, el corte cuenta pero no se le inventa una calle', otro.cortes === 10 && otro.sinUbicar === 10 && otro.tramos.length === 0, [otro.cortes, otro.sinUbicar]);
  const sin = analizar(varias(10, 1010, 1550), null);
  ok('sin recorrido dibujado se cuentan, sin lugar', sin.cortes === 10 && sin.tramos.length === 0);
}

console.log('\nLA LÍNEA ES DEL TRAZADO');
{
  const filas = varias(10, 1010, 1550), t = analizar(filas, geo).tramos[0];
  const suyos = new Set(filas.flatMap(h => [h.lngDesde.toFixed(5), h.lngHasta.toFixed(5)]));
  ok('va de borde a borde de celda, sobre la calle dibujada', t.linea.length >= 2 && t.linea.every(([, lng]) => Math.abs(lng - LNG) < 1e-9), t.linea[0]);
  ok('y ningún punto es de una combi', t.linea.every(([, lng]) => !suyos.has(lng.toFixed(5))) && !suyos.has(t.medio.lng.toFixed(5)));
  const v = analizar(varias(10, ida.largoM + 610, ida.largoM + 700), geo).tramos[0];
  ok('en la vuelta, los km se cuentan desde donde empieza la vuelta', v.leg === 'vuelta' && v.desdeM < 700 && v.hastaM > 600 && v.linea.every(([, lng]) => Math.abs(lng - LNG - 0.0028) < 1e-9), [v.leg, v.desdeM, v.hastaM]);
  const vuelve = analizar(varias(10, L - 150, L + 250), geo);
  ok('el que cruza el fin del circuito queda en las dos puntas, no en toda la ruta', vuelve.tramos.length === 2 && vuelve.tramos.every(x => x.hastaM - x.desdeM <= 600), vuelve.tramos.map(x => [x.leg, x.desdeM, x.hastaM]));
  const imposible = analizar(varias(10, 1010, 1010 + 3500, { durationSec: 40 }), geo);
  ok('tres kilómetros en 40 segundos no se creen: vale donde empezó', imposible.tramos.length === 1 && imposible.tramos[0].hastaM === 1200, imposible.tramos.map(x => x.hastaM));
}

console.log('\nCONTRA CUÁNTAS PASADAS');
{
  const desde = desdeCuando(HOY), lunes = (n) => { const d = new Date(desde); d.setDate(d.getDate() + 7 * n); return d.getTime(); };
  ok('se mira desde un lunes, cuatro semanas con ésta', new Date(desde).getDay() === 1 && new Date(desde).getDate() === 7 && new Date(desde).getMonth() === 11, new Date(desde).toString().slice(0, 15));
  const r = analizar(varias(10, 1010, 1550), geo);
  const filas = (semanas) => semanas.flatMap(s => [5, 6, 7].map(celda => ({ celda, semana: s, pasadas: 50 })));
  const todo = conPasadas(r.tramos, filas([-1, 0, 1, 2, 3].map(lunes)), desde)[0].pasadas;
  ok('con el ritmo midiendo de antes, cuentan las cuatro semanas', todo.total === 200 && todo.cortadas === 10, todo);
  const nuevo = conPasadas(r.tramos, filas([2, 3].map(lunes)), desde)[0].pasadas;
  ok('si empezó a medir a mitad de una semana, ésa no entra ni arriba ni abajo', nuevo.total === 50 && nuevo.cortadas < 10, nuevo);
  ok('sin pasadas suficientes no hay porcentaje', conPasadas(r.tramos, [], desde)[0].pasadas === null);
  ok('y no viaja ninguna hora', !/cuando|celdas/.test(JSON.stringify(conPasadas(r.tramos, [], desde))));
}
console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTODO OK');
process.exit(fallas ? 1 : 0);
