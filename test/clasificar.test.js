const assert = require('assert');
const K = require('../clasificar');
const f = (resumen, clasificacion, tipo = 'Tarea') => ({ resumen, clasificacion, tipo, proyecto_clave: 'PSA' });
const m = K.entrenar([...Array(30)].flatMap((_, i) => [f('Error al facturar el comprobante ' + i, 'Error del sistema'), f('Crear usuario nuevo del sistema ' + i, 'Creación de usuario')]));
assert.strictEqual(K.predecir(m, f('Error facturar comprobante', null)).clase, 'Error del sistema');
assert.strictEqual(K.predecir(m, f('Crear usuario', null)).clase, 'Creación de usuario');
assert(K.predecir(m, f('Error facturar comprobante', null)).confianza >= K.UMBRAL);
// prioridad sugerida: por clasificación y por palabras del resumen; Normal no se sugiere
assert.deepStrictEqual(K.prioridadDe({ resumen: 'Servidor caído', clasificacion: 'Otros' }), { prioridad: 'Muy Alta', motivo: 'Servicio detenido (palabras del resumen)' });
assert.strictEqual(K.prioridadDe({ resumen: 'Reunión', clasificacion: 'Seguimiento' }).prioridad, 'Baja');
assert.strictEqual(K.prioridadDe({ resumen: 'Cambiar un reporte', clasificacion: 'Error del sistema' }), null);
assert.strictEqual(K.prioridadDe({ resumen: 'URGENTE: el sistema no carga', clasificacion: null, clasif_inferida: null }).prioridad, 'Alta');
console.log('clasificar: pruebas OK');
