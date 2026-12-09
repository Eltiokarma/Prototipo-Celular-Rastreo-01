# Pruebas en teléfono: sexta ronda (diciembre)

Esta ronda comprueba en los teléfonos todo lo que quedó arreglado en el
código entre el 2 y el 9 de diciembre de 2026. Ninguna prueba pide instalar
una APK nueva, porque lo de la app es JavaScript y llega con la
actualización, mientras que lo del servidor y lo de Despacho llegan con el
despliegue de Railway.

La versión para llenar es `informes/pruebas-telefono-ronda6.pdf`: tiene los
mismos pasos que este archivo, con casillas para marcar el resultado y
espacio para la hora y las notas. Este archivo queda en el repositorio como
registro de lo que se pidió probar.

## Qué se prueba y en qué orden

Las pruebas van en el orden en que conviene hacerlas, porque cada una deja
los teléfonos listos para la siguiente. Solo la última necesita el cable.

| Prueba | Qué comprueba | Hallazgo | Cable |
|---|---|---|---|
| 1 | Los cuatro sonidos se escuchan desde Perfil y se pueden apagar. | H44 | No |
| 2 | Despacho le escribe a un chofer que entró y no salió a ruta. | H5 | No |
| 3 | Despacho nota un privado nuevo mientras mira otro. | H42 | No |
| 4 | El teléfono avisa cuando Despacho escribe, con la pantalla apagada. | H43 | No |
| 5 | Los sonidos del rojo y de la falta de señal, en ruta. | H44 | No |
| 6 | La misma cuenta abierta en dos teléfonos. | H15 y H17 | No |
| 7 | El GPS vuelve a leer cada 10 s después de que Android relanza la app. | H38 | Sí |

Los hallazgos están descritos en `RESULTADOS-TELEFONO.md`. La ronda entera
toma unas dos horas, y la prueba 5 es la más larga, porque hay que moverse
con el teléfono hasta que la brecha cambie de color.

## Quiénes participan

- **T1** es el Poco X7 y **T2** es el Redmi 15C.
- **A** es un chofer de prueba que tiene habilitada **una sola** combi, la
  **X**.
- **B** es otro chofer de prueba, con otra combi de la misma ruta, la **Y**.
  Hace falta en las pruebas 3 y 5, porque la brecha se mide entre dos combis
  en ruta.
- **Despacho** es el panel abierto en la computadora.

## Cómo se anota

Cada paso se marca con una de tres palabras:

- **OK**, si se vio exactamente lo que dice la columna «Qué tiene que verse».
- **FALLA**, si se vio otra cosa. En ese caso, anota la hora exacta y saca
  dos capturas en el mismo minuto, una del teléfono y otra de Despacho.
- **NO SE PUDO**, si el paso no se llegó a hacer. En la nota, escribe por qué.

Si lo que pide la columna «Qué haces» no coincide con lo que ves, por ejemplo
porque falta un botón o el texto es otro, detente ahí y anótalo: desde ese
punto, el resto de la prueba ya no sirve, aunque después todo parezca andar.

Cuando me mandes una captura, dime de qué paso es, por ejemplo «paso 4.2».
Si el reloj del teléfono muestra 12 horas, aclara en la nota si fue a. m. o
p. m., porque en la galería la misma hora de la mañana y de la noche se ve
igual.

En las tablas, **lo que está en negrita** es lo que tocas o lees en pantalla.
**Salir** y **SALIR DE RUTA** piden dos toques: al primero, Salir cambia a
**¿SALIR?** y SALIR DE RUTA cambia a **¿SEGURO? TOCA DE NUEVO**, y recién el
segundo toque hace lo que dice.

## Dos cosas que conviene saber antes de empezar

**Los sonidos usan el volumen de la música**, no el del timbre ni el de las
notificaciones. Si el volumen de la música está en cero, no se oye ningún
aviso aunque todo funcione. Para subirlo, pon cualquier canción o video y
sube el volumen con los botones del costado mientras suena.

