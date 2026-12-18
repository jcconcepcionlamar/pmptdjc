// Valores sugeridos para los tickets (sobre todo los viejos) que no traen «Clasificación de la solicitud» ni una prioridad real.
// Se guardan en columnas aparte (clasif_inferida, prioridad_inferida); NUNCA se escriben en Jira ni pisan lo que Jira ya trae.
//  - Clasificación: Bayes ingenuo entrenado con los tickets que sí la tienen (palabras del resumen + proyecto + tipo).
//    Solo se asigna con confianza >= UMBRAL: en pruebas con tickets ya clasificados acierta ~73 % en ese tramo y casi siempre en tareas de proyecto;
//    por debajo se deja «sin clasificar» (adivinar ensucia más que ayuda). La descripción mejora poco (+6 puntos) y no justifica descargarla.
//  - Prioridad: el 87 % de los tickets queda en «Normal» por defecto; se sugiere otra según la clasificación y palabras clave del resumen.
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const PARADA = new Set('para por con del las los una uno que sus esta este favor buenos dias tardes noches gracias hola sobre desde como mas muy ser son fue hay'.split(' '));
const tokens = t => [...new Set([...norm(t.resumen).split(/[^a-z0-9]+/).filter(w => w.length > 2 && !PARADA.has(w)), 'p_' + t.proyecto_clave, 't_' + norm(t.tipo).replace(/\s+/g, '_')])];

function entrenar(filas) {
  const clases = new Map(), vocab = new Set();
  for (const f of filas) {
    const c = clases.get(f.clasificacion) || clases.set(f.clasificacion, { n: 0, total: 0, w: new Map() }).get(f.clasificacion);
    c.n++;
    for (const w of tokens(f)) { c.w.set(w, (c.w.get(w) || 0) + 1); c.total++; vocab.add(w); }
  }
  return { clases, V: vocab.size, N: filas.length };
}
// → { clase, confianza (0-100) }
function predecir(m, t) {
  const ws = tokens(t).filter(w => [...m.clases.values()].some(c => c.w.has(w)));
  const pts = [...m.clases].map(([nombre, c]) => [nombre, Math.log(c.n / m.N) + ws.reduce((a, w) => a + Math.log(((c.w.get(w) || 0) + 1) / (c.total + m.V)), 0)]);
  const max = Math.max(...pts.map(p => p[1])), den = pts.reduce((a, p) => a + Math.exp(p[1] - max), 0), mejor = pts.find(p => p[1] === max);
  return { clase: mejor[0], confianza: Math.round(100 / den) };
}
// Exactitud real del modelo: entrena con 80 % y mide con el 20 % restante (para informar con honestidad)
function exactitud(filas) {
  const prueba = filas.filter((_, i) => i % 5 === 0), m = entrenar(filas.filter((_, i) => i % 5 !== 0));
  const ps = prueba.map(t => [predecir(m, t), t]), bien = ps.filter(([p, t]) => p.clase === t.clasificacion).length, fuertes = ps.filter(([p]) => p.confianza >= UMBRAL);
  const pct = (a, b) => (b ? Math.round(100 * a / b) : null);
  return { pruebas: prueba.length, aciertos_todos: pct(bien, prueba.length), cobertura_umbral: pct(fuertes.length, prueba.length), aciertos_umbral: pct(fuertes.filter(([p, t]) => p.clase === t.clasificacion).length, fuertes.length) };
}

