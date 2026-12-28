// Por qué red salen los datos del teléfono, y con qué operador (28/12).
//
// Una calle puede fallar con Claro y andar con Bitel. Para saberlo, cada
// corte de señal tiene que decir con qué chip estaba el teléfono. Esto lo lee
// y viaja en `telefono.red` de cada POST /gps; el servidor lo guarda sólo si
// hay un corte (PROTOCOLO.md, 3.6 y 4sexies).
//
// SIN PERMISOS QUE EL CHOFER TENGA QUE DAR. Android deja leer el código del
// operador del chip sin preguntar. Lo que sí pide permiso («Teléfono», que
// asusta) es saber si es 3G o 4G, el número o qué hay en cada ranura: eso no
// se usa.
//
// El CÓDIGO y no el nombre, por dos razones:
//   - con dos chips, Android da el código del chip elegido para DATOS, y el
//     nombre del elegido para llamar, que puede ser otro;
//   - el nombre lo escribe cada operador como quiere.
//
// Es el operador que dice el CHIP, no la antena: sigue estando sin cobertura,
// que es justo cuando hace falta.
//
// JavaScript puro, con los módulos nativos inyectados: se prueba en Node.

'use strict';

const cadena = (x) => (typeof x === 'string' ? x : '');

// Lo que dice Android de la conexión, en lo que importa acá. `null` es «ahora
// no hay ninguna» o «no se sabe».
function tipoDe(estado) {
  const t = estado && estado.type;
  if (t === 'CELLULAR') return 'movil';
  if (t === 'WIFI') return 'wifi';
  if (!t || t === 'NONE' || t === 'UNKNOWN') return null;
  return 'otra';
}

// País (3 cifras) + red (2 o 3): «716» + «10» = Claro
function operadorDe(pais, red) {
  const codigo = cadena(pais) + cadena(red);
  return /^\d{3}$/.test(cadena(pais)) && /^\d{2,3}$/.test(cadena(red)) ? codigo : null;
}

// Devuelve una función que da lo último leído al instante y, si tiene más de
// `cadaMs`, lo pide de nuevo para la próxima. Nunca se espera: un módulo
// nativo que tarda no puede frenar una posición (la lección de `pedido.js`).
//
// `celular` y `conexion` son los módulos ExpoCellular y ExpoNetwork, o null si
// la APK no los trae: ahí no se manda nada y todo sigue como antes.
function crearLectorDeRed({ celular, conexion, cadaMs = 60_000, ahora = Date.now, alCambiar = () => {} }) {
  let ultima = null;
  let leidaEn = -Infinity;
  let leyendo = false;
  const pedir = async (modulo, metodo) => { try { return await modulo[metodo](); } catch { return null; } };
  return function redDelTelefono() {
    if (!celular && !conexion) return null;
    if (!leyendo && ahora() - leidaEn > cadaMs) {
      leyendo = true;
      Promise.all([
        pedir(conexion, 'getNetworkStateAsync'),
        pedir(celular, 'getMobileCountryCodeAsync'),
        pedir(celular, 'getMobileNetworkCodeAsync'),
      ]).then(([estado, pais, red]) => {
        const nueva = {
          // En pleno corte no hay ninguna conexión, y el primer envío que sale
          // al volver llevaría «ninguna»: queda la de antes de cortarse.
          tipo: tipoDe(estado) || (ultima && ultima.tipo) || null,
          operador: operadorDe(pais, red),
        };
        const cambio = !ultima || ultima.tipo !== nueva.tipo || ultima.operador !== nueva.operador;
        ultima = nueva;
        leidaEn = ahora();
        if (cambio) alCambiar(nueva);
      }).finally(() => { leyendo = false; });
    }
    return ultima;
  };
}

module.exports = { tipoDe, operadorDe, crearLectorDeRed };
