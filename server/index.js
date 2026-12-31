// Servidor de control de flota — tiempo real
// Recibe GPS de cada combi, calcula gaps, distribuye a todos.

// La hora de Perú por defecto, en producción. Sin `TZ` en el despliegue el
// servidor corría en UTC: «hoy», los días de la tendencia, el objetivo por
// día de la semana (de 19:00 a 24:00 usaba el del día siguiente) y los CSV
// iban cinco horas corridos, y el aviso del arranque no lo leía nadie
// (auditoría 11/11). Una `TZ` puesta sigue mandando. En la demo no se toca:
// las pruebas calculan lo esperado con la hora de la máquina.
if (!process.env.TZ && String(process.env.MODO || '').trim().toLowerCase() !== 'demo') {
  process.env.TZ = 'America/Lima';
}

const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// Compartido con las herramientas de consola (ver `base.js` y `empresa.js`)
const { openDatabase, hashPassword, hashPasswordAsync, verifyPassword, verifyPasswordAsync, idLimpio, idReservado } = require('./base');
const { montarPanelDelCreador } = require('./creador');
const { montarCentral } = require('./central');
const marca = require('./marca');
const respaldo = require('./respaldo');
// Las llaves de arranque y la lista de las que ya no son secretas.
const claves = require('./claves');
const { crearEstimadorDeReloj } = require('./reloj');

const app = express();
// La versión del framework no le sirve a nadie que no esté buscando por
// dónde entrar. Ver REVISION-2026-09-08.md, S7.
app.disable('x-powered-by');
// El tope de cuerpo de `express.json()` viene en 100 kB, y eso era MÁS CHICO
// que lo que este servidor dice aceptar:
//
//   - el trazado de una ruta admite 2000 puntos por tramo, o sea ~148 kB con
//     los dos tramos. Cargar un recorrido real denso fallaba con un
//     PayloadTooLargeError crudo —un HTML de Express, no un JSON— antes de
//     llegar a ninguna de las validaciones lindas de más abajo;
//   - el logo de una cooperativa llega hasta ~195 kB.
//
// 1 MB deja las dos cosas holgadas y sigue siendo un tope. Lo pesado de
// verdad —audio y fotos— no pasa por acá: va por el WebSocket, que tiene sus
// propios límites y su cupo por minuto.
app.use(express.json({ limit: '1mb' }));

// ─── CORS ────────────────────────────────────────────────────
// Permite que la app (en otro dominio) hable con este servidor.
// Sin esto, el navegador bloquea la conexión por seguridad.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  // Preflight del navegador antes de un POST con JSON
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ─── CABECERAS DE SEGURIDAD ──────────────────────────────────
// Sin dependencia nueva (no hay `helmet`): son cinco cabeceras y un CSP.
// Ver REVISION-2026-09-08.md, S7. El CSP es a la medida de lo que los
// paneles usan de verdad y no puede ser más estricto sin romperlos:
//   - `'unsafe-inline'` y `'unsafe-eval'` en script: los tres HTML compilan
//     con Babel standalone EN EL NAVEGADOR (`<script type="text/babel">`),
//     que es evaluar en caliente. Es el precio de "sin build".
//   - `unpkg.com`: React, ReactDOM, Babel, Leaflet (con su `integrity`).
//   - fuentes de Google, tiles de Geoapify y del mapa propio (`'self'`).
//   - `connect-src` con `wss:`/`ws:`: el WebSocket del tiempo real.
// `frame-ancestors 'none'` es el equivalente de `X-Frame-Options: DENY` en
// CSP; se dejan los dos porque no todos los navegadores viejos leen el CSP.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://maps.geoapify.com https://*.geoapify.com",
  "connect-src 'self' https: wss: ws:",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Sólo la entiende un navegador que ya llegó por HTTPS; sobre HTTP la
  // ignora, así que ponerla siempre no molesta y en producción (Railway,
  // HTTPS) fuerza el candado por seis meses.
  res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});

// ─── ESTADO GLOBAL ───────────────────────────────────────────
// Acá vivem todos los datos en tiempo real.
// En memoria por ahora — cuando el servidor se reinicia, se borran.
// Más adelante esto irá a una base de datos.

// El mapa de unidades vivas, con un índice por ruta. `units` es el Map plano
// de siempre; `unitsByRoute` (routeId → Set) evita barrer la flota entera para
// armar el estado de una ruta. La mutación pasa SIEMPRE por `ponerUnidad` /
// `quitarUnidad` para que el índice no se separe del mapa; el porqué, el número
// medido y el verificador de invariante están en `indice-unidades.js`.
const { crearIndiceUnidades } = require('./indice-unidades');
const { crearDetectorDeParada } = require('./parada');
const { crearRitmo, mediana, CELDA_M } = require('./ritmo');
const { puntoEnMetros } = require('./senal');
const velocidad = require('./velocidad');
const { crearDetectorDeFarsa } = require('./farsa');
const {
  units,
  unitsByRoute,
  poner: ponerUnidad,
  quitar: quitarUnidad,
  deRuta: unidadesDeRuta,
} = crearIndiceUnidades();
// units = { "V-247": { unitId, lat, lng, speed, timestamp, routeProgress }, ... }

const clients = new Map();
// clients = { websocket → unitId }

const tokenDeSocket = new Map();
// tokenDeSocket = { websocket → el token con el que se identificó }
// Existe para poder RE-VALIDAR la sesión mientras la conexión sigue abierta.
// Un WebSocket se autenticaba una sola vez, al conectar, y después vivía de
// esa confianza: revocar una sesión —suspender la cooperativa, el
// vencimiento a los 30 días— borraba la fila y no cortaba el socket.

const profiles = new Map();
// profiles = { unitId (persona) → { name, alias, role, routeId, vehicleId } }

const gpsOwner = new Map();
// gpsOwner = { vehicleId → websocket que reporta la posición de ese vehículo }
// Y la PERSONA que tiene el mando, por cualquier canal (REVISION-2026-09-10.md,
// C2): con la pantalla apagada el socket muere y el chofer sigue por HTTP,
// así que el dueño no puede ser sólo un socket. `oidoEn` es la última
// posición aceptada. El mando se toma ESTANDO EN RUTA, no entrando (opción B,
// 30/10): declarar «ruta» lo toma aunque otro lo tenga —es el relevo—;
// declarar «ausente» o mandar una posición lo toma sólo si nadie lo tiene
// vivo. Identificarse ya no lo toma: entrar con la clave en la puerta no es
// salir a ruta. Al relevado se le contesta `gpsRole: false` y se le descartan
// las posiciones: dos teléfonos ya no se intercalan. Ver `relevados`.
const duenoDe = new Map();
// duenoDe = { vehicleId → { personId, oidoEn } }
// Solo una conexión por vehículo: si el chofer y el cobrador reportaran
// los dos, la unidad saltaría entre los dos celulares.

// ─── HISTORIAL DE CHAT (SQLite) ──────────────────────────────
// Los últimos mensajes del grupo (texto, voz y SOS) se guardan en una
// base SQLite para que quien se conecta vea la conversación en curso.
// En Railway: montar un volumen y apuntar DB_FILE ahí (p. ej.
// DB_FILE=/data/r14.db) para que el historial sobreviva redeploys.

// better-sqlite3 es un módulo NATIVO: si el binario no coincide con el
// Node que corre (versión, arquitectura o libc), el proceso muere con
// "Segmentation fault" sin dejar mensaje — un crash-loop mudo. Antes de
// cargarlo de verdad lo probamos en un proceso hijo: así un módulo roto
// se convierte en un aviso claro en vez de tumbar el servidor.
function probeNativeSqlite() {
  try {
    require('child_process').execFileSync(
      process.execPath, ['-e', "require('better-sqlite3')"],
      { cwd: __dirname, stdio: 'ignore', timeout: 20000 }
    );
    return null;
  } catch (e) {
    if (e.signal) return `el módulo nativo murió con ${e.signal} (Node ${process.version})`;
    return `no se pudo cargar el módulo nativo (Node ${process.version})`;
  }
}

const nativeProblem = probeNativeSqlite();

if (nativeProblem) {
  // Sin base no hay logins ni historial: en vez de reiniciar en bucle,
  // el servidor queda en pie explicando el problema.
  console.error('BASE DE DATOS NO DISPONIBLE:', nativeProblem);
  console.error('Suele ser un desajuste de versión de Node: better-sqlite3 requiere Node 22.');
  app.get('/ping', (req, res) => {
    res.status(503).json({ status: 'degradado', error: 'base de datos no disponible', detail: nativeProblem });
  });
  app.use((req, res) => {
    res.status(503).type('html').send(`<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Control de flota — base de datos no disponible</title>
<style>body{margin:0;padding:32px 20px;background:#03060a;color:#EAF4FF;
font-family:system-ui,sans-serif;line-height:1.6}.b{max-width:560px;margin:0 auto}
h1{font-size:20px;margin:0 0 12px}code{background:#10161d;border:1px solid #232b36;
border-radius:6px;padding:2px 6px;font-size:14px}.d{color:#8FA8C0;font-size:14px}</style>
<div class="b">
  <h1>Base de datos no disponible</h1>
  <p class="d">${nativeProblem}</p>
  <p>El componente de base de datos no pudo cargarse, así que el servidor no
     puede autenticar ni guardar historial. El servicio quedó en pie para
     poder diagnosticarlo en vez de reiniciarse en bucle.</p>
  <p><strong>Causa habitual:</strong> la versión de Node del deploy no es la 22.
     Verificar que <code>engines</code> y <code>.nvmrc</code> pidan Node 22 y
     volver a desplegar con caché limpia.</p>
</div>`);
  });
  const degraded = http.createServer(app);
  degraded.listen(process.env.PORT || 3001, () => {
    console.error(`Servidor DEGRADADO en puerto ${process.env.PORT || 3001}`);
  });
  return;
}

const Database = require('better-sqlite3');
// Volver a un respaldo (PENDIENTES 0.3): con RESTAURAR_DESDE puesto, ANTES de
// abrir la base —con la base cerrada mover archivos es seguro—. En otro
// proceso y esperándolo, porque bajar de la copia afuera es asíncrono y acá
// todavía no hay nada que pueda esperar. Si falla, no se arranca con la base
// de siempre como si nada: se dice y se sale (ver `restaurar.js`).
if (String(process.env.RESTAURAR_DESDE || '').trim()) {
  if (!process.env.DB_FILE) {
    console.error('✖ RESTAURAR_DESDE necesita DB_FILE: sin saber dónde vive la base no hay qué reemplazar.');
    process.exit(1);
  }
  try {
    require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'restaurar.js'), 'al-arrancar'],
      { stdio: 'inherit', env: process.env });
  } catch {
    console.error('✖ No se pudo restaurar (el motivo está arriba). La base actual NO se tocó.');
    console.error('  Corrige RESTAURAR_DESDE o sácala de las variables, y vuelve a desplegar.');
    process.exit(1);
  }
}
// En producción, `DB_FILE` es obligatoria y su carpeta tiene que EXISTIR: es
// el volumen montado. Antes `openDatabase` creaba la carpeta que faltaba, y
// con el volumen sin montar el servidor arrancaba con una base vacía en el
// disco del contenedor (auditoría 11/11, medido).
const EN_PRODUCCION = String(process.env.MODO || '').trim().toLowerCase() !== 'demo';
if (EN_PRODUCCION) {
  if (!process.env.DB_FILE) {
    console.error('✖ En producción falta DB_FILE: la base tiene que vivir en el volumen (por ejemplo /data/r14.db).');
    console.error('  Para probar sin volumen, MODO=demo.');
    process.exit(1);
  }
  if (!fs.existsSync(path.dirname(path.resolve(process.env.DB_FILE)))) {
    console.error(`✖ La carpeta de DB_FILE no existe (${path.dirname(process.env.DB_FILE)}): el volumen no está montado.`);
    console.error('  No se arranca con una base nueva en el disco del contenedor: el próximo despliegue la borraría.');
    process.exit(1);
  }
}
const db = openDatabase(Database, { crearCarpeta: !EN_PRODUCCION });
// En producción, la base es la configurada o no hay servidor. `openDatabase`
// cae a `server/r14.db` y después a memoria para que una demo arranque igual;
// en producción eso es un desastre silencioso: con el volumen sin montar el
// servidor arrancaba con una cooperativa NUEVA y vacía, `/ping` contestaba
// 200, todos los tokens dejaban de valer y lo que se escribía se perdía en el
// próximo deploy (revisión previa a la APK, 31/10: medido).
if (String(process.env.MODO || '').trim().toLowerCase() !== 'demo' && process.env.DB_FILE &&
    (!db || path.resolve(db.name) !== path.resolve(process.env.DB_FILE))) {
  console.error(`✖ No se pudo abrir la base configurada (DB_FILE=${process.env.DB_FILE}).`);
  console.error('  En producción no se arranca con otra: revisa que el volumen esté montado.');
  process.exit(1);
}
// La memoria caliente de la vez anterior (PENDIENTES 0.12): las vueltas en
// curso, los desvíos abiertos, la presencia de cada combi… Se lee ACÁ, antes
// de que el arranque cierre como «cortado» lo que quedó abierto, para no
// cerrar lo que se va a retomar. Se vuelve a poner en memoria al final, justo
// antes de escuchar (ver `retomarMemoria`). Ver `server/memoria.js`.
const memoria = require('./memoria');
const operadores = require('./operadores');
const { crearZip } = require('./zip');
const RETOMAR_MS = Number(process.env.RETOMAR_MS || 10 * 60_000);
// Si este arranque es para volver a un respaldo, la memoria de esa copia es
// de otro momento: no se retoma.
//
// Sólo si ESTE arranque restauró. Con `RESTAURAR_DESDE` todavía puesta (el
// log pide sacarla «cuando confirmes») cada deploy tiraba las vueltas en
// curso aunque la restauración ya se hubiera hecho y no se repitiera
// (auditoría 11/11). La marca de la restauración dice cuándo fue.
const RESTAURADA_AHORA = (() => {
  const pedido = String(process.env.RESTAURAR_DESDE || '').trim();
  if (!pedido || !process.env.DB_FILE) return false;
  try {
    const m = JSON.parse(fs.readFileSync(path.join(path.dirname(process.env.DB_FILE), 'restaurado.json'), 'utf8'));
    return m.pedido === pedido && Date.now() - m.en < 10 * 60_000;
  } catch { return true; }   // sin marca legible, lo prudente es no retomar
})();
const MEMORIA_PREVIA = process.env.MEMORIA === '0' || RESTAURADA_AHORA ? null
  : memoria.leerPrevia(db, { retomarMs: RETOMAR_MS });
const ABIERTOS_A_RETOMAR = memoria.abiertosDe(MEMORIA_PREVIA);

// La salud (PENDIENTES 0.2): base que lee y escribe, disco, respaldo, hora,
// WAL y bucle de eventos. Se crea acá, antes que nada que escriba, para que
// cualquier error de base de cualquier lado quede anotado (ver `salud.js`).
const { crearSalud, vigilar, avisarAfuera, textoDeAlerta, TEXTOS: TEXTOS_SALUD } = require('./salud');

// La copia de los respaldos fuera del servidor (PENDIENTES 0.3): cada
// respaldo verificado se sube cifrado a un almacenamiento S3 aparte. Lo que
// pasó con la última se guarda acá para /salud y el panel del creador.
const copiaAfuera = require('./copia-afuera');
const configCopia = copiaAfuera.configDe();
const estadoCopia = {
  configurada: !!configCopia && !configCopia.error,
  error: (configCopia && configCopia.error) || null,
  revisada: false,          // ¿ya se miró qué hay afuera al arrancar?
  ultimaOk: null,           // { clave, en, bytes }
  ultimoFallo: null,        // { motivo, en }
};
if (estadoCopia.error) console.error('COPIA AFUERA: ' + estadoCopia.error);
// Si falla (un corte de red, el almacenamiento caído) se reintenta a los 5,
// 15 y 60 minutos: antes quedaba 6 h atrasada hasta el próximo respaldo
// (revisión integral del 04/11). Un reintento pendiente se descarta si
// entretanto salió una copia más nueva.
const REINTENTOS_COPIA_MIN = [5, 15, 60];
// Una sola subida por respaldo a la vez: al arrancar, la sincronización y el
// respaldo del arranque podían subir el mismo archivo juntos
const copiasEnVuelo = new Map();   // nombre → promesa
function subirCopia(nombre, intento = 0) {
  if (copiasEnVuelo.has(nombre)) return copiasEnVuelo.get(nombre);
  const p = subirCopiaUnaVez(nombre, intento).finally(() => copiasEnVuelo.delete(nombre));
  copiasEnVuelo.set(nombre, p);
  return p;
}
async function subirCopiaUnaVez(nombre, intento) {
  if (!estadoCopia.configurada || !db || db.memory) return null;
  let r;
  try {
    // La RUTA, no el contenido: se lee, comprime, cifra y sube por partes
    r = await copiaAfuera.subir(configCopia, nombre, path.join(respaldo.dirDe(db.name), nombre));
  } catch (e) { r = { ok: false, motivo: e.message }; }
  if (r.ok) {
    estadoCopia.ultimaOk = { clave: r.clave, en: Date.now(), bytes: r.bytes };
    console.log(`Copia afuera: ${r.clave} (${Math.round(r.bytes / 1024)} kB, cifrada)`);
  } else {
    estadoCopia.ultimoFallo = { motivo: r.motivo, en: Date.now() };
    const espera = REINTENTOS_COPIA_MIN[intento];
    console.error(`COPIA AFUERA FALLÓ (${nombre}): ${r.motivo}` + (espera ? ` — se reintenta en ${espera} min` : ''));
    if (espera) {
      const pedidaEn = Date.now();
      setTimeout(() => {
        if (estadoCopia.ultimaOk && estadoCopia.ultimaOk.en > pedidaEn) return;
        if (!fs.existsSync(path.join(respaldo.dirDe(db.name), nombre))) return;   // ya se rotó
        subirCopia(nombre, intento + 1);
      }, espera * 60_000).unref();
    }
  }
  return r;
}
// Al arrancar: qué es lo último que hay afuera (para no decir «vieja» por
// un reinicio) y, si el último respaldo del volumen no está, subirlo.
async function sincronizarCopia() {
  if (!estadoCopia.configurada || !db || db.memory) return;
  try {
    const afuera = await copiaAfuera.listar(configCopia);
    if (afuera[0]) estadoCopia.ultimaOk = { clave: afuera[0].clave, en: afuera[0].cuando || Date.now(), bytes: afuera[0].bytes };
    estadoCopia.revisada = true;
    const locales = respaldo.listar(respaldo.dirDe(db.name));
    const ultimo = locales[locales.length - 1];
    if (ultimo && !afuera.some(x => x.clave === `${configCopia.prefijo}${ultimo.archivo}.gz.enc`)) await subirCopia(ultimo.archivo);
  } catch (e) {
    estadoCopia.revisada = true;
    estadoCopia.ultimoFallo = { motivo: e.message, en: Date.now() };
    console.error('COPIA AFUERA: no se pudo mirar el almacenamiento: ' + e.message);
  }
}

const salud = crearSalud({
  db, respaldo,
  copiaAfuera: () => estadoCopia,
  demo: String(process.env.MODO || '').trim().toLowerCase() === 'demo',
  dirApp: __dirname,
  permitirDiscoDeApp: process.env.BASE_EN_DISCO_DE_APP === '1',
  discoCriticoMb: Number(process.env.DISCO_CRITICO_MB || 100),
  discoAvisoMb: Number(process.env.DISCO_AVISO_MB || 500),
});
// Cada SQL se compila UNA vez. `db.prepare(...)` dentro de las funciones del
// camino caliente (la sesión de cada pedido, el turno, la ruta, la combi)
// compilaba en cada llamada: medido a 2000 unidades, el 17 % del tiempo del
// hilo único se iba en compilar lo mismo (optimización del 28/10). Nada usa
// `.pluck`, `.raw` ni `.iterate`, que es lo que haría peligroso compartir una
// sentencia. El tope es por si algún día se arma SQL con datos adentro: pasado
// ese número se compila como antes, sin crecer.
{
  const preparar = db.prepare.bind(db);
  const compiladas = new Map();
  db.prepare = (sql) => {
    let st = compiladas.get(sql);
    if (st) return st;
    st = preparar(sql);
    if (compiladas.size < 2000) compiladas.set(sql, st);
    return st;
  };
}
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,          -- 'chat' | 'voice' | 'photo' | 'sos'
    unitId TEXT,
    driverName TEXT,
    text TEXT,                   -- solo kind='chat'
    duration INTEGER,            -- segundos, solo kind='voice'
    data TEXT,                   -- data-URL base64: audio si kind='voice',
                                 -- imagen si kind='photo'
    lat REAL, lng REAL,          -- solo kind='sos'
    timestamp INTEGER NOT NULL
  )
`);

// ─── RUTAS ───────────────────────────────────────────────────
// Cada ruta es un mundo aparte: sus unidades, sus brechas, su chat.
// Cada una define su objetivo de brecha y cuánto dura el recorrido,
// porque no son iguales entre rutas.
db.exec(`
  CREATE TABLE IF NOT EXISTS routes (
    routeId TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    targetGapMin REAL NOT NULL DEFAULT 2,
    durationMin INTEGER NOT NULL DEFAULT 50,
    createdAt INTEGER NOT NULL
  )
`);

const DEFAULT_ROUTE = process.env.DEFAULT_ROUTE || 'R-14';

// `idLimpio` (arriba, desde base.js) limita los identificadores a un juego de
// caracteres seguro. Sin eso, alguien con cuenta de Despacho podía dar de alta
// una unidad llamada "<img onerror=...>" y ejecutar código en el navegador de
// los demás encargados — con su sesión abierta.

// Agrega una columna solo si falta: así las bases ya existentes migran
// solas sin perder nada.
function addColumnIfMissing(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  }
  return false;
}

// ─── EMPRESAS ────────────────────────────────────────────────
// Un nivel arriba de las rutas: empresa → rutas → vehículos y personas.
// Hasta acá esto era "el sistema de la R-14". Con la empresa, una misma
// instalación atiende a varias cooperativas sin que ninguna vea a la otra:
// la empresa es el borde de TODO lo que se consulta.
//
// Y una regla dura, que es la que sostiene el aislamiento: toda cuenta
// pertenece a una empresa. No existe la cuenta sin empresa que ve todo. El
// nivel de arriba —el nuestro— vive fuera de la aplicación (ver
// `empresa.js` y la sección "Niveles de seguridad" del README), no es un rol
// más del mismo login. Si el panel que puede todo se abriera con una
// contraseña más, el nivel de arriba dejaría de existir.
db.exec(`
  CREATE TABLE IF NOT EXISTS companies (
    companyId TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ruc TEXT,                              -- para los papeles, opcional
    contacto TEXT,                         -- a quién llamar, opcional
    activa INTEGER NOT NULL DEFAULT 1,
    createdAt INTEGER NOT NULL
  )
`);

// Avisos del nivel de arriba a una cooperativa (deuda, mantenimiento):
// banner en su panel de Despacho hasta que alguien lo marque visto. Los
// manda el creador (server/cooperativas.js `aviso`); acá viven la tabla y
// las dos puertas con las que Despacho los lee y los marca.
db.exec(`
  CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    companyId TEXT NOT NULL,
    routeId TEXT,              -- NULL = para toda la cooperativa
    texto TEXT NOT NULL,
    creadoEn INTEGER NOT NULL,
    vistoEn INTEGER,           -- NULL = pendiente
    vistoPor TEXT
  )
`);

const DEFAULT_COMPANY = idLimpio(process.env.DEFAULT_COMPANY) || 'R14';

if (db.prepare('SELECT COUNT(*) AS c FROM companies').get().c === 0) {
  db.prepare('INSERT INTO companies (companyId, name, createdAt) VALUES (?, ?, ?)')
    .run(DEFAULT_COMPANY,
      String(process.env.DEFAULT_COMPANY_NAME || 'Empresa de Transportes Juliaca').slice(0, 80),
      Date.now());
  console.log(`Empresa inicial creada: ${DEFAULT_COMPANY}`);
}

function companyOf(companyId) {
  if (!companyId) return null;
  return db.prepare('SELECT * FROM companies WHERE companyId = ?').get(companyId) || null;
}

// A qué empresa se engancha lo que ya existía. Normalmente la inicial; si
// esa no está (una base vieja pudo haberla renombrado), la más antigua.
function empresaBase() {
  const c = companyOf(DEFAULT_COMPANY) ||
    db.prepare('SELECT * FROM companies ORDER BY createdAt LIMIT 1').get();
  return c ? c.companyId : DEFAULT_COMPANY;
}

// Le pone dueño a una tabla que antes no lo tenía. El relleno corre en cada
// arranque, no solo al crear la columna: una fila sin empresa quedaría
// invisible para todos los paneles, y eso se ve como datos perdidos.
function ligarAEmpresa(tabla, porRuta) {
  addColumnIfMissing(tabla, 'companyId', 'TEXT');
  let n = 0;
  // Lo que cuelga de una ruta hereda la empresa de esa ruta: es más fiel que
  // mandar todo a la empresa inicial, y en una base con varias ya cargadas es
  // la diferencia entre migrar bien y mezclarlas.
  if (porRuta) {
    n += db.prepare(`
      UPDATE ${tabla}
         SET companyId = (SELECT r.companyId FROM routes r WHERE r.routeId = ${tabla}.routeId)
       WHERE companyId IS NULL AND routeId IN (SELECT routeId FROM routes)
    `).run().changes;
  }
  n += db.prepare(`UPDATE ${tabla} SET companyId = ? WHERE companyId IS NULL`)
    .run(empresaBase()).changes;
  if (n) console.log(`${tabla}: ${n} fila(s) sin empresa`);
}

ligarAEmpresa('routes', false);

if (db.prepare('SELECT COUNT(*) AS c FROM routes').get().c === 0) {
  db.prepare('INSERT INTO routes (routeId, name, targetGapMin, durationMin, companyId, createdAt) VALUES (?, ?, ?, ?, ?, ?)')
    .run(DEFAULT_ROUTE, 'Terminal Sur ↔ Huancané', 2, 50, empresaBase(), Date.now());
  console.log(`Ruta inicial creada: ${DEFAULT_ROUTE}`);
}

function routeOf(routeId) {
  return db.prepare('SELECT * FROM routes WHERE routeId = ?').get(routeId) || null;
}

function allRoutes() {
  return db.prepare('SELECT * FROM routes ORDER BY routeId').all();
}

// Las rutas de UNA empresa. Es la que se usa en todo lo que mira un
// despachador: `allRoutes()` queda para lo interno del servidor.
function routesOfCompany(companyId) {
  if (!companyId) return [];
  return db.prepare('SELECT * FROM routes WHERE companyId = ? ORDER BY routeId').all(companyId);
}

// ¿Esta ruta es de esta empresa? La pregunta que se hace antes de dejar
// tocar cualquier cosa colgada de una ruta.
function rutaDeEmpresa(routeId, companyId) {
  if (!routeId || !companyId) return false;
  const r = routeOf(routeId);
  return !!r && r.companyId === companyId;
}

// ─── GEOMETRÍA DE LA RUTA (por tramos) ───────────────────────
// Una combi no recorre una línea: hace un CIRCUITO. Sale por un lado y
// vuelve por otro, y muchas veces la vuelta va por calles distintas (mano
// única) o por la misma calle en sentido contrario.
//
// Por eso el recorrido se guarda en dos tramos, IDA y VUELTA, cada uno con
// su propia polilínea. El progreso se mide dentro del tramo y después se
// convierte a una coordenada del circuito completo (0 = salida de la ida,
// 1 = fin de la vuelta), que es la que necesitan las brechas: dos combis se
// comparan sobre la misma rueda aunque una vaya de ida y la otra de vuelta.
//
// Una ruta puede tener solo IDA: ahí el circuito es ese tramo y funciona
// como antes.
// ─── VARIANTES DEL RECORRIDO ─────────────────────────────────
// Una ruta no siempre se maneja igual. Hay desvíos PROGRAMADOS —una obra que
// dura tres meses, el mercado de los domingos que cierra dos cuadras— donde
// el trazado real cambió y va a seguir cambiado un tiempo. Con un solo
// recorrido por ruta, eso obligaba a redibujarlo y a perder el original.
//
// Por eso una ruta tiene VARIANTES: cada una con su ida y su vuelta. Una
// está activa y es la que mide; las demás quedan guardadas para el día que
// haga falta. Activar otra recalcula progreso y brechas al instante, porque
// el cálculo vive en el servidor.
//
// Cuándo NO usar una variante: para un embotellamiento de dos horas no vale
// la pena — para eso está silenciar el desvío, que ya existe. La variante es
// para cuando el recorrido cambió de verdad.
db.exec(`
  CREATE TABLE IF NOT EXISTS route_variants (
    variantId INTEGER PRIMARY KEY AUTOINCREMENT,
    routeId TEXT NOT NULL,
    name TEXT NOT NULL,                -- "Recorrido normal", "Obra Circunvalación"
    activa INTEGER NOT NULL DEFAULT 0, -- una sola por ruta
    desde INTEGER,                     -- vigencia programada, opcional
    hasta INTEGER,
    createdAt INTEGER NOT NULL
  )
`);
// Vigencia SEMANAL ("los domingos"): días 0-6 como los da Date.getDay(),
// guardados "0" o "0,6". Existe porque varios recorridos cambian todos los
// domingos, y la vigencia por fechas obligaba a activarlos a mano cada
// semana. OJO: el día se mira con la hora LOCAL del servidor — en el
// despliegue tiene que estar TZ=America/Lima, o "domingo" empezaría el
// sábado a las 19:00 de Juliaca (el contenedor pelado corre en UTC).
addColumnIfMissing('route_variants', 'dias', 'TEXT');

const VARIANTE_BASE = 'Recorrido normal';

// Los puntos cuelgan de la VARIANTE, no de la ruta.
const CREAR_ROUTE_POINTS = `
  CREATE TABLE IF NOT EXISTS route_points (
    variantId INTEGER NOT NULL,
    leg TEXT NOT NULL DEFAULT 'ida',   -- 'ida' | 'vuelta'
    seq INTEGER NOT NULL,              -- orden del punto DENTRO del tramo
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    PRIMARY KEY (variantId, leg, seq)
  )
`;
db.exec(CREAR_ROUTE_POINTS);

// routeId → variantId de las rutas cuyo recorrido se acaba de migrar. Vacío
// en un arranque normal; se usa una sola vez, más abajo, para las vueltas.
let variantesMigradas = new Map();

// Historia de esta tabla, en tres versiones:
//   v1  (routeId, seq)             — el recorrido de una sola pieza
//   v2  (routeId, leg, seq)        — partido en ida y vuelta
//   v3  (variantId, leg, seq)      — colgando de la variante
// En SQLite cambiar una clave primaria significa rehacer la tabla, así que
// se detecta la versión por la clave real y se migra lo que haya: en v1 todo
// pasa a ser la ida, y en cualquier caso el recorrido que existía se
// convierte en la variante activa de su ruta.
{
  const info = db.prepare('PRAGMA table_info(route_points)').all();
  const clave = info.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name).join(',');
  if (clave !== 'variantId,leg,seq') {
    const tieneLeg = info.some(c => c.name === 'leg');
    // Todo en UNA transacción: eran pasos sueltos (renombrar, crear, copiar,
    // borrar) y un corte en el medio dejaba la tabla vieja huérfana y la ruta
    // sin trazado, sin aviso (auditoría 11/11). SQLite deshace también el
    // RENAME y el CREATE si algo falla.
    db.transaction(() => {
    db.exec('ALTER TABLE route_points RENAME TO route_points_viejo');

    // Cada ruta que tenía recorrido estrena su variante base, ya activa
    const conRecorrido = db.prepare('SELECT DISTINCT routeId FROM route_points_viejo').all();
    const insVar = db.prepare('INSERT INTO route_variants (routeId, name, activa, createdAt) VALUES (?, ?, 1, ?)');
    const deRuta = new Map();
    for (const r of conRecorrido) {
      deRuta.set(r.routeId, insVar.run(r.routeId, VARIANTE_BASE, Date.now()).lastInsertRowid);
    }

    db.exec(CREAR_ROUTE_POINTS);
    const insPunto = db.prepare('INSERT INTO route_points (variantId, leg, seq, lat, lng) VALUES (?, ?, ?, ?, ?)');
    const viejos = db.prepare(
      `SELECT routeId, ${tieneLeg ? 'leg' : "'ida' AS leg"}, seq, lat, lng FROM route_points_viejo`
    ).all();
    db.transaction(() => {
      for (const p of viejos) insPunto.run(deRuta.get(p.routeId), p.leg, p.seq, p.lat, p.lng);
    })();

    db.exec('DROP TABLE route_points_viejo');
    // Se guarda para más abajo: las vueltas ya guardadas de estas rutas se
    // midieron con este mismo trazado y hay que atarlas a su variante, pero
    // la tabla `laps` todavía no existe en este punto del arranque.
    variantesMigradas = deRuta;
    if (viejos.length) {
      console.log(`Recorridos migrados a variantes: ${deRuta.size} ruta(s), ${viejos.length} punto(s)`);
    }
    })();
  }
}

const TRAMOS = ['ida', 'vuelta'];

// La variante base de una ruta, creándola si todavía no tiene ninguna. Toda
// ruta tiene al menos una: así el trazador siempre sabe sobre qué dibujar.
function varianteBase(routeId) {
  const v = db.prepare('SELECT * FROM route_variants WHERE routeId = ? ORDER BY variantId LIMIT 1').get(routeId);
  if (v) return v;
  const id = db.prepare('INSERT INTO route_variants (routeId, name, activa, createdAt) VALUES (?, ?, 1, ?)')
    .run(routeId, VARIANTE_BASE, Date.now()).lastInsertRowid;
  return db.prepare('SELECT * FROM route_variants WHERE variantId = ?').get(id);
}

// La variante que está midiendo ahora mismo. Si por lo que fuera ninguna
// quedó activa, se activa la base: una ruta sin variante activa no mediría
// nada, y eso se vería como "el recorrido se borró solo".
function varianteActiva(routeId) {
  const v = db.prepare('SELECT * FROM route_variants WHERE routeId = ? AND activa = 1 ORDER BY variantId LIMIT 1')
    .get(routeId);
  if (v) return v;
  const base = varianteBase(routeId);
  db.prepare('UPDATE route_variants SET activa = 1 WHERE variantId = ?').run(base.variantId);
  return { ...base, activa: 1 };
}

function variantesDe(routeId) {
  return db.prepare(`
    SELECT v.*,
      (SELECT COUNT(*) FROM route_points p WHERE p.variantId = v.variantId) AS puntos
    FROM route_variants v WHERE v.routeId = ? ORDER BY v.variantId
  `).all(routeId);
}

// Metros entre dos puntos GPS. A escala de una ruta urbana alcanza con
// aplanar la Tierra: se corrige la longitud por el coseno de la latitud.
const METROS_POR_GRADO = 111_320;
function metrosEntre(aLat, aLng, bLat, bLng) {
  const kLng = Math.cos((aLat + bLat) / 2 * Math.PI / 180);
  const dLat = (bLat - aLat) * METROS_POR_GRADO;
  const dLng = (bLng - aLng) * METROS_POR_GRADO * kLng;
  return Math.hypot(dLat, dLng);
}

// Geometrías en memoria: { routeId → { ida, vuelta, largoTotalM } }
// Cada tramo es { puntos, acumulado, largoM }; acumulado[i] son los metros
// desde el inicio del tramo hasta el punto i, para no recalcularlo en cada
// posición GPS (llegan cada 3 s por unidad).
const geometrias = new Map();

function armarTramo(puntos) {
  if (puntos.length < 2) return null;
  const acumulado = [0];
  for (let i = 1; i < puntos.length; i++) {
    acumulado[i] = acumulado[i - 1] +
      metrosEntre(puntos[i - 1].lat, puntos[i - 1].lng, puntos[i].lat, puntos[i].lng);
  }
  return { puntos, acumulado, largoM: acumulado[acumulado.length - 1] };
}

// Los puntos que se leen son los de la variante ACTIVA: activar otra y
// recargar acá es todo lo que hace falta para que cambie el trazado con el
// que se miden progreso, brechas y desvíos de esa ruta.
// Las versiones de cada recorrido (H37, 2/12). Guardar un recorrido
// REEMPLAZA los puntos: si alguien borraba la ida y guardaba, no había vuelta
// desde el panel (sólo un respaldo de la base entera, que deshace todo lo
// demás). Cada guardado deja acá una copia de lo que quedó, con quién y
// cuándo; se guardan las últimas VERSIONES_POR_VARIANTE de cada variante.
// Recuperar una NO la guarda: el editor la carga como un dibujo más, y se
// guarda con «Guardar recorrido», como siempre.
db.exec(`
  CREATE TABLE IF NOT EXISTS route_point_versions (
    versionId INTEGER PRIMARY KEY AUTOINCREMENT,
    variantId INTEGER NOT NULL,
    routeId TEXT NOT NULL,
    savedAt INTEGER NOT NULL,
    savedBy TEXT,                      -- null: lo que había antes del historial
    ida TEXT NOT NULL,                 -- JSON [[lat, lng], …]
    vuelta TEXT NOT NULL,
    largoIdaM INTEGER NOT NULL,
    largoVueltaM INTEGER NOT NULL
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_route_point_versions ON route_point_versions (variantId, versionId)');
const VERSIONES_POR_VARIANTE = 20;

function puntosDeVariante(variantId, leg) {
  return db.prepare(
    'SELECT lat, lng FROM route_points WHERE variantId = ? AND leg = ? ORDER BY seq'
  ).all(variantId, leg);
}

function cargarGeometria(routeId) {
  const variante = varianteActiva(routeId);
  const ida = armarTramo(puntosDeVariante(variante.variantId, 'ida'));
  const vuelta = armarTramo(puntosDeVariante(variante.variantId, 'vuelta'));
  if (!ida) { geometrias.delete(routeId); return null; }

  const geo = {
    ida, vuelta,
    largoTotalM: ida.largoM + (vuelta ? vuelta.largoM : 0),
    variantId: variante.variantId,
    varianteNombre: variante.name,
  };
  geometrias.set(routeId, geo);
  return geo;
}

function geometriaDe(routeId) {
  if (geometrias.has(routeId)) return geometrias.get(routeId);
  return cargarGeometria(routeId);
}

// Todas las geometrías se cargan al arrancar
for (const r of allRoutes()) cargarGeometria(r.routeId);

// Proyecta una posición sobre UN tramo.
// Devuelve { metros, desvioM, rumbo } — rumbo es la dirección del tramo en
// ese punto, en grados, que sirve para saber por cuál de los dos va la combi
// cuando ida y vuelta comparten la calle.
function proyectarEnTramo(tramo, lat, lng) {
  const { puntos, acumulado } = tramo;
  let mejor = { dist2: Infinity, metros: 0, rumbo: null };
  for (let i = 0; i < puntos.length - 1; i++) {
    const a = puntos[i], b = puntos[i + 1];
    // Se trabaja en metros locales para que el eje X no pese menos que el Y
    const kLng = Math.cos(a.lat * Math.PI / 180);
    const bx = (b.lng - a.lng) * METROS_POR_GRADO * kLng;
    const by = (b.lat - a.lat) * METROS_POR_GRADO;
    const px = (lng - a.lng) * METROS_POR_GRADO * kLng;
    const py = (lat - a.lat) * METROS_POR_GRADO;

    const largo2 = bx * bx + by * by;
    // t = cuánto del segmento se recorrió, recortado a [0,1] para que la
    // proyección no se escape más allá de los extremos
    const t = largo2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / largo2));
    const dist2 = (px - t * bx) ** 2 + (py - t * by) ** 2;
    if (dist2 < mejor.dist2) {
      mejor = {
        dist2,
        metros: acumulado[i] + t * Math.sqrt(largo2),
        rumbo: Math.atan2(bx, by) * 180 / Math.PI,
      };
    }
  }
  return { metros: mejor.metros, desvioM: Math.sqrt(mejor.dist2), rumbo: mejor.rumbo };
}

// Diferencia entre dos rumbos, siempre entre 0 y 180 grados
function difRumbo(a, b) {
  if (a === null || b === null) return null;
  let d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// Cuánto más cerca tiene que estar un tramo del otro para ganar por cercanía
// sola. Por debajo de eso se considera empate y decide el sentido de marcha.
const EMPATE_M = 25;

// Proyecta una posición sobre el recorrido completo.
// 'previo' es lo que se sabe de esa unidad: { tramo, rumbo } — el rumbo es
// hacia dónde venía yendo, que es lo que desempata cuando ida y vuelta van
// por la misma calle en sentidos opuestos.
// Devuelve { progreso 0..1 del CIRCUITO, tramo, progresoTramo, desvioM }
// o null si la ruta no tiene geometría.
function proyectarEnRuta(routeId, lat, lng, previo) {
  const geo = geometriaDe(routeId);
  if (!geo) return null;

  const candidatos = [{ leg: 'ida', tramo: geo.ida, p: proyectarEnTramo(geo.ida, lat, lng) }];
  if (geo.vuelta) {
    candidatos.push({ leg: 'vuelta', tramo: geo.vuelta, p: proyectarEnTramo(geo.vuelta, lat, lng) });
  }

  let elegido;
  if (candidatos.length === 1) {
    elegido = candidatos[0];
  } else {
    const [a, b] = candidatos.slice().sort((x, y) => x.p.desvioM - y.p.desvioM);
    if (b.p.desvioM - a.p.desvioM > EMPATE_M) {
      // Uno está claramente más cerca: son calles distintas
      elegido = a;
    } else if (previo && previo.rumbo !== null && previo.rumbo !== undefined) {
      // Empate: van por la misma calle. Gana el tramo cuyo sentido coincide
      // con hacia dónde se está moviendo la combi.
      const dA = difRumbo(previo.rumbo, a.p.rumbo);
      const dB = difRumbo(previo.rumbo, b.p.rumbo);
      elegido = (dB !== null && dA !== null && dB < dA) ? b : a;
    } else if (previo && previo.tramo) {
      // Sin rumbo (parada, o primer punto): se queda en el que venía
      elegido = candidatos.find(c => c.leg === previo.tramo) || a;
    } else {
      elegido = a;
    }
  }

  const progresoTramo = elegido.tramo.largoM > 0
    ? Math.max(0, Math.min(1, elegido.p.metros / elegido.tramo.largoM)) : 0;

  // Coordenada del circuito completo: la vuelta arranca donde termina la ida
  const recorridoM = elegido.leg === 'vuelta'
    ? geo.ida.largoM + elegido.p.metros
    : elegido.p.metros;
  const progreso = geo.largoTotalM > 0
    ? Math.max(0, Math.min(1, recorridoM / geo.largoTotalM)) : 0;

  return {
    progreso,
    // Metros sobre el circuito completo. Es la coordenada con la que se mide
    // si una combi AVANZA (la parada sostenida de parada.js): en metros y
    // no en fracción, porque "150 m en 3 minutos" es lo que un chofer
    // entiende, y porque un circuito de 8 km y uno de 25 km no pueden
    // compartir un umbral en porcentaje.
    recorridoM,
    tramo: elegido.leg,
    progresoTramo,
    desvioM: elegido.p.desvioM,
    rumbo: elegido.p.rumbo,
  };
}

// Migración única desde el chat-history.json de la versión anterior
const LEGACY_FILE = path.join(__dirname, 'chat-history.json');
if (db.prepare('SELECT COUNT(*) AS c FROM messages').get().c === 0 && fs.existsSync(LEGACY_FILE)) {
  try {
    const old = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'));
    const ins = db.prepare(`
      INSERT INTO messages (kind, unitId, driverName, text, duration, data, lat, lng, timestamp)
      VALUES (@kind, @unitId, @driverName, @text, @duration, @data, @lat, @lng, @timestamp)
    `);
    db.transaction(items => items.forEach(it => ins.run({
      text: null, duration: null, data: null, lat: null, lng: null, ...it,
    })))(old);
    fs.renameSync(LEGACY_FILE, LEGACY_FILE + '.imported');
    console.log(`Migrados ${old.length} mensajes del JSON a SQLite`);
  } catch (e) {
    console.error('Migración del historial fallida:', e.message);
  }
}

// Los mensajes viejos (de cuando había una sola ruta) pasan a la ruta inicial
if (addColumnIfMissing('messages', 'routeId', 'TEXT')) {
  db.prepare('UPDATE messages SET routeId = ? WHERE routeId IS NULL').run(DEFAULT_ROUTE);
  console.log('Historial migrado a la ruta ' + DEFAULT_ROUTE);
}

// De qué vehículo salió el mensaje, para que el historial diga lo mismo
// que se vio en vivo (antes de esto, unitId era a la vez persona y unidad)
if (addColumnIfMissing('messages', 'vehicleId', 'TEXT')) {
  db.prepare('UPDATE messages SET vehicleId = unitId WHERE vehicleId IS NULL').run();
}

// Destinatario de un mensaje privado. Es un VEHÍCULO, no una persona: la
// conversación es "Despacho ↔ esa combi", así que la ven tanto el chofer como
// su cobrador. NULL = mensaje del grupo, lo ve toda la ruta.
addColumnIfMissing('messages', 'toVehicleId', 'TEXT');

// Y el privado con una PERSONA (31/10), además del de la combi. Con varias
// combis por persona (habilitaciones) el privado de combi quedó de los dos
// lados del borde: el de hoy en M-05 ve lo que Despacho le escribió al de
// ayer, y lo que es de Pedro —sus horas, «pasa por la oficina»— lo leía su
// cobrador y el que manejara M-05 después. Ahora hay dos:
//   toVehicleId  Despacho ↔ esa combi: lo ven los que van arriba hoy y los
//                que la manejen después. Lo de la calle.
//   toPersonId   Despacho ↔ esa persona: la sigue a cualquier combi y ruta,
//                y no lo ve nadie más. Lo personal.
// Nunca los dos a la vez. NULL en los dos = el grupo de la ruta.
addColumnIfMissing('messages', 'toPersonId', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_persona ON messages (toPersonId, id) WHERE toPersonId IS NOT NULL');

// Qué clase de emergencia fue el SOS. Se elige DESPUÉS de disparar —en una
// emergencia real nadie navega un menú, así que deslizar manda la alerta ya—
// y por eso vive como UPDATE sobre la fila que el disparo dejó: NULL es el
// SOS genérico, que es como nace cada uno y como queda si nadie eligió.
// "Falla mecánica", "accidente" y "policía" no movilizan lo mismo: uno pide
// una grúa, otro una ambulancia, el tercero es otra llamada.
addColumnIfMissing('messages', 'sosTipo', 'TEXT');
const SOS_TIPOS = { mecanica: 'Falla mecánica', accidente: 'Accidente', policia: 'Policía' };
// Cuánto tiempo después de disparar se puede elegir (o corregir) el tipo. La
// emergencia se atiende en minutos: pasado esto, cambiar el tipo ya no ayuda
// a nadie y solo edita la historia. Configurable para poder probarlo.
const SOS_TIPO_VENTANA_MS = Number(process.env.SOS_TIPO_VENTANA_MS || 15 * 60_000);

// Quién atendió el SOS y cuándo (31/10). «ATENDIDO» era un botón de ESA
// pantalla: los otros Despachos seguían viendo la emergencia abierta, nadie
// sabía quién la había tomado, y un SOS que llegaba mientras el panel
// recargaba no volvía a aparecer. Ahora es de la base: los abiertos llegan
// al conectar, y atender uno lo cierra en todos los paneles. NULL = abierto.
// `atendidoPor` es la cuenta (el informe dice quién y cuánto tardó).
addColumnIfMissing('messages', 'atendidoPor', 'TEXT');
addColumnIfMissing('messages', 'atendidoEn', 'INTEGER');
db.exec("CREATE INDEX IF NOT EXISTS idx_sos_abiertos ON messages (timestamp) WHERE kind = 'sos' AND atendidoEn IS NULL");
// Hasta cuándo un SOS sin atender se sigue mostrando al conectar: el de
// anteayer que nadie marcó no es una emergencia en curso.
const SOS_ABIERTO_MS = Number(process.env.SOS_ABIERTO_MS || 24 * 60 * 60_000);
// Hasta cuándo el que pidió ayuda se entera, al reconectar, de que Despacho
// ya lo vio: con la pantalla apagada el socket estaba muerto cuando se marcó.
const SOS_VISTO_MS = Number(process.env.SOS_VISTO_MS || 2 * 60 * 60_000);

// El logo de la cooperativa, como data-URL. Va en la fila de la empresa y no
// en un archivo: son ~100 kB, se piden una vez por sesión, y guardarlos en
// disco obligaría a montar un volumen aparte y a resolver el respaldo de otra
// cosa más. En la base viajan con el resto y se respaldan con el resto.
addColumnIfMissing('companies', 'logo', 'TEXT');

// El teléfono de la central de la cooperativa (PENDIENTES 0.5, 03/11): a
// dónde llamar o mandar un SMS cuando el SOS no puede salir por internet. Va
// con el login y queda guardado en el teléfono: tiene que servir justo sin
// datos. Lo carga la gerencia en Gestión → Empresa.
addColumnIfMissing('companies', 'telefonoCentral', 'TEXT');
// Y el del serenazgo de su distrito, para la lista de emergencias de la app
// (19/12). El 105, el 106 y el 116 son nacionales y van fijos; el serenazgo
// es de cada municipalidad, así que lo carga quien conoce el suyo.
addColumnIfMissing('companies', 'telefonoSerenazgo', 'TEXT');
// La velocidad y la caja negra (server/velocidad.js): APAGADAS hasta que la
// gerencia las prende. El límite es el que se juzga en toda la cooperativa.
addColumnIfMissing('companies', 'cajaNegra', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('companies', 'limiteKmh', 'INTEGER NOT NULL DEFAULT 50');
// Lo que se acepta: dígitos, con un + adelante si es internacional, entre 3
// y 15 (los cortos son anexos o números de emergencia propios). Espacios,
// guiones y paréntesis se sacan. '' es borrarlo; undefined, no tocarlo.
function telefonoValido(crudo, cual = 'El teléfono de la central') {
  if (crudo === undefined) return { sinCambio: true };
  const t = String(crudo ?? '').replace(/[\s().-]/g, '');
  if (!t) return { telefono: null };
  if (!/^\+?\d{3,15}$/.test(t)) return { error: `${cual} tiene que ser un número (dígitos, con + adelante si es internacional)` };
  return { telefono: t };
}

const HISTORY_MAX = 200;   // mensajes que recibe un cliente al conectarse

// Cuánto historial de mensajes se guarda, y por qué NO es un tope de filas.
//
// Era uno solo y global: las últimas 1000 filas de toda la base. Con una ruta
// y seis combis alcanza. Con 40 rutas no: cada cliente recibe hasta 200
// mensajes DE SU RUTA al conectarse, así que 40 rutas necesitan 8000 filas
// solo para que nadie abra el chat vacío — y el tope era 1000. Peor todavía,
// en esta misma tabla viven los SOS: una tarde de chat activo borraba las
// emergencias del mes, que son justo lo que nadie puede perder. El informe de
// emergencias y el contador del gerente salían vacíos y no había forma de
// darse cuenta mirando la pantalla.
//
// En días significa lo mismo con seis combis que con dos mil. El SOS se
// guarda mucho más que la conversación porque no es lo mismo: un "¿espero en
// el paradero?" de hace dos meses no le importa a nadie, un accidente sí.
const CHAT_DIAS = Number(process.env.CHAT_DIAS || 30);
const SOS_DIAS = Number(process.env.SOS_DIAS || 365);
// Techo de filas como cinturón, nunca como el límite de todos los días: son
// filas de texto, así que medio millón son unas decenas de MB.
const MENSAJES_MAX_FILAS = Number(process.env.MENSAJES_MAX_FILAS || 500_000);
// Cuánto contenido pesado se conserva. Configurable por entorno solo para
// poder probarlo: con los valores de producción, una suite tendría que mandar
// 20 fotos, y el cupo por minuto (6) la frenaría antes — serían cuatro
// minutos de prueba para una comprobación. Mismo criterio que SIN_SENAL_MS.
//
// Desde el 04/11 (PENDIENTES 0.8) estos topes son POR COOPERATIVA y no del
// servidor entero: eran las 30 notas y las 20 fotos más nuevas de TODAS las
// cooperativas juntas, así que con varias la foto de un choque se borraba en
// horas —y la política de privacidad dice 30 días—. Ahora manda el tiempo
// (MEDIA_DIAS) y el tope es el cinturón para el disco: una cooperativa muy
// activa ya no le borra la evidencia a las demás.
const VOICE_KEEP = Number(process.env.VOICE_KEEP) || 1500;  // notas con audio, por cooperativa
const PHOTO_KEEP = Number(process.env.PHOTO_KEEP) || 1500;  // fotos con imagen, por cooperativa
const MEDIA_DIAS = Number(process.env.MEDIA_DIAS || 30);    // lo que promete /privacidad

// LA EVIDENCIA. Despacho marca un mensaje (una foto del choque, la nota de
// voz de un pasajero agresivo, un texto) y queda fuera de toda poda: no
// pierde su contenido a los MEDIA_DIAS ni se borra a los CHAT_DIAS; se queda
// lo mismo que un SOS (SOS_DIAS). Con motivo, quién y cuándo. Con techo por
// cooperativa, para que «evidencia» no se vuelva la forma de guardar todo.
addColumnIfMissing('messages', 'evidencia', 'INTEGER');
addColumnIfMissing('messages', 'evidenciaPor', 'TEXT');
addColumnIfMissing('messages', 'evidenciaEn', 'INTEGER');
addColumnIfMissing('messages', 'evidenciaMotivo', 'TEXT');
const EVIDENCIA_MAX = Number(process.env.EVIDENCIA_MAX || 500);
// Las que todavía tienen su contenido, por tipo: es lo que recorren las dos
// podas de lo pesado
db.exec("CREATE INDEX IF NOT EXISTS idx_messages_media_viva ON messages (kind, id) WHERE data IS NOT NULL");

const insertStmt = db.prepare(`
  INSERT INTO messages (kind, unitId, driverName, routeId, vehicleId, toVehicleId, toPersonId, text, duration, data, lat, lng, timestamp)
  VALUES (@kind, @unitId, @driverName, @routeId, @vehicleId, @toVehicleId, @toPersonId, @text, @duration, @data, @lat, @lng, @timestamp)
`);
// La conversación vieja se va; el SOS viejo se queda mucho más. Se poda cada
// 6 h junto con el resto del historial y NO en cada mensaje: a esta escala
// serían miles de recorridas de tabla por hora para borrar nada.
const pruneChatStmt = db.prepare(
  "DELETE FROM messages WHERE kind != 'sos' AND evidencia IS NULL AND timestamp < @corte");
// La evidencia se va con el plazo del SOS
const pruneEvidenciaStmt = db.prepare(
  "DELETE FROM messages WHERE kind != 'sos' AND evidencia = 1 AND timestamp < @corte");
// Lo pesado de más de MEDIA_DIAS suelta su contenido (la burbuja queda)
const pruneMediaViejaStmt = db.prepare(
  "UPDATE messages SET data = NULL WHERE data IS NOT NULL AND kind IN ('voice', 'photo') AND evidencia IS NULL AND timestamp < @corte");
const pruneSosStmt = db.prepare(
  "DELETE FROM messages WHERE kind = 'sos' AND timestamp < @corte");
// El techo de filas se corta por RANGO y no con `id NOT IN (…)`. Como `id` es
// INTEGER PRIMARY KEY, "las @tope más nuevas" son "los @tope ids más altos", así
// que alcanza con buscar el corte y borrar de ahí para abajo. El `NOT IN`
// materializa @tope ids y compara fila por fila contra ese conjunto: recorre la
// tabla entera aunque no haya una sola fila para borrar. Ver `podarHistorico()`,
// donde esa diferencia se midió y era el 99 % del arranque.
// El techo cuenta y borra SÓLO lo que no es SOS: un SOS tiene su propia
// retención por tiempo (365 días) y una ráfaga de fotos o chats no puede
// empujarlo fuera del techo antes de tiempo (REVISION-2026-09-08.md, L8).
const pruneRowsStmt = db.prepare(`
  DELETE FROM messages WHERE kind != 'sos' AND evidencia IS NULL AND id <= (
    SELECT id FROM messages WHERE kind != 'sos' ORDER BY id DESC LIMIT 1 OFFSET @tope
  )
`);
// Lo pesado viejo suelta su contenido pero conserva la burbuja — el cliente
// la muestra como expirada, que es honesto: existió, ya no está.
//
// Se poda por tipo y NO en conjunto: una ráfaga de fotos no puede borrarle el
// audio a las notas de voz. Son dos presupuestos separados a propósito,
// porque una foto pesa varias veces lo que un audio y el que manda fotos no
// es necesariamente el que mandó la nota de voz que hace falta escuchar.
//
// Por cooperativa (las rutas de la empresa) y sin tocar la evidencia.
const pruneMediaStmt = db.prepare(`
  UPDATE messages SET data = NULL
  WHERE data IS NOT NULL AND kind = @kind AND evidencia IS NULL
    AND routeId IN (SELECT routeId FROM routes WHERE companyId = @empresa)
    AND id NOT IN (SELECT id FROM messages WHERE kind = @kind AND data IS NOT NULL AND evidencia IS NULL
                   AND routeId IN (SELECT routeId FROM routes WHERE companyId = @empresa)
                   ORDER BY id DESC LIMIT @conservar)
`);

// Devuelve el id de la fila guardada: el SOS lo necesita para que el tipo
// elegido después encuentre A QUÉ disparo pertenece. null si no se pudo.
function remember(item) {
  try {
    const info = insertStmt.run({ text: null, duration: null, data: null, lat: null, lng: null,
      vehicleId: null, toVehicleId: null, toPersonId: null, ...item });
    // Lo pesado sí se poda en el acto: una foto ocupa lugar de verdad y no
    // puede esperar seis horas. Las filas de texto se podan en la barrida.
    // Sólo al guardar algo pesado (antes corría con cada texto), y sólo en la
    // cooperativa de ese mensaje.
    if (item.kind === 'voice' || item.kind === 'photo') {
      const empresa = item.routeId ? (routeOf(item.routeId)?.companyId || null) : null;
      if (empresa) pruneMediaStmt.run({ kind: item.kind, conservar: item.kind === 'voice' ? VOICE_KEEP : PHOTO_KEEP, empresa });
    }
    return info.lastInsertRowid;
  } catch (e) {
    console.error('No se pudo guardar el mensaje:', e.message);
    salud.anotarFallaDeBase(e);
    return null;
  }
}

// Historial de la ruta. 'verPrivadosDe' decide qué conversación privada de
// COMBI se incluye: para una combi, la suya; para Despacho, todas las de su
// ruta ('*'); sin eso, solo el grupo. `persona` suma su privado PERSONAL, de
// cualquier ruta: la sigue aunque haya cambiado de combi. Un chofer nunca ve
// lo privado de otro.
// Cuánto de lo pesado (fotos y audios) viaja ADENTRO del historial que se
// manda al conectar. Antes lo acotaba sin querer el tope global de 20 fotos;
// con 30 días por cooperativa (PENDIENTES 0.8) nada lo acotaba, y un chat con
// muchas fotos seguidas haría bajar decenas de MB a cada celular de la ruta
// en cada reconexión —que en la calle son varias por hora—. Se llena de lo
// más nuevo a lo más viejo; lo que no entra va sin contenido y con
// `aparte: 1`, y Despacho lo pide con GET /admin/mensajes/:id/contenido.
// Una ruta normal (≈3 fotos y 20 audios en 200 mensajes) entra entera.
const HISTORIA_MEDIA_BYTES = Number(process.env.HISTORIA_MEDIA_KB || 3000) * 1000;
// Primero se trae el TAMAÑO de lo pesado, no el contenido; se decide qué
// entra y recién ahí se lee eso. Leer las 200 filas con su foto para tirar
// casi todas congelaba el servidor ~2 s por conexión con 30 días de fotos
// (revisión integral del 04/11).
function conPresupuesto(filas) {
  let gastado = 0;
  const entran = [];
  for (let i = filas.length - 1; i >= 0; i--) {
    const f = filas[i];
    const largo = f.largo || 0;
    delete f.largo;
    f.data = null;
    if (!largo) continue;
    if (f.kind === 'sos' || gastado + largo <= HISTORIA_MEDIA_BYTES) {
      if (f.kind !== 'sos') gastado += largo;
      entran.push(f);
    } else {
      f.aparte = 1;
    }
  }
  if (entran.length) {
    const datos = new Map(db.prepare('SELECT id, data FROM messages WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(entran.map(f => f.msgId))).map(r => [r.id, r.data]));
    for (const f of entran) f.data = datos.get(f.msgId) ?? null;
  }
  return filas;
}

// `verPrivadosDe` = '*' es un PANEL (ve todos los privados de la ruta). Sólo
// a los paneles les va la marca de evidencia con su motivo y quién la puso:
// el motivo («descargo por agresión») no es para el teléfono de cada chofer
// de la ruta (revisión integral del 04/11).
function recentHistory(routeId, verPrivadosDe = null, persona = null) {
  const esPanel = verPrivadosDe === '*';
  // El rol sale de la tabla users (los mensajes viejos no lo guardan)
  const filas = conPresupuesto(db.prepare(`
    SELECT m.kind, m.unitId, m.driverName, m.vehicleId, m.toVehicleId, m.toPersonId, m.text,
           m.duration, length(m.data) AS largo, m.lat, m.lng, m.timestamp,
           m.id AS sosId, m.id AS msgId, m.sosTipo, m.atendidoEn,
           m.evidencia, m.evidenciaMotivo, m.evidenciaEn,
           (SELECT COALESCE(e.alias, e.name, e.unitId) FROM users e WHERE e.unitId = m.evidenciaPor) AS evidenciaPorNombre,
           (SELECT COALESCE(a.alias, a.name, a.driverName, a.unitId) FROM users a WHERE a.unitId = m.atendidoPor) AS atendidoPorNombre,
           m.atendidoPor,
           COALESCE(u.role, 'driver') AS role
    FROM (
      SELECT id, kind, unitId, driverName, vehicleId, toVehicleId, toPersonId, text, duration, data, lat, lng,
             timestamp, sosTipo, atendidoEn, atendidoPor, evidencia, evidenciaMotivo, evidenciaEn, evidenciaPor
      FROM messages
      WHERE (routeId = @routeId
             AND ((toVehicleId IS NULL AND toPersonId IS NULL)
                  OR @todos = 1
                  OR toVehicleId = @propio))
         OR (@persona != '' AND toPersonId = @persona AND timestamp > @privadoDesde)
      ORDER BY id DESC LIMIT ${HISTORY_MAX}
    ) m
    LEFT JOIN users u ON u.unitId = m.unitId
    ORDER BY m.id ASC
  `).all({
    routeId,
    todos: esPanel ? 1 : 0,
    propio: verPrivadosDe && !esPanel ? verPrivadosDe : '',
    persona: persona || '',
    // Desde cuándo esa persona ve su privado (ver /perfil/cobradores/:id/clave)
    privadoDesde: persona ? (db.prepare('SELECT privadoDesde FROM users WHERE unitId = ?').get(persona)?.privadoDesde || 0) : 0,
  }));
  if (!esPanel) for (const f of filas) { delete f.evidencia; delete f.evidenciaMotivo; delete f.evidenciaPorNombre; delete f.evidenciaEn; }
  return filas;
}

function historyCount() {
  return db.prepare('SELECT COUNT(*) AS c FROM messages').get().c;
}

// ─── USUARIOS Y SESIONES ─────────────────────────────────────
// Registro "en el primer uso": la primera vez que una unidad entra,
// esa contraseña queda registrada; después siempre se exige la misma.
// Cuando exista el panel de Despacho, la administración de usuarios
// (altas, resets de contraseña, roles) pasa ahí.

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    unitId TEXT PRIMARY KEY,
    driverName TEXT,
    -- 'driver'    maneja y su celular reporta la posición
    -- 'collector' va arriba, ve todo, no reporta posición
    -- 'dispatch'  opera el día: administra, chatea, atiende el SOS
    -- 'manager'   mira los números y nada más (ver *Panel del gerente*)
    role TEXT NOT NULL DEFAULT 'driver',
    passHash TEXT NOT NULL,                -- formato salt:hash (scrypt)
    createdAt INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    unitId TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL
  );
`);

// Migración: última conexión de cada cuenta, para que Despacho vea de un
// vistazo quién nunca entró (típico de un alta con la clave mal dictada).
addColumnIfMissing('users', 'lastLogin', 'INTEGER');

// Qué APK tiene cada teléfono (REVISION-2026-09-10.md, P5). Lo declara la
// app al entrar (`app: { version, versionCode }` en el cuerpo del login) y
// en cada pedido con la cabecera `X-App-Version: 0.2.3/5`. Sin esto, cuando
// un APK cambia lo que manda (`simulado`, `precision`) no hay forma de saber
// quién tiene cuál, y Despacho no puede decirle a nadie «actualiza».
addColumnIfMissing('users', 'appVersion', 'TEXT');
addColumnIfMissing('users', 'appVersionCode', 'INTEGER');
// Y desde 0.11, la actualización que corre sobre esa APK: cuándo se publicó
// (`AAAAMMDD-HHmm`), o NULL si es el JavaScript que vino adentro de la APK.
// Con eso Despacho ve quién ya tomó el último arreglo sin reinstalar.
addColumnIfMissing('users', 'appActualizacion', 'TEXT');

// El APK que se reparte hoy y el más viejo que todavía sirve, por el entorno.
// La app compara su `versionCode` con los dos: por debajo del actual avisa
// «hay una nueva»; por debajo del mínimo dice que ésa ya no sirve. Sin las
// variables no avisa nada — no se inventa un número.
const APP_VERSION_ACTUAL = Number(process.env.APP_VERSION_ACTUAL) || null;
const APP_VERSION_MIN = Number(process.env.APP_VERSION_MIN) || null;
const APP_URL = String(process.env.APP_URL || '').trim() || null;
function loQueSeReparte() {
  return { versionCodeActual: APP_VERSION_ACTUAL, versionCodeMin: APP_VERSION_MIN, url: APP_URL };
}
// Lo que dice el teléfono de sí mismo: en el cuerpo (`app: { version,
// versionCode, actualizacion }`) o en la cabecera (`X-App-Version: 0.2.3/5`,
// o `0.3.0/6+20261104-1530` si corre una actualización). `null` si no dice
// nada o dice cualquier cosa.
const ACTUALIZACION_VALIDA = /^\d{8}-\d{4}$/;
function versionDeApp(req) {
  let version = null, code = null, act = null;
  const c = req.body && req.body.app;
  if (c && typeof c === 'object') { version = c.version; code = c.versionCode; act = c.actualizacion; }
  else {
    const m = String(req.headers['x-app-version'] || '').match(/^\s*([\w.-]{1,20})\/(\d{1,6})(?:\+(\d{8}-\d{4}))?\s*$/);
    if (m) { version = m[1]; code = m[2]; act = m[3]; }
  }
  code = Number(code);
  if (!Number.isInteger(code) || code <= 0) return null;
  return { version: String(version || '').slice(0, 20) || null, versionCode: code,
           actualizacion: ACTUALIZACION_VALIDA.test(String(act || '')) ? String(act) : null };
}
// Se anota sólo si cambió: el que actualizó el APK sin volver a entrar (la
// sesión dura 30 días) queda al día con su primer POST /gps.
function anotarVersionDeApp(user, req) {
  const v = versionDeApp(req);
  if (!v || (user.appVersionCode === v.versionCode && user.appVersion === v.version
             && (user.appActualizacion || null) === v.actualizacion)) return;
  db.prepare('UPDATE users SET appVersion = ?, appVersionCode = ?, appActualizacion = ? WHERE unitId = ?')
    .run(v.version, v.versionCode, v.actualizacion, user.unitId);
  user.appVersion = v.version;
  user.appVersionCode = v.versionCode;
  user.appActualizacion = v.actualizacion;
}

// Migración a multi-ruta. En users, routeId significa:
//   chofer      → la ruta en la que trabaja (obligatoria)
//   dispatch    → la ruta que administra, o NULL = supervisor de todas
if (addColumnIfMissing('users', 'routeId', 'TEXT')) {
  db.prepare("UPDATE users SET routeId = ? WHERE role = 'driver' AND routeId IS NULL")
    .run(DEFAULT_ROUTE);
  console.log('Choferes existentes asignados a la ruta ' + DEFAULT_ROUTE);
}

// A qué empresa pertenece cada persona. En users, la pareja empresa/ruta dice
// todo lo que hay que saber del alcance de una cuenta de despacho:
//   empresa + ruta   → despachador de esa ruta
//   empresa sin ruta → supervisor de esa empresa (todas sus rutas)
//   sin empresa      → nadie: la administración no lo deja pasar
ligarAEmpresa('users', true);

// ─── PERSONAS Y VEHÍCULOS ────────────────────────────────────
// Antes la cuenta ERA la unidad: el mismo `M-05` era el vehículo, el
// login y quien reportaba GPS. Con eso, si el chofer y el cobrador
// entraban con la misma clave, las dos conexiones reportaban posición
// para la misma unidad y se pisaban.
//
// Ahora se separan tres cosas:
//   users     → PERSONAS (chofer, cobrador, despacho) con su propia clave
//   vehicles  → los vehículos, que son los que aparecen en el mapa
//   vehicleId → a qué vehículo está asignada cada persona
//
// `users.unitId` sigue siendo el identificador de login para no invalidar
// las claves ya repartidas; lo que cambia es que ya no significa "el
// vehículo" sino "esta persona".

db.exec(`
  CREATE TABLE IF NOT EXISTS vehicles (
    vehicleId TEXT PRIMARY KEY,
    label TEXT,                -- placa o nombre visible, opcional
    routeId TEXT,
    createdAt INTEGER NOT NULL
  )
`);

ligarAEmpresa('vehicles', true);
// El estado de tiempo real cuenta la flota de la ruta en cada emisión (cada
// STATE_INTERVAL_MS, por ruta) para poder decir "7 de 9". Sin índice eso es
// recorrer la tabla entera cada vez; con 2000 unidades el barrido es corto,
// pero cae en el hilo único de SQLite y ahí lo corto vale.
db.exec('CREATE INDEX IF NOT EXISTS idx_vehicles_ruta ON vehicles (routeId)');

// name es OBLIGATORIO (el nombre real, para los registros de la empresa)
// y alias es OPCIONAL (como lo llaman en la ruta: "el Chino", "Pocho").
addColumnIfMissing('users', 'name', 'TEXT');
addColumnIfMissing('users', 'alias', 'TEXT');
// 'driver' | 'collector' | 'dispatch'
addColumnIfMissing('users', 'vehicleId', 'TEXT');

// Migración sin romper nada: cada cuenta existente era a la vez persona y
// vehículo, así que se crea el vehículo con su mismo código y la persona
// queda asignada ahí. Los choferes siguen entrando con la clave de antes.
if (db.prepare('SELECT COUNT(*) AS c FROM vehicles').get().c === 0) {
  const previos = db.prepare("SELECT unitId, driverName, routeId, companyId FROM users WHERE role = 'driver'").all();
  const insVeh = db.prepare('INSERT OR IGNORE INTO vehicles (vehicleId, label, routeId, companyId, createdAt) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (const p of previos) {
      insVeh.run(p.unitId, null, p.routeId || DEFAULT_ROUTE, p.companyId || empresaBase(), Date.now());
      db.prepare('UPDATE users SET vehicleId = ? WHERE unitId = ?').run(p.unitId, p.unitId);
    }
  })();
  if (previos.length) console.log(`Migrados ${previos.length} vehículos desde las cuentas existentes`);
}

// El nombre real: si no había, se usa lo que hubiera en driverName
db.prepare(`UPDATE users SET name = COALESCE(NULLIF(name, ''), NULLIF(driverName, ''), unitId)
            WHERE name IS NULL OR name = ''`).run();

// Cómo se muestra a una persona: el alias si lo tiene, el nombre si no
function displayName(p) {
  if (!p) return 'Conductor';
  return p.alias || p.name || p.driverName || p.unitId || 'Conductor';
}

function vehicleOf(vehicleId) {
  return db.prepare('SELECT * FROM vehicles WHERE vehicleId = ?').get(vehicleId) || null;
}

// ─── LAS COMBIS QUE CADA UNO PUEDE MANEJAR (habilitaciones, 30/10) ─────
// En la calle una combi la manejan varios, se prestan combis y se llama a un
// suplente. Con la combi fija en la cuenta, Pedro en M-01 hoy y en M-05
// mañana no tenía camino honesto: o una cuenta por combi, o la cuenta
// prestada —y las horas, las vueltas y el SOS a nombre de otro—.
//
// Ahora Despacho HABILITA a cada persona las combis que puede manejar (o
// «cualquiera de su ruta», el suplente comodín), y la persona ELIGE en la
// puerta en cuál sale. `users.vehicleId` sigue siendo «la combi de hoy»: todo
// lo demás (turnos, brechas, chat privado, cobradores, SOS) lo sigue leyendo
// de ahí y no cambia. La de hoy está siempre habilitada.
db.exec(`
  CREATE TABLE IF NOT EXISTS habilitaciones (
    personId TEXT NOT NULL,
    vehicleId TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    PRIMARY KEY (personId, vehicleId)
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_habilitaciones_combi ON habilitaciones (vehicleId)');
addColumnIfMissing('users', 'todaLaRuta', 'INTEGER NOT NULL DEFAULT 0');
// La combi de hoy de cada uno queda habilitada (la del alta, para los que ya
// estaban). UNA SOLA VEZ, la primera vez que existe la tabla. Corría en cada
// arranque, y eso convertía en habilitación permanente la combi que un
// comodín había ELEGIDO en la puerta: después de un deploy podía manejar al
// cobrador de esa combi ajena —cambiarle la clave y entrar como él— y
// destildar «cualquiera de su ruta» ya no le sacaba las elegidas (revisión
// integral del 04/11, confirmado con prueba).
db.exec('CREATE TABLE IF NOT EXISTS migraciones (nombre TEXT PRIMARY KEY, en INTEGER NOT NULL)');
function unaVez(nombre, hacer) {
  if (db.prepare('SELECT 1 FROM migraciones WHERE nombre = ?').get(nombre)) return;
  db.transaction(() => {
    hacer();
    db.prepare('INSERT INTO migraciones (nombre, en) VALUES (?, ?)').run(nombre, Date.now());
  })();
}
unaVez('habilitaciones_iniciales', () => db.prepare(`
  INSERT OR IGNORE INTO habilitaciones (personId, vehicleId, createdAt)
  SELECT unitId, vehicleId, ? FROM users
  WHERE role IN ('driver', 'collector') AND vehicleId IS NOT NULL
`).run(Date.now()));

// Las combis que puede elegir esta persona: las habilitadas, las de su ruta
// si es comodín, y la de hoy. Sólo de su empresa.
function combisHabilitadas(u) {
  if (!u) return [];
  const ids = new Set(db.prepare('SELECT vehicleId FROM habilitaciones WHERE personId = ?')
    .all(u.unitId).map(h => h.vehicleId));
  if (u.vehicleId) ids.add(u.vehicleId);
  if (u.todaLaRuta && u.routeId) {
    for (const v of db.prepare('SELECT vehicleId FROM vehicles WHERE routeId = ? AND companyId IS ?').all(u.routeId, u.companyId || null)) {
      ids.add(v.vehicleId);
    }
  }
  return Array.from(ids).map(vehicleOf).filter(v => v && v.companyId === u.companyId);
}

const SESSION_DAYS = 30;

// En la base se guarda la HUELLA del token (SHA-256), no el token. Estaba en
// texto plano: cada respaldo, cada copia del volumen y cada .db bajado del
// panel del creador traía llaves vivas de hasta 30 días renovables — con un
// token de Despacho sacado de un respaldo, `GET /admin/users` contestaba 200
// (auditoría 11/11, probado). El teléfono sigue guardando el token; el
// servidor sólo puede reconocerlo, no reconstruirlo. Los tokens son 192 bits
// al azar: un SHA-256 sin sal alcanza.
const huellaToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
// Migración: las sesiones de antes (48 caracteres hex) pasan a su huella (64)
{
  const viejas = db.prepare('SELECT token FROM sessions WHERE length(token) <> 64').all();
  if (viejas.length) {
    const pasar = db.prepare('UPDATE OR IGNORE sessions SET token = ? WHERE token = ?');
    db.transaction(() => { for (const v of viejas) pasar.run(huellaToken(v.token), v.token); })();
    console.log(`Sesiones: ${viejas.length} pasadas a huella (el token ya no se guarda)`);
  }
}

function createSession(unitId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, unitId, createdAt, expiresAt) VALUES (?, ?, ?, ?)')
    .run(huellaToken(token), unitId, Date.now(), Date.now() + SESSION_DAYS * 86_400_000);
  return token;
}

// El token que trae el pedido, o null. Estaba escrito a mano en cada puerta
// (`auth.startsWith('Bearer ') ? auth.slice(7) : null`); ahora que además hay
// que CERRAR sesiones hace falta el token en sí y no sólo el usuario, así que
// vive en un solo lugar.
function tokenDe(req) {
  const auth = String(req.headers?.authorization || '');
  return auth.startsWith('Bearer ') ? auth.slice(7) : null;
}

// Devuelve el usuario dueño de un token vigente, o null
// La sesión se RENUEVA con el uso: cuando a una que se está usando le queda
// menos que esto, vuelve a valer SESSION_DAYS. Con el vencimiento fijo, toda
// la flota dada de alta el mismo día quedaba afuera la misma mañana, a mitad
// de turno, un mes después de arrancar —la app borra la sesión y apaga el GPS
// al tercer 401—, y las claves que hacía falta volver a poner eran las que
// nadie recordaba (revisión previa a la APK, 31/10). Una sesión que no se usa
// en un mes sigue venciendo, y cambiar la clave o «cerrar todas» la cortan
// como siempre.
const SESION_RENOVAR_MS = 7 * 86_400_000;
// Mejor esfuerzo: con el disco lleno el UPDATE falla, y sin el try cada
// pedido autenticado daba 500 —la app entera caída por una renovación que
// puede esperar— (03/11, al armar /salud).
const renovarSesion = (token, expiresAt, ahora = Date.now()) => {
  if (expiresAt - ahora >= SESION_RENOVAR_MS) return;
  try {
    db.prepare('UPDATE sessions SET expiresAt = ? WHERE token = ?').run(ahora + SESSION_DAYS * 86_400_000, huellaToken(token));
  } catch (e) { salud.anotarFallaDeBase(e); }
};

// ¿En cuántos aparatos está usando su cuenta cada persona AHORA? (H15 y
// H17, pruebas en teléfono). El mismo chofer puede tener la sesión abierta en
// dos teléfonos, y Despacho no se enteraba: sólo lo veía en Actividad. Cada
// vez que una sesión se usa (una posición, un pedido, el socket) se anota la
// hora; cuentan las sesiones usadas en los últimos USO_RECIENTE_MS que
// todavía existen (una cerrada no cuenta, aunque se haya usado recién). Un
// teléfono en ruta con la pantalla apagada manda posiciones cada 10 s, así
// que cuenta; uno olvidado con la app cerrada, no. En memoria: es el estado de
// ahora, y un reinicio lo arma de nuevo en un par de minutos.
const USO_RECIENTE_MS = 5 * 60_000;
const usoDeSesion = new Map();        // huella del token → { unitId, en }
const aparatosAvisados = new Map();   // unitId → cuántos se le dijeron a Despacho
function anotarUsoDeSesion(huella, unitId, ahora = Date.now()) {
  const previo = usoDeSesion.get(huella);
  usoDeSesion.set(huella, { unitId, en: ahora });
  if (!previo || ahora - previo.en > USO_RECIENTE_MS) revisarAparatos(unitId, ahora);
}
function aparatosActivos(unitId, ahora = Date.now()) {
  const existe = db.prepare('SELECT 1 FROM sessions WHERE token = ?');
  let n = 0;
  for (const [huella, u] of usoDeSesion) {
    if (u.unitId === unitId && ahora - u.en <= USO_RECIENTE_MS && existe.get(huella)) n++;
  }
  return n;
}
// Si cambió cuántos aparatos tiene, a los paneles de su ruta
function revisarAparatos(unitId, ahora = Date.now()) {
  const n = aparatosActivos(unitId, ahora);
  if ((aparatosAvisados.get(unitId) || 0) === n) return;
  if (n) aparatosAvisados.set(unitId, n); else aparatosAvisados.delete(unitId);
  const t = telefonos.get(unitId);
  if (t && t.routeId) { telefonosSucios.add(t.routeId); scheduleStateBroadcast(t.routeId); }
}
// El barrido: los usos viejos se olvidan y lo que bajó se avisa
function vencerUsosDeSesion(ahora = Date.now()) {
  const tocados = new Set();
  for (const [huella, u] of usoDeSesion) {
    if (ahora - u.en > USO_RECIENTE_MS) { usoDeSesion.delete(huella); tocados.add(u.unitId); }
  }
  for (const unitId of aparatosAvisados.keys()) tocados.add(unitId);
  for (const unitId of tocados) revisarAparatos(unitId, ahora);
}

function sessionUser(token) {
  if (typeof token !== 'string' || token.length < 20) return null;
  const ahora = Date.now();
  const s = db.prepare('SELECT unitId, expiresAt FROM sessions WHERE token = ? AND expiresAt > ?')
    .get(huellaToken(token), ahora);
  if (!s) return null;
  renovarSesion(token, s.expiresAt, ahora);
  anotarUsoDeSesion(huellaToken(token), s.unitId, ahora);
  return db.prepare(
    'SELECT unitId, driverName, name, alias, role, routeId, vehicleId, companyId, appVersion, appVersionCode, appActualizacion FROM users WHERE unitId = ?'
  ).get(s.unitId) || null;
}

// Limpieza de sesiones vencidas una vez por hora
setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expiresAt <= ?').run(Date.now());
}, 3_600_000);

// Y los WebSocket abiertos con una sesión que ya no vale se cierran.
//
// Por HTTP cada pedido revalida el token; un socket se autenticaba UNA vez y
// después vivía de esa confianza para siempre. O sea que las revocaciones que
// sólo borran filas —suspender una cooperativa por falta de pago
// (`cooperativas.estado`), el vencimiento a los 30 días— no cortaban a nadie
// que dejara la conexión abierta: seguía recibiendo el estado cada 3 s con la
// posición de toda la flota, el chat con los privados, y podía seguir
// mandando posiciones y SOS. Las revocaciones por persona sí cortaban
// (`kickUnit` cierra el socket), lo que muestra que esto era un olvido y no
// una decisión.
//
// Un minuto es el retardo máximo de una revocación, y cuesta una consulta por
// conexión abierta cada minuto — a 2000 sockets, 2000 lecturas por índice
// primario por minuto, nada al lado de las 40 000 posiciones que entran en
// ese mismo minuto.
const REVISAR_SESIONES_MS = Number(process.env.REVISAR_SESIONES_MS || 60_000);
setInterval(() => {
  const ahora = Date.now();
  const vigente = db.prepare('SELECT expiresAt FROM sessions WHERE token = ? AND expiresAt > ?');
  let cerrados = 0;
  for (const [ws, token] of tokenDeSocket) {
    const fila = vigente.get(huellaToken(token), ahora);
    // Un socket abierto es una sesión en uso: se renueva (la web del chofer
    // y Despacho viven del socket, no de pedidos HTTP)
    if (fila) { renovarSesion(token, fila.expiresAt, ahora); continue; }
    cerrados++;
    try {
      ws.send(JSON.stringify({ type: 'auth_error', error: 'Tu sesión terminó. Vuelve a entrar.' }));
      ws.close();
    } catch {}
    // El `close` del socket limpia los mapas; esto es por si nunca llega.
    tokenDeSocket.delete(ws);
  }
  if (cerrados) console.log(`Sesiones revocadas: ${cerrados} conexión(es) cerradas`);
}, REVISAR_SESIONES_MS).unref();

// Mínimo al FIJAR una contraseña. El login no lo exige a propósito: las
// cuentas viejas con claves cortas tienen que poder entrar hasta que Despacho
// se las resetee, si no quedarían afuera de golpe.
const CLAVE_MINIMA = 6;
// Las contraseñas NUEVAS no llevan espacios: un espacio de más (el teclado
// los agrega después de una palabra) no se ve en el campo y deja al chofer
// afuera con una clave que él cree bien escrita (pruebas en teléfono,
// 2/12). Los campos de las apps ya los sacan al escribir; esto es por si
// llega uno igual. El login no se toca: una clave vieja con espacios sigue
// entrando por donde se la cree, y Despacho la puede resetear.
const CLAVE_SIN_ESPACIOS = 'La contraseña no puede tener espacios';
const claveConEspacios = (clave) => /\s/.test(clave);
const DISPATCH_ID = 'DESPACHO';

// ─── LAS DOS PUERTAS QUE SE REVISAN ANTES DE TOCAR NADA ──────
// Los dos guardias de producción viven acá arriba, juntos y ANTES de que el
// arranque escriba una sola fila. El orden importa y se pagó aprendiéndolo:
// con la revisión de llaves puesta más abajo, el servidor alcanzaba a grabar
// la cuenta DESPACHO con la clave quemada y RECIÉN DESPUÉS se negaba a
// arrancar. O sea que dejaba instalada justamente la clave que estaba
// rechazando, y encima en una base que después arrancaría bien con otra
// variable. Un guardia que corre tarde no es un guardia.
// Las dos variables que definen el modo. Se declaran acá arriba y no junto a
// su explicación —que está más abajo, en la sección del modo demo— porque
// `GUARDIAS_DE_PRODUCCION()` las usa y un `const` no se iza: declaradas
// después, la llamada muere con "Cannot access before initialization".
const ES_DEMO = String(process.env.MODO || '').trim().toLowerCase() === 'demo';
const REGISTRO_ABIERTO = process.env.OPEN_REGISTRATION === '1';

GUARDIAS_DE_PRODUCCION();

// ─── CUENTA DE DESPACHO ──────────────────────────────────────
// El nombre DESPACHO está reservado y siempre lleva rol 'dispatch'.
// En producción conviene fijar la clave por entorno: con
// DISPATCH_PASSWORD seteada, la cuenta se crea o actualiza al arrancar.
// Sin la variable, rige el registro en el primer uso como para
// cualquier unidad.
if (process.env.DISPATCH_PASSWORD && process.env.DISPATCH_PASSWORD.length < 4) {
  // El login exige 4 caracteres: con una clave más corta la cuenta quedaría
  // creada pero imposible de usar. Mejor avisar y no tocar la que había.
  console.error('DISPATCH_PASSWORD tiene menos de 4 caracteres: el login la va a ' +
    'rechazar siempre. La cuenta DESPACHO queda como estaba — pon una clave más larga.');
} else if (process.env.DISPATCH_PASSWORD) {
  // El aviso de clave corta va ADENTRO de la rama que la aplica: estaba como
  // un `else if` aparte, así que decía «funciona» y no la aplicaba — la
  // cuenta no se creaba o quedaba con la clave vieja (barrido del 22/9).
  if (process.env.DISPATCH_PASSWORD.length < CLAVE_MINIMA) {
    console.warn(`DISPATCH_PASSWORD es más corta que ${CLAVE_MINIMA} caracteres. ` +
      'Funciona, pero es la cuenta que administra a todos: conviene una más larga.');
  }
  const hash = hashPassword(process.env.DISPATCH_PASSWORD);
  const exists = db.prepare('SELECT unitId, passHash FROM users WHERE unitId = ?').get(DISPATCH_ID);
  if (exists) {
    // Rotar la clave por acá es la ruta de recuperación cuando la vieja se
    // perdió o se filtró, así que tiene que cortar también lo que la vieja ya
    // había abierto: un token de sesión dura SESSION_DAYS y hasta ahora
    // sobrevivía al cambio, dejando la cuenta que administra a todos accesible
    // un mes más con la clave que se estaba quemando.
    // Solo si de verdad cambió: si no, cada redeploy echaría a Despacho.
    const cambió = !verifyPassword(process.env.DISPATCH_PASSWORD, exists.passHash);
    db.prepare("UPDATE users SET passHash = ?, role = 'dispatch' WHERE unitId = ?").run(hash, DISPATCH_ID);
    if (cambió) {
      kickUnit(DISPATCH_ID, 'La contraseña de Despacho cambió. Ingresa con la nueva.');
      console.log('DISPATCH_PASSWORD cambió: sesiones anteriores de DESPACHO revocadas');
    }
  } else {
    db.prepare('INSERT INTO users (unitId, driverName, name, role, companyId, passHash, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(DISPATCH_ID, 'Despacho', 'Despacho', 'dispatch', empresaBase(), hash, Date.now());
  }
  console.log('Cuenta DESPACHO lista (desde DISPATCH_PASSWORD)');
}

// ─── EL MODO DEMO NO SE ENCIENDE SOLO EN PRODUCCIÓN ──────────
//
// `OPEN_REGISTRATION=1` deja que cualquiera que sepa la URL se cree una
// unidad y entre. Para una demostración es exactamente lo que se quiere; en
// producción es la última puerta cruzada entre cooperativas que queda en pie,
// y no de una manera obvia:
//
//   Quien se auto-registra ELIGE su `unitId` y queda SIN vehículo. Y
//   `cobradorDeSuCombi` resuelve "mi combi" como `user.vehicleId ||
//   user.unitId`, buscando después por un `unitId` que es único en TODO el
//   servidor, sin filtro de empresa. Así que registrarse con el código de una
//   combi ajena —son cortos y predecibles: M-01, M-02…— alcanza para
//   cambiarle la contraseña o dar de baja a los cobradores de OTRA
//   cooperativa. Ver `PENDIENTES 1.4`.
//
// Hasta acá esto era un cartel en el log. Un cartel depende de que alguien lo
// lea y se acuerde, y los deploys se copian de otro deploy: la variable viaja
// pegada al que la tenía. Ahora es una condición que el programa hace cumplir.
//
// QUÉ CUENTA COMO PRODUCCIÓN. Este repo no tenía ningún criterio —no usa
// `NODE_ENV` ni mira las variables de Railway— así que hubo que elegir uno, y
// se eligió el conservador: **producción es todo lo que no esté marcado
// explícitamente como demo**. Al revés (asumir desarrollo salvo que digan
// producción) el olvido sale barato en la máquina del que programa y caro en
// el servidor de la cooperativa, que es donde el olvido de verdad ocurre.
//
// Son DOS variables a propósito, y no una con otro valor: `OPEN_REGISTRATION`
// conserva el significado que ya tenía —lo documentado y lo que la gente
// escribió en sus notas sigue valiendo— y `MODO=demo` es la declaración
// aparte de que esta instancia se puede tirar a la basura. Copiar dos
// variables por accidente es bastante más difícil que copiar una.
// Los dos guardias, en una función para poder llamarlos ARRIBA del todo:
// una declaración de función se iza, así que la llamada de más arriba ve
// esto aunque el texto venga después. Se deja acá abajo, y no allá, para no
// partir en dos el comentario que explica por qué existe cada uno.
function GUARDIAS_DE_PRODUCCION() {
if (REGISTRO_ABIERTO && !ES_DEMO) {
  console.error('');
  console.error('╔════════════════════════════════════════════════════════════════╗');
  console.error('║  EL SERVIDOR NO ARRANCA: configuración insegura                ║');
  console.error('╚════════════════════════════════════════════════════════════════╝');
  console.error('');
  console.error('  Variable:  OPEN_REGISTRATION=1');
  console.error('');
  console.error('  Qué hace:  cualquiera que sepa la URL puede crearse una unidad y');
  console.error('             entrar, eligiendo él mismo su código de usuario.');
  console.error('');
  console.error('  Por qué es peligrosa: registrándose con el código de una combi de');
  console.error('             OTRA empresa, esa persona puede cambiarle la clave y');
  console.error('             dar de baja a los cobradores de esa combi ajena.');
  console.error('');
  console.error('  Cómo se arregla, según lo que quieras:');
  console.error('');
  console.error('    · Es un servidor de verdad  →  saca OPEN_REGISTRATION.');
  console.error('    · Es una demo descartable   →  agrega MODO=demo. La demo sigue');
  console.error('      funcionando igual; sólo hay que declarar que es una demo.');
  console.error('');
  console.error('  Esto era un cartel en el log y ahora frena el arranque: un cartel');
  console.error('  depende de que alguien lo lea, y las variables de un deploy se');
  console.error('  copian del deploy anterior sin mirarlas.');
  console.error('');
  process.exit(1);
}

if (REGISTRO_ABIERTO) {
  console.warn('╔══════════════════════════════════════════════════════════╗');
  console.warn('║ MODO=demo con OPEN_REGISTRATION=1: CUALQUIERA que sepa   ║');
  console.warn('║ la URL puede crear una unidad y entrar. Esta instancia    ║');
  console.warn('║ es descartable — no le cargues datos de una empresa.      ║');
  console.warn('╚══════════════════════════════════════════════════════════╝');
}

// Corta un párrafo en líneas de a lo sumo `ancho`, sin partir palabras. El
// mensaje de abajo lo lee alguien que no programa en una terminal angosta, y
// un párrafo de 300 caracteres en una sola línea no se lee.
function envolver(texto, ancho) {
  const lineas = [];
  let actual = '';
  for (const palabra of String(texto).split(/\s+/)) {
    if (actual && (actual + ' ' + palabra).length > ancho) { lineas.push(actual); actual = palabra; }
    else actual = actual ? actual + ' ' + palabra : palabra;
  }
  if (actual) lineas.push(actual);
  return lineas;
}

// ─── LAS LLAVES DE ARRANQUE NO PUEDEN ESTAR QUEMADAS ─────────
//
// Mismo criterio de producción que el guardia de arriba —producción es todo lo
// que no esté declarado `MODO=demo`— y a propósito el MISMO, no uno parecido.
// Dos definiciones distintas de "producción" en el mismo archivo son la forma
// exacta en que después se cuela una instancia por el hueco entre las dos.
//
// El porqué de cada regla está en `server/claves.js`, junto a la lista. Acá
// sólo queda la decisión: en producción esto FRENA EL ARRANQUE, y en demo no
// se revisa nada.
//
// Que frene y no avise es el punto entero. `DISPATCH_PASSWORD` corta ya tenía
// un aviso en el log desde siempre, y el aviso no sirvió para nada: nadie mira
// el log de un servidor que arrancó bien. Lo único que se mira es un servidor
// que no arranca.
//
// AVISO PARA EL QUE VENGA. Las pruebas levantan servidores con `MODO=demo`
// —son instancias descartables, que es literalmente lo que esa variable
// declara— así que NO pasan por acá. Cualquier guardia nuevo que se cuelgue de
// `!ES_DEMO` queda sin probar salvo que se le escriba su caso en `puertas`,
// que es el único lugar que levanta servidores en modo producción a propósito.
if (!ES_DEMO) {
  const problemas = claves.revisarClaves(process.env, { claveMinimaDespacho: CLAVE_MINIMA });
  if (problemas.length) {
    console.error('');
    console.error('╔════════════════════════════════════════════════════════════════╗');
    console.error('║  EL SERVIDOR NO ARRANCA: hay una llave que no sirve            ║');
    console.error('╚════════════════════════════════════════════════════════════════╝');
    for (const p of problemas) {
      console.error('');
      console.error(`  Variable:  ${p.variable}  —  ${p.que}`);
      console.error('');
      console.error('  Por qué importa:');
      for (const linea of envolver(p.porque, 62)) console.error(`             ${linea}`);
      console.error('');
      console.error('  Cómo se arregla:');
      for (const linea of envolver(p.como, 62)) console.error(`             ${linea}`);
    }
    console.error('');
    console.error('  Ninguna contraseña se guarda en el código: lo que se compara son');
    console.error('  huellas, que van en un solo sentido. Ver server/claves.js.');
    console.error('');
    console.error('  Si esto es una demo descartable y no un servidor de verdad,');
    console.error('  agrega MODO=demo y estas revisiones no corren.');
    console.error('');
    process.exit(1);
  }
}
}

// ─── AUDITORÍA ───────────────────────────────────────────────
// Quién hizo qué y cuándo: logins, altas, resets, bajas y SOS.
// Es la visibilidad del nivel de arriba: Despacho administra claves,
// y este registro deja constancia de cada uso de ese poder.

db.exec(`
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,       -- quién lo hizo
    action TEXT NOT NULL,      -- login | login_bloqueado | alta | reset_clave | baja | sos
    target TEXT,               -- sobre quién (si aplica)
    detail TEXT,
    timestamp INTEGER NOT NULL
  )
`);

addColumnIfMissing('audit', 'routeId', 'TEXT');
// El casillero de la plataforma (ver `audit`). No es un código válido de
// empresa —lleva guiones bajos a los costados—, así que ninguna cooperativa
// puede llamarse así ni verlo. Y lo que ya se había asignado a la empresa
// inicial por no tener dueño vuelve acá, ANTES de la ligadura de abajo.
const EMPRESA_PLATAFORMA = '__plataforma__';
addColumnIfMissing('audit', 'companyId', 'TEXT');   // base nueva: todavía no existe
db.prepare(`UPDATE audit SET companyId = ? WHERE actor = 'CREADOR'
              AND action IN ('creador_login', 'creador_bloqueo', 'respaldo_manual', 'respaldo_descargado')`)
  .run(EMPRESA_PLATAFORMA);
ligarAEmpresa('audit', true);

// Cuántos movimientos se guardan POR EMPRESA. Antes el tope era global, y
// con varias cooperativas en el mismo servidor la más movida le borraba la
// auditoría a las demás: el registro de quién tocó qué es justamente lo que
// no puede depender de cuánto trabaja el vecino.
//
// Y desde el 04/11 (PENDIENTES 0.9), POR CLASE. Eran 1000 movimientos por
// empresa, todos en la misma bolsa: con 20 combis, los inicios de sesión y
// los desvíos que anota el sistema solo llenan eso en días, y se llevaban
// puestas las altas, las bajas y los cambios de clave —lo que una auditoría
// existe para poder contestar meses después—. Ahora cada movimiento tiene
// una clase, y cada clase su plazo y su techo:
//
//   acceso     inicios de sesión y bloqueos              90 días
//   operacion  lo de la calle: desvíos, SOS, relevos…   365 días (como el SOS)
//   gestion    altas, bajas, claves, correcciones,      730 días
//              configuración, evidencia
//
// Lo que no está en ninguna lista es GESTIÓN: una acción nueva que alguien
// se olvidó de clasificar se guarda de más, nunca de menos.
const CLASE_AUDIT = {};
for (const a of ['login', 'login_bloqueado', 'login_empresa_inactiva', 'creador_login', 'creador_bloqueo', 'central_login', 'central_bloqueo'])
  CLASE_AUDIT[a] = 'acceso';
for (const a of ['desvio', 'vuelta_parcial', 'entrada_tardia', 'gps_simulado', 'gps_sospechoso',
                 'salio_solo', 'relevo', 'cambio_combi', 'sos', 'sos_atendido', 'grabacion',
                 'grabacion_pedida', 'grabacion_pedido_cancelado', 'aviso_visto', 'mensaje_a_central'])
  CLASE_AUDIT[a] = 'operacion';
// Lo interno del portal de la central, en bolsa aparte: el equipo escribe todos
// los días, y en la misma bolsa le borraba al creador sus altas y sus claves
for (const a of ['parte_enviado', 'parte_corregido', 'parte_respondido', 'asunto_abierto', 'asunto_editado', 'asunto_decision',
                 'asunto_resuelto', 'asunto_reabierto', 'cliente_nuevo', 'cliente_editado', 'contacto_quitado', 'central_clave'])
  CLASE_AUDIT[a] = 'central';
const claseDeAudit = (action) => CLASE_AUDIT[action] || 'gestion';
const AUDIT_CLASES = {
  acceso:    { dias: Number(process.env.AUDIT_ACCESO_DIAS || 90),     tope: Number(process.env.AUDIT_ACCESO_MAX || 20_000) },
  operacion: { dias: Number(process.env.AUDIT_OPERACION_DIAS || 365), tope: Number(process.env.AUDIT_OPERACION_MAX || 50_000) },
  gestion:   { dias: Number(process.env.AUDIT_GESTION_DIAS || 730),   tope: Number(process.env.AUDIT_GESTION_MAX || 20_000) },
  central:   { dias: Number(process.env.AUDIT_CENTRAL_DIAS || 730),   tope: Number(process.env.AUDIT_CENTRAL_MAX || 20_000) },
};
addColumnIfMissing('audit', 'clase', 'TEXT');
{
  // Lo que ya estaba, clasificado una vez
  const sinClase = db.prepare('SELECT COUNT(*) n FROM audit WHERE clase IS NULL').get().n;
  if (sinClase) {
    const poner = db.prepare('UPDATE audit SET clase = ? WHERE clase IS NULL AND action = ?');
    db.transaction(() => {
      for (const [a, c] of Object.entries(CLASE_AUDIT)) poner.run(c, a);
      db.prepare("UPDATE audit SET clase = 'gestion' WHERE clase IS NULL").run();
    })();
  }
}
db.exec('CREATE INDEX IF NOT EXISTS idx_audit_empresa_clase ON audit (companyId, clase, id)');
// El techo se corta por RANGO, como en `messages` y `laps` (ver
// podarHistorico): con `NOT IN` cada movimiento recorría los 20 000 de su
// clase para borrar casi siempre nada.
const auditTechoStmt = db.prepare(`
  DELETE FROM audit WHERE companyId IS @empresa AND clase = @clase AND id <= (
    SELECT id FROM audit WHERE companyId IS @empresa AND clase = @clase ORDER BY id DESC LIMIT 1 OFFSET @tope
  )`);
const auditPlazoStmt = db.prepare('DELETE FROM audit WHERE clase = @clase AND timestamp < @corte');

function audit(actor, action, target, detail, routeId, companyId) {
  try {
    // Casi ningún llamador conoce la empresa: se deduce de la ruta y, si no
    // hay ruta (un login, por ejemplo), de la cuenta que hizo la acción.
    // Lo que firma la plataforma y no es de ninguna cooperativa —el login del
    // creador con su IP, los respaldos— va a su propio casillero. Antes caía
    // a la cuenta que se llamara como el actor, o quedaba en NULL y el
    // arranque lo asignaba a la cooperativa inicial: su Despacho veía las IP
    // del operador (barrido del 22/9).
    const plataforma = idReservado(actor);
    const empresa = companyId
      || (routeId ? (routeOf(routeId)?.companyId || null) : null)
      || (plataforma ? EMPRESA_PLATAFORMA
          : db.prepare('SELECT companyId FROM users WHERE unitId = ?').get(actor)?.companyId)
      || null;
    const clase = claseDeAudit(action);
    db.prepare('INSERT INTO audit (actor, action, target, detail, routeId, companyId, clase, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(actor, action, target || null, detail || null, routeId || null, empresa, clase, Date.now());
    auditTechoStmt.run({ empresa, clase, tope: AUDIT_CLASES[clase].tope });
  } catch (e) {
    console.error('No se pudo auditar:', e.message);
    salud.anotarFallaDeBase(e);
  }
}

// ─── VUELTAS ─────────────────────────────────────────────────
// Una vuelta = el progreso de ruta llega cerca del final (>0.8) y
// vuelve al inicio. Se guarda duración y velocidad promedio; con eso
// Despacho tiene historial y métricas por unidad para ordenar la rueda.

// ─── DESVÍO DE RUTA ──────────────────────────────────────────
// Con el recorrido cargado, el servidor sabe a cuántos metros del trazado va
// cada unidad. Convertir eso en un aviso útil es lo difícil, porque en una
// ciudad SIEMPRE hay desvíos: una obra, un desfile, un embotellamiento. Un
// sistema que grita en cada uno se apaga el primer día.
//
// Por eso está pensado como GESTIÓN y no como alarma:
//  - Solo se marca si el desvío se SOSTIENE (un salto de GPS no cuenta).
//  - El umbral es por ruta: no es lo mismo el centro que la salida a Huancané.
//  - Despacho puede silenciarlo un rato cuando el desvío es conocido.
//  - Al chofer NO se le dice nada: puede tener un motivo, y un cartel
//    acusándolo mientras maneja es peor que el problema.
//
// El umbral por defecto son 300 m, que en la traza de Juliaca son unas TRES
// CUADRAS. Un chofer puede tomarse un desvío de esa magnitud sin que sea un
// problema —esquivar un embotellamiento, una calle cortada— y marcarlo sería
// ruido. Recién más allá de eso deja de ser "el camino de siempre con una
// vuelta" y pasa a ser otro recorrido.
const DESVIO_DEFECTO_M = 300;
addColumnIfMissing('routes', 'desvioMaxM', `INTEGER NOT NULL DEFAULT ${DESVIO_DEFECTO_M}`);
addColumnIfMissing('routes', 'desvioMudoHasta', 'INTEGER');

// La primera versión traía 60 m, que es menos de una cuadra: cualquier desvío
// legítimo caía adentro. Las rutas que quedaron con ese valor pasan al nuevo
// por defecto; las que alguien haya ajustado a mano se respetan.
{
  const r = db.prepare('UPDATE routes SET desvioMaxM = ? WHERE desvioMaxM = 60').run(DESVIO_DEFECTO_M);
  if (r.changes) console.log(`Umbral de desvío actualizado a ${DESVIO_DEFECTO_M} m en ${r.changes} ruta(s)`);
}

// PISAR EL TRAZADO es otra cuenta, y otro radio. Hasta el 20/11 la entrada a
// la cadena usaba el mismo umbral que el desvío, y tres cuadras, que para
// tolerar un desvío están bien, para decir «ya está en la ruta» son
// demasiado: en la prueba en teléfono el chofer salió a ruta a una cuadra del
// paradero inicial y entró a la cadena de frente, con brecha y todo, sin
// haberse movido (RESULTADOS-TELEFONO.md, H22). El que está a una cuadra no
// llegó: va hacia la ruta.
//
// Son dos preguntas distintas. «¿Llegó?» se contesta con 20 m, el ancho de la
// calle. «¿Se fue?» sigue en 300 m y sostenido, que es lo que se le prometió
// al chofer. Una vez adentro se queda, así que el radio corto no saca a
// nadie de la cadena: sólo decide cuándo entra.
const ENTRADA_M = Number(process.env.ENTRADA_M || 20);

// Cuántas posiciones seguidas hacen falta. Llegan cada 3 s, así que 10 son
// unos 30 segundos afuera: un salto de GPS no llega, doblar en la esquina
// equivocada sí.
const DESVIO_MUESTRAS = 10;
// Para volver alcanza con menos: si ya está de nuevo sobre el trazado, no
// tiene sentido seguir mostrándolo fuera.
const REGRESO_MUESTRAS = 4;

// Los desvíos que ya pasaron.
//
// Hasta ahora el desvío se detectaba y se gestionaba EN VIVO y se perdía: al
// día siguiente no había forma de contestar "¿cuántas veces se salió M-17 la
// semana pasada, y por cuánto tiempo?". El aviso servía para el momento y para
// nada más, y es justo la clase de dato que una cooperativa mira cuando tiene
// que hablar con un chofer: uno se sale una vez por una obra, otro se sale
// todos los días a la misma hora, y esas dos cosas se parecen mucho mientras
// se las mire de a una.
//
// Se guarda el episodio ENTERO, no cada posición: una fila por salida, con
// cuándo empezó, cuándo volvió, cuánto se alejó como máximo y si Despacho lo
// tenía silenciado en ese momento (un desvío silenciado sigue siendo un
// desvío; lo que cambia es que ya se sabía).
db.exec(`
  CREATE TABLE IF NOT EXISTS deviations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicleId TEXT NOT NULL,
    routeId TEXT NOT NULL,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,             -- NULL mientras sigue afuera
    durationSec INTEGER,
    maxM INTEGER NOT NULL,
    umbralM INTEGER NOT NULL,    -- contra qué se lo midió: el umbral cambia
    silenciado INTEGER NOT NULL DEFAULT 0,
    cierre TEXT                  -- 'regreso' | 'corte' | 'trazado'
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_deviations_ruta ON deviations (routeId, startedAt)');

// Un desvío abierto al apagarse el servidor quedaría abierto para siempre y
// ensuciaría todos los informes con una duración que crece sola. Se los cierra
// al arrancar, marcados como lo que son: cortados, no terminados.
{
  // Menos los que se van a retomar (PENDIENTES 0.12)
  const abiertos = db.prepare(
    "UPDATE deviations SET endedAt = startedAt, durationSec = 0, cierre = 'corte' WHERE endedAt IS NULL AND id NOT IN (SELECT value FROM json_each(?))")
    .run(JSON.stringify(ABIERTOS_A_RETOMAR.desvios));
  if (abiertos.changes) {
    console.log(`${abiertos.changes} desvío(s) quedaron abiertos del arranque anterior: cerrados como cortados`);
  }
}

// { vehicleId → { fuera, seguidasFuera, seguidasDentro, desde, maxM, id } }
const desvios = new Map();

// Abre la fila del episodio y devuelve su id, para poder cerrarla después.
function abrirDesvio(vehicleId, routeId, maxM, umbralM, silenciado, cuando = Date.now()) {
  return db.prepare(
    'INSERT INTO deviations (vehicleId, routeId, startedAt, maxM, umbralM, silenciado) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(vehicleId, routeId, cuando, Math.round(maxM), umbralM, silenciado ? 1 : 0).lastInsertRowid;
}

// Cierra el episodio. `cierre` dice POR QUÉ dejó de estar abierto, que no es
// lo mismo en los tres casos: volvió al trazado, se quedó sin señal (o terminó
// el turno) mientras seguía afuera, o le cambiaron el trazado abajo — en ese
// último ni siquiera se puede afirmar que estuviera fuera de algo.
// `cuando` es la hora con la que se cierra: la de la posición que lo trajo de
// vuelta, o la última conocida cuando se lo pierde. Nunca antes de abrirlo.
function cerrarDesvio(estado, cierre, cuando = Date.now()) {
  if (!estado || !estado.id) return;
  const fin = Math.max(cuando, estado.desde || 0);
  db.prepare('UPDATE deviations SET endedAt = ?, durationSec = ?, maxM = ?, cierre = ? WHERE id = ? AND endedAt IS NULL')
    .run(fin, Math.max(0, Math.round((fin - estado.desde) / 1000)), estado.maxM, cierre, estado.id);
  estado.id = null;
}

// Todo camino por el que una unidad deja de ser evaluada tiene que cerrar su
// desvío abierto: si no, la fila queda creciendo y el informe del mes dice que
// una combi estuvo fuera de ruta cuatro días.
function olvidarDesvio(vehicleId, cierre, cuando = Date.now()) {
  const e = desvios.get(vehicleId);
  if (e && e.fuera) cerrarDesvio(e, cierre, cuando);
  desvios.delete(vehicleId);
}

// ─── PARADAS SOSTENIDAS Y TRÁFICO ────────────────────────────
// Una combi que lleva N minutos sin avanzar por la ruta —clavada o
// arrastrando a paso de hombre— está en tráfico, en un accidente o en algo
// que los de atrás tienen que saber ANTES de llegar. Son dos cosas, y se
// guardan juntas:
//
//   parado   lo mide el servidor (server/parada.js): un hecho, sin
//            interpretación. Se prende solo y se apaga solo al volver a
//            andar. No cuenta en los extremos del tramo (el terminal) ni
//            fuera de ruta.
//   trafico  lo dice el chofer, de un toque, antes o después de que la
//            parada automática exista. También se apaga solo al andar: nadie
//            tiene que acordarse de desmarcar, y por eso un toque en falso
//            no cuesta nada.
//
// A los demás les llega por las brechas (`aheadEnTrafico`, `behindEnTrafico`)
// y por el estado de la unidad; al de atrás, además, se le deja de decir
// "apura" hacia el embotellamiento — el pelotón que el sistema existe para
// evitar. Cada episodio queda en `paradas`: es el dato con el que, con
// meses de historial, se puede decir dónde y a qué hora se traba cada ruta.
db.exec(`
  CREATE TABLE IF NOT EXISTS paradas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicleId TEXT NOT NULL,
    routeId TEXT NOT NULL,
    companyId TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,             -- NULL mientras sigue parada
    durationSec INTEGER,
    lat REAL, lng REAL,          -- dónde: para el mapa de calor de mañana
    progreso REAL,               -- y en qué punto del circuito
    tramo TEXT,
    confirmado INTEGER NOT NULL DEFAULT 0,   -- 1 si el chofer dijo "tráfico"
    cierre TEXT                  -- 'movio' | 'chofer' | 'ausente' | 'corte' | 'trazado'
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_paradas_ruta ON paradas (routeId, startedAt)');
// `confirmado` dice que el chofer lo DIJO; `medida` que el servidor lo VIO
// (tres minutos sin avanzar). Las dos juntas son un aviso con parada; sólo la
// primera, un aviso sin parada — el botón de tráfico como excusa (T7 de
// TRUCOS-2026-09-10.md). Antes se abría el episodio por cualquiera de los
// dos caminos y no quedaba cuál.
addColumnIfMissing('paradas', 'medida', 'INTEGER NOT NULL DEFAULT 0');
{
  const abiertas = db.prepare(
    "UPDATE paradas SET endedAt = startedAt, durationSec = 0, cierre = 'corte' WHERE endedAt IS NULL AND id NOT IN (SELECT value FROM json_each(?))")
    .run(JSON.stringify(ABIERTOS_A_RETOMAR.paradas));
  if (abiertas.changes) {
    console.log(`${abiertas.changes} parada(s) quedaron abiertas del arranque anterior: cerradas como cortadas`);
  }
}

// Los plazos van por variable de entorno porque el número bueno sale de la
// calle (ver parada.js), y porque la suite los acorta para no esperar 3 min.
const PARADA_MS = Number(process.env.PARADA_MS || 3 * 60_000);
// El ritmo de la ruta por celda y por hora (ver ritmo.js). `largoM` va en la
// clave porque la celda 12 de un trazado editado ya no es la misma calle: al
// cambiar el recorrido se empieza a juntar de nuevo.
db.exec(`
  CREATE TABLE IF NOT EXISTS ritmo (
    routeId TEXT NOT NULL,
    variantId INTEGER NOT NULL,
    largoM INTEGER NOT NULL,
    celda INTEGER NOT NULL,
    dia TEXT NOT NULL,                 -- 'lab' | 'sab' | 'dom'
    hora INTEGER NOT NULL,
    semana INTEGER NOT NULL,           -- el lunes de esa semana
    pasadas INTEGER NOT NULL,
    segundos INTEGER NOT NULL,
    detenidas INTEGER NOT NULL,        -- pasadas con una detención de 15 s a 3 min
    segDetenida INTEGER NOT NULL,
    PRIMARY KEY (routeId, variantId, largoM, dia, hora, celda, semana)
  ) WITHOUT ROWID
`);
const ritmo = crearRitmo();
const sumarRitmoStmt = db.prepare(`
  INSERT INTO ritmo VALUES (@routeId, @variantId, @largoM, @celda, @dia, @hora, @semana, @pasadas, @segundos, @detenidas, @segDetenida)
  ON CONFLICT DO UPDATE SET pasadas = pasadas + excluded.pasadas, segundos = segundos + excluded.segundos,
    detenidas = detenidas + excluded.detenidas, segDetenida = segDetenida + excluded.segDetenida
`);
function guardarRitmo() {
  const filas = ritmo.sacar();
  if (!filas.length) return;
  try { db.transaction(() => filas.forEach(f => sumarRitmoStmt.run(f)))(); }
  catch (e) { console.error('No se pudo guardar el ritmo de la ruta:', e.message); }
}
const caja = velocidad.crearCaja({ db, Database });
setInterval(guardarRitmo, Number(process.env.RITMO_CADA_MS || 60_000)).unref();

const detectorParadas = crearDetectorDeParada({
  paradaMs: PARADA_MS,
  avanceM: Number(process.env.PARADA_AVANCE_M || 150),
  libreMs: Number(process.env.PARADA_LIBRE_MS || 60_000),
  libreAvanceM: Number(process.env.PARADA_LIBRE_AVANCE_M || 100),
});
// A menos de esto del principio o del fin del tramo es el terminal: ahí se
// espera, y eso no es tráfico.
const EXTREMO_TRAMO = 0.03;
// Recién marcado por el chofer, la marca no se apaga por el "andando" de la
// frenada: si tocó TRÁFICO llegando a 20 km/h, el último minuto todavía dice
// que anduvo. Un minuto de gracia.
const TRAFICO_GRACIA_MS = Number(process.env.TRAFICO_GRACIA_MS || 60_000);

const paradasAbiertas = new Map();   // vehicleId → id de la fila abierta
const traficos = new Map();          // vehicleId → { desde }

// ─── SEÑAL Y PRESENCIA ───────────────────────────────────────
// Los agregados que pedía TRUCOS-2026-09-10.md (T3, T4, T5, T8, T1): lo
// que hasta acá sólo estaba en el log y no se podía preguntar. Tres tablas
// chicas, con la misma retención que los desvíos:
//
//   huecos         cada corte de señal de una unidad: dónde se cortó, dónde
//                  reapareció, cuánto duró, y si los datos del corte llegaron
//                  DESPUÉS (la app los tenía en cola: fue la red, no el
//                  teléfono apagado). Metros y velocidad implícita entre los
//                  dos puntos separan el cerro (lento, sobre el trazado) del
//                  que se fue y volvió. Desde el 28/12, también por dónde
//                  salían los datos y con qué operador (server/operadores.js).
//   presencia_log  cada cambio de presencia (ruta, ausente, fuera, olvido) con su
//                  hora y su lugar: de acá salen los minutos ausente por día.
//   anomalias      lo puntual que se anota y no se avisa: saltos imposibles
//                  (T8, dos teléfonos), ausente en marcha sobre el trazado
//                  (T5), el reloj atrasado (T1), posiciones descartadas,
//                  GPS simulado (T2).
//
// Nada de esto avisa a nadie en vivo: es para el informe de la reunión.
db.exec(`
  CREATE TABLE IF NOT EXISTS huecos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicleId TEXT NOT NULL,
    routeId TEXT NOT NULL,
    companyId TEXT,
    startedAt INTEGER NOT NULL,   -- hora de la última posición antes del corte
    endedAt INTEGER,              -- hora de la primera posición fresca al volver
    durationSec INTEGER,
    latDesde REAL, lngDesde REAL, latHasta REAL, lngHasta REAL,
    progresoDesde REAL, progresoHasta REAL,
    metros INTEGER,               -- entre dónde se cortó y dónde reapareció
    kmh INTEGER,                  -- velocidad implícita entre los dos puntos
    presencia TEXT,               -- en qué estado estaba al cortarse
    recuperadas INTEGER NOT NULL DEFAULT 0,  -- posiciones del corte que llegaron después
    cierre TEXT                   -- 'volvio' | 'no_volvio' | 'fuera' | 'trazado' | 'corte'
  );
  CREATE INDEX IF NOT EXISTS idx_huecos_ruta ON huecos (routeId, startedAt);
  CREATE TABLE IF NOT EXISTS presencia_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicleId TEXT NOT NULL,
    routeId TEXT NOT NULL,
    companyId TEXT,
    estado TEXT NOT NULL,         -- 'ruta' | 'ausente' | 'fuera' | 'olvido' (se dejó de oír estando ausente)
    cuando INTEGER NOT NULL,
    lat REAL, lng REAL
  );
  CREATE INDEX IF NOT EXISTS idx_presencia_ruta ON presencia_log (routeId, cuando);
  CREATE TABLE IF NOT EXISTS anomalias (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicleId TEXT NOT NULL,
    routeId TEXT NOT NULL,
    companyId TEXT,
    tipo TEXT NOT NULL,           -- 'salto' | 'ausente_en_marcha' | 'reloj' | 'descartadas' | 'gps_simulado' | 'gps_sospechoso' | 'gps_impreciso'
    cuando INTEGER NOT NULL,
    valor REAL,                   -- km/h del salto, segundos del reloj, posiciones descartadas…
    detalle TEXT,
    lat REAL, lng REAL
  );
  CREATE INDEX IF NOT EXISTS idx_anomalias_ruta ON anomalias (routeId, cuando);

  -- La vara de cada ruta, cuando cambia. El objetivo automático se mueve con
  -- las vueltas y con las unidades que hay en ruta, y laps.objetivoSec
  -- promete «la vara que regía cuando se cerró esta vuelta». Se cumplía
  -- salvo en un caso: al vaciar un atraso de horas, las vueltas se cierran
  -- todas juntas y objetivoDe() se evaluaba con las unidades de AHORA, así
  -- que se les ponía la vara de ahora (revisión del 10/9, L22). Con esto se
  -- puede preguntar cuál regía en un momento dado. Una fila por cambio, no
  -- por cálculo: el suavizado hace que cambie pocas veces por día.
  CREATE TABLE IF NOT EXISTS objetivo_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    routeId TEXT NOT NULL,
    cuando INTEGER NOT NULL,
    objetivoMin REAL NOT NULL,
    modo TEXT NOT NULL             -- 'auto' | 'manual' | 'esperando'
  );
  CREATE INDEX IF NOT EXISTS idx_objetivo_log ON objetivo_log (routeId, cuando);
`);
{
  const abiertos = db.prepare(
    "UPDATE huecos SET cierre = 'corte' WHERE endedAt IS NULL AND cierre IS NULL AND id NOT IN (SELECT value FROM json_each(?))")
    .run(JSON.stringify(ABIERTOS_A_RETOMAR.huecos));
  if (abiertos.changes) console.log(`${abiertos.changes} hueco(s) de señal quedaron abiertos del arranque anterior: cerrados como cortados`);
}

const huecosAbiertos = new Map();   // vehicleId → { id, startedAt, abiertoEn, lat, lng }

// Con qué red estaba el teléfono al cortarse (28/12). NULL en las dos: no se
// sabe —la web, una app anterior a la 0.3.9, o el corte es de antes—.
addColumnIfMissing('huecos', 'red', 'TEXT');        // 'movil' | 'wifi' | 'otra'
addColumnIfMissing('huecos', 'operador', 'TEXT');   // el código del operador, sólo con 'movil'
// La del último teléfono que reportó cada combi. La pisa CADA envío, también
// el que no la trae: si al chofer de la 0.3.9 lo releva uno con la web, el
// operador del primero no puede quedar pegado a los cortes del segundo.
const redDeCombi = new Map();       // vehicleId → { red, operador, en }
function anotarRed(vehicleId, telefono) {
  const { red, operador } = operadores.redValida(telefono && telefono.red);
  if (red) redDeCombi.set(vehicleId, { red, operador, en: Date.now() });
  else redDeCombi.delete(vehicleId);
}
// Un salto se anota como mucho una vez por minuto por unidad: un GPS malo
// puede saltar en cada posición y eso es UNA anomalía, no doscientas.
const ultimoSaltoAnotado = new Map();
const ultimaDescartadaAnotada = new Map();
const ultimaImprecisaAnotada = new Map();
// Ausente y en marcha sobre el trazado, sostenido: vehicleId → { desde, anotado }
const ausenteEnMarcha = new Map();
const AUSENTE_MARCHA_MS = Number(process.env.AUSENTE_MARCHA_MS || 120_000);
const AUSENTE_MARCHA_KMH = 15;
const SALTO_KMH = 120;
// El GPS impreciso (T11): con más de esto de error declarado por el aparato
// no se juzga desvío ni parada — una posición de 300 m está en cualquier
// lado—. Se marca, se anota una vez por episodio, y se cuenta. Un APK viejo
// no manda `precision` y se lo trata como siempre: sin dato no hay juicio.
const PRECISION_MAX_M = Number(process.env.PRECISION_MAX_M || 100);
// El GPS que inventa sin decirlo (T2 sin flag): server/farsa.js. Sospecha
// con motivo, anotada una vez por episodio; nunca bloquea.
const farsa = crearDetectorDeFarsa();
const MOTIVO_FARSA = {
  velocidad_constante: 'velocidad que no varía (implícita y reportada)',
  sin_ruido: 'clavado sobre el trazado, sin el ruido de un GPS real',
  velocidad_incoherente: 'la velocidad reportada no cuadra con el desplazamiento',
};

function anotarAnomalia(vehicleId, routeId, companyId, tipo, { valor = null, detalle = null, lat = null, lng = null, cuando = Date.now() } = {}) {
  try {
    db.prepare(`INSERT INTO anomalias (vehicleId, routeId, companyId, tipo, cuando, valor, detalle, lat, lng)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(vehicleId, routeId, companyId || null, tipo, cuando, valor, detalle, lat, lng);
  } catch (e) { console.warn(`No se pudo anotar la anomalía ${tipo} de ${vehicleId}: ${e.message}`); }
}

function registrarPresencia(vehicleId, routeId, companyId, estado, u, cuando = Date.now()) {
  try {
    // La empresa se saca de la RUTA si no vino: los objetos de `units` no
    // llevan `companyId`, y todos los que llaman acá le pasan
    // `u && u.companyId`, así que la columna quedaba siempre en NULL. Hoy no
    // rompe nada —las lecturas filtran por ruta—, pero cualquier consulta
    // futura que copie el `WHERE companyId = @empresa` de `/admin/huecos`
    // habría devuelto vacío para siempre (revisión del 10/9, L19). La ruta es
    // la fuente de verdad de a quién pertenece cada cosa, igual que en
    // `abrirHueco`.
    const empresa = companyId || (routeOf(routeId) || {}).companyId || null;
    db.prepare('INSERT INTO presencia_log (vehicleId, routeId, companyId, estado, cuando, lat, lng) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(vehicleId, routeId, empresa, estado, cuando, u?.lat ?? null, u?.lng ?? null);
  } catch (e) { console.warn(`No se pudo registrar la presencia de ${vehicleId}: ${e.message}`); }
}

// Se abre cuando la unidad entra en «sin señal» (el barrido), con la última
// posición que se le conoció.
function abrirHueco(vehicleId, unit) {
  if (huecosAbiertos.has(vehicleId) || unit.lat == null) return;
  let id;
  const conQue = redDeCombi.get(vehicleId) || { red: null, operador: null };
  try {
  id = db.prepare(`INSERT INTO huecos (vehicleId, routeId, companyId, startedAt, latDesde, lngDesde, progresoDesde, presencia, red, operador)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(vehicleId, unit.routeId, unit.companyId || (routeOf(unit.routeId) || {}).companyId || null,
         unit.timestamp, unit.lat, unit.lng, unit.routeProgress ?? null, unit.presencia || 'ruta',
         conQue.red, conQue.operador).lastInsertRowid;
  } catch (e) {
    // El corte se ve igual en el mapa («sin señal»); lo que no queda es el
    // registro. Que eso no corte el barrido de las demás unidades.
    salud.anotarFallaDeBase(e);
    return;
  }
  huecosAbiertos.set(vehicleId, { id, startedAt: unit.timestamp, abiertoEn: Date.now(), lat: unit.lat, lng: unit.lng });
}

// Se cierra con la primera posición FRESCA que vuelve ('volvio'), o por los
// otros caminos: se fue ('fuera'), le cambiaron el trazado, o no volvió en
// dos horas ('no_volvio', sin fin ni duración: no se sabe hasta cuándo).
function cerrarHueco(vehicleId, cierre, { cuando = null, lat = null, lng = null, progreso = null } = {}) {
  const h = huecosAbiertos.get(vehicleId);
  if (!h) return;
  huecosAbiertos.delete(vehicleId);
  if (cierre === 'volvio' && cuando !== null) {
    const fin = Math.max(cuando, h.startedAt);
    const metros = lat !== null && h.lat != null ? Math.round(metrosEntre(h.lat, h.lng, lat, lng)) : null;
    const durSec = Math.round((fin - h.startedAt) / 1000);
    const kmh = metros !== null && durSec > 0 ? Math.round(metros / durSec * 3.6) : null;
    db.prepare(`UPDATE huecos SET endedAt = ?, durationSec = ?, latHasta = ?, lngHasta = ?, progresoHasta = ?, metros = ?, kmh = ?, cierre = 'volvio' WHERE id = ? AND endedAt IS NULL AND cierre IS NULL`)
      .run(fin, durSec, lat, lng, progreso, metros, kmh, h.id);
  } else {
    db.prepare('UPDATE huecos SET cierre = ? WHERE id = ? AND endedAt IS NULL AND cierre IS NULL').run(cierre, h.id);
  }
}

// `medida` es que la parada la vio el servidor; si el episodio ya estaba
// abierto por la palabra del chofer, se le suma el hecho.
function abrirParada(vehicleId, routeId, companyId, donde, desde, confirmado, medida = false) {
  if (paradasAbiertas.has(vehicleId)) {
    const id = paradasAbiertas.get(vehicleId);
    if (medida) db.prepare('UPDATE paradas SET medida = 1 WHERE id = ?').run(id);
    return id;
  }
  const id = db.prepare(`INSERT INTO paradas (vehicleId, routeId, companyId, startedAt, lat, lng, progreso, tramo, confirmado, medida)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(vehicleId, routeId, companyId || null, desde,
         donde?.lat ?? null, donde?.lng ?? null, donde?.progreso ?? null, donde?.tramo ?? null,
         confirmado ? 1 : 0, medida ? 1 : 0).lastInsertRowid;
  paradasAbiertas.set(vehicleId, id);
  return id;
}

function cerrarParada(vehicleId, cierre, cuando = Date.now()) {
  const id = paradasAbiertas.get(vehicleId);
  if (!id) return;
  const fila = db.prepare('SELECT startedAt FROM paradas WHERE id = ?').get(id);
  db.prepare('UPDATE paradas SET endedAt = ?, durationSec = ?, cierre = ? WHERE id = ? AND endedAt IS NULL')
    .run(cuando, Math.max(0, Math.round((cuando - (fila ? fila.startedAt : cuando)) / 1000)), cierre, id);
  paradasAbiertas.delete(vehicleId);
}

// Todo camino por el que una unidad deja de evaluarse cierra su parada y
// apaga su marca de tráfico: el olvido, salir de ruta, el cambio de trazado.
// `cuando` es la hora de la última posición conocida cuando el camino es el
// olvido o el «fuera»: los tres minutos del olvido no los manejó nadie y no
// van a la duración de la parada (REVISION-2026-09-10.md, L13).
function olvidarParada(vehicleId, cierre, cuando = Date.now()) {
  detectorParadas.olvidar(vehicleId);
  traficos.delete(vehicleId);
  cerrarParada(vehicleId, cierre, cuando);
}

// Se llama con cada posición. `activo` es "confirmada en ruta": fuera de la
// cadena (yendo, ausente) no hay parada que medir. `causaInactiva` es POR QUÉ
// no está activa —la presencia declarada— y sirve para cerrar el episodio
// diciendo la verdad (revisión del 10/9, L14).
function evaluarParada(vehicleId, routeId, companyId, pos, proy, cuando, activo, fueraDeRuta, causaInactiva = null) {
  let r;
  if (!activo) {
    const o = detectorParadas.olvidar(vehicleId);
    r = o.estabaParado
      ? { parado: false, desde: o.desde, cambio: 'termino', andando: false }
      : { parado: false, desde: null, cambio: null, andando: false };
  } else {
    const enExtremo = !!proy && proy.progresoTramo != null &&
      (proy.progresoTramo < EXTREMO_TRAMO || proy.progresoTramo > 1 - EXTREMO_TRAMO);
    r = detectorParadas.posicion(vehicleId, {
      cuando, recorridoM: proy ? proy.recorridoM : NaN, enExtremo, fueraDeRuta,
    });
  }
  const traf = traficos.get(vehicleId) || null;
  if (r.cambio === 'empezo') {
    // Si el chofer ya lo había dicho, el episodio existe: se le suma el hecho.
    abrirParada(vehicleId, routeId, companyId,
      { lat: pos.lat, lng: pos.lng, progreso: proy ? proy.progreso : null, tramo: proy ? proy.tramo : null },
      r.desde, !!traf, true);
    console.log(`Parada: ${vehicleId} lleva ${Math.round((cuando - r.desde) / 60000)} min sin avanzar` +
      (proy ? ` al ${Math.round(proy.progreso * 100)} % del circuito` : '') + (traf ? ' (el chofer ya avisó tráfico)' : ''));
  }
  // Salir de la cadena no es «volvió a andar»: es que se dejó de medir. El
  // CSV de paradas decía `movio` de una combi que se había declarado ausente
  // —una causa que no ocurrió— porque con `!activo` el detector devuelve
  // siempre `cambio: 'termino'` (L14). Y el aviso de tráfico tampoco se
  // apagaba: con `!activo`, `r.andando` es siempre `false`, así que el que
  // avisó tráfico y se declaró ausente quedaba con `trafico: true` hasta el
  // «fuera» o el olvido (L15). Se retira la palabra junto con el hecho.
  //
  // Pero sólo el AUSENTE retira la palabra. El que declaró «ruta» y todavía
  // no pisó el trazado también está inactivo, y su aviso de tráfico vale:
  // la primera versión de esto se lo borraba en la siguiente posición y lo
  // cerraba como «dejó de reportar» con el teléfono reportando bien (repaso
  // del 21/9). Ése se apaga como siempre, cuando confirme y vuelva a andar.
  if (!activo) {
    const seRetira = causaInactiva === 'ausente';
    if (seRetira && traf) traficos.delete(vehicleId);
    if (r.cambio === 'termino' || (seRetira && traf)) {
      cerrarParada(vehicleId, seRetira ? 'ausente' : 'corte', cuando);
    }
    return { parado: false, desde: null };
  }

  // La palabra del chofer se apaga sola al volver a andar — pasado el minuto
  // de gracia — aunque la parada automática nunca haya llegado a marcarse.
  const seFue = r.cambio === 'termino' || (traf && r.andando && cuando - traf.desde >= TRAFICO_GRACIA_MS);
  if (seFue) {
    if (traf) traficos.delete(vehicleId);
    const desde = r.desde ?? traf?.desde ?? cuando;
    cerrarParada(vehicleId, 'movio', cuando);
    console.log(`Sigue: ${vehicleId} volvió a andar tras ${Math.round((cuando - desde) / 60000)} min` +
      (traf ? ' — se apaga su aviso de tráfico' : ''));
  }
  return { parado: r.parado, desde: r.parado ? r.desde : null };
}

// La palabra del chofer. `activo` true la prende (y abre el episodio si la
// parada automática todavía no lo hizo); false la apaga a mano.
function fijarTrafico(vehicleId, routeId, companyId, activo) {
  const u = units.get(vehicleId);
  const ruta = (u && u.routeId) || routeId;
  if (activo) {
    if (traficos.has(vehicleId)) return;
    // Sin unidad en el mapa no hay dónde ni qué medir, y nada cerraría esa
    // parada: el barrido sólo mira `units`. Quedaba abierta hasta el día
    // siguiente y se cerraba con veinte horas (barrido del 22/9).
    if (!u) return;
    const desde = Date.now();
    traficos.set(vehicleId, { desde });
    if (paradasAbiertas.has(vehicleId)) {
      db.prepare('UPDATE paradas SET confirmado = 1 WHERE id = ?').run(paradasAbiertas.get(vehicleId));
    } else {
      abrirParada(vehicleId, ruta, companyId,
        u ? { lat: u.lat, lng: u.lng, progreso: u.routeProgress, tramo: u.tramo } : null, desde, true);
    }
    console.log(`Tráfico: ${vehicleId} avisa que está en tráfico`);
    if (u) ponerUnidad(vehicleId, { ...u, trafico: true, traficoDesde: desde });
  } else {
    if (!traficos.has(vehicleId)) return;
    traficos.delete(vehicleId);
    // Si el hecho sigue (la parada automática), el episodio sigue abierto:
    // desmarcar es retirar la palabra, no mover la combi.
    if (!detectorParadas.estadoDe(vehicleId).parado) cerrarParada(vehicleId, 'chofer');
    console.log(`Tráfico: ${vehicleId} retiró su aviso`);
    if (u) ponerUnidad(vehicleId, { ...u, trafico: false, traficoDesde: null });
  }
  scheduleStateBroadcast(ruta);
}

// `cuando` es la hora de la POSICIÓN, no la de llegada: vueltas, tramos y
// paradas ya se fechan así, y el desvío se fechaba con `Date.now()`. Un
// atraso vaciado de golpe abría y cerraba el episodio en el mismo milisegundo,
// con duración 0 y la hora equivocada (REVISION-2026-09-08.md, L4).
//
// `activo` dice si la unidad está en la cadena (confirmada en ruta, no
// ausente), igual que en `evaluarParada`. Sin esto se evaluaba a todas: el que
// marcaba «en ruta» desde su casa a 4 km del trazado quedaba como salida de
// ruta en la auditoría, en `deviations`, en el chip de Despacho y en el
// informe; y el ausente que iba por un repuesto, igual (L3).
function evaluarDesvio(vehicleId, routeId, desvioM, cuando = Date.now(), activo = true) {
  const ruta = routeOf(routeId);
  // Sin geometría no hay nada que comparar; fuera de la cadena, nada que juzgar
  if (desvioM === null || desvioM === undefined || !ruta || !activo) {
    // Se quedó sin con qué compararse. Si venía afuera, el episodio se cierra
    // acá: dejar la fila abierta la haría crecer hasta el fin de los tiempos.
    olvidarDesvio(vehicleId, 'corte', cuando);
    return null;
  }
  const umbral = ruta.desvioMaxM || DESVIO_DEFECTO_M;
  let e = desvios.get(vehicleId);
  if (!e) {
    e = { fuera: false, seguidasFuera: 0, seguidasDentro: 0, desde: null, maxM: 0, maxGuardado: 0 };
    desvios.set(vehicleId, e);
  }

  if (desvioM > umbral) {
    e.seguidasFuera++;
    e.seguidasDentro = 0;
    e.maxM = Math.max(e.maxM, Math.round(desvioM));
    if (!e.fuera && e.seguidasFuera >= DESVIO_MUESTRAS) {
      e.fuera = true;
      e.desde = cuando;
      const mudo = ruta.desvioMudoHasta && ruta.desvioMudoHasta > Date.now();
      // Se guarda TAMBIÉN el silenciado. Silenciar es "ya lo sé, no me avises
      // más", no "esto no pasó": si no quedara registrado, la forma de que un
      // desvío no aparezca en el informe sería apretar el botón de silencio.
      e.id = abrirDesvio(vehicleId, routeId, e.maxM, umbral, mudo, cuando);
      e.maxGuardado = e.maxM;
      if (!mudo) {
        console.log(`Fuera de ruta: ${vehicleId} a ${Math.round(desvioM)} m del trazado`);
        audit('sistema', 'desvio', vehicleId, `${Math.round(desvioM)} m del trazado`, routeId);
      }
    } else if (e.fuera && e.id && e.maxM > e.maxGuardado) {
      // Mientras dura, el máximo puede seguir creciendo: si el servidor se cae
      // con el episodio abierto, la fila ya tiene el peor valor visto. Se
      // escribe SOLO cuando de verdad creció — si no, sería una escritura por
      // cada posición de cada unidad que esté afuera, que a 2000 unidades es
      // mucho disco para dejar el mismo número.
      db.prepare('UPDATE deviations SET maxM = ? WHERE id = ?').run(e.maxM, e.id);
      e.maxGuardado = e.maxM;
    }
  } else {
    e.seguidasDentro++;
    e.seguidasFuera = 0;
    // Lo que se midió afuera SIN llegar a ser salida no es de la próxima:
    // un pico de GPS de 2 km quedaba como `maxM` de un desvío real de 350 m
    // horas después (barrido del 22/9).
    if (!e.fuera) e.maxM = 0;
    if (e.fuera && e.seguidasDentro >= REGRESO_MUESTRAS) {
      const minutos = Math.round((cuando - e.desde) / 60000);
      console.log(`De vuelta en ruta: ${vehicleId} (estuvo ${minutos} min fuera)`);
      cerrarDesvio(e, 'regreso', cuando);
      e.fuera = false;
      e.desde = null;
      e.maxM = 0;
      e.maxGuardado = 0;
    }
  }
  return e;
}

// ¿Se muestra el desvío de esta ruta, o Despacho lo silenció?
function desvioSilenciado(routeId) {
  const ruta = routeOf(routeId);
  return !!(ruta && ruta.desvioMudoHasta && ruta.desvioMudoHasta > Date.now());
}

// ─── TURNOS ──────────────────────────────────────────────────
// Quién manejó qué unidad y cuánto tiempo. Se registra SOLO lo que el
// sistema ya ve solo: cuándo alguien entra a una unidad y cuándo se va.
// A propósito no es un sistema de recursos humanos — para las excepciones
// (se olvidó de salir, prestó el celular) hace falta corrección a mano, y
// eso es otra discusión.
db.exec(`
  CREATE TABLE IF NOT EXISTS shifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personId TEXT NOT NULL,      -- la PERSONA (su usuario)
    vehicleId TEXT NOT NULL,     -- la combi en la que anduvo
    routeId TEXT,
    role TEXT NOT NULL,          -- 'driver' | 'collector'
    startedAt INTEGER NOT NULL,
    lastSeenAt INTEGER NOT NULL, -- para cerrar bien si el servidor se cae
    endedAt INTEGER              -- NULL = todavía arriba
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_shifts_persona ON shifts (personId, startedAt)');

// Y por RUTA Y FECHA, que es como los leen las dos pantallas que los miran —
// el de arriba, por persona, a ninguna de las dos le sirve.
//
// `/admin/shifts` era la única lectura del panel que crecía peor que la
// flota, y crecía por dos motivos que se multiplican: sin índice útil recorría
// las `shifts` enteras (2,4 M de filas a 5000 unidades, porque acá la
// retención es de 365 días), y por cada fila evaluaba `routeId IN (rutas de la
// empresa)`, lista que también engorda con la flota. Filas × rutas.
//
// EL ORDEN DE LAS COLUMNAS SE ELIGIÓ MIDIENDO, y la primera opción estaba
// mal. Un índice por `startedAt` solo arregla la pestaña —que lleva
// `LIMIT 500`, así que camina el índice por fecha y frena— pero **rompe el
// informe de horas**, que trae las 22 410 filas del período sin límite: por
// cada una hay que ir a buscar el resto de las columnas a la tabla. Medido a
// 5000 unidades:
//
//                                  informe de horas   pestaña de turnos
//   sin índice nuevo ....................  156 ms .......... 53 ms
//   shifts(startedAt) ...................  393 ms ...........  5 ms   ← rompe uno
//   shifts(routeId, startedAt) ..........   38 ms ...........  6 ms   ← sirve a los dos
//
// Con la ruta adelante las dos consultas buscan por lo mismo que filtran, y
// ninguna paga el barrido. Cuesta 49,2 MB medidos con `dbstat`. Es el mismo
// orden que ya usan `laps` y `legs` (ruta, fecha), y no es casualidad: todas
// las lecturas de este panel preguntan por una empresa y un período.
db.exec('CREATE INDEX IF NOT EXISTS idx_shifts_ruta ON shifts (routeId, startedAt)');

// Las correcciones a mano (PENDIENTES 0.6, 04/11). Las horas salen del turno
// que abre y cierra el sistema; cuando eso no refleja lo que pasó —el que se
// olvidó de salir de ruta, el teléfono que se apagó, el que dejó la app
// abierta en su casa—, Despacho lo corrige. La corrección EDITA el turno
// (así todos los informes de horas la ven sin cambiar cada consulta) y deja
// acá el antes, el después, quién y por qué. Un turno corregido queda marcado
// y el sistema no lo vuelve a tocar solo (ver `abrirTurno`).
addColumnIfMissing('shifts', 'corregido', 'INTEGER');
db.exec(`
  CREATE TABLE IF NOT EXISTS correcciones_turno (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turnoId INTEGER NOT NULL,
    personId TEXT NOT NULL,
    routeId TEXT,
    tipo TEXT NOT NULL,           -- 'corregir' | 'agregar' | 'anular'
    antesInicio INTEGER, antesFin INTEGER,
    despuesInicio INTEGER NOT NULL, despuesFin INTEGER NOT NULL,
    motivo TEXT NOT NULL,
    quien TEXT NOT NULL,          -- la cuenta de Despacho o gerencia
    en INTEGER NOT NULL
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_correcciones_turno ON correcciones_turno (turnoId, id)');

// Un corte de señal no es un turno nuevo. Si la misma persona vuelve a la
// misma unidad antes de esto, se retoma el turno que estaba en vez de
// partirlo en pedazos — en la ruta se pierde la señal todo el tiempo.
const RECONEXION_MS = 15 * 60_000;

// Al arrancar, los turnos que quedaron abiertos se cierran con la última
// señal que se les vio. Si el servidor se reinicia a mitad de turno, sin
// esto quedarían abiertos para siempre y las horas darían cualquier cosa.
{
  const abiertos = db.prepare('UPDATE shifts SET endedAt = lastSeenAt WHERE endedAt IS NULL').run();
  if (abiertos.changes) console.log(`Turnos cerrados al arrancar: ${abiertos.changes}`);
}

// `desde`: la hora de la posición MÁS VIEJA del lote que lo abre. Tras una
// zona sin señal de más de 15 min la app manda lo que juntó en la cola, y el
// turno nuevo arrancaba «ahora»: 20 min con posiciones aceptadas que prueban
// que trabajó, sin pagar (auditoría 11/11, medido). Con `desde` se retoma el
// turno anterior si el corte empezó dentro de los 15 min, o el nuevo empieza
// donde empiezan las posiciones. Con tope: la cola guarda unos 25 min; algo
// más viejo no es un corte, es otro día.
const TURNO_DESDE_MAX_MS = 30 * 60_000;
function abrirTurno(personId, vehicleId, routeId, role, desde = null) {
  const ahora = Date.now();
  const inicio = Number.isFinite(desde) && desde < ahora ? Math.max(desde, ahora - TURNO_DESDE_MAX_MS) : ahora;
  // ¿Venía de un corte de señal? Se retoma el turno anterior
  //
  // En la MISMA ruta: si en el medio a la combi la pasaron a otra ruta (la 18A
  // a la 18B), lo que sigue es un turno nuevo en la ruta nueva, no la
  // continuación del de la anterior — las horas de cada ruta van a su ruta.
  //
  // Y sólo si es el ÚLTIMO turno de la persona: pasar la combi de A a B y
  // devolverla a A en menos de 15 min reabría el de A, que pasaba a cubrir
  // también el de B — esas horas se contaban dos veces (repaso de la tanda 10).
  const previo = db.prepare(`
    SELECT id FROM shifts
    WHERE personId = ? AND vehicleId = ? AND routeId IS ? AND endedAt IS NOT NULL AND endedAt > ?
      AND corregido IS NULL
      AND id = (SELECT MAX(id) FROM shifts WHERE personId = ?)
    ORDER BY id DESC LIMIT 1
  `).get(personId, vehicleId, routeId || null, inicio - RECONEXION_MS, personId);

  if (previo) {
    // Antes de retomarlo, se cierra cualquier OTRO que tenga abierto. Sin
    // esto, ir a M-02 y volver a M-01 dentro de los 15 minutos dejaba dos
    // turnos abiertos a la vez, y cada hora del resto del día se contaba
    // dos veces en Turnos y en el CSV de horas (barrido del 22/9).
    db.prepare('UPDATE shifts SET endedAt = lastSeenAt WHERE personId = ? AND endedAt IS NULL AND id <> ?')
      .run(personId, previo.id);
    db.prepare('UPDATE shifts SET endedAt = NULL, lastSeenAt = ? WHERE id = ?').run(ahora, previo.id);
    return previo.id;
  }
  // ¿Ya tenía uno abierto? (dos celulares con la misma cuenta)
  const abierto = db.prepare(
    'SELECT id, vehicleId FROM shifts WHERE personId = ? AND endedAt IS NULL ORDER BY id DESC LIMIT 1'
  ).get(personId);
  if (abierto && abierto.vehicleId === vehicleId) {
    db.prepare('UPDATE shifts SET lastSeenAt = ? WHERE id = ?').run(ahora, abierto.id);
    return abierto.id;
  }
  if (abierto) {
    // Cambió de combi con el turno anterior abierto (REVISION-2026-09-10.md,
    // L12): ése se cierra con la última señal que se le vio, y el de la combi
    // nueva empieza ahora. Antes se le tocaba `lastSeenAt` al viejo y el día
    // entero en la combi nueva quedaba como horas de la anterior.
    db.prepare('UPDATE shifts SET endedAt = lastSeenAt WHERE id = ?').run(abierto.id);
  }
  const r = db.prepare(`
    INSERT INTO shifts (personId, vehicleId, routeId, role, startedAt, lastSeenAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(personId, vehicleId, routeId || null, role || 'driver', inicio, ahora);
  return r.lastInsertRowid;
}

function cerrarTurno(personId) {
  turnoAlDia.delete(personId);
  db.prepare('UPDATE shifts SET endedAt = ?, lastSeenAt = ? WHERE personId = ? AND endedAt IS NULL')
    .run(Date.now(), Date.now(), personId);
}

// `abrirTurno` en cada POST /gps eran dos SELECT sobre el año de turnos de la
// persona y un UPDATE (un commit al WAL) cada 3 s por combi: medido a 2000
// unidades, el 36 % del tiempo del hilo (optimización del 28/10). Con el
// turno ya abierto en esa combi y esa ruta, alcanza con tocarlo al mismo ritmo
// que `marcarVivo` —una vez por minuto—, que es lo que ya hacía el socket.
// Todo lo que cierra turnos borra la marca: `cerrarTurno`, el barrido de los
// mudos y el cambio de ruta de una combi.
const turnoAlDia = new Map();   // personId → { clave, cuando }
function intervaloVivo() {
  return Math.min(60_000, Math.max(1000, Math.floor(OLVIDAR_MS / 3)));
}
function abrirTurnoSiHaceFalta(personId, vehicleId, routeId, role, desde = null) {
  const clave = vehicleId + '|' + (routeId || '');
  const ahora = Date.now();
  const previa = turnoAlDia.get(personId);
  if (previa && previa.clave === clave && ahora - previa.cuando < intervaloVivo()) return;
  // Sin poder abrir el turno (disco lleno), la posición entra igual al mapa:
  // antes la excepción subía y el chofer que empezaba turno recibía 500 en
  // cada POST /gps y no aparecía en el mapa de nadie (auditoría 11/11). Las
  // horas de ese rato se pierden; la combi en el mapa, no.
  try {
    abrirTurno(personId, vehicleId, routeId, role, desde);
  } catch (e) {
    salud.anotarFallaDeBase(e);
    console.error(`No se pudo abrir el turno de ${personId}: ${e && e.message}`);
    return;
  }
  turnoAlDia.set(personId, { clave, cuando: ahora });
}

// Una persona toma el mando del GPS de un vehículo (ver `duenoDe`). Al que
// lo tenía —si es otro— se le avisa por su socket si lo tiene, se le cierra
// el turno (fue relevado: se bajó), y su próximo POST /gps recibe
// `gpsRole: false`. La misma persona por otro canal no es un relevo.
// ¿Tiene el mando de esta combi OTRA persona, y se la oye? Es la misma
// prueba que usa `POST /gps` para contestarle al relevado que su GPS ya no se
// usa, sacada acá para que la presencia y el tráfico la usen igual (barrido
// del 22/9): el relevado que al terminar su turno apretaba «Salir de ruta»
// sacaba del mapa la combi que estaba manejando el otro, le tiraba la vuelta
// en curso y le soltaba el mando.
// La ruta de una COMBI: la de su unidad en el mapa, o la del vehículo dado
// de alta. La de la persona es el último recurso — puede no coincidir, y
// declarar presencia o tráfico con ella anotaba la combi en otra ruta.
function rutaDeLaCombi(vehicleId, rutaPersona) {
  return units.get(vehicleId)?.routeId || vehicleOf(vehicleId)?.routeId || rutaPersona || DEFAULT_ROUTE;
}

// ¿El que tiene el mando de esta combi está vivo? Se lo oyó hace menos de
// OLVIDAR_MS, o su socket de GPS sigue abierto.
function mandoVivo(vehicleId) {
  const dueno = duenoDe.get(vehicleId);
  if (!dueno) return false;
  const wsDueno = gpsOwner.get(vehicleId);
  return Date.now() - dueno.oidoEn <= OLVIDAR_MS ||
    !!(wsDueno && clients.get(wsDueno) === dueno.personId && wsDueno.readyState === 1);
}

function otroTieneElMando(vehicleId, personId) {
  const dueno = duenoDe.get(vehicleId);
  if (!dueno || dueno.personId === personId) return false;
  const wsDueno = gpsOwner.get(vehicleId);
  return Date.now() - dueno.oidoEn <= OLVIDAR_MS ||
    !!(wsDueno && clients.get(wsDueno) === dueno.personId && wsDueno.readyState === 1);
}

// ─── EL RELEVADO NO RECUPERA SOLO (opción B, 30/10) ─────────────
// Al que le sacaron el mando le queda la app abierta en 'ruta': es lo que se
// ve en la combi cuando sube el relevo, y la app lo re-declara en cada
// reconexión. Con eso, el relevado que se iba a su casa le volvía a sacar la
// combi al que manejaba con sólo perder el wifi —la combi saltaba a su casa,
// las horas corrían para él, al otro se le cerraba el turno— y así ida y
// vuelta en cada reconexión de cualquiera de los dos.
//
// Ahora queda marcado. Mientras dure la marca, su «ruta», su «ausente» y sus
// posiciones no le devuelven ESA combi, ni aunque el otro termine el turno
// (si no, a las 22:00 el que estaciona suelta el mando y la combi aparece en
// la casa del relevado). La marca la saca sólo un acto suyo: volver a entrar
// con usuario y clave, o tocar SALIR DE RUTA (y después SALIR A RUTA, que ya
// es un acto explícito). O el tiempo: a las RELEVO_MAX_MS es otro día, y la
// app que quedó en 'ruta' desde ayer no tiene que tropezar con esto.
const RELEVO_MAX_MS = Number(process.env.RELEVO_MAX_MS || 6 * 60 * 60_000);
const relevados = new Map();
// relevados = { personId → { vehicleId, desde } }
//
// Y en la base, no sólo en memoria: un reinicio del servidor (un deploy, una
// caída) la borraba, y el relevado que reconectaba desde su casa le volvía a
// sacar la combi al que la estaba manejando —probado matando el servidor con
// el relevo hecho (revisión previa a la APK, 31/10)—. Se escribe sólo cuando
// cambia (un relevo, una salida, un login), no en cada posición.
db.exec(`
  CREATE TABLE IF NOT EXISTS relevos (
    personId TEXT PRIMARY KEY,
    vehicleId TEXT NOT NULL,
    desde INTEGER NOT NULL
  )
`);
// Al arrancar se cargan también las que pasaron las RELEVO_MAX_MS: en memoria
// esas siguen valiendo mientras el otro maneje, y eso recién se sabe cuando
// reconecte. Las de más de un día se tiran.
const RELEVO_GUARDA_MS = Math.max(RELEVO_MAX_MS, 24 * 60 * 60_000);
for (const r of db.prepare('SELECT personId, vehicleId, desde FROM relevos WHERE desde > ?').all(Date.now() - RELEVO_GUARDA_MS)) {
  relevados.set(r.personId, { vehicleId: r.vehicleId, desde: r.desde });
}
db.prepare('DELETE FROM relevos WHERE desde <= ?').run(Date.now() - RELEVO_GUARDA_MS);
function marcarRelevado(personId, vehicleId) {
  const desde = Date.now();
  relevados.set(personId, { vehicleId, desde });
  db.prepare('INSERT OR REPLACE INTO relevos (personId, vehicleId, desde) VALUES (?, ?, ?)').run(personId, vehicleId, desde);
}
function borrarRelevado(personId) {
  if (!relevados.delete(personId)) return;
  db.prepare('DELETE FROM relevos WHERE personId = ?').run(personId);
}
// La marca vale mientras OTRO maneje esa combi, por más horas que pasen: con
// un vencimiento fijo, a las seis horas el relevado que seguía con la app en
// 'ruta' re-declaraba al reconectar y se la sacaba al que la manejaba —el
// mismo robo de antes, con seis horas de demora—. Pasadas las RELEVO_MAX_MS y
// con nadie manejándola (otro día), la marca se va sola.
function esRelevado(vehicleId, personId) {
  const r = relevados.get(personId);
  if (!r || r.vehicleId !== vehicleId) return false;
  if (Date.now() - r.desde <= RELEVO_MAX_MS) return true;
  const dueno = duenoDe.get(vehicleId);
  if (dueno && dueno.personId !== personId && mandoVivo(vehicleId)) return true;
  borrarRelevado(personId);
  return false;
}
const MOTIVO_RELEVADO = 'Otro chofer tomó la unidad. Sigues viendo todo, pero tu GPS ya no se usa. ' +
  'Para volver a manejarla: SALIR DE RUTA y después SALIR A RUTA.';
// La salida automática (el vigía de la puerta) o la re-declaración de una
// reconexión que encuentran la combi con otro manejando: no es un relevo.
// Quién maneja una combi ahora (para decirlo), o null
function quienManeja(vehicleId) {
  const d = duenoDe.get(vehicleId);
  if (!d) return null;
  const u = db.prepare('SELECT name, alias, driverName, unitId FROM users WHERE unitId = ?').get(d.personId);
  return u ? displayName(u) : d.personId;
}
const MOTIVO_OCUPADA = (quien) => `${quien || 'Otro chofer'} está manejando esta combi: la app no la toma sola. ` +
  'Si es un relevo, toca tú SALIR A RUTA.';
// ─── UNA CUENTA EN DOS APARATOS (H15, 9/12) ─────────────
// El mando es de una PERSONA (`duenoDe`), y la misma persona con la cuenta
// abierta en dos teléfonos mandaba posiciones de la misma combi desde los
// dos: el servidor aceptaba las dos y la combi saltaba entre ambos (probado
// en el teléfono: Despacho veía dos posiciones). Ahora la combi la reporta
// el APARATO —la sesión— que salió a ruta último. El otro recibe
// `gpsRole: false` y se apaga, como el relevado. Lo de él no se pierde: si
// va a manejar con ése, toca SALIR A RUTA y el mando pasa ahí.
// Si el aparato que reportaba se calla OLVIDAR_MS, o se cerró su sesión, el
// que sigue mandando lo toma solo: no se deja una combi muda por un
// teléfono que se apagó en el bolsillo.
const MOTIVO_OTRO_APARATO = 'Tu cuenta está en ruta en otro aparato, y es ése el que manda el GPS de la combi. ' +
  'Para manejar con este teléfono, toca SALIR A RUTA en él (si ya estás en ruta, primero SALIR DE RUTA).';
const aparatoDelMando = new Map();   // vehicleId → { personId, huella, en }
function otroAparatoTieneElMando(vehicleId, personId, huella, ahora = Date.now()) {
  if (!huella) return false;
  const a = aparatoDelMando.get(vehicleId);
  if (!a || a.personId !== personId || a.huella === huella) return false;
  if (ahora - a.en > OLVIDAR_MS) return false;
  return !!db.prepare('SELECT 1 FROM sessions WHERE token = ?').get(a.huella);
}
function anotarAparatoDelMando(vehicleId, personId, huella, ahora = Date.now()) {
  if (!huella) return;
  const previo = aparatoDelMando.get(vehicleId);
  aparatoDelMando.set(vehicleId, { personId, huella, en: ahora });
  // Cambió de aparato: a los sockets abiertos de la misma persona en OTRO
  // aparato se les dice ya, para que su pantalla deje de creer que reporta
  // (la APK lo sabría recién en su próximo envío)
  if (previo && previo.personId === personId && previo.huella === huella) return;
  for (const [ws, quien] of clients) {
    if (quien !== personId || ws.readyState !== 1 || !tokenDeSocket.has(ws)) continue;
    if (huellaToken(tokenDeSocket.get(ws)) === huella) continue;
    avisadoSinMando.add(ws);
    if (gpsOwner.get(vehicleId) === ws) gpsOwner.delete(vehicleId);
    try { ws.send(JSON.stringify({ type: 'gps_role', reporting: false, otroAparato: true, reason: MOTIVO_OTRO_APARATO })); } catch {}
  }
}
function soltarAparatoDelMando(vehicleId, personId) {
  if (aparatoDelMando.get(vehicleId)?.personId === personId) aparatoDelMando.delete(vehicleId);
}

// A quién no se le volvió a decir que su GPS no se usa: el que manda
// posiciones sin el mando recibe el aviso una vez por conexión, no cada 3 s.
const avisadoSinMando = new WeakSet();

// El mando, tomado ESTANDO EN RUTA: declaró «ruta» o «ausente», o mandó una
// posición. Lo que antes hacía el `identify` para todos —apuntar el socket,
// abrir el turno, poner el nombre del chofer en la unidad— pasa recién acá.
// `ws` es null por HTTP. `quien` = { routeId, driverName }.
function asumirMando(vehicleId, personId, ws, como, quien = {}) {
  tomarMando(vehicleId, personId, como);
  if (ws && gpsOwner.get(vehicleId) !== ws) {
    gpsOwner.set(vehicleId, ws);
    avisadoSinMando.delete(ws);
    try { ws.send(JSON.stringify({ type: 'gps_role', reporting: true })); } catch {}
  }
  const routeId = rutaDeLaCombi(vehicleId, quien.routeId);
  abrirTurnoSiHaceFalta(personId, vehicleId, routeId, 'driver', quien.desde ?? null);
  quitarDeLaPuerta(personId);
  const u = units.get(vehicleId);
  const nombre = quien.driverName || personId;
  if (!u) {
    // Como hacía el `identify`: la unidad aparece en las listas al instante,
    // sin posición todavía (el mapa la dibuja con la primera).
    const veh = vehicleOf(vehicleId);
    ponerUnidad(vehicleId, {
      lat: null, lng: null, speed: 0, routeProgress: 0,
      unitId: vehicleId, label: veh?.label || null, driverName: nombre, choferId: personId,
      routeId, timestamp: Date.now(), oidoEn: Date.now(),
    });
    broadcastToRoute(routeId, { type: 'unit_joined', unitId: vehicleId });
    scheduleStateBroadcast(routeId, true);
  } else if (u.driverName !== nombre || u.choferId !== personId) {
    // El mapa dice quién maneja: el que tomó el mando, no el último que entró.
    // Y quién es (`choferId`): Despacho le escribe en privado PERSONAL desde
    // la tarjeta de la combi.
    u.driverName = nombre;
    u.choferId = personId;
    scheduleStateBroadcast(u.routeId, true);
  }
}

// Salió a ruta SOLO: el vigía de la puerta lo vio manejando sin haber tocado
// el botón y nadie contestó el aviso (opción C, 30/10). No acusa a nadie —es
// lo que pasó—, pero Despacho tiene que poder verlo: va a la Actividad.
function anotarSalidaSola(personId, vehicleId, rutaPersona) {
  audit(personId, 'salio_solo', vehicleId, 'la app lo vio manejando sin haber tocado SALIR A RUTA',
    rutaDeLaCombi(vehicleId, rutaPersona));
}

// ─── LOS QUE ENTRARON Y NO SALIERON A RUTA (opción A, 30/10) ────────
// SALIR A RUTA es lo que convierte una combi cualquiera en una que hay que
// seguir, y se puede olvidar. Sin mirar la ubicación —en la puerta la app no
// la manda, y la política de privacidad lo promete— el servidor igual sabe
// algo: este chofer entró (puso la clave, o abrió la app y se conectó) y
// desde entonces no declaró nada ni mandó una posición. Despacho lo ve con
// la hora y llama.
//
// Se lo saca de la lista cualquier declaración (ruta, ausente o fuera: el
// que tocó SALIR DE RUTA terminó, no se olvidó), una posición, cerrar sesión
// o la baja. Y se lo deja de mostrar si no tiene la app conectada y pasaron
// PUERTA_SIN_SOCKET_MS de su última señal: la web en la puerta no tiene
// socket, y la nativa lo pierde con la pantalla apagada —justo el que guardó
// el teléfono y arrancó—, así que no alcanza con mirar el socket.
const PUERTA_SIN_SOCKET_MS = Number(process.env.PUERTA_SIN_SOCKET_MS || 30 * 60_000);
const enLaPuerta = new Map();
// enLaPuerta = { personId → { personId, nombre, vehicleId, routeId, desde, ultima } }
function anotarEnLaPuerta(user, vehicleId) {
  if (!user || user.role !== 'driver' || !vehicleId) return;
  // El que ya está manejando y entra en otro aparato (una tablet, la web) no
  // «entró y no salió»: está en ruta
  if (duenoDe.get(vehicleId)?.personId === user.unitId && mandoVivo(vehicleId)) return;
  const ahora = Date.now();
  const previa = enLaPuerta.get(user.unitId);
  const routeId = rutaDeLaCombi(vehicleId, user.routeId);
  enLaPuerta.set(user.unitId, {
    personId: user.unitId, nombre: displayName(user), vehicleId, routeId,
    desde: previa ? previa.desde : ahora, ultima: ahora,
  });
  if (!previa) avisarPuerta(routeId);
}
function quitarDeLaPuerta(personId) {
  const e = enLaPuerta.get(personId);
  if (!e) return;
  enLaPuerta.delete(personId);
  avisarPuerta(e.routeId);
}
function conectadoAhora(personId) {
  for (const [ws, id] of clients) if (id === personId && ws.readyState === 1) return true;
  return false;
}
function puertaDeRuta(routeId, ahora = Date.now()) {
  const lista = [];
  for (const e of enLaPuerta.values()) {
    if (e.routeId !== routeId) continue;
    if (!conectadoAhora(e.personId) && ahora - e.ultima > PUERTA_SIN_SOCKET_MS) continue;
    lista.push({ personId: e.personId, nombre: e.nombre, vehicleId: e.vehicleId, desde: e.desde });
  }
  return lista.sort((a, b) => a.desde - b.desde);
}
// A Despacho y la gerencia que miran esa ruta —el de ruta también, no sólo
// el supervisor: el Despacho atado a la 18A no la recibía nunca (revisión
// previa a la APK)—, y a nadie más: los teléfonos de los choferes no tienen
// por qué saber quién de sus compañeros no salió.
function esPanel(ws) {
  const p = profiles.get(clients.get(ws));
  return !!p && (p.role === 'dispatch' || p.role === 'manager');
}
// Con un segundo de espera, porque la web entra en la puerta y al tocar SALIR A RUTA
// se conecta (entra a la lista) y declara (sale) en el mismo instante.
const puertaPendiente = new Map();
function avisarPuerta(routeId) {
  if (!routeId || puertaPendiente.has(routeId)) return;
  puertaPendiente.set(routeId, setTimeout(() => {
    puertaPendiente.delete(routeId);
    const msg = JSON.stringify({ type: 'puerta', routeId, items: puertaDeRuta(routeId) });
    wss.clients.forEach((c) => {
      if (c.readyState === 1 && esPanel(c) && watching.get(c) === routeId) c.send(msg);
    });
  }, 1000));
}
// ─── LA SALUD DEL TELÉFONO (PENDIENTES 0.4, 03/11) ───────────
// «No aparece en el mapa» se diagnosticaba por teléfono: ¿se le acabó la
// batería?, ¿Android le aplica ahorro de batería a la app?, ¿tiene la versión
// vieja? La app ya lo sabe; ahora lo manda pegado a sus posiciones (un
// objeto `telefono` en POST /gps y en el `gps` del socket) y Despacho lo ve
// en la tarjeta de la combi. En memoria: es el estado de ahora, no historia.
//
// SÓLO a los paneles: la batería de un compañero no es asunto de los demás
// choferes (por eso no va en el `state`, que les llega a todos).
const telefonos = new Map();     // personId → { bateria, cargando, optimizada, aMedias, origen, version, versionCode, vehicleId, routeId, en }
const telefonosSucios = new Set();   // rutas con algo nuevo que avisar
function anotarTelefono(user, vehicleId, t) {
  if (!user || !t || typeof t !== 'object') return;
  const b = Number(t.bateria);
  const bool = (x) => x === true ? true : x === false ? false : null;
  const nuevo = {
    // De 0 a 1 llega; se guarda en % entero
    bateria: Number.isFinite(b) && b >= 0 && b <= 1 ? Math.round(b * 100) : null,
    cargando: bool(t.cargando),
    optimizada: bool(t.optimizada),
    // El GPS lee cada varios minutos porque Android le sacó la notificación
    // fija (app/bitacora.js). La app sólo lo manda cuando pasa.
    aMedias: t.aMedias === true,
    origen: t.origen === 'web' ? 'web' : 'app',
    version: t.origen === 'web' ? null : (user.appVersion || null),
    versionCode: t.origen === 'web' ? null : (user.appVersionCode || null),
    actualizacion: t.origen === 'web' ? null : (user.appActualizacion || null),
    vehicleId: vehicleId || null,
    routeId: rutaDeLaCombi(vehicleId, user.routeId),
  };
  const previo = telefonos.get(user.unitId);
  const igual = previo && ['bateria', 'cargando', 'optimizada', 'aMedias', 'origen', 'versionCode', 'actualizacion', 'vehicleId', 'routeId']
    .every(k => previo[k] === nuevo[k]);
  telefonos.set(user.unitId, { ...nuevo, en: Date.now() });
  // Se avisa cuando cambia algo, y una vez cada 5 min aunque no cambie (para
  // que el «hace cuánto» de Despacho no envejezca sin motivo)
  if (!igual || Date.now() - (previo.avisadoEn || 0) > 5 * 60_000) {
    telefonos.get(user.unitId).avisadoEn = Date.now();
    if (nuevo.routeId) { telefonosSucios.add(nuevo.routeId); scheduleStateBroadcast(nuevo.routeId); }
    if (previo && previo.routeId && previo.routeId !== nuevo.routeId) telefonosSucios.add(previo.routeId);
  } else {
    telefonos.get(user.unitId).avisadoEn = previo.avisadoEn;
  }
}
// Cómo está la versión de la app contra la que se reparte (APP_VERSION_*)
function estadoDeVersion(code) {
  if (!code) return null;
  if (APP_VERSION_MIN && code < APP_VERSION_MIN) return 'vieja';
  if (APP_VERSION_ACTUAL && code < APP_VERSION_ACTUAL) return 'hay_nueva';
  return 'al_dia';
}
function telefonosDeRuta(routeId) {
  const items = {};
  const ahora = Date.now();
  for (const [personId, t] of telefonos) {
    if (t.routeId !== routeId || ahora - t.en > 2 * 60 * 60_000) continue;
    const { avisadoEn, ...visible } = t;
    items[personId] = { ...visible, versionEstado: estadoDeVersion(t.versionCode), aparatos: aparatosActivos(personId, ahora) };
  }
  return items;
}
function avisarTelefonos(routeId) {
  if (!telefonosSucios.delete(routeId)) return;
  const msg = JSON.stringify({ type: 'telefonos', routeId, items: telefonosDeRuta(routeId) });
  wss.clients.forEach((c) => {
    if (c.readyState === 1 && esPanel(c) && watching.get(c) === routeId) c.send(msg);
  });
}

// Los que vencen (sin app y sin señal hace media hora) dejan de mostrarse
// solos: el barrido llama a esto y se avisa sólo a las rutas que cambiaron.
function vencerPuerta(ahora = Date.now()) {
  for (const e of enLaPuerta.values()) {
    if (ahora - e.ultima > PUERTA_SIN_SOCKET_MS && !conectadoAhora(e.personId)) {
      enLaPuerta.delete(e.personId);
      avisarPuerta(e.routeId);
    }
  }
}

// Cerrar la última sesión es bajarse de la combi: si el mando es suyo (o la
// combi quedó en el mapa a su nombre sin mando), «fuera», como SALIR DE
// RUTA. Si la maneja otro (lo relevaron), no se toca nada de la combi.
function bajarDeSuCombi(personId) {
  const u = db.prepare('SELECT unitId, role, vehicleId, routeId FROM users WHERE unitId = ?').get(personId);
  if (!u || u.role !== 'driver') return;
  const vehicleId = u.vehicleId || u.unitId;
  const dueno = duenoDe.get(vehicleId);
  const suya = dueno ? dueno.personId === personId : units.get(vehicleId)?.choferId === personId;
  if (!suya) return;
  soltarMando(vehicleId, personId);
  if (presencias.has(vehicleId) || units.has(vehicleId)) {
    fijarPresencia(vehicleId, rutaDeLaCombi(vehicleId, u.routeId), 'fuera');
  }
}

// Salir de ruta suelta el mando Y el socket de GPS. Sólo el dueño: si no,
// el socket quedaba apuntado como el que reporta, y al cerrarse otra conexión
// de la misma persona se lo heredaba —con la combi «ocupada» por alguien que
// ya se había ido, y los demás rechazados— (revisión previa a la APK).
function soltarMando(vehicleId, personId) {
  if (duenoDe.get(vehicleId)?.personId !== personId) return;
  duenoDe.delete(vehicleId);
  const ws = gpsOwner.get(vehicleId);
  if (ws && clients.get(ws) === personId) gpsOwner.delete(vehicleId);
}

function tomarMando(vehicleId, personId, como) {
  const previo = duenoDe.get(vehicleId);
  const previoVivo = !!previo && previo.personId !== personId && mandoVivo(vehicleId);
  duenoDe.set(vehicleId, { personId, oidoEn: Date.now() });
  // El que toma el mando deja de ser relevado de nadie
  borrarRelevado(personId);
  if (!previo || previo.personId === personId) {
    // El socket que quedó como dueño del GPS siendo de OTRA persona (salió de
    // ruta y dejó la web abierta: se le borró el mando, no el socket) deja de
    // serlo. Si no, al cerrarse heredaba el mando a un tercero y el que
    // manejaba quedaba mudo (repaso de la tanda 9).
    const ws = gpsOwner.get(vehicleId);
    if (ws && clients.get(ws) !== personId) gpsOwner.delete(vehicleId);
    return false;
  }
  const wsPrevio = gpsOwner.get(vehicleId);
  if (wsPrevio && clients.get(wsPrevio) === previo.personId) {
    if (wsPrevio.readyState === 1) {
      try {
        wsPrevio.send(JSON.stringify({ type: 'gps_role', reporting: false, relevado: true, reason: MOTIVO_RELEVADO }));
      } catch {}
    }
    gpsOwner.delete(vehicleId);
  }
  cerrarTurno(previo.personId);
  marcarRelevado(previo.personId, vehicleId);
  // Un relevo de verdad —el otro estaba manejando— queda en la Actividad de
  // Despacho: quién tomó la combi, de quién, y cuándo.
  if (previoVivo) audit(personId, 'relevo', previo.personId, vehicleId, rutaDeLaCombi(vehicleId));
  console.log(`GPS de ${vehicleId}: lo toma ${personId} (${como}), relevó a ${previo.personId}`);
  return true;
}

// Los turnos de los que dejaron de oírse se cierran con la ÚLTIMA SEÑAL que
// se les vio, no con ahora. Corre en cada barrido (REVISION-2026-09-10.md,
// L1): `cerrarTurno` sólo corría al cerrarse el WebSocket, y con la pantalla
// apagada el socket ya está muerto — el chofer que trabaja por `POST /gps`,
// sale de ruta y apaga el teléfono dejaba el turno abierto hasta el próximo
// reinicio, y Turnos y el CSV de horas se lo contaban «hasta ahora». Si
// vuelve dentro de `RECONEXION_MS`, `abrirTurno` retoma la misma fila.
function cerrarTurnosMudos(ahora, plazoMs) {
  const cerrados = db.prepare('UPDATE shifts SET endedAt = lastSeenAt WHERE endedAt IS NULL AND lastSeenAt < ?')
    .run(ahora - plazoMs).changes;
  if (cerrados) turnoAlDia.clear();
  return cerrados;
}

// La duración de un turno dentro de una ventana. UNA sola función para las
// cuatro lecturas —el perfil, el resumen del gerente, la pestaña Turnos y
// el CSV de horas— porque tenían tres fórmulas distintas y el CSV, que es el
// que se liquida, era el que contaba «hasta ahora» un turno que nadie cerró
// (REVISION-2026-09-10.md, L1 y L11). El turno abierto cuenta hasta la
// última señal que se le vio; el que cruza el borde de la ventana se recorta
// a los dos lados.
function duracionTurnoSec(t, desde = -Infinity, hasta = Infinity) {
  const fin = Math.min(t.endedAt || t.lastSeenAt || Date.now(), hasta);
  const ini = Math.max(t.startedAt, desde);
  return fin > ini ? Math.round((fin - ini) / 1000) : 0;
}
// Los turnos que TOCAN una ventana (empezaron antes de que termine y
// terminaron —o siguen— después de que empiece). `startedAt BETWEEN` dejaba
// afuera al que arrancó a las 23:40 del día anterior.
//
// Con PISO: un turno no dura más de una semana (a los 3 min de silencio se
// cierra), así que el que toca la ventana empezó a lo sumo 7 días antes. Sin
// el piso, el índice por fecha no podía cortar y se leía el año entero:
// /admin/shifts de 6 a 39 ms, el resumen del gerente 500 ms (28/10).
const TURNOS_EN_VENTANA = 's.startedAt <= @hasta AND s.startedAt >= @desde - 604800000 AND (s.endedAt IS NULL OR s.endedAt >= @desde)';

// Se marca que la persona sigue arriba. No en cada posición GPS (llegan cada
// 3 s): alcanza con una vez por minuto para que el cierre por reinicio no
// pierda más de un minuto.
const ultimaMarca = new Map();
function marcarVivo(personId) {
  const ahora = Date.now();
  // Con el olvido acortado (las suites) la marca tiene que ser más seguida
  // que el plazo con el que `cerrarTurnosMudos` cierra.
  if (ahora - (ultimaMarca.get(personId) || 0) < intervaloVivo()) return;
  ultimaMarca.set(personId, ahora);
  db.prepare('UPDATE shifts SET lastSeenAt = ? WHERE personId = ? AND endedAt IS NULL')
    .run(ahora, personId);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS laps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unitId TEXT NOT NULL,      -- el VEHÍCULO (la vuelta es del vehículo,
                               -- no de la persona que iba manejando)
    startedAt INTEGER NOT NULL,
    finishedAt INTEGER NOT NULL,
    durationSec INTEGER NOT NULL,
    avgSpeed INTEGER NOT NULL
  )
`);

// Con qué variante del recorrido se midió cada vuelta. Sin esto, el promedio
// histórico mezclaría geometrías distintas: una variante más larga tarda más,
// y promediarla con la corta da un objetivo que no le sirve a ninguna.
addColumnIfMissing('laps', 'variantId', 'INTEGER');

// La brecha promedio que mantuvo la unidad DURANTE esa vuelta, en segundos.
//
// Es el único número que la cooperativa querría y que hasta ahora no se
// guardaba: cuántas vueltas hizo cada uno ya se sabía, pero no si las hizo
// bien. Y no se puede reconstruir mirando hacia atrás —la brecha se calcula
// en vivo, contra dónde están las otras unidades en ese instante, y esas
// posiciones no se guardan (serían millones de filas)—, así que empieza a
// existir el día que se enciende y nunca antes.
//
// Se mide contra la unidad de ADELANTE, que es la que el chofer regula: uno
// controla cuánto se despega del de adelante, no cuánto se le pega el de
// atrás. Queda NULL cuando no hubo con quién compararse.
addColumnIfMissing('laps', 'brechaProm', 'INTEGER');

// El objetivo de brecha que REGÍA cuando se cerró esta vuelta, en segundos.
//
// Sin esto, el cumplimiento se medía contra el objetivo de HOY. Con objetivo
// manual casi da igual —cambia cuando alguien lo cambia—, pero con objetivo
// automático el número se mueve solo: depende de cuántas unidades hay en ruta
// y de la vuelta promedio de ese día de la semana. Un lunes con 12 combis y un
// jueves con 6 no tienen el mismo objetivo, así que el informe de la semana
// pasada juzgaba las vueltas del lunes con la vara del jueves y nadie podía
// notarlo mirando la pantalla.
//
// Queda NULL en las vueltas viejas —el dato no existió cuando se cerraron y no
// hay forma de reconstruirlo— y esas se siguen juzgando contra el objetivo de
// hoy, que es lo único que hay. El informe dice cuántas son de cada clase en
// vez de mezclarlas en silencio.
addColumnIfMissing('laps', 'objetivoSec', 'INTEGER');

// ─── LA VUELTA QUE NO EMPEZÓ EN EL PRINCIPIO ─────────────────
// El chofer que no sale del paradero inicial y "se mete" en la mitad de la
// ruta pisa el trazado ahí, y desde ese momento el servidor lo trata igual
// que a cualquiera: entra a la cadena de brechas y se le empieza a medir una
// vuelta. Que entre no es el problema —puede tener mil motivos, y el sistema
// no está para juzgarlos—: el problema es que esa PRIMERA vuelta no es una
// vuelta. Es el pedazo que le faltaba al circuito. Se cerraba igual (llega
// al final, cruza el inicio) con una duración que es una fracción de la
// real, y esa fila entraba a los promedios como si fuera entera: bajaba la
// duración promedio de la ruta, movía el objetivo automático hacia abajo y
// le sumaba una vuelta al conteo del chofer.
//
// Y no se notaba mirando la pantalla, que es lo que lo hacía caro: la fila
// era idéntica a las demás.
//
// La vuelta parcial NO se descarta. Que la unidad se metió a la ruta es un
// hecho, y borrarlo sería perder justo el dato que se está buscando. Se
// guarda MARCADA: `parcial = 1` y el progreso del circuito por el que entró.
// Todo lo que promedia filtra las parciales; todo lo que lista las muestra
// diciendo lo que son.
addColumnIfMissing('laps', 'parcial', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('laps', 'progresoInicial', 'REAL');
// `laps.routeId` tiene que existir —y estar lleno— ANTES de la migración de
// variantes de abajo, que liga cada vuelta a la variante de su ruta. Estaba
// más abajo: una base vieja sin la columna tiraba «no such column» al
// arrancar, y como la tabla de puntos ya se había rehecho, el arranque
// siguiente se salteaba la ligadura para siempre (barrido del 22/9).
addColumnIfMissing('laps', 'routeId', 'TEXT');
if (db.prepare('SELECT COUNT(*) AS c FROM laps WHERE routeId IS NULL').get().c > 0) {
  db.prepare('UPDATE laps SET routeId = ? WHERE routeId IS NULL').run(DEFAULT_ROUTE);
}

// Cuánto se le perdona a una salida normal antes de llamarla "se metió".
//
// El progreso al confirmar nunca es exactamente 0: la confirmación ocurre
// cuando el GPS pisa el trazado, y entre encender la app y arrancar ya se
// avanzaron unas cuadras. En un circuito de 20 km, 0,15 son 3 km — más que
// suficiente para cubrir el ruido, y bastante menos que "se metió por la
// mitad", que es lo que se quiere ver.
const VUELTA_DESDE_INICIO = 0.15;

// Cuánto puede durar un corte de señal y seguir siendo LA MISMA corrida.
//
// El olvido desconfirma a los 3 minutos sin oír al teléfono, y una zona
// muerta más larga que eso es común: un cerro, un sótano, la batería agotada
// un rato, la app matada por Android. Al reaparecer, el chofer que venía
// desde el paradero se ve igual que el que se acaba de meter — y sin esta
// ventana el sistema lo acusaría en la auditoría de algo que no hizo.
//
// Dos horas es holgado a propósito: el error barato es NO marcar una entrada
// tardía real (queda la parcial en los números igual, sin nombre y apellido),
// y el caro es marcar una falsa. Más allá de eso ya no es un corte, es otro
// turno, y ahí la entrada vuelve a ser una entrada.
const REANUDA_MS = Number(process.env.REANUDA_MS || 2 * 3600_000);

// Y el reinicio del servidor, que es la otra forma de perder la memoria. Las
// presencias viven en memoria: tras un deploy, el primer `POST /gps` de cada
// combi (que trae `presencia: 'ruta'`) la confirma por donde esté, y estaba a
// mitad de ruta, trabajando desde hace una hora. Doce combis, doce «entrada
// tardía» falsas en la auditoría y doce chips en Despacho — se leyó en el
// código y era exactamente eso. Durante los primeros minutos después de
// arrancar, la confirmación no juzga: la unidad venía de antes. Se puede
// poner en 0 para las pruebas que necesitan juzgar desde el primer segundo.
// Ver REVISION-2026-09-08.md, L2.
const ARRANQUE_EN = Date.now();
const ARRANQUE_GRACIA_MS = process.env.ARRANQUE_GRACIA_MS !== undefined
  ? Number(process.env.ARRANQUE_GRACIA_MS) : 5 * 60_000;

// Las vueltas que ya estaban guardadas cuando el recorrido pasó a colgar de
// una variante se midieron con ESE trazado: es el mismo, solo que ahora tiene
// un nombre. Se las ata a él, porque si no el objetivo automático de cada
// ruta arrancaría de cero el día del deploy tirando historial verdadero.
//
// Solo las de rutas que TENÍAN recorrido: las de una ruta sin trazado se
// midieron con la estimación del cliente y no son de ninguna variante.
if (variantesMigradas.size) {
  const marcar = db.prepare('UPDATE laps SET variantId = ? WHERE routeId = ? AND variantId IS NULL');
  let n = 0;
  db.transaction(() => {
    for (const [routeId, variantId] of variantesMigradas) n += marcar.run(variantId, routeId).changes;
  })();
  if (n) console.log(`${n} vuelta(s) atadas al recorrido con el que se midieron`);
  variantesMigradas = new Map();
}

// Todo lo que lee vueltas filtra u ordena por finishedAt: la pestaña del
// panel, los informes, el promedio del objetivo automático y la poda. Sin
// índice, cada carga de la pestaña recorría la tabla entera — a base de
// régimen (120 días de 2000 unidades) son 142 ms midiendo, y esos 142 ms
// bloquean el MISMO hilo que atiende los POST /gps de toda la flota
// (`COSTOS.md` §3). Con el índice: 33 ms. Cuesta unos MB de disco.
db.exec('CREATE INDEX IF NOT EXISTS idx_laps_cierre ON laps (finishedAt)');

// Y los dos que le faltaban al ACUMULADO POR UNIDAD (`/admin/metrics`), que
// es la otra lectura pesada del panel y la que no estaba medida.
//
// A diferencia de la pestaña de vueltas, esa consulta NO tiene corte por
// fecha —el acumulado es de todo lo retenido— así que agrupa las vueltas de
// la empresa entera, y adentro lleva una subconsulta correlacionada (la
// última vuelta de cada unidad) que sin índice recorre la tabla una vez POR
// UNIDAD. Medido con la base de régimen de 2000 unidades y 120 días
// (1,92 M de vueltas, `COSTOS.md` §3):
//
//   sin estos índices ........ 10 368 ms
//   + laps(unitId,parcial,id) .... 303 ms   ← mata la subconsulta correlacionada
//   + laps(routeId,parcial) ....... 88 ms   ← acota el grupo a la empresa
//
// Son 118 veces, y no es un lujo de pantalla: SQLite es sincrónico y comparte
// hilo con los POST /gps de toda la flota. Diez segundos de agrupamiento son
// diez segundos en los que 2000 combis no reportan posición — un despachador
// abriendo una pestaña congelaba el mapa de todos. Cuestan ~64 MB de base.
//
// El de unidad se puede crear acá; el de ruta NO, porque `laps.routeId` es una
// columna de migración que se agrega más abajo — va pegado a ella.
db.exec('CREATE INDEX IF NOT EXISTS idx_laps_unidad ON laps (unitId, parcial, id)');

// ─── MEDIAS VUELTAS ──────────────────────────────────────────
// "Vuelta" quiere decir dos cosas distintas en este sistema y conviene tener
// las dos escritas, porque la palabra sola no alcanza:
//
//   - el TRAMO `vuelta` es la mitad geométrica del circuito, la que se opone
//     a la `ida` (`route_points.leg`);
//   - una VUELTA de `laps` es el circuito ENTERO: salir y volver, que es lo
//     que la cooperativa llama una vuelta.
//
// De ahí salía un agujero: el chofer que hace la ida y se va —termina el
// turno, se le rompe algo, lo mandan a otro lado— no completa el circuito,
// así que no cerraba ninguna fila en `laps`. En vivo Despacho lo veía (la
// unidad dice IDA o VUELTA), pero al día siguiente esa media rutina no
// existía en ningún lado: ni en el informe, ni en el perfil del chofer, ni
// en el cuadro del gerente. Quedaban sus HORAS y ningún dato que dijera qué
// hizo con ellas.
//
// Ahora cada tramo terminado se guarda por su cuenta. Una vuelta entera son
// dos filas acá (una ida y una vuelta) más una en `laps`: no se reemplazan,
// cuentan cosas distintas. En una ruta cargada SOLO con ida el circuito es
// ese tramo y las dos tablas dan el mismo número, que es lo correcto — ahí
// una ida sí es una vuelta.
//
// La tabla se crea acá, pegada a `laps`, porque la poda del histórico corre
// al arrancar y las poda a las dos. La lógica que la llena vive más abajo,
// junto a la de vueltas (`trackTramo`).
db.exec(`
  CREATE TABLE IF NOT EXISTS legs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unitId TEXT NOT NULL,       -- el VEHÍCULO, mismo criterio que laps
    routeId TEXT NOT NULL,
    variantId INTEGER,          -- con qué trazado se lo midió
    leg TEXT NOT NULL,          -- 'ida' | 'vuelta'
    startedAt INTEGER NOT NULL,
    finishedAt INTEGER NOT NULL,
    durationSec INTEGER NOT NULL,
    parcial INTEGER NOT NULL DEFAULT 0   -- se enganchó con el tramo empezado
  )
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_legs_cierre ON legs (finishedAt)');
db.exec('CREATE INDEX IF NOT EXISTS idx_legs_unidad ON legs (unitId, finishedAt)');
// Por ruta, para el acumulado por unidad del panel — misma consulta sin corte
// por fecha que la de vueltas, y misma razón. Medido a 2000 unidades y 120
// días (3,84 M de tramos): 1125 ms sin él, 205 ms con él. Cuesta ~53 MB.
// Con `finishedAt` segunda y `parcial` de cola, por lo mismo que en `laps`:
// el cuadro del gerente y el CSV de tramos filtran por ruta y por rango a la
// vez, y el CSV no filtra por `parcial`. Ver el comentario largo allá.
db.exec('CREATE INDEX IF NOT EXISTS idx_legs_ruta ON legs (routeId, finishedAt, parcial)');

// Cuánto historial se guarda, y por qué se mide en DÍAS y no en filas.
//
// Antes el tope era global y fijo: las últimas 2000 vueltas, borradas en cada
// cierre de vuelta. Con seis combis eso son meses de historial y funcionaba.
// Con 2000 unidades son **tres horas**: cada una cierra unas ocho vueltas por
// turno, o sea unas 16 000 por día, así que el informe de la semana pasada
// saldría vacío y el objetivo automático se quedaría sin promedio del que
// salir. Un tope en filas significa cosas distintas según el tamaño de la
// cooperativa, que es justo lo que un tope no debería hacer.
//
// En días significa lo mismo siempre. 120 cubre con margen los 90 que es el
// rango máximo que acepta un informe, y a 16 000 vueltas por día son ~2
// millones de filas de unos 100 bytes: unos 200 MB, que SQLite mueve sin
// despeinarse (`ESCALABILIDAD.md`). El techo de filas queda como cinturón por
// si alguna vez el reloj o la carga se van a un lugar raro — nunca como el
// límite que manda todos los días.
const LAPS_DIAS = Number(process.env.LAPS_DIAS || 120);
const LAPS_MAX_FILAS = Number(process.env.LAPS_MAX_FILAS || 3_000_000);
const DESVIOS_DIAS = Number(process.env.DESVIOS_DIAS || LAPS_DIAS);

// Los TURNOS eran la única tabla de historial sin poda, y por eso crecían
// para siempre: todo lo demás tiene retención —vueltas y tramos 120 días,
// desvíos 120, chat 30, SOS 365, auditoría 90/365/730 según la clase— y ésta se
// escapó. Apareció midiendo la escala (`herramientas/escala.js`): a 2000
// unidades son ~320 000 filas a los 120 días y siguen sumando.
//
// No dolía en la pantalla —la lectura filtra por fecha y sale en 20 ms— y
// justamente por eso podía crecer años sin que nadie lo notara, hasta que
// molestara en el disco de un volumen pago.
//
// Se guardan MÁS días que las vueltas, y a propósito: las horas de una
// persona son lo que se liquida, y un reclamo por una liquidación llega
// mucho después que una discusión sobre una vuelta. Un año cubre el ciclo
// entero sin volver a pensarlo.
const TURNOS_DIAS = Number(process.env.TURNOS_DIAS || 365);

// Podar es barato pero no gratis (recorre por fecha), y no hay ningún apuro:
// una fila de hace 120 días y 3 horas no molesta a nadie. Va cada 6 horas, y
// una vez al arrancar para que un servidor que estuvo apagado se ponga al día.
function podarHistorico() {
  const corte = Date.now() - LAPS_DIAS * 86400_000;
  const viejas = db.prepare('DELETE FROM laps WHERE finishedAt < ?').run(corte).changes;
  // EL TECHO SE CORTA POR RANGO, y esto no es un detalle de estilo.
  //
  // Escrito como `id NOT IN (SELECT id … LIMIT @tope)` —que es como estaba— la
  // base arma el conjunto de los @tope ids más nuevos y compara CADA fila
  // contra él. Recorre la tabla entera aunque no haya nada que borrar, que es
  // el caso normal: el techo es un cinturón, casi siempre no aprieta. Medido
  // con `herramientas/arranque.js` sobre 5000 unidades, esas dos consultas
  // eran el 99 % del arranque —5,4 s por vuelta para borrar CERO filas— y ése
  // es tiempo con el sistema caído después de cada despliegue.
  //
  // Como `id` es INTEGER PRIMARY KEY AUTOINCREMENT, "las N más nuevas" es lo
  // mismo que "los N ids más altos": se busca el corte con un salto por el
  // índice y se borra de ahí para abajo por rango. Mismas filas exactas —lo
  // fija `pruebas/poda.js` comparando las dos formas—, 25× más rápido cuando
  // no hay nada que borrar y 1,4× cuando sí.
  //
  // Si la tabla tiene menos de @tope filas, el OFFSET se pasa del final y
  // devuelve NULL; `id <= NULL` es NULL y no borra nada, que es justo lo que
  // corresponde.
  const sobrantes = db.prepare(
    'DELETE FROM laps WHERE id <= (SELECT id FROM laps ORDER BY id DESC LIMIT 1 OFFSET ?)').run(LAPS_MAX_FILAS).changes;
  // Los tramos se podan con la misma vara que las vueltas: son el mismo dato
  // partido al medio, y que uno sobreviviera al otro daría informes donde las
  // medias vueltas no suman las vueltas.
  //
  // Incluido el TECHO DE FILAS, que es el que faltaba: es el cinturón por si
  // el reloj o la carga se van a un lugar raro, y sin él `legs` era la única
  // tabla del sistema sin tope duro — justo la que crece MÁS RÁPIDO, porque
  // un circuito deja dos filas acá y una en `laps`. Por eso el tope es el
  // doble: si fuera el mismo, el cinturón de `legs` se ajustaría antes que el
  // de `laps` y los informes empezarían a decir que las medias vueltas no
  // suman las vueltas, que es la contradicción que este bloque evita.
  const tramosViejos = db.prepare('DELETE FROM legs WHERE finishedAt < ?').run(corte).changes;
  const tramosDeMas = db.prepare(
    'DELETE FROM legs WHERE id <= (SELECT id FROM legs ORDER BY id DESC LIMIT 1 OFFSET ?)')
    .run(LAPS_MAX_FILAS * 2).changes;
  const desviosViejos = db.prepare(
    'DELETE FROM deviations WHERE startedAt < ?').run(Date.now() - DESVIOS_DIAS * 86400_000).changes;
  // Las paradas, con el mismo plazo que los desvíos: son la misma clase de
  // dato (episodios de la calle) y se leen con la misma pregunta.
  const paradasViejas = db.prepare(
    'DELETE FROM paradas WHERE startedAt < ?').run(Date.now() - DESVIOS_DIAS * 86400_000).changes;
  // Señal y presencia: misma retención que los desvíos
  const corteSenal = Date.now() - DESVIOS_DIAS * 86400_000;
  db.prepare('DELETE FROM ritmo WHERE semana < ?').run(corteSenal);
  caja.podar(DESVIOS_DIAS);
  const senalVieja = db.prepare('DELETE FROM huecos WHERE startedAt < ?').run(corteSenal).changes
    + db.prepare('DELETE FROM presencia_log WHERE cuando < ?').run(corteSenal).changes
    + db.prepare('DELETE FROM anomalias WHERE cuando < ?').run(corteSenal).changes;
  // La vara vieja se poda con las VUELTAS y no con la señal: existe para
  // poder decir contra qué se juzgó cada vuelta, así que tiene que
  // sobrevivir tanto como ellas. Se deja siempre la última de cada ruta —la
  // vigente puede ser de hace meses en una ruta tranquila— porque borrarla
  // dejaría sin respuesta a toda vuelta anterior a la siguiente.
  db.prepare(`DELETE FROM objetivo_log WHERE cuando < ? AND id NOT IN
                (SELECT MAX(id) FROM objetivo_log GROUP BY routeId)`).run(corte);
  if (senalVieja) console.log(`Historial podado: ${senalVieja} fila(s) de señal y presencia`);
  // Los turnos, con su propio plazo (más largo: se liquidan horas con ellos).
  // Sólo los CERRADOS: un turno abierto es alguien que está arriba de la
  // combi ahora mismo, y borrarlo le partiría las horas del día en curso.
  const turnosViejos = db.prepare(
    'DELETE FROM shifts WHERE endedAt IS NOT NULL AND startedAt < ?')
    .run(Date.now() - TURNOS_DIAS * 86400_000).changes;
  // Y sus correcciones, con el mismo plazo
  db.prepare('DELETE FROM correcciones_turno WHERE despuesInicio < ? AND (antesInicio IS NULL OR antesInicio < ?)')
    .run(Date.now() - TURNOS_DIAS * 86400_000, Date.now() - TURNOS_DIAS * 86400_000);
  const chat = pruneChatStmt.run({ corte: Date.now() - CHAT_DIAS * 86400_000 }).changes;
  pruneEvidenciaStmt.run({ corte: Date.now() - SOS_DIAS * 86400_000 });
  const mediaVieja = pruneMediaViejaStmt.run({ corte: Date.now() - MEDIA_DIAS * 86400_000 }).changes;
  if (mediaVieja) console.log(`Historial podado: ${mediaVieja} foto(s) o nota(s) de voz de más de ${MEDIA_DIAS} días soltaron su contenido`);
  const sos = pruneSosStmt.run({ corte: Date.now() - SOS_DIAS * 86400_000 }).changes;
  // La auditoría, cada clase con su plazo (PENDIENTES 0.9)
  let auditViejo = 0;
  for (const [clase, { dias }] of Object.entries(AUDIT_CLASES))
    auditViejo += auditPlazoStmt.run({ clase, corte: Date.now() - dias * 86400_000 }).changes;
  if (auditViejo) console.log(`Historial podado: ${auditViejo} movimiento(s) de auditoría pasados de su plazo`);
  const mensajesDeMas = pruneRowsStmt.run({ tope: MENSAJES_MAX_FILAS }).changes;
  if (viejas || sobrantes || tramosViejos || tramosDeMas || desviosViejos || paradasViejas || turnosViejos || chat || sos || mensajesDeMas) {
    console.log(`Historial podado: ${viejas + sobrantes} vuelta(s), ${tramosViejos + tramosDeMas} tramo(s), ` +
      `${desviosViejos} desvío(s), ${paradasViejas} parada(s), ${turnosViejos} turno(s), ${chat + mensajesDeMas} mensaje(s), ${sos} SOS` +
      (sobrantes ? ` — ${sobrantes} vuelta(s) por el techo de ${LAPS_MAX_FILAS} filas` : '') +
      (tramosDeMas ? ` — ${tramosDeMas} tramo(s) por el techo de ${LAPS_MAX_FILAS * 2} filas` : ''));
  }
}

podarHistorico();
setInterval(podarHistorico, 6 * 3600_000).unref();

// ¿El objetivo de brecha se calcula solo? Apagado por defecto: una ruta
// recién cargada no tiene historial y el número manual es el que vale.
addColumnIfMissing('routes', 'autoTarget', 'INTEGER NOT NULL DEFAULT 0');

addColumnIfMissing('laps', 'routeId', 'TEXT');
if (db.prepare('SELECT COUNT(*) AS c FROM laps WHERE routeId IS NULL').get().c > 0) {
  db.prepare('UPDATE laps SET routeId = ? WHERE routeId IS NULL').run(DEFAULT_ROUTE);
}
// Acá y no arriba con los demás índices de `laps`: la columna que indexa es
// de migración y hasta esta línea no existe. Acota el acumulado por unidad a
// las rutas de la empresa — el último tramo de los 10 368 ms a 88 (ver el
// bloque de índices más arriba).
//
// Lleva además `finishedAt` porque las OTRAS lecturas pesadas —el cuadro del
// gerente y los CSV— filtran por ruta Y por rango de fechas, y con las tres
// columnas juntas el motor resuelve las dos cosas de un saque en vez de traer
// el rango de TODAS las cooperativas y descartar el 98 % (ver `COSTOS.md` §3).
//
// EL ORDEN DE LAS DOS ÚLTIMAS IMPORTA, y de qué manera. Con
// `(routeId, parcial, finishedAt)` la fecha queda tercera, así que una
// consulta que NO filtra por `parcial` —los CSV los listan todos, marcados—
// no puede acotar por rango y termina barriendo la ruta entera. Medido a 2000
// unidades: el CSV de vueltas tardaba 484 ms y el de tramos 838. Con la fecha
// segunda, 15 ms y 32 ms — y el cuadro del gerente, que sí filtra por
// `parcial`, además mejora (67 → 38 ms) porque el filtro sale del índice sin
// tocar la tabla.
db.exec('CREATE INDEX IF NOT EXISTS idx_laps_ruta ON laps (routeId, finishedAt, parcial)');
// Los turnos ABIERTOS, que son pocos (uno por persona arriba) en una tabla
// que guarda un año: el barrido de los mudos corre cada 10 s y recorría la
// tabla entera —47 ms con 2000 unidades, un congelamiento periódico que
// crecía con los meses—. Con el índice parcial, microsegundos (28/10).
db.exec('CREATE INDEX IF NOT EXISTS idx_shifts_abiertos ON shifts (lastSeenAt) WHERE endedAt IS NULL');

// ─── PRESENCIA ───────────────────────────────────────────────
// El chofer DECLARA su estado desde la app — salir a ruta, ausente (comer,
// un repuesto), fuera (terminó) — pero declarar no basta: entrar a la
// cadena de brechas y a la medición de vueltas exige CONFIRMACIÓN física,
// el GPS parado sobre el trazado. El caso que esto evita es real: Ignacio
// marca "en ruta" a las 5:30 desde su casa, y sin la confirmación su señal
// le movería las brechas a todos los que pasan cerca.
//
// Sin declaración (clientes viejos, la flota fantasma vieja, las suites) la
// unidad se comporta como siempre: en cadena desde la primera posición.
//
// vehicleId → { estado: 'ruta'|'ausente', enRuta: bool (confirmada) }
// Vive aparte de `units` a propósito: el olvido a los 3 min borra la unidad
// del mapa, pero la palabra del chofer sigue valiendo cuando reaparece.
const presencias = new Map();

// Cuándo declaró «fuera» cada unidad por última vez. Un `POST /gps` que
// venía en vuelo con `presencia: 'ruta'` puede llegar DESPUÉS del «fuera»:
// sin esto, volvía a poner en el mapa a una combi que acababa de irse, hasta
// el olvido. Se compara contra la hora de las posiciones, no la de llegada
// (REVISION-2026-09-08.md, A5).
const salidas = new Map();   // vehicleId → hora del último «fuera»

// Por qué puerta entró la última posición de cada combi: 'ws' o 'http'.
//
// Existe para poder DECIR una cosa que si no es indistinguible de una falla:
// el mismo chofer con la web abierta (que manda por WebSocket, sellado con
// la hora del servidor) y la app en el teléfono (que manda por HTTP, con la
// hora del aparato) reporta la misma combi por dos canales con dos relojes.
// Si el reloj del teléfono atrasa aunque sea unos segundos, TODO lo que
// manda cae en `p.cuando <= conocidaHasta` y vuelve como «ya vista»: 200 con
// `aceptadas: 0`, para siempre, sin que nada explique por qué (revisión del
// 10/9, C20). No se cambia quién gana —la posición más nueva es la más
// nueva— pero se dice qué está pasando, que es lo que faltaba.
const canalDe = new Map();   // vehicleId → { canal, cuando }

function fijarPresencia(vehicleId, routeId, estado) {
  if (estado === 'fuera') {
    salidas.set(vehicleId, Date.now());
    const u = units.get(vehicleId);
    // Queda en el registro de presencia, una vez: un «fuera» repetido de
    // alguien que ya no está no es un cambio.
    if (presencias.has(vehicleId) || u) {
      registrarPresencia(vehicleId, (u && u.routeId) || routeId, u && u.companyId, 'fuera', u);
    }
    cerrarHueco(vehicleId, 'fuera');
    ausenteEnMarcha.delete(vehicleId);
    farsa.olvidar(vehicleId);
    duenoDe.delete(vehicleId);
    // Se va del mapa EN EL ACTO, no a los 3 minutos del olvido: lo pidió él.
    presencias.delete(vehicleId);
    lapState.delete(vehicleId);
    // El tramo, en cambio, NO se descarta sin mirarlo: si venía de terminar
    // la ida y se va, esa media vuelta es trabajo hecho y es justo lo que
    // antes se perdía. `olvidarTramo` la guarda si estaba completa.
    //
    // Se cierra con la hora de la ÚLTIMA POSICIÓN y no con la de ahora, igual
    // que hace el barrido: entre estacionar y acordarse de tocar SALIR DE RUTA
    // pueden pasar veinte minutos, y cargárselos al tramo lo alarga por tiempo
    // en que la combi estuvo detenida — un número que después promedia en
    // `idaDurProm`, en el perfil del chofer y en el informe.
    olvidarTramo(vehicleId, (u && u.timestamp) || Date.now());
    // Terminó el turno estando fuera del trazado: el episodio se cierra acá.
    // Dejarlo abierto lo haría durar hasta que alguien lo mire.
    olvidarDesvio(vehicleId, 'corte', (u && u.timestamp) || Date.now());
    olvidarParada(vehicleId, 'corte', (u && u.timestamp) || Date.now());
    // El reloj NO se olvida acá. Es del teléfono, y el teléfono es el mismo
    // en el turno siguiente: el filtro de salidas del `POST /gps` descuenta
    // `reloj.sesgoDe()` de la hora del «fuera» justamente para no tirar las
    // primeras posiciones del turno siguiente de un aparato atrasado, y
    // olvidarlo acá lo volvía a 0 —con tres muestras y un minuto por
    // delante para volver a estimarlo—. Con N segundos de atraso, los
    // primeros N segundos del turno que empieza caían en `p.cuando <=
    // salioEn` y se descartaban junto con la presencia, con el servidor
    // contestando 200 (revisión del 10/9, C6). Se olvida en el olvido, que
    // es donde la unidad deja de existir.
    quitarUnidad(vehicleId);
    // El mismo aviso que manda el olvido: los mapas que borran por evento
    // no tienen por qué esperar al próximo estado completo.
    if (u) broadcastToRoute(u.routeId, { type: 'unit_left', unitId: vehicleId });
    scheduleStateBroadcast((u && u.routeId) || routeId);
    return;
  }
  const previa = presencias.get(vehicleId);
  if (previa && previa.estado === estado) return;
  const u = units.get(vehicleId);
  // Todo cambio de estado descarta la vuelta a medias y obliga a
  // RECONFIRMAR sobre el trazado: un almuerzo en el medio no es una vuelta,
  // y volver de ausente es volver a entrar a la ruta.
  //
  // Pero volver a entrar NO es meterse por el medio. El que estaba confirmado
  // y se fue a almorzar vuelve a pisar el trazado donde estacionó —a mitad de
  // ruta, casi siempre— y sin esta marca quedaba acusado de entrada tardía
  // cada mediodía. Se anota cuándo se lo perdió (la hora de su última
  // posición), igual que hace el olvido, y la confirmación lo trata como la
  // reanudación que es si vuelve dentro de `REANUDA_MS`. Si venía con una
  // marca de antes (ausente → yendo, por ejemplo), se conserva.
  const estabaEnRuta = previa ? previa.enRuta : !!(u && u.lat != null && u.enRuta !== false);
  const perdidaEn = estabaEnRuta ? ((u && u.timestamp) || Date.now()) : (previa && previa.perdidaEn) || null;
  // `tocadaEn` es sólo para la poda de abajo: sin una hora, este mapa no
  // tiene forma de saber qué entradas son de combis que ya no existen.
  presencias.set(vehicleId, { estado, enRuta: false, perdidaEn, tocadaEn: Date.now() });
  registrarPresencia(vehicleId, (u && u.routeId) || routeId, u && u.companyId, estado, u);
  if (estado !== 'ausente') ausenteEnMarcha.delete(vehicleId);
  lapState.delete(vehicleId);
  // Irse a almorzar después de la ida no borra la ida. Con la hora de la
  // última posición, por lo mismo que arriba: el almuerzo no es parte del
  // tramo aunque se declare a la media hora de haber estacionado.
  olvidarTramo(vehicleId, (u && u.timestamp) || Date.now());
  if (u) ponerUnidad(vehicleId, { ...u, presencia: estado, enRuta: false });
  scheduleStateBroadcast((u && u.routeId) || routeId);
}

const lapState = new Map();
// lapState = { vehicleId → { lapStart, speedSum, speedCount, samples,
//                          lastProgress, progresoInicial, brechaSum, brechaCount } }

// `cuando` es la hora en que se tomó la posición. Con el atraso de un túnel
// llegando de golpe, medir con la hora de llegada inflaría la vuelta por todo
// lo que duró el corte.
function trackLap(unitId, routeId, progress, speed, cuando = Date.now()) {
  let st = lapState.get(unitId);
  // La vuelta se mide contra UNA ruta. Si la unidad cambió de ruta a mitad de
  // camino, lo que venía midiéndose es de la anterior y no se puede cerrar
  // acá: `lapState` no llevaba `routeId` y no se limpiaba, así que la vuelta
  // medida sobre A se insertaba con `routeId` = B —con la variante, el
  // objetivo y el promedio de B— (revisión del 10/9, L16). Se descarta y se
  // empieza de nuevo: media vuelta repartida entre dos rutas no es una
  // vuelta de ninguna de las dos. Lo que SÍ se guarda es el tramo terminado,
  // que lo hace `trackTramo`.
  if (st && st.routeId !== routeId) {
    console.log(`Vuelta descartada: ${unitId} cambió de ruta (${st.routeId} → ${routeId}) a mitad de medición`);
    lapState.delete(unitId);
    st = null;
  }
  if (!st) {
    lapState.set(unitId, {
      routeId,
      lapStart: cuando, speedSum: 0, speedCount: 0, samples: 0, lastProgress: progress,
      // Por dónde arrancó esta medición. Es lo que después decide si la
      // vuelta que se cierre es entera o es el pedazo del que se metió.
      progresoInicial: progress,
      brechaSum: 0, brechaCount: 0,
    });
    return;
  }
  st.speedSum += speed;
  st.speedCount++;
  st.samples++;

  // Caída brusca del progreso habiendo llegado cerca del final, con un
  // mínimo de muestras: eso es una vuelta completa, no ruido de GPS.
  //
  // Con el recorrido cargado por tramos, el progreso recorre TODO el circuito
  // (ida + vuelta), así que una "vuelta" es lo que la cooperativa llama una
  // vuelta: salir y volver. Es también lo que corresponde para el objetivo
  // automático, porque la rueda que se reparte entre las combis es el
  // circuito entero.
  //
  // Y la caída se CONFIRMA, como el cambio de tramo (barrido del 22/9). Una
  // sola posición mala —un trazado que se cruza consigo mismo, una ida y
  // vuelta por la misma calle— proyecta el progreso hacia atrás, y sin esto
  // cerraba una vuelta un 15 % corta, arrancaba otra desde el medio y la
  // auditoría acusaba al chofer de haber entrado tarde. Se cierra con la
  // hora y el progreso de la PRIMERA posición que vio la caída.
  if (st.lastProgress - progress > 0.5 && st.lastProgress > 0.8 && st.samples >= 5) {
    if (!st.caidaSeguidas) {
      st.caidaSeguidas = 1; st.caidaDesde = cuando; st.caidaProgreso = progress;
    } else {
      st.caidaSeguidas++;
    }
    if (st.caidaSeguidas < VUELTA_MUESTRAS) return;   // lastProgress queda arriba
    const now = st.caidaDesde;
    const progresoNuevo = st.caidaProgreso;
    // ¿Avanzó de verdad, o es una combi quieta cuyo progreso rebota?
    const avanceMin = Math.max(VUELTA_AVANCE_PISO, VUELTA_AVANCE_MIN * (1 - st.progresoInicial));
    if ((st.avance || 0) < avanceMin) {
      console.log(`Vuelta descartada: ${unitId} no avanzó por el circuito ` +
        `(${Math.round((st.avance || 0) * 100)} %, hacían falta ${Math.round(avanceMin * 100)} %) — combi quieta o GPS rebotando`);
      lapState.set(unitId, {
        routeId, lapStart: now, speedSum: 0, speedCount: 0, samples: 0, lastProgress: progress,
        progresoInicial: Math.min(progresoNuevo, progress), brechaSum: 0, brechaCount: 0,
      });
      return;
    }
    const durationSec = Math.round((now - st.lapStart) / 1000);
    const avgSpeed = st.speedCount ? Math.round(st.speedSum / st.speedCount) : 0;
    // Con qué trazado se midió esta vuelta. La ruta sin geometría no tiene
    // variante que valga: el progreso vino estimado por el cliente.
    const geo = routeId ? geometriaDe(routeId) : null;
    // Brecha promedio de la vuelta. Queda NULL si no hubo con quién
    // compararse —una unidad sola en la ruta, o la que iba primera todo el
    // tiempo— y así no cuenta ni a favor ni en contra de nadie.
    const brechaProm = st.brechaCount ? Math.round(st.brechaSum / st.brechaCount) : null;
    // Contra qué vara se corrió esta vuelta. Se toma ACÁ, al cerrarla, porque
    // es el único momento en que existe: con objetivo automático el número
    // cambia con las unidades que hay en ruta, y dentro de un mes nadie puede
    // reconstruir cuántas había este martes a las 7. Sin ruta no hay objetivo
    // que valga —el progreso vino estimado por el cliente—, y queda NULL.
    const objetivoSec = objetivoSecEn(routeId, now);
    // ¿Es una vuelta o es el pedazo del que se metió a mitad de ruta? Se
    // decide por dónde EMPEZÓ a medirse, que es lo único que lo distingue:
    // el final es idéntico en los dos casos.
    const parcial = st.progresoInicial > VUELTA_DESDE_INICIO;
    db.prepare('INSERT INTO laps (unitId, routeId, variantId, startedAt, finishedAt, durationSec, avgSpeed, brechaProm, objetivoSec, parcial, progresoInicial) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(unitId, routeId || null, geo ? geo.variantId : null, st.lapStart, now, durationSec, avgSpeed,
           brechaProm, objetivoSec, parcial ? 1 : 0, st.progresoInicial);
    if (parcial) {
      // Se registra como aviso y no como una vuelta más: es el rastro de que
      // esta unidad entró a la ruta empezada, y es lo que después contesta
      // "¿cuántas veces esta semana?" sin que nadie lo haya estado mirando.
      console.log(`Vuelta PARCIAL: ${unitId} entró al ${Math.round(st.progresoInicial * 100)} % ` +
        `del circuito y cerró en ${Math.round(durationSec / 60)} min — no cuenta para los promedios`);
      audit('sistema', 'vuelta_parcial', unitId,
        `entró al ${Math.round(st.progresoInicial * 100)} % del circuito`, routeId);
    } else {
      console.log(`Vuelta completada: ${unitId} en ${Math.round(durationSec / 60)} min`);
      objetivoCache.delete(routeId);   // hay un dato nuevo: que se recalcule
      duracionCache.delete(routeId);
    }
    lapState.set(unitId, {
      routeId,
      lapStart: now, speedSum: 0, speedCount: 0, samples: 0, lastProgress: progress,
      // La que arranca ahora SÍ empieza donde termina la anterior: cruzó el
      // inicio del circuito recién, así que nace entera. Con el menor de los
      // dos: si la primera lectura de la caída fue una mala (0,30 en vez de
      // 0,01), la vuelta siguiente nacía «parcial» y la auditoría acusaba
      // una entrada al 30 % que no existió (repaso de la tanda 9).
      progresoInicial: Math.min(progresoNuevo, progress),
      brechaSum: 0, brechaCount: 0,
    });
    return;
  }
  // No se cumple: lo que parecía una caída era una lectura suelta.
  st.caidaSeguidas = 0;
  // Y un SALTO hacia adelante de más de medio circuito en una sola lectura
  // tampoco se cree de entrada. Con ida y vuelta por la misma calle, un
  // rebote del GPS invierte el rumbo, la proyección elige el otro tramo y el
  // progreso salta de 0,06 a 0,90: quedaba como «lo alto» y las dos lecturas
  // normales que seguían confirmaban la caída — una vuelta de 21 s guardada
  // como entera y la de verdad partida en dos (repaso de la tanda 9). Un
  // salto real (la combi que reaparece tras un corte de señal) se sostiene
  // y entra a la segunda lectura.
  if (progress - st.lastProgress > 0.5) {
    st.saltoSeguidas = (st.saltoSeguidas || 0) + 1;
    if (st.saltoSeguidas < VUELTA_MUESTRAS) return;
  }
  st.saltoSeguidas = 0;
  // Lo que AVANZÓ de verdad por el circuito: la suma neta de los pasos
  // chicos. Los saltos grandes (el rebote entre el principio de la ida y el
  // final de la vuelta en un terminal donde se tocan, un corte de señal) no
  // suman. Es lo que separa una vuelta de una combi estacionada.
  //
  // Un salto hacia ADELANTE sí suma si pasó más de un minuto entre las dos
  // lecturas: es la combi que reaparece tras un tramo sin posiciones (la web
  // con la pantalla apagada, una cola perdida), no un rebote del GPS, que
  // pasa entre lecturas seguidas.
  const paso = progress - st.lastProgress;
  const tras = typeof st.ultimaHora === 'number' ? cuando - st.ultimaHora : 0;
  if (Math.abs(paso) < VUELTA_PASO_MAX || (paso > 0 && tras > 60_000)) st.avance = (st.avance || 0) + paso;
  st.lastProgress = progress;
  st.ultimaHora = cuando;
}
// Una vuelta tiene que haber AVANZADO al menos el 40 % del circuito que le
// quedaba por recorrer (con un piso). La estacionada avanza casi cero. Estacionada en el terminal de una ruta
// de ida y vuelta por la misma calle, el ruido del GPS hacía saltar el
// progreso entre ~0 y ~1 y cada salto cerraba una «vuelta»: 7 a 9 en 20
// minutos, que además apretaban el objetivo automático de toda la ruta (de
// 30 a 13 min con 4 vueltas reales). Auditoría 11/11, medido.
const VUELTA_PASO_MAX = 0.35;
const VUELTA_AVANCE_MIN = 0.4;
const VUELTA_AVANCE_PISO = 0.2;
// Cuántas posiciones seguidas tiene que sostenerse la caída del progreso
// para cerrar la vuelta. Menos que el cambio de tramo (4): lo que se filtra
// es UNA lectura mala suelta, y dos ya la filtran sin demorar el cierre.
const VUELTA_MUESTRAS = 2;

// ─── MEDIAS VUELTAS: LOS TRAMOS ──────────────────────────────
// La tabla `legs` se crea más arriba, junto a `laps`: la poda del histórico
// corre al arrancar y necesita que exista. Acá vive la lógica.

// El cambio de tramo tiene que SOSTENERSE. Cuando la ida y la vuelta van por
// la misma calle, la proyección las desempata por el rumbo (ver
// `proyectarEnRuta`) y en una esquina puede dudar un par de posiciones. Sin
// esta confirmación, esas dudas se guardarían como medias vueltas.
const TRAMO_MUESTRAS = 4;
// Y hay que haber RECORRIDO el tramo para decir que se terminó: el que se
// mete a la ruta y a las tres cuadras la proyección lo pasa al otro tramo no
// hizo ninguna ida.
const TRAMO_COMPLETO = 0.8;
// Mismo criterio que la vuelta parcial, sobre el tramo en vez del circuito.
const TRAMO_DESDE_INICIO = 0.2;

// vehicleId → { routeId, leg, desde, progresoInicial, maxProgreso,
//               candidato, seguidas }
// El routeId va adentro del estado a propósito: el tramo también se cierra
// cuando la unidad se BAJA (declaró fuera, o dejó de reportar), y ahí la
// unidad ya no está en `units` para preguntarle en qué ruta andaba.
const tramoState = new Map();

const nuevoTramo = (routeId, leg, progresoTramo, cuando) => ({
  routeId, leg, desde: cuando, progresoInicial: progresoTramo,
  maxProgreso: progresoTramo, candidato: null, seguidas: 0,
});

function cerrarTramo(unitId, st, cuando) {
  // Solo se guarda lo que de verdad se recorrió. Un tramo que nunca llegó
  // cerca del final no es una media vuelta: es un pedazo, y un pedazo suelto
  // no le sirve a nadie para contar.
  if (st.maxProgreso < TRAMO_COMPLETO) return false;
  const geo = st.routeId ? geometriaDe(st.routeId) : null;
  const durationSec = Math.max(0, Math.round((cuando - st.desde) / 1000));
  const parcial = st.progresoInicial > TRAMO_DESDE_INICIO;
  db.prepare(`INSERT INTO legs (unitId, routeId, variantId, leg, startedAt, finishedAt, durationSec, parcial)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(unitId, st.routeId, geo ? geo.variantId : null, st.leg, st.desde, cuando, durationSec, parcial ? 1 : 0);
  console.log(`Tramo ${st.leg} completado: ${unitId} en ${Math.round(durationSec / 60)} min` +
    (parcial ? ' (parcial: se enganchó empezado)' : ''));
  return true;
}

// La unidad deja de ser medida: terminó el turno, se declaró ausente, dejó
// de reportar, o le cambiaron el trazado abajo. Si el tramo que venía
// haciendo YA ESTABA TERMINADO, se guarda — es exactamente el caso que este
// registro existe para no perder: el que hizo la ida y se fue. Si estaba a
// medias, se descarta como siempre.
function olvidarTramo(vehicleId, cuando = Date.now()) {
  const st = tramoState.get(vehicleId);
  if (st) cerrarTramo(vehicleId, st, cuando);
  tramoState.delete(vehicleId);
}

// `proy` es lo que devolvió proyectarEnRuta. Sin geometría cargada no hay
// tramos que contar y esto no hace nada: el progreso vino estimado por el
// cliente y no distingue ida de vuelta.
function trackTramo(unitId, routeId, proy, cuando = Date.now()) {
  if (!proy || !proy.tramo) return;
  let st = tramoState.get(unitId);
  if (!st || st.routeId !== routeId) {
    // Cambió de ruta. El tramo que venía haciendo es de la ruta ANTERIOR y
    // no se puede seguir midiendo acá — pero si ya estaba terminado, es
    // trabajo hecho y se guarda, igual que hace el olvido. Antes se
    // descartaba el estado sin mirarlo y una ida completa se perdía en
    // silencio (revisión del 10/9, L16).
    if (st) cerrarTramo(unitId, st, cuando);
    tramoState.set(unitId, nuevoTramo(routeId, proy.tramo, proy.progresoTramo, cuando));
    return;
  }

  if (proy.tramo === st.leg) {
    // Sigue en el mismo tramo: se cancela cualquier cambio a medio confirmar.
    st.candidato = null;
    st.seguidas = 0;
    // Vuelta del progreso DENTRO del mismo tramo: es una ruta cargada solo
    // con ida, donde el circuito es ese tramo y volver a empezarlo es haber
    // terminado uno. En una ruta con los dos tramos esto no pasa — ahí el
    // final de la ida es el principio de la vuelta y cambia el `leg`.
    //
    // Se confirma con las MISMAS muestras que el cambio de tramo, y por el
    // mismo motivo. Un trazado que se cruza consigo mismo (una ida que pasa
    // dos veces por la misma esquina, que en una ruta urbana es común)
    // proyecta un salto de progreso hacia atrás en una sola posición: sin
    // confirmar, esa única lectura mala parte una ida real en dos contadas.
    if (st.maxProgreso > TRAMO_COMPLETO && st.maxProgreso - proy.progresoTramo > 0.5) {
      if (!st.vueltaSeguidas) {
        st.vueltaSeguidas = 1;
        st.vueltaDesde = cuando;
        st.vueltaProgreso = proy.progresoTramo;
      } else {
        st.vueltaSeguidas++;
      }
      if (st.vueltaSeguidas < TRAMO_MUESTRAS) return;
      // Igual que en el cambio de tramo: el nuevo arranca en la PRIMERA
      // posición que lo vio, no en la que terminó de confirmarlo.
      cerrarTramo(unitId, st, st.vueltaDesde);
      tramoState.set(unitId, nuevoTramo(routeId, st.leg, st.vueltaProgreso, st.vueltaDesde));
      return;
    }
    // No se cumple la condición: lo que hubiera sido un salto se descarta.
    st.vueltaSeguidas = 0;
    st.maxProgreso = Math.max(st.maxProgreso, proy.progresoTramo);
    return;
  }

  // Cambió de tramo. Todavía no cuenta: hay que verlo sostenido. Se guarda
  // CUÁNDO y DÓNDE se lo vio por primera vez, que es el cambio real — las
  // muestras que vienen después son sólo la confirmación.
  if (st.candidato === proy.tramo) st.seguidas++;
  else {
    st.candidato = proy.tramo;
    st.seguidas = 1;
    st.cambioDesde = cuando;
    st.cambioProgreso = proy.progresoTramo;
  }
  if (st.seguidas < TRAMO_MUESTRAS) return;

  // El tramo nuevo arranca en la PRIMERA posición que lo vio, no en la de
  // ahora. Los dos datos importan y por el mismo motivo: con la hora de
  // ahora, el tramo anterior se alargaría por el tiempo que costó estar
  // seguros; con el progreso de ahora, el tramo nuevo nacería ya avanzado y
  // TODOS saldrían marcados como parciales — que es exactamente lo que
  // pasaba antes de esta línea.
  const desde = st.cambioDesde ?? cuando;
  const progreso = st.cambioProgreso ?? proy.progresoTramo;
  cerrarTramo(unitId, st, desde);
  tramoState.set(unitId, nuevoTramo(routeId, proy.tramo, progreso, desde));
}

// Intentos fallidos por unidad: 5 seguidos → bloqueo de 5 minutos
const loginAttempts = new Map();
// Los de «cambiar mi contraseña» (la actual mal): 5 en 15 min → 429
const intentosClavePropia = new Map();
setInterval(() => {
  const corte = Date.now() - 15 * 60_000;
  for (const [k, e] of intentosClavePropia) if (e.desde < corte) intentosClavePropia.delete(k);
}, 30 * 60_000).unref();
// Un hash cualquiera contra el que verificar cuando la cuenta no existe, para
// que las dos respuestas tarden lo mismo (ver el login).
const HASH_DE_RELLENO = hashPassword(require('crypto').randomBytes(16).toString('hex'));

// El bloqueo por cuenta no alcanza: alguien puede probar UNA contraseña
// contra muchas cuentas distintas y nunca dispararlo. Por eso se cuenta
// también por origen. Los dos viven en memoria y se limpian solos.
const intentosPorIp = new Map();
const IP_MAX_FALLOS = 30;        // en la ventana
const IP_VENTANA_MS = 600_000;   // 10 minutos
const IP_BLOQUEO_MS = 600_000;

// Cuántos proxies hay ADELANTE del servidor, y por qué es un número y no un
// booleano. En Railway hay exactamente uno: él agrega la IP real al final de
// `X-Forwarded-For`. Corriendo sin proxy hay que poner 0 — si no, la cabecera
// entera la escribe el cliente y volvemos al problema de abajo.
const PROXIES_CONFIABLES = Number(process.env.TRUST_PROXY ?? 1);

function origenDe(req) {
  // Railway y cualquier proxy ponen la IP real acá; el socket vería la del proxy
  const directa = req.socket?.remoteAddress || 'desconocido';
  if (PROXIES_CONFIABLES <= 0) return directa;
  // Se cuenta desde la DERECHA, y ahí está todo el asunto. `X-Forwarded-For`
  // es una lista que cada proxy va AGREGANDO al final: el último elemento lo
  // puso el proxy más cercano y es el único que nadie de afuera pudo elegir.
  // Todo lo que está a la izquierda lo mandó el cliente y puede ser cualquier
  // cosa — leer el PRIMER elemento, que es lo que se hacía, significaba usar
  // como identidad justamente el pedazo que el atacante escribe.
  //
  // Con eso, el bloqueo por origen no bloqueaba nada: una cabecera distinta
  // por pedido y cada intento estrenaba contador. Y ese bloqueo es el único
  // que ve el ataque que el bloqueo por cuenta no puede ver —una contraseña
  // probada contra las 2000 cuentas, cinco intentos en cada una—, además de
  // ser el único freno del login del panel del creador.
  const cadena = String(req.headers['x-forwarded-for'] || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  const i = cadena.length - PROXIES_CONFIABLES;
  return (i >= 0 && cadena[i]) ? cadena[i] : directa;
}

function ipBloqueada(ip) {
  const e = intentosPorIp.get(ip);
  return !!(e && e.until > Date.now());
}

function anotarFalloIp(ip) {
  const ahora = Date.now();
  const e = intentosPorIp.get(ip);
  if (!e || ahora - e.desde > IP_VENTANA_MS) {
    intentosPorIp.set(ip, { fallos: 1, desde: ahora, until: 0 });
    return;
  }
  e.fallos++;
  if (e.fallos >= IP_MAX_FALLOS) {
    e.until = ahora + IP_BLOQUEO_MS;
    console.warn(`Origen bloqueado por intentos fallidos: ${ip}`);
  }
}

// Limpieza cada media hora, para que el Map no crezca sin fin
setInterval(() => {
  const ahora = Date.now();
  for (const [ip, e] of intentosPorIp) {
    if (e.until < ahora && ahora - e.desde > IP_VENTANA_MS) intentosPorIp.delete(ip);
  }
}, 1_800_000);

// La respuesta de un login que falló, IGUAL para "no existe" y "clave mala":
// mismo código, mismo texto, mismo contador (S6). El contador le sirve al
// chofer honesto que se equivocó, y para el que prueba usuarios es ruido
// idéntico en los dos casos. `user` es null cuando la cuenta no existe.
//
// El contador de 5 es por CUENTA Y ORIGEN, no por cuenta sola: cinco POST con
// clave mala a la cuenta de Despacho la dejaban sin poder entrar desde
// ningún lado durante 5 minutos, renovable sin fin desde una sola IP — en
// medio de un incidente (auditoría 11/11, probado). Contra el ataque
// repartido entre muchas IP queda un tope por cuenta más alto (ver
// `CUENTA_MAX_FALLOS`).
const claveIntento = (unitId, ip) => `${unitId}|${ip}`;
const fallosPorCuenta = new Map();   // unitId → { n, desde, until }
const CUENTA_MAX_FALLOS = 60;        // de cualquier origen, en la ventana
const CUENTA_VENTANA_MS = 30 * 60_000;
const CUENTA_BLOQUEO_MS = 15 * 60_000;
function cuentaBloqueada(unitId) {
  const e = fallosPorCuenta.get(unitId);
  return !!(e && e.until > Date.now());
}
function anotarFalloCuenta(unitId) {
  const ahora = Date.now();
  const e = fallosPorCuenta.get(unitId);
  if (!e || ahora - e.desde > CUENTA_VENTANA_MS) { fallosPorCuenta.set(unitId, { n: 1, desde: ahora, until: 0 }); return; }
  if (++e.n >= CUENTA_MAX_FALLOS && !(e.until > ahora)) {
    e.until = ahora + CUENTA_BLOQUEO_MS;
    console.warn(`Cuenta bloqueada por intentos desde muchos orígenes: ${unitId}`);
  }
  if (fallosPorCuenta.size > 20_000) fallosPorCuenta.delete(fallosPorCuenta.keys().next().value);
}
function fallaLogin(res, unitId, user, ip = '') {
  anotarFalloCuenta(unitId);
  const clave = claveIntento(unitId, ip);
  const a = loginAttempts.get(clave);
  // Un bloqueo cumplido es borrón y cuenta nueva. El contador sólo volvía a
  // cero con un login bueno, así que después de un primer bloqueo cada typo
  // suelto —días después— volvía a bloquear la cuenta cinco minutos
  // («intento 6 de 5») (barrido del 22/9).
  const vencido = a && a.until && a.until <= Date.now();
  const count = (vencido ? 0 : (a?.count || 0)) + 1;
  // Techo de memoria: un atacante que prueba diez mil usuarios inexistentes
  // no puede hacer crecer el mapa sin fin. Al pasar el tope se saca el más
  // viejo (el Map conserva el orden de inserción).
  if (loginAttempts.size >= 20_000) {
    const primero = loginAttempts.keys().next().value;
    if (primero !== undefined) loginAttempts.delete(primero);
  }
  loginAttempts.set(clave, { count, until: count >= 5 ? Date.now() + 300_000 : 0 });
  if (count >= 5 && user) audit(unitId, 'login_bloqueado', null, '5 intentos fallidos', user.routeId);
  return res.status(401).json({ error: `Usuario o contraseña incorrectos · intento ${count} de 5` });
}

// Async por el scrypt (ver `verifyPasswordAsync`), con su red: Express 4 no
// atrapa la promesa.
app.post('/auth/login', (req, res) => {
  login(req, res).catch((e) => {
    console.error('Login: ' + (e && e.stack || e));
    salud.anotarFallaDeBase(e);
    if (!res.headersSent) res.status(500).json({ error: 'No se pudo iniciar sesión' });
  });
});
async function login(req, res) {
  const unitId = idLimpio(req.body?.user);
  const password = String(req.body?.password || '');
  if (!unitId || password.length < 4 || password.length > 64) {
    return res.status(400).json({ error: 'Completa usuario y contraseña (mínimo 4 caracteres)' });
  }

  const ip = origenDe(req);
  if (ipBloqueada(ip)) {
    return res.status(429).json({ error: 'Demasiados intentos desde este dispositivo. Espera 10 minutos.' });
  }

  const a = loginAttempts.get(claveIntento(unitId, ip));
  if (a && a.until > Date.now()) {
    return res.status(429).json({ error: 'Demasiados intentos. Espera 5 minutos.' });
  }
  if (cuentaBloqueada(unitId)) {
    return res.status(429).json({ error: 'Demasiados intentos contra esta cuenta. Espera 15 minutos.' });
  }

  let user = db.prepare('SELECT * FROM users WHERE unitId = ?').get(unitId);
  let created = false;
  if (!user) {
    // El alta de choferes es tarea de Despacho (panel → Unidades).
    // Solo se auto-registran: DESPACHO (bootstrap del sistema) y, para
    // demos sin administración, cualquier unidad si OPEN_REGISTRATION=1.
    //
    // Se lee la CONSTANTE y no la variable de entorno de nuevo: es la misma
    // que el arranque ya validó contra `MODO=demo`. Volver a leer
    // `process.env` acá dejaría dos fuentes para la misma decisión, y la de
    // acá se saltearía el control del arranque.
    const openReg = REGISTRO_ABIERTO;

    // EL BOOTSTRAP SOLO VALE EN UN SISTEMA QUE TODAVÍA NADIE ADMINISTRA.
    //
    // Sin esta condición, el bootstrap era una puerta abierta con nombre
    // conocido: bastaba con que NO existiera la fila `DESPACHO` para que el
    // primer POST anónimo del mundo —sin credencial ninguna— se creara la
    // cuenta con rol `dispatch` y `routeId` nulo (o sea SUPERVISOR, que ve
    // todas las rutas), con la contraseña que el atacante mandara.
    //
    // Y esa fila falta más seguido de lo que parece: `DISPATCH_PASSWORD` es
    // opcional, y una cooperativa dada de alta desde el panel del creador
    // recibe su supervisor con el nombre que le pusieron —nunca la palabra
    // literal `DESPACHO`—. Ahí quedaba un sistema entero, con sus 2000
    // choferes cargados, esperando a que alguien probara ese usuario.
    //
    // Bootstrap quiere decir "todavía no hay a quién pedirle el alta". Eso es
    // exactamente "no existe ninguna cuenta capaz de administrar": si ya hay
    // un despacho o una gerencia en cualquier empresa, el alta se le pide a
    // esa persona y esta puerta no tiene por qué existir.
    if (unitId === DISPATCH_ID && !openReg) {
      const administradores = db.prepare(
        "SELECT COUNT(*) AS c FROM users WHERE role IN ('dispatch', 'manager')").get().c;
      if (administradores > 0) {
        anotarFalloIp(ip);
        console.warn(`Intento de bootstrap de ${DISPATCH_ID} con ${administradores} cuenta(s) ` +
          'de administración ya existentes: rechazado');
        return fallaLogin(res, unitId, null, ip);
      }
      console.warn(`BOOTSTRAP: se creó ${DISPATCH_ID} desde un login porque no había ninguna ` +
        'cuenta de administración en el sistema. Pon DISPATCH_PASSWORD para que no dependa de esto.');
    }

    // El auto-registro de la demo tampoco da de alta los nombres de la
    // plataforma (CREADOR, SISTEMA): firmarían la auditoría como ella.
    if (openReg && idReservado(unitId)) {
      return res.status(400).json({ error: `${unitId} es un nombre reservado del sistema` });
    }
    if (unitId !== DISPATCH_ID && !openReg) {
      // Cuenta como fallo: si no, probar usuarios sale gratis y sirve para
      // averiguar cuáles existen. Y la RESPUESTA es idéntica a la de una
      // contraseña incorrecta: si el mensaje distinguiera "no existe" de
      // "clave mala", probar usuarios diría cuáles existen (S6).
      //
      // Y TARDA lo mismo: la cuenta que existe paga el scrypt y la que no,
      // no pagaba nada — unos 50 ms de diferencia que decían cuál existe
      // igual que un mensaje distinto (barrido del 22/9).
      await verifyPasswordAsync(password, HASH_DE_RELLENO);
      anotarFalloIp(ip);
      return fallaLogin(res, unitId, null, ip);
    }
    const role = unitId === DISPATCH_ID ? 'dispatch' : 'driver';
    const driverName = role === 'dispatch' ? 'Despacho' : unitId;
    // El DESPACHO de arranque queda como supervisor (routeId null): ve
    // todas las rutas. Una unidad auto-registrada va a la ruta inicial.
    const routeId = role === 'dispatch' ? null : DEFAULT_ROUTE;
    // Un alta de arranque entra a la empresa inicial: es la única que existe
    // cuando esto corre. Las demás empresas se dan de alta desde afuera.
    const companyId = empresaBase();
    db.prepare('INSERT INTO users (unitId, driverName, name, role, routeId, companyId, passHash, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(unitId, driverName, driverName, role, routeId, companyId, hashPassword(password), Date.now());
    user = { unitId, driverName, name: driverName, role, routeId, companyId };
    created = true;
    console.log(`${role === 'dispatch' ? 'Despacho' : 'Unidad'} registrado: ${unitId}`);
  } else if (!(await verifyPasswordAsync(password, user.passHash))) {
    anotarFalloIp(ip);
    return fallaLogin(res, unitId, user, ip);
  }

  // La empresa desactivada corta el acceso de toda su gente de una vez. Se
  // chequea DESPUÉS de la contraseña a propósito: si no, probar usuarios
  // contra una empresa suspendida diría cuáles existen.
  const empresaDeLaCuenta = companyOf(user.companyId);
  if (empresaDeLaCuenta && !empresaDeLaCuenta.activa) {
    audit(user.unitId, 'login_empresa_inactiva', null, empresaDeLaCuenta.companyId, user.routeId, user.companyId);
    return res.status(403).json({ error: 'El acceso de esta empresa está suspendido.' });
  }

  loginAttempts.delete(claveIntento(unitId, ip));
  const token = createSession(user.unitId);
  db.prepare('UPDATE users SET lastLogin = ? WHERE unitId = ?').run(Date.now(), user.unitId);
  anotarVersionDeApp(user, req);
  audit(user.unitId, 'login', null, created ? 'primer registro' : null, user.routeId);
  if (user.role === 'driver') {
    // Volver a entrar con usuario y clave es un acto explícito: el relevado
    // deja de serlo (opción B, 30/10). Y queda «en la puerta» hasta que salga
    // a ruta, para que Despacho vea al que se olvidó (opción A).
    borrarRelevado(user.unitId);
    anotarEnLaPuerta(user, user.vehicleId || user.unitId);
  }
  const ruta = user.routeId ? routeOf(user.routeId) : null;
  const empresa = companyOf(user.companyId);
  res.json({
    token, unitId: user.unitId,
    // Cómo mostrarlo en pantalla: el alias si lo tiene, el nombre si no
    driverName: displayName(user),
    name: user.name || user.driverName || user.unitId,
    alias: user.alias || null,
    role: user.role,
    vehicleId: user.vehicleId || null,
    routeId: user.routeId || null,
    routeName: ruta ? ruta.name : null,
    // La empresa dueña de la cuenta: es lo que se ve arriba de todo en el
    // panel y en la app. Sin esto el chofer de otra cooperativa abriría una
    // pantalla que dice COOP-R14.
    companyId: user.companyId || null,
    companyName: empresa ? empresa.name : null,
    // A dónde llamar si el SOS no sale por internet (PENDIENTES 0.5): queda
    // guardado con la sesión, que es lo que hay cuando no hay datos
    central: (empresa && empresa.telefonoCentral) || null,
    serenazgo: (empresa && empresa.telefonoSerenazgo) || null,
    supervisor: (user.role === 'dispatch' || user.role === 'manager') && !user.routeId,
    // La clave de las tiles del mapa. Vive en la variable de entorno
    // GEOAPIFY_API_KEY y llega a la app nativa por acá: la app no puede leer
    // /config.js (no es una página) y la clave no puede ir compilada en el
    // APK — rotarla obligaría a repartir una app nueva a toda la flota.
    tilesKey: TILES_KEY || null,
    // Y las zonas con mapa propio, por la misma razón: el WebView del mapa
    // decide con esto qué tiles pedir acá y cuáles al proveedor.
    tilesZonas: zonasDisponibles(),
    // Qué APK se reparte y cuál es el más viejo que sirve (P5): la app se
    // compara y avisa. Con las variables sin poner, todo null y no dice nada.
    app: loQueSeReparte(),
    created,
  });
}

// ─── POSICIONES POR HTTP ─────────────────────────────────────
// El camino que usa la app nativa con la pantalla apagada.
//
// Por qué existe: Android suspende el JavaScript cuando la app pasa a
// segundo plano, y con él se cae el WebSocket. El servicio de ubicación
// nativo sigue vivo —la notificación permanente sigue ahí— pero las
// posiciones no tienen por dónde salir. Se midió en un teléfono real: la
// unidad quedaba muda apenas se bloqueaba la pantalla.
//
// Un POST no necesita nada vivo del lado del cliente, así que la tarea de
// fondo puede mandar aunque la app esté dormida. Y como acepta VARIAS
// posiciones con su hora, sirve además para vaciar el atraso que se juntó en
// una zona sin datos — que era lo que `app/cola.js` no podía hacer.
const MAX_POSICIONES_POR_ENVIO = 200;
const ATRASO_MAXIMO_MS = 6 * 3600_000;   // 6 h: más viejo que eso no se mide

// El cupo del POST /gps, por persona. Por el socket el GPS tiene cupo (40
// por minuto, `CUPO.gps`) y por acá no tenía ninguno: un token de chofer
// hizo 337 pedidos en 6 s y le aceptaron 31.200 posiciones, con el hilo
// único ocupado ~30 ms por lote — todas las cooperativas frenadas por un
// solo teléfono (auditoría 11/11). Los topes son holgados para el uso real:
// la app manda un pedido por lectura (cada 3 s, 20 por minuto) y una zona
// muerta deja a lo sumo 150 en cola. Pasado el tope se contesta 429 y la
// app guarda el lote para el próximo intento.
// En la demo no hay cupo salvo que se lo pida: las pruebas mandan horas de
// recorrido en segundos, y es justo lo que el cupo frena.
const DEMO_SIN_CUPO = String(process.env.MODO || '').trim().toLowerCase() === 'demo';
const CUPO_GPS_HTTP = {
  pedidos: Number(process.env.CUPO_GPS_PEDIDOS || (DEMO_SIN_CUPO ? 1e9 : 60)),
  posiciones: Number(process.env.CUPO_GPS_POSICIONES || (DEMO_SIN_CUPO ? 1e9 : 1200)),
  ventanaMs: 60_000,
};
const cupoGpsHttp = new Map();   // unitId -> { desde, pedidos, posiciones }
function cupoGpsHttpExcedido(unitId, cuantas) {
  const ahora = Date.now();
  let c = cupoGpsHttp.get(unitId);
  if (!c || ahora - c.desde > CUPO_GPS_HTTP.ventanaMs) {
    c = { desde: ahora, pedidos: 0, posiciones: 0 };
    cupoGpsHttp.set(unitId, c);
  }
  if (c.pedidos + 1 > CUPO_GPS_HTTP.pedidos || c.posiciones + cuantas > CUPO_GPS_HTTP.posiciones) {
    return Math.max(1, Math.ceil((c.desde + CUPO_GPS_HTTP.ventanaMs - ahora) / 1000));
  }
  c.pedidos++; c.posiciones += cuantas;
  return 0;
}
// Se limpia con el resto de los mapas en memoria (no crece sin techo)
setInterval(() => {
  const corte = Date.now() - CUPO_GPS_HTTP.ventanaMs;
  for (const [k, c] of cupoGpsHttp) if (c.desde < corte) cupoGpsHttp.delete(k);
}, 5 * 60_000).unref();

// ─── LO QUE MANDA EL TELÉFONO NO ES UN DATO, ES UNA AFIRMACIÓN ───
//
// Estas tres funciones existen porque el POST validaba y el WebSocket no, y
// eran la misma información entrando por dos puertas. El atacante más
// probable de este sistema no es un desconocido: son los 2000 choferes, cada
// uno con una sesión legítima y un teléfono que controlan. Sacar el token del
// APK y hablarle al WebSocket a mano es media tarde de trabajo.
//
// Una coordenada de verdad. Además de finita tiene que estar en el planeta:
// un `"x"` como latitud llegaba hasta Leaflet en el panel, que tira
// `Invalid LatLng` adentro de un efecto de React y deja a TODOS los
// despachadores de esa ruta con la pantalla en blanco hasta que la unidad se
// olvide sola.
const coordenadaValida = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) &&
  lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

// El progreso que estima el cliente se usa TAL CUAL cuando la ruta todavía no
// tiene trazado cargado (un estado normal, no un error). Y el progreso ordena
// la cadena de brechas, así que un `routeProgress: 999` no le arruina los
// números al que lo manda: se los arruina AL DE ADELANTE, porque la brecha se
// acumula en la vuelta del de atrás. Uno miente y el perjudicado es otro.
const progresoValido = (p) => (Number.isFinite(p) && p >= 0 && p <= 1 ? p : 0);
// Los metros de error que declara el aparato (`accuracy`). null si no vino o
// no es un número: un APK viejo no lo manda, y sin dato no se juzga.
const precisionValida = (m) => (Number.isFinite(m) && m >= 0 && m < 100_000 ? Math.round(m) : null);

// La hora que declara el teléfono, acotada a la misma ventana que ya usan las
// posiciones. Se conserva la declarada —sirve para el atraso de una zona sin
// señal— pero no puede caer fuera de lo posible.
//
// Sin esto, un SOS con `timestamp: 1` sonaba en Despacho y quedaba guardado
// con fecha de 1970: no aparecía en el informe de emergencias (que filtra por
// rango), no aparecía en el conteo del gerente, y la poda de las 6 h lo
// borraba por viejo. La emergencia ocurría y no dejaba rastro. Con una fecha
// del futuro, el efecto espejo: la fila vive para siempre y no sale en ningún
// informe fechado.
function horaDeclarada(valor, ahora = Date.now()) {
  const t = Number(valor);
  if (!Number.isFinite(t)) return ahora;
  if (t > ahora + 120_000 || t < ahora - ATRASO_MAXIMO_MS) return ahora;
  return t;
}

// La presencia por HTTP: el mismo camino robusto que POST /gps, para que la
// app pueda declarar aunque el WebSocket esté caído. 'fuera' acá también:
// es el botón "salir de ruta" y tiene que funcionar hasta con mala señal.
app.post('/presencia', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const user = sessionUser(auth.startsWith('Bearer ') ? auth.slice(7) : null);
  if (!user) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  // SOLO el chofer, la misma regla que POST /gps: la presencia es DE LA
  // UNIDAD, y la unidad la lleva el que maneja. Si el cobrador pudiera
  // declarar, cerrar su app borraría del mapa una combi en plena vuelta.
  if (user.role !== 'driver') {
    return res.status(403).json({ error: 'La presencia la declara el chofer' });
  }
  const estado = ['ruta', 'ausente', 'fuera'].includes(req.body?.estado) ? req.body.estado : null;
  if (!estado) return res.status(400).json({ error: 'Estado inválido: ruta, ausente o fuera' });
  const vehicleId = user.vehicleId || user.unitId;
  const huella = huellaToken(auth.slice(7));
  const explicita = req.body?.motivo !== 'auto' && req.body?.redeclara !== true;
  // La misma cuenta, en ruta en OTRO aparato que se sigue oyendo (H15): la
  // re-declaración o la salida sola de éste no le saca la combi, y su
  // «fuera» no la saca del mapa —la sigue manejando el otro—. SALIR A RUTA
  // tocado acá sí: es pasar el mando a este teléfono.
  if (otroAparatoTieneElMando(vehicleId, user.unitId, huella) && (estado === 'fuera' || !explicita)) {
    return res.json({ ok: true, estado, ignorada: true, gpsRole: false, otroAparato: true, motivo: MOTIVO_OTRO_APARATO });
  }
  quitarDeLaPuerta(user.unitId);
  if (estado === 'fuera') borrarRelevado(user.unitId);
  // El relevado no recupera la combi re-declarando (ver `relevados`)
  if (estado !== 'fuera' && esRelevado(vehicleId, user.unitId)) {
    return res.json({ ok: true, estado, ignorada: true, gpsRole: false, relevado: true, motivo: MOTIVO_RELEVADO });
  }
  // La salida automática no releva (ver la presencia por WS)
  if (estado === 'ruta' && (req.body?.motivo === 'auto' || req.body?.redeclara === true) &&
      otroTieneElMando(vehicleId, user.unitId)) {
    return res.json({ ok: true, estado, ignorada: true, gpsRole: false, motivo: MOTIVO_OCUPADA(quienManeja(vehicleId)) });
  }
  // Declarar «ruta» es el acto explícito de empezar: el que lo hace toma el
  // mando del GPS de la combi (C2). «Fuera» lo suelta.
  // El relevado no declara por la combi: su «fuera» es el fin de SU turno,
  // y su «ausente» no le corresponde (ver `otroTieneElMando`).
  if (estado !== 'ruta' && otroTieneElMando(vehicleId, user.unitId)) {
    if (estado === 'fuera') cerrarTurno(user.unitId);
    return res.json({ ok: true, estado, ignorada: true, motivo: 'Otro chofer tiene la unidad' });
  }
  // Y con la combi, el turno (opción B, 30/10: ya no lo abre el `identify`)
  if (estado === 'ruta' || estado === 'ausente') {
    asumirMando(vehicleId, user.unitId, null, `declaró ${estado} por HTTP`,
      { routeId: user.routeId, driverName: displayName(user) });
    anotarAparatoDelMando(vehicleId, user.unitId, huella);
    if (estado === 'ruta' && req.body?.motivo === 'auto') anotarSalidaSola(user.unitId, vehicleId, user.routeId);
  }
  if (estado === 'fuera') { soltarMando(vehicleId, user.unitId); soltarAparatoDelMando(vehicleId, user.unitId); }
  fijarPresencia(vehicleId, rutaDeLaCombi(vehicleId, user.routeId), estado);
  // «Fuera» es el fin del turno del chofer, y por HTTP no hay socket que se
  // cierre para cerrarlo (REVISION-2026-09-10.md, L1).
  if (estado === 'fuera') cerrarTurno(user.unitId);
  res.json({ ok: true, estado });
});

// ─── ELEGIR LA COMBI EN LA PUERTA (habilitaciones, 30/10) ──────────────
// En la puerta y no en el login: el login se hace una vez (la sesión dura 30
// días) y la combi cambia cada día; antes de la clave no se le muestra la
// flota a nadie; y SALIR A RUTA ya es el acto que toma la combi (opción B):
// elegirla es parte de ese acto. Elegir NO toma nada: la combi elegida se
// toma al salir a ruta, y si otro la está manejando, eso es un relevo.

const USUARIO_COMPLETO = `SELECT unitId, role, name, alias, driverName, routeId, vehicleId, companyId, todaLaRuta
                          FROM users WHERE unitId = ?`;

// Lo que ve la persona de cada combi que puede elegir: si está libre o quién
// la maneja ahora (el mando vivo, por cualquier canal).
function estadoDeCombi(vehicleId, personId) {
  const dueno = duenoDe.get(vehicleId);
  if (!dueno || !mandoVivo(vehicleId)) return { estado: 'libre', quien: null, desde: null };
  if (dueno.personId === personId) return { estado: 'tuya', quien: null, desde: null };
  const otro = db.prepare('SELECT name, alias, driverName, unitId FROM users WHERE unitId = ?').get(dueno.personId);
  return { estado: 'ocupada', quien: displayName(otro || { unitId: dueno.personId }), desde: dueno.oidoEn };
}

// Pasar a una persona a otra combi: la de hoy cambia y la ruta va con la
// combi (como en el alta). Lo de la combi anterior se suelta: el turno
// abierto (el cobrador lo abre al conectarse), un mando muerto que hubiera
// quedado a su nombre, y el socket de GPS. Y los sockets abiertos de la
// persona pasan a mirar la ruta nueva con lo que les corresponde: el estado,
// el trazado, y el privado de la combi nueva.
// Quien llama ya verificó que puede (habilitada, y que no está en ruta).
function cambiarCombiDe(personId, vehicleId, actor) {
  const u = db.prepare(USUARIO_COMPLETO).get(personId);
  const veh = vehicleOf(vehicleId);
  if (!u || !veh) return null;
  const antes = u.vehicleId;
  if (antes === vehicleId) return u;
  const ruta = veh.routeId || u.routeId;
  db.prepare('UPDATE users SET vehicleId = ?, routeId = ? WHERE unitId = ?').run(vehicleId, ruta, personId);
  // No se inserta una habilitación: la de hoy cuenta sola (`combisHabilitadas`),
  // y elegirla como comodín no la vuelve de él para siempre —destildar
  // «cualquiera de su ruta» le dejaba las que ya había elegido—.
  cerrarTurno(personId);
  if (antes && duenoDe.get(antes)?.personId === personId) duenoDe.delete(antes);
  const e = enLaPuerta.get(personId);
  if (e) {
    avisarPuerta(e.routeId);
    e.vehicleId = vehicleId;
    e.routeId = rutaDeLaCombi(vehicleId, ruta);
    avisarPuerta(e.routeId);
  }
  const prof = profiles.get(personId);
  if (prof) { prof.vehicleId = vehicleId; prof.routeId = ruta; }
  for (const [ws, id] of clients) {
    if (id !== personId || ws.readyState !== 1) continue;
    if (antes && gpsOwner.get(antes) === ws) gpsOwner.delete(antes);
    watching.set(ws, ruta);
    try {
      ws.send(JSON.stringify({ type: 'combi', vehicleId, routeId: ruta, routeName: routeOf(ruta)?.name || ruta }));
      ws.send(JSON.stringify({ type: 'state', ...buildState(ruta) }));
      ws.send(JSON.stringify({ type: 'chat_history', routeId: ruta, items: recentHistory(ruta, vehicleId, personId) }));
      ws.send(mensajeGeometria(ruta));
    } catch {}
  }
  // El cobrador conectado sigue arriba, ahora de la otra: su turno, ahí
  if (u.role === 'collector' && conectadoAhora(personId)) abrirTurno(personId, vehicleId, ruta, 'collector');
  // El que se cambió solo no se nombra dos veces; si fue Despacho, a quién
  audit(actor || personId, 'cambio_combi', actor && actor !== personId ? personId : null,
    `${antes || '—'} → ${vehicleId}`, ruta);
  return { ...u, vehicleId, routeId: ruta };
}

// Si la persona está EN RUTA (tiene el mando vivo de su combi de hoy), no
// cambia de combi: primero sale de ruta. Cambiar a mitad de turno dejaría la
// combi de antes sin nadie y la vuelta en curso colgada.
function enRutaEn(u) {
  return !!u?.vehicleId && duenoDe.get(u.vehicleId)?.personId === u.unitId && mandoVivo(u.vehicleId);
}

app.get('/mis-combis', (req, res) => {
  const quien = sessionUser(tokenDe(req));
  if (!quien) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  const u = db.prepare(USUARIO_COMPLETO).get(quien.unitId);
  if (!u || (u.role !== 'driver' && u.role !== 'collector')) return res.status(403).json({ error: 'Sólo choferes y cobradores' });
  const combis = combisHabilitadas(u).map(v => ({
    vehicleId: v.vehicleId, label: v.label || null, routeId: v.routeId,
    routeName: routeOf(v.routeId)?.name || v.routeId,
    ...(u.role === 'driver' ? estadoDeCombi(v.vehicleId, u.unitId) : { estado: 'libre', quien: null, desde: null }),
  })).sort((a, b) => (a.vehicleId === u.vehicleId ? -1 : b.vehicleId === u.vehicleId ? 1 : a.vehicleId.localeCompare(b.vehicleId)));
  res.json({ actual: u.vehicleId, todaLaRuta: !!u.todaLaRuta, enRuta: enRutaEn(u), combis });
});

app.post('/combi', (req, res) => {
  const quien = sessionUser(tokenDe(req));
  if (!quien) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  const u = db.prepare(USUARIO_COMPLETO).get(quien.unitId);
  if (!u || (u.role !== 'driver' && u.role !== 'collector')) return res.status(403).json({ error: 'Sólo choferes y cobradores' });
  const vehicleId = idLimpio(req.body?.vehicleId);
  // Una que no tiene habilitada se contesta igual que una que no existe: la
  // puerta no es un buscador de la flota
  if (!vehicleId || !combisHabilitadas(u).some(v => v.vehicleId === vehicleId)) {
    return res.status(404).json({ error: 'No tienes esa combi habilitada. Pídeselo a Despacho.' });
  }
  if (vehicleId !== u.vehicleId && enRutaEn(u)) {
    return res.status(409).json({ error: `Estás en ruta en ${u.vehicleId}: toca SALIR DE RUTA antes de cambiar de combi.` });
  }
  const nuevo = cambiarCombiDe(u.unitId, vehicleId, u.unitId) || u;
  const ruta = routeOf(nuevo.routeId);
  res.json({ ok: true, vehicleId: nuevo.vehicleId, routeId: nuevo.routeId, routeName: ruta ? ruta.name : nuevo.routeId,
    label: vehicleOf(nuevo.vehicleId)?.label || null });
});

// El tráfico por HTTP: el mismo camino que la presencia, para que el botón
// funcione con mala señal y con el WebSocket caído.
app.post('/trafico', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const user = sessionUser(auth.startsWith('Bearer ') ? auth.slice(7) : null);
  if (!user) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  if (user.role !== 'driver') return res.status(403).json({ error: 'El tráfico lo avisa el chofer' });
  if (typeof req.body?.activo !== 'boolean') return res.status(400).json({ error: 'Falta activo: true o false' });
  const vehicleId = user.vehicleId || user.unitId;
  if (otroTieneElMando(vehicleId, user.unitId)) {
    return res.json({ ok: true, activo: req.body.activo, ignorada: true, motivo: 'Otro chofer tiene la unidad' });
  }
  fijarTrafico(vehicleId, rutaDeLaCombi(vehicleId, user.routeId), user.companyId || null, req.body.activo);
  res.json({ ok: true, activo: req.body.activo });
});

// Los episodios de parada de la cooperativa (o de la ruta del despachador
// atado a una), de los últimos N días. Es la materia prima del "dónde se
// traba esta ruta y a qué hora": hoy una lista; mañana, un mapa de calor.
// Los cortes de señal y las anomalías (TRUCOS-2026-09-10.md), de los
// últimos N días, como las paradas.
function diasPedidos(req) {
  const pedido = Number(req.query.dias);
  return Number.isFinite(pedido) && pedido > 0 ? Math.min(365, Math.max(1, Math.round(pedido))) : 7;
}

// Dónde empieza un período de N días. **Días de calendario, no rodantes**
// (revisión del 10/9, E14): `ahora - N × 86400000` arranca a la hora en que
// alguien abrió la pantalla, así que el primer día del período es un día
// PARTIDO —a las 15:00, «7 días» empieza el lunes a las 15:00— y la
// tendencia por día abre con una barra que vale nueve horas y se compara
// contra seis días enteros. Con esto, N días son los N últimos días del
// calendario contando hoy: el único parcial es hoy, que lo es porque todavía
// no terminó.
//
// La medianoche es la LOCAL del servidor, que es la misma que corta «hoy» y
// los días de `porDia`. Si el despliegue corre sin `TZ`, las tres se corren
// juntas —y el servidor lo avisa al arrancar—; lo que no puede pasar es que
// se corran distinto entre sí.
function inicioDeDia(ts = Date.now()) {
  const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime();
}
function desdeEnDias(dias, ahora = Date.now()) {
  // `setDate` con un número negativo retrocede de mes y de año solo; y al
  // hacerlo sobre una fecha ya puesta a medianoche, un cambio de horario de
  // verano en el medio no corre el corte.
  const d = new Date(inicioDeDia(ahora));
  d.setDate(d.getDate() - (Math.max(1, dias) - 1));
  return d.getTime();
}
app.get('/admin/huecos', requireDispatch, (req, res) => {
  const dias = diasPedidos(req);
  const huecos = db.prepare(`
    SELECT id, vehicleId, routeId, startedAt, endedAt, durationSec, latDesde, lngDesde, latHasta, lngHasta,
           progresoDesde, progresoHasta, metros, kmh, presencia, recuperadas, cierre, red, operador
    FROM huecos
    WHERE companyId = @empresa AND (@scope IS NULL OR routeId = @scope) AND startedAt >= @desde
    ORDER BY startedAt DESC LIMIT 500
  `).all({ empresa: req.empresa, scope: req.scope || null, desde: desdeEnDias(dias) });
  for (const h of huecos) h.operadorNombre = operadores.nombreDeOperador(h.operador);
  res.json({ dias, huecos });
});
app.get('/admin/anomalias', requireDispatch, (req, res) => {
  const dias = diasPedidos(req);
  const anomalias = db.prepare(`
    SELECT id, vehicleId, routeId, tipo, cuando, valor, detalle, lat, lng
    FROM anomalias
    WHERE companyId = @empresa AND (@scope IS NULL OR routeId = @scope) AND cuando >= @desde
    ORDER BY cuando DESC LIMIT 500
  `).all({ empresa: req.empresa, scope: req.scope || null, desde: desdeEnDias(dias) });
  res.json({ dias, anomalias });
});

// ─── EL RITMO DE LA RUTA (19/12) ─────────────────────────────
// Cuánto toma una vuelta según la hora a la que se sale, y en qué pedazos del
// recorrido se pierde el tiempo. De las últimas cuatro semanas, con el
// trazado que se está midiendo ahora. Lo que tiene menos de MIN_PASADAS no
// viaja: ni sirve como promedio, ni tiene por qué verse de quién fue.
const MIN_PASADAS = Number(process.env.RITMO_MIN_PASADAS || 5);
const RITMO_DIAS = 28;
const DOW_DE = { lab: '1,2,3,4,5', sab: '6', dom: '0' };
app.get('/admin/ritmo', requireDispatch, (req, res) => {
  const routeId = String(req.query.ruta || req.scope || '');
  if (!rutaDeEmpresa(routeId, req.empresa) || (req.scope && req.scope !== routeId)) {
    return res.status(404).json({ error: 'Esa ruta no existe' });
  }
  const dia = Object.hasOwn(DOW_DE, req.query.dia) ? String(req.query.dia) : 'lab';
  const geo = geometriaDe(routeId), desde = desdeEnDias(RITMO_DIAS);
  const porHora = new Map();
  for (const l of db.prepare(`
    SELECT CAST(strftime('%H', startedAt / 1000, 'unixepoch', 'localtime') AS INTEGER) hora, durationSec
    FROM laps WHERE routeId = @routeId AND finishedAt >= @desde AND parcial = 0
      AND ${geo ? 'variantId = @variante' : 'variantId IS NULL'}
      AND CAST(strftime('%w', startedAt / 1000, 'unixepoch', 'localtime') AS INTEGER) IN (${DOW_DE[dia]})
  `).all(geo ? { routeId, desde, variante: geo.variantId } : { routeId, desde })) {
    if (!porHora.has(l.hora)) porHora.set(l.hora, []);
    porHora.get(l.hora).push(l.durationSec);
  }
  // La mediana y no el promedio: una vuelta con la combi malograda una hora
  // no dice nada de cuánto toma la ruta a las 11
  const vueltas = [...porHora].map(([hora, ds]) => ({ hora, vueltas: ds.length, segundos: Math.round(mediana(ds)) }))
    .sort((a, b) => a.hora - b.hora);
  let tramos = [];
  if (geo) {
    const largoM = Math.round(geo.largoTotalM);
    tramos = db.prepare(`
      SELECT celda, hora, SUM(pasadas) pasadas, SUM(segundos) segundos, SUM(detenidas) detenidas, SUM(segDetenida) segDetenida
      FROM ritmo WHERE routeId = @routeId AND variantId = @variante AND largoM = @largoM AND dia = @dia AND semana >= @desde
      GROUP BY celda, hora HAVING SUM(pasadas) >= @min ORDER BY celda, hora
    `).all({ routeId, variante: geo.variantId, largoM, dia, desde: desde - 6 * 86400_000, min: MIN_PASADAS })
      .map(t => ({ celda: t.celda, hora: t.hora, pasadas: t.pasadas, segundos: Math.round(t.segundos / t.pasadas),
        detenidas: t.detenidas, segDetenida: t.detenidas ? Math.round(t.segDetenida / t.detenidas) : 0 }));
  }
  const lugares = {};
  for (const c of new Set(tramos.map(t => t.celda))) {
    const m = (c + 0.5) * CELDA_M;
    lugares[c] = { ...puntoEnMetros(geo, m), leg: m > geo.ida.largoM ? 'vuelta' : 'ida' };
  }
  res.json({ ruta: routeId, dia, dias: RITMO_DIAS, minPasadas: MIN_PASADAS, celdaM: CELDA_M,
    largoM: geo ? Math.round(geo.largoTotalM) : 0, idaM: geo ? Math.round(geo.ida.largoM) : 0, vueltas, tramos, lugares });
});

app.get('/admin/paradas', requireDispatch, (req, res) => {
  const pedido = Number(req.query.dias);
  const dias = Number.isFinite(pedido) && pedido > 0 ? Math.min(365, Math.max(1, Math.round(pedido))) : 7;
  const paradas = db.prepare(`
    SELECT id, vehicleId, routeId, startedAt, endedAt, durationSec, lat, lng, progreso, tramo, confirmado, medida, cierre
    FROM paradas
    WHERE companyId = @empresa AND (@scope IS NULL OR routeId = @scope) AND startedAt >= @desde
    ORDER BY startedAt DESC LIMIT 500
  `).all({ empresa: req.empresa, scope: req.scope || null, desde: desdeEnDias(dias) });
  res.json({ dias, paradas });
});

// ─── EL PERFIL DEL CONDUCTOR ─────────────────────────────────
// (PENDIENTES 3.5) La pantalla del chofer sobre SÍ MISMO: quién es, en qué
// anda, y cómo le fue — las horas y vueltas que hasta ahora solo veía el
// gerente. El borde es duro: lo SUYO y nada más. No hay parámetro de unidad
// ni de persona: todo sale de la sesión, así que no existe la pregunta "¿y
// si pide el de al lado?".
function usuarioPropio(req, res) {
  const auth = String(req.headers.authorization || '');
  const user = sessionUser(auth.startsWith('Bearer ') ? auth.slice(7) : null);
  if (!user) { res.status(401).json({ error: 'Sesión inválida o expirada' }); return null; }
  // Despacho y gerencia tienen sus paneles: este espejo es del que va en la
  // combi (el cobrador también — sus horas son suyas).
  if (user.role !== 'driver' && user.role !== 'collector') {
    res.status(403).json({ error: 'El perfil es del que va en la combi' });
    return null;
  }
  return user;
}

// Cuántos días mira el perfil: 7 por defecto (la semana) y hasta 31 (el mes,
// que es como se liquida). Sin ventana el chofer no podía cotejar su
// liquidación con la de Despacho (REVISION-2026-09-10.md, P7).
function diasDelPerfil(req) {
  const d = Number(req.query?.dias);
  return Number.isInteger(d) && d >= 1 && d <= 31 ? d : 7;
}

app.get('/perfil', (req, res) => {
  const user = usuarioPropio(req, res);
  if (!user) return;
  anotarVersionDeApp(user, req);
  const vehicleId = user.vehicleId || user.unitId;
  // La ruta del chofer, o NINGUNA. Con el `|| DEFAULT_ROUTE` de antes, un
  // usuario sin `routeId` veía el nombre de la ruta por defecto —que en un
  // servidor con varias cooperativas puede ser de OTRA empresa— como si
  // fuera la suya (revisión del 10/9, P8). Sin ruta, la pantalla dice que no
  // tiene: es la verdad, y es lo que hay que arreglar dándosela.
  const ruta = user.routeId ? routeOf(user.routeId) : null;
  const veh = vehicleOf(vehicleId);
  const ahora = Date.now();
  const dias = diasDelPerfil(req);
  // Días de calendario, la misma cuenta que el panel del gerente (E14): si
  // acá fueran rodantes, «Mi semana» y la liquidación de Despacho saldrían
  // distintas y nadie tendría cómo saber cuál está bien.
  const desde = desdeEnDias(dias, ahora);
  const hoy0 = new Date(); hoy0.setHours(0, 0, 0, 0);

  // Las vueltas son del VEHÍCULO (la vuelta es de la combi, la maneje
  // quien la maneje); las horas son de la PERSONA. Mismo criterio que el
  // panel del gerente — si acá dijera otra cosa, alguien tendría razón y
  // alguien no, y no habría forma de saber quién. Y aparte, con la misma
  // regla del gerente, las vueltas PROPIAS: las que se cerraron mientras
  // esta persona tenía el turno (`vueltasPropias`, más abajo).
  // Las parciales se cuentan APARTE y no entran en ningún promedio: son el
  // pedazo del que se metió a mitad de ruta, y sumarlas al conteo le regala
  // una vuelta que no hizo mientras le baja la duración promedio.
  const vueltas = db.prepare(`
    SELECT SUM(CASE WHEN parcial = 0 THEN 1 ELSE 0 END) n,
           SUM(CASE WHEN parcial = 0 AND finishedAt >= @hoy THEN 1 ELSE 0 END) hoy,
           SUM(CASE WHEN parcial = 1 THEN 1 ELSE 0 END) parciales,
           AVG(CASE WHEN parcial = 0 THEN durationSec END) durProm,
           AVG(CASE WHEN parcial = 0 THEN brechaProm END) brechaProm,
           SUM(CASE WHEN parcial = 0 AND brechaProm IS NOT NULL AND objetivoSec IS NOT NULL
                     AND ABS(brechaProm - objetivoSec) <= objetivoSec * @tol
               THEN 1 ELSE 0 END) enObjetivo,
           SUM(CASE WHEN parcial = 0 AND brechaProm IS NOT NULL AND objetivoSec IS NOT NULL
               THEN 1 ELSE 0 END) juzgables,
           MIN(CASE WHEN parcial = 0 THEN objetivoSec END) varaMin,
           MAX(CASE WHEN parcial = 0 THEN objetivoSec END) varaMax
    FROM laps WHERE unitId = @veh AND finishedAt >= @desde
  `).get({ veh: vehicleId, desde, hoy: hoy0.getTime(), tol: TOLERANCIA_CUMPLE });

  // Las medias vueltas. Es lo que contesta "hice la ida y me fui": trabajo
  // que existió, que hasta ahora no aparecía en ninguna pantalla, y que el
  // chofer tiene tanto derecho a ver como el gerente.
  const tramos = db.prepare(`
    SELECT leg,
           SUM(CASE WHEN parcial = 0 THEN 1 ELSE 0 END) n,
           SUM(CASE WHEN parcial = 0 AND finishedAt >= @hoy THEN 1 ELSE 0 END) hoy,
           AVG(CASE WHEN parcial = 0 THEN durationSec END) durProm
    FROM legs WHERE unitId = @veh AND finishedAt >= @desde
    GROUP BY leg
  `).all({ veh: vehicleId, desde, hoy: hoy0.getTime() });
  const tramoDe = (leg) => tramos.find(t => t.leg === leg) || {};

  const horasSec = (corte) => horasDe(user.unitId, corte, ahora);

  // Los turnos propios, uno por uno, recortados a la ventana: es con lo que
  // se coteja una liquidación. Antes el perfil sumaba segundos y no devolvía
  // ni un turno (REVISION-2026-09-10.md, P3).
  const turnosPropios = db.prepare(`
    SELECT id, personId, vehicleId, role, startedAt, endedAt, lastSeenAt FROM shifts s
    WHERE personId = @p AND ${TURNOS_EN_VENTANA}
    ORDER BY startedAt DESC LIMIT 100
  `).all({ p: user.unitId, desde, hasta: ahora });

  // Las vueltas PROPIAS, con la MISMA regla que el gerente (`porPersona`):
  // al chofer, las que se cerraron mientras tenía el turno de chofer en esa
  // combi —con dos turnos pisados gana el que empezó después—; al cobrador,
  // las de la combi mientras iba arriba. Se miran todas las combis en las
  // que tuvo turno en la ventana, no sólo la de hoy.
  const combis = Array.from(new Set([vehicleId, ...turnosPropios.map(t => t.vehicleId)]));
  const enCombis = `(${combis.map(() => '?').join(', ')})`;
  const turnosQueAtribuyen = user.role === 'driver'
    ? db.prepare(`
        SELECT id, personId, vehicleId, startedAt, endedAt, lastSeenAt FROM shifts s
        WHERE vehicleId IN ${enCombis} AND role = 'driver'
          AND s.startedAt <= ? AND (s.endedAt IS NULL OR s.endedAt >= ?)
      `).all(...combis, ahora, desde)
    : turnosPropios.filter(t => t.role === 'collector');
  const turnoDe = atribuidorDeVueltas(turnosQueAtribuyen);
  const enteras = db.prepare(`
    SELECT unitId, finishedAt FROM laps
    WHERE unitId IN ${enCombis} AND parcial = 0 AND finishedAt >= ?
  `).all(...combis, desde);
  const vueltasPorTurno = new Map();
  let vueltasPropias = 0;
  for (const l of enteras) {
    const t = turnoDe(l.unitId, l.finishedAt);
    if (!t || t.personId !== user.unitId) continue;
    vueltasPropias++;
    vueltasPorTurno.set(t.id, (vueltasPorTurno.get(t.id) || 0) + 1);
  }

  // Lo de la COMBI en la ventana —cortes de señal, ausencias, anomalías,
  // salidas de ruta, avisos de tráfico, entradas tardías— con la MISMA cuenta
  // que el cuadro del gerente (`medirUnidades`). Despacho puede reclamarle
  // por un desvío o un corte y ahora tiene dónde mirarlo (P3). Son de la
  // combi, no de la persona: la pantalla lo dice.
  const medidas = medirUnidades({ desde, hasta: ahora, empresa: user.companyId, ruta: null, veh: vehicleId });
  const desviosCombi = medidas.desviosDe.get(vehicleId) || { veces: 0, segundos: 0, maxM: 0, aparte: 0 };
  let desviosPropios = 0;
  for (const d of medidas.desviosPeriodo) {
    if (!medidas.esSalida(d)) continue;
    const t = turnoDe(d.vehicleId, d.startedAt);
    if (t && t.personId === user.unitId) desviosPropios++;
  }
  const sosPropios = db.prepare(
    "SELECT COUNT(*) n FROM messages WHERE kind = 'sos' AND unitId = ? AND timestamp >= ?"
  ).get(user.unitId, desde).n;
  const grabacionesPropias = db.prepare(
    'SELECT COUNT(*) n FROM recordings WHERE personId = ? AND createdAt >= ?'
  ).get(user.unitId, desde).n;

  // La vara que rige hoy en su ruta (P4): ve «68 %» y ahora también contra
  // qué. Y entre qué valores anduvo la vara en la ventana, que con el
  // objetivo automático se mueve.
  const objetivo = ruta ? objetivoDe(ruta.routeId) : null;

  // Los cobradores de la combi. Al chofer, con sus horas —los administra—;
  // al cobrador, sólo quiénes son y si están en línea: las horas de sus
  // compañeros no son suyas (P6).
  const cobradores = user.role === 'driver'
    ? cobradoresDe(vehicleId, desde)
    : cobradoresDe(vehicleId, desde).map(c => ({ name: c.name, alias: c.alias, enLinea: c.enLinea }));

  // Su velocidad (server/velocidad.js): sólo la suya, y sólo si se le mide
  const limite = user.role === 'driver' ? limiteDeCaja(user.unitId, user.companyId) : 0;
  let suVelocidad = null;
  if (limite) {
    const geo = ruta ? geometriaDe(ruta.routeId) : null;
    const filas = caja.detalleDe(user.unitId, 0);
    const largo = geo ? Math.round(geo.largoTotalM) : null;
    suVelocidad = {
      limiteKmh: limite, horas: velocidad.DETALLE_MS / 3600_000,
      ...velocidad.porKilometro(filas.map(f => geo && f.routeId === ruta.routeId && f.largoM === largo ? f : { ...f, recorridoM: null }), geo ? geo.ida.largoM : 0),
      excesos: db.prepare(`SELECT startedAt, durationSec, maxKmh, limiteKmh, lat, lng, precision, vehicleId FROM excesos
                           WHERE personId = ? AND companyId = ? AND startedAt >= ? ORDER BY startedAt DESC LIMIT 100`).all(user.unitId, user.companyId, desde),
      congeladas: db.prepare(`SELECT c.id, c.vehicleId, c.cuando, c.guardarHasta FROM cajas c WHERE c.companyId = ?
                              AND EXISTS (SELECT 1 FROM cajas_puntos p WHERE p.cajaId = c.id AND p.personId = ?) ORDER BY c.cuando DESC LIMIT 50`).all(user.companyId, user.unitId),
    };
  }

  res.json({
    velocidad: suVelocidad,
    persona: { unitId: user.unitId, name: user.name, alias: user.alias || null, role: user.role },
    vehiculo: { vehicleId, label: veh?.label || null },
    ruta: { routeId: ruta?.routeId || null, name: ruta?.name || null },
    periodo: { desde, hasta: ahora, dias },
    metricas: {
      dias,
      vueltas: vueltas.n || 0,
      vueltasHoy: vueltas.hoy || 0,
      // Las que se cerraron con esta persona arriba (chofer con el turno de
      // chofer; cobrador con su turno). Las de la combi que no cayeron en
      // su turno son de otro, o de nadie — no se le inventan.
      vueltasPropias,
      // Las vueltas que arrancaron con la ruta empezada. Se muestran porque
      // esconderlas sería la versión amable de mentir: el chofer ve el mismo
      // número que ve Despacho, y así puede explicarlo si hay algo que
      // explicar.
      parciales: vueltas.parciales || 0,
      // Medias vueltas: ida y vuelta por separado. En una ruta cargada solo
      // con ida estos números coinciden con `vueltas`, que es lo correcto —
      // ahí el circuito ES la ida.
      idas: tramoDe('ida').n || 0,
      idasHoy: tramoDe('ida').hoy || 0,
      retornos: tramoDe('vuelta').n || 0,
      retornosHoy: tramoDe('vuelta').hoy || 0,
      duracionProm: vueltas.durProm ? Math.round(vueltas.durProm) : null,
      brechaProm: vueltas.brechaProm ? Math.round(vueltas.brechaProm) : null,
      // Cumplimiento contra el objetivo que REGÍA en cada vuelta (2.3).
      // Las vueltas sin vara guardada no se juzgan — ni a favor ni en contra.
      cumplimiento: vueltas.juzgables
        ? Math.round((vueltas.enObjetivo / vueltas.juzgables) * 100) : null,
      juzgables: vueltas.juzgables || 0,
      objetivoSec: objetivo ? Math.round(objetivo.min * 60) : null,
      objetivoModo: objetivo ? objetivo.modo : null,
      varaMin: vueltas.varaMin ?? null,
      varaMax: vueltas.varaMax ?? null,
      horasSec: horasSec(desde),
      horasHoySec: horasSec(hoy0.getTime()),
    },
    // Lo de la COMBI en la ventana, con la misma cuenta que el gerente
    combi: {
      vehicleId,
      senal: senalDeUnidad(vehicleId, medidas),
      desvios: { veces: desviosCombi.veces, segundos: desviosCombi.segundos, maxM: desviosCombi.maxM, aparte: desviosCombi.aparte },
    },
    // Y lo que es de la PERSONA, con la regla de atribución del gerente
    propios: { vueltas: vueltasPropias, desvios: desviosPropios, sos: sosPropios, grabaciones: grabacionesPropias },
    turnos: turnosPropios.map(t => ({
      id: t.id,
      vehicleId: t.vehicleId,
      role: t.role,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
      abierto: !t.endedAt,
      // Recortado a la ventana: el mismo número que suma `horasSec`
      duracionSec: duracionTurnoSec(t, desde, ahora),
      vueltas: vueltasPorTurno.get(t.id) || 0,
    })),
    // Quiénes van arriba de esta combi además de él. Al chofer le sirve
    // para administrarlos; al cobrador, para saber con quién anda — y que
    // la pantalla no le ofrezca botones que el servidor le va a negar.
    cobradores,
    puedeGestionar: user.role === 'driver',
    chofer: user.role === 'collector'
      ? (() => {
          const ch = db.prepare(
            "SELECT name, alias FROM users WHERE vehicleId = ? AND role = 'driver' ORDER BY createdAt LIMIT 1"
          ).get(vehicleId);
          return ch ? { name: ch.name, alias: ch.alias || null } : null;
        })()
      : null,
    toleranciaCumple: TOLERANCIA_CUMPLE,
    // La versión de app que el servidor tiene anotada de este teléfono, y la
    // que se reparte (P5): la app se compara y avisa «hay una nueva».
    app: { ...loQueSeReparte(), version: user.appVersion || null, versionCode: user.appVersionCode || null },
  });
});

// El alias lo edita el dueño del alias: es cómo lo llaman en la ruta, no un
// dato administrativo. El NOMBRE no — ese lo corrige Despacho (identity),
// porque es con el que se liquidan las horas.
app.post('/perfil/alias', (req, res) => {
  const user = usuarioPropio(req, res);
  if (!user) return;
  const alias = String(req.body?.alias || '').trim().slice(0, 30) || null;
  // Dos «el Chino» en la misma ruta son dos unidades con el mismo nombre en
  // el mapa de Despacho: el alias pisa `driverName`, que es lo que se emite,
  // así que no hay forma de saber a cuál le están hablando (revisión del
  // 10/9, P9). Se compara sin distinguir mayúsculas ni espacios de sobra,
  // que es como se lee en la pantalla, y sólo dentro de la MISMA ruta: dos
  // rutas distintas no se ven entre sí y en cada una hay un solo Chino.
  //
  // La comparación se hace acá y no en SQL (repaso del 21/9): el `LOWER` de
  // SQLite sólo baja las mayúsculas ASCII, así que «ÑATO» y «ñato» —o «JOSÉ»
  // y «josé»— no chocaban. Se pliegan también los acentos: «Jose» y «José»
  // son la misma persona en el mapa. Una ruta tiene decenas de personas, no
  // miles, y la lista se lee una vez por cambio de alias.
  //
  // Y se dice CUÁL de las dos cosas chocó: no es lo mismo «ese apodo ya lo
  // usa alguien» que «alguien se llama así de nombre» — con lo segundo, el
  // chofer entiende que no hay apodo que valga y elige otro sin dar vueltas.
  if (alias) {
    const plano = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
    const buscado = plano(alias);
    const vecinos = db.prepare(`
      SELECT unitId, name, alias FROM users
      WHERE unitId != @yo AND routeId IS @ruta AND companyId IS @empresa
    `).all({ yo: user.unitId, ruta: user.routeId ?? null, empresa: user.companyId ?? null });
    const porAlias = vecinos.find(v => v.alias && plano(v.alias) === buscado);
    const porNombre = porAlias ? null : vecinos.find(v => plano(v.name) === buscado);
    if (porAlias || porNombre) {
      return res.status(409).json({
        error: porAlias
          ? 'Ese apodo ya lo usa alguien en tu ruta: elige otro'
          : 'Alguien en tu ruta se llama así de nombre: elige otro apodo',
        choca: porAlias ? 'alias' : 'nombre',
      });
    }
  }
  db.prepare('UPDATE users SET alias = ?, driverName = ? WHERE unitId = ?')
    .run(alias, alias || user.name, user.unitId);

  // En vivo, igual que cuando lo corrige Despacho: el perfil en memoria, la
  // unidad del mapa y el próximo estado. Si no, seguiría firmando el chat
  // como antes hasta el próximo login — y Despacho vería dos nombres.
  const prof = profiles.get(user.unitId);
  if (prof) {
    prof.alias = alias;
    prof.driverName = alias || user.name;
    const unidad = prof.vehicleId ? units.get(prof.vehicleId) : null;
    if (unidad && prof.role === 'driver') {
      unidad.driverName = alias || user.name;
      scheduleStateBroadcast(unidad.routeId, true);
    }
  }
  audit(user.unitId, 'alias_propio', user.unitId, alias || '(sin alias)', user.routeId);
  res.json({ ok: true, alias });
});

// Cambiar SU contraseña exige la actual: un teléfono desbloqueado en el
// paradero no puede convertirse en la cuenta robada de nadie.
//
// Y por eso mismo el cambio CIERRA LAS DEMÁS SESIONES. Antes no lo hacía —el
// razonamiento era "el que cambió fue él, no hay por qué echarlo"— y eso
// dejaba el remedio sin efecto justo contra la amenaza que la línea de arriba
// nombra: lo que da acceso no es la contraseña sino el TOKEN, que vive 30
// días. Alguien que copió el token de un teléfono desbloqueado seguía
// entrando después de que el dueño cambiara la clave, y el dueño no tenía
// ninguna otra herramienta — no había forma de cerrar sesión, ni siquiera la
// propia. Su única salida era pedirle a Despacho que le reseteara la clave.
//
// La sesión CON LA QUE PIDIÓ el cambio se conserva: si no, el chofer se queda
// afuera de su propio teléfono en el mismo acto de cuidarlo.
app.post('/perfil/clave', (req, res) => {
  const user = usuarioPropio(req, res);
  if (!user) return;
  const actual = String(req.body?.actual || '');
  const nueva = String(req.body?.nueva || '');
  if (nueva.length < CLAVE_MINIMA || nueva.length > 64) {
    return res.status(400).json({ error: `La contraseña nueva necesita mínimo ${CLAVE_MINIMA} caracteres` });
  }
  if (claveConEspacios(nueva)) return res.status(400).json({ error: CLAVE_SIN_ESPACIOS });
  // Con freno, como el login: sin él, con un token robado se probaban claves
  // sin límite (60 en 2,5 s) hasta dar con la actual, se la cambiaba y eso
  // cerraba las demás sesiones: el dueño quedaba afuera. Y cada intento es un
  // scrypt en el hilo único (auditoría 11/11, probado).
  const ipClave = origenDe(req);
  const freno = intentosClavePropia.get(user.unitId);
  if (ipBloqueada(ipClave) || (freno && freno.n >= 5 && Date.now() - freno.desde < 15 * 60_000)) {
    return res.status(429).json({ error: 'Demasiados intentos con la contraseña actual. Espera 15 minutos.' });
  }
  const fila = db.prepare('SELECT passHash FROM users WHERE unitId = ?').get(user.unitId);
  if (!fila || !verifyPassword(actual, fila.passHash)) {
    anotarFalloIp(ipClave);
    const e = freno && Date.now() - freno.desde < 15 * 60_000 ? freno : { n: 0, desde: Date.now() };
    e.n++;
    intentosClavePropia.set(user.unitId, e);
    if (e.n >= 5) audit(user.unitId, 'clave_propia_bloqueada', user.unitId, '5 intentos con la clave actual mal', user.routeId);
    return res.status(403).json({ error: 'La contraseña actual no es esa' });
  }
  intentosClavePropia.delete(user.unitId);
  db.prepare('UPDATE users SET passHash = ? WHERE unitId = ?').run(hashPassword(nueva), user.unitId);
  const propio = tokenDe(req);
  const otras = db.prepare('DELETE FROM sessions WHERE unitId = ? AND token IS NOT ?')
    .run(user.unitId, propio ? huellaToken(propio) : null).changes;
  revisarAparatos(user.unitId);
  // En la auditoría queda QUE la cambió, nunca cuál es.
  audit(user.unitId, 'clave_propia', user.unitId,
    otras ? `${otras} sesión(es) cerradas` : null, user.routeId);
  console.log(`Contraseña cambiada por su dueño: ${user.unitId}` +
    (otras ? ` — ${otras} sesión(es) de otros dispositivos cerradas` : ''));
  res.json({ ok: true, sesionesCerradas: otras });
});

// ─── CERRAR SESIÓN ───────────────────────────────────────────
// No existía, y su ausencia era más grave de lo que suena: el "salir" de las
// pantallas sólo borraba el token del `localStorage` del navegador, así que
// el token seguía siendo válido en el servidor hasta 30 días después. Un
// teléfono prestado, uno robado o uno que se cambia dejaban una llave
// funcionando, y no había manera de anularla salvo pedirle a Despacho un
// reseteo de contraseña.
//
// Dos alcances, porque son dos situaciones distintas: cerrar ESTA sesión es
// lo de todos los días (me bajo de la combi prestada), y cerrar TODAS es lo
// que uno quiere cuando cree que perdió un teléfono.
app.post('/auth/logout', (req, res) => {
  const token = tokenDe(req);
  const sesion = token && db.prepare('SELECT unitId FROM sessions WHERE token = ?').get(huellaToken(token));
  // Un token que ya no vale se contesta igual que uno que valía: cerrar
  // sesión no puede fallar, y tampoco tiene por qué decirle a nadie si el
  // token que probó existía.
  if (!sesion) return res.json({ ok: true, cerradas: 0 });
  const todas = req.body?.todas === true;
  const cerradas = todas
    ? db.prepare('DELETE FROM sessions WHERE unitId = ?').run(sesion.unitId).changes
    : db.prepare('DELETE FROM sessions WHERE token = ?').run(huellaToken(token)).changes;
  // Cerrar sesión es bajarse: el turno se cierra acá, no cuando alguien se
  // acuerde de reiniciar el servidor (REVISION-2026-09-10.md, L1).
  cerrarTurno(sesion.unitId);
  quitarDeLaPuerta(sesion.unitId);
  // Una sesión menos: el «abierta en N aparatos» de Despacho, al día (H15)
  revisarAparatos(sesion.unitId);
  // Y se baja de la combi, si es la suya y no le queda otra sesión abierta.
  // La app manda «fuera» antes de cerrar sesión, pero un lote de la tarea de
  // fondo tomado DESPUÉS de ese «fuera» la volvía a poner en el mapa (en
  // ruta o AUSENTE), y como la sesión ya no existía nada la sacaba: quedaba
  // en SIN SEÑAL hasta el olvido (pruebas en teléfono, H11 y H12). La APK
  // nueva para el GPS antes; esto cubre a las que ya están repartidas y al
  // «fuera» que se perdió por falta de red. Con otra sesión abierta no se
  // toca: el otro teléfono puede ser el que está manejando.
  if (!db.prepare('SELECT 1 FROM sessions WHERE unitId = ? LIMIT 1').get(sesion.unitId)) {
    bajarDeSuCombi(sesion.unitId);
  }
  if (todas) {
    // Los WebSocket abiertos con esos tokens también: si no, la pantalla del
    // que se llevó el teléfono sigue recibiendo el mapa y el chat en vivo.
    for (const [ws, id] of clients) {
      if (id === sesion.unitId) {
        try { ws.send(JSON.stringify({ type: 'auth_error', error: 'Sesión cerrada' })); ws.close(); } catch {}
      }
    }
    audit(sesion.unitId, 'cerrar_todo', sesion.unitId, `${cerradas} sesión(es)`, null);
  }
  res.json({ ok: true, cerradas });
});

// ─── LOS COBRADORES DE SU COMBI ──────────────────────────────
// (pedido usándolo) El chofer VE a los cobradores que van arriba de su
// combi, les cambia la clave y los saca. Es lo del día a día: el cobrador
// se olvidó la contraseña o cambió de teléfono, o directamente ya no sube
// más — y en las dos, esperar a que Despacho atienda es lo que termina en
// que los dos entren con la misma cuenta.
//
// **El alta NO está acá, y es a propósito** (decisión del dueño del
// producto, 7/8): crear una cuenta es dar acceso al sistema, y eso se
// queda arriba, en Despacho o en la gerencia — que además son los que
// cargan el nombre real con el que se liquidan las horas. El chofer
// administra a los que ya están cargados; no fabrica cuentas nuevas.
//
// El borde de lo que sí puede, escrito corto y probado a contrapelo en la
// suite `cobradores`:
//
//   · solo sobre SU vehículo — sale de la sesión, nunca del pedido;
//   · solo sobre gente con rol cobrador: al chofer de al lado no lo toca;
//   · el cobrador de otra combi se responde como inexistente;
//   · un cobrador no gestiona cobradores;
//   · todo auditado, y Despacho y el gerente los siguen viendo enteros en
//     su panel — esto no esconde a nadie.
//
// Y lo que NO puede aunque sea suyo: cambiarle el NOMBRE. Con ese se
// liquidan las horas; es de Despacho, igual que el suyo.
function choferPropio(req, res) {
  const user = usuarioPropio(req, res);
  if (!user) return null;
  if (user.role !== 'driver') {
    res.status(403).json({ error: 'Los cobradores los maneja el chofer de la combi' });
    return null;
  }
  return user;
}

// Las horas de una persona en una ventana, con el MISMO criterio que el
// perfil, el panel del gerente, Turnos y el CSV (`duracionTurnoSec`).
function horasDe(personId, desde, hasta = Date.now()) {
  return db.prepare(`SELECT startedAt, endedAt, lastSeenAt FROM shifts s WHERE personId = @p AND ${TURNOS_EN_VENTANA}`)
    .all({ p: personId, desde, hasta })
    .reduce((a, t) => a + duracionTurnoSec(t, desde, hasta), 0);
}

function cobradoresDe(vehicleId, desde) {
  const enLinea = new Set(clients.values());
  return db.prepare(`
    SELECT unitId, name, alias, createdAt, lastLogin FROM users
    WHERE vehicleId = ? AND role = 'collector'
    ORDER BY createdAt
  `).all(vehicleId).map(c => ({
    unitId: c.unitId,
    name: c.name,
    alias: c.alias || null,
    desde: c.createdAt,
    ultimoIngreso: c.lastLogin || null,
    enLinea: enLinea.has(c.unitId),
    horasSec: horasDe(c.unitId, desde),
  }));
}

// NO hay alta de cobradores acá. Está escrito para que se note que falta a
// propósito y no por olvido: crear una cuenta es dar acceso al sistema, y
// eso se queda en Despacho o en la gerencia (`POST /admin/users`), que
// además cargan el nombre real con el que se liquidan las horas. El chofer
// administra a los que ya están arriba de su combi; no fabrica cuentas.

// Que el cobrador sea de SU combi es la única llave de las dos operaciones
// de abajo. Uno de otra combi se responde como inexistente, igual que en el
// resto del servidor.
// Lo que es de UNA persona y no tiene sentido sin ella: sus combis
// habilitadas, su marca de relevado, su entrada en la puerta y su privado
// personal con Despacho. Si el usuario se vuelve a dar de alta con el mismo
// nombre, el nuevo no hereda nada de eso (revisión previa a la APK: el nuevo
// «juan» leía lo que Despacho le había escrito al anterior). Las horas y las
// vueltas quedan: son de la cooperativa.
function borrarLoDeLaPersona(unitId) {
  db.prepare('DELETE FROM habilitaciones WHERE personId = ?').run(unitId);
  // Lo guardado como EVIDENCIA no se borra con la baja: la baja suele llegar
  // justo después del incidente (revisión integral del 04/11). Se lo
  // desvincula de la persona —que un usuario nuevo con el mismo nombre no
  // herede su privado— y Despacho lo sigue viendo por la ruta.
  db.prepare("UPDATE messages SET toPersonId = '~baja~' || toPersonId WHERE toPersonId = ? AND evidencia = 1").run(unitId);
  db.prepare('DELETE FROM messages WHERE toPersonId = ? AND evidencia IS NULL').run(unitId);
  borrarRelevado(unitId);
  quitarDeLaPuerta(unitId);
}

function cobradorDeSuCombi(user, unitId, res) {
  const vehicleId = user.vehicleId || user.unitId;
  // Se pide TAMBIÉN la empresa, y no es redundante. El código de combi es
  // único en todo el servidor, así que sin este borde alcanza con que dos
  // filas coincidan en `vehicleId` para que un chofer administre a un
  // cobrador de otra cooperativa. No pasa con un chofer dado de alta por
  // Despacho —siempre tiene su vehículo, y el vehículo es de su empresa—
  // pero sí con uno auto-registrado, que queda sin vehículo y cae al
  // `|| user.unitId` de arriba con el código que él eligió (ver
  // `OPEN_REGISTRATION` en el arranque).
  //
  // El arranque ya impide que eso exista fuera de una demo. Esto es el
  // segundo cerrojo: la regla "un chofer sólo toca a los suyos" tiene que
  // valer por sí sola, sin depender de qué variables tenga el deploy.
  const c = db.prepare(
    'SELECT unitId, role, vehicleId, routeId, companyId FROM users WHERE unitId = ?'
  ).get(String(unitId));
  if (!c || c.role !== 'collector' || c.vehicleId !== vehicleId ||
      !user.companyId || c.companyId !== user.companyId) {
    res.status(404).json({ error: 'Ese cobrador no va en tu combi' });
    return null;
  }
  // Y que esa combi se la haya dado Despacho (o el alta): con varias combis
  // por persona, «su combi» es la que ELIGIÓ en la puerta, y el comodín de la
  // ruta elegía cualquiera para cambiarle la clave al cobrador de otra, entrar
  // como él y leer su privado (revisión previa a la APK: medido). Una elegida
  // como comodín no da esta llave; una habilitada a mano, sí.
  if (!db.prepare('SELECT 1 FROM habilitaciones WHERE personId = ? AND vehicleId = ?').get(user.unitId, vehicleId)) {
    res.status(404).json({ error: 'Ese cobrador no va en tu combi' });
    return null;
  }
  return c;
}

app.delete('/perfil/cobradores/:unitId', (req, res) => {
  const user = choferPropio(req, res);
  if (!user) return;
  const c = cobradorDeSuCombi(user, req.params.unitId, res);
  if (!c) return;
  db.prepare('DELETE FROM users WHERE unitId = ?').run(c.unitId);
  borrarLoDeLaPersona(c.unitId);
  kickUnit(c.unitId, 'Tu chofer te dio de baja de la combi.');
  audit(user.unitId, 'baja_cobrador', c.unitId, null, user.routeId);
  console.log(`Baja de cobrador por su chofer: ${c.unitId}`);
  res.json({ ok: true });
});

// Resetear la clave del cobrador (se la olvidó, cambió de teléfono). El
// chofer NO necesita la anterior —no es la suya— pero sí tiene que ser de
// su combi, y el cobrador queda desconectado para que entre con la nueva.
app.post('/perfil/cobradores/:unitId/clave', (req, res) => {
  const user = choferPropio(req, res);
  if (!user) return;
  const nueva = String(req.body?.nueva || '');
  if (nueva.length < CLAVE_MINIMA || nueva.length > 64) {
    return res.status(400).json({ error: `La contraseña necesita entre ${CLAVE_MINIMA} y 64 caracteres` });
  }
  if (claveConEspacios(nueva)) return res.status(400).json({ error: CLAVE_SIN_ESPACIOS });
  const c = cobradorDeSuCombi(user, req.params.unitId, res);
  if (!c) return;
  // Y su privado personal con Despacho, de acá para atrás, deja de verse con
  // esta cuenta. El chofer le cambiaba la clave, entraba como él y leía lo
  // que el cobrador había hablado a solas con Despacho —quejas sobre el
  // chofer, descargos—, que es justo lo que ese canal promete que no ve
  // nadie más (auditoría 11/11, probado). Despacho lo sigue teniendo.
  db.prepare('UPDATE users SET passHash = ?, privadoDesde = ? WHERE unitId = ?').run(hashPassword(nueva), Date.now(), c.unitId);
  kickUnit(c.unitId, 'Tu chofer cambió tu contraseña. Ingresa con la nueva.');
  // Queda QUE la cambió, nunca cuál: el mismo criterio que la clave propia.
  audit(user.unitId, 'clave_cobrador', c.unitId, null, user.routeId);
  console.log(`Clave de cobrador cambiada por su chofer: ${c.unitId}`);
  res.json({ ok: true });
});

// ─── GRABACIONES DE RECORRIDO ────────────────────────────────
// (PENDIENTES 3.4) Subirse a la combi, manejar la vuelta y que el trazado
// salga de la calle. La app graba un punto cada 30 m (`app/grabador.js`) y
// lo sube acá; el trazador de Despacho lo baja como GeoJSON y lo importa
// por la puerta que ya existía. No reemplaza al trazador: lo alimenta.
db.exec(`
  CREATE TABLE IF NOT EXISTS recordings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personId TEXT NOT NULL,
    companyId TEXT,
    routeId TEXT,
    nombre TEXT,
    puntos TEXT NOT NULL,      -- JSON [{lat,lng}, ...], ya filtrado a 30 m
    cantidad INTEGER NOT NULL,
    largoM INTEGER NOT NULL,
    createdAt INTEGER NOT NULL
  )
`);
const GRABACIONES_MAX = 25;   // por empresa: las viejas se van solas
const GRABACIONES_POR_DIA = 6; // por persona: ver POST /grabacion

// Despacho puede PEDIR una grabación (PENDIENTES 4.5). Grabar sigue saliendo
// solo de la app del que va arriba —Despacho no tiene GPS en la calle—, pero
// el pedido viaja por el único canal que sobrevive a la pantalla apagada: la
// respuesta del POST /gps, igual que la brecha. La app lo levanta, arranca a
// grabar sola y avisa al chofer; terminar y enviar sigue siendo del chofer.
//
// Una fila por vehículo, con dos estados: 'pedida' (esperando a que la app
// reporte) y 'grabando' (la app confirmó, con `grabando: true` pegado a sus
// posiciones). La fila se va cuando la grabación llega por POST /grabacion,
// cuando la app reporta que dejó de grabar, cuando Despacho cancela, o sola
// a las 12 horas — un pedido que nadie levantó en un turno entero es que la
// unidad no salió con la app puesta, y no puede quedar armado para siempre.
db.exec(`
  CREATE TABLE IF NOT EXISTS recording_requests (
    vehicleId TEXT PRIMARY KEY,
    routeId TEXT,
    companyId TEXT,
    pedidaPor TEXT NOT NULL,
    pedidaEn INTEGER NOT NULL,
    estado TEXT NOT NULL DEFAULT 'pedida'
  )
`);
const PEDIDO_GRABACION_MS = 12 * 3600_000;
// Preparados afuera: el de lectura corre en CADA POST /gps. Es una búsqueda
// por clave primaria en una tabla casi siempre vacía — microsegundos, no es
// de la familia de los barridos que se midieron en COSTOS.md.
const pedidoDeVehiculoStmt = db.prepare('SELECT * FROM recording_requests WHERE vehicleId = ?');
const borrarPedidoStmt = db.prepare('DELETE FROM recording_requests WHERE vehicleId = ?');

// El pedido de esta unidad, si sigue vivo. El vencido se borra acá mismo:
// la tabla es diminuta y así ninguna lectura necesita repetir el criterio.
function pedidoVigente(vehicleId) {
  const p = pedidoDeVehiculoStmt.get(vehicleId);
  if (!p) return null;
  if (Date.now() - p.pedidaEn > PEDIDO_GRABACION_MS) {
    borrarPedidoStmt.run(vehicleId);
    return null;
  }
  return p;
}

app.post('/grabacion', (req, res) => {
  const user = usuarioPropio(req, res);   // chofer o cobrador: el que grabó iba arriba
  if (!user) return;
  const crudos = Array.isArray(req.body?.puntos) ? req.body.puntos : [];
  // `coordenadaValida` y no sólo finitas: `lat: 1e308` hacía NaN el largo y
  // el INSERT fallaba en 500, y `lat: 500` se guardaba y después rompía la
  // importación entera en el trazador (barrido del 22/9).
  const puntos = crudos
    .filter(p => coordenadaValida(p?.lat, p?.lng))
    .map(p => ({ lat: p.lat, lng: p.lng }));
  if (puntos.length < 2) {
    return res.status(400).json({ error: 'Una grabación necesita al menos dos puntos' });
  }
  if (puntos.length > 8000) {
    // 8000 puntos a 30 m son 240 km: más que eso no es una vuelta, es un error
    return res.status(413).json({ error: 'Demasiados puntos para una grabación' });
  }
  // El largo se calcula ACÁ, no se le cree al cliente: es lo que se muestra
  // en la lista para elegir cuál importar.
  let largoM = 0;
  for (let i = 1; i < puntos.length; i++) {
    largoM += metrosEntre(puntos[i - 1].lat, puntos[i - 1].lng, puntos[i].lat, puntos[i].lng);
  }
  const nombre = String(req.body?.nombre || '').trim().slice(0, 60) || null;
  const routeId = user.routeId || null;
  // La poda es por empresa (25), así que una sola persona mandando
  // grabaciones de dos puntos vaciaba las de toda la cooperativa. Cada una
  // es una vuelta manejada: más de GRABACIONES_POR_DIA en un día no es
  // trabajo de campo (barrido del 22/9).
  const hoyGrab = db.prepare('SELECT COUNT(*) AS c FROM recordings WHERE personId = ? AND createdAt > ?')
    .get(user.unitId, Date.now() - 86400_000).c;
  if (hoyGrab >= GRABACIONES_POR_DIA) {
    return res.status(429).json({ error: `Ya mandaste ${hoyGrab} grabaciones hoy: espera a mañana o pídele a Despacho que borre alguna` });
  }
  db.prepare(`INSERT INTO recordings (personId, companyId, routeId, nombre, puntos, cantidad, largoM, createdAt)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(user.unitId, user.companyId || null, routeId, nombre,
         JSON.stringify(puntos), puntos.length, Math.round(largoM), Date.now());
  // Las viejas se podan por empresa: 25 grabaciones son semanas de trabajo
  // de campo, y cada una pesa cientos de KB — esto no es historial, es
  // materia prima del trazador.
  db.prepare(`DELETE FROM recordings WHERE companyId IS ? AND id NOT IN
              (SELECT id FROM recordings WHERE companyId IS ? ORDER BY id DESC LIMIT ?)`)
    .run(user.companyId || null, user.companyId || null, GRABACIONES_MAX);
  // Si venía de un pedido de Despacho (4.5), quedó cumplido: la grabación
  // que pidió ya está en la lista de la que él mismo importa.
  const vehGrabador = user.vehicleId || user.unitId;
  const pedido = pedidoDeVehiculoStmt.get(vehGrabador);
  if (pedido) borrarPedidoStmt.run(vehGrabador);
  audit(user.unitId, 'grabacion', null,
    `${puntos.length} puntos · ${(largoM / 1000).toFixed(1)} km${pedido ? ' · pedida por Despacho' : ''}`, routeId);
  console.log(`Recorrido grabado por ${user.unitId}: ${puntos.length} puntos, ${(largoM / 1000).toFixed(1)} km`);
  res.json({ ok: true, puntos: puntos.length, largoM: Math.round(largoM) });
});

// La lista y la descarga son del panel (Despacho o gerencia), con el borde
// de siempre: cada empresa ve SUS grabaciones y ninguna otra.
// Las dos puertas filtran por empresa Y POR RUTA. Eran las únicas de todo
// `/admin/*` que miraban sólo la empresa: un despachador o gerente atado a
// una ruta (`req.scope`) recibía las grabaciones de TODAS las rutas de su
// cooperativa —con el nombre de quién las grabó— y podía bajarse el trazado
// punto a punto de un recorrido que no administra. Por cualquier otra puerta
// esos mismos datos le dan 404.
app.get('/admin/grabaciones', requireDispatch, (req, res) => {
  const filas = db.prepare(`
    SELECT r.id, r.personId, r.nombre, r.routeId, r.cantidad, r.largoM, r.createdAt,
           COALESCE(u.driverName, r.personId) AS quien
    FROM recordings r LEFT JOIN users u ON u.unitId = r.personId
    WHERE r.companyId IS @empresa
      AND (@scope IS NULL OR r.routeId IS @scope)
    ORDER BY r.id DESC LIMIT @tope
  `).all({ empresa: req.empresa, scope: req.scope || null, tope: GRABACIONES_MAX });
  // Los pedidos en curso van en la misma respuesta: es la pantalla donde
  // Despacho los hizo, y ahí mismo ve si la app ya los levantó. Antes de
  // listar se barren los vencidos — la tabla es de un puñado de filas.
  db.prepare('DELETE FROM recording_requests WHERE pedidaEn < ?')
    .run(Date.now() - PEDIDO_GRABACION_MS);
  const pedidos = db.prepare(`
    SELECT vehicleId, estado, pedidaEn FROM recording_requests
    WHERE companyId IS @empresa AND (@scope IS NULL OR routeId IS @scope)
    ORDER BY pedidaEn DESC
  `).all({ empresa: req.empresa, scope: req.scope || null });
  res.json({
    grabaciones: filas.map(f => ({
      id: f.id, nombre: f.nombre, quien: f.quien, routeId: f.routeId,
      largoM: f.largoM, puntos: f.cantidad, createdAt: f.createdAt,
    })),
    pedidos,
  });
});

app.get('/admin/grabaciones/:id.geojson', requireDispatch, (req, res) => {
  // 404 y no 403 cuando la grabación es de otra ruta o de otra empresa: el
  // mismo criterio que `vetoDeRuta` — un error que distingue "no es tuya" de
  // "no existe" convierte esta puerta en un directorio de lo ajeno.
  const fila = db.prepare(`
    SELECT * FROM recordings
    WHERE id = @id AND companyId IS @empresa
      AND (@scope IS NULL OR routeId IS @scope)
  `).get({ id: Number(req.params.id) || -1, empresa: req.empresa, scope: req.scope || null });
  if (!fila) return res.status(404).json({ error: 'Esa grabación no existe' });
  const puntos = JSON.parse(fila.puntos);
  res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="grabacion-${fila.id}.geojson"`);
  res.send(JSON.stringify({
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: {
        name: fila.nombre || `Recorrido de ${fila.personId}`,
        grabadoPor: fila.personId, largoM: fila.largoM, createdAt: fila.createdAt,
      },
      // GeoJSON va [lng, lat] — al revés que todo el resto del sistema
      geometry: { type: 'LineString', coordinates: puntos.map(p => [p.lng, p.lat]) },
    }],
  }));
});

// Pedir una grabación a una unidad. El pedido no arranca nada por sí solo:
// queda esperando al próximo POST /gps de esa unidad, que es cuando la app
// existe de verdad — la web del chofer no graba, y una unidad apagada no
// tiene a quién avisarle.
app.post('/admin/grabaciones/pedir', requireDispatch, (req, res) => {
  const vehicleId = String(req.body?.vehicleId || '').trim();
  const veh = vehicleId ? vehicleOf(vehicleId) : null;
  // La combi de otra empresa o de otra ruta se trata como inexistente: el
  // mismo 404 que las grabaciones — distinguirlos convierte esta puerta en
  // un directorio de lo ajeno.
  if (!veh || veh.companyId !== req.empresa || (req.scope && veh.routeId !== req.scope)) {
    return res.status(404).json({ error: 'Esa unidad no existe' });
  }
  const previo = pedidoVigente(vehicleId);
  if (previo && previo.estado === 'grabando') {
    // La app ya está grabando: repetir el pedido no la degrada a 'pedida' —
    // eso volvería a mandarle "arranca" a una grabación en curso.
    return res.json({ ok: true, estado: 'grabando' });
  }
  db.prepare(`INSERT INTO recording_requests (vehicleId, routeId, companyId, pedidaPor, pedidaEn, estado)
              VALUES (?, ?, ?, ?, ?, 'pedida')
              ON CONFLICT(vehicleId) DO UPDATE SET
                routeId = excluded.routeId,
                pedidaPor = excluded.pedidaPor, pedidaEn = excluded.pedidaEn, estado = 'pedida'`)
    .run(vehicleId, veh.routeId || null, veh.companyId || null,
         req.dispatchUser.unitId, Date.now());
  audit(req.dispatchUser.unitId, 'grabacion_pedida', vehicleId, null, veh.routeId);
  res.json({ ok: true, estado: 'pedida' });
});

// Cancelar un pedido. Si la app todavía no lo levantó, no lo levanta nunca.
// Si ya está grabando, cancelar NO la corta a distancia: lo grabado es
// tiempo de manejo del chofer y la termina o descarta él, desde su Perfil —
// acá solo se deja de esperar.
app.delete('/admin/grabaciones/pedir/:vehicleId', requireDispatch, (req, res) => {
  const vehicleId = String(req.params.vehicleId || '');
  const p = pedidoDeVehiculoStmt.get(vehicleId);
  if (!p || p.companyId !== req.empresa || (req.scope && p.routeId !== req.scope)) {
    return res.status(404).json({ error: 'No hay ningún pedido para esa unidad' });
  }
  borrarPedidoStmt.run(vehicleId);
  audit(req.dispatchUser.unitId, 'grabacion_pedido_cancelado', vehicleId,
    p.estado === 'grabando' ? 'la app ya estaba grabando' : null, p.routeId);
  res.json({ ok: true, estado: p.estado });
});

// ─── LO QUE ESCRIBIÓ DESPACHO, CON LA PANTALLA APAGADA (9/12) ──────────
// Con la pantalla apagada el socket muere y el chat no llega: Despacho le
// escribía al chofer y el teléfono no decía nada hasta que lo abría (pruebas
// en teléfono, 3/12). La respuesta de POST /gps es el único canal que queda,
// así que viaja ahí: la app manda hasta qué mensaje vio (`vistoHasta`, el id)
// y recibe lo nuevo de Despacho o la gerencia para ella —su privado
// personal, el de su combi y el canal de la ruta—, para avisarlo con una
// notificación. Con `vistoHasta: 0` (la app recién arrancada) sólo se le dice
// dónde está el último, sin avisar nada viejo. Una app que no lo manda no
// recibe nada: es la de antes. El id es la clave primaria: mirar «lo de
// después» es un rango del índice, no recorrer la tabla cada 10 s.
const loDeDespachoStmt = db.prepare(`
  SELECT m.id, m.kind, m.text, m.toVehicleId, m.toPersonId, m.timestamp
  FROM messages m JOIN users u ON u.unitId = m.unitId
  WHERE m.id > @desde AND m.kind IN ('chat', 'voice', 'photo')
    AND u.role IN ('dispatch', 'manager')
    AND ((m.toPersonId = @persona AND m.timestamp > @privadoDesde)
         OR m.toVehicleId = @combi
         OR (m.routeId = @ruta AND m.toVehicleId IS NULL AND m.toPersonId IS NULL))
  ORDER BY m.id DESC LIMIT 3
`);
const ultimoIdStmt = db.prepare('SELECT MAX(id) AS id FROM messages');
function loDeDespacho(vistoHasta, user, vehicleId, ruta) {
  const desde = Number(vistoHasta);
  if (!Number.isInteger(desde) || desde < 0) return null;
  const hasta = ultimoIdStmt.get().id || 0;
  if (desde === 0 || desde >= hasta) return { hasta, nuevos: [] };
  const privadoDesde = db.prepare('SELECT privadoDesde FROM users WHERE unitId = ?').get(user.unitId)?.privadoDesde || 0;
  const filas = loDeDespachoStmt.all({ desde, persona: user.unitId, privadoDesde, combi: vehicleId, ruta });
  return {
    hasta,
    nuevos: filas.reverse().map(f => ({
      id: f.id,
      a: f.toPersonId ? 'ti' : f.toVehicleId ? 'combi' : 'ruta',
      texto: f.kind === 'voice' ? 'Nota de voz' : f.kind === 'photo' ? (f.text && f.text !== 'Foto' ? 'Foto: ' + f.text : 'Foto')
        : String(f.text || '').slice(0, 200),
      cuando: f.timestamp,
    })),
  };
}

app.post('/gps', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const user = sessionUser(auth.startsWith('Bearer ') ? auth.slice(7) : null);
  if (!user) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  anotarVersionDeApp(user, req);

  // Las mismas reglas que por WebSocket: solo el chofer reporta, el cobrador
  // nunca, y si otro chofer tomó la unidad manda el otro.
  if (user.role !== 'driver') return res.status(403).json({ error: 'Solo el chofer reporta posición' });
  const vehicleId = user.vehicleId || user.unitId;
  anotarTelefono(user, vehicleId, req.body && req.body.telefono);
  // El relevo: el dueño actual del GPS es OTRO chofer con el socket todavía
  // abierto (dejó la app abierta en el asiento al bajarse). El que sube entra
  // por HTTP con la pantalla apagada, y devolverle 409 lo dejaba mudo todo el
  // turno mientras el saliente no aportaba nada. Gana el que está trabajando:
  // se le pasa el mando y al anterior se le avisa que su GPS ya no se usa —
  // las mismas reglas que el relevo por WebSocket, que ya funciona así.
  // (REVISION-2026-09-08.md, L6). El caso de DOS choferes mandando por HTTP a
  // la vez (L9) sigue sin resolverse — es de baja probabilidad.
  // ¿Quién tiene el mando de esta combi? (ver `duenoDe`). Si es otro y se lo
  // oyó hace poco, este teléfono es el relevado: se le contesta que su GPS ya
  // no se usa —200, para que la app lo lea y se apague— y no se le procesa
  // nada. Si el dueño lleva OLVIDAR_MS callado, o no hay dueño, el que manda
  // toma el mando. (Antes, al detectar a otro dueño por WS, se le pasaba el
  // mando al que posteaba y desde ahí nadie lo tenía: dos teléfonos en la
  // misma combi entraban los dos y la unidad saltaba entre ambos.)
  {
    // El relevado no recupera la combi mandando posiciones, aunque el que la
    // maneja se haya callado (ver `relevados`): su app quedó en 'ruta' y la
    // tarea de fondo sigue intentando.
    if (esRelevado(vehicleId, user.unitId) && duenoDe.get(vehicleId)?.personId !== user.unitId) {
      cerrarTurno(user.unitId);
      return res.json({ ok: true, aceptadas: 0, yaVistas: 0, descartadas: 0, routeId: user.routeId || DEFAULT_ROUTE,
        gpsRole: false, motivo: MOTIVO_RELEVADO });
    }
    // La misma cuenta reporta esta combi desde OTRO aparato (H15)
    const huella = huellaToken(auth.slice(7));
    if (otroAparatoTieneElMando(vehicleId, user.unitId, huella)) {
      return res.json({ ok: true, aceptadas: 0, yaVistas: 0, descartadas: 0, routeId: user.routeId || DEFAULT_ROUTE,
        gpsRole: false, otroAparato: true, motivo: MOTIVO_OTRO_APARATO });
    }
    const dueno = duenoDe.get(vehicleId);
    // La hora de la posición más vieja del lote (ver `abrirTurno`): tras una
    // zona sin señal, el turno arranca ahí y no «ahora»
    const desdeLote = (() => {
      const ahoraL = Date.now();
      const ts = (Array.isArray(req.body?.posiciones) ? req.body.posiciones : [])
        .map(p => Number(p && p.timestamp))
        .filter(t => Number.isFinite(t) && t <= ahoraL + 120_000 && t >= ahoraL - ATRASO_MAXIMO_MS);
      return ts.length ? Math.min(...ts) : null;
    })();
    if (dueno && dueno.personId !== user.unitId) {
      if (otroTieneElMando(vehicleId, user.unitId)) {
        cerrarTurno(user.unitId);
        return res.json({ ok: true, aceptadas: 0, yaVistas: 0, descartadas: 0, routeId: user.routeId || DEFAULT_ROUTE,
          gpsRole: false, motivo: 'Otro chofer tiene la unidad: tu GPS ya no se usa' });
      }
      asumirMando(vehicleId, user.unitId, null, `por HTTP, el dueño callado hace ${Math.round((Date.now() - dueno.oidoEn) / 1000)} s`,
        { routeId: user.routeId, driverName: displayName(user), desde: desdeLote });
    } else if (!dueno) {
      asumirMando(vehicleId, user.unitId, null, 'por HTTP, sin dueño', { routeId: user.routeId, driverName: displayName(user), desde: desdeLote });
    }
    anotarAparatoDelMando(vehicleId, user.unitId, huella);
  }
  // Recién acá, con el mando resuelto: el teléfono del relevado no opina
  anotarRed(vehicleId, req.body && req.body.telefono);

  // La presencia puede venir pegada a las posiciones: con la pantalla
  // apagada el WebSocket muere y este POST es el único canal, y así el
  // estado declarado sobrevive hasta a un reinicio del servidor. 'fuera'
  // no viaja por acá: para irse se deja de mandar (y está POST /presencia).
  // Se aplica más abajo, cuando ya se sabe si el lote es posterior al último
  // «fuera» de la unidad.
  const presenciaDelLote = req.body?.presencia === 'ruta' || req.body?.presencia === 'ausente'
    ? req.body.presencia : null;

  const crudas = Array.isArray(req.body?.posiciones) ? req.body.posiciones : [];
  if (!crudas.length) return res.status(400).json({ error: 'Sin posiciones' });
  if (crudas.length > MAX_POSICIONES_POR_ENVIO) {
    return res.status(413).json({ error: `Máximo ${MAX_POSICIONES_POR_ENVIO} posiciones por envío` });
  }
  const esperar = cupoGpsHttpExcedido(user.unitId, crudas.length);
  if (esperar) {
    res.set('Retry-After', String(esperar));
    return res.status(429).json({ error: `Demasiadas posiciones por minuto: espera ${esperar} s`, reintentarEnSec: esperar });
  }

  // Se ordenan por hora y se descartan las imposibles. Un reloj adelantado
  // mandaría posiciones del futuro y arruinaría la medición de la vuelta;
  // una demasiado vieja ya no le sirve a nadie.
  const ahora = Date.now();
  const buenas = crudas
    // La misma validación que el WebSocket (`coordenadaValida`): antes acá
    // bastaba con que fueran números, y un `lat: 999` ordenaba la cadena de
    // brechas de toda la ruta (REVISION-2026-09-10.md, C1).
    .filter(p => p && coordenadaValida(p.lat, p.lng))
    .map(p => ({
      // Igual que por el socket: finita y no negativa. `-500` o `1e999`
      // (Infinity para JSON.parse) entraban a la velocidad promedio de la
      // vuelta y del informe (barrido 22/9).
      lat: p.lat, lng: p.lng, speed: velocidad.velocidadDe(p.speed),   // null: el aparato no la dio
      cuando: Number(p.timestamp) || ahora,
      // El progreso que estima el cliente, como respaldo para una ruta sin
      // trazado — por HTTP se perdía y la flota quedaba toda en 0 (C12).
      routeProgress: progresoValido(p.routeProgress),
      // Android dice si la posición salió de una app de ubicación simulada
      simulado: p.simulado === true,
      // Y con cuántos metros de error la dio (`accuracy`). null si el APK
      // no la manda (los anteriores al 5): sin dato no se juzga.
      precision: precisionValida(p.precision),
    }))
    .filter(p => p.cuando <= ahora + 120_000 && p.cuando >= ahora - ATRASO_MAXIMO_MS)
    .sort((a, b) => a.cuando - b.cuando);

  if (!buenas.length) {
    // Un reloj ADELANTADO manda todo del futuro y no queda nada: antes era un
    // 400 mudo que la app tiraba sin reintentar, y el chofer quedaba
    // invisible todo el turno sin que nadie le dijera por qué (C5). Se le
    // dice cuánto, para que la app lo muestre.
    const futuras = crudas.map(p => Number(p?.timestamp)).filter(t => Number.isFinite(t) && t > ahora + 120_000);
    if (futuras.length) {
      const adelantoSec = Math.round((Math.min(...futuras) - ahora) / 1000);
      if ((ultimaDescartadaAnotada.get(vehicleId) || 0) < ahora - 60_000) {
        ultimaDescartadaAnotada.set(vehicleId, ahora);
        console.log(`Reloj adelantado: el teléfono de ${vehicleId} manda con la hora ~${adelantoSec} s adelante; se descarta`);
        anotarAnomalia(vehicleId, user.routeId || DEFAULT_ROUTE, user.companyId, 'reloj',
          { valor: -adelantoSec, detalle: `reloj ~${adelantoSec} s adelantado: posiciones descartadas`, cuando: ahora });
      }
      return res.status(400).json({ error: `El reloj del teléfono está ${Math.round(adelantoSec / 60)} min adelantado`, reloj: 'adelantado', adelantoSec });
    }
    return res.status(400).json({ error: 'Ninguna posición utilizable' });
  }

  const prof = profiles.get(user.unitId) || {
    routeId: user.routeId, vehicleId, role: user.role,
    driverName: displayName(user), companyId: user.companyId,
  };
  // Se abre turno igual que con la primera posición por WebSocket: si el
  // chofer solo reporta por HTTP (app en segundo plano toda la mañana) igual
  // trabajó.
  // Con la ruta de la COMBI, como el `identify`: con persona y combi en rutas
  // distintas (datos viejos), el identify abría el turno en una y este POST en
  // la otra — horas partidas y solapadas (repaso de la tanda 9).
  abrirTurnoSiHaceFalta(user.unitId, vehicleId, rutaDeLaCombi(vehicleId, user.routeId || prof.routeId), user.role,
    buenas[0] ? buenas[0].cuando : null);
  quitarDeLaPuerta(user.unitId);

  // Lo que YA se sabía no se procesa dos veces. Con la pantalla apagada la
  // app corta un envío que no vuelve y lo manda de nuevo — y ese envío puede
  // haber llegado igual (la respuesta fue lo que se perdió, no el pedido).
  // Sin este filtro, el lote repetido volvía a pasar por la medición entera,
  // la unidad "volvía tras 0 s sin señal", y una tanda vieja que llegaba
  // después de una fresca la teletransportaba hacia atrás. Una posición más
  // vieja o igual que la que ya se tiene no dice nada nuevo de dónde está la
  // combi; lo único que dice es que al teléfono se lo oye, y eso sí se anota.
  // Sólo cuenta como "ya sabida" una unidad CON posición: al identificarse
  // por WebSocket la unidad nace con la hora de ese momento y sin lat, y
  // contra esa hora el primer lote del teléfono —que trae los últimos diez
  // segundos— quedaba a medias como "ya visto".
  const viva = units.get(vehicleId);
  const conocidaHasta = viva && viva.lat != null && typeof viva.timestamp === 'number' ? viva.timestamp : -Infinity;
  // Y lo tomado ANTES de que el chofer declarara «fuera» no cuenta: se fue.
  // Un lote en vuelo que llega después del «fuera» —con `presencia: 'ruta'`
  // y todo— volvía a dibujar la combi hasta el olvido.
  // Descontando lo que atrase el reloj del teléfono: sus horas vienen
  // corridas, y compararlas crudas contra la hora del «fuera» (que es del
  // servidor) dejaría afuera las primeras posiciones del turno siguiente.
  const salioEn = (salidas.get(vehicleId) || -Infinity) - reloj.sesgoDe(vehicleId, ahora);
  const nuevas = buenas.filter(p => p.cuando > conocidaHasta && p.cuando > salioEn);
  const yaVistas = buenas.length - nuevas.length;
  const deAntesDeSalir = buenas.filter(p => p.cuando <= salioEn).length;

  // Qué tan vieja viene la posición más nueva del lote. Es lo que alimenta la
  // estimación del reloj del teléfono (server/reloj.js), y va ANTES de anotar
  // las posiciones para que la frescura ya la descuente. Se anota en el log
  // la primera vez que el sesgo pasa a ser más que el plazo de «sin señal»:
  // desde ahí se la juzga fresca aunque su hora diga otra cosa.
  const edadMasNueva = ahora - buenas[buenas.length - 1].cuando;
  const sesgoAntes = reloj.sesgoDe(vehicleId, ahora);
  reloj.muestra(vehicleId, { cuando: ahora, edadMs: edadMasNueva });
  const sesgo = reloj.sesgoDe(vehicleId, ahora);
  if (sesgo > SIN_SENAL_MS && sesgoAntes <= SIN_SENAL_MS) {
    console.log(`Reloj atrasado: el teléfono de ${vehicleId} manda con la hora ~${Math.round(sesgo / 1000)} s ` +
      `atrás, sostenido; se lo juzga fresco igual`);
    anotarAnomalia(vehicleId, user.routeId || DEFAULT_ROUTE, user.companyId, 'reloj',
      { valor: Math.round(sesgo / 1000), detalle: `reloj ~${Math.round(sesgo / 1000)} s atrás`, cuando: ahora });
  }
  // Posiciones imposibles (del futuro, o de hace más de 6 h): un reloj muy
  // mal puesto. Una anotación por minuto como mucho, con cuántas fueron.
  if (crudas.length > buenas.length && (ultimaDescartadaAnotada.get(vehicleId) || 0) < ahora - 60_000) {
    ultimaDescartadaAnotada.set(vehicleId, ahora);
    anotarAnomalia(vehicleId, user.routeId || DEFAULT_ROUTE, user.companyId, 'descartadas',
      { valor: crudas.length - buenas.length, detalle: `${crudas.length - buenas.length} posición(es) con hora imposible`, cuando: ahora });
  }

  // La presencia que viaja pegada al lote vale sólo si el lote es posterior
  // al último «fuera»: si no, es la declaración vieja de un envío atrasado.
  if (presenciaDelLote && (nuevas.length || !deAntesDeSalir)) {
    fijarPresencia(vehicleId, rutaDeLaCombi(vehicleId, user.routeId), presenciaDelLote);
  } else if (presenciaDelLote) {
    console.log(`POST /gps ${vehicleId}: presencia '${presenciaDelLote}' ignorada — el lote es anterior a su «fuera»`);
  }

  let routeId = viva ? viva.routeId : null;
  for (const p of nuevas) {
    routeId = anotarPosicion(vehicleId, user.unitId, prof, p, p.cuando);
  }
  // Se lo oyó: el mando sigue siendo suyo
  { const d = duenoDe.get(vehicleId); if (d && d.personId === user.unitId) d.oidoEn = Date.now(); }
  if (!nuevas.length && viva) {
    // Nada nuevo, pero el teléfono habló: que el olvido no lo borre y que el
    // panel vea que sigue mandando.
    viva.oidoEn = Date.now();
    marcarVivo(user.unitId);
    scheduleStateBroadcast(routeId);
  }
  // Se deja rastro sólo cuando el envío no dice dónde está la combi AHORA:
  // repetido, o con la posición más nueva ya vieja. En un turno sano esta
  // línea no aparece; cuando aparece, dice si el teléfono está vaciando
  // atraso, resendiendo lo mismo, o mandando en ventanas.
  if (yaVistas || edadMasNueva - sesgo > SIN_SENAL_MS) {
    console.log(`POST /gps ${vehicleId}: ${buenas.length} posición(es), ${yaVistas} ya vista(s), ` +
      `la más nueva de hace ${Math.round(edadMasNueva / 1000)} s` +
      (sesgo ? ` (reloj atrasado ~${Math.round(sesgo / 1000)} s)` : ''));
  }

  // El pedido de grabación de Despacho (4.5) viaja por esta misma respuesta
  // — el único canal que sobrevive a la pantalla apagada, igual que la
  // brecha. La app confirma con `grabando: true` pegado a sus posiciones y
  // el pedido pasa a 'grabando'; cuando reporta `grabando: false` con el
  // pedido ya confirmado, la grabación terminó (subió por POST /grabacion,
  // que también lo limpia, o el chofer la descartó) y la fila se va. Solo
  // los booleanos explícitos cuentan: un APK viejo no manda el campo y su
  // pedido queda esperando hasta vencerse, no se le inventa un estado.
  let pedirGrabar = false;
  const pedido = pedidoVigente(vehicleId);
  if (pedido) {
    if (pedido.estado === 'pedida') {
      if (req.body?.grabando === true) {
        db.prepare("UPDATE recording_requests SET estado = 'grabando' WHERE vehicleId = ?").run(vehicleId);
        console.log(`La app de ${vehicleId} arrancó la grabación pedida por ${pedido.pedidaPor}`);
      } else {
        pedirGrabar = true;
      }
    } else if (req.body?.grabando === false) {
      borrarPedidoStmt.run(vehicleId);
    }
  }

  // La brecha va de vuelta en la MISMA respuesta. Con la pantalla apagada
  // este POST es el único canal del teléfono (el WebSocket murió con la
  // pantalla), y sin esto la notificación del chofer mostraba la brecha
  // congelada del momento en que bloqueó. Sale del cache del último estado
  // emitido — cero cálculo por pedido — y son ~80 bytes más por respuesta.
  const estado = routeId ? ultimoEstado.get(routeId) : null;
  const g = estado?.gaps?.[vehicleId] || null;
  // Todo el lote volvió como «ya visto» y lo último que entró vino por el
  // OTRO canal, recién: es el caso de arriba (C20). Se dice, y el que manda
  // lo muestra en su diagnóstico en vez de ver ceros sin explicación.
  const despacho = loDeDespacho(req.body?.vistoHasta, user, vehicleId, routeId || user.routeId || DEFAULT_ROUTE);
  const otroCanal = canalDe.get(vehicleId);
  const porOtroAparato = !nuevas.length && yaVistas > 0 &&
    otroCanal && otroCanal.canal === 'ws' && ahora - otroCanal.cuando < 60_000;
  if (nuevas.length) canalDe.set(vehicleId, { canal: 'http', cuando: ahora });
  res.json({
    ok: true, aceptadas: nuevas.length, yaVistas, descartadas: crudas.length - buenas.length, routeId,
    gpsRole: true,
    ...(porOtroAparato ? { motivo: 'Otro aparato tuyo está reportando esta combi, y sus posiciones son más nuevas' } : {}),
    ...(g ? { brecha: { ...g, objetivoMin: estado.targetGapMin ?? null } } : {}),
    ...(pedirGrabar ? { grabar: true } : {}),
    // ¿Ya pisó el trazado? La app lo usa para darse cuenta de que «volvió a
    // ruta solo» tras una ausencia y en realidad se fue a su casa (auditoría
    // 11/11). null: la unidad no está en el mapa.
    enRuta: units.has(vehicleId) ? units.get(vehicleId).enRuta !== false : null,
    ...(despacho ? { despacho } : {}),
  });
});

// ─── ADMINISTRACIÓN (solo Despacho) ──────────────────────────
// Altas, resets de contraseña y bajas de unidades. Todo exige un token
// de sesión con rol dispatch en el header Authorization.

function requireDispatch(req, res, next) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const user = sessionUser(token);
  // Se distingue "no hay sesión" (401) de "esta sesión no alcanza" (403).
  // No es un detalle: el panel trata el 401 como sesión vencida y saca al
  // usuario al login, así que devolver 401 por falta de permisos echaría a
  // un despachador que simplemente pidió algo que no le corresponde.
  if (!user) {
    return res.status(401).json({ error: 'Sesión inválida o expirada' });
  }
  // El gerente y el administrador usan EL MISMO panel (Despacho): el
  // gerente es una cuenta de arriba con más permisos, no otro mundo. Lo que
  // distingue a cada uno se decide endpoint por endpoint con req.esGerente.
  if (user.role !== 'dispatch' && user.role !== 'manager') {
    return res.status(403).json({ error: 'Requiere una cuenta de Despacho o de gerencia' });
  }
  // Sin empresa no se administra nada. No es un caso teórico: es la puerta
  // que quedaría abierta si alguien creara una cuenta a mano en la base, y
  // dejarla cerrada es lo que mantiene el nivel de arriba fuera del login.
  if (!user.companyId || !companyOf(user.companyId)) {
    return res.status(403).json({ error: 'Esta cuenta no está asignada a ninguna empresa' });
  }
  req.dispatchUser = user;
  req.esGerente = user.role === 'manager';
  // Alcance del despachador. Dos bordes, y el de afuera manda:
  //   empresa → nunca se ve ni se toca nada de otra cooperativa
  //   ruta    → dentro de la empresa, un despachador de ruta ve solo la suya
  //             y el supervisor (dispatch sin ruta) ve todas las de su empresa
  req.empresa = user.companyId;
  req.scope = user.routeId || null;
  next();
}

// Solo el supervisor puede crear rutas o tocar otras rutas de su empresa
function requireSupervisor(req, res, next) {
  requireDispatch(req, res, () => {
    if (req.scope) {
      return res.status(403).json({ error: 'Requiere una cuenta supervisora (sin ruta asignada)' });
    }
    next();
  });
}

// Lo que separa al GERENTE del administrador del día: los ACTIVOS de la
// cooperativa. El admin opera lo que existe —gente, turnos, objetivo, el
// mapa—; el gerente decide QUÉ existe: los vehículos con su placa, los
// datos de la empresa, el logo. Es la diferencia entre manejar la flota y
// ser responsable de ella.
function requireGerente(req, res, next) {
  requireDispatch(req, res, () => {
    if (!req.esGerente) {
      return res.status(403).json({ error: 'Esto lo hace la cuenta de gerencia' });
    }
    next();
  });
}

// ¿Puede este despachador operar sobre esta ruta? Primero la empresa, después
// el alcance por ruta. Devuelve null si puede, o { error, msg } si no.
//
// La respuesta cuando la ruta es de otra empresa es la misma que cuando no
// existe: un 404. Distinguirlas serviría para averiguar qué rutas hay en las
// otras cooperativas probando códigos.
function vetoDeRuta(req, routeId) {
  if (!rutaDeEmpresa(routeId, req.empresa)) {
    return { error: 404, msg: 'Esa ruta no existe' };
  }
  if (req.scope && req.scope !== routeId) {
    return { error: 403, msg: 'Esa ruta no es tuya' };
  }
  return null;
}

// La ruta sobre la que va a operar: el supervisor puede elegir entre las de
// su empresa, un despachador de ruta siempre trabaja sobre la suya.
function rutaObjetivo(req) {
  if (req.scope) return req.scope;
  const pedida = String(req.body?.routeId || req.query?.routeId || '').trim();
  if (pedida && rutaDeEmpresa(pedida, req.empresa)) return pedida;
  const rs = routesOfCompany(req.empresa);
  return rs[0] ? rs[0].routeId : null;
}

// ─── LA MARCA DE LA COOPERATIVA ──────────────────────────────
//
// Suena a decoración y no lo es. Este sistema atiende a VARIAS cooperativas a
// la vez, y hasta ahora la única señal de a cuál pertenecía una pantalla era
// el nombre en un rincón. Un chofer que abre la app y ve la marca de otra
// cooperativa —o ninguna— no sabe si se equivocó de cuenta ni a quién
// reclamarle.
//
// Va en su propio endpoint y NO adentro del login por dos razones: se puede
// pedir de nuevo sin volver a entrar (Despacho lo cambia y las pantallas lo
// ven), y no infla cada login con ~100 kB de imagen.
app.get('/marca', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const user = sessionUser(token);
  if (!user) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  const empresa = companyOf(user.companyId);
  // Con el teléfono de la central: si la gerencia lo cambió, la app lo
  // actualiza sin volver a entrar
  res.json({ marca: { ...marca.marcaDe(empresa), central: (empresa && empresa.telefonoCentral) || null,
    serenazgo: (empresa && empresa.telefonoSerenazgo) || null } });
});

// Cambiarlo es cosa del GERENTE, no del chofer ni del administrador del
// día: el logo es la identidad de la empresa, un activo más.
//
// OJO: la cooperativa sale de LA SESIÓN y no del cuerpo. Si viniera en el
// cuerpo, cualquier cuenta podría pisarle el logo a la cooperativa de al
// lado mandando el id ajeno. Está cubierto en la suite `marca`.
app.put('/admin/company/logo', requireGerente, (req, res) => {
  // El logo es de LA COOPERATIVA ENTERA: viaja por `GET /marca` a todas las
  // pantallas de todas sus rutas. Faltaba el mismo corte que ya tiene el
  // endpoint de los datos de la empresa acá abajo, así que una gerencia atada
  // a una ruta podía cambiarle —o borrarle— la marca a las demás. No cruza de
  // cooperativa; cruza de ruta adentro de una, y no debería.
  if (req.scope) {
    return res.status(403).json({ error: 'El logo lo cambia la gerencia de toda la empresa' });
  }
  const crudo = req.body?.logo;
  // Sacarlo tiene que ser posible: un logo mal subido no puede quedar pegado
  // hasta que alguien toque la base a mano.
  if (crudo === null || crudo === '') {
    db.prepare('UPDATE companies SET logo = NULL WHERE companyId = ?').run(req.empresa);
    // Auditado como cualquier otra edición de la empresa: era el único cambio
    // de este nivel que no dejaba rastro de quién lo hizo.
    audit(req.dispatchUser.unitId, 'logo', req.empresa, 'quitado', null);
    return res.json({ ok: true, logo: null });
  }
  const logo = marca.logoValido(crudo);
  if (!logo) return res.status(400).json({ error: marca.motivoRechazo(crudo) });
  db.prepare('UPDATE companies SET logo = ? WHERE companyId = ?').run(logo, req.empresa);
  audit(req.dispatchUser.unitId, 'logo', req.empresa, 'cambiado', null);
  res.json({ ok: true, logo });
});

// ─── LA EMPRESA ──────────────────────────────────────────────
// Cada cooperativa ve y corrige SUS datos. Crear una empresa nueva no está
// acá a propósito: eso lo hace el nivel de arriba con `empresa.js`, desde el
// servidor. Si el alta de empresas fuera un endpoint más, cualquier cuenta
// de despacho comprometida podría fabricarse una cooperativa entera.
app.get('/admin/company', requireDispatch, (req, res) => {
  const c = companyOf(req.empresa);
  if (!c) return res.status(404).json({ error: 'Esa empresa no existe' });
  const rutas = routesOfCompany(req.empresa);
  res.json({
    empresa: {
      companyId: c.companyId, name: c.name, ruc: c.ruc, contacto: c.contacto,
      telefonoCentral: c.telefonoCentral || null,
      telefonoSerenazgo: c.telefonoSerenazgo || null,
      activa: !!c.activa, createdAt: c.createdAt,
    },
    // El tamaño de la cooperativa, que es lo que se mira al facturar
    resumen: {
      rutas: rutas.length,
      vehiculos: db.prepare('SELECT COUNT(*) AS c FROM vehicles WHERE companyId = ?').get(req.empresa).c,
      // Igual que en el nivel de arriba: personas es la gente de las combis;
      // Despacho y gerencia se cuentan aparte porque son otra cosa.
      personas: db.prepare("SELECT COUNT(*) AS c FROM users WHERE companyId = ? AND role NOT IN ('dispatch', 'manager')").get(req.empresa).c,
      despacho: db.prepare("SELECT COUNT(*) AS c FROM users WHERE companyId = ? AND role = 'dispatch'").get(req.empresa).c,
      gerencia: db.prepare("SELECT COUNT(*) AS c FROM users WHERE companyId = ? AND role = 'manager'").get(req.empresa).c,
      enLinea: rutas.reduce((n, r) => n + ((unitsByRoute.get(r.routeId)?.size) || 0), 0),
    },
    // Los datos de la empresa los corrige el gerente sin ruta acotada: son
    // de la cooperativa entera, no de una ruta ni del turno de hoy.
    puedeEditar: req.esGerente && !req.scope,
  });
});

// Corregir los datos de la propia empresa. El código (companyId) no se toca:
// cuelga de él todo lo demás, y renombrarlo sería mover la cooperativa entera.
app.post('/admin/company', requireGerente, (req, res) => {
  if (req.scope) {
    return res.status(403).json({ error: 'Estos datos los corrige la gerencia de toda la empresa' });
  }
  const c = companyOf(req.empresa);
  if (!c) return res.status(404).json({ error: 'Esa empresa no existe' });
  const name = String(req.body?.name || '').trim().slice(0, 80);
  if (!name) return res.status(400).json({ error: 'El nombre de la empresa es obligatorio' });
  const ruc = String(req.body?.ruc || '').trim().slice(0, 20) || null;
  const contacto = String(req.body?.contacto || '').trim().slice(0, 80) || null;
  const tel = telefonoValido(req.body?.telefonoCentral);
  if (tel.error) return res.status(400).json({ error: tel.error });
  const telefonoCentral = tel.sinCambio ? (c.telefonoCentral || null) : tel.telefono;
  const ser = telefonoValido(req.body?.telefonoSerenazgo, 'El teléfono del serenazgo');
  if (ser.error) return res.status(400).json({ error: ser.error });
  const telefonoSerenazgo = ser.sinCambio ? (c.telefonoSerenazgo || null) : ser.telefono;
  db.prepare('UPDATE companies SET name = ?, ruc = ?, contacto = ?, telefonoCentral = ?, telefonoSerenazgo = ? WHERE companyId = ?')
    .run(name, ruc, contacto, telefonoCentral, telefonoSerenazgo, req.empresa);
  audit(req.dispatchUser.unitId, 'editar_empresa', req.empresa,
    name + (telefonoCentral !== (c.telefonoCentral || null) ? ` · central: ${telefonoCentral || 'sin teléfono'}` : '')
         + (telefonoSerenazgo !== (c.telefonoSerenazgo || null) ? ` · serenazgo: ${telefonoSerenazgo || 'sin teléfono'}` : ''), null, req.empresa);
  res.json({ ok: true, empresa: { companyId: c.companyId, name, ruc, contacto, telefonoCentral, telefonoSerenazgo } });
});

// ─── VELOCIDAD Y CAJA NEGRA (22/12) ──────────────────────────
// De la gerencia de TODA la cooperativa: Despacho no la prende, no la ve y no
// la baja. Los excesos de cada chofer tampoco se muestran acá: son de él, en
// su Perfil. Lo que la cooperativa puede bajar es lo congelado, y cada
// descarga queda en la Actividad.
function requireGerenciaEntera(req, res, next) {
  requireGerente(req, res, () => {
    if (req.scope) return res.status(403).json({ error: 'Esto lo ve la gerencia de toda la empresa' });
    next();
  });
}
app.get('/admin/caja', requireGerenciaEntera, (req, res) => {
  const c = companyOf(req.empresa);
  if (!c) return res.status(404).json({ error: 'Esa empresa no existe' });
  const g = db.prepare(`SELECT COUNT(*) choferes, SUM(CASE WHEN consentimientoCaja = 1 AND consentimientoVersion >= ? THEN 1 ELSE 0 END) firmaron
                        FROM users WHERE companyId = ? AND role = 'driver'`).get(CAJA_DESDE_VERSION, req.empresa);
  res.json({
    activa: !!c.cajaNegra, limiteKmh: c.limiteKmh, choferes: g.choferes, firmaron: g.firmaron || 0,
    horas: velocidad.DETALLE_MS / 3600_000, antesMin: velocidad.ANTES_MS / 60_000, despuesMin: velocidad.DESPUES_MS / 60_000,
    combis: db.prepare('SELECT vehicleId FROM vehicles WHERE companyId = ? ORDER BY vehicleId').all(req.empresa).map(v => v.vehicleId),
    cajas: db.prepare(`SELECT c.id, c.vehicleId, c.motivo, c.cuando, c.desde, c.hasta, c.creadaPor, c.guardarHasta, c.selladaEn, c.huella,
                              (SELECT COUNT(*) FROM cajas_puntos p WHERE p.cajaId = c.id) puntos
                       FROM cajas c WHERE c.companyId = ? ORDER BY c.cuando DESC LIMIT 200`).all(req.empresa)
      .map(x => ({ ...x, accidente: x.guardarHasta - x.cuando > (velocidad.GUARDA_SOS_DIAS + 30) * 86400_000 })),
  });
});
app.post('/admin/caja', requireGerenciaEntera, (req, res) => {
  const c = companyOf(req.empresa);
  if (!c) return res.status(404).json({ error: 'Esa empresa no existe' });
  const activa = req.body?.activa === undefined ? !!c.cajaNegra : req.body.activa === true;
  const limite = req.body?.limiteKmh === undefined ? c.limiteKmh : Number(req.body.limiteKmh);
  if (!Number.isInteger(limite) || limite < 20 || limite > 100) {
    return res.status(400).json({ error: 'El límite va entre 20 y 100 km/h' });
  }
  db.prepare('UPDATE companies SET cajaNegra = ?, limiteKmh = ? WHERE companyId = ?').run(activa ? 1 : 0, limite, req.empresa);
  if (activa !== !!c.cajaNegra || limite !== c.limiteKmh) {
    audit(req.dispatchUser.unitId, 'caja_config', req.empresa, `${activa ? 'prendida' : 'apagada'} · límite ${limite} km/h`, null, req.empresa);
  }
  res.json({ ok: true, activa, limiteKmh: limite });
});
// El accidente en el que nadie llegó a deslizar el SOS
app.post('/admin/cajas', requireGerenciaEntera, (req, res) => {
  const vehicleId = idLimpio(req.body?.vehicleId), cuando = Number(req.body?.cuando), ahora = Date.now();
  const v = vehicleOf(vehicleId);
  if (!v || v.companyId !== req.empresa) return res.status(404).json({ error: 'Esa combi no existe' });
  if (!Number.isFinite(cuando) || cuando > ahora || cuando < ahora - velocidad.DETALLE_MS) {
    return res.status(400).json({ error: 'La hora tiene que ser de las últimas 72 horas: lo anterior ya se borró' });
  }
  const motivo = String(req.body?.motivo || '').trim().slice(0, 200);
  if (!motivo) return res.status(400).json({ error: 'Escribe el motivo: queda anotado y no se puede cambiar' });
  const id = caja.congelar({ companyId: req.empresa, vehicleId, routeId: v.routeId || null, motivo, cuando, por: req.dispatchUser.unitId, accidente: true });
  audit(req.dispatchUser.unitId, 'caja_congelada', vehicleId, `caja ${id} · ${fechaHora(cuando)} · ${motivo}`, null, req.empresa);
  res.json({ ok: true, id });
});
function cajaPropia(req, res) {
  const c = db.prepare('SELECT * FROM cajas WHERE id = ? AND companyId = ?').get(Number(req.params.id) || -1, req.empresa);
  if (!c) res.status(404).json({ error: 'Esa caja no existe' });
  return c;
}
app.post('/admin/cajas/:id/accidente', requireGerenciaEntera, (req, res) => {
  const c = cajaPropia(req, res);
  if (!c) return;
  caja.esAccidente(c.id);
  audit(req.dispatchUser.unitId, 'caja_accidente', c.vehicleId, `caja ${c.id}: se guarda cinco años`, null, req.empresa);
  res.json({ ok: true });
});
app.get('/admin/cajas/:id.csv', requireGerenciaEntera, (req, res) => {
  const c = cajaPropia(req, res);
  if (!c) return;
  const puntos = db.prepare('SELECT * FROM cajas_puntos WHERE cajaId = ? ORDER BY cuando').all(c.id);
  const lineas = [
    ['Caja negra', c.id], ['Empresa', companyOf(req.empresa)?.name || req.empresa], ['Combi', c.vehicleId],
    ['Motivo', c.motivo], ['Hora del hecho', fechaHora(c.cuando)], ['Periodo', `${fechaHora(c.desde)} a ${fechaHora(c.hasta)}`],
    ['Congelada', fechaHora(c.creadaEn), 'por', c.creadaPor], ['Horas en', husoDelServidor(c.cuando)],
    ['Huella SHA-256', c.huella || 'todavía abierta: se sella 30 minutos después del periodo'],
    ...(c.huella ? [['¿Está como se selló?', caja.huellaDe(c.id) === c.huella ? 'sí' : 'NO: cambió después del sello']] : []),
    ['Qué es', 'Lo que midió el GPS del teléfono, con su margen de error. No dice de quién fue la culpa.'],
    ['Velocidad vacía', 'el teléfono no la dio: no quiere decir que la combi estuviera detenida'],
    ['Bajada', fechaHora(Date.now()), 'por', req.dispatchUser.unitId], [],
    ['Hora', 'Latitud', 'Longitud', 'Velocidad (km/h)', 'Error del GPS (m)', 'Teléfono de', 'GPS dudoso'],
    ...puntos.map(p => [fechaHora(p.cuando), p.lat, p.lng, p.kmh == null ? '' : Math.round(p.kmh), p.precision, p.personId, p.dudosa ? 'sí' : '']),
  ];
  audit(req.dispatchUser.unitId, 'caja_bajada', c.vehicleId, `caja ${c.id} · ${puntos.length} posiciones`, null, req.empresa);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="caja-negra-${c.id}.csv"`);
  res.send('\ufeff' + lineas.map(csvLinea).join('\r\n'));
});

// ─── RUTAS (alta y listado) ──────────────────────────────────
app.get('/admin/routes', requireDispatch, (req, res) => {
  // Cuántos choferes tiene cada ruta, en UNA consulta y no en una por ruta.
  //
  // Estaba adentro del `.map()` de abajo, o sea una consulta por cada ruta de
  // la cooperativa, y `users` no tiene ningún índice: cada una recorría la
  // tabla entera. Rutas × personas, y las dos crecen con la flota — de las
  // lecturas del panel era la que peor crecía después de los turnos, y ésta se
  // abre todo el tiempo. Medido a 5000 unidades: 8 ms el N+1, **1 ms** la
  // agrupada. No hace falta índice: agrupar ya lo arregla, y un índice sobre
  // `users` costaría disco para siempre a cambio de este único milisegundo.
  const choferesPorRuta = new Map(db.prepare(`
    SELECT routeId, COUNT(*) AS c FROM users
    WHERE role = 'driver' AND routeId IN ${RUTAS_DE_LA_EMPRESA}
    GROUP BY routeId
  `).all({ empresa: req.empresa }).map(f => [f.routeId, f.c]));

  const rutas = routesOfCompany(req.empresa)
    .filter(r => !req.scope || r.routeId === req.scope)
    .map(r => {
      const geo = geometriaDe(r.routeId);
      const objetivo = objetivoDe(r.routeId);
      return {
        ...r,
        objetivo,
        unidades: choferesPorRuta.get(r.routeId) || 0,
        enLinea: (unitsByRoute.get(r.routeId)?.size) || 0,
        // Recorrido cargado: cuántos puntos por tramo y cuántos metros
        puntos: geo ? geo.ida.puntos.length + (geo.vuelta ? geo.vuelta.puntos.length : 0) : 0,
        tieneVuelta: !!(geo && geo.vuelta),
        largoM: geo ? Math.round(geo.largoTotalM) : 0,
        // Con qué variante está midiendo y cuáles tiene guardadas. La lista
        // va acá y no en un pedido aparte porque son dos o tres filas por
        // ruta: pedirlas por separado sería un viaje de más por nada.
        variante: varianteActiva(r.routeId).name,
        variantes: variantesDe(r.routeId).map(v => ({
          variantId: v.variantId, name: v.name, activa: !!v.activa,
          puntos: v.puntos, desde: v.desde, hasta: v.hasta,
        })),
      };
    });
  const empresa = companyOf(req.empresa);
  res.json({
    routes: rutas,
    supervisor: !req.scope,
    empresa: empresa ? { companyId: empresa.companyId, name: empresa.name } : null,
  });
});

// CREAR UNA RUTA NO ESTÁ ACÁ, y es a propósito.
//
// Antes Despacho podía crear rutas — quedó de cuando este era el único panel
// que existía. Con el nivel de arriba ya hecho quedaba incoherente: Despacho
// no puede crear una VARIANTE de un recorrido (eso es cartografía, la
// dibujamos nosotros) pero podía crear una ruta entera, que es un acto
// bastante más grande. Además la ruta es la unidad por la que se cuenta y se
// factura una cooperativa.
//
// Así que la línea quedó donde tiene sentido: **la estructura la definimos
// nosotros, la operación del día es de ellos.** Despacho administra a su
// gente, su flota, los objetivos, los turnos, los desvíos, los informes y
// elige con qué trazado se mide. Lo que no hace es inventarse rutas.
//
// El alta vive en el panel del creador (`creador.js`) y en la consola
// (`empresa.js`), las dos sobre la misma función: `cooperativas.altaRuta`.

// Objetivo de brecha: prenderlo/apagarlo y fijar el valor manual, que es a
// la vez el respaldo del automático (arranque en frío, o pocas vueltas).
app.post('/admin/routes/:routeId/target', requireDispatch, (req, res) => {
  const routeId = String(req.params.routeId);
  const veto = vetoDeRuta(req, routeId);
  if (veto) return res.status(veto.error).json({ error: veto.msg });
  const ruta = routeOf(routeId);

  const auto = req.body?.auto === undefined ? ruta.autoTarget : (req.body.auto ? 1 : 0);
  let manual = ruta.targetGapMin;
  if (req.body?.targetGapMin !== undefined) {
    const v = Number(req.body.targetGapMin);
    if (!Number.isFinite(v) || v < OBJETIVO_MIN || v > OBJETIVO_MAX) {
      return res.status(400).json({ error: `El objetivo manual va entre ${OBJETIVO_MIN} y ${OBJETIVO_MAX} minutos` });
    }
    manual = v;
  }

  db.prepare('UPDATE routes SET autoTarget = ?, targetGapMin = ? WHERE routeId = ?')
    .run(auto, manual, routeId);
  objetivoCache.delete(routeId);   // que se recalcule ya, sin esperar el minuto

  const vigente = objetivoDe(routeId);
  audit(req.dispatchUser.unitId, 'objetivo', routeId,
    auto ? `automático (vigente ${vigente.min} min)` : `manual ${manual} min`, routeId);
  scheduleStateBroadcast(routeId, true);
  res.json({ ok: true, auto: !!auto, targetGapMin: manual, vigente });
});

// ─── VARIANTES DEL RECORRIDO ─────────────────────────────────
// Despacho ELIGE entre las variantes cargadas; quién las crea es otra cosa
// (ver el panel del creador). Activar una es operación del día: se hace
// cuando empieza la obra y se deshace cuando termina.

// Todo lo que hay que rehacer cuando una ruta cambia de trazado.
// Cambió la geometría con la que se mide una ruta —otra variante, o el
// mismo trazado redibujado—: lo que se venía midiendo contra la anterior no
// significa nada y se descarta. Devuelve cuántas vueltas en curso se tiraron.
// Lo llaman `aplicarCambioDeVariante` y `guardarRecorrido` cuando se toca la
// activa: antes sólo el primero, y corregir el trazado a mitad de la mañana
// cerraba vueltas medidas contra dos geometrías (REVISION-2026-09-10.md, L3).
function descartarMedicionesDe(routeId) {
  // Las vueltas en curso se venían midiendo sobre el trazado anterior: su
  // progreso quedó corrido y la que se cierre ahora sería una mezcla de dos
  // geometrías. Se descartan y se arranca de nuevo — perder una vuelta es
  // mejor que guardar una medida que no significa nada.
  let descartadas = 0;
  for (const [vehicleId, unidad] of units) {
    if (unidad.routeId === routeId && lapState.delete(vehicleId)) descartadas++;
    // El tramo en curso se descarta SIN guardarlo, al revés que cuando el
    // chofer se baja: ahí la media vuelta estaba bien medida y sólo faltaba
    // la otra mitad; acá cambió contra qué se la medía a mitad de camino, y
    // de ésa no se puede afirmar ni que se completó.
    if (unidad.routeId === routeId) tramoState.delete(vehicleId);
  }

  // El estado de desvío también: lo que estaba fuera con el trazado viejo
  // puede estar adentro del nuevo, y al revés. El episodio abierto se cierra
  // marcado como 'trazado' — de esos no se puede afirmar cuánto duró el
  // desvío, porque a mitad de camino cambió contra qué se lo medía.
  for (const [vehicleId, unidad] of units) {
    if (unidad.routeId !== routeId) continue;
    olvidarDesvio(vehicleId, 'trazado'); olvidarParada(vehicleId, 'trazado'); cerrarHueco(vehicleId, 'trazado');
    // Y las marcas que la unidad lleva en el estado, que eran contra el
    // trazado viejo: hasta la próxima posición seguían diciendo «fuera de
    // ruta» y «parada» en el mapa.
    if (unidad.fueraDeRuta || unidad.parado || unidad.trafico) {
      ponerUnidad(vehicleId, { ...unidad, fueraDeRuta: false, fueraDesde: null, parado: false, paradoDesde: null, trafico: false, traficoDesde: null });
    }
  }

  // El objetivo automático se recalcula solo con las vueltas de ESTA
  // geometría, que al principio son cero: vuelve al valor manual hasta juntar
  // historial nuevo. Es lo correcto — un trazado más largo tarda más.
  objetivoCache.delete(routeId);
  return descartadas;
}

function aplicarCambioDeVariante(routeId, nueva, anterior, quien, motivo) {
  geometrias.delete(routeId);
  cargarGeometria(routeId);
  const descartadas = descartarMedicionesDe(routeId);

  const msg = mensajeGeometria(routeId);
  for (const [ws, mirando] of watching) {
    if (mirando === routeId && ws.readyState === 1) { try { ws.send(msg); } catch {} }
  }
  scheduleStateBroadcast(routeId, true);

  const detalle = `${anterior ? anterior.name + ' → ' : ''}${nueva.name}` +
    (descartadas ? ` · ${descartadas} vuelta(s) en curso descartada(s)` : '') +
    (motivo ? ` · ${motivo}` : '');
  audit(quien, 'variante', routeId, detalle, routeId);
  console.log(`Ruta ${routeId}: ahora mide con "${nueva.name}"`);
  return descartadas;
}

// La mano manda sobre el reloj. Si alguien activó una variante A MANO, la
// vigencia automática no se la pisa por el resto del DÍA: el domingo que la
// ruta de domingo no corre (procesión, calle cerrada), Despacho activa la
// de siempre y eso tiene que sostenerse — sin esta pausa, el revisor de
// vigencias la revertía al minuto, descartando las vueltas en curso en cada
// ida y vuelta. A medianoche el día nuevo vuelve a decidir. Vivía sólo en
// memoria —«un reinicio vuelve a la regla programada»—, pero eso es
// justamente lo que tira las vueltas: un deploy a media mañana revertía la
// variante que Despacho había puesto y descartaba la vuelta de cada combi.
// Desde 0.12 sobrevive a un reinicio con el resto de la memoria caliente;
// a medianoche vence igual.
const vigenciaEnPausa = new Map();   // routeId → hasta cuándo (fin del día local)

function finDeDiaLocal() {
  const d = new Date();
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

function activarVariante(routeId, variantId, quien, motivo) {
  const v = db.prepare('SELECT * FROM route_variants WHERE variantId = ? AND routeId = ?')
    .get(variantId, routeId);
  if (!v) return { error: 404, msg: 'Esa variante no existe' };
  // La pausa se anota aunque la variante ya esté activa: reactivar la que
  // está es la forma de decir "quédate con ésta hoy".
  if (quien !== 'sistema') vigenciaEnPausa.set(routeId, finDeDiaLocal());
  const anterior = varianteActiva(routeId);
  if (anterior.variantId === v.variantId) return { ok: true, variante: v, sinCambios: true };

  db.transaction(() => {
    db.prepare('UPDATE route_variants SET activa = 0 WHERE routeId = ?').run(routeId);
    db.prepare('UPDATE route_variants SET activa = 1 WHERE variantId = ?').run(v.variantId);
  })();

  const descartadas = aplicarCambioDeVariante(routeId, v, anterior, quien, motivo);
  return { ok: true, variante: v, descartadas };
}

// La vigencia programada: una variante por obra tiene fecha de fin, y
// acordarse de desactivarla el día justo no es un plan. Se revisa cada
// minuto — no hace falta más fino, esto se mide en días.
//
// La regla es simple y se resuelve sola: si hay una variante vigente por
// fecha O por día de la semana ("los domingos"), esa manda; si la vigente
// se venció, vuelve la base. Nunca se apaga una ruta: si nada aplica,
// queda la variante base. El cambio de día se agarra en el minuto después
// de medianoche — antes de que salga la primera combi, así el descarte de
// vueltas en curso no descarta nada.
let avisoHusoDado = false;
// Al arrancar, siempre: los informes, «hoy» y los días de la tendencia se
// cortan con la hora LOCAL del servidor. En UTC, el día del gerente empieza
// a las 19:00 de Perú (REVISION-2026-09-10.md, E14). No frena nada.
if (new Date().getTimezoneOffset() === 0) {
  console.warn('TZ: el servidor corre en UTC. Pon TZ=America/Lima en las variables del despliegue: ' +
    'sin eso «hoy», los días de la tendencia y las horas de los CSV van con cinco horas de corrimiento.');
}
function revisarVigencias() {
  const ahora = Date.now();
  // Día 0-6 en hora LOCAL del servidor (ver la nota sobre TZ en la columna)
  const hoy = String(new Date().getDay());
  // La trampa clásica: el contenedor corre en UTC y nadie lo notó. Con
  // vigencia semanal cargada eso significa que "domingo" empieza el sábado
  // a las 19:00 de Perú. Se avisa una vez, fuerte, y no se frena nada.
  if (!avisoHusoDado && new Date().getTimezoneOffset() === 0 &&
      db.prepare('SELECT COUNT(*) AS c FROM route_variants WHERE dias IS NOT NULL').get().c > 0) {
    avisoHusoDado = true;
    console.warn('──────────────────────────────────────────────────────────');
    console.warn('Hay variantes con vigencia SEMANAL y el servidor corre en UTC:');
    console.warn('"domingo" va a empezar el sábado a las 19:00 hora de Perú.');
    console.warn('Pon TZ=America/Lima en las variables del despliegue.');
    console.warn('──────────────────────────────────────────────────────────');
  }
  // Fechas y días COMPONEN, no compiten: con días, la variante rige esos
  // días (acotados al rango si además hay fechas — "los domingos hasta fin
  // de la obra"); sin días, rige el rango entero, que es la obra clásica.
  // Con OR, "los domingos de octubre" habría regido TODOS los días de
  // octubre y además todos los domingos para siempre.
  const enFecha = v => (!v.desde || v.desde <= ahora) && (!v.hasta || v.hasta > ahora);
  const porDia = v => !!v.dias && String(v.dias).split(',').includes(hoy);
  const rige = v => v.dias ? (porDia(v) && enFecha(v)) : ((v.desde || v.hasta) && enFecha(v));
  for (const ruta of allRoutes()) {
    // La mano manda: si hoy alguien eligió a mano, el reloj no opina hasta
    // mañana. Las pausas vencidas se limpian acá mismo.
    const pausa = vigenciaEnPausa.get(ruta.routeId);
    if (pausa) {
      if (pausa > ahora) continue;
      vigenciaEnPausa.delete(ruta.routeId);
    }
    const variantes = variantesDe(ruta.routeId);
    if (variantes.length < 2) continue;
    const activa = variantes.find(v => v.activa);

    // La programada que corresponde a hoy. Si hay varias solapadas gana la
    // más nueva: es la que se cargó sabiendo de las anteriores.
    const vigente = variantes
      .filter(rige)
      .sort((a, b) => b.variantId - a.variantId)[0];

    const destino = vigente
      || variantes.find(v => !v.desde && !v.hasta && !v.dias)
      || variantes[0];
    if (destino && activa && destino.variantId !== activa.variantId) {
      activarVariante(ruta.routeId, destino.variantId, 'sistema',
        vigente ? (vigente.dias ? 'por día de la semana' : 'por vigencia programada')
                : 'venció la vigencia');
    }
  }
}
// El intervalo sale de una variable SOLO para que la suite pueda apurarlo:
// en producción es el minuto de siempre.
setInterval(revisarVigencias, Number(process.env.VIGENCIAS_MS) || 60_000);
// La primera revisión NO va acá sino al final, cuando el servidor ya
// escucha: activar una variante toca cachés y clientes que se definen más
// abajo en este archivo, y llamarla mientras el módulo todavía se está
// evaluando tumbaba el arranque.

app.get('/admin/routes/:routeId/variantes', requireDispatch, (req, res) => {
  const routeId = String(req.params.routeId);
  const veto = vetoDeRuta(req, routeId);
  if (veto) return res.status(veto.error).json({ error: veto.msg });
  varianteActiva(routeId);   // se asegura de que haya una, y de que esté activa
  res.json({ routeId, variantes: variantesDe(routeId) });
});

// Elegir con cuál se mide. Es lo único que Despacho decide sobre variantes:
// crearlas y dibujarlas es cartografía, no operación del día.
app.post('/admin/routes/:routeId/variantes/:variantId/activar', requireDispatch, (req, res) => {
  const routeId = String(req.params.routeId);
  const veto = vetoDeRuta(req, routeId);
  if (veto) return res.status(veto.error).json({ error: veto.msg });
  const r = activarVariante(routeId, Number(req.params.variantId), req.dispatchUser.unitId);
  if (r.error) return res.status(r.error).json({ error: r.msg });
  res.json({ ok: true, variante: r.variante, descartadas: r.descartadas || 0 });
});

// ─── RECORRIDO DE LA RUTA (puntos GPS) ───────────────────────
// Los puntos son de UNA variante. Sin `?variantId=` se trabaja sobre la
// activa, que es lo que hacía antes de que existieran las variantes.
function varianteObjetivo(req, routeId) {
  const pedida = Number(req.query?.variantId ?? req.body?.variantId);
  if (!Number.isFinite(pedida)) return varianteActiva(routeId);
  return db.prepare('SELECT * FROM route_variants WHERE variantId = ? AND routeId = ?')
    .get(pedida, routeId) || null;
}

app.get('/admin/routes/:routeId/points', requireDispatch, (req, res) => {
  const routeId = String(req.params.routeId);
  const veto = vetoDeRuta(req, routeId);
  if (veto) return res.status(veto.error).json({ error: veto.msg });
  const variante = varianteObjetivo(req, routeId);
  if (!variante) return res.status(404).json({ error: 'Esa variante no existe' });

  const ida = puntosDeVariante(variante.variantId, 'ida');
  const vuelta = puntosDeVariante(variante.variantId, 'vuelta');
  // El largo se calcula sobre lo pedido, que puede no ser la variante activa
  const tIda = armarTramo(ida), tVuelta = armarTramo(vuelta);
  res.json({
    routeId,
    variante: { variantId: variante.variantId, name: variante.name, activa: !!variante.activa },
    tramos: { ida, vuelta },
    largoM: tIda ? Math.round(tIda.largoM + (tVuelta ? tVuelta.largoM : 0)) : 0,
  });
});

// Las versiones guardadas del recorrido de una variante (H37): la más nueva
// primero, que es la que está guardada ahora. Sin los puntos: la lista es
// liviana, y los puntos se piden al elegir una.
app.get('/admin/routes/:routeId/versiones', requireDispatch, (req, res) => {
  const routeId = String(req.params.routeId);
  const veto = vetoDeRuta(req, routeId);
  if (veto) return res.status(veto.error).json({ error: veto.msg });
  const variante = varianteObjetivo(req, routeId);
  if (!variante) return res.status(404).json({ error: 'Esa variante no existe' });
  const filas = db.prepare(`
    SELECT v.versionId, v.savedAt, v.savedBy, u.name AS nombre, v.ida, v.vuelta, v.largoIdaM, v.largoVueltaM
    FROM route_point_versions v LEFT JOIN users u ON u.unitId = v.savedBy
    WHERE v.variantId = ? ORDER BY v.versionId DESC`).all(variante.variantId);
  res.json({
    variante: { variantId: variante.variantId, name: variante.name },
    versiones: filas.map((f, i) => ({
      versionId: f.versionId, savedAt: f.savedAt,
      quien: f.savedBy ? (f.nombre || f.savedBy) : null,
      puntosIda: JSON.parse(f.ida).length, puntosVuelta: JSON.parse(f.vuelta).length,
      largoIdaM: f.largoIdaM, largoVueltaM: f.largoVueltaM,
      actual: i === 0,
    })),
  });
});

app.get('/admin/routes/:routeId/versiones/:versionId', requireDispatch, (req, res) => {
  const routeId = String(req.params.routeId);
  const veto = vetoDeRuta(req, routeId);
  if (veto) return res.status(veto.error).json({ error: veto.msg });
  const f = db.prepare('SELECT * FROM route_point_versions WHERE versionId = ? AND routeId = ?')
    .get(Number(req.params.versionId), routeId);
  if (!f) return res.status(404).json({ error: 'Esa versión ya no está' });
  const comoPuntos = (txt) => JSON.parse(txt).map(([lat, lng]) => ({ lat, lng }));
  res.json({ versionId: f.versionId, variantId: f.variantId, savedAt: f.savedAt,
             tramos: { ida: comoPuntos(f.ida), vuelta: comoPuntos(f.vuelta) } });
});

// Guarda el recorrido completo de una vez: llega la lista entera de puntos y
// reemplaza la anterior. Es más simple y más seguro que editar punto por
// punto — el panel manda lo que quedó dibujado en el mapa.
// Guardar el recorrido de una variante, DE PUNTA A PUNTA: validación,
// escritura transaccional, recarga de la geometría viva y aviso a los mapas.
// Es una función y no código del handler porque la usan DOS niveles — el
// panel de Despacho y el del creador — y dos copias de esto es una que se
// queda atrás justo en lo que recalcula todas las brechas de una ruta.
//
// Devuelve { error, status } o el resultado. `quien` es solo para el diario.
// Una versión del recorrido de una variante (H37). Se llama dentro de la
// transacción del guardado: si la escritura falla, tampoco queda la versión.
function anotarVersion(routeId, variantId, tramos, quien, cuando) {
  const comoLista = (pts) => JSON.stringify(pts.map(p => [p.lat, p.lng]));
  const largo = (pts) => { const t = armarTramo(pts); return t ? Math.round(t.largoM) : 0; };
  db.prepare(`INSERT INTO route_point_versions (variantId, routeId, savedAt, savedBy, ida, vuelta, largoIdaM, largoVueltaM)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(variantId, routeId, cuando, quien, comoLista(tramos.ida), comoLista(tramos.vuelta), largo(tramos.ida), largo(tramos.vuelta));
  db.prepare(`DELETE FROM route_point_versions WHERE variantId = ? AND versionId NOT IN
              (SELECT versionId FROM route_point_versions WHERE variantId = ? ORDER BY versionId DESC LIMIT ?)`)
    .run(variantId, variantId, VERSIONES_POR_VARIANTE);
}

function guardarRecorrido(routeId, variante, cuerpoCrudo, quien) {
  // Llegan los dos tramos. Se acepta también una lista suelta, que se toma
  // como la ida (así no se rompe nada que mande el formato viejo).
  const cuerpo = Array.isArray(cuerpoCrudo?.points)
    ? { ida: cuerpoCrudo.points, vuelta: [] }
    : (cuerpoCrudo?.tramos || null);
  if (!cuerpo) return { error: 'Faltan los puntos del recorrido', status: 400 };

  const limpios = {};
  for (const leg of TRAMOS) {
    const crudos = Array.isArray(cuerpo[leg]) ? cuerpo[leg] : [];
    if (crudos.length > 2000) {
      return { error: `Demasiados puntos en la ${leg}: el tope es 2000`, status: 400 };
    }
    // Se validan uno por uno: un punto fuera de rango arruinaría el cálculo
    // de todas las brechas de la ruta, así que se rechaza el lote entero.
    const puntos = [];
    for (const p of crudos) {
      const lat = Number(p?.lat), lng = Number(p?.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
          lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return { error: `Hay un punto con coordenadas inválidas en la ${leg}`, status: 400 };
      }
      puntos.push({ lat, lng });
    }
    if (puntos.length === 1) {
      return { error: `La ${leg} necesita al menos 2 puntos`, status: 400 };
    }
    limpios[leg] = puntos;
  }
  // Una vuelta sin ida no tiene sentido: el circuito arranca por la ida
  if (!limpios.ida.length && limpios.vuelta.length) {
    return { error: 'No se puede cargar la vuelta sin la ida', status: 400 };
  }

  const guardar = db.transaction(() => {
    // H37: el recorrido de antes del primer guardado con historial no está
    // en ninguna versión; se lo anota antes de pisarlo
    const yaHay = db.prepare('SELECT 1 FROM route_point_versions WHERE variantId = ? LIMIT 1').get(variante.variantId);
    if (!yaHay) {
      const previos = { ida: puntosDeVariante(variante.variantId, 'ida'), vuelta: puntosDeVariante(variante.variantId, 'vuelta') };
      if (previos.ida.length || previos.vuelta.length) anotarVersion(routeId, variante.variantId, previos, null, Date.now() - 1);
    }
    db.prepare('DELETE FROM route_points WHERE variantId = ?').run(variante.variantId);
    const ins = db.prepare('INSERT INTO route_points (variantId, leg, seq, lat, lng) VALUES (?, ?, ?, ?, ?)');
    for (const leg of TRAMOS) limpios[leg].forEach((p, i) => ins.run(variante.variantId, leg, i, p.lat, p.lng));
    anotarVersion(routeId, variante.variantId, limpios, quien || null, Date.now());
  });
  guardar();

  // Solo se recarga y se avisa si se tocó la variante con la que se está
  // midiendo. Dibujar una variante guardada no tiene por qué mover el mapa
  // de nadie ni recalcular ninguna brecha — ese es medio el punto.
  const esLaActiva = !!variante.activa;
  const tIda = armarTramo(limpios.ida), tVuelta = armarTramo(limpios.vuelta);
  const largoM = tIda ? Math.round(tIda.largoM + (tVuelta ? tVuelta.largoM : 0)) : 0;

  let descartadas = 0;
  if (esLaActiva) {
    cargarGeometria(routeId);
    // Se está midiendo contra ESTE trazado y acaba de cambiar: lo mismo que
    // al cambiar de variante (L3).
    descartadas = descartarMedicionesDe(routeId);
    if (descartadas) console.log(`Ruta ${routeId}: trazado redibujado, ${descartadas} vuelta(s) en curso descartada(s)`);
  }

  const detalle = `${variante.name}: ` + (tIda
    ? `ida ${limpios.ida.length} pts${limpios.vuelta.length ? ` · vuelta ${limpios.vuelta.length} pts` : ''} · ${(largoM / 1000).toFixed(2)} km`
    : 'recorrido borrado');
  audit(quien, 'recorrido', routeId, detalle, routeId);
  console.log(`Recorrido de ${routeId} — ${detalle}`);

  if (esLaActiva) {
    // Los mapas de esa ruta reciben el trazado nuevo, y las brechas se
    // recalculan con él al instante
    const geoMsg = mensajeGeometria(routeId);
    for (const [ws, mirando] of watching) {
      if (mirando === routeId && ws.readyState === 1) {
        try { ws.send(geoMsg); } catch {}
      }
    }
    scheduleStateBroadcast(routeId, true);
  }

  return {
    ok: true,
    variante: { variantId: variante.variantId, name: variante.name, activa: esLaActiva },
    puntos: { ida: limpios.ida.length, vuelta: limpios.vuelta.length },
    largoM,
  };
}

app.put('/admin/routes/:routeId/points', requireDispatch, (req, res) => {
  const routeId = String(req.params.routeId);
  const veto = vetoDeRuta(req, routeId);
  if (veto) return res.status(veto.error).json({ error: veto.msg });
  const variante = varianteObjetivo(req, routeId);
  if (!variante) return res.status(404).json({ error: 'Esa variante no existe' });

  const r = guardarRecorrido(routeId, variante, req.body, req.dispatchUser.unitId);
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  res.json(r);
});

// ─── VEHÍCULOS ───────────────────────────────────────────────
app.get('/admin/vehicles', requireDispatch, (req, res) => {
  const vehiculos = db.prepare(`
    SELECT vehicleId, label, routeId, createdAt FROM vehicles
    WHERE companyId = @empresa
      AND (@scope IS NULL OR routeId = @scope)
    ORDER BY routeId, vehicleId
  `).all({ empresa: req.empresa, scope: req.scope }).map(v => ({
    ...v,
    enLinea: units.has(v.vehicleId),
    // Quién va arriba ahora mismo (chofer y/o cobrador)
    tripulacion: Array.from(clients.values())
      .map(id => profiles.get(id))
      .filter(p => p && p.vehicleId === v.vehicleId)
      .map(p => ({ nombre: p.driverName, rol: p.role })),
    // Y quiénes la pueden manejar (habilitaciones; el comodín de la ruta no
    // se lista combi por combi)
    habilitados: db.prepare(`
      SELECT u.unitId, u.name, u.alias, u.driverName, u.role FROM habilitaciones h
      JOIN users u ON u.unitId = h.personId WHERE h.vehicleId = ? ORDER BY u.role DESC, u.name
    `).all(v.vehicleId).map(p => ({ personId: p.unitId, nombre: displayName(p), rol: p.role })),
  }));
  res.json({ vehicles: vehiculos, supervisor: !req.scope });
});

// El vehículo es un ACTIVO: placa, permiso de ruta, seguro. Lo da de alta
// el gerente; el administrador del día asigna gente a los que existen.
app.post('/admin/vehicles', requireGerente, (req, res) => {
  const vehicleId = idLimpio(req.body?.vehicleId);
  if (req.body?.vehicleId && !vehicleId) {
    return res.status(400).json({ error: 'El código del vehículo solo admite letras, números, punto, guion y guion bajo' });
  }
  const label = String(req.body?.label || '').trim().slice(0, 40) || null;
  const routeId = rutaObjetivo(req);
  if (!vehicleId) return res.status(400).json({ error: 'Falta el código del vehículo (ej. M-21)' });
  if (!routeId) return res.status(400).json({ error: 'La empresa todavía no tiene ninguna ruta' });
  // Igual que con las rutas: el código de vehículo es único en el servidor
  if (vehicleOf(vehicleId)) return res.status(409).json({ error: 'Ese código de vehículo ya está tomado' });
  db.prepare('INSERT INTO vehicles (vehicleId, label, routeId, companyId, createdAt) VALUES (?, ?, ?, ?, ?)')
    .run(vehicleId, label, routeId, req.empresa, Date.now());
  audit(req.dispatchUser.unitId, 'alta_vehiculo', vehicleId, `ruta ${routeId}`, routeId);
  console.log(`Vehículo creado: ${vehicleId} en ${routeId}`);
  res.json({ ok: true, vehicleId, routeId });
});

// ─── MOVER UNA COMBI DE RUTA ──────────────────────────────────
// Una cooperativa con la 18A y la 18B rota combis entre las dos. Hasta acá la
// ruta de un vehículo se fijaba en el alta y no había forma de cambiarla.
//
// Mover es operación del día, no estructura: lo hace el supervisor (Despacho
// o gerencia SIN ruta asignada), que es quien ve las dos. Un Despacho atado a
// una ruta no puede sacar una combi de la suya ni meterla en otra.
//
// Lo que se mueve con la combi:
//   - la gente asignada a ella (chofer y cobrador): la persona va a la ruta
//     de su combi, la misma regla del alta;
//   - si está en el mapa, sale del de la ruta vieja y entra al de la nueva
//     SIN confirmar: vuelve a la cadena cuando pise el trazado nuevo, y como
//     reanudación, no como entrada tardía;
//   - lo que se venía midiendo contra el trazado viejo se cierra: la vuelta a
//     medias se descarta (una vuelta repartida entre dos rutas no es de
//     ninguna), la media vuelta terminada se guarda con su ruta, y el desvío,
//     la parada y el corte abiertos se cierran como 'trazado';
//   - el turno abierto se corta ahora y el siguiente arranca en la ruta nueva:
//     las horas de cada ruta quedan en su ruta;
//   - las pantallas conectadas reciben el trazado y el hilo de la ruta nueva.
function moverCombiDeRuta(vehicleId, origen, destino) {
  const ahora = Date.now();
  db.prepare('UPDATE vehicles SET routeId = ? WHERE vehicleId = ?').run(destino, vehicleId);
  const personas = db.prepare('SELECT unitId FROM users WHERE vehicleId = ?').all(vehicleId).map(u => u.unitId);
  for (const personId of personas) turnoAlDia.delete(personId);
  db.prepare('UPDATE users SET routeId = ? WHERE vehicleId = ?').run(destino, vehicleId);
  // Quiénes iban de turno en la combi: sólo a ellos se les abre el turno en la
  // ruta nueva. Estar conectado no alcanza desde la opción B (30/10): el
  // chofer en la puerta no tiene turno, y mudarle la combi no se lo da.
  const deTurno = new Set(db.prepare('SELECT personId FROM shifts WHERE vehicleId = ? AND endedAt IS NULL')
    .all(vehicleId).map(t => t.personId));
  db.prepare('UPDATE shifts SET endedAt = ?, lastSeenAt = MAX(lastSeenAt, ?) WHERE vehicleId = ? AND endedAt IS NULL')
    .run(ahora, ahora, vehicleId);
  // El pedido de grabación pendiente va con la combi: si no, el Despacho de
  // la ruta vieja lo seguía viendo y el de la nueva no podía cancelarlo
  // (repaso de la tanda 10).
  db.prepare('UPDATE recording_requests SET routeId = ? WHERE vehicleId = ?').run(destino, vehicleId);

  const u = units.get(vehicleId);
  const cuando = (u && u.timestamp) || ahora;
  if (lapState.delete(vehicleId)) console.log(`Vuelta descartada: ${vehicleId} pasó de ${origen} a ${destino}`);
  const tramo = tramoState.get(vehicleId);
  if (tramo) { cerrarTramo(vehicleId, tramo, cuando); tramoState.delete(vehicleId); }
  olvidarDesvio(vehicleId, 'trazado', cuando);
  olvidarParada(vehicleId, 'trazado', cuando);
  cerrarHueco(vehicleId, 'trazado');
  traficos.delete(vehicleId);
  ausenteEnMarcha.delete(vehicleId);
  const decl = presencias.get(vehicleId);
  if (decl) {
    // Sin confirmar en la ruta nueva, y con la marca de «se lo perdió ahora»:
    // al pisar el trazado nuevo cuenta como reanudación, no como meterse.
    //
    // Pero «perdida» sólo si ESTABA confirmada, como en el olvido: la combi
    // que iba «yendo» no tenía corrida que cortar, y marcarla hacía que se
    // metiera a mitad de la ruta nueva sin quedar como entrada tardía. La
    // marca de entrada tardía de la ruta vieja no viaja a la nueva (repaso
    // de la tanda 10).
    if (decl.enRuta) decl.perdidaEn = ahora;
    decl.enRuta = false;
    decl.entradaTardia = false;
    decl.entroEn = null;
    decl.tocadaEn = ahora;
  }
  if (u) {
    ponerUnidad(vehicleId, {
      ...u, routeId: destino, enRuta: false, entradaTardia: false, entroEn: null,
      fueraDeRuta: false, fueraDesde: null, parado: false, paradoDesde: null,
      trafico: false, traficoDesde: null, tramo: null, progresoTramo: null,
    });
    broadcastToRoute(origen, { type: 'unit_left', unitId: vehicleId });
  }

  // El que estaba en la puerta de esta combi pasa a figurar en la ruta nueva
  for (const e of enLaPuerta.values()) {
    if (e.vehicleId === vehicleId && e.routeId !== destino) {
      avisarPuerta(e.routeId);
      e.routeId = destino;
      avisarPuerta(destino);
    }
  }

  // El perfil en memoria también, tenga o no un socket abierto: la app
  // nativa con la pantalla apagada anda sólo por HTTP.
  for (const personId of personas) {
    const prof = profiles.get(personId);
    if (prof) prof.routeId = destino;
  }
  // Y los que están conectados por el socket arrancan YA su turno en la ruta
  // nueva. El cierre de arriba los dejaba sin turno hasta reconectar: el GPS
  // por socket (la web) no abre turnos, y el cobrador no manda GPS. Una vez
  // por persona, como el `identify` (repaso de la tanda 10).
  const conTurno = new Set();
  for (const [ws, personId] of clients) {
    if (!personas.includes(personId)) continue;
    if (ws.readyState !== 1) continue;
    if (!conTurno.has(personId) && deTurno.has(personId)) {
      conTurno.add(personId);
      abrirTurno(personId, vehicleId, destino, profiles.get(personId)?.role || 'driver');
    }
    watching.set(ws, destino);
    try {
      ws.send(mensajeGeometria(destino));
      ws.send(JSON.stringify({ type: 'chat_history', routeId: destino, items: recentHistory(destino, vehicleId, personId) }));
    } catch {}
  }
  scheduleStateBroadcast(origen, true);
  scheduleStateBroadcast(destino, true);
  return { enVivo: !!u, personas };
}

app.post('/admin/vehicles/:vehicleId/ruta', requireSupervisor, (req, res) => {
  const vehicleId = idLimpio(req.params.vehicleId);
  const veh = vehicleId ? vehicleOf(vehicleId) : null;
  // Uno de otra cooperativa es, para este panel, uno que no existe
  if (!veh || veh.companyId !== req.empresa) return res.status(404).json({ error: 'Ese vehículo no existe' });
  const destino = idLimpio(req.body?.routeId);
  if (!destino || !rutaDeEmpresa(destino, req.empresa)) return res.status(404).json({ error: 'Esa ruta no existe' });
  if (veh.routeId === destino) return res.json({ ok: true, vehicleId, routeId: destino, sinCambio: true });
  const origen = veh.routeId;
  const r = moverCombiDeRuta(vehicleId, origen, destino);
  audit(req.dispatchUser.unitId, 'mover_combi', vehicleId, `${origen || '—'} → ${destino}`, destino);
  // La auditoría se filtra por ruta: el Despacho atado a la ruta de origen
  // veía desaparecer la combi sin rastro (repaso de la tanda 10).
  if (origen) audit(req.dispatchUser.unitId, 'mover_combi', vehicleId, `${origen} → ${destino}`, origen);
  console.log(`Combi ${vehicleId} pasa de ${origen} a ${destino}${r.enVivo ? ' (estaba en ruta)' : ''}`);
  res.json({ ok: true, vehicleId, desde: origen, routeId: destino, enVivo: r.enVivo, personas: r.personas });
});

// Cierra en vivo las conexiones de una unidad (clave reseteada o baja)
function kickUnit(unitId, reason) {
  db.prepare('DELETE FROM sessions WHERE unitId = ?').run(unitId);
  revisarAparatos(unitId);
  for (const [ws, id] of clients) {
    if (id === unitId) {
      try {
        ws.send(JSON.stringify({ type: 'auth_error', error: reason }));
        ws.close();
      } catch {}
    }
  }
}

app.get('/admin/users', requireDispatch, (req, res) => {
  const online = new Set(clients.values());
  // Un despachador de ruta solo ve su gente (y las cuentas de despacho de su
  // empresa); el supervisor ve toda su empresa. Nadie ve la de al lado.
  //
  // Ojo con la excepción de las cuentas de despacho: antes era
  // `OR role = 'dispatch'` a secas, y así escrita mostraría los despachadores
  // de TODAS las cooperativas. Va dentro del filtro de empresa.
  // Los gerentes se listan aunque Despacho no los pueda tocar: que la gente
  // de la cooperativa que mira los números esté a la vista es parte de que se
  // sepa quién mira. Esconderlos sería peor que mostrarlos sin botones.
  const users = db.prepare(`
    SELECT unitId, driverName, name, alias, role, routeId, vehicleId, createdAt, lastLogin,
           appVersion, appVersionCode, appActualizacion, todaLaRuta,
           consentimientoFecha, consentimientoVersion, consentimientoCaja FROM users
    WHERE companyId = @empresa
      AND (@scope IS NULL OR routeId = @scope OR role IN ('dispatch', 'manager'))
    ORDER BY CASE role WHEN 'dispatch' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END,
             routeId, vehicleId, unitId
  `).all({ empresa: req.empresa, scope: req.scope });
  // Las combis habilitadas de cada uno, de una sola consulta
  const combisDe = new Map();
  for (const h of db.prepare(`
    SELECT h.personId, h.vehicleId FROM habilitaciones h JOIN users u ON u.unitId = h.personId
    WHERE u.companyId = ? ORDER BY h.vehicleId
  `).all(req.empresa)) {
    if (!combisDe.has(h.personId)) combisDe.set(h.personId, []);
    combisDe.get(h.personId).push(h.vehicleId);
  }
  res.json({
    users: users.map(u => ({ ...u, todaLaRuta: !!u.todaLaRuta, combis: combisDe.get(u.unitId) || [],
      online: online.has(u.unitId) })),
    supervisor: !req.scope,
    scope: req.scope,
    // La versión del formulario de consentimiento que hay que firmar hoy
    consentimientoVigente: CONSENTIMIENTO_VERSION,
  });
});

// Alta de PERSONAS: el nombre real es obligatorio (queda en los registros
// de la empresa) y el alias es opcional (como la llaman en la ruta).
// El alta de UNA persona, con todas sus reglas. Es la misma para el
// formulario y para la carga desde una planilla (PENDIENTES 0.7): las dos
// tienen que dar de alta exactamente igual. Devuelve { ok, … } o
// { status, error }; no responde nada.
// ¿Ese usuario tiene turnos de alguien que ya se dio de baja? Los turnos se
// guardan por usuario, no por persona: un M-05 nuevo para el chofer que
// reemplazó a Raúl heredaba sus horas en el CSV, en Turnos y en su perfil —
// se le pagaba o se lo juzgaba con horas ajenas (auditoría 11/11, medido).
// Un usuario con turnos no se reusa. (Los mensajes llevan el nombre de quien
// los mandó guardado en la fila: ésos no se confunden.)
//
// En la MISMA cooperativa: es donde están sus informes. Otra cooperativa
// puede usar ese nombre (los informes de cada una sólo miran sus rutas), y
// decirle que «lo usó otra persona» sería contarle algo de una ajena.
function usuarioConHistoria(unitId, companyId) {
  return !!db.prepare(`SELECT 1 FROM shifts WHERE personId = ?
    AND routeId IN (SELECT routeId FROM routes WHERE companyId = ?) LIMIT 1`).get(unitId, companyId);
}

function altaDePersona(req, body, { silencioso = false, passHash = null } = {}) {
  const unitId = idLimpio(body?.unitId);
  if (body?.unitId && !unitId) {
    return { status: 400, error: 'El usuario solo admite letras, números, punto, guion y guion bajo' };
  }
  const name = String(body?.name || body?.driverName || '').trim().slice(0, 60);
  const alias = String(body?.alias || '').trim().slice(0, 30) || null;
  const rolPedido = String(body?.personRole || 'driver');
  const role = rolPedido === 'collector' ? 'collector' : 'driver';
  const password = String(body?.password || '');
  const routeId = rutaObjetivo({ scope: req.scope, empresa: req.empresa, body, query: {} });
  const vehicleId = body?.vehicleId ? idLimpio(body.vehicleId) : null;
  if (body?.vehicleId && !vehicleId) {
    return { status: 400, error: 'El código del vehículo no es válido' };
  }

  if (!unitId) return { status: 400, error: 'Falta el usuario con el que va a entrar' };
  if (idReservado(unitId)) return { status: 400, error: `${unitId} es un nombre reservado del sistema` };
  if (!name) return { status: 400, error: 'El nombre es obligatorio' };
  if (password.length < CLAVE_MINIMA || password.length > 64) {
    return { status: 400, error: `La contraseña necesita entre ${CLAVE_MINIMA} y 64 caracteres` };
  }
  if (claveConEspacios(password)) return { status: 400, error: CLAVE_SIN_ESPACIOS };
  if (!routeId) return { status: 400, error: 'La empresa todavía no tiene ninguna ruta' };
  if (db.prepare('SELECT unitId FROM users WHERE unitId = ?').get(unitId)) {
    return { status: 409, error: 'Ese usuario ya está tomado' };
  }
  if (usuarioConHistoria(unitId, req.empresa)) {
    return { status: 409, error: `Ese usuario lo usó otra persona, que ya no está: sus horas siguen a ese nombre. ` +
      `Elige otro (por ejemplo ${unitId}b, o el nombre y apellido)` };
  }
  // El vehículo tiene que existir; si no se indica y es chofer, se crea uno
  // con su mismo código (el caso habitual: el chofer y su combi).
  let vehiculoFinal = vehicleId;
  let rutaFinal = routeId;
  if (vehiculoFinal) {
    const veh = vehicleOf(vehiculoFinal);
    // Un vehículo de otra empresa se responde igual que uno inexistente: si
    // no, este formulario sirve para averiguar las flotas de las demás.
    if (!veh || veh.companyId !== req.empresa) {
      return { status: 400, error: `El vehículo ${vehiculoFinal} no existe` };
    }
    if (req.scope && veh.routeId !== req.scope) {
      return { status: 403, error: 'Ese vehículo pertenece a otra ruta' };
    }
    // La persona va a la ruta DE SU COMBI. Con la de otra, la unidad se
    // medía contra el trazado equivocado y aparecía en el mapa de otra ruta
    // (barrido del 22/9). Si se pidió una ruta explícita distinta, se dice.
    const rutaPedida = String(body?.routeId || '').trim();
    if (rutaPedida && veh.routeId && rutaPedida !== veh.routeId) {
      return { status: 400, error: `El vehículo ${vehiculoFinal} es de la ruta ${veh.routeId}, no de ${rutaPedida}` };
    }
    if (veh.routeId) rutaFinal = veh.routeId;
  } else if (role === 'driver') {
    vehiculoFinal = unitId;
    const yaExiste = vehicleOf(vehiculoFinal);
    // El vehículo con el código del usuario puede existir ya: se usa, pero
    // con los MISMOS controles que el elegido a mano. Sin esto, un Despacho
    // de otra cooperativa daba de alta un chofer con el código de una combi
    // ajena y quedaba subido a ella (barrido del 22/9).
    if (yaExiste) {
      if (yaExiste.companyId !== req.empresa) {
        return { status: 400, error: `El vehículo ${vehiculoFinal} no existe` };
      }
      if (req.scope && yaExiste.routeId !== req.scope) {
        return { status: 403, error: 'Ese vehículo pertenece a otra ruta' };
      }
      if (yaExiste.routeId) rutaFinal = yaExiste.routeId;
    }
    if (!yaExiste) {
      // Crear el vehículo al vuelo es crear un ACTIVO, y eso es del gerente.
      // El admin da de alta a la persona y la sube a un vehículo que exista.
      if (!req.esGerente) {
        return {
          status: 403,
          error: `No existe el vehículo ${vehiculoFinal}. Los vehículos (con su placa) los da de alta la cuenta de gerencia; elige uno existente o pídele el alta.`,
        };
      }
      db.prepare('INSERT INTO vehicles (vehicleId, label, routeId, companyId, createdAt) VALUES (?, ?, ?, ?, ?)')
        .run(vehiculoFinal, null, routeId, req.empresa, Date.now());
    }
  } else {
    return { status: 400, error: 'Un cobrador necesita un vehículo asignado' };
  }

  db.prepare(`
    INSERT INTO users (unitId, driverName, name, alias, role, routeId, vehicleId, companyId, passHash, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(unitId, alias || name, name, alias, role, rutaFinal, vehiculoFinal, req.empresa, passHash || hashPassword(password), Date.now());
  // La combi del alta es la primera que tiene habilitada
  db.prepare('INSERT OR IGNORE INTO habilitaciones (personId, vehicleId, createdAt) VALUES (?, ?, ?)')
    .run(unitId, vehiculoFinal, Date.now());

  const quien = alias ? `${name} (${alias})` : name;
  audit(req.dispatchUser.unitId, 'alta', unitId,
    `${quien} · ${role === 'collector' ? 'cobrador' : 'chofer'} · ${vehiculoFinal} · ruta ${rutaFinal}`, rutaFinal);
  if (!silencioso) console.log(`Alta de ${role}: ${quien} en ${vehiculoFinal} (${rutaFinal})`);
  return { ok: true, unitId, routeId: rutaFinal, vehicleId: vehiculoFinal, role };
}


app.post('/admin/users', requireDispatch, (req, res) => {
  const r = altaDePersona(req, req.body || {});
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  res.json(r);
});

// ─── ALTA DE MUCHAS PERSONAS DESDE UNA PLANILLA (PENDIENTES 0.7, 04/11) ─
// Cargar 40 choferes era de a uno. Ahora se sube la planilla que la
// cooperativa ya tiene —Excel (.xlsx), LibreOffice o Google Sheets (.ods),
// CSV— o se pegan las celdas copiadas, y se hace en dos pasos:
//   1. REVISAR (`confirmar` falso): cada fila pasa por el alta de verdad
//      (`altaDePersona`), adentro de una transacción que después se deshace.
//      Se ve fila por fila qué se crearía y qué no, y por qué.
//   2. CREAR (`confirmar: true`): lo mismo, pero se guardan las filas buenas;
//      las que tienen error se saltan y se dicen. Las claves (las de la
//      planilla o las generadas) vuelven UNA vez, para repartirlas.
// Las columnas se reconocen por su título, como sea que esté escrito.
const planilla = require('./planilla');
const COLUMNAS_ALTA = {
  usuario: ['usuario', 'user', 'login', 'unitid', 'cuenta', 'usuariodeingreso'],
  nombre: ['nombre', 'nombres', 'name', 'nombreyapellidos', 'nombresyapellidos', 'apellidosynombres',
    'nombrecompleto', 'apellidosnombres', 'persona', 'conductor', 'trabajador'],
  alias: ['alias', 'apodo', 'sobrenombre'],
  rol: ['rol', 'role', 'cargo', 'puesto', 'funcion', 'tipo'],
  combi: ['combi', 'vehiculo', 'unidad', 'movil', 'vehicle', 'vehicleid', 'bus', 'micro', 'carro'],
  clave: ['clave', 'contrasena', 'password', 'pass', 'claveinicial'],
  // Sólo hace falta con varias rutas y sin combi (con combi, va a la de la combi)
  ruta: ['ruta', 'route', 'linea'],
};
const sinTildes = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const tituloNormal = (t) => sinTildes(t).toLowerCase().replace(/[^a-z0-9]/g, '');
function rolDe(t) {
  const r = tituloNormal(t);
  if (!r || ['chofer', 'conductor', 'driver', 'piloto', 'choferes'].includes(r)) return 'driver';
  if (['cobrador', 'cobradora', 'collector', 'ayudante', 'cobra', 'cobradores'].includes(r)) return 'collector';
  return null;
}
// Dos palabras y cuatro números: «lago-cerro-4821». Era UNA de ocho palabras
// y cuatro números —72 000 claves posibles, con el diccionario a la vista
// en la página— y usuarios que se adivinan (`nombre.apellido`): repartiendo
// intentos entre cuentas caía una por día con ~17 IP (auditoría 11/11). Con
// 64 palabras son 36,9 millones, y se sigue pudiendo dictar por teléfono.
// La misma lista está en despacho.html (`suggestPassword`).
const PALABRAS_CLAVE = [
  'lago', 'cerro', 'puno', 'andes', 'combi', 'ruta', 'sol', 'luna', 'rio', 'pampa', 'nube', 'viento',
  'piedra', 'llama', 'alpaca', 'vicuna', 'condor', 'puma', 'quinua', 'papa', 'maiz', 'trigo', 'ichu', 'totora',
  'balsa', 'isla', 'playa', 'puerto', 'puente', 'camino', 'plaza', 'mercado', 'feria', 'fiesta', 'danza', 'banda',
  'zampona', 'charango', 'tambor', 'poncho', 'chullo', 'manta', 'lana', 'hilo', 'nevado', 'helada', 'lluvia', 'granizo',
  'rayo', 'trueno', 'estrella', 'cielo', 'campo', 'chacra', 'surco', 'semilla', 'cosecha', 'molino', 'horno', 'pan',
  'queso', 'leche', 'miel', 'sal',
];
const claveGenerada = () => `${PALABRAS_CLAVE[crypto.randomInt(PALABRAS_CLAVE.length)]}-` +
  `${PALABRAS_CLAVE[crypto.randomInt(PALABRAS_CLAVE.length)]}-${crypto.randomInt(1000, 10000)}`;
// Sin usuario en la planilla: «nombre.apellido», sin tildes, y si ya está
// tomado (en la base o más arriba en la misma planilla), con un número
function usuarioDesdeNombre(nombre, tomados, companyId = null) {
  const partes = sinTildes(nombre).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!partes.length) return null;
  const base = (partes.length > 1 ? `${partes[0]}.${partes[1]}` : partes[0]).slice(0, 28);
  for (let i = 1; i < 100; i++) {
    const u = i === 1 ? base : `${base}${i}`;
    if (!tomados.has(u.toUpperCase()) && !db.prepare('SELECT 1 FROM users WHERE unitId = ? COLLATE NOCASE').get(u) &&
        !(companyId && usuarioConHistoria(u, companyId))) return u;
  }
  return null;
}
class Deshacer extends Error {}

// El alta masiva con su red: es async y Express 4 no atrapa la promesa, así
// que un error después del primer `try` dejaba el pedido colgado sin
// respuesta (auditoría 11/11).
app.post('/admin/users/importar', requireDispatch, (req, res) => {
  importarPersonas(req, res).catch((e) => {
    console.error('Alta masiva: ' + (e && e.stack || e));
    salud.anotarFallaDeBase(e);
    if (!res.headersSent) res.status(500).json({ error: 'No se pudo terminar el alta: ' + (e && e.message || 'error') });
  });
});
async function importarPersonas(req, res) {
  let filas;
  try {
    // En un hilo aparte con techo de memoria y de tiempo (ver planilla.js):
    // una planilla dañada o armada a propósito no puede tirar el servidor
    if (typeof req.body?.texto === 'string' && req.body.texto.trim()) {
      filas = await planilla.leerPlanillaAislada({ texto: req.body.texto });
    } else if (typeof req.body?.archivo === 'string' && req.body.archivo) {
      const bytes = Buffer.from(req.body.archivo.replace(/^data:[^,]*,/, ''), 'base64');
      if (bytes.length > 700 * 1024) return res.status(413).json({ error: 'La planilla pesa más de 700 kB: pártela en varias' });
      filas = await planilla.leerPlanillaAislada({ bytes, nombre: String(req.body?.nombre || '') });
    } else {
      return res.status(400).json({ error: 'Sube una planilla o pega las celdas' });
    }
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!filas.length) return res.status(400).json({ error: 'La planilla está vacía' });

  // La fila de títulos: la primera donde se reconoce una columna de nombre
  const iTitulos = filas.findIndex(f => f.some(c => COLUMNAS_ALTA.nombre.includes(tituloNormal(c))));
  if (iTitulos < 0 || iTitulos > 10) {
    return res.status(400).json({ error: 'No encontré la fila de títulos. La primera fila tiene que decir qué es cada columna: por lo menos «Nombre» (y si quieres «Usuario», «Rol», «Combi», «Clave», «Alias»)' });
  }
  const titulos = filas[iTitulos];
  const indice = {};
  const ignoradas = [];
  titulos.forEach((t, i) => {
    const n = tituloNormal(t);
    const campo = Object.keys(COLUMNAS_ALTA).find(k => COLUMNAS_ALTA[k].includes(n));
    if (campo && indice[campo] === undefined) indice[campo] = i;
    else if (t) ignoradas.push(t);
  });
  const datos = filas.slice(iTitulos + 1);
  if (datos.length > 500) return res.status(400).json({ error: `Son ${datos.length} personas: el tope por planilla es 500. Pártela en varias` });

  const confirmar = req.body?.confirmar === true;
  const tomados = new Set();
  const resultado = [];
  const valor = (f, k) => (indice[k] === undefined ? '' : String(f[indice[k]] ?? '').trim());
  const correr = () => {
    datos.forEach((f, j) => {
      const numero = iTitulos + j + 2;   // la fila como la ve la planilla (con títulos en la 1)
      const nombre = valor(f, 'nombre');
      const rolTexto = valor(f, 'rol');
      const role = rolDe(rolTexto);
      let usuario = valor(f, 'usuario');
      const generadoUsuario = !usuario;
      if (!usuario && nombre) usuario = usuarioDesdeNombre(nombre, tomados, req.empresa) || '';
      const claveDada = valor(f, 'clave');
      const clave = claveDada || claveGenerada();
      const fila = { fila: numero, usuario, nombre, alias: valor(f, 'alias') || null,
        rol: role, combi: valor(f, 'combi') || null, claveGenerada: !claveDada, usuarioGenerado: generadoUsuario };
      if (!role) { resultado.push({ ...fila, ok: false, motivo: `No sé qué rol es «${rolTexto}»: tiene que ser chofer o cobrador` }); return; }
      // La combi es obligatoria en la planilla. De a uno, un chofer sin combi
      // crea una con su mismo código (sólo la gerencia); en una planilla eso
      // llenaba la flota de combis llamadas «raul.condori».
      if (!fila.combi) { resultado.push({ ...fila, ok: false, motivo: 'Falta la combi (columna «Combi»): tiene que ser una que ya exista' }); return; }
      // Sin usuario en la planilla, alguien con el mismo nombre ya cargado
      // es casi seguro la misma persona: subir dos veces la misma planilla la
      // duplicaba («nusta.ccama» y «nusta.ccama2»). Si es otra, que le pongan
      // un usuario.
      if (generadoUsuario && nombre) {
        const igual = db.prepare(`SELECT unitId FROM users WHERE companyId = ? AND lower(name) = lower(?)`).get(req.empresa, nombre);
        if (igual) { resultado.push({ ...fila, ok: false, motivo: `Ya hay alguien con ese nombre (usuario ${igual.unitId}). Si es otra persona, ponle un usuario en la planilla` }); return; }
      }
      if (usuario && tomados.has(usuario.toUpperCase())) {
        resultado.push({ ...fila, ok: false, motivo: `El usuario ${usuario} ya está más arriba en la planilla` }); return;
      }
      const r = altaDePersona(req, { unitId: usuario, name: nombre, alias: fila.alias, personRole: role,
        vehicleId: fila.combi || undefined, routeId: valor(f, 'ruta') || undefined, password: clave },
        // La huella de relleno (no abre nada): al revisar se descarta, y al
        // crear se reemplaza por la de verdad apenas termina la tanda
        { silencioso: !confirmar, passHash: HASH_DE_RELLENO });
      if (r.error) { resultado.push({ ...fila, ok: false, motivo: r.error }); return; }
      tomados.add(r.unitId.toUpperCase());
      if (confirmar) claves.push([r.unitId, clave]);
      resultado.push({ ...fila, usuario: r.unitId, ok: true, combi: r.vehicleId, ruta: r.routeId,
        ...(confirmar ? { clave } : {}) });
    });
    if (!confirmar) throw new Deshacer();
  };
  const claves = [];
  try { db.transaction(correr)(); } catch (e) { if (!(e instanceof Deshacer)) throw e; }
  // Las huellas de verdad, en paralelo y fuera del hilo principal. Hasta que
  // terminan, esas cuentas tienen la de relleno: no entra nadie (y no se
  // contesta antes de que estén).
  if (claves.length) {
    const huellas = await Promise.all(claves.map(([, c]) => hashPasswordAsync(c)));
    const poner = db.prepare('UPDATE users SET passHash = ? WHERE unitId = ? AND passHash = ?');
    db.transaction(() => claves.forEach(([u], i) => poner.run(huellas[i], u, HASH_DE_RELLENO)))();
  }

  const buenas = resultado.filter(r => r.ok).length;
  if (confirmar && buenas) {
    audit(req.dispatchUser.unitId, 'alta_masiva', null,
      `${buenas} persona(s) desde una planilla${resultado.length > buenas ? `, ${resultado.length - buenas} con error` : ''}`, req.scope || null);
  }
  res.json({
    confirmado: confirmar,
    columnas: Object.fromEntries(Object.entries(indice).map(([k, i]) => [k, titulos[i]])),
    ignoradas,
    filas: resultado,
    buenas,
    conError: resultado.length - buenas,
  });
}

// Un despachador de ruta solo puede administrar cuentas de SU ruta
// `gestion: false` para lo que no administra la cuenta (anotar un
// consentimiento, bajar sus datos): ahí la regla de Despacho contra Despacho
// no aplica, y cada endpoint dice lo suyo.
function cuentaEnAlcance(req, unitId, { gestion = true } = {}) {
  const u = db.prepare('SELECT unitId, role, routeId, companyId FROM users WHERE unitId = ?').get(unitId);
  // Una cuenta de otra empresa se responde como inexistente. Distinguirlas
  // convertiría estos endpoints en un buscador de usuarios ajenos.
  if (!u || u.companyId !== req.empresa) return { error: 404, msg: 'Esa unidad no existe' };
  if (req.scope && u.routeId !== req.scope) {
    return { error: 403, msg: 'Esa unidad pertenece a otra ruta' };
  }
  // Despacho NO toca a un gerente. El panel del gerente mide, entre otras
  // cosas, qué tan bien se está corriendo la ruta — o sea, el trabajo de
  // Despacho. Si Despacho pudiera resetearle la clave o darlo de baja, esa
  // medición no valdría nada. Las cuentas de gerente las maneja el nivel de
  // arriba, igual que las de Despacho las maneja el creador.
  if (u.role === 'manager') {
    return { error: 403, msg: 'Las cuentas de gerencia se manejan desde el nivel de arriba' };
  }
  // Y Despacho no toca a OTRA cuenta de Despacho (ni a la suya por esta
  // puerta: para eso está su perfil, que pide la clave actual). Un supervisor
  // reseteaba la clave de DESPACHO y entraba como él, lo renombraba o daba de
  // baja al supervisor que puso el creador: una cuenta por persona es para
  // saber quién hizo qué, y así se perdía (auditoría 11/11, probado). La
  // gerencia sí puede: es quien responde por Despacho.
  if (gestion && u.role === 'dispatch' && (!req.dispatchUser || req.dispatchUser.role !== 'manager')) {
    return { error: 403, msg: 'Las cuentas de Despacho las maneja la gerencia' };
  }
  return { user: u };
}

// Quién firmó el consentimiento y de qué versión (PENDIENTES 0.10). Lo anota
// Despacho cuando recibe el papel firmado: el papel lo guarda la
// cooperativa; acá queda que existe, de cuándo es y quién lo anotó. Retirar
// el consentimiento también se anota (y queda en la Actividad, como gestión).
addColumnIfMissing('users', 'consentimientoFecha', 'TEXT');     // 'AAAA-MM-DD', la del papel
// Desde cuándo la persona ve su privado personal: lo mueve el chofer al
// cambiarle la clave al cobrador (ver /perfil/cobradores/:id/clave)
addColumnIfMissing('users', 'privadoDesde', 'INTEGER');
addColumnIfMissing('users', 'consentimientoVersion', 'TEXT');
addColumnIfMissing('users', 'consentimientoPor', 'TEXT');
// La casilla de la velocidad y la caja negra es aparte: se puede firmar el
// papel sin marcarla, y entonces a esa persona no se le mide.
addColumnIfMissing('users', 'consentimientoCaja', 'INTEGER NOT NULL DEFAULT 0');
app.post('/admin/users/:unitId/consentimiento', requireDispatch, (req, res) => {
  const chequeo = cuentaEnAlcance(req, req.params.unitId, { gestion: false });
  if (chequeo.error) return res.status(chequeo.error).json({ error: chequeo.msg });
  if (!['driver', 'collector'].includes(chequeo.user.role || 'driver')) {
    return res.status(400).json({ error: 'El consentimiento es de los choferes y cobradores' });
  }
  const firmado = req.body?.firmado !== false;
  const { unitId, routeId } = chequeo.user;
  if (firmado) {
    const fecha = String(req.body?.fecha || '');
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
    const d = m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
    // Contra el día de HOY (hora local del servidor), no contra «ahora + 24 h»:
    // eso dejaba pasar la fecha de mañana (revisión integral del 04/11)
    const h = new Date();
    const hoy = `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, '0')}-${String(h.getDate()).padStart(2, '0')}`;
    if (!d || d.getMonth() !== Number(m[2]) - 1 || d.getFullYear() < 2024 || fecha > hoy) {
      return res.status(400).json({ error: 'Pon la fecha en que firmó el papel: una fecha real y que no sea futura' });
    }
    // Una versión anterior a la vigente vale (un papel viejo que recién se
    // anota); una posterior no existe
    const pedida = String(req.body?.version || '');
    const version = /^\d{4}-\d{2}-\d{2}$/.test(pedida) && pedida <= CONSENTIMIENTO_VERSION ? pedida : CONSENTIMIENTO_VERSION;
    const conCaja = req.body?.caja === true && version >= CAJA_DESDE_VERSION;
    db.prepare('UPDATE users SET consentimientoFecha = ?, consentimientoVersion = ?, consentimientoPor = ?, consentimientoCaja = ? WHERE unitId = ?')
      .run(fecha, version, req.dispatchUser.unitId, conCaja ? 1 : 0, unitId);
    audit(req.dispatchUser.unitId, 'consentimiento_firmado', unitId, `firmado el ${fecha} · versión ${version}${conCaja ? ' · aceptó la caja negra' : version >= CAJA_DESDE_VERSION ? ' · sin la caja negra' : ''}`, routeId);
  } else {
    const motivo = String(req.body?.motivo ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
    if (motivo.length < 5) return res.status(400).json({ error: 'Escribe por qué (al menos 5 letras): queda registrado' });
    db.prepare('UPDATE users SET consentimientoFecha = NULL, consentimientoVersion = NULL, consentimientoPor = NULL, consentimientoCaja = 0 WHERE unitId = ?').run(unitId);
    audit(req.dispatchUser.unitId, 'consentimiento_retirado', unitId, motivo, routeId);
  }
  const guardado = db.prepare('SELECT consentimientoFecha, consentimientoVersion, consentimientoCaja FROM users WHERE unitId = ?').get(unitId);
  res.json({ ok: true, unitId, ...guardado, versionVigente: CONSENTIMIENTO_VERSION });
});

// ─── TODO LO DE UNA PERSONA (PENDIENTES 0.14) ────────────────
// Los derechos de acceso y de portabilidad (Ley 29733 y su reglamento): una
// persona puede pedir todo lo que el sistema tiene de ella. Antes se armaba a
// mano con los informes filtrando por unidad, y quedaban cosas afuera. Ahora
// Despacho baja un ZIP con:
//   - lo que está a su NOMBRE: su cuenta, sus combis, sus turnos y sus
//     correcciones, sus mensajes (con las fotos y los audios que todavía
//     están guardados) y los privados que le mandaron, sus grabaciones de
//     recorrido, y la Actividad donde ella hizo algo o se lo hicieron;
//   - lo que está a nombre de la COMBI pero es suyo: vueltas, tramos,
//     desvíos, paradas, cortes de señal, presencia y anomalías, SÓLO
//     mientras ella la manejaba (cruzado con sus turnos de chofer).
// Lo que NO va, y el LÉEME lo dice: la contraseña (se guarda de forma
// irreversible), lo que escribieron otros en el chat del grupo, y lo que ya
// se borró por los plazos de conservación.
const EXT_MEDIA = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'audio/mp4': 'm4a',
  'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
  'audio/3gpp': '3gp', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };
function datosDePersona(unitId, empresa, quien) {
  const ahora = Date.now();
  const u = db.prepare(`SELECT unitId, name, alias, driverName, role, routeId, vehicleId, companyId, createdAt, lastLogin,
                               appVersion, appVersionCode, appActualizacion, todaLaRuta,
                               consentimientoFecha, consentimientoVersion, consentimientoPor, consentimientoCaja
                        FROM users WHERE unitId = ?`).get(unitId);
  const archivos = [];
  const csv = (nombre, cabecera, filas) => {
    archivos.push({ nombre, datos: '﻿' + [csvLinea(cabecera), ...filas.map(csvLinea)].join('\r\n') + '\r\n' });
    return filas.length;
  };
  // Sólo lo de ESTA cuenta: desde que se creó y en las rutas de esta
  // cooperativa. Un usuario dado de baja deja sus turnos y vueltas (son
  // registro de trabajo), y el nombre se puede volver a usar —en otra
  // cooperativa, incluso—: sin este borde, el ZIP del nuevo traía lo del
  // anterior (revisión integral del 04/11, confirmado con prueba).
  const p = { p: unitId, empresa, ahora, creada: u.createdAt || 0 };
  const RUTAS = '(SELECT routeId FROM routes WHERE companyId = @empresa)';
  // Un turno viejo puede no tener la ruta anotada: entonces, por su combi
  const TURNO_DE_LA_EMPRESA = (a) => `(${a}.routeId IN ${RUTAS} OR (${a}.routeId IS NULL AND ${a}.vehicleId IN (SELECT vehicleId FROM vehicles WHERE companyId = @empresa)))`;
  // Mientras la manejaba: el dato de la combi cae dentro de uno de SUS
  // turnos de chofer en esa combi. EXISTS y no JOIN: dos turnos que se tocan
  // no duplican la fila.
  const suyo = (alias, col, t) => `EXISTS (SELECT 1 FROM shifts s WHERE s.personId = @p AND s.role = 'driver'
      AND s.startedAt >= @creada AND ${TURNO_DE_LA_EMPRESA('s')}
      AND s.vehicleId = ${alias}.${col} AND ${alias}.${t} >= s.startedAt AND ${alias}.${t} <= COALESCE(s.endedAt, s.lastSeenAt, @ahora))`;
  const deLaEmpresa = (alias) => `${alias}.routeId IN (SELECT routeId FROM routes WHERE companyId = @empresa)`;
  const cuenta = {};

  cuenta.persona = csv('persona.csv', ['Dato', 'Valor'], [
    ['Usuario', u.unitId], ['Nombre', u.name || u.driverName], ['Alias', u.alias], ['Rol', u.role],
    ['Ruta', u.routeId], ['Combi de hoy', u.vehicleId], ['Puede manejar cualquiera de su ruta', u.todaLaRuta ? 'sí' : 'no'],
    ['Cuenta creada', fechaHora(u.createdAt)], ['Último ingreso', fechaHora(u.lastLogin)],
    ['Versión de la app', u.appVersion ? `${u.appVersion} (${u.appVersionCode})${u.appActualizacion ? ' · actualización ' + u.appActualizacion : ''}` : ''],
    ['Consentimiento firmado', u.consentimientoFecha ? `${u.consentimientoFecha} · versión ${u.consentimientoVersion} · anotado por ${u.consentimientoPor}` : 'no anotado'],
    ['Aceptó la velocidad y la caja negra', u.consentimientoCaja ? 'sí' : 'no'],
    ['Contraseña', 'no se entrega: se guarda de forma irreversible y nadie puede leerla'],
  ]);
  cuenta.combis = csv('combis-habilitadas.csv', ['Combi'],
    db.prepare('SELECT vehicleId FROM habilitaciones WHERE personId = ? ORDER BY vehicleId').all(unitId).map(r => [r.vehicleId]));
  cuenta.turnos = csv('turnos.csv', ['Inicio', 'Fin', 'Duración (h:mm)', 'Combi', 'Ruta', 'Rol', 'Corregido a mano'],
    db.prepare(`SELECT startedAt, endedAt, lastSeenAt, vehicleId, routeId, role, corregido FROM shifts
                WHERE personId = @p AND startedAt >= @creada AND ${TURNO_DE_LA_EMPRESA('shifts')} ORDER BY startedAt`).all(p).map(t => [
      fechaHora(t.startedAt), t.endedAt ? fechaHora(t.endedAt) : 'en curso',
      duracionHm(Math.round(((t.endedAt ?? t.lastSeenAt) - t.startedAt) / 1000)), t.vehicleId, t.routeId,
      t.role === 'collector' ? 'cobrador' : 'chofer', t.corregido ? 'sí' : '']));
  cuenta.correcciones = csv('correcciones-de-turnos.csv', ['Cuándo', 'Quién', 'Qué', 'Antes', 'Después', 'Motivo'],
    db.prepare(`SELECT * FROM correcciones_turno WHERE personId = @p AND en >= @creada AND routeId IN ${RUTAS} ORDER BY en`).all(p).map(c => [
      fechaHora(c.en), c.quien, c.tipo,
      c.antesInicio ? `${fechaHora(c.antesInicio)} a ${fechaHora(c.antesFin)}` : '',
      `${fechaHora(c.despuesInicio)} a ${fechaHora(c.despuesFin)}`, c.motivo]));

  // Sus mensajes y los privados que le mandaron. Las fotos y los audios que
  // siguen guardados van como archivos aparte.
  const QUE = { chat: 'texto', voice: 'nota de voz', photo: 'foto', sos: 'SOS' };
  let fotos = 0, audios = 0;
  const filasMsj = db.prepare(`
    SELECT m.* FROM messages m
    WHERE (m.unitId = @p OR m.toPersonId = @p) AND ${deLaEmpresa('m')} AND m.timestamp >= @creada
    ORDER BY m.id`).all(p).map(m => {
    let archivo = '';
    // `data:audio/webm;codecs=opus;base64,…` es lo que graba la app web: los
    // parámetros del tipo se saltean (revisión integral del 04/11)
    const dm = m.data && /^data:([\w/+.-]+)(?:;[^;,]*)*?;base64,(.*)$/s.exec(m.data);
    if (dm && (m.kind === 'photo' || m.kind === 'voice')) {
      const d = new Date(m.timestamp);
      const sello = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
      archivo = `${m.kind === 'photo' ? 'fotos' : 'audios'}/${sello}-${m.id}.${EXT_MEDIA[dm[1]] || 'bin'}`;
      archivos.push({ nombre: archivo, datos: Buffer.from(dm[2], 'base64') });
      if (m.kind === 'photo') fotos++; else audios++;
    }
    return [
      fechaHora(m.timestamp), m.unitId === unitId ? 'lo mandó' : `se lo mandó ${m.driverName || m.unitId}`,
      QUE[m.kind] || m.kind,
      m.toPersonId ? `privado con ${m.toPersonId === unitId ? m.unitId : m.toPersonId}` : m.toVehicleId ? `privado de la combi ${m.toVehicleId}` : `grupo de la ruta ${m.routeId}`,
      m.text, m.duration, archivo || ((m.kind === 'photo' || m.kind === 'voice') ? 'ya no se conserva' : ''),
      m.kind === 'sos' && m.lat != null ? `${m.lat}, ${m.lng}` : '',
      m.evidencia ? `guardado como evidencia: ${m.evidenciaMotivo}` : '',
    ];
  });
  cuenta.mensajes = csv('mensajes.csv', ['Cuándo', 'Quién', 'Qué', 'Dónde', 'Texto o pie', 'Duración (s)', 'Archivo', 'Ubicación (SOS)', 'Evidencia'], filasMsj);

  // Mientras manejaba
  cuenta.vueltas = csv('vueltas.csv', ['Inicio', 'Fin', 'Duración (h:mm)', 'Combi', 'Ruta', 'Velocidad media (km/h)', 'Entera'],
    db.prepare(`SELECT * FROM laps l WHERE ${suyo('l', 'unitId', 'startedAt')} ORDER BY l.startedAt`).all(p).map(l => [
      fechaHora(l.startedAt), fechaHora(l.finishedAt), duracionHm(l.durationSec), l.unitId, l.routeId, l.avgSpeed, l.parcial ? 'no (empezó a mitad de ruta)' : 'sí']));
  cuenta.tramos = csv('tramos.csv', ['Inicio', 'Fin', 'Duración (h:mm)', 'Combi', 'Ruta', 'Tramo', 'Entero'],
    db.prepare(`SELECT * FROM legs l WHERE ${suyo('l', 'unitId', 'startedAt')} ORDER BY l.startedAt`).all(p).map(l => [
      fechaHora(l.startedAt), fechaHora(l.finishedAt), duracionHm(l.durationSec), l.unitId, l.routeId, l.leg, l.parcial ? 'no' : 'sí']));
  cuenta.desvios = csv('desvios.csv', ['Inicio', 'Fin', 'Combi', 'Ruta', 'Máximo (m)', 'Umbral (m)', 'Cómo terminó'],
    db.prepare(`SELECT * FROM deviations d WHERE ${suyo('d', 'vehicleId', 'startedAt')} ORDER BY d.startedAt`).all(p).map(d => [
      fechaHora(d.startedAt), d.endedAt ? fechaHora(d.endedAt) : '', d.vehicleId, d.routeId, d.maxM, d.umbralM, d.cierre]));
  cuenta.paradas = csv('paradas.csv', ['Inicio', 'Fin', 'Combi', 'Ruta', 'Ubicación', 'Avisó tráfico', 'Cómo terminó'],
    db.prepare(`SELECT * FROM paradas x WHERE ${suyo('x', 'vehicleId', 'startedAt')} ORDER BY x.startedAt`).all(p).map(x => [
      fechaHora(x.startedAt), x.endedAt ? fechaHora(x.endedAt) : '', x.vehicleId, x.routeId,
      x.lat != null ? `${x.lat}, ${x.lng}` : '', x.confirmado ? 'sí' : 'no', x.cierre]));
  cuenta.cortes = csv('cortes-de-senal.csv', ['Desde', 'Hasta', 'Combi', 'Ruta', 'Dónde se cortó', 'Dónde volvió', 'Cómo terminó', 'Conexión', 'Operador'],
    db.prepare(`SELECT * FROM huecos h WHERE ${suyo('h', 'vehicleId', 'startedAt')} ORDER BY h.startedAt`).all(p).map(h => [
      fechaHora(h.startedAt), h.endedAt ? fechaHora(h.endedAt) : '', h.vehicleId, h.routeId,
      h.latDesde != null ? `${h.latDesde}, ${h.lngDesde}` : '', h.latHasta != null ? `${h.latHasta}, ${h.lngHasta}` : '', h.cierre,
      operadores.CONEXION_ES[h.red] || '', operadores.nombreDeOperador(h.operador) || '']));
  cuenta.presencia = csv('presencia.csv', ['Cuándo', 'Combi', 'Ruta', 'Estado', 'Ubicación'],
    db.prepare(`SELECT * FROM presencia_log x WHERE ${suyo('x', 'vehicleId', 'cuando')} ORDER BY x.cuando`).all(p).map(x => [
      fechaHora(x.cuando), x.vehicleId, x.routeId, x.estado, x.lat != null ? `${x.lat}, ${x.lng}` : '']));
  cuenta.anomalias = csv('anomalias.csv', ['Cuándo', 'Combi', 'Ruta', 'Tipo', 'Valor', 'Detalle'],
    db.prepare(`SELECT * FROM anomalias x WHERE ${suyo('x', 'vehicleId', 'cuando')} ORDER BY x.cuando`).all(p).map(x => [
      fechaHora(x.cuando), x.vehicleId, x.routeId, x.tipo, x.valor, x.detalle]));

  // La velocidad y la caja negra, lo que salió de SU teléfono
  cuenta.excesos = csv('excesos-de-velocidad.csv', ['Cuándo', 'Duración (s)', 'Combi', 'Ruta', 'Máxima sostenida (km/h)', 'Límite (km/h)', 'Ubicación', 'Error del GPS (m)'],
    db.prepare('SELECT * FROM excesos WHERE personId = @p AND companyId = @empresa AND startedAt >= @creada ORDER BY startedAt').all(p).map(x => [
      fechaHora(x.startedAt), x.durationSec, x.vehicleId, x.routeId, x.maxKmh, x.limiteKmh, `${x.lat}, ${x.lng}`, x.precision]));
  const PUNTO = (x) => [fechaHora(x.cuando), x.vehicleId, x.lat, x.lng, x.kmh == null ? '' : Math.round(x.kmh), x.precision];
  cuenta.detalle = csv('recorrido-ultimas-72-horas.csv', ['Cuándo', 'Combi', 'Latitud', 'Longitud', 'Velocidad (km/h)', 'Error del GPS (m)'],
    caja.detalleDe(unitId, p.creada).filter(x => rutaDeEmpresa(x.routeId, empresa)).map(PUNTO));
  cuenta.congelado = csv('cajas-negras.csv', ['Cuándo', 'Combi', 'Latitud', 'Longitud', 'Velocidad (km/h)', 'Error del GPS (m)', 'Caja', 'Se guarda hasta'],
    db.prepare(`SELECT x.*, c.vehicleId, c.guardarHasta FROM cajas_puntos x JOIN cajas c ON c.id = x.cajaId
                WHERE x.personId = @p AND c.companyId = @empresa AND x.cuando >= @creada ORDER BY x.cajaId, x.cuando`).all(p)
      .map(x => [...PUNTO(x), x.cajaId, fechaHora(x.guardarHasta)]));

  // Sus grabaciones de recorrido, con los puntos
  const grab = db.prepare('SELECT * FROM recordings WHERE personId = @p AND companyId = @empresa AND createdAt >= @creada ORDER BY createdAt').all(p);
  for (const g of grab) archivos.push({ nombre: `grabaciones/${g.id}.json`, datos: g.puntos });
  cuenta.grabaciones = csv('grabaciones.csv', ['Cuándo', 'Nombre', 'Ruta', 'Puntos', 'Largo (m)', 'Archivo'],
    grab.map(g => [fechaHora(g.createdAt), g.nombre, g.routeId, g.cantidad, g.largoM, `grabaciones/${g.id}.json`]));

  // La Actividad donde ella hizo algo o se lo hicieron
  const TIPO = { acceso: 'acceso', operacion: 'operación', gestion: 'gestión' };
  cuenta.actividad = csv('actividad.csv', ['Cuándo', 'Quién', 'Qué', 'Sobre', 'Detalle', 'Ruta', 'Tipo'],
    db.prepare(`SELECT * FROM audit WHERE companyId = @empresa AND (actor = @p OR target = @p) AND timestamp >= @creada ORDER BY id`).all(p).map(a => [
      fechaHora(a.timestamp), a.actor, a.action, a.target, a.detail, a.routeId, TIPO[a.clase] || a.clase]));

  const emp = companyOf(empresa);
  const leeme = [
    `TODO LO QUE EL SISTEMA TIENE DE ${String(u.name || u.driverName || u.unitId).toUpperCase()} (usuario ${u.unitId})`,
    '',
    `Empresa: ${emp ? emp.name : empresa} — responsable de estos datos (Ley N.º 29733).`,
    `Generado el ${fechaHora(ahora)} por ${quien}. Las horas están en ${husoDelServidor(ahora)}.`,
    '',
    'Qué hay en cada archivo (CSV separados por punto y coma; se abren con Excel o Google Sheets):',
    `  persona.csv                 su cuenta: nombre, rol, ruta, combi, consentimiento (${cuenta.persona} datos)`,
    `  combis-habilitadas.csv      las combis que puede elegir al salir (${cuenta.combis})`,
    `  turnos.csv                  sus turnos: cuándo entró y salió, en qué combi (${cuenta.turnos})`,
    `  correcciones-de-turnos.csv  las horas que se corrigieron a mano, quién y por qué (${cuenta.correcciones})`,
    `  mensajes.csv                lo que mandó al chat y los privados que le mandaron (${cuenta.mensajes})`,
    `  fotos/ y audios/            las fotos (${fotos}) y notas de voz (${audios}) suyas que todavía se conservan`,
    `  vueltas.csv, tramos.csv     las vueltas (${cuenta.vueltas}) y medias vueltas (${cuenta.tramos}) mientras manejaba`,
    `  desvios.csv                 las veces que se salió del recorrido mientras manejaba (${cuenta.desvios})`,
    `  paradas.csv                 las detenciones largas mientras manejaba (${cuenta.paradas})`,
    `  cortes-de-senal.csv         los cortes de señal de su teléfono mientras manejaba (${cuenta.cortes})`,
    `  presencia.csv               cuándo salió a ruta, se ausentó o terminó (${cuenta.presencia})`,
    `  anomalias.csv               posiciones raras que el sistema anotó (${cuenta.anomalias})`,
    `  excesos-de-velocidad.csv    las veces que pasó el límite de forma sostenida (${cuenta.excesos})`,
    `  recorrido-ultimas-72-horas.csv   por dónde fue y a qué velocidad, si la empresa prendió la caja negra (${cuenta.detalle})`,
    `  cajas-negras.csv            sus posiciones guardadas alrededor de un SOS o un accidente (${cuenta.congelado})`,
    `  grabaciones.csv y grabaciones/   los recorridos que grabó, con sus puntos (${cuenta.grabaciones})`,
    `  actividad.csv               lo que hizo en el sistema o le hicieron: ingresos, altas, cambios (${cuenta.actividad})`,
    '',
    'Lo que NO está, y por qué:',
    '  - La contraseña: se guarda de forma irreversible y nadie puede leerla.',
    '  - Lo que escribieron otras personas en el chat del grupo: son datos de ellas.',
    '  - El estado del teléfono: no se guarda, sólo se ve el último valor. La posición, tampoco,',
    '    salvo la caja negra de arriba (72 horas) y los lugares sueltos de los otros archivos.',
    '  - Lo que ya se borró por los plazos de conservación (ver /privacidad): el chat a los 30 días,',
    '    las vueltas y desvíos a los 120, los turnos a los 365, la actividad según su tipo.',
    '',
    'Para corregir algo o pedir que se borre, hablar con la central de la empresa.',
  ].join('\r\n');
  archivos.unshift({ nombre: 'LEEME.txt', datos: '﻿' + leeme + '\r\n' });
  return { archivos, cuenta, fotos, audios };
}

app.get('/admin/users/:unitId/datos.zip', requireDispatch, (req, res) => {
  const chequeo = cuentaEnAlcance(req, req.params.unitId, { gestion: false });
  if (chequeo.error) return res.status(chequeo.error).json({ error: chequeo.msg });
  const { archivos, fotos, audios } = datosDePersona(chequeo.user.unitId, req.empresa, req.dispatchUser.unitId);
  // Topes con un error claro: el ZIP es sin ZIP64 (hasta 65 535 archivos) y
  // se arma en memoria (revisión integral del 04/11). Con 30 días de chat,
  // una persona real está muy lejos de los dos.
  const pesa = archivos.reduce((t, a) => t + (Buffer.isBuffer(a.datos) ? a.datos.length : Buffer.byteLength(String(a.datos))), 0);
  if (archivos.length > 20_000 || pesa > 500 * 1024 * 1024) {
    return res.status(413).json({ error: `Son demasiados datos para un solo archivo (${archivos.length} archivos, ${Math.round(pesa / 1048576)} MB). Pídelo al soporte del sistema` });
  }
  const zip = crearZip(archivos);
  audit(req.dispatchUser.unitId, 'datos_exportados', chequeo.user.unitId,
    `${archivos.length} archivos (${fotos} fotos, ${audios} audios), ${Math.round(zip.length / 1024)} kB`, chequeo.user.routeId);
  const hoy = new Date();
  const fecha = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="datos-${chequeo.user.unitId}-${fecha}.zip"`);
  res.send(zip);
});

// Las combis que puede manejar una persona (habilitaciones, 30/10). Se manda
// la lista entera: { combis: [...], todaLaRuta, actual? }. `actual` cambia la
// combi de hoy —lo que antes sólo se podía con baja y alta—, con la misma
// regla que la puerta: no a alguien en ruta. Un Despacho de ruta habilita
// sólo combis de su ruta; una combi de otra empresa no existe.
app.post('/admin/users/:unitId/combis', requireDispatch, (req, res) => {
  const unitId = String(req.params.unitId);
  const chequeo = cuentaEnAlcance(req, unitId);
  if (chequeo.error) return res.status(chequeo.error).json({ error: chequeo.msg });
  const u = db.prepare(USUARIO_COMPLETO).get(unitId);
  if (u.role !== 'driver' && u.role !== 'collector') {
    return res.status(400).json({ error: 'Sólo los choferes y los cobradores van en una combi' });
  }
  const pedidas = Array.isArray(req.body?.combis) ? req.body.combis.map(idLimpio) : null;
  if (!pedidas || pedidas.some(c => !c)) return res.status(400).json({ error: 'Falta la lista de combis' });
  const combis = Array.from(new Set(pedidas));
  // Un Despacho de ruta maneja sólo las combis de SU ruta: las de otras que
  // la persona ya tenía (se las dio el supervisor) vienen en la lista —el
  // panel la arma con todas— y se conservan tal cual; antes daba 403 al
  // guardar, o las borraba si no venían (revisión previa a la APK).
  const existentes = new Set(db.prepare('SELECT vehicleId FROM habilitaciones WHERE personId = ?')
    .all(unitId).map(h => h.vehicleId));
  const enAlcance = (veh) => !req.scope || veh.routeId === req.scope;
  for (const c of combis) {
    const veh = vehicleOf(c);
    if (!veh || veh.companyId !== req.empresa) return res.status(400).json({ error: `El vehículo ${c} no existe` });
    if (!enAlcance(veh) && !existentes.has(c) && c !== u.vehicleId) {
      return res.status(403).json({ error: `${c} pertenece a otra ruta` });
    }
  }
  const actual = req.body?.actual ? idLimpio(req.body.actual) : u.vehicleId;
  if (!actual || !combis.includes(actual)) {
    return res.status(400).json({ error: `${actual || 'La combi de hoy'} tiene que estar entre las habilitadas` });
  }
  if (actual !== u.vehicleId && enRutaEn(u)) {
    return res.status(409).json({ error: `Está en ruta en ${u.vehicleId}: tiene que salir de ruta antes de cambiarlo de combi.` });
  }
  const todaLaRuta = req.body?.todaLaRuta === true ? 1 : 0;
  db.transaction(() => {
    if (req.scope) {
      db.prepare('DELETE FROM habilitaciones WHERE personId = ? AND vehicleId IN (SELECT vehicleId FROM vehicles WHERE routeId = ?)')
        .run(unitId, req.scope);
    } else {
      db.prepare('DELETE FROM habilitaciones WHERE personId = ?').run(unitId);
    }
    const ins = db.prepare('INSERT OR IGNORE INTO habilitaciones (personId, vehicleId, createdAt) VALUES (?, ?, ?)');
    for (const c of combis) if (enAlcance(vehicleOf(c))) ins.run(unitId, c, Date.now());
    db.prepare('UPDATE users SET todaLaRuta = ? WHERE unitId = ?').run(todaLaRuta, unitId);
  })();
  if (actual !== u.vehicleId) cambiarCombiDe(unitId, actual, req.dispatchUser.unitId);
  audit(req.dispatchUser.unitId, 'combis', unitId,
    combis.join(', ') + (todaLaRuta ? ' · cualquiera de su ruta' : ''), vehicleOf(actual)?.routeId || u.routeId);
  res.json({ ok: true, combis, todaLaRuta: !!todaLaRuta, actual });
});

// Corregir la identidad de alguien ya cargado: las cuentas que venían del
// modelo viejo quedaron con el código de la unidad como nombre, y un alias
// se pone o se saca sin dar de baja a nadie.
app.post('/admin/users/:unitId/identity', requireDispatch, (req, res) => {
  const unitId = String(req.params.unitId);
  const name = String(req.body?.name || '').trim().slice(0, 60);
  const alias = String(req.body?.alias || '').trim().slice(0, 30) || null;
  if (!name) return res.status(400).json({ error: 'El nombre es obligatorio' });
  const chequeo = cuentaEnAlcance(req, unitId);
  if (chequeo.error) return res.status(chequeo.error).json({ error: chequeo.msg });
  // driverName es lo que se muestra: el alias si lo tiene, el nombre si no
  db.prepare('UPDATE users SET name = ?, alias = ?, driverName = ? WHERE unitId = ?')
    .run(name, alias, alias || name, unitId);

  // Al que está conectado se le actualiza el nombre en vivo, en su perfil y
  // en la unidad del mapa: si no, seguiría firmando el chat como antes.
  const prof = profiles.get(unitId);
  if (prof) {
    prof.name = name;
    prof.alias = alias;
    prof.driverName = alias || name;
    const veh = prof.vehicleId ? units.get(prof.vehicleId) : null;
    if (veh && prof.role === 'driver') {
      veh.driverName = alias || name;
      scheduleStateBroadcast(veh.routeId, true);
    }
  }
  audit(req.dispatchUser.unitId, 'editar_identidad', unitId,
    alias ? `${name} (${alias})` : name, chequeo.user.routeId);
  res.json({ ok: true, name, alias });
});

app.post('/admin/users/:unitId/password', requireDispatch, (req, res) => {
  const unitId = String(req.params.unitId);
  const password = String(req.body?.password || '');
  if (password.length < CLAVE_MINIMA || password.length > 64) {
    return res.status(400).json({ error: `La contraseña nueva necesita mínimo ${CLAVE_MINIMA} caracteres` });
  }
  if (claveConEspacios(password)) return res.status(400).json({ error: CLAVE_SIN_ESPACIOS });
  const chequeo = cuentaEnAlcance(req, unitId);
  if (chequeo.error) return res.status(chequeo.error).json({ error: chequeo.msg });
  db.prepare('UPDATE users SET passHash = ? WHERE unitId = ?').run(hashPassword(password), unitId);
  // Las sesiones viejas dejan de valer y la unidad conectada vuelve al login
  kickUnit(unitId, 'Despacho reseteó tu contraseña. Ingresa con la nueva.');
  audit(req.dispatchUser.unitId, 'reset_clave', unitId, null, chequeo.user.routeId);
  console.log(`Contraseña reseteada por Despacho: ${unitId}`);
  res.json({ ok: true });
});

app.delete('/admin/users/:unitId', requireDispatch, (req, res) => {
  const unitId = String(req.params.unitId);
  if (unitId === DISPATCH_ID) {
    return res.status(400).json({ error: 'La cuenta de Despacho no se puede eliminar' });
  }
  const chequeo = cuentaEnAlcance(req, unitId);
  if (chequeo.error) return res.status(chequeo.error).json({ error: chequeo.msg });
  db.prepare('DELETE FROM users WHERE unitId = ?').run(unitId);
  borrarLoDeLaPersona(unitId);
  kickUnit(unitId, 'Tu acceso fue dado de baja por Despacho.');
  audit(req.dispatchUser.unitId, 'baja', unitId, null, chequeo.user.routeId);
  console.log(`Baja de unidad por Despacho: ${unitId}`);
  res.json({ ok: true });
});

// Últimos movimientos: logins, altas, resets, bajas y SOS. Desde 0.9 se
// filtran por clase (`?clase=gestion`: lo que hay que poder contestar meses
// después, sin los logins de por medio) y se pagina hacia atrás
// (`?antes=<id>`, el `id` del último que se recibió).
const POR_PAGINA_AUDIT = 100;
app.get('/admin/audit', requireDispatch, (req, res) => {
  const clase = AUDIT_CLASES[req.query.clase] ? req.query.clase : null;
  const antes = Number(req.query.antes) || null;
  const events = db.prepare(`
    SELECT id, actor, action, target, detail, routeId, clase, timestamp FROM audit
    WHERE companyId = @empresa
      AND (@scope IS NULL OR routeId = @scope)
      AND (@clase IS NULL OR clase = @clase)
      AND (@antes IS NULL OR id < @antes)
    ORDER BY id DESC LIMIT ${POR_PAGINA_AUDIT + 1}
  `).all({ empresa: req.empresa, scope: req.scope, clase, antes });
  const hayMas = events.length > POR_PAGINA_AUDIT;
  res.json({
    events: events.slice(0, POR_PAGINA_AUDIT), hayMas,
    plazos: Object.fromEntries(Object.entries(AUDIT_CLASES).filter(([c]) => c !== 'central').map(([c, v]) => [c, v.dias])),
  });
});

// ─── AVISOS DEL NIVEL DE ARRIBA ──────────────────────────────
// El panel de Despacho los muestra como banner hasta que alguien los marque
// vistos. Un despachador atado a una ruta ve los de toda la cooperativa
// (la deuda es de la cooperativa) más los de SU ruta; los de otra ruta no.
app.get('/admin/avisos', requireDispatch, (req, res) => {
  const avisos = db.prepare(`
    SELECT id, routeId, texto, creadoEn FROM notices
    WHERE companyId = @empresa AND vistoEn IS NULL
      AND (routeId IS NULL OR @scope IS NULL OR routeId = @scope)
    ORDER BY id DESC LIMIT 10
  `).all({ empresa: req.empresa, scope: req.scope || null });
  res.json({ avisos });
});

// Marcar visto es de la cooperativa entera: el aviso es un mensaje del
// nivel de arriba a la empresa, y con que UNO lo lea alcanza — quién y
// cuándo quedan en la fila y en la auditoría, para poder responder "se
// les avisó tal día y lo vio tal persona".
app.post('/admin/avisos/:id/visto', requireDispatch, (req, res) => {
  const aviso = db.prepare(`
    SELECT id, routeId, texto FROM notices
    WHERE id = @id AND companyId = @empresa AND vistoEn IS NULL
      AND (routeId IS NULL OR @scope IS NULL OR routeId = @scope)
  `).get({ id: Number(req.params.id) || -1, empresa: req.empresa, scope: req.scope || null });
  // El de otra empresa (o de otra ruta) se responde como inexistente,
  // igual que todo lo demás detrás de /admin.
  if (!aviso) return res.status(404).json({ error: 'Ese aviso no existe' });
  db.prepare('UPDATE notices SET vistoEn = ?, vistoPor = ? WHERE id = ?')
    .run(Date.now(), req.dispatchUser.unitId, aviso.id);
  audit(req.dispatchUser.unitId, 'aviso_visto', String(aviso.id),
    aviso.texto.slice(0, 80), aviso.routeId);
  res.json({ ok: true });
});

// Contestarle a la central, sobre un aviso o por iniciativa propia. Es de la
// cooperativa entera como el visto, y queda firmado. Contestar un aviso
// también lo da por visto: el que responde, leyó.
app.post('/admin/central', requireDispatch, (req, res) => {
  if (!central) return res.status(404).json({ error: 'La central no recibe mensajes en este servidor' });
  let aviso = null;
  if (req.body?.avisoId) {
    aviso = db.prepare(`SELECT id, routeId, vistoEn FROM notices
      WHERE id = @id AND companyId = @empresa AND (routeId IS NULL OR @scope IS NULL OR routeId = @scope)`)
      .get({ id: Number(req.body.avisoId) || -1, empresa: req.empresa, scope: req.scope || null });
    if (!aviso) return res.status(404).json({ error: 'Ese aviso no existe' });
  }
  const r = central.responder({ companyId: req.empresa, noticeId: aviso ? aviso.id : null,
    autor: req.dispatchUser.unitId, texto: req.body?.texto, envio: req.body?.envio });
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  if (aviso && !aviso.vistoEn) {
    db.prepare('UPDATE notices SET vistoEn = ?, vistoPor = ? WHERE id = ?').run(Date.now(), req.dispatchUser.unitId, aviso.id);
  }
  if (!r.repetido) audit(req.dispatchUser.unitId, 'mensaje_a_central', aviso ? String(aviso.id) : null, r.texto.slice(0, 80), aviso ? aviso.routeId : null);
  res.json({ ok: true });
});

// Gestión del desvío de una ruta: a partir de cuántos metros se considera
// fuera, y silenciarlo un rato cuando el desvío es conocido (una obra, un
// desfile, un embotellamiento que ya está avisado).
app.post('/admin/routes/:routeId/desvio', requireDispatch, (req, res) => {
  const routeId = String(req.params.routeId);
  const veto = vetoDeRuta(req, routeId);
  if (veto) return res.status(veto.error).json({ error: veto.msg });
  const ruta = routeOf(routeId);

  let umbral = ruta.desvioMaxM || DESVIO_DEFECTO_M;
  if (req.body?.umbralM !== undefined) {
    const v = Number(req.body.umbralM);
    // Menos de 50 m (media cuadra) es ruido de GPS; más de 1500 m ya no
    // detecta nada. Entre esos dos hay margen para una ruta de centro
    // apretada y para un tramo de carretera abierta.
    if (!Number.isFinite(v) || v < 50 || v > 1500) {
      return res.status(400).json({ error: 'El umbral va entre 50 y 1500 metros' });
    }
    umbral = Math.round(v);
  }

  let mudoHasta = ruta.desvioMudoHasta || null;
  if (req.body?.silenciarMin !== undefined) {
    const m = Number(req.body.silenciarMin);
    if (!Number.isFinite(m) || m < 0 || m > 720) {
      return res.status(400).json({ error: 'Se puede silenciar hasta 12 horas' });
    }
    mudoHasta = m > 0 ? Date.now() + m * 60_000 : null;
  }

  db.prepare('UPDATE routes SET desvioMaxM = ?, desvioMudoHasta = ? WHERE routeId = ?')
    .run(umbral, mudoHasta, routeId);
  audit(req.dispatchUser.unitId, 'desvio_config', routeId,
    `umbral ${umbral} m` + (mudoHasta ? ` · silenciado hasta ${new Date(mudoHasta).toLocaleTimeString('es-PE')}` : ' · sin silenciar'),
    routeId);
  scheduleStateBroadcast(routeId, true);
  res.json({ ok: true, umbralM: umbral, mudoHasta });
});

// ─── INFORMES ────────────────────────────────────────────────
// CSV para que la cooperativa se lleve los números a una planilla. Se elige
// CSV y no PDF a propósito: se abre en Excel, se puede sumar y filtrar, y no
// necesita ninguna librería en el servidor.
//
// Cada informe empieza con una línea que dice CON QUÉ SE MIDIÓ. Es la parte
// más importante: un informe de brechas sacado de una ruta sin recorrido
// cargado da números que parecen precisos y no lo son, y eso es peor que no
// tener informe.

// Escapar para CSV (comillas, punto y coma —que es lo que espera el Excel en
// español—, y la defensa contra fórmulas) vive en server/csv.js: puro, con
// suite. Ver REVISION-2026-09-08.md, S4.
const { csvValor, csvLinea } = require('./csv');

function fechaHora(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
// En qué hora están las columnas del informe. Un CSV impreso y llevado a una
// reunión no tiene cómo decirlo, y las horas de `fechaHora` son las LOCALES
// del servidor: si el despliegue corre sin `TZ`, son cinco horas corridas y
// nada en el papel lo delata (revisión del 10/9, E15). Se escribe el nombre
// de la zona tal como la ve Node y el corrimiento contra UTC.
function husoDelServidor(ts = Date.now()) {
  let zona = '';
  try { zona = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}
  const min = -new Date(ts).getTimezoneOffset();
  const signo = min < 0 ? '-' : '+';
  const abs = Math.abs(min);
  const off = `UTC${signo}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return zona ? `${zona} (${off})` : off;
}

function duracionHm(sec) {
  if (sec === null || sec === undefined) return '';
  // Se redondea a minutos PRIMERO y después se parte en horas: al revés,
  // 4 h 59 min 59 s salía como "4:60".
  const min = Math.round(sec / 60);
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
}

// Rango pedido, con tope de 90 días para que un informe no se lleve la base
function rangoDe(req) {
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  let desde = Number(req.query?.desde);
  let hasta = Number(req.query?.hasta);
  if (!Number.isFinite(desde)) desde = hoy.getTime();
  if (!Number.isFinite(hasta)) hasta = Date.now();
  // Dentro de lo que una fecha puede ser: `desde=1e20` terminaba en un
  // `toISOString` que tiraba RangeError y el informe salía en 500 (22/9).
  const tope = Date.now() + 86400_000;
  desde = Math.min(Math.max(0, desde), tope);
  hasta = Math.min(Math.max(0, hasta), tope);
  if (hasta < desde) [desde, hasta] = [hasta, desde];
  const TOPE = 90 * 86400_000;
  if (hasta - desde > TOPE) desde = hasta - TOPE;
  return { desde, hasta };
}

// Todo informe se limita a las rutas de la empresa que lo pide. Va como
// subconsulta y no como join para no multiplicar filas. Las tablas de datos
// (vueltas, turnos, mensajes) no guardan la empresa: la heredan de su ruta,
// que es la única fuente de verdad de a quién pertenece cada cosa.
const RUTAS_DE_LA_EMPRESA = '(SELECT routeId FROM routes WHERE companyId = @empresa)';

const INFORMES = {
  // Vueltas por unidad: cuántas, cuánto tardaron, a qué velocidad
  vueltas: (filtro) => {
    // El informe SÍ va en orden cronológico —se lee de arriba abajo—, pero el
    // orden se hace ACÁ y no en SQL. Pedírselo al motor lo empuja al índice
    // por fecha, que le ahorra el sort a cambio de traerse el rango de todas
    // las cooperativas y descartar el 98 %: es el mismo canje que hacía lenta
    // la pantalla del gerente (ver ahí y `COSTOS.md` §3). Ordenar unas
    // decenas de miles de filas en JS cuesta milisegundos.
    const filas = db.prepare(`
      SELECT unitId, routeId, startedAt, finishedAt, durationSec, avgSpeed, brechaProm,
             objetivoSec, parcial, progresoInicial
      FROM laps
      WHERE finishedAt BETWEEN @desde AND @hasta
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
    `).all(filtro).sort((a, b) => a.finishedAt - b.finishedAt);
    return {
      nombre: 'vueltas',
      // El objetivo va AL LADO de la brecha: sin él, la columna "Brecha
      // promedio" es un número sin vara. Y tiene que ser el de esa vuelta y no
      // el de hoy, porque el que abre el CSV el mes que viene no tiene forma
      // de saber cuál regía ese martes.
      //
      // Las parciales van EN LA MISMA LISTA, con su columna: sacarlas dejaría
      // un CSV que no cuadra con lo que se vio en pantalla, y ponerlas sin
      // marcar es lo que hacía el sistema antes. La columna dice por qué esa
      // fila dura la mitad que las otras.
      //
      // Y lo dice como un HECHO ("arrancó al 62 %"), no como una acusación
      // ("se metió a mitad de ruta"): una vuelta arranca a mitad de circuito
      // porque el chofer se enganchó ahí, pero TAMBIÉN porque estuvo sin
      // señal más de tres minutos y la medición se cortó. Este CSV se
      // imprime y se lleva a una reunión — no puede afirmar la causa cuando
      // sólo conoce el efecto.
      cabecera: ['Unidad', 'Ruta', 'Inicio', 'Fin', 'Duración (h:mm)', 'Minutos',
        'Velocidad media (km/h)', 'Brecha promedio (m:ss)', 'Objetivo de esa vuelta (m:ss)',
        'Vuelta entera', 'Arrancó al % del circuito'],
      filas: filas.map(l => [
        l.unitId, l.routeId, fechaHora(l.startedAt), fechaHora(l.finishedAt),
        duracionHm(l.durationSec), Math.round(l.durationSec / 60), l.avgSpeed,
        // Vacío en las vueltas anteriores a que esto existiera, y en las que
        // no tuvieron con quién compararse. Vacío es más honesto que un cero.
        l.brechaProm === null ? '' : formatMinutes(l.brechaProm / 60),
        l.objetivoSec ? formatMinutes(l.objetivoSec / 60) : '',
        l.parcial ? 'no — la medición no arrancó en el inicio' : 'sí',
        l.progresoInicial === null || l.progresoInicial === undefined
          ? '' : `${Math.round(l.progresoInicial * 100)} %`,
      ]),
    };
  },

  // Medias vueltas: cada ida y cada retorno que se completó. Es el informe que
  // contesta "hizo la ida y se fue" — un día con muchas más idas que retornos
  // tiene una explicación, y hasta ahora ni siquiera se podía formular la
  // pregunta porque el dato no se guardaba.
  tramos: (filtro) => {
    // Orden en JS, por lo mismo que el informe de vueltas
    const filas = db.prepare(`
      SELECT unitId, routeId, leg, startedAt, finishedAt, durationSec, parcial
      FROM legs
      WHERE finishedAt BETWEEN @desde AND @hasta
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
    `).all(filtro).sort((a, b) => a.finishedAt - b.finishedAt);
    return {
      nombre: 'tramos',
      cabecera: ['Unidad', 'Ruta', 'Tramo', 'Inicio', 'Fin', 'Duración (h:mm)', 'Minutos',
        'Tramo entero'],
      filas: filas.map(t => [
        t.unitId, t.routeId, t.leg === 'vuelta' ? 'vuelta (retorno)' : 'ida',
        fechaHora(t.startedAt), fechaHora(t.finishedAt),
        duracionHm(t.durationSec), Math.round(t.durationSec / 60),
        t.parcial ? 'no — se enganchó empezado' : 'sí',
      ]),
    };
  },

  // Horas por persona, salidas de los turnos
  horas: (filtro) => {
    const filas = db.prepare(`
      SELECT s.personId, s.vehicleId, s.routeId, s.role, s.startedAt, s.endedAt, s.lastSeenAt,
             u.name, u.alias,
             -- La última corrección a mano, si hubo (PENDIENTES 0.6)
             (SELECT c.tipo || ' · ' || c.quien || ' · ' || c.motivo FROM correcciones_turno c
              WHERE c.turnoId = s.id ORDER BY c.id DESC LIMIT 1) AS correccion
      FROM shifts s
      LEFT JOIN users u ON u.unitId = s.personId
      WHERE ${TURNOS_EN_VENTANA}
        AND s.routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR s.routeId = @ruta)
      ORDER BY s.startedAt
    `).all(filtro);
    // Las horas son las DEL PERÍODO: el turno que cruza el borde se recorta,
    // y el abierto cuenta hasta la última señal que se le vio, nunca hasta
    // el momento de bajar el archivo (REVISION-2026-09-10.md, L1 y L11).
    return {
      nombre: 'horas',
      cabecera: ['Persona', 'Nombre', 'Alias', 'Rol', 'Unidad', 'Ruta', 'Entrada', 'Salida', 'Horas en el período (h:mm)', 'Abierto', 'Última señal',
                 'Corrección a mano'],
      filas: filas.map(t => [
        t.personId, t.name, t.alias,
        t.role === 'collector' ? 'cobrador' : 'chofer',
        t.vehicleId, t.routeId,
        fechaHora(t.startedAt), fechaHora(t.endedAt),
        duracionHm(duracionTurnoSec(t, filtro.desde, filtro.hasta)),
        t.endedAt ? 'no' : 'sí',
        fechaHora(t.lastSeenAt),
        t.correccion || '',
      ]),
    };
  },

  // Emergencias
  sos: (filtro) => {
    const filas = db.prepare(`
      SELECT unitId, driverName, vehicleId, routeId, lat, lng, sosTipo, timestamp, atendidoPor, atendidoEn
      FROM messages
      WHERE kind = 'sos' AND timestamp BETWEEN @desde AND @hasta
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
      ORDER BY timestamp
    `).all(filtro);
    return {
      nombre: 'sos',
      // El tipo lo eligió el chofer DESPUÉS de disparar; sin elegir queda
      // "SOS" a secas. Con la columna, el informe deja de ser una lista
      // plana: tres fallas mecánicas y un accidente son conversaciones
      // distintas en la reunión.
      // Y quién lo atendió y cuánto tardó (31/10): el tiempo de respuesta es
      // lo primero que se pregunta después de una emergencia.
      cabecera: ['Cuándo', 'Quién', 'Usuario', 'Unidad', 'Ruta', 'Tipo', 'Latitud', 'Longitud',
                 'Atendido por', 'Atendido', 'Minutos hasta atender'],
      filas: filas.map(m => [
        fechaHora(m.timestamp), m.driverName, m.unitId, m.vehicleId, m.routeId,
        SOS_TIPOS[m.sosTipo] || 'SOS',
        m.lat ?? '', m.lng ?? '',
        m.atendidoPor || '', m.atendidoEn ? fechaHora(m.atendidoEn) : '',
        m.atendidoEn ? Math.max(0, Math.round((m.atendidoEn - m.timestamp) / 60_000)) : '',
      ]),
    };
  },

  // Los mensajes: chat, notas de voz y fotos. El único informe que tocaba
  // `messages` era el de SOS, así que una foto de un accidente o el chat de
  // la mañana en que se decidió algo no quedaban en ningún papel
  // (REVISION-2026-09-10.md, E18).
  //
  // El CONTENIDO de la voz y de la foto NO va en el CSV, y no es un olvido:
  // son data-URL en base64 de hasta 2 MB cada una, y una sola fila de esas
  // hace un archivo que no abre en ninguna planilla. Va lo que sirve para
  // encontrarlas y contarlas —cuándo, quién, de qué combi, si fue al grupo o
  // en privado, cuánto dura la nota, el pie de la foto— y la marca de si el
  // medio TODAVÍA está: el chat guarda las últimas 30 con audio y las
  // anteriores quedan sin él, y eso hay que decirlo antes de que alguien vaya
  // a buscar una de hace un mes.
  mensajes: (filtro) => {
    const filas = db.prepare(`
      SELECT kind, unitId, driverName, vehicleId, toVehicleId, toPersonId, routeId, text, duration,
             CASE WHEN data IS NULL OR data = '' THEN 0 ELSE 1 END AS tieneMedio,
             timestamp, evidencia, evidenciaPor, evidenciaMotivo
      FROM messages
      WHERE kind IN ('chat', 'voice', 'photo') AND timestamp BETWEEN @desde AND @hasta
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
      ORDER BY timestamp
    `).all(filtro);
    const QUE = { chat: 'texto', voice: 'nota de voz', photo: 'foto' };
    return {
      nombre: 'mensajes',
      cabecera: ['Cuándo', 'Quién', 'Usuario', 'Unidad', 'Ruta', 'Qué', 'Para',
                 'Texto o pie de foto', 'Duración (s)', 'El audio o la foto siguen guardados', 'Evidencia'],
      filas: filas.map(m => [
        fechaHora(m.timestamp), m.driverName, m.unitId, m.vehicleId, m.routeId,
        QUE[m.kind] || m.kind,
        // Al grupo de la ruta, o en privado con una combi. Lo primero que se
        // pregunta de un mensaje es quién lo vio.
        m.toPersonId ? `privado personal con ${m.toPersonId}`
          : m.toVehicleId ? `privado con la combi ${m.toVehicleId}` : 'al grupo de la ruta',
        m.text || '',
        m.kind === 'voice' ? (m.duration ?? '') : '',
        m.kind === 'chat' ? '' : (m.tieneMedio ? 'sí' : 'no (se podó)'),
        m.evidencia ? `sí · ${m.evidenciaPor} · ${m.evidenciaMotivo}` : '',
      ]),
    };
  },

  // Salidas del recorrido. Una fila por episodio, no por posición: lo que se
  // quiere contestar es "cuántas veces y por cuánto tiempo", no "dónde estuvo
  // cada tres segundos".
  // Cortes de señal: dónde se cortó, dónde reapareció, y si los datos del
  // corte llegaron después (fue la red) o no (el teléfono apagado, la app
  // muerta). Ver TRUCOS-2026-09-10.md, T3.
  senal: (filtro) => {
    const filas = db.prepare(`
      SELECT vehicleId, routeId, startedAt, endedAt, durationSec, latDesde, lngDesde, latHasta, lngHasta,
             progresoDesde, progresoHasta, metros, kmh, presencia, recuperadas, cierre, red, operador
      FROM huecos
      WHERE startedAt BETWEEN @desde AND @hasta
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
      ORDER BY startedAt
    `).all(filtro);
    const COMO_TERMINO = {
      volvio: 'volvió', no_volvio: 'no volvió en 2 h', fuera: 'salió de ruta',
      trazado: 'le cambiaron el trazado', corte: 'el servidor se reinició',
    };
    return {
      nombre: 'senal',
      // El PUNTO DEL CIRCUITO de los dos extremos va con las coordenadas, y
      // es el que sirve para la pregunta de la ruta: dos combis nunca se
      // cortan en el mismo metro, pero «siempre entre el 65 y el 70 %» es un
      // tramo sin antena. Se calculaba, se guardaba y no salía en el CSV
      // (revisión del 10/9, E20).
      cabecera: ['Unidad', 'Ruta', 'Se cortó', 'Volvió', 'Minutos sin señal', 'Estaba',
        'Lat. corte', 'Lng. corte', 'Punto del circuito al cortarse (%)',
        'Lat. vuelta', 'Lng. vuelta', 'Punto del circuito al volver (%)',
        'Metros entre los dos', 'Velocidad implícita (km/h)',
        'Posiciones del corte que llegaron después', 'Cómo terminó', 'Conexión', 'Operador'],
      filas: filas.map(h => [
        h.vehicleId, h.routeId, fechaHora(h.startedAt), h.endedAt ? fechaHora(h.endedAt) : '',
        h.durationSec === null ? '' : Math.round(h.durationSec / 60), h.presencia || '',
        h.latDesde ?? '', h.lngDesde ?? '', h.progresoDesde == null ? '' : Math.round(h.progresoDesde * 100),
        h.latHasta ?? '', h.lngHasta ?? '', h.progresoHasta == null ? '' : Math.round(h.progresoHasta * 100),
        h.metros ?? '', h.kmh ?? '', h.recuperadas,
        COMO_TERMINO[h.cierre] || (h.endedAt ? h.cierre : 'sigue sin señal'),
        operadores.CONEXION_ES[h.red] || '', operadores.nombreDeOperador(h.operador) || '',
      ]),
    };
  },
  // Las paradas y los avisos de tráfico: dónde y a qué hora se traba la
  // ruta, que es para lo que existe la tabla y no salía en ningún informe
  // (REVISION-2026-09-10.md, E10).
  paradas: (filtro) => {
    const filas = db.prepare(`
      SELECT vehicleId, routeId, startedAt, endedAt, durationSec, lat, lng, progreso, tramo, confirmado, medida, cierre
      FROM paradas
      WHERE startedAt BETWEEN @desde AND @hasta
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
      ORDER BY startedAt
    `).all(filtro);
    const COMO_TERMINO = { movio: 'volvió a andar', chofer: 'el chofer retiró el aviso',
                           ausente: 'el chofer se declaró ausente', corte: 'dejó de reportar',
                           trazado: 'le cambiaron el trazado' };
    return {
      nombre: 'paradas',
      cabecera: ['Unidad', 'Ruta', 'Empezó', 'Terminó', 'Minutos', 'Tramo', 'Punto del circuito (%)', 'Lat.', 'Lng.',
        'La midió el servidor', 'La avisó el chofer', 'Cómo terminó'],
      filas: filas.map(p => [
        p.vehicleId, p.routeId, fechaHora(p.startedAt), p.endedAt ? fechaHora(p.endedAt) : '',
        p.durationSec === null ? '' : Math.round(p.durationSec / 60), p.tramo || '',
        p.progreso === null ? '' : Math.round(p.progreso * 100), p.lat ?? '', p.lng ?? '',
        p.medida ? 'sí' : 'no', p.confirmado ? 'sí' : 'no',
        COMO_TERMINO[p.cierre] || (p.endedAt ? p.cierre : 'sigue parada'),
      ]),
    };
  },
  // Lo puntual que se anota y no se avisa: saltos imposibles, ausente en
  // marcha, reloj atrasado, posiciones descartadas, GPS simulado.
  anomalias: (filtro) => {
    const filas = db.prepare(`
      SELECT vehicleId, routeId, tipo, cuando, valor, detalle, lat, lng
      FROM anomalias
      WHERE cuando BETWEEN @desde AND @hasta
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
      ORDER BY cuando
    `).all(filtro);
    const QUE_ES = {
      salto: 'salto imposible entre dos posiciones', ausente_en_marcha: 'ausente y en marcha sobre el trazado',
      reloj: 'reloj del teléfono atrasado', descartadas: 'posiciones con hora imposible', gps_simulado: 'GPS simulado (Android)',
      gps_sospechoso: 'GPS sospechoso de inventar (sin el flag de Android)',
      gps_impreciso: `GPS impreciso (más de ${PRECISION_MAX_M} m de error)`,
    };
    return {
      nombre: 'anomalias',
      cabecera: ['Unidad', 'Ruta', 'Cuándo', 'Qué', 'Valor', 'Detalle', 'Lat.', 'Lng.'],
      filas: filas.map(a => [a.vehicleId, a.routeId, fechaHora(a.cuando), QUE_ES[a.tipo] || a.tipo,
        a.valor ?? '', a.detalle || '', a.lat ?? '', a.lng ?? '']),
    };
  },
  desvios: (filtro) => {
    const filas = db.prepare(`
      SELECT vehicleId, routeId, startedAt, endedAt, durationSec, maxM, umbralM, silenciado, cierre
      FROM deviations
      WHERE startedAt BETWEEN @desde AND @hasta
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
      ORDER BY startedAt
    `).all(filtro);
    // Cada columna dice contra qué se midió: el umbral es por ruta y se puede
    // cambiar, así que "estuvo a 340 m" no significa lo mismo en dos rutas.
    const COMO_TERMINO = {
      regreso: 'volvió al recorrido',
      corte: 'dejó de reportar',
      trazado: 'le cambiaron el trazado',
    };
    return {
      nombre: 'desvios',
      cabecera: ['Unidad', 'Ruta', 'Salió', 'Volvió', 'Duración (h:mm)', 'Minutos',
        'Máxima distancia (m)', 'Umbral de la ruta (m)', 'Cómo terminó', 'Estaba silenciado'],
      filas: filas.map(d => [
        d.vehicleId, d.routeId, fechaHora(d.startedAt),
        d.endedAt ? fechaHora(d.endedAt) : '',
        d.durationSec === null ? '' : duracionHm(d.durationSec),
        d.durationSec === null ? '' : Math.round(d.durationSec / 60),
        d.maxM, d.umbralM,
        COMO_TERMINO[d.cierre] || (d.endedAt ? d.cierre : 'sigue fuera'),
        d.silenciado ? 'sí' : 'no',
      ]),
    };
  },

  // Quién hizo qué en la administración. La auditoría sí guarda la empresa:
  // hay movimientos que no cuelgan de ninguna ruta, como un login.
  actividad: (filtro) => {
    const filas = db.prepare(`
      SELECT actor, action, target, detail, routeId, clase, timestamp
      FROM audit
      WHERE timestamp BETWEEN @desde AND @hasta
        AND companyId = @empresa
        AND (@ruta IS NULL OR routeId = @ruta)
      ORDER BY timestamp
    `).all(filtro);
    const TIPO = { acceso: 'Acceso', operacion: 'Operación', gestion: 'Gestión' };
    return {
      nombre: 'actividad',
      cabecera: ['Cuándo', 'Quién', 'Qué hizo', 'Sobre', 'Detalle', 'Ruta', 'Tipo'],
      filas: filas.map(e => [
        fechaHora(e.timestamp), e.actor, e.action, e.target, e.detail, e.routeId, TIPO[e.clase] || e.clase,
      ]),
    };
  },
};

// Un informe es el mismo archivo lo pida Despacho o lo pida el gerente: los
// dos miran la misma cooperativa con el mismo borde de ruta, y lo único que
// cambia es quién firma el "Generado por". Escrito dos veces, los dos lados
// se habrían separado con el tiempo — y son justamente los que no pueden.
function servirInforme(req, res, { tipo, empresa, scope, quien }) {
  // `hasOwn`: `constructor.csv` encontraba la función heredada y el handler
  // reventaba con 500 (barrido 22/9).
  const armar = Object.hasOwn(INFORMES, tipo) ? INFORMES[tipo] : null;
  if (!armar) return res.status(404).json({ error: 'Ese informe no existe' });

  const rango = rangoDe(req);
  const pedida = idLimpio(req.query?.routeId);
  // Pedir una ruta ajena no devuelve un informe vacío: devuelve que no existe
  if (pedida && !rutaDeEmpresa(pedida, empresa)) {
    return res.status(404).json({ error: 'Esa ruta no existe' });
  }
  const rutaDelInforme = scope || pedida || null;
  const informe = armar({ ...rango, empresa, ruta: rutaDelInforme });

  // La primera línea dice con qué se midió: sin esto, alguien puede tomar por
  // exacto un número que es una estimación.
  const geo = rutaDelInforme ? geometriaDe(rutaDelInforme) : null;
  const base = !rutaDelInforme
    ? 'varias rutas: la precisión depende de cada una'
    : geo
      ? `ruta ${rutaDelInforme} con recorrido cargado (${(geo.largoTotalM / 1000).toFixed(2)} km${geo.vuelta ? ', ida y vuelta' : ', solo ida'})`
      : `ruta ${rutaDelInforme} SIN recorrido cargado: las vueltas y brechas son estimaciones, no medidas`;

  // El informe sale con el nombre de SU cooperativa, no con el de la R-14:
  // es un papel que se lleva a una reunión y tiene que decir de quién es.
  const emp = companyOf(empresa);
  const lineas = [
    csvLinea([emp ? emp.name : empresa, `Informe de ${informe.nombre}`]),
    csvLinea(['Período', `${fechaHora(rango.desde)} a ${fechaHora(rango.hasta)}`]),
    csvLinea(['Medido sobre', base]),
    // En qué hora están las columnas: el informe se imprime y se discute en
    // una reunión, donde nadie tiene cómo preguntárselo al servidor (E15).
    csvLinea(['Horas en', husoDelServidor(rango.hasta)]),
    csvLinea(['Generado', fechaHora(Date.now()), 'por', quien]),
    '',
    csvLinea(informe.cabecera),
    ...informe.filas.map(csvLinea),
  ];

  const archivo = `${empresa.toLowerCase()}-${informe.nombre}-${new Date(rango.desde).toISOString().slice(0, 10)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${archivo}"`);
  // BOM para que Excel abra bien las tildes
  res.send('\ufeff' + lineas.join('\r\n'));
}

app.get('/admin/informe/:tipo.csv', requireDispatch, (req, res) => {
  servirInforme(req, res, {
    tipo: String(req.params.tipo),
    empresa: req.empresa,
    scope: req.scope,
    quien: req.dispatchUser.unitId,
  });
});

// Turnos: quién anduvo en qué unidad y cuánto. Por defecto los de hoy.
// Las dos listas del día (Turnos y Vueltas) aceptan `desde`, y sin tope
// `?desde=0` armaba en memoria TODO el historial —120 días de vueltas, 365 de
// turnos— en el hilo único: 2,8 s con el GPS y los sockets de todas las
// cooperativas congelados, y lo podía pedir cualquier Despacho (repaso de la
// tanda 9). La pantalla pide como mucho una semana; lo largo es de los
// informes, que tienen su propio tope.
const LISTAS_DIAS_MAX = 8;
function desdeDeLista(req, diasMax = LISTAS_DIAS_MAX) {
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const pedido = Number(req.query?.desde);
  const desde = Number.isFinite(pedido) ? pedido : hoy.getTime();
  return Math.max(desde, hoy.getTime() - diasMax * 86400_000);
}

app.get('/admin/shifts', requireDispatch, (req, res) => {
  // Un día suelto (viene con `hasta`) puede ser de hasta CORRECCION_DIAS
  // atrás: es para encontrar el turno que se va a corregir, y el manual dice
  // que se corrige hasta 31 días atrás. Antes la lista llegaba a 8 días y la
  // pantalla a una semana, así que un turno de hace 20 días no se podía
  // encontrar para corregirlo (revisión del manual, 17/11). Las listas
  // abiertas siguen con su tope.
  const diaSuelto = Number.isFinite(Number(req.query?.hasta));
  const inicio = desdeDeLista(req, diaSuelto ? Math.max(LISTAS_DIAS_MAX, CORRECCION_DIAS) : LISTAS_DIAS_MAX);

  // `hasta` opcional: «ayer» termina a la medianoche de hoy. Sin él, el turno
  // de ayer 22:00 a hoy 02:00 sumaba las horas de hoy (barrido del 22/9).
  const hastaPedido = Number(req.query?.hasta);
  // Un `hasta` anterior al tope (un día de hace más de 31) es una ventana
  // vacía, no «todo el último mes» como devolvía antes.
  const hasta = Number.isFinite(hastaPedido) ? Math.min(Math.max(hastaPedido, inicio), Date.now()) : Date.now();
  // SIN tope en la consulta: los totales por persona son lo que se liquida y
  // tienen que salir de TODOS los turnos del rango. El tope de 500 se aplica
  // después, sólo a la lista que se dibuja — antes se aplicaba a las dos, y
  // con más de 500 turnos en la semana las horas salían cortas.
  const filas = db.prepare(`
    SELECT s.id, s.personId, s.vehicleId, s.routeId, s.role,
           s.startedAt, s.endedAt, s.lastSeenAt, s.corregido,
           u.name, u.alias
    FROM shifts s
    LEFT JOIN users u ON u.unitId = s.personId
    WHERE ${TURNOS_EN_VENTANA}
      AND s.routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@scope IS NULL OR s.routeId = @scope)
    ORDER BY s.startedAt DESC
  `).all({ desde: inicio, hasta, empresa: req.empresa, scope: req.scope });

  // La última corrección de cada turno corregido (quién y por qué), para
  // que la lista lo diga
  const corregidos = filas.filter(t => t.corregido).map(t => t.id);
  const ultimaCorreccion = new Map();
  if (corregidos.length) {
    const marcas = corregidos.map(() => '?').join(',');
    for (const c of db.prepare(`SELECT c.*, COALESCE(u.alias, u.name, u.unitId, c.quien) AS quienNombre
        FROM correcciones_turno c LEFT JOIN users u ON u.unitId = c.quien
        WHERE c.turnoId IN (${marcas}) ORDER BY c.id`).all(...corregidos)) {
      ultimaCorreccion.set(c.turnoId, { tipo: c.tipo, motivo: c.motivo, quien: c.quienNombre, en: c.en });
    }
  }
  const todos = filas.map(t => ({
    ...t,
    correccion: ultimaCorreccion.get(t.id) || null,
    anulado: !!t.corregido && t.endedAt !== null && t.endedAt === t.startedAt,
    abierto: t.endedAt === null,
    // Lo que lleva arriba, con el mismo criterio que el gerente y el CSV: el
    // abierto cuenta hasta la última señal, y el que empezó antes del día se
    // recorta (REVISION-2026-09-10.md, L1 y L11).
    duracionSec: duracionTurnoSec(t, inicio, hasta),
  }));

  // Total por persona, que es el número que le interesa a la cooperativa.
  // Con los roles del rango, no con el del primer turno (E12).
  const porPersona = {};
  for (const t of todos) {
    const k = t.personId;
    if (!porPersona[k]) {
      porPersona[k] = {
        personId: k, name: t.name, alias: t.alias,
        roles: new Set(), segPorRol: new Map(),
        turnos: 0, totalSec: 0, vehiculos: new Set(),
      };
    }
    porPersona[k].turnos++;
    porPersona[k].totalSec += t.duracionSec;
    porPersona[k].roles.add(t.role);
    porPersona[k].segPorRol.set(t.role, (porPersona[k].segPorRol.get(t.role) || 0) + t.duracionSec);
    porPersona[k].vehiculos.add(t.vehicleId);
  }

  res.json({
    desde: inicio,
    hasta,
    turnos: todos.slice(0, 500),
    recortada: todos.length > 500,
    personas: Object.values(porPersona)
      .map(p => ({
        ...p, vehiculos: Array.from(p.vehiculos),
        roles: rolesOrdenados(p.roles),
        role: rolPredominante(p.segPorRol, p.roles),
        segPorRol: undefined,
      }))
      .sort((a, b) => b.totalSec - a.totalSec),
  });
});

// ─── CORREGIR HORAS A MANO (PENDIENTES 0.6, 04/11) ───────────
// Las reglas, todas del lado del servidor:
//   - con motivo (de 5 a 200 caracteres): sin él no hay corrección;
//   - hasta CORRECCION_DIAS para atrás: lo de antes ya se liquidó;
//   - un turno no dura más de 24 h, ni termina en el futuro;
//   - no se pisa con otro turno de la misma persona (las horas se contarían
//     dos veces);
//   - sólo los turnos de las rutas que ese Despacho ve.
// Anular un turno lo deja con duración cero (entrada = salida), visible y
// marcado: no se borra, para que se vea qué se anuló y por qué.
const CORRECCION_DIAS = Number(process.env.CORRECCION_DIAS || 31);
const TURNO_MAX_MS = 24 * 60 * 60_000;
function motivoValido(m) {
  const t = String(m ?? '').trim().replace(/\s+/g, ' ');
  if (t.length < 5) return { error: 'Escribe el motivo de la corrección (al menos 5 letras): queda registrado' };
  return { motivo: t.slice(0, 200) };
}
// Valida entrada y salida nuevas. `anular`: duración cero permitida.
function horarioValido(ini, fin, { anular = false } = {}) {
  ini = Number(ini); fin = Number(fin);
  const ahora = Date.now();
  if (!Number.isFinite(ini) || !Number.isFinite(fin)) return { error: 'Faltan la entrada o la salida' };
  if (ini < ahora - CORRECCION_DIAS * 86400_000) return { error: `Sólo se corrigen turnos de los últimos ${CORRECCION_DIAS} días` };
  if (fin > ahora + 60_000) return { error: 'La salida no puede ser en el futuro' };
  if (anular ? fin !== ini : fin <= ini) return { error: 'La salida tiene que ser después de la entrada' };
  if (fin - ini > TURNO_MAX_MS) return { error: 'Un turno no puede durar más de 24 horas' };
  return { ini, fin };
}
// ¿Se pisa con otro turno de la persona? (los anulados no cuentan)
function seSuperpone(personId, ini, fin, excepto = null) {
  return db.prepare(`
    SELECT id, vehicleId, startedAt, COALESCE(endedAt, lastSeenAt) AS fin FROM shifts
    WHERE personId = ? AND id IS NOT ? AND startedAt < ? AND COALESCE(endedAt, lastSeenAt, ?) > ?
      AND NOT (endedAt IS NOT NULL AND endedAt = startedAt)
    LIMIT 1
  `).get(personId, excepto, fin, Date.now(), ini) || null;
}
const horaCorta = (ts) => { const d = new Date(ts); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
function turnoVisible(req, id) {
  const t = db.prepare('SELECT * FROM shifts WHERE id = ?').get(Number(id) || -1);
  if (!t || !t.routeId || !rutaDeEmpresa(t.routeId, req.empresa) || (req.scope && t.routeId !== req.scope)) return null;
  return t;
}

// El otro turno con el que se pisa: con su combi y horario sólo si este
// Despacho lo puede ver (un Despacho de ruta no ve los turnos de otra)
function textoSePisa(req, otro) {
  const visible = otro.id ? turnoVisible(req, otro.id) : null;
  return visible
    ? `Se pisa con otro turno suyo (${otro.vehicleId}, ${horaCorta(otro.startedAt)}–${horaCorta(otro.fin)}): las horas se contarían dos veces`
    : 'Se pisa con otro turno suyo, de otra ruta: las horas se contarían dos veces';
}

// Corregir (o anular) un turno existente
app.post('/admin/shifts/:id/correccion', requireDispatch, (req, res) => {
  const t = turnoVisible(req, req.params.id);
  if (!t) return res.status(404).json({ error: 'Ese turno no existe' });
  // El turno QUE SE CORRIGE también tiene que ser de los últimos 31 días: si
  // no, uno ya liquidado se «movía» al período actual (revisión integral
  // del 04/11)
  if (t.startedAt < Date.now() - CORRECCION_DIAS * 86400_000) {
    return res.status(400).json({ error: `Ese turno es de hace más de ${CORRECCION_DIAS} días: ya se liquidó y no se corrige` });
  }
  const m = motivoValido(req.body?.motivo);
  if (m.error) return res.status(400).json({ error: m.error });
  const anular = req.body?.anular === true;
  const iniPedido = anular ? t.startedAt : (req.body?.startedAt ?? t.startedAt);
  const finPedido = anular ? t.startedAt : req.body?.endedAt;
  const h = horarioValido(iniPedido, finPedido, { anular });
  if (h.error) return res.status(400).json({ error: h.error });
  if (!anular) {
    const otro = seSuperpone(t.personId, h.ini, h.fin, t.id);
    if (otro) return res.status(409).json({ error: textoSePisa(req, otro) });
  }
  const antesFin = t.endedAt ?? t.lastSeenAt;
  const ahora = Date.now();
  db.transaction(() => {
    db.prepare('UPDATE shifts SET startedAt = ?, endedAt = ?, lastSeenAt = ?, corregido = 1 WHERE id = ?')
      .run(h.ini, h.fin, h.fin, t.id);
    db.prepare(`INSERT INTO correcciones_turno (turnoId, personId, routeId, tipo, antesInicio, antesFin, despuesInicio, despuesFin, motivo, quien, en)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(t.id, t.personId, t.routeId, anular ? 'anular' : 'corregir', t.startedAt, antesFin, h.ini, h.fin, m.motivo, req.dispatchUser.unitId, ahora);
  })();
  audit(req.dispatchUser.unitId, anular ? 'turno_anulado' : 'turno_corregido', t.personId,
    `${t.vehicleId} ${horaCorta(t.startedAt)}–${horaCorta(antesFin)}${anular ? '' : ` → ${horaCorta(h.ini)}–${horaCorta(h.fin)}`} · ${m.motivo}`, t.routeId);
  res.json({ ok: true, turno: { ...t, startedAt: h.ini, endedAt: h.fin, lastSeenAt: h.fin, corregido: 1 } });
});

// Agregar un turno que no se registró (el teléfono se apagó, manejó con otra
// app, se cayó el servidor): con motivo, igual que corregir
app.post('/admin/shifts', requireDispatch, (req, res) => {
  const personId = idLimpio(req.body?.personId);
  const persona = personId && db.prepare('SELECT unitId, role, routeId, companyId, vehicleId FROM users WHERE unitId = ?').get(personId);
  if (!persona || persona.companyId !== req.empresa || (persona.role !== 'driver' && persona.role !== 'collector')) {
    return res.status(404).json({ error: 'Esa persona no existe (o no es chofer ni cobrador)' });
  }
  const vehicleId = idLimpio(req.body?.vehicleId) || persona.vehicleId;
  const veh = vehicleId && vehicleOf(vehicleId);
  if (!veh || veh.companyId !== req.empresa) return res.status(404).json({ error: 'Esa combi no existe' });
  const routeId = veh.routeId || persona.routeId;
  if (!routeId || !rutaDeEmpresa(routeId, req.empresa) || (req.scope && routeId !== req.scope)) {
    return res.status(403).json({ error: 'Esa combi es de otra ruta' });
  }
  // Y la PERSONA, de la ruta de este Despacho: igual que en el resto de
  // Personas (`cuentaEnAlcance`). Un Despacho de ruta le agregaba horas a
  // gente de otra ruta (revisión integral del 04/11)
  if (req.scope && persona.routeId !== req.scope) return res.status(403).json({ error: 'Esa persona es de otra ruta' });
  const m = motivoValido(req.body?.motivo);
  if (m.error) return res.status(400).json({ error: m.error });
  const h = horarioValido(req.body?.startedAt, req.body?.endedAt);
  if (h.error) return res.status(400).json({ error: h.error });
  const otro = seSuperpone(personId, h.ini, h.fin);
  if (otro) return res.status(409).json({ error: textoSePisa(req, otro) });
  let id;
  db.transaction(() => {
    id = db.prepare(`INSERT INTO shifts (personId, vehicleId, routeId, role, startedAt, lastSeenAt, endedAt, corregido)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`)
      .run(personId, vehicleId, routeId, persona.role, h.ini, h.fin, h.fin).lastInsertRowid;
    db.prepare(`INSERT INTO correcciones_turno (turnoId, personId, routeId, tipo, antesInicio, antesFin, despuesInicio, despuesFin, motivo, quien, en)
                VALUES (?, ?, ?, 'agregar', NULL, NULL, ?, ?, ?, ?, ?)`)
      .run(id, personId, routeId, h.ini, h.fin, m.motivo, req.dispatchUser.unitId, Date.now());
  })();
  audit(req.dispatchUser.unitId, 'turno_agregado', personId, `${vehicleId} ${horaCorta(h.ini)}–${horaCorta(h.fin)} · ${m.motivo}`, routeId);
  res.json({ ok: true, turno: { id, personId, vehicleId, routeId, role: persona.role, startedAt: h.ini, endedAt: h.fin, corregido: 1 } });
});

// El historial de un turno: cada corrección, con el antes y el después
app.get('/admin/shifts/:id/correcciones', requireDispatch, (req, res) => {
  const t = turnoVisible(req, req.params.id);
  if (!t) return res.status(404).json({ error: 'Ese turno no existe' });
  res.json({ correcciones: db.prepare(`
    SELECT c.tipo, c.antesInicio, c.antesFin, c.despuesInicio, c.despuesFin, c.motivo, c.en,
           c.quien, COALESCE(u.alias, u.name, u.unitId, c.quien) AS quienNombre
    FROM correcciones_turno c LEFT JOIN users u ON u.unitId = c.quien
    WHERE c.turnoId = ? ORDER BY c.id
  `).all(t.id) });
});

// Las vueltas cerradas, una por una, con la brecha que mantuvo cada una.
// Es lo que mide si la rueda funciona: cuántas vueltas dio cada unidad ya se
// sabía, pero no si las dio bien.
app.get('/admin/vueltas', requireDispatch, (req, res) => {
  const pedida = idLimpio(req.query?.routeId);
  if (pedida && !rutaDeEmpresa(pedida, req.empresa)) {
    return res.status(404).json({ error: 'Esa ruta no existe' });
  }
  const ruta = req.scope || pedida || null;
  const inicio = desdeDeLista(req);

  // `objetivoSec` viaja por vuelta: el de la ruta viene aparte en la respuesta
  // pero es el de AHORA, y con objetivo automático puede haber cambiado dentro
  // del mismo día — la lista es de las últimas 24 h, más que suficiente para
  // que se mueva. Cada fila se pinta contra la vara con la que se corrió.
  const filas = db.prepare(`
    SELECT id, unitId, routeId, startedAt, finishedAt, durationSec, avgSpeed, brechaProm,
           objetivoSec, parcial, progresoInicial
    FROM laps
    WHERE finishedAt >= @inicio
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
    ORDER BY finishedAt DESC
  `).all({ inicio, empresa: req.empresa, ruta });
  // El resumen sale de TODAS las del período; el tope de 300 es sólo para la
  // lista que se dibuja. Estaba en la consulta, y con 40 combis de 8 vueltas
  // «cerradas hoy» no pasaba de 300 y los promedios eran de las últimas
  // (barrido del 22/9).

  // Las parciales SE LISTAN —son el rastro de que alguien entró a la ruta
  // empezada, y es información— pero no entran en ningún promedio: duran una
  // fracción de una vuelta y mezclarlas daría un número que no describe a
  // nadie.
  const enteras = filas.filter(l => !l.parcial);
  // Los promedios se sacan solo de las vueltas que TIENEN el dato: mezclar
  // las viejas (sin brecha guardada) como si fueran cero daría un número
  // bonito y falso.
  const conBrecha = enteras.filter(l => l.brechaProm !== null);
  const promedio = (lista, campo) => lista.length
    ? Math.round(lista.reduce((a, l) => a + l[campo], 0) / lista.length)
    : null;

  // La vuelta de ayer, para poder comparar contra hoy
  const finAyer = inicio;
  const inicioAyer = inicio - 86400_000;
  const ayer = db.prepare(`
    SELECT durationSec FROM laps
    WHERE finishedAt >= @inicioAyer AND finishedAt < @finAyer AND parcial = 0
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
  `).all({ inicioAyer, finAyer, empresa: req.empresa, ruta });

  // Las medias vueltas del mismo período: cuántas idas y cuántos retornos se
  // completaron. En un día normal son parecidas; que haya muchas más idas que
  // retornos es exactamente el dato que antes no existía.
  const tramos = db.prepare(`
    SELECT leg, COUNT(*) n, AVG(durationSec) durProm
    FROM legs
    WHERE finishedAt >= @inicio AND parcial = 0
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
    GROUP BY leg
  `).all({ inicio, empresa: req.empresa, ruta });
  const tramoDe = (leg) => tramos.find(t => t.leg === leg) || {};

  const objetivo = ruta ? objetivoDe(ruta) : null;
  // "Pelotón" es lo que el sistema existe para evitar: dos unidades pegadas.
  // Se cuenta contra la MITAD del objetivo, no contra un minuto fijo: en una
  // ruta con objetivo de 8 minutos, 1 minuto de brecha es un pelotón; en una
  // de 2 minutos, no.
  const umbralPeloton = objetivo ? (objetivo.min * 60) / 2 : null;

  res.json({
    desde: inicio,
    routeId: ruta,
    objetivoSec: objetivo ? Math.round(objetivo.min * 60) : null,
    vueltas: filas.slice(0, 300),
    resumen: {
      cerradas: enteras.length,
      unidades: new Set(enteras.map(l => l.unitId)).size,
      duracionProm: promedio(enteras, 'durationSec'),
      duracionPromAyer: promedio(ayer, 'durationSec'),
      brechaProm: promedio(conBrecha, 'brechaProm'),
      // Cuántas de las que tienen dato se hicieron pegadas a la de adelante
      enPeloton: umbralPeloton === null ? null
        : conBrecha.filter(l => l.brechaProm < umbralPeloton).length,
      umbralPelotonSec: umbralPeloton === null ? null : Math.round(umbralPeloton),
      // Cuántas todavía no tienen el dato: si son muchas, los promedios de
      // arriba se calcularon sobre pocas y hay que decirlo.
      sinBrecha: enteras.length - conBrecha.length,
      // Las que arrancaron con la ruta empezada. Van aparte del conteo, no
      // adentro: si sumaran, el número de "vueltas de hoy" incluiría medias
      // vueltas de gente que se metió, y nadie podría notarlo.
      parciales: filas.length - enteras.length,
      // Medias vueltas completadas en el período
      idas: tramoDe('ida').n || 0,
      idaDurProm: tramoDe('ida').durProm ? Math.round(tramoDe('ida').durProm) : null,
      retornos: tramoDe('vuelta').n || 0,
      retornoDurProm: tramoDe('vuelta').durProm ? Math.round(tramoDe('vuelta').durProm) : null,
    },
  });
});

// Métricas de vueltas por unidad: hoy, última, promedio, mejor, velocidad
app.get('/admin/metrics', requireDispatch, (req, res) => {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  // El supervisor puede pedir una ruta de SU empresa con ?routeId=; sin eso
  // ve todas las suyas.
  const pedida = String(req.query?.routeId || '').trim();
  if (pedida && !rutaDeEmpresa(pedida, req.empresa)) {
    return res.status(404).json({ error: 'Esa ruta no existe' });
  }
  const filtro = req.scope || pedida || null;

  // ─── EL PERÍODO ───────────────────────────────────────────────
  // Esta pantalla era la única lectura del sistema que agrupaba TODO lo
  // retenido en vez de un período: 120 días de vueltas de la empresa entera,
  // cada vez que alguien abría la pestaña. A 5000 unidades eran 1003 ms, y
  // como SQLite es sincrónico y comparte hilo con los `POST /gps`, eso no es
  // una pantalla lenta: es la flota entera sin reportar posición 1211 ms
  // (`COSTOS.md` §3, `PENDIENTES` 4.6).
  //
  // Ahora se acota, con el mismo criterio que el resto del panel: `?dias=N`,
  // y `?todo=1` para pedir explícitamente todo el historial. **El default es
  // 7 días** — el período más corto que sigue siendo útil para comparar
  // combis— y no "todo", porque el default es lo que paga el 99 % de las
  // aperturas.
  //
  // Lo que se ve CAMBIA, y por eso el panel cambió los rótulos junto con
  // esto: la pantalla ya no puede decir "acumulado". Un despachador que lee
  // "acumulado" y está mirando 7 días tiene un número mal, y con estos
  // números se toman decisiones sobre personas.
  const todo = req.query?.todo === '1' || req.query?.todo === 'true';
  const dias = Math.min(Math.max(Math.round(Number(req.query?.dias) || 7), 1), 365);
  // `desde = 0` es "desde el principio del tiempo": la condición queda
  // verdadera para todas las filas y el SQL no necesita dos versiones.
  const desde = todo ? 0 : desdeEnDias(dias);

  // Todos los agregados miran solo las vueltas ENTERAS: una parcial dura una
  // fracción y arrastraría el promedio y el "mejor tiempo" de la unidad hacia
  // un número que nunca corrió. Las parciales viajan contadas aparte, para
  // que el panel pueda decir "esta unidad se metió a mitad de ruta 3 veces"
  // en vez de esconderlo.
  const rows = db.prepare(`
    SELECT unitId, routeId,
      SUM(CASE WHEN parcial = 0 THEN 1 ELSE 0 END) AS lapsTotal,
      SUM(CASE WHEN parcial = 0 AND finishedAt >= @dayStart THEN 1 ELSE 0 END) AS lapsToday,
      SUM(CASE WHEN parcial = 1 THEN 1 ELSE 0 END) AS parciales,
      SUM(CASE WHEN parcial = 1 AND finishedAt >= @dayStart THEN 1 ELSE 0 END) AS parcialesHoy,
      ROUND(AVG(CASE WHEN parcial = 0 THEN durationSec END)) AS avgSec,
      MIN(CASE WHEN parcial = 0 THEN durationSec END) AS bestSec,
      ROUND(AVG(CASE WHEN parcial = 0 THEN avgSpeed END)) AS avgSpeed,
      -- "Última" es la última vuelta DEL PERÍODO, no la última de la historia.
      -- Si no se acotara acá, una unidad sin vueltas en la semana mostraría
      -- una duración de hace tres meses en una fila que dice "7 días".
      (SELECT durationSec FROM laps l2 WHERE l2.unitId = laps.unitId AND l2.parcial = 0
        AND l2.finishedAt >= @desde
        ORDER BY l2.id DESC LIMIT 1) AS lastSec,
      MAX(CASE WHEN parcial = 0 THEN finishedAt END) AS lastFinish
    FROM laps
    WHERE finishedAt >= @desde
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@filtro IS NULL OR routeId = @filtro)
    GROUP BY unitId
    ORDER BY lapsToday DESC, lapsTotal DESC
  `).all({ dayStart: dayStart.getTime(), desde, empresa: req.empresa, filtro });

  // Y las medias vueltas por unidad, que es donde se ve el que hizo la ida y
  // no volvió: `idas` bastante mayor que `retornos`, sostenido en el tiempo.
  const porTramo = db.prepare(`
    SELECT unitId, leg, routeId,
      COUNT(*) AS n,
      SUM(CASE WHEN finishedAt >= @dayStart THEN 1 ELSE 0 END) AS hoy
    FROM legs
    WHERE parcial = 0
      AND finishedAt >= @desde
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@filtro IS NULL OR routeId = @filtro)
    GROUP BY unitId, leg
  `).all({ dayStart: dayStart.getTime(), desde, empresa: req.empresa, filtro });
  const buscar = (unitId, leg) => porTramo.find(t => t.unitId === unitId && t.leg === leg) || {};

  // La unidad que hizo SOLO idas no cierra ninguna vuelta, así que no sale de
  // la consulta de arriba —que agrupa `laps`— y desaparecía del cuadro: se
  // veía una combi menos, no una combi que salió y no volvió. Justo el caso
  // que este panel tiene que mostrar. Se agregan con los promedios en null,
  // que es lo que corresponde: no hay vuelta que promediar.
  const conVueltas = new Set(rows.map(r => r.unitId));
  const soloTramos = porTramo
    .filter(t => !conVueltas.has(t.unitId))
    .map(t => ({ unitId: t.unitId, routeId: t.routeId }));
  const vacias = new Map(soloTramos.map(t => [t.unitId, t]));
  const completas = [...rows, ...Array.from(vacias.values()).map(t => ({
    unitId: t.unitId, routeId: t.routeId,
    lapsTotal: 0, lapsToday: 0, parciales: 0, parcialesHoy: 0,
    avgSec: null, bestSec: null, avgSpeed: null, lastSec: null, lastFinish: null,
  }))];

  res.json({
    metrics: completas.map(r => ({
      ...r,
      idas: buscar(r.unitId, 'ida').n || 0,
      idasHoy: buscar(r.unitId, 'ida').hoy || 0,
      retornos: buscar(r.unitId, 'vuelta').n || 0,
      retornosHoy: buscar(r.unitId, 'vuelta').hoy || 0,
    })),
    routeId: filtro,
    // Qué período se sirvió DE VERDAD, no el que se pidió. El `dias` viene
    // recortado a [1, 365], así que un `?dias=9999` devuelve 365 y lo dice.
    // La pantalla rotula con esto y no con lo que ella creía haber pedido:
    // es la diferencia entre una etiqueta y una afirmación verificada.
    periodo: todo ? { todo: true, dias: null } : { todo: false, dias },
  });
});

// ─── GERENCIA (solo lectura) ─────────────────────────────────
// Despacho OPERA el día; el gerente MIRA. Son dos oficios distintos y por eso
// son dos paneles distintos: acá no hay altas, ni bajas, ni chat, ni mapa
// operativo. Solo números de un período, y los informes para llevarlos a una
// reunión.
//
// Todo lo que sigue es GET. No hay un solo endpoint que escriba: es la
// propiedad que hace que darle una cuenta a alguien de la cooperativa no
// tenga consecuencias sobre la operación.

function requireManager(req, res, next) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const user = sessionUser(token);
  // Misma distinción que en Despacho: 401 es "no hay sesión" y saca al
  // usuario al login; 403 es "esta sesión no alcanza" y no lo echa.
  if (!user) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  if (user.role !== 'manager') {
    return res.status(403).json({ error: 'Requiere una cuenta de gerencia' });
  }
  if (!user.companyId || !companyOf(user.companyId)) {
    return res.status(403).json({ error: 'Esta cuenta no está asignada a ninguna empresa' });
  }
  req.gerente = user;
  req.empresa = user.companyId;
  // Mismo borde de dos capas que Despacho: la empresa nunca se cruza, y
  // adentro un gerente de ruta ve solo la suya.
  req.scope = user.routeId || null;
  next();
}

// Una vuelta "cumple" si su brecha quedó dentro del 15 % del objetivo — la
// misma tolerancia que pinta de verde el panel de Despacho, para que los dos
// paneles no digan cosas distintas del mismo día.
//
// Cada vuelta se juzga contra el objetivo que REGÍA cuando se cerró
// (`laps.objetivoSec`). Antes se juzgaba contra el de hoy, que con objetivo
// automático puede ser otro: el número depende de cuántas unidades hay en
// ruta, así que un lunes con 12 combis y un jueves con 6 no tienen la misma
// vara. Las vueltas anteriores a que esto existiera no lo tienen guardado y no
// hay forma de reconstruirlo; ésas caen al objetivo de hoy y se CUENTAN
// aparte, para que la pantalla pueda decirlo en vez de mezclarlas callada.
const TOLERANCIA_CUMPLE = 0.15;

// ─── LA MEDIDA DE CADA UNIDAD EN UN RANGO ────────────────────
// Lo que el cuadro del gerente cuenta por unidad —salidas de ruta, cortes de
// señal, ausencias, anomalías, avisos de tráfico, entradas tardías— sale de
// acá, y el perfil del chofer lee LA MISMA cuenta para su combi
// (REVISION-2026-09-10.md, P3): si Despacho le reclama un corte, el número
// que él ve es el mismo con el que se lo evalúa.
//
// `f` es el filtro: { desde, hasta, empresa, ruta (o null), veh (o null) }.
function medirUnidades(filtro) {
  const f = { ...filtro, ruta: filtro.ruta ?? null, veh: filtro.veh ?? null };
  // Salidas del recorrido del período. Es lo que le faltaba a este cuadro:
  // hasta ahora el desvío se veía en vivo y se perdía, así que el gerente
  // podía saber cuántas vueltas dio cada unidad pero no cuántas veces se
  // salió. Un desvío aislado es una obra; el mismo desvío todos los días es
  // otra cosa, y sin el histórico las dos se ven igual.
  const desviosPeriodo = db.prepare(`
    SELECT vehicleId, routeId, startedAt, endedAt, durationSec, maxM, silenciado, cierre
    FROM deviations
    WHERE startedAt BETWEEN @desde AND @hasta
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
      AND (@veh IS NULL OR vehicleId = @veh)
    ORDER BY startedAt DESC
  `).all(f);
  // Silenciar es «ya lo sé, no me avises» y `'trazado'` es «cambió contra qué
  // se medía»: ninguno de los dos es una salida que contarle al chofer. Van
  // aparte (REVISION-2026-09-10.md, E7). El CSV trae las dos columnas.
  const esSalida = (d) => !d.silenciado && d.cierre !== 'trazado';
  const desviosDe = new Map();
  for (const d of desviosPeriodo) {
    if (!desviosDe.has(d.vehicleId)) desviosDe.set(d.vehicleId, { veces: 0, segundos: 0, maxM: 0, aparte: 0 });
    const x = desviosDe.get(d.vehicleId);
    if (!esSalida(d)) { x.aparte++; continue; }
    x.veces++;
    // Los cortados (dejó de reportar) cuentan como salida pero su duración no
    // se sabe: sumarla como cero es más honesto que inventar hasta cuándo.
    x.segundos += d.durationSec || 0;
    x.maxM = Math.max(x.maxM, d.maxM);
  }

  // Señal y presencia del período (TRUCOS-2026-09-10.md): cortes de señal
  // por unidad, minutos ausente, y las anomalías contadas por tipo.
  const huecosPeriodo = db.prepare(`
    SELECT vehicleId, durationSec, recuperadas, cierre FROM huecos
    WHERE startedAt BETWEEN @desde AND @hasta
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
      AND (@veh IS NULL OR vehicleId = @veh)
  `).all(f);
  const senalDe = new Map();
  for (const h of huecosPeriodo) {
    if (!senalDe.has(h.vehicleId)) senalDe.set(h.vehicleId, { cortes: 0, sinDatos: 0, segundos: 0, maxSec: 0, noVolvio: 0 });
    const x = senalDe.get(h.vehicleId);
    x.cortes++;
    if (!h.recuperadas) x.sinDatos++;
    if (h.cierre === 'no_volvio') x.noVolvio++;
    x.segundos += h.durationSec || 0;
    x.maxSec = Math.max(x.maxSec, h.durationSec || 0);
  }
  // Minutos ausente: cada 'ausente' dura hasta el siguiente cambio de esa
  // unidad, o hasta el fin del rango (o ahora) si no hubo otro.
  // Con el último estado de cada unidad ANTES del rango: la que se declaró
  // ausente a las 22:40 y volvió a ruta a las 6:30 estaba ausente las
  // primeras 6,5 h del día, y sin esto daba cero (REVISION-2026-09-10.md, L9).
  // El olvido también queda en el registro ('olvido'): la ausencia de un
  // teléfono que se murió no dura hasta el fin del rango.
  const cambios = db.prepare(`
    SELECT vehicleId, estado, cuando FROM presencia_log
    WHERE cuando BETWEEN @desde AND @hasta
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
      AND (@veh IS NULL OR vehicleId = @veh)
    UNION ALL
    SELECT p.vehicleId, p.estado, @desde AS cuando FROM presencia_log p
    WHERE p.id IN (
      SELECT MAX(id) FROM presencia_log
      -- Dos días alcanzan: un ausente sin ningún cambio en dos días no
      -- existe (el olvido lo anota a los 3 min de silencio). Sin el piso se
      -- recorría todo el registro anterior al período (28/10).
      WHERE cuando < @desde AND cuando >= @desde - 172800000
        AND routeId IN ${RUTAS_DE_LA_EMPRESA}
        AND (@ruta IS NULL OR routeId = @ruta)
        AND (@veh IS NULL OR vehicleId = @veh)
      GROUP BY vehicleId
    ) AND p.estado = 'ausente'
    ORDER BY vehicleId, cuando
  `).all(f);
  const ausenteDe = new Map();
  const finRango = Math.min(f.hasta, Date.now());
  for (let i = 0; i < cambios.length; i++) {
    const c = cambios[i];
    if (c.estado !== 'ausente') continue;
    const sig = cambios[i + 1];
    const hasta = sig && sig.vehicleId === c.vehicleId ? sig.cuando : finRango;
    const a = ausenteDe.get(c.vehicleId) || { veces: 0, segundos: 0 };
    a.veces++;
    a.segundos += Math.max(0, Math.round((hasta - c.cuando) / 1000));
    ausenteDe.set(c.vehicleId, a);
  }
  const anomaliasPeriodo = db.prepare(`
    SELECT vehicleId, tipo, COUNT(*) n, SUM(COALESCE(valor, 0)) suma FROM anomalias
    WHERE cuando BETWEEN @desde AND @hasta
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
      AND (@veh IS NULL OR vehicleId = @veh)
    GROUP BY vehicleId, tipo
  `).all(f);
  const anomaliasDe = new Map();
  for (const a of anomaliasPeriodo) {
    if (!anomaliasDe.has(a.vehicleId)) anomaliasDe.set(a.vehicleId, {});
    anomaliasDe.get(a.vehicleId)[a.tipo] = { n: a.n, suma: a.suma };
  }
  // El botón de tráfico (T7): cuántas veces lo dijo cada unidad y cuántas de
  // ésas el servidor NO vio la parada. Un aviso sin parada es una excusa o un
  // dedo apurado; diez por semana es otra cosa.
  const avisosPeriodo = db.prepare(`
    SELECT vehicleId, COUNT(*) avisos, SUM(CASE WHEN medida = 0 THEN 1 ELSE 0 END) sinParada FROM paradas
    WHERE confirmado = 1 AND startedAt BETWEEN @desde AND @hasta
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
      AND (@veh IS NULL OR vehicleId = @veh)
    GROUP BY vehicleId
  `).all(f);
  const traficoDe = new Map(avisosPeriodo.map(a => [a.vehicleId, { avisos: a.avisos, sinParada: a.sinParada }]));
  // Y las paradas que MIDIÓ EL SERVIDOR, las haya avisado el chofer o no.
  // La consulta de arriba lleva `confirmado = 1`: son los avisos del botón de
  // tráfico. Un embotellamiento real que el chofer no avisó —`medida = 1,
  // confirmado = 0`— no aparecía en ninguna tarjeta ni columna, que es
  // justamente lo que se quiere ver para saber dónde se traba la ruta
  // (REVISION-2026-09-10.md, E10). El aviso del chofer sin parada medida
  // sigue contándose aparte, en `traficoDe`: son dos cosas distintas.
  const paradasPeriodo = db.prepare(`
    SELECT vehicleId, COUNT(*) veces, SUM(COALESCE(durationSec, 0)) segundos,
           MAX(COALESCE(durationSec, 0)) maxSec,
           SUM(CASE WHEN confirmado = 1 THEN 1 ELSE 0 END) avisadas
    FROM paradas
    WHERE medida = 1 AND startedAt BETWEEN @desde AND @hasta
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
      AND (@veh IS NULL OR vehicleId = @veh)
    GROUP BY vehicleId
  `).all(f);
  const paradasDe = new Map(paradasPeriodo.map(p => [p.vehicleId,
    { veces: p.veces, segundos: p.segundos, maxSec: p.maxSec, avisadas: p.avisadas }]));
  // Entradas a la ruta empezada, contadas: estaban sólo en la auditoría (E13)
  const tardiasDe = new Map(db.prepare(`
    SELECT target vehicleId, COUNT(*) n FROM audit
    WHERE action = 'entrada_tardia' AND timestamp BETWEEN @desde AND @hasta
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
      AND (@veh IS NULL OR target = @veh)
    GROUP BY target
  `).all(f).map(r => [r.vehicleId, r.n]));
  return { desviosPeriodo, huecosPeriodo, anomaliasPeriodo, avisosPeriodo, paradasPeriodo,
           esSalida, desviosDe, senalDe, ausenteDe, anomaliasDe, traficoDe, tardiasDe, paradasDe };
}

// El bloque `senal` de una unidad, con lo que midió `medirUnidades`
function senalDeUnidad(unitId, m) {
  const s = m.senalDe.get(unitId) || {};
  const a = m.anomaliasDe.get(unitId) || {};
  const au = m.ausenteDe.get(unitId) || {};
  const tr = m.traficoDe.get(unitId) || {};
  const pa = m.paradasDe.get(unitId) || {};
  return {
    cortes: s.cortes || 0,
    sinDatos: s.sinDatos || 0,
    noVolvio: s.noVolvio || 0,
    sinSenalSec: s.segundos || 0,
    corteMaxSec: s.maxSec || 0,
    ausencias: au.veces || 0,
    ausenteSec: au.segundos || 0,
    saltos: (a.salto || {}).n || 0,
    ausenteEnMarcha: (a.ausente_en_marcha || {}).n || 0,
    reloj: (a.reloj || {}).n || 0,
    descartadas: (a.descartadas || {}).suma || 0,
    gpsSimulado: (a.gps_simulado || {}).n || 0,
    gpsSospechoso: (a.gps_sospechoso || {}).n || 0,
    gpsImpreciso: (a.gps_impreciso || {}).n || 0,
    avisosTrafico: tr.avisos || 0,
    avisosSinParada: tr.sinParada || 0,
    // Las paradas MEDIDAS por el servidor, las haya avisado el chofer o no
    // (E10). `paradasAvisadas` son las que además llevan el botón de tráfico:
    // la resta es el embotellamiento que nadie contó.
    paradas: pa.veces || 0,
    paradasSec: pa.segundos || 0,
    paradaMaxSec: pa.maxSec || 0,
    paradasAvisadas: pa.avisadas || 0,
    entradasTardias: m.tardiasDe.get(unitId) || 0,
  };
}

// A quién se le atribuye lo que pasó en una combi a cierta hora (E2, P2):
// al turno que estaba abierto en esa combi en ese momento. Con dos turnos
// que se pisan (un relevo) gana el que empezó después. El turno cerrado por
// silencio termina en la última señal, y la vuelta que se cerró un minuto
// después sigue siendo suya (RECONEXION_MS). Devuelve el TURNO (con su
// `personId`) o null si no cae en ninguno: lo que no cae no se inventa.
//
// `turnos`: filas de `shifts` ya filtradas por el que llama (el gerente pasa
// los de chofer; el perfil del cobrador, los suyos).
// El rol de una persona en un período no es un dato: es una lista. El que
// hizo de cobrador a la mañana y de chofer a la tarde tiene los dos, y
// quedarse con el primer turno que devolvió la consulta le tapaba las vueltas
// que había manejado (revisión del 10/9, E12).
//
// `rolesOrdenados` los devuelve con el chofer primero —es el que manda para
// leer la fila— y `rolPredominante` elige uno solo para quien necesita uno
// solo: aquel en el que puso más horas, con el chofer ganando el empate.
const ORDEN_ROLES = ['driver', 'collector'];
function rolesOrdenados(roles) {
  const lista = Array.from(roles || []).filter(Boolean);
  return lista.sort((a, b) => {
    const ia = ORDEN_ROLES.indexOf(a), ib = ORDEN_ROLES.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : 1);
  });
}
function rolPredominante(segPorRol, roles) {
  const lista = rolesOrdenados(roles);
  if (lista.length <= 1) return lista[0] || null;
  let mejor = lista[0], mejorSec = -1;
  for (const r of lista) {
    const sec = (segPorRol && segPorRol.get(r)) || 0;
    if (sec > mejorSec) { mejor = r; mejorSec = sec; }
  }
  return mejor;
}

function atribuidorDeVueltas(turnos) {
  const porCombi = new Map();
  for (const t of turnos) {
    if (!t.vehicleId) continue;
    if (!porCombi.has(t.vehicleId)) porCombi.set(t.vehicleId, []);
    porCombi.get(t.vehicleId).push(t);
  }
  for (const lista of porCombi.values()) lista.sort((a, b) => a.startedAt - b.startedAt);
  return (vehicleId, cuando) => {
    const lista = porCombi.get(vehicleId);
    if (!lista) return null;
    let mejor = null;
    for (const t of lista) {
      if (t.startedAt > cuando) break;
      const fin = (t.endedAt || t.lastSeenAt || Infinity) + RECONEXION_MS;
      if (fin >= cuando) mejor = t;
    }
    return mejor;
  };
}

app.get('/gerencia/resumen', requireManager, (req, res) => {
  const rango = rangoDe(req);
  const pedida = idLimpio(req.query?.routeId);
  if (pedida && !rutaDeEmpresa(pedida, req.empresa)) {
    return res.status(404).json({ error: 'Esa ruta no existe' });
  }
  const ruta = req.scope || pedida || null;
  const filtro = { ...rango, empresa: req.empresa, ruta };

  // Las rutas que el gerente puede mirar, con su objetivo. El objetivo es por
  // ruta: un gerente de empresa mira varias a la vez y cada vuelta se juzga
  // contra el objetivo de SU ruta, no contra un promedio de objetivos.
  const rutas = routesOfCompany(req.empresa)
    .filter(r => !ruta || r.routeId === ruta)
    .map(r => {
      const o = objetivoDe(r.routeId);
      return {
        routeId: r.routeId, name: r.name,
        objetivoSec: Math.round(o.min * 60), objetivoModo: o.modo,
        durationMin: r.durationMin,
      };
    });
  const objetivoDeRuta = new Map(rutas.map(r => [r.routeId, r.objetivoSec]));

  // Solo las vueltas ENTERAS. Las parciales —las del que se metió a mitad de
  // ruta— duran una fracción, y acá alimentan cumplimiento, tendencia y
  // comparación entre unidades: mezclarlas premiaría a la unidad que se metió
  // tarde con "más vueltas y más rápidas". Se cuentan aparte, abajo.
  // SIN `ORDER BY finishedAt`, y no es un detalle de estilo: era el ordenar
  // lo que hacía lenta esta pantalla.
  //
  // Con el ORDER BY, el motor elegía el índice por fecha —que le da las filas
  // ya ordenadas y le ahorra el sort— y con él se traía el rango de TODAS las
  // cooperativas para después descartar el 98 % filtrando por ruta: 1,44 M de
  // filas leídas para devolver 28 800. Sacándolo, elige el índice por ruta y
  // fecha y busca sólo lo de esta empresa. Medido a 2000 unidades y 90 días:
  // **1398 ms → 44 ms**.
  //
  // Y el orden no hacía falta: acá abajo todo reagrupa (por día, por unidad)
  // y ordena sus propias claves al final. Se estaba pagando un barrido
  // cincuenta veces más grande por un orden que nadie leía.
  const vueltas = db.prepare(`
    SELECT unitId, routeId, startedAt, finishedAt, durationSec, avgSpeed, brechaProm, objetivoSec
    FROM laps
    WHERE finishedAt BETWEEN @desde AND @hasta AND parcial = 0
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
  `).all(filtro);

  // Cuántas veces entró cada unidad a la ruta empezada. Un caso aislado es un
  // día raro; el mismo chofer todas las semanas es una conversación, y sin
  // esta columna las dos se veían igual: no se veían.
  const parcialesPorUnidad = new Map(db.prepare(`
    SELECT unitId, COUNT(*) n FROM laps
    WHERE finishedAt BETWEEN @desde AND @hasta AND parcial = 1
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
    GROUP BY unitId
  `).all(filtro).map(r => [r.unitId, r.n]));

  // Medias vueltas por unidad. `idas` muy por encima de `retornos` es el
  // chofer que sale y no vuelve — el caso que antes no dejaba rastro.
  // `GROUP BY routeId, unitId, leg` y no `unitId, leg`: mismo caso que el
  // ORDER BY de arriba. Agrupando sólo por unidad, el motor usaba el índice
  // por unidad —que le da los grupos armados— y barría 1,44 M de filas para
  // devolver 80. Con la ruta adelante usa el índice por ruta y fecha:
  // **1195 ms → 74 ms**.
  //
  // El precio es que una combi que cambió de ruta en el período aparece en
  // dos filas en vez de una, así que la suma se hace acá y no con un `find`
  // —que se quedaría con la primera y contaría de menos—.
  const tramosPorUnidad = db.prepare(`
    SELECT unitId, leg, routeId, COUNT(*) n FROM legs
    WHERE finishedAt BETWEEN @desde AND @hasta AND parcial = 0
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
    GROUP BY routeId, unitId, leg
  `).all(filtro);
  const tramoDeUnidad = (unitId, leg) => tramosPorUnidad
    .reduce((a, t) => a + (t.unitId === unitId && t.leg === leg ? t.n : 0), 0);

  // Contra qué se juzga cada vuelta: el objetivo que regía cuando se cerró y,
  // solo si esa vuelta es anterior a que lo guardáramos, el de hoy.
  const varaDe = (l) => l.objetivoSec || objetivoDeRuta.get(l.routeId) || null;

  // Cumple / no cumple, vuelta por vuelta. `null` cuando no hay con qué
  // juzgarla: sin brecha guardada, o sin objetivo para su ruta.
  const juzgar = (l) => {
    const obj = varaDe(l);
    if (l.brechaProm === null || !obj) return null;
    return Math.abs(l.brechaProm - obj) / obj <= TOLERANCIA_CUMPLE;
  };
  const prom = (lista, campo) => lista.length
    ? Math.round(lista.reduce((a, x) => a + x[campo], 0) / lista.length) : null;
  const porcentaje = (juzgadas) => {
    const con = juzgadas.filter(v => v !== null);
    return con.length ? Math.round((con.filter(Boolean).length / con.length) * 100) : null;
  };

  const conBrecha = vueltas.filter(l => l.brechaProm !== null);

  // Tendencia: un punto por día del rango que tenga vueltas. Sin rellenar los
  // días vacíos con ceros — un feriado sin servicio no es un día de cero
  // cumplimiento, es un día sin datos, y la diferencia importa.
  const dias = new Map();
  for (const l of vueltas) {
    const d = new Date(l.finishedAt);
    const clave = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!dias.has(clave)) dias.set(clave, []);
    dias.get(clave).push(l);
  }
  const porDia = Array.from(dias.entries()).sort((a, b) => a[0] < b[0] ? -1 : 1)
    .map(([dia, ls]) => ({
      dia,
      vueltas: ls.length,
      unidades: new Set(ls.map(l => l.unitId)).size,
      duracionProm: prom(ls, 'durationSec'),
      brechaProm: prom(ls.filter(l => l.brechaProm !== null), 'brechaProm'),
      cumplimiento: porcentaje(ls.map(juzgar)),
    }));

  // Horas por unidad, de los turnos. Van acá y no en una consulta aparte
  // porque la comparación entre unidades no se lee sin ellas: veinte vueltas
  // en cuatro horas y veinte en diez no son lo mismo.
  // Sólo los turnos DEL CHOFER: las del cobrador son de la persona (van en
  // `porPersona`) y sumarlas acá daba la unidad al doble (REVISION-2026-09-10.md, L2).
  const turnos = db.prepare(`
    SELECT vehicleId, startedAt, endedAt, lastSeenAt FROM shifts s
    WHERE ${TURNOS_EN_VENTANA} AND s.role = 'driver'
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
  `).all(filtro);
  const ahora = Date.now();
  const horasDe = new Map();
  for (const t of turnos) {
    const sec = duracionTurnoSec(t, filtro.desde, filtro.hasta);
    horasDe.set(t.vehicleId, (horasDe.get(t.vehicleId) || 0) + sec);
  }

  // Salidas de ruta, señal, presencia, anomalías, tráfico y entradas tardías
  // por unidad, en `medirUnidades`: la misma cuenta que lee el perfil del
  // chofer (REVISION-2026-09-10.md, P3).
  const medidas = medirUnidades(filtro);
  const { desviosPeriodo, huecosPeriodo, anomaliasPeriodo, avisosPeriodo, paradasPeriodo,
          esSalida, desviosDe, senalDe, ausenteDe, anomaliasDe, traficoDe, tardiasDe } = medidas;

  const unidades = new Map();
  for (const l of vueltas) {
    if (!unidades.has(l.unitId)) unidades.set(l.unitId, []);
    unidades.get(l.unitId).push(l);
  }
  // Las que sólo dejaron señal o presencia que contar también van al cuadro
  // Y las que sólo tienen horas (un turno de chofer sin vuelta cerrada):
  // sin esto la unidad con horas y sin vueltas no aparecía en el cuadro.
  for (const id of [...senalDe.keys(), ...ausenteDe.keys(), ...anomaliasDe.keys(), ...traficoDe.keys(), ...horasDe.keys(), ...desviosDe.keys()]) if (!unidades.has(id)) unidades.set(id, []);
  // La unidad que hizo SOLO idas no cierra ninguna vuelta entera, y armando
  // el cuadro únicamente con `vueltas` desaparecía del listado: el gerente
  // veía una combi menos, no una combi que no volvió. Se agregan también las
  // que solo dejaron medias vueltas o parciales, con la lista de vueltas
  // vacía — los promedios les quedan en null, que es lo que corresponde.
  for (const t of tramosPorUnidad) if (!unidades.has(t.unitId)) unidades.set(t.unitId, []);
  for (const unitId of parcialesPorUnidad.keys()) if (!unidades.has(unitId)) unidades.set(unitId, []);
  // Las que tuvieron ALGO en el período son las activas. Después entra la
  // flota entera: una combi con cero actividad no aparecía en ningún lado, y
  // «unidades» no era la flota (REVISION-2026-09-10.md, E5). Quien cobra por
  // unidad/día pregunta primero cuántas hay y cuántas trabajaron.
  const activas = new Set(unidades.keys());
  const flota = db.prepare(`
    SELECT vehicleId, routeId FROM vehicles
    WHERE companyId = @empresa AND (@ruta IS NULL OR routeId = @ruta)
  `).all({ empresa: req.empresa, ruta });
  for (const v of flota) if (!unidades.has(v.vehicleId)) unidades.set(v.vehicleId, []);
  // ¿Desde cuándo no trabaja? La última señal de un turno de chofer, sin
  // límite de fecha: para la que no tuvo nada en el período es lo único que
  // se puede decir.
  const ultimaVezDe = new Map(db.prepare(`
    SELECT vehicleId, MAX(COALESCE(endedAt, lastSeenAt)) t FROM shifts s
    WHERE s.role = 'driver' AND s.routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR s.routeId = @ruta)
    GROUP BY vehicleId
  `).all(filtro).map(r => [r.vehicleId, r.t]));

  const rutaDeUnidad = (unitId, ls) => ls.length ? ls[0].routeId
    : (tramosPorUnidad.find(t => t.unitId === unitId) || {}).routeId
      || (vehicleOf(unitId) || {}).routeId || null;

  const porUnidad = Array.from(unidades.entries()).map(([unitId, ls]) => {
    const conB = ls.filter(l => l.brechaProm !== null);
    return {
      unitId,
      routeId: rutaDeUnidad(unitId, ls),
      vueltas: ls.length,
      duracionProm: prom(ls, 'durationSec'),
      duracionMejor: ls.length ? Math.min(...ls.map(l => l.durationSec)) : null,
      velocidadProm: prom(ls, 'avgSpeed'),
      brechaProm: prom(conB, 'brechaProm'),
      cumplimiento: porcentaje(ls.map(juzgar)),
      sinBrecha: ls.length - conB.length,
      // Medias vueltas y entradas a mitad de ruta: las dos cosas que antes no
      // se veían, al lado de las vueltas para poder compararlas de un vistazo.
      idas: tramoDeUnidad(unitId, 'ida'),
      retornos: tramoDeUnidad(unitId, 'vuelta'),
      parciales: parcialesPorUnidad.get(unitId) || 0,
      horasSec: horasDe.get(unitId) || 0,
      // Tuvo algo en el período; si no, desde cuándo no se la ve
      activa: activas.has(unitId),
      ultimaVez: ultimaVezDe.get(unitId) ?? null,
      desvios: (desviosDe.get(unitId) || { veces: 0 }).veces,
      desvioSec: (desviosDe.get(unitId) || { segundos: 0 }).segundos,
      desviosAparte: (desviosDe.get(unitId) || { aparte: 0 }).aparte,
      // Señal y presencia (ver TRUCOS-2026-09-10.md)
      senal: senalDeUnidad(unitId, medidas),
    };
  }).sort((a, b) => b.vueltas - a.vueltas || b.idas - a.idas);

  // Horas por persona: lo mismo que ve Despacho en TURNOS, agregado al rango
  const personas = db.prepare(`
    SELECT s.personId, s.role, s.vehicleId, s.startedAt, s.endedAt, s.lastSeenAt,
           u.name, u.alias
    FROM shifts s
    LEFT JOIN users u ON u.unitId = s.personId
    WHERE ${TURNOS_EN_VENTANA}
      AND s.routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR s.routeId = @ruta)
  `).all(filtro);
  const porPersona = new Map();
  for (const t of personas) {
    if (!porPersona.has(t.personId)) {
      porPersona.set(t.personId, {
        personId: t.personId, name: t.name, alias: t.alias,
        // Los roles del PERÍODO, no el del primer turno que salió de la
        // consulta. El que hizo de cobrador a la mañana y de chofer a la
        // tarde salía con uno solo, y con el rol de cobrador la pantalla le
        // tapaba las vueltas que había manejado (revisión del 10/9, E12).
        roles: new Set(), segPorRol: new Map(),
        turnos: 0, horasSec: 0, unidades: new Set(),
        vueltas: 0, brechas: [], juzgadas: [], desvios: 0,
      });
    }
    const p = porPersona.get(t.personId);
    p.turnos++;
    const sec = duracionTurnoSec(t, filtro.desde, filtro.hasta);
    p.horasSec += sec;
    p.roles.add(t.role);
    p.segPorRol.set(t.role, (p.segPorRol.get(t.role) || 0) + sec);
    if (t.vehicleId) p.unidades.add(t.vehicleId);
  }
  // Las vueltas y las salidas POR PERSONA (REVISION-2026-09-10.md, E2). La
  // vuelta es del vehículo; a la persona se le atribuye la que cerró mientras
  // ella tenía el turno de chofer en esa combi. Con dos turnos que se pisan
  // (un relevo) gana el que empezó después. Lo que no cae en ningún turno
  // queda sin dueño y se cuenta aparte (`sinAtribuir`), no se inventa.
  const turnoDe = atribuidorDeVueltas(personas.filter(t => t.role === 'driver' && t.vehicleId));
  let sinAtribuir = 0;
  for (const l of vueltas) {
    const t = turnoDe(l.unitId, l.finishedAt);
    const p = t ? porPersona.get(t.personId) : null;
    if (!p) { sinAtribuir++; continue; }
    p.vueltas++;
    if (l.brechaProm !== null) p.brechas.push(l.brechaProm);
    p.juzgadas.push(juzgar(l));
  }
  for (const d of desviosPeriodo) {
    if (!esSalida(d)) continue;
    const t = turnoDe(d.vehicleId, d.startedAt);
    const p = t ? porPersona.get(t.personId) : null;
    if (p) p.desvios++;
  }


  // Emergencias del período. Se cuentan y se listan: en una reunión "hubo tres
  // SOS" abre una conversación que "hubo SOS" no abre.
  const sos = db.prepare(`
    SELECT unitId, driverName, vehicleId, routeId, sosTipo, timestamp FROM messages
    WHERE kind = 'sos' AND timestamp BETWEEN @desde AND @hasta
      AND routeId IN ${RUTAS_DE_LA_EMPRESA}
      AND (@ruta IS NULL OR routeId = @ruta)
    ORDER BY timestamp DESC LIMIT 50
  `).all(filtro);

  const empresa = companyOf(req.empresa);
  res.json({
    empresa: { companyId: req.empresa, name: empresa ? empresa.name : req.empresa },
    // El alcance se declara: un gerente de ruta tiene que saber que lo que ve
    // es su ruta y no la cooperativa entera.
    alcance: { routeId: ruta, fijo: !!req.scope },
    rango: { ...rango, dias: Math.max(1, Math.round((rango.hasta - rango.desde) / 86400_000)) },
    rutas,
    totales: {
      vueltas: vueltas.length,
      unidades: activas.size,
      personas: porPersona.size,
      duracionProm: prom(vueltas, 'durationSec'),
      brechaProm: prom(conBrecha, 'brechaProm'),
      cumplimiento: porcentaje(vueltas.map(juzgar)),
      sinBrecha: vueltas.length - conBrecha.length,
      horasSec: Array.from(horasDe.values()).reduce((a, x) => a + x, 0),
      // La flota entera y las que trabajaron en el período (E5)
      flota: flota.length,
      unidadesActivas: activas.size,
      // Vueltas que no cayeron en ningún turno de chofer (E2)
      sinAtribuir,
      entradasTardias: Array.from(tardiasDe.values()).reduce((a, x) => a + x, 0),
      sos: sos.length,
      // Cuántas de las vueltas juzgadas se midieron contra el objetivo de SU
      // momento y cuántas contra el de hoy porque son anteriores a que se
      // guardara. Mientras `conObjetivoViejo` no sea cero el número de
      // cumplimiento tiene una parte medida con la vara equivocada, y la
      // pantalla tiene que poder decirlo. Con el tiempo llega solo a cero.
      conObjetivoPropio: vueltas.filter(l => l.brechaProm !== null && l.objetivoSec).length,
      conObjetivoViejo: vueltas.filter(l => l.brechaProm !== null && !l.objetivoSec).length,
      desvios: desviosPeriodo.filter(esSalida).length,
      desvioSec: desviosPeriodo.filter(esSalida).reduce((a, d) => a + (d.durationSec || 0), 0),
      // Silenciadas por Despacho o cerradas por cambio de trazado: no son salidas
      desviosAparte: desviosPeriodo.filter(d => !esSalida(d)).length,
      // Medias vueltas del período y entradas a mitad de ruta. Van en los
      // totales y no sólo por unidad porque la pregunta primero es de la
      // cooperativa: si las idas superan a los retornos todos los días, no es
      // un chofer, es la última salida del turno y hay que mirarla entera.
      idas: tramosPorUnidad.filter(t => t.leg === 'ida').reduce((a, t) => a + t.n, 0),
      retornos: tramosPorUnidad.filter(t => t.leg === 'vuelta').reduce((a, t) => a + t.n, 0),
      parciales: Array.from(parcialesPorUnidad.values()).reduce((a, n) => a + n, 0),
      // Señal y presencia de la cooperativa entera
      cortes: huecosPeriodo.length,
      cortesSinDatos: huecosPeriodo.filter(h => !h.recuperadas).length,
      sinSenalSec: huecosPeriodo.reduce((a, h) => a + (h.durationSec || 0), 0),
      ausenteSec: Array.from(ausenteDe.values()).reduce((a, x) => a + x.segundos, 0),
      saltos: anomaliasPeriodo.filter(a => a.tipo === 'salto').reduce((a, x) => a + x.n, 0),
      gpsSimulado: anomaliasPeriodo.filter(a => a.tipo === 'gps_simulado').reduce((a, x) => a + x.n, 0),
      gpsSospechoso: anomaliasPeriodo.filter(a => a.tipo === 'gps_sospechoso').reduce((a, x) => a + x.n, 0),
      gpsImpreciso: anomaliasPeriodo.filter(a => a.tipo === 'gps_impreciso').reduce((a, x) => a + x.n, 0),
      avisosTrafico: avisosPeriodo.reduce((a, x) => a + x.avisos, 0),
      avisosSinParada: avisosPeriodo.reduce((a, x) => a + x.sinParada, 0),
      // Las paradas MEDIDAS de la cooperativa entera y cuánto tiempo se fue
      // en ellas. Es la pregunta de la ruta, no la de un chofer: si todos los
      // días se pierden cuatro horas paradas en el mismo lado, eso es un
      // problema del recorrido o del horario (E10).
      paradas: paradasPeriodo.reduce((a, x) => a + x.veces, 0),
      paradasSec: paradasPeriodo.reduce((a, x) => a + x.segundos, 0),
      paradasAvisadas: paradasPeriodo.reduce((a, x) => a + x.avisadas, 0),
    },
    porDia,
    porUnidad,
    porPersona: Array.from(porPersona.values())
      .map(p => ({
        ...p, unidades: Array.from(p.unidades),
        // `roles` es la lista de lo que hizo; `role` se conserva y es el rol
        // en el que puso MÁS HORAS, no el del primer turno. Quien lo lea
        // suelto —un CSV, una pantalla vieja— sigue teniendo un rol que
        // significa algo, y el que quiera la verdad entera tiene `roles`.
        roles: rolesOrdenados(p.roles),
        role: rolPredominante(p.segPorRol, p.roles),
        segPorRol: undefined,
        brechaProm: p.brechas.length ? Math.round(p.brechas.reduce((a, x) => a + x, 0) / p.brechas.length) : null,
        cumplimiento: porcentaje(p.juzgadas),
        brechas: undefined, juzgadas: undefined,
      }))
      .sort((a, b) => b.horasSec - a.horasSec),
    sos,
    // Los últimos, con nombre y apellido: el número suelto dice que hubo
    // catorce salidas, y la lista dice cuáles y de quién.
    desvios: desviosPeriodo.slice(0, 50),
    toleranciaCumple: TOLERANCIA_CUMPLE,
  });
});

// El mismo archivo que baja Despacho, firmado por quien lo pidió
app.get('/gerencia/informe/:tipo.csv', requireManager, (req, res) => {
  servirInforme(req, res, {
    tipo: String(req.params.tipo),
    empresa: req.empresa,
    scope: req.scope,
    quien: req.gerente.unitId,
  });
});

// ─── RUTA DE SALUD ───────────────────────────────────────────
// Si haces GET /ping y responde "pong", el servidor está vivo.
app.get('/ping', (req, res) => {
  // Sólo "está vivo" y la hora. Cuántas unidades y conexiones hay es la
  // foto de la operación de la cooperativa y no tiene por qué ser pública
  // (REVISION-2026-09-08.md, S9). El monitoreo de salud sólo mira el status.
  res.json({ status: 'ok', message: 'pong', time: new Date().toISOString() });
});

// `/ping` dice que el proceso vive; `/salud` dice si está haciendo su
// trabajo (03/11): la base lee y escribe, hay disco, hay respaldo, la hora
// es la de Perú. 503 si hay un PROBLEMA (no guarda, no hay disco); 200 si
// sólo hay avisos. Es lo que tiene que mirar un monitor externo y el
// healthcheck del despliegue. Público y sin números: los números (cuánto
// disco, hace cuánto el respaldo) son del panel del creador.
app.get('/salud', (req, res) => {
  const r = salud.paraAfuera();
  res.status(r.ok ? 200 : 503).json(salud.publico(r));
});

// Y el propio servidor se mira cada minuto: cuando el estado cambia lo dice
// fuerte en el log y, si hay `ALERTA_URL` (un webhook de ntfy, Slack,
// Discord…), lo avisa afuera. Un servidor CAÍDO no puede avisar de sí
// mismo: para eso está el monitor externo mirando `/salud` (ver README, «Salud y alertas»).
const NOMBRE_SERVIDOR = process.env.SERVIDOR_NOMBRE || process.env.RAILWAY_PUBLIC_DOMAIN || require('os').hostname();
vigilar(salud, {
  cadaMs: Number(process.env.SALUD_CADA_MS || 60_000),
  alCambiar: (r) => {
    const texto = textoDeAlerta(r, NOMBRE_SERVIDOR);
    (r.estado === 'ok' ? console.log : console.error)('SALUD: ' + texto.replace(/\n/g, ' '));
    if (process.env.ALERTA_URL) {
      avisarAfuera(process.env.ALERTA_URL, r, NOMBRE_SERVIDOR).then(ok => {
        if (!ok) console.error('SALUD: el webhook de ALERTA_URL no contestó bien');
      });
    }
  },
});

// ─── PANEL DEL CREADOR ───────────────────────────────────────
// El nivel de arriba de todas las cooperativas. Vive en `creador.js`, en su
// propio archivo, para que toda su superficie se pueda leer de una sentada.
//
// Se monta ANTES de los estáticos a propósito: así ninguna ruta suya puede
// quedar tapada por un archivo de project/ que se llame igual.
//
// Si CREATOR_PASSWORD no está en el entorno, esto devuelve null y las rutas
// del creador NO SE REGISTRAN: no dan 401 ni 403, no existen. El panel
// apagado es indistinguible de un servidor que nunca lo tuvo.
const rutaDelCreador = montarPanelDelCreador(app, {
  db,
  audit,
  origenDe,
  dbFile: db.memory ? null : db.name,
  routeOf,
  // Renombrar una variante cambia lo que viaja en el mensaje de geometría
  recargarGeometria: (routeId) => { geometrias.delete(routeId); cargarGeometria(routeId); },
  // El trazador del creador guarda por la MISMA función que el de Despacho:
  // validación, transacción, recarga y broadcast, una sola vez escritos.
  guardarRecorrido,
  puntosDeVariante,
  // Crea la variante base si la ruta no tiene ninguna: sin esto, una ruta
  // recién dada de alta no tendría sobre qué dibujar.
  varianteActiva,
  estadoVivo: () => ({ unidades: units.size, conexiones: clients.size }),
  // La copia afuera: subir el respaldo manual, y listar lo que hay afuera
  // (de ahí sale el nombre para RESTAURAR_DESDE)
  alRespaldar: (r) => subirCopia(r.archivo),
  copiaAfuera: {
    estado: () => estadoCopia,
    listar: () => copiaAfuera.listar(configCopia),
  },
  // La salud con sus números, para la pestaña SISTEMA
  salud: () => {
    const r = salud.chequear();
    return { ...r, detalle: [...r.problemas, ...r.avisos].map(c => ({ codigo: c, grave: r.problemas.includes(c), texto: TEXTOS_SALUD[c] || c })) };
  },
});

// ─── EL PORTAL DE LA CENTRAL ─────────────────────────────────
// Donde los trabajadores ven todas las rutas y mandan su parte del día
// (server/central.js). Sus cuentas se crean en el panel del creador: sin él
// no hay quién las cree, así que tampoco se monta y /central no existe.
const central = rutaDelCreador ? montarCentral(app, {
  db, audit, origenDe, rutaDelCreador,
  vivoDe: conteosDeRuta, geometriaDe,
  // Cuántos paneles de Despacho de esa cooperativa están conectados ahora
  panelesDe: (companyId) => {
    let n = 0;
    for (const id of clients.values()) {
      const p = profiles.get(id);
      if (p && p.role === 'dispatch' && p.companyId === companyId) n++;
    }
    return n;
  },
}) : null;

// El estado de una ruta en CONTEOS, para la vista de todas juntas. Sin
// códigos de combi, sin personas y sin posiciones: el operador del sistema
// no mira choferes (ver el encabezado de central-datos.js). Reusa el último
// estado emitido, así que con la ruta andando no se calcula nada de nuevo.
function conteosDeRuta(routeId) {
  const flota = contarFlotaStmt.get(routeId).c;
  const v = { enRuta: 0, flota, sinSenal: 0, yendo: 0, ausentes: 0, fuera: 0,
    brechas: { verde: 0, ambar: 0, rojo: 0 }, objetivoMin: (routeOf(routeId) || {}).targetGapMin || 2, sos: [] };
  if (unidadesDeRuta(routeId).length) {
    let e = ultimoEstado.get(routeId);
    if (!e || Date.now() - e.timestamp > 4 * STATE_INTERVAL_MS) e = buildState(routeId);
    v.enRuta = e.totalOnRoute; v.sinSenal = e.sinSenal; v.yendo = e.yendo; v.ausentes = e.ausentes;
    v.objetivoMin = e.targetGapMin;
    v.fuera = e.units.filter(u => { const d = desvios.get(u.unitId); return d && d.fuera; }).length;
    // El mismo juicio que los colores de Despacho (`gapColor`): 15 y 30 %
    for (const g of Object.values(e.gaps)) {
      if (!g.toAhead) continue;
      const [m, s] = g.toAhead.split(':').map(Number);
      const desvio = Math.abs(m + s / 60 - e.targetGapMin) / e.targetGapMin;
      v.brechas[desvio <= 0.15 ? 'verde' : desvio <= 0.30 ? 'ambar' : 'rojo']++;
    }
  }
  const corte = Date.now() - SOS_ABIERTO_MS;
  v.sos = [
    ...sosAbiertosDeRutaStmt.all(routeId, corte).map(f => f.timestamp),
    ...[...sosEnMemoria.values()].filter(f => f.routeId === routeId && !f.atendidoEn && f.timestamp > corte).map(f => f.timestamp),
  ].sort((a, b) => a - b);
  return v;
}

// ─── APP WEB ─────────────────────────────────────────────────
// El mismo servidor sirve la app del chofer y el panel de Despacho:
// una sola URL pública para todo (Railway ya da HTTPS). Se busca la
// carpeta project/ en las ubicaciones posibles según cómo se despliegue.
function resolveProjectDir() {
  const candidates = [
    path.join(__dirname, '..', 'project'), // repo completo (lo normal)
    path.join(__dirname, 'project'),        // project/ copiada dentro de server/
    path.join(process.cwd(), 'project'),    // arrancado desde la raíz
  ];
  return candidates.find(dir => fs.existsSync(path.join(dir, 'Prototipo.html'))) || null;
}

const PROJECT_DIR = resolveProjectDir();

// Leaflet lo sirve ESTE servidor, no un CDN. Ya pasó en producción con el
// panel del creador: unpkg no entregó leaflet.js y elegir una ruta dejaba la
// página en blanco, sin un solo error visible — el mapa se inicializaba con
// `L` sin existir. El panel del creador se resolvió sirviéndose el suyo; esto
// es lo mismo para Despacho y para la app web del chofer, que seguían
// colgadas del CDN. Son 160 kB de la MISMA copia (server/vendor/leaflet/):
// una sola versión de Leaflet en el repositorio.
//
// Se sirve fuera del `if (PROJECT_DIR)` a propósito: si algún día el HTML se
// publica en un hosting estático aparte, esta URL sigue existiendo acá y las
// páginas la encuentran igual (tienen, además, una caída al CDN por las
// dudas). Se cachea un día: es código público de Leaflet, no datos de nadie.
// ─── TILES DEL MAPA ──────────────────────────────────────────
// La clave de Geoapify (el proveedor del fondo del mapa) vive ACÁ, en una
// variable de entorno, y las pantallas la reciben en el momento: /config.js
// para las web, la respuesta del login para la app nativa. Nunca va escrita
// en el código ni al repositorio — rotarla es cambiar la variable en Railway
// y redesplegar, sin tocar una línea.
//
// Por qué se fue CARTO: su CDN de tiles es solo para clientes enterprise y
// proyectos sin fines de lucro. Una cooperativa que cobra pasaje es uso
// comercial: estábamos fuera de licencia, y un corte llegaría sin aviso y a
// las 2000 unidades a la vez.
const TILES_KEY = String(process.env.GEOAPIFY_API_KEY || '').trim();
if (!TILES_KEY) {
  console.warn('GEOAPIFY_API_KEY no está configurada — el fondo del mapa va a salir gris.');
  console.warn('La clave se crea gratis en https://myprojects.geoapify.com y se pone como variable de entorno.');
}

// ─── MAPA PROPIO (PMTiles raster por zona) ───────────────────
// Los archivos .pmtiles del área de operación (Juliaca hoy; cada ciudad
// nueva es un archivo más). Los genera herramientas/mapa-propio/extraer.js
// y viven donde diga TILES_DIR — en Railway, dentro del volumen, al lado de
// la base. Se sirven con soporte de Range (el cliente pide pedazos, no el
// archivo entero) y caché agresiva: el archivo es INMUTABLE — actualizar el
// mapa es subir un archivo nuevo, no pisar este.
// Dónde viven: TILES_DIR manda; si no, junto a la base (en Railway eso es
// el volumen: DB_FILE=/data/r14.db → /data/tiles); en desarrollo, la salida
// del extractor si existe. La carpeta se crea: la descarga de abajo escribe.
const TILES_DIR = (() => {
  if (process.env.TILES_DIR) return process.env.TILES_DIR;
  const salidaDev = path.join(__dirname, '..', 'herramientas', 'mapa-propio', 'salida');
  if (fs.existsSync(path.join(salidaDev, 'zonas.json'))) return salidaDev;
  return path.join(path.dirname(process.env.DB_FILE || path.join(__dirname, 'r14.db')), 'tiles');
})();
try { fs.mkdirSync(TILES_DIR, { recursive: true }); } catch {}
console.log('Mapa propio:', TILES_DIR);

// ── Descarga al arrancar (los .pmtiles NO viajan en el repositorio) ──
// Pesan cientos de MB: viven como assets de un Release de GitHub y cada
// servidor se los baja UNA vez a su volumen. TILES_RELEASE_URL apunta a la
// carpeta de descargas del release, p. ej.:
//   https://github.com/Eltiokarma/Prototipo-Celular-Rastreo-01/releases/download/mapa-propio
// Mientras bajan (o si la variable falta), /tiles/zonas.json anuncia solo
// lo que ya está en disco y las pantallas siguen con el proveedor: el mapa
// nunca queda en blanco por esto.
//
// RENOVAR EL MAPA. Cada archivo lleva su versión en el nombre
// (`juliaca-claro-3f9a1c02.pmtiles`, los primeros 8 hex del sha256 de su
// contenido, puestos por el extractor). De ahí salen las tres propiedades
// que antes había que conseguir a mano vaciando el volumen:
//
//   1. Un mapa re-extraído CAMBIA de nombre, así que el "¿ya lo tengo?" de
//      abajo da que no y el archivo baja solo. Antes el nombre era fijo, el
//      archivo ya estaba, y el mapa nuevo no llegaba nunca.
//   2. Un mapa re-extraído que quedó IGUAL conserva su nombre y no se baja
//      de nuevo: la renovación no cuesta ancho de banda si no cambió nada.
//   3. La versión viaja en la URL de cada tile, así que la copia guardada
//      en el celular del chofer tampoco se queda pegada (ver la ruta de la
//      tile suelta, más abajo).
//
// Los archivos que el índice nuevo ya no nombra se BORRAN acá abajo. Sin
// eso, cada renovación dejaría una copia entera del mapa anterior tirada en
// el volumen —que se paga por GB (`COSTOS.md`)— y se irían acumulando: no
// es que ocupe el doble, es que ocupa una copia más cada vez.
async function bajarMapaPropio() {
  const base = String(process.env.TILES_RELEASE_URL || '').replace(/\/+$/, '');
  if (!base) { console.log('TILES_RELEASE_URL sin configurar — mapa propio solo si ya está en disco.'); return; }
  const aDisco = async (nombre, validar, guardarComo) => {
    const destino = path.join(TILES_DIR, guardarComo || nombre);
    const res = await fetch(base + '/' + nombre, { redirect: 'follow' });
    if (!res.ok) throw new Error(nombre + ': HTTP ' + res.status);
    const cuerpo = Buffer.from(await res.arrayBuffer());
    if (validar && !validar(cuerpo)) throw new Error(nombre + ': contenido inválido');
    // A un temporal y recién entonces al nombre real: un corte a mitad de
    // descarga no puede dejar un archivo trunco con nombre bueno.
    fs.writeFileSync(destino + '.tmp', cuerpo);
    fs.renameSync(destino + '.tmp', destino);
    return cuerpo;
  };
  for (let intento = 1; intento <= 5; intento++) {
    try {
      const zonas = JSON.parse((await aDisco('zonas.json', b => b[0] === 0x7b, 'zonas.json.nuevo')).toString());
      let bajados = 0;
      for (const z of Object.values(zonas)) {
        for (const archivo of Object.values(z.archivos || {})) {
          if (fs.existsSync(path.join(TILES_DIR, archivo))) continue;
          console.log('bajando', archivo, '…');
          await aDisco(archivo, b => b.slice(0, 7).toString('latin1') === 'PMTiles');
          lectorPmtiles.cerrar(path.join(TILES_DIR, archivo));
          bajados++;
        }
      }
      // El índice se publica al final: nunca anuncia archivos que no están
      fs.renameSync(path.join(TILES_DIR, 'zonas.json.nuevo'), path.join(TILES_DIR, 'zonas.json'));
      console.log(bajados ? `Mapa propio: ${bajados} archivo(s) bajados del release.` : 'Mapa propio: al día.');
      // Y recién ahora, con el índice nuevo ya publicado, se van las
      // versiones que reemplazó. El orden importa: si esto corriera antes,
      // una caída entre el borrado y el rename dejaría el índice viejo
      // apuntando a archivos que ya no están — un mapa entero de 404.
      limpiarVersionesViejas(zonas);
      return;
    } catch (e) {
      console.warn(`Mapa propio: descarga falló (${e.message}) — reintento ${intento}/5`);
      await new Promise(r => setTimeout(r, 15000 * intento));
    }
  }
  console.warn('Mapa propio: no se pudo bajar; las pantallas siguen con el proveedor.');
}

// Todo .pmtiles del volumen que el índice recién publicado ya no nombra: es
// la versión anterior del mapa, y son cientos de MB por zona. Se cierra el
// lector antes de borrar (tiene el archivo abierto y el índice en memoria);
// un pedido en vuelo sobrevive igual, porque en Linux el descriptor sigue
// siendo válido después del unlink.
//
// Solo se llama con un índice que se acaba de bajar Y publicar: nunca borra
// por su cuenta. Un archivo que está en disco y no en el índice pero que
// TAMPOCO se pudo reemplazar no llega hasta acá — la descarga habría
// fallado y la función vuelve antes.
function limpiarVersionesViejas(zonas) {
  const vigentes = new Set();
  for (const z of Object.values(zonas || {})) {
    for (const a of Object.values(z.archivos || {})) vigentes.add(a);
  }
  let borrados = 0, liberado = 0;
  let entradas = [];
  try { entradas = fs.readdirSync(TILES_DIR); } catch { return; }
  for (const f of entradas) {
    // Los .tmp son descargas cortadas a la mitad: no los nombra nadie
    const esSobra = /\.pmtiles\.tmp$/.test(f);
    if (!esSobra && (!/\.pmtiles$/.test(f) || vigentes.has(f))) continue;
    const ruta = path.join(TILES_DIR, f);
    try {
      const bytes = fs.statSync(ruta).size;
      lectorPmtiles.cerrar(ruta);
      fs.unlinkSync(ruta);
      borrados++; liberado += bytes;
    } catch (e) { console.warn('Mapa propio: no se pudo borrar', f, '—', e.message); }
  }
  if (borrados) {
    console.log(`Mapa propio: ${borrados} archivo(s) de la versión anterior borrados ` +
                `(${(liberado / 1024 ** 2).toFixed(1)} MB libres en el volumen).`);
  }
}

// CORS: la app nativa vive en un WebView con otro origen, y un pedido con
// Range dispara preflight. Sin esto, el mapa propio solo serviría a la web.
function corsDeTiles(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'range,if-match,if-none-match');
  res.setHeader('Access-Control-Expose-Headers', 'content-range,accept-ranges,content-length,etag');
}
app.options('/tiles/:archivo', (req, res) => { corsDeTiles(res); res.sendStatus(204); });

// El índice crudo, releído solo cuando el archivo cambia de verdad. Antes
// se parseaba en cada llamada, y desde que la ruta de la tile suelta lo
// consulta —una vez por tile— eso serían miles de lecturas de disco y
// JSON.parse por segundo con la flota entera mirando el mapa.
let idxCache = { firma: null, zonas: {} };
function indiceZonas() {
  let firma = null;
  try { const st = fs.statSync(path.join(TILES_DIR, 'zonas.json')); firma = st.mtimeMs + ':' + st.size; } catch {}
  if (firma !== idxCache.firma) {
    let zonas = {};
    if (firma) {
      try { zonas = JSON.parse(fs.readFileSync(path.join(TILES_DIR, 'zonas.json'), 'utf8')); } catch { zonas = {}; }
    }
    idxCache = { firma, zonas };
  }
  return idxCache.zonas;
}

// El archivo que le toca a esta zona y este estilo, según el índice. Con la
// versión en el nombre ya no se puede deducir (`juliaca-claro-3f9a1c02`):
// hay que preguntarle al índice, que es quien sabe cuál es la vigente.
// El nombre viejo queda de respaldo para un volumen que todavía tenga un
// mapa extraído antes de las versiones — ahí sí era `zona-estilo.pmtiles`.
function archivoDeZona(zona, estilo) {
  const declarado = indiceZonas()[zona]?.archivos?.[estilo];
  const nombre = (typeof declarado === 'string' && /^[a-z0-9-]+\.pmtiles$/.test(declarado))
    ? declarado
    : `${zona}-${estilo}.pmtiles`;
  return path.join(TILES_DIR, nombre);
}

// El índice: qué zonas hay y con qué bbox. La cascada del cliente decide
// con esto si una tile sale de acá o del proveedor. Solo anuncia zonas
// cuyos archivos están DE VERDAD en el disco: prometer una zona a medio
// bajar sería un mapa entero de 404 en cadena.
function zonasDisponibles() {
  // Se arma un objeto nuevo y no se filtra el del caché: sacarle una zona
  // al del caché la borraría para siempre, hasta que zonas.json cambiara.
  const salida = {};
  for (const [id, z] of Object.entries(indiceZonas())) {
    const archivos = Object.values(z.archivos || {});
    if (archivos.length && archivos.every(a => fs.existsSync(path.join(TILES_DIR, a)))) salida[id] = z;
  }
  return salida;
}
app.get('/tiles/zonas.json', (req, res) => {
  corsDeTiles(res);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.json(zonasDisponibles());
});

app.get('/tiles/:archivo', (req, res) => {
  // Solo nombres sanos y solo .pmtiles: esta ruta no es un file server
  const archivo = String(req.params.archivo || '');
  if (!/^[a-z0-9-]+\.pmtiles$/.test(archivo) || !TILES_DIR) return res.sendStatus(404);
  corsDeTiles(res);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  // sendFile maneja Range y ETag solo; con esto el navegador pide los
  // pedacitos que necesita y no vuelve a pedir los que ya tiene.
  res.sendFile(path.join(TILES_DIR, archivo), (err) => {
    if (err && !res.headersSent) res.sendStatus(404);
  });
});

// La tile suelta: /tiles/xyz/juliaca/claro/15/10000/17812.png → un PNG de
// unos 3-8 KB. Es lo que piden las pantallas con un L.tileLayer común — el
// celular NUNCA baja el archivo grande, solo las tiles que mira, y el
// service worker las guarda como cualquier otra. El lector (server/
// pmtiles.js) tiene el índice en memoria; encontrar una tile no toca la red.
//
// 404 cuando la tile no está (fuera del bbox, zoom fuera de rango, archivo
// todavía no descargado): la cascada del cliente lo toma como "prueba con el
// proveedor".
//
// Hay DOS formas de la misma URL, y la diferencia es cuánto dura la copia
// guardada en el celular:
//
//   …/juliaca/claro/v3f9a1c02/15/10000/17812.png   ← la que piden hoy
//   …/juliaca/claro/15/10000/17812.png             ← sin versión
//
// La versionada es INMUTABLE: esos bytes son los de ese mapa y no van a
// cambiar nunca, así que se guarda un año. La sin versión es la misma tile
// del mapa vigente, pero su URL sí cambia de contenido cuando el mapa se
// renueva, y por eso se guarda 30 días y no más.
//
// La forma sin versión NO es un resto: es el contrato con los APK que ya
// están en la calle. Un teléfono con la app de antes de esto pide así, y
// tiene que seguir viendo el mapa. Lo que ese teléfono no consigue es la
// renovación instantánea — la copia guardada le dura hasta que la caché la
// pode, que es exactamente el problema que la versión vino a resolver.
const lectorPmtiles = require('./pmtiles');
function servirTile(req, res, version) {
  corsDeTiles(res);
  if (!TILES_DIR) return res.sendStatus(404);
  const { zona, estilo } = req.params;
  const z = Number(req.params.z), x = Number(req.params.x), y = Number(req.params.y);
  if (!/^[a-z0-9-]+$/.test(zona) || !/^(claro|oscuro)$/.test(estilo) ||
      (version !== null && !/^v[a-z0-9]{4,32}$/.test(version)) ||
      !Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y) ||
      z < 0 || z > 22 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
    return res.sendStatus(404);
  }
  // La versión pedida no se usa para elegir el archivo: se sirve SIEMPRE el
  // del mapa vigente. Es a propósito. La pantalla que quedó abierta desde
  // antes de una renovación pide con la versión vieja, y lo que tiene que
  // recibir es el mapa de ahora, no un 404 ni un mapa que ya se borró.
  const ruta = archivoDeZona(zona, estilo);
  if (!fs.existsSync(ruta)) return res.sendStatus(404);
  try {
    const png = lectorPmtiles.abrir(ruta).tile(z, x, y);
    if (!png) return res.sendStatus(404);
    res.setHeader('Cache-Control', version
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=2592000');
    res.type('image/png').send(png);
  } catch (e) {
    console.error('tile rota', zona, estilo, z, x, y, e.message);
    res.sendStatus(500);
  }
}
app.get('/tiles/xyz/:zona/:estilo/:version/:z/:x/:y.png', (req, res) => servirTile(req, res, req.params.version));
app.get('/tiles/xyz/:zona/:estilo/:z/:x/:y.png', (req, res) => servirTile(req, res, null));

const VENDOR_LEAFLET = path.join(__dirname, 'vendor', 'leaflet');
for (const [archivo, tipo] of [['leaflet.js', 'application/javascript'], ['leaflet.css', 'text/css']]) {
  app.get('/vendor/leaflet/' + archivo, (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.type(tipo).sendFile(path.join(VENDOR_LEAFLET, archivo));
  });
}

// Cuando la app se sirve desde acá, habla con este mismo origen.
// En hosting estático separado este archivo da 404 y la app cae al
// default de realtime.js — nada se rompe.
//
// Registrado FUERA del `if (PROJECT_DIR)`, como Leaflet: el panel del
// creador también lo carga (necesita la clave de las tiles) y existe aunque
// el deploy no incluya la carpeta project/.
app.get('/config.js', (req, res) => {
  res.type('application/javascript').send(
    "// Generado por el servidor: el tiempo real vive en este mismo origen\n" +
    "window.REALTIME_SERVER_URL = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;\n" +
    "// La clave de las tiles del mapa (variable de entorno GEOAPIFY_API_KEY)\n" +
    `window.TILES_KEY = ${JSON.stringify(TILES_KEY)};\n` +
    "// Zonas con mapa PROPIO: adentro de estos bbox las tiles salen de este\n" +
    "// servidor y el proveedor queda de excepción. Vacío = todo al proveedor.\n" +
    `window.TILES_ZONAS = ${JSON.stringify(zonasDisponibles())};\n` +
    "// Si el servidor está en demo, la web del chofer puede simular el GPS\n" +
    "// cuando no tiene fix; en producción, no (REVISION-2026-09-10.md, C4).\n" +
    `window.MODO_DEMO = ${ES_DEMO};\n`
  );
});

// ─── POLÍTICA DE PRIVACIDAD ──────────────────────────────────
// Google Play exige una URL pública con la política de la app del chofer,
// y la sirve este mismo servidor: un documento estático, sin scripts. El
// contacto sale de CONTACTO_PRIVACIDAD para no dejar un correo personal
// escrito en el repositorio; sin la variable queda el canal genérico.
const PRIVACIDAD_HTML = fs.readFileSync(path.join(__dirname, 'privacidad.html'), 'utf8')
  .replaceAll('__CONTACTO__', String(process.env.CONTACTO_PRIVACIDAD || '').trim()
    || 'la administración del sistema (su empresa tiene el contacto)');
app.get('/privacidad', (req, res) => {
  res.type('text/html; charset=utf-8').send(PRIVACIDAD_HTML);
});

// ─── EL CONSENTIMIENTO DEL CHOFER (PENDIENTES 0.10) ─────────
// Un formulario para imprimir y firmar en papel: la cooperativa es la
// responsable de los datos de su gente (Ley 29733) y es ella la que tiene
// que poder mostrar el consentimiento firmado. Dice lo mismo que /privacidad
// —si una cambia, la otra también— y lleva VERSIÓN: Despacho anota quién
// firmó cuál, y si el texto cambia se sabe a quién hay que hacerle firmar
// el nuevo. `legal/LEEME.md` explica el resto del trámite.
// 2026-11-11: declara los lugares puntuales del turno (presencia, cortes de
// señal, paradas: 120 días) y las marcas automáticas, que la versión del
// 04/11 no decía —y decía «de la posición sólo la última conocida»—
// (auditoría 11/11). Quien firmó la del 04/11 tiene que firmar esta.
// 2026-12-22: declara la velocidad y la caja negra (72 horas; excesos 120
// días; lo congelado, uno o cinco años). A quien no firmó ésta no se le mide,
// aunque la cooperativa la tenga prendida (CAJA_DESDE_VERSION).
// 2026-12-28: declara que cada corte de señal guarda la conexión y el
// operador del chip. La aceptación de la caja negra de quien firmó la del
// 22/12 sigue valiendo. El mismo 28/12 «cooperativa» pasó a «empresa de
// transporte» sin subir la versión: cambia cómo se nombra al responsable, no
// qué datos se tratan, y subirla volvería a pedirle la firma a todos.
const CONSENTIMIENTO_VERSION = '2026-12-28';
const CONSENTIMIENTO_HTML = fs.readFileSync(path.join(__dirname, 'consentimiento.html'), 'utf8')
  .replaceAll('__CONTACTO__', String(process.env.CONTACTO_PRIVACIDAD || '').trim()
    || 'la administración del sistema (su empresa tiene el contacto)')
  .replaceAll('__VERSION__', CONSENTIMIENTO_VERSION);
app.get('/consentimiento', (req, res) => {
  // La dirección entera de /privacidad, porque esto se imprime
  const base = `${req.protocol}://${String(req.get('host') || '').replace(/[^a-zA-Z0-9.:-]/g, '')}`;
  res.type('text/html; charset=utf-8').send(CONSENTIMIENTO_HTML.replaceAll('__BASE__', base));
});

// ─── LA LANDING ──────────────────────────────────────────────
// La cara pública (server/landing.html): lo que ve una cooperativa ANTES
// de ser cliente. Siempre vive en /landing; y si DOMINIO_LANDING nombra el
// dominio comercial (p. ej. "microstempo.com,www.microstempo.com"), la
// raíz de ESE dominio muestra la landing en vez de la app del chofer — el
// mismo servidor atiende app.microstempo.com (el producto) y
// microstempo.com (la vidriera), sin un hosting más que pagar y vigilar.
// Sin la variable no cambia nada: la raíz sigue siendo la app.
//
// El botón de WhatsApp está escrito en la página adentro de un comentario
// (<!--WHATSAPP … WHATSAPP-->). WHATSAPP_VENTAS, con el número y su código de
// país («51987654321»; los espacios y el + no molestan), lo prende en los
// dos lugares. Sin la variable, o con un número que no puede ser, el
// comentario se borra y queda el correo: nunca un botón que no lleva a nada.
const WHATSAPP_VENTAS = String(process.env.WHATSAPP_VENTAS || '').replace(/[\s+()-]/g, '');
const HAY_WHATSAPP = /^[1-9]\d{9,14}$/.test(WHATSAPP_VENTAS);
if (WHATSAPP_VENTAS && !HAY_WHATSAPP) console.warn('WHATSAPP_VENTAS no parece un número con código de país (51 y nueve dígitos): la landing sigue sin el botón');
const LANDING_HTML = fs.readFileSync(path.join(__dirname, 'landing.html'), 'utf8')
  .replace(/[ \t]*<!--WHATSAPP (.*?) WHATSAPP-->\n/g, (_, boton) => HAY_WHATSAPP ? boton.replace('{{NUMERO}}', WHATSAPP_VENTAS) + '\n' : '');
const DOMINIOS_LANDING = String(process.env.DOMINIO_LANDING || '')
  .split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
app.get('/landing', (req, res) => {
  res.type('text/html; charset=utf-8').send(LANDING_HTML);
});
// Sus imágenes (server/landing/, ver su LEEME.md). Se leen al arrancar y se
// sirve SÓLO lo que está en esa lista: el nombre del pedido no toca el disco.
// Un día de caché, como Leaflet: si cambia una imagen, mejor nombre nuevo.
// Los dibujos (.svg) son texto y van comprimidos: quedan en la quinta parte.
const LANDING_TIPOS = { '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const LANDING_IMAGENES = new Map(fs.readdirSync(path.join(__dirname, 'landing'))
  .filter(f => LANDING_TIPOS[path.extname(f)])
  .map(f => {
    const crudo = fs.readFileSync(path.join(__dirname, 'landing', f));
    return [f, { crudo, gzip: f.endsWith('.svg') ? require('zlib').gzipSync(crudo, { level: 9 }) : null }];
  }));
app.get('/landing/:archivo', (req, res) => {
  const imagen = LANDING_IMAGENES.get(req.params.archivo);
  if (!imagen) return res.sendStatus(404);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type(LANDING_TIPOS[path.extname(req.params.archivo)]);
  if (!imagen.gzip) return res.send(imagen.crudo);
  res.vary('Accept-Encoding');
  if (!req.acceptsEncodings('gzip')) return res.send(imagen.crudo);
  res.setHeader('Content-Encoding', 'gzip');
  res.send(imagen.gzip);
});
if (DOMINIOS_LANDING.length) {
  app.get('/', (req, res, next) => {
    if (DOMINIOS_LANDING.includes(String(req.hostname || '').toLowerCase())) {
      return res.type('text/html; charset=utf-8').send(LANDING_HTML);
    }
    next();   // por cualquier otro dominio, la raíz sigue siendo la app
  });
}

if (PROJECT_DIR) {
  app.use(express.static(PROJECT_DIR));
  console.log('Sirviendo la app web desde', PROJECT_DIR);
} else {
  // El deploy no incluye la carpeta project/ — pasa cuando el Root
  // Directory del servicio apunta a server/ en vez de la raíz del repo.
  // En vez del "Cannot GET /" pelado de Express, la página explica qué
  // ajustar: el error se diagnostica solo.
  console.warn('Carpeta project/ no encontrada — solo API/WebSocket.');
  console.warn('En Railway: dejar Root Directory vacío (raíz del repo).');
  app.get('/', (req, res) => {
    res.status(503).type('html').send(`<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Control de flota — falta la app web</title>
<style>
  body { margin:0; padding:32px 20px; background:#03060a; color:#EAF4FF;
         font-family: system-ui, sans-serif; line-height:1.6; }
  .box { max-width:560px; margin:0 auto; }
  h1 { font-size:20px; margin:0 0 4px; }
  .sub { color:#8FA8C0; font-size:14px; margin-bottom:24px; }
  ol { padding-left:22px; } li { margin-bottom:10px; }
  code { background:#10161d; border:1px solid #232b36; border-radius:6px;
         padding:2px 6px; font-size:14px; }
  .ok { color:#39FF14; } .warn { color:#FFD400; }
</style>
<div class="box">
  <h1>El servidor está vivo, falta la app web</h1>
  <div class="sub">API y tiempo real: <span class="ok">funcionando</span> ·
    Archivos de la app: <span class="warn">no encontrados en este deploy</span></div>
  <p>Este deploy no incluye la carpeta <code>project/</code>, así que no hay
     pantallas que servir. Pasa cuando el servicio se construye desde
     <code>server/</code> en vez de la raíz del repositorio.</p>
  <p><strong>Cómo arreglarlo en Railway:</strong></p>
  <ol>
    <li>Abre el servicio → pestaña <strong>Settings</strong>.</li>
    <li>En <strong>Source</strong>, deja <strong>Root Directory</strong> vacío.</li>
    <li>Borra cualquier <em>Custom Start Command</em> escrito a mano.</li>
    <li>Vuelve a desplegar (<strong>Redeploy</strong>).</li>
  </ol>
  <p class="sub">Verificación rápida: <code>/ping</code> responde ahora mismo;
     cuando esto quede bien, <code>/</code> mostrará el login del chofer y
     <code>/despacho.html</code> el panel de Despacho.</p>
</div>`);
  });
}

// ─── SERVIDOR HTTP ───────────────────────────────────────────
// Express necesita un servidor HTTP para poder agregarle WebSockets arriba.
const server = http.createServer(app);

// ─── SERVIDOR WEBSOCKET ──────────────────────────────────────
// Acá empieza lo interesante.
//
// Con compresión negociada (permessage-deflate). El estado que cada ruta
// emite cada 3 s es la cuenta más grande del sistema entero —el 88 % del
// costo a 2000 unidades es egress, y de eso el 90 % es ESTE mensaje
// (`COSTOS.md` §4)— y es JSON repetitivo: 17 campos con los mismos nombres
// por cada unidad. Deflate con contexto entre mensajes lo achica ~10×,
// porque cada estado se parece muchísimo al anterior. Del otro lado del
// mismo caño está el chofer: sus ~89 MB de datos móviles por turno bajan a
// una fracción sin tocar una línea de los clientes.
//
// La negociación la hace cada cliente solo: los navegadores la ofrecen
// siempre (paneles y app web), y el WebSocket de la app nativa (OkHttp) no
// la ofrece — esa conexión sigue sin comprimir, exactamente como hasta hoy.
// Por eso no hay caso "cliente viejo": quien no ofrece, no comprime.
//
// Los números de la configuración son memoria por conexión, y a 2000
// conexiones eso multiplica: la ventana de 2^12 = 4 KB por dirección (los
// 32 KB por defecto serían ~64 MB solo de ventanas) alcanza de sobra porque
// lo que se repite —los nombres de campo y el estado anterior— cabe en
// mucho menos. `level: 1` porque el JSON repetitivo se comprime casi igual
// en nivel 1 que en 6, a una fracción del CPU (667 envíos/s en punta salen
// del mismo hilo que todo lo demás). `threshold: 512` deja pasar sin
// comprimir lo que no paga el viaje (un chat pesa 202 B).
// El contexto entre mensajes —que `ws` conserva por defecto salvo que el
// cliente pida lo contrario— es de donde sale casi todo el ahorro: cada
// estado se comprime contra el anterior. Eso mantiene un par de streams
// zlib vivos por conexión (~50-100 KB): a 2000 conexiones son ~100-200 MB,
// contemplados en los 2 GB presupuestados para ese escenario.
const wss = new WebSocketServer({
  server,
  // El tope de tamaño POR FRAME, en la capa de recepción. Sin esto regía el
  // default de `ws`: 100 MB por mensaje, buffereados enteros ANTES del tope
  // propio de 2,1 MB y antes del cupo por minuto — y antes del `identify`,
  // o sea sin credencial. Con varias conexiones era agotar la memoria del
  // único proceso. Apenas por encima del tope real (fotos y notas de voz):
  // `ws` corta el frame al recibirlo y cierra la conexión con 1009.
  // Cubre también el inflado de permessage-deflate. Ver REVISION-2026-09-08.md, S2.
  maxPayload: 2_200_000,
  perMessageDeflate: {
    threshold: 512,
    serverMaxWindowBits: 12,
    zlibDeflateOptions: { level: 1, memLevel: 6 },
    zlibInflateOptions: { chunkSize: 10 * 1024 },
    concurrencyLimit: 10,
  },
});

// Tope de mensajes por conexión. Una sesión válida podía mandar miles de
// mensajes por segundo: cada chat se guarda en la base y se reparte a toda
// la ruta, y una nota de voz pesa hasta 1,5 MB — un solo cliente descompuesto
// (o malicioso) le quemaba los datos a todos. El GPS tiene su propio ritmo,
// más alto, porque llega cada 3 s por diseño.
const CUPO = {
  gps:   { max: 40, ventanaMs: 60_000 },   // llega cada 3 s: 20/min es lo normal
  chat:  { max: 30, ventanaMs: 60_000 },
  voice: { max: 10, ventanaMs: 60_000 },
  photo: { max: 6,  ventanaMs: 60_000 },   // pesa más que un audio, y se manda menos
  sos:   { max: 6,  ventanaMs: 60_000 },
  // Un cliente se identifica UNA vez por conexión. Repetirlo sobre el mismo
  // socket devolvía cada vez el estado, el historial con hasta 3 MB de
  // fotos y audios y la geometría: 55 identify (6 KB) devolvieron 127 MB
  // en 8 s, y con sockets que no leen el proceso pasó de 229 a 690 MB en
  // 6 s (auditoría 11/11). Antes caía en `otro`, 60 por minuto.
  identify: { max: 3, ventanaMs: 60_000 },
  otro:  { max: 60, ventanaMs: 60_000 },
};
// Lo que puede quedar encolado hacia un socket que no lee antes de cortarlo.
// Un cliente sano lee lo que recibe; uno que deja que se acumulen megas es
// un teléfono colgado o alguien inflando la memoria del servidor.
const WS_BUFFER_MAX = Number(process.env.WS_BUFFER_MAX || 8_000_000);
// Conexiones a la vez por cuenta. Al pasar el tope se cierra la MÁS VIEJA,
// no la nueva: la vieja suele ser la «medio muerta» que un teléfono dejó al
// perder la red, y rechazar la nueva dejaría afuera al que reconecta.
// Los paneles tienen otro tope: la cuenta DESPACHO se comparte entre varias
// PC y celulares de la oficina, y cerrarle una pestaña a un despachador por
// abrir otra en otra máquina sería peor que el problema.
const WS_POR_CUENTA = Number(process.env.WS_POR_CUENTA || 6);
const WS_POR_CUENTA_PANEL = Number(process.env.WS_POR_CUENTA_PANEL || 30);
// Antes de identificarse, un mensaje no tiene por qué pesar más que un
// `identify`. Se parseaban hasta 2,1 MB sin token y recién después se
// miraba el cupo: 200 frames así llevaron /ping de 2 a 118 ms.
const WS_SIN_IDENTIFICAR_MAX_BYTES = 8_192;
const cupos = new WeakMap();

// Una conexión que abre y no se identifica no cuelga recursos para siempre:
// se la cierra a los N segundos sin `identify`. Y a las identificadas se les
// manda un ping cada rato; la que no contesta dos seguidos se termina — es
// como se descubre el socket "medio muerto" que ni cierra ni contesta, el
// que con la pantalla apagada deja el celular. Ver REVISION-2026-09-08.md, S5.
const IDENTIFY_TIMEOUT_MS = Number(process.env.IDENTIFY_TIMEOUT_MS || 15_000);
const WS_PING_MS = Number(process.env.WS_PING_MS || 30_000);

// La cola del historial. Tras un deploy reconectan todos a la vez, y cada
// `identify` armaba en el acto su historial —leer la base y serializar hasta
// 3 MB de fotos y audios— en el hilo único: 600 sockets congelaron el
// servidor ~11 s (auditoría 11/11, medido), con el GPS y el SOS de todas las
// cooperativas esperando. Ahora se arman de a uno, cediendo el hilo cada
// ~25 ms: lo urgente (un SOS, una posición, /ping) pasa entre medio. El
// estado y la geometría siguen yendo en el acto: son chicos.
const colaHistorial = [];
let vaciandoHistorial = false;
function encolarHistorial(ws, armar) {
  const ya = colaHistorial.find(x => x.ws === ws);
  if (ya) { ya.armar = armar; return; }
  colaHistorial.push({ ws, armar });
  if (!vaciandoHistorial) { vaciandoHistorial = true; setImmediate(vaciarColaHistorial); }
}
function vaciarColaHistorial() {
  const desde = Date.now();
  while (colaHistorial.length && Date.now() - desde < 25) {
    const { ws, armar } = colaHistorial.shift();
    if (ws.readyState !== 1 || ws.bufferedAmount > WS_BUFFER_MAX) continue;
    try { ws.send(JSON.stringify(armar())); } catch (e) {
      salud.anotarFallaDeBase(e);
      console.error('No se pudo armar un historial: ' + (e && e.message));
    }
  }
  if (colaHistorial.length) setImmediate(vaciarColaHistorial);
  else vaciandoHistorial = false;
}

function dentroDelCupo(ws, tipoCrudo) {
  // La clave es SIEMPRE una de las de `CUPO`. Venía de `msg.type`, que manda
  // el cliente: cada tipo inventado abría su propio casillero —memoria sin
  // techo, y un cupo que nunca se llenaba— y `"__proto__"` ponía
  // `Object.prototype.n = NaN` en todo el proceso, sin token (barrido 22/9).
  const tipo = Object.hasOwn(CUPO, tipoCrudo) ? tipoCrudo : 'otro';
  const regla = CUPO[tipo];
  let porTipo = cupos.get(ws);
  if (!porTipo) { porTipo = Object.create(null); cupos.set(ws, porTipo); }
  const ahora = Date.now();
  const e = porTipo[tipo];
  if (!e || ahora - e.desde > regla.ventanaMs) {
    porTipo[tipo] = { n: 1, desde: ahora, avisado: false };
    return true;
  }
  e.n++;
  if (e.n > regla.max) {
    if (!e.avisado) {
      e.avisado = true;
      console.warn(`Cupo excedido (${tipo}) por ${clients.get(ws) || 'sin identificar'}`);
      // Y SE LE DICE al que mandó, una vez por ventana. Antes el mensaje se
      // descartaba sin respuesta: el chofer grababa una nota de voz, la veía
      // salir y no salía —el cupo de voz son 10 por minuto— y no había nada
      // en ninguna pantalla que lo dijera (revisión del 10/9, C10). Es el
      // único aviso que manda el servidor sin que nadie lo pida, y cuesta un
      // mensaje por minuto en el peor caso.
      try {
        ws.send(JSON.stringify({ type: 'cupo', que: tipo,
          max: regla.max, ventanaSec: Math.round(regla.ventanaMs / 1000) }));
      } catch {}
    }
    return false;
  }
  return true;
}

wss.on('connection', (ws) => {
  console.log('Nueva conexión WebSocket');

  // Un socket con error NO puede tumbar el proceso. `ws` emite 'error' ante
  // un frame inválido (RSV1 puesto, UTF-8 roto), y sin este listener Node lo
  // convierte en excepción no capturada: dos bytes, sin token —el `identify`
  // viene después de abrir—, y se caían las 2000 unidades a la vez. Medido
  // contra un servidor levantado. Ver REVISION-2026-09-08.md, S1.
  ws.on('error', (e) => {
    console.warn(`WebSocket con error (se cierra): ${e && e.message}`);
    try { ws.terminate(); } catch {}
  });

  // El latido: vivo hasta que un ping quede sin contestar (ver el intervalo
  // de más abajo). Empieza en true para que el primer barrido no lo mate.
  ws.isAlive = true;
  // El latido también marca el turno como vivo: el cobrador no manda GPS, y
  // sin esto su `lastSeenAt` era el de subirse — cero horas al cerrarse por
  // reinicio u olvido (REVISION-2026-09-10.md, L1).
  ws.on('pong', () => { ws.isAlive = true; const id = clients.get(ws); if (id) marcarVivo(id); });

  // El reloj de arena del `identify`: si no se presenta a tiempo, afuera. Se
  // limpia apenas se identifica (unas líneas más abajo) o al cerrarse.
  const cerrarSiNoSeIdentifica = setTimeout(() => {
    if (!clients.has(ws)) {
      console.warn('WebSocket sin identificar a tiempo: se cierra');
      try { ws.close(4008, 'sin identificar'); } catch {}
      try { ws.terminate(); } catch {}
    }
  }, IDENTIFY_TIMEOUT_MS);
  ws.on('close', () => clearTimeout(cerrarSiNoSeIdentifica));

  // Cuando llega un mensaje de una combi
  const manejarMensaje = (raw) => {
    // Un mensaje descomunal ni se intenta parsear
    if (raw.length > 2_100_000) return;
    if (!clients.has(ws) && raw.length > WS_SIN_IDENTIFICAR_MAX_BYTES) return;

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return; // ignorar mensajes que no sean JSON válido
    }
    // `null`, un número, una lista: JSON válido que no es un mensaje. Sin
    // esto, `msg.type` sobre null era la otra forma de tumbar el proceso.
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;

    if (!dentroDelCupo(ws, msg.type)) return;
    // Un socket que ya no está ABIERTO no actúa. Al revocar una sesión se le
    // manda `auth_error` y se lo cierra, pero mientras el cierre no termina
    // `ws` sigue entregando mensajes: hasta 30 s más de GPS, chat o SOS de
    // una sesión que ya no existe (barrido 22/9).
    if (msg.type !== 'identify' && ws.readyState !== 1) return;

    // El latido del cliente web: contesta y nada más. Es cómo la web se
    // entera de que su socket sigue vivo — el ping de protocolo del
    // servidor no lo ve el JavaScript del navegador (barrido del 22/9).
    if (msg.type === 'ping') {
      try { ws.send('{"type":"pong"}'); } catch {}
      return;
    }

    // TIPO: identificación — el cliente presenta su token de sesión.
    // Sin token válido no hay estado, ni historial, ni chat.
    if (msg.type === 'identify') {
      const user = sessionUser(msg.token);
      if (!user) {
        ws.send(JSON.stringify({ type: 'auth_error', error: 'Sesión inválida o expirada' }));
        ws.close();
        return;
      }
      // El gerente entra al tiempo real IGUAL que Despacho: desde la fusión
      // de los dos paneles usa la misma pantalla, con más permisos. Antes se
      // lo rechazaba acá y se lo mandaba a gerencia.html; ese panel ya no
      // existe como puerta aparte.
      // Un socket que no lee lo que se le manda no recibe otra tanda
      if (ws.bufferedAmount > WS_BUFFER_MAX) {
        console.warn(`WebSocket de ${user.unitId} con ${Math.round(ws.bufferedAmount / 1e6)} MB sin leer: se corta`);
        try { ws.terminate(); } catch {}
        return;
      }
      clients.set(ws, user.unitId);
      clearTimeout(cerrarSiNoSeIdentifica);   // ya se presentó
      // Tope de conexiones por cuenta: se va la más vieja
      {
        const mias = [];
        for (const [otro, id] of clients) if (id === user.unitId && otro !== ws) mias.push(otro);
        const tope = (user.role === 'dispatch' || user.role === 'manager') ? WS_POR_CUENTA_PANEL : WS_POR_CUENTA;
        const sobran = mias.length + 1 - tope;
        for (let i = 0; i < sobran; i++) {
          console.warn(`${user.unitId} pasó las ${tope} conexiones: se cierra la más vieja`);
          try { mias[i].close(4009, 'demasiadas conexiones'); } catch {}
          try { mias[i].terminate(); } catch {}
        }
      }
      // El token queda guardado EN el socket. Sin esto, la sesión se
      // verificaba una sola vez —acá— y nunca más: por HTTP cada pedido la
      // revalida, pero un WebSocket abierto seguía valiendo para siempre.
      // O sea que suspender una cooperativa por falta de pago, o el
      // vencimiento del token a los 30 días, no cortaban a nadie que
      // simplemente no cerrara la conexión: seguía recibiendo el mapa en
      // vivo, el chat —privados incluidos— y podía seguir mandando posiciones.
      tokenDeSocket.set(ws, msg.token);
      const vehicleId = user.vehicleId || (user.role === 'driver' ? user.unitId : null);
      profiles.set(user.unitId, {
        driverName: displayName(user),
        name: user.name || user.driverName || user.unitId,
        alias: user.alias || null,
        role: user.role || 'driver',
        routeId: user.routeId || null,
        companyId: user.companyId || null,
        vehicleId,
      });

      // Un chofer mira su ruta; un despachador de ruta, la que administra;
      // un supervisor (dispatch sin ruta) arranca en la primera DE SU EMPRESA
      // y cambia con el mensaje 'watch'. Antes arrancaba en la primera del
      // servidor, que con varias cooperativas es la de otro.
      const rutas = routesOfCompany(user.companyId);
      const rutaInicial = user.routeId || (rutas[0] ? rutas[0].routeId : null);
      if (!rutaInicial) {
        ws.send(JSON.stringify({ type: 'auth_error', error: 'Tu empresa todavía no tiene ninguna ruta cargada' }));
        ws.close();
        return;
      }
      watching.set(ws, rutaInicial);

      // Despacho y gerencia observan y hablan, pero NO van en un vehículo:
      // no entran al mapa ni al cálculo de brechas.
      // ENTRAR NO ES SALIR (opción B, 30/10). El chofer que se identifica sin
      // tener el mando —recién entrado y en la puerta, o el relevado que
      // reconecta desde su casa— queda conectado, viendo, y nada más: no toma
      // el mando, no abre turno, no le cambia el nombre a la combi del mapa.
      // Eso pasa al declarar ruta o ausente, o al mandar una posición
      // (`asumirMando`). Antes lo hacía todo el `identify`, y la app nativa
      // se conecta al entrar: poner la clave en la casa ya contaba horas y le
      // sacaba la combi al que la estaba manejando. Sigue como antes el
      // cobrador (va arriba y no declara nada) y el MISMO chofer que tiene el
      // mando vivo y reconecta (otra red, otra pestaña, la pantalla que se
      // prende).
      const duenoAhora = vehicleId ? duenoDe.get(vehicleId) : null;
      const reconectaElQueManda = user.role === 'driver' && !!duenoAhora &&
        duenoAhora.personId === user.unitId && mandoVivo(vehicleId);
      if (user.role === 'driver' && vehicleId && !reconectaElQueManda) {
        anotarEnLaPuerta(user, vehicleId);
      } else if (user.role !== 'dispatch' && user.role !== 'manager' && vehicleId) {
        const yaEstaba = units.has(vehicleId);
        const veh = vehicleOf(vehicleId);
        const previo = units.get(vehicleId);
        ponerUnidad(vehicleId, {
          ...(previo || { lat: null, lng: null, speed: 0, routeProgress: 0 }),
          unitId: vehicleId,
          label: veh?.label || null,
          // El nombre que se ve en el mapa es el del CHOFER: que el cobrador
          // se conecte no cambia quién maneja la unidad.
          driverName: user.role === 'driver'
            ? displayName(user)
            : (previo?.driverName || vehicleId),
          choferId: user.role === 'driver' ? user.unitId : (previo?.choferId || null),
          // La ruta de la COMBI primero: la de la persona puede no
          // coincidir, y el cobrador que se conectaba mudaba la unidad al
          // mapa de su ruta (barrido del 22/9).
          routeId: veh?.routeId || user.routeId || DEFAULT_ROUTE,
          // La hora de la POSICIÓN sólo se toca si no había ninguna: al
          // reconectar (la pantalla que se prende) la unidad ya tiene una, y
          // ponerle la hora de ahora hacía que el próximo lote del teléfono
          // —los últimos diez segundos— entrara a medias como "ya visto".
          // "Se lo oyó" es `oidoEn`, y eso sí es de ahora.
          timestamp: previo && previo.lat != null && typeof previo.timestamp === 'number' ? previo.timestamp : Date.now(),
          oidoEn: Date.now(),
        });

        // Solo UNA conexión reporta la posición de cada vehículo. El
        // cobrador nunca. Un chofer llega acá sólo si ya tiene el mando y
        // reconecta: el socket nuevo pasa a ser el que reporta, y al viejo
        // —si sigue abierto— se le avisa.
        if (user.role === 'driver' && otroAparatoTieneElMando(vehicleId, user.unitId, huellaToken(msg.token))) {
          // La misma persona, pero la combi la reporta OTRO aparato suyo
          // (H15): éste mira y no le saca el socket al que manda
          ws.send(JSON.stringify({ type: 'gps_role', reporting: false, otroAparato: true, reason: MOTIVO_OTRO_APARATO }));
        } else if (user.role === 'driver') {
          const anterior = gpsOwner.get(vehicleId);
          if (anterior && anterior !== ws && anterior.readyState === 1) {
            // ¿De verdad es OTRO chofer, o es la misma persona que volvió
            // —una reconexión por corte de señal, otra pestaña—? El cartel
            // de relevo asusta, y salía en cada reconexión propia: al
            // socket viejo de la misma persona se le dice la verdad.
            const mismaPersona = clients.get(anterior) === user.unitId;
            try {
              anterior.send(JSON.stringify({
                type: 'gps_role', reporting: false,
                reason: mismaPersona
                  ? 'Tu sesión siguió en otro dispositivo o pestaña; esta dejó de reportar el GPS.'
                  : MOTIVO_RELEVADO,
              }));
            } catch {}
            // El relevo real queda en el log: es la pista para el mapa
            // vacío con chat vivo — el GPS del relegado se descarta mudo.
            if (!mismaPersona) {
              console.log(`GPS de ${vehicleId}: lo toma ${user.unitId}, relevó a ${clients.get(anterior) || '¿?'}`);
            }
          }
          gpsOwner.set(vehicleId, ws);
          // Y el mando por PERSONA (C2): si otro lo tenía por HTTP, su
          // próximo POST recibe `gpsRole: false`.
          tomarMando(vehicleId, user.unitId, 'se identificó por WS');
          ws.send(JSON.stringify({ type: 'gps_role', reporting: true }));
        } else {
          // Acompañante: ve todo, no aporta posición
          ws.send(JSON.stringify({ type: 'gps_role', reporting: false, reason: 'Modo acompañante' }));
        }

        // Queda registrado que esta persona va en esta unidad (al chofer que
        // reconecta, se le retoma el mismo turno)
        abrirTurno(user.unitId, vehicleId, veh?.routeId || user.routeId || rutaInicial, user.role);

        if (!yaEstaba) {
          broadcastToRoute(rutaInicial, { type: 'unit_joined', unitId: vehicleId });
          scheduleStateBroadcast(rutaInicial, true); // se ve al instante
        }
      }
      const quien = `${displayName(user)}${vehicleId ? ' en ' + vehicleId : ''}`;
      console.log(`${user.role === 'dispatch' ? 'Despacho conectado' : user.role === 'manager' ? 'Gerencia conectada' : `${user.role === 'collector' ? 'Cobrador' : 'Chofer'} identificado`}: ${quien} (${rutaInicial})`);

      // Recién ahora recibe el estado y la conversación en curso
      ws.send(JSON.stringify({ type: 'state', ...buildState(rutaInicial) }));
      // Y cuál es su combi de hoy: si Despacho se la cambió con la app
      // cerrada, el teléfono tenía la vieja guardada en la sesión y se medía
      // contra la combi de otro (revisión previa a la APK). El cliente la
      // corrige si difiere.
      if (vehicleId && (user.role === 'driver' || user.role === 'collector')) {
        ws.send(JSON.stringify({ type: 'combi', vehicleId, routeId: rutaInicial,
          routeName: routeOf(rutaInicial)?.name || rutaInicial }));
      }
      if (user.role === 'driver' || user.role === 'collector') {
        const visto = sosVistoAlConectar(user.unitId, vehicleId);
        if (visto) ws.send(JSON.stringify(visto));
      }
      // Qué conversación privada le corresponde ver: Despacho todas las de
      // su ruta, una combi la suya, nadie la de otro.
      const esDespacho = user.role === 'dispatch' || user.role === 'manager';
      const privados = esDespacho ? '*' : (vehicleId || null);
      // El historial, por la cola (ver `encolarHistorial`): es lo pesado de
      // cada conexión y, tras un deploy, llegan todas juntas.
      encolarHistorial(ws, () => ({
        type: 'chat_history', routeId: rutaInicial,
        // Y el privado PERSONAL de la persona, de cualquier ruta
        items: recentHistory(rutaInicial, privados, esDespacho ? null : user.unitId),
      }));
      ws.send(mensajeGeometria(rutaInicial));
      // Los supervisores además reciben la lista de rutas para el selector
      if (esSupervisor(ws)) {
        ws.send(JSON.stringify({ type: 'routes', routes: rutas, watching: rutaInicial }));
      }
      // Y quién entró y no salió a ruta (opción A), a todo panel; y los SOS
      // sin atender: el que llegó mientras el panel recargaba no se pierde
      if (esPanel(ws)) {
        ws.send(JSON.stringify({ type: 'puerta', routeId: rutaInicial, items: puertaDeRuta(rutaInicial) }));
        ws.send(JSON.stringify({ type: 'telefonos', routeId: rutaInicial, items: telefonosDeRuta(rutaInicial) }));
        ws.send(JSON.stringify({ type: 'sos_abiertos', items: sosAbiertosDe(profiles.get(user.unitId)) }));
      }
    }

    // TIPO: watch — un supervisor cambia de ruta en el panel
    if (msg.type === 'watch') {
      if (!esSupervisor(ws)) return;         // un chofer no elige ruta
      // Y solo entre las rutas de su propia cooperativa: sin este chequeo,
      // un supervisor podía pedir el código de una ruta ajena y quedarse
      // mirando el mapa y el chat de otra empresa.
      const prof = profiles.get(clients.get(ws));
      if (!rutaDeEmpresa(msg.routeId, prof?.companyId)) return;
      watching.set(ws, msg.routeId);
      ws.send(JSON.stringify({ type: 'state', ...buildState(msg.routeId) }));
      ws.send(JSON.stringify({ type: 'puerta', routeId: msg.routeId, items: puertaDeRuta(msg.routeId) }));
      ws.send(JSON.stringify({ type: 'telefonos', routeId: msg.routeId, items: telefonosDeRuta(msg.routeId) }));
      // Solo un supervisor llega acá, y ve los privados de la ruta que mira
      ws.send(JSON.stringify({
        type: 'chat_history', routeId: msg.routeId,
        items: recentHistory(msg.routeId, '*'),
      }));
      ws.send(mensajeGeometria(msg.routeId));
    }

    // TIPO: posición GPS — llega cada ~3 segundos desde cada combi
    if (msg.type === 'gps') {
      const personId = clients.get(ws);
      if (!personId) return;
      const prof = profiles.get(personId);
      const vehicleId = prof?.vehicleId;
      if (!vehicleId) return;
      if (msg.telefono && prof.role === 'driver') {
        // Por el socket manda la web (la nativa manda por POST /gps)
        anotarTelefono({ unitId: personId, routeId: prof.routeId }, vehicleId, msg.telefono);
      }

      // Se valida igual que en POST /gps: era la misma información entrando
      // por dos puertas y sólo una miraba lo que le daban. Antes que nada:
      // una coordenada basura no toma el mando de nadie.
      if (!coordenadaValida(msg.lat, msg.lng)) return;
      // La misma cuenta reporta esta combi desde OTRO aparato (H15): se le
      // dice una vez por conexión, como al relevado
      const huellaWs = tokenDeSocket.has(ws) ? huellaToken(tokenDeSocket.get(ws)) : null;
      if (otroAparatoTieneElMando(vehicleId, personId, huellaWs)) {
        if (!avisadoSinMando.has(ws)) {
          avisadoSinMando.add(ws);
          try { ws.send(JSON.stringify({ type: 'gps_role', reporting: false, otroAparato: true, reason: MOTIVO_OTRO_APARATO })); } catch {}
        }
        return;
      }

      // Se acepta la posición SOLO del reportero designado del vehículo.
      // El celular del cobrador (o del chofer relevado) sigue conectado y
      // recibiendo todo, pero su GPS se ignora: así la unidad no salta.
      if (gpsOwner.get(vehicleId) !== ws) {
        if (prof.role !== 'driver') return;
        // Otra conexión VIVA de la misma persona es la que reporta (el
        // teléfono nuevo se identificó después): ésta no le saca el GPS en
        // cada posición —se lo pasaban de una a otra y la combi saltaba—
        // (revisión previa a la APK). Se le dijo una vez que dejó de reportar.
        const otro = gpsOwner.get(vehicleId);
        if (otro && otro.readyState === 1 && clients.get(otro) === personId) return;
        // Mandar posiciones es estar en ruta: toma el mando si nadie lo tiene
        // vivo, igual que por HTTP (opción B, 30/10: el `identify` ya no lo
        // da). Al relevado y al que tiene a otro manejando, no: se le dice
        // una vez por conexión que su GPS no se usa.
        if (esRelevado(vehicleId, personId) || otroTieneElMando(vehicleId, personId)) {
          if (!avisadoSinMando.has(ws)) {
            avisadoSinMando.add(ws);
            try {
              ws.send(JSON.stringify({ type: 'gps_role', reporting: false,
                reason: esRelevado(vehicleId, personId) ? MOTIVO_RELEVADO : 'Otro chofer tiene la unidad: tu GPS ya no se usa' }));
            } catch {}
          }
          return;
        }
        asumirMando(vehicleId, personId, ws, 'mandó posición por WS', prof);
      }
      // Y el mando por PERSONA manda sobre el del socket: si otro lo tomó por
      // HTTP y se lo oye, este socket es de un relevado aunque todavía figure
      // como dueño del socket (barrido del 22/9).
      if (otroTieneElMando(vehicleId, personId)) return;
      { const d = duenoDe.get(vehicleId); if (d && d.personId === personId) d.oidoEn = Date.now(); }
      anotarAparatoDelMando(vehicleId, personId, huellaWs);
      anotarRed(vehicleId, msg.telefono);   // la web no la sabe: queda en blanco
      // El turno lo abría el `identify`; ahora, la primera posición (y si el
      // barrido lo cerró por mudo y vuelve, lo retoma). Memoizado: no cuesta.
      abrirTurnoSiHaceFalta(personId, vehicleId, rutaDeLaCombi(vehicleId, prof.routeId), 'driver');

      canalDe.set(vehicleId, { canal: 'ws', cuando: Date.now() });
      anotarPosicion(vehicleId, personId, prof, {
        lat: msg.lat, lng: msg.lng,
        speed: velocidad.velocidadDe(msg.speed),
        routeProgress: progresoValido(msg.routeProgress),
        simulado: msg.simulado === true,
        precision: precisionValida(msg.precision),
      });
    }

    // TIPO: presencia — el chofer declara su estado desde la app.
    // 'ruta' no lo mete a la cadena: eso lo hace el GPS al pisar el trazado.
    if (msg.type === 'presencia') {
      const personId = clients.get(ws);
      const prof = personId ? profiles.get(personId) : null;
      const vehicleId = prof?.vehicleId;
      const estado = ['ruta', 'ausente', 'fuera'].includes(msg.estado) ? msg.estado : null;
      // SOLO el chofer, la misma regla que el GPS. Si valiera la palabra del
      // cobrador, cerrar SU app mandaría 'fuera' y borraría del mapa una
      // combi que sigue manejando otro — descartándole la vuelta en curso.
      if (vehicleId && estado && prof.role === 'driver') {
        // La misma cuenta, en ruta en OTRO aparato (H15): como por HTTP
        const huellaWs = tokenDeSocket.has(ws) ? huellaToken(tokenDeSocket.get(ws)) : null;
        const explicita = msg.motivo !== 'auto' && msg.redeclara !== true;
        if (otroAparatoTieneElMando(vehicleId, personId, huellaWs) && (estado === 'fuera' || !explicita)) {
          avisadoSinMando.add(ws);
          try { ws.send(JSON.stringify({ type: 'gps_role', reporting: false, otroAparato: true, reason: MOTIVO_OTRO_APARATO })); } catch {}
          return;
        }
        // Cualquier declaración lo saca de «entró y no salió» (opción A)
        quitarDeLaPuerta(personId);
        // SALIR DE RUTA del relevado termina lo suyo y le saca la marca: su
        // próximo SALIR A RUTA es un acto explícito, y ése sí toma la combi.
        if (estado === 'fuera') borrarRelevado(personId);
        // El relevado no recupera la combi re-declarando: ni «ruta» (la app
        // la repite en cada reconexión) ni «ausente» (opción B, 30/10).
        if (estado !== 'fuera' && esRelevado(vehicleId, personId)) {
          avisadoSinMando.add(ws);
          try { ws.send(JSON.stringify({ type: 'gps_role', reporting: false, relevado: true, reason: MOTIVO_RELEVADO })); } catch {}
          return;
        }
        // Un relevo es SALIR A RUTA tocado por una persona. La salida
        // automática del vigía de la puerta (`motivo: 'auto'`) y la
        // re-declaración de una reconexión (`redeclara`) no lo son: con otro
        // manejando, no toman nada. Si no, el que iba de pasajero en su propia
        // combi —o el relevado que volvía a su casa con la app abierta— se la
        // sacaba al que manejaba (revisión previa a la APK, 31/10: medido).
        if (estado === 'ruta' && (msg.motivo === 'auto' || msg.redeclara === true) &&
            otroTieneElMando(vehicleId, personId)) {
          avisadoSinMando.add(ws);
          try { ws.send(JSON.stringify({ type: 'gps_role', reporting: false, reason: MOTIVO_OCUPADA(quienManeja(vehicleId)) })); } catch {}
          return;
        }
        if (estado !== 'ruta' && otroTieneElMando(vehicleId, personId)) {
          if (estado === 'fuera') cerrarTurno(personId);
          return;
        }
        // Declarar «ruta» es salir: toma el mando aunque otro lo tenga (es el
        // relevo). «Ausente» también es estar de turno —ENTRAR AUSENTE desde
        // la puerta—, y llega acá sólo si nadie más tiene la combi viva.
        if (estado === 'ruta' || estado === 'ausente') {
          asumirMando(vehicleId, personId, ws, `declaró ${estado} por WS`, prof);
          anotarAparatoDelMando(vehicleId, personId, huellaWs);
          if (estado === 'ruta' && msg.motivo === 'auto') anotarSalidaSola(personId, vehicleId, prof.routeId);
        }
        if (estado === 'fuera') { soltarMando(vehicleId, personId); soltarAparatoDelMando(vehicleId, personId); }
        fijarPresencia(vehicleId, rutaDeLaCombi(vehicleId, prof.routeId), estado);
        if (estado === 'fuera') cerrarTurno(personId);
      }
    }

    // "Estoy en tráfico" / "ya no". Sólo el chofer, como la presencia: es de
    // la unidad. Un booleano explícito; cualquier otra cosa se ignora.
    if (msg.type === 'trafico') {
      const personId = clients.get(ws);
      const prof = personId ? profiles.get(personId) : null;
      const vehicleId = prof?.vehicleId;
      if (vehicleId && prof.role === 'driver' && typeof msg.activo === 'boolean' &&
          !otroTieneElMando(vehicleId, personId)) {
        fijarTrafico(vehicleId, rutaDeLaCombi(vehicleId, prof.routeId), prof.companyId || null, msg.activo);
      }
    }

    // La ruta a la que pertenece lo que este cliente emite: la del chofer,
    // o la que el supervisor está mirando en el panel.
    const rutaDelEmisor = () => {
      const unitId = clients.get(ws);
      const prof = unitId ? profiles.get(unitId) : null;
      return (prof && prof.routeId) || watching.get(ws) || DEFAULT_ROUTE;
    };

    // TIPO: SOS — el chofer desliza el botón de emergencia
    // Llega a su ruta y ADEMÁS a todos los supervisores, aunque estén
    // mirando otra: una emergencia tiene que escalar igual.
    if (msg.type === 'sos') {
      const unitId = clients.get(ws);
      if (!unitId) return;
      // La misma regla que `POST /sos`: lo manda la gente de la combi. Por el
      // socket no se miraba, y Despacho o la gerencia podían dispararle una
      // emergencia a toda la ruta que miraban (barrido 22/9).
      const rolSos = (profiles.get(unitId) || {}).role;
      if (rolSos !== 'driver' && rolSos !== 'collector') return;
      const r = dispararSos(unitId, profiles.get(unitId) || {}, rutaDelEmisor(), msg);
      // Repetido: no suena de nuevo en ningún panel, pero el que lo mandó
      // necesita su eco para saber que llegó (la app lo espera 8 s)
      if (r && r.repetido) {
        const { repetido, ...alerta } = r;
        try { ws.send(JSON.stringify({ type: 'sos_alert', ...alerta, repetido: true })); } catch {}
      }
    }

    // TIPO: sos_tipo — el chofer le pone nombre a la emergencia YA ENVIADA.
    // Deslizar sigue siendo lo primero y lo único obligatorio: la alerta ya
    // salió, ya sonó en Despacho, ya quedó guardada. Esto la califica
    // ("falla mecánica", "accidente", "policía") para que quien moviliza
    // sepa si busca una grúa, una ambulancia o hace otra llamada. Sin
    // elegir, queda como SOS genérico — que es mejor que un menú antes de
    // pedir ayuda.
    if (msg.type === 'sos_tipo') {
      const unitId = clients.get(ws);
      if (!unitId) return;
      marcarTipoDeSos(unitId, msg.sosId, msg.tipo);
    }

    // TIPO: sos_atender — Despacho marca ATENDIDO. Sólo un panel; al que
    // llegó segundo se le dice quién lo atendió.
    if (msg.type === 'sos_atender') {
      const unitId = clients.get(ws);
      if (!unitId || !esPanel(ws)) return;
      const r = atenderSos(unitId, profiles.get(unitId), msg.sosId);
      if (r.ya && r.aviso) ws.send(JSON.stringify(r.aviso));
    }

    // TIPO: chat — mensaje de texto entre choferes de la MISMA ruta
    // Limitamos a 500 caracteres para evitar abuso.
    if (msg.type === 'chat') {
      const unitId = clients.get(ws);
      if (!unitId) return;
      const prof = profiles.get(unitId) || {};
      const routeId = rutaDelEmisor();

      const destino = destinoPrivado(prof, msg, unitId);
      if (!destino) return;
      const { toVehicleId, toPersonId } = destino;
      // Un privado va con la ruta de la combi (o de la persona) de destino (C19)
      const rutaDelMensaje = destino.routeId || routeId;

      const entry = {
        unitId,
        driverName: prof.driverName || 'Conductor',
        vehicleId: prof.vehicleId || null,
        toVehicleId,
        toPersonId,
        routeId: rutaDelMensaje,
        text: String(msg.text || '').slice(0, 500),
        timestamp: horaDeclarada(msg.timestamp),
      };
      const msgId = remember({ kind: 'chat', ...entry });
      const payload = { type: 'chat_msg', role: prof.role || 'driver', msgId, ...entry };
      repartir(routeId, destino, rutaDelMensaje, payload, ws);
      if (toVehicleId || toPersonId) {
        const con = toPersonId ? `persona ${toPersonId}` : toVehicleId;
        console.log(`Privado ${prof.role === 'dispatch' ? 'Despacho → ' + con : con + ' → Despacho'}`);
      }
    }

    // TIPO: voz — nota de voz grabada en el celular
    // Llega como data-URL base64 (webm/opus desde la web, m4a/aac desde
    // Android). Tope ~1,5 MB de audio (unos 60s) para que el broadcast no se
    // vuelva pesado.
    if (msg.type === 'voice') {
      const unitId = clients.get(ws);
      if (!unitId) return;
      const data = medioValido(msg.data, 'data:audio', MAX_AUDIO);
      if (!data) return; // audio inválido o demasiado grande — se descarta
      const prof = profiles.get(unitId) || {};
      const routeId = rutaDelEmisor();

      const destino = destinoPrivado(prof, msg, unitId);
      if (!destino) return;
      const { toVehicleId, toPersonId } = destino;
      // Un privado va con la ruta de la combi (o de la persona) de destino (C19)
      const rutaDelMensaje = destino.routeId || routeId;

      const entry = {
        unitId,
        driverName: prof.driverName || 'Conductor',
        vehicleId: prof.vehicleId || null,
        toVehicleId,
        toPersonId,
        routeId: rutaDelMensaje,
        duration: Math.max(1, Math.min(120, Math.round(msg.duration || 0))),
        data,
        timestamp: horaDeclarada(msg.timestamp),
      };
      const msgId = remember({ kind: 'voice', ...entry });
      const payload = { type: 'voice_msg', role: prof.role || 'driver', msgId, ...entry };
      repartir(routeId, destino, rutaDelMensaje, payload, ws);
    }

    // TIPO: foto — una imagen sacada desde el celular
    //
    // Misma cañería que la voz, con dos diferencias que importan:
    //
    //   - El tope es MÁS CHICO que el del audio, no más grande. Una foto de
    //     celular sale de 3 a 8 MB, y mandarla entera le quema los datos a
    //     toda la ruta: el que la manda paga una vez, los que la reciben
    //     pagan cada uno. El cliente la achica antes de mandarla; este tope
    //     es la red por si algún cliente no lo hace.
    //   - No hay `duration`. Lo que se guarda es el pie de foto, si lo tiene.
    if (msg.type === 'photo') {
      const unitId = clients.get(ws);
      if (!unitId) return;
      const data = medioValido(msg.data, 'data:image', MAX_IMAGEN);
      if (!data) return;
      const prof = profiles.get(unitId) || {};
      const routeId = rutaDelEmisor();

      const destino = destinoPrivado(prof, msg, unitId);
      if (!destino) return;
      const { toVehicleId, toPersonId } = destino;
      // Un privado va con la ruta de la combi (o de la persona) de destino (C19)
      const rutaDelMensaje = destino.routeId || routeId;

      const entry = {
        unitId,
        driverName: prof.driverName || 'Conductor',
        vehicleId: prof.vehicleId || null,
        toVehicleId,
        toPersonId,
        routeId: rutaDelMensaje,
        text: String(msg.text || '').slice(0, 200),   // pie de foto, opcional
        data,
        timestamp: horaDeclarada(msg.timestamp),
      };
      const msgId = remember({ kind: 'photo', ...entry });
      const payload = { type: 'photo_msg', role: prof.role || 'driver', msgId, ...entry };
      repartir(routeId, destino, rutaDelMensaje, payload, ws);
    }
  };
  // Todo el manejo va adentro de un try: un mensaje que reviente en algún
  // rincón (un campo con la forma equivocada que nadie previó) es un mensaje
  // ignorado y una línea en el log, no el servidor de la cooperativa caído.
  ws.on('message', (raw) => {
    try { manejarMensaje(raw); }
    catch (e) { console.error(`Mensaje WebSocket que reventó (se ignora): ${e && e.stack || e}`); }
  });

  // Cuando alguien se desconecta
  ws.on('close', () => {
    const personId = clients.get(ws);
    watching.delete(ws);
    tokenDeSocket.delete(ws);
    if (!personId) return;
    const prof = profiles.get(personId);
    const vehicleId = prof?.vehicleId;
    clients.delete(ws);
    console.log(`Desconectado: ${prof ? prof.driverName : personId}`);
    if (!vehicleId) return;

    const routeId = units.get(vehicleId)?.routeId || prof?.routeId;

    // Se cierra el turno. Si vuelve en los próximos minutos —un túnel, una
    // zona sin señal— se retoma este mismo en vez de abrir otro.
    //
    // Pero NO si la misma persona sigue conectada por otro socket: al cambiar
    // de red el cliente reconecta en segundos, y el socket viejo recién se
    // cierra con el barrido de pings, 30 a 60 s después — cerrándole el
    // turno a alguien que está conectado. Al cobrador y al chofer de la web
    // nada se lo reabría, y el resto del día no contaba (barrido del 22/9).
    let sigueConectado = false;
    for (const [otroWs, otroId] of clients) {
      if (otroId === personId && otroWs !== ws && otroWs.readyState === 1) { sigueConectado = true; break; }
    }
    if (!sigueConectado) cerrarTurno(personId);
    // El que estaba en la puerta con la app abierta y la guardó (el socket se
    // cae con la pantalla apagada) sigue figurando media hora DESDE AHORA: es
    // justo el que arrancó sin salir a ruta. Contaba desde que entró, y si
    // había estado más de media hora en la puerta desaparecía en el acto.
    if (!sigueConectado && enLaPuerta.has(personId)) enLaPuerta.get(personId).ultima = Date.now();

    // ¿Queda alguien más de este vehículo conectado? (chofer + cobrador)
    const otrosDelVehiculo = [];
    for (const [otroWs, otroId] of clients) {
      if (profiles.get(otroId)?.vehicleId === vehicleId && otroWs.readyState === 1) {
        otrosDelVehiculo.push({ ws: otroWs, prof: profiles.get(otroId) });
      }
    }

    // Si el que se fue tenía el mando del GPS, lo toma un chofer que siga
    // conectado; si no queda ninguno, el vehículo deja de reportar.
    //
    // Salvo que el mando por PERSONA siga siendo del que se fue: con la
    // pantalla apagada se le cae el socket pero sigue mandando por HTTP, y
    // pasarle el socket a otro chofer conectado —el relevado de la mañana,
    // con la web abierta en su casa— dejaba dos teléfonos alimentando la
    // misma combi (barrido del 22/9).
    //
    // Y con un mando VIVO, el socket sólo lo hereda la persona que lo tiene:
    // otra pestaña del mismo chofer sí (antes nadie, y su GPS se descartaba
    // mudo para siempre); el socket de un tercero no (antes sí, y el que
    // manejaba por HTTP quedaba sin mando) — repaso de la tanda 9.
    //
    // Y desde la opción B (30/10), tampoco con el mando muerto: otro chofer
    // conectado a esta combi no la está manejando por estar conectado —puede
    // estar en la puerta, o ser el relevado en su casa—. Si de verdad sale,
    // la toma al declarar ruta o al mandar una posición.
    if (gpsOwner.get(vehicleId) === ws) {
      gpsOwner.delete(vehicleId);
      // Sin dueño (salió de ruta), nadie hereda: no hay mando que pasar.
      const dueno = duenoDe.get(vehicleId);
      const heredero = dueno ? dueno.personId : null;
      const relevo = heredero && otrosDelVehiculo.find(o => o.prof.role === 'driver' && clients.get(o.ws) === heredero);
      if (relevo) {
        gpsOwner.set(vehicleId, relevo.ws);
        tomarMando(vehicleId, clients.get(relevo.ws), 'el que tenía el mando se desconectó');
        try { relevo.ws.send(JSON.stringify({ type: 'gps_role', reporting: true })); } catch {}
      }
    }

    // Cuando se va la ÚLTIMA persona del vehículo, la unidad NO se borra: se
    // marca sin señal, igual que si hubiera dejado de mandar GPS con el
    // socket abierto. Los dos casos son el mismo hecho —dejamos de saber
    // dónde está— y este es además el más común de los dos: con la pantalla
    // apagada el celular duerme la radio y la conexión se cae, no se queda
    // abierta y muda.
    //
    // Borrar acá era lo que dejaba sin efecto todo el mecanismo: la de atrás
    // pasaba a medirse contra la que sigue y recibía "apura" hacia una combi
    // que tenía justo adelante.
    //
    // El precio es que un chofer que termina el turno queda tres minutos en
    // gris. Es el precio correcto: desde el servidor, terminar el turno y
    // entrar a un túnel son indistinguibles, y equivocarse hacia "no sé
    // dónde está" es mucho más barato que equivocarse hacia "no existe".
    //
    // Salvo que al teléfono se lo esté oyendo por HTTP: la app nativa manda
    // sus posiciones por `POST /gps` y usa el socket sólo para el chat y el
    // estado, así que con la pantalla apagada el socket se cae y el GPS
    // sigue llegando. Marcarla acá emitía un estado con brechas en null para
    // los vecinos en cada apagado de pantalla, hasta el siguiente POST. Si
    // de verdad se calló, el barrido la marca a los 30 s, como a cualquiera.
    // Ver REVISION-2026-09-08.md, L7.
    if (otrosDelVehiculo.length === 0 && units.has(vehicleId)) {
      const u = units.get(vehicleId);
      const sinOir = Date.now() - (u.oidoEn ?? u.timestamp ?? 0);
      if (!u.sinSenal && sinOir > SIN_SENAL_MS) {
        ponerUnidad(vehicleId, { ...u, sinSenal: true, sinSenalDesde: u.timestamp });
        // Y el corte queda registrado: el barrido sólo abre el hueco al
        // marcar «sin señal», y acá ya venía marcada (REVISION-2026-09-10.md, L6).
        abrirHueco(vehicleId, u);
        scheduleStateBroadcast(routeId, true);
      }
    }
  });

  // El estado y el historial se mandan recién después de un identify
  // válido — una conexión sin autenticar no recibe nada.
});

// El latido de todas las conexiones: un ping cada `WS_PING_MS`, y la que no
// contestó el anterior se termina. Es lo que limpia el socket "medio muerto"
// —ni abierto ni cerrado— que deja un celular al que se le cortó la red sin
// avisar: sin esto, seguía contando como conexión y como dueño del GPS.
const latido = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) { try { ws.terminate(); } catch {} return; }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  });
}, WS_PING_MS);
latido.unref();
wss.on('close', () => clearInterval(latido));

// El SOS, por cualquiera de las dos puertas (WebSocket o `POST /sos`).
// Devuelve la alerta con su id, que es lo que el cliente necesita para
// ponerle nombre después (`sos_tipo`) y para saber que LLEGÓ.
// ─── LA CAJA NEGRA ───────────────────────────────────────────
// El límite que se le mide a esta persona, o 0 si no se le mide nada: la
// cooperativa no la prendió, o ella no aceptó esa casilla del consentimiento (la
// primera versión que la nombra es CAJA_DESDE_VERSION).
const CAJA_DESDE_VERSION = '2026-12-22';
const limiteStmt = db.prepare(`
  SELECT c.limiteKmh FROM users u JOIN companies c ON c.companyId = u.companyId
  WHERE u.unitId = ? AND u.companyId = ? AND c.cajaNegra = 1 AND u.consentimientoCaja = 1 AND u.consentimientoVersion >= '${CAJA_DESDE_VERSION}'`);
function limiteDeCaja(personId, companyId) {
  return (personId && companyId && limiteStmt.get(personId, companyId)?.limiteKmh) || 0;
}
// Con un SOS se congela SIEMPRE, sin esperar a que digan que fue accidente:
// quien acaba de chocar no se pone a elegir una opción.
function congelarPorSos(sosId, companyId, vehicleId, routeId, cuando) {
  try {
    const c = vehicleId ? companyOf(companyId) : null;
    if (!c || !c.cajaNegra) return;
    const id = caja.congelar({ companyId, vehicleId, routeId, sosId, motivo: 'SOS', cuando, por: 'sistema' });
    audit('sistema', 'caja_congelada', vehicleId, `caja ${id} · por un SOS`, routeId, companyId);
  } catch (e) { console.error('Caja negra: no se pudo congelar con el SOS:', e.message); }
}
setInterval(() => {
  try {
    caja.repasar(c => audit('sistema', 'caja_sellada', c.vehicleId, `caja ${c.id} · huella ${c.huella}`, c.routeId, c.companyId));
  } catch (e) { console.error('Caja negra: el repaso falló:', e.message); }
}, 60_000).unref();

function dispararSos(unitId, prof, routeId, { lat, lng, timestamp } = {}) {
  // El MISMO SOS no suena dos veces. La app manda primero por el socket y, si
  // el eco no vuelve en 8 s, por HTTP; la web al revés. Si el primero llegó y
  // se perdió la respuesta, salían dos alarmas, cada una con su ATENDIDO, y
  // el informe contaba dos; y el «NO SALIÓ — REPETÍ» de un HTTP cortado que
  // sí había llegado sumaba un tercero (auditoría 11/11, medido). Mientras
  // la persona tenga uno sin atender de los últimos minutos, volver a
  // deslizar devuelve ESE: la alarma ya está sonando. Atendido el anterior,
  // uno nuevo es una emergencia nueva.
  const previo = sosAbiertoReciente(unitId);
  if (previo) {
    console.log(`🚨 SOS repetido de ${unitId}: es el ${previo.sosId}, que sigue sin atender`);
    return { ...previo, repetido: true };
  }
  console.log(`🚨 SOS de ${unitId} (${routeId})`);
  // La emergencia sale IGUAL aunque el GPS no tenga fijo: lo que no puede
  // pasar es que una coordenada inventada entre al registro —o rompa el
  // `toFixed` de la auditoría dos líneas abajo, que no está en ningún
  // try/catch y se lleva puesto el proceso entero—.
  //
  // Sin posición del que dispara, la de SU COMBI si es de hace menos de un
  // minuto: el cobrador no prende el GPS (lo manda el teléfono del chofer) y
  // su SOS salía sin coordenadas — sin «Ver en mapa» en Despacho y sin
  // posición en el informe (repaso de la tanda 9). Es una posición real, no
  // inventada: la de la combi en la que va.
  if (!coordenadaValida(lat, lng) && prof.vehicleId) {
    const u = units.get(prof.vehicleId);
    if (u && coordenadaValida(u.lat, u.lng) && Date.now() - (u.timestamp || 0) < 60_000) {
      lat = u.lat; lng = u.lng;
    }
  }
  const conPosicion = coordenadaValida(lat, lng);
  const alert = {
    unitId,
    driverName: prof.driverName || 'Conductor',
    vehicleId: prof.vehicleId || null,
    routeId,
    lat: conPosicion ? lat : null,
    lng: conPosicion ? lng : null,
    // La hora del SERVIDOR. Un SOS se manda en vivo, siempre: no hay atraso
    // que respetar. Con la del teléfono, uno con el reloj 20 minutos atrás
    // nacía «viejo», y la ventana de 15 minutos para ponerle el tipo ya
    // estaba cerrada — ni ambulancia ni grúa, nunca (barrido 22/9).
    timestamp: Date.now(),
  };
  // El id viaja en la alerta: es el ancla para que el tipo elegido
  // después (sos_tipo) encuentre este disparo y no otro.
  let sosId = remember({ kind: 'sos', ...alert });
  // Si la base no lo pudo guardar (disco lleno, base de sólo lectura), el SOS
  // sale IGUAL y con un id: uno negativo, de memoria. Sin id no se podía
  // marcar ATENDIDO, no volvía al panel que reconecta y la alarma sonaba
  // para siempre (auditoría 11/11: medido con el disco lleno).
  if (sosId == null) {
    sosId = -(++sosEnMemoriaSeq);
    sosEnMemoria.set(sosId, { id: sosId, ...alert, atendidoPor: null, atendidoEn: null });
    console.error(`🚨 SOS de ${unitId} NO se pudo guardar en la base: queda en memoria (${sosId})`);
  }
  audit(unitId, 'sos', null, alert.lat ? `${alert.lat.toFixed(4)}, ${alert.lng.toFixed(4)}` : null, routeId);
  broadcastToRoute(routeId, { type: 'sos_alert', sosId, ...alert });
  broadcastToSupervisors({ type: 'sos_alert', sosId, ...alert }, routeId);
  congelarPorSos(sosId, prof.companyId || routeOf(routeId)?.companyId, alert.vehicleId, routeId, alert.timestamp);
  return { sosId, ...alert };
}

// Ponerle nombre a una emergencia ya enviada, por cualquiera de las dos
// puertas. Devuelve `{ ok: true, tipo }` o `{ error, status }` — el WebSocket
// tira el error a la basura, como siempre hizo; el HTTP lo contesta.
function marcarTipoDeSos(unitId, sosIdCrudo, tipo) {
  if (!Object.hasOwn(SOS_TIPOS, tipo)) return { status: 400, error: 'Ese tipo de emergencia no existe' };
  const fila = db.prepare(
    "SELECT id, unitId, routeId, vehicleId, timestamp, sosTipo FROM messages WHERE id = ? AND kind = 'sos'")
    .get(Number(sosIdCrudo) || -1);
  if (!fila) return { status: 404, error: 'Esa emergencia no existe' };
  // Solo quien disparó puede calificar SU emergencia. Sin este borde,
  // cualquiera de la ruta podía reescribir la emergencia de otro. El 404 y
  // no un 403: el que pregunta por una ajena no se entera de que existe.
  if (fila.unitId !== unitId) return { status: 404, error: 'Esa emergencia no existe' };
  // Y solo mientras la emergencia está viva. Después es editar historia.
  if (Date.now() - fila.timestamp > SOS_TIPO_VENTANA_MS) {
    return { status: 409, error: 'La emergencia ya se cerró' };
  }
  // El mismo tipo dos veces es una sola cosa: la app manda por el socket y,
  // si el eco no vuelve, repite por HTTP (repaso del 21/9). Se contesta que
  // sí y no se vuelve a avisar a la ruta.
  if (fila.sosTipo === tipo) return { ok: true, sosId: fila.id, tipo };
  db.prepare('UPDATE messages SET sosTipo = ? WHERE id = ?').run(tipo, fila.id);
  console.log(`🚨 SOS de ${unitId}: ${SOS_TIPOS[tipo]}`);
  if (tipo === 'accidente') {
    try {
      const c = db.prepare('SELECT id FROM cajas WHERE sosId = ?').get(fila.id);
      if (c) caja.esAccidente(c.id);
    } catch (e) { console.error('Caja negra:', e.message); }
  }
  const aviso = { type: 'sos_tipo', sosId: fila.id, unitId,
                  vehicleId: fila.vehicleId, routeId: fila.routeId, tipo };
  broadcastToRoute(fila.routeId, aviso);
  broadcastToSupervisors(aviso, fila.routeId);
  return { ok: true, sosId: fila.id, tipo };
}

// ¿Este panel ve esa ruta? El de ruta, la suya; el supervisor y la
// gerencia, las de su empresa.
function panelVeRuta(prof, routeId) {
  if (!prof || (prof.role !== 'dispatch' && prof.role !== 'manager')) return false;
  return prof.routeId ? prof.routeId === routeId : rutaDeEmpresa(routeId, prof.companyId);
}
// Los SOS sin atender que le tocan a un panel, del más viejo al más nuevo
// El SOS sin atender de esta persona de los últimos SOS_REPETIDO_MS, si hay
const SOS_REPETIDO_MS = Number(process.env.SOS_REPETIDO_MS || 10 * 60_000);
function sosAbiertoReciente(unitId) {
  const desde = Date.now() - SOS_REPETIDO_MS;
  for (const f of sosEnMemoria.values()) {
    if (f.unitId === unitId && !f.atendidoEn && f.timestamp > desde) {
      return { sosId: f.id, unitId, driverName: f.driverName, vehicleId: f.vehicleId, routeId: f.routeId,
               lat: f.lat, lng: f.lng, timestamp: f.timestamp };
    }
  }
  try {
    return db.prepare(`SELECT id AS sosId, unitId, driverName, vehicleId, routeId, lat, lng, timestamp
      FROM messages WHERE kind = 'sos' AND unitId = ? AND atendidoEn IS NULL AND timestamp > ?
      ORDER BY id DESC LIMIT 1`).get(unitId, desde) || null;
  } catch (e) { salud.anotarFallaDeBase(e); return null; }
}

// Para el portal de la central: solo cuándo, nunca quién ni dónde
const sosAbiertosDeRutaStmt = db.prepare(
  "SELECT timestamp FROM messages WHERE kind = 'sos' AND routeId = ? AND atendidoEn IS NULL AND timestamp > ? ORDER BY timestamp");

// Los SOS que la base no pudo guardar (ver `dispararSos`): id negativo.
const sosEnMemoria = new Map();
let sosEnMemoriaSeq = 0;
setInterval(() => {
  const corte = Date.now() - SOS_ABIERTO_MS;
  for (const [id, f] of sosEnMemoria) if (f.timestamp < corte) sosEnMemoria.delete(id);
}, 10 * 60_000).unref();
function sosAbiertosDe(prof) {
  let deLaBase = [];
  try {
    deLaBase = db.prepare(`
      SELECT id AS sosId, unitId, driverName, vehicleId, routeId, lat, lng, sosTipo, timestamp
      FROM messages WHERE kind = 'sos' AND atendidoEn IS NULL AND timestamp > ?
      ORDER BY timestamp
    `).all(Date.now() - SOS_ABIERTO_MS);
  } catch (e) { salud.anotarFallaDeBase(e); }
  const enMemoria = [...sosEnMemoria.values()].filter(f => !f.atendidoEn)
    .map(f => ({ sosId: f.id, unitId: f.unitId, driverName: f.driverName, vehicleId: f.vehicleId,
                 routeId: f.routeId, lat: f.lat, lng: f.lng, sosTipo: null, timestamp: f.timestamp }));
  return [...deLaBase, ...enMemoria].sort((a, b) => a.timestamp - b.timestamp)
    .filter(f => panelVeRuta(prof, f.routeId));
}
// A todo panel que ve esa ruta, mire la que mire
function avisarPaneles(routeId, data) {
  const crudo = JSON.stringify(data);
  for (const [c, id] of clients) {
    if (c.readyState === 1 && panelVeRuta(profiles.get(id), routeId)) {
      try { c.send(crudo); } catch {}
    }
  }
}
// Marcar (o desmarcar) un mensaje como EVIDENCIA (PENDIENTES 0.8). Un panel
// que ve esa ruta; con motivo para marcar. Se avisa a los demás paneles.
app.post('/admin/mensajes/:id/evidencia', requireDispatch, (req, res) => {
  const m = db.prepare("SELECT id, kind, routeId, unitId, data, evidencia FROM messages WHERE id = ? AND kind != 'sos'")
    .get(Number(req.params.id) || -1);
  const prof = { role: req.dispatchUser.role, routeId: req.scope, companyId: req.empresa };
  if (!m || !panelVeRuta(prof, m.routeId)) return res.status(404).json({ error: 'Ese mensaje no existe' });
  const marcar = req.body?.marcar !== false;
  const motivo = String(req.body?.motivo ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (marcar) {
    if (motivo.length < 5) return res.status(400).json({ error: 'Escribe por qué es evidencia (al menos 5 letras): queda registrado' });
    if ((m.kind === 'voice' || m.kind === 'photo') && !m.data) {
      return res.status(409).json({ error: `Esa ${m.kind === 'photo' ? 'foto' : 'nota de voz'} ya expiró: no queda qué guardar` });
    }
    if (!m.evidencia) {
      const ya = db.prepare(`SELECT COUNT(*) n FROM messages WHERE evidencia = 1 AND routeId IN (SELECT routeId FROM routes WHERE companyId = ?)`).get(req.empresa).n;
      if (ya >= EVIDENCIA_MAX) return res.status(409).json({ error: `La empresa ya tiene ${ya} mensajes guardados como evidencia (el tope es ${EVIDENCIA_MAX}). Desmarca los que ya no hagan falta` });
    }
    db.prepare('UPDATE messages SET evidencia = 1, evidenciaPor = ?, evidenciaEn = ?, evidenciaMotivo = ? WHERE id = ?')
      .run(req.dispatchUser.unitId, Date.now(), motivo, m.id);
  } else {
    db.prepare('UPDATE messages SET evidencia = NULL, evidenciaPor = NULL, evidenciaEn = NULL, evidenciaMotivo = NULL WHERE id = ?').run(m.id);
  }
  const QUE = { chat: 'un mensaje', voice: 'una nota de voz', photo: 'una foto' };
  audit(req.dispatchUser.unitId, marcar ? 'evidencia_marcada' : 'evidencia_desmarcada', m.unitId,
    `${QUE[m.kind] || 'un mensaje'}${motivo ? ' · ' + motivo : ''}`, m.routeId);
  const u = db.prepare('SELECT name, alias, driverName, unitId FROM users WHERE unitId = ?').get(req.dispatchUser.unitId);
  const aviso = { type: 'evidencia', msgId: m.id, marcada: marcar, por: u ? displayName(u) : req.dispatchUser.unitId,
                  motivo: marcar ? motivo : null, en: Date.now(), routeId: m.routeId };
  avisarPaneles(m.routeId, aviso);
  res.json({ ok: true, ...aviso });
});

// El contenido de una foto o nota de voz que no entró en el historial
// (`aparte`, ver conPresupuesto): Despacho lo pide al tocarla.
app.get('/admin/mensajes/:id/contenido', requireDispatch, (req, res) => {
  const m = db.prepare("SELECT id, kind, routeId, data FROM messages WHERE id = ? AND kind IN ('voice', 'photo')")
    .get(Number(req.params.id) || -1);
  const prof = { role: req.dispatchUser.role, routeId: req.scope, companyId: req.empresa };
  if (!m || !panelVeRuta(prof, m.routeId)) return res.status(404).json({ error: 'Ese mensaje no existe' });
  if (!m.data) return res.status(410).json({ error: `Esa ${m.kind === 'photo' ? 'foto' : 'nota de voz'} ya expiró` });
  res.set('Cache-Control', 'private, max-age=3600');
  res.json({ msgId: m.id, data: m.data });
});

// Despacho marca ATENDIDO: queda en la base, en la Actividad, y se cierra en
// todos los paneles. El segundo que lo marca no lo pisa: se le contesta
// quién lo atendió primero.
function atenderSos(unitId, prof, sosIdCrudo) {
  const idNum = Number(sosIdCrudo);
  if (idNum < 0) return atenderSosEnMemoria(unitId, prof, idNum);
  const fila = db.prepare(
    "SELECT id, unitId, vehicleId, routeId, timestamp, atendidoPor, atendidoEn FROM messages WHERE id = ? AND kind = 'sos'")
    .get(idNum || -1);
  if (!fila || !panelVeRuta(prof, fila.routeId)) return { status: 404, error: 'Esa emergencia no existe' };
  const nombreDe = (id) => {
    const u = id && db.prepare('SELECT name, alias, driverName, unitId FROM users WHERE unitId = ?').get(id);
    return u ? displayName(u) : id;
  };
  if (fila.atendidoEn) {
    return { ok: true, ya: true, aviso: { type: 'sos_atendido', sosId: fila.id, routeId: fila.routeId,
      vehicleId: fila.vehicleId, porId: fila.atendidoPor, por: nombreDe(fila.atendidoPor), en: fila.atendidoEn } };
  }
  const en = Date.now();
  db.prepare('UPDATE messages SET atendidoPor = ?, atendidoEn = ? WHERE id = ? AND atendidoEn IS NULL')
    .run(unitId, en, fila.id);
  const minutos = Math.max(0, Math.round((en - fila.timestamp) / 60_000));
  audit(unitId, 'sos_atendido', fila.unitId, `${fila.vehicleId || ''} · a los ${minutos} min`.replace(/^ · /, ''), fila.routeId);
  const aviso = { type: 'sos_atendido', sosId: fila.id, routeId: fila.routeId, vehicleId: fila.vehicleId,
                  porId: unitId, por: nombreDe(unitId), en };
  avisarPaneles(fila.routeId, aviso);
  avisarAlQuePidio(fila, aviso);
  return { ok: true, aviso };
}
// El de un SOS que la base no pudo guardar: lo mismo, en memoria
function atenderSosEnMemoria(unitId, prof, id) {
  const f = sosEnMemoria.get(id);
  if (!f || !panelVeRuta(prof, f.routeId)) return { status: 404, error: 'Esa emergencia no existe' };
  let por = unitId;
  try {
    const u = db.prepare('SELECT name, alias, driverName, unitId FROM users WHERE unitId = ?').get(unitId);
    if (u) por = displayName(u);
  } catch {}
  if (f.atendidoEn) {
    return { ok: true, ya: true, aviso: { type: 'sos_atendido', sosId: id, routeId: f.routeId,
      vehicleId: f.vehicleId, porId: f.atendidoPor, por: f.atendidoPorNombre || f.atendidoPor, en: f.atendidoEn } };
  }
  f.atendidoPor = unitId; f.atendidoPorNombre = por; f.atendidoEn = Date.now();
  audit(unitId, 'sos_atendido', f.unitId, `${f.vehicleId || ''} · sin guardar en la base`.replace(/^ · /, ''), f.routeId);
  const aviso = { type: 'sos_atendido', sosId: id, routeId: f.routeId, vehicleId: f.vehicleId,
                  porId: unitId, por, en: f.atendidoEn };
  avisarPaneles(f.routeId, aviso);
  avisarAlQuePidio(f, aviso);
  return { ok: true, aviso };
}

// Y al que lo pidió, y a los que van en esa combi (el chofer y el cobrador):
// lo primero que quiere saber el que mandó un SOS es si alguien lo vio
// (31/10). A los demás choferes, nada.
function avisarAlQuePidio(fila, aviso) {
  const crudo = JSON.stringify({ ...aviso, propio: true });
  for (const [c, id] of clients) {
    if (c.readyState !== 1) continue;
    const prof = profiles.get(id);
    if (!prof || (prof.role !== 'driver' && prof.role !== 'collector')) continue;
    if (id === fila.unitId || (fila.vehicleId && prof.vehicleId === fila.vehicleId)) {
      try { c.send(crudo); } catch {}
    }
  }
}
// Al conectar: si el último SOS suyo (o de su combi) de las últimas
// SOS_VISTO_MS ya fue atendido, se le dice. Si sigue abierto, nada.
// Su SOS, o el de su combi SI ÉL IBA ARRIBA en ese momento (el cobrador del
// mismo viaje). Antes alcanzaba con que fuera la misma combi, y el chofer del
// turno siguiente veía «DESPACHO VIO TU SOS» de uno que no pidió. Y con
// índice: sin él recorría la tabla entera de mensajes en cada conexión
// (revisión integral del 04/11).
db.exec("CREATE INDEX IF NOT EXISTS idx_messages_sos ON messages (timestamp) WHERE kind = 'sos'");
function sosVistoAlConectar(unitId, vehicleId) {
  const f = db.prepare(`
    SELECT id, vehicleId, routeId, atendidoPor, atendidoEn FROM messages m
    WHERE kind = 'sos' AND timestamp > @desde
      AND (unitId = @u OR (@v IS NOT NULL AND vehicleId = @v AND EXISTS (
        SELECT 1 FROM shifts s WHERE s.personId = @u AND s.vehicleId = m.vehicleId
          AND s.startedAt <= m.timestamp AND COALESCE(s.endedAt, s.lastSeenAt) >= m.timestamp - 60000)))
    ORDER BY id DESC LIMIT 1
  `).get({ desde: Date.now() - SOS_VISTO_MS, u: unitId, v: vehicleId || null });
  if (!f || !f.atendidoEn) return null;
  const u = db.prepare('SELECT name, alias, driverName, unitId FROM users WHERE unitId = ?').get(f.atendidoPor);
  return { type: 'sos_atendido', sosId: f.id, routeId: f.routeId, vehicleId: f.vehicleId,
           porId: f.atendidoPor, por: u ? displayName(u) : f.atendidoPor, en: f.atendidoEn,
           propio: true, alConectar: true };
}

// El SOS por HTTP: la puerta que sobrevive a la pantalla apagada y al
// socket caído, como la presencia y el tráfico. El escenario real: la
// pantalla estuvo apagada (el socket murió), el chofer desbloquea, el
// reintento está esperando de 3 a 30 s, desliza SOS. Por el socket no salía
// nada y la pantalla decía «ALERTA ENVIADA» (REVISION-2026-09-08.md, A1).
// Chofer o cobrador —el cobrador también puede pedir ayuda—, nunca Despacho.
// La respuesta trae la alerta con su id: es el eco que el socket no va a
// dar, y el ancla para el tipo.
const sosPorHttp = new Map();   // unitId → marcas de tiempo recientes
app.post('/sos', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const user = sessionUser(auth.startsWith('Bearer ') ? auth.slice(7) : null);
  if (!user) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  if (user.role !== 'driver' && user.role !== 'collector') {
    return res.status(403).json({ error: 'El SOS lo manda la gente de la combi' });
  }
  // Un cupo chico: cinco por minuto por persona. Una emergencia real son
  // uno o dos deslizamientos; cien por minuto es un cliente roto o alguien
  // probando, y Despacho no tiene por qué recibirlos.
  const ahora = Date.now();
  const marcas = (sosPorHttp.get(user.unitId) || []).filter(t => ahora - t < 60_000);
  if (marcas.length >= 5) return res.status(429).json({ error: 'Demasiados SOS seguidos' });
  marcas.push(ahora);
  sosPorHttp.set(user.unitId, marcas);
  const prof = profiles.get(user.unitId) || {
    driverName: user.driverName || user.name || 'Conductor', vehicleId: user.vehicleId || null,
  };
  const alert = dispararSos(user.unitId, prof, user.routeId || DEFAULT_ROUTE, req.body || {});
  res.json({ ok: true, ...alert });
});

// Y el TIPO por HTTP, que es la otra mitad de la misma puerta. El escenario
// para el que existe `POST /sos` —socket caído— es exactamente aquel en el
// que «accidente» o «falla mecánica» no salía: `marcarTipoSos` mandaba por
// el socket y devolvía 'sin-conexion', y la app cerraba el diálogo como si
// hubiera salido. Ambulancia o grúa, decidido con la respuesta perdida
// (REVISION-2026-09-10.md, C8).
app.post('/sos/:id/tipo', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const user = sessionUser(auth.startsWith('Bearer ') ? auth.slice(7) : null);
  if (!user) return res.status(401).json({ error: 'Sesión inválida o expirada' });
  if (user.role !== 'driver' && user.role !== 'collector') {
    return res.status(403).json({ error: 'El SOS lo manda la gente de la combi' });
  }
  const r = marcarTipoDeSos(user.unitId, req.params.id, req.body?.tipo);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json({ ok: true, sosId: r.sosId, tipo: r.tipo });
});

// Topes de lo que viaja incrustado en el mensaje, en caracteres del data-URL
// (el base64 infla ~4/3, así que el archivo real es como un 75 % de esto).
//
// La imagen tiene MENOS lugar que el audio, y no es un descuido: una foto de
// celular sale de 3 a 8 MB, y en un canal donde el que manda paga una vez y
// los que reciben pagan cada uno, lo caro es el reparto. El cliente la achica
// antes; esto es la red por si algún cliente no lo hace.
const MAX_AUDIO = 2_000_000;
const MAX_IMAGEN = 1_200_000;

// Y el FORMATO, no sólo el prefijo: `data:image` dejaba pasar un SVG, que
// en un <img> no ejecuta nada pero tampoco es una foto de nadie. Lo que
// mandan las apps: JPEG (la nativa y la web), PNG/WebP por si acaso; audio
// MP4/M4A y 3GPP (la nativa, expo-av), WebM y OGG (la web, MediaRecorder).
// Ver REVISION-2026-09-08.md, P8.
const FORMATOS_DE_MEDIO = {
  'data:image': /^data:image\/(jpeg|jpg|png|webp);base64,/i,
  'data:audio': /^data:audio\/(mp4|m4a|x-m4a|aac|mpeg|mp3|3gpp|3gpp2|webm|ogg|wav|x-wav);(codecs=[^;,]+;)?base64,/i,
};
const medioValido = (data, prefijo, tope) =>
  (typeof data === 'string' && data.length <= tope && FORMATOS_DE_MEDIO[prefijo].test(data)) ? data : null;

// A quién va este mensaje, si es que va a alguien en particular.
//
// La regla: Despacho elige a qué unidad le escribe; una unidad solo puede
// escribirle a Despacho, y eso es su propia conversación. A propósito NO
// existe chofer ↔ chofer en privado — el canal entre choferes es el grupo, y
// abrir mensajería privada entre cientos de personas trae un problema de
// moderación que no queremos.
//
// Está acá afuera porque la usan el texto, la voz y la foto. Eran tres copias
// de la MISMA regla de seguridad, y tres copias es una que se queda atrás:
// alcanza con que un tipo nuevo se olvide de validar el destino para que un
// privado termine en el grupo. Las suites `privado` y `seguridad` la cubren.
//
// Devuelve null cuando hay que descartar el mensaje, o `{ toVehicleId,
// toPersonId }` con null en los dos si es para el grupo. El privado PERSONAL
// (31/10) va aparte del de la combi: Despacho lo pide con `toPerson`, la
// persona con `personal: true` —y es siempre el suyo—.
function destinoPrivado(prof, msg, personId = null) {
  if (prof.role === 'dispatch' || prof.role === 'manager') {
    // Lo que Despacho quiso mandar en privado y no dice a quién se descarta:
    // caía al grupo de toda la ruta
    if (msg.personal === true && !msg.toPerson) return null;
    const persona = idLimpio(msg.toPerson);
    if (persona) {
      // Misma regla que la combi: de su cooperativa, y del Despacho de ruta
      // sólo la gente de su ruta. Una persona de otra empresa no existe. Y
      // sólo choferes y cobradores: Despacho ↔ Despacho no es esto.
      const u = db.prepare('SELECT unitId, role, routeId, companyId FROM users WHERE unitId = ?').get(persona);
      if (!u || (u.companyId || empresaBase()) !== (prof.companyId || empresaBase())) return null;
      if (u.role !== 'driver' && u.role !== 'collector') return null;
      if (prof.routeId && u.routeId !== prof.routeId) return null;
      return { toVehicleId: null, toPersonId: persona, routeId: u.routeId || null };
    }
    const destino = idLimpio(msg.to);
    if (!destino) return { toVehicleId: null, toPersonId: null };
    // La combi tiene que existir Y SER DE SU COOPERATIVA.
    //
    // Sin lo segundo esto era una puerta al otro lado del borde de empresa:
    // el código de vehículo es único en todo el servidor, así que a un
    // Despacho le alcanzaba con acertar el de una combi ajena para
    // escribirle en privado al chofer de otra cooperativa — y le llegaba,
    // porque el reparto solo miraba el vehículo. Medido con dos empresas y
    // un mensaje que cruzó.
    //
    // Una combi de otra empresa se trata igual que una inexistente: el
    // mismo criterio que ya usaba el alta de personas, y por la misma razón
    // (si se distinguieran, este campo sería un buscador de flotas ajenas).
    const veh = vehicleOf(destino);
    if (!veh) return null;
    const suya = prof.companyId || empresaBase();
    if ((veh.companyId || empresaBase()) !== suya) return null;
    // Y el Despacho ATADO a una ruta no escribe fuera de ella: el borde de
    // ruta vale acá igual que en el panel (barrido del 22/9).
    if (prof.routeId && veh.routeId !== prof.routeId) return null;
    // El mensaje se guarda con la ruta DE LA COMBI, no con la que Despacho
    // está mirando. Un privado a una combi de otra ruta quedaba con la ruta
    // del emisor, y el historial del chofer —que se filtra por SU ruta— no lo
    // traía: el mensaje se veía en vivo y desaparecía al reconectar
    // (revisión del 10/9, C19). Desde la pantalla hoy no se puede elegir una
    // combi de otra ruta, pero el borde va en el servidor, que es donde
    // importa.
    return { toVehicleId: destino, toPersonId: null, routeId: veh.routeId || null };
  }
  if (msg.personal === true) {
    if (!personId) return null;
    return { toVehicleId: null, toPersonId: personId, routeId: null };
  }
  if (msg.to || msg.privado) {
    const propio = prof.vehicleId || null;
    if (!propio) return null;
    return { toVehicleId: propio, toPersonId: null, routeId: null };
  }
  return { toVehicleId: null, toPersonId: null, routeId: null };
}

// Reparto del privado PERSONAL: los teléfonos de ESA persona (esté en la
// combi que esté), Despacho mirando su ruta, y el que lo mandó. Ni su
// cobrador ni el que maneje su combi después.
function enviarPrivadoPersona(routeId, personId, payload, emisorWs = null) {
  const crudo = JSON.stringify(payload);
  const mandados = new Set();
  for (const [ws, id] of clients) {
    if (ws.readyState !== 1) continue;
    const prof = profiles.get(id);
    if (!prof) continue;
    const esElla = id === personId;
    // El privado PERSONAL sigue a la persona, no a la ruta que el panel esté
    // mirando: Despacho le escribía a alguien de otra ruta desde Personas y
    // la respuesta no le llegaba nunca —ni al hilo ni a «Privados sin
    // leer»— (revisión previa a la APK). Le llega a todo panel que puede
    // mirar esa ruta: el de esa ruta, y los supervisores de la empresa.
    const esPanelDeLaRuta = (prof.role === 'dispatch' || prof.role === 'manager') &&
      (watching.get(ws) === routeId || (prof.routeId ? prof.routeId === routeId : rutaDeEmpresa(routeId, prof.companyId)));
    if (esElla || esPanelDeLaRuta) {
      try { ws.send(crudo); } catch {}
      mandados.add(ws);
    }
  }
  if (emisorWs && emisorWs.readyState === 1 && !mandados.has(emisorWs)) {
    try { emisorWs.send(crudo); } catch {}
  }
}

// El reparto de cualquier mensaje según su destino
function repartir(routeIdEmisor, destino, rutaDelMensaje, payload, ws) {
  if (destino.toPersonId) enviarPrivadoPersona(rutaDelMensaje, destino.toPersonId, payload, ws);
  else if (destino.toVehicleId) enviarPrivado(rutaDelMensaje, destino.toVehicleId, payload, ws);
  else broadcastToRoute(routeIdEmisor, payload);
}

// Reparto de un mensaje privado: los que van ARRIBA de ese vehículo (chofer y
// cobrador), Despacho mirando esa ruta, y SIEMPRE el que lo mandó. Nadie más
// — ni los otros choferes.
//
// Lo del emisor no es un detalle: el mensaje entra al hilo por el eco del
// servidor, así que sin esto el que escribe no ve lo que escribió. Pasa
// cuando la ruta del mensaje no es la que el emisor está mirando — un
// privado de Despacho a una combi de OTRA ruta, que desde el arreglo de C19
// se guarda y se reparte con la ruta de la combi.
function enviarPrivado(routeId, toVehicleId, payload, emisorWs = null) {
  const crudo = JSON.stringify(payload);
  const mandados = new Set();
  for (const [ws, personId] of clients) {
    if (ws.readyState !== 1) continue;
    const prof = profiles.get(personId);
    if (!prof) continue;
    const esDeEsaCombi = prof.vehicleId === toVehicleId;
    const esDespachoDeLaRuta = (prof.role === 'dispatch' || prof.role === 'manager') && watching.get(ws) === routeId;
    if (esDeEsaCombi || esDespachoDeLaRuta) {
      try { ws.send(crudo); } catch {}
      mandados.add(ws);
    }
  }
  if (emisorWs && emisorWs.readyState === 1 && !mandados.has(emisorWs)) {
    try { emisorWs.send(crudo); } catch {}
  }
}

// El trazado se manda UNA vez (al conectar, al cambiar de ruta o cuando se
// edita), nunca dentro del estado: el estado sale cada 3 s y una ruta de 300
// puntos son ~7 KB — mandarlo ahí sería tirar por la borda el ahorro de datos.
function mensajeGeometria(routeId) {
  const geo = geometriaDe(routeId);
  const dibujar = (t) => (t ? t.puntos.map(p => [p.lat, p.lng]) : []);
  return JSON.stringify({
    type: 'route_geometry',
    routeId,
    tramos: { ida: dibujar(geo && geo.ida), vuelta: dibujar(geo && geo.vuelta) },
    largoM: geo ? Math.round(geo.largoTotalM) : 0,
    // Con qué trazado se está midiendo. Cuando hay un desvío programado, el
    // chofer tiene que poder ver que la línea del mapa cambió a propósito y
    // no pensar que el sistema se equivocó.
    variante: geo ? geo.varianteNombre : null,
  });
}

// ─── CONSTRUIR ESTADO ────────────────────────────────────────
// Toma todas las posiciones y calcula quién va adelante/atrás de quién.
// routeProgress es un número 0-1 que indica qué tan avanzado está en la ruta.
// 0 = terminal sur, 1 = Huancané.

// ─── OBJETIVO DE BRECHA AUTOMÁTICO ───────────────────────────
// La matemática de la rueda: si la vuelta dura 60 minutos y hay 12 unidades
// repartidas, la separación natural entre una y otra es 60/12 = 5 minutos.
// El sistema ya tiene los dos datos (historial de vueltas y unidades en
// ruta), así que puede calcular el objetivo en vez de que se cargue a mano.
//
// Tres cuidados, que son lo que hace la diferencia entre útil y molesto:
//  1. ARRANQUE EN FRÍO: sin vueltas suficientes NO se inventa nada, se usa
//     el valor manual de la ruta.
//  2. QUE NO PARPADEE: el objetivo tiñe los colores del HUD del chofer. Se
//     recalcula como máximo cada minuto y solo se mueve si el cambio es
//     apreciable.
//  3. TOPES: por más raro que venga el historial, el objetivo queda dentro
//     de un rango con sentido para una combi urbana.
const MIN_VUELTAS = 3;          // menos que esto no es un promedio, es una anécdota
const VUELTAS_MUESTRA = 30;     // se miran las últimas, no toda la historia
const RECALCULO_MS = Number(process.env.OBJETIVO_RECALCULO_MS || 60_000);    // cada cuánto se recalcula, como mucho
const CAMBIO_MINIMO = 0.1;      // 6 segundos: menos que esto no se mueve
const OBJETIVO_MIN = 0.5;       // 30 s
const OBJETIVO_MAX = 30;        // 30 min

// { routeId → { min, modo, vueltas, unidades, dia, calculadoEn } }
const objetivoCache = new Map();

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

// Promedio de vuelta en segundos. Primero se busca el del MISMO día de la
// semana (el tráfico de un domingo no es el de un lunes); si ese día todavía
// no juntó vueltas suficientes, se cae al promedio general.
function promedioVuelta(routeId, diaSemana) {
  // Solo las vueltas medidas con el trazado que está midiendo AHORA. Si la
  // ruta cambió de variante, las de la anterior no sirven: una variante más
  // larga tarda más, y mezclarlas da un objetivo que no le sirve a ninguna.
  // Cuando la ruta no tiene geometría, se usan las vueltas sin variante, que
  // son las que se midieron con la estimación del cliente — también entre sí.
  const geo = geometriaDe(routeId);
  const variante = geo ? geo.variantId : null;
  const mismaVariante = variante === null ? 'variantId IS NULL' : 'variantId = @variante';

  // Y solo las vueltas ENTERAS. Una parcial es el pedazo que hizo el que se
  // metió a mitad de ruta: dura una fracción, y promediarla arrastra el
  // objetivo hacia abajo — o sea, exige una brecha más chica de la que la
  // ruta puede sostener, castigando a todos por lo que hizo uno.
  const delDia = db.prepare(`
    SELECT durationSec FROM laps
    WHERE routeId = @routeId AND ${mismaVariante} AND parcial = 0
      AND CAST(strftime('%w', finishedAt / 1000, 'unixepoch', 'localtime') AS INTEGER) = @dia
    ORDER BY finishedAt DESC LIMIT ${VUELTAS_MUESTRA}
  `).all({ routeId, dia: diaSemana, variante });

  if (delDia.length >= MIN_VUELTAS) {
    return { sec: delDia.reduce((a, l) => a + l.durationSec, 0) / delDia.length,
             vueltas: delDia.length, porDia: true };
  }

  const todas = db.prepare(`
    SELECT durationSec FROM laps WHERE routeId = @routeId AND ${mismaVariante} AND parcial = 0
    ORDER BY finishedAt DESC LIMIT ${VUELTAS_MUESTRA}
  `).all({ routeId, variante });

  if (todas.length >= MIN_VUELTAS) {
    return { sec: todas.reduce((a, l) => a + l.durationSec, 0) / todas.length,
             vueltas: todas.length, porDia: false };
  }
  return null;
}

// Cuántos minutos dura la vuelta, para pasar la brecha de «fracción del
// circuito» a minutos. Era `durationMin`, fijado al dar de alta la ruta (50
// por defecto) y que nadie edita, mientras el objetivo automático sale de la
// vuelta MEDIDA: en una ruta de 72 min con 12 combis el objetivo era 6 min y
// doce combis perfectamente repartidas marcaban 4:10 — 0 % de cumplimiento y
// el HUD diciendo que estaban pegadas (auditoría 11/11). Ahora las dos
// cuentas usan la misma vuelta: la medida (las mismas vueltas que el
// objetivo, del día de la semana si hay) y, sin historial, la cargada.
const duracionCache = new Map();   // routeId → { min, en }
function duracionVueltaMin(routeId, ruta = routeOf(routeId)) {
  const cargada = ruta && ruta.durationMin > 0 ? ruta.durationMin : 50;
  const c = duracionCache.get(routeId);
  if (c && Date.now() - c.en < RECALCULO_MS) return c.min;
  let min = cargada;
  try {
    const prom = promedioVuelta(routeId, new Date().getDay());
    if (prom && prom.sec > 0) min = prom.sec / 60;
  } catch (e) { salud.anotarFallaDeBase(e); }
  duracionCache.set(routeId, { min, en: Date.now() });
  return min;
}

// El objetivo vigente de una ruta y de dónde salió, para poder mostrarlo.
function objetivoDe(routeId) {
  const ruta = routeOf(routeId);
  const manual = ruta ? ruta.targetGapMin : 2;
  if (!ruta || !ruta.autoTarget) {
    const fijo = { min: manual, modo: 'manual', motivo: null, vueltas: 0, unidades: 0, dia: null };
    // También se anota: la vara a mano no se mueve sola, pero SE CAMBIA, y
    // una ruta que pasó de 6 a 4 minutos tiene que poder decir cuál regía en
    // cada vuelta igual que una automática. Sólo si la ruta EXISTE: la que
    // no está dada de alta devuelve el valor de fábrica y no tiene historia
    // que llevar (repaso del 21/9).
    if (ruta) anotarObjetivo(routeId, fijo);
    return fijo;
  }

  const previo = objetivoCache.get(routeId);
  if (previo && Date.now() - previo.calculadoEn < RECALCULO_MS) return previo;

  // Las que perdieron señal NO cuentan acá, aunque sigan dibujadas en el
  // mapa. El objetivo es la vuelta dividida por las unidades: contar una de
  // más lo ACHICA, y un objetivo más chico le dice a todos que se peguen más
  // — justo la dirección peligrosa. Si además esa unidad terminó el turno y
  // se fue a su casa, estaríamos apretando a los que quedan por un fantasma.
  // Sin contarla el objetivo queda algo más grande de lo ideal mientras dura
  // el corte, que es el error barato. Vuelve a contar apenas reaparece.
  const unidades = unidadesDeRuta(routeId)
    .filter(u => u.lat !== null && !u.sinSenal &&
                 u.enRuta !== false && u.presencia !== 'ausente').length;
  const diaSemana = new Date().getDay();
  const prom = promedioVuelta(routeId, diaSemana);

  let resultado;
  if (!prom || unidades < 1) {
    // Arranque en frío: el manual manda, y se dice QUÉ falta — no es lo mismo
    // no tener historial que no tener ninguna combi en ruta ahora mismo.
    resultado = {
      min: manual, modo: 'esperando',
      motivo: !prom ? 'vueltas' : 'unidades',
      vueltas: prom ? prom.vueltas : 0,
      unidades, dia: null,
    };
  } else {
    const crudo = (prom.sec / 60) / unidades;
    let min = Math.max(OBJETIVO_MIN, Math.min(OBJETIVO_MAX, crudo));
    min = Math.round(min * 10) / 10;
    // Suavizado: si el valor nuevo casi no cambia, se queda el de antes para
    // que los colores del HUD no bailen
    if (previo && previo.modo === 'auto' && Math.abs(previo.min - min) < CAMBIO_MINIMO) {
      min = previo.min;
    }
    resultado = {
      min, modo: 'auto', motivo: null, vueltas: prom.vueltas, unidades,
      dia: prom.porDia ? DIAS[diaSemana] : null,
    };
  }
  resultado.calculadoEn = Date.now();
  objetivoCache.set(routeId, resultado);
  anotarObjetivo(routeId, resultado);
  return resultado;
}

// Una fila en `objetivo_log` cada vez que la vara CAMBIA, para poder
// preguntar después cuál regía en un momento dado. No una por cálculo: con
// el suavizado y `RECALCULO_MS`, el objetivo automático cambia unas pocas
// veces por día.
const ultimoObjetivoAnotado = new Map();   // routeId → { min, modo }
const PARPADEO_MS = 5 * 60_000;   // ver adentro: un ida y vuelta más corto que esto no es historia
function anotarObjetivo(routeId, o) {
  if (!routeId || !o) return;
  const previo = ultimoObjetivoAnotado.get(routeId);
  if (previo && previo.min === o.min && previo.modo === o.modo) return;
  // La primera vez de este arranque se compara contra lo último guardado,
  // para no escribir una fila igual a la anterior en cada reinicio.
  if (!previo) {
    const ultima = db.prepare(
      'SELECT objetivoMin, modo FROM objetivo_log WHERE routeId = ? ORDER BY cuando DESC, id DESC LIMIT 1').get(routeId);
    if (ultima && ultima.objetivoMin === o.min && ultima.modo === o.modo) {
      ultimoObjetivoAnotado.set(routeId, { min: o.min, modo: o.modo });
      return;
    }
  }
  ultimoObjetivoAnotado.set(routeId, { min: o.min, modo: o.modo });
  // Un PARPADEO no es historia. El suavizado sólo frena cambios chicos en
  // modo automático; un aparato con mala cobertura que entra y sale de «sin
  // señal» mueve la cuenta de unidades cada minuto, y con una sola combi
  // alterna «esperando» y «auto» en cada cálculo: una fila por minuto, sin
  // techo más que la poda por fecha (repaso del 21/9). Si la vara vuelve a
  // lo que era hace menos de `PARPADEO_MS`, la fila del medio se borra en
  // vez de sumar otra: la vuelta que se cerró en ese minuto se lleva la vara
  // de antes, que es la que rigió de verdad.
  const [ultima, anterior] = db.prepare(
    'SELECT id, cuando, objetivoMin, modo FROM objetivo_log WHERE routeId = ? ORDER BY cuando DESC, id DESC LIMIT 2')
    .all(routeId);
  if (ultima && anterior && Date.now() - ultima.cuando < PARPADEO_MS &&
      anterior.objetivoMin === o.min && anterior.modo === o.modo) {
    db.prepare('DELETE FROM objetivo_log WHERE id = ?').run(ultima.id);
    return;
  }
  db.prepare('INSERT INTO objetivo_log (routeId, cuando, objetivoMin, modo) VALUES (?, ?, ?, ?)')
    .run(routeId, Date.now(), o.min, o.modo);
}

// La vara que regía EN UN MOMENTO, en segundos. Es lo que se guarda con cada
// vuelta, y por eso no puede salir de `objetivoDe()` a secas: al vaciar un
// atraso de horas las vueltas se cierran todas juntas y todas se llevaban la
// vara de ahora (revisión del 10/9, L22). Sin historia todavía —una ruta
// recién dada de alta— vale la de ahora, que es lo único que se sabe.
function objetivoSecEn(routeId, cuando) {
  if (!routeId) return null;
  const fila = db.prepare(
    'SELECT objetivoMin FROM objetivo_log WHERE routeId = ? AND cuando <= ? ORDER BY cuando DESC, id DESC LIMIT 1')
    .get(routeId, cuando);
  if (fila) return Math.round(fila.objetivoMin * 60);
  return Math.round(objetivoDe(routeId).min * 60);
}

// El estado es SIEMPRE de una ruta: las unidades de otras rutas no
// aparecen ni entran en el cálculo de brechas. Sin esto, un chofer vería
// "su" brecha contra una combi de otro recorrido.
// Suma una muestra de brecha a la vuelta que la unidad está haciendo ahora.
// Si no hay vuelta abierta (recién conectada) no hay dónde acumular, y se
// descarta: la vuelta a medias no se guarda igual.
function anotarBrecha(vehicleId, minutosAdelante) {
  const st = lapState.get(vehicleId);
  if (!st) return;
  st.brechaSum += minutosAdelante * 60;
  st.brechaCount++;
}

// La cuenta de flota se compila UNA vez y no en cada emisión. Estaba como
// `db.prepare('SELECT COUNT(*)…').get(routeId)` dentro de `buildState`, que
// corre cada 3 s por ruta: compilar la sentencia en cada pasada es trabajo de
// SQLite en el mismo hilo que atiende los `POST /gps`. Con `vehicles(routeId)`
// indexado, la cuenta es un salto por el índice; lo que sobraba era compilar.
const contarFlotaStmt = db.prepare('SELECT COUNT(*) AS c FROM vehicles WHERE routeId = ?');

// `acumular` distingue la emisión con cadencia —que es la que representa el
// paso del tiempo— de las que se arman para contestarle a alguien que se
// acaba de conectar.
function buildState(routeId, acumular) {
  const ruta = routeOf(routeId);
  const all = unidadesDeRuta(routeId)                      // por índice, no barriendo la flota
    .filter(u => u.lat !== null)                           // con GPS
    .sort((a, b) => b.routeProgress - a.routeProgress);    // ordenadas por avance

  // La CADENA de brechas es solo de las confirmadas en ruta. Las que van
  // yendo (declararon y todavía no pisaron el trazado) y las ausentes se
  // dibujan igual —Despacho tiene que verlas— pero no ocupan lugar en la
  // fila: el que pasa cerca de la casa de Ignacio no se mide contra él.
  // Es distinto de sinSenal, que SÍ ocupa su lugar: esa combi está en la
  // calle trabajando y solo se calló; estas dos nunca entraron o se bajaron.
  const enCadena = all.filter(u => u.enRuta !== false && u.presencia !== 'ausente');

  const objetivo = objetivoDe(routeId);
  const ruta2 = routeOf(routeId);
  return {
    routeId,
    // Gestión del desvío: umbral vigente y hasta cuándo está silenciado
    desvio: {
      umbralM: ruta2 ? (ruta2.desvioMaxM || DESVIO_DEFECTO_M) : DESVIO_DEFECTO_M,
      mudoHasta: ruta2 && ruta2.desvioMudoHasta > Date.now() ? ruta2.desvioMudoHasta : null,
    },
    routeName: ruta ? ruta.name : routeId,
    targetGapMin: objetivo.min,
    // De dónde sale ese número, para que el panel lo pueda explicar
    objetivo: {
      modo: objetivo.modo, motivo: objetivo.motivo || null,
      vueltas: objetivo.vueltas, unidades: objetivo.unidades, dia: objetivo.dia,
      manual: ruta ? ruta.targetGapMin : 2,
    },
    units: all,
    gaps: calculateGaps(enCadena, duracionVueltaMin(routeId, ruta), acumular ? anotarBrecha : null),
    // `totalOnRoute` cuenta la cadena: las confirmadas en ruta, incluidas
    // las que perdieron señal (la combi está en la calle igual, y sacarla
    // haría parpadear el "N en ruta" en cada túnel). Las que van yendo y
    // las ausentes van aparte, para que el panel lo diga sin adivinar.
    totalOnRoute: enCadena.length,
    sinSenal: enCadena.filter(u => u.sinSenal).length,
    yendo: all.filter(u => u.presencia === 'ruta' && u.enRuta === false).length,
    ausentes: all.filter(u => u.presencia === 'ausente').length,
    // La FLOTA de la ruta: cuántas combis hay dadas de alta, estén donde
    // estén. Es el denominador del "7 de 9" de la cabecera de Despacho, y
    // hasta ahora no viajaba: el panel podía decir cuántas veía, nunca
    // cuántas faltaban. Que falten dos a las 6 de la mañana es justo el
    // dato que hace levantar el teléfono.
    flota: contarFlotaStmt.get(routeId).c,
    timestamp: Date.now(),
  };
}

// ─── ANOTAR UNA POSICIÓN ─────────────────────────────────────
// Una sola puerta para las posiciones, sin importar por dónde entraron.
// Antes esto vivía adentro del handler del WebSocket, y ahí se descubrió el
// problema: cuando Android manda la app atrás suspende el JavaScript y el
// WebSocket se cae, aunque el servicio de ubicación siga corriendo. La combi
// seguía sabiendo dónde estaba y no tenía por dónde decirlo.
//
// `cuando` es la hora en que se TOMÓ la posición, no la de llegada. Por
// WebSocket son casi lo mismo; por HTTP puede venir un atraso entero después
// de un túnel, y usar la hora de llegada haría que la unidad se
// teletransporte y que las vueltas se midan mal.
function anotarPosicion(vehicleId, personId, prof, pos, cuando = Date.now()) {
  const unit = units.get(vehicleId) || {};
  // La de la COMBI si la unidad todavía no está en el mapa (repaso de la tanda 9)
  const routeId = unit.routeId || rutaDeLaCombi(vehicleId, prof.routeId);

  // El progreso lo calcula EL SERVIDOR, que es donde vive la geometría: así
  // cargar o corregir el recorrido tiene efecto al instante, sin actualizar
  // la app de nadie. Si la ruta todavía no tiene trazado, se usa el que
  // estima el cliente (proyección lineal, como antes).
  // Hacia dónde venía yendo: es lo que desempata entre ida y vuelta cuando
  // las dos pasan por la misma calle en sentidos opuestos.
  const rumboReal = (unit.lat != null && unit.lng != null &&
                     metrosEntre(unit.lat, unit.lng, pos.lat, pos.lng) > 8)
    ? Math.atan2(
        (pos.lng - unit.lng) * METROS_POR_GRADO * Math.cos(unit.lat * Math.PI / 180),
        (pos.lat - unit.lat) * METROS_POR_GRADO
      ) * 180 / Math.PI
    : (unit.rumbo ?? null);

  const proy = proyectarEnRuta(routeId, pos.lat, pos.lng, {
    tramo: unit.tramo || null, rumbo: rumboReal,
  });
  const progreso = proy ? proy.progreso : (pos.routeProgress || 0);

  // La confirmación de presencia: declaró "en ruta" y esta posición cayó
  // SOBRE el trazado (a `ENTRADA_M`, no al umbral del desvío) → entra a la
  // cadena. Una vez adentro se queda: el desvío sostenido ya tiene su propia
  // alarma, y desconfirmar por cada semáforo haría bailar las brechas.
  const decl = presencias.get(vehicleId) || null;
  let enRuta = decl ? decl.enRuta : true;
  if (decl && decl.estado === 'ruta' && !enRuta) {
    // Sin geometría cargada no hay contra qué confirmar: vale la palabra.
    if (!proy || proy.desvioM <= ENTRADA_M) {
      enRuta = true;
      decl.enRuta = true;
      decl.tocadaEn = Date.now();
      // POR DÓNDE entró. La confirmación sólo exige pisar el trazado, y el
      // trazado son 20 km: pisarlo en el paradero inicial y pisarlo a mitad
      // de ruta son la misma cuenta y hasta ahora daban el mismo resultado.
      // El progreso del circuito en este instante es lo único que los separa,
      // y es un número que ya está calculado — sólo faltaba mirarlo.
      //
      // Pero "entró por el medio" y "venía de más atrás y estuvo sin señal"
      // se ven EXACTAMENTE IGUAL desde acá, y confundirlos es lo caro: el
      // olvido a los 3 minutos desconfirma, y una zona muerta de más de tres
      // minutos —un cerro, un sótano, el celular sin batería un rato— haría
      // que al reaparecer el chofer quede acusado en la auditoría de algo
      // que no hizo. Una acusación automática y falsa es peor que no tener
      // la detección: se descubre discutiendo con un chofer que tiene razón.
      //
      // Por eso la reaparición dentro de la ventana NO es una entrada: es la
      // misma corrida, cortada. La vuelta que salga sigue siendo parcial —no
      // se la midió entera, y eso es un hecho aritmético— pero no se audita
      // a nadie ni se lo marca en el mapa.
      const perdidaEn = decl.perdidaEn || null;
      const reanuda = !!perdidaEn && (cuando - perdidaEn) <= REANUDA_MS;
      // Y si el servidor acaba de arrancar, la memoria es la que se perdió,
      // no la combi: venía trabajando desde antes del reinicio.
      const arranqueReciente = (Date.now() - ARRANQUE_EN) <= ARRANQUE_GRACIA_MS;
      const porElMedio = !!(proy && proy.progreso > VUELTA_DESDE_INICIO);
      decl.entroEn = proy ? proy.progreso : null;
      decl.entradaTardia = !reanuda && !arranqueReciente && porElMedio;
      decl.entroA = cuando;
      decl.perdidaEn = null;
      if (decl.entradaTardia) {
        // Queda en la auditoría, que es donde se puede contestar "¿cuántas
        // veces esta semana?" sin haber estado mirando la pantalla en el
        // momento. Al chofer no se le dice nada: mismo criterio que el
        // desvío — puede tener un motivo, y esto es gestión, no alarma.
        console.log(`Entrada tardía: ${vehicleId} entró a la ruta al ` +
          `${Math.round(proy.progreso * 100)} % del circuito, no desde el inicio`);
        audit('sistema', 'entrada_tardia', vehicleId,
          `entró al ${Math.round(proy.progreso * 100)} % del circuito`, routeId);
      } else if (reanuda) {
        console.log(`Presencia: ${vehicleId} volvió tras ${Math.round((cuando - perdidaEn) / 1000)} s ` +
          `sin señal — reanuda la corrida, no es una entrada`);
      } else if (arranqueReciente && porElMedio) {
        console.log(`Presencia: ${vehicleId} confirmó al ${Math.round(proy.progreso * 100)} % del circuito ` +
          `con el servidor recién arrancado (hace ${Math.round((Date.now() - ARRANQUE_EN) / 1000)} s) — ` +
          `venía de antes del reinicio, no se juzga`);
      } else {
        console.log(`Presencia: ${vehicleId} pisó el trazado — entra a la cadena de brechas`);
      }
    }
  }

  // ¿Esta posición dice dónde está la unidad AHORA, o es atraso que la app
  // está vaciando? El gris de "sin señal" se limpia solo con una fresca: la
  // cola de un corte llega con posiciones de hace minutos, y limpiarlo con
  // esas dibujaba en color firme una unidad que en realidad no se sabe
  // dónde está — y el barrido lo volvía a marcar 10 s después, en bucle.
  //
  // Descontando lo que atrase el reloj del teléfono (server/reloj.js): un
  // Android con la hora dos minutos atrás manda perfecto y ninguna posición
  // pasaba por fresca — gris el turno entero por un reloj.
  const sesgoReloj = reloj.sesgoDe(vehicleId);
  const fresca = Date.now() - cuando - sesgoReloj <= SIN_SENAL_MS;

  // En la cadena: confirmada en ruta y no ausente. Es lo que deciden la
  // parada y el desvío — al que va yendo o está ausente no se lo juzga.
  const activa = enRuta && (!decl || decl.estado === 'ruta');

  // GPS impreciso (T11): el aparato dice con cuántos metros de error dio la
  // posición. Con más de PRECISION_MAX_M la posición no dice dónde está la
  // combi —está en un círculo de 300 m— y juzgar desvío o parada con eso
  // inventa salidas y paradas que no pasaron. Se la deja pasar al mapa (es
  // lo mejor que se sabe) pero no se la juzga: el desvío y la parada se
  // quedan como estaban. Sin `precision` (APK viejo) no hay con qué dudar.
  // Con histéresis: entra a más de PRECISION_MAX_M y sale recién por debajo
  // del 60 %, para que un teléfono que oscila en 95/110 m no abra y cierre
  // un episodio por posición. Y la anotación, una por minuto como mucho,
  // como el salto (REVISION-2026-09-10.md, L5).
  const imprecisa = pos.precision != null &&
    (pos.precision > PRECISION_MAX_M || (!!unit.gpsImpreciso && pos.precision > PRECISION_MAX_M * 0.6));
  if (imprecisa && !unit.gpsImpreciso && (ultimaImprecisaAnotada.get(vehicleId) || 0) < cuando - 60_000) {
    ultimaImprecisaAnotada.set(vehicleId, cuando);
    console.log(`GPS impreciso: ${vehicleId} manda posiciones con ${pos.precision} m de error — no se juzga desvío ni parada`);
    anotarAnomalia(vehicleId, routeId, prof.companyId, 'gps_impreciso',
      { valor: pos.precision, detalle: `${pos.precision} m de error declarado`, lat: pos.lat, lng: pos.lng, cuando });
  }

  // ¿Se salió del recorrido? Solo cuenta si se sostiene (ver arriba), y
  // sólo a las de la cadena, con la hora de la posición.
  // El atajo de la imprecisión vale SÓLO con la unidad en la cadena: fuera
  // de ella son los evaluadores los que cierran el episodio abierto y apagan
  // el aviso de tráfico, y saltearlos dejaba el desvío y la parada abiertos
  // mientras el aparato siguiera impreciso (REVISION-2026-09-10.md, L4).
  const sinJuzgar = activa && imprecisa;
  const desvio = sinJuzgar ? (desvios.get(vehicleId) || null)
    : evaluarDesvio(vehicleId, routeId, proy ? proy.desvioM : null, cuando, activa);

  // La parada sostenida y la palabra del chofer, con esta posición. Sólo
  // se mide a las confirmadas en ruta: el que va yendo o está ausente puede
  // estar parado todo lo que quiera.
  const parada = sinJuzgar
    ? (() => { const e = detectorParadas.estadoDe(vehicleId); return { parado: !!e.parado, desde: e.parado ? e.desde : null }; })()
    : evaluarParada(vehicleId, routeId, prof.companyId || null, pos, proy, cuando, activa,
                    !!(desvio && desvio.fuera), decl ? decl.estado : null);
  const traf = traficos.get(vehicleId) || null;

  // GPS simulado: Android marcó esta posición como salida de una app de
  // «ubicación simulada». No se descarta —sería esconderle a Despacho justo
  // lo que tiene que ver— pero queda en la unidad y en la auditoría, una vez
  // por episodio. Ver TRUCOS-2026-09-10.md.
  const simulado = pos.simulado === true;
  if (simulado && !unit.gpsSimulado) {
    console.warn(`GPS simulado: ${vehicleId} manda posiciones marcadas como falsas por Android`);
    audit('sistema', 'gps_simulado', vehicleId, 'Android marcó la posición como simulada (fake GPS)', routeId);
    anotarAnomalia(vehicleId, routeId, prof.companyId, 'gps_simulado', { lat: pos.lat, lng: pos.lng, cuando });
  }

  // ── Señal y presencia (TRUCOS-2026-09-10.md) ──
  // El salto imposible: más de 120 km/h entre dos posiciones seguidas de la
  // misma unidad. Es dos teléfonos con la misma cuenta (T8), un GPS que
  // inventa (T2 sin flag) o uno muy impreciso (T11). Una anotación por
  // minuto como mucho.
  if (unit.lat != null && typeof unit.timestamp === 'number' && cuando > unit.timestamp) {
    const dtSec = (cuando - unit.timestamp) / 1000;
    // Con la precisión declarada descontada: un GPS que rebota 67 m en 2 s
    // daba 120 km/h y se anotaba en ámbar contra un chofer honesto
    // (auditoría 11/11). Lo que cabe dentro del error de las dos lecturas no
    // es movimiento. Y con menos de 5 s entre lecturas, cualquier rebote es
    // una velocidad enorme: no se juzga.
    if (dtSec >= 5) {
      const errorM = (Number(unit.precisionM) || 0) + (Number(pos.precision) || 0);
      const kmh = Math.max(0, metrosEntre(unit.lat, unit.lng, pos.lat, pos.lng) - errorM) / dtSec * 3.6;
      if (kmh > SALTO_KMH && (ultimoSaltoAnotado.get(vehicleId) || 0) < cuando - 60_000) {
        ultimoSaltoAnotado.set(vehicleId, cuando);
        console.log(`Salto imposible: ${vehicleId} de ${unit.lat.toFixed(5)},${unit.lng.toFixed(5)} (${fechaHora(unit.timestamp)}) ` +
          `a ${pos.lat.toFixed(5)},${pos.lng.toFixed(5)} (${fechaHora(cuando)}): ${Math.round(kmh)} km/h en ${Math.round(dtSec)} s`);
        anotarAnomalia(vehicleId, routeId, prof.companyId, 'salto',
          { valor: Math.round(kmh), detalle: `${Math.round(kmh)} km/h en ${Math.round(dtSec)} s`, lat: pos.lat, lng: pos.lng, cuando });
      }
    }
  }
  // El GPS que inventa sin el flag (T2, segundo paso): server/farsa.js mira
  // las últimas doce posiciones y dice si tienen la firma de un simulador —
  // velocidad que no varía, clavado en el trazado, velocidad reportada que
  // no cuadra—. Sospecha con motivo, una anotación por episodio; la unidad
  // sigue en el mapa con la marca. Las imprecisas no entran: su velocidad
  // implícita es ruido y no dice nada.
  let sospecha = unit.gpsSospechoso || null;
  if (!imprecisa) {
    const f = farsa.posicion(vehicleId, { cuando, lat: pos.lat, lng: pos.lng, speed: pos.speed || 0, desvioM: proy ? proy.desvioM : null });
    sospecha = f.motivo;
    if (f.cambio === 'empezo') {
      console.warn(`GPS sospechoso: ${vehicleId} — ${MOTIVO_FARSA[f.motivo] || f.motivo}`);
      audit('sistema', 'gps_sospechoso', vehicleId, MOTIVO_FARSA[f.motivo] || f.motivo, routeId);
      anotarAnomalia(vehicleId, routeId, prof.companyId, 'gps_sospechoso',
        { detalle: MOTIVO_FARSA[f.motivo] || f.motivo, lat: pos.lat, lng: pos.lng, cuando });
    } else if (f.cambio === 'termino') {
      console.log(`GPS sospechoso: ${vehicleId} volvió a parecer de verdad`);
    }
  }
  // La caja negra, sólo si la cooperativa la prendió Y esta persona firmó el
  // consentimiento que la explica. Nunca puede frenar la posición.
  try {
    const limite = limiteDeCaja(personId, prof.companyId);
    if (limite) {
      const geo = proy ? geometriaDe(routeId) : null;
      caja.posicion({ vehicleId, personId, routeId, companyId: prof.companyId, limite, cuando, lat: pos.lat, lng: pos.lng,
        kmh: pos.speed, precision: pos.precision, dudosa: simulado || !!sospecha,
        recorridoM: proy && proy.desvioM <= DESVIO_DEFECTO_M ? proy.recorridoM : NaN, largoM: geo ? Math.round(geo.largoTotalM) : null });
    }
  } catch (e) { console.error('Caja negra: no se pudo guardar la posición:', e.message); }
  // Cuánto tarda la ruta en este pedazo, a esta hora: sumas sin combi ni
  // persona (ritmo.js). El terminal, el desvío, lo impreciso y lo sospechoso
  // no se miden.
  {
    const geo = proy ? geometriaDe(routeId) : null;
    ritmo.posicion(vehicleId, !geo ? { cortar: true } : {
      routeId, variantId: geo.variantId, largoM: Math.round(geo.largoTotalM), cuando, recorridoM: proy.recorridoM,
      cortar: !activa || imprecisa || simulado || !!sospecha || !!(desvio && desvio.fuera) || proy.desvioM > DESVIO_DEFECTO_M
        || proy.progresoTramo < EXTREMO_TRAMO || proy.progresoTramo > 1 - EXTREMO_TRAMO,
    });
  }
  // El hueco de señal se cierra con la primera posición FRESCA; las
  // posiciones DEL corte que llegan después (la cola de la app) se cuentan:
  // dicen que fue la red y no el teléfono apagado.
  //
  // «Fresca» no alcanza para cerrarlo: una posición tomada ANTES de que el
  // corte se declarara, y que recién llega, también es de la cola. Sin esto,
  // un corte de 35 o 40 s se cerraba con ella, quedaba de diez segundos y sin
  // datos recuperados: justo los de una calle sin cobertura se anotaban como
  // teléfono apagado (28/12). Lo cierra la siguiente.
  {
    const h = huecosAbiertos.get(vehicleId);
    if (h) {
      const delCorte = cuando > h.startedAt && cuando + sesgoReloj < (h.abiertoEn || 0);
      if (fresca && !delCorte) cerrarHueco(vehicleId, 'volvio', { cuando, lat: pos.lat, lng: pos.lng, progreso });
      else if (cuando > h.startedAt) db.prepare('UPDATE huecos SET recuperadas = recuperadas + 1 WHERE id = ?').run(h.id);
    }
  }
  // Ausente y en marcha sobre el trazado, sostenido: el que se olvidó de
  // volver (casi siempre) o el que no quiere que lo midan (a veces). El vigía
  // de la app lo devuelve a ruta solo; esto anota al que igual siguió así.
  if (decl && decl.estado === 'ausente' && proy && (pos.speed || 0) > AUSENTE_MARCHA_KMH &&
      proy.desvioM <= ((routeOf(routeId) || {}).desvioMaxM || DESVIO_DEFECTO_M)) {
    const e = ausenteEnMarcha.get(vehicleId) || { desde: cuando, anotado: false };
    if (!ausenteEnMarcha.has(vehicleId)) ausenteEnMarcha.set(vehicleId, e);
    if (!e.anotado && cuando - e.desde >= AUSENTE_MARCHA_MS) {
      e.anotado = true;
      anotarAnomalia(vehicleId, routeId, prof.companyId, 'ausente_en_marcha',
        { valor: Math.round((cuando - e.desde) / 1000), detalle: 'ausente, moviéndose sobre el trazado', lat: pos.lat, lng: pos.lng, cuando });
    }
  } else if (ausenteEnMarcha.has(vehicleId)) {
    // CUALQUIER posición que no cumpla lo de arriba reinicia la ventana, no
    // sólo la que frena o la que deja de estar ausente. Antes la unidad que
    // se salía del trazado —o la de una ruta sin trazado cargado, donde no
    // hay `proy`— no entraba ni al `if` ni al `else if`, así que `e.desde`
    // se conservaba: al volver podía superar `AUSENTE_MARCHA_MS` de una sin
    // haberse sostenido nunca (revisión del 10/9, L18). Lo que se anota es
    // «ausente y en marcha SOBRE EL TRAZADO, sostenido»; si deja de verse,
    // deja de estar sostenido.
    ausenteEnMarcha.delete(vehicleId);
  }

  ponerUnidad(vehicleId, {
    ...unit,
    unitId: vehicleId,
    // El nombre y el rótulo los ponía sólo el `identify` del WS: la unidad
    // que renacía por HTTP tras un reinicio quedaba sin chofer todo el turno
    // (REVISION-2026-09-10.md, C11).
    driverName: unit.driverName ?? prof.driverName ?? vehicleId,
    choferId: unit.choferId ?? personId ?? null,
    label: unit.label ?? (vehicleOf(vehicleId)?.label || null),
    routeId,
    lat: pos.lat,
    lng: pos.lng,
    speed: pos.speed || 0,
    routeProgress: progreso,
    // En qué tramo del circuito va y cuánto lleva de ese tramo
    tramo: proy ? proy.tramo : null,
    progresoTramo: proy ? proy.progresoTramo : null,
    rumbo: rumboReal,
    // A cuántos metros del trazado va. null si la ruta no tiene geometría.
    desvioM: proy ? Math.round(proy.desvioM) : null,
    // Va por afuera del recorrido, sostenido. Viaja como un booleano dentro
    // del estado que ya se emite: no hace falta mensaje aparte.
    fueraDeRuta: !!(desvio && desvio.fuera),
    fueraDesde: desvio && desvio.fuera ? desvio.desde : null,
    // Lleva N minutos sin avanzar por la ruta (lo mide el servidor), y si el
    // chofer avisó tráfico (lo dijo él). Los dos con su hora, para que las
    // pantallas digan "hace 6 min" en vez de un booleano mudo.
    parado: parada.parado,
    paradoDesde: parada.desde,
    trafico: !!traf,
    traficoDesde: traf ? traf.desde : null,
    // La última posición vino marcada como simulada (fake GPS)
    gpsSimulado: simulado,
    // Las últimas doce tienen la firma de un simulador: el motivo, o null
    gpsSospechoso: sospecha,
    // Cuántos metros de error declaró el aparato (null si el APK no lo
    // manda), y si son más de los que se aceptan para juzgar
    precisionM: pos.precision ?? null,
    gpsImpreciso: imprecisa,
    // Volvió la señal (si la posición es de ahora). Se limpia explícitamente
    // porque el spread de arriba arrastra el `sinSenal` de la vuelta
    // anterior, y una unidad que reapareció seguiría en gris para siempre.
    sinSenal: fresca ? false : (unit.sinSenal || false),
    sinSenalDesde: fresca ? null : (unit.sinSenalDesde ?? null),
    // Cuánto atrasa el reloj del teléfono, si se pudo estimar. Despacho lo
    // puede decir en vez de mostrar una posición «de hace 2 min» que es de
    // ahora.
    relojAtrasadoS: Math.round(sesgoReloj / 1000),
    // La presencia declarada y si ya está confirmada sobre el trazado.
    // Sin declaración: 'ruta' confirmada, como fue siempre.
    presencia: decl ? decl.estado : 'ruta',
    enRuta,
    // Por dónde entró a la ruta, para que Despacho lo vea EN EL MOMENTO y no
    // al día siguiente en un informe. `null` cuando no hubo declaración
    // (clientes viejos) o cuando la ruta no tiene trazado cargado.
    entroEn: decl && decl.entroEn !== undefined ? decl.entroEn : null,
    entradaTardia: !!(decl && decl.entradaTardia),
    timestamp: cuando,
    // La última vez que se OYÓ al teléfono — no confundir con `timestamp`,
    // que es de la POSICIÓN. El olvido juzga por esta: al que está vaciando
    // atraso se lo oye perfectamente.
    oidoEn: Date.now(),
  });

  // Detección de vuelta completa a partir del progreso (del vehículo).
  // SOLO para las confirmadas en ruta: el viaje de la casa a la ruta no es
  // una vuelta, y el almuerzo estacionado cerca del terminal tampoco.
  if (enRuta && (!decl || decl.estado === 'ruta')) {
    trackLap(vehicleId, routeId, progreso, pos.speed || 0, cuando);
    // Y las medias vueltas, que es lo que queda cuando el circuito entero no
    // se completa. Necesita la proyección —el tramo sale de la geometría—,
    // así que en una ruta sin trazado no cuenta nada.
    trackTramo(vehicleId, routeId, proy, cuando);
  }

  // Y que la persona sigue arriba, para poder cerrar bien el turno si el
  // servidor se reinicia
  marcarVivo(personId);

  // Solo se recalcula y emite el estado de SU ruta
  scheduleStateBroadcast(routeId);
  return routeId;
}

// ─── CALCULAR GAPS ───────────────────────────────────────────
// Dado el orden en la ruta, calcula cuántos minutos separa cada par de
// unidades. La fórmula es una aproximación: diferencia de progreso por la
// duración del recorrido, que cada ruta define por su cuenta.

// `anotar` es opcional y recibe (vehicleId, minutosHastaElDeAdelante). Sirve
// para ir juntando la brecha promedio de la vuelta en curso. Se pasa SOLO en
// la emisión de estado con cadencia, no cada vez que alguien se conecta: si
// no, una ruta con veinte choferes reconectando ensuciaría el promedio.
//
// LA CADENA ES POR TRAMO. La ruta no es un circuito: es una ida y un retorno,
// y una combi se mide sólo contra las de SU tramo. La lista viene ordenada
// por progreso del circuito entero, así que las de la ida y las de la vuelta
// quedan contiguas; el vecino de otro tramo no es un vecino. Sin esto, la
// última de la ida se medía contra la primera de la vuelta —que va para el
// otro lado— y la recién salida contra la que está por llegar al terminal
// (48 min de «apura» con 12 unidades en la calle). La vuelta entera sigue
// existiendo como métrica (`laps`, objetivo automático); lo que no existe es
// la brecha a través del terminal. Decisión del 8/9, REVISION-2026-09-08.md,
// L1. Una ruta sin trazado no tiene tramos y sigue siendo una sola fila.
function mismoTramo(a, b) {
  return !a.tramo || !b.tramo || a.tramo === b.tramo;
}

function calculateGaps(sortedUnits, durationMin, anotar) {
  const gaps = {};
  for (let i = 0; i < sortedUnits.length; i++) {
    const current = sortedUnits[i];
    const vecinaAdelante = sortedUnits[i - 1]; // más progreso
    const vecinaAtras = sortedUnits[i + 1];    // menos progreso
    // Sólo cuenta si va por el mismo tramo
    const ahead = vecinaAdelante && mismoTramo(vecinaAdelante, current) ? vecinaAdelante : null;
    const behind = vecinaAtras && mismoTramo(vecinaAtras, current) ? vecinaAtras : null;

    // Una unidad sin señal SIGUE OCUPANDO SU LUGAR en la fila, pero su
    // posición es vieja y no se puede medir contra ella. Las dos cosas
    // importan y por eso no alcanza con sacarla del arreglo:
    //   - si se la saca, el de atrás se mide contra la que sigue, ve el
    //     doble de brecha y recibe "apura" hacia una combi que no ve;
    //   - si se la mide igual, el número es de hace minutos y miente.
    // Queda `aheadUnit` con nombre y `toAhead` en null: hay alguien
    // adelante, no sabemos a cuánto. Es un estado distinto de "no hay nadie",
    // donde las dos cosas van en null.
    //
    // Y la PROPIA unidad sin señal tampoco tiene brecha: su posición es la de
    // hace minutos, así que contra quien sea el número miente igual. Despacho
    // mostraba «SIN SEÑAL DESDE…» con dos brechas en rojo debajo (recorrido
    // del 28/10).
    const gapToAhead = ahead && !ahead.sinSenal && !current.sinSenal
      ? (ahead.routeProgress - current.routeProgress) * durationMin
      : null;

    // El número crudo se queda en el servidor. Mandarlo en el estado sería
    // ~18 bytes por unidad cada 3 segundos: con 20 unidades, varios MB de
    // datos móviles por turno y por celular para algo que el cliente no usa.
    // Y la unidad SIN señal no acumula: su posición está congelada y la
    // brecha «crece» sola mientras el de adelante se mueve — 3 min de corte
    // eran ~60 muestras falsas en el promedio (REVISION-2026-09-10.md, L8).
    if (anotar && gapToAhead !== null && !current.sinSenal) anotar(current.unitId, gapToAhead);

    const gapToBehind = behind && !behind.sinSenal && !current.sinSenal
      ? (current.routeProgress - behind.routeProgress) * durationMin
      : null;

    gaps[current.unitId] = {
      toAhead: gapToAhead !== null ? formatMinutes(gapToAhead) : null,
      toBehind: gapToBehind !== null ? formatMinutes(gapToBehind) : null,
      aheadUnit: ahead?.unitId || null,
      behindUnit: behind?.unitId || null,
      // Por qué el tiempo viene vacío teniendo a alguien al lado. Sin esto,
      // la pantalla no puede distinguir "no hay nadie" de "hay alguien y no
      // sabemos dónde", que para el chofer son cosas muy distintas.
      aheadSinSenal: !!(ahead && ahead.sinSenal),
      behindSinSenal: !!(behind && behind.sinSenal),
      // Y si el vecino está trabado: parada sostenida o aviso del chofer.
      // Con su hora, para decir "hace 6 min"; `confirmado` distingue la
      // palabra del chofer del hecho medido. Al de atrás, esto le cambia la
      // instrucción: no se apura hacia un embotellamiento.
      // Del vecino sin señal no se afirma nada: su «parado» es de hace tres
      // minutos, igual que su posición (L10).
      aheadEnTrafico: !!(ahead && !ahead.sinSenal && (ahead.trafico || ahead.parado)),
      aheadTraficoDesde: ahead && !ahead.sinSenal ? (ahead.trafico ? ahead.traficoDesde : ahead.parado ? ahead.paradoDesde : null) : null,
      aheadTraficoConfirmado: !!(ahead && !ahead.sinSenal && ahead.trafico),
      behindEnTrafico: !!(behind && !behind.sinSenal && (behind.trafico || behind.parado)),
      behindTraficoDesde: behind && !behind.sinSenal ? (behind.trafico ? behind.traficoDesde : behind.parado ? behind.paradoDesde : null) : null,
      behindTraficoConfirmado: !!(behind && !behind.sinSenal && behind.trafico),
    };
  }
  return gaps;
}

// Convierte 2.25 minutos → "02:15"
function formatMinutes(mins) {
  // Se redondea a segundos ANTES de partir en minutos y segundos. Al revés
  // —que es como estaba— 2,999 min daba m=2 y s=redondeo(59,94)=60, o sea
  // "02:60": una hora que no existe, en el dígito gigante del chofer. Pasa
  // en el 0,8 % de los valores, que con la brecha actualizándose cada 3 s
  // son varias veces por turno.
  const total = Math.round(mins * 60);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ─── BROADCAST ───────────────────────────────────────────────
// Qué ruta está mirando cada conexión. Un chofer mira la suya siempre; un
// supervisor puede cambiarla desde el panel (mensaje 'watch').
const watching = new Map();   // websocket → routeId

function esSupervisor(ws) {
  const unitId = clients.get(ws);
  const prof = unitId ? profiles.get(unitId) : null;
  return !!prof && (prof.role === 'dispatch' || prof.role === 'manager') && !prof.routeId;
}

// De qué empresa es la conexión
function empresaDe(ws) {
  const unitId = clients.get(ws);
  const prof = unitId ? profiles.get(unitId) : null;
  return prof ? prof.companyId || null : null;
}

// Manda un mensaje solo a quienes están mirando esa ruta
function broadcastToRoute(routeId, data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === 1 && watching.get(client) === routeId) {
      client.send(msg);
    }
  });
}

// Manda un mensaje a todos los supervisores, sin importar qué ruta miran.
// Se usa para los SOS: una emergencia tiene que escalar igual.
function broadcastToSupervisors(data, exceptRoute) {
  const msg = JSON.stringify(data);
  // Escala dentro de la cooperativa, no más allá: el supervisor de la empresa
  // de al lado no tiene nada que hacer con una emergencia que no es suya, y
  // vería la ubicación exacta de una unidad ajena.
  const empresa = exceptRoute ? (routeOf(exceptRoute)?.companyId || null) : null;
  wss.clients.forEach((client) => {
    if (client.readyState === 1 && esSupervisor(client) &&
        empresaDe(client) === empresa && watching.get(client) !== exceptRoute) {
      client.send(msg);
    }
  });
}

// ─── CADENCIA DEL ESTADO ─────────────────────────────────────
// Antes cada posición GPS disparaba el estado completo a todos: con 20
// unidades eran 6 envíos por segundo a cada celular, casi todos
// repitiendo datos que no habían cambiado (~840 MB por turno medidos).
// Ahora las posiciones se acumulan y se emiten como máximo una vez cada
// STATE_INTERVAL_MS, y por separado para cada ruta.
const STATE_INTERVAL_MS = Number(process.env.STATE_INTERVAL_MS || 3000);
const stateTimers = new Map();  // routeId → timeout
const lastStateAt = new Map();  // routeId → cuándo se emitió por última vez

// El último estado emitido de cada ruta. Existe para el POST /gps: con la
// pantalla apagada no hay WebSocket, y este cache es lo que permite
// contestarle al teléfono su brecha en la MISMA respuesta que ya recibe —
// sin calcular nada por pedido (a 2000 unidades son 500 POST/s) y a lo sumo
// STATE_INTERVAL_MS de viejo, que para una notificación da lo mismo.
const ultimoEstado = new Map();  // routeId → estado armado por buildState

function flushState(routeId) {
  clearTimeout(stateTimers.get(routeId));
  stateTimers.delete(routeId);
  lastStateAt.set(routeId, Date.now());
  // Con `true`: esta pasada es la que cuenta para la brecha promedio
  const estado = buildState(routeId, true);
  ultimoEstado.set(routeId, estado);
  broadcastToRoute(routeId, { type: 'state', ...estado });
  avisarTelefonos(routeId);
}

// Agenda el envío del estado de UNA ruta respetando la cadencia. Con
// `immediate` se emite ya (altas y bajas, que no conviene demorar).
function scheduleStateBroadcast(routeId, immediate = false) {
  if (!routeId) return;
  if (immediate) { flushState(routeId); return; }
  if (stateTimers.has(routeId)) return; // ya hay uno agendado para esta ruta
  const espera = Math.max(0, STATE_INTERVAL_MS - (Date.now() - (lastStateAt.get(routeId) || 0)));
  stateTimers.set(routeId, setTimeout(() => flushState(routeId), espera));
}

// ─── UNIDADES QUE DEJAN DE REPORTAR ──────────────────────────
// Antes esto era una sola cosa: a los 30 segundos sin GPS, borrar. Se midió
// lo que provocaba y era peor que un fantasma en el mapa. Con la unidad
// borrada, la de atrás pasa a medirse contra la que sigue —el doble de
// lejos—, ve una brecha enorme y la pantalla le dice "apura" hacia una combi
// que tiene justo adelante y que ya no ve. El sistema producía el pelotón
// que existe para evitar.
//
// Ahora son dos etapas:
//
//   30 s → SIN SEÑAL. Sigue en la fila, con su última posición conocida y
//          marcada como vieja. Nadie recibe una instrucción calculada contra
//          ella, pero tampoco desaparece de la cuenta: el de atrás sigue
//          sabiendo que hay alguien adelante.
//    3 min → OLVIDADA. Recién acá se borra y se descarta la vuelta en curso.
//
// Los dos plazos se pueden mover sin tocar código, porque el número bueno
// sale de la calle: tres minutos aguanta una llamada o un semáforo largo, y
// es poco como para no mostrar una posición ya falsa.
const SIN_SENAL_MS = Number(process.env.SIN_SENAL_MS || 30_000);
const OLVIDAR_MS   = Number(process.env.OLVIDAR_MS   || 180_000);

// El reloj atrasado del teléfono (server/reloj.js). Se le cree cuando se
// sostuvo dos plazos de «sin señal» —un minuto en producción— y se mira lo
// de los últimos diez plazos —cinco minutos—: un reloj que se corrige a
// mitad de turno tarda eso en dejar de contar como atrasado.
const reloj = crearEstimadorDeReloj({ lapsoMs: 2 * SIN_SENAL_MS, ventanaMs: 10 * SIN_SENAL_MS });

setInterval(() => {
  const ahora = Date.now();
  const rutasAfectadas = new Set();
  // Los turnos de los que dejaron de oírse (el chofer por HTTP que apagó el
  // teléfono sin «fuera», el cobrador cuyo socket murió sin `close`).
  try {
    const mudos = cerrarTurnosMudos(ahora, OLVIDAR_MS);
    if (mudos) console.log(`Turnos cerrados por silencio: ${mudos}`);
    // Los que entraron y no salieron, sin app y sin señal hace media hora
    vencerPuerta(ahora);
    // Los aparatos de cada persona (H15): lo que se dejó de usar se olvida
    vencerUsosDeSesion(ahora);
  } catch (e) { salud.anotarFallaDeBase(e); console.error('Barrido: turnos y puerta: ' + (e && e.message)); }
  for (const [unitId, unit] of units) {
    try {
    // Dos edades distintas, y confundirlas se midió en producción:
    //
    //   muda   — qué tan VIEJA es la última posición conocida. Gobierna el
    //            gris de "sin señal": contra una posición de hace un minuto
    //            no se mide nadie, esté el teléfono vivo o no.
    //   sinOir — hace cuánto no LLEGA nada del teléfono. Gobierna el
    //            OLVIDO: borrar es para el que se fue, no para el que habla.
    //
    // El caso que las separa es el vaciado de atraso: la app manda su cola
    // tras un corte —posiciones viejas con su hora real, que el servidor
    // acepta a propósito para las vueltas— y con una sola edad la unidad
    // renacía con timestamp viejo y el barrido la olvidaba EN BUCLE, cada
    // 10 segundos, mientras el teléfono seguía llegando: una noche entera
    // de «Unidad olvidada tras 400…992 s» con la señal perfecta.
    const muda = ahora - unit.timestamp - reloj.sesgoDe(unitId, ahora);
    const sinOir = ahora - (unit.oidoEn ?? unit.timestamp);

    if (sinOir > OLVIDAR_MS) {
      quitarUnidad(unitId);
      lapState.delete(unitId); // la vuelta a medias no cuenta
      // El tramo sí, si estaba terminado: apagar la app al llegar al final
      // de la ida es la forma más común de "hice la ida y me fui". Se cierra
      // con la hora de la ÚLTIMA posición conocida, no con la de ahora — los
      // tres minutos del olvido no los manejó nadie.
      olvidarTramo(unitId, unit.timestamp || ahora);
      // Y el desvío abierto se cierra: de una unidad que dejó de reportar no
      // se puede decir que "siguió fuera de ruta" — no se sabe dónde está.
      olvidarDesvio(unitId, 'corte', unit.timestamp || ahora);
      // La parada igual: sin datos no hay parada que sostener.
      olvidarParada(unitId, 'corte', unit.timestamp || ahora);
      // Y lo que se sabía de su reloj: si vuelve, se vuelve a medir.
      reloj.olvidar(unitId);
      // Y la ventana de la farsa: doce posiciones de antes del corte no
      // dicen nada de las de después.
      farsa.olvidar(unitId);
      // Y el mando del GPS: el que vuelva a mandar lo toma.
      duenoDe.delete(unitId);
      // Y la CONFIRMACIÓN se pierde con el olvido: si mató la app sin
      // "salir de ruta" y reaparece mañana desde su casa, tiene que volver
      // a pisar el trazado — no entrar a la cadena por un true de ayer.
      //
      // Se anota CUÁNDO se lo perdió, y eso no es un detalle: al reaparecer,
      // "entró por el medio" y "venía de más atrás y estuvo sin señal" se ven
      // idénticos. Sin esta marca, un cerro de tres minutos deja al chofer
      // acusado de una entrada tardía que no hizo. Se usa en `anotarPosicion`.
      const decl = presencias.get(unitId);
      if (decl) {
        // Sólo cuenta como pérdida si estaba CONFIRMADO: al que nunca pisó el
        // trazado no se le está cortando ninguna corrida.
        if (decl.enRuta) decl.perdidaEn = unit.timestamp || ahora;
        decl.enRuta = false;
        decl.tocadaEn = ahora;
        // El ausente que se murió sin volver: la ausencia termina acá, no
        // al fin del rango del resumen (L9).
        if (decl.estado === 'ausente') registrarPresencia(unitId, unit.routeId, unit.companyId, 'olvido', unit, unit.timestamp || ahora);
      }
      console.log(`Unidad olvidada tras ${Math.round(sinOir / 1000)} s sin oírse: ${unitId}`);
      broadcastToRoute(unit.routeId, { type: 'unit_left', unitId });
      rutasAfectadas.add(unit.routeId);
      continue;
    }

    // Entra en "sin señal". Se marca una sola vez: sin este chequeo se
    // reemitiría el estado cada diez segundos durante los tres minutos.
    // La recién retomada de un reinicio (PENDIENTES 0.12) tiene un rato para
    // volver a mandar: que no le llegaran posiciones fue culpa del servidor
    // caído, no un corte de señal del teléfono.
    if (muda > SIN_SENAL_MS && !unit.sinSenal && !((retomadas.get(unitId) || 0) > ahora)) {
      ponerUnidad(unitId, { ...unit, sinSenal: true, sinSenalDesde: unit.timestamp });
      abrirHueco(unitId, unit);
      // Las dos edades van en el renglón: "posición vieja y teléfono mudo" es
      // un corte; "posición vieja y teléfono oído hace nada" es la app
      // mandando atraso o repetidos, y se diagnostica distinto.
      console.log(`Unidad sin señal: ${unitId} (posición de hace ${Math.round(muda / 1000)} s; ` +
        `al teléfono se lo oyó hace ${Math.round(sinOir / 1000)} s)`);
      rutasAfectadas.add(unit.routeId);
    }
    } catch (e) {
      // Una unidad que no se pudo barrer (la base que no escribe, un dato
      // raro) no corta la pasada de las demás: antes una excepción acá
      // salteaba a todas las unidades restantes, la poda y la difusión
      // del estado (auditoría 11/11, medido con el disco lleno).
      salud.anotarFallaDeBase(e);
      console.error(`Barrido: no se pudo revisar ${unitId}: ${e && e.message}`);
    }
  }
  // Un hueco de una unidad ya olvidada que lleva más de REANUDA_MS abierto no
  // se va a cerrar solo: no volvió. Queda sin fin ni duración —no se sabe
  // hasta cuándo—, que es más honesto que inventarle dos horas.
  for (const [vehicleId, h] of huecosAbiertos) {
    if (!units.has(vehicleId) && ahora - h.startedAt > REANUDA_MS) cerrarHueco(vehicleId, 'no_volvio');
  }
  podarMapasEnMemoria(ahora);
  // Sin este envío, si todas dejan de reportar el mapa queda congelado
  rutasAfectadas.forEach(r => scheduleStateBroadcast(r, true));
}, 10_000);

// Los mapas que guardan algo POR VEHÍCULO y no tienen quién los borre.
//
// Ninguno crece rápido —una entrada por combi que pasó alguna vez— pero
// ninguno tenía techo: un servidor de meses con cooperativas que entran y
// salen acumula entradas de combis que ya no existen, y eso no se nota hasta
// que se nota (revisión del 10/9, L20). Cada uno se poda con SU plazo, que es
// el tiempo durante el cual todavía puede hacer falta:
//
//   - `salidas`: la hora del último «fuera», contra la que se filtran las
//     posiciones que llegan atrasadas. Más viejo que `ATRASO_MAXIMO_MS` no
//     puede filtrar nada: esas posiciones ya se descartan por viejas.
//   - `presencias`: lo que el chofer declaró. Mientras la combi está en el
//     mapa no se toca; después, un día — el que vuelve al otro día declara
//     «ruta» de nuevo, que es lo que hace cada mañana.
//   - `ultimoSaltoAnotado`, `ultimaDescartadaAnotada`, `ultimaImprecisaAnotada`,
//     `ultimaMarca`: son antirrebotes de una anotación por minuto. Pasada una
//     hora no frenan nada.
//   - `sosPorHttp`: el cupo de cinco por minuto. Sin marcas vivas, sobra.
//   - `ausenteEnMarcha`: la ventana de dos minutos del ausente en marcha; la
//     de una combi que ya no está en el mapa no va a cerrar nada.
//   - `canalDe`: por qué puerta entró la última posición. Pasada una hora ya
//     no explica nada de lo que está llegando ahora.
//   - `redDeCombi`: la red de quien ya no está en el mapa no abre cortes.
const PODA_PRESENCIAS_MS = 24 * 3600_000;
const PODA_ANTIRREBOTE_MS = 3600_000;
function podarMapasEnMemoria(ahora = Date.now()) {
  for (const [id, t] of salidas) if (ahora - t > ATRASO_MAXIMO_MS) salidas.delete(id);
  for (const [id, c] of canalDe) if (ahora - c.cuando > PODA_ANTIRREBOTE_MS) canalDe.delete(id);
  for (const [id, r] of redDeCombi) if (!units.has(id) && ahora - r.en > PODA_ANTIRREBOTE_MS) redDeCombi.delete(id);
  for (const [id, p] of presencias) {
    if (!units.has(id) && ahora - (p.tocadaEn || 0) > PODA_PRESENCIAS_MS) presencias.delete(id);
  }
  // `ultimaImprecisaAnotada` es el cuarto antirrebote, y la primera versión
  // de esta poda lo dejó afuera (repaso del 21/9): mismo plazo que los otros.
  for (const m of [ultimoSaltoAnotado, ultimaDescartadaAnotada, ultimaImprecisaAnotada, ultimaMarca]) {
    for (const [id, t] of m) if (ahora - t > PODA_ANTIRREBOTE_MS) m.delete(id);
  }
  for (const [id, marcas] of sosPorHttp) {
    if (!marcas.length || ahora - marcas[marcas.length - 1] > 60_000) sosPorHttp.delete(id);
  }
  // `ausenteEnMarcha`: la ventana del ausente que se mueve. Se borra sola
  // con la posición que no cumple, pero el que se olvidó moviéndose y no
  // volvió no manda ninguna (repaso del 21/9).
  for (const [id, e] of ausenteEnMarcha) {
    if (!units.has(id) && ahora - (e.desde || 0) > PODA_ANTIRREBOTE_MS) ausenteEnMarcha.delete(id);
  }
}

// ─── RESPALDO AUTOMÁTICO ─────────────────────────────────────
// Uno cada RESPALDO_CADA_H horas (6 por defecto) en `respaldos/` junto a la
// base, verificado y con rotación. Ver server/respaldo.js — y bajarse uno
// desde el panel del creador de vez en cuando ES el respaldo fuera del
// servidor.
respaldo.programar(db, Database, { alTerminar: (r) => subirCopia(r.archivo) });
sincronizarCopia();

// ─── ERRORES QUE NO SE ATRAPARON ─────────────────────────────
// Un cuerpo JSON malformado —o cualquier throw en un handler— devolvía la
// página de error de Express: el stack entero, con las rutas absolutas del
// servidor y las versiones. Express sólo lo esconde con NODE_ENV=production,
// que este deploy no usa (el criterio de producción es MODO). Acá se
// contesta JSON corto y se anota el resto en el log. Va al final, después de
// todas las rutas, que es donde Express busca los manejadores de error.
// Ver REVISION-2026-09-08.md, S3.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Cuerpo demasiado grande' });
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.verify.failed' || err.status === 400)) {
    return res.status(400).json({ error: 'Cuerpo inválido: se espera JSON' });
  }
  console.error(`Error no atrapado en ${req.method} ${req.path}: ${err && err.stack || err}`);
  salud.anotarFallaDeBase(err);
  res.status(500).json({ error: 'Error interno' });
});

// Y la red de última: lo que se escape de todo lo anterior queda en el log
// en vez de apagar el servidor de la cooperativa. No es una licencia para
// dejar errores sueltos —cada uno que aparezca acá es un bug por arreglar—,
// es que un bug en un rincón no puede costar el mapa de todos.
process.on('uncaughtException', (e) => {
  console.error(`EXCEPCIÓN NO ATRAPADA (el servidor sigue): ${e && e.stack || e}`);
  salud.anotarFallaDeBase(e);
});
process.on('unhandledRejection', (e) => {
  console.error(`PROMESA RECHAZADA SIN ATRAPAR (el servidor sigue): ${e && e.stack || e}`);
});

// ─── ARRANCAR ────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
// La excepción a la red de arriba: si no se puede escuchar (puerto tomado),
// no hay servidor que salvar. Antes esto mataba el proceso por ser una
// excepción no atrapada; ahora hay que decirlo explícitamente, porque un
// proceso vivo que no escucha es peor que uno caído que Railway relanza.
server.on('error', (e) => {
  console.error(`No se puede escuchar en el puerto ${PORT}: ${e && e.message}`);
  process.exit(1);
});
// `ws` reenvía el 'error' del servidor HTTP a `wss`, y lo hace ANTES de que
// corra el listener de arriba (se registró primero). Sin nadie escuchando en
// `wss`, ese reenvío revienta y el de arriba no llega a correr. Medido: con
// el puerto tomado, el proceso quedaba vivo sin escuchar.
wss.on('error', () => {});

// ─── LA MEMORIA CALIENTE (PENDIENTES 0.12) ───────────────────
// Lo que sólo vive en memoria, para que un reinicio no le tire la vuelta a
// cada combi. Ver `server/memoria.js`.
const MEMORIA_CADA_MS = Number(process.env.MEMORIA_CADA_MS || 15_000);
// Las recién retomadas, y hasta cuándo no se las marca «sin señal» (ver el
// barrido). En un mapa aparte y no en la unidad: la unidad viaja entera a las
// pantallas.
const retomadas = new Map();   // vehicleId → hasta cuándo
const memoriaCaliente = () => ({
  units, lapState, tramoState, desvios, paradasAbiertas, traficos, huecosAbiertos,
  presencias, ausenteEnMarcha, salidas, enLaPuerta, vigenciaEnPausa, redDeCombi,
});
function guardarMemoria(motivo) {
  try {
    const r = memoria.guardar(db, memoriaCaliente(), { paradas: detectorParadas.exportar() }, { motivo });
    if (motivo !== 'periodica') {
      console.log(`Memoria caliente guardada (${motivo}): ${units.size} unidad(es), ` +
        `${lapState.size} vuelta(s) en curso, ${Math.round(r.bytes / 1024)} kB en ${r.ms} ms`);
    }
    return r;
  } catch (e) {
    console.error('No se pudo guardar la memoria caliente:', e.message);
    return null;
  }
}
// La foto periódica es sólo para el cuelgue sin aviso (el deploy guarda con
// el SIGTERM), así que su frecuencia se ajusta al peso. Medido: 20 combis
// son ~30 kB; 5000 son 8 MB y 60 ms. Cada 15 s eso serían ~46 GB escritos por
// día para cubrir un caso raro. Así: cada MEMORIA_CADA_MS hasta 1 MB, y un
// intervalo más por cada MB, con techo de dos minutos (a 5000 combis, ~6 GB
// por día, y un cuelgue pierde como mucho los últimos dos minutos).
function proximaFoto(bytes) {
  const mb = Math.max(1, Math.ceil((bytes || 0) / 1_048_576));
  return Math.min(Math.max(MEMORIA_CADA_MS, 120_000), MEMORIA_CADA_MS * mb);
}
function retomarMemoria(previa) {
  if (!previa) return;
  const ahora = Date.now();
  // Lo que el servidor estuvo caído no es silencio del teléfono
  const caido = Math.max(0, ahora - previa.guardadoEn);
  const m = previa.mapas;
  const cargar = (mapa, entradas, filtro = () => true) => {
    for (const [k, v] of entradas || []) if (filtro(v)) mapa.set(k, v);
  };
  for (const [id, u] of m.units || []) {
    if (!u || !u.routeId) continue;
    ponerUnidad(id, { ...u, oidoEn: (u.oidoEn ?? u.timestamp ?? previa.guardadoEn) + caido });
    retomadas.set(id, ahora + 2 * SIN_SENAL_MS);
  }
  // La foto puede ser de unos segundos ANTES de lo último que pasó (un
  // cuelgue sin aviso pierde lo de después de la última foto periódica). Lo
  // que la base ya cerró en ese rato no se retoma: si no, se duplicaba la
  // vuelta que ya se había guardado y se volvía a cerrar un desvío ya
  // cerrado (revisión integral del 04/11, confirmado con prueba).
  const vueltaGuardada = db.prepare('SELECT 1 FROM laps WHERE unitId = ? AND startedAt = ?');
  const tramoGuardado = db.prepare('SELECT 1 FROM legs WHERE unitId = ? AND startedAt = ?');
  const desvioAbierto = db.prepare('SELECT 1 FROM deviations WHERE id = ? AND endedAt IS NULL');
  const paradaAbierta = db.prepare('SELECT 1 FROM paradas WHERE id = ? AND endedAt IS NULL');
  const huecoAbierto = db.prepare('SELECT 1 FROM huecos WHERE id = ? AND endedAt IS NULL AND cierre IS NULL');
  let descartados = 0;
  const vigente = (ok) => { if (!ok) descartados++; return ok; };
  for (const [id, st] of m.lapState || []) if (vigente(!vueltaGuardada.get(id, st.lapStart))) lapState.set(id, st);
  for (const [id, st] of m.tramoState || []) if (vigente(!tramoGuardado.get(id, st.desde))) tramoState.set(id, st);
  for (const [id, e] of m.desvios || []) if (vigente(!e.id || !!desvioAbierto.get(e.id))) desvios.set(id, e);
  for (const [id, pid] of m.paradasAbiertas || []) if (vigente(!!paradaAbierta.get(pid))) paradasAbiertas.set(id, pid);
  cargar(traficos, m.traficos);
  for (const [id, h] of m.huecosAbiertos || []) if (vigente(!!huecoAbierto.get(h.id))) huecosAbiertos.set(id, h);
  if (descartados) console.log(`Memoria caliente: ${descartados} cosa(s) de la foto ya estaban cerradas en la base: no se retoman`);
  cargar(presencias, m.presencias);
  cargar(ausenteEnMarcha, m.ausenteEnMarcha);
  cargar(salidas, m.salidas);
  cargar(enLaPuerta, m.enLaPuerta);
  cargar(redDeCombi, m.redDeCombi);
  cargar(vigenciaEnPausa, m.vigenciaEnPausa, (hasta) => hasta > ahora);
  detectorParadas.importar(previa.extra && previa.extra.paradas);
  console.log(`Memoria caliente retomada (de hace ${Math.round(caido / 1000)} s, ${previa.motivo || '?'}): ` +
    `${units.size} unidad(es), ${lapState.size} vuelta(s) y ${tramoState.size} tramo(s) en curso, ` +
    `${[...desvios.values()].filter(e => e.fuera).length} desvío(s) y ${paradasAbiertas.size} parada(s) abiertos`);
  setTimeout(() => retomadas.clear(), 2 * SIN_SENAL_MS + 1000).unref();
  for (const r of new Set([...units.values()].map(u => u.routeId))) scheduleStateBroadcast(r, true);
}
retomarMemoria(MEMORIA_PREVIA);
if (process.env.MEMORIA !== '0') {
  memoria.crearTabla(db);
  const fotoPeriodica = () => {
    const r = guardarMemoria('periodica');
    setTimeout(fotoPeriodica, proximaFoto(r && r.bytes)).unref();
  };
  setTimeout(fotoPeriodica, MEMORIA_CADA_MS).unref();
  // Railway manda SIGTERM antes de apagar un deploy viejo: se guarda la foto
  // y se sale enseguida. Un cuelgue sin aviso pierde como mucho los últimos
  // MEMORIA_CADA_MS.
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.once(sig, () => {
      guardarRitmo();
      caja.cerrar();
      guardarMemoria(sig);
      try { db.close(); } catch {}
      process.exit(0);
    });
  }
}

server.listen(PORT, () => {
  console.log(`Servidor de control de flota corriendo en puerto ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/ping`);
  // Si el servidor estuvo apagado el día que empezaba o vencía una obra, la
  // vigencia programada se aplica al encenderlo y no un minuto después.
  revisarVigencias();
  // El mapa propio se baja del release DESPUÉS de estar escuchando: servir
  // ya, completarse en el fondo. Si falla, el proveedor cubre todo.
  bajarMapaPropio().catch(e => console.warn('Mapa propio:', e.message));
});