const UMBRAL = 80;
const NIVELES = ['Muy baja', 'Baja', 'Normal', 'Alta', 'Muy Alta'];
const BASE = {
  'Caída de servicios': 4, 'Error de facturación electrónica': 3, 'Restauración de base de datos/sistema': 3, 'Suspender o eliminar accesos': 3,
  'Reunión de planificación': 1, 'Reunión de entrega de módulo': 1, 'Presentación de producto': 1, 'Seguimiento': 1, 'Entrega, entrenamiento y capacitación': 1,
};
const MUY_ALTA = /fuera de servicio|sin servicio|servidor ca[ií]do|sistema ca[ií]do|ca[ií]da (del|de) (sistema|servidor|servicio)|no (puede|podemos|pueden) facturar/;
const ALTA = /urgente|inmediat|cr[ií]tic|paraliz|detenid|bloquea|no (permite|abre|carga|funciona|guarda|deja|genera|env[ií]a)|error ?(en|al)? ?(factur|ncf|ecf|e-cf)/;
// Devuelve { prioridad, motivo } o null si no hay nada distinto de «Normal» que sugerir
function prioridadDe(t) {
  const c = t.clasificacion || t.clasif_inferida, txt = norm(t.resumen);
  let n = BASE[c] ?? 2, motivo = BASE[c] != null ? c : null;
  if (MUY_ALTA.test(txt)) { n = 4; motivo = 'Servicio detenido (palabras del resumen)'; }
  else if (ALTA.test(txt) && n < 3) { n = 3; motivo = 'Urgencia o bloqueo (palabras del resumen)'; }
  return n === 2 ? null : { prioridad: NIVELES[n], motivo };
}

// Recalcula y guarda. Solo toca tickets sin clasificación real; «prioridad_inferida» solo donde Jira dejó la prioridad en Normal o vacía.
async function inferir(db) {
  const todos = (await db.query('SELECT clave, resumen, tipo, proyecto_clave, clasificacion, prioridad FROM jira_issues')).rows;
  const con = todos.filter(t => t.clasificacion), sin = todos.filter(t => !t.clasificacion);
  const m = con.length >= 50 ? entrenar(con) : null;
  const cl = [], cf = [], cc = [];
  if (m) for (const t of sin) { const p = predecir(m, t), ok = p.confianza >= UMBRAL; t.clasif_inferida = ok ? p.clase : null; cl.push(t.clave); cf.push(ok ? p.clase : null); cc.push(ok ? p.confianza : null); }
  await db.query(`UPDATE jira_issues j SET clasif_inferida = v.c, clasif_confianza = v.p FROM unnest($1::text[], $2::text[], $3::int[]) v(k, c, p) WHERE j.clave = v.k AND (j.clasif_inferida IS DISTINCT FROM v.c OR j.clasif_confianza IS DISTINCT FROM v.p)`, [cl, cf, cc]);
  await db.query("UPDATE jira_issues SET clasif_inferida = NULL, clasif_confianza = NULL WHERE clasificacion IS NOT NULL AND clasificacion <> '' AND clasif_inferida IS NOT NULL");
  const pk = [], pp = [], pm = [];
  for (const t of todos) {
    if (t.prioridad && !/^(normal|medium)$/i.test(t.prioridad)) continue;
    const r = prioridadDe(t); if (r) { pk.push(t.clave); pp.push(r.prioridad); pm.push(r.motivo); }
  }
  await db.query("UPDATE jira_issues SET prioridad_inferida = NULL, prioridad_motivo = NULL WHERE prioridad_inferida IS NOT NULL AND NOT (clave = ANY($1))", [pk]);
  await db.query(`UPDATE jira_issues j SET prioridad_inferida = v.p, prioridad_motivo = v.m FROM unnest($1::text[], $2::text[], $3::text[]) v(k, p, m) WHERE j.clave = v.k AND (j.prioridad_inferida IS DISTINCT FROM v.p OR j.prioridad_motivo IS DISTINCT FROM v.m)`, [pk, pp, pm]);
  return { entrenados: con.length, clasificados: cf.filter(Boolean).length, sin_clasificar: cf.filter(x => !x).length, prioridades: pk.length, exactitud: m ? exactitud(con) : null };
}

module.exports = { UMBRAL, entrenar, predecir, exactitud, prioridadDe, inferir, tokens };
