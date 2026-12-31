// La app del chofer: brecha en vivo, chat, SOS y GPS en segundo plano.
//
// Falta el mapa, y a propósito: necesita `react-native-maps`, que es una
// librería nativa y obliga a compilar un APK nuevo. El chat y el SOS son
// JavaScript puro y entran por recarga en caliente, así que van primero.
//
// Este archivo SOLO DIBUJA. Lo que decide qué se ve vive afuera, en módulos
// de JavaScript puro con sus propias pruebas, y no es un capricho: es donde
// estuvieron todos los bugs de esta app —la unidad inventada, el lado vacío,
// el "sin señal", el 02:60, el envío colgado de React—, y afuera se pueden
// correr en Node sin un teléfono.
//
//   hud.js       qué brecha se muestra y qué se le dice al chofer
//   chat.js      qué mensaje va en qué canal y quién lo firma
//   protocolo/   hablar con el servidor
//   gps/         el servicio de fondo, que además MANDA las posiciones

import React from 'react';
import {
  View, Text, TextInput, Pressable, ActivityIndicator, AppState, StyleSheet,
  FlatList, PanResponder, Animated, Vibration,
  Image, Modal, Dimensions, Keyboard, BackHandler, ScrollView, Linking,
  AccessibilityInfo, Platform,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import * as Battery from 'expo-battery';
import * as SplashScreen from 'expo-splash-screen';
import * as Application from 'expo-application';
import * as Updates from 'expo-updates';

import { crearCliente } from './protocolo/cliente';
import { cabeceraDeApp, avisoDeApp, actualizacionDe } from './version';
import { tocaPreguntar } from './actualizacion';
import { limpiarNotificacion, limpiarSiSinRol, remirarPermiso, pedirPermiso as pedirPermisoNotificaciones, alTocarDespacho, notificarFalta, quitarFalta } from './notificacion.js';
import { construirHud, textoNotificacion, VIEJA_MS, estadoDeMiCombi, avisoDeMiCombi } from './hud';
import { aMensaje, hilo, sinLeer, conTipoSos, TIPOS_SOS, MOTIVOS_REPORTE, sePuedeReportar, aQuienReportar, textoDeReporte } from './chat';
import { margenes, margenBarra } from './margenes';
import { esHorizontal, desplazamiento, indiceDestino, PANTALLAS, INICIAL } from './gestos';
import * as mapa from './mapa';
import { paletaMapa, paleta, esOscuro, ARRANQUE } from './tema';
import { levantar } from './teclado';
import { useAudioRecorder, useAudioPlayer, RecordingPresets,
         pedirPermisoMicrofono, aDataUrl, MAX_SEGUNDOS } from './voz';
import { tomarFoto, elegirFoto, comoTexto } from './foto';
import { WebView } from 'react-native-webview';
import * as gps from './gps/servicio';
import { modoAvisos, fijarModoAvisos, avisar, vibrarSiSePuede, probarReloj } from './sonidos';
import * as IntentLauncher from 'expo-intent-launcher';
import { abrirBateria } from './bateria';
import * as Location from 'expo-location';
import { crearVigiaPuerta, CALLADO_MS, relevoPorConfirmar } from './puerta';
import { servicioMudo } from './vigilante';
import { RelojMarcador } from './reloj';
import { Icono } from './iconos';
import { Ayuda, PASOS, usarMarcas } from './ayuda';
import { queFalta, impideSalir, notificacionDeFalta, avisoDeGps } from './faltas';
import { Hoja, Parrafo, Redondo, Boton, Falta, Dato, Opcion, Bolita, Lista, Fila,
         HojaUbicacion, HojaGps, HojaBateria } from './hojas';

// Por defecto, el servidor que ya está en la nube: así la primera prueba en
// un teléfono no depende de la red de casa. Para pegarle a un servidor local
// hay que poner la IP de la máquina en la wifi — el celular NO resuelve
// "localhost", que para él es él mismo.
// Dónde se guarda el modo elegido. En SecureStore como el resto, no porque
// sea secreto sino para no sumar otra librería de almacenamiento por un dato.
const LLAVE_TEMA = 'r14_tema';
// Si este teléfono ya vio la ayuda de la puerta: sale sola una sola vez
const LLAVE_AYUDA = 'r14_ayuda_puerta';

// Qué APK es éste, de la instalación misma y no de app.json (con
// `appVersionSource: remote` el versionCode lo pone EAS al compilar). Va en
// el login y en la cabecera de cada pedido: el servidor anota quién tiene
// cuál, y contesta qué reparte para que la app avise «hay una nueva» (P5).
const APP = {
  version: Application.nativeApplicationVersion || null,
  versionCode: Number(Application.nativeBuildVersion) || null,
  // Si el JavaScript que corre llegó por una actualización (PENDIENTES 0.11):
  // cuándo se publicó. null = el que vino en la APK
  actualizacion: actualizacionDe(Updates),
};
const CABECERA_APP = cabeceraDeApp(APP);

const SERVIDOR = process.env.EXPO_PUBLIC_SERVIDOR
  || 'https://prototipo-celular-rastreo-01-production.up.railway.app';


// La persona firma el mensaje; el vehículo define el canal privado. No son
// lo mismo y confundirlos rompe las dos cosas — ver PROTOCOLO.md.
const quienSoy = (c) => ({
  miPersona: c.sesion?.unitId || null,
  miVehiculo: c.sesion?.vehicleId || c.sesion?.unitId || null,
});

// Los colores y la hoja de estilos dependen del tema, así que no pueden ser
// constantes de módulo: se arman por paleta y viajan por contexto. Se pasan
// por contexto y no por props porque los usa CADA componente de este archivo,
// y enhebrarlos a mano por veinte lugares es el tipo de cambio donde se
// olvida uno y queda una pantalla mitad de día y mitad de noche.
const Tema = React.createContext(null);
const usarTema = () => React.useContext(Tema);

// La pantalla se re-dibuja con cada estado que llega. Si dejan de llegar,
// nada la re-dibujaría y la brecha vieja quedaría como si fuera de ahora:
// esto la despierta a los 10 s y después cada segundo, para que el «hace
// 0:24» avance. Con el dato fresco no corre ningún reloj (auditoría de UI, N1).
function usarAhoraSiEnvejece(recibido) {
  const [ahora, setAhora] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!recibido) return;
    setAhora(Date.now());
    let t;
    const programar = () => {
      const edad = Date.now() - recibido;
      t = setTimeout(() => { setAhora(Date.now()); programar(); }, edad < VIEJA_MS ? VIEJA_MS - edad + 50 : 1000);
    };
    programar();
    return () => clearTimeout(t);
  }, [recibido]);
  return ahora;
}

// Los íconos de la barra de Android (hora, batería) en el color que se lee:
// claros sobre la paleta oscura, oscuros sobre la clara (A1). Sobre el mapa,
// que es oscuro siempre, van claros.
function BarraDeEstado() {
  const { oscuro } = usarTema();
  return <StatusBar style={oscuro ? 'light' : 'dark'} />;
}

