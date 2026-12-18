// «Agenda de Reunión Diaria - Seguimiento y Control»: guía del líder, hoja de cada persona, seguimiento semanal y plan por épica.
// Los tickets salen de la base sincronizada; «cerradas ayer» y el plan se leen de Jira en el momento (solo lectura).
// Regla de honestidad: nunca se inventa; lo que no se puede medir dice N/D.
//   GET/PUT /api/reunion/config     equipos, personas (con sus nombres en Jira), reglas y planes
//   GET     /api/reunion/vista?fecha=AAAA-MM-DD&equipo=&persona=&doc=paquete|guia|persona|semanal|plan
//   PUT     /api/reunion/envio      programación y correos de los líderes (gerencia)
//   POST    /api/reunion/enviar     { fecha, equipo } envía los PDF a los líderes ahora (gerencia)
const express = require('express');
const fs = require('fs');
const path = require('path');
const { puede, exigir } = require('./permisos');
const informe = require('./informe');

const P = (nombre, rol, ...alias) => ({ nombre, rol, alias });
const POR_DEFECTO = {
  frase: 'Productividad no es hacer más: es lograr que lo que hacemos se convierta en resultados.',
  cita: 'Por medio de cosas pequeñas y sencillas se realizan grandes cosas.', cita_ref: 'Alma 37:6, Libro de Mormón',
  equipos: [
    { nombre: 'Soporte y Servicios', lider: 'Yudermi Hernández', claves: ['PSA'], personas: [
      P('Yudermi Hernández', 'Líder funcional', 'Yudermi'), P('Brenda Robles', 'Analista funcional', 'Brenda', 'Brenda Robles'),
      P('Lisbeth De La Cruz', 'Analista funcional', 'Lisbeth', 'Lisbeth De La Cruz'), P('Andreina Ramírez', 'Analista funcional', 'Andreina', 'Andreina Ramirez'),
      P('Kelvin Morel', 'Analista funcional', 'KelvinMorel')],
      reglas: ['Todo bloqueo se dice con nombre y fecha; todo «avanzar» sale con fecha.', 'Máximo 3 en el Top 3 y 2 en curso a la vez.', 'Al cerrar: evidencia, solución escrita en 3 líneas y horas desde la cuenta propia.', 'Documentar y registrar horas a las 4:15 p. m.'] },
    { nombre: 'Implementación y Proyectos', lider: 'Juan C. Concepción', personas: [
      P('Pamela Abreu', 'Analista de implementación', 'Pamela'), P('Laura', 'Analista de implementación', 'Laura', 'Laura Santos')],
      reglas: ['La limpieza del backlog va aparte.', 'Padre con todas sus subtareas en Listo y sin bloqueo pasa a Release Ready.', 'Todo bloqueo se dice con nombre y fecha.', 'Documentar y registrar horas a las 4:15 p. m.'] },
    { nombre: 'Desarrollo', lider: 'Kelvin Adames', personas: [
      P('Kelvin Adames', 'Tecnical Leader', 'Kelvin', 'KelvinAdames', 'kadames'), P('Juan Ramón Fiallo', 'Developer', 'Juan Ramon', 'Juan Ramón Fiallo'),
      P('Miguel Ángel Marte', 'Developer', 'Miguelangel')],
      reglas: ['Máximo 2 tickets en curso por developer.', 'Lo que QA devolvió se corrige antes de empezar algo nuevo.', 'Un ticket entra a desarrollo con empresa, módulo y criterio de aceptación completos.', 'Documentar y registrar horas a las 4:15 p. m.'] },
  ],
  envio: { activo: false, hora: '07:00', dias: [1, 2, 3, 4, 5], cc: 'proyectos@bpstec.do', correos: {} },
  planes: [{ equipo: 'Desarrollo', persona: 'Juan Ramón Fiallo', titulo: 'Plan portal eNCF', epica: 'PIBPSTEC-3659', con: 'Benjamín Rosario De Los Santos' }],
};

