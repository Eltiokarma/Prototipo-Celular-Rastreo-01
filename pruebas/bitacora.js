// La bitácora del GPS (app/bitacora.js): los cortes que pasan con la app atrás
// quedan anotados, sobreviven a que Android cierre la app, y se avisan.
//   node bitacora.js
'use strict';
const B = require('../app/bitacora.js');
let fallas = 0;
const ok = (n, c, x) => { console.log((c === true ? '  ok     ' : '  FALLA  ') + n + (c === true || x === undefined ? '' : '  → ' + JSON.stringify(x))); if (c !== true) fallas++; };
const T = new Date(2026, 11, 30, 0, 0, 0).getTime(), S = 1000, M = 60_000;
// Una lectura como las del teléfono: cada JavaScript nuevo lee del disco
const pasar = (b, ahora, o = {}) => B.lectura(B.leer(JSON.stringify(b)), { ahora, ...o });

console.log('LO NORMAL NO ES UN CORTE');
let b = B.abrir(B.vacia(), T);
for (let i = 0; i < 200; i++) b = pasar(b, T + i * 10 * S).b;
ok('media hora cada 10 s: sin episodios', b.episodios.length === 0 && !B.aMedias(b), b);
ok('y no hay nada que avisar', !B.tocaAvisar(b, { ahora: T + 2000 * S }));
ok('un reloj que retrocede no es un corte', pasar(b, T).b.episodios.length === 0);
ok('sin cambios no pide escribir el disco en cada lectura', pasar(b, b.ultima + 10 * S).importa === false);

console.log('\nLO QUE PASÓ DEL 30 AL 31 DE DICIEMBRE');
const fin = b.ultima;
let t = fin + 255 * M;                       // cuatro horas mudo, y Android la levanta sola
let r = pasar(b, t, { nueva: true }); b = r.b;
ok('el silencio largo queda anotado, desde la última lectura buena', b.episodios.length === 1 && b.episodios[0].desde === fin && b.episodios[0].mayorMs === 255 * M, b.episodios);
b = B.anotarFija(b, false);
ok('la primera lectura al levantarse no avisa: el servicio puede estar retomándose', !B.tocaAvisar(b, { ahora: t }));
ok('la segunda, si también llega tarde, sí', B.tocaAvisar(pasar(b, t + 10 * M, { nueva: true }).b, { ahora: t + 10 * M }));
let avisos = 0;
for (let i = 1; i <= 100; i++) { t += 10 * M; b = pasar(b, t, { nueva: true }).b; if (B.tocaAvisar(b, { ahora: t })) { avisos++; b = B.avisada(b, t); } }
ok('una lectura cada 10 minutos es UN episodio, no cien', b.episodios.length === 1 && b.episodios[0].cortes === 101, b.episodios);
ok('y avisa como mucho una vez por hora', avisos === 17, avisos);
ok('cuenta cuántas veces arrancó sola', b.solas === 101, b.solas);
ok('dos lecturas juntas no lo dan por arreglado', (() => { let x = pasar(b, t + 20 * S).b; x = pasar(x, t + 40 * S).b; return B.aMedias(x) && !x.episodios[0].fin; })());

console.log('\nABRE LA APP');
b = B.abrir(b, t + M);
ok('con la app en pantalla no se avisa', !B.tocaAvisar({ ...b, avisado: 0 }, { ahora: t + M, alFrente: true }));
for (let i = 0; i < 6; i++) { r = pasar(b, t + M + i * 3 * S, { alFrente: true }); b = r.b; }
ok('a la sexta lectura seguida, el episodio se cierra', r.curado === true && b.episodios[0].fin === 'abierta' && !B.aMedias(b), b.episodios);
const texto = B.renglones(b).join('\n');
ok('en Soporte se lee desde cuándo, cuántos cortes, el mayor y cómo se arregló',
   /Del 30\/12 00:33 al 30\/12 21:29: 101 cortes, el mayor de 4 h 15 min · SIN la notificación fija · se arregló al abrir la app/.test(texto), texto);

console.log('\nSALIR DE RUTA Y LO ROTO');
b = B.parar(b);
b = pasar(b, t + 600 * M).b;
ok('la noche fuera de ruta no cuenta como corte', b.episodios.length === 1, b.episodios);
ok('salir en medio de un episodio lo cierra', (() => { let x = pasar(B.vacia(), T).b; x = pasar(x, T + 5 * M).b; return B.parar(x).episodios[0].fin === 'fuera'; })());
ok('un corte suelto (un sótano) no se avisa', (() => { let x = pasar(B.vacia(), T).b; x = B.anotarFija(pasar(x, T + 5 * M).b, true); return !B.aMedias(x); })());
ok('dos seguidos, sí, aunque la notificación esté', (() => { let x = pasar(B.vacia(), T).b; x = pasar(x, T + 5 * M).b; x = B.anotarFija(pasar(x, T + 10 * M).b, true); return B.aMedias(x); })());
ok('un archivo roto o ajeno empieza de cero', ['', '{', 'null', '[]', '{"v":2}'].every(x => JSON.stringify(B.leer(x)) === JSON.stringify(B.vacia())));
ok('no crece sin fin', (() => { let x = B.vacia(), h = T; for (let k = 0; k < 30; k++) { h += 5 * M; x = pasar(x, h).b; for (let i = 0; i < 6; i++) { h += 10 * S; x = pasar(x, h).b; } } return x.episodios.length === B.EPISODIOS_MAX; })());
ok('no guarda ninguna posición', !/lat|lng/.test(JSON.stringify(b)));

console.log(fallas ? `\n${fallas} FALLAS` : '\nTODO EN ORDEN');
process.exit(fallas ? 1 : 0);
