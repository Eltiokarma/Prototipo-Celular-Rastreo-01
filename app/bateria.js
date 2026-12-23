// A la pantalla de batería de ESTA app, directo (23/12). Antes abría la ficha
// y había que buscar «Batería» adentro.
//
// Android no tiene una dirección pública para eso, así que se prueba en orden
// y se usa la primera que el teléfono acepte:
//   1. Xiaomi, Redmi y Poco: su propia pantalla de «Ahorro de batería» de la
//      app, la misma que abre la ficha.
//   2. La de Android («uso de batería de la app»), en los que la dejan abrir.
//   3. La ficha de la app, como hasta ahora.
//   4. La lista de todas las apps.
// No se pide REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, que sería un solo toque:
// Google Play lo restringe.
//
// JavaScript puro, con lo del teléfono inyectado: se prueba en Node.
const XIAOMI = /xiaomi|redmi|poco/i;

export function caminosDeBateria({ marca, paquete, nombre }) {
  const caminos = [];
  if (XIAOMI.test(marca || '')) {
    caminos.push(['android.intent.action.MAIN', {
      packageName: 'com.miui.powerkeeper',
      className: 'com.miui.powerkeeper.ui.HiddenAppsConfigActivity',
      extra: { package_name: paquete, package_label: nombre },
    }]);
  }
  caminos.push(['android.settings.VIEW_ADVANCED_POWER_USAGE_DETAIL', { data: `package:${paquete}` }]);
  return caminos;
}

// Dice cuál abrió. La promesa de `lanzar` recién termina al VOLVER de esa
// pantalla; si el teléfono no la tiene, falla en el acto y se pasa a otra.
export async function abrirBateria({ marca, paquete, nombre, lanzar, abrirFicha, abrirLista }) {
  for (const [accion, opciones] of caminosDeBateria({ marca, paquete, nombre })) {
    try { await lanzar(accion, opciones); return opciones.packageName ? 'xiaomi' : 'android'; } catch {}
  }
  try { await abrirFicha(); return 'ficha'; } catch {}
  try { await abrirLista(); return 'lista'; } catch {}
  return null;
}
