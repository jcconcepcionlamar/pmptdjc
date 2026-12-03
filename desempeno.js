// BPSTEC · Evaluación de desempeño (especificación v1.0, 2 dic 2026)
// Jira es de solo lectura. Los resultados son provisionales y requieren revisión humana; nunca se publican rankings.
const express = require('express');

const TZ = 'America/Santo_Domingo';
const PESOS = { productividad: 20, valor: 20, registro: 15, documentacion: 15, plazos: 15, calidad: 10, comunicacion: 5 };
const METAS = { cobertura: 95, disciplina: 100, oportunidad: 95, documentacion: 95, plazos: 90, cumplimiento: 90 };
const pct = (n, d) => (d > 0 ? Math.round(1000 * n / d) / 10 : null);           // denominador 0 = no aplicable, nunca 0% ni 100%
const nota = (r, meta) => (r == null ? null : Math.min(100, Math.round(100 * r / meta)));
const media = a => { const v = a.filter(x => x != null); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null; };
const mediana = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const dia = d => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });   // AAAA-MM-DD en hora local RD
const isoDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s));
const rango = s => {                                                        // interpretación por rango (sección 6)
  if (s == null) return null;
  return s >= 95 ? 'Excepcional' : s >= 90 ? 'Sobresaliente' : s >= 80 ? 'Buen desempeño' : s >= 70 ? 'Aceptable con oportunidades' : s >= 60 ? 'Requiere mejora' : 'Requiere acompañamiento prioritario';
};

