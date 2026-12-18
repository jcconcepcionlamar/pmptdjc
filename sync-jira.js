// Sincronización Jira Cloud (JIRA_SITE) -> PostgreSQL
// Uso directo:  node sync-jira.js      (también lo usa el botón "Sincronizar con Jira")
// Credenciales: SOLO en el archivo .env (nunca en el código ni en el repositorio).
require('./env'); // ENV_FILE: .env persistente fuera del código
const { Pool } = require('pg');
const fs = require('fs'), path = require('path');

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
const FIELDS = ['summary', 'status', 'priority', 'assignee', 'project', 'issuetype', 'created', 'updated', 'resolutiondate'];
const DIA = 864e5, COMPLETA_CADA = 7 * DIA;   // cada 7 días se vuelve a leer todo para detectar tickets borrados o movidos

// Descarga todas las páginas del buscador de Jira Cloud (API v3, paginación por nextPageToken)
// Con onPage(issues) cada página se entrega al llegar (carga de miles de tickets sin acumular en memoria) y se devuelve el total.
async function fetchJira(jql = jql0(), fields = FIELDS, cred, onPage) {
  const { JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN } = cred ? { JIRA_SITE: cred.site, JIRA_EMAIL: cred.email, JIRA_API_TOKEN: cred.token } : process.env;
  if (!JIRA_SITE || !JIRA_EMAIL || !JIRA_API_TOKEN) {
    throw new Error('Faltan JIRA_SITE, JIRA_EMAIL o JIRA_API_TOKEN en el archivo .env');
  }
  const auth = 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
  const out = []; let total = 0;
  let nextPageToken;
  do {
    const r = await fetch(`https://${host(JIRA_SITE)}/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, fields, maxResults: 100, nextPageToken }),
    });
    if (!r.ok) throw new Error(`Jira respondió ${r.status}: revise el usuario, el token y el sitio`);
    const j = await r.json();
    if (onPage) { total += j.issues.length; await onPage(j.issues); } else out.push(...j.issues);
    nextPageToken = j.isLast ? undefined : j.nextPageToken;
  } while (nextPageToken);
  return onPage ? total : out;
}

// Campos extra: SLA de Jira Service Management (por tipo de campo) y Producto / Líder (por id en .env o por nombre).
// Si el sitio no tiene esos campos, quedan vacíos y el resto de la sincronización sigue igual.
async function extraFields(cred) {
  const { JIRA_FIELD_PRODUCTO, JIRA_FIELD_LIDER } = process.env;
  const { JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN } = cred ? { JIRA_SITE: cred.site, JIRA_EMAIL: cred.email, JIRA_API_TOKEN: cred.token } : process.env;
  const x = { producto: JIRA_FIELD_PRODUCTO || null, lider: JIRA_FIELD_LIDER || null, resol: null, resp: null, analista: null, developer: null, empresa: null, clasif: null, causa: null, prioNo: null, modulo: null, nombres: {} };
  try {
    const r = await fetch(`https://${host(JIRA_SITE)}/rest/api/3/field`, { headers: { Authorization: 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64'), Accept: 'application/json' } });
    if (!r.ok) return x;
    for (const f of await r.json()) {
      if (f.schema?.custom === 'com.atlassian.servicedesk:sd-sla-field') {
        if (!x.resol && /resoluci|resolution/i.test(f.name)) x.resol = f.id;
        if (!x.resp && /respuesta|response/i.test(f.name)) x.resp = f.id;
      }
      const n = norm(f.name);
      if (!x.analista && n === 'analista_funcional') x.analista = f.id;
      if (!x.developer && n === 'developer_tecnico') x.developer = f.id;
      if (!x.empresa && n === 'empresa_cliente') x.empresa = f.id;
      if (!x.clasif && n === 'clasificacion_de_la_solicitud') x.clasif = f.id;
      if (!x.causa && n === 'causa') x.causa = f.id;
      if (!x.prioNo && n === 'prioridad_no') x.prioNo = f.id;
      if (!x.modulo && n === 'area/modulo') x.modulo = f.id;
      if (!x.producto && /^(producto|product)$/i.test(f.name)) x.producto = f.id;
      if (!x.lider && /^(l[ií]der|lead|team lead)/i.test(f.name)) x.lider = f.id;
    }
  } catch (e) { console.warn('[sync] No se pudieron leer los campos de Jira:', e.message); }
  return x;
}
// Nombre normalizado de un campo: sin tildes, en minúsculas y con _ en lugar de espacios
const norm = s => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s_]+/g, '_');
const txt = v => v == null ? null : Array.isArray(v) ? (v.map(txt).filter(Boolean).join(', ') || null) : typeof v === 'object' ? (v.value || v.displayName || v.name || null) : String(v);
const slaBreached = s => !!(s?.ongoingCycle?.breached || (s?.completedCycles || []).some(c => c.breached));

