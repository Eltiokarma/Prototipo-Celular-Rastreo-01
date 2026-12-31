// El GPS en segundo plano. Es la razón de existir de la app nativa.
//
// LO QUE HAY QUE ENTENDER ANTES DE TOCAR ESTE ARCHIVO
//
// Android no deja que una app tome la ubicación en segundo plano sin un
// "foreground service", y un foreground service está OBLIGADO a mostrar una
// notificación permanente. No es un costo: esa notificación va a existir sí
// o sí, así que le ponemos la brecha en vivo y el chofer la lee sin
// desbloquear el teléfono.
//
// La cadencia cambia con la pantalla. Con la pantalla encendida el chofer
// mira el HUD y quiere el número fresco: 3 s. Con la pantalla apagada eso ya
// no le sirve a él, solo a la brecha de los demás, y ahí 10 s alcanzan —a
// 30 km/h son ~83 m entre reportes, unos 10 segundos de recorrido, un 8 %
// contra un objetivo de 2 minutos— y el consumo de GPS baja a un tercio.
//
// Ojo con los teléfonos de gama baja: Xiaomi, Huawei y Oppo matan servicios
// en segundo plano aunque tengan foreground service, salvo que el usuario
// habilite "inicio automático" y saque la app de la optimización de batería
// a mano. Eso no se arregla desde acá: es parte de instalar la app en cada
// celular.

import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import * as FileSystem from 'expo-file-system/legacy';
import * as Application from 'expo-application';
import * as Battery from 'expo-battery';
import { crearVigia } from '../ausencia.js';
import { crearVigiaDeEnvio, mezclarCola, filtrarEntregadas } from '../envio.js';
import { crearPedidor } from '../pedido.js';
import { notificarBrecha, notificarSinSenal, notificarGrabacionPedida, notificarSinRol, limpiarNotificacion, vigilarSilencio, notificarDespacho } from '../notificacion.js';
import { notificarGpsAMedias, quitarGpsAMedias, hayNotificacionFija } from '../notificacion.js';
import * as bita from '../bitacora.js';
import { AppState } from 'react-native';
import { avisar } from '../sonidos.js';
import { alertaDesdeRespuesta } from '../hud.js';
import { crearGrabador } from '../grabador.js';
import { cabeceraDeApp, actualizacionDe } from '../version.js';
import { crearLectorDeRed } from '../red.js';
import { requireOptionalNativeModule } from 'expo';
import * as Updates from 'expo-updates';

// Qué APK es éste, para que el servidor lo anote con cada envío: el que
// actualizó sin volver a entrar (la sesión dura 30 días) queda al día así.
const CABECERA_APP = cabeceraDeApp({
  version: Application.nativeApplicationVersion || null,
  versionCode: Number(Application.nativeBuildVersion) || null,
  actualizacion: actualizacionDe(Updates),
});

export const TAREA_GPS = 'coop-r14-gps';

// Con qué operador salen los datos (28/12): ver app/red.js. Los módulos se
// piden por su nombre y no con `import … from 'expo-cellular'` A PROPÓSITO:
// ese archivo, apenas se importa, lee el operador como constante, y con un
// chip a medio registrar esa lectura revienta. Acá arriba, un import que
// revienta es la app que no abre. Pedido así, si falla queda en blanco, y si
// la APK no trae el módulo es `null`.
const redDelTelefono = crearLectorDeRed({
  celular: requireOptionalNativeModule('ExpoCellular'),
  conexion: requireOptionalNativeModule('ExpoNetwork'),
  // Para comprobar con `adb logcat` qué chip dice el teléfono
  alCambiar: (r) => console.log(`[red] ${r.tipo || 'sin saber'} ${r.operador || 'sin operador'}`),
});

// La salud del teléfono para Despacho (PENDIENTES 0.4, 03/11): batería, si
// está cargando, y si Android le aplica ahorro de batería a la app —la causa
// número uno de «no aparece en el mapa»—. Viaja pegada a las posiciones.
//
// Sin esperar a nadie: se manda lo último que se leyó y, si tiene más de un
// minuto, se pide de nuevo para el envío siguiente. Un `await` acá colgaba el
// envío entero si el módulo nativo tardaba, y con la pantalla apagada no hay
// timer que lo corte (la lección de `pedido.js`).
let telefono = { origen: 'app' };
let telefonoLeidoEn = 0;
let leyendoTelefono = false;
function saludDelTelefono() {
  if (!leyendoTelefono && Date.now() - telefonoLeidoEn > 60_000) {
    leyendoTelefono = true;
    Promise.all([
      Battery.getBatteryLevelAsync().catch(() => null),
      Battery.getBatteryStateAsync().catch(() => null),
      Battery.isBatteryOptimizationEnabledAsync().catch(() => null),
    ]).then(([nivel, estado, optimizada]) => {
      telefono = {
        origen: 'app',
        bateria: typeof nivel === 'number' && nivel >= 0 ? nivel : null,
        // CHARGING = 2, FULL = 3 (enchufado y lleno también es enchufado)
        cargando: estado == null ? null : (estado === Battery.BatteryState.CHARGING || estado === Battery.BatteryState.FULL),
        optimizada: typeof optimizada === 'boolean' ? optimizada : null,
      };
      if (typeof optimizada === 'boolean') diagnostico.bateriaOptimizada = optimizada;
      telefonoLeidoEn = Date.now();
    }).finally(() => { leyendoTelefono = false; });
  }
  const red = redDelTelefono();
  // Despacho tiene que poder decirle que abra la app (31/12, app/bitacora.js)
  const aMedias = !!bitacora && bita.aMedias(bitacora);
  return { ...telefono, ...(red ? { red } : {}), ...(aMedias ? { aMedias } : {}) };
}

// Dónde quedan guardados el token y el servidor. Tienen que estar en disco y
// no en memoria: cuando Android revive la tarea, el proceso arranca de cero.
export const LLAVE_SESION = 'sesion';
export const LLAVE_SERVIDOR = 'servidor';
// La presencia declarada ('ruta' | 'ausente') viaja pegada a cada POST de
// posiciones: con la pantalla apagada no hay WebSocket, y así el estado
// sobrevive hasta a un reinicio del servidor.
export const LLAVE_PRESENCIA = 'presencia';
// El teléfono de la central, aparte de la sesión y SIN borrarse con ella.
// No es un dato de la persona sino de su cooperativa, y es lo único que le
// queda al chofer para pedir ayuda cuando la sesión se cayó (un 401, una
// baja de clave, una restauración de la base): sin él la pantalla de
// ingreso no tenía ninguna salida de emergencia (auditoría del 11/11).
export const LLAVE_CENTRAL = 'central';
// Cuándo el vigía de la ausencia lo devolvió a ruta SOLO (ver abajo).
export const LLAVE_VOLVIO_SOLO = 'volvioSolo';
// Lo que hay que hacer con una vuelta a ruta automática, dado cuándo fue,
// si el servidor ya la ve sobre el trazado y la hora. Pura, para la suite.
export function decidirVueltaSola(volvioEn, enRuta, ahora) {
  if (!volvioEn) return null;
  if (enRuta) return 'confirmada';
  return ahora - volvioEn > VOLVIO_SOLO_MAX_MS ? 'fuera' : null;
}
// Vuelto a ruta solo, si en este rato nunca pisó el trazado, no volvió a
// trabajar: terminó el día marcando AUSENTE y se fue manejando a su casa. El
// vigía lo devolvía a «ruta» y, como en ruta no hay tope, el teléfono
// mandaba la ubicación de la casa toda la noche con el turno abierto
// (auditoría 11/11, medido). Pasado esto, sale de ruta solo.
const VOLVIO_SOLO_MAX_MS = 20 * 60_000;

export const CADENCIA_PANTALLA_ENCENDIDA = 3000;
export const CADENCIA_PANTALLA_APAGADA = 10000;

// Aviso a la pantalla, SOLO para dibujar. Puede no haber nadie escuchando y
// no pasa nada: lo que importa —mandar la posición— no depende de esto.
let alRecibir = null;
export function cuandoLlegueUnaPosicion(fn) { alRecibir = fn; }

// Cuántas se mandaron y cuándo, para poder mirarlo en pantalla. Sin esto,
// "no aparece en el mapa" no distingue entre el GPS que no dispara, el envío
// que falla y el servidor que rechaza.
//
// Los fallos se cuentan POR MOTIVO y no solo el último: la primera versión
// guardaba `ultimoError` y lo limpiaba al primer envío bueno, así que con
// fallos intermitentes —que es el caso interesante— la causa se perdía justo
// cuando había que verla.
// El vigía de la ausencia (app/ausencia.js): vive ACÁ y no en React,
// porque los dos olvidos que resuelve pasan con la pantalla apagada.
// La pantalla se entera por `diagnostico.presenciaAuto` (la vigilancia de
// App.js lo lee cada 2 s) y ajusta lo suyo.
let vigia = null;

// Hasta qué mensaje se vio de lo que escribe Despacho (el id del servidor).
// Viaja en cada POST /gps y vuelve con lo nuevo: con la pantalla apagada es
// la única manera de enterarse (pruebas en teléfono, 3/12). En 0 —recién
// arrancado— el servidor sólo dice dónde está el último, sin avisar nada.
let vistoHasta = 0;

