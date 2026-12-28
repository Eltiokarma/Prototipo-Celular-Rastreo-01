// La puerta del portal de la central: quién entra y qué puede hacer.
//
// ═══ POR QUÉ NO ES UNA PESTAÑA MÁS DEL PANEL DEL CREADOR ═══
// La clave del creador abre todo: suspender una cooperativa, bajarse la base
// entera, cambiar el recorrido con el que se mide una ruta. Dársela a cada
// trabajador para que mande su parte del día sería darles eso también, y sin
// saber quién hizo qué, porque es una sola clave para todos. Acá cada persona
// tiene SU cuenta, y lo que puede hacer se decide en este archivo.
//
//   CREADOR    la estructura: cooperativas, rutas, trazados, respaldos, y las
//              cuentas de este portal. Sigue siendo una sola clave, la tuya.
//   DIRECCIÓN  ve todo el portal, lee los partes y contesta las decisiones.
//   EQUIPO     ve el estado de las rutas, manda su parte, lleva los asuntos
//              y el seguimiento. Avisos a cooperativas, solo con permiso.
//
// Los tres mundos no se tocan: un token de acá no sirve en /creador ni en
// /admin, y los de allá no sirven acá.
//
// ═══ LA SESIÓN ═══
// En una cookie HttpOnly: el código de la página no puede leerla, y no queda
// nada en localStorage. En la base se guarda la huella, no el token. Dura
// doce horas —una jornada— y sobrevive a un reinicio del servidor: un
// despliegue a mediodía no puede botar a alguien a medio escribir su parte.
// `SameSite=Strict` y el JSON obligatorio cierran los pedidos armados desde
// otra página.
'use strict';

const crypto = require('crypto');
const path = require('path');
const { hashPassword, hashPasswordAsync, verifyPasswordAsync } = require('./base');
const { crearCentral, cuentas, guardarCuenta, cuentaPublica, claveFloja } = require('./central-datos');

// Si alguien puso el panel del creador justo en /central, el portal se corre
// a un costado en vez de taparlo a medias.
const baseDelPortal = (creador) => /^\/central(\/|$)/.test(creador || '') ? '/portal' : '/central';
const COOKIE = 'central_sesion';
const SESION_MS = 12 * 60 * 60_000;
const INTENTOS_CUENTA = 6;            // por cuenta y origen
const INTENTOS_IP = 30;               // una oficina entera sale por la misma IP
const INTENTOS_TODOS = 60;            // por cuenta, sumando todos los orígenes (como en Despacho)
const BLOQUEO_MS = 15 * 60_000;

// Lo que llega en el cuerpo puede ser cualquier cosa. `String({toString:1})`
// tira, y dentro de un manejador async eso dejaba el pedido colgado.
const cadena = (v, max) => typeof v === 'string' && v.length <= max ? v : '';

const huella = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

