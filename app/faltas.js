// Lo que el teléfono necesita para que la combi salga en el mapa, y cómo se
// dice cuando falta. JS puro, para probarlo sin un teléfono.
//
// Dos cosas distintas:
//   - lo que FALTA prender (permiso, GPS, batería): lo arregla el chofer, con
//     un botón que lleva al lugar;
//   - lo que está PASANDO con el GPS en ruta (no sale, se reconecta): se dice
//     en una frase. Los números (lecturas, enviadas, fallidas) no le sirven
//     para manejar: viven en Perfil ▸ Soporte técnico, para quien lo ayude.

'use strict';

// `telefono`: { permiso, gps, bateria } con true (está bien), false (falta) o
// null (todavía no se sabe: ahí no se acusa nada). Lo que IMPIDE salir va
// primero; la batería sólo avisa.
function queFalta(telefono) {
  const t = telefono || {};
  if (t.permiso === false) return 'permiso';
  if (t.gps === false) return 'gps';
  if (t.bateria === false) return 'bateria';
  return null;
}
const impideSalir = (falta) => falta === 'permiso' || falta === 'gps';

const TEXTOS = {
  permiso: { titulo: 'Falta el permiso de ubicación', texto: 'Tiene que decir «Permitir todo el tiempo».', boton: 'Dar', icono: 'gps' },
  gps: { titulo: 'El GPS está apagado', texto: 'Sin él, tu combi no sale en el mapa.', boton: 'Prender', icono: 'gps' },
  bateria: { titulo: 'Batería limitada', texto: 'El GPS se corta al apagar la pantalla.', boton: 'Arreglar', icono: 'bateria' },
};

// La notificación del teléfono, EN RUTA: en la puerta no, porque apagar el
// GPS después del turno es normal.
function notificacionDeFalta(falta) {
  if (falta === 'gps') return { titulo: 'Prende el GPS: tu combi no está en el mapa', detalle: 'Estás en ruta con el GPS apagado. Toca para abrir la app y prenderlo.' };
  if (falta === 'permiso') return { titulo: 'Falta el permiso de ubicación', detalle: 'Estás en ruta y tu combi no está en el mapa. Toca para abrir la app y darlo.' };
  if (falta === 'bateria') return { titulo: 'La batería puede cortar tu GPS', detalle: 'Cuando pares, toca para abrir la app y quitar el límite de batería.' };
  return null;
}

// Una frase para lo que pasa con el GPS en ruta, o null si no hay nada que
// decir. `diag` es el diagnóstico del servicio (gps/servicio.js). Lo que ya
// se dice en otro cartel (el relevo, la batería) no se repite acá.
function avisoDeGps(diag, ahora = Date.now()) {
  if (!diag || diag.detenidoPor || diag.sesionRechazada) return null;
  if (diag.servicio === 'no arrancó') return 'El GPS no arrancó. Cierra la app desde recientes y vuelve a abrirla.';
  if (diag.servicio !== 'corriendo') return 'Tu GPS se está reconectando.';
  if (diag.motivoNoUsadas) return diag.motivoNoUsadas;
  if ((diag.ultimoEnvio && ahora - diag.ultimoEnvio > 60_000)
      || (diag.enVueloDesde && ahora - diag.enVueloDesde > 20_000)) {
    return 'Tu ubicación no está saliendo: hay poca señal. Se manda sola cuando vuelva.';
  }
  return null;
}

module.exports = { queFalta, impideSalir, TEXTOS, notificacionDeFalta, avisoDeGps };