// ¿El teléfono pide menos movimiento? (Ajustes ▸ Accesibilidad ▸ quitar
// animaciones). Se sigue si lo cambian con la app abierta (auditoría de UI, A6).
function usarMenosMovimiento() {
  const [menos, setMenos] = React.useState(false);
  React.useEffect(() => {
    let vivo = true;
    AccessibilityInfo.isReduceMotionEnabled().then(v => { if (vivo) setMenos(!!v); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', v => setMenos(!!v));
    return () => { vivo = false; sub && sub.remove && sub.remove(); };
  }, []);
  return menos;
}

// La hoja se arma una vez por paleta y se guarda: `StyleSheet.create` en cada
// render sería un objeto nuevo por frame, justo mientras el dedo arrastra.
const hojas = new Map();
function hojaDe(C) {
  if (!hojas.has(C)) hojas.set(C, crearEstilos(C));
  return hojas.get(C);
}
const colorEstado = (C) => ({ verde: C.verde, ambar: C.ambar, rojo: C.rojo, ninguno: C.tenue });

// `SafeAreaProvider` tiene que envolver TODO: es quien mide dónde terminan la
// barra de estado y la de navegación de Android, y sin él `useSafeAreaInsets`
// devuelve ceros. Con ceros el botón de CHAT vuelve a quedar debajo de los
// botones del sistema, que es el bug que se midió en un teléfono de verdad.
export default function App() {
  return (
    <SafeAreaProvider>
      <ConTema>
        <Aplicacion />
      </ConTema>
    </SafeAreaProvider>
  );
}

// El tema se revisa cada minuto, no en cada render: el automático depende de
// la hora y nadie está mirando cuando se hace de noche. Un minuto es de sobra
// —el cambio ocurre una vez por turno— y no cuesta nada.
function ConTema({ children }) {
  const [modo, setModo] = React.useState('auto');
  const [ahora, setAhora] = React.useState(() => new Date());

  React.useEffect(() => {
    SecureStore.getItemAsync(LLAVE_TEMA).then(g => { if (g) setModo(g); }).catch(() => {});
  }, []);

  React.useEffect(() => {
    if (modo !== 'auto') return;      // forzado: el reloj no manda
    const t = setInterval(() => setAhora(new Date()), 60_000);
    return () => clearInterval(t);
  }, [modo]);

  const C = paleta(modo, ahora);
  const valor = React.useMemo(() => ({
    C, s: hojaDe(C), modo, oscuro: esOscuro(modo, ahora),
    Cmapa: paletaMapa(modo, ahora),   // el mapa es oscuro siempre (A1)
    fijarTema: (nuevo) => {
      setModo(nuevo);
      setAhora(new Date());
      SecureStore.setItemAsync(LLAVE_TEMA, nuevo).catch(() => {});
    },
  }), [C, modo, ahora]);

  return <Tema.Provider value={valor}>{children}</Tema.Provider>;
}

// ── La presentación al abrir ─────────────────────────────────
// Al abrir, la app tarda un instante en saber si hay sesión guardada, y en
// ese instante mostraba la pantalla de ingreso a medio armar antes de saltar
// a la ruta: un parpadeo feo, justo en lo primero que ve el chofer cada
// mañana. Ahora la pantalla nativa de arranque se queda hasta que esta
// presentación está dibujada, y la presentación se queda hasta que la sesión
// se resolvió — con un mínimo para que no sea un destello — y recién entonces
// se desvanece sobre lo que corresponda: la ruta o el ingreso.
//
// Las dos son UNA pantalla para el chofer: el mismo azul noche
// (`ARRANQUE.fondo`, de día y de noche), y sólo el logo de Micros Tempo
// (pruebas en teléfono, H1 y H3, 27/11). La nativa lleva el reloj del logo,
// porque Android 12 recorta su imagen en un círculo y el logotipo entero no
// entra; la presentación, el logotipo entero. Antes la nativa era sólo el
// fondo (10/9), pero Android ponía el ícono de la app igual (H1).
SplashScreen.preventAutoHideAsync().catch(() => {});
// Cómo se llama en castellano lo que el servidor limita por minuto, para el
// aviso de cupo. `gps` no aparece: ese cupo lo maneja el servicio de fondo y
// no es algo que el chofer esté haciendo con el dedo.
const CUPO_ES = {
  chat: 'Mensajes de texto',
  voice: 'Notas de voz',
  photo: 'Fotos',
  sos: 'SOS',
};

// Las contraseñas no llevan espacios: el teclado los agrega solo después de
// una palabra, no se ven en el campo, y la clave «bien escrita» no entraba
// (pruebas en teléfono, 2/12). Se sacan al escribir, en todos los campos de
// clave; el servidor rechaza una nueva con espacios.
const sinEspacios = (v) => v.replace(/\s+/g, '');

// La cadencia del GPS que corresponde ahora: 3 s con la app en pantalla, 10 s
// con la app atrás o la pantalla apagada (H33 y H38)
const cadenciaAhora = () => (AppState.currentState === 'active'
  ? gps.CADENCIA_PANTALLA_ENCENDIDA : gps.CADENCIA_PANTALLA_APAGADA);

const PRESENTACION_MIN_MS = 1200;

function Presentacion({ mostrando }) {
  const opacidad = React.useRef(new Animated.Value(1)).current;
  const [montada, setMontada] = React.useState(true);
  React.useEffect(() => {
    if (mostrando) return;
    Animated.timing(opacidad, { toValue: 0, duration: 380, useNativeDriver: true })
      .start(() => setMontada(false));
  }, [mostrando]);
  if (!montada) return null;
  return (
    <Animated.View
      pointerEvents={mostrando ? 'auto' : 'none'}
      // Recién cuando esto está en pantalla se suelta la nativa: mismo fondo
      // liso, así el pase no se nota.
      onLayout={() => SplashScreen.hideAsync().catch(() => {})}
      style={[StyleSheet.absoluteFill, {
        backgroundColor: ARRANQUE.fondo, opacity: opacidad,
        alignItems: 'center', justifyContent: 'center',
      }]}>
      <StatusBar style="light" />
      {/* El logotipo del flyer en blanco (flyer/fuente/piezas), 933 × 210 */}
      <Image source={require('./assets/logotipo-blanco.png')} accessibilityLabel="Micros Tempo"
        style={{ width: 260, height: 59 }} resizeMode="contain" />
    </Animated.View>
  );
}

function Aplicacion() {
  const [sesion, setSesion] = React.useState(null);
  // La brecha y CUÁNDO llegó: el HUD se arma con las dos, para poder decir
  // que es vieja (auditoría de UI, N1). Antes se guardaba el HUD ya armado.
  const [brecha, setBrecha] = React.useState({ datos: null, recibido: null });
  // El estado crudo y el trazado son para el mapa. El HUD ya sale de la
  // brecha; el mapa necesita dónde está cada una.
  const [estado, setEstado] = React.useState(null);
  const [geometria, setGeometria] = React.useState(null);
  // La marca de la cooperativa. Es lo que le dice al chofer que ésta es la app
  // de SU empresa y no la de cualquiera: con varias cooperativas en el mismo
  // sistema, una pantalla sin marca no se distingue de la de al lado.
  const [marca, setMarca] = React.useState(null);
  const [conectado, setConectado] = React.useState(false);
  const [reporta, setReporta] = React.useState(false);
  const [aviso, setAviso] = React.useState(null);
  const [mensajes, setMensajes] = React.useState([]);
  const [pantalla, setPantalla] = React.useState(INICIAL);  // ver gestos.js
  // La presencia: 'fuera' (recién entrado, sin emitir), 'ruta', 'ausente'.
  // Se DECLARA acá; entrar a la cadena de brechas lo confirma el servidor
  // cuando el GPS pisa el trazado — ver `enRutaConfirmada` más abajo.
  const [presencia, setPresencia] = React.useState('fuera');
  // El perfil: quién soy, cómo me fue, mi alias y mi contraseña (3.5)
  const [verPerfil, setVerPerfil] = React.useState(false);
  // El SOS recién disparado, esperando (si el chofer puede) que le ponga
  // nombre. La alerta YA salió: esto es opcional y se va solo a los 5 min.
  const [tipificarSos, setTipificarSos] = React.useState(false);
  React.useEffect(() => {
    if (!tipificarSos) return;
    const t = setTimeout(() => setTipificarSos(false), 5 * 60_000);
    return () => clearTimeout(t);
  }, [tipificarSos]);
  const [canal, setCanal] = React.useState('grupo');        // 'grupo' | 'directo' | 'personal'
  const [vistoHasta, setVistoHasta] = React.useState({ grupo: 0, directo: 0, personal: 0 });
  // Tocar la notificación de Despacho abre el chat donde escribió (sexta
  // ronda, paso 4.3). Si el toque levantó la app y la sesión todavía se está
  // leyendo del disco, el chat espera en `chatPedido` hasta que haya sesión.
  const [chatPedido, setChatPedido] = React.useState(null);
  React.useEffect(() => alTocarDespacho((cual) => setChatPedido({ cual, en: Date.now() })), []);
  React.useEffect(() => {
    if (!chatPedido || !sesion) return;
    const { cual } = chatPedido;
    setChatPedido(null);
    setVerPerfil(false);
    setCanal(cual);
    setPantalla('chat');
    setVistoHasta(v => ({ ...v, [cual]: Date.now() }));
  }, [chatPedido, sesion]);
  const cliente = React.useRef(null);
  const alCambiarDeCombi = React.useRef(() => {});
  const [sosVisto, setSosVisto] = React.useState(null);
  // El SOS que no salió (PENDIENTES 0.5): { en, pos } mientras el panel de
  // llamar/SMS está abierto
  const [sosSinRed, setSosSinRed] = React.useState(null);
  const sosVistosCerrados = React.useRef(new Set());

  // ── El cliente vive fuera de React ──────────────────────────
  // Se crea una sola vez: si se recreara en cada render, cada cambio de
  // brecha abriría un WebSocket nuevo.
  React.useEffect(() => {
    cliente.current = crearCliente({ servidor: SERVIDOR, WebSocketImpl: WebSocket });
    const c = cliente.current;
    const off = [
      c.on('estado', () => { setBrecha({ datos: c.miBrecha(), recibido: Date.now() }); setEstado(c.estado); }),
      c.on('geometria', (g) => setGeometria(g)),
      // La combi de hoy cambió (en la puerta, o Despacho): la sesión, y la
      // guardada, para que al reabrir la app diga la que es
      //
      // El servidor la manda en cada identify: si es la misma, nada (antes
      // reescribía el disco en cada reconexión).
      c.on('combi', (m) => alCambiarDeCombi.current(m)),
      c.on('conexion', ({ conectado }) => setConectado(conectado)),
      c.on('rolGps', ({ reporta, motivo }) => {
        // «Modo acompañante» no es un aviso: es lo que es el cobrador, y el
        // servidor lo repite en cada conexión. Pintado como aviso quedaba una
        // barra ámbar fija en la puerta y en el chat que parecía un error y
        // tapaba los avisos de verdad (repaso de la tanda 9).
        setReporta(reporta); setAviso(motivo === 'Modo acompañante' ? null : motivo);
        // Si el servicio se había apagado por un 409 (otro chofer tomó la
        // unidad) y el rol volvió, el vigilante puede rearrancarlo.
        //
        // Y la notificación de «MODO ACOMPAÑANTE» se va con el relevo: la
        // ponía el servicio al perder el rol (C22) y sólo la reemplazaba la
        // próxima brecha — que al que va solo en la ruta no le llega nunca,
        // así que la bandeja seguía diciendo «tu GPS ya no se usa» al que
        // volvía a ser el que reporta (repaso del 21/9). SÓLO esa: este
        // aviso llega en cada reconexión, y la brecha no se toca (22/9).
        if (reporta) { gps.diagnostico.detenidoPor = null; limpiarSiSinRol().catch(() => {}); }
      }),
      // La presencia vuelve a 'fuera' con la sesión: sin esto, el próximo
      // login saltaba la puerta y mostraba el HUD sin GPS corriendo.
      //
      // Y el GPS se APAGA y la sesión se BORRA del disco. Antes quedaba el
      // servicio con el GPS alto y un 401 cada 3 s todo el día, para nadie,
      // y al reabrir la app la sesión guardada reconectaba y volvía a
      // fallar (REVISION-2026-09-08.md, A2). El orden es el de `onSalir`:
      // primero el vigilante, después parar.
      c.on('authError', async (e) => {
        terminarSesion();
        // La limpieza es de ESTA sesión: muestra el ingreso antes de terminar
        // de borrar, y si en el medio entra otra persona y sale a ruta, lo
        // que sigue le borraba el token guardado y le paraba el GPS (sexta
        // revisión con ChatGPT, 17/11). Después de cada espera, se mira.
        const gen = generacion.current;
        const mia = () => generacion.current === gen;
        saliendo.current = true;
        c.salir();
        olvidarDeLaSesion();
        setAviso(avisoDeSesionCerrada(e)); setSesion(null); setPresencia('fuera');
        gps.limpiarSesion();
        try { await guardarClave(gps.LLAVE_PRESENCIA, null); } catch {}
        if (!mia()) return;
        try { await guardarClave(gps.LLAVE_SESION, null); } catch {}
        if (!mia()) return;
        try { await gps.parar(); } catch {}
      }),
      // El historial llega al identificarse y trae solo lo que a este chofer
      // le corresponde ver: el filtrado del privado lo hace el servidor.
      c.on('historial', (items) => setMensajes(items.map(m => aMensaje(m, quienSoy(c))))),
      c.on('chat', (m) => setMensajes(v => [...v, aMensaje(m, quienSoy(c))])),
      c.on('sos',  (m) => setMensajes(v => [...v, aMensaje(m, quienSoy(c))])),
      // El tipo llega después que el SOS y actualiza la burbuja YA dibujada
      // en vez de sumar otra: en el hilo la emergencia es una sola.
      c.on('sosTipo', (e) => setMensajes(v =>
        v.map(m => (m.sosId != null && m.sosId === e.sosId) ? conTipoSos(m, e.tipo) : m))),
      // El "¿qué pasó?" se abre recién con el ECO del propio SOS: es la
      // prueba de que la alerta LLEGÓ (y trae el id que el tipo necesita).
      // Abrirlo al deslizar mentía dos veces: sin señal decía "ALERTA
      // ENVIADA" de una alerta que nunca salió, y un tipo tocado antes del
      // eco se perdía en silencio (marcarTipoSos sin id no manda nada).
      c.on('sos', (m) => {
        if (c.sesion && m.unitId === c.sesion.unitId) setTipificarSos(true);
      }),
      // «Despacho vio tu SOS» (31/10): queda hasta que lo toca, y el que ya
      // cerró no vuelve con cada reconexión. Dice «lo vio», no «lo marcó
      // atendido»: ATENDIDO sólo garantiza que alguien lo vio (auditoría N9).
      c.on('sosAtendido', (m) => {
        if (!sosVistosCerrados.current.has(m.sosId)) setSosVisto(m);
      }),
      c.on('voz',  (m) => setMensajes(v => [...v, aMensaje(m, quienSoy(c))])),
      c.on('foto', (m) => setMensajes(v => [...v, aMensaje(m, quienSoy(c))])),
      // El cupo por minuto del servidor. Lo que se manda de más se descarta,
      // y antes se descartaba sin decir nada: la burbuja no aparecía y no
      // había explicación en ninguna pantalla (C10).
      c.on('cupo', (m) => setAviso(
        `${CUPO_ES[m.que] || 'Mensajes'}: máximo ${m.max} por minuto. Lo último no salió, espera un momento`)),
    ];
    return () => off.forEach(f => f());
  }, []);

  // ── Sesión guardada ─────────────────────────────────────────
  // El token dura 30 días: el chofer no vuelve a escribir la contraseña cada
  // mañana. Va en SecureStore y no en AsyncStorage porque es una credencial.
  // La presentación se queda hasta que se sabe si hay sesión (no hasta que
  // la red contestó: lo que importa es qué pantalla va), y nunca menos que
  // el mínimo, para que no sea un destello.
  const [arranque, setArranque] = React.useState('cargando');
  React.useEffect(() => {
    const minimo = new Promise(r => setTimeout(r, PRESENTACION_MIN_MS));
    // Con un tope: si SecureStore no contesta nunca (pasa con un almacén
    // corrupto), la presentación no se puede quedar para siempre.
    const sesionGuardada = Promise.race([
      SecureStore.getItemAsync(gps.LLAVE_SESION),
      new Promise(r => setTimeout(() => r(null), 3000)),
    ]).then(guardada => {
      if (guardada) entrarConSesion(JSON.parse(guardada));
    }).catch(() => {});
    Promise.all([minimo, sesionGuardada]).then(() => setArranque('listo'));
  }, []);
  const presentacion = <Presentacion mostrando={arranque === 'cargando'} />;

  // El teléfono de la central sobrevive a la sesión (ver LLAVE_CENTRAL): es
  // la salida de emergencia de la pantalla de ingreso.
  const [centralGuardada, setCentralGuardada] = React.useState(null);
  React.useEffect(() => {
    SecureStore.getItemAsync(gps.LLAVE_CENTRAL).then(c => { if (c) setCentralGuardada(c); }).catch(() => {});
  }, []);
  const guardarCentral = (c) => {
    if (!c) return;
    setCentralGuardada(c);
    SecureStore.setItemAsync(gps.LLAVE_CENTRAL, String(c)).catch(() => {});
  };

  const entrarConSesion = async (s, genDada) => {
    const gen = genDada ?? empezarSesion();
    const vigenteSesion = () => !cerrando.current && generacion.current === gen;
    saliendo.current = false;
    setSesion(s);
    if (s && s.central) guardarCentral(s.central);
    // El servidor va al disco junto con la sesión porque la tarea de fondo
    // los lee de ahí: cuando Android la revive, no queda nada en memoria.
    await SecureStore.setItemAsync(gps.LLAVE_SERVIDOR, SERVIDOR);
    if (!vigenteSesion()) return;
    // La sesión va JUNTO con el token: sin ella el cliente no sabe quién soy,
    // y la brecha, el chat y el mapa fallan en silencio. Ver `conectar()`.
    cliente.current.conectar(s.token, s);
    cliente.current.pedirMarca(s.token).then(m => {
      // La marca (y el teléfono de la central) de una sesión que ya terminó
      // no se aplica a la siguiente (quinta revisión, 17/11)
      if (!m || !vigenteSesion()) return;
      setMarca(m);
      // El teléfono de la central viene con la marca (PENDIENTES 0.5): si la
      // gerencia lo cambió, queda en la sesión guardada, que es lo que hay
      // cuando el SOS no sale por falta de internet
      if (m.central !== undefined) guardarCentral(m.central);
      const cambio = {};
      for (const k of ['central', 'serenazgo']) if (m[k] !== undefined && m[k] !== (s[k] ?? null)) cambio[k] = m[k];
      if (Object.keys(cambio).length) {
        setSesion(prev => {
          if (!prev) return prev;
          const nueva = { ...prev, ...cambio };
          guardarClave(gps.LLAVE_SESION, JSON.stringify(nueva)).catch(() => {});
          return nueva;
        });
      }
    });
    // El GPS ya NO arranca al entrar: arranca al SALIR A RUTA. Pero si la
    // app murió a mitad de turno (Android la mató, el chofer la reabrió),
    // la presencia guardada retoma sola: nadie vuelve a marcar nada.
    const previa = await SecureStore.getItemAsync(gps.LLAVE_PRESENCIA).catch(() => null);
    if (!vigenteSesion()) return;
    if (previa !== 'ruta' && previa !== 'ausente') setPresencia('fuera');
    // El cobrador no emite: la unidad la lleva el chofer. Su «en ruta»
    // guardado de un APK viejo no arranca nada.
    if (s.role === 'collector') { setPresencia('fuera'); return; }
    if (previa === 'ruta' || previa === 'ausente') {
      // Los permisos ANTES de retomar: sin ellos el teléfono no puede
      // mandar la posición, y declarar «en ruta» le abría el turno y le
      // sacaba el mando al chofer que estuviera manejando (tercera revisión
      // con ChatGPT, 17/11). Sin permisos vuelve a la puerta, y se dice.
      const permisos = await gps.pedirPermisos();
      // Mientras Android preguntaba, la sesión pudo terminar (un token
      // vencido, una cuenta suspendida): nada de lo que sigue es de ella
      if (!vigenteSesion()) return;
      if (!permisos.ok) {
        setPresencia('fuera');
        guardarClave(gps.LLAVE_PRESENCIA, null).catch(() => {});
        cliente.current.marcarPresencia('fuera');
        setAviso(`Falta el permiso de ubicación en ${permisos.cual}`);
        return;
      }
      setPresencia(previa);
      cliente.current.marcarPresencia(previa, null, { retomada: true });
      setAviso(null);   // el aviso de permisos viejo no sobrevive al permiso dado
      if (!vigenteSesion()) return;
      await gps.arrancar({ textoNotificacion: 'Turno en curso', intervalo: cadenciaAhora() });
    }
  };

  // Cambiar de presencia es UNA función porque toca tres mundos a la vez y
  // el orden importa: el disco (para la tarea de fondo y para retomar), el
  // servidor (la declaración), y el servicio de GPS (que emite o calla).
  // Cerrando la sesión no se declara nada más: el AUSENTE con DESHACER que
  // vencía mientras «Salir» esperaba al servidor ponía `saliendo` en false,
  // pedía permisos y arrancaba el GPS de una sesión que se estaba cerrando.
  // Y cada cambio lleva su «época»: uno viejo que ya empezó se corta después
  // de cada espera si llegó otro, o si se empezó a cerrar la sesión (tercera
  // revisión con ChatGPT, 17/11). Limpiar un temporizador no frena lo que
  // ya arrancó.
  //
  // La GENERACIÓN de sesión cambia sólo al empezar y al terminar una sesión
  // —nunca cuando la sesión se actualiza (el teléfono de la central, la
  // combi de hoy)—. Antes `cerrando` se apagaba con cualquier cambio del
  // objeto `sesion`, y una actualización a mitad de «Salir» lo reabría; y
  // cerrar y volver a entrar no cambiaba la época, así que algo pendiente
  // de la sesión anterior podía volver a valer (cuarta revisión, 17/11).
  const cerrando = React.useRef(false);
  const generacion = React.useRef(0);
  const epocaPresencia = React.useRef(0);
  const empezarSesion = () => { cerrando.current = false; return ++generacion.current; };
  // La sesión y la presencia GUARDADAS se escriben y se borran en FILA, en
  // el orden en que se pidieron. Un borrado de la sesión anterior que ya
  // había empezado termina antes que el guardado de la siguiente (séptima
  // revisión con ChatGPT, 17/11: B aparecía conectado sin sesión guardada).
  const filaClaves = React.useRef(Promise.resolve());
  const guardarClave = (llave, valor) => {
    const p = filaClaves.current.then(() => (valor == null
      ? SecureStore.deleteItemAsync(llave) : SecureStore.setItemAsync(llave, valor)));
    filaClaves.current = p.catch(() => {});
    return p;
  };
  const terminarSesion = () => { cerrando.current = true; generacion.current++; };
  const cambiarPresencia = async (nueva, motivo) => {
    if (cerrando.current) return;
    const mia = ++epocaPresencia.current;
    const gen = generacion.current;
    const vigente = () => !cerrando.current && epocaPresencia.current === mia && generacion.current === gen;
    // Salir a ruta pide los permisos ANTES de declarar: sin ellos el
    // teléfono no puede mandar la posición, y declarar «en ruta» abría el
    // turno en el servidor y le sacaba el mando al chofer anterior. Sin
    // permisos se queda en la puerta, y se dice.
    if (nueva === 'ruta') {
      const permisos = await gps.pedirPermisos();
      if (!vigente()) return;
      if (!permisos.ok) { setAviso(`Falta el permiso de ubicación en ${permisos.cual}`); return; }
      setAviso(null);
    }
    setPresencia(nueva);
    try { await guardarClave(gps.LLAVE_PRESENCIA, nueva); } catch {}
    if (!vigente()) return;
    if (nueva === 'fuera') {
      // Primero se le avisa al vigilante, DESPUÉS se para: la misma carrera
      // que ya nos costó un servicio huérfano en `onSalir`.
      saliendo.current = true;
      // Y el GPS se para ANTES de declarar «fuera», no después. Al revés, la
      // tarea de fondo seguía mandando unos segundos, y un lote tomado
      // DESPUÉS del «fuera» (con «ruta» o «ausente» pegado) volvía a poner
      // la combi en el mapa: el servidor sólo descarta lo tomado antes. Al
      // pararse el GPS quedaba en SIN SEÑAL, o AUSENTE, sin nadie atrás
      // (pruebas en teléfono, RESULTADOS-TELEFONO.md, H11 y H12: una vez de
      // dos, según cayera o no un envío en ese hueco). Lo que estaba en
      // vuelo al parar es de antes del «fuera», y eso el servidor lo ignora.
      await gps.parar();
      // Lo que quedó esperando red es de antes del «fuera»: no se manda
      gps.vaciarCola();
      if (!vigente()) return;
      cliente.current.marcarPresencia(nueva, motivo);
    } else {
      cliente.current.marcarPresencia(nueva, motivo);
      // AUSENTE sale de la cadena: el servidor deja de contestar brecha y
      // la notificación viva no se actualiza más — sin esto, la bandeja
      // mostraba una brecha de hace una hora como si fuera de ahora,
      // durante todo el almuerzo.
      if (nueva === 'ausente') limpiarNotificacion().catch(() => {});
      saliendo.current = false;
      // El «el GPS se apagó: otro chofer tomó la unidad» de antes no vale
      // para esta salida: el vigilante lo veía y no rearrancaba nunca el
      // servicio que esta salida acaba de pedir (revisión previa a la APK).
      // Si el otro sigue manejando, el servidor lo vuelve a decir.
      gps.diagnostico.detenidoPor = null;
      // A ruta ya se pidieron arriba; AUSENTE se declara igual (es salir de
      // la cadena) y el GPS sigue sólo si hay permiso
      if (nueva === 'ausente') {
        const permisos = await gps.pedirPermisos();
        if (!vigente()) return;
        if (!permisos.ok) { setAviso(`Falta el permiso de ubicación en ${permisos.cual}`); return; }
        setAviso(null);   // ídem: al dar el permiso, el cartel viejo se va
      }
      // Recién salido todavía no hay rol: `reporta` es el de antes (o el
      // inicial), y la notificación arrancaba diciendo «Modo acompañante» al
      // que sale a manejar. Si de verdad lo es, el servicio la reemplaza
      // con la primera respuesta del servidor.
      if (!vigente()) return;
      await gps.arrancar({ textoNotificacion: reporta ? textoRef.current : 'Turno en curso', intervalo: cadenciaAhora() });
    }
    return true;
  };

  // ── El vigía de la puerta (opción C, 30/10) ──────────────────
  // El chofer entró, no deslizó SALIR A RUTA y ya está manejando: trabaja
  // invisible. En la puerta la app NO manda la ubicación (la política de
  // privacidad lo promete), pero con la app ABIERTA puede mirarla sin
  // mandarla, como el vigía de AUSENTE, y darse cuenta (`puerta.js`). Avisa
  // fuerte con cuenta regresiva y, si nadie contesta, sale sola.
  //
  // Sólo en primer plano y sólo con el permiso YA dado: pedirlo acá sería
  // pedir la ubicación antes de salir a ruta. Con la app atrás no mira nada:
  // para eso haría falta el servicio de fondo, que es emitir.
  const [primerPlano, setPrimerPlano] = React.useState(AppState.currentState === 'active');
  React.useEffect(() => {
    // Al volver (por ejemplo, de Ajustes con el permiso de notificaciones
    // recién dado), que el módulo de notificaciones lo mire de nuevo
    const sub = AppState.addEventListener('change', (e) => { setPrimerPlano(e === 'active'); if (e === 'active') remirarPermiso(); });
    return () => sub.remove();
  }, []);

  // ── Lo que el teléfono necesita (22/12) ──────────────────────
  // El permiso, el GPS prendido y la batería sin límite. Se miran cada 5 s
  // con la app a la vista y al volver de Ajustes. Mirar no es leer la
  // ubicación: son sólo los interruptores. null = todavía no se sabe.
  const [telefono, setTelefono] = React.useState({ permiso: null, gps: null, bateria: null });
  const esChofer = !!sesion && sesion.role !== 'collector';
  const mirarTelefono = React.useCallback(async () => {
    const [f, b, prendido, limitada] = await Promise.all([
      Location.getForegroundPermissionsAsync().catch(() => null),
      Location.getBackgroundPermissionsAsync().catch(() => null),
      Location.hasServicesEnabledAsync().catch(() => null),
      Battery.isBatteryOptimizationEnabledAsync().catch(() => null),
    ]);
    const nuevo = {
      permiso: f && b ? !!(f.granted && b.granted) : null,
      gps: typeof prendido === 'boolean' ? prendido : null,
      bateria: typeof limitada === 'boolean' ? !limitada : null,
    };
    setTelefono(v => (v.permiso === nuevo.permiso && v.gps === nuevo.gps && v.bateria === nuevo.bateria ? v : nuevo));
  }, []);
  React.useEffect(() => {
    if (!esChofer || !primerPlano) return;
    mirarTelefono();
    const t = setInterval(mirarTelefono, 5000);
    return () => clearInterval(t);
  }, [esChofer, primerPlano, mirarTelefono]);
  const falta = esChofer ? queFalta(telefono) : null;
  // En ruta, además de la tarjeta, una notificación del teléfono hasta que se
  // arregle. En la puerta no: apagar el GPS después del turno es normal.
  const faltaEnRuta = esChofer && presencia === 'ruta' ? falta : null;
  React.useEffect(() => {
    if (!faltaEnRuta) { quitarFalta().catch(() => {}); return; }
    notificarFalta(notificacionDeFalta(faltaEnRuta)).catch(() => {});
    if (impideSalir(faltaEnRuta)) vibrarSiSePuede([0, 300, 150, 300]);
  }, [faltaEnRuta]);

  // La hoja abierta: 'gps', 'bateria', 'ubicacion' (releerla) o null
  const [hojaTelefono, setHojaTelefono] = React.useState(null);
  // Ya fue a la ficha de la app y la batería sigue limitada: se ofrece la lista
  const [bateriaIntentada, setBateriaIntentada] = React.useState(false);
  // La divulgación de Google va ANTES de cada pedido del permiso de
  // ubicación, venga de donde venga: el servicio la llama (gps/servicio.js)
  // y espera la respuesta.
  const [divulgacion, setDivulgacion] = React.useState(null);
  React.useEffect(() => {
    gps.divulgarAntesDePedir(() => new Promise((listo) => {
      setDivulgacion({ responder: (si) => { setDivulgacion(null); listo(si); } });
    }));
    return () => gps.divulgarAntesDePedir(null);
  }, []);
  // La sesión terminó con la hoja abierta: nadie va a contestar
  React.useEffect(() => {
    if (sesion) return;
    if (divulgacion) divulgacion.responder(false);
    setHojaTelefono(null);
  }, [sesion, divulgacion]);

  const prenderGps = async () => {
    setHojaTelefono(null);
    try {
      // El diálogo de Android para prenderlo sin salir de la app
      await Location.enableNetworkProviderAsync();
    } catch (e) {
      // Dijo que no: no se insiste. Cualquier otra cosa (un teléfono sin
      // servicios de Google) va a la pantalla de Ajustes.
      if (!/unsatisfied/i.test(`${e && e.code} ${e && e.message}`)) {
        Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS')
          .catch(() => Linking.openSettings().catch(() => {}));
      }
    }
    mirarTelefono();
  };
  const arreglar = async (que) => {
    if (que === 'gps') return prenderGps();
    if (que === 'bateria') { setHojaTelefono('bateria'); return; }
    const p = await gps.pedirPermisos().catch(() => null);
    // Si Android ya no vuelve a preguntar, sólo queda Ajustes
    if (p && !p.ok && !p.dijoQueNo) {
      const [f, b] = await Promise.all([Location.getForegroundPermissionsAsync().catch(() => null),
        Location.getBackgroundPermissionsAsync().catch(() => null)]);
      if ((f && !f.granted && !f.canAskAgain) || (f && f.granted && b && !b.granted && !b.canAskAgain)) {
        Linking.openSettings().catch(() => {});
      }
    }
    if (p && p.ok) setAviso(null);
    mirarTelefono();
  };
  const vigiaPuerta = React.useRef(null);
  const [faltaPuerta, setFaltaPuerta] = React.useState(null);
  // Las combis que puede elegir (ver más abajo): acá arriba porque el vigía
  // necesita saber si la de hoy la está manejando otro
  const [combis, setCombis] = React.useState(null);
  const [avisoSalida, setAvisoSalida] = React.useState(null);   // cuándo salió solo
  const salirSolo = React.useRef(null);
  salirSolo.current = () => {
    setFaltaPuerta(null);
    cambiarPresencia('ruta', 'auto');
    // En su propio estado y no en `aviso`: el `rolGps` de la conexión que
    // abre la salida lo borraba al instante (revisión previa a la APK)
    setAvisoSalida(Date.now());
  };
  // «No estoy manejando» vale media hora aunque el vigía se rehaga (la app
  // fue atrás y volvió, cambió la combi): antes volvía a contar enseguida
  const calladoHasta = React.useRef(0);
  // La combi elegida la está manejando otro: ahí el que maneja es él, y éste
  // va de pasajero o la está por relevar — eso se decide deslizando SALIR A
  // RUTA, no con una cuenta que nadie contestó (revisión previa a la APK).
  const deHoy = (combis || []).find(c => c.vehicleId === sesion?.vehicleId);
  const ocupada = !!deHoy && deHoy.estado === 'ocupada';
  const mirarPuerta = !!sesion && sesion.role !== 'collector' && presencia === 'fuera' && primerPlano && !ocupada;
  React.useEffect(() => {
    if (!mirarPuerta) { setFaltaPuerta(null); return; }
    const v = crearVigiaPuerta({ calladoHasta: calladoHasta.current });
    vigiaPuerta.current = v;
    let vivo = true, sub = null;
    const reloj = setInterval(() => {
      if (!vivo) return;
      setFaltaPuerta(v.faltaMs(Date.now()));
      if (v.tic(Date.now()) === 'salir') { vivo = false; salirSolo.current(); }
    }, 1000);
    (async () => {
      try {
        // Los dos permisos YA dados, y la ubicación prendida: salir solo
        // arranca el servicio de fondo, y sin el permiso de fondo eso
        // abría el diálogo de permisos con nadie mirando. Y sin
        // `mayShowUserSettingsDialog: false` Android ofrecía prender la
        // ubicación en la puerta, que es pedirla antes de salir a ruta.
        const p = await Location.getForegroundPermissionsAsync();
        if (!vivo || !p.granted) return;
        const f = await Location.getBackgroundPermissionsAsync();
        if (!vivo || !f.granted) return;
        if (!(await Location.hasServicesEnabledAsync()) || !vivo) return;
        sub = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 5000, distanceInterval: 0, mayShowUserSettingsDialog: false },
          (pos) => {
            if (!vivo) return;
            const r = v.posicion(pos.coords.latitude, pos.coords.longitude, Date.now(), pos.coords.accuracy);
            if (r === 'avisar') {
              setFaltaPuerta(v.faltaMs(Date.now()));
              // El aviso está en la pantalla de ruta: si estaba en el chat o
              // en el mapa, la cuenta corría sin que nada se viera
              setPantalla('ruta');
              vibrarSiSePuede([0, 400, 200, 400, 200, 400]);
            }
            if (r === 'salir') { vivo = false; salirSolo.current(); }
          });
        if (!vivo && sub) sub.remove();
      } catch {}
    })();
    return () => {
      vivo = false; clearInterval(reloj);
      if (sub) sub.remove();
      vigiaPuerta.current = null;
    };
  }, [mirarPuerta]);
  const noEstoyManejando = () => {
    const ahora = Date.now();
    if (vigiaPuerta.current) vigiaPuerta.current.callar(ahora);
    calladoHasta.current = ahora + CALLADO_MS;
    setFaltaPuerta(null);
  };
  React.useEffect(() => {
    if (!avisoSalida) return;
    const t = setTimeout(() => setAvisoSalida(null), 2 * 60_000);
    return () => clearTimeout(t);
  }, [avisoSalida]);

  // ── ¿En qué combi sales? (habilitaciones, 30/10) ────────────
  // En la puerta, la lista de las que puede elegir con su estado —libre, o
  // quién la maneja—, refrescada cada 20 s. Elegir no toma nada: la combi se
  // toma al deslizar SALIR A RUTA, y si otro la maneja eso es un relevo.
  //
  // El cobrador no: queda siempre «fuera» (no emite), y preguntaba cada 20 s
  // todo el día una lista que no usa.
  const enLaPuerta = !!sesion && sesion.role !== 'collector' && presencia === 'fuera' && primerPlano;
  const recargarCombis = React.useCallback(() => {
    if (!cliente.current) return;
    // La respuesta es de la sesión que preguntó: si salió y entró otra
    // mientras tanto, no se aplica (le cambiaba la combi y la mandaba a la
    // puerta al que entró después; quinta revisión, 17/11)
    const gen = generacion.current;
    cliente.current.misCombis().then(d => {
      if (generacion.current !== gen || cerrando.current) return;
      setCombis(d.combis || []);
      // La de hoy la decide el servidor: Despacho pudo cambiarla con la app
      // cerrada, y la sesión seguía con la vieja
      const actual = d.actual && (d.combis || []).find(c => c.vehicleId === d.actual);
      if (actual) alCambiarDeCombi.current(actual);
    }).catch(() => {});
  }, []);
  React.useEffect(() => {
    if (!enLaPuerta) return;
    recargarCombis();
    const t = setInterval(recargarCombis, 20_000);
    return () => clearInterval(t);
  }, [enLaPuerta, sesion?.vehicleId, recargarCombis]);
  // Devuelve null si salió, o el motivo. `relevo`: la combi elegida con
  // ES UN RELEVO ({ vehicleId, quien }), para no preguntarlo otra vez al
  // deslizar.
  const elegirCombi = async (vehicleId, relevo = null) => {
    try {
      const gen = generacion.current;
      const r = await cliente.current.elegirCombi(vehicleId);
      if (generacion.current !== gen || cerrando.current) return null;
      alCambiarDeCombi.current(r);
      relevoConfirmado.current = relevo;
      recargarCombis();
      return null;
    } catch (e) {
      recargarCombis();   // la lista puede estar vieja: otro la tomó
      return e.message || 'No se pudo';
    }
  };
  // ── SALIR A RUTA: si la combi la maneja otro, es un relevo ─────
  // (`relevoPorConfirmar`, en puerta.js). La lista se pide de nuevo al
  // deslizar: la de la pantalla puede tener 20 s, y en 20 s el otro pudo
  // salir o entrar. Sin red (o si tarda más de 4 s) se sale como antes: no
  // se sabe, y quedarse en la puerta por eso dejaría al chofer sin poder
  // trabajar.
  const relevoConfirmado = React.useRef(null);
  const [pedirRelevo, setPedirRelevo] = React.useState(null);
  React.useEffect(() => { if (!enLaPuerta) setPedirRelevo(null); }, [enLaPuerta]);
  const salirARuta = async () => {
    if (cerrando.current || !sesion || !cliente.current) return;
    const gen = generacion.current;
    // Con el GPS apagado no se sale: declararía una combi que nadie ve
    if ((await Location.hasServicesEnabledAsync().catch(() => null)) === false) {
      mirarTelefono();
      setHojaTelefono('gps');
      return;
    }
    if (generacion.current !== gen || cerrando.current) return;
    let lista = combis || [];
    try {
      const d = await Promise.race([
        cliente.current.misCombis(),
        new Promise((_, no) => setTimeout(() => no(new Error('tarde')), 4000)),
      ]);
      if (generacion.current !== gen || cerrando.current) return;
      lista = d.combis || lista;
      setCombis(lista);
    } catch {
      if (generacion.current !== gen || cerrando.current) return;
    }
    const otro = relevoPorConfirmar(lista, sesion.vehicleId, relevoConfirmado.current);
    if (otro) { setPedirRelevo(otro); return; }
    relevoConfirmado.current = null;
    setPedirRelevo(null);
    // Se espera, y se dice si salió: el reloj no sella otra cosa
    return cambiarPresencia('ruta');
  };
  const confirmarRelevo = () => {
    if (!pedirRelevo) return;
    relevoConfirmado.current = null;
    setPedirRelevo(null);
    cambiarPresencia('ruta');
  };
  // La combi de hoy cambió: la eligió acá, la cambió Despacho, o llegó con
  // la conexión. La sesión y la guardada; si es la misma, nada. Y si cambió
  // con la app EN RUTA (iba de acompañante o lo relevaron), vuelve a la
  // puerta: al reconectar re-declaraba 'ruta' en la combi nueva, que puede
  // estar manejando otro. Salir en ella es deslizar SALIR A RUTA.
  alCambiarDeCombi.current = (m) => {
    if (!m || !m.vehicleId || !sesion) return;
    const routeId = m.routeId || sesion.routeId, routeName = m.routeName || sesion.routeName;
    if (m.vehicleId === sesion.vehicleId && routeId === sesion.routeId && routeName === sesion.routeName) return;
    const otraCombi = m.vehicleId !== sesion.vehicleId;
    setSesion(prev => {
      if (!prev) return prev;
      const nueva = { ...prev, vehicleId: m.vehicleId, routeId: m.routeId || prev.routeId, routeName: m.routeName || prev.routeName };
      guardarClave(gps.LLAVE_SESION, JSON.stringify(nueva)).catch(() => {});
      return nueva;
    });
    if (otraCombi && presencia !== 'fuera' && sesion.role !== 'collector') {
      cambiarPresencia('fuera');
      setAviso(`Despacho te pasó a ${m.vehicleId}. Para salir en ella, mantén apretado SALIR A RUTA.`);
    }
  };

  // ── Las posiciones NO se mandan desde acá ───────────────────
  //
  // Las manda la propia tarea de fondo (`gps/servicio.js`), y es la lección
  // más cara de todo esto: cuando Android manda la app atrás, suspende el
  // JavaScript y esta pantalla deja de existir. Cualquier envío colgado de
  // React se corta justo cuando más se lo necesita — con la pantalla
  // bloqueada, que es el caso para el que la app nativa fue hecha.
  //
  // Acá solo se mira, para poder mostrar en pantalla qué está pasando.
  // El SOS vale mucho más con coordenadas: es lo primero que pregunta quien
  // sale a ayudar. Se guarda la última que pasó por la tarea.
  //
  // Con la HORA en que llegó: una posición de hace veinte minutos no es
  // «dónde estoy», y mandarla como si lo fuera manda la ayuda adonde la
  // combi ya no está. Sin una fresca el SOS sale igual, sin coordenadas. Y
  // se olvida al salir: el siguiente en este teléfono mandaba la del
  // anterior (barrido del 22/9).
  const ultimaPos = React.useRef({ lat: null, lng: null, t: 0 });
  // Cuándo LLEGÓ la última lectura, con la hora de este teléfono: es lo que
  // mira el vigilante para darse cuenta de un servicio mudo (`vigilante.js`)
  const ultimaLectura = React.useRef(0);
  React.useEffect(() => {
    // `t` es la hora de la LECTURA del GPS, no la de llegada: Android a veces
    // entrega tarde una lectura vieja, y medida por la llegada salía como
    // fresca y el SOS mandaba la ayuda adonde la combi ya no estaba
    // (auditoría 11/11).
    gps.cuandoLlegueUnaPosicion((p) => {
      const leida = Number(p.timestamp);
      ultimaLectura.current = Date.now();
      ultimaPos.current = { lat: p.lat, lng: p.lng, t: Number.isFinite(leida) ? Math.min(leida, Date.now()) : Date.now() };
    });
  }, []);
  const posicionParaSos = () => (Date.now() - ultimaPos.current.t <= 2 * 60_000
    ? { lat: ultimaPos.current.lat, lng: ultimaPos.current.lng } : { lat: null, lng: null });
  // Lo que es de ESTA persona y no puede pasar a la siguiente en el mismo
  // teléfono: su última posición, su hilo (con el privado con Despacho) y el
  // «¿qué pasó?» de un SOS suyo (barrido del 22/9).
  const olvidarDeLaSesion = () => {
    ultimaPos.current = { lat: null, lng: null, t: 0 };
    setMensajes([]);
    setTipificarSos(false);
    // Y lo que el primer estado del siguiente no siempre pisa: la marca (si
    // /marca no contesta quedaba la de la cooperativa anterior) y lo leído
    // (los privados viejos del siguiente contaban como vistos). El resto
    // también, para no mostrar «en vivo» lo de otro (repaso de la tanda 9).
    setMarca(null); setEstado(null); setGeometria(null); setBrecha({ datos: null, recibido: null });
    setCanal('grupo'); setVistoHasta({ grupo: 0, directo: 0, personal: 0 }); setAviso(null);
    // Las combis y el vigía del anterior tampoco: el siguiente veía la lista
    // del otro hasta que contestara el servidor (revisión previa a la APK)
    setCombis(null); calladoHasta.current = 0; setAvisoSalida(null); setReporta(false);
    setSosVisto(null); sosVistosCerrados.current = new Set(); setSosSinRed(null);
  };

  // El texto de la notificación va en un ref para que los oyentes se
  // suscriban UNA vez: si dependieran del hud, se re-suscribirían con cada
  // brecha nueva. Lo usan la vigilancia y el cambio de cadencia.
  const ahora = usarAhoraSiEnvejece(brecha.recibido);
  const hud = React.useMemo(
    () => construirHud(brecha.datos, ahora, { recibido: brecha.recibido, fiable: reporta, conectado }),
    [brecha, ahora, reporta, conectado]);
  // El cobrador: qué le pasa a su combi, antes de mostrarle brechas
  const avisoCombi = React.useMemo(
    () => (sesion?.role === 'collector' ? avisoDeMiCombi(estadoDeMiCombi(estado, sesion.vehicleId)) : null),
    [estado, sesion?.role, sesion?.vehicleId]);
  const textoRef = React.useRef('Turno en curso');
  textoRef.current = textoNotificacion(hud, reporta);

  // ── Vigilancia del servicio de GPS ──────────────────────────
  //
  // No alcanza con arrancarlo una vez. Android lo mata —y Xiaomi, Huawei y
  // Oppo lo matan más—, y cuando eso pasa la app se ve perfecta: entra,
  // chatea, manda fotos y SOS. Lo único que falta es lo único que importa.
  //
  // Se le pregunta AL SISTEMA si está corriendo, no a una variable nuestra:
  // la variable puede estar al día y el servicio muerto. Y si no está, se
  // rearranca. `arrancar` ya chequea antes de hacer nada, así que esto no
  // reinicia un servicio sano — que es lo que quemaría la batería.
  const [diag, setDiag] = React.useState({ ...gps.diagnostico });
  // Levantado mientras se está SALIENDO. Existe por una carrera medida: el
  // vigilante revisa cada 2 s, y su tick podía caer justo entre `gps.parar()`
  // y el desmontaje del efecto — veía el servicio detenido y lo REARRANCABA.
  // Resultado: un servicio huérfano reportando para nadie, con la sesión ya
  // borrada del disco ("sin sesión guardada" ×38 en un teléfono real). Un
  // booleano en un ref le gana a la carrera porque se lee en el momento, no
  // al armar el efecto.
  const saliendo = React.useRef(false);
  const ultimoRearranque = React.useRef(0);
  const avisadoSinPrimerPlano = React.useRef(false);
  React.useEffect(() => {
    // Fuera de ruta no hay nada que vigilar: el servicio está parado a
    // propósito y rearrancarlo sería emitir señal de alguien que no salió.
    if (!sesion || presencia === 'fuera') return;
    let vivo = true;
    const desde = Date.now();
    const mirar = async () => {
      // PRIMERO el cambio automático de presencia, antes de mirar el
      // servicio: si el vigía de la ausencia lo apagó ('fuera'), hay que
      // enterarse ANTES de la rama que rearranca servicios caídos.
      if (gps.diagnostico.presenciaAuto) {
        const auto = gps.diagnostico.presenciaAuto;
        gps.diagnostico.presenciaAuto = null;
        if (auto === 'fuera') saliendo.current = true;
        setPresencia(auto === 'ruta' ? 'ruta' : 'fuera');
        // Que el cliente también lo sepa: si no, al reconectar re-declaraba
        // la presencia vieja (barrido del 22/9).
        if (cliente.current) cliente.current.recordarPresencia(auto === 'ruta' ? 'ruta' : 'fuera');
        setAviso(auto === 'ruta'
          ? 'Te vimos en movimiento: volviste a ruta'
          : 'Ausente más de 2 horas: te sacamos de ruta');
      }
      // La tarea de fondo vio tres 401 seguidos y ya borró la sesión del
      // disco: acá se cierra la pantalla, igual que con `auth_error`.
      if (gps.diagnostico.sesionRechazada) {
        gps.diagnostico.sesionRechazada = false;
        terminarSesion();
        saliendo.current = true;
        // El socket de la sesión rechazada se cierra, y con él lo que el
        // cliente recordaba de ella (barrido del 22/9).
        if (cliente.current) cliente.current.salir();
        olvidarDeLaSesion();
        gps.limpiarSesion();
        setAviso(SESION_YA_NO_VALE);
        setSesion(null); setPresencia('fuera');
        return;
      }
      // Tres 403/409 seguidos: esta persona no reporta (cobrador, o el
      // relevo tomó la unidad). El servicio se apagó solo y NO se rearranca
      // hasta que el rol vuelva (`rolGps`); se dice por qué.
      if (gps.diagnostico.detenidoPor) {
        setAviso(`El GPS se apagó: ${gps.diagnostico.detenidoPor}`);
        setDiag({ ...gps.diagnostico });
        return;
      }
      // El servidor descartó el lote porque el reloj del teléfono está
      // adelantado: sin esto el chofer era invisible todo el turno y nadie
      // le decía por qué (REVISION-2026-09-10.md, C5).
      if (gps.diagnostico.relojAdelantadoSec) {
        setAviso(`El reloj del teléfono está ${Math.max(1, Math.round(gps.diagnostico.relojAdelantadoSec / 60))} min adelantado: ` +
          'el servidor no puede usar tus posiciones. Activa la fecha y hora automáticas en Ajustes.');
      }
      // Sin la notificación fija el GPS anda con la app en pantalla, pero
      // Android lo corta al apagarla. Lo único que lo arregla es que la app
      // pase por atrás y vuelva (ver el efecto de la cadencia): se le pide
      // al chofer, una vez por episodio.
      if (gps.diagnostico.sinPrimerPlano && !avisadoSinPrimerPlano.current) {
        avisadoSinPrimerPlano.current = true;
        setAviso('Tu GPS anda, pero se va a cortar cuando apagues la pantalla. '
          + 'Toca el botón de inicio de Android y vuelve a abrir la app para que quede fijo.');
      } else if (!gps.diagnostico.sinPrimerPlano && avisadoSinPrimerPlano.current) {
        avisadoSinPrimerPlano.current = false;
        setAviso(null);
      }
      const corriendo = await gps.estaCorriendo();
      if (!vivo || saliendo.current) return;
      // El relevo pudo llegar MIENTRAS se preguntaba: el motivo de parada se
      // mira de nuevo antes de rearrancar (sexta revisión, 17/11)
      if (gps.diagnostico.detenidoPor || gps.diagnostico.sesionRechazada) return;
      if (!corriendo) {
        gps.diagnostico.servicio = 'caído, rearrancando';
        gps.arrancar({ textoNotificacion: textoRef.current, intervalo: cadenciaAhora() }).catch(() => {});
      } else if (servicioMudo({ ahora: Date.now(), corriendo, primerPlano: AppState.currentState === 'active',
                                ultimaLectura: ultimaLectura.current, desde, ultimoRearranque: ultimoRearranque.current })) {
        // Android dice que corre, pero hace un minuto que no da ni una
        // lectura (H8 y H9). Se rearranca A LA FUERZA: parar y arrancar
        // preguntando primero «¿ya corre?» no hacía nada, porque Android
        // contestaba que sí (ronda 3, paso 2.5: «corriendo», nada enviado
        // hace 412 s).
        const repetido = ultimoRearranque.current > 0;
        ultimoRearranque.current = Date.now();
        // Si ya se había rearrancado y sigue mudo, rearrancar no alcanza: el
        // JavaScript de la pantalla quedó desanotado en expo-task-manager
        // (vigilante.js). Lo único que lo cura es un proceso nuevo, y eso no
        // se puede pedir desde acá: se le dice al chofer. NO se recarga el
        // JavaScript: se probó el 26/11 y deja al servicio de tareas de Expo
        // con el contexto muerto, y el próximo arranque del GPS revienta
        // (NullPointerException en SharedPreferences.getAll, CAMBIOS 38).
        if (repetido) {
          console.warn('[gps] mudo después de rearrancar');
          setAviso('El GPS no está dando tu ubicación. Cierra la app desde recientes, '
            + 'apaga la pantalla un minuto y vuelve a abrirla.');
        } else {
          console.warn('[gps] mudo: se rearranca');
          gps.rearrancar({ textoNotificacion: textoRef.current }).catch(() => {});
        }
      } else if (gps.diagnostico.servicio !== 'corriendo' && gps.diagnostico.servicio !== 'no arrancó') {
        // «No arrancó» se queda a la vista aunque Android diga que corre:
        // en la cuarta ronda ese «corriendo» tapaba que cada arranque se
        // estaba rechazando
        gps.diagnostico.servicio = 'corriendo';
      }
      setDiag({ ...gps.diagnostico });
    };
    mirar();
    const t = setInterval(mirar, 2000);
    return () => { vivo = false; clearInterval(t); };
  }, [sesion, presencia]);

  // ── ¿Android le va a cortar la red con la pantalla apagada? ─
  //
  // Es la condición número uno de todas, y la única que no se arregla desde
  // el código: con la app bajo "optimización de batería", Doze le corta la
  // red al servicio de fondo y las posiciones salen en ventanas de minutos
  // —o no salen—. Se le pidió a cada chofer que la saque, y no alcanza:
  // en un teléfono con la batería "sin restricción" según su dueño, el GPS
  // se calló a los 4 minutos de bloquear. Así que se le PREGUNTA a Android,
  // que es el único que lo sabe seguro, y si está activa se dice en rojo con
  // el atajo a la pantalla donde se apaga. Se vuelve a preguntar cada vez
  // que la app vuelve al frente: es justo cuando el chofer vuelve de ajustes.
  React.useEffect(() => {
    if (!sesion) return;
    const preguntar = () => Battery.isBatteryOptimizationEnabledAsync()
      .then(v => { gps.diagnostico.bateriaOptimizada = !!v; })
      .catch(() => {});
    preguntar();
    const sub = AppState.addEventListener('change', (e) => { if (e === 'active') preguntar(); });
    return () => sub.remove();
  }, [sesion]);

  // ── La bitácora del GPS: la app se abrió ────────────────────
  // Sólo con una pantalla de verdad: Android también carga este archivo cuando
  // levanta la app sola, atrás, y eso es justo lo que la bitácora cuenta.
  React.useEffect(() => {
    const abierta = () => gps.anotarApertura().catch(() => {});
    if (AppState.currentState === 'active') abierta();
    const sub = AppState.addEventListener('change', (e) => { if (e === 'active') abierta(); });
    return () => sub.remove();
  }, []);

  // ── Los permisos, al entrar ─────────────────────────────────
  //
  // Se pedían recién al deslizar SALIR A RUTA: la ubicación, después las
  // notificaciones con la primera brecha, y la batería como un aviso rojo.
  // En el teléfono se sentía como que la app no los pedía (pruebas del 27/11:
  // en el Redmi el chofer fue a Ajustes a mano; en el Poco le saltaron los
  // tres al arrancar). Ahora van al entrar, como en cualquier app, una vez
  // por persona y apertura. Salir a ruta los sigue revisando (por si los
  // quitó), sin repetir diálogos: `gps.pedirPermisos` responde a los dos con
  // la misma pregunta. El cobrador no manda su ubicación: a él sólo las
  // notificaciones.
  const pedidoAlEntrar = React.useRef(null);
  // Ya se preguntó todo: recién ahí puede salir la ayuda de la puerta
  const [permisosPedidos, setPermisosPedidos] = React.useState(null);
  const presenciaRef = React.useRef(presencia);
  presenciaRef.current = presencia;
  React.useEffect(() => {
    if (!sesion || pedidoAlEntrar.current === sesion.unitId) return;
    pedidoAlEntrar.current = sesion.unitId;
    const chofer = sesion.role !== 'collector';
    (async () => {
      if (chofer) await gps.pedirPermisos().catch(() => null);
      await pedirPermisoNotificaciones().catch(() => false);
      if (!chofer) return;
      const optimizada = await Battery.isBatteryOptimizationEnabledAsync().catch(() => null);
      if (optimizada === true) {
        gps.diagnostico.bateriaOptimizada = true;
        // La hoja, sólo en la puerta: si retomó el turno solo, puede estar
        // manejando, y ahí alcanza con la tarjeta
        if (presenciaRef.current === 'fuera') setHojaTelefono('bateria');
      }
      mirarTelefono();
      setPermisosPedidos(sesion.unitId);
    })();
  }, [sesion?.unitId]);

  // ── Actualizaciones sin reinstalar (PENDIENTES 0.11) ────────
  // El módulo pregunta solo al arrancar (y no lo espera: con mala señal el
  // arranque no se cuelga). Además se pregunta al volver al frente, cada
  // media hora como mucho, y se baja en silencio.
  //
  // Y se APLICA en el próximo arranque en frío, nunca recargando la app
  // abierta. Recargar (`reloadAsync` de expo-updates) crea un JavaScript nuevo en el MISMO
  // proceso, y el servicio de tareas de Expo (un singleton,
  // `TaskManagerPackage.mTaskService`) se queda con una referencia débil al
  // contexto del JavaScript viejo: cuando ése muere, registrar la tarea del
  // GPS revienta (NullPointerException en `SharedPreferences.getAll()`, visto
  // en el Redmi el 26/11) y el chofer sale a ruta sin GPS hasta que el
  // proceso muera. `sePuedeAplicar` (actualizacion.js) queda para cuando una
  // APK nueva traiga ese arreglo de Expo (CAMBIOS 38).
  const preguntadoEn = React.useRef(0);
  React.useEffect(() => {
    if (!Updates.isEnabled) return;            // Expo Go, desarrollo
    let pendiente = false;
    const mirar = async (alVolver) => {
      try {
        if (!pendiente && tocaPreguntar(preguntadoEn.current, Date.now())) {
          preguntadoEn.current = Date.now();
          const hay = await Updates.checkForUpdateAsync();
          // La vuelta atrás (publicar-arreglo → VOLVER ATRÁS) llega como
          // `isRollBackToEmbedded`, no como `isNew`: sin esto no se aplicaba
          // por acá sino en el próximo arranque en frío, esté en ruta o no
          // (revisión integral del 04/11)
          if (hay.isAvailable || hay.isRollBackToEmbedded) {
            const r = await Updates.fetchUpdateAsync();
            pendiente = !!(r.isNew || r.isRollBackToEmbedded);
          }
        }
        // Bajada: queda lista para el próximo arranque en frío. No se
        // recarga acá (ver arriba).
        void pendiente;
      } catch {}                                 // sin red: la próxima vez
    };
    mirar(false);
    const sub = AppState.addEventListener('change', (e) => { if (e === 'active') mirar(true); });
    return () => sub.remove();
  }, []);

  // ── Cadencia según la pantalla ──────────────────────────────
  // Con la pantalla apagada el chofer no mira el HUD: la posición ya solo
  // sirve para la brecha de los demás, y 10 s alcanzan. Baja mucho el gasto.
  //
  // OJO CON ESTO, que ya se rompió una vez: `cambiarCadencia` reinicia el
  // servicio de ubicación —expo-location no deja cambiarle el intervalo ni
  // el texto a una tarea en curso—, así que solo puede llamarse cuando
  // cambia algo de verdad. La versión anterior lo colgaba de la brecha, que
  // cambia cada 3 segundos: reiniciaba el GPS cada 3 segundos y quemaba
  // batería, que es exactamente lo que este build viene a medir.
  //
  React.useEffect(() => {
    if (!sesion || presencia === 'fuera') return;
    const sub = AppState.addEventListener('change', (estado) => {
      const activo = estado === 'active';
      // El GPS arrancó SIN la notificación fija porque expo-location creía
      // que la app estaba atrás (H8 y H9, `empezarLecturas`). Recién al
      // volver al frente la marca de expo-location se prende: ése es el
      // momento de rearrancar con la notificación, para que siga con la
      // pantalla apagada.
      if (activo && gps.diagnostico.sinPrimerPlano) {
        gps.rearrancar({ textoNotificacion: textoRef.current }).catch(() => {});
        return;
      }
      gps.cambiarCadencia(
        activo ? gps.CADENCIA_PANTALLA_ENCENDIDA : gps.CADENCIA_PANTALLA_APAGADA,
        textoRef.current,
      ).catch(() => {});
    });
    return () => sub.remove();
  }, [sesion, presencia]);

  // La notificación permanente lleva la brecha, pero solo se refresca cuando
  // la app pasa a segundo plano (arriba) — que es justo cuando el chofer va a
  // mirarla. Ponerla al día en vivo pide otro camino: una notificación
  // aparte con expo-notifications, para no tocar el servicio de ubicación.
  // Queda pendiente y anotado en el README.

  // El botón ATRÁS de Android navega antes de salir: desde el mapa o el chat
  // vuelve a la ruta, y recién desde la ruta sale de la app. Sin esto, atrás
  // cerraba la app desde cualquier pantalla — y el que está mirando el mapa
  // no quiere irse de la app, quiere volver.
  //
  // OJO CON DÓNDE VIVE ESTE HOOK. Tiene que estar ANTES del `return` temprano
  // de la pantalla de entrar: un hook después de un return condicional hace
  // que el componente rinda 22 hooks sin sesión y 23 con sesión, y React
  // corta con "Rendered more hooks than during the previous render" justo al
  // entrar. Pasó en un teléfono real.
  //
  // (El mapa suelto registra SU propio manejador, más nuevo que éste, así que
  // Android le pregunta primero: atrás ahí bloquea el mapa, no navega.)
  React.useEffect(() => {
    if (!sesion || pantalla === 'ruta') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setPantalla('ruta');
      return true;
    });
    return () => sub.remove();
  }, [sesion, pantalla]);

  if (!sesion) return (
    <>
      <Entrar servidor={SERVIDOR} aviso={aviso} central={centralGuardada} onEntrar={async (s) => {
        // La sesión nueva es dueña ANTES de guardarse: una limpieza de la
        // anterior que todavía corre ve la generación cambiada y se frena
        const gen = empezarSesion();
        await guardarClave(gps.LLAVE_SESION, JSON.stringify(s)).catch(() => {});
        if (generacion.current !== gen) return;
        entrarConSesion(s, gen);
      }} clienteRef={cliente} />
      {presentacion}
    </>
  );

  const irA = (p) => {
    setPantalla(p);
    if (p === 'chat') marcarVisto(canal);
  };
  const marcarVisto = (cual) =>
    setVistoHasta(v => ({ ...v, [cual]: Date.now() }));

  const noLeidos = {
    grupo: sinLeer(mensajes, 'grupo', vistoHasta.grupo),
    directo: sinLeer(mensajes, 'directo', vistoHasta.directo),
    personal: sinLeer(mensajes, 'personal', vistoHasta.personal),
  };

  // ¿El servidor ya me confirmó sobre el trazado? Es SU palabra, no la mía:
  // viaja en el estado que él emite. Mientras no, la pantalla dice "yendo".
  const miVehiculo = sesion.vehicleId || sesion.unitId;
  const enRutaConfirmada = !!(estado && estado.units &&
    estado.units.find(u => u.unitId === miVehiculo && u.enRuta !== false));

  const comun = {
    conectado, aviso, diag, pantalla, noLeidos, marca, presencia,
    rol: sesion?.role || 'driver',
    onIr: irA,
    onSalir: async () => {
      // Lo primero: nada que esté por declararse (el AUSENTE con DESHACER)
      // puede tocar la presencia ni el GPS mientras se cierra la sesión
      terminarSesion();
      // El orden importa: primero se le avisa al vigilante, DESPUÉS se para
      // el servicio. Al revés, un tick del vigilante en medio lo rearrancaba.
      saliendo.current = true;
      // El GPS se para ANTES del «fuera» (ver `cambiarPresencia`, H11 y
      // H12): si no, un lote de la tarea de fondo tomado mientras se
      // esperaba al servidor devolvía la combi al mapa, en ruta o AUSENTE, y
      // quedaba ahí en SIN SEÑAL con la sesión ya cerrada.
      try { await guardarClave(gps.LLAVE_PRESENCIA, null); } catch {}
      await gps.parar();
      // Que la unidad se vaya del mapa en el acto, no a los 3 min del olvido.
      // Se ESPERA (con reintento por HTTP): sin señal en ese instante el
      // «fuera» se perdía y la combi quedaba en el mapa hasta el olvido.
      try { await cliente.current.marcarPresencia('fuera'); } catch {}
      setPresencia('fuera');
      await guardarClave(gps.LLAVE_SESION, null).catch(() => {});
      // Nada de esta sesión sobrevive: ni la cola de posiciones (el relevo
      // con el mismo teléfono las mandaba con el token del siguiente), ni el
      // flag de grabación, ni el diagnóstico.
      gps.limpiarSesion();
      // Y el token deja de valer en el servidor, no sólo en este teléfono
      try { await cliente.current.cerrarSesion(); } catch {}
      cliente.current.salir();
      olvidarDeLaSesion();
      setSesion(null);
    },
  };

  // Las hojas del teléfono (permiso, GPS, batería). Con el Perfil abierto las
  // dibuja él: es un Modal y taparía a las de acá.
  const cerrarHojaDelTelefono = divulgacion ? () => divulgacion.responder(false)
    : hojaTelefono ? () => setHojaTelefono(null) : null;
  const hojasDelTelefono = cerrarHojaDelTelefono && (
    <HojasDelTelefono cual={divulgacion ? 'pedir' : hojaTelefono} onCerrar={cerrarHojaDelTelefono}
      onSi={() => divulgacion && divulgacion.responder(true)}
      onPrender={prenderGps}
      yaFue={bateriaIntentada}
      onIr={() => { setHojaTelefono(null); setBateriaIntentada(true); abrirBateriaDeLaApp(); }}
      onLista={() => { setHojaTelefono(null); abrirListaDeBateria(); }} />
  );

  // Las dos pantallas viven a la vez dentro del carrusel. Antes se devolvía
  // una U otra, y por eso el deslizamiento se sentía tosco: no había nada
  // que se moviera con el dedo, solo un cambio de golpe al soltar. Además,
  // montadas las dos, el chat no pierde el scroll ni el texto a medio
  // escribir cada vez que el chofer mira la brecha.
  return (
    <>
    <Carrusel pantalla={pantalla} onIr={irA}>
      <Mapa {...comun} estado={estado} geometria={geometria}
        yo={cliente.current?.sesion} activo={pantalla === 'mapa'} />
      <Ruta {...comun} hud={hud} reporta={reporta} avisoCombi={avisoCombi}
        avisoApp={avisoDeApp(sesion && sesion.app, APP)}
        confirmada={enRutaConfirmada}
        onPresencia={cambiarPresencia}
        faltaPuerta={faltaPuerta}
        onNoManejo={noEstoyManejando}
        avisoSalida={avisoSalida}
        sosVisto={sosVisto}
        onSosVistoCerrar={() => { if (sosVisto) sosVistosCerrados.current.add(sosVisto.sosId); setSosVisto(null); }}
        onAvisoSalidaVisto={() => setAvisoSalida(null)}
        combis={combis}
        miCombi={sesion?.vehicleId || null}
        miNombre={sesion?.driverName || null}
        onElegirCombi={elegirCombi}
        onSalirARuta={salirARuta}
        pedirRelevo={pedirRelevo}
        onConfirmarRelevo={confirmarRelevo}
        onCancelarRelevo={() => setPedirRelevo(null)}
        yo={cliente.current?.miUnidad ? cliente.current.miUnidad() : null}
        onTrafico={(activo) => cliente.current.marcarTrafico(activo)}
        onSos={async () => {
          const pos = posicionParaSos();
          const r = await cliente.current.mandarSos(pos);
          // Si no salió, el panel para pedir ayuda por teléfono; si salió
          // (un reintento), se va
          if (r && r.ok) setSosSinRed(null);
          else setSosSinRed({ en: Date.now(), pos: pos && Number.isFinite(pos.lat) ? pos : null });
          return r;
        }}
        sosSinRed={sosSinRed}
        central={sesion?.central || null}
        serenazgo={sesion?.serenazgo || null}
        onSosSinRedCerrar={() => setSosSinRed(null)}
        tipificarSos={tipificarSos}
        onTipoSos={async (tipo) => {
          // El diálogo se cierra en el acto: el chofer está en una
          // emergencia y no espera a nadie. Pero si el tipo NO salió, se le
          // dice, porque de eso depende que salga una ambulancia o una grúa.
          // Antes se descartaba el retorno y el diálogo se cerraba igual
          // (REVISION-2026-09-10.md, C8).
          setTipificarSos(false);
          if (!tipo) return;
          const r = await cliente.current.marcarTipoSos(tipo);
          if (r === 'sin-sos') setAviso('No hay ninguna emergencia tuya abierta para calificar');
          else if (r) setAviso('SOS ENVIADO. El tipo no salió: escribe por el chat si es ambulancia o grúa');
        }}
        falta={falta} gpsListo={telefono.gps === null || telefono.permiso === null ? null : telefono.gps && telefono.permiso}
        onArreglar={arreglar}
        ayudaSola={!!sesion && permisosPedidos === sesion.unitId && !hojaTelefono && !divulgacion && !verPerfil}
        onPerfil={() => setVerPerfil(true)} />
      <Chat {...comun}
        mensajes={hilo(mensajes, canal)}
        canal={canal}
        onCanal={(cual) => { setCanal(cual); marcarVisto(cual); }}
        onEnviar={(texto) => {
          // El mensaje entra al hilo sólo por el eco del servidor, así que
          // sin socket no pasa NADA: ni burbuja, ni error. Antes el retorno
          // se descartaba (C10).
          if (!cliente.current.mandarChat(texto, { privado: canal === 'directo', personal: canal === 'personal' })) {
            setAviso('Sin conexión: el mensaje no salió, prueba de nuevo');
            return false;
          }
          return true;
        }}
        onReportar={(m, motivo) => {
          if (!cliente.current.mandarChat(textoDeReporte(m, motivo), { personal: true })) {
            setAviso('Sin conexión: el reporte no salió, prueba de nuevo');
            return false;
          }
          return true;
        }}
        onVoz={(data, duration) => {
          // Ídem la nota de voz, que es peor: el chofer graba cuarenta
          // segundos, suelta, y no pasa nada.
          const r = cliente.current.mandarVoz({ data, duration, privado: canal === 'directo', personal: canal === 'personal' });
          if (r === 'muy-larga') setAviso('La nota es muy larga y no salió: graba una más corta');
          else if (r === 'sin-conexion') setAviso('Sin conexión: la nota no salió, prueba de nuevo');
          else if (r) setAviso('Eso no es una nota de voz');
          // Y se devuelve: `Grabar` y `Camara` lo muestran al lado del botón,
          // que es donde está mirando el que mandó (barrido del 22/9).
          return r;
        }}
        onFoto={(data) => {
          // Si no salió, se dice por qué. Antes la pantalla ignoraba el
          // retorno y una foto pesada o sin conexión se perdía en silencio.
          const r = cliente.current.mandarFoto({ data, privado: canal === 'directo', personal: canal === 'personal' });
          if (r === 'muy-pesada') setAviso('La foto pesa demasiado y no salió: sácala de más lejos');
          else if (r === 'sin-conexion') setAviso('Sin conexión: la foto no salió, prueba de nuevo');
          else if (r) setAviso('Eso no es una foto');
          return r;
        }} />
    </Carrusel>
    {/* Fuera del carrusel: el perfil no es una página más, es un alto */}
    {verPerfil && (
      <Perfil sesion={sesion} diag={diag} telefono={telefono} falta={falta} onArreglar={arreglar} enRuta={presencia === 'ruta' || presencia === 'ausente'}
        onVerUbicacion={() => setHojaTelefono('ubicacion')}
        encima={hojasDelTelefono} onAtrasEncima={cerrarHojaDelTelefono}
        onCerrar={() => setVerPerfil(false)}
        onCerrarTodo={() => { setVerPerfil(false); comun.onSalir(); }} />
    )}
    {!verPerfil && hojasDelTelefono}
    {presentacion}
    </>
  );
}