// Los avisos (`sonidos.js`): suenan, vibran o callan según lo que el chofer
// eligió en Perfil. El del rojo suena al ENTRAR en rojo: se guarda
// el último ('apura', 'afloja' o null) y suena cuando cambia a uno de los
// dos, todas las veces que pase. El de la señal, una vez por corte: cuando
// lleva SIN_SENAL_SONIDO_MS sin que salga un envío, y de nuevo recién
// después de que uno salga. Treinta segundos y no diez: con la pantalla
// apagada un solo envío perdido ya son diez, y eso no es un corte.
let ultimaAlerta = null;
let sinSenalSonado = false;
const SIN_SENAL_SONIDO_MS = 30_000;

export const diagnostico = {
  enviadas: 0, fallidas: 0, ultimoEnvio: null, ultimoError: null,
  enEspera: 0, motivos: {},
  // Las que el servidor recibió y NO usó (ya vistas, hora imposible): antes
  // se contaban como enviadas y el diagnóstico decía «todo bien» con la
  // combi invisible (REVISION-2026-09-10.md, C13).
  rechazadas: 0,
  motivoNoUsadas: null,
  // El servidor dijo que el reloj del teléfono está adelantado N segundos y
  // descartó todo: la pantalla lo muestra, porque el chofer no tiene otra
  // forma de enterarse (C5).
  relojAdelantadoSec: null,
  // Desde cuándo hay un envío en vuelo, o null. Es lo que distingue "no
  // hay nada que mandar" de "hay uno colgado y todo se apila detrás".
  enVueloDesde: null,
  // Si Android tiene a la app bajo "optimización de batería" (true), o sea
  // con Doze cortándole la red con la pantalla apagada. La pantalla lo
  // pregunta al sistema y lo deja acá para mostrarlo con el resto.
  bateriaOptimizada: null,
  // El servidor dijo que no, sostenido, y el servicio se apagó solo: por
  // qué (403 del cobrador, 409 del relevo), o que la sesión ya no vale
  // (401). La pantalla los lee cada 2 s y actúa (ver App.js).
  detenidoPor: null,
  sesionRechazada: false,
  // Si el servicio de ubicación está CORRIENDO de verdad. Sin esto, "0
  // enviadas y 0 fallidas" es indistinguible de "todavía no llegó ninguna
  // posición", y esa ambigüedad ya costó una sesión entera de diagnóstico.
  servicio: 'sin arrancar',
  // Lo que Android le ENTREGA a la tarea, antes de cualquier filtro: cuántas
  // posiciones y cuándo llegó la última. Si «servicio» dice corriendo y esto
  // no se mueve, el servicio está anotado pero no da posiciones (pruebas en
  // teléfono, H8 y H9: «corriendo» con nada enviado hace 412 s).
  lecturas: 0,
  ultimaLectura: null,
  // Las que la tarea descartó por repetidas (ver `filtrarEntregadas`)
  repetidas: 0,
  // Cuántas veces se rearrancó el servicio a la fuerza, y el último error
  // de parar o arrancar (antes se tragaban sin dejar rastro).
  rearranques: 0,
  errorServicio: null,
  // El GPS corre SIN la notificación fija (ver `empezarLecturas`): da
  // posiciones con la app en pantalla, pero Android lo corta al apagarla.
  sinPrimerPlano: false,
  // Cada cuántos ms lee el GPS, desde el último cambio que Android aceptó
  // (3000 con la pantalla prendida, 10000 apagada), o null si no cambió nunca
  cadencia: null,
  // La grabación de recorrido en curso ({puntos, largoM}) o null
  grabacion: null,
  // Los renglones de la bitácora: lo único de acá que sobrevive a que Android
  // cierre la app (app/bitacora.js)
  bitacora: [],
};

// ── La bitácora, en el disco ────────────────────────────────────
// Sin pantalla, cada lectura puede ser un JavaScript nuevo: todo lo de arriba
// nace en cero y lo único que queda de la anterior es este archivo. Mejor
// esfuerzo: si el disco o las notificaciones fallan, la posición sale igual.
const ARCHIVO_BITACORA = () => FileSystem.documentDirectory + 'gps-bitacora.json';
let bitacora = null;
let bitacoraGuardadaEn = 0;
let primeraLectura = true;
let filaDisco = Promise.resolve();
async function cargarBitacora() {
  if (bitacora) return;
  const texto = await FileSystem.readAsStringAsync(ARCHIVO_BITACORA()).catch(() => '');
  if (!bitacora) fijarBitacora(bita.leer(texto));
}
function fijarBitacora(b) { bitacora = b; diagnostico.bitacora = bita.renglones(b); }
// De a una: dos escrituras cruzadas dejaban la vieja encima de la nueva
function guardarBitacora() {
  bitacoraGuardadaEn = Date.now();
  filaDisco = filaDisco.then(() => FileSystem.writeAsStringAsync(ARCHIVO_BITACORA(), JSON.stringify(bitacora))).catch(() => {});
  return filaDisco;
}
const alFrente = () => AppState.currentState === 'active';

// Antes de mandar: sólo la cuenta, para que este mismo envío ya lo diga
async function anotarLectura() {
  await cargarBitacora();
  const r = bita.lectura(bitacora, { ahora: Date.now(), alFrente: alFrente(), nueva: primeraLectura });
  primeraLectura = false;
  fijarBitacora(r.b);
  return r;
}
// Y al costado del envío, sin que nadie lo espere: mirar la bandeja, avisar y
// guardar
async function seguirBitacora({ importa, curado }) {
  if (!importa && Date.now() - bitacoraGuardadaEn < bita.GUARDAR_CADA_MS) return;
  guardarBitacora();          // primero el dato: lo demás puede no llegar
  const fija = await hayNotificacionFija().catch(() => null);
  fijarBitacora(bita.anotarFija(bitacora, fija));
  if (curado) quitarGpsAMedias().catch(() => {});
  else if (bita.tocaAvisar(bitacora, { ahora: Date.now(), alFrente: alFrente() }) && await notificarGpsAMedias()) {
    fijarBitacora(bita.avisada(bitacora, Date.now()));
  }
  await guardarBitacora();
}
// La persona abrió la app (App.js)
export async function anotarApertura() {
  await cargarBitacora();
  fijarBitacora(bita.abrir(bitacora, Date.now()));
  await guardarBitacora();
}
// El GPS se paró a propósito: lo que venga no es un corte
async function pararBitacora() {
  await cargarBitacora();
  fijarBitacora(bita.parar(bitacora));
  quitarGpsAMedias().catch(() => {});
  await guardarBitacora();
}

// Lo que no se pudo mandar. Vive en el módulo del SERVICIO y no en la
// pantalla: la pantalla se desmonta cuando Android manda la app atrás, que es
// exactamente cuando fallan los envíos. Acá sobrevive mientras el proceso
// siga vivo — y sigue vivo, porque el foreground service lo mantiene.
//
// Esto sale de una medición: con la app atrás, el `fetch` falla (Doze le
// corta la red a las apps de fondo) y se perdían ~26 posiciones por cada
// fallo. El GPS las tenía, el servidor las habría aceptado, y se tiraban en
// el medio. Ahora esperan y se van con el próximo envío que sí salga, con su
// hora original — el servidor acepta el atraso desde que existe `POST /gps`.
//
// El tope es UNA tanda, a propósito. Con la cola más grande que un envío, la
// tanda que salía era la de las 150 más viejas, y las nuevas —las únicas que
// dicen dónde está la combi AHORA— quedaban esperando el envío siguiente,
// que en una red que va en ventanas puede ser dentro de varios minutos. Se
// vio en producción: el servidor oía al teléfono cada pocos segundos y aun
// así lo tenía en «sin señal», porque todo lo que le llegaba era viejo.
// Lo que no entra en un envío es historia que ya no le sirve a nadie en
// vivo: se tiran las MÁS VIEJAS y la tanda lleva siempre la última posición.
const TOPE_PENDIENTES = 150;
// Si la tarea dispara tantas veces seguidas sin encontrar sesión en el disco,
// es que NO HAY sesión — el chofer salió— y un servicio de ubicación corriendo
// para nadie es exactamente lo que no puede existir: quema batería, llena la
// cola de posiciones que jamás van a salir e infla los contadores. Pasó de
// verdad: quedó un servicio huérfano reportando "sin sesión guardada" ×38.
// Con la cadencia de pantalla apagada (10 s) esto corta en ~2 minutos.
const SIN_SESION_TOPE = 12;
let sinSesionSeguidas = 0;

// Y el servidor diciendo que NO, sostenido. Un 401 seguido es que la sesión
// ya no vale (Despacho reseteó la clave, vencieron los 30 días): la pantalla
// vuelve al ingreso, pero este servicio seguía con el GPS alto y un 401 cada
// 3 s todo el día, y al reabrir la app la sesión guardada reconectaba y
// volvía a fallar. Un 403/409 seguido es que esta persona no reporta (el
// cobrador; el chofer relevado): mismo giro para nadie. A los tres seguidos
// se apaga solo, y la pantalla se entera por `diagnostico` (REVISION, A2/A4).
const RECHAZOS_TOPE = 3;
let noAutorizadosSeguidos = 0;   // 401
let sinRolSeguidos = 0;          // 403 / 409

