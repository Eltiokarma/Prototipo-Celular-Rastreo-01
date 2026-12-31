# App del chofer (nativa) — COOP-R14

Reemplaza **solo la pantalla del chofer**. Los tres paneles —Despacho,
gerencia y creador— siguen siendo web, y **el servidor no cambia**: esta app
habla el mismo protocolo, escrito y verificado en `PROTOCOLO.md`.

Existe por una sola razón, medida: los navegadores cortan el GPS al apagar la
pantalla, y hasta hace poco eso hacía que la de atrás recibiera *"apura"*
hacia una combi que tenía justo adelante. Ver `LIMITACIONES.md`.

## Lo que ya está medido

En un teléfono real, con la pantalla bloqueada, **el GPS siguió reportando
varios minutos**. Es lo que la versión web no pudo hacer nunca y la razón por
la que esta app existe.

Hicieron falta tres cosas, y ninguna se dedujo leyendo — las tres aparecieron
fallando:

1. El **foreground service** nativo, con su notificación permanente.
2. Que las posiciones salgan **por HTTP y desde la propia tarea**, no desde
   React: con la app atrás, Android suspende el JavaScript y se lleva puesto
   el WebSocket y la pantalla.
3. Que el teléfono tenga la app **sin restricción de batería**. Sin eso, Doze
   le corta la red a la app de fondo: se medía un 43 % de envíos fallidos con
   "sin red". Esto no se arregla en el código.

**El turno entero ya está medido (7/9): 13 horas seguidas con la pantalla
apagada, sin un corte y con las vueltas contadas.** Costó cuatro intentos y
los cuatro se anotan abajo en «Decisiones que conviene no re-descubrir»:
todos fueron la misma lección —con la pantalla apagada no corre ningún timer
de JavaScript, ni `fetch`—. Lo que falta medir es la batería en ese turno.

## Qué hay hoy

Tres pantallas —**mapa · ruta · chat**— con la ruta en el medio, así las
otras dos quedan a un solo deslizamiento. Entrar → brecha en vivo → mapa de
la ruta → chat con los dos canales → notas de voz → fotos → SOS deslizable →
GPS en segundo plano con la brecha en la notificación. Modo día/noche
automático.

## Cómo correrla

**No hay nada que "exportar".** VSCode es solo el editor: todo pasa en su
terminal. Y **el GPS en segundo plano NO funciona en Expo Go** —Expo Go no
trae el módulo nativo de ubicación en segundo plano—, así que hace falta
compilar una vez.

```bash
cd app
npm install
npx expo login          # tu cuenta de Expo
npx eas build --profile development --platform android
```

Ese build corre **en la nube de Expo**, tarda unos 10-20 minutos, y al
terminar da un link para bajar el APK al teléfono. **Se hace una sola vez**:
mientras no agregues librerías nativas nuevas, ese mismo APK sirve siempre.

Con el APK instalado, el ciclo de todos los días es:

```bash
npm start               # levanta el servidor de desarrollo
```

Se abre la app en el teléfono, se conecta, y a partir de ahí **cada vez que
guardas un archivo la app se recarga sola**. Igual que la web. El teléfono y
la PC tienen que estar en la misma wifi.

Por defecto la app le pega al **servidor que ya está en la nube**, así que la
primera prueba no depende de tu red. Para pegarle a uno local:

```bash
EXPO_PUBLIC_SERVIDOR=http://192.168.1.X:3001 npm start
```

con la IP de tu máquina en la wifi — **el celular no resuelve `localhost`**,
que para él es él mismo.

Para un APK repartible a los choferes, sin tienda:

```bash
npx eas build --profile apk --platform android
```

## Lo que hay que hacer en CADA teléfono

Y no se arregla desde el código:

- **Permitir la ubicación "todo el tiempo"**, no "solo mientras se usa".
- **Sacar la app de la optimización de batería.** La app se lo pregunta a
  Android y, si sigue activa, lo dice en rojo en la pantalla de la ruta con
  un atajo a los ajustes: «BATERÍA: optimización ACTIVA». Mientras ese cartel
  esté, el GPS se va a cortar con la pantalla apagada, diga lo que diga el
  menú del fabricante. Tiene que ser «Sin restricciones», no «Optimizada» ni
  sólo «permitir actividad en segundo plano».