// ═══════════════════════════════════════════════════════════════
// Las dos pantallas, una al lado de la otra, corriéndose con el dedo.
//
// La barra de abajo sigue estando: esto es el atajo, no el único camino.
//
// Dos cosas que no son obvias y que sostienen todo lo demás:
//
// 1. `onMoveShouldSetPanResponder` y NO la versión `...Capture`. Esa
//    diferencia de una palabra es la que protege al SOS: sin capturar, el
//    hijo reclama el gesto primero. El SOS es hijo de acá, también se desliza
//    en horizontal, y si esta capa le robara el dedo el chofer creería que
//    pidió ayuda sin haberla pedido.
// 2. `useNativeDriver: true`. La animación corre en el hilo nativo, así que
//    sigue fluida aunque el JavaScript esté ocupado — y acá el JavaScript
//    está ocupado seguido: cada 3 segundos entra una posición y se recalcula
//    la brecha. Con el driver de JS, el deslizamiento se trababa justo
//    cuando llegaba el estado.
//
// La cuenta de cuánto se corre y a dónde se acomoda está en `gestos.js`, que
// se prueba en Node. Acá solo se dibuja.
function Carrusel({ pantalla, onIr, children }) {
  const { ancho } = useVentana();
  // Con «quitar animaciones», la pantalla cambia en el acto en vez de
  // deslizarse con resorte. El arrastre con el dedo sigue igual: es directo.
  const menosMovimiento = usarMenosMovimiento();
  const menosRef = React.useRef(menosMovimiento);
  menosRef.current = menosMovimiento;
  const llevarA = (destino) => {
    if (menosRef.current) { x.setValue(destino); return; }
    Animated.spring(x, { toValue: destino, useNativeDriver: true, bounciness: 0, speed: 14 }).start();
  };
  const indice = Math.max(0, PANTALLAS.indexOf(pantalla));
  const x = React.useRef(new Animated.Value(0)).current;
  const indiceRef = React.useRef(indice);
  indiceRef.current = indice;

  // Cuando se cambia de pantalla con la barra —no con el dedo— igual se
  // desliza. Que el mismo destino se vea igual sin importar cómo se llegó es
  // lo que hace que la app se sienta de una pieza.
  React.useEffect(() => { llevarA(-indice * ancho); }, [indice, ancho]);

  const pan = React.useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, g) => esHorizontal(g),
    onPanResponderMove: (_, g) => x.setValue(desplazamiento(indiceRef.current, g.dx, ancho)),
    onPanResponderRelease: (_, g) => {
      const destino = indiceDestino(indiceRef.current, g, ancho);
      llevarA(-destino * ancho);
      if (destino !== indiceRef.current) onIr(PANTALLAS[destino]);
    },
    // Si el gesto se cancela —una llamada entrante, el sistema tomando el
    // borde—, la pantalla no puede quedar a mitad de camino.
    onPanResponderTerminate: () => llevarA(-indiceRef.current * ancho),
  }), [ancho, onIr]);

  return (
    <Animated.View
      style={{ flex: 1, flexDirection: 'row', width: ancho * PANTALLAS.length,
               transform: [{ translateX: x }] }}
      {...pan.panHandlers}>
      {React.Children.map(children, (hijo) => <View style={{ width: ancho }}>{hijo}</View>)}
    </Animated.View>
  );
}

// El ancho de la ventana, que cambia al girar el teléfono. Con un ancho fijo
// tomado al arrancar, girarlo dejaba el carrusel a medio camino para siempre.
function useVentana() {
  const [medida, setMedida] = React.useState(() => Dimensions.get('window'));
  React.useEffect(() => {
    const sub = Dimensions.addEventListener('change', ({ window }) => setMedida(window));
    return () => sub.remove();
  }, []);
  return { ancho: medida.width, alto: medida.height };
}

// ═══════════════════════════════════════════════════════════════
// Google Play pide que la política se pueda abrir desde adentro de la app, no
// solo desde la ficha de la tienda. Es la misma página pública de siempre.
const verPrivacidad = () => Linking.openURL(SERVIDOR + '/privacidad').catch(() => {});

