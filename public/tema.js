// Tema de color: botón 🎨 en la esquina inferior izquierda de todas las páginas. Se guarda en este navegador.
(() => {
  const CLAVE = 'ccTema', TEMAS = [['Verde (original)', null], ['Azul', 212], ['Turquesa', 185], ['Violeta', 265], ['Naranja', 28], ['Rojo', 350]];
  const hue = hex => { const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255, m = Math.max(r, g, b), d = m - Math.min(r, g, b);
    if (!d) return 152; const h = m === r ? ((g - b) / d) % 6 : m === g ? (b - r) / d + 2 : (r - g) / d + 4; return Math.round((h * 60 + 360) % 360); };
  const hsl = (h, s, l) => `hsl(${h} ${s}% ${l}%)`;
  function aplicar(h) {
    const r = document.documentElement.style;
    const vars = h == null ? {} : { '--bg': hsl(h, 70, 5), '--surface': hsl(h, 55, 9), '--surface2': hsl(h, 50, 12), '--border': hsl(h, 45, 18), '--border2': hsl(h, 40, 29),
      '--vima': hsl(h, 60, 28), '--mint': hsl(h, 55, 69), '--mint-dim': `hsl(${h} 55% 69% / .12)`, '--muted': hsl(h, 20, 64), '--dim': hsl(h, 18, 44), '--text': hsl(h, 40, 94),
      '--green': hsl(h, 60, 28), '--dark': hsl(h, 55, 16), '--soft': hsl(h, 30, 93), '--line': hsl(h, 20, 90) };
    ['--bg', '--surface', '--surface2', '--border', '--border2', '--vima', '--mint', '--mint-dim', '--muted', '--dim', '--text', '--green', '--dark', '--soft', '--line'].forEach(k => (k in vars ? r.setProperty(k, vars[k]) : r.removeProperty(k)));
  }
  const guardado = () => { try { const v = localStorage.getItem(CLAVE); return v === null || v === 'null' ? null : Number(v); } catch (_) { return null; } };
  const guardar = h => { try { localStorage.setItem(CLAVE, String(h)); } catch (_) { /* navegador sin almacenamiento */ } aplicar(h); };
  aplicar(guardado());
  addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent = '#temaBtn{position:fixed;left:12px;bottom:12px;z-index:90;width:38px;height:38px;border-radius:50%;border:1px solid #fff5;background:#0008;color:#fff;font-size:18px;cursor:pointer}' +
      '#temaPop{position:fixed;left:12px;bottom:58px;z-index:90;background:#fff;color:#203c39;border:1px solid #ccd;border-radius:12px;padding:10px;box-shadow:0 8px 30px #0006;display:none;width:210px;font:13px Outfit,Arial,sans-serif}' +
      '#temaPop b{display:block;margin-bottom:6px}#temaPop .sw{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}#temaPop button.c{width:28px;height:28px;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 1px #889;cursor:pointer}' +
      '#temaPop label{display:flex;align-items:center;gap:8px;font-size:12px}#temaPop input[type=color]{width:38px;height:28px;padding:0;border:0;background:none}@media print{#temaBtn,#temaPop{display:none}}';
    document.head.append(st);
    const b = document.createElement('button'); b.id = 'temaBtn'; b.type = 'button'; b.title = 'Cambiar el color del tema'; b.setAttribute('aria-label', 'Cambiar el color del tema'); b.textContent = '🎨';
    const p = document.createElement('div'); p.id = 'temaPop'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Color del tema');
    p.innerHTML = '<b>Color del tema</b><div class="sw">' + TEMAS.map(([n, h]) => `<button class="c" type="button" data-h="${h}" title="${n}" aria-label="${n}" style="background:${h == null ? '#166c5e' : hsl(h, 60, 40)}"></button>`).join('') +
      '</div><label>Otro color <input type="color" id="temaOtro" value="#166c5e"></label>';
    document.body.append(b, p);
    b.onclick = () => { p.style.display = p.style.display === 'block' ? 'none' : 'block'; };
    p.addEventListener('click', e => { const c = e.target.closest('button.c'); if (c) guardar(c.dataset.h === 'null' ? null : Number(c.dataset.h)); });
    p.querySelector('#temaOtro').addEventListener('input', e => guardar(hue(e.target.value)));
    document.addEventListener('click', e => { if (!p.contains(e.target) && e.target !== b) p.style.display = 'none'; });
  });
})();
