// Informe «Desempeño, productividad = resultado»: semanal o mensual, general, por equipo o por colaborador.
// Los datos se descargan de Jira (solo lectura) y se guardan como medidas (largos, conteos, firma), no como texto de tickets.
//   GET  /api/informe/config            configuración del informe (personal, firmas, feriados, ausencias, metas)
//   PUT  /api/informe/config            guarda la configuración (gerencia)
//   GET  /api/informe/datos?desde&hasta estado de la descarga de ese período
//   POST /api/informe/datos             { desde, hasta } descarga de Jira en segundo plano
//   GET  /api/informe/personas?desde&hasta   personas y equipos del período
//   GET  /api/informe/vista?tipo&mes|fecha&alcance&nombre&version   documento HTML listo para imprimir (A4)
const express = require('express');
const fs = require('fs');
const path = require('path');
const { puede, exigir } = require('./permisos');

const TITULO = 'Desempeño, productividad = resultado';
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
const POR_DEFECTO = { horas_dia: 8, sla_dias: 7, meta_sla: 70, meta_respuesta: 90, eslogan: '', area: 'Gerencia de Proyectos y Transformación Digital',
  frase: 'Productividad no es hacer más: es lograr que lo que hacemos se convierta en resultados.',
  cita: 'Por medio de cosas pequeñas y sencillas se realizan grandes cosas.', cita_ref: 'Alma 37:6, Libro de Mormón',
  feriados: [], horas_persona: {}, ausencias: {}, personal: [], excluir: [], transferir: {}, alias: {}, firmas: {}, cuentas_compartidas: [], con_cuenta: [],
  equipos: {}, prefijo_texto_automatico: '', ia: {}, ia_periodo: '' };

// ── Fechas ──────────────────────────────────────────────────────────────────
const D = s => { let a = +s.slice(0, 4); if (a < 100) a += 2000; return Date.UTC(a, +s.slice(5, 7) - 1, +s.slice(8, 10)); }; // hay fechas digitadas como año 0026
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const DIA = 864e5;
const wd = ms => (new Date(ms).getUTCDay() + 6) % 7; // lunes = 0
const pct = (a, b) => (b ? Math.round(100 * a / b) : null);
const dec = x => (Math.round(x * 10) / 10).toString().replace('.', ',');
const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mediana = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function periodo({ tipo, mes, fecha }) {
  if (tipo === 'semanal') {
    const ref = D(fecha || iso(Date.now())), ini = ref - wd(ref) * DIA, fin = ini + 6 * DIA, d = new Date(ini);
    return { tipo, ini: iso(ini), fin: iso(fin), id: `semana ${iso(ini)}`, nombre: `Semana del ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]} de ${d.getUTCFullYear()}` };
  }
  const [a, m] = String(mes).split('-').map(Number);
  if (!(a > 2000 && m >= 1 && m <= 12)) throw Object.assign(new Error('Indique el mes como AAAA-MM.'), { status: 400 });
  return { tipo: 'mensual', ini: iso(Date.UTC(a, m - 1, 1)), fin: iso(Date.UTC(a, m, 0)), id: `${a}-${String(m).padStart(2, '0')}`, nombre: `${MESES[m - 1][0].toUpperCase()}${MESES[m - 1].slice(1)} ${a}` };
}

// Tramos del período: días (semanal) o semanas (mensual) con sus días laborables
function tramos(per, feriados) {
  const dias = []; for (let t = D(per.ini); t <= D(per.fin); t += DIA) dias.push(t);
  const lab = t => wd(t) < 5 && !feriados.has(iso(t));
  const out = [];
  if (per.tipo === 'semanal') {
    for (const t of dias.slice(0, 5)) out.push({ et: `${DIAS[wd(t)]} ${new Date(t).getUTCDate()}`, dias: [t], lab: lab(t) ? [t] : [] });
    out[out.length - 1].dias.push(...dias.slice(5)); return out;
  }
  const grupos = []; for (const t of dias) { if (!grupos.length || wd(t) === 0) grupos.push([]); grupos[grupos.length - 1].push(t); }
  let previos = [];
  for (const g of grupos) {
    const l = g.filter(lab);
    if (l.length) { const a = new Date(l[0]).getUTCDate(), b = new Date(l.at(-1)).getUTCDate(); out.push({ et: l.length > 1 ? `${a}–${b}` : `${a}`, dias: [...previos, ...g], lab: l }); previos = []; }
    else if (out.length) out.at(-1).dias.push(...g); else previos.push(...g);
  }
  return out;
}

