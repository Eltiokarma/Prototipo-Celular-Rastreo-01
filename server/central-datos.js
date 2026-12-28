// La central: lo que sabe y lo que guarda el portal de los trabajadores.
//
// ═══ PARA QUÉ EXISTE ═══
// Con dos rutas, el dueño sabe cómo está todo porque lo vio. Con veinte, lo
// sabe porque alguien se lo cuenta. Este módulo junta las dos mitades de ese
// informe: lo que el sistema MIDE (cada ruta, ahora y en los últimos días) y
// lo que la gente DICE (el parte del día, los asuntos, el seguimiento de
// cada cooperativa).
//
// Como `cooperativas.js`, no sabe de HTTP: devuelve `{ error }` o
// `{ ok: true, … }` y la puerta (`central.js`) decide qué contestar.
//
// ═══ LO QUE NO HACE ═══
// No muestra PERSONAS ni COMBIS. El contrato de encargo
// (legal/contrato-encargo.md) deja entrar al operador a los datos de la
// cooperativa para dar el servicio y el soporte, no para mirar choferes. Acá
// todo es por RUTA: cuántas combis, nunca cuáles ni de quién ni dónde. La
// suite `central` lo comprueba buscando nombres y códigos en la respuesta.
//
// La señal (28/12) es lo único que trae coordenadas, y son del TRAZADO: qué
// pedazos del recorrido se quedan sin señal, juntando cuatro semanas y solo si
// les pasó a tres combis o más. Ni la hora ni el lugar de un corte suelto
// salen de acá (server/senal.js).
'use strict';

const crypto = require('crypto');
const { hashPassword, idLimpio, idReservado } = require('./base');
const coop = require('./cooperativas');
const marca = require('./marca');
const { motivoQuemada } = require('./claves');
const senales = require('./senal');

const CLAVE_MINIMA = 8;        // más que Despacho (6): acá se ven todas las cooperativas
const ROLES = ['direccion', 'equipo'];
const ETAPAS = ['conversando', 'prueba', 'servicio', 'pausa'];
const TIPOS_NOTA = ['llamada', 'visita', 'mensaje', 'nota'];
const ESTADOS_PARTE = ['bien', 'atencion', 'grave'];
const TOLERANCIA = 0.15;       // la misma vara que `cumplimiento` en Números
const DIA_MS = 86400_000;
const HISTORIA_DIAS = 28;

// ─── TABLAS ──────────────────────────────────────────────────
// Todas nuevas y con prefijo propio: nada de esto toca una tabla que ya esté
// en uso, así que desplegarlo sobre la base de producción solo AGREGA.
function crearTablas(db) {
  db.exec(`
    -- Las cuentas de la central. Aparte de \`users\` a propósito: ninguna
    -- cuenta de una cooperativa puede volverse una de estas, ni al revés.
    CREATE TABLE IF NOT EXISTS central_cuentas (
      usuario TEXT PRIMARY KEY COLLATE NOCASE,
      nombre TEXT NOT NULL,
      rol TEXT NOT NULL,                    -- 'direccion' | 'equipo'
      puedeAvisar INTEGER NOT NULL DEFAULT 0,  -- mandar avisos a cooperativas
      passHash TEXT NOT NULL,
      activa INTEGER NOT NULL DEFAULT 1,
      creadoEn INTEGER NOT NULL,
      ultimoIngreso INTEGER
    );
    CREATE TABLE IF NOT EXISTS central_sesiones (
      huella TEXT PRIMARY KEY,              -- sha256 del token, nunca el token
      usuario TEXT NOT NULL COLLATE NOCASE,
      creadoEn INTEGER NOT NULL,
      expira INTEGER NOT NULL
    );
    -- Una ficha por cliente. Con companyId es una cooperativa del sistema;
    -- sin él, una con la que todavía se está conversando.
    CREATE TABLE IF NOT EXISTS central_clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      companyId TEXT UNIQUE,
      nombre TEXT NOT NULL,
      etapa TEXT NOT NULL,
      responsable TEXT COLLATE NOCASE,
      creadoEn INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS central_contactos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      clienteId INTEGER NOT NULL,
      nombre TEXT NOT NULL,
      cargo TEXT,
      telefono TEXT,
      creadoEn INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_central_contactos ON central_contactos (clienteId);
    CREATE TABLE IF NOT EXISTS central_notas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      clienteId INTEGER NOT NULL,
      tipo TEXT NOT NULL,
      texto TEXT NOT NULL,
      autor TEXT NOT NULL,
      creadoEn INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_central_notas ON central_notas (clienteId, id);
    CREATE TABLE IF NOT EXISTS central_asuntos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      titulo TEXT NOT NULL,
      detalle TEXT,
      clienteId INTEGER,
      routeId TEXT,
      urgente INTEGER NOT NULL DEFAULT 0,
      pideDecision INTEGER NOT NULL DEFAULT 0,  -- espera la palabra de dirección
      responsable TEXT COLLATE NOCASE,
      vence TEXT,                           -- 'AAAA-MM-DD', día local
      creadoPor TEXT NOT NULL,
      creadoEn INTEGER NOT NULL,
      movidoEn INTEGER NOT NULL,
      resueltoEn INTEGER,
      resueltoPor TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_central_asuntos ON central_asuntos (resueltoEn, movidoEn);
    CREATE TABLE IF NOT EXISTS central_comentarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asuntoId INTEGER NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'comentario',  -- 'comentario' | 'decision' | 'resuelto' | 'reabierto' | 'cambio'
      autor TEXT NOT NULL,
      texto TEXT,
      creadoEn INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_central_comentarios ON central_comentarios (asuntoId, id);
    -- El parte: uno por persona y por día. Se puede corregir el mismo día;
    -- si ya lo habían leído, vuelve a quedar sin leer.
    CREATE TABLE IF NOT EXISTS central_partes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dia TEXT NOT NULL,
      autor TEXT NOT NULL COLLATE NOCASE,
      resumen TEXT NOT NULL,
      necesito TEXT,
      creadoEn INTEGER NOT NULL,
      editadoEn INTEGER,
      vistoEn INTEGER,
      vistoPor TEXT,
      respuesta TEXT,
      respuestaEn INTEGER,
      UNIQUE (dia, autor)
    );
    -- Cómo vio cada cooperativa, con los números del sistema CONGELADOS en
    -- ese momento: releído en un mes, el parte dice lo que se veía ese día.
    CREATE TABLE IF NOT EXISTS central_parte_lineas (
      parteId INTEGER NOT NULL,
      companyId TEXT NOT NULL,
      estado TEXT NOT NULL,                 -- 'bien' | 'atencion' | 'grave'
      nota TEXT,
      foto TEXT,
      PRIMARY KEY (parteId, companyId)
    );
    -- Lo que la cooperativa le contesta a la central desde su Despacho
    CREATE TABLE IF NOT EXISTS central_respuestas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      companyId TEXT NOT NULL,
      noticeId INTEGER,                     -- a qué aviso contesta, si contesta a uno
      autor TEXT NOT NULL,
      texto TEXT NOT NULL,
      creadoEn INTEGER NOT NULL,
      vistoEn INTEGER,
      vistoPor TEXT
    );
    -- Lo ya mandado, para que reintentar no duplique (ver \`envio\`)
    CREATE TABLE IF NOT EXISTS central_envios (
      clave TEXT PRIMARY KEY,
      respuesta TEXT NOT NULL,
      creadoEn INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_central_respuestas ON central_respuestas (companyId, id);
  `);
}

