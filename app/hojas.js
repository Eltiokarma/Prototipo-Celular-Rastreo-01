// Las piezas que se repiten en la puerta, la ruta y el perfil: la hoja que
// sube desde abajo, la tarjeta de «falta algo», las filas y las opciones.
//
// Reciben la paleta (`C`) en vez de leerla, para no depender de App.js.
//
// Un aviso de seguridad (el GPS apagado, el permiso) NO es una burbuja que
// se va sola: es una tarjeta que se queda hasta que se arregla.
import React from 'react';
import { View, Text, Pressable, ScrollView, Animated, Easing, StyleSheet } from 'react-native';
import { Icono } from './iconos';
import { TEXTOS, impideSalir } from './faltas';

// Una hoja que sube desde abajo. Va como último hijo de la pantalla, no en un
// Modal: así tapa sólo lo suyo y no pelea con el teclado ni con las barras.
// `fija`: tocar afuera no la cierra (hay que decidir).
export function Hoja({ C, titulo, onCerrar, fija, quieto, abajo = 0, children }) {
  const x = React.useRef(new Animated.Value(quieto ? 1 : 0)).current;
  React.useEffect(() => {
    if (quieto) { x.setValue(1); return; }
    Animated.timing(x, { toValue: 1, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, []);
  return (
    <View style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', zIndex: 20, elevation: 20 }]}
      accessibilityViewIsModal importantForAccessibility="yes"
      // Los gestos de la hoja son de la hoja: el carrusel no la arrastra
      onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: C.velo + 'B8', opacity: x }]}>
        <Pressable style={{ flex: 1 }} onPress={fija ? undefined : onCerrar} accessible={false} importantForAccessibility="no" />
      </Animated.View>
      <Animated.View style={{
        maxHeight: '88%', backgroundColor: C.fondo, borderTopLeftRadius: 26, borderTopRightRadius: 26, overflow: 'hidden',
        opacity: x, transform: [{ translateY: x.interpolate({ inputRange: [0, 1], outputRange: [64, 0] }) }],
      }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: 22 + abajo, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text accessibilityRole="header" style={{ flex: 1, color: C.blanco, fontSize: 24, lineHeight: 28, fontWeight: '700' }}>{titulo}</Text>
            {!fija && <Redondo C={C} icono="cerrar" etiqueta="Cerrar" onPress={onCerrar} />}
          </View>
          {children}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

export function Parrafo({ C, children }) {
  return <Text style={{ color: C.tenue, fontSize: 16, lineHeight: 23 }}>{children}</Text>;
}

// Un botón redondo de 44: con un ícono o una letra, siempre con etiqueta
export function Redondo({ C, icono, letra, lleno, tinta, etiqueta, onPress }) {
  return (
    <Pressable onPress={onPress} hitSlop={6} accessibilityRole="button" accessibilityLabel={etiqueta}
      style={({ pressed }) => [{
        width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
        backgroundColor: lleno ? C.brillante : C.panel, borderWidth: lleno ? 0 : tinta ? 1.5 : 1, borderColor: tinta || C.linea,
      }, pressed && { opacity: 0.55 }]}>
      {icono ? <Icono nombre={icono} tam={tinta ? 26 : 20} color={tinta || (lleno ? C.sobreBrillante : C.blanco)} />
        : <Text maxFontSizeMultiplier={1.2} style={{ color: lleno ? C.sobreBrillante : C.blanco, fontSize: 17, fontWeight: '700' }}>{letra}</Text>}
    </Pressable>
  );
}

// `tono`: 'principal' (el azul), 'peligro' (rojo lleno) o nada (contorno)
export function Boton({ C, texto, onPress, tono, disabled, style }) {
  const fondo = tono === 'principal' ? C.brillante : tono === 'peligro' ? C.llenoRojo : C.panel;
  const letra = tono === 'principal' ? C.sobreBrillante : tono === 'peligro' ? C.sobreRojo : C.blanco;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [{
        minHeight: 50, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10,
        alignItems: 'center', justifyContent: 'center', backgroundColor: fondo,
        borderWidth: tono ? 0 : 1, borderColor: C.borde,
      }, (pressed || disabled) && { opacity: 0.55 }, style]}>
      <Text style={{ color: letra, fontSize: 16, fontWeight: '700', textAlign: 'center' }}>{texto}</Text>
    </Pressable>
  );
}

// «Falta algo»: se queda a la vista y toda la tarjeta lleva a arreglarlo
export function Falta({ C, falta, onArreglar, corta, style }) {
  const t = TEXTOS[falta];
  if (!t) return null;
  const rojo = impideSalir(falta);
  const tinta = rojo ? C.rojoTexto : C.ambarTexto;
  return (
    <Pressable onPress={() => onArreglar(falta)} accessibilityRole="button" accessibilityLiveRegion="polite"
      accessibilityLabel={`${t.titulo}. ${t.texto} ${t.boton}`}
      style={({ pressed }) => [{
        flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 18, paddingHorizontal: 14, paddingVertical: corta ? 6 : 12,
        backgroundColor: rojo ? C.faltaRojo : C.faltaAmbar,
      }, pressed && { opacity: 0.7 }, style]}>
      <Icono nombre={t.icono} color={tinta} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: tinta, fontSize: 16, lineHeight: 20, fontWeight: '700' }}>{t.titulo}</Text>
        {!corta && <Text style={{ color: tinta, fontSize: 14, lineHeight: 18, marginTop: 2 }}>{t.texto}</Text>}
      </View>
      <View style={{ borderWidth: 1.5, borderColor: tinta, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9 }}>
        <Text style={{ color: tinta, fontSize: 15, fontWeight: '700' }}>{t.boton}</Text>
      </View>
    </Pressable>
  );
}