- En **Xiaomi, Huawei y Oppo**: habilitar *inicio automático* y fijar la app
  en recientes. Esos fabricantes matan servicios en segundo plano aunque
  tengan foreground service, y es justo el parque de teléfonos que se va a
  encontrar. **Medido en un Oppo** (7/9): con los permisos de segundo plano
  habilitados, 13 horas seguidas sin un corte.

Si esto no se hace, el GPS se corta igual que en la web y volvemos al
problema del principio.

## Cómo está armado

```
protocolo/cliente.js   El protocolo. JS puro: login, WebSocket, reconexión,
                       rol de GPS y brechas. Probado contra el servidor de
                       verdad en pruebas/cliente.js
hud.js                 Qué brecha se muestra y qué se le dice al chofer.
                       JS puro y sin React. Probado en pruebas/hud.js
chat.js                Qué mensaje va en qué canal y quién lo firma.
                       JS puro. Probado en pruebas/chat.js
voz.js                 Grabar y reproducir notas de voz. Acá SÍ hay Expo:
                       tiene permiso, grabador y reproductor con su ciclo
                       de vida, y mezclarlo con el render es la forma más
                       segura de dejar el micrófono abierto
foto.js                Sacar o elegir una foto. También con Expo
imagen.js              Cuánto achicarla y cuánto pesa. JS puro, probado
                       en pruebas/imagen.js
margenes.js            Dónde terminan las barras de Android. JS puro,
                       probado en pruebas/margenes.js
teclado.js             Cuánto levantar la pantalla con el teclado abierto.
                       JS puro, probado en pruebas/teclado.js
tema.js                Los colores y cuándo cambian a los de noche. JS
                       puro, probado en pruebas/tema.js
mapa.js                Qué se dibuja en el mapa y la página del WebView.
                       JS puro, probado en pruebas/mapa.js
gestos.js              Pasar de pantalla deslizando, sin robarle el gesto
                       al SOS. JS puro, probado en pruebas/gestos.js
pedido.js              El pedido HTTP de la tarea de fondo: XMLHttpRequest
                       con timeout nativo, sin fetch ni timers. JS puro,
                       probado en pruebas/pedido.js
envio.js               Qué hacer con un POST que no vuelve: el corte del
                       envío colgado, con la tarea del GPS como reloj.
                       JS puro, probado en pruebas/envio.js
bitacora.js            Los cortes del GPS con la app atrás: se guardan en el
                       teléfono, se avisan y se leen en Soporte técnico.
                       JS puro, probado en pruebas/bitacora.js
gps/servicio.js        expo-location + expo-task-manager: el foreground
                       service, la cadencia, y el ENVÍO de las posiciones
App.js                 Las pantallas. Solo dibujan lo que les dan
```

**La lógica está afuera de los componentes a propósito.** `cliente.js`,
`hud.js`, `chat.js`, `margenes.js`, `gestos.js`, `imagen.js`,
`tema.js` y `mapa.js` son JavaScript puro y corren en Node, así que tienen
suites de verdad y no hace falta un teléfono para saber si andan. Es donde
vivieron todos los bugs de esta pantalla —la unidad inventada, el lado vacío,
el "sin señal" confundido con "no hay nadie", el `02:60`—, y ahora cada uno
tiene una prueba que lo defiende. Los componentes solo dibujan: si algo se ve
mal, primero mira si es `hud.js`.

Corren con el resto: `npm test` desde la raíz.

## Decisiones que conviene no re-descubrir

- **La cadencia cambia con la pantalla**: 3 s encendida, 10 s apagada. Con la
  pantalla apagada el chofer no mira el HUD y la posición solo le sirve a la
  brecha de los demás. A 30 km/h son ~83 m entre reportes, un 8 % contra un
  objetivo de 2 minutos, y el gasto de GPS baja a un tercio.