function montarCentral(app, { db, audit, origenDe, vivoDe, panelesDe, geometriaDe, rutaDelCreador }) {
  const BASE = baseDelPortal(rutaDelCreador);
  const central = crearCentral(db, { vivoDe, panelesDe, geometriaDe });
  // Contra quién comparar cuando el usuario no existe, para que tarde lo mismo
  const NADIE = hashPassword(crypto.randomBytes(16).toString('hex'));

  // Firma con el prefijo `central/`: no es un código válido de cuenta (lleva
  // barra), así que ningún usuario de una cooperativa puede llamarse igual.
  // Va al casillero de la plataforma salvo que se pase la cooperativa, y eso
  // se hace SOLO con los avisos: lo demás es interno —el título de un asunto,
  // en qué etapa está un cliente— y la cooperativa lee su propia auditoría.
  const anotar = (req, accion, sobre, detalle, companyId) =>
    audit('central/' + req.cuenta.usuario, accion, sobre == null ? null : String(sobre), detalle || null, null, companyId || '__plataforma__');

  // ─── INTENTOS ──────────────────────────────────────────────
  const intentos = new Map();   // clave → { n, hasta }
  const bloqueado = (k) => { const e = intentos.get(k); return !!e && e.hasta > Date.now(); };
  const fallo = (k, max) => {
    const e = intentos.get(k) || { n: 0, hasta: 0, en: Date.now() };
    if (Date.now() - e.en > BLOQUEO_MS || (e.hasta && e.hasta <= Date.now())) { e.n = 0; e.hasta = 0; e.en = Date.now(); }
    const corta = ++e.n >= max;
    if (corta) e.hasta = Date.now() + BLOQUEO_MS;
    intentos.delete(k); intentos.set(k, e);
    // Techo de memoria: el que prueba nombres al azar no lo hace crecer sin fin
    if (intentos.size > 20_000) intentos.delete(intentos.keys().next().value);
    return corta;
  };
  // Un acierto perdona SU intento, no los de los demás: con un borrón, el que
  // tuviera una cuenta propia probaba otras sin límite entre login y login.
  const perdonar = (k) => { const e = intentos.get(k); if (e) { e.n = Math.max(0, e.n - 1); e.hasta = 0; } };
  setInterval(() => {
    const ahora = Date.now();
    for (const [k, e] of intentos) if (e.hasta < ahora && ahora - e.en > BLOQUEO_MS) intentos.delete(k);
    try { db.prepare('DELETE FROM central_sesiones WHERE expira < ?').run(ahora); central.envio.podar(); } catch {}
  }, 10 * 60_000).unref();

  // ─── LA SESIÓN ─────────────────────────────────────────────
  const leerCookie = (req) => {
    for (const p of String(req.headers.cookie || '').split(';')) {
      const i = p.indexOf('=');
      if (i > 0 && p.slice(0, i).trim() === COOKIE) return p.slice(i + 1).trim();
    }
    return null;
  };
  const ponerCookie = (req, res, valor, ms) => {
    const https = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
    res.setHeader('Set-Cookie', `${COOKIE}=${valor}; Path=${BASE}; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(ms / 1000)}${https ? '; Secure' : ''}`);
  };
  const cuentaDe = db.prepare(`
    SELECT c.*, s.expira FROM central_sesiones s JOIN central_cuentas c ON c.usuario = s.usuario
    WHERE s.huella = ? AND s.expira > ? AND c.activa = 1`);

  function requiereCentral(req, res, next) {
    const t = leerCookie(req);
    const c = t ? cuentaDe.get(huella(t), Date.now()) : null;
    if (!c) return res.status(401).json({ error: 'Tu sesión terminó. Vuelve a entrar.' });
    req.cuenta = cuentaPublica(c);
    req.tokenCentral = t;
    next();
  }
  const soloDireccion = (req, res, next) =>
    req.cuenta.rol === 'direccion' ? next() : res.status(403).json({ error: 'Esto lo hace dirección' });
  const quienAvisa = (req, res, next) =>
    req.cuenta.puedeAvisar ? next() : res.status(403).json({ error: 'Tu cuenta no tiene permiso para mandar avisos a las cooperativas' });

  // Nada de esto se guarda en ningún caché, y un POST que no sea JSON no
  // entra: es lo que un formulario de otra página podría mandar.
  app.use(BASE, (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('X-Frame-Options', 'DENY');
    if (req.method !== 'GET' && !req.is('application/json')) return res.status(415).json({ error: 'Formato no admitido' });
    next();
  });

  const mandar = (res, r) => {
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    central.envio.guardar(res.req.envio, r);
    res.json(r);
  };
  // Lo que crea algo va con esta guarda: la página manda en `X-Envio` la misma
  // clave cuando reintenta, y lo que ya se hizo no se hace dos veces
  const unaVez = (req, res, next) => {
    req.envio = central.envio.clave(req.get('X-Envio'), req.cuenta.usuario, req.path, req.body);
    const ya = central.envio.ver(req.envio);
    return ya ? res.json(ya) : next();
  };

  // Express 4 no atrapa lo que falla en un manejador async: sin esta red el
  // pedido queda abierto para siempre
  const conRed = (fn) => (req, res) => fn(req, res).catch((e) => {
    console.error(`Central, ${req.path}: ${e && e.stack || e}`);
    if (!res.headersSent) res.status(500).json({ error: 'Error interno' });
  });

  app.post(BASE + '/login', conRed(async (req, res) => {
    const usuario = cadena(req.body?.usuario, 60).trim(), clave = cadena(req.body?.clave, 200);
    const ip = origenDe(req);
    const kIp = 'ip ' + ip, kCuenta = `cuenta ${usuario.toLowerCase()} ${ip}`, kTodos = 'todos ' + usuario.toLowerCase();
    if ([kIp, kCuenta, kTodos].some(bloqueado)) return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos.' });
    // El intento se cuenta ANTES de verificar y se perdona si acierta: así un
    // montón en paralelo no pasa el control antes de que se anote ninguno
    const corte = [fallo(kIp, INTENTOS_IP), fallo(kCuenta, INTENTOS_CUENTA), fallo(kTodos, INTENTOS_TODOS)].some(Boolean);
    const c = usuario ? db.prepare('SELECT * FROM central_cuentas WHERE usuario = ?').get(usuario) : null;
    const bien = await verifyPasswordAsync(clave, c ? c.passHash : NADIE);
    // Se vuelve a mirar: mientras se verificaba le pudieron cambiar la clave o
    // apagar la cuenta, y esa sesión nacería con la clave vieja
    const sigue = c && db.prepare('SELECT passHash, activa FROM central_cuentas WHERE usuario = ?').get(c.usuario);
    if (!c || !bien || !sigue || !sigue.activa || sigue.passHash !== c.passHash) {
      // El nombre solo si la cuenta existe: el resto lo escribió cualquiera
      if (corte) audit('central/' + (c ? c.usuario : '?'), 'central_bloqueo', null, `demasiados intentos desde ${ip}`, null, '__plataforma__');
      return res.status(401).json({ error: 'El usuario o la clave no coinciden' });
    }
    perdonar(kIp); perdonar(kTodos); intentos.delete(kCuenta);
    const token = crypto.randomBytes(32).toString('hex'), ahora = Date.now();
    db.prepare('INSERT INTO central_sesiones (huella, usuario, creadoEn, expira) VALUES (?, ?, ?, ?)')
      .run(huella(token), c.usuario, ahora, ahora + SESION_MS);
    db.prepare('UPDATE central_cuentas SET ultimoIngreso = ? WHERE usuario = ?').run(ahora, c.usuario);
    audit('central/' + c.usuario, 'central_login', null, null, null, '__plataforma__');
    ponerCookie(req, res, token, SESION_MS);
    res.json({ cuenta: cuentaPublica(c) });
  }));

  app.post(BASE + '/salir', requiereCentral, (req, res) => {
    db.prepare('DELETE FROM central_sesiones WHERE huella = ?').run(huella(req.tokenCentral));
    ponerCookie(req, res, '', 0);
    res.json({ ok: true });
  });

  app.post(BASE + '/clave', requiereCentral, conRed(async (req, res) => {
    const k = `clave ${req.cuenta.usuario}`;
    if (bloqueado(k)) return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos.' });
    fallo(k, INTENTOS_CUENTA);
    const c = db.prepare('SELECT * FROM central_cuentas WHERE usuario = ?').get(req.cuenta.usuario);
    if (!(await verifyPasswordAsync(cadena(req.body?.actual, 200), c.passHash))) {
      return res.status(400).json({ error: 'La clave actual no es esa' });
    }
    intentos.delete(k);
    const nueva = cadena(req.body?.nueva, 200), floja = claveFloja(nueva, c.usuario);
    if (floja) return res.status(400).json({ error: floja });
    // Si el creador la cambió en el medio, manda la suya
    const cambio = db.prepare('UPDATE central_cuentas SET passHash = ? WHERE usuario = ? AND passHash = ? AND activa = 1')
      .run(await hashPasswordAsync(nueva), c.usuario, c.passHash).changes;
    if (!cambio) return res.status(409).json({ error: 'Tu clave cambió mientras tanto. Vuelve a entrar.' });
    // Se cierran las otras sesiones; ésta sigue
    db.prepare('DELETE FROM central_sesiones WHERE usuario = ? AND huella <> ?').run(c.usuario, huella(req.tokenCentral));
    anotar(req, 'central_clave', c.usuario);
    res.json({ ok: true });
  }));

  const elEquipo = () => cuentas(db).filter(c => c.activa).map(c => ({ usuario: c.usuario, nombre: c.nombre, rol: c.rol }));
  // Quién soy, con quién trabajo y qué hay por leer
  app.get(BASE + '/yo', requiereCentral, (req, res) => {
    res.json({
      cuenta: req.cuenta, pendientes: central.pendientes(req.cuenta),
      equipo: elEquipo(),
    });
  });

  // ─── EL ESTADO DE LAS RUTAS ────────────────────────────────
  // Una sola foto cada pocos segundos para todos los que estén mirando: diez
  // personas con el tablero abierto no son diez veces el trabajo.
  let foto = null;
  app.get(BASE + '/tablero', requiereCentral, (req, res) => {
    if (!foto || Date.now() - foto.ahora > 4000) foto = central.tablero();
    // Con quién soy y quiénes somos: un permiso que cambia o alguien nuevo en el
    // equipo se ve sin recargar la página
    res.json({ ...foto, pendientes: central.pendientes(req.cuenta), cuenta: req.cuenta, equipo: elEquipo() });
  });
  app.get(BASE + '/rutas/:routeId', requiereCentral, (req, res) => mandar(res, central.ruta(String(req.params.routeId))));

  // Dónde se quedan sin señal: todas las rutas en números, y una con su mapa
  app.get(BASE + '/senal', requiereCentral, (req, res) => res.json(central.senal()));
  app.get(BASE + '/senal/:routeId', requiereCentral, (req, res) => mandar(res, central.senalDeRuta(String(req.params.routeId))));

  // ─── EL PARTE ──────────────────────────────────────────────
  app.get(BASE + '/partes', requiereCentral, (req, res) => {
    const dia = central.diaValido(req.query?.dia) || central.diaDe();
    res.json(central.partes(dia, req.cuenta.rol === 'direccion' ? null : req.cuenta.usuario));
  });
  app.get(BASE + '/partes/borrador', requiereCentral, (req, res) => res.json(central.borrador(req.cuenta.usuario)));
  app.post(BASE + '/partes', requiereCentral, (req, res) => {
    const r = central.guardarParte(req.cuenta.usuario, req.body || {});
    if (!r.error) anotar(req, r.corregido ? 'parte_corregido' : 'parte_enviado', r.dia, `${r.lineas} cooperativa(s)`);
    mandar(res, r);
  });
  app.post(BASE + '/partes/:id/leido', requiereCentral, soloDireccion, (req, res) => {
    const r = central.parteVisto(req.params.id, req.cuenta.usuario, req.body || {});
    if (!r.error && r.respondido) anotar(req, 'parte_respondido', r.id, `parte de ${r.autor}`);
    mandar(res, r);
  });

  // ─── ASUNTOS ───────────────────────────────────────────────
  app.get(BASE + '/asuntos', requiereCentral, (req, res) => res.json({ asuntos: central.asuntos({ resueltos: req.query?.resueltos === '1' }) }));
  app.get(BASE + '/asuntos/:id', requiereCentral, (req, res) => mandar(res, central.asunto(req.params.id)));
  app.post(BASE + '/asuntos', requiereCentral, unaVez, (req, res) => {
    const r = central.altaAsunto(req.cuenta.usuario, req.body || {});
    if (!r.error) anotar(req, 'asunto_abierto', r.id, r.titulo);
    mandar(res, r);
  });
  app.post(BASE + '/asuntos/:id', requiereCentral, (req, res) => {
    const r = central.editarAsunto(req.params.id, req.cuenta.usuario, req.body || {});
    // Sacarle el «espera decisión» a un asunto lo baja de la lista de
    // dirección: que quede quién lo hizo
    if (!r.error && r.cambios.length) anotar(req, 'asunto_editado', r.id, r.cambios.join(' · '));
    mandar(res, r);
  });
  app.post(BASE + '/asuntos/:id/hilo', requiereCentral, unaVez, (req, res) => {
    const tipo = req.body?.tipo || 'comentario';
    if (!['comentario', 'decision', 'resuelto', 'reabierto'].includes(tipo)) return res.status(400).json({ error: 'No se entiende qué hacer con el asunto' });
    if (tipo === 'decision' && req.cuenta.rol !== 'direccion') return res.status(403).json({ error: 'La decisión la da dirección' });
    const r = central.moverAsunto(req.params.id, req.cuenta.usuario, tipo, req.body?.texto);
    if (!r.error && tipo !== 'comentario') anotar(req, 'asunto_' + tipo, r.id, r.titulo);
    mandar(res, r);
  });

  // ─── COOPERATIVAS ──────────────────────────────────────────
  app.get(BASE + '/clientes', requiereCentral, (req, res) => res.json({ clientes: central.clientes() }));
  app.get(BASE + '/clientes/:id', requiereCentral, (req, res) => mandar(res, central.cliente(req.params.id)));
  app.post(BASE + '/clientes', requiereCentral, unaVez, (req, res) => {
    const r = central.altaCliente(req.body || {});
    if (!r.error) anotar(req, 'cliente_nuevo', r.id, r.nombre);
    mandar(res, r);
  });
  app.post(BASE + '/clientes/:id', requiereCentral, (req, res) => {
    // Quién se hace cargo de quién lo reparte dirección
    if (req.body?.responsable !== undefined && req.cuenta.rol !== 'direccion') return res.status(403).json({ error: 'Las cooperativas las reparte dirección' });
    const r = central.editarCliente(req.params.id, req.body || {});
    if (!r.error && r.cambio) anotar(req, 'cliente_editado', r.id, `${r.nombre} · ${r.etapa}${r.responsable ? ' · a cargo de ' + r.responsable : ''}`);
    mandar(res, r);
  });
  app.post(BASE + '/clientes/:id/contactos', requiereCentral, unaVez, (req, res) => mandar(res, central.altaContacto(req.params.id, req.body || {})));
  // El contacto se borra de verdad; queda quién lo quitó y de dónde, sin el dato
  app.post(BASE + '/clientes/:id/contactos/:contacto/quitar', requiereCentral, (req, res) => {
    const r = central.bajaContacto(req.params.id, req.params.contacto);
    if (!r.error) anotar(req, 'contacto_quitado', req.params.id);
    mandar(res, r);
  });
  app.post(BASE + '/clientes/:id/notas', requiereCentral, unaVez, (req, res) => mandar(res, central.altaNota(req.params.id, req.cuenta.usuario, req.body || {})));

  // ─── MENSAJES ──────────────────────────────────────────────
  app.get(BASE + '/mensajes', requiereCentral, (req, res) => res.json({ conversaciones: central.mensajes() }));
  app.post(BASE + '/mensajes', requiereCentral, quienAvisa, unaVez, (req, res) => {
    const r = central.mandarAviso(req.body || {});
    if (!r.error) for (const a of r.avisos) anotar(req, 'aviso_enviado', a.companyId, a.texto.slice(0, 80), a.companyId);
    mandar(res, r);
  });
  app.post(BASE + '/mensajes/:companyId/leido', requiereCentral, (req, res) =>
    res.json({ ok: true, leidos: central.leerRespuestas(req.params.companyId, req.cuenta.usuario) }));

  // ─── LA PANTALLA ───────────────────────────────────────────
  // Como la del creador, no vive en project/: ahí se serviría sola aunque el
  // portal estuviera apagado.
  app.get(BASE, (req, res) => req.path.replace(/\/+$/, '') !== BASE
    // Express no distingue mayúsculas y la cookie sí: en /Central no se podía entrar
    ? res.redirect(BASE) : res.type('html').sendFile(path.join(__dirname, 'central.html')));

  // Cualquier otra cosa bajo /central no existe. Sin esto caería en los
  // estáticos, que contestan distinto.
  app.use(BASE, (req, res) => res.status(404).json({ error: 'No existe' }));

  console.log(`Portal de la central montado en ${BASE}`);
  return central;
}

// Las cuentas del portal, desde el panel del creador: el único lugar donde
// se crean, se apagan o se les cambia la clave.
function montarEquipo(app, { base, requireCreador, db, anotar }) {
  app.get(base + '/equipo', requireCreador, (req, res) => res.json({ cuentas: cuentas(db), portal: baseDelPortal(base) }));
  app.post(base + '/equipo', requireCreador, (req, res) => {
    const r = guardarCuenta(db, req.body || {});
    if (r.error) return res.status(400).json({ error: r.error });
    anotar(r.creada ? 'equipo_alta' : 'equipo_editada', r.cuenta.usuario,
      `${r.cuenta.nombre} · ${r.cuenta.rol}${r.cuenta.activa ? '' : ' · apagada'}${r.claveNueva ? ' · clave nueva' : ''}`);
    res.json(r);
  });
}

module.exports = { montarCentral, montarEquipo };