// Cambia en cada `limpiarSesion()`: lo que estaba en vuelo cuando se salió
// no puede volver a la cola de la sesión siguiente.
let generacion = 0;
// El servidor rechaza con 413 cualquier envío de más de 200 posiciones. Sin
// cortar en tandas, una cola de más de 200 daba 413 —y como un 4xx no se
// reintenta, se perdía entera— y además la cola no podía vaciarse NUNCA más:
// cada intento mandaba de nuevo demasiadas. Se deja margen sobre el tope.
// Es el mismo número que TOPE_PENDIENTES, y tiene que seguir siéndolo: así
// la cola entera cabe en un envío y ninguna tanda sale sin la posición nueva.
const MAX_POR_ENVIO = 150;
let pendientes = [];

// Cada posición cuenta como fallida UNA sola vez, aunque se reintente veinte.
//
// Antes `fallidas` sumaba el tamaño del lote en cada intento, y como los
// lotes re-encolados se reintentan enteros, las mismas ~150 posiciones
// contadas veinte veces daban "fallidas 3901" al lado de "enviadas 568": un
// número de catástrofe para lo que era una cola esperando red. Un diagnóstico
// que asusta de más es casi tan malo como uno que calla.
//
// El WeakSet funciona porque la cola conserva LOS MISMOS objetos al
// re-encolar, y se limpia solo cuando las posiciones se van.
const yaContadas = new WeakSet();

function anotarFallo(motivo, posiciones) {
  let nuevas = 0;
  for (const p of posiciones) {
    if (!yaContadas.has(p)) { yaContadas.add(p); nuevas++; }
  }
  diagnostico.fallidas += nuevas;
  diagnostico.ultimoError = motivo;
  // Los motivos sí cuentan cada intento: "sin red ×24" dice cuántas veces se
  // chocó contra el problema, que es lo que sirve para dimensionarlo.
  diagnostico.motivos[motivo] = (diagnostico.motivos[motivo] || 0) + 1;
}

// LA TAREA MANDA SOLA, y esto es lo único que hace que la app sirva.
//
// La versión anterior le pasaba la posición a un callback de React y ESE
// hacía el POST. Se probó en un teléfono real y no funcionaba: cuando Android
// manda la app atrás suspende el contexto JavaScript, la pantalla se
// desmonta, y el callback deja de existir. La tarea seguía disparando —el
// servicio nativo sigue vivo, la notificación sigue en la barra— pero
// `alRecibir?.()` no encontraba a nadie y se tragaba la posición en silencio.
//
// Por eso el envío vive acá, en el mismo módulo donde está `defineTask`: es
// código que Android vuelve a cargar cuando revive la tarea, aunque no haya
// ni una pantalla montada. Y el token se lee del disco, no de una variable,
// porque la memoria del proceso anterior ya no está.
// Hasta qué hora ya se entregó. expo-task-manager repite posiciones (funde
// cada tanda nueva en el job que todavía no terminó, y lo relanza con todo):
// medido, los envíos crecían 2, 3, 4… 12 con una sola posición nueva. Se
// filtra acá, en la puerta; ver `filtrarEntregadas` en app/envio.js.
let ultimaEntregada = -Infinity;

TaskManager.defineTask(TAREA_GPS, async ({ data, error }) => {
  if (error) { diagnostico.errorServicio = `la tarea: ${error.message || error}`; return; }
  if (!data?.locations?.length) return;
  diagnostico.lecturas += data.locations.length;
  diagnostico.ultimaLectura = Date.now();
  // Rastro para `adb logcat` (sale con la etiqueta ReactNativeJS): es lo que
  // dice si las posiciones llegan al JavaScript, cuando Perfil no alcanza
  console.log(`[gps] tarea: ${data.locations.length} posiciones (total ${diagnostico.lecturas})`);
  const crudas = data.locations.map(l => ({
    lat: l.coords.latitude,
    lng: l.coords.longitude,
    // El GPS da m/s y el resto del sistema habla km/h. Si el aparato no la
    // da, viaja null: «no se sabe» no es «está detenida», y la caja negra
    // tiene que poder decir la diferencia (22/12).
    speed: Number.isFinite(l.coords.speed) && l.coords.speed >= 0 ? Math.round(l.coords.speed * 3.6) : null,
    timestamp: l.timestamp,
    // Android marca la posición que viene de una app de «ubicación
    // simulada» (fake GPS). Viaja sólo cuando es true: el servidor lo anota
    // y Despacho lo ve. Ver TRUCOS-2026-09-10.md.
    ...(l.mocked === true ? { simulado: true } : {}),
    // Con cuántos metros de error la dio el aparato. El servidor no juzga
    // desvío ni parada con una posición de 300 m (ahorro de batería, «sólo
    // red») y lo cuenta por unidad. Ver TRUCOS-2026-09-10.md, T11.
    ...(Number.isFinite(l.coords.accuracy) && l.coords.accuracy >= 0 ? { precision: Math.round(l.coords.accuracy) } : {}),
  }));
  const filtradas = filtrarEntregadas(crudas, ultimaEntregada);
  ultimaEntregada = filtradas.ultimaEntregada;
  const posiciones = filtradas.nuevas;
  diagnostico.repetidas += crudas.length - posiciones.length;
  if (!posiciones.length) return;

  for (const p of posiciones) alRecibir?.(p);   // solo para la pantalla
  // El grabador de recorridos come de las MISMAS posiciones que se mandan:
  // mejor esfuerzo, jamás puede frenar el envío — la posición es el producto.
  try { await grabar(posiciones); } catch {}
  try { seguirBitacora(await anotarLectura()).catch(() => {}); } catch {}
  await subir(posiciones);
});

// ─── EL GRABADOR DE RECORRIDOS (PENDIENTES 3.4) ──────────────
// La lógica (un punto cada 30 m) vive en `app/grabador.js`, puro y con
// suite. Acá va lo que necesita el teléfono: que la grabación sobreviva a
// que Android mate el proceso. El flag vive en disco (la tarea revive sin
// memoria) y los puntos se escriben a un archivo con cada punto nuevo —
// a 30 m por punto es una escritura cada pocos segundos, no cada 3 s.
export const LLAVE_GRABANDO = 'grabando';
const ARCHIVO_GRABACION = () => FileSystem.documentDirectory + 'grabacion.json';
let grabador = null;
const MAX_PUNTOS_GRABACION = 8000;   // el tope de POST /grabacion
let grabadoEnDisco = 0;   // hasta qué punto está persistido (ver abajo)
// Si la grabación en curso la pidió Despacho (4.5), para que la pantalla lo
// diga. Solo memoria: si Android mata el proceso, la grabación sigue (flag y
// archivo están en disco) y únicamente se pierde este rótulo.
let grabacionPedida = false;

async function grabar(posiciones) {
  const flag = await SecureStore.getItemAsync(LLAVE_GRABANDO).catch(() => null);
  if (flag !== '1') { grabador = null; return; }
  if (!grabador) {
    // El proceso es nuevo (o recién se empezó): retomar lo que haya en disco
    let previos = [];
    try { previos = JSON.parse(await FileSystem.readAsStringAsync(ARCHIVO_GRABACION())) || []; }
    catch {}
    grabador = crearGrabador(previos);
    grabadoEnDisco = grabador.cantidad;   // lo retomado YA está en disco
  }
  let huboNuevos = false;
  for (const p of posiciones) {
    // El servidor no acepta más de 8000 puntos (240 km a 30 m): una grabación
    // que nadie paró no crece más allá de lo que se puede mandar (22/9).
    if (grabador.cantidad >= MAX_PUNTOS_GRABACION) break;
    if (grabador.posicion(p.lat, p.lng)) huboNuevos = true;
  }
  diagnostico.grabacion = { puntos: grabador.cantidad, largoM: grabador.largoM,
    ...(grabacionPedida ? { pedida: true } : {}) };
  // Se persiste cada 10 puntos y no en cada uno: el archivo se reescribe
  // ENTERO en cada guardado, y punto a punto la escritura acumulada crece
  // al cuadrado del recorrido — flash quemado en el teléfono que además
  // corre el GPS todo el día. Lo que se arriesga si Android mata el proceso
  // son ~10 puntos: 300 metros de una vuelta de kilómetros. (Al TERMINAR no
  // hace falta escribir: los puntos completos salen de la memoria viva.)
  if (huboNuevos && grabador.cantidad - grabadoEnDisco >= 10) {
    await FileSystem.writeAsStringAsync(ARCHIVO_GRABACION(), JSON.stringify(grabador.puntos));
    grabadoEnDisco = grabador.cantidad;
  }
}

// Lo que usa la pantalla del perfil. Todo pasa por el disco porque la
// pantalla y la tarea pueden estar en procesos distintos.
export async function empezarGrabacion() {
  hidratada = true;   // lo que hubiera en disco se pisa a propósito
  grabador = crearGrabador();
  grabadoEnDisco = 0;
  grabacionPedida = false;
  try { await FileSystem.deleteAsync(ARCHIVO_GRABACION(), { idempotent: true }); } catch {}
  await SecureStore.setItemAsync(LLAVE_GRABANDO, '1');
  diagnostico.grabacion = { puntos: 0, largoM: 0 };
}

