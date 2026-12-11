import { CARD_STYLES } from './cards.js';
import { createMusicBox } from './musicBox.js';
import { createScene, preloadStyleImages } from './scene.js';
import { createAmbientBackground } from './ambientBg.js';

const $ = (selector) => document.querySelector(selector);
const main = $('main');
const stage = $('#stage');
const fanDeck = $('#fan-deck');
const canvas = $('#stage canvas');
const ambientCanvas = $('#ambient-canvas');
const proofImg = $('#proof-img');
const titleEl = $('#card-title');
const indexEl = $('#card-index');
const button = $('#toggle');
const spinButton = $('#spin-toggle');
const editButton = $('#edit-toggle');
const shareButton = $('#share-toggle');
const drawer = $('#editor-drawer');
const closeDrawerBtn = $('#editor-close');
const switcherEl = $('#style-switcher');
const navPrev = $('#nav-prev');
const navNext = $('#nav-next');
const statusLine = $('#status');
const toastEl = $('#toast');

const fieldPhoto = $('#field-photo');
const fieldPhotoMode = $('#field-photo-mode');
const fieldPhotoCaption = $('#field-photo-caption');
const photoPreview = $('#photo-preview');
const photoPlaceholder = $('#photo-placeholder');
const btnClearPhoto = $('#btn-clear-photo');
const fieldGreeting = $('#field-greeting');
const fieldMessage = $('#field-message');
const fieldSignature = $('#field-signature');
const fieldFont = $('#field-font');
const fieldInk = $('#field-ink');
const fieldReset = $('#field-reset');
const btnExportHtml = $('#btn-export-html');
const btnCopyLink = $('#btn-copy-link');

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const ORBIT_PER_PX = { yaw: 0.0065, pitch: 0.005 };
const TAP_MOVE_PX = 7;
const TAP_MAX_MS = 600;
const N = CARD_STYLES.length;
// Calm luxury gallery left-to-right conveyor speed (cards per second)
const GLIDE_SPEED = 0.24;

let scene = null;
let mountedStyleIdx = -1;
const scenePool = new Array(N).fill(null);
const scenePoolPromises = new Array(N).fill(null);
const prewarmQueue = [];
let prewarmRunning = false;
let ambientBg = null;
let activeIndex = 2; // Starts centered on 雾绿松林
let open = false;
let loadingToken = 0;
let hoveredFanIdx = -1;
let wheelCooldownUntil = 0;
let toastTimer = null;

// Continuous infinite conveyor state:
// 'glide'    = all 5 cards smoothly scroll LEFT -> RIGHT with soft edge fade-in/out
// 'snapping' = user clicked/selected a card, smoothly easing that card to dead center
// 'focused'  = selected card settled at center as live interactive 3D WebGL hero
let carouselMode = 'glide';
let trackPos = 2.0; // Continuous slot coordinate (decreasing trackPos moves cards LEFT -> RIGHT!)
let snapFrom = 2.0;
let snapTo = 2.0;
let snapStartMs = 0;
let snapDurationMs = 420;
let webglHeroReady = false;
let dragOffsetCards = 0;
let hasPersonalizedStart = false;
let glideSpeedScale = 1.0;
let stageWidth = window.innerWidth;
let cachedStageGeo = { left: 0, top: 0, cx: window.innerWidth * 0.5, cy: window.innerHeight * 0.46, w: 340, h: 476 };
let hoverMix = new Float32Array(N);
let cardScreenBoxes = Array.from({ length: N }, () => ({ x: 0, y: 0, hw: 0, hh: 0, z: 0, alpha: 0 }));

const fanCards = [];
const cardStates = CARD_STYLES.map((s) => ({
  ...s.defaultCard,
  photo: null,
  photoCaption: '',
  photoMode: 'inside',
}));

function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function easeOutQuart(t) {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 4);
}

function refreshStageGeo() {
  stageWidth = window.innerWidth;
  const r = stage.getBoundingClientRect();
  const sRect = scene?.getCardRect?.();
  if (sRect && sRect.w > 100 && sRect.h > 140) {
    cachedStageGeo = {
      left: r.left,
      top: r.top,
      cx: r.left + sRect.cx,
      cy: r.top + sRect.cy,
      w: sRect.w,
      h: sRect.h,
    };
  } else {
    const ch = Math.min(r.height * 0.66, 560);
    const cw = ch * 0.7143;
    cachedStageGeo = {
      left: r.left,
      top: r.top,
      cx: r.left + r.width * 0.5,
      cy: r.top + r.height * 0.46,
      w: cw,
      h: ch,
    };
  }
}

function wrapIdx(i) {
  return ((i % N) + N) % N;
}

function signedCircularOffset(cardIdx, centerPos) {
  let d = (((cardIdx - centerPos) % N) + N) % N;
  if (d >= N / 2) d -= N;
  return d; // [-2.5, +2.5)
}

function resolveAssetUrl(relPath) {
  const assets = typeof window !== 'undefined' ? window.__EMBEDDED_ASSETS__ : null;
  if (!assets) return relPath;
  const key = relPath.replace(/^\.\//, '');
  return assets[key] || relPath;
}

function showToast(msg, duration = 3000) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove('is-visible');
  }, duration);
}