// Jira guarda miles de tickets migrados con año 0024 (en vez de 2024): se corrige al guardar
const fecha = v => { const d = (v || '').slice(0, 10); return /^00\d\d-/.test(d) ? '20' + d.slice(2) : d; };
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
    fecha(f.created),
    fecha(f.updated),
    f.project?.key || i.key.split('-')[0],
    f.project?.name || '',
    ms ? new Date(ms).toISOString() : null,
    sla ? slaBreached(sla) : null,
    sla ? !!sla.ongoingCycle?.paused : null,
    resp ? slaBreached(resp) : null,
    x.producto ? txt(f[x.producto])?.slice(0, 200) ?? null : null,
    x.lider ? txt(f[x.lider])?.slice(0, 120) ?? null : null,
    x.analista ? txt(f[x.analista]) : null,
    x.developer ? txt(f[x.developer])?.trim() ?? null : null,
    x.empresa ? txt(f[x.empresa]) : null,
    x.clasif ? txt(f[x.clasif]) : null,
    x.causa ? txt(f[x.causa])?.slice(0, 2000) ?? null : null,
    f.reporter?.displayName || null,
    f.resolutiondate || null,
    x.prioNo ? txt(f[x.prioNo]) : null,
    x.modulo ? txt(f[x.modulo]) : null,
    f.status?.statusCategory?.key !== 'done',   // abierto
  ];
};

// Todo el historial de Jira (abiertos y cerrados) vive en PostgreSQL. La primera vez (y cada 7 días) se lee todo;
// cada hora solo lo creado o modificado desde la última lectura buena. «abierto» = la categoría del estado no es Done.
async function syncJira(opc = {}) {
  try { return await syncJira0(opc); }
  catch (e) { await db().query("INSERT INTO sync_log (origen, tickets, estado, detalle) VALUES ('jira', 0, 'error', $1)", [String(e.message).slice(0, 400)]).catch(() => {}); throw e; }
}
// Conexiones: la principal (.env) y las adicionales activas de la tabla jira_conexiones.
// Cada una sincroniza solo SUS tickets; si una falla, las demás se sincronizan igual.
async function conexiones() {
  const out = [{ nombre: 'Principal', cred: null, site: host(process.env.JIRA_SITE), jql: jql0() }];
  const r = await db().query('SELECT id, nombre, sitio, email, token, jql FROM jira_conexiones WHERE activa ORDER BY id').catch(() => ({ rows: [] }));
  for (const x of r.rows) out.push({ id: x.id, nombre: x.nombre, cred: { site: x.sitio, email: x.email, token: x.token }, site: host(x.sitio), jql: x.jql || jql0() });
  return out;
}
async function syncJira0(opc) {
  const todas = await conexiones(), sitios = todas.map(c => c.site).filter(Boolean);
  let total = 0, ok = 0, primero;
  for (const c of todas) {
    try { total += await syncUna(c, sitios, opc); ok++; if (c.id) await db().query("UPDATE jira_conexiones SET ultimo_estado='ok', ultima_sync=now() WHERE id=$1", [c.id]); }
    catch (e) {
      primero = primero || e;
      if (c.id) await db().query('UPDATE jira_conexiones SET ultimo_estado=$2, ultima_sync=now() WHERE id=$1', [c.id, String(e.message).slice(0, 300)]).catch(() => {});
      if (todas.length > 1) await db().query("INSERT INTO sync_log (origen, tickets, estado, detalle) VALUES ('jira', 0, 'error', $1)", [`[${c.nombre}] ${String(e.message).slice(0, 380)}`]).catch(() => {});
    }
  }
  if (!ok) throw primero;
  // clasificación y prioridad sugeridas para los tickets que no las traen (nunca modifica Jira)
  try { await require('./clasificar').inferir(db()); } catch (e) { console.warn('[sync] clasificar:', e.message); }
  return total;
}
// El filtro JQL de la conexión define el alcance; el filtro por defecto («no terminados») significa «todo el historial»
const alcance = jql => { const j = String(jql || '').replace(/\s+order\s+by[\s\S]*$/i, '').trim(); return !j || /^statusCategory\s*!=\s*Done$/i.test(j) ? 'created >= "0001-01-01"' : j; };   // «0001»: Jira trae miles de tickets migrados con año 0024
const COLS = ['clave', 'resumen', 'estado', 'categoria', 'prioridad', 'asignado', 'tipo', 'creada', 'actualizada', 'proyecto_clave', 'proyecto', 'sla_vence', 'sla_vencido', 'sla_pausa', 'resp_vencida',
  'producto', 'lider', 'analista', 'developer', 'empresa_cliente', 'clasificacion', 'causa', 'reportero', 'resuelta', 'prioridad_no', 'modulo', 'abierto', 'sitio'];
