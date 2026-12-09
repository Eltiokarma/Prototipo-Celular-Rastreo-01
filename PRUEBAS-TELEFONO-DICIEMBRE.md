# Pruebas en teléfono: lo arreglado entre el 2 y el 9 de diciembre

Esta lista reúne todo lo que quedó arreglado en el código y falta ver con
los teléfonos. Ninguna prueba pide instalar una APK nueva: lo de la app es
JavaScript y llega solo con la actualización, y lo del servidor y de
Despacho llega con el despliegue.

Cada prueba dice para qué sirve, qué hallazgo cierra (están en
`RESULTADOS-TELEFONO.md`) y si hace falta el cable. Solo la prueba 5 lo
necesita.

Se anota igual que siempre: **OK**, **FALLA** (con la hora exacta y una
captura del teléfono y otra de Despacho, en el mismo minuto) o **NO SE PUDO**
(con el motivo). Si lo que ves no coincide con lo que dice el paso, detente
ahí y anótalo.

En las tablas, **lo que está en negrita** es lo que tocas o lees en
pantalla.

**Quiénes participan:**

- **T1:** el Poco X7.
- **T2:** el Redmi 15C.
- **A:** un chofer de prueba con **una sola** combi habilitada, la **X**.
- **Despacho:** el panel abierto en la computadora.

---

## Antes de empezar (sin cable)

| Paso | Qué haces | Qué tiene que verse | Resultado |
|---|---|---|---|
| 0.1 | Fusiona la rama a `main` (me dices «pr y merge») y espera a que Railway termine de desplegar el servidor. | En Railway, el despliegue en verde. | |
| 0.2 | Corre `publicar-arreglo.bat` y elige **[1] PRUEBA**. | Termina sin errores. | |
| 0.3 | En cada teléfono, abre la app y espera un minuto en el ingreso o en la puerta. Ciérrala desde recientes y ábrela otra vez. | La actualización se aplica en la segunda apertura. | |
| 0.4 | En la computadora, recarga Despacho dos veces (**Ctrl + F5**). | El panel carga normal. | |
| 0.5 | En cada teléfono, revisa que la app tenga permiso de **notificaciones**: Ajustes → Aplicaciones → **Micros Tempo** → Notificaciones. | Activado. | |

---

## Prueba 1. El teléfono avisa cuando Despacho escribe (H43; sin cable)

**Para qué sirve.** El 3/12, Despacho le escribió en privado al chofer y el
teléfono no avisó nada. Ahora, mientras el chofer está **en ruta**, el aviso
viaja con el GPS y sale una notificación que suena.

**Ojo:** el aviso funciona solo **en ruta**, porque viaja con el GPS. En la
puerta, con la pantalla apagada, no hay aviso; eso es la prueba 2.

Solo con T1 y el chofer A. Antes, sube el **volumen de la música** del
teléfono (no el del timbre): los tonos suenan con ése.

| Paso | Qué haces | Qué tiene que verse | Resultado |
|---|---|---|---|
| 1.1 | En T1, entra con A y desliza **SALIR A RUTA**. Espera un minuto y **apaga la pantalla**. | — | |
| 1.2 | En Despacho, en la tarjeta de la combi X, toca **Solo a A** y escribe «Prueba 1.2». | En T1, antes de 15 segundos: suena el tono de Despacho (un «ding-dong»), vibra y aparece **Despacho te escribió** con el texto «Prueba 1.2». Anota cuántos segundos tardó, más o menos. | |
| 1.3 | Toca la notificación. | Se abre la app y el mensaje está en el chat **PERSONAL**. | |
| 1.4 | Apaga la pantalla otra vez. En Despacho, en la tarjeta de X, toca **Mensaje directo** y escribe «Prueba 1.4». | **Despacho escribió a tu combi**, con el texto. | |
| 1.5 | Apaga la pantalla otra vez. En Despacho, vuelve al canal de la ruta (**← Grupo**) y escribe «Prueba 1.5». | **Despacho escribió a la ruta**, con el texto. | |
| 1.6 | Con la app **adelante** y la pantalla prendida, en Despacho escribe «Prueba 1.6» con **Solo a A**. | Suena el «ding-dong» y el mensaje aparece en el chat, pero **no** sale notificación: ya lo estás viendo. | |
| 1.7 | Con la pantalla apagada, desde Despacho escribe tres mensajes seguidos con **Solo a A**: «uno», «dos» y «tres». | Una sola notificación, con «tres (y 2 más)» o parecido. No tienen que salir tres. El tono puede sonar una o dos veces, según cómo caigan los envíos. | |
| 1.8 | Mira la bandeja de notificaciones. | La de la brecha sigue ahí, aparte. La de Despacho no la tapó. | |
| 1.9 | Desliza **SALIR DE RUTA**. | — | |

---

