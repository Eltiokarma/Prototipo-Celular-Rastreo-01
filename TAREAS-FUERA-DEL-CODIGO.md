# Lo que te toca hacer a ti (fuera del código)

Todo lo que el código ya no puede hacer solo: cuentas, variables, botones en
paneles ajenos y simulacros. Está en el orden en que conviene hacerlo. Marca
cada casilla al terminarla.

Las variables van en **Railway → tu servicio → Variables**. Cambiar una
variable redespliega el servidor solo (unos segundos sin conexión: las apps
se reconectan solas). Conviene hacerlo fuera de hora pico.

---

## 0. Lo de ahora (28/12): Google Play y el primer grupo

- [ ] **Instalar la 0.3.9** en tus teléfonos: `compilar-app.bat` → [3] para el
      tuyo, [1] para los choferes que ya tengan la APK. Los que se queden en
      una anterior ya no reciben arreglos.
- [ ] **Comprobar el operador en la 0.3.9** (dos chips, si tienes): sal a ruta,
      espera dos minutos, pon modo avión otros dos y quítalo. En Despacho baja
      la planilla de señal: ese corte tiene que decir «datos del chip» y el
      operador del chip que usas para datos.
- [ ] **El consentimiento cambió** (versión del 28/12/2026): dice que cada
      corte guarda el operador del chip. Quien firmó una anterior aparece como
      pendiente en Despacho → Personas; que firme antes de instalar la 0.3.9.
- [ ] **Conectar `app.microstempo.com`** (`DOMINIO.md`, pasos 1 a 5).
- [ ] **Google Play**: la lista de ocho pasos está al empezar `PLAYSTORE.md`.
- [ ] **Hablar con los choferes**: a quién, qué decirles y qué anotar, en
      `PILOTO.md`. No hace falta esperar a Play para empezar a conversar.

## 1. Antes de que nada más: lo que ya está en el servidor

- [ ] **`TZ` = `America/Lima`.** Sin ella el servidor corre en UTC: «hoy», los
      informes y los días de la tendencia van corridos cinco horas. `/salud`
      lo avisa mientras falte.
- [ ] **Confirmar que `DB_FILE` apunta al volumen** (por ejemplo,
      `/data/r14.db`, con el volumen montado en `/data`). Desde la revisión
      previa a la APK, si esa base no abre, el servidor **no arranca** en vez
      de arrancar con una vacía: si después de un deploy no levanta, lo
      primero que hay que mirar es esto.
- [ ] **Saber que existe `railway.json`.** Hace que Railway no pase el tráfico
      a una versión nueva hasta que su `/salud` conteste bien. Si algún día
      molesta, borrar ese archivo deja todo como antes.

## 1bis. Lo que dejó la auditoría del 11/11 (`CAMBIOS-PARA-REVISAR.md` §17)

- [ ] **`DB_FILE` es obligatoria en producción.** Desde la auditoría, el
      servidor no arranca sin ella ni con la carpeta del volumen
      inexistente, y `/salud` falla si la base queda en el disco de la
      aplicación. Si es un servidor propio de un solo disco (no Railway),
      poner `BASE_EN_DISCO_DE_APP=1`.
- [ ] **Firmar las actualizaciones de EAS Update.** Hoy cualquiera con la
      cuenta de Expo publica JavaScript a todos los teléfonos. Una vez:
      1. En la PC que publica: `cd app` y
         `npx expo-updates codesigning:generate --key-output-directory ../../claves-expo --certificate-output-directory certs --certificate-validity-duration-years 10 --certificate-common-name "Micros Tempo"`.
         La **clave privada queda FUERA del repositorio** (`../../claves-expo`):
         guárdala con los respaldos, si se pierde no se puede publicar más.
      2. `npx expo-updates codesigning:configure --certificate-input-directory certs --key-input-directory ../../claves-expo`
         (agrega `codeSigningCertificate` y `codeSigningMetadata` a `app.json`).
      3. Commit de `app/certs/certificate.pem` y de `app.json`, y una **APK
         nueva**: los teléfonos con la APK vieja no verifican nada.
