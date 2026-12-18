// Command Center de Proyectos, Soporte y Cotizaciones · servidor web (VPS) · marca configurable (tabla empresa)
//   Acceso: código de un solo uso enviado al correo del usuario (tabla usuarios). Cotizaciones: ver bpm.js
//   GET  /api/issues            tickets abiertos (PostgreSQL)
//   GET  /api/portfolio         épicas del portafolio de transformación digital
//   GET  /api/health            diagnóstico sin credenciales
//   GET/POST /api/branding      logo, empresa y gerente (tabla empresa; data/branding.json se migra al arrancar)
//   GET/POST /api/config        configuración (.env); las claves nunca se devuelven
//   POST /api/config/test/:qué  prueba de base de datos, Jira o correo
//   POST /api/send-report       envía por correo el PDF de gráficas y el Excel de datos
//   POST /api/sync              sincroniza Jira -> PostgreSQL
//   POST /api/ia/...            copiloto de IA del centro de soporte (ia.js)
const envFile = require('./env'); // ENV_FILE: .env persistente fuera del código
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Client } = require('pg');
const nodemailer = require('nodemailer');
const { db, resetPool, aplicarEsquema, syncJira, syncPortfolio, testJira, fetchJira, extraFields } = require('./sync-jira');

const bpm = require('./bpm');
const permisos = require('./permisos');
const app = express();
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT || 3080);
const HOST = process.env.HOST || '127.0.0.1'; // detrás de Caddy/Nginx en el VPS
const ENV_FILE = process.env.ENV_FILE || path.join(__dirname, '.env');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const BRAND_FILE = path.join(DATA_DIR, 'branding.json');

