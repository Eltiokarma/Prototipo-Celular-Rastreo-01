# Las imágenes de la landing

Las sirve `server/index.js` en `/landing/<archivo>`, leídas al arrancar. Todo
lo que se ve es de la cooperativa inventada del manual (`manual/demo.js`): acá
no entra una captura con gente, combis ni posiciones de verdad.

| Archivo | De dónde sale |
| --- | --- |
| `combis.webp` | La franja ilustrada del frente del flyer v17, 1600 px de ancho |
| `combis-celular.webp` | La misma, recortada a la combi del medio y sus dos letreros |
| `chofer.webp` | `manual/img/c03-brechas.jpg`, a 560 px |
| `mapa-juliaca.webp` | El mapa propio (release `mapa-propio`, zoom 14), 640 × 690, encuadrado en la 18A de `manual/rutas-demo.json`. La atribución va escrita debajo y es obligatoria |
| `compartir.jpg` | La franja del flyer a 1200 × 630: es lo que muestra WhatsApp al pegar el enlace |

Despacho no es una captura: está dibujado en `landing.html` con sus colores y
sus piezas, en un día normal. Así se lee también en el celular. Las ocho combis
están puestas sobre el recorrido de verdad, a 24 km/h, y los minutos salen de
ahí; el ámbar es el de siempre, más del 15 % fuera del objetivo.

Un celular baja la página, tres imágenes y la letra: unos 150 kB. La suite
`landing-ui` (`pruebas/`) falla si una imagen no carga, si la página se sale
de la pantalla o si las imágenes del celular pasan de 160 kB.

El navegador las guarda un día. Si una cambia, conviene ponerle otro nombre.
