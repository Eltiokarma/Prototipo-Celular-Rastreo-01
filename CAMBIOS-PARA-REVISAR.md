# Cambios para revisar

La lista de los últimos parches, para hacerles **una revisión integral** antes
de darlos por buenos. Se completa con cada cambio nuevo, al final.

Para cada uno dice qué se cambió, en qué archivos, qué conviene mirar con más
cuidado (las dudas que quedaron) y qué pruebas lo cubren.

**Todavía no va al manual en PDF.** Algunos cambios ya tocaron
`manual/manual.tex` (lo marca cada bloque, en «Manual»), y lo que falta pasar
al manual queda anotado al final, en *Para el manual*.

- Rama: `claude/eager-einstein-shid7d`.
- Base: `main` en `8563a9b` (PR #72).
- Lo anterior de esta rama (tandas 9 a 14: opción B del mando, la puerta,
  habilitaciones, los dos privados) está en `REPASO-PENDIENTE.md`.
- La regresión completa se corre con `cd pruebas && node regresion.js`.

---

## 1. Revisión previa a la APK — `7c9872b` (31/10)

**Qué.** Cuatro revisiones en paralelo (servidor, nativa, web, operación), y
cada hallazgo se reprodujo antes de arreglarlo:
- La marca del relevado vive en la base y no vence mientras el otro maneje.
- La salida automática del vigía y la re-declaración (`redeclara`) no hacen
  un relevo.
- `fuera` suelta el socket de GPS.
- `combi` se manda al identificarse.
- `puerta` llega a todo panel de la ruta.
- La baja limpia el privado personal.
- El comodín ya no administra cobradores.
- La sesión se renueva con el uso.
- En producción, el servidor no arranca con otra base que la configurada.
- En la web: el bucle de reconexión (869 sockets en 10 s, ahora 1), la combi
  de hoy viene del servidor, el vigía cuidado, los contadores por hora y
  «Escribir» a alguien de otra ruta.
- En la nativa: el vigía, `redeclara`, los avisos.
- APK 0.3.0 / versionCode 6, con `autoIncrement`.
- El chequeo de sintaxis ahora detecta variables usadas antes de declararse.

**Archivos.** `server/index.js`, `app/App.js`, `app/protocolo/cliente.js`,
`app/puerta.js`, `project/Prototipo.html`, `project/despacho.html`,
`project/realtime.js`, `app/app.json`, `app/eas.json`, y en `pruebas/`:
`zona-muerta.js`, `chk-*.js`.

**Mirar.**
- Una APK vieja (sin `redeclara`) con otro manejando todavía puede tomar la
  combi al reconectar; la marca del relevo solo cubre al que relevaron.
- Si Despacho cambia la combi con la pantalla en ruta, el chofer vuelve a la
  puerta y se declara `fuera`.
- El supervisor recibe los privados personales de **todas** las rutas.

**Pruebas.** `revision-apk` (nueva); `vigia-puerta`, `nativas`, `contraste`
y `combis` ampliadas. **Manual:** sí (vigía y relevo). Detalle: REPASO,
tanda 15.

## 2. El SOS grita en Despacho — `c406ebd`, `51ab077` (31/10)

**Qué.**
- Alarma con Web Audio hasta que alguien marca ATENDIDO.
- Notificación del navegador que queda hasta tocarla (`requireInteraction`).
- El título de la pestaña parpadea.
- «Activar alarma de SOS» mientras el navegador la tenga muda o falte el
  permiso.
- ATENDIDO queda en la base (`atendidoPor`, `atendidoEn`) y se cierra en
  todos los paneles.
- Al conectar llegan los SOS que siguen abiertos.
- El informe de emergencias suma quién lo atendió y en cuántos minutos.
- De paso: en el celular, «Salir» quedaba fuera de la cabecera de Despacho,
  y Despacho no tenía ícono de pestaña (404 de `favicon.ico`).

**Archivos.** `server/index.js` (`atenderSos`, `sosAbiertosDe`,
`panelVeRuta`), `project/despacho.html` (`alarmaSos`, `notificarSos`).

**Mirar.**
- Si nadie toca el panel después de recargarlo, no suena hasta el primer
  clic. El navegador no deja evitarlo; la única mitigación es el botón ámbar
  a la vista.
- Los SOS abiertos se muestran hasta 24 h (`SOS_ABIERTO_MS`).

**Pruebas.** `sos-despacho`. **Manual:** sí (Cuando llega un SOS). Detalle:
REPASO, tanda 16.

## 3. «Despacho vio tu SOS» — `d552f33` (03/11)

**Qué.**
- `sos_atendido` le llega también al que pidió ayuda y a los que van en esa
  combi.
- Al reconectar se le avisa si su último SOS de las últimas 2 h ya fue
  atendido.
- Cartel verde en la web y en la nativa, hasta que se lo toca.

**Archivos.** `server/index.js` (`avisarAlQuePidio`, `sosVistoAlConectar`),
`project/Prototipo.html`, `project/realtime.js`, `app/App.js`,
`app/protocolo/cliente.js`.

**Mirar.**
- En la nativa, los carteles cerrados se recuerdan solo en memoria: si se
  reabre la app dentro de las 2 h, vuelve a salir una vez.
- Con dos SOS donde se atendió solo el primero, al reconectar no se dice
  nada.

**Pruebas.** `sos-despacho` (ampliada). **Manual:** no. Detalle: REPASO,
tanda 17.

## 4. La salud del servidor — `aee142b` (03/11)

**Qué.**
- `server/salud.js` revisa:
  - que la base lea y escriba (escribe un latido);
  - los errores de base recientes;
  - el disco libre del volumen;
  - la edad del último respaldo;
  - la zona horaria y el modo WAL;
  - si el servidor está trabado.
- `GET /salud` es público y sin números: 503 si hay un problema, 200 si
  solo hay avisos.
- El servidor se revisa cada minuto y avisa por `ALERTA_URL` cuando el
  estado cambia.
- `railway.json` usa `/salud` como healthcheck.
- El panel del creador muestra los números en SISTEMA.
- De paso: con el disco lleno, la renovación de sesión ya no hace fallar
  todos los pedidos con 500.

**Mirar.**
- `railway.json` cambia cómo despliega Railway.
- El latido es una escritura por minuto.
- Lo que cuenta como problema y lo que cuenta como aviso es una decisión:
  conviene revisarla.

**Pruebas.** `salud`. **Manual:** no. Detalle: REPASO, tanda 17.

## 5. La copia afuera y cómo volver — `48d846a` (03/11)

**Qué.**
- `server/copia-afuera.js`: cada respaldo verificado sube comprimido y
  cifrado (AES-256-GCM, clave por scrypt de `RESPALDO_CIFRADO`) a un bucket
  compatible con S3. La firma SigV4 está escrita a mano, sin dependencias, y
  probada contra los ejemplos de AWS.
- `server/restaurar.js`: `RESTAURAR_DESDE` restaura antes de abrir la base.
  - Guarda la base anterior al lado.
  - Deja una marca para no repetir la restauración.
  - Si algo falla, no arranca y no toca la base.
  - También funciona desde una computadora, por línea de comandos.
- Avisos en `/salud`; listado en el panel del creador (RESPALDOS).
- `TAREAS-FUERA-DEL-CODIGO.md` (nuevo).

**Mirar.**
- **No se probó contra un R2 o B2 real**, solo contra un S3 de mentira que
  verifica la firma.
- Con un nombre mal escrito en `RESTAURAR_DESDE`, el servicio queda caído
  hasta corregirlo. Es a propósito, pero conviene confirmarlo.
- Los respaldos viejos los borra la regla de vencimiento del bucket.

**Pruebas.** `copia-afuera`. **Manual:** no. Detalle: REPASO, tanda 18.

## 6. La salud del teléfono en Despacho — `2e70e9e` (03/11)

**Qué.**
- La nativa manda con sus posiciones la batería, si carga y si Android le
  aplica ahorro de batería. Lo lee una vez por minuto, sin esperar al módulo
  nativo.
- La web manda la batería del navegador.
- El servidor lo guarda en memoria y lo manda **solo** a los paneles de la
  ruta (`telefonos`).
- La tarjeta muestra la batería y la versión; en ámbar, «se está por
  apagar», «ahorro de batería activado» y «app vieja».
- La política de privacidad declara el dato nuevo y la copia cifrada.

**Mirar.**
- Si `expo-battery` contesta dentro de la tarea de fondo solo se ve en un
  teléfono real. Si no contesta, el campo va en blanco.

**Pruebas.** `telefono`. **Manual:** sí (avisos de la tarjeta). Detalle:
REPASO, tanda 19.

## 7. El SOS sin internet: llamar o mandar SMS a la central — `9b229a4` (03/11)

**Qué.**
- La cooperativa tiene un **teléfono de la central**
  (`companies.telefonoCentral`).
  - Lo carga la gerencia en Gestión → Empresa; Despacho no puede.
  - Se normaliza y se valida: dígitos, con `+` opcional, entre 3 y 15.
  - Viaja con el login, así queda guardado en el teléfono y sirve sin
    datos, y con `/marca`, para tomar un cambio sin volver a entrar.
- Si el SOS no sale, en vez del cartel que se iba solo a los 4 s (web) o a
  los 3,5 s (nativa) queda un panel hasta que se lo cierra:
  - **LLAMAR A LA CENTRAL** (`tel:`).
  - **MANDAR SMS A LA CENTRAL**, con la combi, el nombre, la posición y un
    enlace a Google Maps.
  - Los números de emergencia del Perú: 105 Policía, 106 SAMU, 116
    Bomberos.
  - Sin teléfono de central cargado, lo dice y quedan los de emergencia.
- **De paso, dos errores de la app nativa que no se veían** los encontró un
  chequeo nuevo de identificadores sin declarar (en `pruebas/zona-muerta.js`,
  dentro de `npm run sintaxis`):
  - `Grabar` (la nota de voz del chat) usaba `C.rojo` sin haber sacado `C`
    del tema. **Mantener apretado el micrófono tiraba «C is not defined».**
    Estaba desde antes de esta rama.
  - El panel nuevo usaba `sesion` adentro de `Ruta`, donde no existe. Se
    cazó antes del commit.

**Archivos.**
- `server/index.js`: `telefonoValido`, `/admin/company`, el login, `/marca`.
- `project/despacho.html`: el formulario de la empresa.
- `project/Prototipo.html`: `textoSmsSos`, `urlSms`, el panel.
- `project/realtime.js`: `pedirMarca`, `posicionReciente`.
- `app/App.js`: `SosSinRed`, `Grabar`.
- `pruebas/zona-muerta.js`, `pruebas/chk-rn.js`, `pruebas/chk-html.js`.

**Mirar.**
- **Los números de emergencia son de Perú** y están fijos en el código. Con
  una cooperativa de otro país habría que hacerlos configurables.
- En el SMS, el formato `sms:<número>?body=` es el de Android; en iPhone el
  cuerpo puede no prellenarse (el número sí).
- La posición del SMS es la última del GPS de la app si tiene **menos de un
  minuto** en la web, o de dos en la nativa. Si es más vieja, el SMS dice «no
  tengo mi posición».
- El texto del panel de la nativa va en tinta de fondo sobre rojo: 5,4:1 de
  día y 3,9:1 de noche (el blanco daba 3,0 y 3,4).
- En la nativa, el número nuevo llega al abrir la app (con `/marca`); si no
  hay internet en ese momento, queda el de la última vez.

**Pruebas.** `sos-sin-red` (nueva, en Chromium: con el servidor apagado,
desliza el SOS y mira el panel, los `tel:`, el SMS y el caso sin central).
`paneles` y `nativas` actualizadas. **Manual:** no (a pedido: todavía no va
al PDF).

## 8. Corregir horas a mano, con quién y por qué — `2cf99d5` (04/11)

**Qué.** Despacho (o la gerencia) puede, desde Gestión → Turnos:
- **Corregir** la entrada o la salida de un turno (el que se olvidó de salir
  de ruta, el que dejó la combi antes de lo que marcó).
- **Anular** un turno (el que dejó la app abierta en su casa). Queda con
  duración cero, visible y marcado; no se borra.
- **Agregar** un turno que no se registró (el teléfono se apagó, se cayó el
  servidor).

Siempre con **motivo obligatorio**. Queda en una tabla nueva
(`correcciones_turno`) con el antes, el después, quién y cuándo, y además en
la Actividad. La lista de turnos marca cada fila «CORREGIDO / AGREGADO /
ANULADO A MANO» (el título dice quién y por qué), el editor muestra las
correcciones anteriores, y el informe de horas (`horas.csv`) tiene una
columna nueva, *Corrección a mano*.

**Cómo.** La corrección **edita el turno** en `shifts` y lo marca
(`corregido = 1`). Así todo lo que calcula horas —la lista, el informe, el
resumen del gerente, el perfil del chofer, las vueltas propias— ve lo
corregido sin cambiar cada consulta. Un turno corregido **no se vuelve a
abrir solo** cuando la persona reconecta dentro de los 15 minutos
(`abrirTurno` lo excluye).

**Reglas** (del lado del servidor):
- el motivo, de 5 a 200 caracteres;
- hasta **31 días** atrás (`CORRECCION_DIAS`);
- un turno no puede durar más de **24 h** ni terminar en el futuro;
- **no se puede pisar** con otro turno de la misma persona (las horas se
  contarían dos veces);
- solo los turnos de las rutas que ese Despacho ve; al agregar, solo choferes
  y cobradores de la cooperativa, en una combi de su ruta.

**Archivos.**
- `server/index.js`: `correcciones_turno`, `horarioValido`, `seSuperpone`,
  `POST /admin/shifts/:id/correccion`, `POST /admin/shifts`,
  `GET /admin/shifts/:id/correcciones`, la lista y el informe de horas, y
  `abrirTurno`.
- `project/despacho.html`: la pestaña Turnos y las etiquetas de la Actividad.

**Mirar.**
- **El chofer no se entera** de que le corrigieron las horas: las ve
  corregidas en su perfil, sin marca ni aviso. ¿Debería llegarle un aviso, o
  ver la marca? Es una decisión de política laboral, no técnica.
- Corregir un turno **abierto** lo cierra. Si la persona sigue manejando,
  sus horas siguientes no se cuentan hasta que el sistema le abra un turno
  nuevo (al volver a salir a ruta). Es lo que se quiere en «se olvidó de
  salir», pero no en otros casos.
- **Los 31 días** son una decisión: lo de antes se supone liquidado.
- Corrige cualquier Despacho, no solo la gerencia. ¿Debería ser solo la
  gerencia?
- Las fechas del formulario salen en el formato del navegador (`datetime-local`).

**Pruebas.** `correccion-horas` (nueva): las reglas, corregir, agregar,
anular, el historial, la Actividad, la lista, el informe, que un corregido no
se reabre, la otra ruta, y la pantalla en Chromium. Además pasan `horas`,
`csv`, `gerencia`, `perfil`, `numeros`, `numeros-ui`, `poda`, `retencion`,
`semana` y `periodo`. **Manual:** no.

## 9. Alta de muchas personas desde una planilla — `c45d582` (04/11)

**Qué.** En Despacho → Gestión → Personas → **Cargar una planilla**:
- Acepta **Excel (.xlsx)**, **LibreOffice o Google Sheets (.ods)**, **CSV**
  (con coma o punto y coma, en UTF-8 o en el Windows-1252 del Excel viejo) y
  **las celdas copiadas y pegadas** de cualquier planilla.
- El **.xls** viejo se reconoce y se explica cómo guardarlo.
- Las columnas se reconocen por su título, como sea que esté escrito
  («Nombre y apellidos», «Contraseña», «Vehículo», «Cargo»…).
  - Obligatorias: **Nombre** y **Combi** (una que ya exista).
  - Opcionales: Usuario, Rol, Clave, Alias, Ruta.
- Va en dos pasos:
  1. **Revisar** no guarda nada y muestra fila por fila qué se crearía y qué
     no, y por qué.
  2. **Crear** guarda las filas buenas, salta las otras y devuelve **las
     claves una sola vez**, con un CSV para repartirlas.
- Si falta el usuario, se arma uno con el nombre (`nusta.ccama`); si falta la
  clave, se genera una.
- Hay una **planilla de ejemplo** para bajar.

**Cómo.**
- `server/planilla.js` lee todos los formatos **sin dependencias nuevas**:
  `.xlsx` y `.ods` son un ZIP con XML adentro y se abren con el `zlib` de
  Node, con un tope contra archivos que se inflan de más.
- Cada fila pasa por **`altaDePersona`**, la misma función que el alta de a
  uno. La saqué del endpoint para que las dos den de alta exactamente igual.
- «Revisar» corre el alta de verdad adentro de una transacción que después
  se deshace.

**Archivos.**
- `server/planilla.js` (nuevo).
- `server/index.js`: `altaDePersona`, `POST /admin/users/importar`,
  `COLUMNAS_ALTA`, `usuarioDesdeNombre`.
- `project/despacho.html`: `CargaMasiva`.
- `project/planilla-alta-ejemplo.xlsx` (nuevo).
- `pruebas/planillas/`: archivos de prueba hechos con LibreOffice y openpyxl.

**Mirar.**
- **Subir dos veces la misma planilla no duplica a nadie**: si una fila no
  trae usuario y ya hay alguien con el mismo nombre, no se crea y se dice. El
  costo: dos personas que de verdad se llaman igual necesitan un usuario en
  la planilla.
- **En la planilla la combi es obligatoria**, aunque de a uno no lo sea (de
  a uno, la gerencia puede crear un chofer y su combi con el mismo código).
  En una planilla eso llenaba la flota de combis llamadas «raul.condori».
- Tope de 500 personas y 700 kB por planilla.
- Las claves generadas son del estilo de las del formulario (`juliaca5094`):
  conviene que cada uno la cambie al entrar.
- Lo que no se lee: hojas protegidas con contraseña, fórmulas (se lee el
  último valor que guardó el programa), y solo la **primera hoja**.

**Pruebas.** `alta-masiva` (nueva): el lector con archivos de verdad, revisar
sin guardar, crear con claves que sirven para entrar, que no se duplica, las
mismas reglas que de a uno, lo que no se puede leer, y la pantalla en
Chromium (subir, revisar, crear y bajar las claves). **Manual:** no.

## 10. La evidencia, y cuánto se guardan fotos y audios — `ec42b7e` (04/11)

**Qué.**
- **Antes**, el servidor guardaba el contenido de las **20 fotos y las 30
  notas de voz más nuevas de todo el servidor**. Con varias cooperativas, la
  foto de un choque se podía perder en horas por el chat de otra, y la
  política de privacidad dice «30 días».
- **Ahora**:
  - Fotos y audios guardan su contenido **30 días** (`MEDIA_DIAS`). Pasado
    eso queda la burbuja («ya no disponible») hasta que se borra el chat.
  - El tope de cantidad (1500 fotos y 1500 audios) es **por cooperativa** y
    es sólo un cinturón para el disco: una cooperativa no le borra nada a
    otra.
  - En Despacho, debajo de cada mensaje del chat (texto, foto o audio), un
    enlace **«Guardar como evidencia»**: se escribe el motivo (obligatorio) y
    el mensaje queda marcado con **EVIDENCIA · quién: motivo** en ámbar.
    - Lo marcado **no pierde el contenido ni se borra** con el chat: se queda
      **365 días**, como un SOS.
    - Se puede **quitar** la marca. Las dos cosas quedan en la Actividad.
    - Los otros paneles lo ven al momento.
    - No se puede marcar sin motivo, lo que ya expiró, ni lo de otra
      cooperativa. Hay un techo de **500** por cooperativa para que
      «evidencia» no se vuelva la forma de guardar todo.
  - El informe de mensajes (`mensajes.csv`) tiene una columna **Evidencia**
    (`sí · quién · motivo`).
  - Al conectar, cada pantalla recibe el historial del chat. Ahora lo pesado
    que viaja ahí tiene un **presupuesto de 3 MB** (de lo más nuevo a lo más
    viejo). Lo que no entra llega como **«cargar foto»** o **«cargar nota de
    voz»** en Despacho y se baja al tocarlo.

**Cómo.**
- `server/index.js`:
  - Columnas nuevas en `messages`: `evidencia`, `evidenciaPor`,
    `evidenciaEn`, `evidenciaMotivo`.
  - Todas las podas de mensajes excluyen `evidencia = 1`
    (`pruneChatStmt`, `pruneRowsStmt`, `pruneMediaStmt`,
    `pruneMediaViejaStmt`); `pruneEvidenciaStmt` la borra a los `SOS_DIAS`.
  - `pruneMediaStmt` ahora filtra por la cooperativa del mensaje (por
    `routes.companyId`) y `remember()` lo corre con la de la ruta.
  - `pruneMediaViejaStmt` (dentro de `podarHistorico`, que corre al arrancar
    y cada 6 h) suelta el contenido de lo pesado pasado `MEDIA_DIAS`.
  - Índice parcial `idx_messages_media_viva` para que las podas de lo pesado
    no recorran la tabla.
  - `msgId` en `chat_msg`/`voice_msg`/`photo_msg` en vivo y en el
    historial, con los campos de evidencia.
  - `POST /admin/mensajes/:id/evidencia` y `GET /admin/mensajes/:id/contenido`.
  - `conPresupuesto()` sobre `recentHistory()`.
- `project/despacho.html`: componente `Evidencia` en la burbuja, el aviso
  `evidencia` por WebSocket, «cargar» para lo que vino aparte, y los dos
  rótulos nuevos en la Actividad.
- `server/privacidad.html`: la tabla de retención separa texto, fotos y
  audios, y evidencia.
- `modelo-costos.js`: cuenta 30 días de fotos y audios, y el volumen cuenta
  los **28 respaldos enteros** (antes «base × 1,5»).

**Archivos.** `server/index.js`, `project/despacho.html`,
`project/service-worker.js` (v86), `server/privacidad.html`,
`modelo-costos.js`, `pruebas/evidencia.js` (nueva), `pruebas/poda.js` (el
patrón que lee la consulta admite el filtro de evidencia), `PROTOCOLO.md`,
`README.md`.

**Mirar.**
- **El disco.** Es lo más importante de este parche. Antes el contenido
  pesado era como mucho 50 archivos; ahora es un mes. Y cada respaldo local
  es una copia entera de la base, y se guardan 28. El modelo de costos, con
  el peor caso de foto (1,2 MB), da: piloto 0,24 GB de base → **7 GB de
  volumen**; 500 unidades → 157 GB. En la calle una foto de la app pesa más
  bien 250–350 kB, o sea cerca de un cuarto de eso. Ver la decisión en
  `TAREAS-FUERA-DEL-CODIGO.md`.
- La app del chofer (web y nativa) muestra lo que vino `aparte` como
  expirado. Para el chofer está bien (es lo viejo del chat), pero no es
  cierto: sigue guardado y Despacho lo ve.
- La evidencia se marca **sobre el mensaje**: si el chofer manda tres fotos
  del choque, son tres marcas.
- Desmarcar no recupera nada: si una foto marcada tenía más de 30 días, en
  la próxima barrida (cada 6 h) pierde la imagen.
- `pruneMediaStmt` (el tope por cantidad) sigue escrito con
  `id NOT IN (… LIMIT @conservar)`, el patrón que `poda.js` evita en las
  otras tablas. Acá queda acotado por el índice parcial nuevo (sólo recorre
  lo que todavía tiene contenido, de esa cooperativa) y corre una vez por
  foto o audio, no por mensaje. Si con muchas cooperativas se nota, pasarlo
  al corte por rango.

**Pruebas.** `evidencia` (nueva): el tope por cooperativa, la poda por
tiempo (insertando mensajes viejos y rearrancando), las reglas de marcar, el
historial, el aviso al otro panel, el informe, el presupuesto del historial y
el pedido aparte, y en Chromium marcar, verlo en otro panel, quitarlo y
cargar una foto que vino aparte. Siguen pasando `foto`, `chat`, `poda`,
`retencion`, `privado-persona`. **Manual:** no.

## 11. La auditoría por tipo — `7e54e25` (04/11)

**Qué.**
- **Antes**, la auditoría (la Actividad de Despacho) guardaba **1000
  movimientos por cooperativa**, todos juntos. Con 20 combis, los inicios de
  sesión y los desvíos que anota el sistema solo llenan eso en días, y se
  llevaban puestas las altas, las bajas y los cambios de clave: justo lo que
  hay que poder contestar meses después.
- **Ahora** cada movimiento tiene un **tipo**, y cada tipo su plazo y su
  techo por cooperativa:

  | Tipo | Qué | Plazo | Techo |
  |---|---|---|---|
  | **Accesos** | inicios de sesión, bloqueos por intentos, entrar con la cooperativa suspendida | 90 días | 20 000 |
  | **Operación** | desvíos, vueltas parciales, entradas tardías, GPS falso, SOS y SOS atendido, relevos, cambios de combi, grabaciones, avisos vistos | 365 días | 50 000 |
  | **Gestión** | todo lo demás: altas, bajas, claves, correcciones de horas, evidencia, configuración de la ruta y de la empresa | 730 días | 20 000 |

- Una acción **que nadie clasificó** (una nueva que se agregue mañana) es
  **gestión**: se guarda de más, nunca de menos.
- En Despacho → Gestión → **Actividad**: botones **Todo / Gestión /
  Operación / Accesos**, **«Ver más viejos»** (de a 100) y el pie dice
  cuánto se guarda cada tipo.
- El informe *Actividad de administración* (CSV) tiene la columna **Tipo**.
- `/privacidad` lo dice.

**Cómo.**
- `server/index.js`:
  - Columna `clase` en `audit` e índice `(companyId, clase, id)`.
  - `CLASE_AUDIT` (qué acción es qué) y `AUDIT_CLASES` (plazo y techo, por
    variables de entorno).
  - Al arrancar, lo que estaba sin clase se clasifica una vez.
  - `audit()` guarda la clase y corta el techo **de esa clase** por rango
    (`auditTechoStmt`). Antes era un `id NOT IN (…)` que recorría los 1000
    de la empresa en cada movimiento.
  - `podarHistorico()` borra cada clase pasado su plazo.
  - `GET /admin/audit` acepta `?clase=` y `?antes=<id>`, y devuelve `id`,
    `clase`, `hayMas` y `plazos`.
- `project/despacho.html`: botones de tipo, «Ver más viejos» y el pie.
- `modelo-costos.js`: la auditoría ocupa hasta los tres techos (unos 18 MB
  por cooperativa en el peor caso).

**Archivos.** `server/index.js`, `project/despacho.html`,
`project/service-worker.js` (v87), `server/privacidad.html`,
`modelo-costos.js`, `pruebas/auditoria.js` (nueva), `README.md`,
`PROTOCOLO.md`, `LIMITACIONES.md`.

**Mirar.**
- **La lista de qué es qué** (`CLASE_AUDIT`). La decisión discutible: el
  **SOS** quedó en operación (365 días, lo mismo que el mensaje del SOS), no
  en gestión. Y *cerrar todas sus sesiones* o *cambié mi clave* quedaron en
  gestión, aunque los haga el propio chofer.
- Fue una tabla con un tipo y no dos tablas (la otra opción del pendiente):
  así todo lo que ya lee la auditoría —la Actividad, el informe, las
  entradas tardías del informe por unidad— sigue andando sin cambios.
- El creador sigue escribiendo en su casillero (`__plataforma__`) con las
  mismas clases: sus inicios de sesión se van a los 90 días.

**Pruebas.** `auditoria` (nueva): la ráfaga de inicios de sesión contra la
gestión y contra la otra cooperativa, los techos y los plazos por clase
(rearrancando), la clasificación de lo viejo, el filtro y la paginación, el
informe y la pantalla en Chromium. **Manual:** no.

## 12. Ley 29733: el consentimiento y la carpeta `legal/` — `be68f11` (04/11)

**Qué.** El punto 10 es sobre todo trámite, así que acá hay más papeles
que código:
- **`legal/LEEME.md`**: quién es quién ante la ley (la cooperativa es
  responsable de los datos de su gente; el operador es *encargado*), los
  pasos en orden, las preguntas para el abogado, qué hacer ante una
  filtración (48 horas para avisar a la ANPD) y la lista de proveedores.
  Con el reglamento vigente (D.S. 016-2024-JUS), verificado el 04/11.
- **`legal/contrato-encargo.md`**: borrador del contrato con cada
  cooperativa. Las cláusulas técnicas (seguridad, plazos, proveedores,
  borrado al terminar) describen lo que el sistema hace de verdad.
- **`/consentimiento`**: el formulario para imprimir y firmar, dos carillas
  A4. Dice lo mismo que `/privacidad`, en particular **la ubicación con la
  pantalla apagada** y la salida a ruta automática, cada una en su propia
  casilla. Lleva la versión, el contacto y la dirección entera de la
  política.
- En Despacho → Gestión → Personas, arriba de la lista: **«Consentimiento de
  datos personales: N de M firmaron · faltan K»**. Al abrirlo:
  - Cada chofer y cobrador, con su estado: *firmó el dd/mm/aaaa*, *falta
    firmar*, o *firmó la versión X: falta firmar la nueva*.
  - **Anotar firma**, con la fecha del papel.
  - **Lo retiró**, con cómo lo pidió; el botón nombra a la persona.
  - El enlace para abrir el formulario e imprimirlo.
- `/privacidad`: fecha de vigencia al 4 de noviembre (cambió en los puntos 8
  y 9) y el enlace al formulario.

**Cómo.**
- `server/consentimiento.html` (nuevo, sin scripts) y la ruta
  `/consentimiento`, que reemplaza el contacto, la versión y la dirección
  del servidor.
- `CONSENTIMIENTO_VERSION` en `server/index.js`.
- Columnas `consentimientoFecha`, `consentimientoVersion` y
  `consentimientoPor` en `users`, y `POST /admin/users/:unitId/consentimiento`
  con sus reglas: fecha real y no futura, sólo choferes y cobradores, sólo
  de la propia cooperativa, el retiro con motivo.
- Dos acciones nuevas en la Actividad (clase gestión, se guardan 2 años).
- `PanelConsentimiento` en `project/despacho.html`.

**Archivos.** `legal/LEEME.md` y `legal/contrato-encargo.md` (nuevos),
`server/consentimiento.html` (nuevo), `server/index.js`,
`server/privacidad.html`, `project/despacho.html`,
`project/service-worker.js` (v88), `pruebas/consentimiento.js` (nueva),
`README.md` (`CONTACTO_PRIVACIDAD`), `PROTOCOLO.md`.

**Mirar.**
- **Los textos legales los tiene que revisar un abogado.** Lo marcado
  **[confirmar]** en `legal/LEEME.md` es interpretación. La duda grande: si
  la ubicación de un trabajador necesita consentimiento o entra en la
  excepción de la relación laboral, y que muchos choferes son socios o
  dueños de la combi, no empleados.
- Si se cambia `/privacidad` hay que cambiar `/consentimiento` y subir
  `CONSENTIMIENTO_VERSION`. Hoy eso depende de acordarse: está escrito en
  los comentarios de los dos archivos, pero ninguna prueba compara los
  plazos de uno con los del otro.
- Retirar el consentimiento **no apaga nada**: lo anota. Qué hace la
  cooperativa después es decisión de ella.
- Faltante de código que apareció: **bajar todo lo de una persona**
  (derechos de acceso y portabilidad). Quedó como PENDIENTES 0.14.

**Pruebas.** `consentimiento` (nueva): el formulario, las reglas del
registro, la Actividad, el panel en Chromium (contar, anotar, versión vieja,
retiro) y que el formulario se lea en un teléfono. **Manual:** no.

## 13. Actualizar la app sin reinstalar (EAS Update) — `3b98cea` (04/11)

**Qué.**
- La app del chofer trae `expo-updates`. El **JavaScript** (pantallas, chat,
  SOS, puerta…) se publica con **`publicar-arreglo.bat`** y los teléfonos lo
  bajan solos, ~1 MB comprimido.
- Lo **nativo** (un permiso, un módulo, la versión de Expo) sigue
  necesitando una APK nueva con `compilar-app.bat`.
- **Cuándo se aplica.** Aplicar es reiniciar el JavaScript, así que:
  - **nunca en ruta**, ni ausente, ni con el vigía de la puerta contando,
    ni con un SOS sin salir en pantalla;
  - en la puerta, sólo cuando la app **vuelve al frente**;
  - en la pantalla de entrada, siempre.
  - La app pregunta al arrancar (sin esperar la respuesta: con mala señal no
    se cuelga) y al volver al frente, cada media hora como mucho.
- **Canales.** `prueba` (una APK aparte para tu teléfono), `apk` (los
  choferes), `produccion` (Google Play). El `.bat` ofrece:
  1. **PRUEBA** — empezar siempre por acá;
  2. **TODOS**;
  3. **PLAY**;
  4. **VOLVER ATRÁS** — los teléfonos vuelven al JavaScript de su APK.
- **Despacho ve quién la tomó**: en Personas, «app 6 · act. 05/11 09:00»;
  en la tarjeta del mapa, «APP 0.3.0 · 05/11 09:00». En el perfil del
  chofer, «actualizada 05/11 09:00».
- **La guardia de lo nativo.** Una actualización sólo llega a las APK con
  la misma `version` de `app.json`. Si cambia algo nativo y la versión no
  sube, caería en teléfonos sin esa parte y la app se rompería. La suite
  `actualizacion` guarda una foto de lo nativo (`app/nativo.json`) y falla
  si cambió sin subir la versión.
- `compilar-app.bat` tiene la opción **[3]**: la APK de prueba de
  actualizaciones.

**Cómo.**
- App:
  - `app/actualizacion.js` (nuevo, puro): `sePuedeAplicar` y `tocaPreguntar`.
  - `app/version.js`: `actualizacionDe()` y la cabecera
    `0.3.0/6+AAAAMMDD-HHmm`.
  - `app/App.js`: un efecto pregunta, baja y aplica. Es el único
    `Updates.reloadAsync`, y está detrás de `sePuedeAplicar`.
  - `app/gps/servicio.js`: la etiqueta en cada envío.
  - `app.json`: `runtimeVersion: appVersion`, `updates.url`, `ON_LOAD`,
    `fallbackToCacheTimeout: 0`.
  - `eas.json`: los canales y el perfil `prueba`.
  - `package.json` y el lockfile: `expo-updates ~29.0.19`, la del SDK 54
    según el propio paquete de Expo.
- Servidor: `users.appActualizacion`; `versionDeApp` lee la etiqueta del
  cuerpo o de la cabecera (una con otro formato se ignora); va en
  `/admin/users` y en el estado del teléfono.
- Despacho: `fechaActualizacion()` y las dos líneas que la muestran.

**Verificado fuera de las pruebas.** En una copia aparte, con las
dependencias instaladas:
- `expo config` lee la configuración nueva;
- `expo export` arma el paquete de Android (803 módulos, 2,5 MB, 1 MB
  comprimido);
- la dirección del servidor queda adentro del JavaScript.

**Archivos.**
- Nuevos: `app/actualizacion.js`, `app/nativo.json`,
  `publicar-arreglo.bat`, `pruebas/actualizacion.js`.
- Cambiados: `app/App.js`, `app/version.js`, `app/gps/servicio.js`,
  `app/app.json`, `app/eas.json`, `app/package.json`,
  `app/package-lock.json`, `compilar-app.bat`, `server/index.js`,
  `project/despacho.html` y `project/service-worker.js` (v89).
- Pruebas: `pruebas/nativas.js` (`expo-updates` en la lista del SDK).
- Docs: `app/README.md`, `README.md`, `PROTOCOLO.md`.

**Mirar.**
- **Nada de esto se probó en un teléfono.** La primera prueba de verdad es
  el paso 2 de `TAREAS-FUERA-DEL-CODIGO.md`: compilar las dos APK, publicar
  un cambio chico a PRUEBA y verlo llegar.
- **La dirección del servidor de cada canal está escrita en
  `publicar-arreglo.bat`.** Cuando se conecte `app.microstempo.com`, se
  cambia ahí y se publica: los teléfonos pasan al dominio sin reinstalar.
  Pero mientras tanto, un arreglo publicado con la dirección equivocada
  manda a todos los teléfonos a otro servidor. Por eso: siempre a PRUEBA
  primero.
- `runtimeVersion: appVersion` (y no `fingerprint`, que lo calcula solo):
  es predecible y se entiende («si cambia algo nativo, subí la versión»), y
  la guardia de la suite cubre el olvido. `fingerprint` puede dar distinto
  en la PC de Windows que en la nube de Expo, y entonces las actualizaciones
  no llegan sin que nadie se entere.
- El cobrador nunca «sale a ruta»: para él la actualización también se
  aplica sólo al volver la app al frente.
- EAS Update es gratis hasta 1000 teléfonos activos por mes. Después,
  US$ 19 por mes cubre 3000.

**Pruebas.** `actualizacion` (nueva): cuándo se aplica, la etiqueta y la
cabecera, el cableado de la app y de los `.bat`, la guardia de lo nativo, y
el servidor y Despacho (Chromium). `nativas` cubre ahora `expo-updates`.
**Manual:** no (es del que opera, no del chofer).

## 14. Un reinicio no tira las vueltas — `ddb84d8` (04/11)

**Qué.**
- **Antes**, un reinicio del servidor (un deploy, un cuelgue) perdía todo lo
  que estaba a medias:
  - Cada combi que volvía a mandar parecía «recién llegada», y se le
    **descartaba la vuelta en curso**.
  - Los desvíos, paradas y huecos de señal abiertos se cerraban como
    «cortados».
  - La variante que Despacho había activado a mano volvía a la programada:
    otro cambio de trazado y otra vez las vueltas descartadas.
  - Un deploy en hora pico le tiraba la vuelta a cada combi.
- **Ahora** el servidor saca una **foto de esa memoria** y la guarda en la
  base:
  - al recibir **SIGTERM**, que es lo que manda Railway antes de apagar un
    deploy viejo;
  - y **cada 15 s**, para el cuelgue sin aviso.
- Al arrancar, si la foto tiene **menos de 10 minutos**, la retoma tal
  cual:
  - la flota en vivo, las vueltas y los tramos en curso, los desvíos,
    paradas y huecos abiertos, el tráfico avisado;
  - la presencia de cada combi y el «ausente en marcha»;
  - la última salida, la puerta y la variante a mano (hasta medianoche,
    como siempre);
  - y la ventana del detector de paradas.
- Lo que estaba viejo lo limpian las reglas de siempre (el olvido de 3
  minutos, la poda), como si el servidor no se hubiera caído.
- Dos cuidados:
  - **El tiempo caído no cuenta como silencio del teléfono**: al retomar,
    el «último que lo oí» de cada combi se corre por lo que el servidor
    estuvo apagado. Si no, un deploy de 2 minutos más el silencio normal
    hacía olvidar combis que seguían trabajando.
  - **El reinicio no aparece como un corte de señal**: las combis
    retomadas tienen un minuto para volver a mandar antes de marcarlas «sin
    señal».
- El mapa de Despacho muestra las combis **apenas arranca**, antes de que
  manden su primera posición.

**Cómo.**
- `server/memoria.js` (nuevo): la tabla `memoria_caliente` (una fila),
  `guardar`, `leerPrevia` y `abiertosDe`.
- `server/index.js`:
  - `MEMORIA_PREVIA` se lee **apenas se abre la base**, antes de los tres
    cierres «corte» del arranque (desvíos, paradas, huecos), que ahora
    excluyen los ids que se van a retomar (`json_each`).
  - Al final, antes de `server.listen` (y antes de que el revisor de
    vigencias pueda cambiar el trazado), `retomarMemoria()`.
  - La foto periódica y el manejo de SIGTERM/SIGINT (guarda, cierra la base
    y sale con 0).
  - `retomadas` (aparte de la unidad, que viaja entera a las pantallas)
    suspende el «sin señal» de las recién retomadas.
  - El comentario de `vigenciaEnPausa` explica por qué ahora sobrevive.
- `server/parada.js`: `exportar`/`importar` de la ventana del detector.
- **La frecuencia se ajusta al peso.** Medido: 20 combis son ~30 kB; 5000
  son 8 MB y 60 ms. Cada 15 s eso serían ~46 GB escritos por día para un
  caso raro, así que hasta 1 MB es cada 15 s y después un intervalo más por
  MB, con techo de 2 minutos.
- No se retoma si el arranque es para volver a un respaldo
  (`RESTAURAR_DESDE`), ni con `MEMORIA=0`.

**Archivos.** `server/memoria.js` (nuevo), `server/index.js`,
`server/parada.js`, `pruebas/reinicio.js` (nueva), `README.md`
(`RETOMAR_MS`, `MEMORIA_CADA_MS`), `PROTOCOLO.md`, `LIMITACIONES.md`.

**Mirar.**
- **Qué NO se guarda**, a propósito: la ventana del detector de GPS
  simulado, la estimación del reloj de cada teléfono, el mando del GPS (el
  primero que manda lo toma), las sesiones de WebSocket y los cupos. Todo
  eso se vuelve a medir en segundos.
- **Los turnos ya se retomaban solos** (si la persona vuelve antes de 15
  minutos): no se tocó.
- Un **cuelgue sin aviso** pierde los últimos segundos (hasta 2 minutos con
  miles de combis). Un servidor **caído más de 10 minutos** arranca de cero,
  como antes: retomar una foto de hace media hora sería inventar.
- Que Railway dé tiempo entre SIGTERM y SIGKILL: guardar tarda
  milisegundos, así que alcanza aun con el mínimo. Pero conviene mirar en
  el log del primer deploy que aparezca «Memoria caliente guardada
  (SIGTERM)» y, en el arranque nuevo, «Memoria caliente retomada».

**Pruebas.** `reinicio` (nueva), con tres corridas:
- **Con memoria**: una combi a media vuelta y otra fuera del recorrido,
  SIGTERM y arranque. La vuelta se cierra entera y con la hora de antes; el
  desvío sigue abierto y se cierra por «regreso»; no hay entrada tardía ni
  corte de señal falsos; el mapa las muestra antes de que manden nada.
- **Cuelgue sin aviso** (SIGKILL): sirve la foto periódica.
- **Sin memoria** (foto vieja), lo de antes: la vuelta perdida y el desvío
  «cortado».

`variantes` cambió (en un commit aparte, después de la regresión):
- Usaba reinicios como truco para que el revisor de vigencias volviera a
  decidir, y contaba con que el reinicio borrara la pausa de la variante
  activada a mano. Ahora la pausa sobrevive, que es el punto, así que la
  suite arranca con `MEMORIA=0`.
- Ganó una comprobación nueva: activada a mano, un reinicio **con** memoria
  no la revierte.

**Manual:** no.

## 15. Bajar todo lo de una persona — `fd94fa0` (04/11)

**Qué.**
- Despacho → Gestión → Personas → **Editar** → **«Bajar todos sus datos
  (ZIP)»**. Es para cuando un chofer o cobrador pide una copia de lo que el
  sistema tiene de él: los derechos de acceso y portabilidad de la Ley
  29733. Antes había que armarlo a mano con los informes, y quedaban cosas
  afuera.
- El ZIP trae un **LEEME.txt**: de quién es, de qué cooperativa, quién lo
  generó, en qué hora están las horas, qué hay en cada archivo (con
  cuántos) y qué NO está y por qué.
- Lo que está **a nombre de la persona**:
  - su cuenta (sin la contraseña) y las combis que puede manejar;
  - sus turnos y las correcciones de horas;
  - sus mensajes y los privados que le mandaron, **con sus fotos y notas de
    voz** como archivos (la que ya expiró se dice, no se inventa);
  - sus grabaciones de recorrido, con los puntos;
  - la Actividad donde ella hizo algo o se lo hicieron.
- Lo que está **a nombre de la combi** (vueltas, tramos, desvíos, paradas,
  cortes de señal, presencia, anomalías) entra **sólo mientras ella la
  manejaba**, cruzado con sus turnos de chofer: la vuelta de la misma combi
  con otro chofer no es suya.
- Queda en la Actividad («bajó todos los datos de»).
- `/privacidad` dice que se puede pedir la copia. `legal/LEEME.md` ya no
  dice que falta.

**Cómo.**
- `server/zip.js` (nuevo): un ZIP escrito a mano sobre `zlib` (deflate y
  `crc32` de Node 22), con los nombres en UTF-8 por las tildes; las fotos y
  audios van sin recomprimir. Verificado con Python y con `unzip`.
- `server/index.js`: `datosDePersona()` y
  `GET /admin/users/:unitId/datos.zip`, con el mismo alcance que el resto
  de Personas (`cuentaEnAlcance`). «Mientras manejaba» es un `EXISTS`
  contra sus turnos de chofer en esa combi, para que dos turnos que se tocan
  no dupliquen filas.
- `project/despacho.html`: el botón en el panel de Editar y el rótulo de la
  Actividad.

**Archivos.** `server/zip.js` (nuevo), `server/index.js`,
`server/privacidad.html`, `project/despacho.html`,
`project/service-worker.js` (v90), `pruebas/datos-persona.js` (nueva),
`legal/LEEME.md`, `PROTOCOLO.md`.

**Mirar.**
- **Lo que no entra, a propósito:**
  - la contraseña (ni su huella);
  - lo que escribieron otros en el chat del grupo;
  - los privados **de la combi** (no de la persona): son del canal de la
    combi, los ve quien la maneje.
- Un turno **anulado** dura cero, así que lo de la combi en ese rato no se
  le atribuye. Un turno corregido usa las horas corregidas.
- No hay tope de tamaño. Lo más pesado son las fotos, que se conservan 30
  días (bloque 10).

**Pruebas.** `datos-persona` (nueva), con datos que **deben** entrar y otros
que **no**:
- el ZIP lo abre Python;
- de dos vueltas de la misma combi, sólo la suya;
- sus mensajes sí, los de otro no;
- la foto idéntica byte por byte;
- sin contraseña;
- otra cooperativa no puede;
- queda en la Actividad;
- la descarga en Chromium.

**Manual:** no.

## 16. Revisión integral de los bloques 1 a 15 — `31b3eea`, `5b6d644` (04/11)

**Cómo se hizo.**
- Cuatro revisores independientes, cada uno con un grupo de bloques
  (1–3, 4–7, 8–11, 12–15). Recibieron el código y lo que dice este
  archivo, no las conclusiones de quien lo escribió.
- Varios hallazgos vinieron confirmados con una prueba propia.
- Cada uno se volvió a verificar contra el código antes de tocarlo.
- Se arregló lo real. Lo que no, dice abajo por qué.

**Lo que se arregló**, de más grave a menos:

| # | Bloque | Qué pasaba | Arreglo |
|---|---|---|---|
| 1 | 9 | **Un .xlsx de 628 bytes tiraba el servidor de todas las cooperativas** por memoria (`r="ZZZZZ1"` = columna 12 millones, se asignaba antes del tope). Y uno de 2 kB con `<row>` sin cerrar lo congelaba 14 s | Tope de columna antes de asignar (y en .ods). Y el lector corre **en un hilo aparte** con 256 MB y 5 s: si se pasa, muere ese hilo y el servidor sigue (medido: 1 de 50 tics perdidos) |
| 2 | 1 | **Después de cada reinicio, un comodín podía manejar al cobrador de una combi ajena** (cambiarle la clave y entrar como él): la «migración» de habilitaciones corría en cada arranque y volvía permanente la combi elegida en la puerta | Corre **una sola vez** (tabla `migraciones`, `unaVez()`) |
| 3 | 15 | **El ZIP de una persona traía datos de OTRA si el usuario se reusaba**, incluso de otra cooperativa | Todo acotado a desde que se creó la cuenta y a las rutas (o combis) de su cooperativa. Prueba nueva con el caso |
| 4 | 5 | **La copia afuera congelaba el servidor**: leía, comprimía y cifraba la base entera en el hilo principal (4,7 s con 100 MB y 500 MB de memoria, cada 6 h; peor desde que las fotos duran 30 días) | Cifrado y subida **por partes y asíncronos**, mismo formato (medido: peor atraso del reloj 1 ms) |
| 5 | 1 y 10 | **La baja borraba lo guardado como evidencia** en el privado personal | Se desvincula de la persona (no lo hereda un usuario nuevo) y se conserva |
| 6 | 14 | **Un cuelgue retomaba lo que ya se había cerrado** después de la última foto: vueltas duplicadas, desvíos recerrados | Al retomar se descarta lo que la base ya cerró, los cierres sólo pisan filas abiertas, y la foto se usa una vez. Prueba nueva con el caso |
| 7 | 10 | **El motivo de la evidencia les llegaba a todos los choferes de la ruta** («posible despido de…») | Los campos de evidencia sólo van a los paneles |
| 8 | 10 | Cada conexión leía de la base **todas** las fotos del historial para descartar casi todas (~2 s de servidor congelado) | Primero el tamaño, después sólo el contenido de lo que entra |
| 9 | 4 | **Cualquier error de base** (hasta un `CONSTRAINT`) ponía `/salud` en 503 diez minutos: Railway podía rechazar un deploy | Sólo los graves: lleno, sólo lectura, E/S, dañada, no abre |
| 10 | 4 | `GET /salud` es público y **escribía en la base en cada pedido** | No escribe; contesta lo último si es de hace menos de 10 s |
| 11 | 8 | Se podía **mover un turno de hace 40 días** (ya liquidado) al período actual | Se rechaza corregir un turno de más de 31 días |
| 12 | 8 | Un Despacho de ruta **le agregaba horas a gente de otra ruta**, y el error de superposición le mostraba turnos de esa otra ruta | La persona tiene que ser de su ruta; el error no da datos de lo que no ve |
| 13 | 9 | «Revisar» y «Crear» con 500 filas **congelaban el servidor ~22 s** (500 huellas de clave en el hilo principal) | Revisar no calcula huellas; Crear las calcula en paralelo y fuera del hilo principal |
| 14 | 13 | **Se podía publicar un arreglo sobre una APK incompatible**: el .bat no corría la guardia | `publicar-arreglo.bat` corre `--guardia` y no publica si falla; la guardia mira también `newArchEnabled`, `scheme`, todo `android` e `ios` |
| 15 | 13 | **«Volver atrás» no se aplicaba como decía** (llega como `isRollBackToEmbedded`, no `isNew`); sólo servía para un canal y decía «Listo» aunque fallara | Cuenta como pendiente; el .bat pregunta el canal y revisa el error |
| 16 | 13 | El primer chequeo al abrir la app podía **recargarla bajo el dedo** en la puerta | Al arrancar sólo baja; aplica en la próxima vuelta al frente |
| 17 | 1 | En la nativa, la salida automática del vigía **sin red se volvía un relevo de verdad** al reconectar (se mandaba sin su motivo) | El motivo pendiente se guarda y va al reconectar, como en la web |
| 18 | 2 | Despacho **no sacaba los SOS que atendió otro panel** mientras estaba cortado: seguía sonando | `sos_abiertos` es la lista entera: lo que no está, se va |
| 19 | 2 | **ATENDIDO se daba por hecho sin confirmación**; con la conexión medio muerta no salía y nadie se enteraba | Se saca recién con el eco del servidor («ENVIANDO…»), aviso a los 8 s, y **latido** de ping/pong en el panel |
| 20 | 3 | «Despacho vio tu SOS» le salía al **chofer del turno siguiente** por un SOS de la misma combi que no pidió; y recorría toda la tabla en cada conexión | Sólo el suyo o el de su combi si iba arriba; índice |
| 21 | 5 | Una subida fallida **no se reintentaba hasta 6 h después**; el listado del bucket ignoraba la paginación; restaurar sin espacio dejaba el pedazo; se podía restaurar un `.db` plano del bucket | Reintentos a 5/15/60 min; paginación; limpieza; del bucket sólo `.enc`. Y una sola subida por respaldo a la vez: al arrancar podían subir el mismo juntas y se pisaban (lo encontró la prueba) |
| 22 | 7 | En la web, **el teléfono de la central actualizado se pisaba con el viejo** al cambiar de combi | Se conserva el guardado después del login |
| 23 | 1 | En la web, un segundo SALIR A RUTA podía dejar la combi sin GPS (carrera) | «Entregada» recién cuando el servidor contesta |
| 24 | 15 | Las notas de voz de la web (`audio/webm;codecs=opus`) **no entraban en el ZIP** | La expresión salta los parámetros del tipo; más extensiones |
| 25 | 12 | El consentimiento aceptaba **la fecha de mañana** y cualquier versión | Contra el día de hoy; versión ≤ la vigente; responde lo guardado |
| 26 | 15 | El ZIP sin tope (sin ZIP64) | 20 000 archivos o 500 MB, con error claro |
| 27 | 9 | El CSV de claves **no se protegía contra fórmulas** de Excel | Apóstrofo adelante, igual que `server/csv.js` |

**Lo que NO se arregló, y por qué.**
- **Copia afuera, autenticar el nombre (AAD):** alguien con la llave del
  bucket podría renombrar una copia vieja como nueva. Se arregló la mitad
  grave (no se restaura un `.db` plano del bucket). La otra mitad cambia el
  formato de las copias y obliga a no renombrarlas nunca; con la llave del
  bucket fuera de nuestras manos, ese riesgo ya es otro problema.
- **Menores del bloque 1–3:**
  - A los choferes les llega el usuario de login de la cuenta de Despacho
    que atendió (`porId`).
  - La notificación del navegador no se cierra cuando otro panel atiende.
  - El cartel verde de «Despacho vio tu SOS» tapa un momento la tarjeta
    AUSENTE (se cierra con un toque).

  Ninguno rompe nada.
- **Bloque 6:** al cambiar de ruta, la ruta anterior se entera en su
  próximo `state`, no en el acto.
- **Los `*.antes-de-restaurar-*` no se podan:** son la vuelta atrás de una
  restauración, y borrarlos solos sería peor. Está dicho en el log.
- **Las dos consultas `NOT IN`** que quedan (PENDIENTES 4.10): sin un número
  que lo pida.

**Archivos.**
- Servidor: `server/index.js`, `server/planilla.js`,
  `server/copia-afuera.js`, `server/restaurar.js`, `server/salud.js`,
  `server/memoria.js`, `server/base.js`.
- Pantallas: `project/despacho.html`, `project/Prototipo.html`,
  `project/realtime.js`, `project/service-worker.js` (v91).
- App: `app/App.js`, `app/protocolo/cliente.js`, `app/nativo.json`.
- Herramientas: `publicar-arreglo.bat`.
- Pruebas: `pruebas/reinicio.js`, `pruebas/datos-persona.js`,
  `pruebas/actualizacion.js`.

**Mirar.**
- `subirCopia` cambió de forma: ahora recibe la ruta, no el contenido, y
  hay una sola subida por respaldo a la vez.
- La importación de planillas es `async`.
- El historial ya no trae `data` en la consulta grande.

**Pruebas.** Nuevas comprobaciones:
- en `reinicio`, lo cerrado después de la foto;
- en `datos-persona`, el usuario reusado en otra cooperativa;
- en `actualizacion`, la guardia en el .bat, la vuelta atrás y el primer
  chequeo;
- en `combis`, que la migración corre una sola vez. Esa suite simulaba «una
  base de antes» metiendo una persona después del primer arranque; ahora
  borra la marca de la migración, que es lo que tiene una base vieja de
  verdad.

La planilla maliciosa y el cifrado por partes se midieron aparte (los
números están en la tabla). **Manual:** no.

---

## 17. Auditoría del 11/11 — arreglos

La auditoría de bugs, caídas, amenazas y riesgos del 11/11 (cinco revisiones
en paralelo: seguridad del servidor, robustez, lógica de negocio y riesgo
legal, paneles web, app del chofer). Cada hallazgo se verificó en el código
o se reprodujo antes de arreglarlo. Va un apartado por arreglo, en el orden
de prioridad de la auditoría.

### 17.1 El SOS del chofer en la puerta

**Qué.**
- En la puerta («¿SALÍS A RUTA?») el chofer **no tenía SOS**: sólo el
  cobrador. Es justo donde pasa los momentos de más riesgo: las 5 de la
  mañana en el terminal, la vuelta a la cochera, el «fuera» que le puso el
  vigía o el cambio de combi de Despacho. Ahora el deslizador está para los
  dos, abajo de todo, en el mismo lugar que en ruta y en ausente.
- En la **web** (`Prototipo.html`) la puerta tampoco lo tenía, y además el
  socket recién se abre al salir a ruta: el SOS no tenía por dónde salir.
  `RealtimeClient.sendSos({ token })` ahora sale por `POST /sos` con el
  token de la sesión cuando el socket todavía no se abrió.
- **Sin sesión no quedaba nada.** Un 401 (o la clave reseteada, o una base
  restaurada) borra la sesión guardada, y con ella el teléfono de la
  central. Ahora la central se recuerda **aparte** (`LLAVE_CENTRAL` en
  SecureStore; `r14_central` en la web), no se borra con la sesión, y la
  pantalla de ingreso ofrece **«¿EMERGENCIA? LLAMAR A LA CENTRAL»**. Es una
  llamada (`tel:`), no un SOS: no dispara alarma y no necesita deslizar.

**Archivos.** `app/App.js`, `app/gps/servicio.js`, `project/Prototipo.html`,
`project/realtime.js`, `project/service-worker.js` (v92),
`pruebas/sos-puerta.js` (nueva), `pruebas/regresion.js`.

**Mirar.**
- En la puerta el SOS del chofer sale **sin coordenadas** (el GPS no se
  prende antes de salir a ruta, como promete la política). El servidor le
  pone las de su combi si son de hace menos de un minuto.
- Dos deslizadores en la misma pantalla de la nativa: el verde de SALIR A
  RUTA arriba, el rojo del SOS abajo. Conviene mirarlo en un teléfono chico.
- En la web, el SOS de la puerta reusa el cartel de «enviada» y el panel de
  «no salió» del HUD (`SosAvisos`, `usarSos`): son el mismo código.

**Pruebas.** `sos-puerta` (nueva): el chofer en la puerta tiene el SOS, el
SOS llega al servidor y dice ALERTA ENVIADA sin salir a ruta, la central
queda recordada y el ingreso la ofrece tras perder la sesión; y lee la
nativa. Siguen verdes `sos`, `sos-sin-red`, `puerta-web`, `vigia-puerta`,
`chofer-shot`, `telefono`, `cliente`, `nativas`, `revision-apk`.

---

### 17.2 Los dobles clics de Despacho, y el SOS dentro de Gestión

**Qué.**
- **ATENDIDO.** Con dos SOS esperando, el cartel muestra el más viejo; al
  confirmarse, el segundo aparece en el mismo lugar con su ATENDIDO. Un
  doble clic (o dos toques) cerraba los dos: el segundo quedaba atendido en
  la base, la alarma se callaba en todos los paneles y al chofer le llegaba
  «Despacho vio tu SOS» sin que nadie lo hubiera leído. Ahora ATENDIDO se
  **arma 1,2 s después** de que el cartel muestra cada SOS (se ve atenuado
  mientras tanto).
- **SOS tapado por Gestión.** Gestión es una capa fija que tapa todo, y el
  cartel quedaba debajo: el gerente en Números o el despachador dando altas
  no lo veían. Ahora el mismo cartel va también arriba de Gestión, y «Ver
  en mapa» cierra Gestión.
- **Baja.** El «¿Confirmar?» aparecía en el mismo lugar que «Baja» y dos
  clics daban de baja a la persona, sin vuelta atrás. Ahora es el diálogo
  `Confirmacion`, que la **nombra** y dice qué se pierde.
- **`Confirmacion` en general:** el botón de aceptar se arma a los 700 ms, y
  Escape o el clic afuera cancelan. Vale también para cambiar de variante y
  guardar sobre el trazado que se mide.

**Archivos.** `project/despacho.html`, `project/service-worker.js` (v93),
`pruebas/doble-clic.js` (nueva), `pruebas/regresion.js`.

**Mirar.**
- 1,2 s de espera antes de poder atender el primer SOS. Es poco al lado de
  leer quién pide ayuda, pero es una espera en una emergencia.
- El cartel dentro de Gestión es el mismo elemento: «Activar sonido» y el
  error de ATENDIDO también se ven ahí.

**Pruebas.** `doble-clic` (nueva). Siguen verdes `sos-despacho`, `trazador`,
`combis-web`, `mover-combi`, `privado-web`, `paneles`, `evidencia`,
`alta-masiva`, `consentimiento`, `datos-persona`, `auditoria`,
`correccion-horas`, `gerencia`, `numeros-ui`, `panel-periodo`, `trabas`,
`telefono`, `contraste`, `tema-web`, `vendor`.

---

### 17.3 Despacho no queda en blanco

**Qué.**
- **Muro de errores.** Con React 18, un error al dibujar desmonta el árbol
  entero: se iban el mapa, el chat y el cartel del SOS, y quedaba una página
  en blanco (ya pasó el 22/9 con la pestaña Empresa). Ahora hay dos muros:
  - uno alrededor de **Gestión**: si se rompe una pestaña, Gestión muestra
    qué se rompió y «Volver al mapa», y el mapa y los SOS siguen andando;
  - otro alrededor de **todo**, que muestra el error y **recarga solo a los
    20 s** (una pantalla que nadie mira no puede quedar rota toda la noche;
    al volver, el servidor reenvía los SOS sin atender). Con tope: tres
    recargas en cinco minutos y deja de intentarlo.
- **Sin librerías.** Si React o Babel no llegan de unpkg, a los 8 s la página
  lo dice («no ves el mapa ni los SOS») con un botón de recargar, en vez de
  quedar en blanco sin un solo error. El creador ya lo tenía.

**Archivos.** `project/despacho.html`, `project/service-worker.js` (v94),
`pruebas/muro.js` (nueva), `pruebas/regresion.js`.

**Mirar.**
- La recarga sola pierde lo que se estaba escribiendo. Es el caso de una
  página ya rota, así que no hay mucho que perder.

**Pruebas.** `muro` (nueva): rompe Gestión con datos imposibles, rompe el
panel entero con una línea agregada al HTML que sirve la prueba, y corta
las librerías del CDN.

---

### 17.4 Una cuenta de chofer no tumba el servidor de todos

**Qué.**
- **`POST /gps` con cupo por persona**: 60 pedidos y 1200 posiciones por
  minuto (`CUPO_GPS_PEDIDOS`, `CUPO_GPS_POSICIONES`). Sin cupo, un token
  hizo 337 pedidos en 6 s y le aceptaron 31.200 posiciones con el hilo único
  ocupado. Pasado el tope: **429** con `Retry-After`, y la app guarda el
  lote para el próximo intento (antes un 4xx se descartaba).
- **`identify` con cupo propio**: 3 por minuto por socket (antes caía en
  `otro`, 60). Cada uno devolvía estado e historial con hasta 3 MB: 55
  identify devolvieron 127 MB en 8 s.
- **Un socket que no lee** (más de 8 MB encolados, `WS_BUFFER_MAX`) no
  recibe otra tanda: se corta.
- **Conexiones por cuenta**: 6 para chofer y cobrador, 30 para los paneles
  (`WS_POR_CUENTA`, `WS_POR_CUENTA_PANEL`; la cuenta DESPACHO se comparte).
  Pasado el tope se cierra **la más vieja**, que suele ser la medio muerta.
- **Sin identificar**, un mensaje de más de 8 KB ni se parsea.

**Archivos.** `server/index.js`, `app/gps/servicio.js`, `pruebas/cupos.js`
(nueva).

**Mirar.** Los topes salieron de lo que manda la app hoy (un pedido cada
3 s, 150 en cola tras una zona muerta). Si la cadencia cambia, revisarlos.

---

### 17.5 La base, el volumen y el disco lleno

**Qué.**
- **En producción, sin volumen no se arranca.** `DB_FILE` es obligatoria y
  su carpeta tiene que existir; `openDatabase` ya no la crea fuera de la
  demo. Antes, con el volumen sin montar, arrancaba con una base vacía en el
  disco del contenedor y `/salud` daba 200.
- **`/salud` mira en qué disco está la base**: en el mismo que la
  aplicación es un **problema** (503, el deploy no se acepta). En la demo es
  aviso; `BASE_EN_DISCO_DE_APP=1` lo permite para un servidor propio de un
  solo disco.
- **Disco lleno**:
  - el chofer que empieza turno **entra al mapa** (antes, 500 en cada
    `POST /gps`): si no se puede abrir el turno se pierden esas horas, no la
    combi;
  - el **SOS que no se pudo guardar** sale con un id negativo de memoria: se
    puede marcar ATENDIDO, vuelve al panel que reconecta y avisa al que lo
    pidió (antes salía con `sosId: null` y sonaba para siempre);
  - el **barrido** atrapa el error por unidad: una que falla no saltea a las
    demás, ni la poda, ni la difusión del estado.
- **El respaldo mira el disco antes de escribir**: el temporal ocupa lo
  mismo que la base. Si no entra con 200 MB de margen
  (`RESPALDO_RESERVA_MB`), borra respaldos viejos (siempre deja el último);
  si aun así no entra, no lo intenta y lo dice.

**Archivos.** `server/index.js`, `server/base.js`, `server/salud.js`,
`server/respaldo.js`, `pruebas/disco.js` (nueva).

**Mirar.**
- **Antes del próximo deploy**: confirmar en Railway que `DB_FILE` está
  puesta y apunta al volumen. Sin eso, el servidor nuevo **no arranca** (es
  lo que se quiere, pero hay que saberlo).
- Los SOS en memoria no se guardan después, cuando vuelve el disco: quedan
  en la Actividad si la Actividad pudo escribir, y en el log.

**Pruebas.** `disco` (nueva): arranque en producción sin volumen, `/salud`
con la base en el disco de la app, el respaldo sin lugar, y el disco lleno
de verdad sobre un tmpfs de 4 MB (se saltea si no se puede montar).

---

### 17.6 La tormenta de reconexión tras un deploy

**Qué.**
- **Clientes**: los tres (app nativa, web del chofer, Despacho) reconectan
  con espera creciente (3, 6, 12, 24, 30 s) y **un azar de ±50 %**. La web y
  Despacho reintentaban cada 3 s fijos; la nativa crecía pero sin azar. Tras
  un deploy todos volvían en el mismo segundo.
- **Servidor**: el historial de cada `identify` (lo pesado: hasta 3 MB) se
  arma **en cola**, de a uno y cediendo el hilo cada ~25 ms. Con 300
  identify a la vez y 2,4 MB de fotos, `/ping` tardó a lo sumo 90 ms (antes,
  4,2 s con el mismo banco; 11 s con 600 en la auditoría).

**Archivos.** `server/index.js`, `app/protocolo/cliente.js`,
`project/realtime.js`, `project/despacho.html`, `project/service-worker.js`
(v95), `pruebas/tormenta.js` (nueva).

**Mirar.** Queda el costo en datos: cada reconexión de un chofer vuelve a
bajar el historial con sus fotos y audios. Lo de fondo es un historial
incremental (sólo lo nuevo desde el último que tiene); anotado en
PENDIENTES.

---

### 17.7 El SOS no suena dos veces, y la app nativa con latido

**Qué.**
- **SOS repetido.** Mientras la persona tenga un SOS **sin atender** de los
  últimos 10 minutos (`SOS_REPETIDO_MS`), volver a mandarlo —por la otra
  puerta, o porque la app dijo «NO SALIÓ» con un HTTP cortado que sí
  llegó— devuelve **ese**: no suena de nuevo ni suma una fila; el que lo
  mandó recibe su eco (`repetido: true`). Atendido el anterior, uno nuevo es
  otra emergencia.
- **Más rápido el plan B en la nativa**: espera el eco 4 s (antes 8) y el
  HTTP 6 s (antes 10), como la web. El panel de llamar o mandar SMS aparece
  a los ~10 s y no a los 18.
- **Latido en la nativa**: un ping cada 15 s y, si en 40 s no llegó nada,
  el socket se da por muerto y se reconecta. Antes, un socket medio muerto
  la dejaba en «EN VIVO» con la brecha congelada y el chat saliendo a la
  nada.

**Archivos.** `server/index.js`, `app/protocolo/cliente.js`,
`project/realtime.js`, `project/service-worker.js` (v96),
`pruebas/sos-repetido.js` (nueva).

**Mirar.** El repetido es **por persona**: el chofer y el cobrador de la
misma combi siguen siendo dos SOS. Es a propósito: pueden estar en dos
lugares distintos.

**Pruebas.** `sos-repetido` (nueva). `sos` atiende lo anterior antes de
cada disparo nuevo (cada caso es una emergencia nueva).

---

### 17.8 Números que perjudicaban a choferes y cooperativas

**Qué.**
- **Vueltas fantasma.** Una combi estacionada en el terminal de una ruta de
  ida y vuelta por la misma calle sumaba 7 a 9 vueltas en 20 min: el ruido
  del GPS hacía rebotar el progreso entre ~0 y ~1. Además apretaban el
  objetivo automático de todos. Ahora una vuelta tiene que haber **avanzado**
  por el circuito (la suma neta de los pasos chicos, al menos el 40 % de lo
  que le quedaba, con piso de 20 %); si no, se descarta y se dice en el log.
  Un salto hacia adelante tras más de un minuto sin lecturas sí suma (es la
  combi que reaparece, no un rebote).
- **Brecha y objetivo en la misma escala.** La brecha se pasaba a minutos
  con `durationMin` (50 de fábrica, nadie lo edita) y el objetivo salía de
  la vuelta **medida**: con vueltas de 72 min y 12 combis, doce bien
  repartidas daban 0 % de cumplimiento. Ahora la brecha usa la misma vuelta
  medida que el objetivo (las mismas vueltas, del día de la semana si hay) y
  `durationMin` sólo sin historial.
- **Usuario reutilizado.** Un usuario con turnos de alguien que se dio de
  baja ya no se le da a otra persona: el nuevo heredaba sus horas en el CSV,
  en Turnos y en su perfil. El alta lo dice y sugiere otro; el alta masiva
  lo saltea al inventar `nombre.apellido`.
- **Zona sin señal.** Tras un corte de más de 15 min, el turno nuevo
  arrancaba «ahora» aunque las posiciones de la cola probaran que trabajó.
  Ahora arranca (o se retoma) con la posición más vieja del lote, con tope
  de 30 min.
- **«GPS sospechoso» con teléfonos que no reportan velocidad.** La app manda
  0 cuando Android no la da, y eso caía en «velocidad incoherente». Ahora
  esa firma sólo se juzga con las muestras que traen velocidad; las otras
  dos siguen.
- **Zona horaria.** En producción, sin `TZ`, el servidor usa
  `America/Lima`. En la demo no se toca (las pruebas calculan con la hora de
  la máquina).

**Archivos.** `server/index.js`, `server/farsa.js`, `pruebas/farsa.js`,
`pruebas/vueltas-horas.js` (nueva).

**Mirar.**
- La brecha **cambia de número** en las rutas con vueltas medidas: era la
  fracción × 50 y ahora es la fracción × la vuelta real. Es el arreglo,
  pero Despacho lo va a notar.
- Quien se dio de baja por error y vuelve no puede recuperar su mismo
  usuario: sus horas viejas quedan a ese nombre y el nuevo usa otro.
- Quedan sin tocar, como decisión de producto: que la vuelta se juzgue
  contra la vara del cierre (no contra la que rigió durante la vuelta) y
  que el chofer pueda elegir qué parte de su brecha se mide con modo avión
  o medio minuto de «ausente». Anotados en PENDIENTES.

---

### 17.9 La app: volver solo a casa, y el GPS que se calla

**Qué.**
- **«Ausente» y a casa.** El vigía de la ausencia devolvía a «ruta» al que
  terminó el día marcando AUSENTE y se fue manejando, y en ruta no hay
  tope: la ubicación de la casa toda la noche, con el turno abierto. Ahora
  el `POST /gps` dice si la combi ya pisó el trazado (`enRuta`) y, si volvió
  a ruta sola y en 20 min nunca lo pisó, la app sale de ruta y apaga el GPS.
- **El GPS que se apaga sin avisar** (reinicio, forzar detención, una
  actualización, la ubicación apagada): un aviso **a futuro** que cada
  **lectura** del GPS corre 10 min (no cada envío: en una zona sin señal el
  GPS lee igual y no sería una falla). Si el servicio murió nadie lo corre,
  y suena «Tu GPS dejó de funcionar… abrí la app». Lo dispara el sistema, no
  la app. Se apaga al salir de ruta, al cerrar sesión y en el relevo.

**Archivos.** `app/gps/servicio.js`, `app/notificacion.js`,
`server/index.js`, `pruebas/app-auditoria.js` (nueva).

**Mirar.**
- Es todo JavaScript: llega a las APK 0.3.0 con `publicar-arreglo.bat`.
- Que el aviso programado sobreviva a un **reinicio** depende de
  `expo-notifications`; hay que verlo en un teléfono real.
- El aviso usa `SchedulableTriggerInputTypes.TIME_INTERVAL` (SDK 52 en
  adelante), con el formato viejo de respaldo.

---

### 17.10 Las cuentas

**Qué.**
- **El token no se guarda**: en `sessions` va su huella SHA-256. Un
  respaldo, una copia del volumen o un `.db` bajado del panel ya no traen
  llaves vivas (con un token sacado de un respaldo, `GET /admin/users`
  contestaba 200). Las sesiones de antes se pasan a huella al arrancar y
  los teléfonos siguen entrando sin hacer nada.
- **Despacho no toca otra cuenta de Despacho** (clave, baja, nombre), ni la
  suya por esa puerta (para eso está su perfil, que pide la actual). La
  gerencia sí. En Personas, el botón «Clave» de una cuenta de Despacho sólo
  lo ve la gerencia.
- **El chofer y el privado de su cobrador.** El chofer puede seguir
  cambiándole la clave, pero desde ese momento la cuenta del cobrador ya no
  ve el privado personal anterior con Despacho (`users.privadoDesde`).
  Antes el chofer entraba como él y lo leía.
- **«Cambiar mi contraseña» con freno**: 5 intentos con la actual mal en
  15 min y después 429 (y cuenta para el bloqueo por origen). Antes, sin
  límite: 60 claves en 2,5 s.
- **El bloqueo del login es por cuenta y origen**: cinco claves malas
  bloquean esa cuenta desde ese origen, no para todos. Antes cualquiera
  dejaba a Despacho sin poder entrar desde ningún lado, renovable sin fin.
  Contra el ataque repartido queda un tope por cuenta de 60 en 30 min.
- **Claves generadas**: dos palabras de 64 y cuatro números
  (`lago-cerro-4821`, 36,9 millones) en vez de una de 8 (72 000). Despacho
  sugiere con `crypto.getRandomValues`, no con `Math.random`.

**Archivos.** `server/index.js`, `project/despacho.html`,
`project/service-worker.js` (v97), `pruebas/cuentas.js` (nueva),
`pruebas/puertas.js` y `pruebas/revision-apk.js` (leen la huella),
`pruebas/alta-masiva.js` (el formato de la clave).

**Mirar.**
- Nada obliga a cambiar la clave inicial. Anotado en PENDIENTES.
- La cuenta DESPACHO compartida queda a cargo de la gerencia: si se olvida
  su clave y no hay gerente cargado, la cambia el creador.

---

### 17.11 Legal, Play Store y EAS

**Qué.**
- **Privacidad, consentimiento y contrato** declaran lo que el sistema
  guardaba sin decirlo: los **lugares puntuales del turno** (dónde se
  declaró en ruta, ausente o fuera —incluido dónde terminó—, cortes de
  señal, paradas, salidas del trazado: 120 días) y las **marcas
  automáticas** («GPS sospechoso», «entrada tardía», «salió solo»…), que
  son avisos para una persona y no deciden nada solas. El consentimiento
  decía «de la posición, sólo la última conocida». El contrato obliga a la
  cooperativa a no sancionar sólo por una marca y a explicarla si se pide.
- **Consentimiento versión 2026-11-11**: quien firmó la del 04/11 tiene que
  firmar la nueva (Despacho lo ve en Personas).
- `legal/LEEME.md`: dos preguntas nuevas para el abogado.
- **Play Store**: la galería ya no pide permiso (el selector de fotos del
  sistema no lo necesita). `READ_MEDIA_*` y `READ_EXTERNAL_STORAGE` van a
  `blockedPermissions` **en la próxima APK** (está escrito en
  `PLAYSTORE.md` §3): es nativo, y meterlo ahora obligaba a subir la versión
  y dejaba sin EAS Update a las 0.3.0 justo los arreglos del SOS. La
  política de fotos de Google rechaza una app que los declara para mandar
  una foto de vez en cuando. `PLAYSTORE.md` suma la
  declaración del servicio en primer plano y los datos del teléfono en
  Seguridad de los datos, y cómo mirar el manifiesto final.
- **`publicar-arreglo.bat`** no publica con cambios locales sin subir.
- **La firma de EAS Update** necesita una clave que no puede vivir en el
  repositorio: los pasos están en `TAREAS-FUERA-DEL-CODIGO.md` §1bis.

**Archivos.** `server/privacidad.html`, `server/consentimiento.html`,
`server/index.js` (versión), `legal/contrato-encargo.md`, `legal/LEEME.md`,
`app/foto.js`, `PLAYSTORE.md`, `publicar-arreglo.bat`,
`TAREAS-FUERA-DEL-CODIGO.md`, `pruebas/app-auditoria.js`,
`pruebas/zona-muerta.js` (`crypto` y `Uint32Array` son del navegador).

**Mirar.** Nada de esto reemplaza al abogado. El selector sin permiso hay
que verlo en un teléfono con Android 12 o anterior.

---

### 17.12 Lo más leve

**Qué.**
- **El creador confirma** antes de guardar sobre el trazado con el que se
  mide (y antes de guardar uno vacío), nombrando qué pasa: descarta las
  vueltas en curso. Despacho ya lo hacía.
- **«Ver en mapa» del SOS** tiene un pin propio, rojo, que vive mientras el
  SOS esté sin atender: antes centraba un mapa vacío si la combi ya se había
  olvidado o si se miraba otra ruta.
- **Sin conexión, el mapa de Despacho se apaga** (gris y atenuado) y dice
  «Sin conexión: el mapa no está en vivo». Antes sólo se atenuaba la lista.
- **Leaflet desde unpkg con `integrity`**, como React y Babel (los hashes
  son los de la copia local).
- **Sesión vencida en Despacho**: un 401 de Gestión ahora borra la sesión
  guardada, y el cartel dice el motivo del servidor (una baja, una
  cooperativa suspendida) en vez de «tu sesión expiró» para todo.
- **`railway.json` arranca con `node server/index.js`**: con `npm start` el
  SIGTERM de un deploy no llegaba a Node y no se guardaba la memoria
  caliente.
- **La verificación del respaldo corre en otro hilo**: el `quick_check` era
  síncrono (~1 s por cada 600 MB con todo el servidor parado).
- **Restaurar un respaldo local de más de 2 GB**: se copia de archivo a
  archivo en vez de leerlo entero en memoria.
- **`RESTAURAR_DESDE` olvidada** ya no tira las vueltas en curso en cada
  deploy: sólo el arranque que de verdad restauró descarta la memoria.
- **El alta masiva** con su red: un error después del primer paso dejaba
  el pedido colgado sin respuesta.
- **La migración de `route_points`** va en una transacción.
- **El login verifica la clave sin frenar el hilo** (`scrypt` asíncrono):
  ~39 ms de hilo único por intento.
- **El SOS de la nativa** mide la frescura de la posición con la hora de la
  lectura del GPS, no con la de llegada.
- **«Salto imposible»** descuenta la precisión declarada de las dos
  lecturas y no juzga con menos de 5 s entre ellas: un rebote de 67 m en
  2 s se anotaba contra un chofer honesto.
- **Planilla**: las filas ocultas o filtradas del Excel o del .ods no se
  importan (van vacías, para que los números de fila no se corran).
- **Service worker**: las tiles se piden con CORS y sólo se guardan las que
  llegaron bien (antes se guardaba cualquier opaca, también un error, para
  siempre). `tiles-v3` tira las de antes una vez.

**Archivos.** `server/creador.html`, `project/despacho.html`,
`project/Prototipo.html`, `project/service-worker.js` (v98, tiles-v3),
`railway.json`, `server/respaldo.js`, `server/restaurar.js`,
`server/index.js`, `server/base.js`, `server/planilla.js`, `app/App.js`,
`pruebas/planillas/fila-oculta.xlsx`, `pruebas/cuentas.js`.

**Mirar.**
- `tiles-v3` hace que cada aparato vuelva a bajar sus tiles una vez (hasta
  ~15 MB).
- Si Geoapify no mandara cabeceras CORS, las tiles se verían igual pero ya
  no se guardarían: habría que mirarlo con el panel abierto un día.
- Lo que queda anotado y no se tocó está en PENDIENTES 4.24.

---

## 18. El retoque de la UI web (Claude Design), integrado — 11/11

**Qué.** La UI de Despacho, Gestión, el creador, la landing, gerencia.html,
el ingreso del chofer y los documentos legales, con íconos, avatares,
movimiento corto, jerarquía y la tipografía de datos sólo para datos. El
detalle completo, pantalla por pantalla, está en `CAMBIOS-UI.md`; cómo se
fusionó con la auditoría (y dónde se apartó del paquete), en su apartado
«La integración».

**Mirar.**
- Personas cambió de forma: Baja, Combis y Editar están en «⋯».
- Gestión es una vista: el mapa no se desmonta y el cartel del SOS queda
  arriba.

**Pruebas.** `contraste`, `sintaxis`, `rediseno`, `gerencia-shot`,
`creador-ui-run`, `chofer-shot` y la regresión completa, en verde.

---

## 19. Auditoría de UI del 16/11, fase 1 — `8b71a1d` a `db330e9` (16/11)

**Qué.** La fase 1 del plan de `AUDITORIA-UI-2026-11-16.md`: diez arreglos
chicos de acceso y de señales, uno por commit, sin rediseñar nada.
- Chofer web: respeta «reducir movimiento» (B1); el SOS ya no late con la
  brecha en rojo (B2); el ✓ del SOS sale con la respuesta del servidor y no
  al soltar (B8); los tres botones del turno a 16 px y hasta 56 px de alto,
  con el ámbar sólo para tráfico (B3, parte 1); el chat con contraste
  suficiente (B9).
- **Sin señal, la brecha vieja deja de verse como viva** (N1), en la web y
  en la APK: a los 10 s sin un estado nuevo, «SIN SEÑAL · 0:12» y el número
  en gris; al minuto el número se retira. Antes, a los 90 s sin red, seguía
  «Mantené el ritmo» en verde.
- «Salir de ruta» acepta el segundo toque recién a los 0,6 s, en la web y
  en la APK (N2).
- Despacho: las palabras y datos chicos en verde o ámbar van en su tinta
  (C2); el código de la unidad en la tarjeta es un botón, y el teclado llega
  (C4).
- Landing: el botón principal a 5,51:1 y «Ya soy cliente» a 44 px (E3).

**Archivos.** `project/Prototipo.html`, `project/despacho.html`,
`project/service-worker.js` (v100 a v108), `app/App.js`, `app/hud.js`,
`server/landing.html`, `LIMITACIONES.md` (sección B), y en `pruebas/`:
`contraste.js`, `paneles.js`, `hud.js`.

**Mirar.**
- N1 mide la señal por la **edad del último estado**, no por el socket (que
  tarda hasta 40 s en notar que murió). Vale porque el teléfono que reporta
  dispara un estado con cada posición, cada ~3 s. Si algún día el servidor
  deja de emitir estados con cada posición, el HUD diría «SIN SEÑAL» con la
  red buena. El acompañante, que no reporta, sigue al socket.
- En la APK, N1 no se vio en un teléfono. La notificación con la pantalla
  apagada no lo toma: se actualiza con cada POST /gps, y si fallan sigue
  mostrando la última brecha (anotado para la fase 3).
- B3 usa `clamp(46px, 7vh, 56px)`: en un celular de 640 px de alto los
  botones miden 46, porque con 56 el número de brecha se recortaba.
- C2 cambia el color de 35 textos con un solo ayudante (`tintaDeTexto`). Los
  números de brecha de la tarjeta, los puntos, las barras y los bordes
  siguen en el color de estado.

**Pruebas.** `contraste` (12 pares nuevos), `paneles` (un bloque nuevo con
las aserciones de la fase), `hud` (11 casos), `nativas`, `revision-apk`,
`tema`, `sintaxis` y la regresión completa. Además, contra el servidor de
demostración del manual: `auditoria-ui/medir.js` antes y después, la red
cortada con el chofer en ruta (`auditoria-ui/corte.js`), el SOS con red
lenta y sin red, el doble toque en «Salir de ruta» y la tarjeta con Tab.
**Manual:** no todavía (ver abajo).

---

## 20. Auditoría de UI del 16/11, fase 2 — `2e8eab2` a `ce08749` (16/11)

**Qué.** La fase 2 del plan: el HUD y la puerta del chofer web, once
commits.
- **Sin señal el mensaje queda escrito** en el campo y se dice; con la
  brecha vieja tampoco se manda; la nota de voz que no salió va en ámbar;
  «Tú ✓» en vez de ✓✓ (N3).
- **AUSENTE espera 5 s con DESHACER** antes de avisar al servidor (B3).
- **La puerta «Salir a ruta» sigue el tema**: clara de día (B7).
- **El número de brecha no salta** en cada cambio; crece una vez sólo al
  cambiar de estado (B5).
- **Barra fija y rótulo resaltado, como ensayos apagados** (B4, B6):
  `/?ensayo=barra,rotulo` los prende y quedan recordados; `/?ensayo=` los
  apaga. La raíz ya no pierde los parámetros.
- **El vigía de la ausencia en la web** (N8): copia de `app/ausencia.js`.
- **«Entrar AUSENTE» sin la espera de 15 s** (N6).
- **El ingreso dice «Conectado» sólo si /ping contestó** (B13).
- La tarjeta del mapa sin coordenadas (B10); 44 px en los puntos de página,
  el tema y las pestañas del chat (B11); los colores a mano del HUD, a
  tokens (B12).

**Archivos.** `project/Prototipo.html`, `project/realtime.js`
(`alcanzable()` y la hora en `posicionReciente()`), `project/index.html`,
`project/service-worker.js` (v109 a v119), `manual/capturas.js` (espera los
5 s de AUSENTE), `LIMITACIONES.md`, y en `pruebas/`: `paneles.js`,
`ausencia.js`, `contraste.js`.

**Mirar.**
- **N6 es una decisión con poca evidencia**: la espera de 15 s llegó con la
  maqueta del 6/8 y nada decía para qué era. Si tenía un motivo que no
  quedó escrito, vuelve con una línea que lo diga.
- **N8 es una copia**: si se cambia el vigía de la APK, se cambia el de la
  web. `ausencia.js` corre las dos con los mismos recorridos y falla si
  responden distinto.
- **B4 y B6 no están de fábrica.** Para decidirlos falta la prueba en la
  calle (H1 y H2 del informe).
- El chat con la brecha vieja no manda aunque el socket diga que está vivo:
  si algún día el servidor deja de emitir estados con cada posición, el
  chat se callaría con la red buena (lo mismo que N1).
- AUSENTE durante los 5 s del DESHACER: si se cierra la sesión, no se
  declara.

**Pruebas.** `paneles` (doce aserciones nuevas), `ausencia` (la copia de
la web contra la original), `contraste` (pares nuevos), `puerta-web`,
`vigia-puerta`, `sos-puerta`, `combis-web`, `sintaxis` y la regresión
completa. Además, contra el servidor de demostración: el chat con y sin
red, AUSENTE con DESHACER, la puerta de día y de noche, 40 s de dígitos
sin animar, los ensayos con los escenarios del panel, el vigía con el GPS
quieto y a 500 m, y el chip del ingreso con y sin /ping.
**Manual:** no todavía (ver abajo).

---

## 21. Auditoría de UI del 16/11, fase 3 — `1579c3d` a `1c39963` (16/11)

**Qué.** La fase 3 del plan: la app nativa, seis commits.
- **Colores por papel** (A2, A3): texto secundario, verde/ámbar/rojo como
  texto y como fondo lleno, lo escrito sobre el botón principal, las
  burbujas del chat y el contorno de los controles tienen su token en las
  dos paletas, y todos pasan contraste.
- **De día, clara** (A1): los valores del tema `day` de la web. El mapa
  sigue oscuro; la barra del sistema cambia de tinta con el tema.
- **Ningún texto bajo 12 px**, rótulos en la sans (A4).
- **El diagnóstico del GPS sólo cuando hay algo que avisar** (A5); el
  detalle completo, en Perfil.
- **«Quitar animaciones» del teléfono se respeta** en el carrusel (A6).
- **Con la pantalla apagada, la notificación dice «sin señal»** cuando el
  envío de la posición falla en ruta (lo que faltaba de N1 en la APK).

**Archivos.** `app/App.js`, `app/tema.js`, `app/hud.js` (`avisoSinSenal`),
`app/notificacion.js` (`notificarSinSenal`), `app/gps/servicio.js`,
`app/README.md`, y en `pruebas/`: `contraste.js`, `nativas.js`, `hud.js`.
Nuevo: `auditoria-ui/vista-apk.js` (vista HTML armada con los estilos
reales, para revisar sin teléfono).

**Mirar.**
- **A1 se hizo sin la prueba de campo** que el plan ponía antes. Karma la va
  a hacer con distintos niveles de brillo. Si no convence: revertir
  `23c9b72`.
- **El splash sigue oscuro** (`app/app.json`): pide una APK nueva.
- **La notificación de «sin señal»** usa la misma notificación de la
  brecha (mismo id, canal de importancia baja, sin sonido): se reemplaza,
  no se apila, y cambia una vez por minuto («hace N min»). Ver en el
  teléfono que de verdad no suene ni vibre.
- **A6 no se vio** con la preferencia activa en un teléfono.
- Nada de este bloque corrió en un teléfono: sale por EAS Update y hay que
  mirarlo antes de mandarlo a todos.

**Pruebas.** `contraste` (26 pares de la APK, día y noche), `nativas`
(colores a mano, piso de 12 px, el criterio de A5 ejecutado, A6), `hud`
(seis casos de `avisoSinSenal`), `tema`, `sintaxis` y la regresión
completa.
**Manual:** no todavía (ver abajo).

---

## 22. Auditoría de UI del 16/11, fase 4 — `b0e37ba` a `33523a0` (17/11)

**Qué.** La fase 4 del plan: la densidad y los detalles de Despacho, nueve
commits (más `0ae22c0`, que corrige una prueba de la fase 3).
- **«Lo vio Despacho»** en vez de «lo marcó atendido» en el cartel del
  chofer (N9): ATENDIDO garantiza que alguien lo vio, no que la ayuda va.
- **Las etiquetas del mapa se leen** (C8): de noche eran blanco sobre neón,
  1,4:1. La apagada (sin señal, ausente, yendo) es hueca, no transparente.
- **La brecha se escribe «8:04 min»** (N7) y no «08:04», que en la misma
  tarjeta se confundía con una hora.
- **Nada bajo 12 px y controles de 32 px** (C3, C5); 44 en el celular para
  la cabecera, el zoom y «Guardar como evidencia».
- **Fichas parejas** en Vueltas y Números (C6) e **Informes como lista**
  con lo que trae cada uno (C7).
- **«Borrar la ida» se puede recuperar** en el trazador (N4).
- **A quién va el mensaje**, escrito junto al campo (N5).
- **La lista compacta, como ensayo apagado** (C1): `?ensayo=compacta`.

**Archivos.** `project/despacho.html`, `project/Prototipo.html` y
`app/App.js` (sólo N9), `project/service-worker.js` (v119 a v128), y en
`pruebas/`: `paneles.js` (diez aserciones), `contraste.js` (cinco pares de
las etiquetas del mapa), `sos-despacho.js` (el texto nuevo de N9),
`semana.js`.

**Mirar.**
- **C1 y N5 son hipótesis** (H3 y H6). C1 está apagada. N5 está prendida
  aunque H6 decía preguntar antes: si a la persona de Despacho nunca le
  pasó, se revierte `38b849a`.
- **N9 cambia lo que lee el chofer en la APK**: sale con el próximo EAS
  Update.
- **El número de brecha de las tarjetas pasó de 18 a 19 px**: a 18 no
  contaba como texto grande y el ámbar daba 3,9:1.
- **En la lista compacta** no van la velocidad, el ida/vuelta ni la placa
  (siguen en las tarjetas); el renglón gris del teléfono sale sólo si pide
  algo.
- La etiqueta ámbar del mapa, de día, es marrón oscuro (`#6B4A00`): se lee,
  pero se aleja del ámbar del punto. El punto conserva el color de estado.

**Pruebas.** `paneles`, `contraste`, `teclado`, `numeros-ui`, `privado-web`,
`privado-persona`, `chat`, `evidencia`, `telefono`, `sos-despacho`,
`combis`, `sintaxis` y la regresión completa. Además, contra el servidor de
demostración: el mapa de día y de noche, las tarjetas, Vueltas, Números a
1440 y a 1100, Informes (con dos descargas), el trazador (borrar, recuperar
y volver a dibujar), el chat de ruta y privado, y la lista compacta prendida
y apagada; las medidas de `medir.js` (0 textos bajo 12 px).
**Manual:** no todavía (ver abajo).

---

## 23. Auditoría de UI del 16/11, fase 5 — `df91524` y `10f840d` (17/11)

**Qué.**
- **Todo el software tutea** (X1). Las pantallas le hablaban de «vos» al
  chofer, a Despacho y al creador: «Deslizá para SOS» → «Desliza para SOS»,
  «Mantené el ritmo» → «Mantén el ritmo», «¿En qué combi salís?» → «¿En qué
  combi sales?», «la tenés vos» → «la tienes tú». También los mensajes del
  servidor (errores, avisos, consola), las notificaciones de la APK, los
  comentarios del código, las pruebas y `manual/manual.tex`. La landing
  sigue de «usted».
- **La landing muestra el producto** (E1): un teléfono en HTML y CSS junto
  al titular, con la brecha en grande, la instrucción y el SOS.

**Archivos.** 51 archivos en X1 (`project/`, `server/`, `app/`,
`manual/manual.tex`, `manual/capturas.js`, `manual/demo.js`, `pruebas/`);
`server/landing.html` en E1; `project/service-worker.js` (v129);
`pruebas/paneles.js` (E1 y una guarda contra el voseo).

**Mirar.**
- **E2 (WhatsApp) no se hizo**: falta el número institucional.
- **`manual.pdf` está viejo**: el `.tex` tutea, pero hace falta LaTeX para
  compilarlo.
- **La APK** recibe los textos nuevos con el próximo EAS Update.
- **La documentación interna** también tutea desde el 17/11 (salvo las citas del «antes» y `chats/`).
- «Apurá / Aflojá un poco» quedó «Apura / Afloja un poco» (el prototipo 7
  proponía «Acelera / Baja»): es tuteo y se entiende en Juliaca; si se
  prefiere la otra, es una línea en `app/hud.js` y otra en `Prototipo.html`.

**Pruebas.** `paneles` (dos aserciones nuevas), `hud`, `nativas`, `tema`,
las del chat privado, `puerta-web`, `sos-sin-red`, `correccion-horas`,
`alta-masiva`, `datos-persona`, `grabador`, `cadena`, `trafico`,
`sintaxis` y la regresión completa. La landing, mirada a 1280 y a 390 px.
**Manual:** el `.tex` al día; falta compilar el PDF.

---

## 57. La batería lleva a la ficha de la app, y la ayuda no tapa sus botones (22/12)

**Qué.** Los dos errores que salieron al probar la 0.3.6 en el teléfono.

- **«Ir a ajustes» de la batería abre la ficha de Micros Tempo**
  (Información de la app ▸ Batería ▸ Sin restricciones). Abría la lista de
  todas las apps y había que buscarla. Si se vuelve y Android dice que sigue
  limitada, la hoja ofrece además la lista.
- **La burbuja de ayuda queda siempre entre las barras de Android.** Con algo
  alto como el reloj no entraba debajo, y «Siguiente» y «Salir» quedaban bajo
  los botones del sistema. Ahora se mide y, si no entra, se monta un poco
  sobre lo señalado. Con letra grande se corre el texto, no los botones.

Es JavaScript: llega con «publicar arreglo» a la 0.3.6.

**Archivos.** `app/App.js`, `app/ayuda.js`, `app/hojas.js`,
`pruebas/faltas.js` y `pruebas/nativas.js`.

**Pruebas.** `faltas` recorre tamaños de pantalla, barras y largos de texto;
además, la ayuda completa en un navegador a 360 × 640, 360 × 760 y 393 × 851
con una barra de botones de 48. **Falta:** el teléfono, y ver cómo se llama
«Batería» en la ficha de cada marca.

---

## 56. La app del chofer, rediseñada: el reloj marcador, la ayuda y Perfil (22/12)

**Qué.** El boceto aprobado (`auditoria-ui/boceto-chofer.html`), en la app.
**Pide APK nueva (0.3.6)**: los dibujos usan `react-native-svg`, que es
nativa. «Publicar arreglo» no le llega a la 0.3.5.

- **El reloj marcador reemplaza al deslizador de SALIR A RUTA.** Digital, con
  la hora del teléfono. Se mantiene apretado 0,7 s; un toque suelto no saca a
  nadie. La tarjeta baja mientras se intenta y **se sella sólo cuando la
  salida quedó declarada**: si falta un permiso, el GPS está apagado o hay un
  relevo por confirmar, vuelve sin sello. El GPS arranca igual que antes: la
  animación no lo espera ni lo demora.
- **Con el GPS del teléfono apagado no se sale a ruta.** Antes se declaraba
  la salida de una combi que nadie veía. Ahora pide prenderlo.
- **Lo que falta (permiso, GPS, batería) es una tarjeta con su botón**, en la
  puerta, en ruta, en ausente y en Perfil. Se queda hasta que se arregla. En
  ruta, además, **una notificación** en la bandeja. En la puerta no: apagar
  el GPS después del turno es normal.
- **La divulgación de Google Play va antes de pedir la ubicación** (qué se
  usa, cuándo y para qué). Está en `gps.pedirPermisos`, así que ninguna
  pantalla se la saltea. Decir «Ahora no» no abre el diálogo de Android.
- **La ayuda es el botón «?»**, con burbujas que señalan la pantalla. En la
  puerta sale sola la primera vez; en ruta, nunca sola.
- **Los números técnicos ya no se le muestran al que maneja.** El estado del
  GPS se dice en una frase («Tu ubicación no está saliendo: hay poca señal»).
  Lecturas, enviadas y fallidas están en Perfil ▸ Soporte técnico.
- **Perfil**: un resumen (horas, vueltas, a buena distancia), los turnos por
  día y una fila por ajuste. No se perdió ningún dato: están en «Ver todos
  los números» y «Lo que Despacho ve de ti».
- **Cerrar sesión y el tema (día, noche, automática) pasaron a Perfil.**
- **En un teléfono chico** (menos de 760 de alto), Tráfico, Ausente y Salir
  de ruta van al final de lo que se corre: fijos abajo, tapaban la brecha.

**Lo que no cambió.** El tamaño y los colores de la brecha, el SOS (se
desliza, en el mismo lugar en todas las pantallas), la confirmación del
relevo, el vigía de la puerta y lo que se manda al servidor.

**Archivos.** Nuevos: `app/reloj.js`, `app/iconos.js`, `app/hojas.js`,
`app/ayuda.js`, `app/faltas.js` y `pruebas/faltas.js`. Cambian `app/App.js`,
`app/tema.js`, `app/gps/servicio.js`, `app/notificacion.js`, `app/app.json`,
`app/package.json`, `app/nativo.json` y las pruebas que leían los textos de
antes.

**Qué mirar.**
- La animación en un teléfono modesto: que el reloj no se trabe.
- Mantener apretado con guantes, o con el teléfono en el soporte.
- Que deslizar de costado sobre el reloj siga cambiando de pantalla.
- La notificación de GPS apagado la publica la app **mientras está viva**. Si
  Android la suspendió, avisa el vigía del silencio, a los 10 minutos.

**Pruebas.** `faltas` (nueva), `nativas`, `sonidos`, `semana`,
`vigia-puerta`, `despacho-escribe`, `contraste` y la regresión completa. La
app entera se corrió además en un navegador contra un servidor local, de día
y de noche, a 360 × 640, 360 × 800, 390 × 844 y 412 × 915. Así apareció, y se
arregló, que con buena señal el reloj saltaba el sello.

**Falta:** probarlo en el teléfono. El navegador no prueba los permisos, la
notificación ni el rendimiento de verdad.

---

## 55. Los avisos: sonido, zumbido o apagado (21/12)

**Qué.** Pedido del 21/12: con los sonidos apagados, que todo lo que hoy suena
vibre; y además poder apagarlo del todo y quedarse con lo que se ve en
pantalla. Perfil tiene ahora «AVISOS EN RUTA» con tres modos, en vez del
interruptor de prender y apagar.

| Aviso | Sonido (de fábrica) | Zumbido | Apagado |
|---|---|---|---|
| Apura | su tono | tres golpes cortos | nada |
| Afloja | su tono | uno largo | nada |
| Despacho | su tono y dos golpes, como antes | dos golpes | nada |
| Sin señal | su tono | tres largos | nada |
| «Tu GPS dejó de funcionar» | como antes | vibra, sin sonido | sólo se ve |
| La puerta, el tráfico, deslizar, la nota de voz | vibran, como antes | vibran, como antes | nada |
| **SOS** | **vibra** | **vibra** | **vibra** |

- **Las notificaciones y la pantalla no cambian** en ningún modo.
- **Al actualizar**, quien los tenía prendidos queda en Sonido. Quien los
  tenía apagados pasa a **Zumbido**, no a Apagado: es lo que se pidió para
  «sin sonido», y en Apagado habría perdido la vibración de Despacho (H46),
  que hoy le llega.
- **Dos avisos juntos no se pisan.** Una misma respuesta del servidor puede
  traer el rojo y un mensaje de Despacho, y Android corta la vibración en
  curso cuando llega otra. Se arma un solo patrón: lo que falta del primero,
  una pausa y el segundo. Sin timers, que con la pantalla apagada no corren.
- **«Tu GPS dejó de funcionar» también respeta el modo.** Lo dispara Android
  con la app quizás muerta, así que lo decide el canal: hay uno por modo. Sin
  esto, en Zumbido y en Apagado igual sonaba.
- **En Apagado, sólo vibra el SOS.** Las otras cuatro vibraciones de la app
  callan ahí para que «apagado» sea de verdad apagado.
- **El modo se guarda en una llave nueva** (`avisos_modo`) y se sigue
  escribiendo la de antes (`sonidos`): si se vuelve atrás la actualización, el
  que eligió sin sonido no se lleva una sorpresa.
- **Los botones de prueba** avisan como el modo elegido: en Zumbido se siente
  cada patrón. En Apagado no se dibujan.
- **El texto de los botones anchos va centrado también en dos líneas.** Salía
  pegado a la izquierda: `alignItems` centra la caja del texto, no sus
  renglones.

Es JavaScript: la guardia de lo nativo dice que nada cambió desde la 0.3.5.

**Archivos.** `app/sonidos.js`, `app/gps/servicio.js`, `app/notificacion.js`,
`app/App.js`, `pruebas/sonidos.js`, `pruebas/despacho-escribe.js` y
`pruebas/nativas.js`.

**Qué mirar.**
- Que los cuatro zumbidos se distingan con el teléfono en el soporte y la
  combi andando: sólo se ve en la calle. Si cuesta, son cuatro números en
  `ZUMBIDOS`.
- La vibración del rojo y de sin señal con la **pantalla apagada**. La de
  Despacho ya se comprobó el 11/12 y va por el mismo camino.
- «Tu GPS dejó de funcionar» en Zumbido depende de que vibre el canal, y en
  el Poco y el Redmi el de Despacho no vibraba (H46). Ahí no hay otro camino:
  la app puede estar muerta. Si no vibra, la notificación igual salta.
- En Apagado, «¿YA ESTÁS MANEJANDO?» tampoco vibra. Si el chofer no lo ve, a
  la cuenta sale a ruta solo, como siempre.

**Pruebas.** `sonidos` (con el teléfono simulado: qué suena y qué vibra en
cada modo, dos avisos juntos, la actualización desde lo de antes y los tres
canales), `nativas`, `despacho-escribe`, `sintaxis`, la guardia de lo nativo y
la regresión completa (105 suites), en verde.

**Falta:** probarlo en el teléfono.

---

## 54. La APK 0.3.5: el GPS al relanzarse y el reloj en las notificaciones (11/12)

**Qué.** Entra en la APK lo nativo que esperaba en
`app/parches-proxima-apk/`, y se suma un arreglo que apareció al revisarlo.

- **El GPS no pierde el intervalo al relanzarse (H38).** El parche nuevo de
  expo-location pasa a `app/patches/` y reemplaza al de ahora. Trae todo lo
  anterior (H33 y H35) y, además, lee como `Number` las opciones que
  expo-task-manager restaura del JSON. Antes, `as? Long` sobre un Integer
  daba null y la tarea quedaba a 2 s hasta que la app la corregía. El
  arreglo de JavaScript (bloque 45) se queda: no estorba y cubre a quien
  siga con la 0.3.4.
- **El reloj en la notificación de Despacho (H48).** El ícono pasa a
  `app/assets/notificacion-icono.png`, y `app.json` suma el plugin
  `expo-notifications` con ese ícono y el azul del logo (`#2580CF`). Al
  compilar, el plugin lo copia a `drawable/notification_icon` en cinco
  tamaños y lo declara en el manifiesto como ícono por defecto.
- **El reloj también en la notificación fija del GPS (H48).** Lo vi al
  revisar: la notificación «en turno» la arma expo-location con
  `applicationInfo.icon`, el ícono de la app entero, así que iba a seguir
  saliendo el cuadrado blanco. El parche ahora busca
  `drawable/notification_icon` y, si no está, usa el de la app, como antes.
- **La versión pasa a 0.3.5** y `app/nativo.json` queda anotado. La
  `runtimeVersion` sigue la versión, así que los arreglos que se publiquen
  desde ahora van a la 0.3.5, y la 0.3.4 deja de recibirlos.

**Archivos.** `app/app.json`, `app/nativo.json`,
`app/patches/expo-location+19.0.8.patch`, `app/assets/notificacion-icono.png`,
`app/parches-proxima-apk/README.md` (queda sin parches) y
`pruebas/actualizacion.js`.

**Qué mirar.**
- El cambio en Kotlin no se compiló acá, porque no hay SDK de Android: lo
  compila EAS. Es una línea con `resources.getIdentifier`, que Android
  desaconseja por lento, pero corre una sola vez al armar la notificación.
- Se comprobó con `expo prebuild` en una copia: salen los cinco
  `notification_icon.png`, el permiso `VIBRATE` y las cuatro líneas de
  `meta-data` del ícono y el color.
- El parche nuevo aplica limpio sobre expo-location 19.0.8 recién bajado.

**Pruebas.** `actualizacion` (el parche lee números, el plugin declara el
reloj, la notificación fija lo usa y no quedan parches esperando), la
guardia de lo nativo y la regresión completa.

---

## 53. Lo que pidió la sexta ronda: el toque, la vibración y la puerta (10/12)

**Qué.** Tres arreglos de JavaScript que salieron de la sexta ronda de
pruebas en teléfono, y uno nativo que queda preparado para la próxima APK.

- **Tocar la notificación de Despacho abre su chat (H45).** Antes solo abría
  la app, y si la app ya estaba abierta no pasaba nada. Ahora la
  notificación lleva el chat donde escribió Despacho (`data.chat`:
  `personal`, `directo` o `grupo`), y `alTocarDespacho` lo abre. Cubre la app
  viva, con el listener, y la app que el toque levantó, con la última
  respuesta, que se borra después de usarla. Si la sesión todavía se está
  leyendo del disco, el pedido espera en `chatPedido` hasta que haya sesión.
- **El aviso de Despacho vibra desde la app (H46).** Con los sonidos
  apagados, el canal de la notificación pedía vibrar y ni el Poco ni el
  Redmi lo hacían. Ahora vibra el servicio del GPS (`Vibration`, el mismo
  patrón de dos golpes), que corre en primer plano, y el canal nuevo
  (`despacho-mensaje`) no vibra, para no vibrar dos veces donde el canal sí
  funcione. Los canales anteriores (`despacho` y `despacho-aviso`) se borran
  una vez, para que no queden en los Ajustes de Android.
- **En la puerta, «GPS APAGADO» y no «SIN SEÑAL» (H47).** En la puerta no
  llegan brechas, así que la cabecera decía «○ SIN SEÑAL» a los 10 s y
  parecía que el sistema estaba caído. Ahora dice «○ GPS APAGADO», en gris,
  o «○ SIN CONEXIÓN» si no se llega al servidor. En ruta no cambia nada.
- **El ícono de la notificación (H48), para la APK 0.3.5.** Android pinta
  de blanco el ícono de la app entero porque la app no declara uno de
  notificación, y por eso sale un cuadrado. El reloj del logo, blanco sobre
  transparente, espera en `app/parches-proxima-apk/` con los pasos en su
  README, porque es nativo: si entrara ahora, la guardia frenaría las
  actualizaciones.

**Archivos.** `app/notificacion.js`, `app/gps/servicio.js`, `app/App.js`,
`app/parches-proxima-apk/` (el ícono y el README) y
`pruebas/despacho-escribe.js`.

**Qué mirar.**
- La vibración desde el servicio depende de que Android no la descarte por
  venir de atrás. Debería pasar, porque el servicio del GPS está en primer
  plano, pero solo se ve en el teléfono.
- Tocar una notificación vieja, de una sesión anterior, abre el chat de la
  sesión de ahora. No pasa nada malo: es el chat del mismo canal.

**Pruebas.** `despacho-escribe` (con un Android simulado: el canal, los
canales borrados, el chat de cada notificación y el toque), `sonidos`,
`nativas`, `app-auditoria`, `hud`, `sintaxis` y la guardia de lo nativo.

---

## 52. Los avisos con sonido, con la pantalla apagada (9/12)

**Qué.** Pedido de los choferes, por el probador: que la app funcione con la
pantalla apagada y avise con sonido. Decidido el 9/12: **cuatro tonos
distintos**, no una voz; el rojo suena **cada vez que se entra**, aunque sea
varias veces por minuto; **prendidos de fábrica** y se pueden apagar.

| Tono | Cómo suena | Cuándo |
|---|---|---|
| `apura` | tres pitidos cortos que suben | la brecha entra en rojo y hay que apurar |
| `afloja` | dos tonos largos que bajan | la brecha entra en rojo y hay que aflojar |
| `despacho` | «ding-dong» de campana | Despacho o la gerencia escribió |
| `sinsenal` | tres zumbidos graves | 30 s sin que salga un envío, una vez por corte |

- **Cuándo suena el rojo** lo decide `hud.js` (`alertaDe`), con la misma
  cuenta que la instrucción de la pantalla: no suena con el vecino trabado en
  el tráfico, ni con alguien sin señal, ni con un dato viejo, porque la
  pantalla tampoco pide apurar ni aflojar ahí.
- **Lo toca la tarea de fondo** (`servicio.js`) con la respuesta de cada
  `POST /gps`: igual con la pantalla prendida o apagada. Guarda el último
  aviso y suena cuando cambia a «apura» o «afloja».
- **Con `expo-audio`**, que ya está en la APK por las notas de voz: **no hay
  que compilar**. Los `.wav` viajan con la actualización (comprobado con
  `expo export`) y la guardia nativa dice que lo nativo no cambió. El módulo
  nativo no pausa lo que empieza a sonar con la app atrás.
- Suena con el **volumen de la música** y baja la radio un momento en vez de
  cortarla (`duckOthers`).
- **Perfil** tiene «AVISOS CON SONIDO»: el interruptor y un botón para
  escuchar cada tono. No se le muestra al cobrador, que no manda el GPS.
- La notificación de Despacho del bloque 51 **ya no suena**: vibra y salta, y
  el sonido lo pone el tono, que el chofer puede apagar. Va en un canal nuevo
  (`despacho-aviso`) porque Android no deja cambiarle el sonido a un canal
  ya creado.
- Los tonos se generan con `herramientas/sonidos.js`: sin archivos bajados de
  ningún lado ni licencias.

**Archivos.** `app/sonidos.js` (nuevo), `app/assets/sonidos/*.wav` (nuevos),
`herramientas/sonidos.js` (nuevo), `app/hud.js`, `app/gps/servicio.js`,
`app/notificacion.js`, `app/App.js`, `pruebas/sonidos.js` (nueva),
`pruebas/despacho-escribe.js`, `pruebas/chk-rn.js` y `pruebas/regresion.js`.

**Qué mirar.**
- Que se OIGA con la pantalla apagada sólo se ve en el teléfono (prueba 6 de
  `PRUEBAS-TELEFONO-DICIEMBRE.md`). Si Android lo calla, el plan B es la
  APK 0.3.5: los tonos como sonido de canales de notificación.
- Con el volumen de la música en cero no se oye nada. Si resulta un problema,
  se puede avisar en Perfil.
- El rojo sin tope puede sonar seguido en una brecha que oscila justo en el
  borde (30 %). Fue lo pedido; si molesta, se agrega un margen.

**Pruebas.** `sonidos` (34 comprobaciones), `despacho-escribe`, `hud`,
`nativas`, `actualizacion` y `sintaxis`.

---

## 51. El teléfono avisa cuando Despacho escribe (9/12)

**Qué.** En la prueba del 3/12, Despacho le escribió en privado al chofer y
el teléfono no avisó nada. Con la pantalla apagada el WebSocket muere y el
chat no llega; el chofer se enteraba recién al abrir la app.

- **El servidor** contesta cada `POST /gps` con lo nuevo de Despacho o la
  gerencia (`despacho`): el privado personal del chofer, el de su combi y lo
  que se escribió al canal de la ruta. La app manda hasta qué mensaje vio
  (`vistoHasta`, el id); con 0 (recién arrancada) sólo se le dice dónde está
  el último, para no avisar nada viejo. Se mandan los tres más nuevos; la
  nota de voz va como «Nota de voz» y la foto como «Foto», sin el contenido.
  La app de antes, que no manda `vistoHasta`, no recibe nada distinto.
- **La app** (`servicio.js`) avisa sólo si la app está atrás o la pantalla
  apagada: con la app delante el mensaje ya está en el chat. La
  notificación (`notificarDespacho`) dice «Despacho te escribió», «Despacho
  escribió a tu combi» o «Despacho escribió a la ruta», con el texto, y
  «(y N más)» si hubo varios.
- **Es la única que suena.** Tiene su propio canal, «Mensajes de Despacho»,
  de importancia alta, y su propio identificador: no pisa la de la brecha, y
  la siguiente reemplaza a la anterior.

Es JavaScript: llega con `publicar-arreglo.bat`, sin APK nueva.

**Archivos.** `server/index.js` (`loDeDespacho`), `app/gps/servicio.js`,
`app/notificacion.js`, `pruebas/despacho-escribe.js` (nueva) y
`pruebas/regresion.js`.

**Qué mirar.**
- El cobrador no manda `POST /gps`: a él no le llega este aviso.
- Si el chofer no dio el permiso de notificaciones, no hay aviso (como con
  la brecha). Y Android deja que el chofer silencie el canal desde Ajustes.
- Llega con el próximo envío del GPS: hasta 10 s de demora con la pantalla
  apagada.

**Pruebas.** `despacho-escribe` (18 comprobaciones), `gpshttp` y `nativas`.

---

## 50. Despacho nota un privado nuevo (3/12)

**Qué.** En la prueba del 3/12, un privado nuevo llegó mientras Despacho
miraba otro privado, y no se notó: la bandeja de privados sin leer, ámbar,
sólo se ve desde el canal de la ruta.

- **Adentro de un privado**, el botón «← Grupo» se pone ámbar y lleva la
  cuenta de lo sin leer en las otras conversaciones.
- **Con Gestión abierta** (el chat no se ve), el botón «Mapa en vivo» lleva
  la cuenta.
- **La pestaña del navegador** dice «(2) Panel de Despacho…». Con un SOS
  manda el SOS, que parpadea como antes.
- **Con el panel tapado** (otra pestaña u otra ventana), una notificación del
  navegador «Privado de …», sin sonido, si Despacho ya dio el permiso de
  notificaciones para el SOS.

Sin sonido a propósito: el sonido es del SOS. Si se quiere uno suave para
los privados, es una decisión pendiente.

**Archivos.** `project/despacho.html` (`CuentaSinLeer`, `notificarPrivado`),
`project/service-worker.js` (v139) y `pruebas/privado-web.js`.

**Pruebas.** `privado-web` (cuatro comprobaciones nuevas, en Chromium),
`contraste` y `sintaxis`.

---

## 49. La misma cuenta en dos teléfonos: manda uno solo (H15) (9/12)

**Qué.** En la prueba del 3/12, con la misma cuenta abierta en el Poco y en
el Redmi y los dos en ruta, Despacho veía dos posiciones para la misma combi.
Reproducido en un servidor local: el servidor aceptaba las posiciones de los
dos teléfonos, porque el mando del GPS era de la **persona** y la persona era
la misma.

- **Ahora la combi la reporta el aparato que salió a ruta último**
  (`aparatoDelMando`: la combi, la persona y la huella de la sesión). El otro
  recibe `gpsRole: false` con `otroAparato: true` y el motivo «Tu cuenta está
  en ruta en otro aparato, y es ése el que manda el GPS de la combi…». La
  app lo trata como al relevado: apaga el GPS y lo dice en la notificación,
  que ahora se titula **«GPS EN OTRO APARATO»** y no «MODO ACOMPAÑANTE».
- **Lo que no toma la combi desde el segundo teléfono:** entrar, la
  re-declaración al reconectar, la salida automática del vigía y las
  posiciones. Su SALIR DE RUTA se ignora: la combi sigue en el mapa porque la
  maneja el otro.
- **Lo que sí la toma:** SALIR A RUTA tocado a mano en ese teléfono. El
  primero queda callado en su próximo envío.
- **Para que ninguna combi quede muda:** si el aparato que manda se calla
  `OLVIDAR_MS` (3 minutos) o cierra la sesión, el otro lo toma solo.
- Vale igual por HTTP (la APK) y por el WebSocket (la web del chofer).
- **El primero se entera al toque** si tiene la app abierta: al pasar el
  mando, a sus sockets se les manda `gps_role` con `reporting: false`. Sin la
  app abierta, se entera en su próximo envío.

**Cambia una regla vieja.** Antes, la misma cuenta que entraba en otro
aparato se llevaba el reporte con sólo conectarse (el `identify`); ahora,
como entre dos personas, entrar no es salir: hace falta SALIR A RUTA. Las
pruebas `cliente`, `gpshttp` y `metidos` decían lo de antes y se ajustaron.

**Archivos.** `server/index.js` (`/presencia`, `/gps`, la presencia y el GPS
por el socket, y el `identify`), `app/notificacion.js`,
`pruebas/dos-aparatos.js` (nueva), `pruebas/cliente.js`, `pruebas/metidos.js`,
`pruebas/gpshttp.js`, `pruebas/nativas.js` y `pruebas/regresion.js`.

**Qué mirar.** Un chofer que tenga la web abierta en una tablet y la APK en
el teléfono ya no reporta por los dos: reporta el último en salir a ruta.
Antes lo hacían los dos y ganaba la posición más nueva.

**Pruebas.** `dos-aparatos` (36 comprobaciones: los dos teléfonos, el pase
del mando a mano, el que se calla, el que cierra sesión, la web y el relevo
entre dos personas, que sigue igual), `cliente`, `gpshttp`, `relevo`,
`nativas` y la regresión completa.

---

## 48. Despacho ve la cuenta abierta en dos aparatos (H15 y H17) (3/12)

**Qué.** El mismo chofer podía tener la sesión abierta en dos teléfonos (o en
un teléfono y la web) y Despacho no se enteraba: sólo quedaba en Actividad.
Sólo uno de los dos manda el GPS, y si no es el que va en la combi, la combi
desaparece del mapa sin explicación.

- **El servidor anota cada uso de una sesión** (`sessionUser`, por donde
  pasa todo token: una posición, un pedido, el socket). Cuentan las sesiones
  usadas en los últimos 5 minutos que todavía existen. Un teléfono en ruta
  con la pantalla apagada manda posiciones cada 10 s, así que cuenta; uno
  olvidado con la app cerrada, no. Va en memoria: es el estado de ahora.
- **A Despacho le llega con el estado del teléfono** (`telefonos`, sólo a
  los paneles de esa ruta), como `aparatos`. Se avisa al cambiar: al usarse
  una sesión nueva, al cerrar sesión, al cerrar las otras con el cambio de
  clave, al resetear la clave o dar de baja, y el barrido olvida lo viejo.
- **La tarjeta de la combi** dice, en ámbar, **«CUENTA ABIERTA EN 2
  APARATOS»**, con una nota que explica por qué importa y cómo dejar uno
  solo: CERRAR TODAS MIS SESIONES en el Perfil del chofer y volver a entrar
  en el teléfono de la combi, o resetearle la contraseña.

El relevo en el mapa (la otra mitad de H17) ya se había arreglado en la
ronda 3: la combi pasa al chofer nuevo con un solo punto.

**Archivos.** `server/index.js`, `project/despacho.html`,
`project/service-worker.js` (v138) y `pruebas/telefono.js`.

**Qué mirar.** Despacho no tiene un botón para cerrarle las sesiones a un
chofer sin cambiarle la clave: si hace falta, es un pedido aparte.

**Pruebas.** `telefono`: una sesión, un aparato; el socket de un teléfono y
la web, dos; al cerrar una vuelve a uno al toque; y en Chromium, la tarjeta
lo dice para Ana y no para Pedro.

---

## 47. Despacho le escribe al chofer que está en la puerta (H5) (3/12)

**Qué.** H5 tenía dos partes, las dos en la pantalla de Despacho:
1. **Al chofer que entró y no salió a ruta no se le podía escribir:** no
   tiene tarjeta en el mapa, y la tarjeta es la que trae el botón del chat.
   Ahora cada fila del bloque «entró y no salió a ruta» tiene **Escribir**,
   que abre su privado personal.
2. **Una conversación leída no se podía volver a abrir:** la bandeja de
   privados mostraba sólo las que tenían algo sin leer, y al abrir una se
   iba. Ahora muestra las 8 más recientes de la ruta: primero las que tienen
   algo sin leer (ámbar, con el número, como antes) y después las leídas
   (neutras, sin número). El rótulo dice «Privados sin leer» o «Privados».

El servidor ya repartía los dos sentidos (un privado de Despacho le llega al
chofer en la puerta y su respuesta llega a Despacho): probado en un servidor
local.

**Archivos.** `project/despacho.html`, `pruebas/puerta-web.js` y
`pruebas/privado-web.js`.

**Qué mirar.** La web del chofer no tiene chat en la puerta (H41); la APK sí.

**Pruebas.** `puerta-web`: Escribir abre el privado con el nombre del chofer,
el mensaje sale y la conversación queda en la bandeja. `privado-web`: ya
leída, sigue en la bandeja sin número y se vuelve a abrir.

---

## 46. Las versiones anteriores de un recorrido (H37) (2/12)

**Qué.** Guardar un recorrido reemplaza los puntos, y antes no quedaba copia:
si alguien borraba la ida y guardaba, sólo volvía con un respaldo de la base
entera. Ahora:

- **El servidor guarda una versión en cada guardado** (`route_point_versions`):
  los puntos de la ida y de la vuelta, quién y cuándo, y el largo de cada
  tramo. Las **20 últimas** por variante. Lo hace `guardarRecorrido`, la
  función que usan Despacho y el creador, dentro de la misma transacción.
- **Lo de antes del historial también:** el primer guardado de un recorrido
  que todavía no tiene versiones (todos los que existen hoy) anota antes el
  recorrido que va a reemplazar, sin autor («Antes del historial»).
- **Despacho, en el editor:** el botón **«Versiones anteriores»**, debajo de
  «Grabaciones de la calle». Cada fila: fecha y hora (siempre día/mes), quién
  la guardó y los kilómetros de la ida y la vuelta. La más nueva dice «La
  guardada»; las otras tienen **Cargar**.
- **Cargar no guarda:** pone los dos tramos en el editor en un solo paso del
  historial (un «Deshacer» vuelve a lo que había) y avisa «Revísala en el
  mapa y toca Guardar recorrido para que quede». Se guarda con la misma
  confirmación de siempre.
- Dos rutas nuevas, con los mismos permisos que leer el recorrido:
  `GET /admin/routes/:routeId/versiones` y `…/versiones/:versionId`.

**Archivos.** `server/index.js`, `project/despacho.html`,
`project/service-worker.js` (v136), `pruebas/variantes.js`,
`pruebas/trazador-ui.js` (la API simulada contesta las versiones) y
`pruebas/trazador-versiones-ui.js` (nueva).

**Qué mirar.**
- El creador también guarda versiones (usa la misma función), pero no tiene
  el botón: el pedido era Despacho.
- `pruebas/trazador-ui.js` (fuera de la regresión) falla 2 de cada 3 veces
  en el primer arrastre, **también en `main`**: es inestable de antes. La
  prueba nueva no arrastra puntos.

**Pruebas.** `variantes`: el primer guardado deja versión con autor; guardar
vacío deja otra y la anterior sigue; pedir una no la guarda; guardarla
devuelve el recorrido; no se lee por otra ruta; se quedan 20; y un recorrido
sin historial anota el de antes. `trazador-versiones-ui` (Chromium, Despacho
real): la lista, «La guardada» sin botón, cargar sin guardar, y un solo
«Deshacer».

---

## 45. El GPS a 2 s después de un relanzamiento (H38) (2/12)

**Qué.** En el turno largo del 2/12, después de que Android relanzó la app
(al quitarle las notificaciones), el GPS leyó cada 2 s durante 2 h 45 min con
la pantalla apagada. `adb shell dumpsys location` lo muestra al segundo, y
otro relanzamiento a las 15:38 mostró la secuencia entera:

| Hora | Pedido de la app a Android |
|---|---|
| 15:38:34,9 | cada 10 s (el pedido que dejó el proceso anterior) |
| 15:38:35,5 | **cada 2 s**: expo-task-manager restaura la tarea desde lo guardado |
| 15:38:45,7 | cada 3 s: la app la toma («la tarea ya corría…», bloque 42) |
| 15:39:49 | cada 10 s: la pantalla se apagó |

**Las dos causas.**
1. **Nativa (expo-location):** al restaurar la tarea, las opciones vuelven
   del disco como JSON y el intervalo llega como entero; `LocationOptions`
   lo lee con `as? Long` y lo pierde. Sin intervalo, expo-location usa el de
   la precisión alta: 2000 ms.
2. **De la app:** la app corrige la cadencia recién después de pedir los
   permisos de ubicación. A las 08:11 estaba abierto el diálogo de las
   notificaciones y el chofer tocó Inicio: el pedido quedó esperando y la
   tarea siguió a 2 s hasta que volvió a prender la pantalla.

**El arreglo de ahora (JavaScript, llega con `publicar-arreglo.bat`):**
- `gps.pedirPermisos` primero mira si ya están dados
  (`get…PermissionsAsync`); si están, no le pregunta nada a Android y no
  depende de ningún diálogo.
- `gps.arrancar` recibe la cadencia de ahora (`cadenciaAhora()` en App.js:
  3 s con la app en pantalla, 10 s atrás) y la usa también para la tarea
  que ya corría.

**Lo que queda para la próxima APK:** parchar `LocationOptions(map)` para
leer el intervalo como número (`(map["timeInterval"] as? Number)?.toLong()`).
Con eso la tarea restaurada vuelve con su intervalo y no hay ni esos
primeros segundos a 2 s. **Preparado el 3/12** en
`app/parches-proxima-apk/` (no se aplica todavía; su README dice los pasos
al compilar), y `actualizacion` comprueba que trae todo lo del parche de
ahora.

**Archivos.** `app/gps/servicio.js`, `app/App.js` y `pruebas/nativas.js`.

**Pruebas.** `nativas`: con los permisos dados no hay ningún pedido a
Android (con el diálogo simulado que no contesta nunca); la tarea restaurada
queda en la cadencia pedida (10 s); y cada `gps.arrancar` de App.js pasa la
cadencia.

---

## 44. Las contraseñas, sin espacios (H29) (2/12)

**Qué.** El probador: «la contraseña sigue permitiendo espacios y eso puede
confundir». Un espacio no se ve en el campo (el teclado lo agrega solo
después de una palabra) y la clave «bien escrita» no entra.

- **Los campos sacan los espacios al escribir:** los cuatro de la APK
  (ingreso, cambiar la propia, la nueva del cobrador) con `sinEspacios`, el
  ingreso de la web del chofer, y en Despacho el alta y el reseteo; también
  el alta del creador.
- **El servidor rechaza una clave NUEVA con espacios** («La contraseña no
  puede tener espacios»): alta de persona, cambio propio, reseteo del
  cobrador y reseteo de Despacho.
- **El login no se toca en el servidor.** Pero los campos de ingreso ya
  sacan los espacios: si alguna cuenta tiene hoy una clave con espacios, no
  va a poder entrar desde la app ni la web, y Despacho se la tiene que
  resetear. Las claves que genera Despacho no llevan espacios.
- Los ingresos de Despacho y del creador (la clave del panel) no se tocaron.

**Archivos.** `server/index.js`, `app/App.js`, `project/Prototipo.html`,
`project/despacho.html`, `server/creador.html`,
`project/service-worker.js` (v135), `pruebas/perfil.js`,
`pruebas/cuentas.js` y `pruebas/nativas.js`.

**Qué mirar.** La APK lo recibe con `publicar-arreglo.bat` (es JavaScript);
la web y Despacho, con el despliegue.

**Pruebas.** `perfil` y `cuentas`: una clave nueva con espacios, 400.
`nativas`: los cuatro campos de clave de la APK sacan los espacios.

---

## 43. APK 0.3.4: se llama Micros Tempo y arranca con su logo (H1, H3 y H4) (28/11)

**Qué.**
- **H4:** la app se llama **Micros Tempo** (bajo el ícono, en los textos de
  los permisos de Android y en el título de la notificación fija). El paquete
  sigue siendo `com.microstempo.chofer`: se instala encima, sin perder nada.
- **H1 y H3:** el arranque es una sola pantalla azul noche con el logo de
  Micros Tempo, el del flyer, en blanco.
  - La pantalla nativa (la de Android, antes de que corra la app) lleva el
    **reloj** del logo. Android 12 recorta esa imagen en un círculo, así que
    el logotipo entero, que es ancho, no entra. Antes era una imagen
    transparente, pero Android ponía el ícono de la app igual (H1).
  - La presentación (JavaScript) lleva el **logotipo entero**, «micr◷s
    temp◷», y nada más: sin el ícono, sin «MICROS TEMPO» en texto, sin
    «Control de ruta» ni la ruedita de carga.
  - Las dos con el mismo fondo, de día y de noche: `ARRANQUE.fondo` en
    `app/tema.js`, que la suite compara con el de `app.json`. Antes la
    presentación iba con el fondo del tema, y de día saltaba de azul a
    blanco.
- Las imágenes salen de `herramientas/logo-app.js`, que dibuja el SVG del
  flyer con la Poppins del flyer.

**Archivos.** `app/app.json`, `app/assets/arranque-reloj.png`,
`app/assets/logotipo-blanco.png` (y fuera `arranque-vacio.png`),
`app/App.js` (la presentación), `app/tema.js` (`ARRANQUE`),
`app/gps/servicio.js` (el título), `app/nativo.json`,
`herramientas/logo-app.js` y su README, `pruebas/nativas.js` y
`pruebas/actualizacion.js` (el nombre entra en la foto de lo nativo: antes
cambiarlo sin subir la versión no frenaba la publicación).

**Qué mirar.**
- Cómo se ve en el teléfono, sobre todo la pantalla nativa: el tamaño del
  reloj (`imageWidth: 120`) y si MIUI sigue poniendo algo encima.
- La web del chofer (`project/Prototipo.html`) sigue diciendo «Control de
  ruta»: no se tocó, el pedido era la app.
- El manual habla de «Control de ruta» y tiene capturas de la presentación
  vieja.

**Pruebas.** `nativas`: mismo fondo en las dos, la nativa es el reloj y es
cuadrada, la presentación es sólo el logotipo, y el nombre en `app.json`,
los permisos y la notificación.

---

## 42. APK 0.3.4: el GPS a 10 s con la pantalla apagada (H33) y la notificación fija después de un relanzamiento (H35) (27/11)

**Qué.** Con la pantalla apagada la app pide leer el GPS cada 10 s en vez de
cada 3 s. Nunca funcionó: al apagarse la pantalla la app ya está atrás, y
expo-location rechaza cualquier `startLocationUpdatesAsync` con la
notificación fija si la app está atrás (`LocationModule.kt`), también el que
sólo cambia la cadencia de una tarea que YA corre. El GPS se quedaba a 3 s
todo el turno con la pantalla apagada.

El chequeo existe porque Android no deja *arrancar* un servicio en primer
plano desde atrás. Cambiar opciones no arranca nada: `TaskService.registerTask`
con la tarea existente sólo llama a `setOptions`, que vuelve a pedir las
posiciones con el intervalo nuevo, y `maybeStartForegroundService` deja el
servicio como estaba cuando la app está atrás.

1. **Parche a expo-location 19.0.8** (`app/patches/expo-location+19.0.8.patch`):
   el rechazo sigue para arrancar, pero no para una tarea que ya corre
   (`taskHasConsumerOfClass`). Deja en el logcat «COOP-R14: opciones de
   'coop-r14-gps' cambiadas con la app atrás (cada 10000 ms)».
2. **expo-location desde la fuente** (`buildFromSource`): si no, la APK
   lleva el ya compilado y el parche no llega (la lección del bloque 40).
   Ningún otro módulo ya compilado depende de él.
3. **App:** `diagnostico.cadencia` guarda la última cadencia aceptada, y el
   logcat dice «[gps] cadencia 10000 ms» / «3000 ms».
4. **H35, la notificación fija después de un relanzamiento.** Cuando
   Android relanza la app (al quitarle un permiso), expo-task-manager
   restaura la tarea del GPS antes de que exista el módulo de expo-location;
   su marca «la app está adelante» todavía dice que no, y la tarea queda
   SIN la notificación fija. La app veía «ya corre» y no la tocaba: al primer
   Inicio, Android cortaba las posiciones (60 s en el Redmi, 27/11).
   - El parche agrega `AppForegroundedSingleton.alFrente()`: si la marca
     dice que no, le pregunta a Android (`getMyMemoryState`). Sólo
     `IMPORTANCE_FOREGROUND` cuenta (una pantalla de la app adelante); con la
     pantalla apagada o la app atrás, no, aunque el servicio corra. La usan
     los dos chequeos de `startLocationUpdatesAsync` y el arranque de la
     notificación en `LocationTaskConsumer`.
   - `gps.arrancar`: si la tarea ya corre y este JavaScript no vio arrancar
     la notificación fija, se la pide una vez (con el parche, eso sólo
     actualiza las opciones). Al parar, la confirmación se olvida.

**Archivos.** `app/patches/expo-location+19.0.8.patch`, `app/package.json`,
`app/app.json` (0.3.4), `app/nativo.json`, `app/gps/servicio.js`,
`pruebas/actualizacion.js` y `pruebas/nativas.js`.

**Qué mirar.**
- Es nativo: APK 0.3.4. Los teléfonos con la 0.3.3 no reciben lo que se
  publique para la 0.3.4.
- Acá no se compila Android ni Kotlin: la compilación en EAS es la primera
  prueba. El parche entra limpio sobre el paquete original.
- Cuánta batería ahorra no está medido. Leer cada 10 s en vez de 3 s
  despierta menos el GPS, pero Android puede mantener el chip encendido
  igual; el número sale de una prueba larga con la pantalla apagada.
- La notificación fija no actualiza su texto con la app atrás (el servicio
  no se toca): es lo mismo que antes.

**Pruebas.** `actualizacion`: el parche está, cambia el chequeo, le pregunta
a Android, deja el rastro, y expo-location se compila desde la fuente (lo
exige la regla del bloque 40). `nativas`, con la fila real de `servicio.js`:
la tarea restaurada recibe la notificación una vez, no dos, y la vuelve a
pedir después de parar.

---

## 41. Los permisos, al entrar a la app (27/11)

**Qué.** La app pedía la ubicación recién al deslizar SALIR A RUTA, las
notificaciones con la primera brecha, y la batería era un aviso rojo en
ruta. En el teléfono se sentía como que no los pedía (RESULTADOS-TELEFONO,
H34), y el probador prefiere que se pidan apenas se entra.

- Al entrar (con la clave, o al abrir la app con la sesión guardada), una vez
  por persona y apertura: la ubicación (primer plano y después «todo el
  tiempo») y las notificaciones. Al cobrador sólo las notificaciones: no
  manda su ubicación.
- Si Android tiene a la app bajo optimización de batería, un aviso: «Para que
  el GPS no se corte con la pantalla apagada, deja esta app sin
  restricciones de batería», con **Ir a ajustes** y **Después**.
- Salir a ruta los sigue revisando, por si el chofer los quitó. Si desliza
  mientras Android todavía pregunta, `gps.pedirPermisos` responde a los dos
  con el mismo diálogo, en vez de apilar dos.

**Archivos.** `app/App.js`, `app/gps/servicio.js`, `app/notificacion.js` y
`pruebas/nativas.js`.

**Qué mirar.**
- Es JavaScript: llega a la APK 0.3.3 con `publicar-arreglo.bat` (la guardia
  de lo nativo pasa).
- El aviso de la batería sale cada vez que se abre la app con la
  optimización activa. Si molesta, se puede limitar a una vez por día.

**Pruebas.** `nativas`: lo que se pide al entrar y a quién, el aviso de la
batería, y con el código real de `servicio.js` y el diálogo simulado: entrar
y deslizar a la vez abren un solo diálogo (sin la guarda, falla), y un «no»
al entrar no queda pegado al deslizar.

---

## 40. APK 0.3.3: el parche de la 0.3.2 no estaba en la APK (27/11)

**Qué.** La APK 0.3.2 se probó con adb en el Redmi 15C (chofer A, M11111) y
el GPS volvió a quedar mudo al quitar las notificaciones, igual que antes del
parche. El logcat muestra por qué: el parche nunca llegó a la APK.

Expo 54 trae casi todos sus módulos **ya compilados**, dentro de cada paquete
(`node_modules/expo-task-manager/local-maven-repo/…/expo.modules.taskmanager-14.0.9.aar`),
y la APK enlaza ese binario, no el código Java de `node_modules`.
patch-package cambiaba un código que nadie compilaba. Se ve con
`npx expo-modules-autolinking resolve -p android --json`: `expo-task-manager`
aparecía con `publication`, que es «úsalo ya compilado».

El logcat de la 0.3.2 calza con el error sin parchar, al segundo:

| Hora | Qué pasó |
|---|---|
| hasta 06:22:30 | Sano: «[gps] tarea» cada 3 s, 60 lecturas. |
| 06:22:30 | Se quitan las notificaciones; Android mata el proceso. |
| 06:22:37 | Proceso nuevo. Llegan posiciones antes de que el JavaScript esté listo y Expo arranca la app «sin pantalla». |
| 06:22:38,93 | El JavaScript arrancó: Expo lo marca como la app «sin pantalla» que pidió. |
| 06:22:39,05 | La pantalla se anota en Expo («JSI interop was installed»). Ya marcada, y sin el parche, queda en la tabla de las apps sin pantalla. |
| 06:22:40 | El JavaScript recibe las tres que esperaban. |
| 06:22:42,18 | Recibe una más. Es la última. |
| 06:22:42,87 | Dos segundos después de que se vació la cola, Expo «borra la app sin pantalla» (`invalidateAppRecord`) y con ella a la pantalla. No deja rastro en el logcat: la hora sale del código de Expo y de las «Finished task». |
| desde 06:22:44 | «Handling job» cada 2 o 3 s y ningún «[gps] tarea». |
| 06:23:47 | «[gps] mudo: se rearranca». Registrar y borrar la tarea responde (el camino del JavaScript a Expo anda); el de vuelta sigue cortado. |

**El arreglo.**
1. `app/package.json`: `expo.autolinking.android.buildFromSource` con
   `expo-task-manager` y `unimodules-app-loader`. El segundo hace falta
   porque `expo-task-manager`, compilado desde la fuente, lo pide como
   proyecto (`project(':unimodules-app-loader')`), y ese proyecto sólo existe
   si también se compila desde la fuente. Ningún otro módulo ya compilado
   depende de él (revisados los `.pom`), así que no queda duplicado.
2. El parche deja un rastro: **«COOP-R14 parche activo: TaskManager anotado»**
   cada vez que se anota la pantalla, y «COOP-R14: sin TaskManager… el evento
   espera en la cola» si una posición llega y no hay a quién dársela. El
   primero dice con adb, sin adivinar, que la APK trae el parche. El segundo
   es normal en el primer segundo después de un relanzamiento (las
   posiciones llegan antes que el JavaScript); lo que no puede pasar es que
   siga saliendo con la app abierta.
3. `.gitattributes`: los `.patch` van con LF también en Windows, y la huella
   de los parches en `app/nativo.json` ya no depende del fin de línea. Con
   Git para Windows bajando CRLF, la guardia de `publicar-arreglo.bat` se
   habría negado a publicar.

**Archivos.** `app/package.json`, `app/patches/expo-task-manager+14.0.9.patch`,
`app/app.json` (0.3.3), `app/nativo.json`, `app/vigilante.js` (el
comentario), `pruebas/actualizacion.js` y `.gitattributes`.

**Qué mirar.**
- Es nativo: `compilar-app.bat` e instalar. Los teléfonos con la 0.3.2 no
  reciben lo que se publique para la 0.3.3.
- Acá no se puede compilar Android. Lo comprobado: `expo-modules-autolinking`
  (la misma versión 3.0.26 que usa EAS) resuelve los dos módulos desde la
  fuente, y el parche entra limpio sobre el paquete original. La compilación
  en EAS es la primera prueba de que Gradle arma los dos proyectos.
- Con el teléfono conectado: `adb logcat -d | findstr COOP-R14`. Si no sale
  nada después de abrir la app, la APK no trae el parche.

**Pruebas.** `actualizacion`: cada módulo con un parche en `app/patches` se
compila desde la fuente (con el ajuste quitado, falla), también su cargador,
el parche deja el rastro, y el ajuste forma parte de lo nativo.

---

## 39. APK 0.3.2: el parche a expo-task-manager (27/11)

**Qué.** Los dos errores de `expo-task-manager` 14.0.9 que se vieron con adb
(bloques 37 y 38), arreglados en el código nativo con patch-package. Es la
última versión de ese paquete para el SDK 54, y la más nueva publicada (58)
tiene el mismo código: actualizar no lo arreglaba.

1. **El contexto de la aplicación** en `TaskService`: el servicio de tareas
   es uno por proceso y guardaba el contexto del primer JavaScript. Al
   recargar el JavaScript, ese contexto moría y cada `registerTask` reventaba
   (el NullPointerException del Redmi).
2. **La pantalla siempre en la tabla principal** (`setTaskManager`): con la
   arquitectura nueva, la app «sin pantalla» que arranca Expo al relanzarse y
   la de la pantalla son el mismo JavaScript. Anotada como «sin pantalla»,
   Expo la borraba a los 2 s de los primeros eventos y ninguna posición
   volvía a llegar (H8 y H9, cinco rondas). Un JavaScript de verdad sin
   pantalla se borra solo en `onDestroy`.

**Archivos.** `app/patches/expo-task-manager+14.0.9.patch`,
`app/package.json` (`postinstall: patch-package` y la dependencia),
`app/package-lock.json`, `app/app.json` (0.3.2), `app/nativo.json` (ahora
con la huella de los parches) y `pruebas/actualizacion.js` (la foto de lo
nativo incluye `app/patches`).

**Qué mirar.**
- Es nativo: hace falta `compilar-app.bat` e instalar la APK. Los arreglos de
  `publicar-arreglo.bat` van a la versión de la APK (`runtimeVersion`), así
  que los teléfonos con la 0.3.1 ya no reciben lo que se publique después.
- El parche se aplicó con patch-package 8.0.1 sobre el paquete original y se
  comprobó que entra limpio. Lo que no se pudo hacer acá es compilar Android:
  la primera compilación en EAS lo confirma.
- Si Expo publica una versión nueva de `expo-task-manager`, patch-package
  avisa al instalar que el parche no corresponde.
- Lo que sigue: probar con adb que, después de quitar las notificaciones,
  el logcat sigue mostrando «[gps] tarea» y «Finished task».

**Pruebas.** `actualizacion`: el parche está, cambia las dos líneas, se
aplica al instalar y su huella forma parte de lo nativo (cambiarlo sin subir
la versión frena `publicar-arreglo.bat`).

---

## 38. Sin recargas: la del GPS mudo no sirve y rompe el GPS (27/11)

**Qué.** La recarga del JavaScript del bloque 37, probada con adb el 26/11:
anota al JavaScript nuevo, le llega de golpe la cola acumulada (63 eventos,
1893 posiciones) y a los 2 s Expo lo vuelve a borrar (`RESULTADOS-TELEFONO.md`,
«la recarga del JavaScript, probada»). Y en el Redmi, después de una recarga,
arrancar el GPS revienta: «NullPointerException … SharedPreferences.getAll()
on a null object reference». En `expo-task-manager` 14.0.9 el servicio de
tareas es un singleton por proceso (`TaskManagerPackage.mTaskService`, creado
una vez con el contexto del primer JavaScript y guardado en una
`WeakReference`). Al recargar, ese contexto muere y `registerTask` no puede
guardar la tarea.

1. **Fuera la recarga del GPS mudo.** Si sigue mudo después de rearrancar,
   vuelve el aviso al chofer (cerrar la app y apagar la pantalla un minuto),
   que es lo único que lo cura.
2. **Los arreglos publicados se aplican en el próximo arranque en frío**, no
   recargando la app abierta: esa recarga dejaba al chofer sin GPS hasta que
   muriera el proceso, sin que nada lo dijera. `publicar-arreglo.bat` no
   cambia; lo que cambia es que hay que cerrar la app desde recientes y
   abrirla para tomar el arreglo, como ya pedían las guías.

**Lo que falta (APK 0.3.2):** un parche nativo a `expo-task-manager` con
patch-package. Dos cambios: guardar en el `TaskService` el contexto de la
aplicación (que no muere), y anotar siempre el JavaScript de la pantalla en
la tabla normal (en la arquitectura nueva, la «app sin pantalla» y la de la
pantalla son el mismo JavaScript). Necesita compilar una APK.

**Pruebas.** `nativas`: el vigilante avisa y no recarga. `actualizacion`: la
app nunca recarga (antes pedía una sola recarga detrás de `sePuedeAplicar`;
el bloque 37 agregó otra y esta prueba lo habría marcado: el PR #88 se
fusionó sin correr la regresión completa).

---

## 37. El GPS mudo, visto con adb: expo-task-manager pierde a la pantalla (27/11)

**Qué.** Con el teléfono conectado a la PC (`RESULTADOS-TELEFONO.md`, «Con
adb»), se vio que el GPS de Android sí entrega posiciones y que el
`TaskService` de Expo las recibe cada 2 s, pero ningún JavaScript las procesa:
nunca aparece «Finished task». En `expo-task-manager` 14.0.9, si el
JavaScript de la pantalla se anota mientras corre la copia «sin pantalla» que
Expo arranca al relanzarse la app, queda en la tabla de las copias sin
pantalla, y al terminar la copia Expo lo borra. La pantalla solo se anota al
crearse su JavaScript, así que no vuelve a recibir nada hasta que muera el
proceso.

1. **Recargar el JavaScript** (`tocaRecargar`, en `app/vigilante.js`): si el
   GPS sigue mudo después de un rearranque, se llama a `Updates.reloadAsync()`,
   que crea un JavaScript nuevo y lo vuelve a anotar. Como mucho una vez cada
   10 minutos, con la hora guardada en el teléfono antes de recargar (la
   recarga borra la memoria). Si no toca, sale el aviso de siempre.
2. **Rastro en el logcat**: «[gps] tarea: N posiciones», «[gps] rearranque
   N», «[gps] mudo…», «[gps] se recarga el JavaScript» y el arranque sin
   notificación. Salen con la etiqueta ReactNativeJS, y es lo que dice con
   adb si las posiciones llegan al JavaScript.
3. **La contraseña con VER** (H29), del bloque anterior: el campo queda
   siempre de contraseña y lo escrito se muestra en una línea aparte.

**Qué mirar.**
- La recarga es en ruta: la app vuelve sola a la ruta, como con un arreglo
  publicado. La primera recarga llega unos 3 minutos después de que el GPS
  queda mudo (60 s hasta el primer rearranque y 2 minutos hasta el segundo
  intento).
- Si en el momento de la recarga sigue corriendo la copia sin pantalla, la
  pantalla podría volver a caer en la misma tabla. El logcat de la próxima
  prueba lo dice: «[gps] tarea» tiene que seguir apareciendo después de
  «[gps] se recarga el JavaScript».
- El arreglo de fondo es de expo-task-manager. Vale la pena reportarlo y
  revisar si una versión nueva corrige `setTaskManager`.

**Pruebas.** `nativas`: `tocaRecargar` en cuatro casos (nunca recargó, hace
3 min, hace más de 10, hora guardada en el futuro); el vigilante recarga antes
de avisar y guarda la hora antes de recargar; la contraseña queda siempre
tapada.

---

## 36. La causa del GPS mudo: expo-location cree que la app está atrás — `0664507` (26/11)

**Qué.** La cuarta ronda (25/11) mostró en Perfil el error que el bloque 35
dejó a la vista: «Couldn't start the foreground service. Foreground service
cannot be started when the application is in the background». Sale de
expo-location 19.0.8 (`LocationModule.kt`): antes de arrancar con
`foregroundService`, mira `AppForegroundedSingleton.isForegrounded`, una
marca que nace en falso y sólo se prende con `OnActivityEntersForeground`.
Después de que Android mata la app (al quitarle un permiso), al reabrirla la
marca puede quedar apagada con la app en pantalla, y cada arranque, los
rearranques incluidos, se rechaza hasta que la app pase por atrás y vuelva
o el proceso muera. Encaja con H8 y H9 en las cuatro rondas.

1. **Arranque de respaldo** (`empezarLecturas`): rechazado por eso, se
   arranca sin `foregroundService`. Da posiciones con la app en pantalla;
   Android lo corta al apagarla. Queda marcado (`sinPrimerPlano`), la app
   se lo dice al chofer, y al primer `AppState` «active» App.js rearranca
   con la notificación. Necesita el permiso de ubicación «todo el tiempo»;
   sin él, el segundo intento falla y ese error queda en Perfil.
2. **La cadencia** (H33): bajar a 10 s al apagar la pantalla llama a
   `startLocationUpdatesAsync` con la app ya atrás, y expo-location lo
   rechaza siempre. Se tragaba en silencio desde que existe; con la fila
   nueva habría llenado Perfil de errores. Ahora se ignora ese rechazo.
   **El ahorro de batería con la pantalla apagada no está funcionando**:
   el GPS sigue a 3 s.
3. «No arrancó» ya no lo tapa el «corriendo» que viene del registro de la
   tarea; cuando vuelve la notificación fija, se borra el aviso.
4. **La contraseña con VER** (H29) usa `keyboardType="visible-password"`:
   el teclado normal sugería palabras y aprendía la clave.
5. **El Cerrar de Perfil** (H31), con margen y respuesta al apretar.

**Archivos.** `app/gps/servicio.js`, `app/App.js`, `pruebas/nativas.js`.
JavaScript de la app: llega con `publicar-arreglo.bat`.

**Qué mirar.**
- Sin la notificación fija, la brecha en la bandeja no se actualiza y el
  GPS se corta al apagar la pantalla. Es un estado de paso: dura hasta que
  la app pasa por atrás.
- Falta comprobar en el teléfono que el arranque sin notificación de
  verdad entrega posiciones después de la muerte del proceso.
- La cadencia (punto 2) pide otra solución: cambiarla antes de que la app
  pase atrás no se puede detectar con `AppState`, que avisa cuando ya pasó.
- La causa de fondo es de expo-location: la marca debería iniciarse con el
  estado real de la actividad. Vale la pena reportarlo o revisar si una
  versión nueva lo corrige.

**Pruebas.** `nativas`, con la fila real y un Android simulado que
rechaza «por estar atrás»: arranca sin la notificación; al volver al frente,
vuelve a ella; sin el permiso «todo el tiempo», el error queda a la vista; la
cadencia rechazada no deja error; sin la notificación, la cadencia no se
intenta. Y el teclado de la contraseña con VER. Regresión completa: 101 de 102 en verde; la roja es `paneles` (Despacho: C3, texto bajo 12 px, y N4, borrar un tramo), que ya fallaba en `main` desde el #83 y no la toca este bloque.

---

## 35. Lo que dejó la tercera ronda en teléfono — `02c31c0` (24/11)

**Qué.** La tercera ronda (23/11) comprobó en el teléfono los arreglos del
bloque 34, salvo uno: el GPS mudo después de quitar las notificaciones
(H8, H9). El diagnóstico copiado del paso 2.5 decía «Servicio de GPS:
corriendo», con nada enviado hace 412 s.

1. **Rearrancar a la fuerza.** El rearranque del bloque 34 paraba y
   arrancaba preguntándole antes a Android si el servicio ya corría, y
   Android contesta por el registro de la tarea: decía que sí y no se hacía
   nada. `rearrancar` para, borra el registro y arranca de cero, anotando
   cada error sin cortar los pasos siguientes. Si sigue mudo dos minutos
   después, la app le dice al chofer lo único comprobado que lo arregla:
   cerrar la app y dejar la pantalla apagada un minuto.
2. **La fila con plazo.** Cada paso de la fila de arrancar y parar tiene
   20 s. Una llamada nativa que no vuelve dejaba esperando todo lo que se
   pidiera después (parar al cerrar sesión, arrancar al volver a salir),
   hasta que el proceso muriera: es otra explicación posible de por qué
   salir de la cuenta no lo arreglaba y que Android cerrara la app sí.
3. **El GPS por dentro, en Perfil.** «Lecturas del GPS» cuenta lo que
   Android le entrega a la tarea, antes de filtrar; además, las repetidas,
   los rearranques y el último error del servicio. Separa «el servicio no
   da posiciones» de «las da y no salen».
4. **Salir pide dos toques (H25)**, como SALIR DE RUTA: el primero lo
   cambia a «¿SALIR?» por 4 s.
5. **Perfil y Salir, con margen para el dedo (H26)** y más claros al
   apretarlos. Perfil ya se abría al instante: lo que fallaba era el toque
   sobre una palabra de 14 px.
6. **El deslizador vuelve solo al inicio (H27)** un segundo después de
   disparar. Desde la confirmación del relevo la pantalla puede quedarse en
   la puerta, y el botón quedaba pegado en «IR».

**Archivos.** `app/gps/servicio.js`, `app/App.js`, `pruebas/nativas.js`.
Guía nueva: `informes/pruebas-telefono-ronda4.tex` y su PDF. Es todo
JavaScript de la app: llega con `publicar-arreglo.bat`, sin APK y sin tocar
el servidor.

**Qué mirar.**
- La causa de H8 y H9 sigue sin confirmar. Los dos arreglos atacan las dos
  explicaciones que encajan con lo visto; la captura de Perfil de la ronda 4
  dice cuál era, o si era otra.
- Un plazo de 20 s puede cortar un arranque lento de verdad en un teléfono
  muy cargado. Si pasa, el error queda en Perfil y el vigilante lo vuelve
  a intentar.
- Salir con dos toques cambia lo que dicen las guías y el manual: «toca
  Salir» pasa a «toca Salir dos veces».

**Manual.** Salir con dos toques y las líneas nuevas de «EL GPS» en Perfil.

**Pruebas.** `nativas`, con la fila real y Android simulado: arrancar con
Android diciendo «ya corre» no hace nada; rearrancar para y arranca igual;
un rearranque pedido antes de parar no deja el GPS prendido; si parar
falla, se arranca igual y el error queda a la vista; un arranque colgado ya
no bloquea el parar siguiente. Con el servicio anterior la prueba de la
fila no corre (no existe `rearrancar`). Regresión completa en verde: las 102 suites.

---

## 34. Lo que dejó la segunda ronda en teléfono — `ed2f850` (20/11)

**Qué.** Cinco arreglos pedidos por el probador antes de la tercera ronda
(`RESULTADOS-TELEFONO.md`, «Arreglado el 20/11»).

1. **El relevo se confirma al deslizar (H16).** La confirmación «X la está
   manejando Y… ES UN RELEVO» sólo salía al tocar en la lista una combi que
   no era la de hoy. El chofer con una sola combi (no hay lista), y el que
   salía en la de hoy mientras otro la manejaba, la tomaban sin que nada
   preguntara: la Actividad del 20/11 lo registró («tomó la combi que
   manejaba», 7:31). Ahora SALIR A RUTA pide la lista de nuevo (hasta 4 s;
   sin red sale como antes) y, si la de hoy la maneja otro, pregunta. Lo ya
   confirmado en la lista no se pregunta dos veces, salvo que el que maneja
   haya cambiado. La regla está en `app/puerta.js` (`relevoPorConfirmar`) y
   copiada en `project/Prototipo.html`.
2. **Salir para el GPS antes del «fuera» (H11, H12).** Al salir de ruta y al
   cerrar sesión, la app declaraba «fuera» y recién después paraba el GPS.
   En ese hueco la tarea de fondo podía mandar un lote con posiciones nuevas
   y «ruta» o «ausente» pegado, y el servidor lo tomaba (sólo descarta lo
   tomado antes del «fuera»): la combi volvía al mapa y quedaba en SIN SEÑAL
   o AUSENTE con la sesión cerrada. Reproducido en un servidor local. Ahora
   se para primero. Y el servidor, al cerrarse la **última** sesión de un
   chofer, lo baja de su combi (`bajarDeSuCombi`): cubre a las APK ya
   repartidas y al «fuera» que se pierde sin red.
3. **El GPS mudo (H8, H9; causa probable, no confirmada).** El vigilante le
   pregunta a Android si el servicio corre, y Android contesta por el
   registro de la tarea, que sobrevive a que el servicio muera (pasa cuando
   Android mata la app al quitarle un permiso). Ahora, si en un minuto con la
   app adelante no llega ninguna lectura, se para y se arranca de nuevo, como
   mucho cada dos minutos (`app/vigilante.js`).
4. **Un solo texto de sesión cerrada (H19, H24).** «Sesión inválida o
   expirada», «Sesión cerrada» y «Tu sesión terminó…» salen como «Tu sesión
   ya no vale: entra de nuevo».
5. **El nombre del que maneja, más fuerte** en la lista (H21), APK y web.

**Archivos.** `app/App.js`, `app/puerta.js`, `app/vigilante.js` (nuevo),
`project/Prototipo.html`, `project/service-worker.js` (`CACHE_NAME` v132),
`server/index.js`. Planilla nueva: `PRUEBAS-TELEFONO-RONDA-3.md`.

**Qué mirar.**
- El relevo pide la lista al deslizar: con mala señal, deslizar puede tardar
  hasta 4 s en responder. Si en la calle molesta, se baja ese plazo.
- `bajarDeSuCombi` no toca la combi si al chofer le queda otra sesión
  abierta: el otro teléfono puede ser el que maneja. Con dos sesiones del
  mismo chofer (H15) el problema sigue.
- El rearranque del GPS mudo es un remedio para una causa que no se vio en
  el teléfono. Si la ronda 3 lo vuelve a mostrar, la captura de Perfil
  («EL GPS») dice si fue esto.
- Es todo JavaScript y servidor: llega con el despliegue y
  `publicar-arreglo.bat`, sin APK.

**Manual.** La confirmación del relevo con una sola combi es nueva; el
manual describe la de la lista. Pendiente, junto con las capturas de la APK.

**Pruebas.** `vigia-puerta`: la regla del relevo en ocho casos, la misma en
la web, y que el deslizador (APK y web) pasa por ella. `nativas`: el orden
GPS → «fuera» al salir de ruta y al cerrar sesión (las dos fallan con el
código anterior), el GPS mudo en siete casos, el texto único de sesión.
`presencia`: cerrar la última sesión baja la combi, cerrar una de dos no
(falla con el servidor anterior). Regresión completa en verde: las 102 suites.

---

## 33. Entrar a la ruta a 20 m, no a 300 — `4c4d971` (20/11)

**Qué.** La combi que declaró «en ruta» entra a la cadena de brechas cuando
una posición cae a **20 m** o menos del trazado (`ENTRADA_M`). Antes entraba
con el umbral del desvío de la ruta, 300 m.

**Por qué.** Pruebas en teléfono (`RESULTADOS-TELEFONO.md`, H22): el chofer
salió a ruta a una cuadra del paradero inicial y entró a la cadena de
frente, con brecha, sin haberse movido. «TU COMBI VA HACIA LA RUTA» no llegó
a verse, y para probarlo había que alejarse cinco cuadras. Lo pidió el
probador: «50 metros es mucho, 300 metros es demasiado».

**Lo que no cambia.** El aviso de **fuera de ruta** sigue en 300 m por ruta y
sostenido: es lo que dicen el manual y `VALOR.md`, y bajarlo a 20 m marcaría
cada cambio de carril. Tampoco cambia «ausente en marcha», que sigue con el
umbral del desvío. Y una vez adentro la combi se queda: el radio corto
decide cuándo entra, no la saca.

**Archivos.** `server/index.js` (la constante y la confirmación de
presencia), `README.md` y `PROTOCOLO.md` (ya no dicen «el umbral del
desvío»), `PRUEBAS-TELEFONO-RONDA-2.md` (el caso 1 pide una cuadra, no
cinco). Es sólo del servidor: no hace falta APK nueva.

**Qué mirar.**
- **El trazado tiene que estar bien dibujado.** Con 300 m daba igual; con
  20 m, un tramo cargado a 30 m de la calle real deja a todas las combis en
  «YENDO A LA RUTA» en ese tramo hasta que pisen otro que sí coincida.
- **El GPS de un teléfono barato** puede dar 20 o 30 m de error entre
  edificios. Alcanza con **una** posición adentro y llegan cada 3 s, así que
  en la práctica entra, pero puede tardar unos segundos más que antes. Si en
  la calle tarda, `ENTRADA_M` se sube sin tocar el código (variable de
  entorno).
- No se probó en la calle todavía: es el caso 1 de la planilla.

**Manual.** No decía la distancia; no cambia.

**Pruebas.** `presencia`: a 100 m y a 40 m del trazado sigue yendo, sin
brecha y sin quedar marcado fuera de ruta; sobre el trazado entra. Con
`ENTRADA_M=300` esas tres comprobaciones fallan (comprobado). Regresión
completa en verde: las 102 suites.

---

## 32. La APK no compilaba: la imagen de arranque — 17/11

**Qué.** El primer build en dos meses (perfil `prueba`) falló en la nube de
Expo, en `:app:processReleaseResources`:
`resource drawable/splashscreen_logo ... not found`. El JavaScript estaba
bien (Metro armó los 803 módulos dentro del mismo build).

**Por qué.** El 10/9 la cooperativa eligió una pantalla nativa de arranque
**lisa**, sin ícono, y el plugin `expo-splash-screen` quedó sin `image`.
Con el SDK 54 el tema nativo apunta **siempre** a `@drawable/splashscreen_logo`,
y sin imagen ese recurso no se genera. Reproducido aquí con
`expo prebuild` (sin SDK de Android): `styles.xml` lo nombra y no existe.

**Arreglo.** `app/assets/arranque-vacio.png`, transparente entera, como
`image` del plugin. `prebuild` genera los cinco `splashscreen_logo.png` y
todos sus píxeles quedan en `#0A1A2E`, el mismo fondo: la pantalla sigue
lisa, como se eligió. Es nativo, así que la versión pasa a **0.3.1** y
`app/nativo.json` se anotó (la guardia de `publicar-arreglo.bat` lo
exigía, y lo detectó).

**Pruebas.** `nativas`: el plugin tiene `image`, y esa imagen es
transparente entera (se lee el PNG a mano; con una opaca la prueba falla,
comprobado). La de «APK de la revisión» acepta 0.3.0 o más. Regresión completa.

**Mirar.** Lo que no se puede ver sin teléfono: que la pantalla de arranque
se vea lisa en el aparato. Va en la planilla de pruebas.

---

## 31. La octava revisión (ChatGPT), sobre `bd3498b` — 17/11

**Qué.** Una omisión en `subirAhora`, con dos caminos, los dos ciertos.
- **Éxito**: después de leer la presencia del disco (para decidir si se
  publica la brecha), no se miraba la generación. Una corrida de A le
  ponía su brecha en la bandeja a B y atendía un «grabar» de Despacho.
- **Excepción de red**: `guardarSiSigue` protegía la cola, pero
  `anotarFallo` y `notificarSinSenal` no: B recibía «sin red» y «SIN
  SEÑAL» con su GPS andando.
`mia()` pasó a definirse fuera del `try` y se mira en los dos.

**Pruebas.** `nativas`: **`servicio.js` entero**, con lo de Expo simulado y
un servidor (XHR) y un disco diferidos; dos controles positivos (sin cambio
de sesión, sí se publica) y las dos secuencias. Se comprobó que fallan con
el código de `bd3498b`. La regresión completa.

**Mirar.** ChatGPT y nosotros coincidimos: con esto se cierra el inventario
y lo que sigue es el teléfono.

---

## 30. La séptima revisión (ChatGPT), sobre `f599eab` — 17/11

**Qué.** Dos límites de las correcciones anteriores, los dos ciertos (el
segundo, más amplio de lo que decía el informe).
- **B podía perder su sesión guardada durante la limpieza de A**: B
  guardaba su sesión y recién después empezaba su generación, así que la
  limpieza de A todavía se creía dueña. Ahora el ingreso llama a
  `empezarSesion()` ANTES de guardar, y todas las escrituras de la sesión y
  la presencia guardadas van por `guardarClave` (una fila): un borrado de A
  que ya empezó termina antes del guardado de B.
- **Una corrida vieja de la tarea borraba la bandeja de B**: después del
  POST de la ausencia larga y del de «volvió solo» se escribía el
  diagnóstico, se vaciaba la cola y se limpiaban las notificaciones sin
  mirar la generación. Ahora `subirAhora` mira `mia()` después de cada
  espera, también en la rama de error del POST /gps (la del 401, que borra
  la sesión guardada) y al leer el disco.

**Pruebas.** `nativas`: la fila de claves ejecutada con el disco diferido;
de texto, el orden del ingreso y los chequeos después de cada espera en la
tarea. La regresión completa.

---

## 29. La sexta revisión (ChatGPT), sobre `7e000ba` — 17/11

**Qué.** Cinco puntos, los cinco ciertos. El patrón: la fila ordena las
operaciones, pero también hay que mirar que quien las pidió siga siendo
dueño de la sesión.
- **La limpieza del `authError`** mostraba el ingreso antes de terminar de
  borrar; si entraba otro y salía a ruta, le borraba el token y le paraba
  el GPS. Ahora mira la generación después de cada espera.
- **Las paradas de la tarea de fondo** llevan la `generacion` de la sesión
  que las decidió (la que `subirAhora` ya capturaba): una parada de A que
  llega después de esperar al servidor no detiene el GPS de B.
- **El vigilante** vuelve a mirar el relevo (`detenidoPor`) y la sesión
  rechazada después de preguntar si el GPS corre.
- **`limpiarNotificacion()`** pide el apagado del vigía antes de su primera
  espera: una limpieza vieja ya no cancela la vigilancia nueva.
- **`notificarGrabacionPedida()`**, el único que publicaba por fuera, va por
  la fila de la bandeja, y la limpieza también retira su aviso.

**Pruebas.** `nativas`: ejecutables (parada vieja, cruce de filas, aviso de
grabación) y de texto (authError, vigilante). La regresión completa.

**Mirar.** Con esto ChatGPT propone cerrar el inventario de carreras y
pasar al teléfono. De acuerdo.

---

## 28. La quinta revisión (ChatGPT), sobre `476e0ef` — 17/11

**Qué.** Cuatro carreras más, las cuatro ciertas.
- **La tarea de fondo se saltaba la fila del GPS**: sus seis paradas
  (relevo, sesión rechazada, ausente mucho tiempo, sin sesión, volvió solo
  sin pisar el trazado) llamaban a `stopLocationUpdatesAsync` directo. Un
  `cambiarCadencia` en vuelo volvía a encender el GPS con el diagnóstico
  diciendo «detenido». Ahora pasan por `pararDesdeLaTarea(motivo)`, en la
  misma fila y contando como pedido de parar.
- **Una respuesta de combis de la sesión anterior tocaba la siguiente**:
  `misCombis`, `elegirCombi` y `pedirMarca` miran la generación que las
  originó antes de aplicarse; el cliente tiene su propia época de sesión y
  `elegirCombi` no reescribe una sesión que ya no es la suya.
- **La brecha volvía a la bandeja después de limpiarla**: publicar
  (`notificarBrecha`, `notificarSinSenal`, `notificarSinRol`) y limpiar van
  en una fila; lo pedido antes de una limpieza ya no publica.
- **La limpieza de un vigía viejo borraba el nuevo**: el vigía va en fila
  y ya no cancela tarde por el identificador compartido.

**Pruebas.** `nativas`: cada secuencia del informe con el código real y lo
nativo diferido, y el `crearCliente` real con un `fetch` diferido (A elige
combi, sale, entra B). La regresión completa.

---

## 27. La cuarta revisión (ChatGPT), sobre `af07bce` — 17/11

**Qué.** Cuatro carreras de cancelación, las cuatro ciertas. Un commit,
`a095a98`, porque las pruebas cubren las tres piezas a la vez.
- **Retomar un turno** no se cortaba si la sesión moría mientras Android
  preguntaba los permisos: ahora mira la generación de sesión después de
  cada espera.
- **Generación de sesión** (`empezarSesion`, `terminarSesion`): cambia sólo
  al empezar y al terminar (Salir, `authError`, sesión rechazada), nunca con
  las actualizaciones de la sesión (central, combi). Reemplaza al efecto
  `[sesion]`, que reabría el cierre a mitad de «Salir».
- **El GPS en fila** (`app/gps/servicio.js`): `arrancar`, `parar` y
  `cambiarCadencia` corren de a una; un arranque o una cadencia pedidos
  antes de un `parar` no corren.
- **El aviso de GPS detenido** tiene época: apagarlo invalida la
  programación que estaba a mitad.

**Pruebas.** `nativas`: el código real con lo nativo simulado y diferido;
cada secuencia del informe de ChatGPT, más «parar y después arrancar»
(manda el último) y «cadencia antes de parar». La regresión completa.

**Mirar.** Lo de siempre: nada corrió en un teléfono, y esta vez lo que se
tocó es justo lo que sólo se ve en uno (Android con respuestas lentas).

---

## 26. La tercera revisión (ChatGPT), sobre `cce5614` — 17/11

**Qué.** Cuatro puntos, los cuatro ciertos al verificarlos. Dos tocaban el
GPS.
- **Salir a ruta sin permisos abría el turno** (`7b05dce`): se declaraba
  «ruta» antes de pedir los permisos, así que el servidor abría el turno y
  le sacaba el mando al chofer anterior aunque el teléfono no pudiera
  mandar posición. Ahora los permisos van primero (también al retomar un
  turno guardado); sin ellos, a la puerta y se dice.
- **El AUSENTE pendiente arrancaba el GPS al cerrar sesión** (`7b05dce`):
  vencía mientras «Salir» esperaba al servidor. Ahora «Salir» prende
  `cerrando` lo primero y cada cambio de presencia lleva su época; uno
  viejo se corta después de cada espera. Un relevo cancela el pendiente.
- **El cobrador confundía «no sé» con «no está»** (`4016406`): «ESPERANDO
  LA RUTA» sin datos todavía; «NO VEO A TU COMBI» neutral cuando no aparece
  (el servidor la olvida a los ~3 min de silencio, así que no aparecer no
  prueba que terminó); sin conexión, el último aviso no se muestra como
  actual.
- **El permiso de notificaciones revocado no se notaba** (`d2c5113`):
  `preparado` quedaba en true para siempre. El canal y el permiso son ahora
  cosas separadas; el permiso se mira cada minuto y al volver a primer
  plano.

**Pruebas.** `nativas`: el `cambiarPresencia` real con lo de afuera
simulado (sin permisos no declara; permisos primero; cerrando no hace
nada; AUSENTE ya empezado no arranca el GPS; uno viejo se corta) y el
permiso concedido → revocado → concedido. `hud`: esperando y no aparece.
La regresión completa.

**Mirar.** Lo mismo: nada de esto corrió en un teléfono.

---

## 25. La segunda revisión (ChatGPT), sobre la rama del PR — 17/11

**Qué.** ChatGPT revisó la rama en `a0204d1`: dos fallas de comportamiento
y cuatro ajustes del manual. Se verificaron contra el código: las seis eran
ciertas. Además, la de AUSENTE se resolvió en la app y no en el manual.
- **El cobrador veía brechas que no eran de su combi** (`6b656eb`): con su
  combi ausente, yendo o fuera de ruta decía «Eres la única unidad en
  ruta»; con su chofer sin señal, culpaba al vecino. Ahora dice qué le pasa
  a SU combi (`estadoDeMiCombi` y `avisoDeMiCombi` en `app/hud.js`).
- **El permiso de notificaciones dado después no se notaba** (`bc0e846`):
  quedaba «negado» hasta reiniciar la app. Ahora se vuelve a mirar, sin
  preguntar, cada minuto y al volver a primer plano.
- **AUSENTE en la APK, con DESHACER de 5 s** (`edd9d54`), como la web.
- **El manual**: los permisos de ubicación se piden al salir a ruta y hacen
  falta los dos, con qué hacer si se negaron; la batería «puede limitar» (no
  «corta a los minutos»); «DESPACHO VIO TU SOS» al volver, dentro de las 2 h
  del SOS; la frase vieja de «NO SALIÓ» en Problemas frecuentes; lo que ve
  el cobrador cuando su combi no está en la cadena.

**Mirar.** Nada de esto corrió en un teléfono: cobrador, notificaciones y
DESHACER de AUSENTE se probaron con la lógica real y Android simulado.

**Pruebas.** `hud` (seis casos de la combi del cobrador), `nativas` (la
secuencia del permiso con `notificacion.js` ejecutado, el DESHACER), y la
regresión completa.

---

## 24. La revisión del manual (ChatGPT), verificada contra el código — 17/11

**Qué.** Una revisión del manual hecha con ChatGPT contra `main` (`1afe6a67`)
marcó nueve diferencias entre el manual y el código. Se verificaron una por
una contra esta rama: las nueve eran ciertas. Tres eran del **código** y se
arreglaron; las otras, del texto del manual.
- **La APK encerraba al cobrador en la puerta** (`c05abd3`): está siempre
  «fuera», así que no veía brechas ni mapa, aunque la puerta le prometía
  «el chat, el mapa y el SOS». Ahora ve el HUD de su combi, de acompañante,
  sin los botones del turno.
- **Un turno de hace 20 días no se podía encontrar para corregirlo**
  (`c6330a2`): se corrige hasta 31 días atrás, pero la pantalla llegaba a una
  semana y la lista a 8 días. Ahora «Otro día» elige la fecha; el día suelto
  llega a 31 días. Un día fuera de la ventana sale vacío (antes devolvía el
  último mes entero).
- **«SOS NO SALIÓ» decía «Sin internet»** ante cualquier falla (`f20f91e`):
  ahora «No se pudo confirmar que llegó (sin internet, o el servidor no
  respondió)», en la web, la APK y el SMS.
- **El manual**: el chat y sus fotos (30 días, y un tope de 1500 fotos y
  1500 notas por cooperativa), las 150 posiciones que guarda la APK sin
  señal (unos 25 min), «Otro día» en Turnos, qué gerencia corrige la
  empresa (sólo la de toda la cooperativa), los SOS sin atender que vuelven
  al reabrir (24 h), el cumplimiento (sobre las vueltas con brecha medida),
  la suspensión (las sesiones abiertas caen en menos de un minuto) y el
  cobrador en la APK.

**Mirar.**
- **El cobrador en la APK** salió de una lectura del código: no corrió en
  un teléfono. Mirarlo con una cuenta de cobrador antes de repartir.
- `server/index.js`: `/admin/shifts` con `hasta` acepta 31 días atrás
  (`CORRECCION_DIAS`); sin `hasta`, sigue el tope de 8.

**Pruebas.** `nativas` (el cobrador), `correccion-horas` (cinco aserciones
nuevas: el turno de hace 20 días, la lista abierta, el día de hace 40, y la
pantalla), `sos-sin-red`, `sintaxis` y la regresión completa.

---

## 58. Emergencias a la mano, ritmo de la ruta, velocidad y caja negra (22/12)

**Qué.**
- **Teléfonos de emergencia** al lado del «?»: 105, 106 y 116, la central y el
  serenazgo que cargue la gerencia (Gestión → Empresa).
- **Ritmo de la ruta** (Gestión): la vuelta según la hora de salida, el
  recorrido entero en pedazos de 200 m por hora, y dónde se pierde más tiempo,
  con las detenciones de 15 s a 3 min. Son sumas sin combi ni persona.
- **Velocidad**: el chofer ve en su Perfil sus excesos sostenidos y su
  velocidad por kilómetro. Una velocidad que el aparato no dio viaja `null`.
- **Caja negra**, apagada de fábrica: 72 horas de detalle; un SOS o la gerencia
  congelan 30 min antes y 10 después. Sólo de quien marcó esa casilla.
- **Legales**: consentimiento y política versión 2026-12-22, contrato con la
  cláusula de la caja negra y los pedidos de la autoridad, y seis preguntas
  nuevas para el abogado.

**Archivos.** `server/ritmo.js`, `server/velocidad.js`, `server/index.js`,
`project/despacho.html`, `app/App.js`, `app/hojas.js`, `app/iconos.js`,
`app/gps/servicio.js`, `project/realtime.js`, `legal/`, `server/privacidad.html`,
`server/consentimiento.html`.

**Mirar.**
- La gerencia **no ve** los excesos de cada chofer. Es una decisión, no un
  olvido: hay que confirmarla con el abogado.
- Todos los que firmaron la versión anterior vuelven a figurar como pendientes.
- Con 30 combis a una posición cada 5 s, el detalle ronda los 800 000 renglones:
  vigilar el disco del volumen el primer mes.
- La app web del chofer no tiene el botón de emergencias ni «Tu velocidad».

**Pruebas.** `ritmo` y `caja` (nuevas); `sos-sin-red` ampliada. **Manual:** no.

## 59. El reloj marcador suena (23/12)

**Qué.** Clic al apoyar el dedo y una cuerda que se carga mientras se mantiene
(0,7 s; si se suelta, se corta), golpe cuando la tarjeta entra y crac al
sellar. El crac sale sólo con la salida declarada: si algo la impide, no se
oye. Suenan en modo «Sonido»; en «Zumbido» y «Apagado», no.

**Archivos.** `app/sonidos.js`, `app/reloj.js`, `herramientas/sonidos.js`,
`app/assets/sonidos/reloj-*.wav`.

**Mirar.** En el teléfono: que el clic salga junto con el dedo y que se oiga
con el motor prendido. Va por el volumen multimedia.

**Pruebas.** `sonidos` ampliada. **Manual:** no.

## 60. El reloj que no se oía, y la batería directo (23/12). APK 0.3.7

**Qué.**
- **El reloj no sonó en el teléfono.** Los tres archivos sí van en la APK
  (comprobado con `expo export:embed`). Se encontraron dos diferencias con los
  avisos, que sí se oyeron, y se arreglaron las dos: tenía entre 10 y 16 dB
  menos de energía (una punta corta y casi nada detrás), e iba con otro modo de
  audio (`mixWithOthers`). **La causa no está confirmada en un teléfono**:
  también daría eso el volumen de la música en cero o el modo Zumbido.
- **Perfil → Avisos en ruta → «Reloj marcador»** toca la secuencia y dice si el
  teléfono la tocó o qué falló. Antes el error se callaba.
- **«Ir a ajustes» de la batería abre la pantalla de batería de la app**, no
  la ficha: la de Xiaomi en Xiaomi, Redmi y Poco; la de Android en los demás; y
  si ninguna existe, la ficha y la lista, como antes.

**Pide APK nueva (0.3.7)**: abrir esas pantallas usa `expo-intent-launcher`,
que es nativo.

**Archivos.** `app/bateria.js` (nuevo), `app/App.js`, `app/hojas.js`,
`app/sonidos.js`, `herramientas/sonidos.js`, `app/package.json`, `app/app.json`, `app/nativo.json`.

**Mirar.** Las dos pantallas de batería no son direcciones públicas de Android:
cada marca puede cambiarlas. Hay que verlo en el Poco y en el Redmi.

**Pruebas.** `sonidos` y `nativas` ampliadas. **Manual:** no.

## 61. La web al día, Google Play y el primer grupo (23/12). App 0.3.8

**Qué.**
- **La web del chofer** tiene los teléfonos de emergencia (en la puerta y en
  las tres páginas de ruta) y «Tu velocidad» (en la puerta, si la cooperativa
  la mide y la persona lo aceptó). Los mismos textos de la app.
- **App 0.3.8, solo permisos**: bloqueados la galería, el almacenamiento,
  «mostrar sobre otras apps» y la reproducción de medios en primer plano. Los
  sumaban las librerías. **Es nativo: los teléfonos con la 0.3.7 dejan de
  recibir arreglos hasta instalar la nueva.**
- **La política de privacidad** dice «Micros Tempo (control de ruta)», como la
  tienda. El consentimiento y el contrato siguen diciendo «Control de ruta»:
  cambiarlos es una versión nueva para firmar, mejor junto con lo que pida el
  abogado.
- **`PLAYSTORE.md`** reescrito para la app de hoy, con los textos para copiar.
  **`PILOTO.md`**, nuevo: el grupo de choferes. **`tienda/`**: el ícono y el
  gráfico de la ficha.
- **El manual**, al día con los bloques 56 a 61.

**Mirar.** `app.microstempo.com` tiene que responder antes de compilar para
Play: la app nace apuntando ahí.

**Pruebas.** `web-hojas` (nueva); `app-auditoria` ahora mira los permisos en
`app.json`. **Manual:** sí.

## 62. La central: todas las rutas en una pantalla (24/12)

**Qué.** Un portal nuevo en `/central` para el equipo. Antes no existía: el
creador lista cooperativas, Despacho mira la suya, y nadie veía las veinte
rutas juntas ni tenía dónde contar cómo estuvo el día.
- **Hoy**: cuántas rutas trabajan, qué necesita atención (SOS sin atender,
  ruta sin señal, ruta que no salió, combis sin nadie en Despacho, uso que
  baja, puesta en marcha a medias, avisos sin leer, asuntos vencidos).
- **Rutas**, con 28 días de historia. **Partes del día**, con los números del
  sistema congelados al lado. **Asuntos** con dueño y decisión de dirección.
  **Cooperativas** (etapa, contactos, bitácora). **Mensajes**.
- **Cuentas propias** en el panel del creador, pestaña EQUIPO. Dos roles.
- **Despacho** puede responder un aviso desde el cartel.
- **`.github/workflows/pruebas.yml`**: las suites con navegador en cada rama.

**El diseño** se rehízo con las piezas de Despacho: el primero parecía de otra
empresa.

**La revisión** antes de pasarlo a `main` (24/12), todo con su prueba:

| Qué pasaba | Cómo quedó |
| --- | --- |
| Cuatro librerías del servidor con fallas conocidas (`ws`, `body-parser`, `qs`, `proxy-addr`). Venían de antes | Versiones corregidas, `npm audit` en cero |
| Un login malformado dejaba el pedido colgado, sin contar el intento | Se contesta y se cuenta |
| Se podía probar una cuenta desde muchas direcciones, y entrar con otra propia borraba los fallos | Tope por cuenta sumando todas. Los bloqueos quedan en la auditoría |
| Aceptaba `12345678` y las claves de la demostración, que son públicas | Se rechazan. La demo inventa las suyas en cada corrida |
| El equipo, escribiendo mucho, le borraba al creador su auditoría | Bolsas separadas, y editar sin cambiar nada no anota |
| El parte de anoche mandado a las 00:05 caía en hoy, y el de hoy lo pisaba | Queda en su día. Hasta el mediodía |
| «Marcar leído» valía aunque lo hubieran corregido mientras tanto | Avisa y muestra la versión nueva |
| Si se apagaba la cuenta de quien llevaba una cooperativa, nadie informaba de ella. Lo mismo al reactivar una suspendida | Vuelve sola a los partes |
| Reintentar tras un corte duplicaba notas, asuntos y la respuesta de Despacho | La misma clave no se hace dos veces, ni con un reinicio en el medio |

**Mirar.** Después de desplegar: crear tu cuenta con rol Dirección, crear las
de tu equipo y repartir las cooperativas. Hasta que las repartas, a cada
uno el parte le pide todas.

**La base.** Once tablas nuevas, todas `central_*` con `CREATE TABLE IF NOT
EXISTS`. No toca ninguna de las que ya había: volver a la versión anterior no
necesita nada.

**Lo que falta decidir.** Cobranzas y tarifas no están. Los contactos de las
cooperativas son datos personales: entran en la política cuando se use.

**Pruebas.** `central`, `central-ui` (nuevas); `contraste`, `paneles` y
`sintaxis` miran también `central.html`. **Manual:** sí, falta compilar el PDF
con las capturas nuevas.

## 63. Dónde se queda sin señal cada ruta (28/12)

**Qué.** Una sección nueva en la central, **Señal**. El servidor ya anotaba cada
corte y solo se veía en Despacho, de a una cooperativa y en franjas de 5 %.
- La lista de rutas: minutos sin señal por combi al día, cortes de red, tramos
  que se repiten y cortes sin confirmar.
- Cada ruta: el recorrido en el mapa con los tramos en ámbar, y la tabla con
  cuántas veces, a cuántas combis, qué parte de las pasadas y cuánto dura.
- Las reglas de qué cuenta están en `server/senal.js`, y en el README.

**Un error que tapaba lo que se quería ver.** Un corte de 30 a 60 s se cerraba
con una posición de la propia cola, que todavía contaba como «fresca»: quedaba
de pocos segundos y con cero datos recuperados, o sea como teléfono apagado.
Ahora esas se cuentan y lo cierra la siguiente (`server/index.js`, donde se
cierra el hueco). Cambia también lo que ven Despacho y el gerente: menos
«sin datos después». **Lo anotado antes de este cambio queda como estaba**: las
primeras cuatro semanas van a mostrar cortes de red de menos.

**La regla del portal se afinó.** Decía que nada trae un lugar. Ahora *Señal*
trae coordenadas, y todas son del trazado: tramos de 200 m, de cuatro semanas
juntas y de tres combis para arriba. La suite `central` comprueba que ningún
punto sea de una combi y que no salga la hora de ningún corte.

**Mirar.** Lo que no puede distinguir: el operador (el bloque 64 lo guarda, y
mostrarlo es PENDIENTES 4.25), y un
ahorro de batería que demora el envío, que se ve igual que la red. Por eso se
pide que se repita en tres combis. La web del chofer no guarda cola: sus cortes
van siempre a «sin confirmar». El porcentaje de pasadas sale del ritmo, que
mide desde el 19/12: hasta juntar una semana entera dice «juntando datos».

**La base.** Nada nuevo: lee `huecos` y `ritmo`.

**Pruebas.** `senal-calle` (nueva); `huecos`, `central` y `central-ui` crecieron.
**Manual:** `manual.tex` sí; falta compilar el PDF, junto con lo del bloque 62.

## 64. Con qué operador se corta la señal (28/12). App 0.3.9

**Por qué.** Los choferes usan varios operadores: una calle puede fallar con
uno y andar con otro, y hasta ahora el corte no decía con cuál.

**Qué.**
- **La app 0.3.9** manda, junto con la batería, si está con datos o con wifi y
  el operador del chip de datos (`app/red.js`). No le pregunta nada al chofer:
  Android lo deja leer sin permiso. **Es nativo** (`expo-cellular` y
  `expo-network`): pide APK nueva, y los teléfonos con una anterior dejan de
  recibir arreglos hasta instalarla.
- **El servidor** lo guarda con cada corte (`huecos.red`, `huecos.operador`).
  Se guarda el código, no el nombre, que cada operador escribe como quiere. Con
  wifi no se anota ninguno. Sale en `GET /admin/huecos`, en la planilla de
  señal y en «Bajar todos sus datos». **La central todavía no lo muestra**
  (PENDIENTES 4.25).
- **Los legales**, porque decían que nada de esto se guardaba: política y
  consentimiento **versión 2026-12-28**, contrato, expediente del abogado y
  `PLAYSTORE.md`. **Quien firmó una versión anterior vuelve a aparecer como
  pendiente**; la app no se le bloquea y su caja negra sigue como la dejó.

**Mirar.** Qué chip contesta Android con dos puestos sólo se ve en un
teléfono: el paso está en `TAREAS-FUERA-DEL-CODIGO.md` §0. Lo que no puede
saber, en `LIMITACIONES.md`.

**La base.** Dos columnas nuevas en `huecos`, vacías en los cortes de antes.
Volver a la versión anterior no necesita nada.

**Pruebas.** `red` (nueva); `huecos`, `nativas`. **Manual:** sí, la versión
del consentimiento en `manual.tex`; falta compilar el PDF.

## 65. La página comercial, de nuevo (28/12)

**Por qué.** Karma pidió mejorarla. Prometía cosas que nadie midió y mostraba
el sistema con un teléfono dibujado y una lista. La primera versión repetía el
flyer, y Karma la rechazó: pidió otro ángulo, con ilustraciones propias.

**Qué.**
- **La portada** es una ciudad isométrica con su feria y tres combis de la 18A,
  con los minutos entre ellas. La misma idea del flyer, desde otro ángulo.
- **El chofer:** la ruta en perspectiva, con las combis vistas desde arriba, al
  lado de su pantalla. Los minutos son los mismos en la portada, en la ruta y
  en la captura.
- **La central:** Despacho dibujado en HTML con sus piezas, en un día normal, y
  cuatro tarjetas planas: el SOS, el desvío, el canal y los recorridos por día.
- **Las vueltas, los tres pasos y cuatro preguntas** que se abren al tocarlas.
- **Los dibujos** salen de un guion (`server/landing/fuente/ciudad.py`). Viajan
  comprimidos: el celular baja menos que con la foto del flyer.
- **El texto** dice lo que está construido. Salieron «Más pasajeros», «Menos
  accidentes», el mapa sin señal, la fracción de los datos y «probado con
  combis de verdad» (`VALOR.md` §4, `PILOTO.md`).
- **El contacto** es el correo: el botón lo abre con lo que hace falta para
  responder, y la dirección se selecciona de un toque, para el celular que no
  tiene app de correo.
- **WhatsApp está listo y apagado.** Se prende con una variable en Railway:
  `WHATSAPP_VENTAS`, con el 51 adelante. Sin ella, el botón no existe.
- **«Ya soy cliente» va a `app.microstempo.com`.** Desde `www` abría Despacho
  en ese mismo dominio, y ahí el mapa sale vacío: Geoapify autoriza solo a
  `app` y a Railway.
- **El enlace pegado en WhatsApp** muestra título e imagen.

**Mirar.** El eslogan del flyer impreso todavía promete pasajeros y accidentes.

**Archivos.** `server/landing.html`, `server/landing/`, `server/index.js`,
`DOMINIO.md`.

**Pruebas.** `landing-ui` (nueva), `paneles`. **Manual:** no.

## 66. Empresas de transporte, ya no cooperativas (28/12)

**Por qué.** Pedido de Karma: a los clientes se les dice «empresas de
transporte».

**Qué.**
- **Todo lo que lee una persona:** la landing (con el correo y el mensaje de
  WhatsApp), la app, Despacho, el creador, la central, los avisos y errores del
  servidor, la política, el consentimiento, el contrato, el manual y la ficha de
  Play. «Empresa de transporte» la primera vez y «empresa» después.
- **En Despacho,** el grupo del menú «La cooperativa» pasa a «Administración»:
  adentro ya hay una pestaña «Empresa».
- **En el contrato,** la parte es LA EMPRESA (la empresa de transporte).
- **Sin tocar:** rutas de la API, claves JSON, tablas, archivos y códigos. Una
  APK vieja sigue funcionando igual.
- **El consentimiento no sube de versión:** cambia cómo se nombra al
  responsable, no qué datos se tratan. Nadie tiene que firmar de nuevo por esto.
- **El nombre inicial** de una instalación nueva es «Empresa de Transportes
  Juliaca». Las que ya existen conservan el suyo.

**Mirar.** El nombre guardado de un cliente no cambia solo: se corrige en el
creador, Administrar. Los comentarios del código y los informes con fecha
conservan la palabra vieja.

**Archivos.** Las pantallas, `server/`, `app/App.js`, `app/hojas.js`, `legal/`,
`manual/`, `PLAYSTORE.md`, `README.md` y los demás documentos vivos.

**Pruebas.** `paneles` (X2, nueva: falla si la palabra vuelve a una pantalla),
`creador-ui`, `central-ui`, `puertas`, `nativas`. **Manual:** sí, el texto y el
PDF. Faltan las capturas.

## 67. Lo que Google Play exige y faltaba (28/12). App 0.3.10

**Por qué.** Karma quiere publicar la app. Al comparar la app con las reglas de
Google, faltaban tres cosas por las que la podían rechazar.

**Qué.**
- **La política de privacidad se abre desde la app:** en la entrada y al final
  del Perfil.
- **«Reportar»** en cada mensaje ajeno del chat. Llega a Despacho como mensaje
  personal; lo que escribió Despacho va a `soporte@microstempo.com`. No cambia
  nada en el servidor.
- **La marca de herramienta de la empresa** en el manifiesto de Android
  (`app/plugins/monitoreo.js`). **Es nativo:** la versión pasa a 0.3.10 y pide
  compilar; los teléfonos con la 0.3.9 dejan de recibir arreglos.
- **La política dice qué recibe Expo** al repartir las actualizaciones.
- **`herramientas/flota.js`** sirve para la empresa de demostración: entra con
  otro Despacho, deja una combi para un teléfono de verdad y, fuera de la PC,
  exige una clave propia.
- **`PLAYSTORE.md`:** los textos y las respuestas, corregidos. Google evalúa una
  sola función de ubicación y el video va en 30 segundos.

**Mirar.** Play Protect puede avisar en el teléfono que la app es de monitoreo.
La hoja de «Reportar» solo se ve en un teléfono. La política nueva no pide firmar
de nuevo, pero falta que el abogado diga si Expo va en el contrato.

**Pruebas.** `chat`, `app-auditoria`, `actualizacion`. **Manual:** sí, «Reportar»
y la política en el Perfil.

## 68. El GPS que quedaba en una posición cada 10 minutos (31/12). App 0.3.11

**Por qué.** El teléfono de prueba, olvidado en ruta con la pantalla apagada,
pasó tres veces a mandar una posición cada 10 minutos (25, 27 y 30 de
diciembre). Siempre después de un silencio total, y siempre se curó en
segundos al abrir la app. Al abrirla, los contadores de Soporte técnico
estaban casi en cero: no quedaba rastro.

**La causa probable.** Android cierra la app con la pantalla apagada (por qué,
no se sabe) y la levanta solo, atrás. Así, expo-location no ponía la
notificación fija, y sin ella Android da la ubicación pocas veces por hora. El
bloque 42 (H35) arregló el relanzamiento con la app adelante; éste es el de
atrás. Estar muchas horas en ruta no lo causa por sí solo: del 23 al 25 aguantó
48 horas seguidas.

**Qué.**
- **La notificación fija se retoma sola con la app atrás** (parche a
  expo-location). Sólo si la app está «Sin restricciones» de batería y tiene la
  ubicación «todo el tiempo», que es lo que Android exige. Si la rechaza, queda
  en el logcat y la app sigue viva. **Es nativo:** la versión pasa a 0.3.11.
- **Si no se puede, avisa:** «Tu GPS quedó a medias. Toca aquí para abrir la
  app», en la segunda lectura que llega tarde y como mucho una vez por hora. El
  aviso de los 10 minutos casi no lo veía, porque cada lectura lo corría.
- **Historial del GPS en Soporte técnico** (`app/bitacora.js`): cuándo se abrió
  la app, cuántas veces arrancó sola, si está la notificación fija, y cada
  episodio con sus cortes y cómo terminó. Se guarda en el teléfono y sobrevive
  a que Android cierre la app. Sólo horas, ninguna posición.
- **Despacho lo ve en la tarjeta:** «GPS A MEDIAS: QUE ABRA LA APP».

**Mirar.** Nada de esto se vio en un teléfono. El parche se compiló sólo contra
clases de mentira, no con el SDK de Android. La prueba que vale es una noche en
ruta con la pantalla bloqueada. Falta decidir qué hacer con el que se queda en
ruta por olvido: hoy, si dice «en ruta», nada lo saca.

**Pruebas.** `bitacora` (nueva), `nativas`, `actualizacion`, `telefono`.
**Manual:** sí, el aviso nuevo y el historial.

## Para el manual

**Del bloque 66 (28/12), pendiente:** volver a sacar las capturas de Gestión y
del panel del creador: ahí todavía se lee «cooperativa».

**Al día el 23/12:** `manual.tex` y `manual.pdf` cubren los bloques 56 a 61: el
reloj marcador, la ayuda, Perfil por filas, los teléfonos de emergencia, «Tu
velocidad», «Ritmo de la ruta» y la caja negra. Las capturas se sacaron de
nuevo, con el mapa propio; nuevas: c02d, d14b y g05. **Faltan capturas de la
APK**: el reloj de la puerta y Perfil.

**Al día el 21/12:** `manual.tex` y `manual.pdf` cubren el bloque 55: los tres
modos de aviso, con la tabla de cómo suena y cómo vibra cada uno, y que el SOS
vibra siempre. **Faltan capturas** de la APK, tres de Perfil, «AVISOS EN
RUTA», una con cada modo puesto: `c16-avisos-sonido.jpg`,
`c17-avisos-zumbido.jpg` y `c18-avisos-apagado.jpg`. Su lugar está marcado en
`manual.tex` con `CAPTURA PENDIENTE`, en un comentario que no sale en el PDF:
se guardan en `manual/img/`, se quitan los `%` y se recompila. Sigue faltando
la de la notificación de Despacho.

**Al día el 17/12:** `manual.tex` y `manual.pdf` cubren los bloques 49 a 54:
los avisos con sonido (la tabla de los cuatro tonos y el interruptor de
Perfil), el aviso cuando Despacho escribe (los tres títulos, el toque que abre
el chat), la misma cuenta en dos teléfonos («GPS EN OTRO APARATO»), «GPS
APAGADO» en la puerta, y en Despacho los contadores de privados sin leer, la
pestaña y la notificación. También lo pendiente de los bloques 34, 35 y 44:
Salir con dos toques, el relevo confirmado con una sola combi, las líneas de
«EL GPS» y las claves sin espacios. Portada nueva, en blanco, y una página
«Qué hay de nuevo en esta edición». Las capturas nuevas de Despacho las saca
`capturas.js` (d03b, d04c a d04f, d12b): la cuenta en dos aparatos, Escribir
al de la puerta, «← Grupo» y «Mapa en vivo» con la cuenta, la bandeja y las
versiones del trazador. **Faltan capturas** de la APK (sonidos en Perfil, la
notificación de Despacho): las secciones del chofer van sin captura.

**Al día el 3/12:** `manual.tex` y `manual.pdf` dicen el nombre nuevo de la
app en los caminos de Ajustes, que la ubicación y las notificaciones se piden
al entrar, el aviso de la batería con «Ir a ajustes», y un recuadro nuevo:
el limpiador y quitar un permiso cierran la app (H39, y el paso d del 2/12).
En Despacho: «Escribir» en el bloque de la puerta (H5), la bandeja de
privados con los ya leídos, «CUENTA ABIERTA EN N APARATOS» (H15), y el
trazador con Deshacer y «Versiones anteriores» (H37) en vez del viejo
«Recuperar la ida». **Faltan capturas:** de la APK 0.3.4 (el arranque con el
logo, los permisos al entrar) y de esas cuatro cosas de Despacho.

**Al día el 17/11:** `manual.tex` y `manual.pdf` cubren los bloques 19 a 23
(sin señal, DESHACER de AUSENTE, el chat sin señal, «Lo vio Despacho», la
línea «Para:», Informes como lista, «Recuperar la ida», la lista compacta en
prueba, el diagnóstico del GPS en Perfil). Las 54 capturas se sacaron de
nuevo, con el mapa propio. Nueva: **«Configurar el celular»**, con seis
ilustraciones de los ajustes de Android (`manual/ilustraciones-android.js`):
son dibujos, no capturas, y el manual lo dice. Lo que sigue pendiente de
abajo: las capturas de la **APK** (las del chofer son de la web), cuando se
haya probado en la calle; y cambiar las ilustraciones por capturas de un
teléfono de verdad cuando las haya.

**Del bloque 56 (22/12), pendiente:** la puerta con el reloj (se mantiene
apretado, ya no se desliza), la tarjeta de lo que falta, el «?», y Perfil
entero: dónde está cada ajuste, el tema y Cerrar sesión.

**Del bloque 35 (24/11), pendiente:** Salir pide dos toques, y las líneas
nuevas de «EL GPS» en Perfil.

**Del bloque 34 (20/11), pendiente:** la confirmación del relevo al
deslizar, también con una sola combi («X: la maneja …» en la puerta).

**Del bloque 23 (17/11), pendiente:** compilar `manual.pdf` (el `.tex` ya
tutea) y volver a sacar las capturas donde se lee texto de la app.

**Del bloque 22 (17/11), pendiente:** «Recuperar la ida» en el trazador, la
línea «Para:» del chat de Despacho, Informes como lista, y que al chofer le
llega «Lo vio Despacho». Volver a sacar las capturas de Despacho (mapa,
tarjetas, Vueltas, Números, Informes, chat) y la del cartel del SOS visto.

**Del bloque 21 (16/11), pendiente:** la app nativa de día es clara; el
diagnóstico del GPS pasó a Perfil («EL GPS») y en la ruta sólo aparece si
hay un problema; la notificación de «sin señal». Volver a sacar las
capturas de la APK cuando se haya probado en la calle.

**Del bloque 20 (16/11), pendiente:** el DESHACER de AUSENTE (se declara a
los 5 s), que el chat sin señal deja el mensaje escrito, que AUSENTE vuelve
a ruta solo si la combi se mueve (ya lo decía para la APK; ahora vale para
la web), que «Entrar AUSENTE» ya no espera, y la puerta clara de día.
Capturas a sacar de nuevo: la puerta (`c02-*`), el HUD, AUSENTE (`c06`) y
el chat.

**Del bloque 19 (16/11), pendiente:** explicar el estado «SIN SEÑAL» de la
pantalla del chofer (qué significa el gris y por qué se retira el número), y
que el ✓ del SOS sale cuando llegó. Volver a sacar las capturas del HUD, del
chat del chofer y de Despacho: los botones y los colores cambiaron; los
nombres no.

Al día el 11/11: `manual/manual.tex` y `manual.pdf` cubren los bloques 3, 4,
5, 7 a 13, 15, 17 y 18, con las capturas sacadas de nuevo (con el mapa
propio). Lo de operación (`/salud`, alertas, copia afuera, restaurar,
`publicar-arreglo.bat`) va en el anexo A del manual.