// ── Cálculo ─────────────────────────────────────────────────────────────────
function calcular(C, Dt, per) {
  const viejo = iso(D(per.ini) - 60 * DIA);
  const clave = s => String(s || '').toLowerCase().replace(/\s+/g, '');
  const nom = s => (s ? (C.alias[clave(s)] || s).trim() : null);
  const ticketDe = n => C.transferir[n] || n; // solo tickets: las horas quedan con quien las registró
  const TR = tramos(per, new Set(C.feriados));
  const idx = new Map(); TR.forEach((t, i) => t.dias.forEach(d => idx.set(iso(d), i)));
  const jornada = p => { const h = C.horas_persona[p] ?? C.horas_dia, aus = new Set(C.ausencias[p] || []); return TR.map(t => h * t.lab.filter(d => !aus.has(iso(d))).length); };
  for (const t of [...Dt.nov, ...Dt.open]) { t.D = ticketDe(nom(t.dev)); t.A = [...new Set((t.an || []).map(a => ticketDe(nom(a))))].sort(); }
  const auto = c => !!C.prefijo_texto_automatico && (c.p || '').startsWith(C.prefijo_texto_automatico);
  const compartidas = new Set(C.cuentas_compartidas);

  const horas = {}, toco = {}; let sinId = 0;
  const hs = p => (horas[p] ||= TR.map(() => 0));
  for (const w of Dt.wl) {
    const m = /(?<!\p{L})(\p{L}{2,10})\.?\s*$/u.exec(w.x || '');
    const quien = compartidas.has(w.a) ? (m ? C.firmas[m[1].toLowerCase()] : null) : nom(w.a);
    const h = w.s / 3600;
    if (!quien) { sinId += h; continue; }
    (toco[quien] ||= new Set()).add(w.k);
    hs(quien)[idx.get(w.d) ?? TR.length - 1] += h;
  }
  const conHoras = new Set(Dt.wl.map(w => w.k)), cerrados = new Set(Dt.nov.map(t => t.k)), reab = new Set(Dt.reab);

  const medidas = t => {
    const staff = t.com.filter(c => c.t === 'atlassian' && !auto(c));
    const sol = staff.some(c => c.len >= 60) || t.wl.some(w => w.len >= 60);
    return { evid: t.img > 0 || sol, sol, wl: t.wl.length > 0, dias: Math.round((D(t.res) - D(t.cre)) / DIA), doc: 25 * (t.dl >= 200) + 25 * (t.img > 0) + 50 * sol,
      cli: t.rep === 'customer', resp: staff.some(c => c.pub && c.len >= 15) };
  };
  const indicadores = ts => {
    const M = ts.map(medidas), n = M.length, cli = M.filter(m => m.cli);
    return { n, evid: pct(M.filter(m => m.evid).length, n), sol: pct(M.filter(m => m.sol).length, n), pwl: pct(M.filter(m => m.wl).length, n), doc: n ? Math.round(M.reduce((s, m) => s + m.doc, 0) / n) : null,
      reab: pct(ts.filter(t => reab.has(t.k)).length, n), fb: pct(cli.filter(m => m.resp).length, cli.length),
      cierre: pct(M.filter(m => m.dias <= C.sla_dias).length, n), med: n ? mediana(M.map(m => m.dias)) : null };
  };
  const carga = ts => {
    const out = {}, unicos = [...new Map(ts.map(t => [t.k, t])).values()];
    for (const [nombre, psa] of [['Soporte y servicios (PSA)', true], ['Proyectos (otros tableros)', false]]) {
      const g = unicos.filter(t => t.k.startsWith('PSA-') === psa), trab = g.filter(t => cerrados.has(t.k) || conHoras.has(t.k)), resto = g.filter(t => !trab.includes(t));
      const quietos = resto.filter(t => (t.upd || '') < viejo).length;
      out[nombre] = { asig: g.length, trab: trab.length, activos: resto.length - quietos, quietos };
    }
    return out;
  };

  const gente = new Set([...Dt.nov, ...Dt.open].flatMap(t => [t.D, ...t.A]).filter(Boolean).concat(C.personal, Object.keys(horas)));
  const P = {};
  for (const p of [...gente].filter(x => !C.excluir.includes(x)).sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }))) {
    const mio = t => t.D === p || t.A.includes(p), res = Dt.nov.filter(mio), pend = Dt.open.filter(mio), h = hs(p), jor = jornada(p);
    P[p] = { ind: indicadores(res), carga: carga([...res, ...pend]), pend: pend.length, quietos: pend.filter(t => (t.upd || '') < viejo).length,
      alta: pend.filter(t => ['Alta', 'Muy Alta', 'High', 'Highest'].includes(t.pri)).length, hs: h, ht: h.reduce((a, b) => a + b, 0), jor, lab: jor.reduce((a, b) => a + b, 0),
      nt: (toco[p] || new Set()).size, apoyo: [...(toco[p] || [])].filter(k => ![...res, ...pend].some(t => t.k === k)).length,
      sem: TR.map((_, i) => res.filter(t => idx.get(t.res.slice(0, 10)) === i).length) };
  }
  // Equipos: los de la configuración o, si no hay, por el tablero donde más trabaja cada persona
  const equipos = {};
  if (Object.keys(C.equipos).length) for (const [n, m] of Object.entries(C.equipos)) { const l = m.filter(x => P[x]); if (l.length) equipos[n] = l; }
  const sinEquipo = Object.keys(P).filter(p => !Object.values(equipos).flat().includes(p));
  for (const p of sinEquipo) { const [s, pr] = Object.values(P[p].carga); (equipos[s.asig >= pr.asig ? 'Soporte y servicios' : 'Proyectos'] ||= []).push(p); }
  const ctx = { TR, cerrados: Dt.nov.length, pendientes: Dt.open.length, totalH: Dt.wl.reduce((s, w) => s + w.s, 0) / 3600, sinId,
    auto: Dt.nov.filter(t => t.rep === 'customer').reduce((s, t) => s + t.com.filter(c => auto(c) && c.pub).length, 0), claves: Dt.nov.filter(t => t.clave).length };
  // Agregado para un grupo de personas (equipo) o para todos
  const grupo = nombres => {
    const set = new Set(nombres), mio = t => set.has(t.D) || t.A.some(a => set.has(a)), res = nombres ? Dt.nov.filter(mio) : Dt.nov, pend = nombres ? Dt.open.filter(mio) : Dt.open;
    const act = (nombres || Object.keys(P)).filter(p => P[p] && (P[p].ind.n || P[p].ht));
    return { ind: indicadores(res), carga: carga([...res, ...pend]), cerrados: res.length, pendientes: pend.length, personas: act.length,
      ident: act.reduce((s, p) => s + P[p].ht, 0), lab: act.reduce((s, p) => s + P[p].lab, 0),
      hs: TR.map((_, i) => act.reduce((s, p) => s + P[p].hs[i], 0)), jor: TR.map((_, i) => act.reduce((s, p) => s + P[p].jor[i], 0)),
      sem: TR.map(t => res.filter(x => t.dias.some(d => iso(d) === x.res.slice(0, 10))).length) };
  };
  return { P, ctx, equipos, grupo };
}

