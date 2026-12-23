// El reloj marcador de la puerta: como el que los micros marcan en la pared
// del terminal, con la hora en el formato de nuestro cronómetro. Reemplaza
// al deslizador de SALIR A RUTA (pedido del 21/12).
//
// Salir sigue siendo un gesto DELIBERADO: hay que mantenerlo apretado 0,7 s.
// Un toque suelto, o el dedo que se corre para cambiar de pantalla, no saca
// a nadie a ruta.
//
// Y dice la verdad: la tarjeta baja mientras se intenta («Marcando salida»)
// y se sella recién cuando la salida quedó declarada (`salio`). Si falta un
// permiso, o la combi la maneja otro y hay que confirmar el relevo, vuelve
// sin sello.
//
// Está hecho en capas, cada una con su <Svg>, para mover sólo la tarjeta y
// la tecla con el driver nativo. No usa filtros: el desenfoque de Android es
// caro, y la sombra sale igual con rectángulos apilados.
import React from 'react';
import { View, Animated, Easing, PanResponder, StyleSheet } from 'react-native';
import Svg, { Path, Rect, Circle, G, Defs, LinearGradient, Stop, ClipPath, Text as T } from 'react-native-svg';
import { vibrarSiSePuede, prepararReloj, sonarReloj, callarTecla } from './sonidos';

export const MANTENER_MS = 700;
const LADO = 340;              // el dibujo está en una retícula de 340 × 340
const TOPE_MARCANDO_MS = 25_000;

