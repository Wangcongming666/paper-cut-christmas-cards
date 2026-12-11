// Subtle art-directed studio desk atmosphere: warm drifting champagne-gold bokeh & winter snow motes
// Uses pre-rendered offscreen bokeh sprite & 1x soft DPR for near-zero main-thread / GPU cost.

export function createAmbientBackground(canvas) {
  if (!canvas) return { setTheme() {}, dispose() {} };
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return { setTheme() {}, dispose() {} };

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false;
  let w = 0;
  let h = 0;
  let rafId = 0;
  let accentRGB = [199, 161, 83]; // champagne gold
  let disposed = false;

  // Pre-render soft radial bokeh sprite ONCE per theme change (avoids allocating 900 gradients/sec)
  const spriteSize = 64;
  const bokehSprite = document.createElement('canvas');
  bokehSprite.width = spriteSize;
  bokehSprite.height = spriteSize;
  const sctx = bokehSprite.getContext('2d');

  function rebuildBokehSprite() {
    if (!sctx) return;
    sctx.clearRect(0, 0, spriteSize, spriteSize);
    const half = spriteSize * 0.5;
    const g = sctx.createRadialGradient(half, half, 0, half, half, half);
    g.addColorStop(0, `rgba(${accentRGB[0]},${accentRGB[1]},${accentRGB[2]},0.38)`);
    g.addColorStop(0.55, `rgba(${accentRGB[0]},${accentRGB[1]},${accentRGB[2]},0.12)`);
    g.addColorStop(1, `rgba(${accentRGB[0]},${accentRGB[1]},${accentRGB[2]},0)`);
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, spriteSize, spriteSize);
  }
  rebuildBokehSprite();

  const count = reduced ? 14 : 38;
  const motes = [];
  for (let i = 0; i < count; i += 1) {
    motes.push({
      x: Math.random(),
      y: Math.random(),
      r: i % 3 === 0 ? 2.4 + Math.random() * 4.4 : 1.1 + Math.random() * 2.1,
      vx: (Math.random() - 0.5) * 0.008,
      vy: 0.006 + Math.random() * 0.013,
      phase: Math.random() * Math.PI * 2,
      kind: i % 3 === 0 ? 'bokeh' : i % 2 === 0 ? 'gold' : 'snow',
      alpha: 0.16 + Math.random() * 0.34,
    });
  }

  function resize() {
    // 1x DPR is visually indistinguishable for soft out-of-focus bokeh & uses 4x less GPU fillrate
    w = Math.max(1, window.innerWidth);
    h = Math.max(1, window.innerHeight);
    canvas.width = w;
    canvas.height = h;
  }

  resize();
  window.addEventListener('resize', resize);

  let last = performance.now();
  function draw(now) {
    if (disposed) return;
    if (document.hidden) {
      last = now;
      if (!reduced) rafId = requestAnimationFrame(draw);
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    const t = now * 0.001;

    ctx.clearRect(0, 0, w, h);

    const goldFill = `rgb(${accentRGB[0]},${accentRGB[1]},${accentRGB[2]})`;
    for (let i = 0; i < motes.length; i += 1) {
      const m = motes[i];
      if (!reduced) {
        m.x += (m.vx + Math.sin(t * 0.55 + m.phase) * 0.006) * dt;
        m.y += m.vy * dt;
        if (m.y > 1.05) {
          m.y = -0.05;
          m.x = Math.random();
        }
        if (m.x < -0.05) m.x = 1.05;
        if (m.x > 1.05) m.x = -0.05;
      }

      const px = m.x * w;
      const py = m.y * h;
      const twinkle = 0.72 + 0.28 * Math.sin(t * 1.8 + m.phase);

      if (m.kind === 'bokeh') {
        const rad = m.r * 5.2;
        ctx.globalAlpha = m.alpha * twinkle;
        ctx.drawImage(bokehSprite, px - rad, py - rad, rad * 2, rad * 2);
      } else if (m.kind === 'gold') {
        ctx.globalAlpha = m.alpha * 0.9 * twinkle;
        ctx.fillStyle = goldFill;
        ctx.beginPath();
        ctx.arc(px, py, m.r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.globalAlpha = m.alpha * 0.85 * twinkle;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(px, py, m.r * 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    if (!reduced) rafId = requestAnimationFrame(draw);
  }

  rafId = requestAnimationFrame(draw);

  return {
    setTheme(styleId) {
      const palette = {
        'winter-moonlight': [199, 161, 83],
        'pine-robin': [165, 148, 92],
        'crimson-shop': [212, 162, 76],
        'frost-village': [144, 172, 204],
        'lilac-twilight': [174, 144, 194],
      };
      const next = palette[styleId] || [199, 161, 83];
      if (next[0] === accentRGB[0] && next[1] === accentRGB[1] && next[2] === accentRGB[2]) return;
      accentRGB = next;
      rebuildBokehSprite();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    },
  };
}
