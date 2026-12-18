// Menú común de las páginas internas: mismas opciones y mismo orden en todas; la página actual queda marcada.
// Cada opción lleva data-perm: acceso.js oculta las que el rol no puede usar.
(() => {
  const ITEMS = [['/', 'Tablero', 'tablero'], ['soporte.html', 'Soporte', 'soporte'], ['reunion.html', 'Reunión diaria', 'informe_colaborador'], ['informe.html', 'Productividad', 'informe_colaborador'],
    ['desempeno.html', 'Desempeño', 'desempeno'], ['cotizaciones.html', 'Cotizaciones', 'cotizaciones']];
  document.addEventListener('DOMContentLoaded', () => {
    const top = document.querySelector('.top'); if (!top) return;
    const actual = location.pathname.split('/').pop() || '/';
    top.querySelectorAll(':scope > a').forEach(a => { const h = a.getAttribute('href') || ''; if (ITEMS.some(i => i[0] === h)) a.remove(); });
    const links = ITEMS.map(([h, t, p]) => { const a = document.createElement('a'); a.href = h; a.textContent = t; a.dataset.perm = p; if (h === actual || (h === '/' && actual === 'index.html')) a.setAttribute('aria-current', 'page'); return a; });
    const sp = top.querySelector('.sp'); sp ? sp.after(...links) : top.append(...links);
  });
})();