// ── Presentación ────────────────────────────────────────────────────────────
const color = (v, bien = 80, medio = 50) => (v == null ? '#9aa8a6' : v >= bien ? '#5fa236' : v >= medio ? '#f07f22' : '#c0392b');
const tortas = carga => `<div class="pies">${Object.entries(carga).map(([nombre, c]) => {
  const n = c.asig, a = n ? 100 * c.trab / n : 0, b = a + (n ? 100 * c.activos / n : 0);
  const fondo = n ? `conic-gradient(#5fa236 0 ${a}%,#f0b32e ${a}% ${b}%,#c0392b ${b}% 100%)` : '#e6eeed';
  const ley = [['Trabajados', c.trab, '#5fa236'], ['Pendientes activos', c.activos, '#f0b32e'], ['Sin movimiento', c.quietos, '#c0392b']]
    .map(([t, v, col]) => `<p><em style="background:${col}"></em>${t}: <b>${v}</b> (${pct(v, n) || 0}%)</p>`).join('');
  return `<div class="pie-c"><div class="torta" style="background:${fondo}"></div><div><h4>${nombre}</h4><p>Asignados: <b>${n}</b></p>${ley}</div></div>`;
}).join('')}</div>`;
const semaforo = (v, n) => {
  const luz = v == null ? null : v >= 80 ? 2 : v >= 50 ? 1 : 0;
  const circ = [[0, 13, '#e5483b'], [1, 35, '#f5b62e'], [2, 57, '#62c23a']].map(([i, y, c]) => `<circle cx="20" cy="${y}" r="9" fill="${luz === i ? c : '#44524f'}"/>`).join('');
  const texto = v == null ? 'N/D' : `${v}% · ${['Por mejorar', 'Aceptable', 'Buena'][luz]}`;
  return `<div><h4>Documentación</h4><svg viewBox="0 0 40 70" style="height:27mm"><rect x="6" y="1" width="28" height="68" rx="9" fill="#1c2b2a"/>${circ}</svg><p><b style="color:${color(v)}">${texto}</b></p>${n > 0 && n < 5 ? `<p>muestra pequeña (${n})</p>` : ''}</div>`;
};
const termometros = (v, TR, tipo) => {
  const partes = [...TR.map((t, i) => [t.et, v.hs[i], v.jor[i]]), ['TOTAL', v.ht, v.lab]], an = 300 / partes.length;
  const svg = partes.map(([et, h, j], k) => {
    const x = k * an + an / 2, p = pct(h, j), c = color(p), alto = j ? 46 * Math.min(1, h / j) : 0;
    return `<rect x="${x - 5}" y="12" width="10" height="52" rx="5" fill="#e6eeed"/><rect x="${x - 3}" y="${62 - alto}" width="6" height="${alto + 4}" fill="${c}"/><circle cx="${x}" cy="70" r="9" fill="${c}"/>` +
      `<text x="${x}" y="73" text-anchor="middle" font-size="7" font-weight="700" fill="#fff">${p == null ? '—' : p + '%'}</text><text x="${x}" y="8" text-anchor="middle" font-size="7.5">${dec(h)}/${dec(j)} h</text>` +
      `<text x="${x}" y="89" text-anchor="middle" font-size="7.5" fill="#5b6b69">${et}</text>`;
  }).join('');
  return `<div><h4>Horas registradas contra jornada, por ${tipo === 'semanal' ? 'día' : 'semana'}</h4><svg viewBox="0 0 300 92" style="width:100%;height:30mm">${svg}</svg></div>`;
};
const columnas = (TR, serie) => {
  const top = Math.max(1, ...serie), paso = 300 / serie.length;
  const svg = serie.map((n, j) => { const h = 96 * n / top, x = j * paso + paso * .2;
    return `<rect x="${x.toFixed(1)}" y="${(120 - h).toFixed(1)}" width="${(paso * .6).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="#5fa236"/><text x="${(x + paso * .3).toFixed(1)}" y="${(115 - h).toFixed(1)}" text-anchor="middle" font-size="14">${n}</text><text x="${(x + paso * .3).toFixed(1)}" y="138" text-anchor="middle" font-size="12" fill="#5b6b69">${TR[j].et}</text>`; }).join('');
  return `<div class="c"><h4>Tickets cerrados</h4><svg viewBox="0 0 300 142" style="width:100%;height:29mm">${svg}</svg></div>`;
};
const panel = (v, X, per) => `<div class="tri">${semaforo(v.ind.doc, v.ind.n)}${termometros(v, X.TR, per.tipo)}${columnas(X.TR, v.sem)}</div>`;
const metas = (C, i) => [['Cierres con evidencia', i.evid, 100, false, ''], ['Solución escrita', i.sol, 100, false, ''], ['Tickets con horas', i.pwl, 100, false, ''], ['Reaperturas', i.reab, 5, true, ''],
  ['Respuesta visible al cliente', i.fb, C.meta_respuesta, false, '*'], [`Cierre en ${C.sla_dias} días`, i.cierre, C.meta_sla, false, '*']];