export function Dato({ C, nombre, valor, mal }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.linea }}>
      <Text style={{ flex: 1, color: C.blanco, fontSize: 16, lineHeight: 21 }}>{nombre}</Text>
      <Text style={{ maxWidth: '58%', color: mal ? C.rojoTexto : C.blanco, fontSize: 16, lineHeight: 21, fontWeight: '700', textAlign: 'right' }}>{valor}</Text>
    </View>
  );
}

// Una opción de varias (radio), con su explicación
export function Opcion({ C, texto, detalle, puesta, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ checked: puesta }}
      style={{
        flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, minHeight: 58,
        backgroundColor: C.panel, borderWidth: puesta ? 2 : 1, borderColor: puesta ? C.brillante : C.borde,
        paddingHorizontal: puesta ? 13 : 14, paddingVertical: puesta ? 9 : 10,
      }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.blanco, fontSize: 16, fontWeight: '700' }}>{texto}</Text>
        {!!detalle && <Text style={{ color: C.tenue, fontSize: 14, lineHeight: 19 }}>{detalle}</Text>}
      </View>
      <Bolita C={C} puesta={puesta} />
    </Pressable>
  );
}
export function Bolita({ C, puesta }) {
  return (
    <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: puesta ? 0 : 2, borderColor: C.borde,
      backgroundColor: puesta ? C.brillante : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
      {puesta && <Icono nombre="ok" tam={14} color={C.sobreBrillante} />}
    </View>
  );
}

// Una lista de filas que abren algo
export function Lista({ C, children }) {
  return (
    <View style={{ backgroundColor: C.panel, borderWidth: 1, borderColor: C.linea, borderRadius: 18, overflow: 'hidden' }}>
      {React.Children.toArray(children).map((h, i) => (
        <View key={i} style={i > 0 && { borderTopWidth: 1, borderTopColor: C.linea }}>{h}</View>
      ))}
    </View>
  );
}
export function Fila({ C, icono, texto, detalle, valor, mal, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 14, paddingVertical: 10 }, pressed && { opacity: 0.55 }]}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: C.suave, alignItems: 'center', justifyContent: 'center' }}>
        <Icono nombre={icono} tam={20} color={C.blanco} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.blanco, fontSize: 16, lineHeight: 20, fontWeight: '600' }}>{texto}</Text>
        {!!detalle && <Text style={{ color: C.tenue, fontSize: 14, lineHeight: 18 }}>{detalle}</Text>}
      </View>
      {!!valor && <Text numberOfLines={1} style={{ maxWidth: '34%', color: mal ? C.rojoTexto : C.tenue, fontSize: 14, fontWeight: mal ? '700' : '400', textAlign: 'right' }}>{valor}</Text>}
      <Icono nombre="abrir" tam={18} color={C.tenue} />
    </Pressable>
  );
}

