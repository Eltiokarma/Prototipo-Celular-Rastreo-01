# Las imágenes de la landing

Las sirve `server/index.js` en `/landing/<archivo>`, leídas al arrancar. Todo
lo que se ve es de la cooperativa inventada del manual (`manual/demo.js`): acá
no entra una captura con gente, combis ni posiciones de verdad.

| Archivo | De dónde sale |
| --- | --- |
| `ciudad.svg` | La ciudad de la portada, con las tres combis de la 18A |
| `ciudad-celular.svg` | La misma, con el encuadre cerca de las combis |
| `via.svg` | La ruta en perspectiva, al lado de la pantalla del chofer |
| `paso-mapa.svg`, `paso-accesos.svg`, `paso-ruta.svg` | Los tres pasos para empezar |
| `fila.svg` | Las tres combis del final |
| `chofer.webp` | `manual/img/c03-brechas.jpg`, a 560 px |
| `mapa-juliaca.webp` | El mapa propio (release `mapa-propio`, zoom 14), 640 × 690, encuadrado en la 18A de `manual/rutas-demo.json`. La atribución va escrita debajo y es obligatoria |
| `compartir.jpg` | La ciudad y la frase de la portada, 1200 × 630: es lo que muestra WhatsApp al pegar el enlace |

## Los dibujos

Salen todos de `fuente/ciudad.py`. Para cambiar uno se cambia el guion y se
corre de nuevo; a mano no, porque el siguiente que lo corra pisa el cambio.

    pip install fonttools
    python3 server/landing/fuente/ciudad.py

Los minutos («Atrás 5:57», «Adelante 5:49») no están en el dibujo: son texto
de la página, para que se lean igual en el celular. Son los mismos de la
captura del chofer. El guion imprime en qué porcentaje del dibujo cae cada uno:
si cambia el encuadre, se ajustan `.atras` y `.adelante` en `landing.html`.

Despacho tampoco es una captura: está dibujado en `landing.html` con sus colores
y sus piezas, en un día normal. Las ocho combis están puestas sobre el recorrido
de verdad, a 24 km/h, y los minutos salen de ahí; el ámbar es el de siempre, más
del 15 % fuera del objetivo.

## El peso

Los `.svg` viajan comprimidos. Un celular baja unos 100 kB en imágenes; la suite
`landing-ui` (`pruebas/`) falla si pasan de 110 kB, si una no carga o si la
página se sale de la pantalla.

El navegador las guarda un día. Si una cambia, conviene ponerle otro nombre.