const vsMeta = filas => filas.map(([n, val, meta, menor, marca]) => {
  const c = val == null ? '#9aa8a6' : (menor ? val <= meta : val >= meta) ? '#5fa236' : (menor || val < meta * .6) ? '#c0392b' : '#f07f22';
  return `<div class="vm"><span>${n}<sup>${marca}</sup></span><i><u style="width:${val || 0}%;background:${c}"></u><s style="left:${meta}%"></s></i><b style="color:${c}">${val == null ? 'N/D' : val + '%'}</b><small>meta ${menor ? '≤' : '≥'} ${meta}%</small></div>`;
}).join('');
const kpis = v => {
  const asig = Object.values(v.carga).reduce((s, c) => s + c.asig, 0), trab = Object.values(v.carga).reduce((s, c) => s + c.trab, 0), i = v.ind;
  return `<div class="k">${[[asig, 'tickets asignados'], [trab, `trabajados (${pct(trab, asig) || 0}%)`], [i.n, 'cerrados en el periodo'], [v.nt ?? '—', 'tickets donde registró horas'], [i.n ? dec(i.med) + ' d' : 'N/D', 'mediana de cierre']]
    .map(([a, b]) => `<div><b>${a}</b>${b}</div>`).join('')}</div>`;
};
const consejos = (C, p, v) => {
  const i = v.ind, c = [];
  if (v.lab && v.ht < .8 * v.lab) c.push(['Registra al terminar', 'Carga el tiempo al cerrar cada actividad, desde tu cuenta, y revisa el día antes de salir.']);
  if (i.n && i.sol < 90) c.push(['Cierra con 3 líneas', 'Qué pasaba, qué hiciste y cómo se probó. La IA puede redactar el borrador; tú lo revisas.']);
  if (i.fb != null && i.fb < 90) c.push(['Habla con el cliente en el ticket', 'Un mensaje público al recibir y otro al cerrar, con plantilla.']);
  if (i.n && i.cierre < 70) c.push(['Divide lo grande', 'Si tomará más de 3 días, sepáralo en pasos con fecha comprometida.']);
  if (v.quietos >= 5) c.push(['Limpia 5 cada lunes', `Tienes ${v.quietos} pendientes sin movimiento: cierra, fecha o escala cinco por semana.`]);
  if (!C.con_cuenta.includes(p)) c.push(['Usa tu propia cuenta', 'Pide tu usuario de Jira: todo lo que hagas quedará a tu nombre.']);
  c.push(['Planifica el lunes', 'Elige 3 resultados de la semana, con fecha y evidencia esperada.'], ['Avisa el bloqueo temprano', 'Si llevas 2 horas sin avanzar, pide ayuda y déjalo anotado en el ticket.'],
    ['Un trabajo a la vez', 'Termina antes de empezar otro: menos tickets abiertos, más cerrados.'], ['Adjunta la prueba', 'Captura o resultado antes y después: evita reaperturas y discusiones.'],
    ['Comparte lo que resolviste', 'Si puede repetirse, deja una nota para el equipo: hoy es ayuda, mañana base de conocimiento.'], ['Trabaja con IA, con cuidado', 'Para diagnosticar, redactar y resumir. Nunca pegues claves ni datos personales.']);
  return c.slice(0, 6);
};
const SESGOS = [['Volumen no es valor', 'Un acceso y un desarrollo cuentan igual. No comparar personas por cantidad; el tipo de trabajo va separado en Soporte y Proyectos.'],
  ['Cuentas compartidas', 'Las horas sin firma no se atribuyen; una firma mal leída asigna trabajo a otra persona.'],
  ['Cartera antigua', 'Los pendientes abandonados inflan lo asignado; por eso se muestran aparte como «sin movimiento».'],
  ['Rol y visibilidad', 'Capacitación, infraestructura, llamadas, correo y WhatsApp dejan poco rastro en Jira.'],
  ['Doble conteo', 'Un ticket con técnico y analista suma para ambos; los totales por persona no se pueden sumar.'],
  ['Muestras pequeñas', 'Con menos de 5 cierres un porcentaje cambia mucho: no sacar conclusiones.'],
  ['Ausencias y turnos', 'Sin registrar vacaciones, licencias y horario de Soporte, la jornada exigida queda mal.'],
  ['Ley de Goodhart', 'Si la meta son horas o cierres, se puede inflar. Cruzar siempre con documentación, reaperturas y aceptación.'],
  ['Foto del momento', 'Estados y pendientes son los del día de emisión; una semana corta o con feriado no es comparable.'],
  ['Lectura con IA', 'Sale de muestras y puede errar o repetir prejuicios del texto. La persona debe poder responder y corregir.']];

const CSS = `*{box-sizing:border-box}body{margin:0;font:8.4pt/1.4 Inter,Arial,sans-serif;color:#1c2b2a;-webkit-print-color-adjust:exact;print-color-adjust:exact}
@page{size:A4;margin:0}@media screen{body{background:#8a9693}.pagina{margin:12px auto;box-shadow:0 2px 14px #0005}}
.pagina{width:210mm;height:297mm;position:relative;overflow:hidden;background:#fff;break-after:page}.pagina:last-child{break-after:auto}
.cab{background:#0e6142;color:#fff;height:27mm;display:flex;align-items:center;padding:0 13mm;font:8pt Arial}.cab .lg{background:#fff;border-radius:3mm;width:23mm;height:19mm;display:flex;flex-direction:column;align-items:center;justify-content:center;margin-right:6mm}
.cab .lg img{max-width:17mm;max-height:12mm}.cab .lg i{font-style:normal;color:#f07f22;font-size:6pt;font-weight:700;margin-top:.8mm;text-align:center}.cab .t{font-size:12pt;font-weight:700}.cab .a{font-size:7pt;opacity:.9;margin-top:1mm}.cab .s{font-size:6.6pt;opacity:.75;margin-top:.5mm}
.cab .r{margin-left:auto;text-align:right;font-weight:700}.cab .chip{font-size:7pt;background:#c0392b;border-radius:3mm;padding:.6mm 3mm;margin-top:1mm;display:inline-block}
.cuerpo{position:absolute;top:31mm;left:13mm;right:13mm;bottom:15mm;overflow:hidden;display:flex;flex-direction:column;gap:2.4mm}
.pp{position:absolute;bottom:4mm;left:13mm;right:13mm;font:5.8pt Arial;color:#6b7b78}.pp div:first-child{display:flex;justify-content:space-between}
h1,h2,h3,h4,th{font-family:Poppins,Arial;margin:0}h1{font-size:19pt;color:#0e6142;line-height:1.15}.sub{font:600 9.2pt Poppins;color:#f07f22;margin-top:-1.8mm}.area{font-size:7pt;color:#5b6b69;margin-top:-1.4mm}h3{font-size:9.6pt;border-left:1.6mm solid #f07f22;padding-left:3mm}
.k{display:grid;grid-template-columns:repeat(5,1fr);gap:2.5mm}.k div{background:#eef6f5;border-radius:2.5mm;text-align:center;padding:1.6mm 1mm;font-size:6.6pt;line-height:1.3}.k b{display:block;font:700 13.5pt Poppins;color:#0e8a86}
.vm{display:grid;grid-template-columns:44mm 1fr 12mm 17mm;gap:2.5mm;align-items:center;height:5.2mm;font-size:7.5pt}.vm i{position:relative;background:#e6eeed;height:3mm;border-radius:2mm;display:block}.vm u{display:block;height:100%;border-radius:2mm}.vm s{position:absolute;top:-1mm;height:5mm;border-left:.5mm dashed #1c2b2a}.vm b{text-align:right}.vm small{color:#6b7b78;font-size:6.6pt}
.cs{display:grid;grid-template-columns:1fr 1fr;gap:3mm}.c{background:#f5faf9;border-radius:3mm;padding:2mm 3mm}.c h4,.tri h4{font-size:7.6pt}
.tips{display:grid;grid-template-columns:1fr 1fr;gap:2.2mm}.tip{background:#fef4ec;border-radius:3mm;padding:1.8mm 3mm}.tip h4{color:#d2660f;font-size:8.3pt}.tip p{margin:.4mm 0 0;font-size:7.6pt}
.linea{border-bottom:.3mm solid #9bb0b0;height:6mm}.firmas{display:flex;gap:12mm;padding-top:7mm}.firmas div{flex:1;border-top:.3mm solid #1c2b2a;text-align:center;font-size:7pt;padding-top:1mm}
.nota{font-size:6.6pt;color:#6b7b78}.dos{display:grid;grid-template-columns:1fr 1.3fr;gap:3mm}.ok,.mej,.apu{border-radius:3mm;padding:2.2mm 3.5mm}.ok{background:#f1f7ec}.mej{background:#fef4ec}.apu{background:#eaf5f5;border-left:1.6mm solid #0e8a86}ol,ul{margin:1mm 0 0;padding-left:4.5mm}li{margin-bottom:.7mm}
.cierre{margin-top:auto;display:flex;justify-content:space-between;align-items:flex-end;gap:6mm}.frase{font:600 10pt Poppins;color:#0e6142;flex:1}.cita{font-size:6.3pt;font-style:italic;color:#8a9896;text-align:right;max-width:58mm;line-height:1.3}
table{width:100%;border-collapse:separate;border-spacing:0;border:1px solid #cfe0df;border-radius:2.5mm;overflow:hidden;font-size:7.4pt}th{background:#0e8a86;color:#fff;font-size:7pt;text-align:left;padding:1.6mm 2mm}td{padding:.8mm 2mm;border-top:1px solid #dfeae9}td.n,th.n{text-align:right}
.pies{display:grid;grid-template-columns:1fr 1fr;gap:3mm}.pie-c{border:1px solid #d3e6e4;border-radius:3mm;padding:2mm 3mm;display:flex;gap:3mm;align-items:center}.torta{width:19mm;height:19mm;border-radius:50%;flex:none}.pie-c h4{font-size:8pt;margin-bottom:.8mm}.pie-c p{margin:0;font-size:7pt;line-height:1.45}.pie-c em{display:inline-block;width:2.4mm;height:2.4mm;border-radius:.6mm;margin-right:1.2mm}
.tri{display:grid;grid-template-columns:30mm 1fr 62mm;gap:3mm;align-items:stretch}.tri>div{border:1px solid #d3e6e4;border-radius:3mm;padding:1.8mm 2mm;text-align:center}.tri p{margin:0;font-size:6.6pt;color:#5b6b69}.tri .c{text-align:left}
.hoja{gap:1.5mm}.hoja h1{font-size:16pt}.hoja .vm{height:4.3mm}.hoja .tip{padding:1mm 2.5mm}.hoja .tip h4{font-size:7.8pt}.hoja .tip p{margin:0;font-size:7pt;line-height:1.3}.hoja .tips{gap:1.5mm}.hoja .linea{height:5mm}.hoja .firmas{padding-top:5mm}.hoja .k div{padding:1mm}.hoja .k b{font-size:12pt}.hoja .nota{line-height:1.25}`;