// Despacho pidió una grabación (4.5): el flag `grabar` llegó en la respuesta
// del POST /gps. Arranca sola y se le avisa al chofer por notificación — no
// tiene que hacer nada, y mientras maneja no se lo interrumpe (el mismo
// criterio que el desvío). Terminar y enviar sigue siendo suyo, en Perfil.
//
// Dos casos en los que NO se arranca, y el pedido queda esperando en el
// servidor: ya hay una grabación corriendo (el próximo POST manda
// `grabando: true` y el pedido se da por levantado con la que está), y hay
// una grabación PARADA sin enviar — empezar borra su archivo, y una vuelta
// manejada no se pisa por un pedido; cuando el chofer la envíe o descarte,
// el próximo POST arranca la pedida.
//
// El flag se lee ACÁ, no se recibe: el que leyó `subirAhora` puede tener
// hasta 15 s (el corte del fetch), y en ese hueco el chofer pudo apretar
// GRABAR RECORRIDO en Perfil — con el valor viejo, su grabación recién
// empezada se pisaba y encima quedaba rotulada como pedida por Despacho.
async function atenderPedidoGrabacion() {
  const flagGrabando = await SecureStore.getItemAsync(LLAVE_GRABANDO).catch(() => null);
  if (flagGrabando === '1') return;
  const info = await FileSystem.getInfoAsync(ARCHIVO_GRABACION()).catch(() => null);
  if (info?.exists) return;
  await empezarGrabacion();
  grabacionPedida = true;
  diagnostico.grabacion = { puntos: 0, largoM: 0, pedida: true };
  notificarGrabacionPedida().catch(() => {});
}

// Para de grabar y devuelve los puntos — pero NO borra el archivo: una
// vuelta grabada es una hora de manejo, y perderla por un corte de señal
// en el momento de mandarla sería carísimo. El archivo se va recién con
// `descartarGrabacion()`, cuando el envío salió bien (o el chofer descarta).
export async function pararGrabacion() {
  let puntos = grabador ? grabador.puntos : [];
  // Los puntos van a disco ANTES de soltar el grabador. Sin esto, una
  // grabación corta (menos de 10 puntos: el guardado periódico nunca
  // escribió) que falla al enviarse quedaba sólo en la memoria del
  // grabador que se acaba de soltar — el reintento leía un archivo que no
  // existía, encontraba cero puntos y la descartaba, mientras la pantalla
  // decía "quedó guardada". Ahora "quedó guardada" es literal.
  if (puntos.length) {
    try { await FileSystem.writeAsStringAsync(ARCHIVO_GRABACION(), JSON.stringify(puntos)); } catch {}
  }
  grabador = null;
  try { await SecureStore.deleteItemAsync(LLAVE_GRABANDO); } catch {}
  if (!puntos.length) {
    try { puntos = JSON.parse(await FileSystem.readAsStringAsync(ARCHIVO_GRABACION())) || []; }
    catch {}
  }
  if (diagnostico.grabacion) diagnostico.grabacion = { ...diagnostico.grabacion, parada: true };
  return puntos;
}

// Una grabación PARADA y sin enviar que sobrevivió a un reinicio del
// proceso (repaso del 21/9). El archivo está en disco y el flag no, así que
// `grabar()` no la retoma (bien: está parada) — pero `diagnostico.grabacion`
// vive en memoria y nadie lo volvía a llenar. Perfil mostraba «GRABAR
// RECORRIDO» como si no hubiera nada, y apretarlo borraba la vuelta grabada;
// mientras tanto cada `POST /gps` decía `grabando: true` y un pedido de
// Despacho se daba por arrancado sin que nada arrancara. Se lee el archivo
// una vez y la pantalla vuelve a ofrecer ENVIAR o Descartar.
let hidratada = false;
export async function hidratarGrabacionGuardada() {
  if (hidratada || diagnostico.grabacion) return;
  hidratada = true;
  const flag = await SecureStore.getItemAsync(LLAVE_GRABANDO).catch(() => null);
  if (flag === '1') return;   // en curso: la retoma `grabar()`
  let previos = null;
  try { previos = JSON.parse(await FileSystem.readAsStringAsync(ARCHIVO_GRABACION())); } catch {}
  if (!Array.isArray(previos) || !previos.length) return;
  // Mientras se leía el disco el chofer pudo apretar GRABAR: la grabación
  // nueva manda, y la vieja ya se borró (segundo repaso, 22/9).
  if (diagnostico.grabacion) return;
  const g = crearGrabador(previos);
  diagnostico.grabacion = { puntos: g.cantidad, largoM: g.largoM, parada: true };
}

export async function descartarGrabacion() {
  hidratada = false;
  grabador = null;
  grabacionPedida = false;
  diagnostico.grabacion = null;
  try { await SecureStore.deleteItemAsync(LLAVE_GRABANDO); } catch {}
  try { await FileSystem.deleteAsync(ARCHIVO_GRABACION(), { idempotent: true }); } catch {}
}

// Cuántas están esperando, para verlo en pantalla
export function enEspera() { return pendientes.length; }

// La cola se vacía al salir DE RUTA, no sólo al cerrar sesión: lo que quedó
// esperando red antes del «fuera» es de antes del «fuera», y mandarlo con el
// turno siguiente volvía a dibujar la combi donde estuvo ayer (el servidor
// lo descarta igual, pero no hay por qué gastarle los datos).
export function vaciarCola() {
  generacion++;
  pendientes = [];
  diagnostico.enEspera = 0;
}

// Salir es salir: nada de esta sesión sobrevive para la siguiente. Sin esto,
// el relevo con el mismo teléfono mandaba las 150 posiciones de A con el
// token de B —la combi de B se teletransportaba y se le contaba media vuelta
// ajena—, y el flag de grabación y el diagnóstico quedaban de la sesión
// anterior (REVISION-2026-09-08.md, A3). Se llama desde «Salir» y desde
// `authError`.
export function limpiarSesion() {
  vaciarCola();
  vistoHasta = 0;
  ultimaAlerta = null;
  sinSenalSonado = false;
  vigia = null;
  sinSesionSeguidas = 0;
  noAutorizadosSeguidos = 0;
  sinRolSeguidos = 0;
  diagnostico.enEspera = 0;
  diagnostico.enVueloDesde = null;
  diagnostico.ultimoError = null;
  diagnostico.presenciaAuto = null;
  diagnostico.detenidoPor = null;
  diagnostico.sesionRechazada = false;
  diagnostico.rechazadas = 0;
  diagnostico.motivoNoUsadas = null;
  diagnostico.relojAdelantadoSec = null;
  descartarGrabacion().catch(() => {});
}

// EL PEDIDO NO ES `fetch`, y el timeout es NATIVO. Es la lección más cara de
// la pantalla apagada, y llevó tres intentos:
//
//   1. `fetch` en React Native no tiene timeout. Un socket que la red dejó a
//      medias esperaba PARA SIEMPRE, y como sólo hay un envío en vuelo, todo
//      lo demás se apilaba detrás. Medido: "enviadas 300 · fallidas 0 · 523
//      esperando · último hace 2123 s".
//   2. Se le puso un `setTimeout` de 15 s que abortaba. No disparaba: con la
//      actividad pausada React Native no corre los timers de JavaScript.
//      Entonces el corte pasó a hacerlo la propia tarea del GPS (el vigía de
//      `app/envio.js`), que sí dispara con la pantalla apagada.
//   3. Y aun así la app no se enteraba de NINGUNA respuesta: whatwg-fetch
//      resuelve y rechaza con `setTimeout(fn, 0)`, y en bridgeless ese
//      timer de 0 ms también espera un frame que no llega. Medido 1 h 47 min
//      seguidos: cada POST llegaba al servidor en un segundo, el servidor
//      contestaba, y la app reencolaba todo y lo mandaba de nuevo a los 20 s
//      («150 posiciones, 150 ya vistas»). Al prender la pantalla, todas las
//      promesas se resolvieron juntas.
//
// Por eso el pedido va por XMLHttpRequest (`app/pedido.js`): sus eventos
// salen directo del evento nativo, sin timers, y `xhr.timeout` es el
// `callTimeout` de OkHttp — un pedido que no vuelve se corta solo, aunque
// ningún timer de JavaScript corra. El vigía del envío queda como segundo
// corte, desde el disparo del GPS: `abort()` también llega en el acto.
//
// REGLA: nada de lo que tenga que pasar con la pantalla apagada puede
// depender de un timer de JavaScript. Ni de 15 s, ni de 0 ms.
const FETCH_CORTE_MS = 15_000;
const { pedir } = crearPedidor({ XHR: XMLHttpRequest });
function pedirConCorte(url, { method, headers, body }, control) {
  return pedir(url, { method, headers, body, timeoutMs: FETCH_CORTE_MS, control });
}

// Un solo envío en vuelo. La tarea dispara de nuevo mientras el anterior
// espera la red —con la pantalla apagada Android entrega las posiciones en
// lotes cuando le conviene, y justo ahí la red está peor—, y dos `subir` a
// la vez leen y escriben `pendientes` sin ningún orden: posiciones contadas
// dos veces o perdidas, y colas por encima de su propio tope (los 523 sobre
// un tope de 500 del mismo teléfono). El que llega mientras otro está
// enviando deja lo suyo en la cola y se va; el próximo envío se lo lleva.
//
// Salvo que el anterior esté COLGADO: entonces se lo corta y se manda igual.
// Sin esto, un solo fetch que no vuelve tapaba el resto del turno.
const vigiaEnvio = crearVigiaDeEnvio({ corteMs: FETCH_CORTE_MS });

