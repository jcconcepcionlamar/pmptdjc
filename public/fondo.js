// Fondo dinámico de circuitos (original, en tonos azul tecnológico). Respeta "reducir movimiento".
// Tema: <script src="fondo.js" data-tema="claro|oscuro"></script> (sin data-tema = azul corporativo)
(() => {
  const TEMAS = {
    azul:   { g: ['#0b3a8c', '#061a4d', '#020818'], base: '#030b24', linea: '110,190,255', nodo: '150,220,255', hex: '40,110,220', anillo: '80,160,255' },
    claro:  { g: ['#3f8fe8', '#1c5fc0', '#0b3a8c'], base: '#0d3f96', linea: '200,235,255', nodo: '235,250,255', hex: '120,190,255', anillo: '190,230,255' },
    oscuro: { g: ['#0a1f4a', '#040d26', '#01030a'], base: '#01040f', linea: '70,130,220', nodo: '110,170,255', hex: '25,70,160', anillo: '60,120,220' },
  };
  const T = TEMAS[(document.currentScript && document.currentScript.dataset.tema) || 'azul'] || TEMAS.azul;
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d');
  cv.setAttribute('aria-hidden', 'true');
  cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none';
  document.body.prepend(cv); document.body.classList.add('conFondo');
  document.body.style.background = T.base;
  const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W, H, pistas = [], hex = [], pulsos = [], t = 0;
  const azar = (a, b) => a + Math.random() * (b - a);

  function crear() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // pistas de circuito: salen de la izquierda, avanzan en horizontal con quiebres de 45°
    pistas = Array.from({ length: Math.round(H / 26) }, (_, i) => {
      let x = azar(-40, W * 0.08), y = (i + 0.5) * (H / Math.round(H / 26)), p = [[x, y]];
      const fin = azar(W * 0.35, W * 0.95);
      while (x < fin) { x += azar(40, 140); if (Math.random() < 0.45) { const d = azar(-1, 1) > 0 ? 1 : -1, s = azar(12, 30); x += s; y += d * s; } p.push([x, y]); }
      return { p, a: azar(0.25, 0.7) };
    });
    hex = Array.from({ length: 9 }, () => ({ x: azar(-20, W * 0.3), y: azar(0, H), r: azar(22, 60), f: azar(0, 6.28) }));
    pulsos = Array.from({ length: Math.round(pistas.length * 0.6) }, () => ({ k: Math.floor(azar(0, pistas.length)), s: azar(0, 1), v: azar(0.0012, 0.004) }));
  }
  const largo = p => p.slice(1).reduce((a, q, i) => a + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
  function punto(p, f) { let d = f * largo(p); for (let i = 1; i < p.length; i++) { const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); if (d <= l) return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * d / l, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * d / l]; d -= l; } return p[p.length - 1]; }

  function dibujar() {
    const g = ctx.createRadialGradient(W * 0.7, H * 0.45, 0, W * 0.7, H * 0.45, Math.max(W, H) * 0.8);
    g.addColorStop(0, T.g[0]); g.addColorStop(0.5, T.g[1]); g.addColorStop(1, T.g[2]);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // anillos concéntricos que giran
    ctx.save(); ctx.translate(W * 0.72, H * 0.5);
    for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.strokeStyle = `rgba(${T.anillo},${0.18 - i * 0.03})`; ctx.lineWidth = 2;
      const r = 90 + i * 70, a0 = t * (i % 2 ? -0.15 : 0.1) + i; ctx.arc(0, 0, r, a0, a0 + 4.2); ctx.stroke(); }
    ctx.restore();
    // hexágonos que respiran
    for (const h of hex) { const al = 0.08 + 0.08 * Math.sin(t * 0.8 + h.f); ctx.beginPath();
      for (let i = 0; i < 6; i++) { const a = Math.PI / 3 * i; ctx[i ? 'lineTo' : 'moveTo'](h.x + h.r * Math.cos(a), h.y + h.r * Math.sin(a)); }
      ctx.closePath(); ctx.fillStyle = `rgba(${T.hex},${al})`; ctx.fill(); ctx.strokeStyle = `rgba(${T.anillo},${al + 0.1})`; ctx.stroke(); }
    // pistas y nodos
    ctx.lineWidth = 1.2;
    for (const k of pistas) { ctx.beginPath(); k.p.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y)); ctx.strokeStyle = `rgba(${T.linea},${k.a * 0.55})`; ctx.stroke();
      const [x, y] = k.p[k.p.length - 1]; ctx.beginPath(); ctx.arc(x, y, 2.6, 0, 6.28); ctx.fillStyle = `rgba(${T.nodo},${k.a})`; ctx.fill(); }
    // pulsos de luz que recorren las pistas
    for (const u of pulsos) { const [x, y] = punto(pistas[u.k].p, u.s), r = ctx.createRadialGradient(x, y, 0, x, y, 10);
      r.addColorStop(0, 'rgba(200,240,255,.95)'); r.addColorStop(1, 'rgba(60,160,255,0)'); ctx.fillStyle = r; ctx.fillRect(x - 10, y - 10, 20, 20);
      if (!quieto) { u.s += u.v; if (u.s > 1) { u.s = 0; u.k = Math.floor(azar(0, pistas.length)); } } }
  }
  function ciclo() { t += 0.016; dibujar(); if (!quieto && !document.hidden) requestAnimationFrame(ciclo); }
  crear(); dibujar(); if (!quieto) requestAnimationFrame(ciclo);
  addEventListener('resize', () => { crear(); dibujar(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !quieto) requestAnimationFrame(ciclo); });
})();