function Entrar({ servidor, aviso, central, onEntrar, clienteRef }) {
  const { s, C } = usarTema();
  const [usuario, setUsuario] = React.useState('');
  const [clave, setClave] = React.useState('');
  const [verClave, setVerClave] = React.useState(false);
  const [cargando, setCargando] = React.useState(false);
  const [error, setError] = React.useState(null);
  const margen = margenes(useSafeAreaInsets());

  const enviar = async () => {
    setError(null); setCargando(true);
    try {
      onEntrar(await clienteRef.current.entrar(usuario.trim(), clave, APP));
    } catch (e) {
      // El mensaje del servidor ya dice el intento y cuántos quedan: se
      // muestra tal cual en vez de inventar uno genérico.
      setError(e.status ? e.message : 'No se pudo conectar con el servidor');
      setCargando(false);
    }
  };

  return (
    <View style={[s.pantalla, margen]}>
      <BarraDeEstado />
      <Text style={s.tituloChico}>CONTROL DE RUTA</Text>
      <Text style={s.subtitulo}>Ingresa con el usuario que te dio tu empresa</Text>

      <Text style={s.rotulo}>USUARIO</Text>
      <TextInput style={s.campo} value={usuario} onChangeText={setUsuario}
        autoCapitalize="characters" autoCorrect={false} placeholder="M-12"
        placeholderTextColor={C.tenue} />
      <Text style={s.rotulo}>CONTRASEÑA</Text>
      {/* El ojo existe porque escribir a ciegas una clave que te dieron en un
          papel, con el teclado de un celular y a veces con guantes, termina
          en tres intentos fallidos y una llamada a Despacho. Arranca tapada:
          el chofer entra con gente adelante. */}
      <View style={s.campoConBoton}>
        {/* El campo es SIEMPRE de contraseña, también con VER. Cuando VER
            lo destapaba, el teclado de Android sugería palabras y APRENDÍA la
            clave (ronda 4, paso P.2), y pedirle el teclado de «clave a la
            vista» no alcanzó: el de Xiaomi siguió sugiriendo (ronda 5, paso
            8.3). Ahora VER muestra lo escrito en una línea aparte, debajo, y
            el teclado nunca recibe la clave como texto común. */}
        <TextInput style={[s.campo, s.campoSinBorde]} value={clave} onChangeText={(v) => setClave(sinEspacios(v))}
          secureTextEntry autoCapitalize="none" autoCorrect={false}
          spellCheck={false} autoComplete="password" importantForAutofill="yes"
          placeholderTextColor={C.tenue} onSubmitEditing={enviar} />
        <Pressable onPress={() => setVerClave(v => !v)} hitSlop={12} style={s.ojo}>
          <Text style={s.ojoTexto}>{verClave ? 'OCULTAR' : 'VER'}</Text>
        </Pressable>
      </View>
      {verClave && (
        <Text style={s.claveVista} selectable={false}>{clave ? clave : 'Todavía no escribiste nada'}</Text>
      )}

      {(error || aviso) && <Text style={s.error}>{error || aviso}</Text>}

      <Pressable style={[s.boton, cargando && { opacity: 0.6 }]} onPress={enviar} disabled={cargando}>
        {cargando ? <ActivityIndicator color={C.sobreBrillante} /> : <Text style={s.botonTexto}>INGRESAR</Text>}
      </Pressable>
      {/* Sin sesión no hay SOS (el servidor no sabe quién lo pide), pero
          la central sí atiende el teléfono. Es sólo una llamada: no dispara
          ninguna alarma, así que no necesita el deslizar del SOS. */}
      {central && (
        <Pressable onPress={() => Linking.openURL(`tel:${central}`).catch(() => {})}
          style={s.emergenciaSinSesion} hitSlop={8}>
          <Text style={s.emergenciaSinSesionTexto}>¿EMERGENCIA? LLAMAR A LA CENTRAL · {central}</Text>
        </Pressable>
      )}
      <Pressable onPress={verPrivacidad} accessibilityRole="link" hitSlop={8} style={s.privacidad}>
        <Text style={s.privacidadTexto}>Política de privacidad</Text>
      </Pressable>
      <Text style={s.pie}>{servidor}{APP.versionCode ? ` · app ${APP.version} (${APP.versionCode})` : ''}</Text>
    </View>
  );
}

// ═══════════════════════════════════════════════════════════════
// Lo que está haciendo el GPS, renglón por renglón. Sólo en Perfil ▸ Soporte
// técnico: al que maneja se le dice en una frase (`avisoDeGps`, faltas.js).
function DiagnosticoGps({ diag }) {
  const { s, C } = usarTema();
  return (<>
    {/* Qué está haciendo el GPS. Está a la vista a propósito mientras se
        mide en la calle: "no aparece en el mapa" no distingue entre el GPS
        que no dispara, el envío que falla y el servidor que rechaza. */}
    {/* El estado del SERVICIO va primero. Sin él, "enviadas 0 · fallidas 0"
        no distingue entre "todavía no llegó la primera posición" y "el
        servicio ni siquiera está corriendo", y esa ambigüedad ya costó una
        sesión entera de diagnóstico. */}
    <Text style={[s.diagnostico, diag.servicio !== 'corriendo' && { color: C.rojoTexto }]}>
      Servicio de GPS: {diag.servicio}
    </Text>
    {/* Lo que Android le entrega a la app, antes de mandar nada. Es lo que
        distingue «el servicio corre pero no da posiciones» de «da
        posiciones y no salen» (H8 y H9: «corriendo» con nada enviado). */}
    <Text style={s.diagnostico}>
      Lecturas del GPS {diag.lecturas || 0}
      {diag.ultimaLectura ? ` · última hace ${Math.round((Date.now() - diag.ultimaLectura) / 1000)}s` : ' · todavía ninguna'}
      {diag.repetidas > 0 ? ` · ${diag.repetidas} repetidas` : ''}
      {diag.rearranques > 0 ? ` · rearrancado ${diag.rearranques} ${diag.rearranques === 1 ? 'vez' : 'veces'}` : ''}
    </Text>
    {!!diag.errorServicio && (
      <Text style={[s.diagnostico, { color: diag.sinPrimerPlano ? C.ambarTexto : C.rojoTexto }]}>
        {diag.sinPrimerPlano ? 'Aviso' : 'Error'} del servicio: {diag.errorServicio}
      </Text>
    )}
    {/* Lo que Android va a hacer con la red apenas se apague la pantalla.
        Va arriba de los contadores porque los explica: con esto activo,
        "enviando hace 300s" no es un bug de la app. Tocar lleva a la
        pantalla del sistema donde se apaga. */}
    {diag.bateriaOptimizada === true && (
      <Pressable onPress={abrirBateriaDeLaApp}>
        <Text style={[s.diagnostico, { color: C.rojoTexto }]}>
          BATERÍA: optimización ACTIVA — Android corta la red con la pantalla apagada. Toca acá y pon esta app en «Sin restricciones»
        </Text>
      </Pressable>
    )}
    <Text style={s.diagnostico}>
      GPS enviadas {diag.enviadas} · fallidas {diag.fallidas}
      {diag.rechazadas > 0 ? ` · ${diag.rechazadas} no usadas` : ''}
      {diag.enEspera > 0 ? ` · ${diag.enEspera} esperando` : ''}
      {diag.ultimoEnvio ? ` · último hace ${Math.round((Date.now() - diag.ultimoEnvio) / 1000)}s` : ' · todavía ninguna'}
      {/* Un envío en vuelo que envejece es un envío colgado: es lo que
          hay que ver cuando "último hace" crece y no hay ningún error. */}
      {diag.enVueloDesde ? ` · enviando hace ${Math.round((Date.now() - diag.enVueloDesde) / 1000)}s` : ''}
    </Text>
    {/* Por qué no se usó ninguna. El caso real: la web abierta y la app en
        el teléfono reportando la misma combi, cada una con su reloj — sin
        esto son ceros sin explicación (REVISION-2026-09-10.md, C20). */}
    {diag.motivoNoUsadas && (
      <Text style={[s.diagnostico, { color: C.ambarTexto }]}>{diag.motivoNoUsadas}</Text>
    )}
    {/* Los motivos, con su cuenta. Es lo que dice DÓNDE está el problema:
        "sin red" es el teléfono, un HTTP 4xx es el servidor rechazando. */}
    {Object.keys(diag.motivos || {}).length > 0 && (
      <Text style={s.diagnostico}>
        {Object.entries(diag.motivos).map(([m, n]) => `${m} ×${n}`).join(' · ')}
      </Text>
    )}
    {/* Lo de arriba empieza de cero cuando Android cierra la app. Esto no:
        queda guardado en el teléfono (bitacora.js, 31/12). */}
    {gps.diagnostico.bitacora.length > 0 && (
      <Text selectable style={s.diagnostico}>
        Historial del GPS en este teléfono{'\n'}{gps.diagnostico.bitacora.join('\n')}
      </Text>
    )}
  </>);
}

function HojasDelTelefono({ cual, onCerrar, onSi, onPrender, onIr, onLista, yaFue }) {
  const { C } = usarTema();
  const quieto = usarMenosMovimiento();
  const abajo = margenBarra(useSafeAreaInsets()).paddingBottom;
  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onCerrar(); return true; });
    return () => sub.remove();
  }, [onCerrar]);
  const comun = { C, quieto, abajo };
  if (cual === 'gps') return <HojaGps {...comun} onPrender={onPrender} onCerrar={onCerrar} />;
  if (cual === 'bateria') return <HojaBateria {...comun} onIr={onIr} onLista={onLista} yaFue={yaFue} onCerrar={onCerrar} />;
  return <HojaUbicacion {...comun} pedir={cual === 'pedir'} onSi={onSi} onNo={onCerrar} />;
}

// La batería de ESTA app, directo (bateria.js)
function abrirBateriaDeLaApp() {
  const { Manufacturer, Brand } = Platform.constants || {};
  abrirBateria({
    marca: `${Manufacturer || ''} ${Brand || ''}`,
    paquete: Application.applicationId, nombre: Application.applicationName,
    lanzar: IntentLauncher.startActivityAsync,
    abrirFicha: () => Linking.openSettings(), abrirLista: abrirListaDeBateria,
  });
}
// El otro camino, por si en ese teléfono la ficha no alcanza: la lista
function abrirListaDeBateria() {
  return Linking.sendIntent('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS').catch(() => {});
}

// La sesión que dejó de valer: la cerraron desde otro teléfono, cambió la
// contraseña, la reseteó Despacho o vencieron los 30 días. El servidor lo
// dice con tres textos según por dónde se enteró la app («Sesión inválida o
// expirada», «Sesión cerrada», «Tu sesión terminó…»), y en el teléfono
// salían los tres, crudos, para lo mismo (pruebas en teléfono, H19 y H24).
// Para el chofer es una sola cosa y se dice una sola vez. Lo que no habla de
// la sesión (la cooperativa sin ruta cargada) pasa como viene.
const SESION_YA_NO_VALE = 'Tu sesión ya no vale: entra de nuevo';
function avisoDeSesionCerrada(e) {
  const texto = String(e || '');
  return !texto || /sesi[oó]n/i.test(texto) ? SESION_YA_NO_VALE : texto;
}

function ElegirCombi({ combis, miCombi, onElegir, corta, onConfirmando }) {
  const { s, C } = usarTema();
  const [confirmar, setConfirmar] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [eligiendo, setEligiendo] = React.useState(false);
  React.useEffect(() => { if (confirmar || error) onConfirmando?.(); }, [confirmar, error]);
  const elegir = async (c, confirmado = false) => {
    if (c.vehicleId === miCombi || eligiendo) return;
    if (c.estado === 'ocupada' && !confirmado) { setConfirmar(c); return; }
    setEligiendo(true); setError(null);
    const motivo = await onElegir(c.vehicleId, confirmado ? { vehicleId: c.vehicleId, quien: c.quien } : null);
    setEligiendo(false);
    if (motivo) setError(motivo); else setConfirmar(null);
  };
  return (
    <View>
      {!corta && <Text style={s.combiRotulo}>¿En qué combi sales?</Text>}
      {/* Lado a lado y corriéndose: con cinco o seis combis, una lista hacia
          abajo empujaba el reloj fuera de la pantalla */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} scrollEnabled={combis.length > 2}
        accessibilityRole="radiogroup" accessibilityLabel="¿En qué combi sales?"
        contentContainerStyle={{ flexGrow: 1, gap: 10 }}>
      {combis.map(c => {
        const elegida = c.vehicleId === miCombi;
        return (
          <Pressable key={c.vehicleId} onPress={() => elegir(c)} disabled={eligiendo}
            accessibilityRole="radio" accessibilityState={{ checked: elegida }}
            style={[s.combiFila, elegida && s.combiFilaElegida, corta && { paddingVertical: 4 }]}>
            <View style={{ flex: 1 }}>
              <Text style={s.combiCodigo}>{c.vehicleId}</Text>
              {!!c.label && <Text style={s.combiPlaca}>{c.label}</Text>}
              <Text numberOfLines={corta ? 1 : 2} style={[s.combiEstado, c.estado === 'ocupada' && { color: C.ambarTexto }]}>
                {/* El nombre, más fuerte que el resto: es lo que se busca
                    con la vista (pedido del probador, H21) */}
                {c.estado === 'ocupada'
                  ? <>La maneja <Text style={s.combiQuien}>{c.quien}</Text></>
                  : c.estado === 'tuya' ? 'La tienes tú' : 'Libre'}
              </Text>
            </View>
            <Bolita C={C} puesta={elegida} />
          </Pressable>
        );
      })}
      </ScrollView>
      {confirmar && (
        <View style={[s.combiConfirmar, { marginTop: 10 }]}>
          <Text style={s.combiConfirmarTexto}>
            {confirmar.vehicleId} la está manejando {confirmar.quien}. Si es un relevo, al salir a
            ruta la tomas tú y a {confirmar.quien} se le avisa.
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <Pressable onPress={() => elegir(confirmar, true)} style={s.combiRelevo} disabled={eligiendo}>
              <Text style={s.combiRelevoTexto}>Es un relevo</Text>
            </Pressable>
            <Pressable onPress={() => setConfirmar(null)} style={s.combiCancelar}>
              <Text style={s.combiCancelarTexto}>Cancelar</Text>
            </Pressable>
          </View>
        </View>
      )}
      {!!error && <Text style={s.avisoBarra}>{error}</Text>}
    </View>
  );
}

// Cuánto espera «¿SEGURO? TOCA DE NUEVO» antes de aceptar el segundo toque
const ARMA_SALIR_MS = 600;
// AUSENTE espera 5 s con DESHACER antes de avisar, como en la web (auditoría
// de UI, B3). En la APK se declaraba en el acto: un toque sin querer sacaba
// a la combi de la cadena y descartaba la vuelta (segunda revisión con
// ChatGPT, 17/11).
const DESHACER_AUSENTE_MS = 5000;

function Ruta({ hud, conectado, reporta, aviso, avisoSalida, onAvisoSalidaVisto, sosVisto, onSosVistoCerrar,
                sosSinRed, central, serenazgo, onSosSinRedCerrar, miNombre, avisoApp, diag, pantalla, noLeidos, marca,
                presencia: presenciaDeVerdad, confirmada, onPresencia, onIr, onSos,
                tipificarSos, onTipoSos, onPerfil, yo, onTrafico, rol,
                faltaPuerta, onNoManejo, combis, miCombi, onElegirCombi, avisoCombi,
                onSalirARuta, pedirRelevo, onConfirmarRelevo, onCancelarRelevo,
                falta, gpsListo, onArreglar, ayudaSola }) {
  const { s, C } = usarTema();
  const quieto = usarMenosMovimiento();
  const { alto } = useVentana();
  // ── El reloj marcador ───────────────────────────────────────────────
  // Desde que se lo aprieta hasta que sella la tarjeta, la puerta sigue a la
  // vista aunque la salida YA esté declarada: la animación no la demora. El
  // GPS arranca por detrás en el mismo momento que antes.
  const [marcando, setMarcando] = React.useState(false);
  // Un teléfono chico: se ahorra alto para que el reloj, o la brecha,
  // entren enteros sin correr la pantalla
  const corta = alto < 760;
  const presencia = marcando && presenciaDeVerdad === 'ruta' ? 'fuera' : presenciaDeVerdad;
  const marcarSalida = async () => {
    setMarcando(true);
    let salio = false;
    try { salio = (await onSalirARuta()) === true; }
    // No salió (falta un permiso, el GPS, o hay que confirmar el relevo).
    // Se mira lo que contestó y no `presencia`: la promesa puede volver
    // antes de que la pantalla se haya redibujado.
    finally { if (!salio) setMarcando(false); }
    return salio;
  };
  // Lo sacaron de ruta justo mientras sellaba: la puerta vuelve a empezar
  const veniaDe = React.useRef(presenciaDeVerdad);
  React.useEffect(() => {
    if (veniaDe.current === 'ruta' && presenciaDeVerdad !== 'ruta') setMarcando(false);
    veniaDe.current = presenciaDeVerdad;
  }, [presenciaDeVerdad]);
  const raiz = React.useRef(null), rollo = React.useRef(null), contenido = React.useRef(null);
  // Lo que hay que contestar aparece arriba de todo: que se vea
  const hayPregunta = !!pedirRelevo || faltaPuerta != null;
  React.useEffect(() => { if (hayPregunta) rollo.current?.scrollTo({ y: 0, animated: false }); }, [hayPregunta]);
  // La tarjeta del permiso ya lo dice, con su botón
  const avisoRepetido = falta === 'permiso' && /^Falta el permiso/.test(aviso || '');
  // ── La ayuda («?») ──────────────────────────────────────────────────
  const [ayuda, setAyuda] = React.useState(null);   // 'puerta' | 'ruta' | null
  const { marca: senalar, nodos } = usarMarcas();
  const [emergencias, setEmergencias] = React.useState(false);
  // Si cambia la pantalla por debajo, lo que señalaba ya no está
  React.useEffect(() => { setAyuda(null); }, [presencia, pantalla, faltaPuerta != null, !!sosSinRed, !!sosVisto, !!tipificarSos]);
  const primeraVez = ayudaSola && presencia === 'fuera' && rol !== 'collector' && pantalla === 'ruta' && faltaPuerta == null;
  React.useEffect(() => {
    if (!primeraVez) return;
    let vivo = true;
    const t = setTimeout(async () => {
      // Si no se puede leer, no se muestra: mejor ninguna que una cada vez
      const vista = await SecureStore.getItemAsync(LLAVE_AYUDA).catch(() => 'no se sabe');
      if (!vivo || vista) return;
      SecureStore.setItemAsync(LLAVE_AYUDA, '1').catch(() => {});
      setAyuda('puerta');
    }, 600);
    return () => { vivo = false; clearTimeout(t); };
  }, [primeraVez]);
  // ── Tráfico: lo que el servidor midió de MÍ, y lo que yo dije ───────
  // `yo.parado` es el hecho (N minutos sin avanzar por la ruta, lo mide el
  // servidor); `yo.trafico` es mi palabra. Cuando aparece el hecho y todavía
  // no dije nada, la app vibra UNA vez por episodio y ofrece confirmarlo de
  // un toque. No es un slider como el SOS: un tráfico en falso se apaga solo
  // al andar, y el chofer tiene una mano en el volante.
  const parado = !!yo?.parado, enTrafico = !!yo?.trafico;
  const desde = enTrafico ? yo?.traficoDesde : parado ? yo?.paradoDesde : null;
  const minTrabado = desde ? Math.max(0, Math.round((Date.now() - desde) / 60000)) : 0;
  const episodioAvisado = React.useRef(null);
  React.useEffect(() => {
    if (parado && !enTrafico && yo?.paradoDesde && episodioAvisado.current !== yo.paradoDesde) {
      episodioAvisado.current = yo.paradoDesde;
      vibrarSiSePuede(200);
    }
  }, [parado, enTrafico, yo?.paradoDesde]);
  const p = hud.principal, sec = hud.secundario;
  const color = colorEstado(C)[p.estado];
  // La pantalla termina en la barra de navegación de la app: el aire de abajo
  // lo pone ella, no ésta. Sumar los dos deja la línea divisoria flotando.
  const insets = useSafeAreaInsets();
  const margen = margenes(insets, { conBarra: true });
  // "Salir de ruta" pide un segundo toque: apretarlo sin querer a mitad de
  // vuelta te saca del mapa de todos. Un confirm de dos toques alcanza.
  const [confirmarSalida, setConfirmarSalida] = React.useState(false);
  React.useEffect(() => {
    if (!confirmarSalida) return;
    const t = setTimeout(() => setConfirmarSalida(false), 4000);
    return () => clearTimeout(t);
  }, [confirmarSalida]);
  // `ausenteEn`: cuándo se tocó AUSENTE. A los 5 s se declara; DESHACER lo
  // cancela sin mandarle nada al servidor. Salir de la pantalla lo cancela.
  const [ausenteEn, setAusenteEn] = React.useState(null);
  const [, setTicAusente] = React.useState(0);
  React.useEffect(() => {
    if (!ausenteEn) return;
    const reloj = setInterval(() => setTicAusente(n => n + 1), 250);
    const t = setTimeout(() => { setAusenteEn(null); onPresencia('ausente'); },
      Math.max(0, DESHACER_AUSENTE_MS - (Date.now() - ausenteEn)));
    return () => { clearInterval(reloj); clearTimeout(t); };
  }, [ausenteEn]);
  React.useEffect(() => { if (presencia !== 'ruta') setAusenteEn(null); }, [presencia]);
  // Un relevo (otro chofer tomó la unidad) cambia el rol y no la presencia:
  // el AUSENTE pendiente también se cancela
  React.useEffect(() => { if (reporta === false) setAusenteEn(null); }, [reporta]);
  const faltaAusente = ausenteEn ? Math.max(1, Math.ceil((DESHACER_AUSENTE_MS - (Date.now() - ausenteEn)) / 1000)) : 0;
  // Y el segundo toque cuenta recién a los 0,6 s: el primero arma al
  // instante y el botón cambia de función en el mismo lugar, así que un
  // rebote del dedo con la combi en marcha alcanzaba para salir. Despacho ya
  // arma así la baja (700 ms) y ATENDIDO (1200 ms) (auditoría de UI, N2).
  const armadoEn = React.useRef(0);

  // En la puerta el GPS no está prendido todavía, así que no llegan brechas
  // y la cuenta de siempre decía «○ SIN SEÑAL» a los 10 s: parecía que el
  // sistema estaba caído (sexta ronda, 10/12). Ahí no dice nada: si el GPS
  // está listo lo dice el reloj, y si falta algo, su tarjeta. SIN SEÑAL queda
  // para cuando falla de verdad (en ruta), y SIN CONEXIÓN para cuando no se
  // llega al servidor.
  const enLaPuertaSinGps = presencia === 'fuera' && rol !== 'collector';
  const chip = enLaPuertaSinGps
    ? (conectado ? null : { texto: '○ Sin conexión', color: C.ambarTexto })
    : hud.viejo ? { texto: `○ Sin señal · ${hud.hace}`, color: C.ambarTexto }
    : conectado ? { texto: '● En vivo', color: C.verdeTexto }
    : { texto: '○ Sin conexión', color: C.ambarTexto };
  const nombre = String(miNombre || '').trim();
  const cabecera = (
    <View style={s.barra}>
      <Marca marca={marca} tam={40} />
      {chip ? <Text style={[s.chip, { color: chip.color }]}>{chip.texto}</Text> : null}
      <View style={{ flex: 1 }} />
      <View ref={senalar('emergencias')} collapsable={false}>
        <Redondo C={C} icono="emergencia" tinta={C.rojoTexto} etiqueta="Teléfonos de emergencia"
          onPress={() => { setAyuda(null); setEmergencias(true); }} />
      </View>
      <Redondo C={C} letra="?" etiqueta="Ayuda de esta pantalla" onPress={() => setAyuda(presencia === 'fuera' && rol !== 'collector' ? 'puerta' : 'ruta')} />
      <View ref={senalar('perfil')} collapsable={false}>
        <Redondo C={C} letra={(nombre[0] || '·').toUpperCase()} lleno etiqueta="Perfil" onPress={onPerfil} />
      </View>
    </View>
  );
  const capaDeAyuda = (pasos) => emergencias ? (
    <HojaEmergencias C={C} quieto={quieto} central={central} serenazgo={serenazgo} onCerrar={() => setEmergencias(false)} />
  ) : ayuda && (
    <Ayuda C={C} pasos={pasos} nodos={nodos} raiz={raiz} scroll={rollo} contenido={contenido} quieto={quieto} margenes={insets} onCerrar={() => setAyuda(null)} />
  );
  // Lo del SOS va siempre abajo, en el mismo lugar en las tres caras
  const pieSos = (<>
    {sosSinRed && <SosSinRed fallo={sosSinRed} central={central} combi={miCombi} nombre={miNombre} onCerrar={onSosSinRedCerrar} />}
    {sosVisto && <SosVisto visto={sosVisto} onCerrar={onSosVistoCerrar} />}
    {tipificarSos && <TipoSos onElegir={onTipoSos} />}
  </>);

  // ── FUERA: la puerta. Recién entrado (o ya retirado): no se emite señal,
  // el mapa está vedado, el chat queda abierto. Salir a ruta es un gesto
  // deliberado: mantener apretado el reloj, para que no pase por accidente.
  //
  // El COBRADOR no pasa por la puerta. Está siempre «fuera» (no emite: la
  // posición de la combi la manda el chofer), y por eso quedaba encerrado
  // acá, sin brechas ni mapa, aunque la puerta misma le prometía «el chat,
  // el mapa y el SOS» y el manual dice que ve lo mismo que su chofer. Ve el
  // HUD de su combi, de acompañante, sin los botones del turno (revisión
  // del manual, 17/11).
  const avisoGps = avisoDeGps(diag);
  const acompanante = rol === 'collector';
  if (presencia === 'fuera' && !acompanante) {
    const hora = new Date().getHours();
    const saludo = hora < 12 ? 'Buenos días' : hora < 19 ? 'Buenas tardes' : 'Buenas noches';
    const mia = (combis || []).find(c => c.vehicleId === miCombi);
    return (
      <View ref={raiz} collapsable={false} style={[s.pantalla, margen]}>
        <BarraDeEstado />
        {cabecera}
        {/* Con scroll: en un teléfono chico, o con la letra grande, lo que
            no entra se corre en vez de encimarse. */}
        <ScrollView key="puerta" ref={rollo} style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} showsVerticalScrollIndicator={false}>
        <View ref={contenido} collapsable={false} style={s.puertaCuerpo}>
          {falta ? <Falta C={C} falta={falta} onArreglar={onArreglar} corta={corta} />
            : alto >= 700 && !!nombre && faltaPuerta == null && !pedirRelevo && (
              <Text style={s.saludo} numberOfLines={1}>{saludo}, <Text style={{ color: C.blanco, fontWeight: '700' }}>{nombre.split(/\s+/)[0]}</Text></Text>
            )}
          {/* «Te sacamos de ruta» cae justo en esta pantalla, y no se veía */}
          {!!aviso && !avisoRepetido && <Text style={[s.avisoBarra, { marginTop: 0 }]}>{aviso}</Text>}
          {avisoApp && avisoApp.grave && <Text style={[s.avisoBarra, { color: C.rojoTexto, marginTop: 0 }]}>{avisoApp.texto}</Text>}
          {/* ¿Ya estás manejando? (el vigía de la puerta). Fuerte y arriba del
              reloj que se olvidó: no es un aviso que se vaya solo — se va
              saliendo, o diciendo que no. */}
          {faltaPuerta != null && (
            <View style={s.vigiaPuerta} accessibilityLiveRegion="assertive">
              <Text style={s.vigiaTitulo}>¿Ya estás manejando?</Text>
              <Text style={s.vigiaTexto}>
                Tu combi no está en el mapa. Sales a ruta solo en {Math.ceil(faltaPuerta / 1000)} s.
              </Text>
              <Pressable onPress={onNoManejo} style={s.vigiaBoton} hitSlop={8}>
                <Text style={s.vigiaBotonTexto}>No estoy manejando</Text>
              </Pressable>
            </View>
          )}
          {/* Marcó en una combi que maneja otro: se confirma acá, nombrándolo,
              con o sin lista. Cancelar lo deja en la puerta. */}
          {pedirRelevo && (
            <View style={s.combiConfirmar}>
              <Text style={s.combiConfirmarTexto}>
                {pedirRelevo.vehicleId} la está manejando <Text style={s.combiQuien}>{pedirRelevo.quien}</Text>. Si
                es un relevo, la tomas tú y a {pedirRelevo.quien} se le avisa.
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                <Pressable onPress={onConfirmarRelevo} style={s.combiRelevo}>
                  <Text style={s.combiRelevoTexto}>Es un relevo</Text>
                </Pressable>
                <Pressable onPress={onCancelarRelevo} style={s.combiCancelar}>
                  <Text style={s.combiCancelarTexto}>Cancelar</Text>
                </Pressable>
              </View>
            </View>
          )}
          {/* El reloj ES el botón de salir a ruta (reloj.js) */}
          <View ref={senalar('reloj')} collapsable={false} style={{ flexGrow: 1, flexShrink: 1 }}>
            <RelojMarcador C={C} combi={miCombi || 'Sin combi'} gpsListo={gpsListo} quieto={quieto}
              salio={marcando && presenciaDeVerdad === 'ruta'}
              onDisparar={marcarSalida} onSellado={() => setMarcando(false)} />
          </View>
          {/* ¿En qué combi sales? Con más de una habilitada. Elegir una que
              maneja otro pide confirmar, nombrándolo: es un relevo, y se hace
              a propósito, no por un dedo que se corrió. */}
          {/* Mientras cuenta el vigía, no: con varias combis el aviso quedaba
              debajo de la lista, fuera de la pantalla de un teléfono chico. */}
          {(combis || []).length > 1 && faltaPuerta == null && !pedirRelevo && (
            <View ref={senalar('combis')} collapsable={false} pointerEvents={marcando ? 'none' : 'auto'}>
              <ElegirCombi corta={corta} onConfirmando={() => setTimeout(() => rollo.current?.scrollToEnd({ animated: !quieto }), 60)} combis={combis} miCombi={miCombi} onElegir={onElegirCombi} />
            </View>
          )}
          {/* Con UNA sola combi no hay lista, pero si la maneja otro hay que
              decirlo antes de marcar: salir en ella es un relevo (H16). */}
          {(combis || []).length <= 1 && faltaPuerta == null && !pedirRelevo && mia && mia.estado === 'ocupada' && (
            <Text style={[s.combiEstado, { color: C.ambarTexto, textAlign: 'center' }]}>
              {mia.vehicleId}: la maneja <Text style={s.combiQuien}>{mia.quien}</Text>
            </Text>
          )}
        </View>
        </ScrollView>
        {/* El SOS tiene que ESTAR en la puerta, para el cobrador y para el
            chofer. El cobrador siempre está «fuera» (barrido del 22/9), y el
            chofer pasa por acá en los momentos de más riesgo: las 5 de la
            mañana en el terminal, la vuelta a la cochera, el «fuera» que le
            puso el vigía o el cambio de combi (auditoría del 11/11). Va
            abajo, en el mismo lugar que en ruta y en ausente: la mano lo
            busca siempre ahí. Sin GPS prendido sale sin coordenadas; el
            servidor le pone las de la combi si son frescas. */}
        {pieSos}
        <View ref={senalar('sos')} collapsable={false}>
          <SosDeslizable onDisparar={onSos} />
        </View>
        <Barra pantalla={pantalla} noLeidos={noLeidos} onIr={onIr} />
        {capaDeAyuda(PASOS.puerta)}
      </View>
    );
  }

  // ── AUSENTE: comer, un repuesto, un descanso. Se sigue emitiendo (que
  // Despacho sepa dónde está la combi) pero fuera de la cadena de brechas.
  if (presencia === 'ausente') {
    return (
      <View ref={raiz} collapsable={false} style={[s.pantalla, margen]}>
        <BarraDeEstado />
        {cabecera}
        <ScrollView key="ausente" ref={rollo} style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>
        <View ref={contenido} collapsable={false} style={[s.centro, { flexGrow: 1, flexShrink: 0, gap: 12, paddingVertical: 12 }]}>
          {falta && <Falta C={C} falta={falta} onArreglar={onArreglar} corta={corta} />}
          <View ref={senalar('ausente')} collapsable={false} style={s.tarjeta}>
            <Text style={s.sinSenalTitulo}>Estás ausente</Text>
            <Text style={s.sinSenalTexto}>
              Nadie se mide contra ti y tu vuelta quedó descartada. Despacho te sigue viendo en el mapa.
            </Text>
            <Text style={[s.instruccion, { color: C.tenue }]}>
              Si arrancas, vuelves a ruta solo. Pasadas 2 horas, te sacamos de ruta.
            </Text>
          </View>
          <Boton C={C} tono="principal" texto="Volver a ruta" onPress={() => onPresencia('ruta')} style={{ minHeight: 58 }} />
          {aviso && <Text style={s.avisoBarra}>{aviso}</Text>}
        </View>
        </ScrollView>
        {pieSos}
        <View ref={senalar('sos')} collapsable={false}>
          <SosDeslizable onDisparar={onSos} />
        </View>
        <Barra pantalla={pantalla} noLeidos={noLeidos} onIr={onIr} />
        {capaDeAyuda(PASOS.ausente)}
      </View>
    );
  }

  // Tráfico, ausente y salir: fijas abajo; en un teléfono chico van al
  // final de lo que se corre, para no taparle la brecha
  const accionesDeTurno = (
      <View ref={senalar('turno')} collapsable={false}>
      {!acompanante && (<>
      <Pressable onPress={() => onTrafico(!enTrafico)}
        style={[s.botonTrafico,
                enTrafico && { backgroundColor: C.llenoAmbar, borderColor: C.llenoAmbar },
                !enTrafico && parado && { borderColor: C.ambar }]}>
        <Text style={[s.botonPresenciaTexto, (enTrafico || parado) && { color: enTrafico ? C.sobreLleno : C.ambarTexto }]}>
          {enTrafico
            ? `En tráfico · ${minTrabado} min · se apaga solo al andar`
            : parado
              ? `¿Estás en tráfico? Parado hace ${minTrabado} min. Toca para avisar`
              : 'Estoy en tráfico'}
        </Text>
      </Pressable>

      {/* Los dos movimientos del turno, a un toque del pulgar: pausar
          (ausente) y terminar (salir de ruta, con confirmación de 2 toques). */}
      {ausenteEn ? (
        <View style={[s.filaPresencia, s.deshacerAusente]} accessibilityLiveRegion="polite">
          <Text style={s.deshacerAusenteTexto}>Pasas a ausente en {faltaAusente} s</Text>
          <Pressable onPress={() => setAusenteEn(null)} style={s.deshacerAusenteBoton} hitSlop={6}>
            <Text style={s.deshacerAusenteBotonTexto}>Deshacer</Text>
          </Pressable>
        </View>
      ) : (
      <View style={s.filaPresencia}>
        <Pressable onPress={() => setAusenteEn(Date.now())} style={[s.botonPresencia, { borderColor: C.ambar }]}>
          <Text style={[s.botonPresenciaTexto, { color: C.ambarTexto }]}>Ausente</Text>
        </Pressable>
        <Pressable onPress={() => {
          if (!confirmarSalida) { armadoEn.current = Date.now(); setConfirmarSalida(true); return; }
          if (Date.now() - armadoEn.current < ARMA_SALIR_MS) return;   // el mismo toque, rebotando
          setConfirmarSalida(false);
          onPresencia('fuera');
        }} style={[s.botonPresencia, confirmarSalida && { backgroundColor: C.llenoRojo, borderColor: C.llenoRojo }]}>
          <Text style={[s.botonPresenciaTexto, confirmarSalida && { color: C.sobreRojo }]}>
            {confirmarSalida ? '¿Seguro? Toca de nuevo' : 'Salir de ruta'}
          </Text>
        </Pressable>
      </View>
      )}
      </>)}
      </View>
  );
  return (
    <View ref={raiz} collapsable={false} style={[s.pantalla, margen]}>
      <BarraDeEstado />
      {cabecera}

      <ScrollView key="ruta" ref={rollo} style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} showsVerticalScrollIndicator={false}>
      <View ref={contenido} collapsable={false} style={s.rutaCuerpo}>
      {/* Lo que falta prender, con su botón: se queda hasta que se arregla */}
      {falta && <Falta C={C} falta={falta} onArreglar={onArreglar} corta={corta} />}
      {/* El aviso se muestra HAYA O NO rol de GPS. Antes era `!reporta &&
          aviso`, y el de permisos quedaba oculto justo en el peor caso: el
          servidor te da el rol por el WebSocket (reporta=true) mientras el
          servicio de ubicación ni arrancó por falta de permiso — la única
          pista visible era la línea roja del servicio. */}
      {!!aviso && !avisoRepetido && <Text style={[s.avisoBarra, { marginTop: 0 }]}>{aviso}</Text>}

      {/* Salió solo (el vigía de la puerta): que lo sepa, hasta que lo toque */}
      {!!avisoSalida && (
        <Pressable onPress={onAvisoSalidaVisto} style={s.vigiaPuerta}>
          <Text style={s.vigiaTitulo}>Saliste a ruta solo</Text>
          <Text style={s.vigiaTexto}>
            Te vimos manejando sin haber marcado SALIR A RUTA. Despacho lo ve en la actividad. Toca para cerrar.
          </Text>
        </Pressable>
      )}

      {/* «Hay una versión nueva» / «ésta ya no sirve»: lo dice el servidor
          con el login (P5). Se queda a la vista; no es un toast. */}
      {avisoApp && (
        <Text style={[s.avisoBarra, { marginTop: 0 }, avisoApp.grave && { color: C.rojoTexto }]}>{avisoApp.texto}</Text>
      )}

      {/* Declarado en ruta pero el GPS todavía no lo vio sobre el trazado:
          se dice, para que "no tengo brecha" no parezca una falla. */}
      {!confirmada && !acompanante && (
        <Text style={[s.avisoBarra, { marginTop: 0 }]}>
          Yendo a la ruta: tu brecha y tu vuelta arrancan al pisar el trazado.
        </Text>
      )}
      {acompanante && (
        <Text style={[s.combiEstado, { fontWeight: '400' }]}>
          ACOMPAÑANTE · la posición de la combi la manda el teléfono del chofer
        </Text>
      )}

      {/* Lo que pasa con el GPS, en UNA frase y sólo si hay algo que decir
          (auditoría de UI, A5; en palabras desde el 22/12). Los números están
          en Perfil ▸ Soporte técnico. */}
      {!acompanante && !falta && !!avisoGps && <Text style={[s.avisoBarra, { marginTop: 0 }]}>{avisoGps}</Text>}

      {/* Un minuto sin datos: el número se retira. Queda la última brecha,
          como dato y no como instrucción (auditoría de UI, N1). */}
      {acompanante && avisoCombi && !hud.viejo ? (
        <View ref={senalar('brecha')} collapsable={false} style={s.brecha}>
          <Text style={s.sinSenalTitulo}>{avisoCombi.titulo}</Text>
          <Text style={s.sinSenalTexto}>{avisoCombi.texto}</Text>
        </View>
      ) : hud.perdido ? (
        <View ref={senalar('brecha')} collapsable={false} style={s.brecha}>
          <Text style={s.sinSenalTitulo}>Sin señal</Text>
          <Text style={s.sinSenalTexto}>
            No veo a las otras combis desde hace {hud.hace}. Ve con cuidado: siguen en ruta.
          </Text>
          <Text style={[s.ladoUnidad, { marginTop: 16 }]}>
            Última brecha: {[hud.atras.display ? `${hud.atras.display} atrás` : null, hud.adelante.display ? `${hud.adelante.display} adelante` : null].filter(Boolean).join(' · ') || 'ninguna'}
          </Text>
        </View>
      ) : (<>
      <View ref={senalar('brecha')} collapsable={false} style={s.brecha}>
        <View style={s.filaRotulo}>
          <Text style={[s.ladoEtiqueta, { color }]}>{p.etiqueta}</Text>
          <Text style={s.ladoUnidad}>{p.rotulo}</Text>
        </View>
        {/* Un lado sin número no dibuja dígitos: el guión en tipografía de
            titular se lee como un dato, y no lo es. El rótulo ya lo dice. */}
        {p.display && <Text style={[s.digitos, { color }]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1}>{p.display}</Text>}
        <Text style={s.insRuta}>{hud.instruccion}</Text>
      </View>
      <View ref={senalar('otra')} collapsable={false} style={s.otra}>
        <View style={{ flex: 1 }}>
          <Text style={s.ladoEtiquetaSec}>{sec.etiqueta}</Text>
          <Text style={s.ladoUnidad}>{sec.rotulo}</Text>
        </View>
        {sec.display && (
          <Text maxFontSizeMultiplier={1} style={[s.digitosSec, { color: colorEstado(C)[sec.estado] }]}>{sec.display}</Text>
        )}
      </View>
      </>)}
      {corta && accionesDeTurno}
      </View>
      </ScrollView>

      {/* Tráfico, de un toque. Tres caras: nada (avisar), el servidor me vio
          parado y pregunta (confirmar), y ya avisé (se apaga solo al andar;
          tocar retira). El de atrás lo ve en su brecha y deja de recibir
          "apura" hacia acá. */}
      {!corta && accionesDeTurno}

      {pieSos}
      <View ref={senalar('sos')} collapsable={false}>
        <SosDeslizable onDisparar={onSos} />
      </View>
      <Barra pantalla={pantalla} noLeidos={noLeidos} onIr={onIr} />
      {capaDeAyuda(acompanante ? PASOS.acompanante : PASOS.ruta)}
    </View>
  );
}

