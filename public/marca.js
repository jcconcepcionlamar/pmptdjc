// Marca configurable: rellena nombre (.bEmp), logo (.logoEmp) y título con los datos de /api/empresa (pública).
// window.MARCA queda con el nombre corto; window.marcaLista es la promesa para quien lo necesite antes de usarlo.
window.MARCA = 'Command Center';
window.marcaLista = fetch('api/empresa').then(r => r.json()).then(e => {
  window.EMPRESA_DATOS = e;
  const n = e.nombre_corto || e.nombre || window.MARCA; window.MARCA = n;
  document.querySelectorAll('.bEmp').forEach(x => x.textContent = n);
  document.querySelectorAll('.bRazon').forEach(x => x.textContent = e.nombre || n);
  if (e.logo) document.querySelectorAll('img.logoEmp').forEach(i => { i.src = e.logo; i.alt = n; });
  document.title = document.title.replace('{marca}', n);
  return e;
}).catch(() => ({}));