function documento({ C, per, X, P, equipos, grupo, alcance, nombre, version, marca, logo, autor, emision }) {
  const semanal = per.tipo === 'semanal', gerencia = version === 'gerencia';
  const ia = C.ia_periodo === per.id ? C.ia : {};
  const nota = 'Trabajado: asignado que se cerró o recibió horas en el periodo. Sin movimiento: 60 días o más sin cambios. Horas: propias o firmadas en cuenta compartida; no es control de asistencia. * Meta propuesta, por ratificar. N/D: sin datos.';
  const cierre = `<div class="cierre"><div class="frase">${e(C.frase)}</div><div class="cita">«${e(C.cita)}»<br>${e(C.cita_ref)}</div></div>`;
  const pagina = (sub, chip, cuerpo, cls = '') => `<section class="pagina"><div class="cab"><div class="lg">${logo ? `<img src="${logo}" alt="">` : ''}${C.eslogan ? `<i>${e(C.eslogan)}</i>` : ''}</div>` +
    `<div><div class="t">${TITULO}</div><div class="a">${e(C.area)}</div><div class="s">${e(sub)}</div></div><div class="r"><div>${e(per.nombre)}</div><span class="chip">${chip}</span></div></div>` +
    `<div class="cuerpo ${cls}">${cuerpo}</div><div class="pp"><div><span>${e(marca)}${C.eslogan ? ' · ' + e(C.eslogan) : ''} · ${e(autor)}</span><span>Emitido ${emision}</span></div>` +
    `<div>CONFIDENCIAL: uso exclusivo de ${e(marca)}. Contiene datos personales (Ley 172-13). Prohibido copiar o difundir sin autorización.</div></div></section>`;
  const cabeza = (t, s) => `<h1>${e(t)}</h1><div class="sub">${e(s)}</div>`;

  const hoja = (p, v) => pagina('Mi resumen personal ' + per.tipo, 'CONFIDENCIAL · PERSONAL',
    `${cabeza(p, 'Mi resumen ' + (semanal ? 'de la semana' : 'del mes') + ': así vamos y así mejoramos')}${kpis(v)}<h3>Cumplimiento: asignados frente a trabajados</h3>${tortas(v.carga)}` +
    `<h3>Mi documentación, mis horas y mi ritmo</h3>${panel(v, X, per)}<h3>Mis metas</h3><div>${vsMeta(metas(C, v.ind))}</div><h3>Consejos para mejorar</h3>` +
    `<div class="tips">${consejos(C, p, v).map(([a, b]) => `<div class="tip"><h4>${a}</h4><p>${b}</p></div>`).join('')}</div><h3>Mi compromiso</h3><div class="linea"></div>` +
    `<div class="nota">${nota}${v.apoyo ? ` Además registró horas en ${v.apoyo} tickets que no tiene asignados.` : ''}</div><div class="firmas"><div>Colaborador</div><div>Supervisor</div></div>${cierre}`, 'hoja');

  const ficha = (p, v) => {
    const q = [];
    if (v.lab && v.ht < .8 * v.lab) q.push('¿Qué actividades no quedaron registradas y por qué?');
    if (v.quietos >= 5) q.push('¿Cuáles pendientes antiguos siguen vigentes y cuáles se cierran?');
    q.push(v.ind.n ? '¿Qué bloqueos explican los cierres más lentos?' : '¿En qué trabajó y dónde quedó la evidencia?', '¿Qué apoyo necesita para cumplir la meta acordada?');
    const o = ia[p], lectura = o ? `<div class="apu"><b>Observación del análisis con IA (no entregar).</b> ${e(o[0])}</div><div class="dos"><div class="ok"><b>Fortaleza</b><br>${e(o[1])}<br><b>Meta sugerida</b><br>${e(o[3])}</div>` +
      `<div class="mej"><b>Puntos a trabajar</b><ol>${(o[2] || []).map(x => `<li>${e(x)}</li>`).join('')}</ol></div></div>` : '';
    return pagina('Informe de gerencia ' + per.tipo, 'CONFIDENCIAL · GERENCIA',
      `${cabeza(p, `${C.con_cuenta.includes(p) ? 'Cuenta propia' : 'Sin cuenta propia'} · ${v.quietos} sin movimiento · ${v.alta} de prioridad alta · apoyo en ${v.apoyo} tickets ajenos`)}${kpis(v)}${tortas(v.carga)}${panel(v, X, per)}` +
      `<div>${vsMeta(metas(C, v.ind))}</div>${lectura}<div class="apu"><b>Preguntas para la conversación</b><ul>${q.slice(0, 3).map(x => `<li>${x}</li>`).join('')}</ul></div>` +
      `<h3>Apuntes y acuerdos del supervisor</h3><div><div class="linea"></div><div class="linea"></div></div>`);
  };

  const nombres = alcance === 'persona' ? [nombre] : alcance === 'equipo' ? equipos[nombre] : Object.keys(P);
  const G = alcance === 'general' ? grupo(null) : grupo(nombres), titulo = alcance === 'equipo' ? `Equipo ${nombre}` : 'Cumplimiento del equipo';
  const filas = nombres.map(p => { const v = P[p], [s, pr] = Object.values(v.carga), ph = pct(v.ht, v.lab), d = v.ind.doc;
    return `<tr><td><b>${e(p)}</b></td><td class="n">${s.trab} / ${s.asig}</td><td class="n">${pr.trab} / ${pr.asig}</td><td class="n">${v.ind.n}</td><td class="n" style="color:${color(d)};font-weight:700">● ${d == null ? 'N/D' : d + '%'}</td>` +
      `<td class="n" style="color:${color(ph)};font-weight:700">${dec(v.ht)} / ${dec(v.lab)} h</td><td class="n">${v.quietos}</td></tr>`; }).join('');
  const decisiones = [`Cuentas personales para todos: hoy ${dec(X.sinId)} h no se pueden atribuir.`, X.auto ? `Ocultar ${X.auto} textos internos visibles en tickets de clientes.` : null,
    X.claves ? `Retirar y cambiar posibles claves escritas en ${X.claves} tickets.` : null, 'Depurar la cartera sin movimiento y ratificar metas, fecha comprometida y responsable.'].filter(Boolean);
  const portada = pagina('Informe ' + per.tipo + ' de gerencia', 'CONFIDENCIAL · GERENCIA',
    `${cabeza(titulo, 'Frente al modelo de gestión de metas e indicadores')}<div class="area">${e(C.area)} · ${e(autor)}</div>` +
    `<div class="k"><div><b>${G.cerrados}</b>tickets cerrados</div><div><b>${dec(G.ident)} h</b>registradas a su nombre</div><div><b>${dec(G.lab)} h</b>de jornada</div><div><b>${G.personas}</b>personas con actividad</div><div><b>${G.pendientes}</b>pendientes abiertos</div></div>` +
    `<h3>Asignados frente a trabajados</h3>${tortas(G.carga)}<h3>Documentación, horas y cierres</h3>${panel({ ind: G.ind, hs: G.hs, jor: G.jor, ht: G.ident, lab: G.lab, sem: G.sem }, X, per)}<div>${vsMeta(metas(C, G.ind))}</div>` +
    `<h3>Todavía sin medir (modelo de metas)</h3><table><tr><th>Indicador</th><th>Qué falta capturar</th></tr><tr><td>Cumplimiento de metas (logradas / ratificadas)</td><td>Metas ratificadas.</td></tr>` +
    `<tr><td>Calidad en primera validación y puntualidad</td><td>Aceptación y fecha comprometida.</td></tr><tr><td>Bloqueos y disciplina operativa</td><td>Registro de bloqueos y reunión diaria.</td></tr></table>` +
    `<div class="apu"><b>Decisiones que se piden a la Gerencia</b><ol>${decisiones.map(x => `<li>${x}</li>`).join('')}</ol></div>`);
  const resumen = pagina('Resumen por persona', 'CONFIDENCIAL · GERENCIA', `${cabeza('Resumen por persona', 'Orden alfabético; no es un ranking ni considera complejidad')}` +
    `<table><tr><th>Colaborador</th><th class="n">Soporte trab./asig.</th><th class="n">Proyectos trab./asig.</th><th class="n">Cerrados</th><th class="n">Documentación</th><th class="n">Horas / jornada</th><th class="n">Sin mov.</th></tr>${filas}</table><div class="nota">${nota}</div>`);
  const final = pagina('Sesgos, límites y mejora continua', 'CONFIDENCIAL · GERENCIA', `${cabeza('Sesgos, límites y mejora continua', 'Leer antes de decidir sobre una persona')}` +
    `<table><tr><th>Sesgo o límite</th><th>Qué hacer</th></tr>${SESGOS.map(([a, b]) => `<tr><td><b>${a}</b></td><td>${b}</td></tr>`).join('')}</table>` +
    `<h3>Rutina de gestión</h3><ul><li><b>Lunes:</b> ratificar 3 resultados por persona, con fecha y evidencia.</li><li><b>Diario, 15 min:</b> avances, bloqueos y decisiones.</li><li><b>Sábado:</b> revisar este informe; acordar una sola mejora por persona.</li><li><b>Día 01:</b> tendencia del mes, reconocimiento de buenos aportes y ajuste de metas.</li></ul>` +
    `<h3>Transformación con IA</h3><ul><li>Plantillas de acuse y cierre; clasificación automática siempre como nota interna.</li><li>La IA redacta el resumen de solución y la persona lo aprueba.</li><li>Recordatorio diario de tickets sin horas, sin fecha o sin movimiento.</li></ul>` +
    `<div class="firmas"><div>${e(C.autor || autor)}<br>${e(C.cargo || '')}</div><div>Dirección</div></div>${cierre}`);

  let cuerpo;
  if (!gerencia) cuerpo = nombres.map(p => hoja(p, P[p])).join('');
  else if (alcance === 'persona') cuerpo = ficha(nombre, P[nombre]);
  else cuerpo = portada + resumen + nombres.map(p => ficha(p, P[p])).join('') + final;
  return `<!doctype html><html lang="es"><meta charset="utf-8"><title>${e(TITULO)} · ${e(per.nombre)}</title><link href="https://fonts.googleapis.com/css2?family=Poppins:wght@600;700&family=Inter:wght@400;600;700&display=swap" rel="stylesheet"><style>${CSS}</style><body>${cuerpo}</body></html>`;
}

