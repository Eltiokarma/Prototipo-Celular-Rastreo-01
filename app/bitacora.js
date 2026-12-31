// La bitácora del GPS: lo que pasó cuando nadie miraba (31/12).
//
// El diagnóstico de Perfil vive en memoria. Cuando Android cierra la app y la
// levanta solo, atrás, cada lectura del GPS arranca un JavaScript nuevo, y al
// abrir la app los contadores salen casi en cero: no queda rastro de la noche.
// Pasó en el teléfono de prueba: más de un día mandando una posición cada 10
// minutos y, al abrirla, «Lecturas del GPS 5».
//
// Esto se guarda en el teléfono y sobrevive a eso. Es la lógica, pura y con
// suite (pruebas/bitacora.js); el disco y las notificaciones los pone
// gps/servicio.js. Sólo guarda horas: ninguna posición y ningún nombre.

// En ruta el GPS lee cada 3 o 10 s, con la combi parada también. Tres minutos
// sin una lectura es un corte.
const HUECO_MS = 3 * 60_000;
// Cuántas lecturas seguidas sin corte dan el episodio por terminado. Con el
// GPS a medias a veces llegan dos o tres juntas: eso no es haberse curado.
const LECTURAS_PARA_CERRAR = 6;
// El mismo aviso, como mucho una vez por hora
const AVISO_CADA_MS = 60 * 60_000;
const EPISODIOS_MAX = 8;
// Cada cuánto se escribe en el disco si no pasó nada
const GUARDAR_CADA_MS = 60_000;

function vacia() {
  return {
    v: 1,
    ultima: null,      // la última lectura en ruta, o null si no está en ruta
    seguidas: 0,       // cortes seguidos, sin haberse curado en el medio
    normales: 0,       // lecturas seguidas sin corte
    abierta: null,     // la última vez que la persona abrió la app
    solas: 0,          // cuántas veces arrancó sola, atrás, desde entonces
    fija: null,        // ¿estaba la notificación fija la última vez que se miró?
    avisado: 0,        // cuándo se le avisó
    episodios: [],     // { desde, hasta, cortes, mayorMs, fija, fin }
  };
}

const num = (x, si) => (Number.isFinite(x) ? x : si);
// Lo que hay en el disco puede faltar o estar a medio escribir
function leer(texto) {
  let g = null;
  try { g = JSON.parse(texto); } catch {}
  if (!g || typeof g !== 'object' || g.v !== 1) return vacia();
  return {
    v: 1,
    ultima: num(g.ultima, null), seguidas: num(g.seguidas, 0), normales: num(g.normales, 0),
    abierta: num(g.abierta, null), solas: num(g.solas, 0),
    fija: typeof g.fija === 'boolean' ? g.fija : null, avisado: num(g.avisado, 0),
    episodios: (Array.isArray(g.episodios) ? g.episodios : [])
      .filter(e => e && Number.isFinite(e.desde) && Number.isFinite(e.hasta)).slice(-EPISODIOS_MAX),
  };
}

const abierto = (b) => {
  const e = b.episodios[b.episodios.length - 1];
  return e && !e.fin ? e : null;
};
const conUltimo = (b, e) => [...b.episodios.slice(0, -1), e];

// La persona abrió la app: hay una pantalla
function abrir(b, ahora) { return { ...b, abierta: ahora, solas: 0 }; }