// ¿Qué pasó? — aparece DESPUÉS de disparar el SOS, con la alerta ya
// enviada. En una emergencia real nadie navega un menú antes de pedir
// ayuda: deslizar manda, y esto es lo de después, si el chofer puede.
// "Falla mecánica", "accidente" y "policía" movilizan cosas distintas
// (una grúa, una ambulancia, otra llamada); sin tocar nada queda como SOS
// genérico y se va solo a los 5 minutos.
function TipoSos({ onElegir }) {
  const { s, C } = usarTema();
  return (
    <View style={s.tipoSosCaja}>
      <Text style={s.tipoSosTitulo}>ALERTA ENVIADA — ¿QUÉ PASÓ?</Text>
      <View style={s.filaTipoSos}>
        {Object.entries(TIPOS_SOS).map(([clave, etiqueta]) => (
          <Pressable key={clave} onPress={() => onElegir(clave)} style={s.botonTipoSos}>
            <Text style={s.botonTipoSosTexto}>{etiqueta.toUpperCase()}</Text>
          </Pressable>
        ))}
      </View>
      <Pressable onPress={() => onElegir(null)} style={s.tipoSosCerrar}>
        <Text style={s.tipoSosCerrarTexto}>Cerrar — queda como SOS</Text>
      </Pressable>
    </View>
  );
}

// Los tres modos de aviso de `sonidos.js`, como se leen en Perfil. Los
// zumbidos se cuentan con palabras: es lo que hay que aprenderse.
const MODOS_DE_AVISO = [['sonido', 'Sonido'], ['zumbido', 'Zumbido'], ['apagado', 'Apagado']];
const QUE_HACE_EL_MODO = {
  sonido: 'Un tono distinto para cada aviso, con el volumen de la música.',
  zumbido: 'Solo vibra. Apura, tres cortos; afloja, uno largo; Despacho, dos; sin señal, tres largos.',
  apagado: 'Solo se ven en la pantalla y en las notificaciones. El SOS vibra siempre.',
};