- [ ] **Play Console**: la declaración de **servicio en primer plano** (aparte
      de la de ubicación en segundo plano) y, en Seguridad de los datos, la
      **información del dispositivo** (batería, ahorro, versión). Y antes de
      subir el AAB, mirar el manifiesto final: sin `READ_MEDIA_*` ni
      `READ_EXTERNAL_STORAGE`. Todo está en `PLAYSTORE.md` §3.
- [ ] **El consentimiento cambió** (versión del 11/11/2026): declara los
      lugares puntuales del turno y las marcas automáticas. Quien firmó la
      del 04/11 tiene que firmar la nueva; Despacho → Personas lo marca.
- [ ] **El abogado**: las dos preguntas nuevas de `legal/LEEME.md` (marcas
      automáticas y los lugares del fin de turno).
- [ ] **Publicar un arreglo con `publicar-arreglo.bat`** (EAS Update, a la
      APK 0.3.0, primero al canal PRUEBA): lleva todo lo de la app del
      11/11, que es JavaScript — el SOS en la puerta, la central sin sesión,
      el latido, el SOS que no se duplica, el aviso de «tu GPS dejó de
      mandar», la vuelta sola a casa y la galería sin permiso.
- [x] ~~**La próxima APK** (la de Play): bloquear los permisos de más~~. Hecho en
      la 0.3.8.

## 2. Unir la rama y sacar la APK 0.3.0

- [ ] **Unir la rama `claude/eager-einstein-shid7d` a `main`** (un pull request
      en GitHub y «Merge»). `compilar-app.bat` compila lo que está en `main`:
      sin este paso sale la APK vieja.
- [ ] **Correr `compilar-app.bat` dos veces.** Desde el 04/11 la 0.3.0
      trae las **actualizaciones sin reinstalar** (PENDIENTES 0.11): es la
      última APK que los choferes instalan a mano para los arreglos de
      JavaScript.
  - Primero la opción **[1] APK de prueba**, la de los choferes.
  - Después la **[3] APK de prueba de actualizaciones**, para **tu**
    teléfono: es la que recibe primero lo que publiques.
- [ ] **Probar una actualización antes de repartir**: cambia algo chico
      (por ejemplo un texto), corre `publicar-arreglo.bat` → **[1] PRUEBA**,
      y en tu teléfono cierra la app del todo y ábrela dos veces (la primera
      la baja, la segunda arranca con ella). En Despacho → Personas, al lado
      de «app», tiene que aparecer «act.» con la fecha. Si anda, vuelve a
      publicar con **[2] TODOS**.
- [ ] **Anota el número de la de los choferes.** El número interno
      (`versionCode`) sube solo en cada compilación: anota el que muestra EAS
      al terminar la primera (debería ser **6**; la de tu teléfono queda en
      7).
- [ ] **Subir la APK** donde la descargan los choferes y poner en Railway:
  - `APP_URL` = el enlace de descarga
  - `APP_VERSION_ACTUAL` = el `versionCode` que anotaste

  Con eso, los teléfonos con la versión vieja ven «hay una versión nueva».
- [ ] **Probar en un teléfono de verdad** antes de repartirla:
  - entrar
  - elegir la combi en la puerta
  - salir a ruta
  - un SOS de prueba (avisándole antes a Despacho), que Despacho marque
    ATENDIDO y que al teléfono le aparezca «DESPACHO VIO TU SOS»
  - que en la tarjeta de esa combi, en Despacho, aparezca la batería del
    teléfono y la versión 0.3.0 (tarda hasta un minuto)
- [ ] **Cuando todos tengan la 0.3.0** (no antes), poner `APP_VERSION_MIN` =
      el mismo número. A partir de ahí la versión vieja deja de funcionar.

## 3. Que te avisen si el servidor anda mal

- [ ] **Alertas al teléfono con ntfy** (gratis, sin cuenta):
  1. Instala la app **ntfy** en tu teléfono.
  2. Elige un nombre de tema largo y difícil de adivinar (por ejemplo,
     `flota-coop-7h3k9x2q`) y suscríbete a ese tema en la app.
  3. En Railway: `ALERTA_URL` = `https://ntfy.sh/flota-coop-7h3k9x2q`.
  4. Opcional: `SERVIDOR_NOMBRE` = cómo quieres que se llame en las alertas
     (por ejemplo, `Flota producción`).

  El servidor manda un mensaje cuando su salud **cambia**: cae, empeora o
  vuelve. La primera vez probablemente llegue un «aviso» por lo que todavía
  falte configurar (la copia afuera, la hora): es esperable.