// ── Descarga de Jira (solo lectura) ─────────────────────────────────────────
const adf = n => (!n ? '' : typeof n === 'string' ? n : n.type === 'text' ? n.text : n.type === 'hardBreak' ? '\n' : (n.content || []).map(adf).join('') + (['paragraph', 'heading', 'listItem'].includes(n.type) ? '\n' : ''));
const media = n => (!n ? 0 : (/^media/.test(n.type || '') ? 1 : 0) + (n.content || []).reduce((s, c) => s + media(c), 0));
const CLAVES = /(contrase\w*|password|clave|\bpass)\s*[:=]\s*\S+/i;

async function descargar({ desde, hasta, fetchJira, extraFields, jira, progreso }) {
  const sig = iso(D(hasta) + DIA), x = await extraFields();
  const cf = [x.analista, x.developer, x.empresa].filter(Boolean);
  if (!x.developer && !x.analista) throw new Error('No encuentro en Jira los campos Developer_técnico ni Analista_funcional. Revise los nombres de los campos.');
  const lista = (f, id) => { const v = id ? f[id] : null; return Array.isArray(v) ? v.map(String) : v ? [String(v.value || v)] : []; };
  const hijos = async (i, campo, clave) => { const c = i.fields[campo] || { total: 0 }, xs = c[clave] || []; return c.total > xs.length ? (await jira(`/rest/api/3/issue/${i.key}/${campo}?maxResults=200`))[clave] : xs; };
  const base = i => ({ k: i.key, res: i.fields.resolutiondate, cre: i.fields.created, upd: (i.fields.updated || '').slice(0, 10), pri: i.fields.priority?.name, an: lista(i.fields, x.analista), dev: lista(i.fields, x.developer)[0] || null });
  progreso('Leyendo los tickets cerrados del período…');
  const done = new Set((await jira('/rest/api/3/status')).filter(s => s.statusCategory?.key === 'done').map(s => s.id));
  const cerrados = await fetchJira(`resolutiondate >= "${desde}" AND resolutiondate < "${sig}"`,
    ['status', 'resolutiondate', 'created', 'updated', 'priority', 'description', 'comment', 'worklog', 'attachment', 'reporter', ...cf]);
  const nov = [], reab = []; let n = 0;
  const lote = async i => {
    const f = i.fields, desc = adf(f.description).trim(), com = (await hijos(i, 'comment', 'comments')).map(c => ({ t: c.author?.accountType, pub: c.jsdPublic !== false, text: adf(c.body).trim() }));
    const wls = (await hijos(i, 'worklog', 'worklogs')).map(w => ({ s: w.timeSpentSeconds, text: adf(w.comment).trim() }));
    const h = await jira(`/rest/api/3/issue/${i.key}/changelog?maxResults=100`);
    if (h.values.some(v => v.items.some(t => t.field === 'status' && done.has(t.from) && !done.has(t.to)))) reab.push(i.key);
    nov.push({ ...base(i), rep: f.reporter?.accountType, dl: desc.length, img: media(f.description) + (f.attachment || []).length, clave: CLAVES.test(desc + ' ' + com.map(c => c.text).join(' ')),
      com: com.map(c => ({ t: c.t, pub: c.pub, len: c.text.length, p: c.text.slice(0, 40) })), wl: wls.map(w => ({ s: w.s, len: w.text.length })) });
    if (++n % 25 === 0) progreso(`Tickets cerrados leídos: ${n} de ${cerrados.length}…`);
  };
  for (let i = 0; i < cerrados.length; i += 4) await Promise.all(cerrados.slice(i, i + 4).map(lote)); // 4 en paralelo: rápido sin saturar Jira
  progreso('Leyendo los registros de tiempo…');
  const wl = [];
  for (const i of await fetchJira(`worklogDate >= "${desde}" AND worklogDate < "${sig}"`, ['worklog']))
    for (const w of await hijos(i, 'worklog', 'worklogs')) if (w.started >= desde && w.started < sig) wl.push({ k: i.key, a: w.author?.displayName, s: w.timeSpentSeconds, d: w.started.slice(0, 10), x: adf(w.comment).trim().slice(-20) });
  progreso('Leyendo los pendientes…');
  const open = (await fetchJira(`created < "${sig}" AND ((resolution is EMPTY AND statusCategory != Done) OR resolutiondate >= "${sig}")`, ['status', 'created', 'updated', 'priority', ...cf])).map(base);
  return { nov, open, wl, reab, campos: { analista: !!x.analista, developer: !!x.developer, empresa: !!x.empresa } };
}

