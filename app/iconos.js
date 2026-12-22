// Los íconos de la app: un solo trazo de 2 en una retícula de 24, del color
// que se les pida. Son dibujos de react-native-svg y no una fuente de íconos
// para no sumar otra librería por quince dibujos.
//
// Siempre van al lado de un texto, o dentro de un botón con su etiqueta de
// accesibilidad: el ícono solo no se le lee a nadie.
import React from 'react';
import Svg, { Path } from 'react-native-svg';

const TRAZOS = {
  flecha: 'M5 12h14M13 6l6 6-6 6',
  atras: 'M19 12H5M11 6l-6 6 6 6',
  abrir: 'M9 6l6 6-6 6',
  ok: 'M5 13l4 4 10-10',
  cerrar: 'M6 6l12 12M18 6L6 18',
  mapa: 'M9 4L3 7v13l6-3 6 3 6-3V4l-6 3zM9 4v13M15 7v13',
  ruta: 'M6 20a2 2 0 100-4 2 2 0 000 4zM18 8a2 2 0 100-4 2 2 0 000 4zM8 18h7a3 3 0 000-6H9a3 3 0 010-6h7',
  chat: 'M4 5h16v11H10l-5 4v-4H4z',
  gps: 'M12 21s7-6 7-11a7 7 0 10-14 0c0 5 7 11 7 11zM12 12a2 2 0 100-4 2 2 0 000 4z',
  bateria: 'M3 8h15v8H3zM21 11v2M7 11v2',
  campana: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4',
  gente: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 20c0-4 3-6 6-6s6 2 6 6M16 5a3 3 0 010 6M18 14c2 1 3 3 3 6',
  lapiz: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  candado: 'M6 11h12v9H6zM9 11V8a3 3 0 016 0v3',
  sol: 'M12 16a4 4 0 100-8 4 4 0 000 8zM12 3v2M12 19v2M3 12h2M19 12h2',
  grabar: 'M12 20a8 8 0 100-16 8 8 0 000 16zM12 14a2 2 0 100-4 2 2 0 000 4z',
  ojo: 'M3 12c3-5 6-7 9-7s6 2 9 7c-3 5-6 7-9 7s-6-2-9-7zM12 15a3 3 0 100-6 3 3 0 000 6z',
  // El auricular con el «!»: la lista de teléfonos de emergencia
  emergencia: 'M5 5h3l2 5-2.4 1.6a11 11 0 005 5L14.2 14l5 2v3a2 2 0 01-2 2A14.2 14.2 0 013 7a2 2 0 012-2zM18 3v5M18 11.5v.01',
  velocidad: 'M5.6 18a9 9 0 1112.8 0M12 13l4-4M12 14.2a1.2 1.2 0 100-2.4 1.2 1.2 0 000 2.4z',
  soporte: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 9a2 2 0 100-4 2 2 0 000 4zM8 19a2 2 0 100-4 2 2 0 000 4z',
};

export function Icono({ nombre, tam = 24, color }) {
  return (
    <Svg width={tam} height={tam} viewBox="0 0 24 24" pointerEvents="none">
      <Path d={TRAZOS[nombre]} fill="none" stroke={color} strokeWidth={2}
        strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}