// ── Las tres hojas del teléfono ───────────────────────────────

// La «divulgación destacada» que Google Play exige ANTES de pedir el permiso
// de ubicación en segundo plano: QUÉ se usa, CUÁNDO (también con la pantalla
// apagada o la app en segundo plano) y PARA QUÉ. No recortar ninguna de las
// tres: sin ellas, la app se rechaza en la revisión de la tienda. Tampoco lo
// del vigía de la puerta: ahí la app mira la ubicación sin mandarla.
export function HojaUbicacion({ C, quieto, abajo, pedir, onSi, onNo }) {
  return (
    <Hoja C={C} titulo="Tu ubicación, durante el turno" fija={pedir} onCerrar={onNo} quieto={quieto} abajo={abajo}>
      {[
        ['Qué se usa', 'La ubicación de este teléfono.'],
        ['Cuándo', 'Desde que sales a ruta hasta que sales de ruta, también con la pantalla apagada o la app en segundo plano. Antes de salir no se manda nada: solo si tienes la app abierta mira si ya estás manejando, para avisarte y sacarte a ruta al minuto.'],
        ['Para qué', 'Mostrar tu combi en el mapa de tu cooperativa, medir la brecha con las otras y ubicarte si pides ayuda. Si tu cooperativa prendió la caja negra y tú la aceptaste al firmar, también tu velocidad: el detalle se borra a las 72 horas.'],
      ].map(([t, d]) => (
        <View key={t}>
          <Text style={{ color: C.blanco, fontSize: 16, fontWeight: '700' }}>{t}</Text>
          <Text style={{ color: C.blanco, fontSize: 16, lineHeight: 23, marginTop: 2 }}>{d}</Text>
        </View>
      ))}
      {pedir ? (<>
        <Parrafo C={C}>Android te va a pedir permiso. Elige «Permitir todo el tiempo».</Parrafo>
        <Boton C={C} tono="principal" texto="Continuar" onPress={onSi} />
        <Boton C={C} texto="Ahora no" onPress={onNo} />
      </>) : <Boton C={C} texto="Entendido" onPress={onNo} />}
    </Hoja>
  );
}

export function HojaGps({ C, quieto, abajo, onPrender, onCerrar }) {
  return (
    <Hoja C={C} titulo="Prende el GPS para salir" onCerrar={onCerrar} quieto={quieto} abajo={abajo}>
      <Parrafo C={C}>Sin GPS tu combi no aparece en el mapa y no se puede medir tu brecha.</Parrafo>
      <Boton C={C} tono="principal" texto="Prender el GPS" onPress={onPrender} />
    </Hoja>
  );
}

export function HojaBateria({ C, quieto, abajo, yaFue, onIr, onLista, onCerrar }) {
  return (
    <Hoja C={C} titulo="Quita el límite de batería" onCerrar={onCerrar} quieto={quieto} abajo={abajo}>
      <Parrafo C={C}>Android apaga el GPS al bloquear la pantalla. Se arregla una sola vez:</Parrafo>
      <View>
        <Dato C={C} nombre="1. Elige" valor="Sin restricciones" />
        <Dato C={C} nombre="2. Vuelve" valor="a esta app" />
      </View>
      <Parrafo C={C}>Si se abre la información de la app, entra primero en «Batería».</Parrafo>
      <Boton C={C} tono="principal" texto="Ir a ajustes" onPress={onIr} />
      {yaFue && <Boton C={C} texto="Sigue limitada: buscarla en la lista" onPress={onLista} />}
      <Boton C={C} texto="Después" onPress={onCerrar} />
    </Hoja>
  );
}