const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const DIA = 864e5;
const utc = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const habil = (ms, paso) => { let t = ms; do t += paso * DIA; while ([0, 6].includes(new Date(t).getUTCDay())); return t; };
const corta = s => { const d = new Date(utc(s)); return `${d.getUTCDate()}/${d.getUTCMonth() + 1}`; };
const larga = s => { const d = new Date(utc(s)); return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]} de ${d.getUTCFullYear()}`; };

// ¿El ticket es de esta persona? Por Developer_técnico o Analista_funcional (no por assignee)
const nombres = p => new Set([p.nombre, ...(p.alias || [])].map(norm));
const esDe = (t, set) => [t.developer, t.analista].some(v => String(v || '').split(',').some(x => set.has(norm(x))));

// Orden del Top 3: 1) cerrar (QA / instalación) 2) destrabar 3) avanzar lo comprometido 4) asignar
const GRUPOS = [
  { et: 'Para cerrar', color: '#4f8a2b', re: /qa|instalaci|prueba|test/i, decido: t => (/instalaci/i.test(t.estado) ? 'Agendar la instalación con fecha y responsable.' : /finish|testing/i.test(t.estado) ? 'Corregir lo devuelto y cerrar.' : 'Aprobar o devolver con motivo; hoy se decide.') },
  { et: 'Para destrabar', color: '#c0392b', re: /block|bloque|escalad|esperando|reabierto/i, decido: () => 'Decir quién lo destraba y para qué fecha.' },
  { et: 'Para avanzar', color: '#00838a', re: /curso|sprint|progress/i, decido: () => 'Fecha de entrega y qué falta.' },
  { et: 'Por asignar o fechar', color: '#f07f22', re: /./, decido: () => 'Asignar responsable y fecha, o cerrar.' },
];
const PESO = { 'Muy Alta': 0, Highest: 0, Alta: 1, High: 1 };
const grupoDe = t => { const i = GRUPOS.findIndex(g => g.re.test(t.estado || '')); return i < 0 ? GRUPOS.length - 1 : i; };
const ordenados = ts => [...ts].sort((a, b) => grupoDe(a) - grupoDe(b) || (PESO[a.prioridad] ?? 2) - (PESO[b.prioridad] ?? 2) || String(b.actualizada).localeCompare(String(a.actualizada)));
const top3 = ts => ordenados(ts).slice(0, 3);

// Datos de una persona para su hoja
// En la agenda cuentan los tickets ya comprometidos: el Backlog no; «claves» limita un equipo a sus tableros (p. ej. PSA)
const enAgenda = (t, eq) => !/^backlog/i.test(t.estado) && (!eq?.claves?.length || eq.claves.some(k => t.clave.startsWith(k + '-')));
// ov = lo que el líder editó para esta persona ({ top: [{clave, decido}], cerradas, nota }); porClave resuelve cualquier ticket de la base
function resumen(p, abiertos, cerradas, semana, eq, ov, porClave) {
  const set = nombres(p), mios = abiertos.filter(t => esDe(t, set) && enAgenda(t, eq));
  const top = Array.isArray(ov?.top) ? ov.top.map(x => ({ ...(porClave?.get(x.clave) || { clave: x.clave, resumen: 'Ticket no encontrado en la base', estado: '', prioridad: '', actualizada: new Date() }), decido: x.decido || '' })) : top3(mios);
  const nombreSemana = semana && Object.keys(semana.P).find(n => set.has(norm(n)));
  return { mios, top, cierran: top.filter(t => grupoDe(t) === 0).length, trabados: top.filter(t => [1, 3].includes(grupoDe(t))).length, bloqueados: mios.filter(t => grupoDe(t) === 1).length,
    cerradas: cerradas && cerradas.filter(t => esDe(t, set)), semana: nombreSemana ? semana.P[nombreSemana] : null, ov: ov || {} };
}

const consejos = (p, r) => {
  const c = [];
  if (r.mios.length >= 60) c.push(['Cola concentrada', `Tienes ${r.mios.length} tickets: pide ayuda a tu líder para repartir o cerrar los que ya no aplican.`]);
  if (!r.mios.length) c.push(['Confirma tu carga real', 'Jira no muestra tickets a tu nombre: que el campo developer o analista lo refleje.']);
  if (r.cierran) c.push(['Cerrar antes de empezar', 'Un ticket en QA o pendiente de instalación se termina con un mensaje; empieza por ahí.']);
  if (r.bloqueados) c.push(['Pregunta quién te debe qué', 'Un bloqueo se escribe con nombre y fecha: «Espero X de Y para el día Z».']);
  c.push(['Cierra con 3 líneas', 'Qué pasaba, qué hiciste y cómo se probó. La IA puede redactar el borrador; tú lo revisas.'],
    ['Registra al terminar', 'Carga el tiempo al cerrar cada actividad, desde tu cuenta, y revisa el día antes de salir.'],
    ['Limpia 5 cada lunes', 'Cada semana: cierra, pon fecha o escala cinco tickets sin movimiento.'],
    ['Avisa el bloqueo temprano', 'Un bloqueo de 1 día se dice en la reunión, no el viernes.']);
  return c.slice(0, 4);
};

const CSS = `*{box-sizing:border-box}body{margin:0;font:8.6pt/1.4 Poppins,Arial,sans-serif;color:#1c2b2a;-webkit-print-color-adjust:exact;print-color-adjust:exact}
@page{size:A4;margin:0}@media screen{body{background:#8a9693}.pg{margin:12px auto;box-shadow:0 2px 14px #0005}}
.pg{width:210mm;height:297mm;position:relative;overflow:hidden;background:#fff;break-after:page}.pg:last-child{break-after:auto}
.cab{background:#0e6b4a;color:#fff;height:31mm;display:flex;align-items:center;padding:0 11mm}.lg{background:#fff;border-radius:3mm;width:25mm;height:22mm;display:flex;align-items:center;justify-content:center;margin-right:5mm}.lg img{max-width:19mm;max-height:15mm}
.cab .t{font-size:12pt;font-weight:700}.cab .s{font-size:7pt;opacity:.85}.cab .r{margin-left:auto;text-align:right;font-weight:700}.chip{display:inline-block;background:#c93a3a;border-radius:4mm;padding:.8mm 4mm;font-size:6.8pt;margin-top:2mm}
.cu{position:absolute;top:34mm;left:11mm;right:11mm;bottom:27mm;overflow:hidden}
h1{font-size:19pt;color:#0e6b4a;margin:0;line-height:1.2}.sub{color:#f07f22;font-weight:600;font-size:9.6pt;margin-bottom:2.5mm}h3{font-size:9.8pt;margin:3mm 0 1.6mm;border-left:1.5mm solid #f07f22;padding-left:2.8mm}
.k{display:grid;grid-template-columns:repeat(5,1fr);gap:2.4mm}.k div{background:#e9f3f2;border-radius:2.5mm;text-align:center;padding:2mm 1mm;font-size:6.6pt;color:#4c5d5b}.k b{display:block;font-size:14pt;color:#00838a;line-height:1.25}
.top{border:1px solid #d9e2e1;border-left:1.6mm solid;border-radius:2.5mm;padding:1.4mm 3mm;margin-bottom:1.5mm;display:flex;gap:4mm}.top>b{font-size:14pt;color:#0e6b4a}.top .m{font-size:7pt;color:#5b6b69}.top em{font-style:normal;color:#fff;border-radius:3mm;padding:.2mm 2.6mm;font-size:6.4pt;font-weight:700;margin-left:2mm}.top i{font-style:normal;margin-left:auto;width:4.5mm;height:4.5mm;border:.5mm solid #0e6b4a;border-radius:1mm;flex:none}.top .d b{color:#0e6b4a}
.tr{display:grid;grid-template-columns:1fr 1fr 1fr;gap:2.6mm}.tr div,.caja{border:1px solid #d9e2e1;border-radius:2.5mm;padding:2mm 3mm;font-size:7.6pt}.tr b{display:block;margin-bottom:1mm}
.ln{border-bottom:.3mm solid #9bb0b0;height:6mm;font-size:7pt;color:#5b6b69;display:flex;align-items:flex-end}
.metas{display:grid;grid-template-columns:1fr 1fr;gap:1mm 6mm}.vm{font-size:7pt}.vm span{display:flex;justify-content:space-between}.vm i{display:block;background:#e6eceb;height:2.4mm;border-radius:2mm}.vm u{display:block;height:100%;border-radius:2mm}
.tips{display:grid;grid-template-columns:1fr 1fr;gap:2mm}.tip{background:#fdeee2;border-radius:2.5mm;padding:1.6mm 3mm;font-size:7.1pt}.tip b{display:block;color:#c65d0c;font-size:7.8pt}
.firmas{display:flex;gap:12mm;margin-top:7mm}.firmas div{flex:1;border-top:.4mm solid #1c2b2a;text-align:center;font-size:7.2pt;padding-top:.8mm}
.min{display:flex;height:11mm;border-radius:2.5mm;overflow:hidden;color:#fff;font-weight:700;font-size:7pt;text-align:center}.min span{display:flex;align-items:center;justify-content:center}
table{width:100%;border-collapse:collapse;font-size:7.4pt}th{background:#0e6b4a;color:#fff;text-align:left;padding:1.6mm 2mm;font-size:7pt}td{padding:1.3mm 2mm;border-bottom:1px solid #d9e2e1;vertical-align:top}th.n,td.n{text-align:right}
.nota{font-size:6.6pt;color:#6b7b78;margin-top:1mm}
.ci{position:absolute;bottom:11mm;left:11mm;right:11mm;display:flex;justify-content:space-between;align-items:flex-end;gap:6mm}.ci p{margin:0;font-weight:700;font-size:10.5pt;color:#0e6b4a;max-width:115mm}.ci small{font-style:italic;color:#8a9896;text-align:right;max-width:66mm;font-size:6.4pt}
.pp{position:absolute;bottom:3mm;left:11mm;right:11mm;border-top:1px solid #d9e2e1;padding-top:1mm;font-size:5.6pt;color:#6b7b78}`;

function documento({ C, fecha, ayer, datosAl, equipos, doc, persona, abiertos, cerradas, semana, planes, logo, autor, marca, borradores = {}, porClave }) {
  const hojas = [];
  let borr = {};   // ediciones del líder para el equipo que se está armando
  const pagina = (tipo, chip, cuerpo) => hojas.push({ tipo, chip, cuerpo, fr: { frase: borr.frase || C.frase, cita: borr.cita || C.cita, ref: borr.cita_ref || C.cita_ref } });
  const de = new Map(), res = p => { if (!de.has(p)) { const eq = equipos.find(x => x.personas.includes(p)); de.set(p, resumen(p, abiertos, cerradas, semana, eq, borradores[eq?.nombre]?.personas?.[p.nombre], porClave)); } return de.get(p); };

  const guia = eq => pagina('Agenda de Reunión Diaria - Seguimiento y Control · Guía del líder', 'CONFIDENCIAL · EQUIPO',
    `<h1>Reunión diaria · ${e(eq.nombre)}</h1><div class="sub">Líder: ${e(eq.lider)}</div><h3>Los 15 minutos, de pie</h3>` +
    `<div class="min">${[[2, '0–2<br>Ritmo', '#00838a'], [9, '2–11 · 2 minutos por persona: ayer, Top 3 de hoy, bloqueo', '#0e6b4a'], [3, '11–14<br>Decisiones', '#f07f22'], [1.4, '14–15', '#6b7785']].map(([w, t, c]) => `<span style="flex:${w};background:${c}">${t}</span>`).join('')}</div>` +
    `<div class="nota">0–2 el líder dice qué está en riesgo hoy · 11–14 reasignar, escalar o cerrar · 14–15 «estacionamiento»: lo largo se agenda aparte.</div>` +
    `<h3>Mi equipo hoy</h3><table><tr><th>Persona</th><th class="n">Abiertos</th><th>Top 3 propuesto</th><th>Antes de la reunión</th></tr>` +
    eq.personas.map(p => { const r = res(p); return `<tr><td><b>${e(p.nombre)}</b></td><td class="n">${r.mios.length}</td><td>${r.top.map(t => e(t.clave)).join(' · ') || 'N/D'}</td><td>☐ Top 3 listo ☐ Horas de ayer</td></tr>`; }).join('') + `</table>` +
    `<h3>Reglas del equipo</h3><div class="caja">${(borr.reglas?.length ? borr.reglas : eq.reglas || []).map(x => `• ${e(x)}`).join('<br>')}</div>${borr.nota ? `<h3>Nota del día</h3><div class="caja">${e(borr.nota)}</div>` : ''}<h3>Decisiones de hoy</h3>${['1.', '2.', '3.', 'Estacionamiento:'].map((x, i) => `<div class="ln">${x}${borr.decisiones?.[i] ? '&nbsp;<span style="color:#1c2b2a">' + e(borr.decisiones[i]) + '</span>' : ''}</div>`).join('')}` +
    `<h3>Consejos para el líder</h3><div class="tips">${[['Reparte la carga', (() => { const o = eq.personas.map(p => [p.nombre, res(p).mios.length]).sort((a, b) => b[1] - a[1]); return o.length > 1 ? `${o[0][0]} tiene ${o[0][1]} tickets y ${o.at(-1)[0]} ${o.at(-1)[1]}: confirma si es la realidad.` : 'Confirma que la carga refleje la realidad.'; })()],
      ['Que QA no se acumule', 'Los tickets en prueba se deciden a diario: programa una ventana de QA.'], ['Escribe la causa', 'Cada cierre dice qué se cambió y cómo se probó.'], ['Pide ayuda temprano', 'Un bloqueo de 1 día se dice en la reunión, no el viernes.']].map(([a, b]) => `<div class="tip"><b>${a}</b>${e(b)}</div>`).join('')}</div>`);

  const barra = (t, v, meta, menor) => { const c = v == null ? '#9aa8a6' : (menor ? v <= meta : v >= meta) ? '#5fa236' : v >= meta * .6 && !menor ? '#f07f22' : '#c93a3a';
    return `<div class="vm"><span>${t}<span><b style="color:${c}">${v == null ? 'N/D' : v + '%'}</b>&nbsp;· meta ${menor ? '≤' : '≥'} ${meta}%</span></span><i><u style="width:${Math.min(100, v || 0)}%;background:${c}"></u></i></div>`; };

  const hoja = (p, eq) => {
    const r = res(p), s = r.semana, i = s?.ind, hp = s?.lab ? Math.round(100 * s.ht / s.lab) : null;
    pagina('Agenda diaria y Seguimiento · 15 minutos de pie', 'CONFIDENCIAL · PERSONAL',
      `<h1>${e(p.nombre)}</h1><div class="sub">${e(p.rol)} · ${e(eq.nombre)}</div>` +
      `<div class="k">${[[r.mios.length, 'tickets abiertos (sin Backlog)'], [r.top.length, r.top.length === 3 ? 'Top 3 de hoy' : 'prioridades de hoy'], [r.cierran, 'para cerrar hoy'], [r.trabados, 'por destrabar o asignar'], ['2 min', 'mi turno en la reunión']].map(([a, b]) => `<div><b>${a}</b>${b}</div>`).join('')}</div>` +
      `<h3>${r.top.length === 3 ? 'Mi Top 3 de hoy' : 'Mi lista de hoy'}</h3>${r.top.map((t, n) => { const g = GRUPOS[grupoDe(t)], f = new Date(t.actualizada);
        return `<div class="top" style="border-left-color:${g.color}"><b>${n + 1}</b><div class="d"><strong>${e(t.clave)}</strong><em style="background:${g.color}">${g.et}</em><div class="m">${e(String(t.resumen).slice(0, 95))} · ${e(t.estado)} · movido en ${MESES[f.getUTCMonth()]} ${f.getUTCFullYear()}</div><b>Hoy decido:</b> ${t.decido ? e(t.decido) : g.decido(t)}</div><i></i></div>`; }).join('') || '<div class="caja">No hay tickets abiertos a tu nombre en Developer_técnico ni Analista_funcional.</div>'}${r.ov.nota ? `<div class="caja" style="margin-top:1.5mm"><b>Nota del líder:</b> ${e(r.ov.nota)}</div>` : ''}` +
      `<h3>Seguimiento de ayer (${corta(ayer)})</h3><div class="tr"><div><b>Tareas cerradas ayer</b>${r.ov.cerradas ? e(r.ov.cerradas) : r.cerradas == null ? 'N/D · Jira no respondió' : r.cerradas.length ? r.cerradas.slice(0, 5).map(t => e(t.clave)).join(', ') + (r.cerradas.length > 5 ? ` y ${r.cerradas.length - 5} más` : '') : `Ninguna en Jira el ${corta(ayer)}`}</div>` +
      `<div><b>Calidad de la documentación</b>${i?.doc == null ? 'N/D · se mide leyendo la solución escrita al cerrar' : `${i.doc}% · ${i.doc >= 80 ? 'Buena' : i.doc >= 50 ? 'Aceptable' : 'Por mejorar'} (semana ${corta(semana.ini)})`}</div>` +
      `<div><b>Horas registradas</b>${!s || !s.ht ? 'N/D · usa tu propia cuenta para que tus horas se vean' : `${String(Math.round(s.ht * 10) / 10).replace('.', ',')} de ${s.lab} h (${hp}%) (semana ${corta(semana.ini)})`}</div></div>` +
      `<h3>Mis 3 respuestas para la reunión</h3>${['Lo que cerré o avancé ayer:', 'Hoy me comprometo a:', 'Me bloquea (con nombre y fecha):'].map(x => `<div class="ln">${x}</div>`).join('')}` +
      `<h3>Mis metas ${semana ? `(semana del ${corta(semana.ini)})` : 'de la semana'}</h3>` +
      (i ? `<div class="metas">${barra('Cierres con evidencia', i.evid, 100)}${barra('Solución escrita', i.sol, 100)}${barra('Tickets con horas', i.pwl, 100)}${barra('Reaperturas', i.reab, 5, true)}${barra('Respuesta visible al cliente*', i.fb, 90)}${barra('Cierre en 7 días*', i.cierre, 70)}</div>`
        : '<div class="nota">N/D: las seis metas se llenan al descargar los datos de la semana anterior en «Productividad» (versión semanal).</div>') +
      `${(n => (n ? `<h3>Consejos para el día</h3><div class="tips">${consejos(p, r).slice(0, n).map(([a, b]) => `<div class="tip"><b>${a}</b>${e(b)}</div>`).join('')}</div>` : ''))(r.top.length <= 3 ? 4 : r.top.length <= 5 ? 2 : 0)}<div class="firmas"><div>Colaborador</div><div>Líder</div></div>`);
  };

  const plan = pl => pagina(`Agenda diaria y Seguimiento · ${pl.titulo}`, 'CONFIDENCIAL · PERSONAL',
    `<h1>${e(pl.persona)} · ${e(pl.titulo)}</h1><div class="sub">Épica ${e(pl.epica)}${pl.con ? ' · con ' + e(pl.con) : ''}</div>` +
    (pl.tareas ? `<h3>${pl.tareas.filter(t => !t.lista).length} tareas pendientes de ${pl.tareas.length}</h3><table><tr><th class="n">#</th><th>Ticket</th><th>Prueba o tarea</th><th>Estado</th><th>Inicio</th><th></th></tr>` +
      pl.tareas.slice(0, 26).map((t, n) => `<tr><td class="n">${n + 1}</td><td><b>${e(t.clave)}</b></td><td>${e(t.resumen.slice(0, 100))}</td><td>${e(t.estado)}</td><td>${t.inicio ? corta(t.inicio) : 'por confirmar'}</td><td>${t.lista ? '☑' : '☐'}</td></tr>`).join('') + '</table>' +
      (pl.tareas.length > 26 ? `<div class="nota">Se muestran 26 de ${pl.tareas.length}.</div>` : '') : '<div class="caja">N/D: no se pudo leer la épica en Jira.</div>') +
    `<div class="nota">Al cerrar cada una: evidencia, solución escrita y horas con su propia cuenta.</div><div class="firmas"><div>${e(pl.persona)}</div><div>${e(pl.con || 'Líder')}</div></div>`);

  const semanal = () => pagina('Seguimiento semanal · viernes, 30 minutos', 'CONFIDENCIAL · GERENCIA',
    `<h1>Seguimiento semanal</h1><div class="sub">${semana ? `Semana del ${corta(semana.ini)}` : 'Sin datos semanales descargados'}</div>` +
    `<h3>Agenda</h3><div class="caja">5 min cierres y aprendizajes · 10 min bloqueados · 10 min limpieza (5 tickets por persona) · 5 min compromisos y reconocimiento.</div>` +
    `<h3>Metas por persona (%)</h3><table><tr><th>Persona</th><th class="n">Abiertos</th><th class="n">Bloqueados</th><th class="n">Evidencia ≥100</th><th class="n">Solución ≥100</th><th class="n">Con horas ≥100</th><th class="n">Reaperturas ≤5</th><th class="n">Respuesta ≥90*</th><th class="n">En 7 días ≥70*</th></tr>` +
    equipos.flatMap(eq => eq.personas).map(p => { const r = res(p), i = r.semana?.ind, v = x => (x == null ? 'N/D' : x); return `<tr><td><b>${e(p.nombre)}</b></td><td class="n">${r.mios.length}</td><td class="n">${r.bloqueados}</td>${['evid', 'sol', 'pwl', 'reab', 'fb', 'cierre'].map(k => `<td class="n">${v(i?.[k])}</td>`).join('')}</tr>`; }).join('') +
    `</table><div class="nota">* Meta propuesta, por ratificar.</div><h3>Bloqueados y compromisos</h3>${['1.', '2.', '3.', '4.', '5.'].map(x => `<div class="ln">${x}</div>`).join('')}<h3>Reconocimiento de la semana</h3><div class="ln"></div>`);

  if (doc === 'semanal') semanal();
  else for (const eq of equipos) {
    const gente = persona ? eq.personas.filter(p => p.nombre === persona) : eq.personas;
    if (!gente.length) continue;
    borr = borradores[eq.nombre] || {};
    if (doc === 'guia' || doc === 'paquete') guia(eq);
    if (doc === 'persona' || doc === 'paquete') for (const p of gente) hoja(p, eq);
    if (doc === 'plan' || doc === 'paquete' || doc === 'persona') for (const pl of planes.filter(x => x.equipo === eq.nombre && gente.some(p => p.nombre === x.persona))) plan(pl);
  }

  const cuerpo = hojas.map((h, n) => `<section class="pg"><div class="cab"><div class="lg">${logo ? `<img src="${e(logo)}" alt="">` : ''}</div><div><div class="t">${informeTitulo}</div><div class="s">Gerencia de Proyectos y Transformación Digital</div><div class="s">${e(h.tipo)}</div></div>` +
    `<div class="r"><div>${larga(fecha)}</div><span class="chip">${h.chip}</span></div></div><div class="cu">${h.cuerpo}</div><div class="ci"><p>${e(h.fr.frase)}</p><small>«${e(h.fr.cita)}»<br>${e(h.fr.ref)}</small></div>` +
    `<div class="pp">${e(marca)} · ${e(autor)} · Datos de Jira al ${datosAl} · Hoja ${n + 1}/${hojas.length}<br>CONFIDENCIAL: uso exclusivo de ${e(marca)}. Contiene datos personales (Ley 172-13). Prohibido copiar o difundir sin autorización.</div></section>`).join('');
  const titulo = `${doc === 'persona' ? 'Agenda diaria y Seguimiento' : 'Agenda de Reunión Diaria - Seguimiento y Control'}${doc === 'guia' ? ' - Guía del líder' : ''}${persona ? ' - ' + persona : equipos.length === 1 ? ' - ' + equipos[0].nombre : ''} - ${fecha}`;
  return `<!doctype html><html lang="es"><meta charset="utf-8"><title>${e(titulo)}</title><link href="https://fonts.googleapis.com/css2?family=Poppins:ital,wght@0,400;0,600;0,700;1,400&display=swap" rel="stylesheet"><style>${CSS}</style><body>${cuerpo}</body></html>`;
}
const informeTitulo = 'Desempeño, productividad = resultado';

const CORREO = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const lista = v => String(v || '').split(/[,;\s]+/).filter(Boolean);
// Hora de República Dominicana: { fecha: 'AAAA-MM-DD', min: minutos del día, dia: 1=lunes }
const ahoraRD = (d = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  const fecha = `${p.year}-${p.month}-${p.day}`;
  return { fecha, min: +p.hour * 60 + +p.minute, dia: new Date(utc(fecha)).getUTCDay() || 7 };
};
// Toca enviar desde la hora programada y hasta una hora después (así un reinicio tarde no envía a destiempo)
const toca = (envio, t) => { const [h, m] = String(envio?.hora || '').split(':').map(Number), desde = h * 60 + m; return !!envio?.activo && (envio.dias || []).includes(t.dia) && t.min >= desde && t.min < desde + 60; };

// PDF con el Chromium del sistema (Chrome o Edge en Windows). Sin JavaScript: solo se imprime nuestro HTML.
async function aPdf(documentos) {
  const ruta = [process.env.CHROME_PATH, '/usr/bin/chromium-browser', '/usr/bin/chromium', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(x => x && fs.existsSync(x));
  if (!ruta) throw new Error('No hay un navegador en el servidor para generar los PDF (chromium).');
  const nav = await require('puppeteer-core').launch({ executablePath: ruta, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const pg = await nav.newPage(); await pg.setJavaScriptEnabled(false);
    const out = [];
    for (const { nombre, html } of documentos) {
      // «networkidle» no llega nunca con varias hojas: se espera la carga y, como máximo 5 s, las fuentes
      await pg.setContent(html, { waitUntil: 'load', timeout: 60000 });
      await Promise.race([pg.evaluate(() => document.fonts.ready.then(() => true)), new Promise(r => setTimeout(r, 5000))]);
      out.push({ filename: nombre + '.pdf', content: Buffer.from(await pg.pdf({ printBackground: true, preferCSSPageSize: true })), contentType: 'application/pdf' });
    }
    return out;
  } finally { await nav.close(); }
}

module.exports = function reunion({ db, fetchJira, extraFields, mailer }) {
  const r = express.Router(), q = (s, p) => db().query(s, p);
  const config = async () => ({ ...POR_DEFECTO, ...((await q('SELECT config FROM reu_config WHERE id=1')).rows[0]?.config || {}) });
  r.get('/api/reunion/config', exigir('informe_colaborador'), async (_req, res, next) => { try { res.json(await config()); } catch (err) { next(err); } });
  r.put('/api/reunion/config', exigir('informe_gerencia'), async (req, res, next) => {
    try {
      const b = req.body || {};
      if (!Array.isArray(b.equipos) || !b.equipos.every(x => x && x.nombre && Array.isArray(x.personas) && x.personas.every(p => p && p.nombre)) || (b.planes && !Array.isArray(b.planes))) return res.status(400).json({ error: 'Cada equipo necesita «nombre» y «personas» (con «nombre»).' });
      const c = {}; for (const k of Object.keys(POR_DEFECTO)) if (k in b) c[k] = b[k];
      await q('INSERT INTO reu_config (id, config) VALUES (1,$1) ON CONFLICT (id) DO UPDATE SET config=$1', [JSON.stringify(c)]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });
  let logoDefecto = null;
  // Lee una vez los datos y devuelve la función que arma cada documento
  async function preparar({ fecha, equipo = '', persona = '', borrador = true }) {
      const C = await config(), equipos = C.equipos.filter(x => !equipo || x.nombre === equipo);
      if (!equipos.length || (persona && !equipos.some(x => x.personas.some(p => p.nombre === persona)))) throw Object.assign(new Error('Ese equipo o persona no está configurado.'), { status: 404 });
      // la prioridad sugerida (ver clasificar.js) solo reemplaza a «Normal», que es el valor por defecto de Jira
      const COLS = "clave, resumen, estado, COALESCE(prioridad_inferida, prioridad) AS prioridad, actualizada, developer, analista";
      const abiertos = (await q(`SELECT ${COLS} FROM jira_issues WHERE abierto`)).rows;
      const bor = borrador ? Object.fromEntries((await q('SELECT equipo, datos FROM reu_borrador WHERE fecha=$1', [fecha])).rows.map(x => [x.equipo, x.datos])) : {};
      // tickets que el líder agregó a mano (pueden estar cerrados o ser de otro equipo)
      const porClave = new Map(abiertos.map(t => [t.clave, t]));
      const extra = [...new Set(Object.values(bor).flatMap(b => Object.values(b.personas || {}).flatMap(pp => (pp.top || []).map(x => x.clave))))].filter(k => !porClave.has(k));
      if (extra.length) for (const t of (await q(`SELECT ${COLS} FROM jira_issues WHERE clave = ANY($1)`, [extra])).rows) porClave.set(t.clave, t);
      const ayer = iso(habil(utc(fecha), -1));
      // cerradas ayer: de la base (ya trae todo el historial); si aún no hubo carga completa, en vivo desde Jira. Si falla, la hoja dice N/D
      let cerradas = null; const planes = [];
      const zona = "America/Santo_Domingo";
      if ((await q('SELECT 1 FROM jira_sync_estado WHERE completa IS NOT NULL LIMIT 1')).rowCount) {
        cerradas = (await q(`SELECT clave, analista, developer FROM jira_issues WHERE resuelta >= ($1::date)::timestamp AT TIME ZONE '${zona}' AND resuelta < ($1::date + 1)::timestamp AT TIME ZONE '${zona}'`, [ayer])).rows;
      } else try {
        const x = await extraFields();
        cerradas = (await fetchJira(`resolutiondate >= "${ayer}" AND resolutiondate < "${iso(utc(ayer) + DIA)}"`, [x.analista, x.developer, 'summary'].filter(Boolean)))
          .map(i => { const v = id => { const a = id ? i.fields[id] : null; return Array.isArray(a) ? a.join(',') : a?.value || a || ''; }; return { clave: i.key, analista: v(x.analista), developer: v(x.developer) }; });
      } catch (err) { console.warn('[reunion] cerradas ayer:', err.message); }
      for (const pl of C.planes || []) {
        let tareas = null;
        if (/^[A-Z][A-Z0-9_]*-\d+$/.test(pl.epica || '')) {
          try { tareas = (await fetchJira(`parent = ${pl.epica} ORDER BY key`, ['summary', 'status'])).map(i => ({ clave: i.key, resumen: i.fields.summary || '', estado: i.fields.status?.name || '', lista: i.fields.status?.statusCategory?.key === 'done' })); }
          catch (err) { console.warn('[reunion] plan:', err.message); }
        }
        planes.push({ ...pl, tareas });
      }
      // metas, documentación y horas: semana anterior, si ya se descargó en «Productividad»
      let semana = null;
      const per = informe.periodo({ tipo: 'semanal', fecha: iso(utc(fecha) - 7 * DIA) });
      const fila = (await q("SELECT datos FROM inf_datos WHERE desde=$1 AND hasta=$2 AND estado='listo'", [per.ini, per.fin])).rows[0];
      if (fila) {
        const CI = { ...informe.POR_DEFECTO, ...((await q('SELECT config FROM inf_config WHERE id=1')).rows[0]?.config || {}) };
        semana = { ini: per.ini, P: informe.calcular(CI, fila.datos, per).P };
      }
      const emp = (await q('SELECT nombre, nombre_corto, logo, gerente, gerente_cargo FROM empresa WHERE id=1')).rows[0] || {};
      const ult = (await q("SELECT max(ejecutado) f FROM sync_log WHERE origen='jira' AND estado='ok'")).rows[0]?.f;
      const armar = (doc, persona = '') => documento({
        C, fecha, ayer, datosAl: ult ? new Date(ult).toLocaleDateString('es-DO', { timeZone: 'America/Santo_Domingo' }) : 'N/D', equipos, doc, persona, abiertos, cerradas, semana, planes, borradores: bor, porClave,
        logo: emp.logo || (logoDefecto ||= 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'public', 'logo.png')).toString('base64')),
        marca: emp.nombre_corto || emp.nombre || 'la empresa', autor: `Creado por ${emp.gerente || 'Gerencia'}${emp.gerente_cargo ? ', ' + emp.gerente_cargo : ''}`,
      });
      armar.base = { C, equipos, abiertos, cerradas, semana, bor };
      return armar;
  }
  const siguiente = () => iso(habil(utc(ahoraRD().fecha), 1));
  const fechaDe = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : siguiente());
  r.get('/api/reunion/vista', exigir('informe_colaborador'), async (req, res, next) => {
    try {
      const doc = ['paquete', 'guia', 'persona', 'semanal', 'plan'].includes(req.query.doc) ? req.query.doc : 'paquete';
      if (doc === 'semanal' && !puede(req.user.rol, 'informe_gerencia')) return res.status(403).json({ error: 'El seguimiento semanal es solo para gerencia y dirección.' });
      const persona = String(req.query.persona || '');
      const armar = await preparar({ fecha: fechaDe(req.query.fecha), equipo: String(req.query.equipo || ''), persona, borrador: req.query.borrador !== '0' });
      res.set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'no-store').send(armar(doc, persona));
    } catch (err) { next(err); }
  });

  // ── Editor de la agenda: el líder revisa lo que sale de Jira, lo corrige, agrega solicitudes y luego genera las hojas ──
  const LIMITE = { top: 6, texto: 600 };   // más de 6 no cabe en la hoja A4
  const txt = (v, n = LIMITE.texto) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const CLAVE = /^[A-Za-z0-9_]+(:[A-Za-z0-9_]+)?-\d+$/;
  r.get('/api/reunion/borrador', exigir('informe_colaborador'), async (req, res, next) => {
    try {
      const fecha = fechaDe(req.query.fecha), equipo = String(req.query.equipo || '');
      const armar = await preparar({ fecha, equipo, borrador: false }), { C, equipos, abiertos, cerradas, semana } = armar.base;
      if (!equipo || equipos.length !== 1) return res.status(400).json({ error: 'Elija un equipo.' });
      const eq = equipos[0], guardado = (await q('SELECT datos, actualizado, por FROM reu_borrador WHERE fecha=$1 AND equipo=$2', [fecha, equipo])).rows[0];
      res.json({ fecha, equipo, lider: eq.lider, frase: C.frase, cita: C.cita, cita_ref: C.cita_ref, reglas: eq.reglas || [], guardado: guardado ? { actualizado: guardado.actualizado, por: guardado.por } : null, datos: guardado?.datos || {},
        personas: eq.personas.map(p => { const x = resumen(p, abiertos, cerradas, semana, eq), pr = t => ({ clave: t.clave, resumen: t.resumen, estado: t.estado, prioridad: t.prioridad });
          return { nombre: p.nombre, rol: p.rol, abiertos: x.mios.length, cerradas_auto: x.cerradas ? x.cerradas.map(t => t.clave) : null,
            auto: x.top.map(t => ({ ...pr(t), grupo: GRUPOS[grupoDe(t)].et, decido: GRUPOS[grupoDe(t)].decido(t) })), mios: ordenados(x.mios).slice(0, 150).map(pr) }; }) });
    } catch (err) { next(err); }
  });
  r.get('/api/reunion/ticket', exigir('informe_colaborador'), async (req, res, next) => {
    try {
      const clave = String(req.query.clave || '').trim().toUpperCase();
      if (!CLAVE.test(clave)) return res.status(400).json({ error: 'Escriba la clave del ticket, por ejemplo PSA-1234.' });
      const t = (await q('SELECT clave, resumen, estado, COALESCE(prioridad_inferida, prioridad) AS prioridad, abierto, asignado FROM jira_issues WHERE clave=$1', [clave])).rows[0];
      if (!t) return res.status(404).json({ error: `${clave} no está en la base: pulse ⟳ Sincronizar o revise la clave.` });
      res.json(t);
    } catch (err) { next(err); }
  });
  r.put('/api/reunion/borrador', exigir('informe_colaborador'), async (req, res, next) => {
    try {
      const b = req.body || {}, fecha = fechaDe(b.fecha), equipo = String(b.equipo || ''), C = await config(), eq = C.equipos.find(x => x.nombre === equipo);
      if (!eq) return res.status(404).json({ error: 'Ese equipo no está configurado.' });
      const d = b.datos || {}, personas = {};
      for (const p of eq.personas) {
        const o = d.personas?.[p.nombre]; if (!o) continue;
        const top = Array.isArray(o.top) ? o.top.slice(0, LIMITE.top).map(x => ({ clave: String(x?.clave || '').trim().toUpperCase(), decido: txt(x?.decido, 200) })) : undefined;
        if (top?.some(x => !CLAVE.test(x.clave))) return res.status(400).json({ error: `Revise las claves de ${p.nombre}: cada ticket se escribe como PSA-1234.` });
        personas[p.nombre] = { ...(top ? { top } : {}), ...(o.cerradas ? { cerradas: txt(o.cerradas) } : {}), ...(o.nota ? { nota: txt(o.nota) } : {}) };
      }
      const datos = { personas, ...(d.nota ? { nota: txt(d.nota) } : {}), ...(d.frase ? { frase: txt(d.frase, 300) } : {}), ...(d.cita ? { cita: txt(d.cita, 300) } : {}), ...(d.cita_ref ? { cita_ref: txt(d.cita_ref, 120) } : {}),
        ...(Array.isArray(d.reglas) && d.reglas.some(Boolean) ? { reglas: d.reglas.map(x => txt(x, 300)).filter(Boolean).slice(0, 12) } : {}),
        ...(Array.isArray(d.decisiones) && d.decisiones.some(Boolean) ? { decisiones: d.decisiones.slice(0, 4).map(x => txt(x, 200)) } : {}) };
      if (b.restablecer) { await q('DELETE FROM reu_borrador WHERE fecha=$1 AND equipo=$2', [fecha, equipo]); return res.json({ ok: true, restablecido: true }); }
      await q(`INSERT INTO reu_borrador (fecha, equipo, datos, por) VALUES ($1,$2,$3,$4) ON CONFLICT (fecha, equipo) DO UPDATE SET datos=$3, por=$4, actualizado=now()`, [fecha, equipo, JSON.stringify(datos), req.user.email]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // ── Envío a los líderes ──────────────────────────────────────────────────
  // Cada líder recibe: paquete del equipo, su guía y la hoja de cada persona (copia a «cc»)
  async function enviar(fecha, equipo = '') {
    const C = await config(), envio = { ...POR_DEFECTO.envio, ...C.envio };
    const equipos = C.equipos.filter(x => !equipo || x.nombre === equipo);
    const { t, from } = mailer(), armar = await preparar({ fecha, equipo }), out = [];
    for (const eq of equipos) {
      const to = lista(envio.correos?.[eq.nombre]);
      if (!to.length) { out.push({ equipo: eq.nombre, ok: false, detalle: 'sin correo del líder' }); continue; }
      try {
        const solo = await preparar({ fecha, equipo: eq.nombre });
        const base = 'Agenda de Reunión Diaria - Seguimiento y Control';
        const docs = [{ nombre: `${base} - ${eq.nombre} - ${fecha}`, html: solo('paquete') }, { nombre: `${base} - Guía del líder ${eq.nombre} - ${fecha}`, html: solo('guia') },
          ...eq.personas.map(p => ({ nombre: `Agenda diaria y Seguimiento - ${p.nombre} - ${fecha}`, html: solo('persona', p.nombre) }))];
        await t.sendMail({ from, to, cc: lista(envio.cc), subject: `${base} - ${eq.nombre} - ${fecha}`,
          text: `Buenos días, ${eq.lider || ''}.\n\nAdjunto la agenda de la reunión diaria del ${larga(fecha)}: la guía y una hoja por persona. Por favor entregue a cada persona solo su hoja.\n\nCONFIDENCIAL: contiene datos personales (Ley 172-13).`,
          attachments: await aPdf(docs) });
        out.push({ equipo: eq.nombre, ok: true, detalle: `${to.join(', ')} · ${docs.length} PDF` });
      } catch (err) { console.error('[reunion] envío', eq.nombre, err.message); out.push({ equipo: eq.nombre, ok: false, detalle: err.message.slice(0, 200) }); }
    }
    await q('INSERT INTO reu_envios (fecha, detalle) VALUES ($1,$2)', [fecha, out.map(x => `${x.equipo}: ${x.ok ? 'enviado' : 'NO enviado'} (${x.detalle})`).join(' | ').slice(0, 900)]);
    return out;
  }
  let enviando = false;
  r.post('/api/reunion/enviar', exigir('informe_gerencia'), async (req, res, next) => {
    if (enviando) return res.status(409).json({ error: 'Ya hay un envío en curso.' });
    enviando = true;
    try { res.json({ resultados: await enviar(fechaDe(req.body?.fecha), String(req.body?.equipo || '')) }); } catch (err) { next(err); } finally { enviando = false; }
  });
  r.get('/api/reunion/envios', exigir('informe_gerencia'), async (_req, res, next) => { try { res.json((await q('SELECT fecha::text, detalle, enviado FROM reu_envios ORDER BY id DESC LIMIT 5')).rows); } catch (err) { next(err); } });
  r.put('/api/reunion/envio', exigir('informe_gerencia'), async (req, res, next) => {
    try {
      const b = req.body || {}, C = await config();
      const correos = Object.fromEntries(C.equipos.map(x => [x.nombre, lista(b.correos?.[x.nombre]).join(', ')]));
      const envio = { activo: !!b.activo, hora: String(b.hora || ''), dias: [...new Set((Array.isArray(b.dias) ? b.dias : []).map(Number))].filter(d => d >= 1 && d <= 7), cc: lista(b.cc).join(', '), correos };
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(envio.hora)) return res.status(400).json({ error: 'Indique la hora como HH:MM.' });
      const malo = [...Object.values(correos), envio.cc].flatMap(lista).find(x => !CORREO.test(x));
      if (malo) return res.status(400).json({ error: `Correo no válido: ${malo}` });
      if (envio.activo && (!envio.dias.length || !Object.values(correos).some(Boolean))) return res.status(400).json({ error: 'Para programar, elija al menos un día y un correo de líder.' });
      await q(`INSERT INTO reu_config (id, config) VALUES (1, jsonb_build_object('envio', $1::jsonb)) ON CONFLICT (id) DO UPDATE SET config = reu_config.config || jsonb_build_object('envio', $1::jsonb)`, [JSON.stringify(envio)]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });
  // Programador: revisa cada minuto; reu_programado garantiza un solo envío por día aunque se reinicie
  setInterval(async () => {
    try {
      const t = ahoraRD(), C = await config();
      if (enviando || !toca(C.envio, t)) return;
      if (!(await q('INSERT INTO reu_programado (fecha) VALUES ($1) ON CONFLICT DO NOTHING RETURNING fecha', [t.fecha])).rowCount) return;
      enviando = true;
      try { await enviar(t.fecha); }
      catch (err) { await q('INSERT INTO reu_envios (fecha, detalle) VALUES ($1,$2)', [t.fecha, 'Envío programado con error: ' + err.message.slice(0, 300)]); }
      finally { enviando = false; }
    } catch (err) { console.error('[reunion] programador:', err.message); }
  }, 60000).unref();
  r.use('/api/reunion', (err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  return r;
};
Object.assign(module.exports, { POR_DEFECTO, esDe, nombres, top3, resumen, documento, toca, ahoraRD, aPdf });
