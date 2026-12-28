// El operador del chip: de su código a su nombre (28/12).
//
// Una calle puede fallar con un operador y andar con otro, así que cada corte
// de señal (`huecos`) guarda con cuál estaba el teléfono. Se guarda el CÓDIGO
// (el del país más el de la red, `71610`) y no el nombre: el nombre que da
// Android lo escribe cada operador como quiere («CLARO», «Claro Peru»,
// «claro pe») y contar por ahí partía a uno en tres.
//
// Los de Perú (716), de la lista de la UIT. Entel tiene dos: el 07 es el de
// cuando era Nextel. Uno que no está acá se guarda igual y se muestra por su
// código: agregarlo después arregla también lo ya guardado.
const NOMBRES = {
  71606: 'Movistar',
  71607: 'Entel',
  71610: 'Claro',
  71615: 'Bitel',
  71617: 'Entel',
};

const CONEXIONES = new Set(['movil', 'wifi', 'otra']);

// Lo que manda la app en `telefono.red`: { tipo, operador }. Todo lo que no
// sea eso queda en null: sin dato no se inventa.
//
// El operador vale SÓLO si los datos salían por el chip. Con wifi (el celular
// del cobrador que comparte, el terminal) el corte es de esa otra red, y
// anotárselo al chip acusaba al que no era.
function redValida(r) {
  if (!r || typeof r !== 'object') return { red: null, operador: null };
  const red = CONEXIONES.has(r.tipo) ? r.tipo : null;
  const codigo = typeof r.operador === 'string' && /^\d{5,6}$/.test(r.operador) ? r.operador : null;
  return { red, operador: red === 'movil' ? codigo : null };
}

function nombreDeOperador(codigo) {
  if (!codigo) return null;
  return NOMBRES[codigo] || `${codigo.slice(0, 3)}-${codigo.slice(3)}`;
}

// Para las planillas
const CONEXION_ES = { movil: 'datos del chip', wifi: 'wifi', otra: 'otra' };

module.exports = { redValida, nombreDeOperador, CONEXION_ES };