/* ── URL Hash & Embedded Personalized State ── */
function encodeShareState(obj) {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeShareState(str) {
  try {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const bin = atob(b64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function loadInitialPersonalizedState() {
  let payload = null;
  const hashMatch = (location.hash || '').match(/[#&]c=([A-Za-z0-9_-]+)/);
  if (hashMatch) payload = decodeShareState(hashMatch[1]);
  if (!payload) {
    const stateTag = document.getElementById('card-state-data');
    if (stateTag && stateTag.textContent.trim()) {
      try {
        const parsed = JSON.parse(stateTag.textContent);
        if (parsed && typeof parsed === 'object' && parsed.styleId) payload = parsed;
      } catch {}
    }
  }
  if (!payload) return;

  const idx = CARD_STYLES.findIndex((s) => s.id === payload.styleId);
  if (idx >= 0) {
    hasPersonalizedStart = true;
    activeIndex = idx;
    trackPos = idx;
    const c = cardStates[idx];
    if (typeof payload.greeting === 'string') c.greeting = payload.greeting;
    if (typeof payload.message === 'string') c.message = payload.message;
    if (typeof payload.signature === 'string') c.signature = payload.signature;
    if (typeof payload.font === 'string') c.font = payload.font;
    if (typeof payload.ink === 'string') c.ink = payload.ink;
    if (typeof payload.photo === 'string') c.photo = payload.photo;
    if (typeof payload.photoCaption === 'string') c.photoCaption = payload.photoCaption;
    if (typeof payload.photoMode === 'string') c.photoMode = payload.photoMode;
  }
}

function buildCurrentPayload(includePhoto = true) {
  const style = currentStyle();
  const card = currentCard();
  const out = {
    styleId: style.id,
    greeting: card.greeting,
    message: card.message,
    signature: card.signature,
    font: card.font || 'hand-zh',
    ink: card.ink || 'black',
    photoCaption: card.photoCaption || '',
    photoMode: card.photoMode || 'inside',
  };
  if (includePhoto && card.photo) out.photo = card.photo;
  return out;
}

function compressUploadedPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片格式不支持'));
      img.onload = () => {
        const maxSide = 760;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL('image/jpeg', 0.84));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function exportPersonalizedHtml() {
  const isStandalone = Boolean(window.__EMBEDDED_ASSETS__);
  if (!isStandalone) {
    showToast('请打开单文件版「3D立体纸雕贺卡-直接打开分享.html」来一键导出专属文件 ✨', 4200);
    return;
  }

  const payload = buildCurrentPayload(true);
  const clone = document.documentElement.cloneNode(true);

  const cMain = clone.querySelector('main');
  if (cMain) {
    cMain.dataset.renderer = 'loading';
    delete cMain.dataset.open;
  }
  const cFan = clone.querySelector('#fan-deck');
  if (cFan) cFan.innerHTML = '';
  const cSw = clone.querySelector('#style-switcher');
  if (cSw) cSw.innerHTML = '';
  const cDrawer = clone.querySelector('#editor-drawer');
  if (cDrawer) cDrawer.classList.add('is-closed');
  const cToast = clone.querySelector('#toast');
  if (cToast) {
    cToast.classList.remove('is-visible');
    cToast.textContent = '';
  }
  const cLetter = clone.querySelector('#letter');
  if (cLetter) cLetter.hidden = true;

  let stateScript = clone.querySelector('#card-state-data');
  if (!stateScript) {
    stateScript = document.createElement('script');
    stateScript.id = 'card-state-data';
    stateScript.type = 'application/json';
    clone.querySelector('head')?.appendChild(stateScript);
  }
  stateScript.textContent = JSON.stringify(payload).replace(/<\//g, '<\\/');

  const html = `<!doctype html>\n${clone.outerHTML}`;
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const safeName = (payload.greeting || currentStyle().name)
    .replace(/[\\/:*?"<>|，。！？\s]+/g, '')
    .slice(0, 14) || currentStyle().name;

  const a = document.createElement('a');
  a.href = url;
  a.download = `3D纸雕贺卡-${safeName}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);

  showToast(`已生成「3D纸雕贺卡-${safeName}.html」，直接发给微信好友即可双击打开 ✨`, 4200);
}

async function copyShareLink() {
  const hasPhoto = Boolean(currentCard().photo);
  const encoded = encodeShareState(buildCurrentPayload(false));
  if (location.protocol === 'file:') {
    showToast('当前为本地文件，点上方「导出专属贺卡 (.html)」即可连同照片一起发给微信好友 ✨', 4600);
    return;
  }
  const shareUrl = `${location.origin}${location.pathname}#c=${encoded}`;
  try {
    history.replaceState(null, '', `#c=${encoded}`);
  } catch {}
  try {
    await navigator.clipboard.writeText(shareUrl);
    showToast(
      hasPhoto
        ? '文字链接已复制（包含自定义照片请点上方「导出专属 .html 文件」发送）✨'
        : '专属祝福链接已复制，发给好友即可直接打开 ✨',
      4200,
    );
  } catch {
    prompt('复制下方专属祝福链接发给好友：', shareUrl);
  }
}

function currentStyle() {
  return CARD_STYLES[activeIndex];
}

function currentCard() {
  return cardStates[activeIndex];
}

function syncGlideButton() {
  if (!spinButton) return;
  const gliding = carouselMode === 'glide';
  spinButton.classList.toggle('is-active-tool', gliding);
  spinButton.setAttribute('aria-pressed', String(gliding));
  spinButton.setAttribute('title', gliding ? '正在从左向右滚动（点击暂停并居中）' : '恢复从左向右平移滚动');
}

function syncToggleButton() {
  button.setAttribute('aria-label', open ? '合上贺卡' : '翻开贺卡');
  button.setAttribute('title', open ? '合上 (O)' : '翻开 (O)');
  button.setAttribute('aria-expanded', String(open));
}

function syncAccessibleDom() {
  const style = currentStyle();
  const card = currentCard();
  main.dataset.style = style.id;
  ambientBg?.setTheme?.(style.id);
  titleEl.textContent = style.name;
  indexEl.textContent = `${String(activeIndex + 1).padStart(2, '0')} / ${String(N).padStart(2, '0')}`;
  document.title = `${style.name} · 3D 纸雕贺卡`;
  proofImg.src = resolveAssetUrl(`${style.artRoot}/art/cover.webp`);

  $('#greeting').textContent = card.greeting;
  $('#message').textContent = card.message;
  $('#signature').textContent = card.signature;

  fieldGreeting.value = card.greeting;
  fieldMessage.value = card.message;
  fieldSignature.value = card.signature;
  fieldFont.value = card.font || 'hand-zh';
  fieldInk.value = card.ink || 'black';

  if (fieldPhotoMode) fieldPhotoMode.value = card.photoMode || 'inside';
  if (fieldPhotoCaption) fieldPhotoCaption.value = card.photoCaption || '';
  if (card.photo && photoPreview) {
    photoPreview.src = card.photo;
    photoPreview.hidden = false;
    if (photoPlaceholder) photoPlaceholder.hidden = true;
    if (btnClearPhoto) btnClearPhoto.hidden = false;
  } else {
    if (photoPreview) {
      photoPreview.removeAttribute('src');
      photoPreview.hidden = true;
    }
    if (photoPlaceholder) photoPlaceholder.hidden = false;
    if (btnClearPhoto) btnClearPhoto.hidden = true;
  }
}

function buildFanDeck() {
  fanDeck.innerHTML = '';
  fanCards.length = 0;
  CARD_STYLES.forEach((style, idx) => {
    const el = document.createElement('div');
    el.className = 'fan-card';
    el.dataset.index = String(idx);
    el.style.backgroundColor = style.paperTint;

    const img = document.createElement('img');
    img.src = resolveAssetUrl(`${style.artRoot}/art/cover.webp`);
    img.alt = style.name;
    img.draggable = false;

    el.append(img);
    fanDeck.append(el);
    fanCards.push(el);
  });
}

/* ── Continuous Per-Frame Conveyor Renderer (Left -> Right with Smooth Edge Fade-In/Out) ── */
function renderConveyorPositions() {
  const pos = trackPos + dragOffsetCards;
  const isNarrow = stageWidth < 780;
  const stepPct = isNarrow ? 58 : 74;

  // Track which card is currently closest to dead center while gliding
  const nearestIdx = wrapIdx(Math.round(pos));
  if (carouselMode === 'glide' && nearestIdx !== activeIndex) {
    activeIndex = nearestIdx;
    syncAccessibleDom();
    updateSwitcherActive();
  }

  const { cx, cy, w, h } = cachedStageGeo;

  for (let i = 0; i < N; i += 1) {
    const el = fanCards[i];
    if (!el) continue;
    const d = signedCircularOffset(i, pos); // [-2.5, +2.5)
    const absD = Math.abs(d);

    const hm = hoverMix[i];
    const txPct = d * stepPct;
    const tyPct = absD * absD * 2.2 - hm * 2.6;
    const rotDeg = d * 5.2 * (1 - hm * 0.28);
    const scale = Math.max(0.68, 1.0 - absD * 0.135) * (1 + hm * 0.036);

    // Smooth fade-in on far left (-2.42 -> -1.62) and fade-out on far right (+1.62 -> +2.42)
    let alpha = 1 - smoothstep(1.62, 2.42, absD);

    // Hide the flat center card ONLY when live 3D WebGL hero is settled & visible directly on top
    const hideBehindWebGL =
      carouselMode === 'focused' &&
      webglHeroReady &&
      mountedStyleIdx === i &&
      absD < 0.08 &&
      Math.abs(dragOffsetCards) < 0.01;
    if (hideBehindWebGL) alpha = 0;

    const z = Math.round(50 - absD * 12);
    el.style.transform = `translate3d(-50%, -50%, 0) translate3d(${txPct.toFixed(2)}%, ${tyPct.toFixed(2)}%, 0) rotate(${rotDeg.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
    el.style.opacity = alpha.toFixed(3);
    el.style.zIndex = String(z);

    // Store analytic screen hit box (ZERO getBoundingClientRect calls during mousemove!)
    const box = cardScreenBoxes[i];
    box.x = cx + (txPct * 0.01) * w;
    box.y = cy + (tyPct * 0.01) * h;
    box.hw = w * scale * 0.5;
    box.hh = h * scale * 0.5;
    box.z = z;
    box.alpha = alpha;
  }
}

function hitFanCard(clientX, clientY) {
  if (open) return -1;
  // Pure math hit-test sorted by z-order (front-most visible card wins, zero DOM reflow!)
  let bestIdx = -1;
  let bestZ = -Infinity;
  for (let i = 0; i < N; i += 1) {
    const b = cardScreenBoxes[i];
    if (b.alpha <= 0.12 || b.z < bestZ) continue;
    if (
      clientX >= b.x - b.hw &&
      clientX <= b.x + b.hw &&
      clientY >= b.y - b.hh &&
      clientY <= b.y + b.hh
    ) {
      bestZ = b.z;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function setHoveredFan(idx) {
  if (idx === hoveredFanIdx) return;
  hoveredFanIdx = idx;
  canvas.classList.toggle('is-side-hover', hoveredFanIdx >= 0 && !open);
  if (idx >= 0) prioritizePoolPrewarm(idx);
}

function renderStyleSwitcher() {
  switcherEl.innerHTML = '';
  CARD_STYLES.forEach((style, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `style-pill${idx === activeIndex ? ' is-active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(idx === activeIndex));
    btn.setAttribute('title', style.name);

    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.style.backgroundColor = style.swatch;

    const label = document.createElement('span');
    label.className = 'style-label';
    label.textContent = style.name;

    btn.append(dot, label);
    btn.addEventListener('pointerenter', () => prioritizePoolPrewarm(idx));
    btn.addEventListener('pointerdown', () => prioritizePoolPrewarm(idx));
    btn.addEventListener('click', () => focusCardSmoothly(idx));
    switcherEl.append(btn);
  });
}

function updateSwitcherActive() {
  switcherEl.querySelectorAll('.style-pill').forEach((btn, idx) => {
    const active = idx === activeIndex;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

function setOpenState(nextOpen) {
  open = Boolean(nextOpen);
  main.dataset.open = String(open);
  $('#letter').hidden = !open;
  if (open) setHoveredFan(-1);
  syncToggleButton();
  scene?.setOpen(open);
}

async function flip() {
  if (button.disabled) {
    if (!open && carouselMode !== 'glide') pendingOpenAfterSnap = true;
    return;
  }
  if (!open && (carouselMode !== 'focused' || !webglHeroReady)) {
    await focusCardSmoothly(activeIndex, { openAfter: true });
    return;
  }
  setOpenState(!open);
}

function setDrawerOpen(show, autoOpenCard = true) {
  drawer.classList.toggle('is-closed', !show);
  editButton.classList.toggle('is-active-tool', show);
  editButton.setAttribute('aria-expanded', String(show));
  if (show && autoOpenCard && !open) {
    if (carouselMode !== 'focused' || !webglHeroReady) {
      focusCardSmoothly(activeIndex, { openAfter: true });
    } else {
      setOpenState(true);
    }
  }
}

/* ── 5-Card Hot 3D Scene Pool + Time-Sliced Idle GPU Prewarmer (True 0ms Switch!) ── */

function isMotionBusy() {
  return carouselMode === 'snapping' || Math.abs(dragOffsetCards) > 0.001;
}

function waitIdleSlice(timeoutMs = 80) {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => resolve(), { timeout: timeoutMs });
    } else {
      window.setTimeout(resolve, 24);
    }
  });
}

async function waitUntilMotionCalm() {
  while (isMotionBusy()) {
    await new Promise((r) => window.setTimeout(r, 45));
  }
}

function ensurePoolScene(idx, { startPaused = true } = {}) {
  if (scenePool[idx]) return Promise.resolve(scenePool[idx]);
  if (scenePoolPromises[idx]) return scenePoolPromises[idx];

  const p = createScene(canvas, cardStates[idx], CARD_STYLES[idx], { startPaused })
    .then((built) => {
      built.setAutoRotate?.(false); // Never wobble individual cards!
      scenePool[idx] = built;
      return built;
    })
    .finally(() => {
      scenePoolPromises[idx] = null;
    });
  scenePoolPromises[idx] = p;
  return p;
}

function prioritizePoolPrewarm(idx) {
  const target = wrapIdx(idx);
  if (scenePool[target]) return;
  // Speculatively decode WebP images off-main-thread right on hover / pointerdown
  preloadStyleImages(CARD_STYLES[target]);
  const pos = prewarmQueue.indexOf(target);
  if (pos > 0) {
    prewarmQueue.splice(pos, 1);
    prewarmQueue.unshift(target);
  } else if (pos < 0) {
    prewarmQueue.unshift(target);
  }
  if (!prewarmRunning) drainPrewarmQueue();
}

async function drainPrewarmQueue() {
  if (prewarmRunning) return;
  prewarmRunning = true;
  try {
    while (prewarmQueue.length > 0) {
      const idx = prewarmQueue.shift();
      if (scenePool[idx]) continue;
      await waitUntilMotionCalm();
      await preloadStyleImages(CARD_STYLES[idx]);
      await waitUntilMotionCalm();
      await waitIdleSlice(90);
      if (isMotionBusy()) {
        prewarmQueue.unshift(idx);
        continue;
      }
      const built = await ensurePoolScene(idx, { startPaused: true });
      await built.warmGPU(isMotionBusy);
      await waitIdleSlice(80);
    }
  } catch (err) {
    console.warn('Background 3D prewarm note:', err);
  } finally {
    prewarmRunning = false;
  }
}

function startBackgroundPoolPrewarm(centerIdx) {
  const order = [
    centerIdx,
    wrapIdx(centerIdx + 1),
    wrapIdx(centerIdx - 1),
    wrapIdx(centerIdx + 2),
    wrapIdx(centerIdx - 2),
  ];
  for (const idx of order) {
    if (!scenePool[idx] && !prewarmQueue.includes(idx)) {
      prewarmQueue.push(idx);
    }
  }
  if (!prewarmRunning) drainPrewarmQueue();
}

function revealWebGLHero() {
  if (!scene) return;
  canvas.classList.remove('is-switching');
  // Wait 1 paint frame so the 3D canvas is visible on top BEFORE fading out the flat center card (zero flicker!)
  requestAnimationFrame(() => {
    if (carouselMode === 'focused' && mountedStyleIdx === activeIndex && scene) {
      webglHeroReady = true;
      renderConveyorPositions();
      if (pendingOpenAfterSnap) {
        pendingOpenAfterSnap = false;
        setOpenState(true);
      }
    }
  });
}

function activatePoolSceneSync(targetIdx, { resetPose = true } = {}) {
  const pooled = scenePool[targetIdx];
  if (!pooled) return false;
  if (scene && scene !== pooled) {
    scene.setPaused?.(true);
  }
  scene = pooled;
  mountedStyleIdx = targetIdx;
  scene.activate({ open, resetPose });
  refreshStageGeo();
  main.dataset.renderer = 'webgl';
  statusLine.textContent = '';
  button.disabled = false;
  syncToggleButton();
  revealWebGLHero();
  return true;
}

async function mountWebGLStyle(targetIdx, { revealWhenReady = true, resetPose = true } = {}) {
  const token = ++loadingToken;

  // Instant 0ms fast-path when card is already warm in the 5-card hot pool!
  if (scenePool[targetIdx]) {
    if (revealWhenReady && carouselMode === 'focused' && activeIndex === targetIdx) {
      activatePoolSceneSync(targetIdx, { resetPose });
    } else if (!scene) {
      scene = scenePool[targetIdx];
      mountedStyleIdx = targetIdx;
      refreshStageGeo();
      main.dataset.renderer = 'webgl';
      statusLine.textContent = '';
    }
    return true;
  }

  webglHeroReady = false;
  canvas.classList.add('is-switching');

  try {
    if (scene) scene.setPaused?.(true);
    const nextScene = await ensurePoolScene(targetIdx, { startPaused: true });
    if (token !== loadingToken) return false;

    if (revealWhenReady && carouselMode === 'focused' && activeIndex === targetIdx) {
      activatePoolSceneSync(targetIdx, { resetPose });
    } else {
      if (!scene) {
        scene = nextScene;
        mountedStyleIdx = targetIdx;
      }
      refreshStageGeo();
      main.dataset.renderer = 'webgl';
      statusLine.textContent = '';
    }
    return true;
  } catch (error) {
    main.dataset.renderer = 'flat';
    statusLine.textContent = '3D 未能载入，已切换为平面预览，仍可翻页。';
    console.warn('3D preview unavailable:', error);
    return false;
  } finally {
    if (token === loadingToken) {
      button.disabled = false;
      syncToggleButton();
    }
  }
}

/* ── Smoothly Glide Selected Card Into Dead Center (Zero Main-Thread Stall During Slide!) ── */
let pendingOpenAfterSnap = false;
let focusMountSeq = 0;

function scheduleFocusedWebGLActivation(targetIdx) {
  const seq = ++focusMountSeq;
  // Fast-path: if already warm in 5-card pool, activate IMMEDIATELY on landing frame (<0.5ms!)
  if (scenePool[targetIdx]) {
    activatePoolSceneSync(targetIdx, { resetPose: true });
    return;
  }
  // Cold fallback (only if clicked within first ~1s before background idle prewarm finished)
  requestAnimationFrame(() => {
    if (seq !== focusMountSeq || carouselMode !== 'focused' || activeIndex !== targetIdx) return;
    mountWebGLStyle(targetIdx, { revealWhenReady: true, resetPose: true });
  });
}

async function focusCardSmoothly(idx, { openAfter = false } = {}) {
  const targetIdx = wrapIdx(idx);

  // If the card is already OPEN and user picks another style pill/arrow, cleanly swap open card (<0.5ms from pool)!
  if (open) {
    if (activeIndex === targetIdx && mountedStyleIdx === targetIdx && scene) return;
    activeIndex = targetIdx;
    trackPos = targetIdx;
    carouselMode = 'focused';
    syncAccessibleDom();
    updateSwitcherActive();
    syncGlideButton();
    renderConveyorPositions();
    if (!activatePoolSceneSync(targetIdx, { resetPose: true })) {
      await mountWebGLStyle(targetIdx, { revealWhenReady: true, resetPose: true });
    }
    return;
  }

  if (carouselMode === 'focused' && activeIndex === targetIdx && mountedStyleIdx === targetIdx && webglHeroReady) {
    if (openAfter && !open) setOpenState(true);
    return;
  }

  activeIndex = targetIdx;
  pendingOpenAfterSnap = openAfter;
  focusMountSeq += 1; // Cancel any pending mount from a previous click
  syncAccessibleDom();
  updateSwitcherActive();

  // Pause active 3D loop IMMEDIATELY so the slide-to-center animation gets 100% unobstructed 60/120fps!
  scene?.setPaused?.(true);
  webglHeroReady = false;
  canvas.classList.add('is-switching');

  // Compute shortest circular path from current trackPos to targetIdx
  const delta = signedCircularOffset(targetIdx, trackPos);
  snapFrom = trackPos;
  snapTo = trackPos + delta;
  snapStartMs = performance.now();
  snapDurationMs = Math.abs(delta) < 0.04 ? 120 : Math.round(310 + Math.min(2, Math.abs(delta)) * 115);
  carouselMode = 'snapping';
  syncGlideButton();
  renderConveyorPositions();
}

function resumeLeftToRightGlide() {
  if (open) setOpenState(false);
  pendingOpenAfterSnap = false;
  focusMountSeq += 1;
  carouselMode = 'glide';
  webglHeroReady = false;
  scene?.setPaused?.(true);
  canvas.classList.add('is-switching');
  syncGlideButton();
  renderConveyorPositions();
}

function stepStyle(delta) {
  focusCardSmoothly(activeIndex + delta);
}

/* ── 60/120fps Stall-Free Conveyor Animation Loop ── */
let lastFrameMs = performance.now();
function tickConveyor(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameMs) / 1000));
  lastFrameMs = now;

  let needsRender = false;

  // Smoothly interpolate per-card hover lift & conveyor slowdown (eliminates 1-frame hover snaps!)
  const hoverRate = 1 - Math.exp(-dt * 14);
  for (let i = 0; i < N; i += 1) {
    const isTarget = !open && i === hoveredFanIdx && (carouselMode === 'glide' || i !== activeIndex || !webglHeroReady);
    const goal = isTarget ? 1 : 0;
    const diff = goal - hoverMix[i];
    if (Math.abs(diff) > 0.002) {
      hoverMix[i] += diff * hoverRate;
      needsRender = true;
    } else if (hoverMix[i] !== goal) {
      hoverMix[i] = goal;
      needsRender = true;
    }
  }

  const targetSpeedScale = hoveredFanIdx >= 0 ? 0.24 : 1.0;
  glideSpeedScale += (targetSpeedScale - glideSpeedScale) * (1 - Math.exp(-dt * 10));

  if (!open) {
    if (!reduced.matches && carouselMode === 'glide' && Math.abs(dragOffsetCards) < 0.001) {
      // Decreasing trackPos moves all 5 cards smoothly from LEFT -> RIGHT!
      trackPos = ((trackPos - GLIDE_SPEED * glideSpeedScale * dt) % N + N) % N;
      needsRender = true;
    } else if (carouselMode === 'snapping') {
      const p = reduced.matches ? 1 : clamp((now - snapStartMs) / snapDurationMs, 0, 1);
      trackPos = snapFrom + (snapTo - snapFrom) * easeOutQuart(p);
      needsRender = true;

      if (p >= 1) {
        trackPos = wrapIdx(activeIndex);
        carouselMode = 'focused';
        syncGlideButton();
        // Activate 3D WebGL ONLY AFTER the slide lands smoothly in dead center!
        scheduleFocusedWebGLActivation(activeIndex);
      }
    }
  }

  if (needsRender) renderConveyorPositions();
  requestAnimationFrame(tickConveyor);
}

function attachControls() {
  let down = null;
  let lastX = 0;
  let lastY = 0;
  let lastT = 0;
  let vx = 0;
  let vy = 0;

  button.addEventListener('click', flip);

  spinButton?.addEventListener('click', () => {
    if (carouselMode === 'glide') {
      focusCardSmoothly(activeIndex);
      showToast('已居中选中当前贺卡，点击卡片即可翻开 ✨', 2200);
    } else {
      resumeLeftToRightGlide();
      showToast('已恢复五本贺卡从左向右平移滚动 ✨', 2200);
    }
  });

  navPrev.addEventListener('pointerenter', () => prioritizePoolPrewarm(activeIndex - 1));
  navNext.addEventListener('pointerenter', () => prioritizePoolPrewarm(activeIndex + 1));
  navPrev.addEventListener('click', () => stepStyle(-1));
  navNext.addEventListener('click', () => stepStyle(1));

  editButton.addEventListener('click', () => {
    setDrawerOpen(drawer.classList.contains('is-closed'), true);
  });
  shareButton?.addEventListener('click', () => {
    setDrawerOpen(true, false);
    drawer.querySelector('.share-box')?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  });
  closeDrawerBtn.addEventListener('click', () => setDrawerOpen(false));
  btnExportHtml?.addEventListener('click', exportPersonalizedHtml);
  btnCopyLink?.addEventListener('click', copyShareLink);

  // Custom photo upload & live 3D update
  const applyPhotoChange = () => {
    const card = currentCard();
    card.photoMode = fieldPhotoMode ? fieldPhotoMode.value : 'inside';
    card.photoCaption = fieldPhotoCaption ? fieldPhotoCaption.value : '';
    scene?.updatePhoto?.(card.photo, card.photoCaption, card.photoMode);
  };

  const handlePhotoFile = async (file) => {
    if (!file || !file.type.startsWith('image/')) {
      showToast('请选择 JPG / PNG / WebP 格式的照片', 2600);
      return;
    }
    try {
      const dataUrl = await compressUploadedPhoto(file);
      const card = currentCard();
      card.photo = dataUrl;
      syncAccessibleDom();
      if (carouselMode !== 'focused' || !webglHeroReady) {
        await focusCardSmoothly(activeIndex, { openAfter: card.photoMode === 'inside' });
      } else {
        await scene?.updatePhoto?.(card.photo, card.photoCaption, card.photoMode);
        if (!open && card.photoMode === 'inside') setOpenState(true);
      }
      showToast('照片已贴进 3D 贺卡复古相框 ✨', 2600);
    } catch {
      showToast('照片读取失败，请换一张 JPG/PNG 图片试试', 3000);
    }
  };

  fieldPhoto?.addEventListener('change', async () => {
    const file = fieldPhoto.files && fieldPhoto.files[0];
    if (!file) return;
    await handlePhotoFile(file);
    fieldPhoto.value = '';
  });

  // Drag-and-drop image upload directly onto the photo dropzone
  const photoDropzone = drawer.querySelector('.photo-dropzone');
  if (photoDropzone) {
    photoDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      photoDropzone.classList.add('is-dragover');
    });
    photoDropzone.addEventListener('dragleave', () => {
      photoDropzone.classList.remove('is-dragover');
    });
    photoDropzone.addEventListener('drop', async (e) => {
      e.preventDefault();
      photoDropzone.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) await handlePhotoFile(file);
    });
  }

  btnClearPhoto?.addEventListener('click', async () => {
    const card = currentCard();
    card.photo = null;
    card.photoCaption = '';
    syncAccessibleDom();
    await scene?.updatePhoto?.(null, '', 'inside');
    showToast('已恢复原版动态纸雕拼贴', 2200);
  });

  fieldPhotoMode?.addEventListener('change', applyPhotoChange);
  let capTimer = null;
  fieldPhotoCaption?.addEventListener('input', () => {
    window.clearTimeout(capTimer);
    capTimer = window.setTimeout(applyPhotoChange, 150);
  });

  let editTimer = null;
  const applyLiveEdit = () => {
    const card = currentCard();
    card.greeting = fieldGreeting.value;
    card.message = fieldMessage.value;
    card.signature = fieldSignature.value;
    card.font = fieldFont.value;
    card.ink = fieldInk.value;

    $('#greeting').textContent = card.greeting;
    $('#message').textContent = card.message;
    $('#signature').textContent = card.signature;

    window.clearTimeout(editTimer);
    editTimer = window.setTimeout(() => {
      scene?.updateText?.(card);
    }, 120);
  };

  [fieldGreeting, fieldMessage, fieldSignature].forEach((el) => {
    el.addEventListener('input', applyLiveEdit);
  });
  [fieldFont, fieldInk].forEach((el) => {
    el.addEventListener('change', applyLiveEdit);
  });

  fieldReset.addEventListener('click', () => {
    cardStates[activeIndex] = {
      ...currentStyle().defaultCard,
      photo: null,
      photoCaption: '',
      photoMode: 'inside',
    };
    syncAccessibleDom();
    scene?.updateText?.(currentCard());
    scene?.updatePhoto?.(null, '', 'inside');
  });

  // Trackpad / wheel horizontal scroll (snappy & responsive)
  stage.addEventListener(
    'wheel',
    (event) => {
      if (open) return;
      const dominantX = Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.shiftKey ? event.deltaY : 0;
      if (Math.abs(dominantX) < 14) return;
      event.preventDefault();
      const now = performance.now();
      if (now < wheelCooldownUntil) return;
      wheelCooldownUntil = now + 260;
      stepStyle(dominantX > 0 ? 1 : -1);
    },
    { passive: false },
  );

  // Pointer interaction:
  // - In 'glide' / 'snapping' mode: click ANY card -> smoothly slides to center! Drag horizontally -> scrub conveyor with inertia!
  // - In 'focused' mode: click center card -> flip open! Drag center -> 360° 3D tilt! Click side card -> glide THAT card to center! Click empty desk -> resume left-to-right glide!
  // - When opened: click outside the open card -> smoothly close!
  stage.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.stage-arrow')) return;
    const onWriting = Boolean(event.target.closest('.writing'));
    if (!event.isPrimary || event.button !== 0) return;
    if (onWriting && main.dataset.renderer !== 'webgl') return;

    const isFocusedLive = carouselMode === 'focused' && webglHeroReady;
    const startedOnHero = isFocusedLive && scene?.hitCard ? scene.hitCard(event.clientX, event.clientY) : false;
    const startedFanIdx = !startedOnHero ? hitFanCard(event.clientX, event.clientY) : -1;
    if (startedFanIdx >= 0) prioritizePoolPrewarm(startedFanIdx);
    const base = scene?.getOrbit ? scene.getOrbit() : { x: 0, y: 0 };

    down = {
      x0: event.clientX,
      y0: event.clientY,
      t0: performance.now(),
      moved: 0,
      baseX: base.x,
      baseY: base.y,
      onWriting,
      startedOnHero,
      startedFanIdx,
      swipeMode: !open && !startedOnHero,
      cardPx: Math.max(200, cachedStageGeo.w || 300),
    };
    lastX = event.clientX;
    lastY = event.clientY;
    lastT = down.t0;
    vx = 0;
    vy = 0;
    stage.setPointerCapture(event.pointerId);
  });

  stage.addEventListener('pointermove', (event) => {
    const now = performance.now();
    const dt = Math.max(0.004, (now - lastT) / 1000);
    const dxStep = event.clientX - lastX;
    const dyStep = event.clientY - lastY;
    vx = vx * 0.4 + (dxStep / dt) * 0.6;
    vy = vy * 0.4 + (dyStep / dt) * 0.6;
    lastX = event.clientX;
    lastY = event.clientY;
    lastT = now;

    if (down) {
      const dx = event.clientX - down.x0;
      const dy = event.clientY - down.y0;
      down.moved = Math.max(down.moved, Math.hypot(dx, dy));

      if (down.swipeMode) {
        dragOffsetCards = -dx / (down.cardPx * 0.76);
        if (carouselMode === 'focused' && Math.abs(dragOffsetCards) > 0.03) {
          scene?.setPaused?.(true);
          canvas.classList.add('is-switching');
        }
        renderConveyorPositions();
        return;
      }

      if (!reduced.matches && down.moved >= TAP_MOVE_PX) {
        scene?.setOrbit(
          down.baseX + dy * ORBIT_PER_PX.pitch,
          down.baseY + dx * ORBIT_PER_PX.yaw,
          true,
        );
      }
      if (!reduced.matches) {
        scene?.setPointer(event.clientX, event.clientY, true, vx, vy);
      }
      return;
    }

    if (event.pointerType !== 'mouse' || reduced.matches) return;
    const isFocusedLive = carouselMode === 'focused' && webglHeroReady;
    const onHero = isFocusedLive && scene?.hitCard ? scene.hitCard(event.clientX, event.clientY) : false;
    if (!open && !onHero) {
      setHoveredFan(hitFanCard(event.clientX, event.clientY));
      if (isFocusedLive) scene?.setPointer(0, 0, false, 0, 0);
    } else {
      setHoveredFan(-1);
      if (isFocusedLive) scene?.setPointer(event.clientX, event.clientY, true, vx, vy);
    }
  });

  stage.addEventListener('pointerup', (event) => {
    if (!down) return;
    const dx = event.clientX - down.x0;
    const dy = event.clientY - down.y0;
    const heldMs = performance.now() - down.t0;
    const isTap = down.moved < TAP_MOVE_PX && heldMs < TAP_MAX_MS;
    const { onWriting, startedOnHero, startedFanIdx, swipeMode, cardPx } = down;
    down = null;

    if (swipeMode && Math.abs(dragOffsetCards) > 0.001) {
      trackPos = ((trackPos + dragOffsetCards) % N + N) % N;
      dragOffsetCards = 0;
    }

    if (isTap) {
      if (onWriting) return;
      if (!open) {
        // Clicking the already-centered card even during the brief ~30ms WebGL mount opens it seamlessly!
        if (!startedOnHero && startedFanIdx === activeIndex && carouselMode === 'focused') {
          pendingOpenAfterSnap = true;
          if (webglHeroReady) flip();
          return;
        }
        // Clicking any gliding card OR any side card smoothly slides it to center!
        if (!startedOnHero && startedFanIdx >= 0) {
          focusCardSmoothly(startedFanIdx);
          return;
        }
        // Clicking empty background while focused resumes continuous left-to-right gliding!
        if (!startedOnHero && startedFanIdx < 0 && carouselMode === 'focused') {
          resumeLeftToRightGlide();
          return;
        }
      }
      if (startedOnHero || open) {
        const handledHotspot = scene?.tapAt ? scene.tapAt(event.clientX, event.clientY) : false;
        if (!handledHotspot) {
          const onCard = scene?.hitCard ? scene.hitCard(event.clientX, event.clientY) : true;
          if (onCard) {
            flip();
          } else if (open) {
            // Clicking empty desk outside the opened card smoothly closes it!
            setOpenState(false);
          }
        }
      }
    } else if (!open) {
      const horizontalEnough = Math.abs(dx) > Math.abs(dy) * 1.25;
      if (swipeMode && horizontalEnough && (Math.abs(dx) > 36 || Math.abs(vx) > 260)) {
        // Inertial flick projection based on release velocity
        const flickCards = clamp(-vx / (cardPx * 2.6), -1.35, 1.35);
        const target = wrapIdx(Math.round(trackPos + flickCards));
        focusCardSmoothly(target);
      } else if (swipeMode) {
        if (carouselMode === 'focused' && webglHeroReady) {
          scene?.setPaused?.(false);
          canvas.classList.remove('is-switching');
        }
        renderConveyorPositions();
      } else if (
        startedOnHero &&
        Math.abs(dx) > 105 &&
        Math.abs(dx) > Math.abs(dy) * 2.0 &&
        Math.abs(vx) > 620
      ) {
        stepStyle(dx < 0 ? 1 : -1);
      } else if (!reduced.matches && startedOnHero) {
        scene?.releaseOrbit(vx, vy);
      }
    } else if (!reduced.matches) {
      scene?.releaseOrbit(vx, vy);
    }

    if (event.pointerType !== 'mouse') {
      scene?.setPointer(0, 0, false, 0, 0);
    }
  });

  stage.addEventListener('pointercancel', () => {
    down = null;
    dragOffsetCards = 0;
    renderConveyorPositions();
    scene?.releaseOrbit(0, 0);
    scene?.setPointer(0, 0, false, 0, 0);
  });

  stage.addEventListener('pointerleave', () => {
    if (!down) {
      setHoveredFan(-1);
      if (carouselMode === 'focused' && webglHeroReady) {
        scene?.setPointer(0, 0, false, 0, 0);
      }
    }
  });

  window.addEventListener('resize', () => {
    refreshStageGeo();
    renderConveyorPositions();
  });

  window.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (event.key === 'Escape') setDrawerOpen(false);
      return;
    }
    if (event.key.toLowerCase() === 'o' || event.key === ' ') {
      event.preventDefault();
      flip();
    } else if (event.key === 'ArrowRight') {
      stepStyle(1);
    } else if (event.key === 'ArrowLeft') {
      stepStyle(-1);
    } else if (event.key === 'Escape') {
      if (!drawer.classList.contains('is-closed')) {
        setDrawerOpen(false);
      } else if (open) {
        setOpenState(false);
      } else if (carouselMode === 'focused') {
        resumeLeftToRightGlide();
      }
    }
  });
}

