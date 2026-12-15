// Acceso por correo (código de un solo uso) y BPM de cotizaciones
// Flujo: elaboración → aprobación de la dirección → aprobación del cliente → prefactura → ejecución → recibido conforme → facturación → cobro
// Emergencia pre-autorizada: elaboración → ejecución → prefactura → recibido conforme → facturación → cobro
const crypto = require('crypto');
const { permisosDe } = require('./permisos');
const express = require('express');

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isEmail = e => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(e || '');
const lower = e => String(e || '').trim().toLowerCase();
const tel = t => { const d = String(t || '').replace(/\D/g, ''); return d.length === 10 ? '1' + d : d; }; // RD: 809/829/849 + 7 dígitos → 1XXXXXXXXXX
const telOk = t => !t || /^\d{11,15}$/.test(t);

// WhatsApp Cloud API (Meta). Los avisos que inicia la empresa exigen una plantilla aprobada por Meta con un parámetro de texto en el cuerpo.
async function whatsapp(to, texto) {
  const { WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_TEMPLATE, WHATSAPP_LANG } = process.env;
  if (!to || !WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID || !WHATSAPP_TEMPLATE) return false;
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_ID}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: WHATSAPP_TEMPLATE, language: { code: WHATSAPP_LANG || 'es' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: texto.replace(/\s*\n\s*/g, ' · ').slice(0, 1000) }] }] } }) });
    if (!r.ok) throw new Error(`WhatsApp respondió ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return true;
  } catch (e) { console.error('[whatsapp]', e.message); return false; }
}
const ROLES = ['admin', 'gerencia', 'direccion', 'facturacion', 'lider', 'consulta'];
const SESSION_H = 12, CODE_MIN = 10, CLIENT_DAYS = 15;
const hashClave = c => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(String(c), salt, 32).toString('hex'); };
const claveOk = (c, h) => { if (!h) return false; const [salt, k] = h.split(':'); const a = Buffer.from(k, 'hex'), b = crypto.scryptSync(String(c), salt, 32); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const fallos = new Map(); // email -> {n, hasta}: frena intentos de adivinar contraseñas

function secuencia(c) {
  const base = c.escenario === 'emergencia'
    ? ['elaboracion', 'ejecucion', 'prefactura', 'recibido_conforme', 'facturacion', 'cobro']
    : ['elaboracion', 'aprobacion_bpstec', 'aprobacion_cliente', 'prefactura', 'ejecucion', 'recibido_conforme', 'facturacion', 'cobro'];
  return c.requiere_prefactura ? base : base.filter(e => e !== 'prefactura');
}
function totales(items, pct) {
  const clean = (Array.isArray(items) ? items : []).slice(0, 100).map(i => ({
    descripcion: String(i.descripcion || '').slice(0, 300), horas: Math.max(0, Number(i.horas) || 0), tarifa: Math.max(0, Number(i.tarifa) || 0) }))
    .filter(i => i.descripcion);
  const subtotal = Math.round(clean.reduce((a, i) => a + i.horas * i.tarifa, 0) * 100) / 100;
  const itbis = Math.round(subtotal * (Number(pct) || 0)) / 100;
  return { items: clean, subtotal, itbis, total: Math.round((subtotal + itbis) * 100) / 100 };
}

module.exports = function bpm({ db, mailer }) {
  const r = express.Router();
  const appUrl = () => (process.env.APP_URL || 'http://localhost:3080').replace(/\/$/, '');
  // Nombre de la marca configurado en la pantalla de empresa (nombre corto o razón social)
  const marca = async () => { try { const e = (await db().query('SELECT nombre, nombre_corto FROM empresa WHERE id=1')).rows[0] || {}; return e.nombre_corto || e.nombre || 'Command Center'; } catch { return 'Command Center'; } };
  const send = async (to, subject, html) => {
    try { const m = mailer(), mk = await marca(); await m.t.sendMail({ from: m.from, to, subject, html: html +
      `<p style="color:#166c5e;font-size:12px;border-top:2px solid #166c5e;padding-top:8px">${esc(mk)} · Gerencia de Proyectos · Mensaje automático del Command Center.</p>` }); return true; }
    catch (e) { console.error('[correo]', e.message); return false; }
  };

  // ── Sesión ────────────────────────────────────────────────────────────────
  const cookie = req => Object.fromEntries((req.headers.cookie || '').split(';').map(x => x.trim().split('=')).filter(x => x[0]));
  async function auth(req, _res, next) {
    const t = cookie(req).bpsid;
    if (t) {
      const { rows } = await db().query(`SELECT u.email, u.nombre, u.rol, u.telefono, u.foto FROM sesiones s JOIN usuarios u ON u.email = s.email
        WHERE s.token_hash = $1 AND s.expira > now() AND u.activo`, [sha(t)]).catch(() => ({ rows: [] }));
      req.user = rows[0];
    }
    next();
  }
  const requireUser = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Inicie sesión con su correo.' });
  const requireRole = (...roles) => (req, res, next) => req.user && (req.user.rol === 'admin' || roles.includes(req.user.rol)) ? next()
    : res.status(403).json({ error: 'No tiene permiso para esta acción.' });

  r.post('/api/auth/solicitar', async (req, res) => {
    const email = lower(req.body?.email);
    const ok = { message: 'Si el correo está autorizado, recibirá un código de acceso en unos segundos.' };
    if (!isEmail(email)) return res.status(400).json({ error: 'Escriba un correo válido.' });
    const u = (await db().query('SELECT nombre FROM usuarios WHERE email=$1 AND activo', [email])).rows[0];
    if (!u) return res.json(ok); // no revela qué correos existen
    const codigo = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    await db().query(`INSERT INTO login_codigos (email, codigo_hash, expira, intentos) VALUES ($1,$2, now() + interval '${CODE_MIN} minutes', 0)
      ON CONFLICT (email) DO UPDATE SET codigo_hash=EXCLUDED.codigo_hash, expira=EXCLUDED.expira, intentos=0`, [email, sha(codigo)]);
    await send(email, `Su código de acceso ${await marca()}: ${codigo}`, `<p>Hola ${esc(u.nombre)},</p><p>Su código para entrar al Command Center de ${esc(await marca())} es:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px;color:#103e3b">${codigo}</p><p>Vence en ${CODE_MIN} minutos. Si no lo solicitó, ignore este correo.</p>`);
    res.json(ok);
  });
  r.post('/api/auth/verificar', async (req, res) => {
    const email = lower(req.body?.email), codigo = String(req.body?.codigo || '').trim();
    const row = (await db().query('SELECT codigo_hash, expira, intentos FROM login_codigos WHERE email=$1', [email])).rows[0];
    if (!row || row.expira < new Date() || row.intentos >= 5) return res.status(400).json({ error: 'El código venció o no es válido. Solicite uno nuevo.' });
    if (row.codigo_hash !== sha(codigo)) {
      await db().query('UPDATE login_codigos SET intentos = intentos + 1 WHERE email=$1', [email]);
      return res.status(400).json({ error: 'Código incorrecto.' });
    }
    await db().query('DELETE FROM login_codigos WHERE email=$1', [email]);
    await abrirSesion(res, email); res.json({ ok: true });
  });
  async function abrirSesion(res, email) {
    const t = crypto.randomBytes(32).toString('hex');
    await db().query(`INSERT INTO sesiones VALUES ($1,$2, now() + interval '${SESSION_H} hours')`, [sha(t), email]);
    await db().query('DELETE FROM sesiones WHERE expira < now()');
    const secure = appUrl().startsWith('https') ? '; Secure' : '';
    res.setHeader('Set-Cookie', `bpsid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_H * 3600}${secure}`);
  }
  // Acceso con correo y contraseña (no depende del envío de correos)
  r.post('/api/auth/login', async (req, res) => {
    const email = lower(req.body?.email), f = fallos.get(email);
    if (f && f.n >= 5 && f.hasta > Date.now()) return res.status(429).json({ error: 'Demasiados intentos. Espere 15 minutos.' });
    const u = (await db().query('SELECT clave_hash FROM usuarios WHERE email=$1 AND activo', [email])).rows[0];
    if (!u || !claveOk(req.body?.clave || '', u.clave_hash)) {
      fallos.set(email, { n: (f && f.hasta > Date.now() ? f.n : 0) + 1, hasta: Date.now() + 15 * 60e3 });
      return res.status(400).json({ error: 'Correo o contraseña incorrectos.' });
    }
    fallos.delete(email); await abrirSesion(res, email); res.json({ ok: true });
  });
  // Olvidé mi contraseña: enlace de un solo uso (60 min) al correo del usuario. La respuesta no revela si el correo existe.
  r.post('/api/auth/recuperar', async (req, res) => {
    const email = lower(req.body?.email);
    if (!isEmail(email)) return res.status(400).json({ error: 'Escriba un correo válido.' });
    if (!process.env.SMTP_HOST || !process.env.SMTP_USER) return res.status(503).json({ error: 'El envío de correos aún no está configurado. Pida a la Gerencia de Proyectos que le asigne una clave nueva.' });
    const ok = { message: 'Si el correo está registrado, recibirá en unos minutos un enlace para crear una contraseña nueva. Revise también la carpeta de spam.' };
    const u = (await db().query('SELECT nombre FROM usuarios WHERE email=$1 AND activo', [email])).rows[0];
    if (!u) return res.json(ok);
    if ((await db().query("SELECT 1 FROM clave_tokens WHERE email=$1 AND creado > now() - interval '2 minutes'", [email])).rowCount) return res.json(ok); // freno a envíos repetidos
    const t = crypto.randomBytes(32).toString('hex');
    await db().query('DELETE FROM clave_tokens WHERE email=$1 OR expira < now()', [email]);
    await db().query("INSERT INTO clave_tokens (token_hash, email, expira) VALUES ($1,$2, now() + interval '60 minutes')", [sha(t), email]);
    const link = `${appUrl()}/restablecer.html?t=${t}`;
    const enviado = await send(email, 'Restablecer su contraseña · Gestión de Proyectos Inteligente',
      `<p>Hola ${esc(u.nombre)}:</p><p>Recibimos una solicitud para cambiar su contraseña. Pulse el botón para crear una nueva (el enlace vence en 60 minutos y sirve una sola vez):</p>
       <p><a href="${link}" style="background:#008888;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Crear contraseña nueva</a></p>
       <p style="font-size:12px;color:#5f7275">Si usted no lo solicitó, ignore este mensaje: su contraseña actual sigue funcionando.</p>`);
    if (!enviado) return res.status(502).json({ error: 'No se pudo enviar el correo. Intente más tarde o pida ayuda a la Gerencia de Proyectos.' });
    res.json(ok);
  });
  r.post('/api/auth/restablecer', async (req, res) => {
    const nueva = String(req.body?.nueva || '');
    if (nueva.length < 8) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres.' });
    const row = (await db().query('UPDATE clave_tokens SET usado=TRUE WHERE token_hash=$1 AND NOT usado AND expira > now() RETURNING email', [sha(req.body?.t || '')])).rows[0];
    if (!row) return res.status(400).json({ error: 'El enlace venció o ya fue usado. Solicite uno nuevo desde la pantalla de entrada.' });
    await db().query('UPDATE usuarios SET clave_hash=$2 WHERE email=$1', [row.email, hashClave(nueva)]);
    await db().query('DELETE FROM sesiones WHERE email=$1', [row.email]);   // cierra sesiones abiertas con la clave anterior
    fallos.delete(row.email); await abrirSesion(res, row.email); res.json({ ok: true });
  });
  r.post('/api/auth/clave', requireUser, async (req, res) => {
    const u = (await db().query('SELECT clave_hash FROM usuarios WHERE email=$1', [req.user.email])).rows[0];
    if (u.clave_hash && !claveOk(req.body?.actual || '', u.clave_hash)) return res.status(400).json({ error: 'La contraseña actual no coincide.' });
    if (String(req.body?.nueva || '').length < 8) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres.' });
    await db().query('UPDATE usuarios SET clave_hash=$2 WHERE email=$1', [req.user.email, hashClave(req.body.nueva)]);
    res.json({ ok: true });
  });
  r.post('/api/auth/salir', async (req, res) => {
    const t = cookie(req).bpsid; if (t) await db().query('DELETE FROM sesiones WHERE token_hash=$1', [sha(t)]);
    res.setHeader('Set-Cookie', 'bpsid=; HttpOnly; Path=/; Max-Age=0'); res.json({ ok: true });
  });
  r.get('/api/auth/yo', requireUser, (req, res) => res.json({ ...req.user, permisos: permisosDe(req.user.rol) }));
  // Mi perfil: nombre, foto, teléfono y correo (el correo es el usuario de acceso)
  r.post('/api/perfil', requireUser, async (req, res) => {
    const b = req.body || {}, nombre = String(b.nombre || '').trim().slice(0, 120), email = lower(b.email), telefono = tel(b.telefono);
    if (!nombre || !isEmail(email)) return res.status(400).json({ error: 'Nombre y correo son obligatorios.' });
    if (!telOk(telefono)) return res.status(400).json({ error: 'Teléfono no válido: use el formato 809-555-1234.' });
    if (b.foto && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.foto)) return res.status(400).json({ error: 'Foto no válida: use PNG, JPG o WEBP.' });
    if (b.foto && b.foto.length > 400e3) return res.status(400).json({ error: 'La foto es muy grande.' });
    const c = await db().connect();
    try {
      await c.query('BEGIN');
      if (email !== req.user.email) {
        if ((await c.query('SELECT 1 FROM usuarios WHERE email=$1', [email])).rowCount) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Ese correo ya pertenece a otro usuario.' }); }
        await c.query('UPDATE usuarios SET email=$2 WHERE email=$1', [req.user.email, email]); // las sesiones siguen por ON UPDATE CASCADE
        await c.query('UPDATE etapas SET responsable_email=$2 WHERE responsable_email=$1', [req.user.email, email]);
        await c.query('UPDATE cotizaciones SET creado_por=$2 WHERE creado_por=$1', [req.user.email, email]);
      }
      await c.query('UPDATE usuarios SET nombre=$2, telefono=$3, foto=COALESCE($4, foto) WHERE email=$1', [email, nombre, telefono || null, b.foto === '' ? null : b.foto || null]);
      if (b.foto === '') await c.query('UPDATE usuarios SET foto=NULL WHERE email=$1', [email]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    res.json({ ok: true });
  });

  // ── Usuarios (admin) ─────────────────────────────────────────────────────
  r.get('/api/usuarios', requireRole('gerencia'), async (_q, res) => res.json((await db().query('SELECT email,nombre,rol,telefono,activo,(clave_hash IS NOT NULL) AS tiene_clave FROM usuarios ORDER BY activo DESC, nombre')).rows));
  r.post('/api/usuarios', requireRole('gerencia'), async (req, res) => {
    const email = lower(req.body?.email), nombre = String(req.body?.nombre || '').trim().slice(0, 120), rol = req.body?.rol;
    const telefono = tel(req.body?.telefono);
    if (!isEmail(email) || !nombre || !ROLES.includes(rol)) return res.status(400).json({ error: 'Correo, nombre y rol son obligatorios.' });
    if (!telOk(telefono)) return res.status(400).json({ error: 'Teléfono no válido: use el formato 809-555-1234 o con código de país.' });
    const clave = String(req.body?.clave || '');
    if (clave && clave.length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });
    await db().query(`INSERT INTO usuarios (email,nombre,rol,activo,telefono) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (email) DO UPDATE SET nombre=EXCLUDED.nombre, rol=EXCLUDED.rol, activo=EXCLUDED.activo, telefono=EXCLUDED.telefono`, [email, nombre, rol, req.body?.activo !== false, telefono || null]);
    if (clave) await db().query('UPDATE usuarios SET clave_hash=$2 WHERE email=$1', [email, hashClave(clave)]);
    if (req.body?.activo === false) await db().query('DELETE FROM sesiones WHERE email=$1', [email]);
    res.json({ ok: true });
  });

  // ── Datos de la empresa ──────────────────────────────────────────────────
  const CAMPOS_EMP = ['nombre', 'rnc', 'direccion', 'telefono', 'correo', 'sitio', 'contacto_nombre', 'contacto_cargo', 'contacto_telefono', 'contacto_correo',
    'nombre_corto', 'gerente', 'gerente_cargo', 'jira_usuario'];
  r.get('/api/empresa', async (_q, res) => res.json((await db().query('SELECT * FROM empresa WHERE id=1')).rows[0] || {})); // pública: la usan el acceso y la página del cliente
  r.post('/api/empresa', requireRole('gerencia'), async (req, res) => {
    // Solo se guardan los campos enviados: cotizaciones y configuración editan partes distintas de la empresa
    const b = req.body || {}, ks = CAMPOS_EMP.filter(k => k in b), v = ks.map(k => String(b[k] ?? '').trim().slice(0, k === 'direccion' ? 300 : k === 'nombre_corto' ? 80 : 120) || null);
    if ('nombre' in b && !v[0]) return res.status(400).json({ error: 'El nombre de la empresa es obligatorio.' });
    for (const k of ['correo', 'contacto_correo']) if (b[k] && !isEmail(b[k])) return res.status(400).json({ error: 'Correo no válido.' });
    if (b.logo && !/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(b.logo)) return res.status(400).json({ error: 'Logo no válido: use PNG, JPG, WEBP o SVG.' });
    if (b.logo && b.logo.length > 700e3) return res.status(400).json({ error: 'El logo es muy grande (máx. 500 KB).' });
    const sets = ks.map((k, i) => `${k}=$${i + 1}`); if (b.logo !== undefined) { sets.push(`logo=$${ks.length + 1}`); v.push(b.logo || null); }
    if (sets.length) await db().query(`UPDATE empresa SET ${sets.join(',')} WHERE id=1`, v);
    res.json({ ok: true });
  });

  // ── Etapas y responsables ────────────────────────────────────────────────
  r.get('/api/etapas', requireUser, async (_q, res) => res.json((await db().query('SELECT * FROM etapas ORDER BY orden')).rows));
  r.post('/api/etapas/:codigo', requireRole('gerencia'), async (req, res) => {
    const e = req.body || {}, mail = lower(e.responsable_email), t = tel(e.responsable_telefono);
    if (mail && !isEmail(mail)) return res.status(400).json({ error: 'Correo del responsable no válido.' });
    if (!telOk(t)) return res.status(400).json({ error: 'Teléfono del responsable no válido.' });
    const q = await db().query('UPDATE etapas SET responsable_nombre=$2, responsable_email=$3, activa=$4, responsable_telefono=$5 WHERE codigo=$1 AND NOT externa',
      [req.params.codigo, String(e.responsable_nombre || '').slice(0, 120), mail || null, e.activa !== false, t || null]);
    if (!q.rowCount) return res.status(400).json({ error: 'Las etapas del cliente usan el correo de cada cotización.' });
    res.json({ ok: true });
  });

  // ── Cotizaciones ─────────────────────────────────────────────────────────
  const getCot = async id => (await db().query('SELECT * FROM cotizaciones WHERE id=$1', [id])).rows[0];
  const etapa = async c => (await db().query('SELECT * FROM etapas WHERE codigo=$1', [c])).rows[0];
  const money = (n, m) => `${m} ${Number(n).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const resumenHtml = c => `<table style="border-collapse:collapse;font-family:Arial;font-size:13px;width:100%;max-width:640px">
    <tr style="background:#103e3b;color:#fff"><th align="left" style="padding:6px">Descripción</th><th style="padding:6px">Horas</th><th style="padding:6px">Tarifa</th><th align="right" style="padding:6px">Importe</th></tr>
    ${c.items.map(i => `<tr><td style="padding:6px;border-bottom:1px solid #e3eae6">${esc(i.descripcion)}</td><td align="center">${i.horas}</td><td align="center">${money(i.tarifa, c.moneda)}</td><td align="right" style="padding:6px">${money(i.horas * i.tarifa, c.moneda)}</td></tr>`).join('')}
    <tr><td colspan="3" align="right" style="padding:6px">Subtotal</td><td align="right" style="padding:6px">${money(c.subtotal, c.moneda)}</td></tr>
    <tr><td colspan="3" align="right" style="padding:6px">ITBIS ${Number(c.itbis_pct)}%</td><td align="right" style="padding:6px">${money(c.itbis, c.moneda)}</td></tr>
    <tr style="background:#e6f2ec;font-weight:bold"><td colspan="3" align="right" style="padding:6px">Total</td><td align="right" style="padding:6px">${money(c.total, c.moneda)}</td></tr></table>`;

  async function enlaceCliente(c) {
    const t = crypto.randomBytes(24).toString('hex');
    await db().query(`INSERT INTO cliente_tokens VALUES ($1,$2,$3, now() + interval '${CLIENT_DAYS} days', FALSE)`, [sha(t), c.id, c.etapa]);
    return `${appUrl()}/cliente.html?t=${t}`;
  }
  async function notificar(c) {
    const e = await etapa(c.etapa);
    const head = `<h2 style="color:#103e3b;margin:0">${esc(c.numero)} · ${esc(c.titulo)}</h2><p><b>Cliente:</b> ${esc(c.cliente)}${c.ticket_jira ? ` · <b>Ticket:</b> ${esc(c.ticket_jira)}` : ''}${c.escenario === 'emergencia' ? ' · <b style="color:#c8372d">EMERGENCIA PRE-AUTORIZADA</b>' : ''}</p>
      <p><b>Etapa:</b> ${esc(e.nombre)}</p>${c.descripcion ? `<p>${esc(c.descripcion)}</p>` : ''}${resumenHtml(c)}`;
    if (e.externa) {
      const link = await enlaceCliente(c);
      const txt = c.etapa === 'aprobacion_cliente' ? 'Por favor revise y apruebe la cotización.' : 'Por favor confirme que recibió conforme el trabajo realizado.';
      await whatsapp(c.cliente_telefono, `${await marca()} · ${c.numero} · ${c.titulo}. ${txt} Total ${money(c.total, c.moneda)}. Responda aquí: ${link}`);
      return send(c.cliente_email, `${await marca()} · ${c.numero} · ${e.nombre}`, `<p>Estimado cliente,</p><p>${txt}</p>${head}
        <p><a href="${link}" style="background:#166c5e;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Revisar y responder</a></p><p style="font-size:12px">El enlace vence en ${CLIENT_DAYS} días.</p>`);
    }
    await whatsapp(e.responsable_telefono, `${await marca()} · ${c.numero} · ${c.titulo} (${c.cliente}). Pendiente: ${e.nombre}. Total ${money(c.total, c.moneda)}. Abrir: ${appUrl()}/cotizaciones.html#${c.id}`);
    if (!e.responsable_email) { console.warn(`[bpm] La etapa ${e.codigo} no tiene correo de responsable.`); return false; }
    return send(e.responsable_email, `${await marca()} · ${c.numero} · Pendiente: ${e.nombre}`, `<p>Hola ${esc(e.responsable_nombre || '')},</p><p>Tiene una cotización pendiente de revisión, validación o aprobación.</p>${head}
      <p><a href="${appUrl()}/cotizaciones.html#${c.id}" style="background:#166c5e;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Abrir en el Command Center</a></p>`);
  }
  const evento = (id, et, accion, comentario, usuario) => db().query('INSERT INTO cotizacion_eventos (cotizacion_id,etapa,accion,comentario,usuario) VALUES ($1,$2,$3,$4,$5)',
    [id, et, accion, String(comentario || '').slice(0, 2000), usuario]);

  async function avanzar(c, accion, comentario, usuario) {
    const seq = secuencia(c), i = seq.indexOf(c.etapa);
    await evento(c.id, c.etapa, accion, comentario, usuario);
    if (accion === 'aprobar') {
      if (i === seq.length - 1) { await db().query(`UPDATE cotizaciones SET estado='cerrada', actualizado=now() WHERE id=$1`, [c.id]); return 'cerrada'; }
      await db().query('UPDATE cotizaciones SET etapa=$2, actualizado=now() WHERE id=$1', [c.id, seq[i + 1]]);
      await notificar(await getCot(c.id)); return seq[i + 1];
    }
    if (accion === 'rechazar') await db().query(`UPDATE cotizaciones SET estado='rechazada', actualizado=now() WHERE id=$1`, [c.id]);
    if (accion === 'devolver') await db().query(`UPDATE cotizaciones SET etapa='elaboracion', actualizado=now() WHERE id=$1`, [c.id]);
    await send(c.creado_por, `${await marca()} · ${c.numero} · ${accion === 'rechazar' ? 'Rechazada' : 'Devuelta para corrección'}`,
      `<p>La cotización <b>${esc(c.numero)} · ${esc(c.titulo)}</b> fue ${accion === 'rechazar' ? 'rechazada' : 'devuelta a elaboración'} por ${esc(usuario)}.</p><p><b>Comentario:</b> ${esc(comentario || '—')}</p>
       <p><a href="${appUrl()}/cotizaciones.html#${c.id}">Abrir la cotización</a></p>`);
    return accion;
  }

  r.get('/api/cotizaciones', requireUser, async (req, res) => {
    const { rows } = await db().query(`SELECT c.*, e.nombre AS etapa_nombre, e.responsable_nombre, e.responsable_email, e.externa
      FROM cotizaciones c JOIN etapas e ON e.codigo = c.etapa WHERE c.activo OR $1 ORDER BY c.actualizado DESC`, [req.query.inactivas === '1']);
    res.json(rows.map(c => ({ ...c, secuencia: secuencia(c) })));
  });
  r.get('/api/cotizaciones/:id/eventos', requireUser, async (req, res) =>
    res.json((await db().query('SELECT * FROM cotizacion_eventos WHERE cotizacion_id=$1 ORDER BY fecha', [req.params.id])).rows));

  r.post('/api/cotizaciones', requireRole('gerencia', 'lider', 'direccion'), async (req, res) => {
    const b = req.body || {}, id = Number(b.id) || null;
    const cemail = lower(b.cliente_email), ctel = tel(b.cliente_telefono);
    if (!telOk(ctel)) return res.status(400).json({ error: 'Teléfono del cliente no válido.' });
    if (!String(b.cliente || '').trim() || !String(b.titulo || '').trim() || !isEmail(cemail)) return res.status(400).json({ error: 'Cliente, correo del cliente y título son obligatorios.' });
    const t = totales(b.items, b.itbis_pct ?? 18);
    if (!t.items.length) return res.status(400).json({ error: 'Agregue al menos una línea con descripción.' });
    const esc_ = b.escenario === 'emergencia' ? 'emergencia' : 'mejora', moneda = b.moneda === 'USD' ? 'USD' : 'DOP';
    const vals = [String(b.cliente).trim().slice(0, 160), cemail, String(b.ticket_jira || '').trim().slice(0, 40) || null, String(b.titulo).trim().slice(0, 200),
      String(b.descripcion || '').slice(0, 5000), esc_, b.requiere_prefactura !== false, JSON.stringify(t.items), moneda, Number(b.itbis_pct ?? 18), t.subtotal, t.itbis, t.total, ctel || null];
    if (id) {
      const c = await getCot(id);
      if (!c || c.etapa !== 'elaboracion' || c.estado !== 'en_proceso') return res.status(400).json({ error: 'Solo se edita una cotización en elaboración.' });
      await db().query(`UPDATE cotizaciones SET cliente=$2,cliente_email=$3,ticket_jira=$4,titulo=$5,descripcion=$6,escenario=$7,requiere_prefactura=$8,items=$9,moneda=$10,
        itbis_pct=$11,subtotal=$12,itbis=$13,total=$14,cliente_telefono=$15,actualizado=now() WHERE id=$1`, [id, ...vals]);
      await evento(id, 'elaboracion', 'editar', '', req.user.email);
      return res.json({ id });
    }
    const y = new Date().getFullYear();
    const n = (await db().query(`SELECT count(*)::int + 1 AS n FROM cotizaciones WHERE numero LIKE $1`, [`COT-${y}-%`])).rows[0].n;
    const { rows } = await db().query(`INSERT INTO cotizaciones (numero,cliente,cliente_email,ticket_jira,titulo,descripcion,escenario,requiere_prefactura,items,moneda,itbis_pct,subtotal,itbis,total,cliente_telefono,creado_por)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`, [`COT-${y}-${String(n).padStart(4, '0')}`, ...vals, req.user.email]);
    await evento(rows[0].id, 'elaboracion', 'crear', '', req.user.email);
    res.json({ id: rows[0].id });
  });

  r.post('/api/cotizaciones/:id/inactivar', requireRole('gerencia'), async (req, res) => {
    const activo = req.body?.activo === true;
    await db().query('UPDATE cotizaciones SET activo=$2, actualizado=now() WHERE id=$1', [req.params.id, activo]);
    await evento(req.params.id, '-', activo ? 'reactivar' : 'inactivar', req.body?.comentario, req.user.email);
    res.json({ ok: true });
  });

  r.post('/api/cotizaciones/:id/accion', requireUser, async (req, res) => {
    const c = await getCot(req.params.id), accion = req.body?.accion;
    if (!c || !c.activo || c.estado !== 'en_proceso') return res.status(400).json({ error: 'La cotización no está en proceso.' });
    if (!['aprobar', 'rechazar', 'devolver'].includes(accion)) return res.status(400).json({ error: 'Acción no válida.' });
    const e = await etapa(c.etapa);
    if (e.externa) return res.status(400).json({ error: 'Esta etapa la responde el cliente desde el enlace de su correo. Puede reenviarlo.' });
    const dueño = e.responsable_email ? lower(e.responsable_email) === req.user.email : ['gerencia', 'lider'].includes(req.user.rol);
    if (!dueño && !['admin', 'gerencia'].includes(req.user.rol)) return res.status(403).json({ error: `Esta etapa la aprueba ${e.responsable_nombre}.` });
    if (accion !== 'aprobar' && !String(req.body?.comentario || '').trim()) return res.status(400).json({ error: 'Escriba el motivo.' });
    res.json({ etapa: await avanzar(c, accion, req.body?.comentario, req.user.email) });
  });
  // Sin correo: el responsable copia el enlace y se lo envía al cliente por WhatsApp
  r.post('/api/cotizaciones/:id/enlace-cliente', requireRole('gerencia', 'lider', 'direccion'), async (req, res) => {
    const c = await getCot(req.params.id), e = c && await etapa(c.etapa);
    if (!c || c.estado !== 'en_proceso' || !c.activo || !e.externa) return res.status(400).json({ error: 'La cotización no está esperando respuesta del cliente.' });
    res.json({ link: await enlaceCliente(c) });
  });
  r.post('/api/cotizaciones/:id/reenviar', requireUser, async (req, res) => {
    const c = await getCot(req.params.id); if (!c || c.estado !== 'en_proceso') return res.status(400).json({ error: 'La cotización no está en proceso.' });
    res.json({ enviado: await notificar(c) });
  });

  // ── Respuesta del cliente (sin cuenta, con enlace de un solo uso) ─────────
  const porToken = async t => (await db().query(`SELECT k.*, c.* FROM cliente_tokens k JOIN cotizaciones c ON c.id = k.cotizacion_id
    WHERE k.token_hash=$1 AND NOT k.usado AND k.expira > now() AND c.etapa = k.etapa AND c.estado='en_proceso' AND c.activo`, [sha(t)])).rows[0];
  r.get('/api/cliente/:t', async (req, res) => {
    const c = await porToken(req.params.t); if (!c) return res.status(404).json({ error: 'El enlace venció o ya fue respondido.' });
    const e = await etapa(c.etapa);
    res.json({ numero: c.numero, titulo: c.titulo, cliente: c.cliente, descripcion: c.descripcion, items: c.items, moneda: c.moneda, itbis_pct: c.itbis_pct,
      subtotal: c.subtotal, itbis: c.itbis, total: c.total, etapa: c.etapa, etapa_nombre: e.nombre, escenario: c.escenario });
  });
  r.post('/api/cliente/:t', async (req, res) => {
    const c = await porToken(req.params.t); if (!c) return res.status(404).json({ error: 'El enlace venció o ya fue respondido.' });
    const accion = req.body?.accion === 'aprobar' ? 'aprobar' : req.body?.accion === 'rechazar' ? 'rechazar' : null;
    if (!accion) return res.status(400).json({ error: 'Acción no válida.' });
    if (accion === 'rechazar' && !String(req.body?.comentario || '').trim()) return res.status(400).json({ error: 'Indique el motivo.' });
    await db().query('UPDATE cliente_tokens SET usado=TRUE WHERE token_hash=$1', [sha(req.params.t)]);
    const out = await avanzar(c, accion, req.body?.comentario, `cliente:${c.cliente_email}`);
    if (accion === 'rechazar') { const g = (await etapa('elaboracion')).responsable_email; if (g) await send(g, `${await marca()} · ${c.numero} · Rechazada por el cliente`, `<p>${esc(c.cliente)} rechazó la cotización ${esc(c.numero)}: ${esc(req.body?.comentario)}</p>`); }
    res.json({ ok: true, etapa: out });
  });

  return { router: r, auth, requireUser, requireRole };
};
module.exports.secuencia = secuencia;
module.exports.totales = totales;
module.exports.tel = tel;
module.exports.hashClave = hashClave;
module.exports.claveOk = claveOk;
