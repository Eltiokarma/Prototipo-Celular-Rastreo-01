# Parches para la próxima APK

Esta carpeta guarda lo nativo que espera la próxima APK. **Hoy está vacía:**
lo que había (el parche de H38 y el ícono de H48) entró en la APK 0.3.5
(bloque 54 de `CAMBIOS-PARA-REVISAR.md`).

Los parches de esta carpeta **no se aplican**: patch-package solo lee
`app/patches/`. Esperan acá porque cambian lo que se compila, y si entraran
antes de compilar, la guardia de lo nativo frenaría cada
`publicar-arreglo.bat` y los teléfonos con la APK de ahora dejarían de
recibir arreglos.

## Al compilar la próxima APK

1. Mover lo que haya acá a su lugar (los parches, a `app/patches/`).
2. Subir `"version"` en `app/app.json`.
3. Anotar lo nativo: `node pruebas/actualizacion.js --anotar`.
4. Correr la regresión, fusionar y compilar con `compilar-app.bat`. Si
   cambió un parche, antes borrar `app\node_modules\<el módulo>` en la PC
   que compila, para que el parche nuevo entre limpio.