// ─── FECHAS ──────────────────────────────────────────────────
// Días LOCALES del servidor (TZ=America/Lima), como todos los informes.
function diaDe(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function inicioDelDia(ts = Date.now()) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
function restarDias(dia, n) {
  const [a, m, d] = dia.split('-').map(Number);
  return diaDe(new Date(a, m - 1, d - n, 12).getTime());
}
function diaValido(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [a, m, d] = v.split('-').map(Number);
  const f = new Date(a, m - 1, d, 12);
  // Al teclear el año un campo de fecha pasa por 0002, 0020, 0202…
  return a >= 2020 && a < 2100 && f.getMonth() === m - 1 && f.getDate() === d ? v : null;
}

const texto = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

// ─── CUENTAS ─────────────────────────────────────────────────
const cuentaPublica = (c) => c && ({
  usuario: c.usuario, nombre: c.nombre, rol: c.rol,
  puedeAvisar: c.rol === 'direccion' || !!c.puedeAvisar,
  activa: !!c.activa, creadoEn: c.creadoEn, ultimoIngreso: c.ultimoIngreso,
});

function cuentas(db) {
  return db.prepare('SELECT * FROM central_cuentas ORDER BY activa DESC, rol, nombre').all().map(cuentaPublica);
}

// ¿Sirve de clave? Devuelve qué tiene de malo, o null. Las quemadas son las
// mismas que no dejan arrancar al servidor (server/claves.js): las obvias, las
// que están escritas en este repositorio y las que quemó el dueño.
function claveFloja(clave, usuario) {
  if (typeof clave !== 'string' || clave.length < CLAVE_MINIMA) return `La clave necesita al menos ${CLAVE_MINIMA} caracteres`;
  if (clave.length > 200) return 'La clave es demasiado larga';
  if (clave.toLowerCase() === String(usuario).toLowerCase()) return 'La clave no puede ser el mismo usuario';
  return motivoQuemada(clave) ? 'Esa clave es muy conocida. Pon otra.' : null;
}

function guardarCuenta(db, { usuario, nombre, rol, puedeAvisar, clave, activa } = {}) {
  const u = idLimpio(usuario);
  if (!u) return { error: 'El usuario solo admite letras, números, punto, guion y guion bajo (hasta 24)' };
  if (idReservado(u)) return { error: `${u} es un nombre reservado del sistema` };
  const previa = db.prepare('SELECT * FROM central_cuentas WHERE usuario = ?').get(u);
  const n = nombre === undefined && previa ? previa.nombre : texto(nombre, 60);
  if (!n) return { error: 'Falta el nombre de la persona' };
  const r = rol === undefined && previa ? previa.rol : rol;
  if (!ROLES.includes(r)) return { error: 'El rol es dirección o equipo' };
  const conClave = clave !== undefined && clave !== null && clave !== '';
  const floja = !previa || conClave ? claveFloja(clave, u) : null;
  if (floja) return { error: floja };
  const avisa = puedeAvisar === undefined ? (previa ? previa.puedeAvisar : 0) : (puedeAvisar ? 1 : 0);
  const viva = activa === undefined ? (previa ? previa.activa : 1) : (activa ? 1 : 0);
  db.transaction(() => {
    if (previa) {
      db.prepare('UPDATE central_cuentas SET nombre = ?, rol = ?, puedeAvisar = ?, activa = ? WHERE usuario = ?')
        .run(n, r, avisa, viva, u);
      if (conClave) db.prepare('UPDATE central_cuentas SET passHash = ? WHERE usuario = ?').run(hashPassword(String(clave)), u);
      // Cambió la clave, o se apagó la cuenta: lo que estaba abierto se cierra
      if (conClave || !viva) db.prepare('DELETE FROM central_sesiones WHERE usuario = ?').run(u);
    } else {
      db.prepare(`INSERT INTO central_cuentas (usuario, nombre, rol, puedeAvisar, passHash, activa, creadoEn)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`).run(u, n, r, avisa, hashPassword(String(clave)), viva, Date.now());
    }
  })();
  return { ok: true, creada: !previa, claveNueva: !!(previa && conClave),
           cuenta: cuentaPublica(db.prepare('SELECT * FROM central_cuentas WHERE usuario = ?').get(u)) };
}

const nombresDe = (db) => new Map(db.prepare('SELECT usuario, nombre FROM central_cuentas').all()
  .map(c => [c.usuario.toLowerCase(), c.nombre]));
const cuentaViva = (db, u) => u ? db.prepare('SELECT * FROM central_cuentas WHERE usuario = ? AND activa = 1').get(String(u)) : null;

// ─── LA HISTORIA DE UNA RUTA ─────────────────────────────────
// Por día: cuántas combis distintas salieron, vueltas enteras y qué parte
// mantuvo la brecha a 15 % del objetivo. Se cachea: son dos consultas por
// ruta con su índice, pero corren en el hilo que recibe el GPS de todos y
// el tablero se pide cada pocos segundos.
const CACHE_HISTORIA_MS = Number(process.env.CENTRAL_HISTORIA_MS || 5 * 60_000);

function crearHistoria(db) {
  const guardada = new Map();   // routeId → { en, dia, dias }
  const turnos = db.prepare(`
    SELECT date(startedAt / 1000, 'unixepoch', 'localtime') AS dia, COUNT(DISTINCT vehicleId) AS combis, MIN(startedAt) AS primera
    FROM shifts WHERE routeId = ? AND role = 'driver' AND startedAt >= ? GROUP BY dia`);
  const vueltas = db.prepare(`
    SELECT date(finishedAt / 1000, 'unixepoch', 'localtime') AS dia, COUNT(*) AS vueltas,
           SUM(CASE WHEN brechaProm IS NOT NULL THEN 1 ELSE 0 END) AS juzgadas,
           SUM(CASE WHEN brechaProm IS NOT NULL
                     AND ABS(brechaProm - COALESCE(objetivoSec, @obj)) * 1.0 / COALESCE(objetivoSec, @obj) <= ${TOLERANCIA}
                    THEN 1 ELSE 0 END) AS cumplen
    FROM laps WHERE routeId = @ruta AND finishedAt >= @desde AND parcial = 0 GROUP BY dia`);

  return function historia(routeId, objetivoMin) {
    const hoy = diaDe();
    const g = guardada.get(routeId);
    if (g && g.dia === hoy && Date.now() - g.en < CACHE_HISTORIA_MS) return g.dias;
    const desde = inicioDelDia(Date.now() - (HISTORIA_DIAS - 1) * DIA_MS);
    const t = new Map(turnos.all(routeId, desde).map(f => [f.dia, f]));
    const v = new Map(vueltas.all({ ruta: routeId, desde, obj: Math.max(1, Math.round((objetivoMin || 2) * 60)) })
      .map(f => [f.dia, f]));
    const dias = [];
    for (let i = HISTORIA_DIAS - 1; i >= 0; i--) {
      const dia = restarDias(hoy, i);
      const a = t.get(dia), b = v.get(dia);
      const h = a ? new Date(a.primera) : null;
      dias.push({
        dia, combis: a ? a.combis : 0,
        salida: h ? h.getHours() * 60 + h.getMinutes() : null,
        vueltas: b ? b.vueltas : 0,
        juzgadas: b ? b.juzgadas : 0, cumplen: b ? b.cumplen : 0,
      });
    }
    guardada.set(routeId, { en: Date.now(), dia: hoy, dias });
    return dias;
  };
}

// Dos semanas comparables: los 7 días COMPLETOS anteriores a hoy contra los
// 7 de antes. Hoy no entra: a las 9 de la mañana siempre saldría perdiendo.
function comparar(dias) {
  const antes = dias.slice(-15, -8), ultima = dias.slice(-8, -1);
  const prom = (l) => +(l.reduce((a, d) => a + d.combis, 0) / 7).toFixed(1);
  const cumple = (l) => {
    const j = l.reduce((a, d) => a + d.juzgadas, 0);
    return j ? Math.round(l.reduce((a, d) => a + d.cumplen, 0) / j * 100) : null;
  };
  return {
    combis: prom(ultima), combisAntes: prom(antes),
    vueltas: ultima.reduce((a, d) => a + d.vueltas, 0), vueltasAntes: antes.reduce((a, d) => a + d.vueltas, 0),
    cumplimiento: cumple(ultima), cumplimientoAntes: cumple(antes),
  };
}

// A qué hora suele salir la primera combi (mediana de los días con servicio
// de las últimas dos semanas), en minutos del día. `null` si la ruta no
// trabaja seguido: de esa no se puede decir «hoy no salió nadie».
function horaDeSalida(dias) {
  const horas = dias.slice(-15, -1).filter(d => d.salida !== null).map(d => d.salida).sort((a, b) => a - b);
  return horas.length >= 6 ? horas[Math.floor(horas.length / 2)] : null;
}

// ─── LA SEÑAL DE UNA RUTA ────────────────────────────────────
// Se cachea como la historia y por lo mismo. Las pasadas son la consulta larga
// (20 ms por ruta con cuatro meses juntados): se leen solo al abrir una ruta.
function crearSenal(db, geometriaDe) {
  const guardada = new Map();   // routeId → { en, desde, geo, r, tramos }
  const cortes = db.prepare(`
    SELECT vehicleId, startedAt, endedAt, durationSec, latDesde, lngDesde, latHasta, lngHasta, progresoDesde, progresoHasta, presencia, recuperadas, cierre
    FROM huecos WHERE routeId = ? AND startedAt >= ?`);
  const pasadas = db.prepare(`
    SELECT celda, semana, SUM(pasadas) AS pasadas FROM ritmo WHERE routeId = ? AND variantId = ? AND largoM = ? GROUP BY celda, semana`);
  function de(routeId) {
    const desde = senales.desdeCuando(), geo = geometriaDe(routeId);
    let g = guardada.get(routeId);
    if (!g || g.desde !== desde || g.geo !== geo || Date.now() - g.en >= CACHE_HISTORIA_MS) {
      g = { en: Date.now(), desde, geo, r: senales.analizar(cortes.all(routeId, desde), geo), tramos: null };
      guardada.set(routeId, g);
    }
    return g;
  }
  return {
    numeros: (routeId) => de(routeId).r,
    tramos(routeId) {
      const g = de(routeId);
      if (!g.tramos) g.tramos = senales.conPasadas(g.r.tramos, g.r.tramos.length ? pasadas.all(routeId, g.geo.variantId, Math.round(g.geo.largoTotalM)) : [], g.desde);
      return g.tramos;
    },
  };
}

// ─── CREAR LA CENTRAL ────────────────────────────────────────
// `vivoDe(routeId)` da los conteos en vivo y `panelesDe(companyId)` cuántos
// paneles de Despacho están conectados: los dos salen de la memoria del
// servidor y los pone `index.js`.
function crearCentral(db, { vivoDe, panelesDe, geometriaDe = () => null }) {
  crearTablas(db);
  const historia = crearHistoria(db);
  const lasSenales = crearSenal(db, geometriaDe);

  // Las cooperativas que ya estaban entran solas, en servicio. Que una esté
  // suspendida se mira aparte y al momento (`suspendida`): guardarlo como
  // etapa la dejaba afuera de los partes aun después de reactivarla.
  // Se llama antes de leer: un alta desde el panel del
  // creador aparece acá sin que nadie la cargue de nuevo.
  const faltantes = db.prepare(`
    INSERT INTO central_clientes (companyId, nombre, etapa, creadoEn)
    SELECT companyId, name, 'servicio', createdAt
    FROM companies c WHERE NOT EXISTS (SELECT 1 FROM central_clientes x WHERE x.companyId = c.companyId)`);
  const clientesStmt = db.prepare(`
    SELECT k.*, c.name AS nombreEmpresa, c.activa, c.telefonoCentral, r.usuario AS responsableVivo
    FROM central_clientes k LEFT JOIN companies c ON c.companyId = k.companyId
    LEFT JOIN central_cuentas r ON r.usuario = k.responsable AND r.activa = 1
    WHERE k.companyId IS NULL OR c.companyId IS NOT NULL
    ORDER BY COALESCE(c.name, k.nombre)`);
  function clientesCrudos() {
    faltantes.run();
    // A cargo de una cuenta apagada es a cargo de nadie: si no, nadie informaba
    // de esa cooperativa y nada lo decía
    return clientesStmt.all().map(({ responsableVivo, ...k }) => ({ ...k, responsable: responsableVivo || null, nombre: k.nombreEmpresa || k.nombre, suspendida: k.activa === 0 }));
  }

  // ─── RUTAS ─────────────────────────────────────────────────
  const rutasStmt = db.prepare(`
    SELECT r.routeId, r.name, r.companyId, c.name AS cooperativa
    FROM routes r JOIN companies c ON c.companyId = r.companyId WHERE c.activa = 1 ORDER BY r.routeId`);
  // ¿Tiene recorrido dibujado? Sin él no hay brecha que medir.
  const trazadas = db.prepare(`
    SELECT DISTINCT v.routeId FROM route_variants v
    WHERE v.activa = 1 AND EXISTS (SELECT 1 FROM route_points p WHERE p.variantId = v.variantId)`);
  const mandos = db.prepare("SELECT companyId, routeId, lastLogin FROM users WHERE role = 'dispatch'");

  function rutas() {
    const conTrazo = new Set(trazadas.all().map(r => r.routeId));
    const despachos = mandos.all();
    const hoy = diaDe();
    return rutasStmt.all().map(r => {
      const vivo = vivoDe(r.routeId);
      const dias = historia(r.routeId, vivo.objetivoMin);
      const deHoy = dias[dias.length - 1];
      const suyos = despachos.filter(d => d.companyId === r.companyId && (!d.routeId || d.routeId === r.routeId));
      const pasos = {
        trazado: conTrazo.has(r.routeId),
        combis: vivo.flota > 0,
        despacho: suyos.some(d => d.lastLogin),
        salieron: dias.some(d => d.combis > 0) || vivo.enRuta > 0,
      };
      return {
        routeId: r.routeId, nombre: r.name, companyId: r.companyId, cooperativa: r.cooperativa,
        vivo, paneles: panelesDe(r.companyId),
        // Lo de hoy sale del cache de la historia salvo que ahora mismo haya
        // más combis que las que el cache vio
        hoy: { combis: Math.max(deHoy && deHoy.dia === hoy ? deHoy.combis : 0, vivo.enRuta), vueltas: deHoy ? deHoy.vueltas : 0 },
        dias: dias.slice(-14).map(d => ({ dia: d.dia, combis: d.combis })),
        semana: comparar(dias), salidaHabitual: horaDeSalida(dias),
        pasos, lista: Object.values(pasos).every(Boolean),
      };
    });
  }

  // ─── QUÉ NECESITA ATENCIÓN ─────────────────────────────────
  // Una sola lista, de lo más grave a lo menos. Cada línea dice QUÉ pasa en
  // QUÉ ruta, y nada más que se pueda inferir mal: la causa la averigua una
  // persona. `nivel` 1 es emergencia (rojo), 2 pide actuar hoy, 3 puede
  // esperar a mañana.
  function atencion(rs, ahora = Date.now()) {
    const hoy = diaDe(ahora);
    const f = new Date(ahora), minutos = f.getHours() * 60 + f.getMinutes();
    const l = [];
    const poner = (nivel, tipo, r, titulo, detalle, desde) => l.push({
      id: `${tipo}:${r.routeId || r.companyId || r.id}`, nivel, tipo, titulo, detalle, desde: desde || null,
      routeId: r.routeId || null, companyId: r.companyId || null, cooperativa: r.cooperativa || null,
      clienteId: r.clienteId || null, asuntoId: r.asuntoId || null,
    });
    for (const r of rs) {
      const v = r.vivo;
      if (v.sos.length) {
        poner(1, 'sos', r, v.sos.length === 1 ? 'SOS sin atender' : `${v.sos.length} SOS sin atender`,
          'Despacho todavía no lo marcó como atendido.', v.sos[0]);
      }
      if (v.enRuta >= 1 && r.paneles === 0) {
        poner(2, 'sin-despacho', r, 'Nadie en Despacho',
          `${plural(v.enRuta, 'combi en ruta', 'combis en ruta')} y ningún panel de la cooperativa conectado.`);
      }
      if (v.enRuta >= 3 && v.sinSenal * 2 >= v.enRuta) {
        poner(2, 'sin-senal', r, 'Media ruta sin señal', `${v.sinSenal} de ${v.enRuta} combis no reportan.`);
      }
      if (r.salidaHabitual !== null && r.hoy.combis === 0 && minutos >= r.salidaHabitual + 60) {
        const h = `${String(Math.floor(r.salidaHabitual / 60)).padStart(2, '0')}:${String(r.salidaHabitual % 60).padStart(2, '0')}`;
        poner(2, 'nadie-salio', r, 'Hoy no salió ninguna combi', `Suele arrancar a las ${h}.`);
      }
      const s = r.semana;
      if (s.combisAntes >= 3 && s.combis <= s.combisAntes * 0.7) {
        poner(3, 'baja-uso', r, 'Bajó el uso',
          `De ${coma(s.combisAntes)} a ${coma(s.combis)} combis por día en la última semana.`);
      }
      if (!r.lista) {
        const falta = [];
        if (!r.pasos.trazado) falta.push('el trazado');
        if (!r.pasos.combis) falta.push('las combis');
        if (!r.pasos.despacho) falta.push('que Despacho entre');
        if (r.pasos.trazado && r.pasos.combis && !r.pasos.salieron) falta.push('la primera salida');
        if (falta.length) poner(3, 'puesta-en-marcha', r, 'Puesta en marcha a medias', `Falta ${lista(falta)}.`);
      }
    }
    for (const a of db.prepare(`
      SELECT n.companyId, c.name AS cooperativa, COUNT(*) AS n, MIN(n.creadoEn) AS desde FROM notices n
      JOIN companies c ON c.companyId = n.companyId AND c.activa = 1
      WHERE n.vistoEn IS NULL AND n.creadoEn < ? GROUP BY n.companyId`).all(ahora - 3 * DIA_MS)) {
      poner(3, 'aviso-sin-ver', a, 'Aviso sin leer', `${plural(a.n, 'aviso lleva', 'avisos llevan')} más de tres días sin que nadie lo marque visto.`, a.desde);
    }
    for (const a of db.prepare('SELECT * FROM central_asuntos WHERE resueltoEn IS NULL AND vence IS NOT NULL AND vence < ?').all(hoy)) {
      const k = a.clienteId ? clienteCrudo(a.clienteId) : null;
      poner(a.urgente ? 2 : 3, 'asunto-vencido', {
        id: a.id, asuntoId: a.id, routeId: a.routeId, companyId: k ? k.companyId : null, cooperativa: k ? k.nombre : null,
      }, 'Asunto vencido', a.titulo, null);
      l[l.length - 1].id = 'asunto-vencido:' + a.id;
    }
    return l.sort((a, b) => a.nivel - b.nivel || (a.desde || Infinity) - (b.desde || Infinity)
      || String(a.routeId).localeCompare(String(b.routeId)));
  }

  function tablero() {
    const rs = rutas();
    const t = { rutas: rs.length, trabajando: 0, enRuta: 0, flota: 0, sinSenal: 0, fuera: 0, enObjetivo: 0, alLimite: 0, criticas: 0, sos: 0 };
    for (const r of rs) {
      const v = r.vivo;
      if (v.enRuta) t.trabajando++;
      t.enRuta += v.enRuta; t.flota += v.flota; t.sinSenal += v.sinSenal; t.fuera += v.fuera;
      t.enObjetivo += v.brechas.verde; t.alLimite += v.brechas.ambar; t.criticas += v.brechas.rojo; t.sos += v.sos.length;
    }
    const activas = new Map();
    for (const r of rs) if (!activas.has(r.companyId)) activas.set(r.companyId, r.paneles);
    t.cooperativas = activas.size;
    t.conDespacho = [...activas.values()].filter(Boolean).length;
    return { ahora: Date.now(), dia: diaDe(), total: t, rutas: rs, atencion: atencion(rs) };
  }

  function ruta(routeId) {
    const r = rutas().find(x => x.routeId === routeId);
    if (!r) return { error: 'Esa ruta no existe', status: 404 };
    return {
      ok: true, ruta: { ...r, historia: historia(routeId, r.vivo.objetivoMin).map(d => ({
        dia: d.dia, combis: d.combis, vueltas: d.vueltas,
        cumplimiento: d.juzgadas ? Math.round(d.cumplen / d.juzgadas * 100) : null,
      })) },
      atencion: atencion([r]).filter(a => a.routeId === routeId),
      asuntos: asuntos({ routeId }),
      clienteId: (db.prepare('SELECT id FROM central_clientes WHERE companyId = ?').get(r.companyId) || {}).id || null,
    };
  }

  // ─── LA SEÑAL ──────────────────────────────────────────────
  // «Por combi al día» y no el total: una ruta de catorce combis suma más
  // cortes que una de cuatro sin tener peor señal.
  function numerosDeSenal(r) {
    const s = lasSenales.numeros(r.routeId), desde = diaDe(senales.desdeCuando());
    const combiDias = historia(r.routeId, vivoDe(r.routeId).objetivoMin).reduce((a, d) => a + (d.dia >= desde ? d.combis : 0), 0);
    return { cortes: s.cortes, sinConfirmar: s.sinConfirmar, largos: s.largos, tramos: s.tramos.length,
      porCombiDia: combiDias ? Math.round(s.segundos / combiDias) : null, segundos: s.segundos, combiDias };
  }
  function senal() {
    return { desde: diaDe(senales.desdeCuando()), minCombis: senales.MIN_COMBIS, minCortes: senales.MIN_CORTES,
      rutas: rutasStmt.all().map(r => ({ routeId: r.routeId, nombre: r.name, cooperativa: r.cooperativa, trazado: !!geometriaDe(r.routeId), ...numerosDeSenal(r) })) };
  }
  function senalDeRuta(routeId) {
    const r = rutasStmt.all().find(x => x.routeId === routeId);
    if (!r) return { error: 'Esa ruta no existe', status: 404 };
    const s = lasSenales.numeros(routeId), geo = geometriaDe(routeId);
    const linea = (t) => t ? t.puntos.map(p => [p.lat, p.lng]) : [];
    return { ok: true, desde: diaDe(senales.desdeCuando()), minCombis: senales.MIN_COMBIS, minCortes: senales.MIN_CORTES, routeId, nombre: r.name, cooperativa: r.cooperativa,
      ...numerosDeSenal(r), flota: vivoDe(routeId).flota, sinUbicar: s.sinUbicar, enTramos: s.enTramos, tramos: lasSenales.tramos(routeId),
      recorrido: geo ? { ida: linea(geo.ida), vuelta: linea(geo.vuelta) } : null };
  }

  // ─── CLIENTES ──────────────────────────────────────────────
  function clienteCrudo(id) {
    return clientesCrudos().find(k => k.id === Number(id)) || null;
  }
  function clientes() {
    const nombres = nombresDe(db);
    const ultima = new Map(db.prepare('SELECT clienteId, MAX(creadoEn) t FROM central_notas GROUP BY clienteId').all().map(f => [f.clienteId, f.t]));
    const abiertos = new Map(db.prepare('SELECT clienteId, COUNT(*) n FROM central_asuntos WHERE resueltoEn IS NULL AND clienteId IS NOT NULL GROUP BY clienteId').all().map(f => [f.clienteId, f.n]));
    const nRutas = new Map(db.prepare('SELECT companyId, COUNT(*) n FROM routes GROUP BY companyId').all().map(f => [f.companyId, f.n]));
    const nCombis = new Map(db.prepare('SELECT companyId, COUNT(*) n FROM vehicles GROUP BY companyId').all().map(f => [f.companyId, f.n]));
    return clientesCrudos().map(k => ({
      id: k.id, companyId: k.companyId, nombre: k.nombre, etapa: k.etapa, suspendida: k.suspendida,
      iniciales: marca.iniciales(k.nombre), color: marca.colorDe(k.companyId || 'cliente-' + k.id),
      responsable: k.responsable, responsableNombre: k.responsable ? nombres.get(k.responsable.toLowerCase()) || k.responsable : null,
      rutas: nRutas.get(k.companyId) || 0, combis: nCombis.get(k.companyId) || 0,
      asuntos: abiertos.get(k.id) || 0, ultimoContacto: ultima.get(k.id) || null,
    }));
  }

  function cliente(id) {
    const k = clientes().find(x => x.id === Number(id));
    if (!k) return { error: 'Ese cliente no existe', status: 404 };
    const nombres = nombresDe(db);
    const firmar = (u) => nombres.get(String(u).toLowerCase()) || u;
    const contactos = db.prepare('SELECT id, nombre, cargo, telefono FROM central_contactos WHERE clienteId = ? ORDER BY id').all(k.id);
    const notas = db.prepare('SELECT id, tipo, texto, autor, creadoEn FROM central_notas WHERE clienteId = ? ORDER BY id DESC LIMIT 60').all(k.id)
      .map(n => ({ ...n, autor: firmar(n.autor) }));
    const crudo = clienteCrudo(id);
    return {
      ok: true, cliente: { ...k, telefonoCentral: crudo.telefonoCentral || null }, contactos, notas,
      asuntos: asuntos({ clienteId: k.id }),
      mensajes: k.companyId ? conversacion(k.companyId) : [],
      lineas: k.companyId ? db.prepare(`
        SELECT p.dia, p.autor, l.estado, l.nota FROM central_parte_lineas l JOIN central_partes p ON p.id = l.parteId
        WHERE l.companyId = ? ORDER BY p.dia DESC, p.id DESC LIMIT 10`).all(k.companyId).map(x => ({ ...x, autor: firmar(x.autor) })) : [],
    };
  }

  function altaCliente({ nombre } = {}) {
    const n = texto(nombre, 80);
    if (!n) return { error: 'Falta el nombre de la cooperativa' };
    if (clientesCrudos().some(k => k.nombre.toLowerCase() === n.toLowerCase())) return { error: 'Ya hay una cooperativa con ese nombre' };
    const id = db.prepare("INSERT INTO central_clientes (nombre, etapa, creadoEn) VALUES (?, 'conversando', ?)").run(n, Date.now()).lastInsertRowid;
    return { ok: true, id: Number(id), nombre: n };
  }

  function editarCliente(id, { etapa, responsable, nombre } = {}) {
    const k = clienteCrudo(id);
    if (!k) return { error: 'Ese cliente no existe', status: 404 };
    if (etapa !== undefined && !ETAPAS.includes(etapa)) return { error: 'Esa etapa no existe' };
    let quien = k.responsable;
    if (responsable !== undefined) {
      const c = responsable ? cuentaViva(db, responsable) : null;
      if (responsable && !c) return { error: 'Esa persona no está en el equipo' };
      quien = c ? c.usuario : null;
    }
    // El nombre de una cooperativa del sistema se corrige en su panel: acá
    // solo el de las que todavía no están
    const n = nombre !== undefined && !k.companyId ? texto(nombre, 80) || k.nombre : k.nombre;
    const cambio = (etapa !== undefined && etapa !== k.etapa) || quien !== k.responsable || n !== k.nombre;
    if (cambio) {
      db.prepare('UPDATE central_clientes SET etapa = ?, nombre = ? WHERE id = ?').run(etapa === undefined ? k.etapa : etapa, n, k.id);
      if (responsable !== undefined) db.prepare('UPDATE central_clientes SET responsable = ? WHERE id = ?').run(quien, k.id);
    }
    return { ok: true, cambio, id: k.id, nombre: n, companyId: k.companyId, etapa: etapa || k.etapa, responsable: quien };
  }

  function altaContacto(clienteId, { nombre, cargo, telefono } = {}) {
    const k = clienteCrudo(clienteId);
    if (!k) return { error: 'Ese cliente no existe', status: 404 };
    const n = texto(nombre, 60);
    if (!n) return { error: 'Falta el nombre del contacto' };
    const t = texto(telefono, 20);
    if (t && !/^[+\d][\d\s-]{5,18}$/.test(t)) return { error: 'El teléfono solo lleva números' };
    const id = db.prepare('INSERT INTO central_contactos (clienteId, nombre, cargo, telefono, creadoEn) VALUES (?, ?, ?, ?, ?)')
      .run(k.id, n, texto(cargo, 60) || null, t || null, Date.now()).lastInsertRowid;
    return { ok: true, id: Number(id), companyId: k.companyId };
  }
  // Se borra de verdad: es el dato de una persona y no hay motivo para guardarlo
  function bajaContacto(clienteId, id) {
    const n = db.prepare('DELETE FROM central_contactos WHERE id = ? AND clienteId = ?').run(Number(id), Number(clienteId)).changes;
    return n ? { ok: true } : { error: 'Ese contacto no existe', status: 404 };
  }
  function altaNota(clienteId, quien, { tipo, texto: t } = {}) {
    const k = clienteCrudo(clienteId);
    if (!k) return { error: 'Ese cliente no existe', status: 404 };
    if (!TIPOS_NOTA.includes(tipo)) return { error: 'Falta decir si fue llamada, visita, mensaje o nota' };
    const cuerpo = texto(t, 1000);
    if (!cuerpo) return { error: 'Falta contar qué pasó' };
    const id = db.prepare('INSERT INTO central_notas (clienteId, tipo, texto, autor, creadoEn) VALUES (?, ?, ?, ?, ?)')
      .run(k.id, tipo, cuerpo, quien, Date.now()).lastInsertRowid;
    return { ok: true, id: Number(id), companyId: k.companyId };
  }

  // ─── ASUNTOS ───────────────────────────────────────────────
  function vestirAsunto(a, nombres, ks) {
    const k = a.clienteId ? ks.find(x => x.id === a.clienteId) : null;
    const n = (u) => u ? nombres.get(u.toLowerCase()) || u : null;
    return {
      ...a, urgente: !!a.urgente, pideDecision: !!a.pideDecision,
      cooperativa: k ? k.nombre : null, companyId: k ? k.companyId : null,
      responsableNombre: n(a.responsable), creadoPorNombre: n(a.creadoPor), resueltoPorNombre: n(a.resueltoPor),
      vencido: !a.resueltoEn && !!a.vence && a.vence < diaDe(),
    };
  }
  function asuntos({ routeId, clienteId, resueltos } = {}) {
    const nombres = nombresDe(db), ks = clientesCrudos();
    const filas = db.prepare(`
      SELECT a.*, (SELECT COUNT(*) FROM central_comentarios c WHERE c.asuntoId = a.id AND c.tipo = 'comentario') AS comentarios
      FROM central_asuntos a
      WHERE (@ruta IS NULL OR routeId = @ruta) AND (@cliente IS NULL OR clienteId = @cliente)
        AND ${resueltos ? 'resueltoEn IS NOT NULL' : 'resueltoEn IS NULL'}
      ORDER BY ${resueltos ? 'resueltoEn DESC' : 'pideDecision DESC, urgente DESC, COALESCE(vence, \'9999\'), movidoEn DESC'} LIMIT 200`)
      .all({ ruta: routeId || null, cliente: clienteId || null });
    return filas.map(a => vestirAsunto(a, nombres, ks));
  }
  function asunto(id) {
    const a = db.prepare('SELECT * FROM central_asuntos WHERE id = ?').get(Number(id));
    if (!a) return { error: 'Ese asunto no existe', status: 404 };
    const nombres = nombresDe(db);
    return {
      ok: true, asunto: vestirAsunto(a, nombres, clientesCrudos()),
      hilo: db.prepare('SELECT id, tipo, autor, texto, creadoEn FROM central_comentarios WHERE asuntoId = ? ORDER BY id').all(a.id)
        .map(c => ({ ...c, autor: nombres.get(c.autor.toLowerCase()) || c.autor })),
    };
  }
  function altaAsunto(quien, d = {}) {
    const titulo = texto(d.titulo, 120);
    if (!titulo) return { error: 'Falta decir qué pasa' };
    let clienteId = d.clienteId ? Number(d.clienteId) : null, routeId = null;
    if (d.routeId) {
      const r = db.prepare('SELECT routeId, companyId FROM routes WHERE routeId = ?').get(String(d.routeId));
      if (!r) return { error: 'Esa ruta no existe' };
      routeId = r.routeId;
      const k = clientesCrudos().find(x => x.companyId === r.companyId);
      if (clienteId && k && k.id !== clienteId) return { error: 'Esa ruta es de otra cooperativa' };
      clienteId = k ? k.id : clienteId;
    }
    if (clienteId && !clienteCrudo(clienteId)) return { error: 'Esa cooperativa no existe' };
    const resp = d.responsable ? cuentaViva(db, d.responsable) : null;
    if (d.responsable && !resp) return { error: 'Esa persona no está en el equipo' };
    if (d.vence && !diaValido(d.vence)) return { error: 'La fecha no se entiende' };
    const ahora = Date.now();
    const id = db.prepare(`INSERT INTO central_asuntos
      (titulo, detalle, clienteId, routeId, urgente, pideDecision, responsable, vence, creadoPor, creadoEn, movidoEn)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(titulo, texto(d.detalle, 2000) || null, clienteId, routeId, d.urgente ? 1 : 0, d.pideDecision ? 1 : 0,
        resp ? resp.usuario : quien, d.vence || null, quien, ahora, ahora).lastInsertRowid;
    return { ok: true, id: Number(id), titulo, companyId: clienteId ? clienteCrudo(clienteId).companyId : null, routeId };
  }
  function editarAsunto(id, quien, d = {}) {
    const a = db.prepare('SELECT * FROM central_asuntos WHERE id = ?').get(Number(id));
    if (!a) return { error: 'Ese asunto no existe', status: 404 };
    let resp = a.responsable;
    if (d.responsable !== undefined) {
      const c = d.responsable ? cuentaViva(db, d.responsable) : null;
      if (d.responsable && !c) return { error: 'Esa persona no está en el equipo' };
      resp = c ? c.usuario : null;
    }
    if (d.vence && !diaValido(d.vence)) return { error: 'La fecha no se entiende' };
    if (a.resueltoEn) return { error: 'Ese asunto ya está resuelto. Para cambiarlo, vuelve a abrirlo.', status: 409 };
    const urgente = d.urgente === undefined ? a.urgente : d.urgente ? 1 : 0;
    const pide = d.pideDecision === undefined ? a.pideDecision : d.pideDecision ? 1 : 0;
    const vence = d.vence === undefined ? a.vence : d.vence || null;
    const que = [];
    if (urgente !== a.urgente) que.push(urgente ? 'urgente' : 'ya no es urgente');
    if (vence !== a.vence) que.push(vence ? `para el ${vence}` : 'sin fecha');
    // Quién le sacó el «espera decisión» o a quién se lo pasaron queda en el
    // hilo, a la vista: si no, un asunto se cae de la lista de dirección y
    // nadie sabe por qué
    const cambios = [];
    if (d.pideDecision !== undefined && !!d.pideDecision !== !!a.pideDecision) cambios.push(d.pideDecision ? 'pidió la decisión de dirección' : 'quitó el pedido de decisión');
    if ((resp || '').toLowerCase() !== (a.responsable || '').toLowerCase()) cambios.push(resp ? `lo dejó a cargo de ${nombresDe(db).get(resp.toLowerCase()) || resp}` : 'lo dejó sin nadie a cargo');
    que.push(...cambios);
    // Sin cambios no se toca nada: si no, un pedido vacío repetido lo subía en
    // la lista y llenaba la auditoría
    if (que.length) db.transaction(() => {
      const ahora = Date.now();
      db.prepare('UPDATE central_asuntos SET urgente = ?, pideDecision = ?, responsable = ?, vence = ?, movidoEn = ? WHERE id = ?')
        .run(urgente, pide, resp, vence, ahora, a.id);
      for (const c of cambios) db.prepare("INSERT INTO central_comentarios (asuntoId, tipo, autor, texto, creadoEn) VALUES (?, 'cambio', ?, ?, ?)").run(a.id, quien, c, ahora);
    })();
    return { ok: true, id: a.id, titulo: a.titulo, cambios: que };
  }
  // tipo: 'comentario' | 'decision' (solo dirección) | 'resuelto' | 'reabierto'
  function moverAsunto(id, quien, tipo, t) {
    const a = db.prepare('SELECT * FROM central_asuntos WHERE id = ?').get(Number(id));
    if (!a) return { error: 'Ese asunto no existe', status: 404 };
    const cuerpo = texto(t, 2000);
    if ((tipo === 'comentario' || tipo === 'decision') && !cuerpo) return { error: 'El mensaje está vacío' };
    if (a.resueltoEn && (tipo === 'comentario' || tipo === 'decision')) return { error: 'Ese asunto ya está resuelto. Para seguir, vuelve a abrirlo.', status: 409 };
    if (tipo === 'resuelto' && a.resueltoEn) return { error: 'Ese asunto ya estaba resuelto', status: 409 };
    if (tipo === 'reabierto' && !a.resueltoEn) return { error: 'Ese asunto ya está abierto', status: 409 };
    const ahora = Date.now();
    db.transaction(() => {
      db.prepare('INSERT INTO central_comentarios (asuntoId, tipo, autor, texto, creadoEn) VALUES (?, ?, ?, ?, ?)')
        .run(a.id, tipo, quien, cuerpo || null, ahora);
      if (tipo === 'decision') db.prepare('UPDATE central_asuntos SET pideDecision = 0 WHERE id = ?').run(a.id);
      if (tipo === 'resuelto') db.prepare('UPDATE central_asuntos SET resueltoEn = ?, resueltoPor = ?, pideDecision = 0 WHERE id = ?').run(ahora, quien, a.id);
      if (tipo === 'reabierto') db.prepare('UPDATE central_asuntos SET resueltoEn = NULL, resueltoPor = NULL WHERE id = ?').run(a.id);
      db.prepare('UPDATE central_asuntos SET movidoEn = ? WHERE id = ?').run(ahora, a.id);
    })();
    return { ok: true, id: a.id, titulo: a.titulo };
  }

  // ─── EL PARTE DEL DÍA ──────────────────────────────────────
  // De qué cooperativas habla cada uno: las que tiene a cargo. Si todavía no
  // se repartieron, de todas las que están en servicio o en prueba: un
  // equipo de una persona no tiene que asignarse nada para poder informar.
  function aCargoDe(usuario) {
    const enMarcha = clientesCrudos().filter(k => k.companyId && !k.suspendida && (k.etapa === 'servicio' || k.etapa === 'prueba'));
    const suyas = enMarcha.filter(k => k.responsable && k.responsable.toLowerCase() === usuario.toLowerCase());
    if (suyas.length) return suyas;
    return enMarcha.some(k => k.responsable) ? enMarcha.filter(k => !k.responsable) : enMarcha;
  }

  // Los números de una cooperativa en este momento, para ponerlos al lado de
  // lo que escribe la persona. Nadie copia cifras a mano. Si el parte es del
  // día que acaba de cerrar, van los de ESE día: lo de este momento no es suyo.
  function fotoDe(rs, companyId, dia = diaDe()) {
    const suyas = rs.filter(r => r.companyId === companyId);
    const s = (f) => suyas.reduce((a, r) => a + f(r), 0);
    if (dia !== diaDe()) {
      const d = new Map(suyas.map(r => [r.routeId, historia(r.routeId, r.vivo.objetivoMin).find(x => x.dia === dia) || { combis: 0, vueltas: 0, cumplen: 0, juzgadas: 0 }]));
      const h = (c) => s(r => d.get(r.routeId)[c]);
      return { rutas: suyas.length, trabajando: suyas.filter(r => d.get(r.routeId).combis).length, combisHoy: h('combis'), flota: s(r => r.vivo.flota),
        vueltas: h('vueltas'), sinSenal: 0, sos: 0, enObjetivo: h('cumplen'), brechas: h('juzgadas') };
    }
    return {
      rutas: suyas.length, trabajando: suyas.filter(r => r.vivo.enRuta).length,
      combisHoy: s(r => r.hoy.combis), flota: s(r => r.vivo.flota), vueltas: s(r => r.hoy.vueltas),
      sinSenal: s(r => r.vivo.sinSenal), sos: s(r => r.vivo.sos.length),
      enObjetivo: s(r => r.vivo.brechas.verde),
      brechas: s(r => r.vivo.brechas.verde + r.vivo.brechas.ambar + r.vivo.brechas.rojo),
    };
  }

  function vestirParte(p, nombres, ks) {
    return {
      ...p, autorNombre: nombres.get(p.autor.toLowerCase()) || p.autor,
      // Qué versión se está mirando, y si lo que pide sigue sin respuesta: la
      // que se dio antes de corregirlo contestaba otra cosa
      version: p.editadoEn || p.creadoEn, pideRespuesta: !!p.necesito && !(p.respuestaEn >= (p.editadoEn || p.creadoEn)),
      lineas: db.prepare('SELECT companyId, estado, nota, foto FROM central_parte_lineas WHERE parteId = ?').all(p.id)
        .map(l => ({ ...l, foto: l.foto ? JSON.parse(l.foto) : null, cooperativa: (ks.find(k => k.companyId === l.companyId) || {}).nombre || l.companyId }))
        .sort((a, b) => ESTADOS_PARTE.indexOf(b.estado) - ESTADOS_PARTE.indexOf(a.estado) || a.cooperativa.localeCompare(b.cooperativa)),
    };
  }

  function borrador(usuario) {
    const rs = rutas(), avisos = atencion(rs), dia = diaDe();
    const mio = db.prepare('SELECT * FROM central_partes WHERE dia = ? AND autor = ?').get(dia, usuario);
    return {
      dia, parte: mio ? vestirParte(mio, nombresDe(db), clientesCrudos()) : null,
      cooperativas: aCargoDe(usuario).map(k => ({
        companyId: k.companyId, nombre: k.nombre, iniciales: marca.iniciales(k.nombre), color: marca.colorDe(k.companyId),
        rutas: rs.filter(r => r.companyId === k.companyId).map(r => r.routeId),
        foto: fotoDe(rs, k.companyId),
        senales: avisos.filter(a => a.companyId === k.companyId && a.tipo !== 'asunto-vencido').map(a => ({ nivel: a.nivel, titulo: a.titulo, routeId: a.routeId })),
      })),
    };
  }

  // El día lo dice la página: el parte que se empezó anoche y se mandó pasada
  // la medianoche es de AYER. Antes caía en hoy, y el de hoy después lo pisaba.
  // Hasta el mediodía se puede; más tarde ese día ya se cerró.
  function diaDelParte(v) {
    const hoy = diaDe();
    if (v === undefined || v === null || v === hoy) return hoy;
    return v === restarDias(hoy, 1) && new Date(Date.now()).getHours() < 12 ? v : null;
  }

  function guardarParte(usuario, d = {}) {
    const dia = diaDelParte(d.dia);
    if (!dia) return { error: 'Ese parte era de otro día, que ya cerró. Copia lo que escribiste y vuelve a cargar la página.', status: 409 };
    const resumen = texto(d.resumen, 2000);
    if (!resumen) return { error: 'Falta contar cómo estuvo el día' };
    const suyas = new Map(aCargoDe(usuario).map(k => [k.companyId, k]));
    const lineas = Array.isArray(d.lineas) ? d.lineas : [];
    const limpias = new Map();
    for (const l of lineas) {
      const k = suyas.get(String(l && l.companyId));
      if (!k) return { error: 'Hay una cooperativa que no está a tu cargo' };
      if (!ESTADOS_PARTE.includes(l.estado)) return { error: `Falta marcar cómo está ${k.nombre}` };
      const nota = texto(l.nota, 1000);
      if (l.estado !== 'bien' && !nota) return { error: `Cuenta qué pasa en ${k.nombre}` };
      limpias.set(k.companyId, { estado: l.estado, nota });
    }
    for (const [id, k] of suyas) if (!limpias.has(id)) return { error: `Falta marcar cómo está ${k.nombre}` };

    const rs = rutas(), ahora = Date.now();
    const previo = db.prepare('SELECT * FROM central_partes WHERE dia = ? AND autor = ?').get(dia, usuario);
    let id;
    db.transaction(() => {
      if (previo) {
        id = previo.id;
        db.prepare('UPDATE central_partes SET resumen = ?, necesito = ?, editadoEn = ?, vistoEn = NULL, vistoPor = NULL WHERE id = ?')
          .run(resumen, texto(d.necesito, 1000) || null, ahora, id);
        db.prepare('DELETE FROM central_parte_lineas WHERE parteId = ?').run(id);
      } else {
        id = Number(db.prepare('INSERT INTO central_partes (dia, autor, resumen, necesito, creadoEn) VALUES (?, ?, ?, ?, ?)')
          .run(dia, usuario, resumen, texto(d.necesito, 1000) || null, ahora).lastInsertRowid);
      }
      const poner = db.prepare('INSERT INTO central_parte_lineas (parteId, companyId, estado, nota, foto) VALUES (?, ?, ?, ?, ?)');
      for (const [companyId, l] of limpias) poner.run(id, companyId, l.estado, l.nota || null, JSON.stringify(fotoDe(rs, companyId, dia)));
    })();
    return { ok: true, id, dia, corregido: !!previo, lineas: limpias.size };
  }

  // Los partes de un día. Dirección ve todos y quién falta; cada trabajador,
  // los suyos. `autor` null = todos.
  function partes(dia, autor) {
    const nombres = nombresDe(db), ks = clientesCrudos();
    const filas = db.prepare(`SELECT * FROM central_partes WHERE dia = @dia AND (@autor IS NULL OR autor = @autor) ORDER BY creadoEn`)
      .all({ dia, autor: autor || null }).map(p => vestirParte(p, nombres, ks));
    const equipo = db.prepare("SELECT usuario, nombre, creadoEn FROM central_cuentas WHERE activa = 1 AND rol = 'equipo' ORDER BY nombre").all();
    const faltan = autor ? [] : equipo
      .filter(c => diaDe(c.creadoEn) <= dia && !filas.some(p => p.autor.toLowerCase() === c.usuario.toLowerCase()))
      .map(c => ({ usuario: c.usuario, nombre: c.nombre }));
    // La tira de los últimos 14 días: cuántos entregaron, para encontrar un hueco
    const cuenta = new Map(db.prepare(`SELECT dia, COUNT(*) n, SUM(vistoEn IS NULL) s FROM central_partes WHERE dia >= ? AND (? IS NULL OR autor = ?) GROUP BY dia`)
      .all(restarDias(diaDe(), 13), autor || null, autor || null).map(f => [f.dia, f]));
    const tira = [];
    for (let i = 13; i >= 0; i--) { const x = restarDias(diaDe(), i); const c = cuenta.get(x); tira.push({ dia: x, partes: c ? c.n : 0, sinLeer: c ? c.s : 0 }); }
    return { dia, partes: filas, faltan, esperados: autor ? 1 : equipo.length, tira };
  }
  // `version` es la que se estaba leyendo: si la persona lo corrigió mientras
  // tanto, darlo por leído sería mentira.
  function parteVisto(id, quien, { respuesta, version } = {}) {
    const p = db.prepare('SELECT * FROM central_partes WHERE id = ?').get(Number(id));
    if (!p) return { error: 'Ese parte no existe', status: 404 };
    if (version !== undefined && version !== (p.editadoEn || p.creadoEn)) return { error: 'Lo corrigieron mientras lo leías. Acá está la versión nueva.', status: 409 };
    const r = texto(respuesta, 1000);
    const ahora = Date.now();
    db.prepare('UPDATE central_partes SET vistoEn = COALESCE(vistoEn, ?), vistoPor = COALESCE(vistoPor, ?) WHERE id = ?').run(ahora, quien, p.id);
    if (r) db.prepare('UPDATE central_partes SET respuesta = ?, respuestaEn = ? WHERE id = ?').run(r, ahora, p.id);
    return { ok: true, id: p.id, autor: p.autor, respondido: !!r };
  }

  // ─── MENSAJES CON LAS COOPERATIVAS ─────────────────────────
  // De ida es el AVISO que ya existía (`notices`: banner en Despacho hasta
  // que alguien lo marca visto). De vuelta, lo que Despacho contesta.
  function conversacion(companyId) {
    const avisos = db.prepare('SELECT id, routeId, texto, creadoEn, vistoEn, vistoPor FROM notices WHERE companyId = ? ORDER BY id DESC LIMIT 40')
      .all(companyId).map(a => ({ ...a, de: 'central' }));
    const vueltas = db.prepare('SELECT id, noticeId, autor, texto, creadoEn, vistoEn FROM central_respuestas WHERE companyId = ? ORDER BY id DESC LIMIT 40')
      .all(companyId).map(r => ({ ...r, de: 'cooperativa' }));
    return [...avisos, ...vueltas].sort((a, b) => a.creadoEn - b.creadoEn);
  }
  function mensajes() {
    const ultimo = db.prepare(`
      SELECT companyId, MAX(creadoEn) t FROM (
        SELECT companyId, creadoEn FROM notices UNION ALL SELECT companyId, creadoEn FROM central_respuestas) GROUP BY companyId`);
    const t = new Map(ultimo.all().map(f => [f.companyId, f.t]));
    const sinLeer = new Map(db.prepare('SELECT companyId, COUNT(*) n FROM central_respuestas WHERE vistoEn IS NULL GROUP BY companyId').all().map(f => [f.companyId, f.n]));
    const sinVer = new Map(db.prepare('SELECT companyId, COUNT(*) n FROM notices WHERE vistoEn IS NULL GROUP BY companyId').all().map(f => [f.companyId, f.n]));
    return clientes().filter(k => k.companyId && !k.suspendida).map(k => ({
      clienteId: k.id, companyId: k.companyId, nombre: k.nombre, iniciales: k.iniciales, color: k.color,
      ultimo: t.get(k.companyId) || null, porLeer: sinLeer.get(k.companyId) || 0, sinVer: sinVer.get(k.companyId) || 0,
      paneles: panelesDe(k.companyId), hilo: conversacion(k.companyId).slice(-20),
    })).sort((a, b) => b.porLeer - a.porLeer || (b.ultimo || 0) - (a.ultimo || 0) || a.nombre.localeCompare(b.nombre));
  }
  // Todas o ninguna: con una cooperativa mal escrita no sale el aviso a las
  // demás, que obligaría a adivinar a quiénes les llegó.
  function mandarAviso({ companyIds, texto: t } = {}) {
    const ids = [...new Set((Array.isArray(companyIds) ? companyIds : []).map(String))];
    if (!ids.length) return { error: 'Elige al menos una cooperativa' };
    if (!texto(t, coop.AVISO_MAX)) return { error: 'El aviso está vacío' };
    const vivas = new Set(db.prepare('SELECT companyId FROM companies WHERE activa = 1').all().map(c => c.companyId));
    const mala = ids.find(x => !vivas.has(x));
    if (mala) return { error: `${mala} no existe o está suspendida` };
    const salidos = db.transaction(() => ids.map(companyId => coop.aviso(db, { companyId, texto: t })))();
    return { ok: true, avisos: salidos };
  }
  // ─── REINTENTAR SIN DUPLICAR ───────────────────────────────
  // Si la respuesta se perdió en el camino, la página no sabe si llegó y manda
  // de nuevo con la MISMA clave: acá se contesta lo de la primera vez y no se
  // hace nada. En la base y no en memoria: entre un intento y otro puede haber
  // un despliegue. La clave lleva el contenido adentro: si lo cambiaron, es
  // otro envío y no una repetición.
  const ENVIO_MS = 24 * 3600_000;
  const envio = {
    clave: (e, ...partes) => typeof e === 'string' && /^[\w-]{8,64}$/.test(e)
      ? crypto.createHash('sha256').update(JSON.stringify([e, ...partes])).digest('hex') : null,
    ver: (clave) => { const f = clave && db.prepare('SELECT respuesta FROM central_envios WHERE clave = ?').get(clave); return f ? JSON.parse(f.respuesta) : null; },
    guardar: (clave, r) => { if (clave) db.prepare('INSERT OR IGNORE INTO central_envios (clave, respuesta, creadoEn) VALUES (?, ?, ?)').run(clave, JSON.stringify(r), Date.now()); },
    podar: () => db.prepare('DELETE FROM central_envios WHERE creadoEn < ?').run(Date.now() - ENVIO_MS),
  };

  const RESPUESTAS_POR_HORA = 60;   // por cooperativa: más que eso no es una persona escribiendo
  function responder({ companyId, noticeId, autor, texto: t, envio: e }) {
    const cuerpo = texto(t, 500);
    if (!cuerpo) return { error: 'El mensaje está vacío' };
    const clave = envio.clave(e, companyId, autor, noticeId || null, cuerpo), ya = envio.ver(clave);
    if (ya) return { ...ya, repetido: true };
    if (db.prepare('SELECT COUNT(*) n FROM central_respuestas WHERE companyId = ? AND creadoEn > ?').get(companyId, Date.now() - 3600_000).n >= RESPUESTAS_POR_HORA) {
      return { error: 'Van demasiados mensajes en la última hora. Espera un rato.', status: 429 };
    }
    const id = db.prepare('INSERT INTO central_respuestas (companyId, noticeId, autor, texto, creadoEn) VALUES (?, ?, ?, ?, ?)')
      .run(companyId, noticeId || null, autor, cuerpo, Date.now()).lastInsertRowid;
    const r = { ok: true, id: Number(id), texto: cuerpo };
    envio.guardar(clave, r);
    return r;
  }
  function leerRespuestas(companyId, quien) {
    return db.prepare('UPDATE central_respuestas SET vistoEn = ?, vistoPor = ? WHERE companyId = ? AND vistoEn IS NULL')
      .run(Date.now(), quien, String(companyId)).changes;
  }

  // ─── LOS NÚMEROS DE LA NAVEGACIÓN ──────────────────────────
  function pendientes(cuenta) {
    const uno = (sql, ...a) => db.prepare(sql).get(...a).n;
    const dir = cuenta.rol === 'direccion';
    const dia = diaDe();
    return {
      partes: dir ? uno('SELECT COUNT(*) n FROM central_partes WHERE vistoEn IS NULL AND dia >= ?', restarDias(dia, 13)) : 0,   // los que la pantalla alcanza a mostrar
      miParte: !dir && !db.prepare('SELECT 1 FROM central_partes WHERE dia = ? AND autor = ?').get(dia, cuenta.usuario),
      decisiones: uno('SELECT COUNT(*) n FROM central_asuntos WHERE resueltoEn IS NULL AND pideDecision = 1'),
      asuntos: dir ? uno('SELECT COUNT(*) n FROM central_asuntos WHERE resueltoEn IS NULL AND pideDecision = 1')
        : uno('SELECT COUNT(*) n FROM central_asuntos WHERE resueltoEn IS NULL AND responsable = ?', cuenta.usuario),
      mensajes: uno('SELECT COUNT(*) n FROM central_respuestas WHERE vistoEn IS NULL'),
    };
  }

  return {
    tablero, ruta, senal, senalDeRuta, clientes, cliente, altaCliente, editarCliente, altaContacto, bajaContacto, altaNota,
    asuntos, asunto, altaAsunto, editarAsunto, moverAsunto,
    borrador, guardarParte, partes, parteVisto,
    mensajes, mandarAviso, responder, leerRespuestas, pendientes, envio, diaDe, diaValido,
  };
}

const coma = (n) => String(n).replace('.', ',');
const lista = (xs) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;

module.exports = { crearCentral, crearTablas, cuentas, guardarCuenta, cuentaPublica, claveFloja, diaDe, ROLES, ETAPAS };
