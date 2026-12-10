# Parches para la próxima APK

Los parches de esta carpeta **no se aplican**: patch-package solo lee
`app/patches/`. Esperan acá porque cambian lo que se compila, y si entraran
antes de compilar, la guardia de lo nativo frenaría cada
`publicar-arreglo.bat` y los teléfonos con la APK de ahora dejarían de
recibir arreglos.

| Parche | Qué arregla | Reemplaza a |
| --- | --- | --- |
| `expo-location+19.0.8.patch` | H38: al relanzarse la app, la tarea del GPS se restaura con las opciones guardadas en JSON y perdía el intervalo (`as? Long` sobre un Integer), así que leía cada 2 s hasta que la app la corregía. Lee los números como `Number`. Trae también todo lo del parche actual (H33 y H35). | `app/patches/expo-location+19.0.8.patch` |
| `notificacion-icono.png` | El ícono chico de las notificaciones. Hoy Android muestra un cuadrado blanco en un círculo, porque la app no declara ícono de notificación y Android pinta de blanco el ícono de la app entero. Es el reloj del logo, blanco sobre transparente (96 × 96), como pide Android: el color lo pone el sistema (sexta ronda, 10/12). | — |

## Al compilar la próxima APK

1. Mover el parche a `app/patches/`, reemplazando el de ahora.
2. Subir `"version"` en `app/app.json` (por ejemplo, a 0.3.5).
3. Copiar `notificacion-icono.png` a `app/assets/` y agregar en
   `app/app.json`, dentro de `"plugins"`, el de las notificaciones:

   ```json
   ["expo-notifications", { "icon": "./assets/notificacion-icono.png", "color": "#2580CF" }]
   ```

   El color es el azul del ícono de la app: es el del círculo donde
   Android dibuja el reloj.
4. Anotar lo nativo: `node pruebas/actualizacion.js --anotar`.
5. Correr la regresión, fusionar y compilar con `compilar-app.bat`. Antes,
   borrar `app\node_modules\expo-location` en la PC que compila, para que el
   parche nuevo entre limpio.
