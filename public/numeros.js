// Alinea a la derecha las columnas numéricas (cantidades, porcentajes, horas, montos) de todas las tablas, encabezado incluido.
(() => {
  const NUM = /^[-+−]?\s*(RD\$|US\$|\$|€)?\s*\d[\d.,\s]*\s*(%|h|hrs?|d|min|días?|dias?)?$/i, VACIO = /^(|[—–-])$/;
  const st = document.createElement('style'); st.textContent = 'th.num,td.num{text-align:right!important;font-variant-numeric:tabular-nums}'; document.head.append(st);
  function tabla(t) {
    const filas = [...t.rows].filter(r => r.parentElement.tagName !== 'THEAD' && ![...r.cells].some(c => c.tagName === 'TH' && r.cells.length === 1)).slice(0, 300);
    const cols = Math.max(0, ...filas.map(r => r.cells.length)), enc = t.tHead?.rows[0] || [...t.rows].find(r => r.cells[0]?.tagName === 'TH');
    for (let i = 0; i < cols; i++) {
      const celdas = filas.map(r => r.cells[i]).filter(Boolean).filter(c => c.colSpan === 1 && !c.querySelector('input,select,button'));
      const textos = celdas.map(c => c.textContent.trim()), con = textos.filter(x => !VACIO.test(x));
      const num = con.length > 0 && con.every(x => NUM.test(x)); // todas las filas con valor son numéricas
      celdas.forEach(c => c.classList.toggle('num', num));
      const h = enc?.cells?.[i]; if (h && h.colSpan === 1) h.classList.toggle('num', num);
    }
  }
  let pendiente = false;
  const todo = () => { pendiente = false; document.querySelectorAll('table').forEach(tabla); };
  const programar = () => { if (!pendiente) { pendiente = true; requestAnimationFrame(todo); } };
  new MutationObserver(m => { if (m.some(x => x.target.closest && x.target.closest('table') || x.target.tagName === 'TABLE' || x.addedNodes.length)) programar(); }).observe(document.body, { childList: true, subtree: true });
  programar();
})();