const UPSERT = `INSERT INTO jira_issues (${COLS.join(',')}, sincronizado) VALUES (${COLS.map((_, i) => '$' + (i + 1)).join(',')}, now())
  ON CONFLICT (clave) DO UPDATE SET ${COLS.slice(1).map(c => `${c}=EXCLUDED.${c}`).join(', ')}, sincronizado=now()`;
async function syncUna(con, sitios, opc = {}) {
  const cred = con.cred, x = await extraFields(cred);
  const est = (await db().query('SELECT completa, ultima_ok FROM jira_sync_estado WHERE sitio=$1', [con.site])).rows[0];
  const completa = !!opc.completa || !est?.completa || Date.now() - new Date(est.completa) > COMPLETA_CADA || !est.ultima_ok;
  const inicio = new Date(), minutos = completa ? 0 : Math.max(30, Math.ceil((inicio - new Date(est.ultima_ok)) / 60000) + 15);   // margen de 15 min
  const jql = completa ? alcance(con.jql) : `(${alcance(con.jql)}) AND updated >= -${minutos}m`;
  const campos = [...FIELDS, 'reporter', ...[x.resol, x.resp, x.producto, x.lider, x.analista, x.developer, x.empresa, x.clasif, x.causa, x.prioNo, x.modulo].filter(Boolean)];
  const slug = (con.site.split('.')[0] || 'x').toLowerCase();
  let n = 0;
  const pagina = async issues => {
    // la clave de un sitio configurado que ya existe en otro sitio se guarda como «sitio:CLAVE»
    const dueño = new Map((await db().query('SELECT clave, sitio FROM jira_issues WHERE clave = ANY($1)', [issues.map(i => i.key)])).rows.map(r => [r.clave, r.sitio]));
    for (const i of issues) {
      const o = dueño.get(i.key), clave = o && o !== con.site && sitios.includes(o) ? `${slug}:${i.key}` : i.key;
      await db().query(UPSERT, [clave, ...mapIssue(i, x).slice(1), con.site]);
    }
    n += issues.length;
  };
  await fetchJira(jql, campos, cred, pagina);
  if (completa) {
    // Protección: si Jira no devuelve nada (token sin permisos, JQL o sitio incorrecto) no se toca la base
    if (!n) throw new Error(`Jira devolvió 0 tickets en ${con.site || 'el sitio'}: revise el sitio, los permisos del usuario del token y el filtro JQL. La base no se modificó.`);
    // lo que ya no viene de Jira (borrado, movido o sin permiso) se marca como cerrado
    await db().query('UPDATE jira_issues SET abierto = FALSE WHERE abierto AND sincronizado < $1 AND (sitio = $2 OR sitio IS NULL OR NOT (sitio = ANY($3)))', [inicio, con.site, sitios]);
  }
  await db().query(`INSERT INTO jira_sync_estado (sitio, completa, ultima_ok) VALUES ($1, $2, $3)
    ON CONFLICT (sitio) DO UPDATE SET completa = COALESCE($2, jira_sync_estado.completa), ultima_ok = $3`, [con.site, completa ? inicio : null, inicio]);
  await db().query('INSERT INTO sync_log (origen, tickets, estado, detalle) VALUES ($1, $2, $3, $4)', ['jira', n, 'ok', `${con.nombre}${sitios.length > 1 ? ' · ' + con.site : ''} · ${completa ? 'carga completa' : 'cambios de los últimos ' + minutos + ' min'}`]);
  return n;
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

// Esquema idempotente. Lo aplican la app y este script al arrancar (el contenedor de sincronización puede arrancar antes que la app); el candado evita que choquen.
async function aplicarEsquema() {
  const c = await db().connect();
  try { await c.query('SELECT pg_advisory_lock(7102)'); await c.query(fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8')); }
  finally { await c.query('SELECT pg_advisory_unlock(7102)').catch(() => {}); c.release(); }
}

// Prueba de credenciales de Jira (no modifica nada)
async function testJira(over = {}) {
  const site = over.JIRA_SITE || process.env.JIRA_SITE, email = over.JIRA_EMAIL || process.env.JIRA_EMAIL, token = over.JIRA_API_TOKEN || process.env.JIRA_API_TOKEN;
  if (!site || !email || !token) throw new Error('Faltan el sitio, el correo o el token de Jira.');
  const r = await fetch(`https://${host(site)}/rest/api/3/myself`, { headers: { Authorization: 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64'), Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Jira respondió ${r.status}: revise el correo, el token y el sitio.`);
  return (await r.json()).displayName;
}

// Diagnóstico: ¿Jira responde?, ¿el filtro devuelve tickets?, ¿existen los campos?, ¿qué porcentaje de tickets los trae?
async function diagnostico() {
  const out = { filtro: jql0(), sitio: host(process.env.JIRA_SITE), usuario: null, tickets_jira: null, campos: [], relleno: [], sincronizaciones: [], problemas: [] };
  const mal = t => out.problemas.push(t);
  const { JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN } = process.env;
  if (!JIRA_SITE || !JIRA_EMAIL || !JIRA_API_TOKEN) mal('Falta el sitio, el correo o el token de Jira: complételos en Configuración › Jira.');
  else {
    try { out.usuario = await testJira(); } catch (e) { mal(e.message + ' Con este error no se puede sincronizar nada.'); }
    if (out.usuario) {
      try {
        const r = await fetch(`https://${host(JIRA_SITE)}/rest/api/3/search/approximate-count`, { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64'), Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ jql: jql0().replace(/\s+order\s+by[\s\S]*$/i, '') }) });
        if (r.ok) out.tickets_jira = (await r.json()).count;
      } catch (_) { /* el conteo es informativo */ }
      if (out.tickets_jira === 0) mal(`Jira no devuelve ningún ticket con el filtro actual para ${out.usuario} en ${out.sitio}. Revise que el sitio sea el correcto, que la cuenta del token vea los proyectos y el filtro JQL.`);
      const x = await extraFields();
      if (!x.developer && !x.analista && !x.clasif) mal(`El sitio ${out.sitio} no tiene los campos Developer_técnico, Analista_funcional ni Clasificación: parece un portal de servicio. Use como sitio principal el Jira de trabajo (p. ej. bpstec.atlassian.net) y deje este como cuenta adicional.`);
      const campo = (nombre, id, requerido, nota) => { out.campos.push({ nombre, id: id || null, requerido });
        if (!id) mal(`${requerido ? 'Falta' : 'No existe'} el campo «${nombre}» en este Jira${requerido ? ': el informe de desempeño lo necesita' : ' (' + (nota || 'esa columna queda vacía') + ')'}.`); };
      campo('Developer_técnico', x.developer, true); campo('Analista_funcional', x.analista, true); campo('Empresa_cliente', x.empresa, false);
      campo('Clasificación de la solicitud', x.clasif, false); campo('Causa', x.causa, false); campo('Producto', x.producto, false);
      campo('Líder', x.lider, false, 'normal si no lo usan; la columna Líder queda vacía'); campo('SLA de resolución', x.resol, false, 'solo existe en Jira Service Management');
    }
  }
  try {
    const n = (await db().query('SELECT count(*)::int n FROM jira_issues WHERE abierto')).rows[0].n;
    out.abiertos_bd = n;
    if (n) {
      const cols = [['Responsable (asignado)', "asignado <> 'Sin asignar'"], ['Developer_técnico', "developer IS NOT NULL AND developer <> ''"], ['Analista_funcional', "analista IS NOT NULL AND analista <> ''"],
        ['Empresa_cliente', "empresa_cliente IS NOT NULL AND empresa_cliente <> ''"], ['Clasificación', "clasificacion IS NOT NULL AND clasificacion <> ''"], ['Clasificación (Jira + sugerida)', "COALESCE(NULLIF(clasificacion, ''), clasif_inferida) IS NOT NULL"], ['Producto', "producto IS NOT NULL AND producto <> ''"],
        ['Líder', "lider IS NOT NULL AND lider <> ''"], ['SLA de resolución', 'sla_vence IS NOT NULL OR sla_vencido IS NOT NULL']];
      const r = (await db().query(`SELECT ${cols.map(([, c], i) => `count(*) FILTER (WHERE ${c})::int c${i}`).join(', ')} FROM jira_issues WHERE abierto`)).rows[0];
      out.relleno = cols.map(([nombre], i) => ({ nombre, con: r['c' + i], total: n, pct: Math.round(100 * r['c' + i] / n) }));
      for (const f of out.relleno) if (f.pct < 50 && !/Líder|SLA/.test(f.nombre)) mal(`Solo ${f.pct}% de los tickets abiertos tienen ${f.nombre}: los indicadores que dependen de ese dato mostrarán ceros o «N/D».`);
    } else mal('La base del tablero no tiene tickets abiertos: el tablero muestra una instantánea vieja hasta que la sincronización funcione.');
    out.historial = (await db().query(`SELECT count(*)::int total, count(*) FILTER (WHERE abierto)::int abiertos, count(*) FILTER (WHERE NOT abierto)::int cerrados,
      count(*) FILTER (WHERE clasificacion IS NOT NULL AND clasificacion <> '')::int clasif_jira, count(*) FILTER (WHERE clasif_inferida IS NOT NULL)::int clasif_sugerida,
      count(*) FILTER (WHERE prioridad_inferida IS NOT NULL)::int prioridad_sugerida, (SELECT max(completa) FROM jira_sync_estado) completa, (SELECT max(ultima_ok) FROM jira_sync_estado) ultima FROM jira_issues`)).rows[0];
    out.sincronizaciones = (await db().query("SELECT estado, tickets, detalle, ejecutado FROM sync_log WHERE origen='jira' ORDER BY ejecutado DESC LIMIT 5")).rows;
    const ult = out.sincronizaciones[0];
    if (ult?.estado === 'error') mal('La última sincronización falló: ' + ult.detalle);
  } catch (e) { mal('No se pudo leer la base de datos: ' + e.message); }
  return out;
}

module.exports = { db, resetPool, aplicarEsquema, syncJira, syncPortfolio, testJira, fetchJira, mapIssue, extraFields, norm, host, diagnostico };

if (require.main === module) {
  (async () => { await aplicarEsquema(); const n = await syncJira({ completa: process.argv.includes('--completa') }); const e = await syncPortfolio(); return [n, e]; })()
    .then(([n, e]) => { console.log(`Sincronización completada: ${n} tickets leídos de Jira y ${e} épicas del portafolio.`); return db().end(); })
    .catch(e => { console.error('Error:', e.message); process.exit(1); });
}
