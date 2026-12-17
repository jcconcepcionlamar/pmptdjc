// Qué puede hacer cada rol. El servidor lo aplica en cada ruta y la interfaz solo oculta lo que no corresponde.
//   admin       todo
//   gerencia    operación, informes de desempeño, usuarios, marca y cotizaciones
//   direccion   consulta ejecutiva: tablero, soporte, cotizaciones, informes de desempeño
//   lider       su operación: tablero, soporte, IA, sincronizar, cotizaciones y hojas de colaborador
//   facturacion solo cotizaciones y facturación
//   consulta    solo ve el tablero
const PERMISOS = {
  tablero: ['gerencia', 'direccion', 'lider', 'consulta'],
  soporte: ['gerencia', 'direccion', 'lider'],
  cotizaciones: ['gerencia', 'direccion', 'lider', 'facturacion'],
  desempeno: ['gerencia', 'direccion'],            // módulo de evaluación v1.0 (confidencial)
  informe_gerencia: ['gerencia', 'direccion'],     // informe general o por equipo, con observaciones
  informe_colaborador: ['gerencia', 'direccion', 'lider'], // hoja personal, sin observaciones del analista
  ia: ['gerencia', 'lider'],
  sync: ['gerencia', 'lider'],
  exportar: ['gerencia', 'direccion'],             // PDF, Excel y envío por correo del tablero
  usuarios: ['gerencia'],
  configuracion: [],                               // solo admin
};
const puede = (rol, permiso) => rol === 'admin' || (PERMISOS[permiso] || []).includes(rol);
const permisosDe = rol => Object.keys(PERMISOS).filter(p => puede(rol, p));
const PAGINAS = { '/': 'tablero', '/index.html': 'tablero', '/soporte.html': 'soporte', '/cotizaciones.html': 'cotizaciones', '/desempeno.html': 'desempeno',
  '/informe.html': 'informe_colaborador', '/reunion.html': 'informe_colaborador' };
// Página de inicio de cada rol cuando no puede ver el tablero
const inicio = rol => (puede(rol, 'tablero') ? '/' : puede(rol, 'cotizaciones') ? '/cotizaciones.html' : '/login.html');
// Middleware: exige un permiso para una ruta
const exigir = permiso => (req, res, next) => req.user && puede(req.user.rol, permiso) ? next() : res.status(403).json({ error: 'Su rol no tiene acceso a esta opción.' });

module.exports = { PERMISOS, puede, permisosDe, PAGINAS, inicio, exigir };
