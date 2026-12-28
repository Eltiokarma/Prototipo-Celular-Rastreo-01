# Publicar Micros Tempo en Google Play

El objetivo no es aparecer en búsquedas: es que instalar la app deje de
asustar. Hoy el APK se instala por fuera de la tienda y Play Protect lo
marca como de origen desconocido. Publicada en Play, el chofer la instala
desde el mismo lugar que WhatsApp.

**Al día el 28/12/2026, con la 0.3.9.** El grupo de choferes que la prueba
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
- **La versión de Android que pide Google**: desde el 31/08/2026, una app
  nueva tiene que apuntar a Android 16 (API 36). La nuestra ya lo hace, por
  React Native 0.81.

## El camino, en orden

### 1 · Cuenta de desarrollador (~1 semana, una vez)

1. [play.google.com/console](https://play.google.com/console) → cuenta
   personal, **US$25 una sola vez**, con verificación de identidad
   (documento) y de teléfono/correo.
2. **La regla que marca el calendario**: una cuenta personal creada después
   del 13/11/2023 tiene que pasar una **prueba cerrada con 12 personas o más,
   inscritas 14 días seguidos**, antes de publicar en producción
   ([ayuda de Google](https://support.google.com/googleplay/android-developer/answer/14151465)).
   Una cuenta de **organización** pide un número D-U-N-S, que puede tardar
   semanas; varias guías dicen que se salta la prueba, pero no lo encontré
   dicho por Google. **Conviene la personal**: igual quieres a los choferes
   probándola.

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
| **Servicio en primer plano** | Declaración APARTE de la de ubicación en segundo plano (Android 14): tipo `location` (`FOREGROUND_SERVICE_LOCATION`), caso de uso «seguimiento de la unidad durante el turno», con el **mismo video**. Sin ésta, el AAB se rechaza aunque la de segundo plano esté aprobada |
| **Seguridad de los datos** | Ver la tabla de abajo — tiene que decir lo mismo que `/privacidad` |
| **Público objetivo** | 18+, no dirigida a niños |
| **Acceso de la app** | La app entera pide cuenta: hay que dar un usuario y una clave que funcionen (abajo). Sin esto la rechazan sin mirarla |

**El texto para la ubicación en segundo plano** (y el mismo sirve para el
servicio en primer plano):

> Micros Tempo es la app de trabajo del conductor de una cooperativa de
> transporte. Durante el turno envía la ubicación de su unidad al mapa de su
> central y mide en minutos la separación con las otras unidades de la misma
> ruta. El celular va en el soporte o guardado, con la pantalla apagada: sin
> la ubicación en segundo plano la unidad desaparece del mapa, la separación
> de los demás conductores queda mal medida y una alerta de emergencia puede salir
> sin posición. El conductor la inicia al salir a ruta y la termina al salir
> de ruta. Una notificación permanente lo muestra mientras está activa.

**El video** (menos de un minuto, grabado en tu Poco con la grabadora de
pantalla; empieza con la app recién instalada, para que pida los permisos):

1. Abres la app y entras con la cuenta de demostración.
2. Sale «Tu ubicación, durante el turno». Déjala quieta **5 segundos** para
   que se lea entera.
3. Tocas **Ahora no**: se ve que la app sigue abierta y dice que falta el
   permiso.
4. Desde esa tarjeta vuelves a abrirla y tocas **Continuar**. Aparece la
   pregunta de Android y eliges «Permitir todo el tiempo».
5. Mantienes apretado el reloj y sales a ruta.
6. Bloqueas la pantalla: se ve la notificación con la brecha.
7. Desbloqueas, y sales de ruta.

**La cuenta del revisor.** En el panel de la central crea una cooperativa
aparte, por ejemplo «Demostración», con una ruta dibujada, una combi y un
chofer. **No uses la cooperativa de verdad**: el revisor vería el chat y los
nombres de tu gente. En «Acceso de la app» pones el usuario, la clave y esto:

> Mantén apretado el reloj para salir a ruta. La app pide la ubicación
> «todo el tiempo» porque el turno sigue con la pantalla apagada. Fuera de
> Juliaca (Perú) la pantalla dirá «Yendo a la ruta»: es lo normal, porque el
> teléfono no está sobre el recorrido.

**Las capturas** (2 como mínimo; mejor 4, verticales, de la app en tu
teléfono con la cuenta de demostración): el reloj de la puerta, las brechas en
ruta, el mapa y el Perfil. No sirven las del manual: son de la versión web.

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
  Desde la 0.3.9 viaja también **si está con datos o con wifi y el operador
  del chip**, que se **guarda** 120 días con cada corte de señal (para saber en
  qué calles falla cada uno). Va en este mismo renglón, «Diagnóstico», y ahí
  los datos **no** se procesan de forma efímera. No es «ID de dispositivo»:
  no se leen el IMEI, el número ni el nombre del wifi.
- Nada para publicidad ni analytics.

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
   cooperativa nadie pasa de la primera pantalla, y la descripción lo dice.

### 5 · Textos de la ficha (borrador listo)

- **Nombre** (30): `Micros Tempo`
- **Descripción corta** (80): `Tu brecha en vivo, tu ruta y tu central. Para
  choferes de cooperativas.`
- **Descripción larga**:

> Micros Tempo es la app del conductor y del cobrador de las cooperativas de
> transporte que usan nuestro control de flota.
>
> Al salir a ruta, tu combi aparece en el mapa de tu central y ves en grande
> lo que importa manejando: cuántos minutos te lleva la de adelante y cuántos
> la de atrás.
>
> • Marca tu salida en el reloj, con tu hora y tu combi.
> • Avisos con sonido o vibración para apurar o aflojar, sin mirar la pantalla.
> • Chat con tu ruta y con tu central.
> • Botón SOS que se desliza, y los teléfonos de emergencia a un toque.
> • Tus horas y tus vueltas, a la vista.
>
> Usa la ubicación en segundo plano solo durante el turno, para que tu combi
> siga en el mapa con la pantalla apagada. Al salir de ruta, deja de enviarla.
>
> Necesitas una cuenta creada por tu cooperativa. Si la tuya todavía no usa el
> sistema, escríbenos a soporte@microstempo.com.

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