// ── Rutas ───────────────────────────────────────────────────────────────────
module.exports = function informe({ db, fetchJira, extraFields }) {
  const r = express.Router(), q = (s, p) => db().query(s, p);
  const jira = async path => {
    const { JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN } = process.env; if (!JIRA_SITE || !JIRA_EMAIL || !JIRA_API_TOKEN) throw new Error('Configure Jira en Configuración.');
    const x = await fetch(`https://${String(JIRA_SITE).replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}${path}`, { headers: { Authorization: 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64'), Accept: 'application/json' } });
    if (!x.ok) throw new Error(`Jira respondió ${x.status} en ${path.split('?')[0]}`); return x.json();
  };
  const cargarConfig = async () => ({ ...POR_DEFECTO, ...((await q('SELECT config FROM inf_config WHERE id=1')).rows[0]?.config || {}) });
  const lim = (v, tipo) => (Array.isArray(v) ? v : tipo === 'obj' && v && typeof v === 'object' ? v : tipo === 'obj' ? {} : []);

  r.get('/api/informe/config', exigir('informe_colaborador'), async (_q, res) => res.json(await cargarConfig()));
  r.put('/api/informe/config', exigir('informe_gerencia'), async (req, res) => {
    const b = req.body || {}, c = { ...POR_DEFECTO };
    for (const k of Object.keys(POR_DEFECTO)) if (k in b) c[k] = typeof POR_DEFECTO[k] === 'number' ? Number(b[k]) : b[k];
    for (const k of ['feriados', 'personal', 'excluir', 'cuentas_compartidas', 'con_cuenta']) c[k] = lim(c[k]).map(String);
    for (const k of ['horas_persona', 'ausencias', 'transferir', 'alias', 'firmas', 'equipos', 'ia']) c[k] = lim(c[k], 'obj');
    if (!(c.horas_dia > 0 && c.horas_dia <= 12 && c.sla_dias > 0)) return res.status(400).json({ error: 'Jornada (1–12 h) y plazo de cierre deben ser números válidos.' });
    await q(`INSERT INTO inf_config (id, config) VALUES (1,$1) ON CONFLICT (id) DO UPDATE SET config=$1, actualizado=now()`, [c]);
    res.json({ ok: true });
  });

  const rango = req => { const p = periodo({ tipo: req.query.tipo || req.body?.tipo, mes: req.query.mes || req.body?.mes, fecha: req.query.fecha || req.body?.fecha }); return p; };
  const estado = async per => (await q(`SELECT estado, progreso, generado, por, (datos->'campos') AS campos FROM inf_datos WHERE desde=$1 AND hasta=$2`, [per.ini, per.fin])).rows[0] || null;
  r.get('/api/informe/datos', exigir('informe_colaborador'), async (req, res, next) => { try { const per = rango(req); res.json({ periodo: per, ...(await estado(per)) || { estado: 'sin_datos' } }); } catch (err) { next(err); } });
  r.post('/api/informe/datos', exigir('informe_colaborador'), async (req, res, next) => {
    try {
      const per = rango(req), ya = await estado(per);
      if (ya?.estado === 'en_curso' && Date.now() - new Date(ya.generado) < 20 * 60 * 1000) return res.status(409).json({ error: 'Ya se está descargando este período.' });
      await q(`INSERT INTO inf_datos (desde, hasta, estado, progreso, datos, generado, por) VALUES ($1,$2,'en_curso','Iniciando…',NULL,now(),$3)
        ON CONFLICT (desde, hasta) DO UPDATE SET estado='en_curso', progreso='Iniciando…', generado=now(), por=$3`, [per.ini, per.fin, req.user.email]);
      res.json({ ok: true, periodo: per });
      const progreso = t => q('UPDATE inf_datos SET progreso=$3 WHERE desde=$1 AND hasta=$2', [per.ini, per.fin, t]).catch(() => {});
      descargar({ desde: per.ini, hasta: per.fin, fetchJira, extraFields, jira, progreso })
        .then(d => q(`UPDATE inf_datos SET estado='listo', progreso=$3, datos=$4, generado=now() WHERE desde=$1 AND hasta=$2`, [per.ini, per.fin, `Listo: ${d.nov.length} tickets cerrados, ${d.wl.length} registros de tiempo.`, JSON.stringify(d)]))
        .catch(err => { console.error('[informe]', err.message); return q(`UPDATE inf_datos SET estado='error', progreso=$3 WHERE desde=$1 AND hasta=$2`, [per.ini, per.fin, String(err.message).slice(0, 300)]); });
    } catch (err) { next(err); }
  });

  const preparar = async req => {
    const per = rango(req), fila = (await q('SELECT estado, datos FROM inf_datos WHERE desde=$1 AND hasta=$2', [per.ini, per.fin])).rows[0];
    if (fila?.estado !== 'listo') throw Object.assign(new Error('Primero descargue los datos de Jira de este período.'), { status: 409 });
    const C = await cargarConfig(); return { per, C, ...calcular(C, fila.datos, per) };
  };
  r.get('/api/informe/personas', exigir('informe_colaborador'), async (req, res, next) => {
    try { const { P, equipos } = await preparar(req); res.json({ personas: Object.keys(P), equipos: Object.fromEntries(Object.entries(equipos).map(([k, v]) => [k, v.length])) }); } catch (err) { next(err); }
  });

  let logoDefecto = null;
  r.get('/api/informe/vista', exigir('informe_colaborador'), async (req, res, next) => {
    try {
      const version = req.query.version === 'gerencia' ? 'gerencia' : 'colaborador', alcance = ['general', 'equipo', 'persona'].includes(req.query.alcance) ? req.query.alcance : 'general';
      if (version === 'gerencia' && !puede(req.user.rol, 'informe_gerencia')) return res.status(403).json({ error: 'La versión de gerencia es solo para gerencia y dirección.' });
      const X = await preparar(req), nombre = String(req.query.nombre || '');
      if (alcance === 'persona' && !X.P[nombre]) return res.status(404).json({ error: 'Esa persona no figura en el período.' });
      if (alcance === 'equipo' && !X.equipos[nombre]) return res.status(404).json({ error: 'Ese equipo no existe en el período.' });
      const emp = (await q('SELECT nombre, nombre_corto, logo, gerente, gerente_cargo FROM empresa WHERE id=1')).rows[0] || {};
      const logo = emp.logo || (logoDefecto ||= 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'public', 'logo.png')).toString('base64'));
      const C = { ...X.C, autor: X.C.autor || emp.gerente || '', cargo: X.C.cargo || emp.gerente_cargo || '' };
      const autor = `Creado por ${C.autor || 'Gerencia'}${C.cargo ? ', ' + C.cargo : ''}`;
      res.set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'no-store')
        .send(documento({ C, per: X.per, X: X.ctx, P: X.P, equipos: X.equipos, grupo: X.grupo, alcance, nombre, version, marca: emp.nombre_corto || emp.nombre || 'la empresa', logo, autor, emision: new Date().toLocaleDateString('es-DO') }));
    } catch (err) { next(err); }
  });
  r.use('/api/informe', (err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  return r;
};
module.exports.calcular = calcular;
module.exports.periodo = periodo;
module.exports.tramos = tramos;
module.exports.documento = documento;
module.exports.POR_DEFECTO = POR_DEFECTO;
module.exports.descargar = descargar;
