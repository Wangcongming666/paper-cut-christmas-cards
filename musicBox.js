// Gentle zero-CDN Web Audio winter music-box synthesizer (optional toggle)

export function createMusicBox(button) {
  let ctx = null;
  let playing = false;
  let timer = null;
  let step = 0;

  // Serene winter celesta lullaby (Hz)
  const melody = [
    523.25, 659.25, 783.99, 1046.5, 987.77, 783.99, 659.25, 587.33,
    440.0, 523.25, 659.25, 880.0, 783.99, 659.25, 523.25, 587.33,
    349.23, 440.0, 523.25, 698.46, 659.25, 523.25, 440.0, 392.0,
    392.0, 493.88, 587.33, 783.99, 659.25, 587.33, 523.25, 0,
  ];

  function ensureCtx() {
    if (!ctx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function playNote(freq, volume = 0.055, duration = 1.9) {
    if (!ctx || !freq) return;
    const now = ctx.currentTime + 0.02;
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const gain = ctx.createGain();
    const overGain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    overtone.type = 'triangle';
    overtone.frequency.setValueAtTime(freq * 2, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    overGain.gain.setValueAtTime(0.0001, now);
    overGain.gain.linearRampToValueAtTime(volume * 0.2, now + 0.01);
    overGain.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.45);

    osc.connect(gain);
    overtone.connect(overGain);
    overGain.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    overtone.start(now);
    osc.stop(now + duration + 0.05);
    overtone.stop(now + duration * 0.5 + 0.05);
  }

  function tick() {
    if (!playing) return;
    const freq = melody[step % melody.length];
    if (freq > 0) playNote(freq);
    step += 1;
    timer = window.setTimeout(tick, 440);
  }

  function syncButton() {
    if (!button) return;
    button.setAttribute('aria-pressed', String(!playing));
    button.setAttribute('aria-label', playing ? '关闭八音盒音乐' : '开启八音盒音乐');
    button.setAttribute('title', playing ? '关闭音乐' : '开启八音盒');
    button.classList.toggle('is-active-tool', playing);
  }

  function toggle() {
    playing = !playing;
    if (playing) {
      ensureCtx();
      if (!timer) tick();
    } else if (timer) {
      window.clearTimeout(timer);
      timer = null;
    }
    syncButton();
  }

  if (button) {
    button.hidden = false;
    syncButton();
    button.addEventListener('click', toggle);
  }

  return { toggle };
}
