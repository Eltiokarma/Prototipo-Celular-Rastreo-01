# Las imágenes de la landing

Las sirve `server/index.js` en `/landing/<archivo>`, leídas al arrancar. Todo
lo que se ve es de la cooperativa inventada del manual (`manual/demo.js`): acá
no entra una captura con gente, combis ni posiciones de verdad.

| Archivo | De dónde sale |
| --- | --- |
| `combis.webp` | La franja ilustrada del frente del flyer v17, 1600 px de ancho |
| `combis-celular.webp` | La misma, recortada a la combi del medio y sus dos letreros |
| `chofer.webp` | `manual/img/c03-brechas.jpg`, a 560 px |
| `despacho.webp` | `manual/img/d02-panel.jpg` |
| `despacho-mapa.webp` | El mapa de esa captura, para el celular. Conserva la atribución del mapa, que es obligatoria |
| `compartir.jpg` | La franja del flyer a 1200 × 630: es lo que muestra WhatsApp al pegar el enlace |

Un celular baja la página, tres imágenes y la letra: unos 130 kB. La suite
`landing-ui` (`pruebas/`) falla si una imagen no carga, si la página se sale
de la pantalla o si las imágenes del celular pasan de 160 kB.

El navegador las guarda un día. Si una cambia, conviene ponerle otro nombre.
