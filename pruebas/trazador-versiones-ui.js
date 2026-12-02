// El editor de recorridos de Despacho: «Versiones anteriores» (H37, 2/12).
// Usa el mismo montaje que trazador-ui.js (Despacho real, con la API
// simulada) y no arrastra puntos, que es lo que hace inestable a aquella.
//   node pruebas/trazador-versiones-ui.js
// Con otro Chromium: COOP_TEST_BROWSER=/ruta/al/chrome
const path = require('node:path');
const assert = require('node:assert/strict');
const { montar, ida } = require('./trazador-ui.js');
const rutas = [...(process.env.COOP_TEST_MODULES || '').split(path.delimiter).filter(Boolean), __dirname];
const cargar = nombre => {
  for (const ruta of rutas) { try { return require(require.resolve(path.join(ruta, nombre))); } catch {} }
  return require(require.resolve(nombre, { paths: rutas }));
};
const { chromium } = cargar('playwright-core');

// La versión de antes: tres puntos, otra calle
const anterior = [[-15.4905, -70.1395], [-15.4925, -70.1395], [-15.4925, -70.1365]];
const ahora = Date.now();

(async () => {
  const browser = await chromium.launch(process.env.COOP_TEST_BROWSER ? { executablePath: process.env.COOP_TEST_BROWSER } : {});
  try {
    const { page, errores } = await montar(browser, {
      versiones: [
        { versionId: 7, savedAt: ahora - 60_000, quien: 'Supervisor B', puntosIda: 4, puntosVuelta: 4, largoIdaM: 1200, largoVueltaM: 1100, actual: true },
        { versionId: 6, savedAt: ahora - 86_400_000, quien: null, puntosIda: 3, puntosVuelta: 0, largoIdaM: 900, largoVueltaM: 0, actual: false },
      ],
      version: { ida: anterior.map(([lat, lng]) => ({ lat, lng })), vuelta: [] },
    });
    const boton = (n) => page.getByRole('button', { name: n, exact: true });
    const ida5 = async () => page.evaluate(() => {
      let puntos = [];
      window.__mapa.eachLayer(l => { if (l instanceof L.Polyline && l.options.weight === 5 && !l.options.dashArray) puntos = l.getLatLngs().map(p => [p.lat, p.lng]); });
      return puntos;
    });

    await boton('Versiones anteriores').click();
    await page.locator('[data-versiones]').getByText('Supervisor B').waitFor();
    assert.equal(await page.locator('[data-versiones]').getByText('La guardada').count(), 1, 'la más nueva es la guardada, sin botón');
    assert.equal(await page.locator('[data-versiones]').getByText('Antes del historial').count(), 1, 'la de antes del historial no tiene autor');
    assert.equal(await page.locator('[data-cargar-version]').count(), 1, 'sólo las anteriores se pueden cargar');
    assert.equal(await boton('Guardar recorrido').isDisabled(), true, 'mirar la lista no cambia nada');
    await page.screenshot({ path: path.join(__dirname, 'trazador-versiones.png') });

    await page.locator('[data-cargar-version]').click();
    await page.getByText(/Cargada la versión del/).waitFor();
    assert.deepEqual(await ida5(), anterior, 'cargar pone la versión en el editor');
    assert.equal(await boton('Guardar recorrido').isDisabled(), false, 'y queda para guardar');
    const guardados = await page.evaluate(() => window.__guardados.length);
    assert.equal(guardados, 0, 'cargar NO guarda');

    await boton('↶ Deshacer').click();
    assert.deepEqual(await ida5(), ida, 'un solo Deshacer vuelve a lo que había, los dos tramos');
    assert.equal(await boton('Guardar recorrido').isDisabled(), true, 'y sin cambios otra vez');
    assert.deepEqual(errores, []);
    console.log('OK versiones anteriores: lista, cargar sin guardar y un Deshacer');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
