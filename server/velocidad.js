// La velocidad y la caja negra (22/12).
//
// TRES COSAS DISTINTAS, cada una con su plazo:
//   - el DETALLE: por dónde y a qué velocidad fue cada combi. Se borra solo a
//     las DETALLE_MS (72 horas). Vive en un archivo APARTE (…-caja.db) que no
//     entra en los respaldos: si entrara, «se borra a los tres días» sería
//     mentira mientras quedara una copia;
//   - los EXCESOS sostenidos: hora, lugar, máxima y precisión del GPS. Nunca
//     un pico suelto: hacen falta varias lecturas seguidas;
//   - lo CONGELADO: con un SOS, o a pedido de la gerencia, los minutos de
//     antes y de después se copian a la base. La base rechaza cambiarlos o
//     borrarlos antes de su plazo (disparadores de SQLite), y al cerrarse
//     quedan con una huella SHA-256 que también va a la Actividad.
//
// SON HECHOS, NO CULPAS. Nada de acá dice quién tuvo la culpa de nada.
//
// Una velocidad que el teléfono no dio es `null` y no 0: «no se sabe» no es
// «estaba detenido», y en un accidente la diferencia es todo.

'use strict';

const fs = require('fs');
const crypto = require('crypto');

const HORA = 3600_000, DIA = 24 * HORA;
const DETALLE_MS = 72 * HORA;
const LECTURAS_MIN = 3, SOSTENIDO_MS = 10_000;  // tres lecturas y diez segundos
const CORTE_MS = 20_000;                        // con más de esto entre dos, no es «seguido»
const PRECISION_MAX = 30;                       // metros: con peor señal no se juzga
const TOLERANCIA_KMH = 5;                       // margen del aparato
const ANTES_MS = 30 * 60_000, DESPUES_MS = 10 * 60_000;
const SELLO_MS = 30 * 60_000;                   // se espera lo que el teléfono traía sin señal
const GUARDA_SOS_DIAS = 365, GUARDA_ACCIDENTE_DIAS = 5 * 365;

// Lo que dijo el aparato: km/h, o null si no lo sabe
const velocidadDe = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

// Excesos sostenidos. `posicion` devuelve el exceso cuando TERMINA.
function crearDetectorDeExcesos() {
  const vivos = new Map();
  function cerrar(id) {
    const e = vivos.get(id);
    vivos.delete(id);
    if (!e || e.n < LECTURAS_MIN || e.ultima - e.desde < SOSTENIDO_MS) return null;
    // La MENOR de cada tres seguidas y no la más alta: un pico no la mueve
    return { ...e.donde, desde: e.desde, hasta: e.ultima, lecturas: e.n, maxKmh: Math.round(e.sostenida), precision: e.precision };
  }
  function posicion(id, p) {
    const kmh = velocidadDe(p.kmh), e = vivos.get(id);
    if (e && p.cuando <= e.ultima) return null;     // atrasada: no se mezcla
    const sirve = kmh != null && Number.isFinite(p.precision) && p.precision <= PRECISION_MAX && !p.dudosa;
    const pasa = sirve && kmh > p.limite + TOLERANCIA_KMH;
    let cerrado = null;
    if (e && (!pasa || p.cuando - e.ultima > CORTE_MS || e.donde.personId !== p.personId)) cerrado = cerrar(id);
    if (!pasa) return cerrado;
    const v = vivos.get(id);
    if (!v) {
      vivos.set(id, { desde: p.cuando, ultima: p.cuando, n: 1, tres: [kmh], sostenida: 0, precision: p.precision,
        donde: { vehicleId: id, personId: p.personId, routeId: p.routeId, companyId: p.companyId, limite: p.limite, lat: p.lat, lng: p.lng } });
      return cerrado;
    }
    v.ultima = p.cuando; v.n++; v.precision = Math.max(v.precision, p.precision);
    v.tres = [...v.tres, kmh].slice(-LECTURAS_MIN);
    if (v.tres.length === LECTURAS_MIN) {
      const menor = Math.min(...v.tres);
      if (menor > v.sostenida) { v.sostenida = menor; v.donde.lat = p.lat; v.donde.lng = p.lng; }
    }
    return cerrado;
  }
  return { posicion, cerrar, abiertos: () => [...vivos].map(([id, e]) => ({ id, ultima: e.ultima })) };
}