- **La notificación permanente lleva la brecha, pero NO en vivo.** Se refresca
  cuando la app pasa a segundo plano, que es justo cuando el chofer la va a
  mirar. No puede refrescarse más seguido: `expo-location` no deja cambiarle
  el texto a una tarea en curso, hay que reiniciarla, y colgar eso de la
  brecha reiniciaba el GPS **cada 3 segundos**. Ya pasó una vez y es
  exactamente lo que arruinaría la medición de batería. Para tenerla viva hay
  que ir por otro lado: una notificación aparte con `expo-notifications`, sin
  tocar el servicio de ubicación.
- **Que la tarea esté REGISTRADA no quiere decir que el servicio esté
  CORRIENDO.** Son dos preguntas distintas y confundirlas costó caro:

  ```
  isTaskRegisteredAsync            ¿existe el registro de la tarea?
  hasStartedLocationUpdatesAsync   ¿el servicio está corriendo?
  ```

  El registro lo guarda Android y **sobrevive a que el servicio muera**: a
  una reinstalación del APK, a que Xiaomi mate la app, a un reinicio. Con un
  registro huérfano dando vueltas, `arrancar` volvía enseguida sin arrancar
  nada. La app se veía perfecta —entraba, chateaba, mandaba fotos y SOS— y el
  GPS, que es el punto de todo esto, no existía: `enviadas 0 · fallidas 0`,
  ni un error. Y lo disparaba el caso más común de todos: **instalar una
  versión nueva**, o sea que le iba a pasar a cada chofer en cada
  actualización. Lo vigila `pruebas/nativas.js`.
- **El servicio se vigila y se rearranca solo**, cada 2 s mientras la app está
  abierta, preguntándole al sistema y no a una variable nuestra. Los
  fabricantes matan servicios; arrancarlo una vez no alcanza.
- **La pantalla muestra el estado del servicio, no solo los contadores.**
  "enviadas 0 · fallidas 0" no distingue entre "todavía no llegó la primera
  posición" y "el servicio ni siquiera existe". Esa ambigüedad se llevó una
  sesión entera de diagnóstico.
- **`gps_role` manda.** Solo una conexión reporta la posición de cada
  vehículo y cambia sola cuando entra otro chofer. Si `reporting` es `false`,
  el servicio no manda: el servidor lo descartaría igual, en silencio.
- **Las posiciones van por HTTP, NO por el WebSocket.** Es la corrección más
  importante que salió de probar en un teléfono: al bloquear la pantalla,
  Android suspende el JavaScript y el socket se cae, aunque el servicio de
  ubicación siga vivo. La combi quedaba muda apenas se bloqueaba la pantalla
  —justo lo que la app nativa venía a evitar—. Un `POST /gps` no necesita
  nada vivo del lado del cliente. El WebSocket queda solo para **recibir** el
  estado mientras el chofer mira el HUD.
- **La cola ya se puede vaciar entera.** `POST /gps` acepta varias posiciones
  con su hora, y el servidor mide con esa hora y no con la de llegada.
- **Con la pantalla apagada, los timers de JavaScript NO corren.** Está en
  el código de React Native para Android (`JavaTimerManager`): al pausarse
  la actividad se quita el callback del Choreographer, y un `setTimeout`
  con duración mayor a cero queda esperando un frame que no llega hasta que
  la pantalla vuelve. Y en bridgeless (la arquitectura nueva, la de esta
  app) **el de 0 ms tampoco**: `TimerManager.cpp` manda todo a
  `JavaTimerManager.createTimer`, que espera el próximo frame. Por eso **el
  corte de 15 s del envío, que era un `setTimeout`, nunca disparaba con la
  pantalla apagada**: un POST que la red dejaba a medias
  se quedaba colgado, y como sólo hay un envío en vuelo, todo lo demás se
  apilaba detrás. En el servidor se veía como ráfagas de posiciones y
  silencios de minutos —«sin señal» a los dos minutos de bloquear— con la
  batería sin restricción y el servicio corriendo; al prender la pantalla el
  timer por fin disparaba, la tanda se re-encolaba y llegaba repetida
  («volvió tras 0 s sin señal»). Lo único que late con la pantalla apagada
  es la tarea del GPS, así que **el reloj es esa tarea**: en cada disparo,
  `app/envio.js` mira hace cuánto está en vuelo el envío anterior y, si
  pasó el corte, lo aborta desde ahí —`abort()` es sincrónico— y devuelve
  sus posiciones a la cola. Un cuelgue cuesta como mucho dos disparos. La
  regla general: **nada de lo que tenga que pasar con la pantalla apagada
  puede colgar de un timer**; hay que colgarlo del disparo del GPS o de la
  respuesta de un POST. La pantalla lo muestra como «enviando hace N s»:
  si ese número crece, es un envío colgado. Suite `envio`.