## Prueba 2. Despacho le escribe al chofer que está en la puerta (H5; sin cable)

**Para qué sirve.** Antes, Despacho no podía escribirle a un chofer que había
entrado a la app y no había salido a ruta. El 3/12 ya se vio que la bandeja
de privados guarda las conversaciones; falta el botón de la puerta.

| Paso | Qué haces | Qué tiene que verse | Resultado |
|---|---|---|---|
| 2.1 | En T1, con A en la puerta (sin salir a ruta) y la app adelante, espera un minuto. | En Despacho, en el bloque «Entró y no salió a ruta», aparece A con el botón **Escribir**. | |
| 2.2 | En Despacho, toca **Escribir** junto a A y manda «Prueba 2.2». | En T1, el mensaje llega al chat **PERSONAL**, sin salir de la puerta. | |
| 2.3 | En T1, contesta «Recibido». | En Despacho llega a la conversación con A. | |
| 2.4 | En Despacho, vuelve al grupo (**← Grupo**). | En la bandeja de **Privados** sigue A, y se puede volver a abrir. | |

---

## Prueba 3. Despacho nota un privado nuevo (H42; sin cable)

**Para qué sirve.** El 3/12, un privado nuevo llegó mientras Despacho miraba
otro, y no se notó. Ahora se cuenta en tres lugares.

Hace falta que dos personas distintas le escriban a Despacho: A en T1, y otro
chofer o un cobrador (B) en T2.

| Paso | Qué haces | Qué tiene que verse | Resultado |
|---|---|---|---|
| 3.1 | En Despacho, abre el privado con A (**Solo a A**) y déjalo abierto. | Arriba del chat dice A y **Solo esa persona**. | |
| 3.2 | Desde T2, B le escribe a Despacho por **PERSONAL**: «Prueba 3.2». | En Despacho, el botón **← Grupo** se pone ámbar con un **1**. La pestaña del navegador empieza con **(1)**. | |
| 3.3 | En Despacho, abre **Gestión**. Desde T2, B escribe «Prueba 3.3». | El botón **Mapa en vivo** muestra un **2**. | |
| 3.4 | Pasa a otra pestaña del navegador. Desde T2, B escribe «Prueba 3.4». | Si diste el permiso de notificaciones del SOS, aparece una notificación del navegador: **Privado de B**. No suena. | |
| 3.5 | Vuelve a Despacho, toca **Mapa en vivo**, **← Grupo** y abre el privado de B en la bandeja. | Están los tres mensajes. La cuenta desaparece, y la pestaña vuelve a su nombre, sin el número. | |

---

## Prueba 4. La misma cuenta en dos teléfonos (H15 y H17; sin cable)

**Para qué sirve.** El 3/12, con la cuenta de A abierta en los dos teléfonos
y los dos en ruta, la combi recibía posiciones de ambos. Ahora manda **un
solo teléfono**: el último que tocó SALIR A RUTA. Además, Despacho avisa
cuando una cuenta está abierta en dos aparatos.

Para ver de cuál teléfono viene la posición, **T1 se queda quieto** (por
ejemplo, en la casa) y **T2 camina** por lo menos una cuadra. Los dos con la
pantalla prendida y la app adelante, salvo que el paso diga otra cosa.

| Paso | Qué haces | Qué tiene que verse | Resultado |
|---|---|---|---|
| 4.1 | En T1, entra con A y desliza **SALIR A RUTA**. | En Despacho, la combi X aparece donde está T1. | |
| 4.2 | En T2, entra **con la misma cuenta A**. Quédate en la puerta. | En T2, un aviso ámbar: «Tu cuenta está en ruta en otro aparato, y es ése el que manda el GPS de la combi…». | |
| 4.3 | Espera un minuto. | En Despacho, la tarjeta de X dice **CUENTA ABIERTA EN 2 APARATOS**. | |
| 4.4 | En T2, desliza **SALIR A RUTA**. No tiene que pedir confirmación de relevo: la cuenta es la misma. | En T1, antes de 15 segundos, el aviso «Tu cuenta está en ruta en otro aparato…» y la notificación **GPS EN OTRO APARATO**. | |
| 4.5 | Camina con T2 una cuadra. | En Despacho, la combi **sigue a T2** y no salta a la casa de T1. Un solo punto. | |
| 4.6 | En T1, desliza **SALIR DE RUTA**. | En Despacho, la combi **no se va del mapa**: la sigue llevando T2. | |
| 4.7 | En T1, desliza **SALIR A RUTA**. | Ahora T1 manda: la combi vuelve a la casa, y en T2 sale **GPS EN OTRO APARATO**. | |
| 4.8 | En T2, toca **Salir** (cerrar sesión). Espera cinco minutos. | La tarjeta de X deja de decir CUENTA ABIERTA EN 2 APARATOS. La combi sigue con T1. | |
| 4.9 | En T1, desliza **SALIR DE RUTA**. | La combi se va del mapa. | |