// El detalle de una persona, resumido por kilómetro: promedio (metros sobre
// tiempo, detenciones incluidas) y la máxima sostenida.
function porKilometro(filas, idaM) {
  const bloques = new Map();
  let maxima = null, tres = [];
  for (let i = 0; i < filas.length; i++) {
    const a = filas[i - 1], b = filas[i];
    const sigue = a && a.vehicleId === b.vehicleId && a.largoM === b.largoM && b.cuando - a.cuando <= CORTE_MS;
    if (!sigue) tres = [];
    if (b.kmh != null && b.precision != null && b.precision <= PRECISION_MAX) tres = [...tres, b.kmh].slice(-LECTURAS_MIN); else tres = [];
    const sostenida = tres.length === LECTURAS_MIN ? Math.min(...tres) : null;
    if (sostenida != null) maxima = Math.max(maxima ?? 0, sostenida);
    if (b.recorridoM == null) continue;
    const vuelta = b.recorridoM >= idaM, km = Math.floor((vuelta ? b.recorridoM - idaM : b.recorridoM) / 1000);
    const k = `${vuelta ? 1 : 0}|${km}`;
    if (!bloques.has(k)) bloques.set(k, { leg: vuelta ? 'vuelta' : 'ida', km, metros: 0, ms: 0, maxima: null });
    const q = bloques.get(k);
    if (sostenida != null) q.maxima = Math.max(q.maxima ?? 0, sostenida);
    if (!sigue || a.recorridoM == null) continue;
    const avance = b.recorridoM - a.recorridoM, dt = b.cuando - a.cuando;
    if (dt <= 0 || avance < -50 || avance > 35 * dt / 1000 + 50) continue;   // otra vuelta, o un salto
    q.metros += Math.max(0, avance); q.ms += dt;
  }
  const tramos = [...bloques.values()].filter(q => q.ms >= 20_000)
    .map(q => ({ leg: q.leg, km: q.km, promedio: Math.round(q.metros / q.ms * 3600), maxima: q.maxima == null ? null : Math.round(q.maxima) }))
    .sort((a, b) => (a.leg === b.leg ? a.km - b.km : a.leg === 'ida' ? -1 : 1));
  return { tramos, maxima: maxima == null ? null : Math.round(maxima) };
}