- **Y el pedido no es `fetch`: es `XMLHttpRequest` con timeout nativo.**
  El tercer intento del turno lo dejó clarísimo: cada `POST /gps` llegaba al
  servidor en un segundo, el servidor contestaba, y la app **no se enteraba
  de ninguna respuesta** — reencolaba todo y lo mandaba de nuevo a los 20 s,
  «150 posiciones, 150 ya vistas», durante 1 h 47 min, hasta que se prendió
  la pantalla y todas las promesas se resolvieron juntas. `fetch` en React
  Native es whatwg-fetch, que resuelve y rechaza con `setTimeout(fn, 0)`, y
  ese timer no corre con la actividad pausada. `XMLHttpRequest` despacha
  `load`/`error`/`timeout`/`abort` directo desde el evento nativo, sin
  timers, y `xhr.timeout` es el `callTimeout` de OkHttp: el pedido que no
  vuelve se corta solo. Vive en `app/pedido.js`, con la clase inyectada para
  probarlo en Node. Regla: **con la pantalla apagada, ni `fetch` ni ningún
  timer, de ninguna duración**. Suite `pedido`, que además falla si
  `gps/servicio.js` vuelve a llamar `fetch`.
- **La cola se mezcla POR HORA, no por orden de llegada.** Las posiciones
  que vuelven de un envío cortado son las viejas y entran a la cola después
  de las nuevas; un recorte por orden de llegada tiraba las nuevas. Pasó en
  el mismo turno: «la más nueva de hace 4302 s». `mezclarCola` en
  `app/envio.js`, con suite.
- **La tarea recibe las mismas posiciones varias veces, y las filtra en la
  puerta.** `expo-task-manager` funde cada tanda nueva en el job que todavía
  está pendiente o corriendo —lo cancela y lo vuelve a programar con todo lo
  acumulado—, así que la tarea ve [a], [a,b], [a,b,c]… hasta que un job
  termina sin que nadie lo pise. Medido en el turno de 13 h: envíos de 2, 3,
  4… 12 posiciones con una sola nueva. El servidor ya las descartaba como «ya
  vistas», pero mandarlas es datos del chofer. `filtrarEntregadas` en
  `app/envio.js` deja pasar sólo lo más nuevo que lo último entregado; si
  Android mata el proceso se repite una vez y el servidor lo descarta.
- **La cola de posiciones es UNA tanda (150), y el servidor no procesa dos
  veces lo que ya sabía.** Segundo intento del turno: con la batería «sin
  restricción» según el menú, el servidor oía al teléfono cada pocos
  segundos y aun así lo tenía en «sin señal» — todo lo que le llegaba era
  viejo. Con la cola más grande que un envío, la tanda que salía era la de
  las 150 más viejas y las nuevas esperaban al envío siguiente, que en una
  red que va en ventanas es dentro de minutos. Ahora lo que no entra en un
  envío se tira (es historia que ya no le sirve a nadie en vivo) y cada tanda
  lleva la posición de ahora. Del otro lado, `POST /gps` descarta como «ya
  vista» toda posición más vieja o igual que la que tiene: un envío cortado
  y repetido no vuelve a medirse ni teletransporta la combi hacia atrás, y
  sólo cuenta como «se lo oye». Cuando un envío trae repetidos o su posición
  más nueva ya es vieja, el servidor lo deja en el log con las dos cuentas,
  y Despacho ve «EL TELÉFONO SIGUE MANDANDO · OÍDO HACE N S» debajo de «SIN
  SEÑAL»: un cerro y una app mandando atraso ya no se ven igual. Suite
  `gpshttp`.

## Actualizar sin reinstalar (EAS Update, 04/11)

Desde la 0.3.0 la app trae `expo-updates`. El **JavaScript** (pantallas,
chat, SOS, puerta, todo lo de esta carpeta que no es nativo) se publica con
`publicar-arreglo.bat` (en la raíz) y los teléfonos lo bajan solos. Lo
**nativo** sigue necesitando una APK nueva con `compilar-app.bat`.