---

## Prueba 5. El GPS a 10 s después de que Android relanza la app (H38; con cable)

**Para qué sirve.** El 2/12, después de que Android relanzó la app, el GPS
leía cada 2 s con la pantalla apagada, en vez de cada 10 s: gastaba batería
de más. El arreglo en JavaScript corrige el intervalo apenas arranca. (El
arreglo de fondo, en el código nativo, va en la próxima APK.)

Con T1 conectado a la computadora por cable.

| Paso | Qué haces | Qué tiene que verse | Resultado |
|---|---|---|---|
| 5.1 | En T1, sal a ruta con A. | — | |
| 5.2 | Quita el permiso de notificaciones de la app: Ajustes → Aplicaciones → **Micros Tempo** → Notificaciones → desactivar. Android cierra la app. | La app se cierra. | |
| 5.3 | Abre la app. Si pide el permiso de notificaciones, dalo. | La app vuelve en ruta. | |
| 5.4 | Apaga la pantalla y espera un minuto. En la computadora, corre: `adb shell dumpsys location > ubicacion8.txt` | — | |
| 5.5 | Mándame el archivo `ubicacion8.txt`. | En el archivo, la petición de Micros Tempo dice **10000 ms** (o 10 s), no 2000 ms. | |
| 5.6 | Sal de ruta. | — | |

---

## Prueba 6. Los avisos con sonido (pedido del 9/12; sin cable)

**Para qué sirve.** Que el chofer se entere sin mirar, con la pantalla
apagada. Hay cuatro tonos distintos:

| Tono | Cómo suena | Cuándo |
|---|---|---|
| **APURA** | Tres pitidos cortos que suben | La brecha **entra** en rojo y hay que apurar |
| **AFLOJA** | Dos tonos largos que bajan | La brecha **entra** en rojo y hay que aflojar |
| **DESPACHO** | Un «ding-dong» | Despacho te escribe |
| **SIN SEÑAL** | Tres zumbidos graves | Lleva 30 segundos sin poder mandar la posición |

El rojo suena **cada vez** que se entra, aunque sea varias veces por minuto.
Vienen prendidos; se apagan en Perfil. Suenan con el **volumen de la
música**: súbelo antes de empezar.

Hace falta otro chofer en ruta (B en T2, con otra combi) para que haya
brecha. Lo más fácil es que T2 se quede quieto y T1 se aleje o se acerque.

| Paso | Qué haces | Qué tiene que verse | Resultado |
|---|---|---|---|
| 6.1 | En T1, abre **Perfil**. | Está la sección **AVISOS CON SONIDO**, con **SONIDOS PRENDIDOS · TOCA PARA APAGAR**. | |
| 6.2 | Toca **▶ APURA**, **▶ AFLOJA**, **▶ DESPACHO** y **▶ SIN SEÑAL**, uno por uno. | Suenan cuatro tonos distintos. ¿Se distinguen sin mirar? Anota cuál se confunde, si alguno. | |
| 6.3 | Con T1 y T2 en ruta, uno detrás del otro, apaga la pantalla de T1. Aléjate (o acércate) hasta que la brecha pase a rojo. | Al entrar en rojo suena **APURA** o **AFLOJA**, el que corresponda a lo que dice la notificación. | |
| 6.4 | Vuelve a verde o ámbar y entra en rojo otra vez. | Vuelve a sonar. | |
| 6.5 | Quédate en rojo un par de minutos. | **No** suena de nuevo mientras sigas en rojo: suena al entrar. | |
| 6.6 | Pon T1 en **modo avión** con la pantalla apagada. Espera un minuto. | A los 30 segundos, más o menos, suena **SIN SEÑAL**, una sola vez. | |
| 6.7 | Quita el modo avión, espera un minuto y vuelve a ponerlo. | Vuelve a sonar **SIN SEÑAL**: es otro corte. | |
| 6.8 | Con la radio o música sonando en T1, haz que entre en rojo otra vez. | La música baja un momento y vuelve. No se corta. | |
| 6.9 | En Perfil, toca para dejar **SONIDOS APAGADOS**. Repite 6.3. | No suena nada. Los botones ▶ siguen sonando, para probar. | |
| 6.10 | Vuelve a prenderlos. Cierra la app desde recientes, ábrela y mira Perfil. | Siguen prendidos: la elección se guarda. | |

---

## Lo que **no** hay que probar todavía

- **La APK 0.3.5**, con el arreglo nativo de H38: se compila cuando digas
  «compilemos».
- **Las decisiones pendientes** (H23, H30, H10, H2, la frecuencia del aviso
  de batería, H41, H13, H6 y H14): primero hay que decidir qué tienen que
  hacer.