- [ ] **Un monitor externo** (UptimeRobot o Better Stack, plan gratuito). Es
      lo único que te avisa si el servidor está **caído del todo**, porque ahí
      no puede avisar de sí mismo:
  1. Crear un monitor **HTTP(s)** a `https://<tu dominio>/salud`, cada **5
     minutos**.
  2. Que alerte si la respuesta **no es 200**.
  3. Que el aviso llegue a tu correo o a tu teléfono (UptimeRobot tiene app).

## 4. La copia de los respaldos fuera del servidor

Hoy los respaldos viven en el mismo disco que la base: si se pierde el
volumen, se pierden con ella. Esto los saca afuera, cifrados. Los pasos son
con **Cloudflare R2**: 10 GB gratis por mes, y una base de una cooperativa
pesa pocos MB. Backblaze B2 o AWS S3 sirven igual.

- [ ] **Crear la cuenta y el bucket**:
  1. Cloudflare → R2 → **Create bucket**, por ejemplo `flota-respaldos`. Que
     **no** sea público.
  2. R2 → **Manage R2 API Tokens** → **Create API token**, con permiso
     **Object Read & Write** y **sólo ese bucket**. Te muestra un *Access Key
     ID* y un *Secret Access Key*: copiálos ahora, el secreto no se vuelve a
     mostrar.
  3. Anota el *endpoint*: `https://<ID de tu cuenta>.r2.cloudflarestorage.com`
     (aparece en la misma pantalla del token).
- [ ] **Regla para borrar las viejas**: en el bucket → Settings → **Object
      lifecycle rules** → borrar los objetos a los **30 días**. Así no crece
      para siempre; el servidor no borra nada afuera.
- [ ] **Inventar la frase de cifrado** (`RESPALDO_CIFRADO`): 16 caracteres o
      más, mejor una frase larga. **Guárdala en tu gestor de contraseñas y en
      un segundo lugar seguro** (un papel en un sobre cerrado, por ejemplo).
      **Sin esa frase, las copias no se pueden abrir: ni tú, ni Cloudflare,
      ni nadie.** Si la pierdes, las copias que ya están afuera no sirven.
- [ ] **Las variables en Railway**:
  - `RESPALDO_S3_ENDPOINT` = el endpoint del paso anterior
  - `RESPALDO_S3_BUCKET` = `flota-respaldos`
  - `RESPALDO_S3_KEY_ID` = el Access Key ID
  - `RESPALDO_S3_SECRET` = el Secret Access Key
  - `RESPALDO_CIFRADO` = la frase

  En R2 la región es `auto` y no hace falta ponerla. En B2 o AWS va también
  `RESPALDO_S3_REGION`.
- [ ] **Comprobar** después del redeploy: en el panel del creador → RESPALDOS
      tiene que aparecer «Copia afuera (cifrada)» con al menos un archivo, y
      `/salud` no tiene que decir nada de la copia. Si dice que falla, el
      panel muestra qué contestó Cloudflare (lo más común: el token sin
      permiso sobre ese bucket).

## 5. El simulacro de restauración (una vez ahora, después cada 3 meses)

Un respaldo que nunca se probó no es un respaldo. El simulacro es abrir una
copia en tu computadora, **sin tocar el servidor**. Hace falta Node (el mismo
que usa `compilar-app.bat`) y la carpeta del proyecto.

- [ ] En **PowerShell**, dentro de la carpeta del proyecto, carga las mismas
      variables que pusiste en Railway, solo para esa ventana:

  ```powershell
  $env:RESPALDO_S3_ENDPOINT="https://<ID>.r2.cloudflarestorage.com"
  $env:RESPALDO_S3_BUCKET="flota-respaldos"
  $env:RESPALDO_S3_KEY_ID="<Access Key ID>"
  $env:RESPALDO_S3_SECRET="<Secret Access Key>"
  $env:RESPALDO_CIFRADO="<la frase>"
  ```

- [ ] Instala las dependencias del servidor, si no están (una sola vez):

  ```powershell
  cd server; npm install; cd ..
  ```