async function subir(nuevas) {
  const r = vigiaEnvio.revisar();
  if (r.accion === 'esperar') { guardar(nuevas); return; }
  if (r.accion === 'cortado') {
    // Las posiciones del envío colgado vuelven a la cola YA, para salir en
    // esta misma tanda. El `catch` del envío cortado no las vuelve a tocar.
    // Si siguen siendo de esta sesión: un vuelo colgado de la anterior no
    // se mete en la cola del siguiente (barrido del 22/9).
    if (r.vuelo.gen === undefined || r.vuelo.gen === generacion) guardar(r.vuelo.posiciones);
    anotarFallo('envío colgado (cortado por la tarea)', r.vuelo.posiciones);
  }
  await subirAhora(nuevas);
}

async function subirAhora(nuevas) {
  // Lo atrasado va primero y ordenado: el servidor mide las vueltas con la
  // hora de cada posición, así que el orden importa. Se manda como mucho una
  // tanda; lo que sobra espera al próximo envío y así la cola se drena de a
  // poco en vez de rebotar contra el límite.
  //
  // Lo que NO entra en un envío es lo más VIEJO, y se tira: la regla es que
  // cada tanda lleve la posición de ahora (ver app/README.md, «La cola de
  // posiciones es UNA tanda»). Se cortaba al revés —las 150 más viejas
  // salían y las nuevas esperaban—, así que tras un corte el primer envío
  // bueno llegaba con la combi atrasada (barrido del 22/9).
  const todas = [...pendientes, ...nuevas].sort((a, b) => a.timestamp - b.timestamp);
  const posiciones = todas.slice(-MAX_POR_ENVIO);
  pendientes = [];
  diagnostico.enEspera = pendientes.length;
  if (!posiciones.length) return;
  // El vuelo se anota ANTES de tocar la red, y con el mismo `control` para
  // todo lo que se espere adentro: es lo que el próximo disparo del GPS va
  // a cortar si esto no vuelve.
  const control = new AbortController();
  const vuelo = vigiaEnvio.empezar(posiciones, control);
  vuelo.gen = generacion;   // de qué sesión es, por si se corta (ver `subir`)
  diagnostico.enVueloDesde = vuelo.desde;
  // Lo que falle de este envío vuelve a la cola SÓLO si sigue siendo la
  // misma sesión: si en el medio se salió, esas posiciones son de nadie.
  const gen = generacion;
  const guardarSiSigue = (p) => { if (gen === generacion) guardar(p); };
  // ¿Sigue siendo la sesión de esta corrida? Fuera del try: el catch también
  // la usa (octava revisión con ChatGPT, 17/11).
  const mia = () => gen === generacion;
  try {
    const [crudo, servidor, presencia, flagGrabando, archivoGrabacion] = await Promise.all([
      SecureStore.getItemAsync(LLAVE_SESION),
      SecureStore.getItemAsync(LLAVE_SERVIDOR),
      SecureStore.getItemAsync(LLAVE_PRESENCIA).catch(() => null),
      SecureStore.getItemAsync(LLAVE_GRABANDO).catch(() => null),
      // Una grabación PARADA y todavía sin enviar: el archivo sigue ahí.
      // Ver abajo por qué importa.
      FileSystem.getInfoAsync(ARCHIVO_GRABACION()).catch(() => null),
    ]);
    // De acá en adelante, después de CADA espera: si la sesión ya no es la
    // de esta corrida, ningún efecto (ni diagnóstico, ni bandeja, ni disco,
    // ni la cola). Antes sólo se protegía la parada del GPS, y una corrida
    // vieja le limpiaba las notificaciones, le vaciaba la cola o le borraba
    // la sesión guardada a la que había entrado después (séptima revisión
    // con ChatGPT, 17/11).
    if (!mia()) return;
    // Si hay archivo y no hay flag, es una grabación parada que la pantalla
    // tiene que poder ver (ver `hidratarGrabacionGuardada`).
    if (archivoGrabacion?.exists && flagGrabando !== '1') hidratarGrabacionGuardada().catch(() => {});
    if (!crudo || !servidor || !JSON.parse(crudo)?.token) {
      guardarSiSigue(posiciones);
      anotarFallo(!crudo || !servidor ? 'sin sesión guardada' : 'sesión sin token', posiciones);
      // Sin sesión SOSTENIDO no es un tropiezo: es que nadie está adentro.
      // El servicio se apaga solo en vez de girar para nadie.
      sinSesionSeguidas++;
      if (sinSesionSeguidas >= SIN_SESION_TOPE) {
        sinSesionSeguidas = 0;
        diagnostico.servicio = 'detenido: sin sesión';
        await pararDesdeLaTarea('detenido: sin sesión', gen);
      }
      return;
    }
    sinSesionSeguidas = 0;
    const { token } = JSON.parse(crudo);

    // ── El vigía de la ausencia ─────────────────────────────────
    // Estando AUSENTE: si el GPS lo ve lejos del lugar donde se quedó,
    // arrancó de nuevo → vuelve a ruta solo. Si la ausencia pasa el tope,
    // ya no es un almuerzo → fuera, y este servicio se apaga.
    let presenciaEfectiva = presencia;
    if (presencia === 'ausente') SecureStore.deleteItemAsync(LLAVE_VOLVIO_SOLO).catch(() => {});
    if (presencia === 'ausente' && posiciones.length) {
      if (!vigia) vigia = crearVigia();
      const ultima = posiciones[posiciones.length - 1];
      const accion = vigia.posicion(ultima.lat, ultima.lng, ultima.timestamp || Date.now());
      if (accion === 'volver') {
        vigia = null;
        presenciaEfectiva = 'ruta';
        await SecureStore.setItemAsync(LLAVE_PRESENCIA, 'ruta');
        if (!mia()) return;
        await SecureStore.setItemAsync(LLAVE_VOLVIO_SOLO, String(Date.now())).catch(() => {});
        if (!mia()) return;
        diagnostico.presenciaAuto = 'ruta';
      } else if (accion === 'fuera') {
        vigia = null;
        await SecureStore.setItemAsync(LLAVE_PRESENCIA, 'fuera');
        if (!mia()) return;
        // El flag va ANTES de parar el servicio: así la vigilancia de la
        // pantalla nunca ve "servicio caído" sin saber por qué (y no lo
        // rearranca).
        diagnostico.presenciaAuto = 'fuera';
        // Si este POST queda colgado y la tarea lo corta, no hay nada que
        // devolver a la cola: las posiciones de la casa no se mandan.
        vuelo.posiciones = [];
        try {
          await pedirConCorte(servidor + '/presencia', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ estado: 'fuera' }),
          }, control);
        } catch {}
        if (!mia()) return;
        diagnostico.servicio = 'detenido: ausente mucho tiempo';
        await pararDesdeLaTarea('detenido: ausente mucho tiempo', gen);
        // Y la brecha vieja no queda colgada en la bandeja
        limpiarNotificacion().catch(() => {});
        // Las posiciones de la casa no se mandan: irse es irse.
        return;
      }
    } else if (presencia !== 'ausente') {
      vigia = null;
    }

    // El GPS leyó: se corre el aviso de «tu GPS dejó de mandar» (ver
    // notificacion.js). Con CADA lectura y no con cada envío que salió: lo
    // que vigila es que el servicio siga vivo, y en una zona sin señal el
    // GPS lee igual — avisar ahí sería una falsa alarma.
    if (presenciaEfectiva === 'ruta' || presenciaEfectiva === 'ausente') vigilarSilencio().catch(() => {});

    const r = await pedirConCorte(servidor + '/gps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...CABECERA_APP },
      body: JSON.stringify({
        posiciones,
        telefono: saludDelTelefono(),
        ...(presenciaEfectiva === 'ruta' || presenciaEfectiva === 'ausente'
          ? { presencia: presenciaEfectiva } : {}),
        // Si se está grabando, para que un pedido de Despacho (4.5) se dé
        // por levantado; si no, para que el servidor sepa que la grabación
        // que pidió ya terminó. Un booleano explícito en cada envío.
        //
        // «Grabando» incluye la grabación PARADA que todavía no se envió.
        // `pararGrabacion()` borra el flag ANTES del `POST /grabacion`, así
        // que con el envío fallado —mala señal, justo lo normal en la calle—
        // el siguiente `POST /gps` mandaba `grabando: false`, el servidor
        // daba el pedido por cumplido y borraba la fila: Despacho veía el
        // pedido cumplido y no llegaba nada nunca, mientras la app decía «la
        // grabación quedó guardada, prueba ENVIAR de nuevo» (revisión del
        // 10/9, C21). El pedido se levanta cuando la grabación LLEGA o
        // cuando el chofer la descarta, no cuando se aprieta parar.
        grabando: flagGrabando === '1' || archivoGrabacion?.exists === true,
        vistoHasta,
      }),
    }, control);
    if (r.ok) {
      noAutorizadosSeguidos = 0;
      sinRolSeguidos = 0;
      const cuerpo = r.json() || {};
      // La respuesta de un envío que salió ANTES de salir de la sesión no
      // se aplica a la que vino después: volvía a poner la brecha en la
      // bandeja tras el logout, arrancaba una grabación «pedida por
      // Despacho» para el siguiente, o lo apagaba (barrido del 22/9).
      if (gen !== generacion) return;
      // ¿Volvió a ruta solo y nunca pisó el trazado? (ver VOLVIO_SOLO_MAX_MS)
      if (presenciaEfectiva === 'ruta' && typeof cuerpo.enRuta === 'boolean') {
        const volvio = Number(await SecureStore.getItemAsync(LLAVE_VOLVIO_SOLO).catch(() => null)) || 0;
        if (!mia()) return;
        if (volvio && cuerpo.enRuta) {
          SecureStore.deleteItemAsync(LLAVE_VOLVIO_SOLO).catch(() => {});
        } else if (volvio && decidirVueltaSola(volvio, cuerpo.enRuta, Date.now()) === 'fuera') {
          SecureStore.deleteItemAsync(LLAVE_VOLVIO_SOLO).catch(() => {});
          await SecureStore.setItemAsync(LLAVE_PRESENCIA, 'fuera').catch(() => {});
          if (!mia()) return;
          diagnostico.presenciaAuto = 'fuera';
          try {
            await pedirConCorte(servidor + '/presencia', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
              body: JSON.stringify({ estado: 'fuera' }),
            }, control);
          } catch {}
          if (!mia()) return;
          diagnostico.servicio = 'detenido: volvió a ruta solo y nunca pisó el trazado';
          pendientes = [];
          diagnostico.enEspera = 0;
          limpiarNotificacion().catch(() => {});
          await pararDesdeLaTarea('detenido: volvió a ruta solo y nunca pisó el trazado', gen);
          return;
        }
      }
      // «Otro chofer tiene la unidad»: el servidor lo dice con 200 para que
      // este teléfono lo lea y se apague (REVISION-2026-09-10.md, C2). Antes
      // el relevado seguía mandando con la pantalla apagada y la combi
      // saltaba entre dos teléfonos. No se rearranca hasta que el rol vuelva
      // (`rolGps` por el socket, al abrir la app).
      if (cuerpo.gpsRole === false) {
        diagnostico.detenidoPor = cuerpo.motivo || 'otro chofer tomó la unidad';
        diagnostico.servicio = 'detenido: sin rol de GPS';
        pendientes = [];
        diagnostico.enEspera = 0;
        // La notificación no se borra: se REEMPLAZA por la que dice qué pasó.
        // Borrarla dejaba la última brecha vista como lo último que el chofer
        // sabe, sin nada que la desmienta (C22).
        notificarSinRol(cuerpo.motivo).catch(() => {});
        await pararDesdeLaTarea('detenido: sin rol de GPS', gen);
        return;
      }

      // Enviadas son las que el servidor ACEPTÓ; lo que ya tenía o descartó
      // se cuenta aparte (C13). Un servidor viejo no manda `aceptadas`.
      diagnostico.enviadas += Number.isFinite(cuerpo.aceptadas) ? cuerpo.aceptadas : posiciones.length;
      diagnostico.rechazadas += (cuerpo.yaVistas || 0) + (cuerpo.descartadas || 0);
      // Por qué no se usó nada: hoy el único motivo es «otro aparato tuyo
      // está reportando esta combi» (C20). Se limpia en cuanto entra algo.
      diagnostico.motivoNoUsadas = cuerpo.motivo || null;
      diagnostico.relojAdelantadoSec = null;
      diagnostico.ultimoEnvio = Date.now();
      sinSenalSonado = false;
      diagnostico.ultimoError = null;
      // La brecha vuelve en la misma respuesta: es lo que mantiene VIVA la
      // notificación con la pantalla apagada — el WebSocket ya murió y este
      // POST es el único canal. Mejor esfuerzo: si falla, el GPS ni se entera.
      //
      // Sólo si SIGUE en ruta: el que apretó AUSENTE o SALIR DE RUTA con un
      // envío en vuelo recibía la brecha de nuevo en la bandeja, y quedaba
      // ahí todo el almuerzo — lo que App.js dice que evita (22/9).
      if (cuerpo?.brecha) {
        const sigue = await SecureStore.getItemAsync(LLAVE_PRESENCIA).catch(() => null);
        // Mientras se leía el disco pudo entrar otra sesión: la brecha (y el
        // pedido de grabación de abajo) son de ESTA corrida
        if (!mia()) return;
        if (sigue === 'ruta') notificarBrecha(cuerpo.brecha).catch(() => {});
        // El rojo, con sonido o zumbido: al entrar, cada vez
        const alerta = sigue === 'ruta' ? alertaDesdeRespuesta(cuerpo.brecha) : null;
        if (alerta && alerta !== ultimaAlerta) avisar(alerta).catch(() => {});
        ultimaAlerta = alerta;
      }
      // Despacho pidió una grabación (4.5). Mejor esfuerzo, como todo lo que
      // cuelga de esta respuesta: si falla, el pedido sigue vivo en el
      // servidor y el próximo POST lo vuelve a traer.
      if (cuerpo?.grabar === true) atenderPedidoGrabacion().catch(() => {});
      // Lo que escribió Despacho: con la app delante ya está en el chat; con
      // la app atrás o la pantalla apagada, además, una notificación
      const despacho = cuerpo?.despacho;
      if (despacho && Number.isInteger(despacho.hasta) && despacho.hasta >= vistoHasta) {
        const nuevos = Array.isArray(despacho.nuevos) ? despacho.nuevos : [];
        if (vistoHasta > 0 && nuevos.length) {
          // Tono y vibración, sólo vibración o nada, según el modo. Vibra la
          // app y no el canal de la notificación: en el Poco y el Redmi el
          // canal no vibraba (sexta ronda, paso 4.9, 10/12). El servicio del
          // GPS corre en primer plano, así que Android no la descarta.
          avisar('despacho').catch(() => {});
          if (AppState.currentState !== 'active') notificarDespacho(nuevos).catch(() => {});
        }
        vistoHasta = despacho.hasta;
      }
    } else {
      // Lo mismo que con el 200: la respuesta de otra sesión no se aplica
      if (!mia()) return;
      // El cuerpo del error dice bastante más que el número: 403 del cobrador,
      // 409 del relevo y 400 del reloj mal puesto se ven igual desde afuera.
      const cuerpo = r.json() || {};
      // Un 4xx que no sea de red es culpa del contenido o del permiso: no se
      // reintenta, porque reintentarlo daría el mismo error para siempre y
      // taparía las posiciones nuevas detrás de un atraso que nunca se vacía.
      // 429 es «ahora no, más tarde» (el cupo por minuto del servidor): el
      // lote se guarda como en un 5xx, no se pierde (auditoría 11/11).
      if (r.status >= 500 || r.status === 429) guardarSiSigue(posiciones);
      anotarFallo(`HTTP ${r.status}${cuerpo.error ? ' ' + cuerpo.error : ''}`, posiciones);
      // El reloj adelantado: el servidor descarta todo y dice cuánto. Se
      // guarda para que la pantalla lo diga; el lote no se reintenta (daría
      // lo mismo) pero la próxima posición sale igual, por si lo arreglan.
      if (r.status === 400 && cuerpo.reloj === 'adelantado') diagnostico.relojAdelantadoSec = cuerpo.adelantoSec || 0;
      // Y el «no» sostenido apaga el servicio (ver RECHAZOS_TOPE)
      if (r.status === 401) {
        if (++noAutorizadosSeguidos >= RECHAZOS_TOPE) {
          noAutorizadosSeguidos = 0;
          // La sesión guardada ya no vale: se borra, para que al reabrir la
          // app no reconecte con ella y vuelva a fallar. El flag va ANTES
          // de parar, como el de la ausencia: la pantalla lo lee y sabe.
          diagnostico.sesionRechazada = true;
          diagnostico.servicio = 'detenido: sesión rechazada';
          try { await SecureStore.deleteItemAsync(LLAVE_SESION); } catch {}
          if (!mia()) return;
          try { await SecureStore.deleteItemAsync(LLAVE_PRESENCIA); } catch {}
          if (!mia()) return;
          pendientes = [];
          diagnostico.enEspera = 0;
          limpiarNotificacion().catch(() => {});
          await pararDesdeLaTarea('detenido: sesión rechazada', gen);
        }
      } else if (r.status === 403 || r.status === 409) {
        if (++sinRolSeguidos >= RECHAZOS_TOPE) {
          sinRolSeguidos = 0;
          diagnostico.detenidoPor = cuerpo.error || `HTTP ${r.status}`;
          diagnostico.servicio = 'detenido: sin rol de GPS';
          pendientes = [];
          diagnostico.enEspera = 0;
          limpiarNotificacion().catch(() => {});
          await pararDesdeLaTarea('detenido: sin rol de GPS', gen);
        }
      } else {
        noAutorizadosSeguidos = 0;
        sinRolSeguidos = 0;
      }
    }
  } catch (e) {
    // Si lo cortó la tarea, `subir` ya devolvió las posiciones a la cola y
    // las contó: volver a hacerlo acá las mandaría dos veces.
    if (vuelo.cortado) return;
    // Un envío de la sesión anterior que falla tarde no le anota «sin red» ni
    // le pone «SIN SEÑAL» en la bandeja a la que entró después
    if (!mia()) return;
    // Sin datos: en segundo plano es lo normal, Doze le corta la red a la app.
    // NO se pierden — esperan al próximo envío que salga. El envío colgado
    // llega acá por el timeout nativo, con su propio nombre: "sin red" dice
    // que no hay datos, esto dice que los hay pero el socket quedó muerto.
    guardarSiSigue(posiciones);
    anotarFallo(e?.name === 'TimeoutError' ? 'envío colgado (corte nativo a los 15 s)'
              : e?.name === 'AbortError' ? 'envío cortado' : 'sin red', posiciones);
    // Y la notificación deja de mostrar la última brecha como si fuera de
    // ahora: pasa a «SIN SEÑAL · hace N min». Sólo en ruta, como la brecha.
    // Mejor esfuerzo: si falla, el GPS ni se entera (auditoría de UI, N1).
    try {
      const sigue = await SecureStore.getItemAsync(LLAVE_PRESENCIA).catch(() => null);
      if (!mia()) return;
      if (sigue === 'ruta') notificarSinSenal(diagnostico.ultimoEnvio).catch(() => {});
      // Y avisa, una vez por corte (ver SIN_SENAL_SONIDO_MS)
      if (sigue === 'ruta' && !sinSenalSonado && diagnostico.ultimoEnvio &&
          Date.now() - diagnostico.ultimoEnvio >= SIN_SENAL_SONIDO_MS) {
        sinSenalSonado = true;
        avisar('sinsenal').catch(() => {});
      }
    } catch {}
  } finally {
    vigiaEnvio.terminar(vuelo);
    if (!vigiaEnvio.enVuelo) diagnostico.enVueloDesde = null;
  }
}

