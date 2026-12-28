# Publicar Micros Tempo en Google Play

El objetivo no es aparecer en búsquedas: es que instalar la app deje de
asustar. Hoy el APK se instala por fuera de la tienda y Play Protect lo
marca como de origen desconocido. Publicada en Play, el chofer la instala
desde el mismo lugar que WhatsApp.

**Al día el 28/12/2026, con la 0.3.10** y con las páginas de ayuda de Google
leídas ese día. El grupo de choferes que la prueba
(`PILOTO.md`) es el mismo que Google exige: se hacen las dos cosas juntas.

## Lo que te toca a ti, en orden

| # | Qué | Dónde está explicado |
| --- | --- | --- |
| 1 | Conectar `app.microstempo.com` y ver que `app.microstempo.com/privacidad` abra en el celular. **Sin esto no se compila**: la app de Play nace apuntando ahí | `DOMINIO.md` |
| 2 | Abrir la cuenta de Play Console (US$25) y verificar tu identidad | §1 |
| 3 | Compilar: `compilar-app.bat` → **[2] AAB PRODUCCION** | §2 |
| 4 | Crear la cuenta de demostración para el revisor de Google | §3 |
| 5 | Grabar el video y sacar las capturas con tu Poco | §3 |
| 6 | Llenar la ficha y los formularios: los textos están abajo | §3 y §5 |
| 7 | Prueba cerrada: 12 personas o más, 14 días seguidos | §4 |
| 8 | Pedir el paso a producción | §4 |

Lo que ya está en el repo (no hay que hacerlo de nuevo):

- **Perfil `production` en `app/eas.json`**: genera AAB (el formato que
  Play exige; los perfiles viejos siguen generando el APK interno) y sube
  el `versionCode` solo.
- **Política de privacidad pública**: la sirve el propio servidor en
  `/privacidad`, con los números de retención reales del sistema. El
  contacto sale de la variable `CONTACTO_PRIVACIDAD` — en producción:
  `soporte@microstempo.com` (el buzón ya existe en Hostinger).
- **Ícono y gráfico de la ficha**: `tienda/icono-512.png` y
  `tienda/grafico-1024x500.png`, listos para subir. Se rehacen con
  `node herramientas/tienda.js`.
- **La divulgación destacada de ubicación**: la hoja «Tu ubicación, durante
  el turno» (`HojaUbicacion`, en `app/hojas.js`) dice qué se usa, cuándo
  (también con la pantalla apagada o la app en segundo plano) y para qué.
  Sale **antes** del permiso de Android y tiene «Continuar» y «Ahora no»,
  el orden que exige Google. No recortar ese texto.
- **Los permisos de más, bloqueados** (0.3.8): la galería, el
  almacenamiento, «mostrar sobre otras apps» y la reproducción de medios en
  primer plano. Los sumaban las librerías y la app no los usa. Desde la
  0.3.9, también el de «Teléfono»: el operador se lee sin él. Se ve en el
  manifiesto: `npx expo prebuild -p android` en una **copia** de `app/`.
