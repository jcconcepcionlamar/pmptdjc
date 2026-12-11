// Copiloto de operaciones (Claude, solo lectura). El servidor arma los prompts con datos de PostgreSQL y Jira:
// el navegador envía claves de tickets, cifras cortas o una pregunta de hasta 500 caracteres.
//   POST /api/ia/preguntar    { pregunta } -> { texto }   (asistente del tablero)
//   POST /api/ia/brief        { keys:[...], indicadores:"...", carga:"...", filtros:"..." } -> { texto }
//   POST /api/ia/ticket/:key  -> { texto, ticket:{ resumen, desc_len, adjuntos } }
const express = require('express');
const Anthropic = require('@anthropic-ai/sdk');

const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
const cut = (s, n) => String(s ?? '').slice(0, n);
// Texto plano de un documento ADF de Jira (descripción)
const adf = n => !n ? '' : typeof n === 'string' ? n : n.text || (n.content || []).map(adf).join('') + (/^(paragraph|heading|listItem|codeBlock)$/.test(n.type) ? '\n' : '');

module.exports = function ia({ db, requireRole }) {
  const r = express.Router();
  const marca = async () => { const e = (await db().query('SELECT nombre, nombre_corto FROM empresa WHERE id=1')).rows[0] || {}; return e.nombre_corto || e.nombre || 'la empresa'; };

  async function claude(system, content) {
    if (!process.env.ANTHROPIC_API_KEY) { const e = new Error('Configure la clave de IA (Anthropic) en Configuración › IA.'); e.status = 400; throw e; }
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }); // por llamada: la clave puede cambiar desde Configuración
    const m = await client.messages.create({ model: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5', max_tokens: 4000,
      output_config: { effort: 'medium' }, system, messages: [{ role: 'user', content }] });
    if (m.stop_reason === 'refusal') return 'La IA no pudo responder esta solicitud. Revise el contenido del ticket o inténtelo con otro.';
    return m.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  }
  const fail = (res, err) => { console.error('[ia]', err.message); res.status(err.status || 502).json({ error: err.status ? err.message : 'No se pudo generar la respuesta de IA: ' + err.message }); };
  const sla = t => t.sla_vencido ? 'vencido' : t.sla_pausa ? 'en pausa' : t.sla_vence ? Math.round((new Date(t.sla_vence) - Date.now()) / 36e5) + ' h restantes' : 'sin SLA';

  r.post('/api/ia/brief', requireRole('gerencia', 'lider'), async (req, res) => {
    try {
      const b = req.body || {}, keys = (Array.isArray(b.keys) ? b.keys : []).filter(k => KEY_RE.test(k)).slice(0, 30);
      if (!keys.length) return res.status(400).json({ error: 'No hay tickets para resumir.' });
      const { rows } = await db().query(`SELECT clave, resumen, producto, asignado, estado, prioridad, sla_vence, sla_vencido, sla_pausa,
        (current_date - creada) AS dias FROM jira_issues WHERE clave = ANY($1)`, [keys]);
      const orden = new Map(keys.map((k, i) => [k, i])); rows.sort((x, y) => orden.get(x.clave) - orden.get(y.clave));
      const top = rows.map(t => `${t.clave} | ${cut(t.resumen, 90)} | ${t.producto || '—'} | ${t.asignado} | ${t.estado} | ${t.prioridad} | SLA: ${sla(t)} | ${t.dias} d`).join('\n');
      const mk = await marca();
      const texto = await claude(`Eres el gerente de proyectos y soporte de ${mk}. Escribes en español, texto plano sin markdown. Usas solo los datos dados: no inventes cifras ni nombres.`,
        `Prepara el brief operativo de hoy (${new Date().toLocaleDateString('es-DO')}) para la reunión diaria del equipo de soporte, máximo 320 palabras, con estas secciones: ` +
        `1) Situación en una frase; 2) Riesgos de SLA (cita claves); 3) Bloqueos y tickets sin dueño; 4) Carga del equipo; 5) Acciones para hoy con responsable sugerido (rol, o nombre si aparece en los datos).\n\n` +
        `Filtros: ${cut(b.filtros, 300) || 'ninguno'}\nIndicadores:\n${cut(b.indicadores, 800)}\nCarga: ${cut(b.carga, 600)}\nTop ${rows.length} por riesgo:\n${top}`);
      res.json({ texto });
    } catch (err) { fail(res, err); }
  });

  r.post('/api/ia/preguntar', requireRole('gerencia', 'lider'), async (req, res) => {
    try {
      const pregunta = cut(req.body?.pregunta, 500).trim();
      if (!pregunta) return res.status(400).json({ error: 'Escriba una pregunta.' });
      const { rows } = await db().query(`SELECT clave, resumen, asignado, estado, prioridad, sla_vence, sla_vencido, sla_pausa,
        (current_date - creada) AS dias FROM jira_issues WHERE abierto
        ORDER BY sla_vencido DESC NULLS LAST, (prioridad IN ('Highest','High')) DESC, creada`);
      const epicas = (await db().query('SELECT resumen, estado, asignado, hechas, total, bloqueadas, vence FROM jira_epics WHERE abierta ORDER BY vence NULLS LAST LIMIT 40')).rows;
      if (!rows.length && !epicas.length) return res.status(400).json({ error: 'Todavía no hay datos: sincronice con Jira primero.' });
      const por = campo => Object.entries(rows.reduce((a, t) => (a[t[campo]] = (a[t[campo]] || 0) + 1, a), {})).sort((a, b) => b[1] - a[1]).slice(0, 15).map(p => p.join(': ')).join(', ');
      const tickets = rows.slice(0, 60).map(t => `${t.clave} | ${cut(t.resumen, 80)} | ${t.asignado} | ${t.estado} | ${t.prioridad} | SLA: ${sla(t)} | ${t.dias} d`).join('\n');
      const iniciativas = epicas.map(e => `${cut(e.resumen, 70)} | ${e.estado} | ${e.asignado} | ${e.hechas}/${e.total} tareas | bloqueadas ${e.bloqueadas} | vence ${e.vence ? new Date(e.vence).toISOString().slice(0, 10) : '—'}`).join('\n');
      const mk = await marca();
      const texto = await claude(`Eres el asistente de gestión de proyectos y soporte de ${mk}. Respondes en español, breve, en texto plano sin markdown. Usas solo los datos dados; si no alcanzan, dilo.`,
        `Hoy es ${new Date().toLocaleDateString('es-DO')}.\nTickets abiertos: ${rows.length}\nPor responsable: ${por('asignado')}\nPor prioridad: ${por('prioridad')}\n` +
        `Los ${Math.min(rows.length, 60)} de mayor riesgo:\n${tickets}\nIniciativas activas:\n${iniciativas}\n\nPregunta: ${pregunta}`);
      res.json({ texto });
    } catch (err) { fail(res, err); }
  });

  r.post('/api/ia/ticket/:key', requireRole('gerencia', 'lider'), async (req, res) => {
    const key = String(req.params.key).toUpperCase();
    if (!KEY_RE.test(key)) return res.status(400).json({ error: 'Clave de ticket no válida.' });
    try {
      const { JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN } = process.env;
      if (!JIRA_SITE || !JIRA_EMAIL || !JIRA_API_TOKEN) return res.status(400).json({ error: 'Configure Jira en Configuración.' });
      const j = await fetch(`https://${JIRA_SITE}/rest/api/3/issue/${key}?fields=summary,issuetype,status,priority,description,attachment`,
        { headers: { Authorization: 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64'), Accept: 'application/json' } });
      if (!j.ok) return res.status(j.status === 404 ? 404 : 502).json({ error: j.status === 404 ? `Jira no encuentra ${key} (o el usuario no tiene permiso).` : `Jira respondió ${j.status}.` });
      const f = (await j.json()).fields || {}, desc = cut(adf(f.description).trim(), 4000), adjuntos = (f.attachment || []).length;
      const t = (await db().query(`SELECT producto, asignado, sla_vence, sla_vencido, sla_pausa, (current_date - creada) AS dias, (current_date - actualizada) AS quieto
        FROM jira_issues WHERE clave=$1`, [key])).rows[0] || {};
      const mk = await marca();
      const texto = await claude(`Eres analista sénior de soporte de ${mk}. Escribes en español, texto plano sin markdown. No inventes datos que no estén en el ticket.`,
        `Analiza este ticket de Jira, máximo 280 palabras, con: 1) Clasificación (incidente, solicitud, mejora o consulta) y módulo probable; 2) Urgencia real y por qué; ` +
        `3) Información que falta según el estándar de documentación (título claro; qué pasa, dónde, a quién afecta y lo esperado; evidencias; pasos de reproducción); 4) Próximos pasos técnicos; 5) Borrador breve de respuesta al cliente.\n\n` +
        `Clave: ${key}\nTítulo: ${cut(f.summary, 300)}\nTipo: ${f.issuetype?.name || ''}\nEstado: ${f.status?.name || ''}\nPrioridad: ${f.priority?.name || ''}\nProducto: ${t.producto || '—'}\n` +
        `Responsable: ${t.asignado || '—'}\nSLA: ${t.sla_vence !== undefined ? sla(t) : 'desconocido'}\nAntigüedad: ${t.dias ?? '?'} días; sin actualizar: ${t.quieto ?? '?'} días\nAdjuntos: ${adjuntos}\nDescripción:\n${desc || '(vacía)'}`);
      res.json({ texto, ticket: { resumen: f.summary || '', desc_len: desc.replace(/\s/g, '').length, adjuntos } });
    } catch (err) { fail(res, err); }
  });
  return r;
};
module.exports.adf = adf;