**En Despacho, los dos privados de cada combi son íconos** que están a la
derecha de su tarjeta. El **globo de chat** es el mensaje directo a la combi,
que leen todos los que van arriba de ella, y la **silueta de una persona** es
el privado con el chofer que la maneja, que solo lee él. Si pasas el ratón por
encima de cada ícono, aparece su explicación.

---

## Preparación (sin cable)

Se hace una sola vez, antes de la prueba 1. La rama ya está fusionada en
`main` (PR #98), así que el servidor y Despacho se despliegan solos.

| Paso | Qué haces | Qué tiene que verse |
|---|---|---|
| P.1 | Carga los dos teléfonos hasta más de la mitad. En los ajustes de Android, apaga el ahorro de batería en cada uno. | T1 y T2 tienen más de 50 % de batería. |
| P.2 | En Railway, abre el servicio del servidor y mira el último despliegue. | Está en verde y es posterior a la fusión del PR #98. |
| P.3 | En la computadora, corre **publicar-arreglo.bat** y elige **[1] PRUEBA**. Anota la hora en que termina. | El programa termina sin ningún mensaje que empiece con **[ERROR]**. |
| P.4 | En cada teléfono, abre la app y espera un minuto en la pantalla de ingreso, sin entrar. Después ciérrala desde recientes y ábrela otra vez. | — |
| P.5 | En T1, entra con A, toca **Perfil** y baja hasta «LA APP». Haz lo mismo en T2 con B. | En los dos dice **actualizada** con la fecha y una hora posterior a la del paso P.3. Si la hora es anterior, repite el paso P.4. |
| P.6 | En cada teléfono, revisa que la app tenga las notificaciones activadas: Ajustes → Aplicaciones → **Micros Tempo** → **Notificaciones**. | Están activadas en los dos. |
| P.7 | En la computadora, abre Despacho y recárgalo con **Ctrl + F5**. Si el navegador pide permiso para mostrar notificaciones, acéptalo. | El panel carga y muestra el mapa de la ruta. |
| P.8 | En cada teléfono, sube el volumen de la música hasta la mitad o más, como se explica en «Dos cosas que conviene saber antes de empezar». | — |

---

## Prueba 1. Los sonidos desde Perfil (H44; sin cable)

**Para qué sirve.** Los choferes pidieron que la app avise con sonido cuando
manejan con la pantalla apagada. Hay cuatro tonos distintos, ninguno con voz,
y esta prueba comprueba que se escuchan y que se distinguen sin mirar.

| Tono | Cómo suena | Cuándo suena |
|---|---|---|
| **APURA** | Tres pitidos cortos que suben | La brecha entra en rojo y hay que apurar. |
| **AFLOJA** | Dos tonos largos que bajan | La brecha entra en rojo y hay que aflojar. |
| **DESPACHO** | Un «ding-dong» de campana | Despacho o la gerencia te escribió. |
| **SIN SEÑAL** | Tres zumbidos graves | Llevas 30 segundos sin poder mandar la posición. |

**Cuándo suena el rojo.** La brecha se pinta de rojo cuando se aparta del
objetivo en más de un 30 %. Con un objetivo de 5 minutos, por ejemplo, entra
en rojo por debajo de 3 min 30 s o por encima de 6 min 30 s. El tono suena
**cada vez que la brecha entra en rojo**, aunque pase varias veces en un
minuto, pero no se repite mientras la brecha siga en rojo. Tampoco suena
cuando la pantalla de la ruta no pide apurar ni aflojar, que es lo que pasa
con una combi detenida en el tráfico, con una combi sin señal o con un dato
viejo.

**Cómo saber qué tono corresponde.** Con la pantalla prendida, la ruta dice
**Apura un poco** o **Afloja un poco**, y el tono que suena tiene que
coincidir con esa frase.

Se hace en T1 con A, en la puerta.

| Paso | Qué haces | Qué tiene que verse |
|---|---|---|
| 1.1 | En T1, toca **Perfil** y baja hasta la sección **AVISOS CON SONIDO**. | Dice **SONIDOS PRENDIDOS · TOCA PARA APAGAR**, y debajo están los botones **▶ APURA**, **▶ AFLOJA**, **▶ DESPACHO** y **▶ SIN SEÑAL**. |
| 1.2 | Toca los cuatro botones, uno por uno, con unos segundos entre cada uno. | Suenan cuatro tonos distintos. En la nota, anota si alguno se confunde con otro o se oye demasiado bajo. |
| 1.3 | Toca **SONIDOS PRENDIDOS · TOCA PARA APAGAR**. | Cambia a **SONIDOS APAGADOS · TOCA PARA PRENDER**. |
| 1.4 | Toca otra vez **▶ DESPACHO**. | Suena igual, porque los botones de prueba funcionan aunque los sonidos estén apagados. |
| 1.5 | Cierra la app desde recientes, ábrela y vuelve a **Perfil**. | Sigue diciendo **SONIDOS APAGADOS**: la elección quedó guardada. |
| 1.6 | Toca **SONIDOS APAGADOS · TOCA PARA PRENDER** y cierra Perfil. | Vuelve a decir **SONIDOS PRENDIDOS**. |

---

## Prueba 2. Despacho le escribe al chofer que está en la puerta (H5; sin cable)

**Para qué sirve.** Antes, Despacho no podía escribirle a un chofer que había
entrado a la app y no había salido a ruta, porque ese chofer no tiene tarjeta
de combi. Ahora aparece en un bloque aparte, con un botón para escribirle.

Sigue en T1 con A, en la puerta y con la app adelante.

| Paso | Qué haces | Qué tiene que verse |
|---|---|---|
| 2.1 | Deja T1 en la puerta un minuto, sin salir a ruta. | En Despacho, en la columna de las combis, aparece el bloque **1 chofer entró y no salió a ruta**, con el nombre de A, la combi X y el botón **Escribir**. |
| 2.2 | En Despacho, toca **Escribir** junto a A y manda «Prueba 2.2». | Arriba del chat de Despacho dice el nombre de A y **Solo esa persona**. En T1, el mensaje llega al chat **PERSONAL** sin salir de la puerta. |
| 2.3 | En T1, contesta «Recibido 2.3» desde el chat **PERSONAL**. | El mensaje llega a la conversación con A en Despacho. |
| 2.4 | En Despacho, toca **← Grupo**. | Arriba del chat de la ruta aparece la bandeja **Privados**, con el nombre de A. |
| 2.5 | Toca el nombre de A en la bandeja. | Se abre otra vez la conversación con A, con los dos mensajes. Déjala abierta para la prueba 3. |

---

## Prueba 3. Despacho nota un privado nuevo (H42; sin cable)

**Para qué sirve.** El 3/12, un privado nuevo llegó mientras Despacho miraba
otro, y nadie lo notó. Ahora la cuenta de lo no leído aparece en el botón
**← Grupo**, en el botón **Mapa en vivo** y en el nombre de la pestaña del
navegador.

Hace falta que B le escriba a Despacho desde T2, y B puede quedarse en la
puerta mientras lo hace.

| Paso | Qué haces | Qué tiene que verse |
|---|---|---|
| 3.1 | En Despacho, deja abierta la conversación con A, como quedó en el paso 2.5. | Arriba del chat dice el nombre de A y **Solo esa persona**. |
| 3.2 | En T2, B le escribe a Despacho por el chat **PERSONAL**: «Prueba 3.2». | En Despacho, el botón **← Grupo** se pone ámbar y muestra un **1**. El nombre de la pestaña del navegador empieza con **(1)**. |
| 3.3 | En Despacho, toca **Gestión**, arriba. Después, en T2, B escribe «Prueba 3.3». | El botón de arriba ahora dice **Mapa en vivo** y muestra un **2**. |
| 3.4 | En la computadora, pasa a otra pestaña del navegador. En T2, B escribe «Prueba 3.4». | Si en el paso P.7 aceptaste las notificaciones, aparece una del navegador que dice **Privado de** y el nombre de B, sin sonido. Si no las aceptaste, marca NO SE PUDO y sigue. |
| 3.5 | Vuelve a la pestaña de Despacho, toca **Mapa en vivo**, después **← Grupo**, y abre a B en la bandeja de privados. | Están los tres mensajes de B. Las cuentas desaparecen y la pestaña vuelve a su nombre, sin el número. |

---

## Prueba 4. El teléfono avisa cuando Despacho escribe (H43; sin cable)

**Para qué sirve.** El 3/12, Despacho le escribió en privado al chofer y el
teléfono no avisó nada, porque con la pantalla apagada el chat no llega hasta
abrir la app. Ahora, mientras el chofer está en ruta, el aviso viaja con cada
envío del GPS: suena el «ding-dong», el teléfono vibra y aparece una
notificación con el texto.

El aviso funciona solo en ruta, porque viaja con el GPS. En la puerta y con
la pantalla apagada no hay aviso, y eso no es una falla.

Se hace en T1 con A, mientras B sigue en la puerta en T2.

| Paso | Qué haces | Qué tiene que verse |
|---|---|---|
| 4.1 | En T1, desliza **DESLIZA PARA SALIR A RUTA →**. Espera un minuto y apaga la pantalla con el botón de encendido. | En Despacho, la combi X aparece en el mapa. |
| 4.2 | En Despacho, en la tarjeta de la combi X, toca el ícono de la **persona** (el privado con A) y escribe «Prueba 4.2». | En T1, en menos de 20 segundos, suena el «ding-dong», el teléfono vibra y aparece **Despacho te escribió** con el texto «Prueba 4.2». En la nota, anota cuántos segundos tardó, más o menos. |
| 4.3 | Toca la notificación. | Se abre la app, y el mensaje está en el chat **PERSONAL**. |
| 4.4 | Apaga la pantalla otra vez. En Despacho, en la tarjeta de la combi X, toca el ícono del **globo de chat** (el mensaje directo a la combi) y escribe «Prueba 4.4». | En T1 suena el «ding-dong» y aparece **Despacho escribió a tu combi**, con el texto. |
| 4.5 | Apaga la pantalla otra vez. En Despacho, toca **← Grupo** y escribe «Prueba 4.5» en el chat de la ruta. | En T1 suena el «ding-dong» y aparece **Despacho escribió a la ruta**, con el texto. |
| 4.6 | Prende la pantalla de T1 y deja la app adelante, en la ruta. En Despacho, abre el privado con A y escribe «Prueba 4.6». | Suena el «ding-dong» y el mensaje aparece en el chat, pero **no** sale notificación, porque ya lo estás viendo. |
| 4.7 | Apaga la pantalla. Desde Despacho, en el privado con A, manda tres mensajes seguidos: «uno», «dos» y «tres». | Sale una sola notificación, con «tres (y 2 más)» o algo parecido; no tienen que salir tres. El tono puede sonar una o dos veces, según cómo caigan los envíos. |
| 4.8 | Prende la pantalla y baja la bandeja de notificaciones. | La notificación de la brecha sigue ahí, aparte: la de Despacho no la reemplazó. |
| 4.9 | En **Perfil**, apaga los sonidos. Apaga la pantalla y, desde Despacho, manda «Prueba 4.9» por el privado con A. | La notificación aparece y el teléfono vibra, pero **no** suena el «ding-dong». |

---

## Prueba 5. Los sonidos en ruta: el rojo y la falta de señal (H44; sin cable)

**Para qué sirve.** Esta es la prueba que importa del pedido de los choferes:
que el teléfono avise con la pantalla apagada cuando la brecha entra en rojo
y cuando se queda sin señal. El riesgo es que Android calle el sonido con la
pantalla apagada, y eso solo se puede ver en el teléfono. La prueba 1
explica, al principio, cuándo suena el rojo y cuándo no.

Hacen falta las dos combis en ruta: A en T1 con la X, y B en T2 con la Y. Lo
más práctico es que B se quede quieto sobre el recorrido y que A camine con
T1, alejándose o acercándose, hasta que la brecha cambie de color.

| Paso | Qué haces | Qué tiene que verse |
|---|---|---|
| 5.1 | En T1, abre **Perfil**, vuelve a prender los sonidos y ciérralo. En T2, B desliza **DESLIZA PARA SALIR A RUTA →**. Espera un minuto con las dos apps adelante. | En Perfil de T1 dice **SONIDOS PRENDIDOS**, y en T1 y en T2 la pantalla de la ruta muestra la brecha entre las dos combis. |
| 5.2 | Apaga la pantalla de T1 y muévete con T1 hasta que la brecha entre en rojo. Si no sabes cuándo pasa, prende la pantalla cada tanto para mirar. | Al entrar en rojo suena **APURA** o **AFLOJA**. Prende la pantalla: la frase de la ruta coincide con el tono. Anota cuál sonó. |
| 5.3 | Quédate en rojo dos minutos, con la pantalla apagada. | No vuelve a sonar mientras sigas en rojo. Si la frase cambió de «Apura» a «Afloja», o al revés, sí suena otra vez, y eso está bien. |
| 5.4 | Muévete hasta que la brecha vuelva a verde o ámbar, y después hasta que entre en rojo otra vez. | Al volver a entrar en rojo, suena de nuevo. |
| 5.5 | Pon música o la radio en T1, con la pantalla apagada, y haz que la brecha entre en rojo otra vez. | La música baja un momento mientras suena el tono y después vuelve, sin cortarse. |
| 5.6 | Quita la música. Con la pantalla apagada y buena señal, deja T1 en ruta diez minutos. | En esos diez minutos no suena **SIN SEÑAL**, porque con señal no tiene que sonar nunca. |
| 5.7 | Con la pantalla apagada, pon T1 en **modo avión** y anota la hora. Espera un minuto. | En menos de un minuto, más o menos a los 30 o 40 segundos, suena **SIN SEÑAL**, una sola vez. |
| 5.8 | Quita el modo avión y espera un minuto. Después vuelve a ponerlo y espera otro minuto. | Vuelve a sonar **SIN SEÑAL**, una sola vez, porque es otro corte. |
| 5.9 | Quita el modo avión y espera un minuto. | En Despacho, la combi X sigue en el mapa en vivo y ya no dice **SIN SEÑAL**. |
| 5.10 | En **Perfil**, apaga los sonidos. Apaga la pantalla y haz que la brecha entre en rojo otra vez. Después vuelve a prender los sonidos. | Al entrar en rojo no suena nada. |

---

## Prueba 6. La misma cuenta en dos teléfonos (H15 y H17; sin cable)

**Para qué sirve.** El 3/12, con la cuenta de A abierta en los dos teléfonos y
los dos en ruta, la combi recibía posiciones de ambos y saltaba de un lugar a
otro en el mapa. Ahora manda **un solo teléfono**, el último que tocó SALIR A
RUTA, y Despacho avisa cuando una cuenta está abierta en dos aparatos.

Para ver de cuál teléfono viene la posición, **T1 se queda quieto**, por
ejemplo en la casa, y **T2 camina** por lo menos una cuadra. Los dos tienen la
pantalla prendida y la app adelante, salvo que el paso diga otra cosa.

| Paso | Qué haces | Qué tiene que verse |
|---|---|---|
| 6.1 | En T1 y en T2, desliza **SALIR DE RUTA** y espera a que las dos combis se vayan del mapa de Despacho. Después, en T2, sal de la cuenta de B con **Salir**, y en T1, con A, desliza **DESLIZA PARA SALIR A RUTA →**. | En Despacho, la combi X aparece donde está T1. |
| 6.2 | En T2, entra **con la misma cuenta de A** y quédate en la puerta. | En T2 aparece un aviso ámbar que empieza con «Tu cuenta está en ruta en otro aparato, y es ése el que manda el GPS de la combi». |
| 6.3 | Espera un minuto. | En Despacho, la tarjeta de la combi X dice **CUENTA ABIERTA EN 2 APARATOS**. |
| 6.4 | En T2, desliza **DESLIZA PARA SALIR A RUTA →**. | T2 sale a ruta sin pedir confirmación de relevo, porque la cuenta es la misma. En T1, en menos de 15 segundos, aparece el aviso «Tu cuenta está en ruta en otro aparato…» y la notificación **GPS EN OTRO APARATO**. |
| 6.5 | Camina con T2 una cuadra. | En Despacho, la combi X **sigue a T2** y no salta a donde está T1. Hay un solo punto. |
| 6.6 | En T1, desliza **SALIR DE RUTA**. | En Despacho, la combi X **no se va del mapa**, porque la sigue llevando T2. |
| 6.7 | En T1, desliza **DESLIZA PARA SALIR A RUTA →**. | Ahora manda T1: la combi vuelve a donde está T1, y en T2 aparece **GPS EN OTRO APARATO**. |
| 6.8 | En T2, sal de la cuenta con **Salir** y espera cinco minutos. | La tarjeta de la combi X deja de decir **CUENTA ABIERTA EN 2 APARATOS**, y la combi sigue con T1. |
| 6.9 | En T1, desliza **SALIR DE RUTA**. | La combi X se va del mapa. |

---

## Prueba 7. El GPS vuelve a 10 s después de que Android relanza la app (H38; con cable)

**Para qué sirve.** El 2/12, después de que Android relanzó la app al quitarle
las notificaciones, el GPS leía cada 2 segundos con la pantalla apagada, en
vez de cada 10, y gastaba batería de más. El arreglo en JavaScript corrige el
intervalo apenas la app arranca, y el arreglo de fondo, en el código nativo,
va en la próxima APK.

Se hace con T1 conectado a la computadora por cable.

| Paso | Qué haces | Qué tiene que verse |
|---|---|---|
| 7.1 | En T1, con A, desliza **DESLIZA PARA SALIR A RUTA →**. | — |
| 7.2 | Quita el permiso de notificaciones: Ajustes → Aplicaciones → **Micros Tempo** → **Notificaciones** → desactivar. | Android cierra la app. |
| 7.3 | Abre la app. Si pide el permiso de notificaciones, acéptalo. | La app vuelve en ruta, sin pasar por la puerta. |
| 7.4 | Apaga la pantalla y espera un minuto. En la computadora, corre `adb shell dumpsys location > ubicacion8.txt`. | — |
| 7.5 | Mándame el archivo `ubicacion8.txt`. | En el archivo, la petición de Micros Tempo dice **10000 ms** (o 10 s), y no 2000 ms. |
| 7.6 | Prende la pantalla y desliza **SALIR DE RUTA**. | — |

---

## Al terminar

Devuélveme el PDF lleno junto con las capturas de cada FALLA y el archivo
`ubicacion8.txt`, y con eso paso los resultados a `RESULTADOS-TELEFONO.md`.

Si Android calla los sonidos con la pantalla apagada en la prueba 5, el plan B
va en la APK 0.3.5, donde los tonos pasarían a ser el sonido de las
notificaciones.

## Lo que no hay que probar todavía

- **La APK 0.3.5**, con el arreglo nativo de H38, se compila cuando digas
  «compilemos».
- **Las decisiones pendientes** (H23, H30, H10, H2, la frecuencia del aviso de
  batería, H41, H13, H6 y H14) no se prueban, porque primero hay que decidir
  qué tienen que hacer.