// ═══════════════════════════════════════════════════════════════
// El perfil del conductor (PENDIENTES 3.5): quién soy, cómo me fue, mi
// alias y mi contraseña. Es un ESPEJO de lo que el gerente ya ve —mismas
// vueltas, mismas horas, misma vara— pedido a /perfil, que solo contesta
// lo del que pregunta. El alias se edita acá porque es cómo lo llaman en
// la ruta; el nombre no, porque con ese se liquidan las horas.
//
// Desde el 22/12 es una pantalla corta: cómo te fue, tus turnos, y una fila
// por ajuste que abre su hoja. Los números técnicos no se borraron: están en
// «Soporte técnico», para dictárselos a quien ayude.
function Perfil({ sesion, diag, telefono, falta, onArreglar, onVerUbicacion, encima, onAtrasEncima, enRuta, onCerrar, onCerrarTodo }) {
  const { s, C, modo, fijarTema } = usarTema();
  const insets = useSafeAreaInsets();
  const margen = margenes(insets, { conBarra: false });
  const quieto = usarMenosMovimiento();
  const teclado = useTeclado(insets.bottom);
  const esChofer = sesion.role !== 'collector';
  // La hoja abierta, y el día elegido de los turnos ('aaaa-m-d')
  const [hoja, setHoja] = React.useState(null);
  const [dia, setDia] = React.useState(null);
  const [confirmarSalir, setConfirmarSalir] = React.useState(false);
  React.useEffect(() => {
    if (!confirmarSalir) return;
    const t = setTimeout(() => setConfirmarSalir(false), 4000);
    return () => clearTimeout(t);
  }, [confirmarSalir]);
  // La ayuda de esta pantalla
  const [ayuda, setAyuda] = React.useState(false);
  const { marca: senalar, nodos } = usarMarcas();
  const raiz = React.useRef(null), rollo = React.useRef(null), contenido = React.useRef(null);
  const [datos, setDatos] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [alias, setAlias] = React.useState('');
  const [claveActual, setClaveActual] = React.useState('');
  const [claveNueva, setClaveNueva] = React.useState('');
  const [aviso, setAviso] = React.useState(null);
  // La ventana: la semana o el mes, que es como se liquida (P7)
  const [dias, setDias] = React.useState(7);
  // Cerrar todas las sesiones cierra ESTA también: dos toques (P11)
  const [confirmarCerrarTodo, setConfirmarCerrarTodo] = React.useState(false);

  // Se recarga entero después de tocar un cobrador: el servidor es el que
  // sabe cuántos quedan y cuántas horas llevan, no esta pantalla.
  // Todo lo de esta pantalla va con corte: con la conexión trabada, «ENVIANDO…»
  // y la carga quedaban colgados para siempre (barrido del 22/9).
  const conCorte = (url, opciones = {}) => {
    const control = new AbortController();
    const t = setTimeout(() => control.abort(), 20_000);
    return fetch(url, { ...opciones, signal: control.signal }).finally(() => clearTimeout(t));
  };
  // Si el último `post` falló porque el servidor dijo que NO (y no por la
  // red): reintentar no sirve, y la pantalla no tiene que decir que sí.
  const fueRechazo = React.useRef(false);
  const cargar = React.useCallback(() => (
    conCorte(SERVIDOR + '/perfil?dias=' + dias, { headers: { Authorization: 'Bearer ' + sesion.token, ...CABECERA_APP } })
      .then(async r => {
        const cuerpo = await r.json();
        if (!r.ok) throw new Error(cuerpo.error || 'HTTP ' + r.status);
        setDatos(cuerpo);
        setAlias(cuerpo.persona.alias || '');
      })
      .catch(e => setError('No se pudo cargar: ' + String(e.message || e)))
  ), [sesion, dias]);
  React.useEffect(() => { cargar(); }, [cargar]);

  const post = async (ruta, body, hecho) => {
    setAviso(null);
    fueRechazo.current = false;
    try {
      const r = await conCorte(SERVIDOR + ruta, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sesion.token },
        body: JSON.stringify(body),
      });
      const cuerpo = await r.json().catch(() => ({}));
      if (!r.ok) {
        fueRechazo.current = r.status >= 400 && r.status < 500;
        setAviso(cuerpo.error || 'No se pudo guardar'); return false;
      }
      setAviso(hecho);
      return true;
    } catch { setAviso('Sin conexión — prueba de nuevo'); return false; }
  };

  const borrar = async (ruta, hecho) => {
    setAviso(null);
    try {
      const r = await conCorte(SERVIDOR + ruta, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + sesion.token },
      });
      const cuerpo = await r.json().catch(() => ({}));
      if (!r.ok) { setAviso(cuerpo.error || 'No se pudo'); return false; }
      setAviso(hecho);
      return true;
    } catch { setAviso('Sin conexión — prueba de nuevo'); return false; }
  };

  // ── Los cobradores de la combi ──────────────────────────────
  // El chofer administra a los que ya van arriba: les cambia la clave y los
  // saca. El ALTA no está acá a propósito — crear una cuenta es dar acceso
  // al sistema y eso queda en Despacho o la gerencia.
  //
  // La baja pide SEGUNDO TOQUE, como salir de ruta: es una cuenta que deja
  // de existir, y un dedo en un pozo no puede borrarle el acceso a nadie.
  const [confirmarBaja, setConfirmarBaja] = React.useState(null);
  const [claveDe, setClaveDe] = React.useState(null);
  const [claveNuevaCob, setClaveNuevaCob] = React.useState('');

  // Segundos → lo que se lee: 14400 → "4h 00m", 130 → "2:10"
  const hm = (sec) => sec == null ? '—'
    : `${Math.floor(sec / 3600)}h ${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}m`;
  const mmss = (sec) => sec == null ? '—'
    : `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;

  // ── El grabador de recorridos (3.4) ─────────────────────────
  // La grabación corre en la tarea de fondo (come de las mismas posiciones
  // que se mandan); acá solo se mira cada 2 s y se dan las órdenes.
  const [grabacion, setGrabacion] = React.useState(gps.diagnostico.grabacion);
  // La grabación parada que quedó en el disco se ve también desde acá: si el
  // chofer está «fuera», nadie más la hidrataba, y GRABAR la borraba
  // (barrido del 22/9).
  React.useEffect(() => { gps.hidratarGrabacionGuardada().catch(() => {}); }, []);
  React.useEffect(() => {
    const t = setInterval(() => setGrabacion(
      gps.diagnostico.grabacion ? { ...gps.diagnostico.grabacion } : null), 2000);
    return () => clearInterval(t);
  }, []);
  const [mandandoGrabacion, setMandandoGrabacion] = React.useState(false);
  const terminarYMandar = async () => {
    setMandandoGrabacion(true);
    try {
      // Parar NO borra el archivo: si el envío falla, el botón reintenta
      // con lo grabado — una vuelta manejada no se pierde por mala señal.
      const puntos = await gps.pararGrabacion();
      if (puntos.length < 2) {
        setAviso('La grabación quedó vacía: no hubo recorrido');
        await gps.descartarGrabacion();
        return;
      }
      // Si la pidió Despacho (4.5), el nombre lo dice: en su lista de
      // grabaciones es cómo distingue la que encargó de las espontáneas.
      const fue = await post('/grabacion', {
        puntos,
        nombre: `${grabacion?.pedida ? 'Pedido por Despacho' : 'Recorrido'} ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString().slice(0, 5)}`,
      }, `Recorrido enviado (${puntos.length} puntos) — se importa desde el trazador de Despacho`);
      if (fue) await gps.descartarGrabacion();
      // Si el servidor la RECHAZÓ (demasiado grande, cupo del día) ya dijo
      // por qué, y reintentar daría lo mismo: no se le pide que reintente
      // (barrido del 22/9). Sólo la falla de red dice «prueba de nuevo».
      else if (!fueRechazo.current) setAviso('No salió — la grabación quedó guardada. Prueba ENVIAR de nuevo con señal.');
    } finally { setMandandoGrabacion(false); }
  };

  const m = datos?.metricas;
  const combi = datos?.vehiculo?.vehicleId || 'la combi';
  const numeros = m ? [
    // Las vueltas son de la COMBI, la maneje quien la maneje; las «tuyas»
    // son las que se cerraron contigo arriba, con la misma regla que usa el
    // gerente. Antes decía «vueltas» a secas, y el que tomó la combi
    // anteayer veía siete días de vueltas de otro al lado de SUS horas (P2).
    [`Vueltas de ${combi}`, String(m.vueltas)],
    ['Tuyas', m.vueltasPropias == null ? '—' : String(m.vueltasPropias)],
    ['Vueltas de hoy', String(m.vueltasHoy)],
    // Las medias vueltas. Una VUELTA es el circuito entero (ida y retorno);
    // el que hizo la ida y no volvió no cerraba ninguna y su trabajo no
    // aparecía en ningún lado — quedaban las horas y nada que dijera qué
    // hizo con ellas. Ahora las mitades se cuentan por separado.
    ['Idas', String(m.idas ?? 0)],
    ['Retornos', String(m.retornos ?? 0)],
    ['Tus horas', hm(m.horasSec)],
    ['Tus horas de hoy', hm(m.horasHoySec)],
    ['Brecha promedio', mmss(m.brechaProm)],
    // La vara contra la que se juzga (P4): «68 %» sin saber si eran 8 o
    // 12 minutos no le sirve a nadie
    ['Objetivo', mmss(m.objetivoSec)],
    // Sin vueltas con vara guardada no hay porcentaje que inventar
    ['A buena distancia', m.cumplimiento == null ? '—' : `${m.cumplimiento} %`],
  ] : [];

  // Lo que Despacho puede reclamarle, a la vista (P3). Lo de la COMBI en la
  // ventana —con la misma cuenta que el cuadro del gerente— y lo que es de
  // la persona (vueltas, salidas de ruta en su turno, SOS, grabaciones).
  const sn = datos?.combi?.senal, dv = datos?.combi?.desvios, pr = datos?.propios;
  const miSemana = sn && dv && pr ? [
    ['Vueltas contigo arriba', String(pr.vueltas)],
    ['Salidas de ruta de la combi', `${dv.veces}${dv.veces ? ` · la más lejos, ${dv.maxM} m` : ''}`],
    ['De ésas, en tu turno', String(pr.desvios)],
    ['Cortes de señal', `${sn.cortes}${sn.cortes ? ` · el más largo ${mmss(sn.corteMaxSec)}` : ''}`],
    ['Cortes sin recuperar nada', String(sn.sinDatos)],
    ['Ausencias declaradas', `${sn.ausencias}${sn.ausencias ? ` · ${hm(sn.ausenteSec)}` : ''}`],
    ['Entradas con la ruta empezada', String(sn.entradasTardias)],
    ['Avisos de tráfico', `${sn.avisosTrafico}${sn.avisosSinParada ? ` · ${sn.avisosSinParada} sin parada medida` : ''}`],
    ['GPS impreciso / sospechoso / simulado', `${sn.gpsImpreciso} / ${sn.gpsSospechoso} / ${sn.gpsSimulado}`],
    ['Saltos de posición · reloj corrido', `${sn.saltos} · ${sn.reloj}`],
    ['SOS tuyos', String(pr.sos)],
    ['Recorridos grabados', String(pr.grabaciones)],
  ] : [];
  const horaCorta = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const fechaCorta = (t) => { const d = new Date(t); return `${d.getDate()}/${d.getMonth() + 1}`; };
  // «Hay una nueva» / «ésta ya no sirve», con lo que contestó el perfil
  const avisoApp = avisoDeApp(datos && datos.app, APP);

  // Cómo avisa el teléfono: con sonido, sólo vibrando o nada (sonidos.js)
  const [modoAviso, setModoAviso] = React.useState('sonido');
  React.useEffect(() => { modoAvisos().then(setModoAviso).catch(() => {}); }, []);
  // Lo que contestó el teléfono al probar el reloj: null, 'probando', ''
  // (sonó) o el error
  const [pruebaReloj, setPruebaReloj] = React.useState(null);
  // Los días de la ventana, del más viejo a hoy. Un turno que empezó antes
  // (y terminó adentro) suma su día: sin él, la lista no daría las horas.
  const claveDia = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  const turnosPorDia = {};
  if (datos) (datos.turnos || []).forEach(t => { (turnosPorDia[claveDia(t.startedAt)] ||= []).push(t); });
  const listaDias = [];
  if (datos) {
    const hoy = new Date();
    for (let i = dias - 1; i >= 0; i--) listaDias.push(new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - i, 12).getTime());
    const puestos = new Set(listaDias.map(claveDia));
    (datos.turnos || []).forEach(t => {
      if (puestos.has(claveDia(t.startedAt))) return;
      puestos.add(claveDia(t.startedAt));
      listaDias.unshift(t.startedAt);
    });
    listaDias.sort((a, b) => a - b);
  }
  // El elegido, si sigue en la ventana; si no, hoy
  const diaPuesto = listaDias.some(t => claveDia(t) === dia) ? dia : claveDia(Date.now());
  const turnosDelDia = turnosPorDia[diaPuesto] || [];
  const rolloDias = React.useRef(null);

  const abrir = (cual) => { setAviso(null); setConfirmarBaja(null); setConfirmarCerrarTodo(false); setClaveDe(null); setHoja(cual); };
  const versionDe = `${APP.version || '?'} (${APP.versionCode || '?'})`;

  const telefonoListo = telefono && telefono.gps && telefono.permiso && telefono.bateria;
  const palabra = (v, si, no) => (v == null ? '…' : v ? si : no);

  // Cada hoja con su título y lo que lleva adentro. Las que no necesitan al
  // servidor (avisos, GPS, pantalla, grabador, soporte) se abren igual SIN
  // conexión: el grabador sirve justo cuando no hay señal
  // (REVISION-2026-09-10.md, P10).
  const HOJAS = {
    // Cómo avisa el teléfono (9/12; los tres modos, 21/12). Los botones de
    // abajo avisan como el modo elegido, para sentirlo tal como va a ser en
    // ruta. Sólo el chofer: el cobrador no manda el GPS, que es por donde
    // llegan.
    avisos: () => ['Avisos en ruta', <>
      <Parrafo C={C}>Aunque la pantalla esté apagada, te avisa si hay que apurar o aflojar, si Despacho escribe o si te quedas sin señal.</Parrafo>
      <View style={{ gap: 10 }} accessibilityRole="radiogroup">
        {MODOS_DE_AVISO.map(([id, texto]) => (
          <Opcion key={id} C={C} texto={texto} detalle={QUE_HACE_EL_MODO[id]} puesta={modoAviso === id}
            onPress={() => { setModoAviso(id); fijarModoAvisos(id); }} />
        ))}
      </View>
      {modoAviso !== 'apagado' && (<>
        <Text style={s.rotulo}>Prueba cada uno</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {[['apura', 'Apura'], ['afloja', 'Afloja'], ['despacho', 'Despacho'], ['sinsenal', 'Sin señal']].map(([id, texto]) => (
            <Boton key={id} C={C} texto={texto} style={{ flexGrow: 1, flexBasis: '45%' }} onPress={() => avisar(id, { probar: true })} />
          ))}
        </View>
        {modoAviso === 'sonido' && (
          <Boton C={C} texto="Reloj marcador" onPress={() => {
            if (pruebaReloj === 'probando') return;
            setPruebaReloj('probando');
            probarReloj().then(setPruebaReloj).catch(e => setPruebaReloj(String((e && e.message) || e)));
          }} />
        )}
        {modoAviso === 'sonido' && pruebaReloj !== null && pruebaReloj !== 'probando' && (
          <Parrafo C={C}>
            {pruebaReloj === '' ? 'El teléfono lo tocó. Si no lo oíste, sube el volumen de la música.' : `No sonó: ${pruebaReloj}`}
          </Parrafo>
        )}
      </>)}
    </>],
    telefono: () => ['GPS y batería', <>
      <View>
        <Dato C={C} nombre="GPS del teléfono" valor={palabra(telefono.gps, 'Prendido', 'Apagado')} mal={telefono.gps === false} />
        <Dato C={C} nombre="Permiso de ubicación" valor={palabra(telefono.permiso, 'Todo el tiempo', 'Falta')} mal={telefono.permiso === false} />
        <Dato C={C} nombre="Batería" valor={palabra(telefono.bateria, 'Sin restricciones', 'Limitada')} mal={telefono.bateria === false} />
      </View>
      {telefono.permiso === false && <Boton C={C} tono="principal" texto="Dar el permiso" onPress={() => onArreglar('permiso')} />}
      {telefono.gps === false && <Boton C={C} tono="principal" texto="Prender el GPS" onPress={() => onArreglar('gps')} />}
      {telefono.bateria === false && <Boton C={C} texto="Quitar el límite de batería" onPress={() => onArreglar('bateria')} />}
      <Boton C={C} texto="Cómo se usa tu ubicación" onPress={onVerUbicacion} />
    </>],
    pantalla: () => ['Pantalla', (
      <View style={{ gap: 10 }} accessibilityRole="radiogroup">
        {[['auto', 'Automática', 'Cambia sola según la hora'], ['dia', 'Día', 'Clara, para leer con sol'], ['noche', 'Noche', 'Oscura y cálida, no encandila']].map(([id, texto, detalle]) => (
          <Opcion key={id} C={C} texto={texto} detalle={detalle} puesta={modo === id} onPress={() => fijarTema(id)} />
        ))}
      </View>
    )],
    // El grabador de recorridos (3.4): manejar la vuelta y que el trazado
    // salga de la calle, no del ojo sobre el mapa.
    grabar: () => ['Grabar un recorrido', <>
      <Parrafo C={C}>
        Sal a ruta y maneja la vuelta entera: la app guarda por dónde pasas. Al terminar se lo envías a Despacho.
        Hasta que lo envíes está solo en este teléfono: si desinstalas la app, se pierde.
      </Parrafo>
      {!grabacion && (
        <Boton C={C} tono="principal" texto="Empezar a grabar"
          onPress={() => gps.empezarGrabacion().then(() => setGrabacion({ puntos: 0, largoM: 0 }))} />
      )}
      {grabacion && (<>
        <View>
          <Dato C={C} nombre={grabacion.parada ? 'Grabación parada, sin enviar'
            : grabacion.pedida ? 'Grabando (la pidió Despacho)' : 'Grabando'}
            valor={`${((grabacion.largoM || 0) / 1000).toFixed(1)} km`} />
        </View>
        <Boton C={C} tono="principal" disabled={mandandoGrabacion} onPress={terminarYMandar}
          texto={mandandoGrabacion ? 'Enviando…' : grabacion.parada ? 'Enviar' : 'Terminar y enviar'} />
        <Boton C={C} texto="Descartar la grabación" onPress={() => gps.descartarGrabacion().then(() => setGrabacion(null))} />
      </>)}
    </>],
    // Lo que antes estaba a la vista del que maneja. No le sirve a él: le
    // sirve a quien lo ayuda, y ahí tiene que estar entero.
    soporte: () => ['Soporte técnico', <>
      <Parrafo C={C}>Si algo falla, díctale estos datos o mándale una captura a quien te ayude.</Parrafo>
      {/* Qué APK es éste, y si hay uno nuevo (P5) */}
      <Text selectable style={s.diagnostico}>
        Versión {APP.version || '?'} ({APP.versionCode || '?'})
        {APP.actualizacion ? ` · actualizada ${APP.actualizacion.slice(6, 8)}/${APP.actualizacion.slice(4, 6)} ${APP.actualizacion.slice(9, 11)}:${APP.actualizacion.slice(11, 13)}` : ''}
        {datos && datos.app && datos.app.versionCodeActual ? ` · la que se reparte es la ${datos.app.versionCodeActual}` : ''}
        {'\n'}{SERVIDOR}
        {'\n'}Usuario {sesion.unitId}
      </Text>
      {diag && <View><DiagnosticoGps diag={diag} /></View>}
      {grabacion && <Text style={s.diagnostico}>Grabación: {grabacion.puntos} puntos</Text>}
    </>],
    ...(datos ? {
      // Se le dice al chofer lo mismo que ve Despacho. Esconderlo sería la
      // versión amable de mentir, y además le saca la posibilidad de
      // explicarlo si hay algo que explicar.
      despacho: () => ['Lo que Despacho ve de ti', <>
        <Text style={s.rotulo}>{dias === 7 ? 'Mi semana' : `Mis ${dias} días`}</Text>
        <Parrafo C={C}>
          Los mismos números que tiene Despacho. Lo de {combi} es de la combi; lo que dice «en tu turno» o «tuyos» es solo tuyo.
        </Parrafo>
        <View>{miSemana.map(([nombre, valor]) => <Dato key={nombre} C={C} nombre={nombre} valor={valor} />)}</View>
      </>],
      velocidad: () => {
        const v = datos.velocidad;
        const kmh = (n) => (n == null ? '—' : `${n} km/h`);
        const hora = (t) => `${fechaCorta(t)}, ${horaCorta(t)}`;
        return ['Tu velocidad', <>
          <Parrafo C={C}>
            Esta lista solo la ves tú; Despacho ve en su mapa a cuánto vas en ese momento. Es lo que mide el GPS de tu teléfono y puede errar unos km/h. El límite que puso tu empresa es {v.limiteKmh} km/h.
          </Parrafo>
          <Text style={s.rotulo}>Pasaste el límite</Text>
          {v.excesos.length === 0
            ? <Parrafo C={C}>Ninguna vez en {dias} días.</Parrafo>
            : <View>{v.excesos.slice(0, 30).map(e => (
                <Dato key={e.startedAt} C={C} nombre={`${hora(e.startedAt)} · ${e.durationSec} s`} valor={kmh(e.maxKmh)} />
              ))}</View>}
          <Parrafo C={C}>Cuenta cuando pasas el límite varias lecturas seguidas, por 10 segundos o más. Un salto suelto del GPS no cuenta.</Parrafo>
          <Text style={s.rotulo}>Por kilómetro, últimos 3 días</Text>
          {v.tramos.length === 0
            ? <Parrafo C={C}>Todavía no hay recorrido medido.</Parrafo>
            : <View>{v.tramos.map(t => (
                <Dato key={`${t.leg}${t.km}`} C={C} nombre={`${t.leg === 'vuelta' ? 'Vuelta' : 'Ida'}, km ${t.km} a ${t.km + 1}`}
                  valor={`${kmh(t.promedio)}${t.maxima == null ? '' : ` · máx. ${t.maxima}`}`} />
              ))}</View>}
          <Parrafo C={C}>El promedio cuenta los paraderos y los semáforos. El recorrido detallado se borra solo a las {v.horas} horas.</Parrafo>
          {v.congeladas.length > 0 && (<>
            <Text style={s.rotulo}>Guardado por un SOS o un accidente</Text>
            <View>{v.congeladas.map(c => <Dato key={c.id} C={C} nombre={hora(c.cuando)} valor={c.vehicleId} />)}</View>
            <Parrafo C={C}>De esos momentos se guardan 30 minutos antes y 10 después. El sistema no deja cambiarlos. Puedes pedir tu copia en la central.</Parrafo>
          </>)}
        </>];
      },
      numeros: () => ['Todos tus números', <>
        <Text style={s.rotulo}>Últimos {dias} días</Text>
        <View>{numeros.map(([nombre, valor]) => <Dato key={nombre} C={C} nombre={nombre} valor={valor} />)}</View>
        {m && m.cumplimiento != null && (
          <Parrafo C={C}>
            A buena distancia: dentro del ±{Math.round((datos.toleranciaCumple || 0.15) * 100)} % del objetivo que regía
            en cada vuelta. Se pudieron juzgar {m.juzgables}.
          </Parrafo>
        )}
        {/* La vara de hoy, y si se movió en la ventana: con el objetivo
            automático cambia con las unidades en ruta, y el chofer tiene
            que poder saber contra qué se lo midió cada día (P4). */}
        {m && m.objetivoSec != null && (
          <Parrafo C={C}>
            El objetivo de hoy en tu ruta es {mmss(m.objetivoSec)} de brecha
            {m.objetivoModo === 'auto' ? ' (automático, según cuántas combis hay en ruta)'
              : m.objetivoModo === 'esperando' ? ' (automático, todavía sin datos: rige el fijado)'
              : ' (lo fijó Despacho)'}
            {m.varaMin != null && m.varaMax != null && m.varaMin !== m.varaMax
              ? `. En estos ${dias} días se movió entre ${mmss(m.varaMin)} y ${mmss(m.varaMax)}` : ''}.
          </Parrafo>
        )}
        {m && m.vueltasPropias != null && m.vueltas !== m.vueltasPropias && (
          <Parrafo C={C}>
            Las vueltas son de {combi}, la maneje quien la maneje. «Tuyas» son las
            {datos.persona.role === 'collector' ? ' que se cerraron contigo arriba' : ' que se cerraron contigo al volante'}:
            las otras {m.vueltas - m.vueltasPropias} son de otro turno.
          </Parrafo>
        )}
        {m && (m.idas > 0 || m.retornos > 0) && m.idas !== m.retornos && (
          <Parrafo C={C}>Una vuelta es el circuito entero. Las idas y los retornos se cuentan aparte.</Parrafo>
        )}
        {/* Se nombra el HECHO y las dos causas posibles, no una sola: la
            medición también se parte por quedarse sin señal, y acusar al
            chofer de haberse metido cuando estuvo en un cerro es la clase
            de error que se descubre cuando ya perdió la confianza. */}
        {m && m.parciales > 0 && (
          <Parrafo C={C}>
            {m.parciales} vuelta{m.parciales === 1 ? '' : 's'} no se midi{m.parciales === 1 ? 'ó' : 'eron'} entera{m.parciales === 1 ? '' : 's'}:
            entraste con la ruta empezada o estuviste sin señal un rato largo. No cuentan para el promedio ni para el objetivo.
          </Parrafo>
        )}
      </>],
      // El alias: cómo te llaman en la ruta. Vacío = tu nombre.
      alias: () => ['Cómo te llaman', <>
        <Parrafo C={C}>Es el nombre que ven los demás en la ruta. Si lo dejas vacío, se muestra el tuyo.</Parrafo>
        <TextInput style={s.campo} value={alias} onChangeText={setAlias} accessibilityLabel="Alias en la ruta"
          placeholder={datos.persona.name} placeholderTextColor={C.tenue} maxLength={30} />
        <Boton C={C} tono="principal" texto="Guardar" onPress={async () => {
          const fue = await post('/perfil/alias', { alias }, 'Alias guardado: Despacho ya te ve así');
          if (fue) setDatos(d => ({ ...d, persona: { ...d.persona, alias: alias.trim() || null } }));
        }} />
      </>],
      // Los cobradores de la combi. Al chofer se los deja gestionar; al
      // cobrador se le muestra con quién anda y nada más — los botones que
      // el servidor le negaría no se dibujan.
      cobradores: () => [datos.puedeGestionar ? 'Cobradores de tu combi' : 'Arriba de esta combi', <>
        {!datos.puedeGestionar && datos.chofer && (
          <Parrafo C={C}>Vas con {datos.chofer.alias || datos.chofer.name}. Tus horas son tuyas y se cuentan aparte.</Parrafo>
        )}
        {datos.puedeGestionar && (
          <Parrafo C={C}>
            Cada uno entra con SU usuario: así las horas de cada uno son suyas. Para agregar uno nuevo, pídeselo a Despacho.
          </Parrafo>
        )}
        {(datos.cobradores || []).length === 0 && (
          <Text style={s.cobradorNombre}>
            {datos.puedeGestionar ? 'Tu combi no tiene cobradores.' : 'No hay otro cobrador en esta combi.'}
          </Text>
        )}
        {(datos.cobradores || []).map((c, i) => (
          <View key={c.unitId || `${c.name}-${i}`} style={s.cobradorFila}>
            <Text style={s.cobradorNombre}>
              {c.alias || c.name}{c.enLinea ? ' · en línea' : ''}
            </Text>
            {/* Las horas y el usuario de login de los otros cobradores
                sólo se los da el servidor al chofer (P6): al cobrador le
                llega quién es y si está en línea, nada más. */}
            {c.horasSec != null && (
              <Text style={s.cobradorDato}>
                {c.name} · entra como {c.unitId} · {hm(c.horasSec)} en {dias} días
              </Text>
            )}
            {datos.puedeGestionar && c.unitId !== datos.persona.unitId && (<>
              <View style={s.cobradorBotones}>
                <Boton C={C} texto="Cambiar clave" style={{ flex: 1 }}
                  onPress={() => { setClaveDe(claveDe === c.unitId ? null : c.unitId); setClaveNuevaCob(''); }} />
                <Boton C={C} texto={confirmarBaja === c.unitId ? '¿Seguro? Toca de nuevo' : 'Dar de baja'} style={{ flex: 1 }}
                  tono={confirmarBaja === c.unitId ? 'peligro' : undefined}
                  onPress={async () => {
                    if (confirmarBaja !== c.unitId) { setConfirmarBaja(c.unitId); return; }
                    setConfirmarBaja(null);
                    if (await borrar(`/perfil/cobradores/${encodeURIComponent(c.unitId)}`,
                                     `${c.alias || c.name} ya no va en tu combi`)) cargar();
                  }} />
              </View>
              {claveDe === c.unitId && (<>
                <TextInput style={[s.campo, { marginTop: 10 }]}
                  value={claveNuevaCob} onChangeText={(v) => setClaveNuevaCob(sinEspacios(v))}
                  placeholder="Contraseña nueva (mínimo 6)" placeholderTextColor={C.tenue} secureTextEntry />
                <Boton C={C} tono="principal" texto="Guardar su clave" style={{ marginTop: 10 }}
                  onPress={async () => {
                    const fue = await post(`/perfil/cobradores/${encodeURIComponent(c.unitId)}/clave`,
                      { nueva: claveNuevaCob },
                      `Clave cambiada. ${c.alias || c.name} tiene que entrar de nuevo.`);
                    if (fue) { setClaveDe(null); setClaveNuevaCob(''); }
                  }} />
              </>)}
            </>)}
          </View>
        ))}
      </>],
      // La contraseña: con la actual en la mano
      clave: () => ['Contraseña y sesiones', <>
        <TextInput style={s.campo} value={claveActual} onChangeText={(v) => setClaveActual(sinEspacios(v))}
          placeholder="Contraseña actual" placeholderTextColor={C.tenue} secureTextEntry />
        <TextInput style={s.campo} value={claveNueva} onChangeText={(v) => setClaveNueva(sinEspacios(v))}
          placeholder="Contraseña nueva (mínimo 6)" placeholderTextColor={C.tenue} secureTextEntry />
        <Boton C={C} tono="principal" texto="Cambiar contraseña" onPress={async () => {
          const fue = await post('/perfil/clave', { actual: claveActual, nueva: claveNueva },
            'Contraseña cambiada. Esta sesión sigue abierta.');
          if (fue) { setClaveActual(''); setClaveNueva(''); }
        }} />
        <Text style={s.rotulo}>Si perdiste un teléfono</Text>
        {/* Cerrar TODAS las sesiones. El servidor lo soporta desde que
            existe el cambio de clave —es el remedio para el teléfono
            perdido o prestado— y la app sólo llamaba al logout simple, que
            cierra ésta y ninguna más (REVISION-2026-09-10.md, P11).
            Lo que da acceso no es la contraseña: es el TOKEN, que vive 30
            días. Pide confirmación de dos toques porque también cierra
            ESTA sesión: el chofer vuelve al login y tiene que entrar de
            nuevo — que es exactamente lo que quiere el que perdió el
            teléfono, y una molestia seria para el que lo tocó sin querer. */}
        <Boton C={C} tono={confirmarCerrarTodo ? 'peligro' : undefined}
          texto={confirmarCerrarTodo ? '¿Seguro? También cierra esta. Toca de nuevo' : 'Cerrar sesión en todos los teléfonos'}
          onPress={async () => {
            if (!confirmarCerrarTodo) { setConfirmarCerrarTodo(true); return; }
            setConfirmarCerrarTodo(false);
            const fue = await post('/auth/logout', { todas: true }, null);
            // Si salió, esta sesión también murió: se sale del todo, que es
            // lo honesto — quedarse en una pantalla con un token muerto
            // muestra números viejos como si fueran de ahora.
            if (fue) onCerrarTodo();
          }} />
      </>],
    } : {}),
  };
  const [tituloHoja, cuerpoHoja] = hoja && HOJAS[hoja] ? HOJAS[hoja]() : [null, null];

  // Los ajustes que no piden nada al servidor
  const filasDelTelefono = [
    esChofer && <Fila key="avisos" C={C} icono="campana" texto="Avisos en ruta" onPress={() => abrir('avisos')}
      valor={(MODOS_DE_AVISO.find(([id]) => id === modoAviso) || [])[1]} />,
    esChofer && <Fila key="telefono" C={C} icono="gps" texto="GPS y batería" onPress={() => abrir('telefono')}
      valor={falta ? 'Falta algo' : telefonoListo ? 'Listos' : ''} mal={!!falta} />,
    <Fila key="pantalla" C={C} icono="sol" texto="Pantalla" onPress={() => abrir('pantalla')}
      valor={modo === 'dia' ? 'Día' : modo === 'noche' ? 'Noche' : 'Automática'} />,
  ].filter(Boolean);
  const pie = (<>
    <Lista C={C}>
      <Fila C={C} icono="grabar" texto="Grabar un recorrido" detalle="Cuando Despacho te lo pida" onPress={() => abrir('grabar')}
        valor={grabacion ? (grabacion.parada ? 'Sin enviar' : 'Grabando') : ''} />
      <Fila C={C} icono="soporte" texto="Soporte técnico" detalle={`Versión ${versionDe}`} onPress={() => abrir('soporte')} />
      <Fila C={C} icono="candado" texto="Política de privacidad" detalle="Se abre en el navegador" onPress={verPrivacidad} />
    </Lista>
    <Boton C={C} tono={confirmarSalir ? 'peligro' : undefined}
      texto={!confirmarSalir ? 'Cerrar sesión' : enRuta ? '¿Seguro? También sales de ruta. Toca de nuevo' : '¿Seguro? Toca de nuevo'}
      onPress={() => { if (confirmarSalir) onCerrarTodo(); else setConfirmarSalir(true); }} />
  </>);
  const nombre = datos ? (datos.persona.alias || datos.persona.name) : (sesion.alias || sesion.name || sesion.unitId || '');

  return (
    <Modal animationType="slide" onRequestClose={() => {
      // «Atrás» cierra lo de más arriba, de a uno
      if (encima && onAtrasEncima) onAtrasEncima();
      else if (ayuda) setAyuda(false);
      else if (hoja) setHoja(null);
      else onCerrar();
    }}>
      <View ref={raiz} collapsable={false} style={[s.pantalla, margen]}>
        <View style={s.barra}>
          <Redondo C={C} icono="atras" etiqueta="Volver" onPress={onCerrar} />
          <View style={{ flex: 1 }} />
          {!!datos && <Redondo C={C} letra="?" etiqueta="Ayuda de esta pantalla" onPress={() => setAyuda(true)} />}
        </View>
        <ScrollView ref={rollo} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 30 }}>
        <View ref={contenido} collapsable={false} style={{ gap: 16 }}>
          <View>
            <Text accessibilityRole="header" style={s.perfilNombre}>{nombre}</Text>
            {!!datos && (
              <Text style={[s.combiEstado, { fontSize: 16, lineHeight: 22 }]}>
                {[datos.persona.alias ? datos.persona.name : null, datos.persona.role === 'collector' ? 'Cobrador' : null,
                  datos.vehiculo.vehicleId, datos.ruta.name].filter(Boolean).join(' · ')}
              </Text>
            )}
          </View>
          {falta && <Falta C={C} falta={falta} onArreglar={onArreglar} />}
          {!!aviso && !hoja && <Text accessibilityLiveRegion="polite" style={[s.avisoBarra, { marginTop: 0 }]}>{aviso}</Text>}
          {!datos && !error && <ActivityIndicator style={{ marginVertical: 30 }} color={C.brillante} />}
          {!datos && error && (<>
            <View style={s.tarjeta}>
              <Text style={s.cobradorNombre}>No se pudieron pedir tus números</Text>
              <Text style={[s.combiEstado, { marginVertical: 8 }]}>{error}. Lo de abajo funciona igual.</Text>
              <Boton C={C} texto="Reintentar" onPress={() => { setError(null); cargar(); }} />
            </View>
          </>)}
          {datos && (<>
            {avisoApp && (
              <Text style={[s.avisoBarra, avisoApp.grave && { color: C.rojoTexto }]}>{avisoApp.texto}</Text>
            )}
            <View ref={senalar('resumen')} collapsable={false} style={s.resumen}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={[s.resumenTexto, { flex: 1 }]}>Trabajaste</Text>
                {/* La ventana: la semana o el mes, que es como se liquida (P7) */}
                {[7, 30].map(n => (
                  <Pressable key={n} onPress={() => setDias(n)} accessibilityRole="button" accessibilityState={{ selected: dias === n }}
                    style={[s.resumenVentana, dias === n && { backgroundColor: C.sobreBrillante }]}>
                    <Text style={[s.resumenTexto, dias === n && { color: C.brillante, fontWeight: '700' }]}>{n} días</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={s.resumenGrande} numberOfLines={1} adjustsFontSizeToFit>{hm(m.horasSec)}</Text>
              <View style={{ flexDirection: 'row', gap: 12, marginTop: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={s.resumenNumero}>{m.vueltasPropias ?? m.vueltas} vueltas</Text>
                  <Text style={s.resumenTexto}>{m.vueltasPropias == null ? `de ${combi}` : esChofer ? 'contigo al volante' : 'contigo arriba'}</Text>
                </View>
                {m.cumplimiento != null && (
                  <View style={{ flex: 1 }}>
                    <Text style={s.resumenNumero}>{m.cumplimiento} %</Text>
                    <Text style={s.resumenTexto}>a buena distancia{'\n'}{combi}</Text>
                  </View>
                )}
              </View>
              <Pressable onPress={() => abrir('numeros')} accessibilityRole="button" style={s.resumenMas}>
                <Text style={[s.resumenTexto, { fontWeight: '700' }]}>Ver todos los números</Text>
                <Icono nombre="abrir" tam={16} color={C.sobreBrillante} />
              </Pressable>
            </View>

            {/* Los turnos uno por uno: es con lo que se coteja una
                liquidación. La suma es lo que dice «Trabajaste», y es el
                mismo número que tiene Despacho en TURNOS y en el CSV. */}
            <View ref={senalar('turnos')} collapsable={false} style={{ gap: 10 }}>
              <Text style={s.rotulo}>Tus turnos</Text>
              <ScrollView ref={rolloDias} horizontal showsHorizontalScrollIndicator={false}
                onContentSizeChange={() => rolloDias.current?.scrollToEnd({ animated: false })}
                contentContainerStyle={{ flexGrow: 1, gap: 4 }}>
                {listaDias.map(t => {
                  const clave = claveDia(t), d = new Date(t), puesto = clave === diaPuesto, hubo = !!turnosPorDia[clave];
                  const tinta = puesto ? { color: C.sobreBrillante } : null;
                  return (
                    <Pressable key={clave} onPress={() => setDia(clave)} accessibilityRole="button" accessibilityState={{ selected: puesto }}
                      accessibilityLabel={`${fechaCorta(t)}, ${hubo ? `${turnosPorDia[clave].length} turno${turnosPorDia[clave].length === 1 ? '' : 's'}` : 'sin turno'}`}
                      style={[s.dia, puesto && { backgroundColor: C.brillante }]}>
                      <Text maxFontSizeMultiplier={1.3} style={[s.diaTexto, tinta]}>{['do', 'lu', 'ma', 'mi', 'ju', 'vi', 'sá'][d.getDay()]}</Text>
                      <Text maxFontSizeMultiplier={1.3} style={[s.diaNumero, tinta]}>{d.getDate()}</Text>
                      <View style={[s.diaPunto, hubo && { backgroundColor: puesto ? C.sobreBrillante : C.verdeTexto }]} />
                    </Pressable>
                  );
                })}
              </ScrollView>
              {turnosDelDia.length === 0 ? (
                <View style={s.turno}><Text style={[s.combiEstado, { flex: 1 }]}>Ese día no saliste a ruta</Text></View>
              ) : turnosDelDia.map(t => (
                <View key={t.id} style={s.turno}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.cobradorNombre}>
                      {horaCorta(t.startedAt)} a {t.endedAt ? horaCorta(t.endedAt) : 'ahora'}
                    </Text>
                    <Text style={s.cobradorDato}>
                      {t.vueltas} vuelta{t.vueltas === 1 ? '' : 's'} · {t.vehicleId}{t.role === 'collector' ? ' · de cobrador' : ''}
                    </Text>
                  </View>
                  <Text style={s.turnoHoras}>{hm(t.duracionSec)}</Text>
                </View>
              ))}
            </View>

            {/* Lo mismo que ve Despacho de esta combi, con la misma cuenta
                (P3). Si le reclaman un corte o una salida, acá está. */}
            {miSemana.length > 0 && (
              <View ref={senalar('despacho')} collapsable={false}>
                <Lista C={C}>
                  <Fila C={C} icono="ojo" texto="Lo que Despacho ve de ti" onPress={() => abrir('despacho')}
                    detalle={`${sn.cortes} corte${sn.cortes === 1 ? '' : 's'} de señal en ${dias} días`} />
                  {!!datos.velocidad && (
                    <Fila C={C} icono="velocidad" texto="Tu velocidad" onPress={() => abrir('velocidad')}
                      detalle={datos.velocidad.excesos.length
                        ? `Pasaste el límite ${datos.velocidad.excesos.length} ${datos.velocidad.excesos.length === 1 ? 'vez' : 'veces'} en ${dias} días`
                        : `Dentro del límite en ${dias} días`} />
                  )}
                </Lista>
              </View>
            )}
          </>)}

          <View ref={senalar('ajustes')} collapsable={false} style={{ gap: 10 }}>
            <Text style={s.rotulo}>Ajustes</Text>
            <Lista C={C}>
              {filasDelTelefono}
              {datos && <Fila C={C} icono="lapiz" texto="Cómo te llaman" valor={datos.persona.alias || ''} onPress={() => abrir('alias')} />}
              {datos && <Fila C={C} icono="gente" texto={esChofer ? 'Cobradores' : 'Quién va contigo'} onPress={() => abrir('cobradores')}
                valor={(datos.cobradores || []).length ? String(datos.cobradores.length) : 'Ninguno'} />}
              {datos && <Fila C={C} icono="candado" texto="Contraseña y sesiones" onPress={() => abrir('clave')} />}
            </Lista>
          </View>
          {pie}
        </View>
        </ScrollView>
        {cuerpoHoja && (
          <Hoja key={hoja} C={C} titulo={tituloHoja} quieto={quieto} abajo={insets.bottom + teclado} onCerrar={() => setHoja(null)}>
            {cuerpoHoja}
            {!!aviso && <Text accessibilityLiveRegion="polite" style={[s.avisoBarra, { marginTop: 0 }]}>{aviso}</Text>}
          </Hoja>
        )}
        {ayuda && (
          <Ayuda C={C} pasos={PASOS.perfil} nodos={nodos} raiz={raiz} scroll={rollo} contenido={contenido} quieto={quieto} margenes={insets} onCerrar={() => setAyuda(false)} />
        )}
        {encima}
      </View>
    </Modal>
  );
}

// ═══════════════════════════════════════════════════════════════
// El mapa: un Leaflet adentro de un WebView.
//
// NO es `react-native-maps`. Ese usa Google Maps y en Android **exige una
// clave de Google Cloud compilada en el APK** —cuenta, tarjeta, consola—, o
// sea un trámite antes de poder ver un solo punto y una app nueva para toda
// la flota si la clave rota. Leaflet usa las MISMAS tiles que los tres
// paneles web de este proyecto (la clave viene del servidor, con el login),
// así que la ruta se ve igual en el celular del chofer que en Despacho.
//
// Tres decisiones que sostienen el resto:
//
// 1. La página se arma UNA vez y después solo se le mandan datos por
//    `postMessage`. Recargarla en cada estado —cada 3 segundos— tiraría el
//    zoom y el desplazamiento que el chofer acaba de hacer con el dedo.
// 2. Solo se manda mientras el mapa está a la vista. Con la app en la ruta o
//    en el chat, empujar una vista cada 3 s es trabajo puro para nada, y esta
//    app se mide por batería.
// 3. El WebView se queda montado igual, sin recargar: volver al mapa y
//    esperar a que carguen Leaflet y las tiles de nuevo, cada vez, lo haría
//    inútil justo cuando se lo necesita rápido.
//
// Qué se dibuja está en `mapa.js`, que es JS puro y se prueba en Node. Acá
// solo se le pasa el papel.
function Mapa({ estado, geometria, yo, activo, pantalla, noLeidos, presencia, rol, onIr }) {
  const { s, C, Cmapa, oscuro } = usarTema();
  const margen = margenes(useSafeAreaInsets(), { conBarra: true });
  const web = React.useRef(null);
  const [siguiendo, setSiguiendo] = React.useState(true);

  // ── El mapa arranca BLOQUEADO ───────────────────────────────
  //
  // Un WebView se queda con el dedo: mientras esté escuchando, arrastrar
  // sobre el mapa lo mueve a él y NO cambia de pantalla. O sea que el mapa se
  // volvía una trampa — se entraba y no se salía deslizando.
  //
  // Así que por defecto va una capa transparente encima: el dedo nunca llega
  // al WebView, el carrusel lo recibe, y deslizar funciona igual que en las
  // otras dos pantallas. Un toque levanta la capa y ahí sí el mapa se arrastra
  // y se hace zoom. Sale del prototipo viejo, donde ya estaba resuelto así.
  //
  // Y se vuelve a bloquear solo al salir de la pantalla: si quedara suelto, el
  // chofer volvería al mapa una hora después y el deslizamiento no le
  // respondería, sin ninguna pista de por qué.
  const [suelto, setSuelto] = React.useState(false);
  React.useEffect(() => { if (!activo) setSuelto(false); }, [activo]);

  // La página NO depende del tema y se arma una sola vez. Los colores entran
  // después, por mensaje. Antes se armaba con la paleta del momento, así que
  // al pasar a modo noche —a las 18:30, en plena vuelta— cambiaba el `source`
  // y el WebView SE RECARGABA ENTERO: adiós al zoom y al desplazamiento que
  // el chofer tenía puestos, y a esperar las tiles de nuevo.
  const pagina = React.useMemo(() => mapa.html(), []);

  const mandar = React.useCallback((obj) => {
    try { web.current?.postMessage(JSON.stringify(obj)); } catch {}
  }, []);

  // Lo que le llega a la página ANTES de que termine de cargar se pierde: no
  // hay nadie escuchando todavía. Por eso ella avisa cuando está lista y
  // recién entonces se le manda todo. Sin este saludo, el mapa arrancaba con
  // los colores de día aunque fuera de noche.
  const [listo, setListo] = React.useState(false);
  // Fuera de ruta el WebView se DESMONTA. Si `listo` quedara en true, al
  // volver los mensajes saldrían hacia una página a medio cargar y se
  // perderían — el mismo bug del handshake que ya se pagó una vez.
  React.useEffect(() => { if (presencia === 'fuera') setListo(false); }, [presencia]);

  const vistaAhora = React.useCallback(
    () => mapa.vista(estado, yo, geometria), [estado, yo, geometria]);

  // (Va DESPUÉS de `mandar` y `vistaAhora`: estaba antes, y sus dependencias
  // se leían cuando todavía no existían — `bloquear` quedaba congelado con
  // la vista del primer render y LISTO mandaba el mapa a Juliaca vacío.
  // Barrido del 22/9.)
  // Bloquear es volver al automático. Si no, el mapa queda congelado donde el
  // chofer lo dejó y la combi se le va de la pantalla sin que él pueda
  // arrastrarlo — porque acaba de bloquearlo.
  const bloquear = React.useCallback(() => {
    setSuelto(false);
    mandar({ tipo: 'centrar', vista: vistaAhora() });
  }, [mandar, vistaAhora]);

  // Con el mapa suelto, el botón ATRÁS de Android bloquea el mapa — no saca
  // de la app. Es lo que la mano hace sola: "terminé de mirar, atrás". Este
  // manejador se registra recién al soltar el mapa, así que es más nuevo que
  // el de navegación de la app y Android le pregunta primero a él.
  React.useEffect(() => {
    if (!suelto || !activo) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      bloquear();
      return true;
    });
    return () => sub.remove();
  }, [suelto, activo, bloquear]);


  React.useEffect(() => {
    if (!listo) return;
    mandar({ tipo: 'tema', oscuro, colores: mapa.coloresDe(Cmapa) });
  }, [listo, oscuro, Cmapa, mandar]);

  // La clave de las tiles y las zonas con mapa propio vienen del login (el
  // servidor tiene la clave en una variable de entorno; en la app no hay
  // ninguna compilada). Con las zonas y el servidor, el WebView arma la
  // cascada: mapa propio adentro del bbox, proveedor solo de excepción.
  // Sin nada de esto el fondo queda liso — puntos y trazado se dibujan igual.
  const tilesKey = yo?.tilesKey || null;
  React.useEffect(() => {
    if (!listo || !tilesKey) return;
    mandar({ tipo: 'tiles', clave: tilesKey, zonas: yo?.tilesZonas || {}, servidor: SERVIDOR });
  }, [listo, tilesKey, mandar]);

  React.useEffect(() => {
    if (!listo || !activo) return;
    mandar({ tipo: 'vista', vista: vistaAhora() });
  }, [listo, activo, vistaAhora, mandar]);

  // Fuera de ruta el mapa está vedado: es el mapa DE LA RUTA, de los que
  // están trabajando. Además el WebView ni se monta — sin señal emitida no
  // hay nada que mirar, y las tiles gastan datos. El cobrador sí lo ve: va
  // arriba de una combi que está trabajando (ver la puerta, en Ruta).
  if (presencia === 'fuera' && rol !== 'collector') {
    return (
      <View style={[s.pantalla, margen]}>
        <StatusBar style="light" />
        <View style={s.centro}>
          <Text style={s.ladoEtiquetaSec}>EL MAPA ES DE LA RUTA</Text>
          <Text style={[s.instruccion, { marginTop: 12 }]}>
            Sal a ruta para verlo. Desde acá puedes chatear con el grupo y
            con Despacho mientras tanto.
          </Text>
        </View>
        <Barra pantalla={pantalla} noLeidos={noLeidos} onIr={onIr} />
      </View>
    );
  }

  return (
    <View style={[s.pantalla, margen, { paddingLeft: 0, paddingRight: 0 }]}>
      <StatusBar style="light" />
      <View style={s.mapaCaja}>
        <WebView
          ref={web}
          source={{ html: pagina, baseUrl: 'https://localhost' }}
          originWhitelist={['*']}
          style={{ flex: 1, backgroundColor: C.fondo }}
          javaScriptEnabled
          domStorageEnabled
          // Sin esto el WebView tira las tiles al perder el foco y hay que
          // bajarlas de nuevo cada vez que se vuelve al mapa.
          cacheEnabled
          // SIN androidLayerType="hardware", y es a propósito. Un WebView en
          // Android dibuja en su propia superficie nativa, y con layerType
          // hardware esa superficie NO sigue a tiempo el translateX del
          // carrusel (que corre en el hilo nativo): al deslizar quedaba un
          // rectángulo del color del fondo donde el mapa todavía no se había
          // re-pintado. Con el layerType por defecto, el WebView se compone
          // con la jerarquía y se mueve con ella.
          onMessage={(e) => {
            // Solo los mensajes que traen `seguir` tocan el botón: leer
            // cualquier mensaje como "el chofer movió el mapa" hacía aparecer
            // CENTRARME de la nada.
            try {
              const m = JSON.parse(e.nativeEvent.data);
              if (m.listo) setListo(true);
              if ('seguir' in m) setSiguiendo(!!m.seguir);
              // La página reporta cada 25 tiles de dónde salió cada una:
              // es la evidencia de que el proveedor es la excepción.
              if (m.estadisticaTiles) console.log('[tiles]', m.estadisticaTiles);
            } catch {}
          }}
          startInLoadingState
          renderLoading={() => <ActivityIndicator color={C.brillante} />}
        />
        {/* La capa que le saca el dedo al WebView. Va DESPUÉS del mapa y
            ANTES de los botones, así ella tapa el mapa pero los botones la
            tapan a ella. */}
        {!suelto && (
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setSuelto(true)}>
            <View style={s.pistaMapa} pointerEvents="none">
              <Text style={s.pistaMapaTexto}>TOCA PARA MOVER EL MAPA</Text>
            </View>
          </Pressable>
        )}

        {/* Con el mapa suelto, deslizar ya no cambia de pantalla: hay que
            devolverle el dedo al carrusel. El botón lo dice con todas las
            letras en vez de dejarlo adivinar. */}
        {suelto && (
          <Pressable style={s.soltar} onPress={bloquear}>
            <Text style={s.soltarTexto}>LISTO</Text>
          </Pressable>
        )}

        {/* Aparece cuando el chofer movió el mapa con el dedo. Sin esto,
            volver a encontrarse a uno mismo obliga a buscarse a ojo. */}
        {!siguiendo && (
          <Pressable style={s.centrar}
            onPress={() => mandar({ tipo: 'centrar', vista: vistaAhora() })}>
            <Text style={s.centrarTexto}>CENTRARME</Text>
          </Pressable>
        )}
      </View>
      <View style={{ paddingHorizontal: 22 }}>
        <Barra pantalla={pantalla} noLeidos={noLeidos} onIr={onIr} />
      </View>
    </View>
  );
}

// ═══════════════════════════════════════════════════════════════
// El escudo de la cooperativa: su logo, o sus iniciales sobre su color.
//
// NUNCA un hueco. Con varias cooperativas en el mismo sistema, una pantalla
// sin marca no se distingue de la de al lado: el chofer no sabe si se
// equivocó de cuenta ni a quién reclamarle. Y un cuadro vacío se lee como que
// la app está rota, mientras que dos letras se leen como "todavía no subieron
// el logo" — que es la verdad, y funciona desde el primer día.
function Marca({ marca, tam = 26 }) {
  const { s, C } = usarTema();
  if (marca?.logo) {
    return <Image source={{ uri: marca.logo }} resizeMode="contain"
      style={[s.marca, { width: tam, height: tam, backgroundColor: '#fff' }]} />;
  }
  return (
    <View style={[s.marca, { width: tam, height: tam,
                             backgroundColor: marca?.color || C.marca }]}>
      <Text style={[s.marcaTexto, { fontSize: Math.round(tam * 0.42) }]}>
        {marca?.iniciales || '·'}
      </Text>
    </View>
  );
}

// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// El botón de pánico. Se DESLIZA y no se toca: un botón de emergencia que
// se dispara con un roce es peor que no tenerlo — el celular va en un
// soporte, en una combi que se mueve, y un falso SOS que moviliza gente
// quema la confianza en el sistema entero.
//
// Y dice la VERDAD sobre si salió: «ENVIANDO…» hasta que el servidor lo
// confirma (el eco por el socket, o la respuesta de `POST /sos`), «ALERTA
// ENVIADA» recién ahí, y «NO SALIÓ — REPETÍ» en rojo si no llegó. Antes
// decía «enviada» al soltar el dedo, con el socket muerto y la alerta en
// ninguna parte (REVISION-2026-09-08.md, A1).
// Despacho vio el SOS: verde lleno con tinta de fondo, arriba del
// deslizador, hasta que se lo toca. Dice quién y a qué hora lo marcó; no
// promete que la ayuda esté en camino (eso lo dice Despacho).
function SosVisto({ visto, onCerrar }) {
  const { s } = usarTema();
  const d = new Date(visto.en || Date.now());
  const hora = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return (
    <Pressable onPress={onCerrar} style={s.sosVisto} accessibilityRole="button">
      <Text style={s.vigiaTitulo}>DESPACHO VIO TU SOS</Text>
      <Text style={s.vigiaTexto}>
        Lo vio {visto.por || 'Despacho'} a las {hora}. Toca para cerrar.
      </Text>
    </Pressable>
  );
}

// El SOS que no salió por internet (PENDIENTES 0.5): por dónde pedir ayuda
// igual. Una llamada o un SMS salen con señal de voz aunque no haya datos.
// Queda hasta que el chofer lo cierra o un reintento sale; la central la carga
// la gerencia, los números de emergencia del Perú están siempre.
const EMERGENCIAS = [['105', 'Policía'], ['106', 'SAMU'], ['116', 'Bomberos']];
// La lista de emergencias (19/12): el botón de al lado del «?». Antes estos
// números sólo aparecían cuando un SOS fallaba, y en un accidente la gente no
// los sabía. Es una llamada común: sale sin internet y no avisa a Despacho.
function telefonosDeEmergencia({ central, serenazgo }) {
  return [
    ['106', 'SAMU', 'Ambulancia'], ['116', 'Bomberos', 'Accidentes y rescate'], ['105', 'Policía', null],
    serenazgo && [serenazgo, 'Serenazgo', null], central && [central, 'Tu central', null],
  ].filter(Boolean);
}
function HojaEmergencias({ C, quieto, central, serenazgo, onCerrar }) {
  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onCerrar(); return true; });
    return () => sub.remove();
  }, [onCerrar]);
  return (
    <Hoja C={C} quieto={quieto} titulo="Emergencias" onCerrar={onCerrar}>
      <Parrafo C={C}>Toca un número y llama. No necesita internet.</Parrafo>
      {telefonosDeEmergencia({ central, serenazgo }).map(([n, quien, detalle]) => (
        <Pressable key={quien} onPress={() => Linking.openURL(`tel:${n}`).catch(() => {})}
          accessibilityRole="button" accessibilityLabel={`Llamar a ${quien}, ${n}`}
          style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, borderRadius: 16,
            paddingHorizontal: 16, paddingVertical: 8, backgroundColor: C.panel, borderWidth: 1, borderColor: C.borde }, pressed && { opacity: 0.55 }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: C.blanco, fontSize: 18, fontWeight: '700' }}>{quien}</Text>
            {!!detalle && <Text style={{ color: C.tenue, fontSize: 14 }}>{detalle}</Text>}
          </View>
          <Text style={{ flexShrink: 1, color: C.rojoTexto, fontSize: n.length > 4 ? 18 : 28, fontWeight: '700', textAlign: 'right' }}>{n}</Text>
        </Pressable>
      ))}
      <Parrafo C={C}>
        Llamar no le avisa a Despacho: para eso, desliza el SOS.{central ? '' : ' Tu empresa todavía no cargó el teléfono de la central.'}
      </Parrafo>
    </Hoja>
  );
}
function textoSmsSos({ combi, nombre, pos }) {
  const donde = pos
    ? ` Estoy en ${pos.lat.toFixed(5)},${pos.lng.toFixed(5)} https://maps.google.com/?q=${pos.lat.toFixed(5)},${pos.lng.toFixed(5)}`
    : ' No tengo mi posición.';
  return `SOS ${combi || ''}${nombre ? ' (' + nombre + ')' : ''}: necesito ayuda.${donde} No salió por la app (sin internet o sin respuesta del servidor).`;
}
function SosSinRed({ fallo, central, combi, nombre, onCerrar }) {
  const { s } = usarTema();
  const abrir = (url) => Linking.openURL(url).catch(() => {});
  return (
    <View style={s.sosSinRed} accessibilityRole="alert">
      <Text style={s.sosSinRedTitulo}>SOS NO SALIÓ</Text>
      <Text style={s.sosSinRedTexto}>
        No se pudo confirmar que llegó (sin internet, o el servidor no respondió). Pide ayuda por teléfono: una llamada o un SMS salen aunque no haya datos.
      </Text>
      {central ? (
        <>
          <Pressable onPress={() => abrir(`tel:${central}`)} style={s.sosSinRedBoton}>
            <Text style={s.sosSinRedBotonTexto}>LLAMAR A LA CENTRAL · {central}</Text>
          </Pressable>
          <Pressable onPress={() => abrir(`sms:${central}?body=${encodeURIComponent(textoSmsSos({ combi, nombre, pos: fallo.pos }))}`)}
            style={s.sosSinRedBoton}>
            <Text style={s.sosSinRedBotonTexto}>MANDAR SMS A LA CENTRAL{fallo.pos ? ' CON TU POSICIÓN' : ''}</Text>
          </Pressable>
        </>
      ) : (
        <Text style={s.sosSinRedTexto}>Tu empresa no cargó el teléfono de la central.</Text>
      )}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {EMERGENCIAS.map(([n, quien]) => (
          <Pressable key={n} onPress={() => abrir(`tel:${n}`)} style={s.sosSinRedChico}>
            <Text style={s.sosSinRedChicoNum}>{n}</Text>
            <Text style={s.sosSinRedChicoQuien}>{quien}</Text>
          </Pressable>
        ))}
      </View>
      <Pressable onPress={onCerrar} hitSlop={8} style={{ alignItems: 'center', marginTop: 10 }}>
        <Text style={s.sosSinRedCerrar}>Cerrar y volver a deslizar el SOS</Text>
      </Pressable>
    </View>
  );
}