// Una lectura del GPS, en ruta. `nueva`: es la primera de este JavaScript;
// `alFrente`: la app está en pantalla. Devuelve la bitácora y si importa
// guardarla ya.
function lectura(b, { ahora, alFrente = false, nueva = false }) {
  let n = { ...b, solas: b.solas + (nueva && !alFrente ? 1 : 0) };
  // Un reloj que se corrigió hacia atrás no es un corte
  const hueco = b.ultima === null ? 0 : Math.max(0, ahora - b.ultima);
  const e = abierto(n);
  let importa = b.ultima === null || (nueva && !alFrente);
  if (hueco >= HUECO_MS) {
    importa = true;
    n.normales = 0;
    n.seguidas = b.seguidas + 1;
    n.episodios = e
      ? conUltimo(n, { ...e, hasta: ahora, cortes: e.cortes + 1, mayorMs: Math.max(e.mayorMs, hueco) })
      : [...n.episodios, { desde: b.ultima, hasta: ahora, cortes: 1, mayorMs: hueco, fija: null, fin: null }].slice(-EPISODIOS_MAX);
  } else if (e) {
    importa = true;
    n.normales = b.normales + 1;
    n.episodios = conUltimo(n, { ...e, hasta: ahora });
    if (n.normales >= LECTURAS_PARA_CERRAR) {
      n.episodios = conUltimo(n, { ...e, hasta: ahora, fin: alFrente ? 'abierta' : 'sola' });
      n.seguidas = 0;
      n.avisado = 0;
    }
  }
  n.ultima = ahora;
  return { b: n, importa, curado: !!e && !abierto(n) };
}

// ¿Tenía puesta la notificación fija? `null`: no se pudo saber. Una vez que se
// la vio faltar en un episodio, queda dicho.
function anotarFija(b, fija) {
  if (typeof fija !== 'boolean') return b;
  const e = abierto(b);
  return { ...b, fija, episodios: e && e.fija !== false ? conUltimo(b, { ...e, fija }) : b.episodios };
}

// ¿El GPS anda a medias? Un corte suelto puede ser un sótano, o la primera
// lectura después de que Android la levantó, con el servicio recién retomado
// (la notificación fija puede tardar 10 s en verse). Dos seguidos, no.
function aMedias(b) { return !!abierto(b) && b.seguidas >= 2; }

// Con la app en pantalla no hace falta avisar: abrirla es el arreglo
function tocaAvisar(b, { ahora, alFrente = false }) {
  return !alFrente && aMedias(b) && ahora - b.avisado >= AVISO_CADA_MS;
}
function avisada(b, ahora) { return { ...b, avisado: ahora }; }

// Salió de ruta: que mañana no se cuente la noche como un corte
function parar(b) {
  const e = abierto(b);
  return { ...b, ultima: null, seguidas: 0, normales: 0, avisado: 0,
           episodios: e ? conUltimo(b, { ...e, fin: 'fuera' }) : b.episodios };
}

// ── Para leerlo en Soporte técnico ──────────────────────────────
const dos = (n) => String(n).padStart(2, '0');
const cuando = (ms) => { const d = new Date(ms); return `${dos(d.getDate())}/${dos(d.getMonth() + 1)} ${dos(d.getHours())}:${dos(d.getMinutes())}`; };
function dura(ms) {
  const min = Math.round(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${dos(min % 60)} min`;
}
const FIN = { abierta: 'se arregló al abrir la app', sola: 'se arregló sola', fuera: 'terminó al salir de ruta' };
const FIJA = { true: 'con la notificación fija', false: 'SIN la notificación fija' };

function renglones(b) {
  if (!b) return [];
  const r = [];
  if (b.abierta) {
    r.push(`Abriste la app el ${cuando(b.abierta)}`
      + (b.solas ? ` · después arrancó sola ${b.solas} ${b.solas === 1 ? 'vez' : 'veces'}` : ''));
  }
  if (b.fija !== null) r.push(`Notificación fija: ${b.fija ? 'puesta' : 'NO está'}`);
  for (const e of [...b.episodios].reverse()) {
    r.push(`Del ${cuando(e.desde)} al ${cuando(e.hasta)}: ${e.cortes} ${e.cortes === 1 ? 'corte' : 'cortes'}, `
      + `el mayor de ${dura(e.mayorMs)}`
      + (typeof e.fija === 'boolean' ? ` · ${FIJA[e.fija]}` : '')
      + ` · ${FIN[e.fin] || 'sigue'}`);
  }
  if (!b.episodios.length) r.push('Sin cortes del GPS anotados');
  return r;
}

module.exports = { vacia, leer, abrir, lectura, anotarFija, aMedias, tocaAvisar, avisada, parar, renglones,
                   HUECO_MS, LECTURAS_PARA_CERRAR, AVISO_CADA_MS, EPISODIOS_MAX, GUARDAR_CADA_MS };
