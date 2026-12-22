// La ayuda: burbujas que salen del botón «?» y van señalando la pantalla.
//
// En la puerta aparece sola la primera vez. En ruta NUNCA sale sola: taparía
// la brecha con la combi en marcha. Ahí, sólo si la piden.
//
// No es un Modal: es una capa de la misma pantalla, y todo se mide contra
// ella. Con un Modal las coordenadas dependen de cómo cuente cada Android la
// barra de estado.
import React from 'react';
import { View, Text, Pressable, ScrollView, Animated, Easing, StyleSheet, BackHandler } from 'react-native';

// Dónde está cada cosa: `marca('sos')` va en el `ref` de lo que se señala
// (una View, con collapsable={false})
export function usarMarcas() {
  const nodos = React.useRef({}), refs = React.useRef({});
  const marca = React.useCallback((id) => {
    if (!refs.current[id]) refs.current[id] = (n) => { nodos.current[id] = n; };
    return refs.current[id];
  }, []);
  return { marca, nodos };
}

// Dónde va la burbuja, sin meterse nunca debajo de las barras de Android: con
// un elemento alto (el reloj) no entra ni arriba ni abajo, y «Siguiente»
// quedaba tapado por los botones del sistema. Ahí se monta sobre lo señalado:
// importa más poder tocarla. Sin `mide` (el primer dibujo) se estima.
export function dondeVa({ y, h, alto, mide, arriba, abajo }) {
  const AIRE = 16, tope = arriba + 8, fondo = alto - abajo - 12;
  const maximo = Math.max(120, fondo - tope), mio = Math.min(mide || 0, maximo);
  const vaAbajo = alto - (y + h) >= y;
  const ideal = vaAbajo ? y + h + AIRE : y - AIRE - mio;
  const top = Math.max(tope, Math.min(ideal, fondo - mio));
  return { top, maximo, vaAbajo, montada: Math.abs(top - ideal) > 1 };
}

// `pasos`: [id, título, texto]. `raiz`: el ref de la pantalla. `scroll`: el
// ref de su ScrollView y `contenido`, el de lo que va adentro (si tiene),
// para traer a la vista lo que se señala.
export function Ayuda({ C, pasos, nodos, raiz, scroll, contenido, quieto, margenes = {}, onCerrar }) {
  const [mide, setMide] = React.useState(0);
  const [n, setN] = React.useState(0);
  const [caja, setCaja] = React.useState(null);   // { x, y, w, h, alto, ancho }
  const nace = React.useRef(new Animated.Value(quieto ? 1 : 0)).current;
  const vivos = React.useMemo(() => pasos.filter(([id]) => nodos.current[id]), []);
  const paso = vivos[n];

  React.useEffect(() => {
    if (!paso) { onCerrar(); return; }
    let vivo = true;
    const nodo = nodos.current[paso[0]], base = raiz.current;
    const medir = () => {
      if (!vivo || !nodo || !base) return;
      base.measure((_x, _y, ancho, alto) => nodo.measureLayout(base, (x, y, w, h) => {
        if (vivo) setCaja({ x, y, w, h, ancho, alto });
      }, () => { if (vivo) onCerrar(); }));
    };
    if (scroll?.current && contenido?.current) {
      nodo.measureLayout(contenido.current, (_x, y) => {
        scroll.current?.scrollTo({ y: Math.max(0, y - 90), animated: false });
        setTimeout(medir, 60);
      }, medir);
    } else medir();
    return () => { vivo = false; };
  }, [n]);

  React.useEffect(() => {
    if (!caja || quieto) return;
    Animated.timing(nace, { toValue: 1, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [!!caja]);
  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onCerrar(); return true; });
    return () => sub.remove();
  }, [onCerrar]);

  if (!paso || !caja) return null;
  // Lo que se señala, con aire y sin salirse
  const x = Math.max(4, caja.x - 6), y = Math.max(4, caja.y - 6);
  const w = Math.min(caja.ancho - x - 4, caja.w + 12), h = Math.min(caja.alto - y - 4, caja.h + 12);
  const { top, maximo, vaAbajo: abajo, montada } = dondeVa({ y, h, alto: caja.alto, mide, arriba: margenes.top || 0, abajo: margenes.bottom || 0 });
  const punta = Math.max(18, Math.min(caja.ancho - 66, x + w / 2 - 16 - 9));
  const oscuro = (estilo) => <View style={[{ position: 'absolute', backgroundColor: C.velo + 'C4' }, estilo]} />;
  return (
    <View style={[StyleSheet.absoluteFill, { zIndex: 30, elevation: 30 }]} accessibilityViewIsModal importantForAccessibility="yes"
      onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false}>
      {oscuro({ left: 0, right: 0, top: 0, height: y })}
      {oscuro({ left: 0, right: 0, top: y + h, bottom: 0 })}
      {oscuro({ left: 0, width: x, top: y, height: h })}
      {oscuro({ left: x + w, right: 0, top: y, height: h })}
      <View style={{ position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: 8, borderWidth: 3, borderColor: C.burbujaAyuda }} />
      <Animated.View accessibilityLiveRegion="polite" onLayout={e => setMide(e.nativeEvent.layout.height)} style={{
        position: 'absolute', left: 16, right: 16, top, maxHeight: maximo, backgroundColor: C.burbujaAyuda, borderRadius: 20, padding: 16,
        opacity: mide ? nace : 0, transform: [
          { translateX: nace.interpolate({ inputRange: [0, 1], outputRange: [60, 0] }) },
          { translateY: nace.interpolate({ inputRange: [0, 1], outputRange: [abajo ? -60 : -120, 0] }) },
          { scale: nace.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }) },
        ],
      }}>
        {!montada && <View style={[{ position: 'absolute', left: punta, width: 18, height: 18, borderRadius: 3, backgroundColor: C.burbujaAyuda, transform: [{ rotate: '45deg' }] },
          abajo ? { top: -7 } : { bottom: -7 }]} />}
        <Text style={{ color: C.tintaAyuda, fontSize: 18, fontWeight: '700' }}>{paso[1]}</Text>
        {/* Con la letra grande de Android se corre el texto; los botones, no */}
        <ScrollView style={{ flexGrow: 0, flexShrink: 1, marginTop: 4, marginBottom: 12 }}>
          <Text style={{ color: C.tintaAyuda, fontSize: 16, lineHeight: 22 }}>{paso[2]}</Text>
        </ScrollView>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1, color: C.tintaAyuda, fontSize: 14 }}>{n + 1} de {vivos.length}</Text>
          {n + 1 < vivos.length && (
            <Pressable onPress={onCerrar} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 }}>
              <Text style={{ color: C.tintaAyuda, fontSize: 16, fontWeight: '700' }}>Salir</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" onPress={() => { if (n + 1 < vivos.length) setN(n + 1); else onCerrar(); }}
            style={({ pressed }) => [{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12, backgroundColor: C.brillante }, pressed && { opacity: 0.6 }]}>
            <Text style={{ color: C.sobreBrillante, fontSize: 16, fontWeight: '700' }}>{n + 1 < vivos.length ? 'Siguiente' : 'Entendido'}</Text>
          </Pressable>
        </View>
      </Animated.View>
    </View>
  );
}