- [ ] Lista las copias y baja la más nueva:

  ```powershell
  node server/restaurar.js listar
  node server/restaurar.js bajar respaldos/respaldo-AAAA-MM-DD-HHMMSS.db.gz.enc prueba.db
  ```

  Tiene que decir **«✔ prueba.db (… kB), verificada»**. Si dice que la frase
  no es la de ese respaldo, la frase guardada no es la buena: es justo lo que
  el simulacro sirve para descubrir a tiempo.
- [ ] Borra `prueba.db` cuando termines: tiene los datos de todos.

**Para volver a un respaldo de verdad** (la base se dañó, se borró algo por
error, se perdió el volumen):

1. Panel del creador → RESPALDOS → copiar el nombre de la copia (o de uno
   del disco, con `local:` adelante).
2. Railway → Variables → `RESTAURAR_DESDE` = ese nombre → se redespliega
   solo.
3. Mirar el panel del creador → SISTEMA: dice «BASE RESTAURADA» y dónde
   quedó la base de antes (no se borra). Si el servidor no arranca, el log de
   Railway dice por qué, y la base actual no se tocó.
4. Sacar `RESTAURAR_DESDE` de las variables.

Lo que se cargó **después** de ese respaldo se pierde (queda en la base de
antes, guardada al lado). Por eso conviene elegir el más nuevo que esté bien.

## 6. Despacho

- [ ] **Cargar el teléfono de la central** (cuenta de gerencia → Gestión →
      Empresa → *Teléfono de la central para emergencias*). Es a donde el
      chofer llama o manda un SMS si el SOS no sale por falta de internet:
      tiene que ser un número que **siempre** atienda alguien (un celular de
      guardia, no el fijo de la oficina). Los choferes lo reciben la próxima
      vez que abran la app.
- [ ] **Probarlo una vez** con un teléfono: con los datos móviles apagados (y
      el WiFi también), deslizar el SOS. Tiene que aparecer «SOS NO SALIÓ» con
      LLAMAR y MANDAR SMS; el SMS tiene que llegar al celular de guardia con la
      combi y un enlace al mapa (avísale antes a quien tenga ese celular).
- [ ] Contarles que la tarjeta de cada combi ahora dice **cómo está el
      teléfono** del chofer: antes de llamarlo porque «no aparece», mirar si
      dice «se está por apagar» o «ahorro de batería activado». Con el
      ahorro activado, el chofer tiene que ir a Ajustes → Batería → la app →
      **«Sin restricciones»** (en Xiaomi, además, «Inicio automático»).
- [ ] Para cargar a todos los choferes y cobradores de una vez: Gestión →
      Personas → **Cargar una planilla**. Sirve la planilla que ya tengan
      (Excel, Google Sheets, LibreOffice o CSV) con una columna de **Nombre**
      y una de **Combi**; hay una de ejemplo para bajar. Antes, que la
      gerencia dé de alta las combis. Las claves se ven **una sola vez** al
      crear: baja el CSV de claves y repártelas en mano.
- [ ] Contarles que las horas **se pueden corregir** (Gestión → Turnos →
      *Corregir* o *Agregar un turno que faltó*), siempre con un motivo que
      queda registrado. Y decidir dos cosas que el sistema deja abiertas: si
      lo puede hacer cualquier Despacho o sólo la gerencia, y si al chofer se
      le avisa cuando le corrigen las horas (hoy las ve corregidas en su
      perfil, sin aviso).
- [ ] Contarles **«Guardar como evidencia»** (debajo de cada mensaje del
      chat): la foto de un choque, la nota de voz de un pasajero agresivo.
      Con el motivo, queda un año; sin marcar, las fotos y audios se borran a
      los 30 días. Y que lo que ya no haga falta se desmarque (hay un techo
      de 500 por cooperativa).
