#!/usr/bin/env node
// Las dos imágenes que pide la ficha de Google Play y que salen de la marca:
// el ícono de 512 y el gráfico de 1024 × 500. Las capturas NO: van sacadas de
// la app en un teléfono de verdad (PLAYSTORE.md §3).
//
//   node herramientas/tienda.js        # escribe tienda/
'use strict';
const fs = require('fs');
const path = require('path');
const RAIZ = path.join(__dirname, '..');
const { chromium } = require(RAIZ + '/pruebas/node_modules/playwright-core');
const uri = (f, tipo) => `data:${tipo};base64,${fs.readFileSync(path.join(RAIZ, f)).toString('base64')}`;
const LETRA = uri('flyer/fuente/codigo/fonts/ArchivoBlack.ttf', 'font/ttf');

const icono = `<body style="margin:0"><img src="${uri('app/assets/icon.png', 'image/png')}" style="width:512px;height:512px;display:block"></body>`;

// La idea del producto en una imagen: dos combis de la misma ruta y, entre
// ellas, el tiempo que las separa. Google puede tapar o recortar los bordes:
// todo lo que se lee queda a más de 60 px de cada lado.
const RUTA = 'M600 420 H690 Q730 420 730 380 V300 Q730 260 770 260 H850 Q890 260 890 220 V130 Q890 90 930 90 H1060';
const combi = (x, y) => `<g transform="translate(${x} ${y}) scale(1.3)"><circle r="25" fill="#fff"/>
  <rect x="-13" y="-10" width="26" height="17" rx="4" fill="#1668C4"/><rect x="-9" y="-6" width="18" height="6" rx="1.5" fill="#fff"/>
  <circle cx="-7" cy="8.5" r="3.6" fill="#0B2239"/><circle cx="7" cy="8.5" r="3.6" fill="#0B2239"/></g>`;
const banner = `<style>@font-face{font-family:AB;src:url(${LETRA})}body{margin:0;width:1024px;height:500px;background:#2580CF;position:relative;overflow:hidden;font-family:AB;color:#fff}</style>
<body><svg width="1024" height="500" style="position:absolute;inset:0">
  <path d="${RUTA}" fill="none" stroke="#1668C4" stroke-width="34" stroke-linecap="round"/>
  <path d="${RUTA}" fill="none" stroke="#fff" stroke-width="5" stroke-dasharray="2 16" stroke-linecap="round" opacity=".75"/>
  ${combi(730, 352)}${combi(890, 164)}
  <g transform="translate(810 260)"><rect x="-74" y="-37" width="148" height="74" rx="18" fill="#fff"/>
    <text y="17" text-anchor="middle" font-family="AB" font-size="47" fill="#0B2239">6:00</text></g></svg>
<img src="${uri('app/assets/logotipo-blanco.png', 'image/png')}" style="position:absolute;left:51px;top:150px;width:480px">
<div style="position:absolute;left:70px;top:290px;font-size:34px;line-height:1.25;width:480px">Cuánto te lleva la<br>combi de adelante</div></body>`;

(async () => {
  const destino = path.join(RAIZ, 'tienda');
  fs.mkdirSync(destino, { recursive: true });
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  for (const [nombre, html, width, height] of [['icono-512.png', icono, 512, 512], ['grafico-1024x500.png', banner, 1024, 500]]) {
    const p = await b.newPage({ viewport: { width, height } });
    await p.setContent(html);
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(destino, nombre) });
    console.log('· tienda/' + nombre);
  }
  await b.close();
})();
