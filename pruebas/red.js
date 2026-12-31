// Con qué operador se corta la señal, del lado del teléfono (28/12).
//
// Lo que se defiende: que se lea el código del chip de datos y no el nombre;
// que con wifi, sin conexión o con un dato roto no se invente; que leerlo
// nunca frene un envío ni pida un permiso; y que una APK sin los módulos siga
// mandando igual que antes. Los módulos nativos van simulados: qué chip
// contesta Android con dos puestos sólo se ve en un teléfono.
const fs = require('fs');
const RAIZ = require('path').join(__dirname, '..');
const { tipoDe, operadorDe, crearLectorDeRed } = require(RAIZ + '/app/red.js');

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : ''));
};
const tick = () => new Promise(r => setImmediate(r));

(async () => {
  console.log('\nLO QUE DICE ANDROID');
  ok('datos del chip y wifi', tipoDe({ type: 'CELLULAR' }) === 'movil' && tipoDe({ type: 'WIFI' }) === 'wifi');
  ok('otra conexión no se confunde con el chip', tipoDe({ type: 'VPN' }) === 'otra' && tipoDe({ type: 'BLUETOOTH' }) === 'otra');
  ok('sin conexión o sin saber: null', [null, {}, { type: 'NONE' }, { type: 'UNKNOWN' }].every(x => tipoDe(x) === null));
  ok('716 + 10 es 71610', operadorDe('716', '10') === '71610' && operadorDe('716', '015') === '716015');
  ok('lo que falta o viene roto: null', [[null, null], ['716', ''], ['', '10'], ['71', '610'], ['716', '1'], [716, 10]].every(([a, b]) => operadorDe(a, b) === null));

  console.log('\nEL LECTOR');
  const armar = (extra = {}) => {
    const tel = { type: 'CELLULAR', pais: '716', red: '10', lecturas: 0, falla: false };
    let reloj = 1_000_000;
    const cambios = [];
    const leer = crearLectorDeRed({
      conexion: { getNetworkStateAsync: async () => { tel.lecturas++; return { type: tel.type }; } },
      celular: {
        getMobileCountryCodeAsync: async () => { if (tel.falla) throw new Error('StringIndexOutOfBounds'); return tel.pais; },
        getMobileNetworkCodeAsync: async () => { if (tel.falla) throw new Error('StringIndexOutOfBounds'); return tel.red; },
      },
      ahora: () => reloj, alCambiar: (r) => cambios.push(r), ...extra,
    });
    return { tel, leer, cambios, pasa: (ms) => { reloj += ms; } };
  };
  {
    const { tel, leer, cambios, pasa } = armar();
    ok('la primera vez contesta en el acto, sin esperar: todavía no sabe', leer() === null);
    await tick();
    ok('y a la siguiente ya está', JSON.stringify(leer()) === '{"tipo":"movil","operador":"71610"}', leer());
    leer(); leer(); await tick();
    ok('no se relee antes del minuto', tel.lecturas === 1, tel.lecturas);
    tel.type = 'NONE'; pasa(61_000); leer(); await tick();
    ok('en pleno corte queda la conexión de antes, con su operador', JSON.stringify(leer()) === '{"tipo":"movil","operador":"71610"}', leer());
    tel.type = 'CELLULAR'; tel.red = '15'; pasa(61_000); leer(); await tick();
    ok('si cambia de chip, se entera', leer().operador === '71615', leer());
    tel.type = 'WIFI'; pasa(61_000); leer(); await tick();
    ok('y si pasa a wifi, también', leer().tipo === 'wifi', leer());
    ok('avisa sólo cuando cambia', cambios.length === 3, cambios);
    tel.type = 'CELLULAR'; tel.falla = true; pasa(61_000); leer(); await tick();
    ok('un módulo que falla deja el operador en blanco y nada más', JSON.stringify(leer()) === '{"tipo":"movil","operador":null}', leer());
    tel.falla = false; pasa(61_000); leer(); await tick();
    ok('y se repone solo', leer().operador === '71615', leer());
  }
  {
    const { leer, pasa } = armar({ conexion: { getNetworkStateAsync: () => new Promise(() => {}) } });
    leer(); await tick(); pasa(600_000);
    ok('un módulo que nunca contesta no cuelga a nadie', leer() === null && leer() === null);
  }
  ok('una APK sin los módulos no manda nada', crearLectorDeRed({ celular: null, conexion: null })() === null);

  console.log('\nLA APP ESTÁ CABLEADA ASÍ');
  const servicio = fs.readFileSync(RAIZ + '/app/gps/servicio.js', 'utf8');
  ok('viaja adentro de `telefono`, y sin red leída `telefono` queda como antes',
    /const red = redDelTelefono\(\);[\s\S]{0,300}return \{ \.\.\.telefono, \.\.\.\(red \? \{ red \} : \{\}\)/.test(servicio));
  // `expo-cellular` lee el operador como constante al importarse: con un chip
  // a medio registrar revienta, y la app no abre
  const codigo = ['App.js', 'red.js', 'gps/servicio.js'].map(f => fs.readFileSync(RAIZ + '/app/' + f, 'utf8').replace(/\/\/[^\n]*/g, '')).join('\n');
  ok('nadie importa expo-cellular ni expo-network: se piden por su nombre, y pueden no estar',
    !/(from|require\()\s*['"]expo-(cellular|network)['"]/.test(codigo)
    && /requireOptionalNativeModule\('ExpoCellular'\)/.test(codigo) && /requireOptionalNativeModule\('ExpoNetwork'\)/.test(codigo));
  ok('y no se usa nada que pida el permiso de Teléfono', !/getCellularGenerationAsync|requestPermissionsAsync\(\)[^;]*[Cc]ellular/.test(codigo));
  const android = JSON.parse(fs.readFileSync(RAIZ + '/app/app.json', 'utf8')).expo.android;
  ok('ese permiso está bloqueado en la APK, por si una librería lo suma',
    android.blockedPermissions.includes('android.permission.READ_PHONE_STATE') && !android.permissions.some(p => /READ_PHONE/.test(p)));

  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTODO EN ORDEN');
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error('LA SUITE SE CAYÓ:', e.stack); process.exit(1); });