export const PASOS = {
  puerta: [
    ['reloj', 'Tu reloj marcador', 'Mantenlo apretado para salir a ruta. Sella tu tarjeta con la hora y tu combi aparece en el mapa. Tu vuelta y tu brecha arrancan al pisar el trazado.'],
    ['combis', 'Elige tu combi', 'Toca la que vas a manejar hoy: su número pasa a la tarjeta. Si otro la tiene, te avisa antes.'],
    ['sos', 'Si necesitas ayuda', 'Desliza SOS y Despacho recibe la alerta. Funciona también antes de salir.'],
    ['emergencias', 'Teléfonos de emergencia', 'Policía, ambulancia, bomberos y tu central. Tócalo y llama: no necesita internet.'],
    ['perfil', 'Tu perfil', 'Aquí ves tus horas y vueltas, cambias los avisos y cierras sesión.'],
  ],
  ruta: [
    ['brecha', 'Tu brecha', 'Es el tiempo que te separa de la otra combi. En verde vas bien. En rojo, abajo dice si apuras o aflojas.'],
    ['otra', 'La otra combi', 'El tiempo con la que va del otro lado.'],
    ['turno', 'Tráfico, pausa y final', 'Avisa si estás trabado, si paras un rato (Ausente) o si terminaste.'],
    ['sos', 'Si necesitas ayuda', 'Desliza SOS y Despacho recibe la alerta con tu ubicación.'],
    ['emergencias', 'Teléfonos de emergencia', 'Policía, ambulancia, bomberos y tu central. Tócalo y llama: no necesita internet.'],
  ],
  ausente: [
    ['ausente', 'Estás en pausa', 'No sales de turno: solo dejas de contar para la brecha de los demás.'],
    ['sos', 'Si necesitas ayuda', 'Desliza SOS y Despacho recibe la alerta con tu ubicación.'],
  ],
  acompanante: [
    ['brecha', 'La brecha de tu combi', 'Es el tiempo que la separa de la otra. La ubicación la manda el teléfono del chofer.'],
    ['otra', 'La otra combi', 'El tiempo con la que va del otro lado.'],
    ['sos', 'Si necesitas ayuda', 'Desliza SOS y Despacho recibe la alerta.'],
    ['emergencias', 'Teléfonos de emergencia', 'Policía, ambulancia, bomberos y tu central. Tócalo y llama: no necesita internet.'],
  ],
  perfil: [
    ['resumen', 'Cómo te fue', 'Tus horas, tus vueltas y cuántas salieron a buena distancia.'],
    ['turnos', 'Tus turnos', 'Toca un día para ver a qué hora entraste y saliste.'],
    ['despacho', 'Sin sorpresas', 'Los mismos datos que Despacho tiene de ti.'],
    ['ajustes', 'Tus ajustes', 'Avisos, pantalla, alias y contraseña. Toca una fila para abrirla.'],
  ],
};
