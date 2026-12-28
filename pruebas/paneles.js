// Los paneles web, por lectura: lo que salió de la revisión del 8/9
// (REVISION-2026-09-08.md, P1–P7) y no se ve usándolos, sólo leyéndolos.
//
// Son comprobaciones sobre el código fuente —como `vendor` y `tiles` con el
// service worker—: no hay navegador acá. Lo que se defiende es que nadie
// "simplifique" una de estas líneas sin que una suite lo diga.
const RAIZ = require('path').join(__dirname, '..');
const fs = require('fs');
const leer = (f) => fs.readFileSync(RAIZ + '/' + f, 'utf8');

let fallas = 0;
const ok = (n, c, e) => {
  if (c !== true) fallas++;
  console.log((c === true ? '  ok   ' : '  FALLA') + '  ' + n + (e !== undefined ? '  → ' + JSON.stringify(e) : ''));
};

const sw = leer('project/service-worker.js');
const despacho = leer('project/despacho.html');
const creador = leer('server/creador.html');
const central = leer('server/central.html');
const prototipo = leer('project/Prototipo.html');
const realtime = leer('project/realtime.js');

console.log('\nP1. EL SERVICE WORKER NO GUARDA LO QUE ES DE ALGUIEN');
{
  // El orden importa: la regla de la credencial va ANTES de cualquier caché
  const iFetch = sw.indexOf("addEventListener('fetch'");
  const iAuth = sw.indexOf("req.headers.has('authorization')");
  const iTile = sw.indexOf('ES_TILE.test(url)');
  ok('toda petición con Authorization va a la red', iAuth > iFetch && iFetch > 0);
  ok('y se decide antes que las tiles y las librerías', iAuth < iTile);
  for (const ruta of ['marca', 'gerencia', 'perfil', 'grabacion', 'informe', 'creador', 'central']) {
    ok(`/${ruta} está en NUNCA_CACHEAR`, new RegExp('NUNCA_CACHEAR = \\[[\\s\\S]*?\\\\/' + ruta + '[\\s\\S]*?\\];').test(sw));
  }
  ok('/auth/ y /admin/ siguen ahí', /\/\\\/auth\\\/\//.test(sw) && /\/\\\/admin\\\/\//.test(sw));
  const v = (sw.match(/CACHE_NAME = 'coop-r14-v(\d+)'/) || [])[1];
  ok('CACHE_NAME subió (v54 o más)', Number(v) >= 54, v);
}

console.log('\nP2. BABEL CON INTEGRITY EN LOS TRES');
{
  const hash = (prototipo.match(/babel\.min\.js" integrity="(sha384-[^"]+)"/) || [])[1];
  ok('Prototipo.html lo tiene', !!hash, hash);
  for (const [n, h] of [['despacho.html', despacho], ['creador.html', creador], ['central.html', central]]) {
    const tag = (h.match(/<script src="https:\/\/unpkg\.com\/@babel\/standalone@[^"]+"[^>]*>/) || [])[0] || '';
    ok(`${n} lleva el mismo hash`, !!hash && tag.includes(`integrity="${hash}"`), tag.slice(0, 90));
    ok(`${n} con crossorigin`, /crossorigin="anonymous"/.test(tag));
  }
  ok('y React/ReactDOM siguen con el suyo en Despacho',
     (despacho.match(/react(-dom)?@18\.3\.1[^>]*integrity="sha384-/g) || []).length === 2);
}

console.log('\nP3. EL GERENTE NO PIERDE LA SESIÓN AL RECARGAR');
{
  const m = despacho.match(/localStorage\.getItem\('r14_dispatch_session'\)[\s\S]{0,400}?return ([^\n]+);/);
  const linea = m ? m[1] : '';
  ok('la sesión guardada vale para dispatch Y manager',
     /role === 'dispatch'/.test(linea) && /role === 'manager'/.test(linea), linea);
}

console.log('\nP4. AL RECONECTAR SE VUELVE A LA RUTA QUE SE MIRABA');
{
  const onopen = (despacho.match(/ws\.onopen = \(\) => \{([\s\S]*?)\};/) || [])[1] || '';
  ok('onopen manda identify', /type: 'identify'/.test(onopen));
  ok('y vuelve a pedir la ruta mirada', /type: 'watch'/.test(onopen) && /rutaMiradaRef/.test(onopen), onopen.trim().slice(0, 160));
  ok('cambiarRuta la recuerda', /rutaMiradaRef\.current = routeId;/.test(despacho));
}

console.log('\nP5. SALIR REVOCA EL TOKEN EN EL SERVIDOR');
{
  const logout = (despacho.match(/const logout = \(\) => \{([\s\S]*?)\n  \};/) || [])[1] || '';
  ok('Despacho llama a POST /auth/logout', /\/auth\/logout/.test(logout) && /method: 'POST'/.test(logout));
  ok('con el token de la sesión', /Authorization: 'Bearer ' \+ session\.token/.test(logout));
  ok('y borra lo local igual', /removeItem\('r14_dispatch_session'\)/.test(logout));
  ok('la app web del chofer también (realtime.js)', /function logout\([^)]*\)[\s\S]*?\/auth\/logout/.test(realtime) && /\n    logout,\n/.test(realtime));
  ok('y la llama al salir', /RealtimeClient\.logout\(/.test(prototipo));
}

console.log('\nP6. «N EN RUTA» CUENTA LA CADENA, NO TODO LO QUE SE VE');
{
  ok('el panel guarda los conteos del servidor',
     /enRuta: msg\.totalOnRoute/.test(despacho) && /sinSenal: msg\.sinSenal/.test(despacho) &&
     /yendo: msg\.yendo/.test(despacho) && /ausentes: msg\.ausentes/.test(despacho));
  ok('y la cabecera los usa', /routeInfo\.enRuta \?\? units\.length/.test(despacho) && /SIN SEÑAL`/.test(despacho) && /YENDO`/.test(despacho));
  ok('con `units.length` sólo de respaldo para un servidor viejo', !/`EN VIVO · \$\{units\.length\} EN RUTA`/.test(despacho));
}

console.log('\nP7. LOS TIEMPOS RELATIVOS CORREN AUNQUE CAIGA EL SOCKET');
{
  ok('hay un reloj de 1 s en el panel', /setInterval\(\(\) => setAhora\(Date\.now\(\)\), 1000\)/.test(despacho));
  const iLista = despacho.indexOf('{units.map(u => {');
  const lista = despacho.slice(iLista, iLista + 20_000);   // la tarjeta de cada unidad
  ok('la lista existe', iLista > 0);
  ok('la lista de unidades no llama Date.now() en el render', !/Date\.now\(\)/.test(lista));
  ok('«EN TRÁFICO · N MIN» y «OÍDO HACE N S» usan el reloj', /ahora - \(u\.trafico \? u\.traficoDesde/.test(lista) && /ahora - u\.oidoEn/.test(lista));
  ok('y la lista se atenúa sin conexión', /opacity: connected \? 1 : 0\.55/.test(despacho));
  ok('el reloj atrasado del teléfono se dice', /EL RELOJ DEL TELÉFONO ATRASA/.test(lista) && /relojAtrasadoS >= 30/.test(lista));
}

console.log('\nA7. LA WEB DEL CHOFER VE EL TRÁFICO (Y LAS FOTOS)');
{
  ok('gapMeta lleva el tráfico de los dos lados',
     /aheadTrafico:\s*\{ enTrafico: !!myGaps\?\.aheadEnTrafico/.test(prototipo) && /behindTrafico:\s*\{ enTrafico: !!myGaps\?\.behindEnTrafico/.test(prototipo));
  ok('el modelo del HUD lo calcula por lado (traficoMin, traficoConfirmado)', /traficoMin: Math\.max\(0, Math\.round/.test(prototipo) && /\.\.\.trafico\(t\)/.test(prototipo));
  ok('la instrucción tiene la rama «mantén» hacia el embotellamiento', /Mantén: no te apures hacia el embotellamiento/.test(prototipo) && /hud\.front\.enTrafico/.test(prototipo));
  ok('y el rótulo del lado dice «en tráfico N min» / «parada N min»', /'en tráfico' : 'parada'\} \$\{lado\.traficoMin\} min/.test(prototipo));
  ok('realtime.js emite las fotos', /msg\.type === 'photo_msg'/.test(realtime) && /emit\('photo', msg\)/.test(realtime));
  ok('y la web las pone en el hilo (en vivo y del historial)',
     /RealtimeClient\.on\('photo'/.test(prototipo) && /it\.kind === 'photo'/.test(prototipo) && /<img src=\{msg\.photo\}/.test(prototipo));
  ok('Despacho dice cuando el GPS viene simulado', /u\.gpsSimulado && \(/.test(despacho) && /GPS SIMULADO/.test(despacho));
  // TRUCOS pasos 2 y 3: el sospechoso con su motivo, el impreciso con sus metros
  ok('y cuando es sospechoso, con el motivo', /u\.gpsSospechoso && !u\.gpsSimulado && \(/.test(despacho) && /GPS SOSPECHOSO · /.test(despacho) && /CLAVADO EN EL TRAZADO/.test(despacho));
  ok('y cuando es impreciso, con los metros', /u\.gpsImpreciso && \(/.test(despacho) && /GPS IMPRECISO · ±\{u\.precisionM\} M/.test(despacho));
  // Desde el 11/9 va «Paradas» entre GPS y Tráfico: las que MIDIÓ el servidor,
  // las haya avisado el chofer o no. Son dos columnas distintas a propósito y
  // la diferencia entre las dos es el dato (revisión del 10/9, E10).
  ok('la tabla «Señal y presencia» tiene GPS, Paradas y Tráfico',
     /'GPS', 'Paradas', 'Tráfico', 'Tardías'\]/.test(despacho) && /avisosSinParada \? `/.test(despacho) &&
     /s\.paradas \? `\$\{s\.paradas\}/.test(despacho));
  ok('la web del chofer también manda `precision` con cada posición', /precision: Math\.round\(accuracy\)/.test(realtime));
  // Tanda 4 de la revisión del 10/9: la web del chofer a la par de la app nativa
  ok('el SOS de la web va por POST /sos y sólo dice «enviada» si llegó', /HTTP_URL \+ '\/sos'/.test(realtime) && /async function sendSos/.test(realtime) && /if \(r && r\.ok\) \{ setEmergencyFired\(true\); setSosFallo\(false\); \}\s*else setSosFallo\(/.test(prototipo) && /NO SALIÓ/.test(prototipo));
  ok('el GPS simulado sólo existe en demo, y va marcado como simulado', /const DEMO = !!window\.MODO_DEMO/.test(realtime) && /if \(DEMO\) \{ startSimulatedGps\(\); return; \}/.test(realtime) && /simulado: true,/.test(realtime));
  ok('y el servidor le dice a la web si está en demo', /window\.MODO_DEMO = \$\{ES_DEMO\}/.test(leer('server/index.js')));
  ok('sin GPS la web lo dice en vez de inventar', /emit\('gps', \{ ok: false, motivo \}\)/.test(realtime) && /SIN GPS/.test(prototipo));
  ok('las unidades sin señal van huecas y apagadas en el mapa del chofer', /if \(unit\.sinSenal\) \{/.test(prototipo) && /function sinSenalPinHtml/.test(prototipo));
  ok('el watchPosition se guarda y se para; startGps no se duplica', /watchId = navigator\.geolocation\.watchPosition/.test(realtime) && /clearWatch\(watchId\)/.test(realtime) && /if \(watchId !== null \|\| gpsInterval\) return;/.test(realtime));
  ok('el chofer web puede avisar tráfico (WS o POST /trafico)', /function setTrafico/.test(realtime) && /HTTP_URL \+ '\/trafico'/.test(realtime) && /ESTOY EN TRÁFICO/.test(prototipo));
  ok('«EN VIVO · N» usa totalOnRoute del servidor', /state\.totalOnRoute/.test(prototipo) && /Number\.isFinite\(totalOnRoute\) \? totalOnRoute/.test(prototipo));
  // Tanda 5a: lo que el gerente y el creador no veían
  ok('Números elige la ruta y dice su alcance', /routeId=\$\{encodeURIComponent\(ruta\)\}/.test(despacho) && /Toda la empresa/.test(despacho));
  ok('Unidades activas sobre la flota, y la inactiva apagada con «hace N d»', /'Unidades activas'/.test(despacho) && /SIN ACTIVIDAD/.test(despacho));
  ok('vueltas, cumplimiento y salidas por persona', /'Persona', 'Rol', 'Turnos', 'Horas', 'Vueltas', 'Cumple', 'Salidas', 'Unidades'/.test(despacho) && /sinAtribuir/.test(despacho));
  ok('la tendencia por día se dibuja', /resumenGer\.porDia\.map\(d =>/.test(despacho));
  ok('el pie dice de cuántas vueltas sale el cumplimiento (sinBrecha)', /no tuvieron con quién/.test(despacho));
  ok('entradas tardías en «Señal y presencia» y el CSV de paradas', /'Tardías'\]/.test(despacho) && /\['paradas', 'paradas'\]/.test(despacho));
  ok('el creador ve unidades-día del mes y la última señal', /unidadesDiaMes/.test(leer('server/creador.html')) && /nunca reportó GPS/.test(leer('server/creador.html')));
  const v = (sw.match(/CACHE_NAME = 'coop-r14-v(\d+)'/) || [])[1];
  ok('CACHE_NAME subió (v62 o más)', Number(v) >= 62, v);
  // Tanda 1 de la revisión del 10/9: las horas por persona, en pantalla
  ok('Números tiene la tabla «Por persona» con las horas que se liquidan', /resumenGer\.porPersona\.map\(p =>/.test(despacho) && /'Persona', 'Rol', 'Turnos', 'Horas', 'Vueltas', 'Cumple', 'Salidas', 'Unidades'/.test(despacho));
}

console.log('\nLO QUE SALIÓ DE RECORRER LAS PANTALLAS (28/10)');
{
  // `var(--brand)` no existía: «Respaldar ahora» era texto blanco sin fondo,
  // un botón invisible. Toda variable que se usa tiene que estar definida.
  const definidas = new Set([...creador.matchAll(/--([A-Za-z0-9]+)\s*:/g)].map(m => m[1]));
  const sueltas = [...new Set([...creador.matchAll(/var\(--([A-Za-z0-9]+)/g)].map(m => m[1]))].filter(v => !definidas.has(v));
  ok('el creador no usa colores sin definir', sueltas.length === 0, sueltas);
  const defC = new Set([...central.matchAll(/--([A-Za-z0-9]+)\s*:/g)].map(m => m[1]));
  const suelC = [...new Set([...central.matchAll(/var\(--([A-Za-z0-9]+)/g)].map(m => m[1]))].filter(v => !defC.has(v));
  ok('ni la central', suelC.length === 0, suelC);
  ok('la central no guarda nada en localStorage', !/localStorage/.test(central.replace(/\/\/.*$/gm, '')));
  ok('la web del chofer va a pantalla completa en el teléfono', /html\.telefono \.header/.test(prototipo) && /completo=\{telefono\}/.test(prototipo));
  ok('«Olvidé mi contraseña» dice qué hacer (no es un enlace muerto)', !/href="#"/.test(prototipo) && /Pídele a Despacho/.test(prototipo));
  ok('nada de pasajeros ni vueltas inventadas en la puerta', !/42 pasajeros/.test(prototipo) && !/RAÚL MAMANI/.test(prototipo));
  ok('el ausente no lee «eres la única unidad en ruta»', /const ausente = presencia === 'ausente'/.test(prototipo) && /YENDO A LA RUTA/.test(prototipo));
  ok('los mensajes viejos del chat llevan el día', /function horaChat/.test(prototipo) && /function horaChat/.test(despacho));
  ok('el login de Despacho no habla de variables de entorno', !/DISPATCH_PASSWORD/.test(despacho.split('function Login(')[1]?.split('\nfunction ')[0] || ''));
  ok('«Dónde se traba» explica las anomalías en pantalla', /QUE_ES_ANOMALIA/.test(despacho) && !/está en <strong>TRUCOS/.test(despacho));
}

console.log('\nAUDITORÍA DE UI DEL 16/11, FASE 1 (AUDITORIA-UI-2026-11-16.md)');
{
  // B1: era la única pantalla sin el apagado de «reducir movimiento»
  ok('B1 · la web del chofer respeta «reducir movimiento»', /@media \(prefers-reduced-motion: reduce\)/.test(prototipo) && /microAnims: !pideMenosMovimiento\(\)/.test(prototipo));
  // B2: una brecha crítica es un pelotón, no una emergencia
  ok('B2 · el SOS no late con la brecha en rojo', !/suggestSos/.test(prototipo) && !/combiRing/.test(prototipo));
  // B8: el ✓ es una confirmación; antes salía al soltar, sin respuesta
  ok('B8 · el ✓ del SOS sale sólo con la respuesta', /resultado === 'ok' \? '✓'/.test(prototipo) && !/\{fired \? '✓' : 'SOS'\}/.test(prototipo));
  // N1: sin señal la brecha vieja se veía como una viva
  ok('N1 · la brecha de más de 10 s se dice vieja y en gris', /VIEJA_MS = 10_000, PERDIDA_MS = 60_000/.test(prototipo) && /const tono = viejo \? HUD_STATUS\.none/.test(prototipo));
  ok('N1 · al minuto el número se retira y queda «SIN SEÑAL»', /!ausente && hud\.perdido &&/.test(prototipo) && /!ausente && !hud\.perdido &&/.test(prototipo));
  ok('N1 · un reloj despierta el HUD aunque no lleguen estados', /function usarAhoraSiEnvejece/.test(prototipo) && /recibido: Date\.now\(\)/.test(prototipo));
  // N2: el primer toque arma al instante; un rebote del dedo salía de ruta
  ok('N2 · «¿SEGURO?» acepta el segundo toque recién a los 0,6 s (web y APK)', [prototipo, leer('app/App.js')].every(src => /const ARMA_SALIR_MS = 600;/.test(src) && /Date\.now\(\) - armadoEn\.current < ARMA_SALIR_MS\) return/.test(src)));
  // C2: el verde y el ámbar de estado no llegan a AA en texto chico
  ok('C2 · en Despacho, la palabra chica va en su tinta', /const tintaDeTexto = \(c\) => c === HUD\.green \? HUD\.verdeTinta : c === HUD\.amber \? HUD\.ambarTinta2 : c;/.test(despacho) && /color: tintaDeTexto\(tinta\) \|\| HUD\.dim2/.test(despacho) && /color: tintaDeTexto\(color\), marginTop: 1/.test(despacho));
  // C4: las tarjetas centraban el mapa sólo con el mouse
  ok('C4 · la tarjeta de unidad se puede usar con el teclado', /<button type="button" data-centrar=\{u\.unitId\}/.test(despacho) && /e\.stopPropagation\(\); focusUnit\(u\);/.test(despacho));
}

console.log('\nAUDITORÍA DE UI DEL 16/11, FASE 2');
{
  // N3: sin señal el mensaje se perdía y quedaba una burbuja como enviada
  ok('N3 · sin señal el texto del chofer queda en el campo, y se dice', /if \(!connectedRef\.current\) return false;/.test(prototipo) && /if \(onSendText\(text, privadoDelCanal\) === false\) \{ setNoSalio\(true\); return; \}/.test(prototipo) && /data-no-salio/.test(prototipo));
  ok('N3 · con la brecha vieja el chat tampoco manda (el socket tarda en enterarse)', /if \(hud && hud\.viejo\) \{ setNoSalio\(true\); return; \}/.test(prototipo));
  ok('N3 · un solo ✓: llegó al servidor, no «leído»', /'Tú ✓'\)/.test(prototipo) && !/Tú ✓✓/.test(prototipo));
  // B3: AUSENTE descartaba la vuelta con un solo toque
  ok('B3 · AUSENTE se declara a los 5 s y se puede deshacer', /const DESHACER_AUSENTE_MS = 5000;/.test(prototipo) && /onClick=\{\(\) => setAusenteEn\(Date\.now\(\)\)\}/.test(prototipo) && /onClick=\{\(\) => setAusenteEn\(null\)\}/.test(prototipo) && !/onClick=\{\(\) => onPresencia\('ausente'\)\}/.test(prototipo));
  // B7: la puerta era la única pantalla con la paleta oscura fija
  { const puerta = prototipo.split('function StartRouteScreen(')[1].split('\nfunction ')[0];
    ok('B7 · la puerta «Salir a ruta» sigue el tema (sin la paleta fija P)', !/\bP\.[a-z]/.test(puerta) && /background: HUD\.acento, color: HUD\.acentoInk/.test(puerta)); }
  // B5: cada dígito saltaba y se atenuaba en cada cambio, todo el turno
  ok('B5 · los dígitos quietos; el número crece sólo al cambiar de estado', !/function AnimatedDigit/.test(prototipo) && /const cambio = !!enableAnim && previo\.current !== estado;/.test(prototipo) && /estado=\{hero\.status\}/.test(prototipo));
  // B4 y B6 son hipótesis: apagadas de fábrica, se prenden con ?ensayo=
  ok('B4/B6 · los ensayos arrancan apagados y se prenden por la dirección', /barraFija: ENSAYOS\.has\('barra'\), rotuloResalta: ENSAYOS\.has\('rotulo'\)/.test(prototipo) && /localStorage\.setItem\('r14_ensayo', v\)/.test(prototipo) && /data-ensayo/.test(prototipo));
  ok('B4/B6 · la raíz conserva ?ensayo= al pasar a la app', /location\.replace\('Prototipo\.html' \+ location\.search/.test(leer('project/index.html')));
  // N8: la web no tenía el vigía de la ausencia (la lógica la cubre ausencia.js)
  ok('N8 · la web vigila la ausencia y vuelve a ruta sola', /const vigia = crearVigiaAusencia\(\);/.test(prototipo) && /titulo: 'VOLVISTE A RUTA'/.test(prototipo) && /t: lastPosition\.timestamp/.test(leer('project/realtime.js')));
  // N6: un bloqueo de 15 s sin explicación se leía como falla
  ok('N6 · «Entrar AUSENTE» no queda bloqueado sin decir por qué', !/const \[countdown, setCountdown\]/.test(prototipo) && /Entrar AUSENTE \(comer, un repuesto\)/.test(prototipo));
  // B13: el ingreso decía «Conectado» antes de hablar con nadie
  ok('B13 · el ingreso dice «Conectado» sólo si el servidor contestó', /async function alcanzable/.test(leer('project/realtime.js')) && /alcance === 'si' \? 'Conectado'/.test(prototipo) && !/>Conectado<\/span>/.test(prototipo));
  // B10: coordenadas crudas que el chofer no usa
  ok('B10 · la tarjeta del mapa no muestra coordenadas; los avisos de GPS quedan', !/realPos\.lat\.toFixed\(4\)/.test(prototipo) && /gpsError \? 'SIN GPS' : 'ESPERANDO GPS…'/.test(prototipo));
  // B11: zonas de 44 px y nada de `transition: all`
  ok('B11 · puntos de página, tema y pestañas del chat a 44 px; sin «transition: all»', /width: 44, height: 44,/.test(prototipo) && /height: 44, minWidth: 64/.test(prototipo) && /height: 44, borderRadius: 12, cursor: 'pointer', padding: '0 4px'/.test(prototipo) && !/transition: 'all/.test(prototipo));
  // B12: colores a mano según `sun`, que esquivaban los tokens y la medición
  { const hud = prototipo.split('function CenterScreen(')[1].split('\nfunction ')[0];
    ok('B12 · el HUD no escribe colores a mano', !/'#[0-9A-Fa-f]{6}'/.test(hud) && /color: HUD\.ins/.test(hud) && /color: HUD\.secundario/.test(hud)); }
}

console.log('\nAUDITORÍA DE UI DEL 16/11, FASE 4');
{
  // N9: «atendido» le prometía al chofer más de lo que el botón garantiza
  ok('N9 · al chofer le llega «Lo vio», no «lo marcó atendido» (web y APK)', [prototipo, leer('app/App.js')].every(src => /Lo vio \{/.test(src) && !/Lo marcó atendido/.test(src)));
  // C8: la etiqueta apagada iba con opacidad y la de color en blanco sobre neón
  ok('C8 · las etiquetas del mapa: hueca la apagada, tinta legible la de color', /border:1\.5px dashed \$\{HUD\.dim3\}/.test(despacho) && /color:\$\{HUD\.sobrePin\}/.test(despacho) && !/font-size:11px;color:#fff;background:\$\{colorPin\}/.test(despacho) && !/@keyframes latido/.test(despacho));
  // C3 y C5: textos de 9 a 11 px y botones de 27 en la pantalla de ocho horas
  ok('C3 · Despacho no escribe nada bajo 12 px', !/fontSize: (8|9|10|11)\b/.test(despacho) && !/dato\((8|9|10|11)[,)]/.test(despacho) && !/rotulo\(8\)/.test(despacho) && /fontSize: Math\.max\(12, Math\.round\(tam \* 0\.38\)\)/.test(despacho));
  ok('C5 · botones de fila de 32 px y, en el celular, cabecera y zoom de 44', /const btnChico = \(tinta, borde\) => \(\{\n  minHeight: 32,/.test(despacho) && !/(campo|btnSecundario|btnFantasma)\((2\d|3[01])\)/.test(despacho) && /btnIcono\(false, isMobile \? 44 : 36\)/.test(despacho) && /width: 44px !important; height: 44px !important/.test(despacho));
  // C6: 5 + 1 en Vueltas y 7 + 5 en Números
  ok('C6 · las fichas de números van en filas parejas', /className="r14-kpi6"/.test(despacho) && /className="r14-kpi12"/.test(despacho) && !/repeat\(auto-fill, minmax\(150px, 1fr\)\)/.test(despacho));
  // C7: diez botones de ancho desigual, uno de principal sin motivo
  ok('C7 · Informes es una lista con lo que trae cada uno y el mismo botón CSV', /data-informe=\{tipo\}/.test(despacho) && /<Icono n="descargar" tam=\{16\} \/>CSV/.test(despacho) && !/principal \? btnPrimario\(40\) : btnSecundario\(40\)/.test(despacho));
  // N4: «Borrar la ida» vaciaba el tramo sin vuelta. Desde el editor nuevo
  // (#83) lo guarda el historial: cada cambio, borrar incluido, pasa por
  // `setPuntos`, que anota cómo estaba, y el aviso dice cómo recuperarlo.
  ok('N4 · borrar un tramo guarda lo que había y ofrece recuperarlo',
     /const historia = \{ antes: \[\.\.\.actual\.historial\.antes\.slice\(-59\), \{ tramos: actual\.tramos, tramo: destino \}\], despues: \[\] \};/.test(despacho)
     && /onClick=\{\(\) => \{ setPuntos\(\[\]\); cambiarModo\('prolongar'\); setAviso\('Recorrido vaciado\. Deshacer lo recupera completo\.'\); \}\}/.test(despacho)
     && /onClick=\{\(\) => recorrerHistorial\(\)\}[\s\S]{0,240}↶ Deshacer/.test(despacho));
  // N5: a quién va el mensaje sólo lo decía la cabecera
  ok('N5 · el destino del mensaje va junto al campo y en el botón de enviar', /data-destino=\{privadoCon \? 'privado' : 'ruta'\}/.test(despacho) && /Para: solo \{nombreDe\(privadoCon\)\}/.test(despacho) && /aria-label=\{privadoCon \? `Enviar solo a \$\{nombreDe\(privadoCon\)\}` : 'Enviar a toda la ruta'\}/.test(despacho));
  // C1 es hipótesis (H3): la lista compacta está construida pero apagada
  ok('C1 · la lista compacta arranca apagada y se prende con ?ensayo=compacta', /const COMPACTA = ENSAYOS_DESP\.has\('compacta'\);/.test(despacho) && /localStorage\.setItem\('r14_ensayo_despacho', v\)/.test(despacho) && /\{!COMPACTA && <div style=\{\{\n\s+display: 'grid', gridTemplateColumns: '1fr 1fr'/.test(despacho) && /data-brecha=\{lado\}/.test(despacho));
  // N7: «08:04» de brecha al lado de «desde 08:04» de hora
  ok('N7 · la brecha se muestra sin cero adelante y con «min»', /function duracion\(gapStr\)/.test(despacho) && /\{duracion\(val\)\}<span/.test(despacho));
}

console.log('\nAUDITORÍA DE UI DEL 16/11, FASE 5');
{
  const landing = leer('server/landing.html');
  // E1: la página prometía «la brecha en grande» y no la mostraba. Desde el
  // 28/12 muestra las dos con la cooperativa inventada del manual, y sigue sin JavaScript.
  ok('E1 · la landing muestra la pantalla del chofer y la de Despacho, sin JavaScript', /src="\/landing\/chofer\.webp"[^>]*alt="Pantalla del chofer/.test(landing) && /class="desp" role="img" aria-label="Panel de Despacho/.test(landing) && !/<script\b/i.test(landing));
  { const pedidas = [...landing.matchAll(/\/landing\/([\w-]+\.(?:webp|jpg|svg))/g)].map(m => m[1]);
    ok('L1 · cada imagen que pide la landing está en server/landing', pedidas.length >= 5 && pedidas.every(f => fs.existsSync(RAIZ + '/server/landing/' + f)), pedidas.filter(f => !fs.existsSync(RAIZ + '/server/landing/' + f))); }
  // VALOR.md §4: nadie midió esto, y no se escribe
  ok('L2 · la landing no promete lo que no está medido', !/menos accidentes|más pasajeros|funciona sin señal|fracción de los datos/i.test(landing));
  // Desde www el panel abriría sin mapa: Geoapify autoriza sólo a app.
  ok('L3 · «Ya soy cliente» lleva al dominio de la app', /class="entrar" href="https:\/\/app\.microstempo\.com\/despacho\.html"/.test(landing));
  // X1: el voseo era un chiste interno; el software tutea
  { const textos = [prototipo, despacho, leer('server/creador.html'), leer('app/App.js'), leer('app/hud.js'), leer('server/index.js')].join('\n');
    ok('X1 · ninguna pantalla ni mensaje del servidor vosea', !/(?<![\p{L}])(Deslizá|Mantené|Apurá|Aflojá|Tocá|Ingresá|Escribí|Elegí|Probá|Esperá|salís|tenés|podés|querés|vos)(?![\p{L}])/iu.test(textos)); }
  // 28/12, pedido de Karma: los clientes son «empresas de transporte». Se miran
  // los textos, no los comentarios ni los nombres internos (rutas, claves, archivos).
  { const sinComentarios = t => t.replace(/<!--(?!WHATSAPP)[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/g, '$1');
    const internos = /\.cooperativas?\b|'cooperativas'|\bcooperativas?:|icono="cooperativas"|\w*Cooperativa(?:s|Ficha)\b|\bNuevaCooperativa\b/g;
    const quedan = ['project/Prototipo.html', 'project/despacho.html', 'server/creador.html', 'server/central.html', 'server/landing.html', 'server/privacidad.html', 'server/consentimiento.html', 'app/App.js', 'app/hojas.js']
      .filter(f => /cooperativa/i.test(sinComentarios(leer(f)).replace(internos, '')));
    ok('X2 · ninguna pantalla ni documento le dice «cooperativa» a un cliente', quedan.length === 0, quedan); }
}

console.log(fallas === 0 ? '\nTODO EN ORDEN' : `\n${fallas} FALLAS`);
process.exit(fallas ? 1 : 0);
