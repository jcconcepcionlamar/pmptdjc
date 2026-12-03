// Autoprueba: node test/desempeno.test.js
const assert = require('assert');
const { evaluar } = require('../desempeno');
const emp = { jira_id: 'a1', jornada_h: 8 };
const t = (clave, creada, resuelta, vence, extra = {}) => ({ clave, asignado_id: 'a1', creada, resuelta, vence, puntos: 3, con_descripcion: true, ...extra });
const r = evaluar({ emp, desde: '2026-09-01', hasta: '2026-09-04', feriados: new Set(['2026-09-03']), ausencias: [],
  tickets: [t('A-1', '2026-08-30T12:00:00Z', '2026-09-02T15:00:00Z', '2026-09-03'), t('A-2', '2026-08-30T12:00:00Z', '2026-09-04T15:00:00Z', '2026-09-03'),
            t('A-3', '2026-08-30T12:00:00Z', null, '2026-09-02'), t('B-1', '2026-08-30T12:00:00Z', '2026-09-02T15:00:00Z', null, { asignado_id: 'otro' })],
  worklogs: [{ clave: 'A-1', autor_id: 'a1', inicio: '2026-09-01T14:00:00Z', creado: '2026-09-01T20:00:00Z', segundos: 8 * 3600 },
             { clave: 'A-2', autor_id: 'a1', inicio: '2026-09-02T14:00:00Z', creado: '2026-09-05T14:00:00Z', segundos: 4 * 3600 }] });
const k = r.kpis;
assert.strictEqual(k.dias_laborables, 3);       // 1, 2 y 4 sep (3 = feriado)
assert.strictEqual(k.resueltos, 2);
assert.strictEqual(k.vencidos_abiertos, 1);
assert.strictEqual(k.plazos, 50);               // A-1 a tiempo, A-2 tarde
assert.strictEqual(k.horas, 12);
assert.strictEqual(k.cobertura, 50);            // 12 / 24
assert.strictEqual(k.oportunidad, 50);          // segundo registro tardío
assert.strictEqual(k.cumplimiento, 66.7);
assert.strictEqual(r.dimensiones.valor, null);  // sin evidencia no se inventa
assert.strictEqual(r.cobertura_pesos, 65);
assert.ok(r.puntuacion != null && r.interpretacion);
const vacio = evaluar({ emp, desde: '2026-09-05', hasta: '2026-09-06', feriados: new Set(), ausencias: [], tickets: [], worklogs: [] });
assert.strictEqual(vacio.kpis.cobertura, null); // denominador 0 = no aplicable
assert.strictEqual(vacio.puntuacion, null);
console.log('desempeno: OK');