Cómo está armado:

- `app.json`: `updates.url` (el proyecto de EAS), `checkAutomatically:
  ON_LOAD` con `fallbackToCacheTimeout: 0` (pregunta al arrancar **sin
  esperar** la respuesta: con mala señal el arranque no se cuelga) y
  `runtimeVersion: { policy: 'appVersion' }`: **una actualización sólo llega
  a las APK con la misma `version`** de `app.json`.
- `eas.json`: cada perfil de compilación tiene su **canal**: `apk` (los
  choferes), `prueba` (tu teléfono: lo prueba primero), `produccion` (Google
  Play), `desarrollo`.
- `actualizacion.js`: **cuándo** se aplica. Aplicar es reiniciar el
  JavaScript, así que **nunca en ruta** (ni ausente, ni con el vigía de la
  puerta contando, ni con un SOS sin salir en pantalla). En la puerta, sólo
  al volver la app al frente; en la pantalla de entrada, siempre. Además de
  la pregunta al arrancar, pregunta al volver al frente cada media hora.
- `version.js`: la etiqueta de la actualización (`AAAAMMDD-HHmm`) viaja en
  `X-App-Version` (`0.3.0/6+20261104-1530`): Despacho ve en Personas y en
  la tarjeta quién ya la tomó.
- La dirección del servidor (`EXPO_PUBLIC_SERVIDOR`) va **adentro del
  JavaScript**: `publicar-arreglo.bat` pone la de cada canal. Por eso se
  puede cambiar de servidor (al dominio propio, por ejemplo) con una
  actualización, sin reinstalar.

**La regla que no se puede olvidar: si cambia algo nativo, sube la
`version` de `app.json`.** Un módulo nuevo, un permiso, un plugin, subir de
SDK. Si no sube, una actualización caería en teléfonos sin esa parte nativa
y la app se rompería. `pruebas/actualizacion.js` guarda una foto de lo
nativo en `app/nativo.json` y **falla** si cambió sin subir la versión.
Después de subirla y compilar: `node pruebas/actualizacion.js --anotar`.

Cada actualización pesa ~1 MB comprimida por teléfono. EAS Update es gratis
hasta 1000 teléfonos activos por mes.

## Las versiones de los módulos nativos NO se adivinan

Cada librería nativa tiene una versión por SDK, y mezclarlas rompe la app
**después** de compilar. Pasó, y costó un build entero: la app dejó de abrir
con

```
Failed resolution of: Lexpo/modules/kotlin/types/AnyTypeCache;
  at expo.modules.asset.AssetModule.definition(AssetModule.kt:125)
```

Nadie había declarado `expo-asset`. Lo pedía `expo-audio` como
peerDependency con el rango `*`, npm lo tomó literal y bajó la última —la del
SDK 57— al lado de un `expo-modules-core` del SDK 54. El autolinking de
Android compila lo que encuentra, y ese Kotlin le habla a una clase que en el
54 no existe.

Lo caro es **cuándo** se entera uno: `npm install` no dice nada, el bundle de
JavaScript arma bien, el build en la nube sale verde, y el error recién
aparece con el APK ya instalado en el teléfono. Veinte minutos por intento.

Por eso:

- **`expo-asset` está declarado en `package.json` aunque el código no lo
  importe.** No es basura: es lo que impide que el `*` de `expo-audio` se
  resuelva a la última. Si alguien lo saca por "no se usa", vuelve el crash.
- **El `package-lock.json` se commitea.** Es lo que decide qué se compila.
- **`pruebas/nativas.js` lo verifica en un segundo**, sin teléfono ni red: lee
  el lockfile y falla si algún `expo-*` viene de otro SDK, si hay un módulo
  nativo duplicado, o si el lockfile quedó viejo respecto del `package.json`.
  Corre con el resto de la regresión.

Para agregar una librería, siempre así — elige la versión del SDK:

```bash
npx expo install <lo-que-falte>
```

Y para revisar todo el árbol de una:

```bash
npx expo install --check
```