// Se tiran las MÁS VIEJAS si el corte fue largo: si estuvo una hora sin red,
// las de hace una hora ya no le sirven a nadie y solo hacen más pesada la
// descarga cuando vuelva. Y como el tope es una tanda, lo que queda sale
// entero en el próximo envío, con la posición de ahora adentro.
//
// Se mezcla POR HORA, no por orden de llegada. Cuando el vigía corta un envío
// y devuelve sus posiciones, esas son las VIEJAS y entran después de las
// nuevas que llegaron mientras tanto: con un recorte por orden de llegada se
// tiraban las nuevas. Pasó: 1 h 47 min mandando las mismas 150 posiciones
// con «la más nueva de hace 4302 s», y las de ahora tiradas en cada disparo.
function guardar(posiciones) {
  pendientes = mezclarCola(pendientes, posiciones, TOPE_PENDIENTES);
  diagnostico.enEspera = pendientes.length;
}

// Se piden por separado y en este orden porque Android lo exige: primero la
// de primer plano, y recién después se puede pedir la de segundo plano. Al
// revés, la segunda se rechaza sola sin mostrarle nada al usuario.
//
// Una sola vez a la vez: se piden al entrar a la app y otra vez al salir a
// ruta (por si los quitó), y si el chofer desliza mientras Android todavía
// pregunta, las dos llamadas esperan la MISMA respuesta en vez de apilar dos
// diálogos.
let pidiendoPermisos = null;
export function pedirPermisos() {
  if (!pidiendoPermisos) pidiendoPermisos = pedirPermisosAhora().finally(() => { pidiendoPermisos = null; });
  return pidiendoPermisos;
}
// Lo que hay que mostrar ANTES de que Android pregunte: la divulgación que
// exige Google Play (qué se usa, cuándo y para qué). Va acá y no en cada
// pantalla porque la ubicación se pide desde varios lados (al entrar, al
// salir a ruta, al retomar un turno) y ninguno se puede saltear el aviso.
// Devuelve una promesa: true si la persona dijo «Continuar».
let divulgar = null;
export function divulgarAntesDePedir(fn) { divulgar = fn; }
async function pedirPermisosAhora() {
  // Si ya están los dos, no se le pregunta nada a Android. Pedirlos igual
  // pasaba por la pantalla de la app, y con otro diálogo abierto (el de las
  // notificaciones, al relanzarse) la respuesta no llegaba hasta que el chofer
  // volvía a la app: el GPS se quedaba esperando con la cadencia que dejó el
  // relanzamiento (2 s durante 2 h 45 min, H38, 2/12).
  try {
    const [f, b] = await Promise.all([Location.getForegroundPermissionsAsync(), Location.getBackgroundPermissionsAsync()]);
    if (f.status === 'granted' && b.status === 'granted') return { ok: true };
  } catch {}
  if (divulgar && !(await divulgar())) return { ok: false, cual: 'este teléfono', dijoQueNo: true };
  const frente = await Location.requestForegroundPermissionsAsync();
  if (frente.status !== 'granted') return { ok: false, cual: 'primer plano' };
  const fondo = await Location.requestBackgroundPermissionsAsync();
  if (fondo.status !== 'granted') return { ok: false, cual: 'segundo plano' };
  return { ok: true };
}