function SosDeslizable({ onDisparar }) {
  const { s, C } = usarTema();
  const [ancho, setAncho] = React.useState(0);
  // 'listo' | 'enviando' | 'enviada' | 'fallo'
  const [fase, setFase] = React.useState('listo');
  const disparado = fase !== 'listo';
  const x = React.useRef(new Animated.Value(0)).current;
  const recorrido = Math.max(0, ancho - 78);
  const volver = React.useRef(null);
  React.useEffect(() => () => clearTimeout(volver.current), []);

  const pan = React.useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !disparado,
    onMoveShouldSetPanResponder: () => !disparado,
    // Una vez que el dedo está en el botón, NADIE se lo lleva. Desde que la
    // pantalla también se desliza en horizontal para cambiar de pantalla,
    // esta línea es lo que impide que un pedido de ayuda a medio hacer se
    // convierta en un cambio de pantalla — o, peor, que el chofer crea que
    // pidió ayuda y no la haya pedido. Ver `gestos.js`.
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => {
      x.setValue(Math.max(0, Math.min(g.dx, recorrido)));
    },
    onPanResponderRelease: (_, g) => {
      // Tiene que llegar casi al final. Un 85 % perdona el último tramo,
      // que es donde el dedo se frena solo, sin volverlo disparable de refilón.
      if (recorrido > 0 && g.dx >= recorrido * 0.85) {
        setFase('enviando');
        // Siempre, también con los avisos apagados: es la confirmación del SOS
        Vibration.vibrate(400);
        Animated.timing(x, { toValue: recorrido, duration: 120, useNativeDriver: false }).start();
        // Vuelve solo pasado un rato: que quede la marca de lo que pasó,
        // pero que no quede trabado para siempre si hace falta repetirlo.
        // Si no salió, vuelve antes: hay que poder repetirlo YA.
        const reponer = (ms) => {
          clearTimeout(volver.current);
          volver.current = setTimeout(() => {
            setFase('listo');
            Animated.timing(x, { toValue: 0, duration: 200, useNativeDriver: false }).start();
          }, ms);
        };
        Promise.resolve()
          .then(() => onDisparar?.())
          .then((r) => {
            const salio = !!(r && r.ok);
            setFase(salio ? 'enviada' : 'fallo');
            if (!salio) Vibration.vibrate([0, 200, 100, 200]);
            reponer(salio ? 6000 : 3500);
          })
          .catch(() => { setFase('fallo'); reponer(3500); });
      } else {
        Animated.spring(x, { toValue: 0, useNativeDriver: false }).start();
      }
    },
  }), [recorrido, disparado]);

  return (
    <View style={s.sosPista} onLayout={e => setAncho(e.nativeEvent.layout.width)}>
      <Text style={[s.sosTexto, fase === 'fallo' && { color: C.rojoTexto }]}>
        {fase === 'enviando' ? 'ENVIANDO…'
          : fase === 'enviada' ? 'ALERTA ENVIADA'
          : fase === 'fallo' ? 'NO SALIÓ — REPETÍ'
          : 'Desliza si hay emergencia'}
      </Text>
      <Animated.View {...pan.panHandlers}
        style={[s.sosBoton, { transform: [{ translateX: x }] },
                fase === 'enviada' && { backgroundColor: C.llenoVerde },
                fase === 'enviando' && { backgroundColor: C.llenoAmbar }]}>
        <Text style={[s.sosBotonTexto, (fase === 'enviada' || fase === 'enviando') && { color: C.sobreLleno }]}>{fase === 'enviada' ? '✓' : fase === 'fallo' ? '!' : fase === 'enviando' ? '…' : 'SOS'}</Text>
      </Animated.View>
    </View>
  );
}

// ═══════════════════════════════════════════════════════════════
function Barra({ pantalla, noLeidos, onIr }) {
  const { s, C } = usarTema();
  const total = (noLeidos?.grupo || 0) + (noLeidos?.directo || 0) + (noLeidos?.personal || 0);
  // Acá está el bug que se midió: sin este margen, estos botones quedan
  // DEBAJO de los de Android y hay que insistir para tocarlos. Ver
  // `margenes.js` — un elemento que se toca necesita más aire que un texto.
  return (
    <View style={[s.barraAbajo, margenBarra(useSafeAreaInsets())]}>
      {[['mapa', 'Mapa', 0], ['ruta', 'Ruta', 0], ['chat', 'Chat', total]].map(([id, texto, badge]) => {
        const puesta = pantalla === id;
        return (
          <Pressable key={id} onPress={() => onIr(id)} style={s.tab} accessibilityRole="tab" accessibilityState={{ selected: puesta }}
            accessibilityLabel={badge > 0 ? `${texto}, ${badge} sin leer` : texto}>
            <View>
              <Icono nombre={id} color={puesta ? C.brillante : C.tenue} />
              {badge > 0 && <View style={s.badge}><Text maxFontSizeMultiplier={1} style={s.badgeTexto}>{badge > 99 ? '99+' : badge}</Text></View>}
            </View>
            <Text maxFontSizeMultiplier={1.2} style={[s.tabTexto, puesta && { color: C.blanco }]}>{texto}</Text>
            <View style={[s.tabRaya, puesta && { backgroundColor: C.brillante }]} />
          </Pressable>
        );
      })}
    </View>
  );
}

// ═══════════════════════════════════════════════════════════════
// El chat, con sus TRES canales. El grupo lo ven todos los de la ruta; el
// de la COMBI, Despacho y los que van arriba de ella (hoy y después); el
// PERSONAL, sólo esta persona y Despacho, en la combi que sea. Chofer ↔
// chofer privado no existe y eso lo decide el servidor, no esta pantalla.
// «Reportar» un mensaje de otro: va a Despacho por el canal personal. Si el
// mensaje es de Despacho, a soporte por correo, que es quien queda afuera.
const SOPORTE = 'soporte@microstempo.com';
function HojaReporte({ C, m, abajo, onReportar, onCerrar }) {
  const [motivo, setMotivo] = React.useState('insulto');
  const [enviado, setEnviado] = React.useState(false);
  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onCerrar(); return true; });
    return () => sub.remove();
  }, [onCerrar]);
  const aSoporte = () => Linking.openURL(`mailto:${SOPORTE}?subject=${encodeURIComponent('Reporte de un mensaje')}` +
    `&body=${encodeURIComponent(textoDeReporte(m, motivo))}`).catch(() => {});
  if (enviado) {
    return (
      <Hoja C={C} titulo="Reporte enviado" abajo={abajo} onCerrar={onCerrar}>
        <Parrafo C={C}>Salió para Despacho. Queda en el canal PERSONAL, y por ahí te responden.</Parrafo>
        <Boton C={C} tono="principal" texto="Entendido" onPress={onCerrar} />
      </Hoja>
    );
  }
  const porDespacho = aQuienReportar(m) === 'despacho';
  return (
    <Hoja C={C} titulo="Reportar este mensaje" abajo={abajo} onCerrar={onCerrar}>
      <Parrafo C={C}>{m.quien} · {m.hora}</Parrafo>
      <View accessibilityRole="radiogroup" style={{ gap: 10 }}>
        {Object.entries(MOTIVOS_REPORTE).map(([id, texto]) => (
          <Opcion key={id} C={C} texto={texto} puesta={motivo === id} onPress={() => setMotivo(id)} />
        ))}
      </View>
      {porDespacho && (
        <Boton C={C} tono="principal" texto="Enviar a Despacho"
          onPress={() => { if (onReportar(m, motivo)) setEnviado(true); else onCerrar(); }} />
      )}
      <Boton C={C} tono={porDespacho ? undefined : 'principal'} texto="Escribir a soporte por correo" onPress={aSoporte} />
    </Hoja>
  );
}

function Chat({ mensajes, canal, noLeidos, conectado, pantalla, aviso, onCanal, onEnviar, onReportar, onVoz, onFoto, onIr }) {
  const { s, C } = usarTema();
  const [texto, setTexto] = React.useState('');
  const [verFoto, setVerFoto] = React.useState(null);
  const [reportando, setReportando] = React.useState(null);   // el mensaje, o null
  const cerrarReporte = React.useCallback(() => setReportando(null), []);
  const lista = React.useRef(null);
  const insets = useSafeAreaInsets();
  const margen = margenes(insets, { conBarra: true });
  const alto = useTeclado(insets.bottom);

  const enviar = () => {
    const t = texto.trim();
    if (!t) return;
    // Lo escrito se queda si no salió: antes se borraba igual (22/9).
    if (onEnviar(t) === false) return;
    setTexto('');
  };

  // `paddingBottom` y no `KeyboardAvoidingView`: en Android ese componente sin
  // `behavior` no hace NADA, y la parte que sí resolvía el sistema
  // —achicar la ventana— no ocurre con edge-to-edge. Ver `teclado.js`.
  return (
    <View style={[s.pantalla, margen, { paddingBottom: alto }]}>
      <BarraDeEstado />

      <View style={s.canales}>
        {[['grupo', 'RUTA'], ['directo', 'COMBI'], ['personal', 'PERSONAL']].map(([id, texto]) => (
          <Pressable key={id} onPress={() => onCanal(id)}
            style={[s.canal, canal === id && s.canalActivo]}>
            <Text style={[s.canalTexto, canal === id && { color: C.sobreBrillante }]}>{texto}</Text>
            {noLeidos?.[id] > 0 && canal !== id && (
              <View style={s.badge}><Text style={s.badgeTexto}>{noLeidos[id]}</Text></View>
            )}
          </Pressable>
        ))}
      </View>

      <FlatList
        ref={lista}
        style={{ flex: 1 }}
        data={mensajes}
        keyExtractor={m => m.id}
        onContentSizeChange={() => lista.current?.scrollToEnd({ animated: true })}
        ListEmptyComponent={
          <Text style={s.vacio}>
            {canal === 'grupo'
              ? 'Todavía no hay mensajes en el canal de la ruta.'
              : canal === 'directo'
                ? 'Acá va lo que Despacho habla con tu combi: lo ven el chofer y el cobrador que van arriba, y el que la maneje después.'
                : 'Acá hablas solo tú con Despacho. Te sigue aunque cambies de combi, y no lo ve nadie más.'}
          </Text>
        }
        renderItem={({ item: m }) => (
          <View style={[s.burbuja,
            m.propio && s.burbujaPropia,
            m.tono === 'sos' && s.burbujaSos,
            m.tono === 'despacho' && s.burbujaDespacho]}>
            <View style={s.burbujaCabeza}>
              <Text style={[s.burbujaQuien, { flexShrink: 1 }]}>
                {m.quien}{m.unidad ? ` · ${m.unidad}` : ''} · {m.hora}
              </Text>
              {sePuedeReportar(m) && (
                <Pressable onPress={() => { Keyboard.dismiss(); setReportando(m); }} hitSlop={14}
                  accessibilityRole="button" accessibilityLabel={`Reportar el mensaje de ${m.quien}`}>
                  <Text style={s.burbujaReportar}>Reportar</Text>
                </Pressable>
              )}
            </View>
            {m.audio && <Reproducir uri={m.audio} etiqueta={m.texto} />}
            {m.imagen && (
              // Tocarla la abre entera: en la burbuja entra chica, y lo que
              // se manda —una chapa, un desperfecto— hay que poder mirarlo.
              <Pressable onPress={() => setVerFoto(m.imagen)}>
                <Image source={{ uri: m.imagen }} style={s.miniatura} resizeMode="cover" />
              </Pressable>
            )}
            {/* Una foto sin imagen ya expiró en el servidor: la burbuja se
                queda, con su pie, para que se sepa que existió. */}
            {m.tono === 'foto' && !m.imagen && <Text style={s.expirada}>Foto ya no disponible</Text>}
            {!m.audio && <Text style={s.burbujaTexto}>{m.texto}</Text>}
          </View>
        )}
      />

      <View style={s.escribir}>
        <TextInput
          style={s.campoChat}
          value={texto}
          onChangeText={setTexto}
          placeholder={canal === 'grupo' ? 'Mensaje a la ruta…' : canal === 'personal' ? 'Mensaje solo a Despacho…' : 'Mensaje a Despacho…'}
          placeholderTextColor={C.tenue}
          multiline
          maxLength={500}
          onSubmitEditing={enviar}
        />
        {texto.trim()
          ? <Pressable onPress={enviar} disabled={!conectado}
              style={[s.enviar, !conectado && { opacity: 0.4 }]}>
              <Text style={s.enviarTexto}>➤</Text>
            </Pressable>
          : <>
              <Camara onListo={onFoto} habilitado={conectado} />
              <Grabar onListo={onVoz} habilitado={conectado} />
            </>}
      </View>
      {!conectado && <Text style={s.avisoBarra}>Sin conexión — lo que escribas no va a salir</Text>}
      {/* El aviso de lo que no salió (cupo, sin conexión, foto pesada) se ve
          ACÁ, donde se mandó: sólo lo pintaba la pantalla de la brecha. */}
      {conectado && aviso && <Text style={s.avisoBarra}>{aviso}</Text>}

      <Barra pantalla={pantalla} noLeidos={noLeidos} onIr={onIr} />

      {/* El visor. A pantalla completa y con fondo negro: una foto de la
          calle en una burbuja de 200 px no sirve para decidir nada. */}
      <Modal visible={!!verFoto} transparent animationType="fade"
             onRequestClose={() => setVerFoto(null)}>
        <Pressable style={s.visor} onPress={() => setVerFoto(null)}>
          {verFoto && <Image source={{ uri: verFoto }} style={s.visorFoto} resizeMode="contain" />}
          <Text style={s.visorPie}>Toca para cerrar</Text>
        </Pressable>
      </Modal>
      {reportando && <HojaReporte C={C} m={reportando} abajo={insets.bottom} onReportar={onReportar} onCerrar={cerrarReporte} />}
    </View>
  );
}