app.use(express.json({ limit: '30mb' }));
const B = bpm({ db, mailer: (...a) => mailer(...a) });
app.use(B.auth);
// Páginas: solo login y la respuesta del cliente son públicas
const PUBLIC = new Set(['/login.html', '/cliente.html', '/logo.png', '/bpstec.css', '/fondo.js', '/marca.js', '/restablecer.html']);
app.use((req, res, next) => {
  const pagina = permisos.PAGINAS[req.path];              // cada rol entra solo a las páginas que le corresponden
  if (pagina && req.user && !permisos.puede(req.user.rol, pagina)) return res.redirect(permisos.inicio(req.user.rol));
  if (req.path.startsWith('/api/') || PUBLIC.has(req.path) || req.user) return next();
  if (req.path === '/' || req.path.endsWith('.html')) return res.redirect('/login.html?r=' + encodeURIComponent(req.originalUrl));
  res.status(401).end();
});
app.use(B.router);
app.use(require('./desempeno')({ db, requireRole: B.requireRole, fetchJira }));
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res, f) => { if (/\.(html|js|css)$/.test(f)) res.setHeader('Cache-Control', 'no-cache'); } })); // evita pantallas viejas en caché tras cada despliegue
// Librerías del tablero servidas desde node_modules (sin CDN)
for (const p of ['chart.js', 'chartjs-plugin-datalabels', 'jspdf', 'jspdf-autotable', 'xlsx']) app.use(`/vendor/${p}/dist`, express.static(path.join(__dirname, 'node_modules', p, 'dist')));
app.use('/api', (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Inicie sesión con su correo.' })));
app.use(require('./ia')({ db, requireRole: B.requireRole }));
app.use(require('./informe')({ db, fetchJira, extraFields }));
app.use(require('./reunion')({ db, fetchJira, extraFields, mailer: () => mailer() }));

// La configuración, la marca y el envío del informe son solo para administradores
const localOnly = B.requireRole();

// ── Cuentas de Jira adicionales (solo administradores; el token nunca se devuelve) ──
const { host: hostJira } = require('./sync-jira');
const conn = (b = {}) => ({ nombre: String(b.nombre || '').trim().slice(0, 60), sitio: hostJira(b.sitio), email: String(b.email || '').trim().slice(0, 160), token: String(b.token || '').trim(), jql: String(b.jql || '').trim().slice(0, 1000) || null });
app.get('/api/jira/conexiones', localOnly, async (_req, res) => {
  const r = await db().query('SELECT c.id, c.nombre, c.sitio, c.email, c.jql, c.activa, c.ultimo_estado, c.ultima_sync, (SELECT count(*)::int FROM jira_issues i WHERE i.abierto AND i.sitio = c.sitio) AS abiertos FROM jira_conexiones c ORDER BY c.id');
  res.json(r.rows);
});
app.post('/api/jira/conexiones', localOnly, async (req, res) => {
  const c = conn(req.body);
  if (!c.nombre || !c.sitio || !c.email || !c.token) return res.status(400).json({ error: 'Complete nombre, sitio, correo y token.' });
  try { c.usuario = await testJira({ JIRA_SITE: c.sitio, JIRA_EMAIL: c.email, JIRA_API_TOKEN: c.token }); } catch (e) { return res.status(400).json({ error: e.message }); }
  const r = await db().query('INSERT INTO jira_conexiones (nombre, sitio, email, token, jql) VALUES ($1,$2,$3,$4,$5) RETURNING id', [c.nombre, c.sitio, c.email, c.token, c.jql]);
  res.json({ id: r.rows[0].id, usuario: c.usuario });
});
app.put('/api/jira/conexiones/:id', localOnly, async (req, res) => {
  const c = conn(req.body);
  await db().query('UPDATE jira_conexiones SET nombre=COALESCE(NULLIF($2,\'\'),nombre), activa=COALESCE($3,activa), token=COALESCE(NULLIF($4,\'\'),token), jql=$5 WHERE id=$1',
    [req.params.id, c.nombre, typeof req.body.activa === 'boolean' ? req.body.activa : null, c.token, c.jql]);
  res.json({ ok: true });
});
app.post('/api/jira/conexiones/:id/test', localOnly, async (req, res) => {
  const r = await db().query('SELECT sitio, email, token FROM jira_conexiones WHERE id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ error: 'No existe esa cuenta.' });
  try { res.json({ message: `Conexión correcta como ${await testJira({ JIRA_SITE: r.rows[0].sitio, JIRA_EMAIL: r.rows[0].email, JIRA_API_TOKEN: r.rows[0].token })}.` }); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/jira/conexiones/:id', localOnly, async (req, res) => { await db().query('DELETE FROM jira_conexiones WHERE id=$1', [req.params.id]); res.json({ ok: true }); });

// ── Datos ────────────────────────────────────────────────────────────────────
app.get('/api/issues', permisos.exigir('tablero'), async (_req, res) => {
  try {
    const { rows } = await db().query(`
      SELECT clave, resumen, estado, categoria, prioridad, asignado, tipo,
             to_char(creada, 'YYYY-MM-DD') AS creada, to_char(actualizada, 'YYYY-MM-DD') AS actualizada,
             proyecto_clave, proyecto, sla_vence, sla_vencido, sla_pausa, resp_vencida, producto, lider
      FROM jira_issues WHERE abierto ORDER BY creada DESC`);
    const last = await db().query("SELECT max(ejecutado) FILTER (WHERE estado='ok') AS t, (SELECT detalle FROM sync_log WHERE estado='error' ORDER BY ejecutado DESC LIMIT 1) AS e, max(ejecutado) FILTER (WHERE estado='error') AS te FROM sync_log");
    const l = last.rows[0], falla = l.te && (!l.t || l.te > l.t);   // la última sincronización falló: se avisa en pantalla
    res.json({ issues: rows, synced_at: l.t, sync_error: falla ? { detalle: l.e, en: l.te } : null });
  } catch (err) {
    console.error('[api/issues]', err.message);
    res.status(500).json({ error: 'No se pudo leer PostgreSQL. Revise la configuración de la base de datos.' });
  }
});

app.get('/api/portfolio', permisos.exigir('tablero'), async (_req, res) => {
  try {
    const { rows } = await db().query(`
      SELECT clave, resumen, estado, asignado, hechas, total, bloqueadas, abierta,
             to_char(vence, 'YYYY-MM-DD') AS vence, to_char(creada, 'YYYY-MM-DD') AS creada
      FROM jira_epics ORDER BY creada DESC`);
    res.json({ epics: rows });
  } catch (err) {
    console.error('[api/portfolio]', err.message);
    res.status(500).json({ error: 'No se pudo leer el portafolio en PostgreSQL.' });
  }
});

app.get('/api/health', async (_req, res) => {
  try {
    const c = await db().query(`SELECT (SELECT count(*) FROM jira_issues) AS tickets_total,
      (SELECT count(*) FROM jira_issues WHERE abierto) AS tickets_abiertos, (SELECT count(*) FROM jira_epics) AS epicas`);
    const log = await db().query('SELECT origen, tickets, ejecutado FROM sync_log ORDER BY ejecutado DESC LIMIT 10');
    res.json({ ok: true, ...c.rows[0], jira_configurado: !!(process.env.JIRA_EMAIL && process.env.JIRA_API_TOKEN),
      correo_configurado: !!(process.env.SMTP_HOST && process.env.SMTP_USER), sincronizaciones: log.rows });
  } catch (err) { res.status(500).json({ ok: false, error: err.message }); }
});

// ── Marca: logo, empresa, gerente ───────────────────────────────────────────
const empresa = async () => (await db().query('SELECT * FROM empresa WHERE id=1')).rows[0] || {};
app.get('/api/branding', async (_req, res) => {
  try {
    const e = await empresa();
    res.json({ empresa: e.nombre_corto || e.nombre || '', gerente: e.gerente || '', cargo: e.gerente_cargo || '', jiraUser: e.jira_usuario || '', logo: e.logo || null,
      contacto: { nombre: e.contacto_nombre, cargo: e.contacto_cargo, telefono: e.contacto_telefono, correo: e.contacto_correo }, jiraSite: process.env.JIRA_SITE || '' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.post('/api/branding', localOnly, async (req, res) => {
  const b = req.body || {};
  const str = (v, n) => String(v ?? '').slice(0, n);
  if (b.logo && !/^data:image\/(png|jpeg|svg\+xml|webp);base64,[A-Za-z0-9+/=]+$/.test(b.logo)) return res.status(400).json({ error: 'Logo no válido: use PNG, JPG, SVG o WEBP.' });
  if (b.logo && b.logo.length > 2.8e6) return res.status(400).json({ error: 'El logo supera 2 MB.' });
  await db().query('UPDATE empresa SET nombre_corto=$1, gerente=$2, gerente_cargo=$3, jira_usuario=$4, logo=$5 WHERE id=1',
    [str(b.empresa, 80) || null, str(b.gerente, 120) || null, str(b.cargo, 120) || null, str(b.jiraUser, 120) || null, b.logo || null]);
  res.json({ ok: true });
});

// ── Configuración (.env) ────────────────────────────────────────────────────
const KEYS = ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_JQL', 'JIRA_EPIC_PROJECT',
  'JIRA_FIELD_PRODUCTO', 'JIRA_FIELD_LIDER', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_TO', 'IA_PROVIDER', 'IA_API_KEY', 'IA_MODEL', 'IA_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL'];
const SECRETS = ['PGPASSWORD', 'JIRA_API_TOKEN', 'SMTP_PASS', 'IA_API_KEY', 'ANTHROPIC_API_KEY'];
app.get('/api/config', localOnly, (_req, res) => {
  const out = {};
  for (const k of KEYS) { if (SECRETS.includes(k)) out[k + '_SET'] = !!process.env[k]; else out[k] = process.env[k] || ''; }
  out.IA_API_KEY_SET = !!(process.env.IA_API_KEY || process.env.ANTHROPIC_API_KEY); // la clave anterior de Anthropic sigue valiendo
  res.json(out);
});
function writeEnv(changes) {
  const lines = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/) : [];
  const seen = new Set();
  const out = lines.map(l => { const m = l.match(/^\s*([A-Z_]+)\s*=/); if (m && m[1] in changes) { seen.add(m[1]); return `${m[1]}=${envFile.quote(changes[m[1]])}`; } return l; });
  for (const [k, v] of Object.entries(changes)) if (!seen.has(k)) out.push(`${k}=${envFile.quote(v)}`);
  fs.writeFileSync(ENV_FILE, out.join('\n'));
}
app.post('/api/config', localOnly, (req, res) => {
  const changes = {};
  for (const k of KEYS) {
    if (!(k in (req.body || {}))) continue;
    const v = String(req.body[k]).trim();
    if (/[\r\n]/.test(v)) return res.status(400).json({ error: `Valor no válido en ${k}.` });
    if (SECRETS.includes(k) && !v) continue; // en blanco = conservar la clave actual
    changes[k] = v;
  }
  writeEnv(changes);
  Object.assign(process.env, changes);
  if (Object.keys(changes).some(k => k.startsWith('PG'))) resetPool();
  res.json({ ok: true, guardados: Object.keys(changes).filter(k => !SECRETS.includes(k)) });
});

const mailer = (o = {}) => {
  const host = o.SMTP_HOST || process.env.SMTP_HOST, user = o.SMTP_USER || process.env.SMTP_USER, pass = o.SMTP_PASS || process.env.SMTP_PASS;
  if (!host || !user) throw new Error('Configure el servidor SMTP y el correo remitente.');
  const secure = String(o.SMTP_SECURE || process.env.SMTP_SECURE) === 'true';
  return { t: nodemailer.createTransport({ host, port: Number(o.SMTP_PORT || process.env.SMTP_PORT || (secure ? 465 : 587)), secure, auth: pass ? { user, pass } : undefined }), from: user,
    to: o.MAIL_TO || process.env.MAIL_TO || user };
};
app.post('/api/config/test/:what', localOnly, async (req, res) => {
  const o = req.body || {};
  try {
    if (req.params.what === 'db') {
      const c = new Client({ host: o.PGHOST || process.env.PGHOST, port: Number(o.PGPORT || process.env.PGPORT || 5432), database: o.PGDATABASE || process.env.PGDATABASE,
        user: o.PGUSER || process.env.PGUSER, password: o.PGPASSWORD || process.env.PGPASSWORD, connectionTimeoutMillis: 5000 });
      await c.connect(); const r = await c.query('SELECT count(*) FILTER (WHERE abierto) AS n FROM jira_issues'); await c.end();
      return res.json({ message: `Conexión correcta: ${r.rows[0].n} tickets abiertos en la base.` });
    }
    if (req.params.what === 'jira') return res.json({ message: `Conexión correcta con Jira como ${await testJira(o)}.` });
    if (req.params.what === 'ia') return res.json({ message: await require('./llm').probar(o) });
    if (req.params.what === 'mail') {
      const m = mailer(o);
      await m.t.sendMail({ from: m.from, to: m.to, subject: `Prueba · ${(await empresa()).nombre_corto || 'Command Center'}`, text: 'Correo de prueba enviado desde el tablero local. La configuración de envío funciona.' });
      return res.json({ message: `Correo de prueba enviado a ${m.to}.` });
    }
    res.status(404).json({ error: 'Prueba desconocida.' });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// ── Envío del informe ───────────────────────────────────────────────────────
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
app.post('/api/send-report', localOnly, async (req, res) => {
  const b = req.body || {};
  if (!b.pdf || !b.xlsx) return res.status(400).json({ error: 'Faltan los adjuntos del informe.' });
  try {
    const m = mailer(), fecha = String(b.fecha || new Date().toISOString().slice(0, 10)).slice(0, 10), mk = (await empresa()).nombre_corto || 'Command Center', emp = String(b.empresa || mk).replace(/[^\w ]/g, '').trim() || 'Empresa';
    await m.t.sendMail({ from: m.from, to: m.to, subject: `${mk} · Command Center · ${b.empresa || ''} · ${fecha}`,
      html: `<p><b>${esc(b.resumen)}</b></p><p>${esc(b.operacion)}</p><p>Se adjuntan el PDF con las gráficas y el Excel con los datos.</p>
             <p style="color:#166c5e;font-size:12px">Generado por ${esc(mk)} – Gerencia de Proyectos · ${esc(b.gerente)}<br>Información exclusiva y de uso confidencial de ${esc(b.empresa)}. Prohibida su reproducción o distribución sin autorización.</p>`,
      attachments: [{ filename: `${emp.replace(/ /g, '_')}_graficas_${fecha}.pdf`, content: Buffer.from(b.pdf, 'base64') },
                    { filename: `${emp.replace(/ /g, '_')}_datos_${fecha}.xlsx`, content: Buffer.from(b.xlsx, 'base64') }] });
    res.json({ message: `Informe enviado a ${m.to}.` });
  } catch (err) { console.error('[send-report]', err.message); res.status(400).json({ error: err.message }); }
});

app.get('/api/jira/diagnostico', permisos.exigir('sync'), async (_req, res) => { try { res.json(await require('./sync-jira').diagnostico()); } catch (err) { res.status(500).json({ error: err.message }); } });

// Historial completo de la base (todo lo sincronizado de Jira + lo sugerido) para revisar o llevar a Excel
app.get('/api/jira/historial.csv', permisos.exigir('exportar'), async (_req, res) => {
  try {
    const cols = [['Clave', 'clave'], ['Resumen', 'resumen'], ['Estado', 'estado'], ['Abierto', "CASE WHEN abierto THEN 'SI' ELSE 'NO' END"], ['Tipo', 'tipo'], ['Proyecto', 'proyecto_clave'], ['Creada', 'creada'],
      ['Resuelta', "to_char(resuelta AT TIME ZONE 'America/Santo_Domingo', 'YYYY-MM-DD HH24:MI')"], ['Prioridad en Jira', 'prioridad'], ['Prioridad sugerida', 'prioridad_inferida'], ['Motivo de la sugerencia', 'prioridad_motivo'], ['Prioridad No', 'prioridad_no'],
      ['Clasificación en Jira', 'clasificacion'], ['Clasificación sugerida', 'clasif_inferida'], ['Confianza %', 'clasif_confianza'], ['Developer_técnico', 'developer'], ['Analista_funcional', 'analista'],
      ['Empresa_cliente', 'empresa_cliente'], ['Producto', 'producto'], ['Área/Módulo', 'modulo'], ['Causa', 'causa']];
    const { rows } = await db().query(`SELECT ${cols.map(([n, c], i) => `${c} AS c${i}`).join(', ')} FROM jira_issues ORDER BY creada DESC, clave`);
    const q = v => { v = v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v); return /[",\n\r;]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="historial_jira_${new Date().toISOString().slice(0, 10)}.csv"` });
    res.send('\uFEFF' + [cols.map(c => c[0]).join(','), ...rows.map(r => cols.map((_, i) => q(r['c' + i])).join(','))].join('\r\n'));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Sincronización ──────────────────────────────────────────────────────────
let syncing = false;
app.post('/api/sync', permisos.exigir('sync'), async (req, res) => {
  if (syncing) return res.status(409).json({ error: 'Ya hay una sincronización en curso.' });
  syncing = true;
  try { const upserted = await syncJira({ completa: req.body?.completa === true }); const epics = await syncPortfolio(); res.json({ upserted, epics }); }
  catch (err) { console.error('[api/sync]', err.message); res.status(500).json({ error: err.message }); }
  finally { syncing = false; }
});

// Esquema al arrancar (idempotente) y administrador inicial desde ADMIN_EMAIL
(async () => {
  await aplicarEsquema();
  const admin = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (admin) await db().query(`INSERT INTO usuarios (email, nombre, rol) VALUES ($1, $2, 'admin') ON CONFLICT (email) DO NOTHING`, [admin, process.env.ADMIN_NAME || 'Administrador']);
  // Contraseña inicial del administrador (solo si aún no tiene una)
  if (admin && process.env.ADMIN_PASSWORD) await db().query('UPDATE usuarios SET clave_hash=$2 WHERE email=$1 AND clave_hash IS NULL', [admin, bpm.hashClave(process.env.ADMIN_PASSWORD)]);
  // Migración única: la marca vieja (data/branding.json) pasa a la tabla empresa sin pisar lo ya cargado
  if (fs.existsSync(BRAND_FILE)) {
    const o = JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8') || '{}');
    await db().query(`UPDATE empresa SET nombre_corto=COALESCE(nombre_corto,$1), gerente=COALESCE(gerente,$2), gerente_cargo=COALESCE(gerente_cargo,$3),
      jira_usuario=COALESCE(jira_usuario,$4), logo=COALESCE(logo,$5) WHERE id=1`, [o.empresa || null, o.gerente || null, o.cargo || null, o.jiraUser || null, o.logo || null]);
    fs.renameSync(BRAND_FILE, BRAND_FILE + '.migrado');
  }
  app.listen(PORT, HOST, () => console.log(`Command Center en http://${HOST}:${PORT}`));
})().catch(e => { console.error('No se pudo preparar la base de datos:', e.message); process.exit(1); });