Si se sube de SDK, la lista de versiones sale del mismo índice que usa
`expo install`, y hay que pegarla en `pruebas/nativas.js`:

```bash
curl https://api.expo.dev/v2/sdks/54.0.0/native-modules
```

### Y las APIs tampoco

En el SDK 54 `expo-file-system` cambió de API y dejó las funciones viejas
como **stubs que tipan bien y revientan al ejecutarse**. `readAsStringAsync`
es una: no falla al compilar ni al abrir la app, falla la primera vez que un
chofer manda una nota de voz. Por eso `voz.js` usa `new File(uri).base64()` y
`pruebas/nativas.js` chequea que siga siendo así. La API anterior sigue
disponible en `expo-file-system/legacy` si alguna vez hace falta.

## Si Metro dice "Cannot find module ..."

Casi siempre es una librería que usa la configuración pero nadie declaró en
`package.json`. `babel-preset-expo` fue una: lo usa `babel.config.js`, en un
proyecto hecho con `create-expo-app` viene solo, y al escribir este a mano se
pasó por alto. El bundle falla en el primer intento, con la app ya instalada.
Se agrega con `npx expo install`, igual que todo lo demás.

## Si EAS te pide instalar algo

Al primer `eas build` puede ofrecerte instalar `expo-dev-client` o crear el
proyecto en tu cuenta: dile que sí a las dos. La segunda escribe un
`projectId` en `app.json` — **conviene commitearlo**, así el próximo clon
apunta al mismo proyecto en vez de crear otro.

El keystore que genera Expo queda guardado en tu cuenta. **No lo regeneres**
sin necesidad: es lo que firma la app, y cambiarlo obliga a desinstalar y
reinstalar en cada teléfono.

## Decisiones de las pantallas nuevas

- **La presentación al abrir tapa el parpadeo del arranque.** Antes, al
  abrir la app se veía el ingreso a medio armar y de golpe saltaba a la
  ruta: era el instante en que se lee la sesión guardada. Ahora la pantalla
  nativa de arranque (`expo-splash-screen` en `app.json`: el ícono sobre el
  fondo de la app) se queda hasta que la presentación de la app está
  dibujada —mismo fondo, mismo ícono, el pase no se nota—, y la presentación
  se queda hasta saber si hay sesión, nunca menos de 1,2 s, y se desvanece
  sobre la ruta o sobre el ingreso. No espera a la red: lo que decide es
  qué pantalla va, no si el servidor contestó.
- **El tráfico se toca, no se desliza.** Es lo contrario del SOS a
  propósito: un aviso de tráfico en falso no moviliza a nadie y se apaga
  solo cuando la combi vuelve a andar (lo decide el servidor), y el chofer
  tiene una mano en el volante. Un botón de un toque con tres caras: «ESTOY
  EN TRÁFICO», «¿ESTÁS EN TRÁFICO? · parado hace N min» cuando el servidor
  lo vio parado y él no dijo nada (vibra una vez por episodio), y «EN
  TRÁFICO · N MIN · se apaga solo al andar». Lo que el chofer ve del vecino
  trabado lo arma `hud.js`: el rótulo dice `EN TRÁFICO N MIN` o `PARADA N
  MIN` y la instrucción pasa a «mantén» — nunca «apura» hacia el
  embotellamiento. Ver `README.md` de la raíz, «Tráfico».
- **El SOS se desliza, no se toca.** Un botón de emergencia que se dispara con
  un roce es peor que no tenerlo: el celular va en un soporte, en una combi
  que se mueve, y un falso SOS que moviliza gente quema la confianza en el
  sistema entero. Hay que llegar al 85 % del recorrido, vibra al disparar, y
  vuelve solo a los 6 s por si hace falta repetirlo.
- **Y dice la verdad sobre si salió.** «ENVIANDO…» hasta que el servidor lo
  confirma —el eco por el socket, o la respuesta de `POST /sos` cuando el
  socket está caído, que es justo el caso de la pantalla recién
  desbloqueada—, «ALERTA ENVIADA» recién ahí, y «NO SALIÓ — REPITE» en rojo
  con vibración doble si no llegó (vuelve a estar disponible a los 3,5 s).
  Antes decía «enviada» al soltar el dedo, con el socket muerto y la alerta
  en ninguna parte.