- [ ] **Decidir el disco** (ahora que las fotos y audios se guardan 30
      días). Cada respaldo local es una copia entera de la base y se
      guardan 28 (una semana). En el piloto, con fotos de peor caso, eso es
      unos 7 GB de volumen en Railway (cerca de US$ 1 al mes); a 500
      unidades, unos 150 GB. Ahora que hay copia afuera (punto 4), una
      opción simple es bajar `RESPALDO_CONSERVAR` a 8 (dos días en el
      volumen; la semana entera queda afuera). Otra, que el respaldo local
      no lleve las fotos — eso es código, pídelo si lo quieres. Mientras
      tanto, mirar el tamaño del volumen en Railway: `/salud` avisa con
      menos de 500 MB libres.
- [ ] **Mirar la lista de qué movimiento es de qué tipo** en la auditoría
      (está en `CAMBIOS-PARA-REVISAR.md`, bloque 11) y decir si algo va en
      otro lado. En particular: el SOS quedó con 365 días; si la cooperativa
      o un abogado quieren el registro de los SOS por más tiempo, se pasa a
      «gestión» (2 años). Y confirmar que 2 años alcanzan para altas, bajas y
      claves.
- [ ] Contarle a Despacho que si un chofer pide **una copia de sus datos**
      (tiene derecho por ley), es Personas → **Editar** → **Bajar todos sus
      datos (ZIP)**, y se le entrega ese archivo.
- [ ] Decirle a cada operador que **al empezar el turno** toque **«Activar
      alarma de SOS»** (el botón ámbar arriba) y **acepte las notificaciones**
      cuando el navegador pregunte. Mientras ese botón se vea, un SOS puede
      llegar sin sonido.
- [ ] Un **simulacro de SOS** con Despacho: un chofer dispara uno avisado,
      Despacho ve el cartel, escucha la alarma y marca ATENDIDO, y el chofer
      ve «DESPACHO VIO TU SOS». Así nadie lo ve por primera vez en una
      emergencia de verdad.

## 7. Lo que ya estaba pendiente y sigue fuera del código

- [ ] **Geoapify: el tope de gasto** (Billing). El dominio ya está
      restringido; falta el techo, que es lo que de verdad limita el daño si
      alguien usa la clave (PENDIENTES 1.5).
- [ ] **Un turno de 8 horas midiendo la batería**, y probar la app en
      Xiaomi, Huawei u Oppo, que son los que más matan apps en segundo plano
      (PENDIENTES 1.3).
- [ ] **El dominio propio** (los pasos están en `DOMINIO.md`). Lo que
      compraste en Hostinger es el **dominio** `microstempo.com` y el
      **correo**; el **servidor** es Railway. Al 04/11, `microstempo.com`
      apunta a Hostinger, pero **`app.microstempo.com` todavía no existe**:
      falta el paso de conectarlo a Railway. Ya no es urgente: desde las
      actualizaciones sin reinstalar (PENDIENTES 0.11), la dirección del
      servidor se cambia con una actualización, sin tocar los teléfonos.
- [ ] **Ley 29733 (datos personales)** — ahora con todo preparado en
      **`legal/LEEME.md`** (pasos en orden y las preguntas para el abogado),
      `legal/contrato-encargo.md` (borrador) y el formulario para imprimir en
      `/consentimiento`. Lo tuyo, en orden: (1) una reunión con un abogado
      con esa carpeta; (2) que cada cooperativa inscriba su banco de datos en
      gob.pe (gratis desde 2025; ofrece llenarle el formulario); (3) firmar
      el contrato de encargo con cada una; (4) que cada chofer y cobrador
      firme el consentimiento y Despacho lo anote en Personas; (5) tener
      listo qué hacer si hay una filtración: **48 horas** para avisar a la
      ANPD. Lo de abajo es el texto viejo de esta tarea:
- [ ] ~~**Ley 29733 (datos personales)**~~: inscribir el banco de datos ante la
      ANPD, el consentimiento por escrito del chofer (la ubicación con la
      pantalla apagada) y el contrato de encargado con cada cooperativa
      (PENDIENTES 0.10). Conviene con un abogado.
- [ ] **Google Play** cuando quieras dejar de repartir la APK a mano: los
      pasos están en `PLAYSTORE.md`. En el formulario de *Seguridad de los
      datos* hay que declarar, además de la ubicación, el **estado del
      teléfono** (batería, ahorro de batería: «información y rendimiento de
      la app») y que los respaldos se guardan **cifrados** con un tercero. La
      política de privacidad (`/privacidad`) ya lo dice.
