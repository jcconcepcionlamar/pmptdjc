// Sincronización Jira Cloud (JIRA_SITE) -> PostgreSQL
// Uso directo:  node sync-jira.js      (también lo usa el botón "Sincronizar con Jira")
// Credenciales: SOLO en el archivo .env (nunca en el código ni en el repositorio).
require('./env'); // ENV_FILE: .env persistente fuera del código
const { Pool } = require('pg');

const mkPool = () => new Pool({
  host: process.env.PGHOST || 'localhost',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'bpstec_command_center',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD,
});
let pool = mkPool();
const db = () => pool;
// Recrea la conexión cuando cambian los datos de la base desde la pantalla de configuración
function resetPool() { const old = pool; pool = mkPool(); old.end().catch(() => {}); }

const jql0 = () => process.env.JIRA_JQL || 'statusCategory != Done ORDER BY created DESC';
// Acepta el sitio pegado como URL completa
const host = s => String(s || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
const FIELDS = ['summary', 'status', 'priority', 'assignee', 'project', 'issuetype', 'created', 'updated'];

// Descarga todas las páginas del buscador de Jira Cloud (API v3, paginación por nextPageToken)
async function fetchJira(jql = jql0(), fields = FIELDS) {
  const { JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN } = process.env;
  if (!JIRA_SITE || !JIRA_EMAIL || !JIRA_API_TOKEN) {
    throw new Error('Faltan JIRA_SITE, JIRA_EMAIL o JIRA_API_TOKEN en el archivo .env');
  }
  const auth = 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
  const out = [];
  let nextPageToken;
  do {
    const r = await fetch(`https://${host(JIRA_SITE)}/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, fields, maxResults: 100, nextPageToken }),
    });
    if (!r.ok) throw new Error(`Jira respondió ${r.status}: revise el usuario, el token y el sitio`);
    const j = await r.json();
    out.push(...j.issues);
    nextPageToken = j.isLast ? undefined : j.nextPageToken;
  } while (nextPageToken);
  return out;
}

// Campos extra: SLA de Jira Service Management (por tipo de campo) y Producto / Líder (por id en .env o por nombre).
// Si el sitio no tiene esos campos, quedan vacíos y el resto de la sincronización sigue igual.
async function extraFields() {
  const { JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_FIELD_PRODUCTO, JIRA_FIELD_LIDER } = process.env;
  const x = { producto: JIRA_FIELD_PRODUCTO || null, lider: JIRA_FIELD_LIDER || null, resol: null, resp: null };
  try {
    const r = await fetch(`https://${host(JIRA_SITE)}/rest/api/3/field`, { headers: { Authorization: 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64'), Accept: 'application/json' } });
    if (!r.ok) return x;
    for (const f of await r.json()) {
      if (f.schema?.custom === 'com.atlassian.servicedesk:sd-sla-field') {
        if (!x.resol && /resoluci|resolution/i.test(f.name)) x.resol = f.id;
        if (!x.resp && /respuesta|response/i.test(f.name)) x.resp = f.id;
      }
      if (!x.producto && /^(producto|product)$/i.test(f.name)) x.producto = f.id;
      if (!x.lider && /^(l[ií]der|lead|team lead)/i.test(f.name)) x.lider = f.id;
    }
  } catch (e) { console.warn('[sync] No se pudieron leer los campos de Jira:', e.message); }
  return x;
}
const txt = v => v == null ? null : Array.isArray(v) ? (v.map(txt).filter(Boolean).join(', ') || null) : typeof v === 'object' ? (v.value || v.displayName || v.name || null) : String(v);
const slaBreached = s => !!(s?.ongoingCycle?.breached || (s?.completedCycles || []).some(c => c.breached));

const mapIssue = (i, x = {}) => {
  const f = i.fields, sla = x.resol ? f[x.resol] : null, resp = x.resp ? f[x.resp] : null, ms = sla?.ongoingCycle?.breachTime?.epochMillis;
  return [
    i.key,
    f.summary || '',
    f.status?.name || '',
    f.status?.statusCategory?.name || '',
    f.priority?.name || 'Normal',
    f.assignee?.displayName || 'Sin asignar',
    f.issuetype?.name || '',
    (f.created || '').slice(0, 10),
    (f.updated || '').slice(0, 10),
    f.project?.key || i.key.split('-')[0],
    f.project?.name || '',
    ms ? new Date(ms).toISOString() : null,
    sla ? slaBreached(sla) : null,
    sla ? !!sla.ongoingCycle?.paused : null,
    resp ? slaBreached(resp) : null,
    x.producto ? txt(f[x.producto])?.slice(0, 200) ?? null : null,
    x.lider ? txt(f[x.lider])?.slice(0, 120) ?? null : null,
  ];
};

// Reemplaza el conjunto de tickets abiertos en una transacción:
// lo que ya no viene de Jira queda marcado como abierto = FALSE (cerrado).
async function syncJira() {
  const x = await extraFields();
  const issues = await fetchJira(jql0(), [...FIELDS, ...[x.resol, x.resp, x.producto, x.lider].filter(Boolean)]);
  // Protección: si Jira no devuelve nada (token sin permisos, JQL o sitio incorrecto) no se toca la base
  if (!issues.length) throw new Error('Jira devolvió 0 tickets: revise JIRA_SITE, los permisos del usuario del token y JIRA_JQL. La base no se modificó.');
  const c = await db().connect();
  try {
    await c.query('BEGIN');
    await c.query('UPDATE jira_issues SET abierto = FALSE WHERE abierto');
    for (const i of issues) {
      await c.query(
        `INSERT INTO jira_issues (clave,resumen,estado,categoria,prioridad,asignado,tipo,creada,actualizada,proyecto_clave,proyecto,
           sla_vence,sla_vencido,sla_pausa,resp_vencida,producto,lider,abierto,sincronizado)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,TRUE,now())
         ON CONFLICT (clave) DO UPDATE SET resumen=EXCLUDED.resumen, estado=EXCLUDED.estado, categoria=EXCLUDED.categoria,
           prioridad=EXCLUDED.prioridad, asignado=EXCLUDED.asignado, tipo=EXCLUDED.tipo, actualizada=EXCLUDED.actualizada,
           proyecto_clave=EXCLUDED.proyecto_clave, proyecto=EXCLUDED.proyecto, sla_vence=EXCLUDED.sla_vence, sla_vencido=EXCLUDED.sla_vencido,
           sla_pausa=EXCLUDED.sla_pausa, resp_vencida=EXCLUDED.resp_vencida, producto=EXCLUDED.producto, lider=EXCLUDED.lider, abierto=TRUE, sincronizado=now()`,
        mapIssue(i, x));
    }
    await c.query('INSERT INTO sync_log (origen, tickets) VALUES ($1, $2)', ['jira', issues.length]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  return issues.length;
}

// Portafolio: épicas del proyecto de transformación (abiertas + finalizadas en los últimos 12 meses) y avance de sus tareas
async function syncPortfolio() {
  const EPIC_PROJECT = process.env.JIRA_EPIC_PROJECT;
  if (!EPIC_PROJECT) return 0; // portafolio opcional
  const epics = await fetchJira(`project = ${EPIC_PROJECT} AND issuetype = Epic AND (statusCategory != Done OR updated >= -365d) ORDER BY created DESC`,
    ['summary', 'status', 'assignee', 'duedate', 'created']);
  if (!epics.length) throw new Error(`Jira devolvió 0 épicas del proyecto ${EPIC_PROJECT}: el portafolio no se modificó.`);
  const agg = {};
  const keys = epics.map(e => e.key);
  for (let i = 0; i < keys.length; i += 50) {           // JQL por lotes de 50 épicas
    const kids = await fetchJira(`parent in (${keys.slice(i, i + 50).join(',')})`, ['parent', 'status']);
    for (const k of kids) {
      const p = k.fields.parent?.key; if (!p) continue;
      const a = agg[p] || (agg[p] = { hechas: 0, total: 0, bloqueadas: 0 });
      a.total++;
      if (k.fields.status?.statusCategory?.key === 'done') a.hechas++;
      if (/bloque|blocked/i.test(k.fields.status?.name || '')) a.bloqueadas++;
    }
  }
  const c = await db().connect();
  try {
    await c.query('BEGIN');
    await c.query('DELETE FROM jira_epics');
    for (const e of epics) {
      const f = e.fields, a = agg[e.key] || { hechas: 0, total: 0, bloqueadas: 0 };
      await c.query(`INSERT INTO jira_epics (clave,resumen,estado,asignado,hechas,total,bloqueadas,vence,creada,abierta)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [e.key, f.summary || '', f.status?.name || '', f.assignee?.displayName || 'Sin asignar', a.hechas, a.total, a.bloqueadas,
         f.duedate || null, (f.created || '').slice(0, 10) || null, f.status?.statusCategory?.key !== 'done']);
    }
    await c.query('COMMIT');
  } catch (err) { await c.query('ROLLBACK'); throw err; } finally { c.release(); }
  return epics.length;
}

// Prueba de credenciales de Jira (no modifica nada)
async function testJira(over = {}) {
  const site = over.JIRA_SITE || process.env.JIRA_SITE, email = over.JIRA_EMAIL || process.env.JIRA_EMAIL, token = over.JIRA_API_TOKEN || process.env.JIRA_API_TOKEN;
  if (!site || !email || !token) throw new Error('Faltan el sitio, el correo o el token de Jira.');
  const r = await fetch(`https://${host(site)}/rest/api/3/myself`, { headers: { Authorization: 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64'), Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Jira respondió ${r.status}: revise el correo, el token y el sitio.`);
  return (await r.json()).displayName;
}

module.exports = { db, resetPool, syncJira, syncPortfolio, testJira, fetchJira, mapIssue };

if (require.main === module) {
  (async () => { const n = await syncJira(); const e = await syncPortfolio(); return [n, e]; })()
    .then(([n, e]) => { console.log(`Sincronización completada: ${n} tickets abiertos y ${e} épicas del portafolio.`); return db().end(); })
    .catch(e => { console.error('Error:', e.message); process.exit(1); });
}