- **Salir es salir.** «Salir» espera que el servidor tome el «fuera» (por
  HTTP reintenta), para el GPS, vacía la cola de posiciones, el vigía de la
  ausencia, el flag de grabación y el diagnóstico (`gps.limpiarSesion()`), y
  revoca el token en el servidor (`POST /auth/logout`). Sin esto, el relevo
  con el mismo teléfono mandaba las posiciones del anterior con el token del
  siguiente. `auth_error` hace lo mismo, y la tarea de fondo se apaga sola
  con tres 401 seguidos (y borra la sesión del disco) o tres 403/409 (el
  cobrador, el relevado), y la pantalla lo dice.
- **El SOS manda la última posición conocida.** Es lo primero que pregunta
  quien sale a ayudar.
- **La nota de voz se graba manteniendo apretado**, como en WhatsApp. No es
  imitación: el chofer tiene una mano en el volante, y mantener es un gesto
  que no pide precisión ni mirar la pantalla. Menos de un segundo se descarta
  —es un toque sin querer— y a los 60 s se corta sola.
- **El formato del audio no es el mismo que en la web.** La web graba
  webm/opus y Android graba m4a/aac. El servidor solo mira el prefijo
  `data:audio` y el tamaño, así que los dos pasan, y quien las escucha es
  Chrome en el panel de Despacho, que reproduce m4a sin problema.
- **Las notas viejas pierden el audio a propósito**: el servidor conserva solo
  las 30 últimas. Quedan como burbuja sin reproducción, que es honesto —
  existió, ya no está.
- **El fondo del mapa es oscuro y sin detalle** (tiles `dark_all` de CARTO), no
  el mapa de calles a todo color. Un mapa a color tiene cientos de nombres,
  íconos y manchas de parque compitiendo con lo único que el chofer necesita
  ver: tres puntos y una línea. Sale del prototipo viejo (`Micros-Tracking`),
  donde ya estaba resuelto así. **La atribución se muestra**: OSM y CARTO la
  piden en sus condiciones de uso y esto se va a repartir.
- **Ida llena, vuelta punteada, y de colores distintos.** Una sola línea de un
  solo color no dice para qué lado va ese trazo, que es justo lo que hace
  falta para entender dónde está la de adelante.
- **Solo se rotulan tres unidades: la mía, la de adelante y la de atrás.** Con
  veinte combis, veinte etiquetas permanentes tapan el mapa y no dicen nada.
  Las tres salen de la MISMA brecha que alimenta el HUD, así el mapa y el
  número grande no pueden contar cosas distintas. El resto se toca.
- **Los marcadores se MUEVEN, no se rehacen.** Borrar y recrear veinte
  marcadores cada 3 s hace parpadear el mapa y tira las etiquetas justo
  cuando el chofer las está leyendo. Es lo que hace viables veinte unidades.
- **El mapa arranca BLOQUEADO, y se toca para soltarlo.** Un WebView se queda
  con el dedo: mientras escucha, arrastrar sobre el mapa lo mueve a él y no
  cambia de pantalla, así que el mapa se volvía una trampa — se entraba y no
  se salía deslizando. Por defecto va una capa transparente encima: el dedo
  nunca llega al WebView y el carrusel lo recibe. Un toque la levanta y ahí sí
  se arrastra y se hace zoom; LISTO la vuelve a poner y devuelve el mapa al
  seguimiento. Sale del prototipo viejo, donde ya estaba resuelto así.
- **Y se re-bloquea solo al salir de la pantalla.** Si quedara suelto, el
  chofer volvería al mapa una hora después y el deslizamiento no le
  respondería, sin ninguna pista de por qué.
- **El mapa es Leaflet en un WebView, NO `react-native-maps`.** El nativo usa
  Google Maps y en Android **exige una clave de Google Cloud**: cuenta,
  tarjeta, consola, un trámite antes de ver un solo punto. Leaflet sobre
  OpenStreetMap no pide nada y usa las **mismas tiles que los tres paneles
  web**, así que la ruta se ve igual en el celular del chofer que en la
  pantalla de Despacho. Si algún día hace falta el nativo, lo único que
  cambia es quién dibuja la lista que arma `mapa.js`.