function crearCaja({ db, Database, ahora = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS excesos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicleId TEXT NOT NULL, personId TEXT NOT NULL, routeId TEXT, companyId TEXT NOT NULL,
      startedAt INTEGER NOT NULL, durationSec INTEGER NOT NULL,
      maxKmh INTEGER NOT NULL, limiteKmh INTEGER NOT NULL,
      lat REAL, lng REAL, precision INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_excesos_persona ON excesos (personId, startedAt);
    CREATE TABLE IF NOT EXISTS cajas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      companyId TEXT NOT NULL, vehicleId TEXT NOT NULL, routeId TEXT,
      sosId INTEGER, motivo TEXT NOT NULL,
      cuando INTEGER NOT NULL, desde INTEGER NOT NULL, hasta INTEGER NOT NULL,
      creadaEn INTEGER NOT NULL, creadaPor TEXT NOT NULL,
      guardarHasta INTEGER NOT NULL,
      selladaEn INTEGER, huella TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_cajas_empresa ON cajas (companyId, cuando);
    CREATE TABLE IF NOT EXISTS cajas_puntos (
      cajaId INTEGER NOT NULL, cuando INTEGER NOT NULL, personId TEXT,
      lat REAL NOT NULL, lng REAL NOT NULL, kmh REAL, precision INTEGER, dudosa INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (cajaId, cuando)
    ) WITHOUT ROWID;
    -- Nadie las cambia: ni el panel, ni un error de este programa. Lo único
    -- que se puede es sellarlas una vez y guardarlas por MÁS tiempo.
    CREATE TRIGGER IF NOT EXISTS cajas_no_se_cambian BEFORE UPDATE ON cajas
      WHEN NEW.id IS NOT OLD.id OR NEW.companyId IS NOT OLD.companyId OR NEW.vehicleId IS NOT OLD.vehicleId
        OR NEW.routeId IS NOT OLD.routeId OR NEW.sosId IS NOT OLD.sosId OR NEW.cuando IS NOT OLD.cuando
        OR NEW.desde IS NOT OLD.desde OR NEW.hasta IS NOT OLD.hasta OR NEW.creadaEn IS NOT OLD.creadaEn
        OR NEW.creadaPor IS NOT OLD.creadaPor OR NEW.motivo IS NOT OLD.motivo
        OR NEW.guardarHasta < OLD.guardarHasta
        OR (OLD.huella IS NOT NULL AND (NEW.huella IS NOT OLD.huella OR NEW.selladaEn IS NOT OLD.selladaEn))
      BEGIN SELECT RAISE(ABORT, 'la caja negra no se modifica'); END;
    CREATE TRIGGER IF NOT EXISTS cajas_no_se_borran BEFORE DELETE ON cajas
      WHEN OLD.guardarHasta > CAST(strftime('%s','now') AS INTEGER) * 1000
      BEGIN SELECT RAISE(ABORT, 'la caja negra no se borra antes de su plazo'); END;
    CREATE TRIGGER IF NOT EXISTS puntos_no_se_cambian BEFORE UPDATE ON cajas_puntos
      BEGIN SELECT RAISE(ABORT, 'la caja negra no se modifica'); END;
    CREATE TRIGGER IF NOT EXISTS puntos_no_se_borran BEFORE DELETE ON cajas_puntos
      WHEN (SELECT guardarHasta FROM cajas WHERE id = OLD.cajaId) > CAST(strftime('%s','now') AS INTEGER) * 1000
      BEGIN SELECT RAISE(ABORT, 'la caja negra no se borra antes de su plazo'); END;
    CREATE TRIGGER IF NOT EXISTS puntos_sellados BEFORE INSERT ON cajas_puntos
      WHEN (SELECT huella FROM cajas WHERE id = NEW.cajaId) IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'la caja negra ya está sellada'); END;
  `);

  // El detalle, en su archivo. Se abre la primera vez que hace falta: una
  // cooperativa que no activó nada no tiene ni el archivo.
  const archivo = db.name && db.name !== ':memory:' ? db.name.replace(/\.db$/, '') + '-caja.db' : ':memory:';
  let det = null, q = null;
  function detalle(crear = true) {
    if (det) return q;
    if (!crear && (archivo === ':memory:' || !fs.existsSync(archivo))) return null;
    det = new Database(archivo);
    det.pragma('journal_mode = WAL');
    det.pragma('synchronous = NORMAL');
    det.pragma('secure_delete = ON');   // borrado es borrado, no «espacio libre»
    det.exec(`CREATE TABLE IF NOT EXISTS detalle (
      vehicleId TEXT NOT NULL, cuando INTEGER NOT NULL, personId TEXT NOT NULL, routeId TEXT,
      lat REAL NOT NULL, lng REAL NOT NULL, kmh REAL, precision INTEGER, dudosa INTEGER NOT NULL DEFAULT 0,
      recorridoM INTEGER, largoM INTEGER,
      PRIMARY KEY (vehicleId, cuando)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_detalle_persona ON detalle (personId, cuando);
    CREATE INDEX IF NOT EXISTS idx_detalle_cuando ON detalle (cuando)`);
    q = {
      meter: det.prepare(`INSERT OR IGNORE INTO detalle VALUES
        (@vehicleId, @cuando, @personId, @routeId, @lat, @lng, @kmh, @precision, @dudosa, @recorridoM, @largoM)`),
      podar: det.prepare('DELETE FROM detalle WHERE cuando < ?'),
      deCombi: det.prepare('SELECT * FROM detalle WHERE vehicleId = ? AND cuando BETWEEN ? AND ? ORDER BY cuando'),
      dePersona: det.prepare('SELECT * FROM detalle WHERE personId = ? AND cuando >= ? ORDER BY vehicleId, cuando'),
    };
    return q;
  }

  const excesos = crearDetectorDeExcesos();
  const meterExceso = db.prepare(`INSERT INTO excesos (vehicleId, personId, routeId, companyId, startedAt, durationSec, maxKmh, limiteKmh, lat, lng, precision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  function guardarExceso(e) {
    if (e) meterExceso.run(e.vehicleId, e.personId, e.routeId, e.companyId, e.desde, Math.round((e.hasta - e.desde) / 1000),
      e.maxKmh, e.limite, e.lat, e.lng, e.precision);
  }
  const punto = db.prepare('INSERT OR IGNORE INTO cajas_puntos VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const sinSellar = new Map();   // id → { vehicleId, desde, hasta }
  for (const c of db.prepare('SELECT id, vehicleId, desde, hasta FROM cajas WHERE huella IS NULL').all()) sinSellar.set(c.id, c);

  function posicion(p) {
    const t = ahora();
    if (p.cuando < t - DETALLE_MS || p.cuando > t + 60_000) return;
    const f = { vehicleId: p.vehicleId, cuando: p.cuando, personId: p.personId, routeId: p.routeId || null, lat: p.lat, lng: p.lng,
      kmh: velocidadDe(p.kmh), precision: Number.isFinite(p.precision) ? p.precision : null, dudosa: p.dudosa ? 1 : 0,
      recorridoM: Number.isFinite(p.recorridoM) ? Math.round(p.recorridoM) : null, largoM: p.largoM ?? null };
    detalle().meter.run(f);
    for (const [id, c] of sinSellar) {
      if (c.vehicleId === f.vehicleId && f.cuando >= c.desde && f.cuando <= c.hasta)
        punto.run(id, f.cuando, f.personId, f.lat, f.lng, f.kmh, f.precision, f.dudosa);
    }
    guardarExceso(excesos.posicion(p.vehicleId, p));
  }

  // Congelar: lo que ya está se copia ahora; lo que falta entra al llegar.
  function congelar({ companyId, vehicleId, routeId = null, sosId = null, motivo, cuando = ahora(), por, accidente = false }) {
    const dias = accidente ? GUARDA_ACCIDENTE_DIAS : GUARDA_SOS_DIAS;
    const desde = cuando - ANTES_MS, hasta = cuando + DESPUES_MS;
    const id = db.transaction(() => {
      const nuevo = db.prepare(`INSERT INTO cajas (companyId, vehicleId, routeId, sosId, motivo, cuando, desde, hasta, creadaEn, creadaPor, guardarHasta)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, vehicleId, routeId, sosId, motivo, cuando, desde, hasta, ahora(), por, ahora() + dias * DIA).lastInsertRowid;
      const d = detalle(false);
      for (const f of d ? d.deCombi.all(vehicleId, desde, hasta) : [])
        punto.run(nuevo, f.cuando, f.personId, f.lat, f.lng, f.kmh, f.precision, f.dudosa);
      return Number(nuevo);
    })();
    sinSellar.set(id, { id, vehicleId, desde, hasta });
    return id;
  }
  // Un accidente se guarda más tiempo. Sólo se alarga: nunca se acorta.
  const esAccidente = (id) => db.prepare('UPDATE cajas SET guardarHasta = MAX(guardarHasta, creadaEn + ?) WHERE id = ?')
    .run(GUARDA_ACCIDENTE_DIAS * DIA, id).changes > 0;

  function huellaDe(id) {
    const c = db.prepare('SELECT id, companyId, vehicleId, routeId, sosId, motivo, cuando, desde, hasta, creadaEn, creadaPor FROM cajas WHERE id = ?').get(id);
    const h = crypto.createHash('sha256').update(JSON.stringify(c));
    for (const x of db.prepare('SELECT * FROM cajas_puntos WHERE cajaId = ? ORDER BY cuando').iterate(id)) h.update(JSON.stringify(x));
    return h.digest('hex');
  }
  // Cada minuto: borra el detalle vencido, cierra los excesos de quien dejó de mandar y sella las cajas
  // que ya esperaron. `alSellar(caja)` lo anota en la Actividad.
  function repasar(alSellar = () => {}) {
    const t = ahora();
    detalle(false)?.podar.run(t - DETALLE_MS);   // 72 horas son 72, no «hasta la próxima poda»
    for (const e of excesos.abiertos()) if (t - e.ultima > 10 * CORTE_MS) guardarExceso(excesos.cerrar(e.id));
    for (const [id, c] of sinSellar) {
      if (t < c.hasta + SELLO_MS) continue;
      const huella = huellaDe(id);
      db.prepare('UPDATE cajas SET huella = ?, selladaEn = ? WHERE id = ? AND huella IS NULL').run(huella, t, id);
      sinSellar.delete(id);
      alSellar(db.prepare('SELECT * FROM cajas WHERE id = ?').get(id));
    }
  }
  function podar(excesosDias) {
    const t = ahora();
    detalle(false)?.podar.run(t - DETALLE_MS);
    db.prepare('DELETE FROM excesos WHERE startedAt < ?').run(t - excesosDias * DIA);
    // Con un minuto de aire: el disparador compara con el reloj de SQLite
    db.transaction(() => {
      db.prepare('DELETE FROM cajas_puntos WHERE cajaId IN (SELECT id FROM cajas WHERE guardarHasta < ?)').run(t - 60_000);
      db.prepare('DELETE FROM cajas WHERE guardarHasta < ?').run(t - 60_000);
    })();
  }

  return {
    posicion, congelar, esAccidente, huellaDe, repasar, podar, archivo,
    detalleDe: (personId, desde) => (detalle(false)?.dePersona.all(personId, Math.max(desde, ahora() - DETALLE_MS)) || []),
    cerrar() { try { det?.close(); } catch {} det = null; q = null; },
  };
}

module.exports = { velocidadDe, crearDetectorDeExcesos, porKilometro, crearCaja,
  DETALLE_MS, ANTES_MS, DESPUES_MS, SELLO_MS, GUARDA_SOS_DIAS, GUARDA_ACCIDENTE_DIAS, TOLERANCIA_KMH };
