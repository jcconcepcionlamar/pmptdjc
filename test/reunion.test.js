const assert = require('assert');
const R = require('../reunion');
const p = { nombre: 'Kelvin Adames', alias: ['Kelvin'] };
assert(R.esDe({ developer: 'Kelvin', analista: null }, R.nombres(p)));
assert(!R.esDe({ developer: 'KelvinMorel', analista: 'Kelvinmorel' }, R.nombres(p)));
assert(R.esDe({ developer: null, analista: 'Laura, Kelvin' }, R.nombres(p)));
const t = (clave, estado, prioridad = 'Normal') => ({ clave, estado, prioridad, resumen: '<b>x</b>', actualizada: '2026-01-01', developer: 'Kelvin' });
const abiertos = [t('A-1', 'Backlog'), t('A-2', 'En curso'), t('A-3', 'En QA'), t('A-4', 'Blocked'), t('A-5', 'En curso', 'Muy Alta')];
assert.deepStrictEqual(R.top3(abiertos).map(x => x.clave), ['A-3', 'A-4', 'A-5']);
assert.strictEqual(R.resumen(p, abiertos, null, null, { claves: ['PSA'] }).mios.length, 0);
assert.strictEqual(R.resumen(p, abiertos, null, null).mios.length, 4, 'sin Backlog');
const html = R.documento({ C: R.POR_DEFECTO, fecha: '2026-12-18', ayer: '2026-12-17', datosAl: 'N/D', equipos: R.POR_DEFECTO.equipos, doc: 'paquete', persona: '', abiertos, cerradas: null, semana: null,
  planes: [{ ...R.POR_DEFECTO.planes[0], tareas: null }], logo: '', autor: 'x', marca: 'BPSTEC' });
assert(!html.includes('<b>x</b>') && html.includes('N/D') && html.includes('Hoja 1/14'), 'hojas y escape');
const hoy = R.ahoraRD(new Date('2026-12-18T11:05:00Z')); // viernes 07:05 en Santo Domingo
assert.deepStrictEqual(hoy, { fecha: '2026-12-18', min: 425, dia: 5 });
const envio = { activo: true, hora: '07:00', dias: [5] };
assert(R.toca(envio, hoy));
assert(!R.toca({ ...envio, activo: false }, hoy) && !R.toca({ ...envio, dias: [1] }, hoy) && !R.toca({ ...envio, hora: '05:00' }, hoy) && !R.toca({ ...envio, hora: '08:00' }, hoy));
console.log('reunion: pruebas OK');