- **La página del mapa se arma una vez** y después solo recibe datos por
  `postMessage`. Recargarla en cada estado —cada 3 s— tiraría el zoom y el
  desplazamiento que el chofer acaba de hacer con el dedo.
- **El mapa solo recibe datos mientras está a la vista**, y aun así no se
  desmonta. Empujar una vista cada 3 s con la app en otra pantalla es
  batería tirada; recargarlo al volver lo haría inútil justo cuando se lo
  necesita rápido.
- **La que perdió señal SIGUE en el mapa, apagada y rotulada.** Sacarla hace
  creer que la combi no está —y está, con gente arriba—; dibujarla igual que
  las demás hace creer que ese punto es de ahora. Es el mismo error que costó
  caro en las brechas, y en un mapa se ve peor: un punto se cree más que un
  número.
- **Los nombres se escapan antes de entrar al WebView.** Los tipea Despacho a
  mano, y un apellido con comilla o con `<` rompe la página entera — en el
  celular eso es una pantalla en blanco sin ningún mensaje.
- **De día, clara (16/11).** Hasta la auditoría de UI la app era oscura
  también de día. Se pasó a los valores del tema día de la web del chofer:
  al sol, a 3800 m, una pantalla clara se lee mejor. El mapa sigue oscuro
  (ver arriba). Falta probarla en la calle con distintos brillos.
- **Modo noche ≠ modo oscuro.** La app de día era oscura. De noche, en la cabina,
  lo que encandila es el AZUL: es lo que más dilata la pupila y lo que más
  tarda en soltar la vista, o sea tiempo manejando con los ojos todavía
  adaptándose. La paleta de noche baja la luminancia y se va al ámbar, como
  el tablero de un auto. Verde, ámbar y rojo se bajan pero no se cambian: son
  información. Automático por hora —a 15° de latitud sur el día casi no
  cambia con la estación— y con manual, porque un túnel o una tormenta no los
  sabe el reloj.
- **El chat tiene dos canales**: la ruta y el directo con Despacho. Chofer ↔
  chofer privado no existe, y eso lo decide el servidor: el canal entre
  choferes es el grupo.
- **La foto se achica siempre antes de salir**: 1280 px en el lado largo y
  JPEG al 50 %. Una de celular sale de 3 a 8 MB, y acá el que la manda paga
  una vez y **los que la reciben pagan cada uno** — una foto sin achicar en
  una ruta de veinte combis son veinte descargas, en Juliaca y con prepago.
  Después de mandarla se muestra cuánto pesó, que es lo que hace que un
  chofer siga usándola en vez de apagarla.
- **Un toque abre la cámara, mantener apretado abre la galería.** La fila de
  escribir ya está llena; dos gestos sobre un botón cuestan menos que otro
  botón.
- **El tope de la foto lo saben los dos lados y tiene que ser el mismo
  número.** El servidor descarta en silencio: si el cliente permitiera más, la
  foto saldría y se perdería sin que nadie se entere. `pruebas/foto.js` manda
  una de más y una de menos contra el servidor de verdad para que no se
  separen.
- **Las pantallas no tienen márgenes fijos.** Los pone `margenes.js` a partir
  de lo que reporta Android, porque el espacio de las barras cambia por
  teléfono y por cómo lo configuró cada chofer. Un `paddingTop: 56` escrito a
  mano fue lo que dejó el botón de CHAT debajo de los botones del sistema.
- **El deslizamiento lateral NO le puede robar el gesto al SOS.** Son los dos
  horizontales. La pantalla usa `onMoveShouldSetPanResponder` —sin
  `Capture`—, así el hijo reclama primero; y el SOS declara
  `onPanResponderTerminationRequest: () => false`, así una vez que tomó el
  dedo no lo suelta. Un falso SOS moviliza gente y quema la confianza en el
  sistema entero.

## Lo que falta

- La brecha en vivo en la notificación, sin reiniciar el GPS.
- Medir un turno completo en la calle. Nada de acá lo reemplaza.
- Probarlo en teléfonos de verdad con las tres configuraciones de navegación
  de Android (botones, gestos, y alguno viejo sin insets). `pruebas/margenes.js`
  cubre la cuenta, no el vidrio.
