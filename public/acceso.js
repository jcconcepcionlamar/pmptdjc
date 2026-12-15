// Muestra solo lo que el rol del usuario puede usar: cualquier elemento con data-perm="permiso" se oculta si no corresponde.
// Los permisos vienen de /api/auth/yo (ver permisos.js); el servidor vuelve a validarlos en cada ruta.
(async () => {
  const st = document.createElement('style'); st.textContent = '.sin-permiso{display:none!important}'; document.head.append(st);
  try {
    const r = await fetch('api/auth/yo'); if (!r.ok) return;
    const yo = await r.json(), ok = p => yo.rol === 'admin' || (yo.permisos || []).includes(p);
    const aplicar = () => document.querySelectorAll('[data-perm]').forEach(el => el.classList.toggle('sin-permiso', !ok(el.dataset.perm)));
    window.acceso = { yo, ok, aplicar }; aplicar();
    new MutationObserver(aplicar).observe(document.body, { childList: true, subtree: true });
    document.dispatchEvent(new Event('acceso-listo'));
  } catch (_) { /* sin sesión: la página redirige al ingreso */ }
})();