const dos = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${dos(d.getHours())}:${dos(d.getMinutes())}`;
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
const fecha = (d) => `${DIAS[d.getDay()]} ${d.getDate()} ${MESES[d.getMonth()]}`;

const CAJA = 'M18 118H322Q328 118 328 126V302Q328 326 304 326H36Q12 326 12 302V126Q12 118 18 118Z';

function Degradado({ id, de, a, x2 = 0, y2 = 1 }) {
  return (
    <LinearGradient id={id} x1="0" y1="0" x2={x2} y2={y2}>
      <Stop offset="0" stopColor={de} /><Stop offset="1" stopColor={a} />
    </LinearGradient>
  );
}

// Lo que queda detrás de la tarjeta: la sombra en la pared, el techo y la ranura
const Atras = React.memo(function Atras({ C, k }) {
  return (
    <Svg width={LADO * k} height={LADO * k} viewBox="0 0 340 340" style={StyleSheet.absoluteFill}>
      <Defs><Degradado id="rjTecho" de={C.relojTecho2} a={C.relojTecho} /></Defs>
      {[0, 1, 2, 3, 4].map(i => (
        <Rect key={i} x={10 + i * 3} y={124 + i * 3} width={320 - i * 6} height={214 - i * 4}
          rx={32 - i * 2} fill={C.relojFondo} opacity={0.05} />
      ))}
      <Path d="M44 92H296Q302 92 306 96L322 118H18L34 96Q38 92 44 92Z" fill="url(#rjTecho)" />
      <Rect x={66} y={99} width={208} height={9} rx={4.5} fill={C.relojLcd} />
    </Svg>
  );
});

const Tarjeta = React.memo(function Tarjeta({ C, k, combi, sello }) {
  return (
    <Svg width={LADO * k} height={160 * k} viewBox="0 0 340 160">
      <Defs>
        <LinearGradient id="rjSombraTarjeta" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0.55" stopColor={C.relojFondo} stopOpacity="0" />
          <Stop offset="1" stopColor={C.relojFondo} stopOpacity="0.38" />
        </LinearGradient>
      </Defs>
      <Rect x={76} y={10} width={188} height={150} rx={9} fill={C.relojPapel} />
      <Path d="M76 40V19Q76 10 85 10H255Q264 10 264 19V40Z" fill={C.relojCaja} />
      <Circle cx={170} cy={25} r={5} fill={C.relojFondo} />
      <Path d="M90 25h50M200 25h50" stroke={C.relojNum} strokeOpacity={0.75} strokeWidth={4} strokeLinecap="round" />
      {/* Una placa larga no llega al sello: se achica la letra */}
      <T x={88} y={76} fontSize={combi.length > 7 ? Math.max(12, Math.round(25 * 6.4 / combi.length)) : 25}
        fontWeight="900" letterSpacing={-0.6} fill={C.relojPapelTexto}>{combi}</T>
      {!!sello && (
        <G transform="rotate(-7 222 68)">
          <Rect x={190} y={48} width={64} height={39} rx={5} fill="none" stroke={C.relojSello} strokeWidth={2.5} />
          <T x={222} y={62} fontSize={11} fontWeight="900" textAnchor="middle" fill={C.relojSello}>SALIDA</T>
          <T x={222} y={81} fontSize={19} fontWeight="900" textAnchor="middle" fill={C.relojSello}>{sello}</T>
        </G>
      )}
      <Rect x={76} y={41} width={188} height={64} fill="url(#rjSombraTarjeta)" />
    </Svg>
  );
});

// El frente: el labio de la ranura, la caja, la pantalla hundida y el hueco de la tecla
const Frente = React.memo(function Frente({ C, k }) {
  return (
    <Svg width={LADO * k} height={LADO * k} viewBox="0 0 340 340" style={StyleSheet.absoluteFill}>
      <Defs>
        <LinearGradient id="rjCaja" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={C.relojLuz} /><Stop offset="0.12" stopColor={C.relojCaja} />
          <Stop offset="0.8" stopColor={C.relojSombra} /><Stop offset="1" stopColor={C.relojFondo} />
        </LinearGradient>
        <LinearGradient id="rjLado" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={C.relojNum} stopOpacity="0.28" /><Stop offset="0.07" stopColor={C.relojNum} stopOpacity="0" />
          <Stop offset="0.9" stopColor={C.relojLcd} stopOpacity="0" /><Stop offset="1" stopColor={C.relojLcd} stopOpacity="0.32" />
        </LinearGradient>
        <Degradado id="rjPantalla" de={C.relojLcd} a={C.relojLcd2} />
        <ClipPath id="rjVidrio"><Rect x={34} y={136} width={272} height={102} rx={13} /></ClipPath>
      </Defs>
      <Path d="M22 112.5H318L322 118H18Z" fill={C.relojTecho} />
      <Path d={CAJA} fill="url(#rjCaja)" />
      <Path d={CAJA} fill="url(#rjLado)" />
      <Path d="M19 119.5H321" stroke={C.relojNum} strokeOpacity={0.7} strokeWidth={2} strokeLinecap="round" />
      <Rect x={29} y={131} width={282} height={112} rx={18} fill={C.relojFondo} />
      <Path d="M31 228Q32 242 47 242H293Q308 242 309 228" fill="none" stroke={C.relojLuz} strokeWidth={2} opacity={0.8} />
      <Rect x={34} y={136} width={272} height={102} rx={13} fill="url(#rjPantalla)" />
      <G clipPath="url(#rjVidrio)">
        <Path d="M196 130H262L206 244H140Z" fill={C.relojNum} opacity={0.045} />
      </G>
      <Rect x={38} y={250} width={264} height={70} rx={19} fill={C.relojLcd} opacity={0.5} />
      <Rect x={44} y={262} width={252} height={54} rx={14} fill={C.relojCanto} />
    </Svg>
  );
});

// Lo único que cambia cada segundo. `listo`: true, false, o null si todavía
// no se sabe (ahí no se afirma nada).
function Hora({ C, k, listo }) {
  const [ahora, setAhora] = React.useState(() => new Date());
  React.useEffect(() => {
    let t;
    const tic = () => { setAhora(new Date()); t = setTimeout(tic, 1000 - (Date.now() % 1000)); };
    t = setTimeout(tic, 1000 - (Date.now() % 1000));
    return () => clearTimeout(t);
  }, []);
  return (
    <Svg width={LADO * k} height={LADO * k} viewBox="0 0 340 340" style={StyleSheet.absoluteFill}>
      {listo != null && (<>
        <Circle cx={50} cy={154} r={4.5} fill={listo ? C.relojLcdTexto : 'none'} stroke={C.relojLcdTexto} strokeWidth={2} />
        <T x={61} y={160} fontSize={15.5} fontWeight="600" fill={C.relojLcdTexto}>{listo ? 'GPS listo' : 'GPS no listo'}</T>
      </>)}
      <T x={292} y={160} fontSize={15.5} fontWeight="600" textAnchor="end" fill={C.relojLcdTexto}>{fecha(ahora)}</T>
      <T x={45} y={225} fontSize={69} fontWeight="900" letterSpacing={-2} fill={C.relojNum}>{hhmm(ahora)}</T>
      <T x={294} y={225} fontSize={28} fontWeight="900" textAnchor="end" opacity={0.8} fill={C.relojNum}>{dos(ahora.getSeconds())}</T>
    </Svg>
  );
}

const Tecla = React.memo(function Tecla({ C, k, pista }) {
  const letra = (
    <Svg width={252 * k} height={54 * k} viewBox="44 254 252 54" style={StyleSheet.absoluteFill}>
      <T x={170} y={279} fontSize={21} fontWeight="900" letterSpacing={0.3} textAnchor="middle" fill={C.relojLetra}>SALIR A RUTA</T>
      <T x={170} y={299} fontSize={15.5} fontWeight="600" textAnchor="middle" fill={C.relojLetra}>{pista}</T>
    </Svg>
  );
  return letra;
});
const TeclaFondo = React.memo(function TeclaFondo({ C, k }) {
  return (
    <Svg width={252 * k} height={54 * k} viewBox="44 254 252 54" style={StyleSheet.absoluteFill}>
      <Defs><Degradado id="rjTecla" de={C.relojTecla} a={C.relojTecla2} /></Defs>
      <Rect x={44} y={254} width={252} height={54} rx={14} fill="url(#rjTecla)" />
    </Svg>
  );
});

const mover = (valor, toValue, duration, easing = Easing.out(Easing.cubic)) =>
  Animated.timing(valor, { toValue, duration, easing, useNativeDriver: true });

// `onDisparar` intenta salir y promete true si salió; `salio` pasa a true
// cuando la salida quedó declarada; `onSellado` avisa que la animación ya
// terminó y la pantalla puede cambiar.
export function RelojMarcador({ C, combi, gpsListo, salio, onDisparar, onSellado, quieto }) {
  const [tam, setTam] = React.useState(0);
  const [pista, setPista] = React.useState('Mantén apretado');
  const [sello, setSello] = React.useState(null);
  const v = React.useRef(null);
  if (!v.current) v.current = {
    tecla: new Animated.Value(0), avance: new Animated.Value(0), tarjeta: new Animated.Value(0),
    golpe: new Animated.Value(0), giroX: new Animated.Value(0), giroY: new Animated.Value(0),
  };
  const a = v.current;
  // Lo que miran los gestos y los relojes: siempre lo de ahora
  const vivo = React.useRef({});
  Object.assign(vivo.current, { onDisparar, onSellado, salio, quieto, tam });
  const espera = React.useRef(null), tope = React.useRef(null);
  const ocupado = React.useRef(false);
  const marcadoEn = React.useRef(0);
  const montado = React.useRef(true);
  React.useEffect(() => {
    montado.current = true;
    prepararReloj();
    return () => { montado.current = false; callarTecla(); clearTimeout(espera.current); clearTimeout(tope.current); };
  }, []);

  const enderezar = () => { mover(a.giroX, 0, 200).start(); mover(a.giroY, 0, 200).start(); };
  const soltar = () => { mover(a.tecla, 0, 120).start(); mover(a.avance, 0, 200).start(); enderezar(); };
  const reponer = (texto = 'Mantén apretado') => {
    clearTimeout(tope.current);
    ocupado.current = false;
    if (!montado.current) return;
    setPista(texto); setSello(null);
    soltar(); mover(a.tarjeta, 0, 320).start();
  };

  const disparar = () => {
    if (ocupado.current) return;
    ocupado.current = true;
    marcadoEn.current = Date.now();
    enderezar();
    setPista('Marcando salida');
    vibrarSiSePuede([0, 50, 40, 70]);
    callarTecla(); sonarReloj('baja');
    if (!vivo.current.quieto) {
      mover(a.tarjeta, 1, 120).start();
      Animated.sequence([mover(a.golpe, 1, 80, Easing.linear), mover(a.golpe, 0, 120, Easing.linear)]).start();
    } else a.avance.setValue(1);
    // Si Android no contesta nunca (un diálogo de permisos perdido), el
    // reloj no puede quedar trabado: se vuelve a poder apretar
    tope.current = setTimeout(() => { if (!vivo.current.salio) reponer(); }, TOPE_MARCANDO_MS);
    Promise.resolve()
      .then(() => vivo.current.onDisparar?.())
      .catch(() => false)
      .then((si) => { if (si !== true && ocupado.current) reponer(); });
  };

  // Salida declarada: el sello, y la tarjeta sube marcada
  const salioAntes = React.useRef(false);
  React.useEffect(() => {
    if (!salio) {
      // La salida se deshizo mientras sellaba (lo sacaron de ruta)
      if (salioAntes.current) reponer();
      salioAntes.current = false;
      return;
    }
    salioAntes.current = true;
    clearTimeout(tope.current);
    ocupado.current = true;
    let fin;
    // Con buena señal contesta al instante: igual se ve bajar la tarjeta
    const sellar = setTimeout(() => {
      setSello(hhmm(new Date()));
      sonarReloj('sella');
      setPista('Buena ruta');
      mover(a.tecla, 0, 120).start();
      if (!vivo.current.quieto) mover(a.tarjeta, 0, 320).start();
      fin = setTimeout(() => vivo.current.onSellado?.(), vivo.current.quieto ? 800 : 1200);
    }, Math.max(0, 350 - (Date.now() - marcadoEn.current)));
    return () => { clearTimeout(sellar); clearTimeout(fin); };
  }, [salio]);

  // Otra combi: entra su tarjeta
  const combiAntes = React.useRef(combi);
  React.useEffect(() => {
    if (combiAntes.current === combi) return;
    combiAntes.current = combi;
    if (vivo.current.quieto || ocupado.current) return;
    a.tarjeta.setValue(1.7);
    mover(a.tarjeta, 0, 320).start();
  }, [combi]);

  const cancelar = () => {
    if (ocupado.current || !espera.current) return;
    clearTimeout(espera.current); espera.current = null;
    callarTecla();
    setPista('Mantén apretado un poco más');
    soltar();
  };
  const pan = React.useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !ocupado.current,
    onMoveShouldSetPanResponder: () => false,
    // Si el dedo se fue de costado para cambiar de pantalla, el carrusel se
    // lo puede llevar: apretar a medias se cancela, no dispara.
    onPanResponderTerminationRequest: () => !ocupado.current,
    onPanResponderGrant: (e) => {
      const { tam: t, quieto: q } = vivo.current;
      if (!q && t > 0) {
        const x = e.nativeEvent.locationX / t - 0.5, y = e.nativeEvent.locationY / t - 0.5;
        const tope1 = (n) => Math.max(-0.5, Math.min(0.5, Number.isFinite(n) ? n : 0));
        mover(a.giroX, -tope1(y) * 9, 160).start();
        mover(a.giroY, tope1(x) * 9, 160).start();
      }
      vibrarSiSePuede(20);
      sonarReloj('tecla');
      mover(a.tecla, 1, 120).start();
      mover(a.avance, 1, MANTENER_MS, Easing.linear).start();
      clearTimeout(espera.current);
      espera.current = setTimeout(() => { espera.current = null; disparar(); }, MANTENER_MS);
    },
    // El dedo se salió del reloj: es otra cosa
    onPanResponderMove: (_, g) => { if (Math.abs(g.dy) > 70 || Math.abs(g.dx) > 70) cancelar(); },
    onPanResponderRelease: () => cancelar(),
    onPanResponderTerminate: () => cancelar(),
  }), []);

  const k = tam / LADO;
  const giro = (valor) => valor.interpolate({ inputRange: [-9, 9], outputRange: ['-9deg', '9deg'] });
  return (
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 236, minHeight: 220, maxHeight: 352, alignItems: 'center', justifyContent: 'center' }}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setTam(Math.floor(Math.min(width, height, 352)));
      }}>
      {tam > 0 && (
        <Animated.View {...pan.panHandlers} accessible accessibilityRole="button"
          accessibilityLabel={`Salir a ruta con ${combi}`}
          accessibilityHint="Mantén apretado. Con el lector de pantalla, toca dos veces."
          accessibilityLiveRegion="polite" accessibilityValue={{ text: pista }}
          accessibilityActions={[{ name: 'activate' }]}
          onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') disparar(); }}
          style={{ width: tam, height: tam, transform: [
            { perspective: 700 }, { rotateX: giro(a.giroX) }, { rotateY: giro(a.giroY) },
            { translateY: a.golpe.interpolate({ inputRange: [0, 1], outputRange: [0, 5 * k] }) },
          ] }}>
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <Atras C={C} k={k} />
            {/* La tarjeta se corta a la altura de la ranura */}
            <View style={{ position: 'absolute', left: 0, top: 0, width: tam, height: 105 * k, overflow: 'hidden' }}>
              <Animated.View style={{ transform: [{ translateY: a.tarjeta.interpolate({ inputRange: [0, 2], outputRange: [0, 92 * k] }) }] }}>
                <Tarjeta C={C} k={k} combi={combi} sello={sello} />
              </Animated.View>
            </View>
            <Frente C={C} k={k} />
            <Hora C={C} k={k} listo={gpsListo} />
            <Animated.View style={{ position: 'absolute', left: 44 * k, top: 254 * k, width: 252 * k, height: 54 * k,
              transform: [{ translateY: a.tecla.interpolate({ inputRange: [0, 1], outputRange: [0, 7 * k] }) }] }}>
              <TeclaFondo C={C} k={k} />
              <View style={[StyleSheet.absoluteFill, { borderRadius: 14 * k, overflow: 'hidden' }]}>
                <Animated.View style={{ width: 252 * k, height: 54 * k, backgroundColor: C.relojAvance,
                  transform: [{ translateX: a.avance.interpolate({ inputRange: [0, 1], outputRange: [-252 * k, 0] }) }] }} />
              </View>
              <Tecla C={C} k={k} pista={pista} />
            </Animated.View>
          </View>
        </Animated.View>
      )}
    </View>
  );
}
