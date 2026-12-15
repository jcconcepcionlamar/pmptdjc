// Autoprueba: node test/informe.test.js
const assert = require('assert');
const I = require('../informe');
const C = { ...I.POR_DEFECTO, feriados: ['2026-11-09'], alias: { ana: 'Ana' }, firmas: { mm: 'Ana' }, cuentas_compartidas: ['Soporte'], ausencias: { Ana: ['2026-11-10'] } };
const per = I.periodo({ tipo: 'mensual', mes: '2026-11' });
assert.deepStrictEqual([per.id, per.ini, per.fin], ['2026-11', '2026-11-01', '2026-11-30']);
assert.strictEqual(I.periodo({ tipo: 'semanal', fecha: '2026-12-12' }).id, 'semana 2026-12-07');
assert.strictEqual(I.tramos(per, new Set(C.feriados)).length, 5);          // 1 de noviembre es domingo: se une a la primera semana
assert.strictEqual(I.tramos(I.periodo({ tipo: 'semanal', fecha: '2026-12-12' }), new Set()).length, 5);
assert.throws(() => I.periodo({ tipo: 'mensual', mes: 'x' }), /AAAA-MM/);

const base = { dev: 'ana', an: ['ana'], cre: '2026-11-02T10:00:00', upd: '2026-11-04', wl: [] };
const D = { nov: [{ ...base, k: 'PSA-1', res: '2026-11-04T10:00:00', img: 1, dl: 200, rep: 'customer', com: [{ t: 'atlassian', pub: true, len: 30, p: 'Listo' }] }],
  open: [{ ...base, k: 'PIB-2', res: null }, { ...base, k: 'PIB-3', res: null, upd: '2026-01-01' }], reab: [],
  wl: [{ k: 'PIB-2', a: 'Soporte', s: 7200, d: '2026-11-03', x: 'trabajo MM.' }, { k: 'A-3', a: 'Soporte', s: 3600, d: '2026-11-30', x: 'sin firma aquí' }] };
const X = I.calcular(C, D, per), a = X.P.Ana, [sop, pro] = Object.values(a.carga);
assert.strictEqual(a.ht, 2); assert.strictEqual(X.ctx.sinId, 1); assert.strictEqual(a.lab, 152);       // 19 días × 8 h con su ausencia
assert.deepStrictEqual([sop.asig, sop.trab, pro.asig, pro.trab, pro.quietos], [1, 1, 2, 1, 1]);          // PSA frente a proyectos
const g = X.grupo(null); assert.strictEqual(g.ind.doc, 50); assert.strictEqual(g.ind.fb, 100); assert.strictEqual(g.ind.med, 2);

// Exclusión y traspaso: los tickets pasan a otra persona y las horas se quedan con quien las registró
const Y = I.calcular({ ...C, transferir: { Ana: 'Bea' }, excluir: ['Ana'] }, JSON.parse(JSON.stringify(D)), per);
assert.deepStrictEqual(Object.keys(Y.P), ['Bea']); assert.strictEqual(Y.P.Bea.ind.n, 1); assert.strictEqual(Y.P.Bea.ht, 0);

// Documento: título, eslogan, confidencialidad, pasteles, semáforo, termómetro y versión sin observaciones de IA
const html = (version, nombre) => I.documento({ C: { ...C, eslogan: '¡Tu mejor aliado!', autor: 'JC', cargo: 'Gerente', ia: { Ana: ['Hizo X', 'Fuerte', ['Mejorar'], 'Meta'] }, ia_periodo: '2026-11' },
  per, X: X.ctx, P: X.P, equipos: X.equipos, grupo: X.grupo, alcance: nombre ? 'persona' : 'general', nombre, version, marca: 'BPSTEC', logo: '', autor: 'Creado por JC', emision: '01/12/2026' });
const hoja = html('colaborador', 'Ana'), ger = html('gerencia');
for (const h of [hoja, ger]) for (const t of ['Desempeño, productividad = resultado', '¡Tu mejor aliado!', 'CONFIDENCIAL', 'Ley 172-13', 'Alma 37:6', 'Soporte y servicios (PSA)', 'Proyectos (otros tableros)', 'conic-gradient', 'Documentación', 'jornada'])
  assert.ok(h.includes(t), 'falta: ' + t);
assert.ok(!hoja.includes('Hizo X') && !hoja.includes('Observación del análisis'), 'la hoja del colaborador no lleva observaciones');
assert.ok(ger.includes('Hizo X') && ger.includes('Sesgos, límites'));
assert.strictEqual((hoja.match(/class="pagina"/g) || []).length, 1);
assert.ok(!html('gerencia', 'Ana').includes('Sesgos, límites'), 'la ficha individual es una sola página');
console.log('informe: pruebas OK');