// OJO CON LA PREGUNTA QUE SE HACE ACÁ. Son dos cosas distintas:
//
//   isTaskRegisteredAsync        ¿existe el REGISTRO de la tarea?
//   hasStartedLocationUpdatesAsync  ¿el servicio está CORRIENDO?
//
// El registro lo guarda Android y **sobrevive a que el servicio muera**: a
// una reinstalación del APK, a que el fabricante mate la app, a un reinicio.
// La versión anterior preguntaba por el registro, así que en cuanto quedaba
// un registro viejo sin servicio detrás, `arrancar` volvía enseguida sin
// arrancar nada. La app se veía perfecta —entraba, chateaba, mandaba fotos y
// SOS— y el GPS, que es el punto de todo esto, no existía: `enviadas 0 ·
// fallidas 0`, ni un error.
//
// Y el caso que lo dispara es el más común de todos: **instalar una versión
// nueva**. O sea que le iba a pasar a cada chofer en cada actualización.
// ── Arrancar, parar y cambiar la cadencia, en FILA ──────────────────
// Cada una tiene sus propias esperas nativas. Sin fila se entrelazaban: un
// `arrancar` que ya había empezado terminaba DESPUÉS de un `parar` y dejaba
// el GPS corriendo para una sesión cerrada (cuarta revisión con ChatGPT,
// 17/11). Ahora corren de a una, en el orden en que se pidieron. Y un
// arranque pedido antes de un `parar` ya no corre cuando le toca: el que
// pidió parar es el último que habló.
let fila = Promise.resolve();
let pedidosDeParar = 0;
// Cada paso de la fila tiene un plazo. Si una llamada nativa no vuelve nunca
// (un arranque que Android deja colgado después de matar la app), todo lo que
// se pidiera después —parar al cerrar sesión, arrancar al volver a salir—
// quedaba esperando detrás hasta que el proceso muriera. Es una de las
// explicaciones posibles de H8 y H9: salir de la cuenta y volver a entrar no
// lo arreglaba, y que Android cerrara la app sí. Pasado el plazo, la fila
// sigue y queda anotado.
const PLAZO_FILA_MS = 20_000;
function enFila(fn) {
  const conPlazo = () => {
    let t;
    const plazo = new Promise((_, no) => {
      t = setTimeout(() => no(new Error(`no respondió en ${PLAZO_FILA_MS / 1000} s`)), PLAZO_FILA_MS);
    });
    return Promise.race([Promise.resolve().then(fn), plazo]).finally(() => clearTimeout(t));
  };
  const p = fila.then(conPlazo, conPlazo);
  fila = p.catch((e) => { diagnostico.errorServicio = e && e.message ? e.message : String(e); });
  return p;
}

export function arrancar(opciones = {}) {
  const paradasAlPedir = pedidosDeParar;
  return enFila(() => (pedidosDeParar !== paradasAlPedir ? undefined : arrancarAhora(opciones)));
}

// ¿Este JavaScript ya vio arrancar el GPS CON la notificación fija? Cuando
// Android relanza la app, expo-location restaura la tarea antes de que haya
// JavaScript, y si en ese momento cree que la app está atrás la deja sin la
// notificación: «ya corre», pero Android la corta al primer Inicio (H35, 60 s
// sin posiciones en el Redmi). La primera vez que este JavaScript arranca,
// se la pide aunque la tarea ya corra (con el parche de la 0.3.4 eso sólo
// actualiza sus opciones: no rearranca nada).
let notificacionConfirmada = false;

// `intervalo`: la cadencia que corresponde AHORA (App.js la elige según la
// pantalla). Importa cuando la tarea ya corría: al relanzarse la app,
// expo-location la restaura con 2 s (pierde el intervalo guardado, H38), y si
// la app ya está atrás tiene que quedar en 10 s, no en 3.
async function arrancarAhora({ textoNotificacion = 'Turno en curso', intervalo = CADENCIA_PANTALLA_ENCENDIDA } = {}) {
  hidratarGrabacionGuardada().catch(() => {});
  if (await Location.hasStartedLocationUpdatesAsync(TAREA_GPS)) {
    if (!notificacionConfirmada) {
      console.log(`[gps] la tarea ya corría: se le pide la notificación fija (cada ${intervalo} ms)`);
      await empezarLecturas(textoNotificacion, intervalo);
    }
    diagnostico.servicio = 'corriendo';
    return;
  }
  // Un registro huérfano —sin servicio detrás— se limpia antes de arrancar.
  // `startLocationUpdatesAsync` lo pisaría igual, pero dejarlo dando vueltas
  // es lo que hizo que este bug fuera invisible.
  if (await TaskManager.isTaskRegisteredAsync(TAREA_GPS)) {
    diagnostico.servicio = 'registro huérfano, rearrancando';
    try { await TaskManager.unregisterTaskAsync(TAREA_GPS); } catch {}
  }
  await empezarLecturas(textoNotificacion);
  diagnostico.servicio = 'corriendo';
}