// Cuánto levantar la pantalla mientras está el teclado.
//
// Se escuchan los eventos `...DidShow` / `...DidHide` y NO los `...Will`: los
// `Will` solo existen en iOS, y acá el problema es de Android.
function useTeclado(insetAbajo) {
  const [alto, setAlto] = React.useState(0);
  const { alto: altoVentana } = useVentana();

  React.useEffect(() => {
    const abrir = Keyboard.addListener('keyboardDidShow', (e) => {
      setAlto(levantar(e?.endCoordinates?.height, { insetAbajo, altoVentana }));
    });
    const cerrar = Keyboard.addListener('keyboardDidHide', () => setAlto(0));
    return () => { abrir.remove(); cerrar.remove(); };
  }, [insetAbajo, altoVentana]);

  return alto;
}

// ═══════════════════════════════════════════════════════════════
// La foto. Un toque abre la cámara; mantener apretado abre la galería —para
// mandar algo que ya se sacó sin ocupar otro botón en una fila que ya está
// llena.
//
// Se achica ANTES de salir, en `foto.js`. Acá solo se avisa cuánto pesó: en
// una ruta con datos prepago eso no es un detalle de nerd, y es la diferencia
// entre que el chofer use esto o lo apague.
function Camara({ onListo, habilitado }) {
  const { s, C } = usarTema();
  const [ocupado, setOcupado] = React.useState(false);
  const [aviso, setAviso] = React.useState(null);

  const correr = async (fn) => {
    if (ocupado || !habilitado) return;
    setOcupado(true); setAviso(null);
    try {
      const r = await fn();
      if (!r) return;                              // canceló
      if (r.error) { setAviso(r.error); return; }
      const motivo = onListo?.(r.dataUrl);
      if (motivo) { setAviso('La foto no salió'); return; }
      setAviso(comoTexto(r.bytes));
      setTimeout(() => setAviso(null), 3000);
    } catch (e) {
      setAviso('No se pudo usar la cámara');
    } finally {
      setOcupado(false);
    }
  };

  return (
    <View>
      <Pressable onPress={() => correr(tomarFoto)} onLongPress={() => correr(elegirFoto)}
        disabled={!habilitado || ocupado}
        style={[s.camara, (!habilitado || ocupado) && { opacity: 0.4 }]}>
        {ocupado ? <ActivityIndicator color={C.blanco} /> : <Text style={s.camaraTexto}>📷</Text>}
      </Pressable>
      {aviso && <Text style={s.camaraAviso}>{aviso}</Text>}
    </View>
  );
}

// ═══════════════════════════════════════════════════════════════
// Se graba MANTENIENDO APRETADO y se suelta para mandar, como en WhatsApp.
// No es imitación: el chofer tiene una mano en el volante, y mantener es un
// gesto que no pide precisión ni mirar la pantalla. Soltar sin llegar al
// segundo cancela, que es la salida para el toque sin querer.
function Grabar({ onListo, habilitado }) {
  // Con C: el botón se pinta de rojo mientras graba. Faltaba, y mantener
  // apretado el micrófono tiraba «C is not defined» (lo encontró el chequeo
  // de identificadores sin declarar, 03/11)
  const { s, C } = usarTema();
  const grabador = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [grabando, setGrabando] = React.useState(false);
  const [segundos, setSegundos] = React.useState(0);
  const [error, setError] = React.useState(null);
  const desdeRef = React.useRef(0);
  // ¿Sigue el dedo apoyado? Soltar mientras `empezar` todavía esperaba —el
  // permiso la primera vez, preparar el grabador— no hacía nada, y después
  // `empezar` seguía y dejaba el micrófono grabando sin nadie apretando: a
  // los 60 s se mandaba sola a toda la ruta (barrido del 22/9).
  const apretadoRef = React.useRef(false);
  const grabandoRef = React.useRef(false);

  const soltar = React.useCallback(async (cancelar = false) => {
    apretadoRef.current = false;
    // Sin grabación en curso no hay nada que parar ni que mandar: `empezar`
    // ve el dedo levantado y se detiene solo.
    if (!grabandoRef.current) return;
    grabandoRef.current = false;
    setGrabando(false);
    const dur = Math.round((Date.now() - desdeRef.current) / 1000);
    try {
      await grabador.stop();
      // Menos de un segundo es un toque sin querer, no una nota.
      if (cancelar || dur < 1 || !grabador.uri) return;
      const motivo = onListo?.(await aDataUrl(grabador.uri), dur);
      if (motivo) setError(motivo === 'muy-larga' ? 'La nota pesa demasiado' : 'No se pudo enviar');
    } catch (e) { setError('No se pudo enviar'); }
  }, [grabador, onListo]);

  React.useEffect(() => {
    if (!grabando) return;
    const t = setInterval(() => {
      const s = Math.round((Date.now() - desdeRef.current) / 1000);
      setSegundos(s);
      if (s >= MAX_SEGUNDOS) soltar();   // se corta sola en el tope
    }, 500);
    return () => clearInterval(t);
  }, [grabando, soltar]);

  const empezar = async () => {
    apretadoRef.current = true;
    setError(null);
    if (!habilitado) return;
    if (!(await pedirPermisoMicrofono())) { setError('Sin permiso de micrófono'); return; }
    // El diálogo del permiso se lleva el toque: con el dedo levantado no se
    // graba. La próxima vez que apriete, ya con permiso, graba normal.
    if (!apretadoRef.current) return;
    try {
      await grabador.prepareToRecordAsync();
      if (!apretadoRef.current) return;
      grabador.record();
      grabandoRef.current = true;
      desdeRef.current = Date.now();
      setSegundos(0);
      setGrabando(true);
      vibrarSiSePuede(40);
    } catch (e) { grabandoRef.current = false; setError('No se pudo grabar'); }
  };

  return (
    <View>
      {(grabando || error) && (
        <Text style={s.grabandoAviso}>
          {error || `● Grabando ${segundos}s — suelta para enviar`}
        </Text>
      )}
      <Pressable
        onPressIn={empezar}
        onPressOut={() => soltar(false)}
        disabled={!habilitado}
        style={[s.enviar, grabando && { backgroundColor: C.llenoRojo },
                !habilitado && { opacity: 0.4 }]}>
        <Text style={s.enviarTexto}>{grabando ? '●' : '🎤'}</Text>
      </Pressable>
    </View>
  );
}

function Reproducir({ uri, etiqueta }) {
  const { s } = usarTema();
  const reproductor = useAudioPlayer({ uri });
  const [sonando, setSonando] = React.useState(false);
  return (
    <Pressable
      onPress={() => {
        if (sonando) { reproductor.pause(); setSonando(false); return; }
        reproductor.seekTo(0);
        reproductor.play();
        setSonando(true);
      }}
      style={s.reproducir}>
      <Text style={s.reproducirIcono}>{sonando ? '❚❚' : '▶'}</Text>
      <Text style={s.burbujaTexto}>{etiqueta}</Text>
    </Pressable>
  );
}

function crearEstilos(C) { return StyleSheet.create({
  // SIN padding: lo pone `margenes()` en cada pantalla, porque depende de
  // dónde terminan las barras de Android y eso cambia por teléfono. Un
  // número fijo acá fue lo que dejó el botón de CHAT debajo de los botones
  // del sistema. Ver `margenes.js`.
  pantalla: { flex: 1, backgroundColor: C.fondo },
  tituloChico: { fontFamily: 'monospace', fontSize: 12, letterSpacing: 2, color: C.cielo, textAlign: 'center' },
  subtitulo: { fontSize: 14, color: C.tenue, textAlign: 'center', marginTop: 6, marginBottom: 28 },
  // Rótulos en la sans a 13 px; la mono queda para datos, a 12 como mínimo
  // (auditoría de UI, A4: había rótulos de 10 px en mono con tracking)
  rotulo: { fontSize: 13, fontWeight: '700', letterSpacing: 0.3, color: C.cielo, marginTop: 14 },
  campo: {
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.borde, borderRadius: 10,
    color: C.blanco, fontSize: 18, padding: 14, marginTop: 6,
  },
  error: { color: C.rojoTexto, fontSize: 13, fontWeight: '700', marginTop: 14 },
  boton: { backgroundColor: C.brillante, borderRadius: 14, padding: 18, alignItems: 'center', marginTop: 26 },
  botonTexto: { color: C.sobreBrillante, fontSize: 20, fontWeight: '900', letterSpacing: 2 },
  privacidad: { minHeight: 44, justifyContent: 'center', alignItems: 'center', marginTop: 14 },
  privacidadTexto: { color: C.blanco, fontSize: 15, textDecorationLine: 'underline' },
  pie: { color: C.tenue, fontSize: 12, textAlign: 'center', marginTop: 8, fontFamily: 'monospace' },
  // Contorno, no relleno: es una llamada, no el SOS. El rojo lleno queda para
  // lo que dispara una alarma.
  emergenciaSinSesion: { borderWidth: 2, borderColor: C.rojo, borderRadius: 12, paddingVertical: 14, paddingHorizontal: 10, alignItems: 'center', marginTop: 22 },
  emergenciaSinSesionTexto: { color: C.rojoTexto, fontSize: 14, fontWeight: '900', letterSpacing: 0.5, textAlign: 'center' },

  barra: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  chip: { fontSize: 14, fontWeight: '700' },
  avisoBarra: { color: C.ambarTexto, fontSize: 15, lineHeight: 20, marginTop: 10 },
  // El vigía de la puerta: ámbar lleno con tinta de fondo, lo más fuerte
  // que hay sin ser el rojo de la emergencia
  vigiaPuerta: { backgroundColor: C.llenoAmbar, borderRadius: 18, padding: 14 },
  sosVisto: { backgroundColor: C.llenoVerde, borderRadius: 14, padding: 14, marginHorizontal: 16, marginBottom: 10 },
  // El SOS sin internet: fondo de la pantalla con el borde del SOS, y los
  // botones grandes en rojo (es la emergencia, el único uso del rojo)
  sosSinRed: { backgroundColor: C.fondo, borderWidth: 3, borderColor: C.rojo, borderRadius: 14, padding: 14, marginHorizontal: 16, marginBottom: 10 },
  sosSinRedTitulo: { color: C.rojoTexto, fontSize: 22, fontWeight: '900', letterSpacing: 1, textAlign: 'center' },
  sosSinRedTexto: { color: C.blanco, fontSize: 14, lineHeight: 19, textAlign: 'center', marginTop: 6, marginBottom: 10 },
  sosSinRedBoton: { backgroundColor: C.llenoRojo, borderRadius: 12, paddingVertical: 15, paddingHorizontal: 10, alignItems: 'center', marginBottom: 8 },
  // Lo escrito sobre el rojo es un token: tinta oscura de día (5,4:1) y blanco
  // de noche (5,2:1); la tinta de fondo daba 3,9 de noche
  sosSinRedBotonTexto: { color: C.sobreRojo, fontSize: 15, fontWeight: '900', letterSpacing: 0.5, textAlign: 'center' },
  sosSinRedChico: { flex: 1, backgroundColor: C.panel, borderWidth: 1, borderColor: C.borde, borderRadius: 10, paddingVertical: 9, alignItems: 'center' },
  sosSinRedChicoNum: { color: C.blanco, fontSize: 16, fontWeight: '900' },
  sosSinRedChicoQuien: { color: C.cielo, fontSize: 12, fontWeight: '700' },
  sosSinRedCerrar: { color: C.cielo, fontSize: 13, textDecorationLine: 'underline' },
  vigiaTitulo: { color: C.sobreLleno, fontSize: 18, fontWeight: '900', letterSpacing: 0.5 },
  vigiaTexto: { color: C.sobreLleno, fontSize: 14, marginTop: 4, lineHeight: 19 },
  vigiaBoton: {
    marginTop: 10, borderWidth: 2, borderColor: C.sobreLleno, borderRadius: 10,
    paddingVertical: 11, alignItems: 'center',
  },
  vigiaBotonTexto: { color: C.sobreLleno, fontSize: 16, fontWeight: '700' },
  // ¿En qué combi sales?
  combiRotulo: { color: C.blanco, fontSize: 15, fontWeight: '700', marginBottom: 8 },
  combiFila: {
    flexGrow: 1, flexBasis: 146, flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.borde, borderRadius: 16,
    paddingHorizontal: 13, paddingVertical: 9,
  },
  combiFilaElegida: { borderWidth: 2, borderColor: C.brillante, paddingHorizontal: 12, paddingVertical: 8 },
  combiCodigo: { color: C.blanco, fontSize: 18, fontWeight: '700' },
  combiPlaca: { color: C.cielo, fontSize: 12, letterSpacing: 0.5, fontFamily: 'monospace' },
  combiEstado: { color: C.tenue, fontSize: 14 },
  combiQuien: { fontSize: 14, fontWeight: '900' },
  combiConfirmar: { backgroundColor: C.panel, borderWidth: 2, borderColor: C.ambar, borderRadius: 12, padding: 12 },
  combiConfirmarTexto: { color: C.blanco, fontSize: 16, lineHeight: 22 },
  combiRelevo: { flex: 1, backgroundColor: C.llenoAmbar, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  combiRelevoTexto: { color: C.sobreLleno, fontSize: 16, fontWeight: '700' },
  combiCancelar: { flex: 1, borderWidth: 1, borderColor: C.borde, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  combiCancelarTexto: { color: C.cielo, fontSize: 16, fontWeight: '700' },
  diagnostico: { color: C.tenue, fontSize: 12, fontFamily: 'monospace', marginTop: 8 },

  centro: { flex: 1, justifyContent: 'center' },
  rotulo: { color: C.blanco, fontSize: 18, fontWeight: '700' },
  perfilNombre: { color: C.blanco, fontSize: 30, lineHeight: 36, fontWeight: '700' },
  resumen: { backgroundColor: C.brillante, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 14 },
  resumenTexto: { color: C.sobreBrillante, fontSize: 14, lineHeight: 19 },
  resumenVentana: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 12 },
  resumenGrande: { color: C.sobreBrillante, fontSize: 40, lineHeight: 46, fontWeight: '700' },
  resumenNumero: { color: C.sobreBrillante, fontSize: 22, lineHeight: 28, fontWeight: '700' },
  resumenMas: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, marginTop: 6 },
  dia: { flexGrow: 1, minWidth: 44, alignItems: 'center', paddingVertical: 8, borderRadius: 14 },
  diaTexto: { color: C.tenue, fontSize: 14 },
  diaNumero: { color: C.blanco, fontSize: 17, fontWeight: '700' },
  diaPunto: { width: 5, height: 5, borderRadius: 3, marginTop: 3 },
  turno: {
    flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 66, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 10,
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.linea,
  },
  turnoHoras: { color: C.blanco, fontSize: 20, fontWeight: '700' },
  puertaCuerpo: { flexGrow: 1, gap: 10, paddingBottom: 2 },
  rutaCuerpo: { flexGrow: 1, gap: 10 },
  saludo: { color: C.tenue, fontSize: 22 },
  tarjeta: { backgroundColor: C.panel, borderWidth: 1, borderColor: C.linea, borderRadius: 22, padding: 18 },
  brecha: {
    flexGrow: 1, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 12, paddingVertical: 10,
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.linea,
  },
  insRuta: { fontSize: 20, fontWeight: '600', color: C.blanco, lineHeight: 26, marginTop: 4 },
  otra: {
    flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 6, minHeight: 58,
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.linea,
  },
  sinSenalTitulo: { fontSize: 26, fontWeight: '700', color: C.ambarTexto },
  sinSenalTexto: { fontSize: 17, color: C.blanco, marginTop: 10, lineHeight: 25 },
  filaRotulo: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  ladoEtiqueta: { fontSize: 19, fontWeight: '900', letterSpacing: 1 },
  ladoEtiquetaSec: { fontSize: 17, fontWeight: '900', color: C.secundario },
  ladoUnidad: { fontSize: 15, fontWeight: '700', color: C.tenue },
  digitos: { fontSize: 108, fontWeight: '900', letterSpacing: -5, lineHeight: 118 },
  digitosSec: { fontSize: 58, fontWeight: '900', letterSpacing: -2 },
  instruccion: { fontSize: 16, color: C.ins, marginTop: 10, lineHeight: 24 },

  // ── SOS ──────────────────────────────────────────────────────
  sosPista: {
    height: 62, borderRadius: 20, backgroundColor: C.panel,
    borderWidth: 1, borderColor: C.borde,
    justifyContent: 'center', marginTop: 10, overflow: 'hidden',
  },
  sosTexto: {
    position: 'absolute', left: 90, right: 12,
    color: C.tenue, fontSize: 15, fontWeight: '600',
  },
  sosBoton: {
    width: 70, height: 54, margin: 3, borderRadius: 15,
    backgroundColor: C.llenoRojo, alignItems: 'center', justifyContent: 'center',
  },
  sosBotonTexto: { color: C.sobreRojo, fontSize: 18, fontWeight: '900', letterSpacing: 1 },
  // El "¿qué pasó?" de después del SOS. Botones grandes: se tocan con el
  // pulgar, posiblemente arriba de la combi y con apuro.
  tipoSosCaja: {
    borderRadius: 16, borderWidth: 1, borderColor: C.rojo,
    backgroundColor: C.panel, padding: 12, marginTop: 10,
  },
  tipoSosTitulo: {
    color: C.rojoTexto, fontSize: 13, fontWeight: '900', letterSpacing: 1,
    textAlign: 'center',
  },
  filaTipoSos: { flexDirection: 'row', gap: 8, marginTop: 10 },
  botonTipoSos: {
    flex: 1, minHeight: 52, borderRadius: 12, borderWidth: 1, borderColor: C.borde,
    backgroundColor: C.fondo, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 4, paddingVertical: 8,
  },
  botonTipoSosTexto: {
    color: C.brillante, fontSize: 12, fontWeight: '900', letterSpacing: 0.5,
    textAlign: 'center',
  },
  tipoSosCerrar: { alignSelf: 'center', marginTop: 10, padding: 4 },
  tipoSosCerrarTexto: { color: C.tenue, fontSize: 12 },

  // ── Perfil ───────────────────────────────────────────────────
  // Un cobrador de la combi: quién es arriba, sus horas y sus botones abajo
  cobradorFila: {
    borderRadius: 12, padding: 12, marginTop: 10,
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.linea,
  },
  cobradorNombre: { color: C.blanco, fontSize: 17, fontWeight: '700' },
  cobradorDato: { color: C.tenue, fontSize: 14, marginTop: 2 },
  cobradorBotones: { flexDirection: 'row', gap: 8, marginTop: 10 },
  // Los tres modos de aviso, en una fila. `minHeight` y no `height`: con la
  // letra del teléfono en grande el botón crece en vez de cortar el texto
  // Mi semana / mis turnos: una fila por dato, el número a la derecha

  // ── Presencia ────────────────────────────────────────────────
  filaPresencia: { flexDirection: 'row', gap: 10, marginTop: 10 },
  deshacerAusente: {
    height: 50, borderRadius: 16, borderWidth: 2, borderColor: C.ambar, backgroundColor: C.panel,
    alignItems: 'center', paddingLeft: 14, paddingRight: 4,
  },
  deshacerAusenteTexto: { flex: 1, color: C.ambarTexto, fontSize: 15, fontWeight: '700' },
  deshacerAusenteBoton: { height: 36, borderRadius: 10, backgroundColor: C.llenoAmbar, paddingHorizontal: 16, justifyContent: 'center' },
  deshacerAusenteBotonTexto: { color: C.sobreLleno, fontSize: 16, fontWeight: '700' },
  botonTrafico: {
    minHeight: 50, borderRadius: 16, borderWidth: 1, borderColor: C.borde,
    backgroundColor: C.panel, alignItems: 'center', justifyContent: 'center',
    marginTop: 10, paddingHorizontal: 12, paddingVertical: 6,
  },
  botonPresencia: {
    flex: 1, minHeight: 50, borderRadius: 16, borderWidth: 1, borderColor: C.borde, paddingHorizontal: 6,
    backgroundColor: C.panel, alignItems: 'center', justifyContent: 'center',
  },
  botonPresenciaTexto: { color: C.blanco, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  botonAncho: {
    height: 58, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
    marginTop: 26,
  },
  // Centrado también cuando pasa a dos líneas: `alignItems` centra la caja del
  // texto, no sus renglones, y salía pegado a la izquierda (21/12)
  botonAnchoTexto: { color: C.sobreLleno, fontSize: 17, fontWeight: '900', letterSpacing: 1.5, textAlign: 'center' },

  // ── Mapa ─────────────────────────────────────────────────────
  mapaCaja: { flex: 1, overflow: 'hidden' },
  // La pista va ABAJO y no en el centro: en el centro tapa justo la zona
  // donde el chofer se está buscando a sí mismo.
  pistaMapa: {
    position: 'absolute', bottom: 16, alignSelf: 'center',
    backgroundColor: C.panel + 'E6', borderWidth: 1, borderColor: C.linea,
    borderRadius: 100, paddingVertical: 7, paddingHorizontal: 16,
  },
  pistaMapaTexto: {
    fontSize: 12, fontWeight: '700', letterSpacing: 0.5, color: C.cielo,
  },
  soltar: {
    position: 'absolute', top: 12, right: 16,
    backgroundColor: C.brillante, borderRadius: 10,
    paddingHorizontal: 16, paddingVertical: 10,
  },
  soltarTexto: { color: C.sobreBrillante, fontSize: 12, fontWeight: '900', letterSpacing: 1.5 },
  centrar: {
    position: 'absolute', right: 16, bottom: 16,
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.borde,
    borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10,
  },
  centrarTexto: { color: C.cielo, fontSize: 12, fontWeight: '900', letterSpacing: 1 },

  // ── Marca de la cooperativa ──────────────────────────────────
  marca: { borderRadius: 6, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  marcaTexto: { color: '#fff', fontWeight: '900', letterSpacing: 0.5 },

  // ── Entrar / tema ────────────────────────────────────────────
  campoConBoton: {
    flexDirection: 'row', alignItems: 'center', marginTop: 6,
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.borde, borderRadius: 10,
  },
  campoSinBorde: { flex: 1, marginTop: 0, borderWidth: 0, backgroundColor: 'transparent' },
  ojo: { paddingHorizontal: 14, paddingVertical: 14 },
  ojoTexto: { color: C.cielo, fontSize: 12, fontWeight: '900', letterSpacing: 0.5 },
  // La clave a la vista, debajo del campo: en mono, para distinguir 0 de O
  claveVista: { color: C.blanco, fontSize: 18, fontFamily: 'monospace', marginTop: -6, marginBottom: 10, letterSpacing: 1 },

  // ── Foto ─────────────────────────────────────────────────────
  camara: {
    width: 50, height: 50, borderRadius: 12, backgroundColor: C.panel,
    borderWidth: 1, borderColor: C.borde,
    alignItems: 'center', justifyContent: 'center',
  },
  camaraTexto: { fontSize: 22 },
  // Cuánto pesó. En una ruta con datos prepago no es un detalle de nerd.
  camaraAviso: {
    position: 'absolute', bottom: 54, right: 0, width: 120, textAlign: 'right',
    color: C.tenue, fontSize: 12,
  },
  miniatura: {
    width: 200, height: 150, borderRadius: 10, marginTop: 6,
    backgroundColor: C.fondo,
  },
  expirada: { color: C.tenue, fontSize: 13, fontStyle: 'italic', marginTop: 4 },
  visor: {
    flex: 1, backgroundColor: '#000000EE',
    alignItems: 'center', justifyContent: 'center',
  },
  visorFoto: { width: '100%', height: '85%' },
  visorPie: { color: C.tenue, fontSize: 13, marginTop: 10 },

  // ── Navegación ───────────────────────────────────────────────
  barraAbajo: {
    flexDirection: 'row', borderTopWidth: 1, borderTopColor: C.linea, marginTop: 10, paddingTop: 4,
  },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 4, gap: 2 },
  tabTexto: { color: C.tenue, fontSize: 14, fontWeight: '600' },
  tabRaya: { width: 34, height: 3, borderRadius: 3 },
  badge: {
    position: 'absolute', left: 14, top: -4,
    minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5,
    backgroundColor: C.brillante, alignItems: 'center', justifyContent: 'center',
  },
  badgeTexto: { color: C.sobreBrillante, fontSize: 12, fontWeight: '900' },

  // ── Chat ─────────────────────────────────────────────────────
  canales: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  canal: {
    flex: 1, paddingVertical: 11, borderRadius: 10,
    backgroundColor: C.panel, borderWidth: 1, borderColor: C.borde,
    alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8,
  },
  canalActivo: { backgroundColor: C.brillante, borderColor: C.brillante },
  canalTexto: { color: C.tenue, fontSize: 13, fontWeight: '900', letterSpacing: 1.5 },
  vacio: { color: C.tenue, fontSize: 14, textAlign: 'center', marginTop: 40, paddingHorizontal: 20, lineHeight: 21 },
  burbuja: {
    backgroundColor: C.panel, borderRadius: 12, padding: 11,
    marginBottom: 8, maxWidth: '88%', alignSelf: 'flex-start',
  },
  burbujaPropia: { alignSelf: 'flex-end', backgroundColor: C.burbujaPropia },
  burbujaDespacho: { borderLeftWidth: 3, borderLeftColor: C.brillante },
  burbujaSos: { backgroundColor: C.burbujaSos, borderLeftWidth: 3, borderLeftColor: C.rojo },
  burbujaCabeza: { flexDirection: 'row', justifyContent: 'space-between', gap: 14 },
  burbujaReportar: { color: C.tenue, fontSize: 12, textDecorationLine: 'underline' },
  burbujaQuien: {
    fontFamily: 'monospace', fontSize: 12, letterSpacing: 0.5,
    color: C.cielo, marginBottom: 3,
  },
  burbujaTexto: { color: C.blanco, fontSize: 15, lineHeight: 21 },
  escribir: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 6 },
  campoChat: {
    flex: 1, backgroundColor: C.panel, borderWidth: 1, borderColor: C.borde,
    borderRadius: 12, color: C.blanco, fontSize: 16, padding: 12, maxHeight: 110,
  },
  enviar: {
    width: 50, height: 50, borderRadius: 12, backgroundColor: C.brillante,
    alignItems: 'center', justifyContent: 'center',
  },
  enviarTexto: { color: C.sobreBrillante, fontSize: 20 },
  grabandoAviso: {
    color: C.ambarTexto, fontSize: 12, fontWeight: '700',
    position: 'absolute', bottom: 56, right: 0, width: 220, textAlign: 'right',
  },
  reproducir: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  reproducirIcono: {
    color: C.sobreBrillante, fontSize: 13, width: 30, height: 30, borderRadius: 15,
    backgroundColor: C.brillante, textAlign: 'center', lineHeight: 30,
  },
}); }