async function init() {
  statusLine.textContent = '';
  loadInitialPersonalizedState();
  ambientBg = createAmbientBackground(ambientCanvas);
  createMusicBox($('#music-toggle'));
  buildFanDeck();
  renderStyleSwitcher();
  syncAccessibleDom();
  refreshStageGeo();
  attachControls();

  // Start in smooth left-to-right gliding conveyor by default; if opened from a personalized link/file, focus that card directly!
  if (hasPersonalizedStart || reduced.matches) {
    carouselMode = 'focused';
    trackPos = activeIndex;
    syncGlideButton();
    renderConveyorPositions();
    await mountWebGLStyle(activeIndex, { revealWhenReady: true });
    lastFrameMs = performance.now();
    requestAnimationFrame(tickConveyor);
    // Quietly pre-warm the remaining 4 cards in idle GPU slices so future switches are 0ms!
    window.setTimeout(() => startBackgroundPoolPrewarm(activeIndex), 350);
  } else {
    carouselMode = 'glide';
    trackPos = activeIndex;
    syncGlideButton();
    renderConveyorPositions();
    // Start the 60/120fps conveyor IMMEDIATELY so gliding is buttery smooth from frame 1!
    lastFrameMs = performance.now();
    requestAnimationFrame(tickConveyor);
    // Quietly build initial card bounds & pre-warm ALL 5 cards into the hot GPU pool in idle slices!
    await mountWebGLStyle(activeIndex, { revealWhenReady: false });
    await scenePool[activeIndex]?.warmGPU?.(isMotionBusy);
    refreshStageGeo();
    renderConveyorPositions();
    startBackgroundPoolPrewarm(activeIndex);
  }

  // Expose lightweight pool diagnostic hook for performance verification
  window.__getCardPoolStats = () => ({
    warmCount: scenePool.filter(Boolean).length,
    gpuWarmedCount: scenePool.filter((s) => s?.isGpuWarmed?.()).length,
    total: N,
    activeIndex,
    mountedStyleIdx,
    carouselMode,
    webglHeroReady,
  });
}

const canBoot = location.protocol !== 'file:' || Boolean(window.__EMBEDDED_ASSETS__);
if (canBoot) {
  init().catch((error) => {
    statusLine.textContent = `无法读取贺卡，请检查本地服务和配置。${error.message}`;
  });
}
