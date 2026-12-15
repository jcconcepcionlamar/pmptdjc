// Autoprueba: node test/permisos.test.js
const assert = require('assert');
const P = require('../permisos');
assert.ok(P.permisosDe('admin').length === Object.keys(P.PERMISOS).length);
assert.deepStrictEqual(P.permisosDe('consulta'), ['tablero']);
assert.ok(!P.puede('consulta', 'ia') && !P.puede('consulta', 'exportar') && !P.puede('consulta', 'informe_colaborador'));
assert.ok(!P.puede('lider', 'informe_gerencia') && P.puede('lider', 'informe_colaborador') && P.puede('lider', 'sync'));
assert.ok(!P.puede('gerencia', 'configuracion') && P.puede('admin', 'configuracion'));
assert.deepStrictEqual(P.permisosDe('facturacion'), ['cotizaciones']);
assert.strictEqual(P.inicio('facturacion'), '/cotizaciones.html');
assert.strictEqual(P.inicio('consulta'), '/');
assert.ok(!P.puede('rol-inventado', 'tablero'));
console.log('permisos: pruebas OK');