// Días laborables (lun–vie) del período sin feriados ni ausencias aprobadas del colaborador
function diasLaborables(desde, hasta, feriados, ausencias) {
  const out = [];
  for (let d = new Date(desde + 'T12:00:00Z'); d <= new Date(hasta + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
    const s = d.toISOString().slice(0, 10), w = d.getUTCDay();
    if (w === 0 || w === 6 || feriados.has(s) || ausencias.some(a => s >= a.desde && s <= a.hasta)) continue;
    out.push(s);
  }
  return out;
}

// Cálculo puro de KPIs de un colaborador (exportado para la autoprueba)
function evaluar({ emp, desde, hasta, tickets, worklogs, feriados, ausencias }) {
  const lab = diasLaborables(desde, hasta, feriados, ausencias), labSet = new Set(lab);
  const enVentana = t => t && dia(t) >= desde && dia(t) <= hasta;
  const mios = tickets.filter(t => t.asignado_id === emp.jira_id);
  const wl = worklogs.filter(w => w.autor_id === emp.jira_id && enVentana(w.inicio));
  const resueltos = mios.filter(t => enVentana(t.resuelta));
  const abiertosCorte = mios.filter(t => dia(t.creada) <= hasta && (!t.resuelta || dia(t.resuelta) > hasta));
  const vencidosAbiertos = abiertosCorte.filter(t => t.vence && t.vence < hasta);
  const conFecha = resueltos.filter(t => t.vence), aTiempo = conFecha.filter(t => dia(t.resuelta) <= t.vence);
  const segundos = wl.reduce((s, w) => s + Number(w.segundos), 0), horas = Math.round(segundos / 36) / 100;
  const esperadas = lab.length * Number(emp.jornada_h || 8);
  const diasConRegistro = new Set(wl.map(w => dia(w.inicio)).filter(d => labSet.has(d))).size;
  const oportunos = wl.filter(w => new Date(w.creado) - new Date(w.inicio) <= 864e5).length; // shortcut: plazo fijo de 24 h, cambiar cuando la gerencia apruebe el plazo
  const puntos = resueltos.reduce((s, t) => s + (Number(t.puntos) || 0), 0);
  const lead = resueltos.map(t => (new Date(t.resuelta) - new Date(t.creada)) / 864e5);
  const meses = {};
  for (const t of resueltos) { const m = dia(t.resuelta).slice(0, 7); (meses[m] ||= { resueltos: 0, horas: 0 }).resueltos++; }
  for (const w of wl) { const m = dia(w.inicio).slice(0, 7); (meses[m] ||= { resueltos: 0, horas: 0 }).horas += Number(w.segundos) / 3600; }
  Object.values(meses).forEach(m => { m.horas = Math.round(m.horas * 10) / 10; });

  const k = {
    dias_laborables: lab.length, asignados: abiertosCorte.length + resueltos.length, resueltos: resueltos.length,
    trabajados: new Set(wl.map(w => w.clave)).size, pendientes_corte: abiertosCorte.length, vencidos_abiertos: vencidosAbiertos.length,
    cierre_diario: lab.length ? Math.round(100 * resueltos.length / lab.length) / 100 : null,
    cierre_semanal: lab.length ? Math.round(500 * resueltos.length / lab.length) / 100 : null,
    horas, horas_esperadas: esperadas, cobertura: pct(horas, esperadas), dias_con_registro: diasConRegistro,
    disciplina: pct(diasConRegistro, lab.length), oportunidad: pct(oportunos, wl.length), worklogs: wl.length,
    con_fecha: conFecha.length, a_tiempo: aTiempo.length, plazos: pct(aTiempo.length, conFecha.length),
    cumplimiento: pct(resueltos.length, resueltos.length + vencidosAbiertos.length),
    puntos, cobertura_estimacion: pct(resueltos.filter(t => t.puntos != null).length, resueltos.length),
    documentacion: pct(resueltos.filter(t => t.con_descripcion).length, resueltos.length),
    lead_mediana: lead.length ? Math.round(mediana(lead) * 10) / 10 : null,
    lead_promedio: lead.length ? Math.round(10 * lead.reduce((a, b) => a + b, 0) / lead.length) / 10 : null,
    meses,
    vencidos: vencidosAbiertos.slice(0, 15).map(t => ({ clave: t.clave, vence: t.vence })),
  };
  const dim = {
    productividad: nota(k.cumplimiento, METAS.cumplimiento),
    valor: null,         // requiere valor empresarial validado por el líder (sección 5.2)
    registro: media([nota(k.cobertura, METAS.cobertura), nota(k.disciplina, METAS.disciplina), nota(k.oportunidad, METAS.oportunidad)]),
    documentacion: nota(k.documentacion, METAS.documentacion),
    plazos: nota(k.plazos, METAS.plazos),
    calidad: null,       // requiere historial de reaperturas y validación QA
    comunicacion: null,  // requiere rúbrica cualitativa con revisión humana
  };
  const ev = Object.keys(PESOS).filter(d => dim[d] != null), pesoEv = ev.reduce((s, d) => s + PESOS[d], 0);
  const puntuacion = pesoEv ? Math.round(ev.reduce((s, d) => s + PESOS[d] * dim[d], 0) / pesoEv) : null;
  const cobertura_pesos = pesoEv;                                             // % del modelo realmente evaluado
  const emite = cobertura_pesos >= 50;                                        // con menos de la mitad de evidencia no se emite puntuación global
  const fortalezas = [], alertas = [];
  const chk = (v, meta, okTxt, malTxt) => { if (v == null) return; (v >= meta ? fortalezas : alertas).push(v >= meta ? okTxt : malTxt); };
  chk(k.disciplina, 95, `Registra tiempo en ${k.disciplina}% de sus jornadas.`, `Registró tiempo solo en ${k.disciplina}% de las jornadas laborables (${k.dias_con_registro}/${k.dias_laborables}).`);
  chk(k.oportunidad, METAS.oportunidad, `Registro oportuno (${k.oportunidad}% en 24 h).`, `${k.oportunidad}% de los registros se hicieron dentro de 24 h; hay cargas tardías.`);
  chk(k.plazos, METAS.plazos, `Entrega a tiempo ${k.plazos}% de lo comprometido con fecha.`, `Cumplió la fecha en ${k.plazos}% de los tickets con fecha (${k.a_tiempo}/${k.con_fecha}).`);
  chk(k.documentacion, METAS.documentacion, `Tickets resueltos documentados (${k.documentacion}%).`, `${k.documentacion}% de los tickets resueltos tienen descripción.`);
  if (k.vencidos_abiertos) alertas.push(`${k.vencidos_abiertos} ticket(s) vencidos sin resolver al corte: validar si la demora es externa antes de concluir.`);
  if (k.resueltos && k.cobertura_estimacion === 0) alertas.push('Ningún ticket resuelto tenía Story Points: revisar la estimación con el equipo.');
  return { kpis: k, dimensiones: dim, puntuacion: emite ? puntuacion : null, interpretacion: emite ? rango(puntuacion) : null, cobertura_pesos, fortalezas, alertas };
}

module.exports = function desempeno({ db, requireRole, fetchJira }) {
  const r = express.Router();
  const gate = requireRole('gerencia', 'direccion');                         // información confidencial
  const q = (s, p) => db().query(s, p);
  const txt = (v, n) => (v == null || v === '' ? null : String(v).trim().slice(0, n));

  // ── Colaboradores (se crean al extraer; la elegibilidad la confirma la gerencia, no se deduce del usuario) ──
  r.get('/api/desempeno/empleados', gate, async (_q, res) => res.json((await q('SELECT * FROM des_empleados ORDER BY activo DESC, nombre')).rows));
  r.put('/api/desempeno/empleados/:id', gate, async (req, res) => {
    const b = req.body || {};
    const jor = Number(b.jornada_h ?? 8);
    if (!txt(b.nombre, 120) || !(jor > 0 && jor <= 12)) return res.status(400).json({ error: 'Nombre y jornada (1–12 h) son obligatorios.' });
    if (b.elegible && !txt(b.rol, 40)) return res.status(400).json({ error: 'Un colaborador elegible debe tener rol.' });
    const { rowCount } = await q(`UPDATE des_empleados SET nombre=$2, rol=$3, equipo=$4, lider=$5, jornada_h=$6, elegible=$7, motivo_exclusion=$8 WHERE id=$1`,
      [req.params.id, txt(b.nombre, 120), txt(b.rol, 40), txt(b.equipo, 80), txt(b.lider, 120), jor, !!b.elegible, b.elegible ? null : txt(b.motivo_exclusion, 200)]);
    rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'No existe.' });
  });
  r.post('/api/desempeno/empleados/:id/inactivar', gate, async (req, res) => {
    await q('UPDATE des_empleados SET activo = NOT activo WHERE id=$1', [req.params.id]); res.json({ ok: true });
  });

  // ── Calendario: feriados y ausencias aprobadas ──
  r.get('/api/desempeno/feriados', gate, async (_q, res) => res.json((await q('SELECT to_char(fecha,\'YYYY-MM-DD\') fecha, descripcion, activo FROM des_feriados ORDER BY fecha')).rows));
  r.post('/api/desempeno/feriados', gate, async (req, res) => {
    const { fecha, descripcion } = req.body || {};
    if (!isoDate(fecha) || !txt(descripcion, 120)) return res.status(400).json({ error: 'Fecha y descripción son obligatorias.' });
    await q('INSERT INTO des_feriados (fecha, descripcion) VALUES ($1,$2) ON CONFLICT (fecha) DO UPDATE SET descripcion=EXCLUDED.descripcion, activo=TRUE', [fecha, txt(descripcion, 120)]);
    res.json({ ok: true });
  });
  r.post('/api/desempeno/feriados/:fecha/inactivar', gate, async (req, res) => { await q('UPDATE des_feriados SET activo = NOT activo WHERE fecha=$1', [req.params.fecha]); res.json({ ok: true }); });
  r.get('/api/desempeno/ausencias', gate, async (_q, res) => res.json((await q(`SELECT a.id, a.empleado_id, e.nombre, to_char(a.desde,'YYYY-MM-DD') desde, to_char(a.hasta,'YYYY-MM-DD') hasta, a.motivo, a.activo
    FROM des_ausencias a JOIN des_empleados e ON e.id = a.empleado_id ORDER BY a.desde DESC`)).rows));
  r.post('/api/desempeno/ausencias', gate, async (req, res) => {
    const b = req.body || {};
    if (!isoDate(b.desde) || !isoDate(b.hasta) || b.hasta < b.desde || !txt(b.motivo, 120) || !Number(b.empleado_id)) return res.status(400).json({ error: 'Colaborador, rango válido y motivo son obligatorios.' });
    if (b.id) await q('UPDATE des_ausencias SET empleado_id=$2, desde=$3, hasta=$4, motivo=$5 WHERE id=$1', [b.id, b.empleado_id, b.desde, b.hasta, txt(b.motivo, 120)]);
    else await q('INSERT INTO des_ausencias (empleado_id, desde, hasta, motivo) VALUES ($1,$2,$3,$4)', [b.empleado_id, b.desde, b.hasta, txt(b.motivo, 120)]);
    res.json({ ok: true });
  });
  r.post('/api/desempeno/ausencias/:id/inactivar', gate, async (req, res) => { await q('UPDATE des_ausencias SET activo = NOT activo WHERE id=$1', [req.params.id]); res.json({ ok: true }); });

  // ── Extracción de solo lectura desde Jira ──
  r.get('/api/desempeno/extracciones', gate, async (_q, res) => res.json((await q(`SELECT id, to_char(desde,'YYYY-MM-DD') desde, to_char(hasta,'YYYY-MM-DD') hasta, inicio, fin, estado, tickets, worklogs, notas, por
    FROM des_extracciones ORDER BY id DESC LIMIT 30`)).rows));
  r.post('/api/desempeno/extraer', gate, async (req, res) => {
    const { desde, hasta } = req.body || {};
    if (!isoDate(desde) || !isoDate(hasta) || hasta < desde) return res.status(400).json({ error: 'Indique un período válido.' });
    if ((await q("SELECT 1 FROM des_extracciones WHERE estado='en_curso' AND inicio > now() - interval '1 hour'")).rowCount) return res.status(409).json({ error: 'Ya hay una extracción en curso.' });
    const { rows } = await q('INSERT INTO des_extracciones (desde, hasta, por) VALUES ($1,$2,$3) RETURNING id', [desde, hasta, req.user.email]);
    res.json({ id: rows[0].id });
    extraer(rows[0].id, desde, hasta).catch(async e => {
      console.error('[desempeno]', e.message);
      await q("UPDATE des_extracciones SET estado='error', fin=now(), notas=$2 WHERE id=$1", [rows[0].id, e.message.slice(0, 500)]).catch(() => {});
    });
  });

  async function worklogsCompletos(key, wl) {
    if (!wl || wl.total <= (wl.worklogs || []).length) return wl?.worklogs || [];
    const { JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN } = process.env, out = [];
    const auth = 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
    for (let at = 0; ; at += 100) {
      const x = await fetch(`https://${JIRA_SITE}/rest/api/3/issue/${key}/worklog?startAt=${at}&maxResults=100`, { headers: { Authorization: auth, Accept: 'application/json' } });
      if (!x.ok) throw new Error(`Jira respondió ${x.status} al leer los registros de tiempo de ${key}`);
      const j = await x.json(); out.push(...j.worklogs);
      if (at + 100 >= j.total) return out;
    }
  }

  async function extraer(id, desde, hasta) {
    const sp = process.env.JIRA_SP_FIELD;                                      // p. ej. customfield_10016; sin él, los puntos quedan "no estimado"
    const fin = new Date(new Date(hasta + 'T12:00:00Z').getTime() + 864e5).toISOString().slice(0, 10);
    const jql = `created < "${fin}" AND (updated >= "${desde}" OR resolutiondate >= "${desde}" OR resolutiondate IS EMPTY OR worklogDate >= "${desde}")`;
    const fields = ['summary', 'status', 'priority', 'assignee', 'project', 'issuetype', 'created', 'resolutiondate', 'duedate', 'description', 'worklog', ...(sp ? [sp] : [])];
    const issues = await fetchJira(jql, fields);
    const personas = new Map(); let nwl = 0;
    const c = await db().connect();
    try {
      await c.query('BEGIN');
      for (const i of issues) {
        const f = i.fields, a = f.assignee;
        if (a?.accountId && a.accountType !== 'app') personas.set(a.accountId, a.displayName);
        await c.query(`INSERT INTO des_tickets (extraccion,clave,proyecto,tipo,prioridad,estado,asignado_id,creada,resuelta,vence,puntos,con_descripcion)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
          [id, i.key, f.project?.name || '', f.issuetype?.name || '', f.priority?.name || '', f.status?.name || '', a?.accountId || null,
           f.created, f.resolutiondate || null, f.duedate || null, sp && f[sp] != null ? Number(f[sp]) : null, !!(f.description && JSON.stringify(f.description).length > 60)]);
        for (const w of await worklogsCompletos(i.key, f.worklog)) {
          const d = dia(w.started); if (d < desde || d > hasta) continue;
          if (w.author?.accountId && w.author.accountType !== 'app') personas.set(w.author.accountId, w.author.displayName);
          await c.query('INSERT INTO des_worklogs (extraccion,id,clave,autor_id,inicio,creado,segundos) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
            [id, w.id, i.key, w.author?.accountId || null, w.started, w.created, w.timeSpentSeconds || 0]);
          nwl++;
        }
      }
      for (const [jid, nombre] of personas) await c.query('INSERT INTO des_empleados (jira_id, nombre) VALUES ($1,$2) ON CONFLICT (jira_id) DO NOTHING', [jid, nombre || jid]);
      const notas = [sp ? null : 'Sin JIRA_SP_FIELD: los Story Points figuran como no estimados.',
        'Atribución por asignado actual (sin historial de reasignaciones); valor empresarial, reaperturas y comunicación requieren revisión humana.'].filter(Boolean).join(' ');
      await c.query("UPDATE des_extracciones SET estado='completa', fin=now(), tickets=$2, worklogs=$3, notas=$4 WHERE id=$1", [id, issues.length, nwl, notas]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }

  // ── Resultados ──
  r.get('/api/desempeno/resultados/:ext', gate, async (req, res) => {
    const ex = (await q("SELECT id, to_char(desde,'YYYY-MM-DD') desde, to_char(hasta,'YYYY-MM-DD') hasta, fin, tickets, worklogs, notas FROM des_extracciones WHERE id=$1 AND estado='completa'", [req.params.ext])).rows[0];
    if (!ex) return res.status(404).json({ error: 'Extracción no encontrada o incompleta.' });
    const [emps, tks, wls, fer, aus] = await Promise.all([
      q('SELECT * FROM des_empleados WHERE activo ORDER BY nombre'),
      q("SELECT clave, asignado_id, creada, resuelta, to_char(vence,'YYYY-MM-DD') vence, puntos, con_descripcion, proyecto FROM des_tickets WHERE extraccion=$1", [ex.id]),
      q('SELECT clave, autor_id, inicio, creado, segundos FROM des_worklogs WHERE extraccion=$1', [ex.id]),
      q("SELECT to_char(fecha,'YYYY-MM-DD') f FROM des_feriados WHERE activo"),
      q("SELECT empleado_id, to_char(desde,'YYYY-MM-DD') desde, to_char(hasta,'YYYY-MM-DD') hasta FROM des_ausencias WHERE activo")]);
    const feriados = new Set(fer.rows.map(x => x.f));
    const elegibles = emps.rows.filter(e => e.elegible);
    const evals = elegibles.map(emp => ({ empleado: { id: emp.id, nombre: emp.nombre, rol: emp.rol, equipo: emp.equipo, lider: emp.lider },
      ...evaluar({ emp, desde: ex.desde, hasta: ex.hasta, tickets: tks.rows, worklogs: wls.rows, feriados, ausencias: aus.rows.filter(a => a.empleado_id === emp.id) }) }));
    const equipos = {};
    for (const e of evals) {
      const g = equipos[e.empleado.equipo || 'Sin equipo'] ||= { personas: 0, resueltos: 0, horas: 0, horas_esperadas: 0, vencidos: 0, con_fecha: 0, a_tiempo: 0 };
      const k = e.kpis; g.personas++; g.resueltos += k.resueltos; g.horas += k.horas; g.horas_esperadas += k.horas_esperadas; g.vencidos += k.vencidos_abiertos; g.con_fecha += k.con_fecha; g.a_tiempo += k.a_tiempo;
    }
    Object.values(equipos).forEach(g => { g.horas = Math.round(g.horas * 10) / 10; g.cobertura = pct(g.horas, g.horas_esperadas); g.plazos = pct(g.a_tiempo, g.con_fecha); });
    res.json({ extraccion: ex, pesos: PESOS, metas: METAS,
      manifiesto: { colaboradores: emps.rows.length, elegibles: elegibles.length, excluidos: emps.rows.filter(e => !e.elegible && e.motivo_exclusion).length,
        pendientes_validacion: emps.rows.filter(e => !e.elegible && !e.motivo_exclusion).length },
      evaluaciones: evals, equipos });
  });

  return r;
};
module.exports.evaluar = evaluar;
