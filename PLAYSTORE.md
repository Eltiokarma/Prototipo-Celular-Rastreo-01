# Publicar «Control de ruta» en Google Play

El objetivo no es aparecer en búsquedas: es que instalar la app deje de
asustar. Hoy el APK se instala por fuera de la tienda y Play Protect lo
marca como de origen desconocido — publicada en Play, esa alerta
desaparece y el chofer instala desde el mismo lugar que WhatsApp.

Lo que ya está en el repo (no hay que hacerlo de nuevo):

- **Perfil `production` en `app/eas.json`**: genera AAB (el formato que
  Play exige; los perfiles viejos siguen generando el APK interno) y sube
  el `versionCode` solo.
- **Política de privacidad pública**: la sirve el propio servidor en
  `/privacidad`, con los números de retención reales del sistema. El
  contacto sale de la variable `CONTACTO_PRIVACIDAD` — en producción:
  `soporte@microstempo.com` (el buzón ya existe en Hostinger).
- **Ícono de la app**: `app/assets/icon.png` y el adaptive icon de
  Android, con la marca real de Micros Tempo — el reloj del logotipo,
  con sus marcas horarias y las agujas en 10:10 — en blanco sobre el
  azul `#2580CF` del producto. Antes el APK salía con el ícono genérico de Expo. Del
  ícono de 1024 se exporta el de 512 que pide la ficha. **Splash
  pendiente**: necesita agregar el paquete `expo-splash-screen`
  (`npx expo install expo-splash-screen` en `app/` cuando compiles); sin
  él, el arranque muestra un fondo plano — feo pero no bloquea nada.
- **La divulgación destacada de ubicación**: la pantalla «¿Sales a
  ruta?» dice qué se recopila (ubicación), cuándo (también con la
  pantalla apagada) y para qué (brecha y mapa), y el permiso se pide
  recién al deslizar — el orden que la política de Google exige. No
  recortar ese texto.

## El camino, en orden

### 1 · Cuenta de desarrollador (~1 semana, una vez)

