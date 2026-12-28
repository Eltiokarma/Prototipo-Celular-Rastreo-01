// La marca que Google Play pide a las apps con las que una empresa sigue el
// trabajo de su gente: `isMonitoringTool` en el manifiesto de Android.
//
//   https://support.google.com/googleplay/android-developer/answer/12955211
//
// Micros Tempo lo es: la central ve la ubicación, las horas y las vueltas del
// chofer durante el turno. La app se lo dice antes de pedir el permiso y con
// una notificación fija, y la ficha de la tienda también. `enterprise_management`
// es el valor para empresas; los otros dos son para padres y para «otras».
//
// Es nativo: cambiarlo pide compilar y subir la versión (`nativo.json`).
const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

module.exports = (config) => withAndroidManifest(config, (c) => {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
  AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, 'isMonitoringTool', 'enterprise_management');
  return c;
});