// ── «La app está atrás» ────────────────────────────────────────
// expo-location sólo deja arrancar el GPS con la notificación fija (el
// servicio de primer plano) si una marca SUYA dice que la app está al frente
// (`AppForegroundedSingleton.isForegrounded`, LocationModule.kt). La marca
// nace en falso y sólo se prende cuando la pantalla de la app «vuelve al
// frente». Después de que Android mata la app (al quitarle un permiso), al
// reabrirla la marca puede quedar en falso aunque el chofer esté mirando: cada
// arranque se rechaza con este mensaje, y así hasta que la app pase de verdad
// por atrás y vuelva, o hasta que el proceso muera. Es H8 y H9, visto en Perfil
// en la cuarta ronda («Foreground service cannot be started when the
// application is in the background»).
export const RECHAZO_ATRAS = /cannot be started when the application is in the background/i;
const esRechazoAtras = (e) => RECHAZO_ATRAS.test(String((e && e.message) || e));

function opcionesDeLectura(textoNotificacion, conServicio, intervalo = CADENCIA_PANTALLA_ENCENDIDA) {
  return {
    accuracy: Location.Accuracy.High,
    timeInterval: intervalo,
    distanceInterval: 0,
    // Sin esto, Android junta varias posiciones y las entrega de a lotes
    // cuando le conviene: para una brecha en minutos eso es inservible.
    deferredUpdatesInterval: 0,
    pausesUpdatesAutomatically: false,
    ...(conServicio ? {
      foregroundService: {
        notificationTitle: 'Micros Tempo',   // es por el que `hayNotificacionFija` la reconoce
        notificationBody: textoNotificacion || 'Turno en curso',
        notificationColor: '#2580CF',
        killServiceOnDestroy: false,
      },
    } : {}),
  };
}

// Arranca con la notificación fija; si expo-location lo rechaza porque cree
// que la app está atrás, arranca SIN ella. Así el GPS da posiciones mientras
// la app esté en pantalla, en vez de quedar mudo hasta que muera el proceso.
// Sin la notificación, Android lo corta al apagar la pantalla: por eso queda
// marcado (`sinPrimerPlano`), la pantalla se lo dice al chofer, y al primer
// «vuelta al frente» App.js rearranca con la notificación. Sin el permiso de
// ubicación «todo el tiempo» el segundo intento también falla, y ese error
// es el que queda.
async function empezarLecturas(textoNotificacion, intervalo = CADENCIA_PANTALLA_ENCENDIDA) {
  try {
    await Location.startLocationUpdatesAsync(TAREA_GPS, opcionesDeLectura(textoNotificacion, true, intervalo));
    notificacionConfirmada = true;
    diagnostico.cadencia = intervalo;
    // Volvió la notificación fija: el aviso de «anda sin ella» ya no vale
    if (diagnostico.sinPrimerPlano) diagnostico.errorServicio = null;
    diagnostico.sinPrimerPlano = false;
  } catch (e) {
    if (!esRechazoAtras(e)) throw e;
    console.log('[gps] expo-location cree que la app está atrás: arranca sin la notificación fija');
    await Location.startLocationUpdatesAsync(TAREA_GPS, opcionesDeLectura(textoNotificacion, false));
    diagnostico.sinPrimerPlano = true;
    diagnostico.errorServicio = 'Expo cree que la app está atrás: el GPS anda sin la notificación fija hasta que la app vuelva al frente';
  }
}

// Rearrancar A LA FUERZA: sin preguntarle a Android si ya corre, porque esa
// respuesta es la del registro de la tarea y puede decir que sí con el
// servicio muerto (H8 y H9). Se para, se borra el registro y se arranca de
// cero; cada error queda anotado y no corta los pasos que siguen. Como
// `arrancar`, no corre si después de pedirlo alguien pidió parar.
export function rearrancar({ textoNotificacion = 'Turno en curso' } = {}) {
  const paradasAlPedir = pedidosDeParar;
  return enFila(async () => {
    if (pedidosDeParar !== paradasAlPedir) return;
    diagnostico.rearranques = (diagnostico.rearranques || 0) + 1;
    diagnostico.servicio = 'rearrancando';
    console.log(`[gps] rearranque ${diagnostico.rearranques}`);
    try { await Location.stopLocationUpdatesAsync(TAREA_GPS); }
    catch (e) { diagnostico.errorServicio = `parar: ${e && e.message ? e.message : e}`; }
    try { await TaskManager.unregisterTaskAsync(TAREA_GPS); } catch {}
    if (pedidosDeParar !== paradasAlPedir) { diagnostico.servicio = 'detenido'; return; }
    try {
      await empezarLecturas(textoNotificacion);
      diagnostico.servicio = 'corriendo';
    } catch (e) {
      diagnostico.errorServicio = `arrancar: ${e && e.message ? e.message : e}`;
      diagnostico.servicio = 'no arrancó';
    }
  });
}

// Cambiar la cadencia es volver a arrancar con otro intervalo: expo-location
// no expone un "cambia el intervalo" sobre una tarea ya corriendo.
//
// Misma pregunta que en `arrancar`, y por el mismo motivo: con el registro
// como condición, esto reiniciaba una tarea que no estaba corriendo.
export function cambiarCadencia(ms, textoNotificacion) {
  const paradasAlPedir = pedidosDeParar;
  return enFila(() => (pedidosDeParar !== paradasAlPedir ? undefined : cambiarCadenciaAhora(ms, textoNotificacion)));
}

async function cambiarCadenciaAhora(ms, textoNotificacion) {
  if (!(await Location.hasStartedLocationUpdatesAsync(TAREA_GPS))) return;
  // Sin la notificación fija, cambiar la cadencia es justo lo que no se
  // puede: el que la vuelve a poner es el rearranque de App.js al volver al
  // frente.
  if (diagnostico.sinPrimerPlano) return;
  try {
    await Location.startLocationUpdatesAsync(TAREA_GPS, opcionesDeLectura(textoNotificacion, true, ms));
    diagnostico.cadencia = ms;
    // Para adb: con la pantalla apagada tiene que decir 10000
    console.log(`[gps] cadencia ${ms} ms`);
  } catch (e) {
    // Al apagar la pantalla la app YA está atrás, y expo-location rechazaba
    // el cambio antes de tocar nada: el servicio seguía a 3 s, desde siempre
    // y en silencio (H33). Desde la APK 0.3.4 un parche a expo-location deja
    // cambiar las opciones de una tarea que ya corre (CAMBIOS, bloque 42).
    // El rechazo puede seguir llegando de una APK anterior: no es una falla
    // del GPS y no se anota como tal.
    if (!esRechazoAtras(e)) throw e;
  }
}

export function parar() {
  pedidosDeParar++;
  return enFila(pararAhora);
}

// Las paradas que decide la TAREA de fondo (relevo, sesión rechazada,
// ausente mucho tiempo, sin sesión, volvió solo y no pisó el trazado). Antes
// llamaban a stopLocationUpdatesAsync directo y se saltaban la fila: un
// cambiarCadencia que ya esperaba una respuesta nativa terminaba después y
// volvía a encender el GPS, con el diagnóstico diciendo «detenido» (quinta
// revisión con ChatGPT, 17/11). Ahora entran a la misma fila, cuentan como
// pedido de parar, y dejan escrito el motivo.
//
// Y con DUEÑO (sexta revisión con ChatGPT, 17/11): la tarea decide parar
// después de esperar al servidor (el POST de la ausencia larga, el de
// «volvió solo»). Si en esa espera se cerró la sesión y arrancó otra, la
// orden ya no es de nadie: no se encola. `gen` es la `generacion` de la
// sesión que mandó (cambia en vaciarCola, que llama limpiarSesion).
function pararDesdeLaTarea(motivo, gen) {
  if (gen !== undefined && gen !== generacion) return Promise.resolve();
  pedidosDeParar++;
  return enFila(async () => {
    if (gen !== undefined && gen !== generacion) return;
    notificacionConfirmada = false;
    try {
      if (await Location.hasStartedLocationUpdatesAsync(TAREA_GPS)) await Location.stopLocationUpdatesAsync(TAREA_GPS);
    } catch {}
    pararBitacora().catch(() => {});
    diagnostico.servicio = motivo;
  });
}

async function pararAhora() {
  notificacionConfirmada = false;
  if (await Location.hasStartedLocationUpdatesAsync(TAREA_GPS)) {
    try { await Location.stopLocationUpdatesAsync(TAREA_GPS); }
    catch (e) {
      // No pudo parar: se anota, y se borra el registro igual para que el
      // próximo arranque no crea que ya corre
      diagnostico.errorServicio = `parar: ${e && e.message ? e.message : e}`;
      try { await TaskManager.unregisterTaskAsync(TAREA_GPS); } catch {}
    }
  } else if (await TaskManager.isTaskRegisteredAsync(TAREA_GPS)) {
    // Registro sin servicio: si no se limpia, queda ahí para confundir a la
    // próxima sesión. Es la basura que causó el bug de arriba.
    try { await TaskManager.unregisterTaskAsync(TAREA_GPS); } catch {}
  }
  // La brecha vieja no puede quedar en la bandeja diciendo un número de
  // hace una hora: el que salió de ruta no tiene brecha.
  limpiarNotificacion().catch(() => {});
  pararBitacora().catch(() => {});
  diagnostico.servicio = 'detenido';
}

// Para mirarlo desde la pantalla sin adivinar. Se pregunta al sistema, no a
// una variable nuestra: la variable puede estar al día y el servicio muerto.
export async function estaCorriendo() {
  try { return await Location.hasStartedLocationUpdatesAsync(TAREA_GPS); }
  catch { return false; }
}