1. [play.google.com/console](https://play.google.com/console) → cuenta
   personal, **US$25 una sola vez**, con verificación de identidad
   (documento) y de teléfono/correo.
2. **Regla que marca el calendario**: una cuenta personal creada hoy debe
   pasar una **prueba cerrada con al menos 12 testers durante 14 días
   seguidos** antes de poder publicar en producción. Los testers pueden
   ser los choferes y cobradores de R14 (necesitan cuenta de Google y
   aceptar una invitación por link). Una cuenta de **organización** (con
   RUC/D-U-N-S) no tiene ese requisito, pero su verificación tarda más.

### 2 · El binario

```bash
cd app
npx eas build --platform android --profile production
```

- EAS genera y guarda la **llave de firma**; en Play activa «Firma de
  aplicaciones de Google Play» (viene por defecto) y no hay nada que
  custodiar a mano.
- El paquete quedó decidido con el dominio: **`com.microstempo.chofer`**
  (ya está en `app.json`). No se puede cambiar después de la primera
  subida. Ojo: por el cambio de paquete, los APK de prueba viejos
  (`pe.coopr14.chofer`) no se actualizan encima — se desinstalan y se
  instala el nuevo, una sola vez.
- **Antes del primer build de producción**: conectar
  `app.microstempo.com` en Railway (ver `DOMINIO.md`) — el perfil
  `production` de `eas.json` ya compila esa URL adentro del APK.

### 3 · La ficha en Play Console

Crear app → completar **todas** las secciones de «Contenido de la app».
Las que van a mirar con lupa en ésta:

| Sección | Qué declarar |
| --- | --- |
| **Política de privacidad** | `https://app.microstempo.com/privacidad` |
| **Ubicación en segundo plano** | Formulario de declaración: caso de uso «seguimiento de flota para empleados/operadores», y un **video** (subido a YouTube, puede ser oculto) que muestre: la pantalla «¿Sales a ruta?» con su texto → el deslizar → el diálogo de permiso del sistema → la combi en el mapa. Grábalo del teléfono real |
| **Servicio en primer plano** | Declaración APARTE de la de ubicación en segundo plano (Android 14): tipo `location` (`FOREGROUND_SERVICE_LOCATION`), caso de uso «seguimiento de la unidad durante el turno», con el **mismo video**. Sin ésta, el AAB se rechaza aunque la de segundo plano esté aprobada |
| **Seguridad de los datos** | Ver la tabla de abajo — tiene que decir lo mismo que `/privacidad` |
| **Público objetivo** | 18+, no dirigida a niños |
| **Acceso de la app** | La app entera requiere cuenta: carga un **usuario y clave de demo** para el revisor (crea una cuenta de chofer en una empresa `MODO=demo`) — sin esto rechazan sin mirar |

**Formulario de seguridad de los datos** (las respuestas, listas para
copiar):

- Recopila datos: **sí**. Comparte con terceros: **no**.
- Datos cifrados en tránsito: **sí**. El usuario puede pedir borrado: **sí**.
- Ubicación (precisa, en segundo plano): recopilada, **finalidad de la
  app**, vinculada a la identidad, no opcional (es la función).
  La **velocidad** sale de esa misma ubicación y entra en este renglón. Con
  la caja negra prendida, la ubicación **se guarda** (72 horas; más si hubo un
  SOS): responder que los datos **no** se procesan de forma efímera.
- Información personal (nombre): recopilada, vinculada, no opcional.
- Mensajes (chat), fotos, audio (notas de voz): recopilados, vinculados,
  **opcionales** (el usuario decide mandarlos).
- **Información y rendimiento de la app / Información del dispositivo**:
  con cada envío de ubicación viajan el nivel de batería, si está
  cargando, si hay ahorro de batería y la versión de la app (`POST /gps`,
  `telefono`). Recopilados, vinculados, no opcionales, finalidad
  «funcionalidad de la app» (explicar por qué una combi dejó de verse).
  Se ven sólo como último valor, pero **se recopilan**: hay que declararlos.
- Nada para publicidad ni analytics.

**Antes de compilar el AAB para Play** (auditoría 11/11), en la misma tanda
en que se sube `"version"` en `app/app.json`, agregar dentro de `"android"`:

```json
"blockedPermissions": [
  "android.permission.READ_MEDIA_IMAGES",
  "android.permission.READ_MEDIA_VIDEO",
  "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
  "android.permission.READ_EXTERNAL_STORAGE",
  "android.permission.WRITE_EXTERNAL_STORAGE"
]
```

y después `node pruebas/actualizacion.js --anotar`. No va antes a propósito:
es nativo, y meterlo sin subir la versión dejaba los arreglos de JavaScript
del 11/11 (el SOS en la puerta, el latido…) sin poder llegar por EAS Update
a las APK 0.3.0. La galería ya no pide el permiso (eso es JavaScript), así
que la app no los necesita. **Y mirar el manifiesto final**: no puede tener
`READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO` ni `READ_EXTERNAL_STORAGE`. `RECORD_AUDIO` sí, por las notas de
voz (declararlo en «audio»). Para verlo: `npx expo prebuild -p android` y
abrir `android/app/src/main/AndroidManifest.xml`, o `aapt dump permissions`
sobre el AAB.

### 4 · Prueba cerrada → producción

1. Sube el AAB a **Prueba cerrada** (pista «alpha» sirve), invita a los
   ≥12 testers por lista de correos o link.
2. Que la usen los 14 días — el turno normal alcanza de sobra; los
   testers cuentan si la tienen instalada, no hace falta que hagan nada
   especial.
3. Pedí el acceso a producción desde la consola, contesta el
   cuestionario (para qué es la app, quiénes son los usuarios), y al
   aprobarse, **promociona el mismo AAB** a producción.
4. Si no quieres que aparezca en búsquedas: en producción se puede
   publicar como **no listada** dejando la ficha activa solo por link
   directo — instalable desde Play con toda su confianza, invisible para
   el resto. Para cooperativas cliente alcanza y sobra.

### 5 · Textos de la ficha (borrador listo)

- **Nombre** (30): `Control de ruta`
- **Descripción corta** (80): `La app del conductor: tu brecha en vivo,
  tu ruta y tu central, en una pantalla.`
- **Descripción larga** (borrador): «Control de ruta es la aplicación del
  conductor y el cobrador de las cooperativas de transporte que usan
  nuestro sistema de control de flota. Al salir a ruta, tu combi aparece
  en el mapa de tu central y la app te muestra en grande lo que importa
  manejando: la separación con la combi de adelante, tu vuelta y tu
  ruta. Incluye chat con tu central, botón de emergencia deslizable,
  registro de tus horas y vueltas, y perfil con tus números. Requiere
  una cuenta creada por tu cooperativa: si tu empresa todavía no usa el
  sistema, escríbenos.»
- Assets que pide la ficha: ícono 512×512, banner 1024×500, mínimo 2
  capturas (sácalas del teléfono en la pantalla de brecha, el mapa y la
  puerta de salida a ruta).

## Qué NO hacer

- No declarar la ubicación como «opcional» ni esconder el segundo plano
  para «pasar» la revisión: la app usa `ACCESS_BACKGROUND_LOCATION` y
  Google lo ve en el manifiesto. La declaración honesta con el video es
  el camino que aprueba.
- No subir un APK firmado a mano por fuera de EAS: cambiaría la firma y
  los teléfonos con el APK viejo no podrían actualizar.
- No borrar ni suavizar el texto de la puerta «¿Sales a ruta?» — es la
  divulgación que la revisión busca.

## Calendario realista

| Semana | Qué pasa |
| --- | --- |
| 1 | Cuenta + verificación de identidad · build AAB · ficha y formularios |
| 2–3 | Prueba cerrada corriendo con los choferes (14 días) |
| 4 | Solicitud de producción, revisión (2–7 días la primera vez), publicación |