- **La política de privacidad, también adentro** (0.3.10): en la entrada y al
  final del Perfil. Google la pide [en la ficha y en la app](https://support.google.com/googleplay/android-developer/answer/10144311).
- **«Reportar» en cada mensaje ajeno del chat** (0.3.10). Google lo exige
  [también a las apps de una sola empresa](https://support.google.com/googleplay/android-developer/answer/9876937).
- **La marca de herramienta de la empresa** (0.3.10): `isMonitoringTool` =
  `enterprise_management` (`app/plugins/monitoreo.js`). Google la pide a las apps
  [con las que una empresa sigue a su gente](https://support.google.com/googleplay/android-developer/answer/12955211).
  No nombra a las flotas, pero la central ve dónde está cada chofer: declararlo
  es lo que corresponde. A cambio, Play Protect puede avisarle al chofer que
  tiene una app de ese tipo. Es verdad y conviene contárselo antes.
- **La versión de Android que pide Google**: desde el 31/08/2026, una app
  nueva tiene que apuntar a Android 16 (API 36). La nuestra ya lo hace, por
  React Native 0.81.

## El camino, en orden

### 1 · Cuenta de desarrollador (~1 semana, una vez)

1. [play.google.com/console](https://play.google.com/console) → cuenta
   **personal**, **US$25 una sola vez**, con tarjeta a tu nombre que no sea
   prepago. Nombre de desarrollador: `Micros Tempo`. Correo público:
   `soporte@microstempo.com`.
2. **Qué ve la gente** ([Google](https://support.google.com/googleplay/android-developer/answer/13628312)):

   | Cuenta | Lo que sale en la tienda |
   | --- | --- |
   | Personal | Nombre de desarrollador, tu nombre legal, el país y el correo. La dirección, solo si cobras dentro de Google Play |
   | Organización | Nombre de desarrollador, razón social, D-U-N-S, dirección, correo y teléfono |

   Google recomienda la de organización para negocios, pero pide una empresa
   con número D-U-N-S (hasta 30 días). **De personal a organización se puede
   pasar después; al revés no** ([Google](https://support.google.com/googleplay/android-developer/answer/13634888)).
3. **Verificar tu identidad** (documento) y **un teléfono Android de verdad**,
   sin root y con Android 10 o más, desde la app Play Console.
4. **La regla que marca el calendario**: una cuenta personal creada después
   del 13/11/2023 tiene que pasar una **prueba cerrada con 12 personas o más,
   inscritas 14 días seguidos**, antes de publicar en producción
   ([Google](https://support.google.com/googleplay/android-developer/answer/14151465)).

### 2 · El binario

`compilar-app.bat` → **[2] AAB PRODUCCION**. Al terminar da el enlace del
archivo `.aab`: es el que se sube a Play Console.

- EAS genera y guarda la **llave de firma**; en Play activa «Firma de
  aplicaciones de Google Play» (viene por defecto) y no hay nada que
  custodiar a mano.
- El paquete es **`com.microstempo.chofer`** y no se puede cambiar después
  de la primera subida.
- **La app de Play y la APK no se actualizan una encima de la otra**: Play
  la firma con su propia llave. Quien tenga la APK la **desinstala** e
  instala la de Play, una sola vez. Que antes mande la grabación de recorrido
  si tiene una sin enviar: vive solo en el teléfono.
- **Los arreglos sin reinstalar** a la app de Play van con
  `publicar-arreglo.bat` → **[3]**. Con [2] solo llegan a las APK.
- **En Railway**, cuando el grupo ya use la de Play: `APP_URL` = el enlace de
  Play, y `APP_VERSION_ACTUAL` = el `versionCode` de esa compilación.
- **Antes del primer build de producción**: conectar
  `app.microstempo.com` en Railway (ver `DOMINIO.md`) — el perfil
  `production` de `eas.json` ya compila esa URL adentro del APK.

### 3 · La ficha en Play Console

Crear app → completar **todas** las secciones de «Contenido de la app».
Las que van a mirar con lupa en ésta:

| Sección | Qué declarar |
| --- | --- |
| **Política de privacidad** | `https://app.microstempo.com/privacidad` |
| **Ubicación en segundo plano** | Formulario con el texto de abajo y el **video** (YouTube, oculto) |
| **Servicio en primer plano** | Declaración APARTE de la de ubicación en segundo plano (Android 14): tipo `location` (`FOREGROUND_SERVICE_LOCATION`), el caso de uso está abajo, con el **mismo video**. Sin ésta, el AAB se rechaza aunque la de segundo plano esté aprobada |
| **Seguridad de los datos** | Ver la tabla de abajo — tiene que decir lo mismo que `/privacidad` |
| **Público objetivo** | 18+, no dirigida a niños |
| **Acceso de la app** | La app entera pide cuenta: hay que dar un usuario y una clave que funcionen (abajo). Sin esto la rechazan sin mirarla |

**Ubicación en segundo plano.** Google evalúa **una sola función** y rechaza si
nombras varias ([regla](https://support.google.com/googleplay/android-developer/answer/9799150)):
por eso el texto habla solo de la separación entre combis (484 caracteres).

> La función es medir en vivo la separación entre las combis de una misma ruta. Durante el turno, el celular del conductor envía la ubicación de su unidad y cada conductor ve a cuántos minutos van la de adelante y la de atrás. Se maneja con la pantalla apagada: sin ubicación en segundo plano, la unidad desaparece y la separación de las demás queda mal medida. El conductor la inicia al salir a ruta y la termina al salir de ruta. Una notificación fija la muestra mientras está activa.

**Servicio en primer plano**, tipo ubicación. Caso de uso: «ubicación compartida
que inicia el usuario» (seguimiento de un vehículo).

- Qué hace:

> El conductor inicia el seguimiento de su unidad al salir a ruta y lo termina al salir de ruta. Mientras tanto, el servicio envía su ubicación para medir los minutos con las otras combis, con una notificación fija a la vista.

- Qué pasa si se posterga o se corta:

> Si el sistema lo posterga o lo corta, la unidad desaparece del mapa y los conductores de atrás y de adelante reciben una separación equivocada mientras manejan.

**El video** (uno solo para los dos formularios; Google pide **30 segundos o
menos**). En tu Poco, con la grabadora de pantalla y la app recién instalada.
Escribe el usuario y la clave **antes** de grabar.

| Segundo | Qué se ve |
| --- | --- |
| 0–2 | Tocas INGRESAR |
| 2–9 | Sale «Tu ubicación, durante el turno». Déjala quieta: se tiene que poder leer |
| 9–15 | «Continuar» y la pregunta de Android: «Permitir todo el tiempo» |
| 15–20 | Mantienes apretado el reloj y sales a ruta: aparecen los minutos |
| 20–27 | Bloqueas la pantalla y la prendes: la notificación sigue ahí, con la brecha |
| 27–30 | Desbloqueas y sales de ruta |

Súbelo a YouTube como **no listado**, sin música. Si te pasas unos segundos,
corta los tiempos muertos, nunca la hoja de ubicación.

**La cuenta del revisor.** En el panel de la central crea una empresa
aparte, por ejemplo «Demostración», con una ruta dibujada, una combi y un
chofer. **No uses la empresa de verdad**: el revisor vería el chat y los
nombres de tu gente. En «Acceso de la app» pones el usuario, la clave y esto:

> Mantén apretado el reloj para salir a ruta. La app pide la ubicación
> «todo el tiempo» porque el turno sigue con la pantalla apagada. Fuera de
> Juliaca (Perú) la pantalla dirá «Yendo a la ruta»: es lo normal, porque el
> teléfono no está sobre el recorrido.

**Las capturas.** Cuatro, de la app en tu teléfono con la cuenta de demostración.
Google acepta [de 2 a 8, y pide 4 de 1080 px o más](https://support.google.com/googleplay/android-developer/answer/9866151)
para poder recomendar la app. No sirven las del manual: son de la versión web.

1. **La ruta**, con los minutos de adelante y de atrás.
2. **El mapa**, con las otras combis.
3. **El reloj de la puerta**, antes de salir.
4. **«Lo que Despacho ve de ti»**, en el Perfil.

Para que haya minutos que mostrar hacen falta otras combis en la ruta. En tu PC,
mientras sacas las capturas y el video, corre la flota de prueba contra la
empresa de demostración: el comando está en `herramientas/README.md`. Tu teléfono
entra como `DEMO-01`. La ruta de demostración tiene que pasar por donde estés, y
la 1 y la 2 se sacan en los **primeros tres minutos**: después, quieto, la app
te da por parado. Antes de sacarlas: modo «no molestar», batería cargada y ningún
nombre real en pantalla.

**Formulario de seguridad de los datos** (las respuestas, listas para
copiar):

- Recopila datos: **sí**. Comparte con terceros: **no** (Railway, Geoapify y Expo
  son proveedores que trabajan para la app).
- Datos cifrados en tránsito: **sí**. El usuario puede pedir que se borren:
  **sí**, por su central o por `soporte@microstempo.com`.
- La app **no permite crear cuentas**; se entra con la que crea la empresa.
- Nada para publicidad. Ninguno se procesa «de forma efímera».

| Tipo de dato | ¿Obligatorio? | Para qué | De dónde sale |
| --- | --- | --- | --- |
| Ubicación precisa | Sí | Función de la app | `POST /gps`; la velocidad entra acá. Con la caja negra prendida se guarda 72 horas o más |
| Nombre | Sí | Función de la app, gestión de la cuenta | Lo carga la empresa; el alias, el chofer |
| IDs de usuario | Sí | Función de la app, gestión de la cuenta | El usuario con el que entra |
| Otros mensajes en la app | No | Función de la app | El chat |
| Fotos | No | Función de la app | El chat |
| Grabaciones de voz | No | Función de la app | Las notas de voz |
| Interacciones con la app | Sí | Función de la app | Entradas, salidas a ruta, ausencias, SOS |
| Diagnóstico | Sí | Función de la app | Batería, ahorro, versión, datos o wifi y operador del chip (120 días con cada corte) |
| Registros de fallas | Sí | Estadísticas | Expo: el error si una actualización no abre |
| IDs de dispositivo u otros | Sí | Función de la app, estadísticas | Expo: un identificador al azar de la instalación |

Los dos de Expo los pide [su propia guía](https://docs.expo.dev/eas-update/store-privacy-declarations/).
No se leen el IMEI, el número ni el nombre del wifi.

**Lo demás de «Contenido de la app»:** anuncios, no; ID de publicidad, no;
app de gobierno, no; funciones financieras, ninguna; salud, ninguna; noticias, no.

**Clasificación de contenido:** categoría «Todos los demás tipos de app». Los
usuarios se comunican entre sí: **sí** (el chat). Comparte la ubicación con otros
usuarios: **sí** (el mapa). Todo lo demás: no.

### 4 · Prueba cerrada → producción

1. **Primero, prueba interna**: el mismo AAB, para ti y uno o dos teléfonos
   más. Es para ver que la de Play entra, sale a ruta y manda la posición con
   la pantalla apagada. No cuenta para los 14 días.
2. **Prueba cerrada**: invita a **15 o 20**, no a 12 justos. Tienen que
   seguir inscritos los 14 días, y siempre hay alguien que cambia de teléfono.
   Cada uno acepta el enlace con **su cuenta de Google** e instala desde Play.
3. **Que la usen de verdad.** Al pedir producción, Google pregunta cómo fue la
   prueba y qué cambiaste. Anota lo que digan los choferes (la hoja está en
   `PILOTO.md`): es la respuesta a ese cuestionario.
4. Pide el acceso a producción y, cuando lo aprueben, **promociona el mismo
   AAB**.
5. Va a aparecer en las búsquedas de Play. No importa: sin una cuenta de la
   empresa nadie pasa de la primera pantalla, y la descripción lo dice.

### 5 · Textos de la ficha (borrador listo)

- **Nombre** (30): `Micros Tempo`
- **Descripción corta** (80): `Minutos con la combi de adelante, tu ruta y tu central. Para choferes.`
- **Descripción larga** (4000; ésta tiene 1178). Dice qué ve la empresa y que
  usa la ubicación en segundo plano: **las dos cosas las exige Google en la ficha**.

> Micros Tempo es la app de trabajo del conductor y del cobrador de las empresas de transporte que usan nuestro control de flota.
>
> Al salir a ruta, tu combi aparece en el mapa de tu central y ves en grande lo que importa manejando: a cuántos minutos va la de adelante y a cuántos la de atrás.
>
> • Marca tu salida en el reloj, con tu hora y tu combi.
> • Avisos con sonido o vibración para apurar o aflojar, sin mirar la pantalla.
> • Chat con tu ruta y con tu central.
> • Botón SOS que se desliza, y los teléfonos de emergencia a un toque.
> • Tus horas y tus vueltas, a la vista.
>
> Qué ve tu empresa
> Durante el turno, tu empresa ve dónde está tu combi, a qué velocidad va, tus horas y tus vueltas. En tu Perfil tienes los mismos números que ella tiene de ti.
>
> Tu ubicación
> Micros Tempo usa tu ubicación también en segundo plano, con la pantalla apagada o la app cerrada, para medir la separación con las otras combis y mostrar la tuya en el mapa. Lo hace solo durante el turno, con una notificación siempre a la vista. Al salir de ruta deja de enviarla.
>
> Necesitas una cuenta creada por tu empresa de transporte. Si la tuya todavía no usa el sistema, escríbenos a soporte@microstempo.com.

- **Categoría**: Mapas y navegación. **Correo**: `soporte@microstempo.com`.
- **Imágenes**: `tienda/icono-512.png`, `tienda/grafico-1024x500.png` y tus
  capturas.

## Qué NO hacer

- No declarar la ubicación como «opcional» ni esconder el segundo plano
  para «pasar» la revisión: la app usa `ACCESS_BACKGROUND_LOCATION` y
  Google lo ve en el manifiesto. La declaración honesta con el video es
  el camino que aprueba.
- No subir un APK firmado a mano por fuera de EAS: cambiaría la firma y
  los teléfonos con el APK viejo no podrían actualizar.
- No recortar la hoja «Tu ubicación, durante el turno» ni pedir el permiso
  antes de mostrarla: es lo que la revisión busca.
- No pagar por testers de internet: tienes a los choferes, y Google mira si la
  usan de verdad.

## Calendario realista

| Semana | Qué pasa |
| --- | --- |
| 1 | Dominio · cuenta y verificación de identidad · AAB · ficha y formularios. En paralelo, hablar con los choferes |
| 2 | Google revisa la primera versión; prueba interna con dos teléfonos |
| 3–4 | Prueba cerrada con el grupo: 14 días seguidos |
| 5 | Pedido de producción y revisión |

Los tiempos de revisión los pone Google: la ubicación en segundo plano suele
mirarse con más cuidado. Contando fines de semana, piensa en **5 a 6 semanas**.
