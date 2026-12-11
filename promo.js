/**
 * Deterministic 9:16 (1080x1920) 3D WebGL2 Xiaohongshu Promo Video Engine.
 *
 * Uses the project's REAL 3D paper-cut assets, REAL baked cold-press relief &
 * metallic gold foil PBR maps, REAL LampGate shader, REAL bend.js paper
 * curvature, REAL 5-card fanned deck, and REAL 12-layer animated left-page
 * collage + handwritten right insert sheet.
 *
 * Every visual element is a pure deterministic function of time `t` in [0, 20.0]
 * so frame-by-frame capture produces zero frame drops and exact 108-BPM sync.
 */
import * as THREE from './vendor/three.module.min.js';
import { CARD_STYLES } from './cards.js';
import {
  CARD_W,
  CARD_H,
  CARD_THICKNESS,
  SHEET_W,
  SHEET_H,
  SHEET_THICKNESS,
  BEND_SEGMENTS,
  OPEN_MAX,
  LAYER_BACKING_DEPTH,
  layerZ,
  layerFrame,
} from './layout.js';
import { captureBendBuffers, applyBow } from './bend.js';
import {
  createInsideLeftCanvas,
  createInsideRightBaseCanvas,
  createBlankSheetCanvas,
  createBackCanvas,
  createCardShadowTexture,
  buildPaperNormalTile,
  CARD_SHADOW_PAD_X,
  CARD_SHADOW_PAD_Y,
  CARD_SHADOW_OFFSET,
} from './surfaces.js';
import { createLampGate } from './lampGate.js';
import { drawCardSlotsOnSheet } from './slotText.js';

const W = 1080;
const H = 1920;
const DURATION = 20.0;
const BEAT = 60 / 108; // 0.555556s (36 beats = 20.0s exact)

const params = new URLSearchParams(location.search);
const isClean = params.get('clean') === '1';
const isDebug = params.get('debug') === '1';
const isSafe = params.get('safe') === '1';

if (isClean) document.body.classList.add('is-export');
if (isDebug) document.body.classList.add('show-debug');
if (isSafe) document.body.classList.add('show-safe');

const viewportEl = document.getElementById('viewport');
const canvas = document.getElementById('gl-canvas');
const line1El = document.getElementById('line-1');
const line2El = document.getElementById('line-2');
const line2WrapEl = document.getElementById('line-2-wrap');
const goldBarEl = document.getElementById('gold-bar');
const subLineEl = document.getElementById('sub-line');
const styleCaptionEl = document.getElementById('style-caption');
const swatchDotEl = document.getElementById('swatch-dot');
const swatchNameEl = document.getElementById('swatch-name');
const finaleCtaEl = document.getElementById('finale-cta');
const swipeCueEl = document.getElementById('swipe-cue');

function fitPreviewScale() {
  if (isClean) return;
  const s = Math.min((window.innerWidth - 24) / W, (window.innerHeight - 24) / H, 1);
  viewportEl.style.transform = `scale(${s.toFixed(4)})`;
}
fitPreviewScale();
window.addEventListener('resize', fitPreviewScale);

/* ── Deterministic math & easing helpers ── */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const invLerp = (a, b, v) => clamp((v - a) / (b - a), 0, 1);
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const easeInOutCubic = (t) => {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const smoothstep = (e0, e1, x) => {
  const t = invLerp(e0, e1, x);
  return t * t * (3 - 2 * t);
};
const hash1 = (n) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
};

/* ── Asset helpers ── */
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Image load failed: ${src}`));
    img.src = src;
  });
}

async function loadJSON(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${src}`);
  return res.json();
}

function makeTexture(source, anisotropy, isColor = true) {
  const tex = new THREE.Texture(source);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function pixelsToCanvas(pixels) {
  const size = Math.round(Math.sqrt(pixels.length / 4));
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) ctx.putImageData(new ImageData(pixels, size, size), 0, 0);
  return c;
}

function makeGlowCanvas() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2 - 4);
  g.addColorStop(0, 'rgba(255, 245, 200, 0.95)');
  g.addColorStop(0.28, 'rgba(255, 208, 110, 0.55)');
  g.addColorStop(0.62, 'rgba(255, 180, 75, 0.16)');
  g.addColorStop(1, 'rgba(255, 180, 75, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}

function makeSparkleCanvas() {
  const s = 64;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.32, 'rgba(255,244,205,0.85)');
  g.addColorStop(1, 'rgba(255,244,205,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  return c;
}

function createRoomEnvironment() {
  const envScene = new THREE.Scene();
  const geometry = new THREE.BoxGeometry();
  geometry.deleteAttribute('uv');
  const room = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ side: THREE.BackSide }));
  room.position.set(-0.75, 13.2, 0.7);
  room.scale.set(31.7, 28.3, 28.6);
  envScene.add(room);
  const mainLight = new THREE.PointLight(0xffffff, 900, 28, 2);
  mainLight.position.set(0.4, 16.2, 0.3);
  envScene.add(mainLight);
  const softboxes = [
    [-4.2, 4.8, 13.8, 11.0, 8.0, 0.2, 0xfff8ec, 6.8],
    [3.8, 1.4, 14.2, 10.0, 7.5, 0.2, 0xfffaf2, 3.6],
  ];
  for (const s of softboxes) {
    const panel = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({ color: new THREE.Color(s[6]).multiplyScalar(s[7]) }),
    );
    panel.position.set(s[0], s[1], s[2]);
    panel.scale.set(s[3], s[4], s[5]);
    envScene.add(panel);
  }
  return envScene;
}

/* ── Build a complete 3D interactive card (full 12-layer cover + bendable spread + 12-layer left collage) ── */
async function buildFull3DCard(style, { renderer, envRT, maxAnisotropy, paperNormalTex, lampGate, glowTex, shadowTex }) {
  const artRoot = style.artRoot.replace(/\/$/, '');
  const resolveAsset = (rel) => `${artRoot}/${rel.replace(/^\.\//, '')}`;
  const layout = await loadJSON(`${artRoot}/art/layout.json`);

  let bakedByName = null;
  try {
    const manifest = await loadJSON(`${artRoot}/art/baked/manifest.json`);
    bakedByName = new Map(manifest.entries.map((e) => [e.name, e]));
  } catch {
    bakedByName = null;
  }
  const baked = (name) => {
    const entry = bakedByName && bakedByName.get(name);
    if (!entry || !entry.normal) return Promise.resolve(null);
    return Promise.all([
      loadImage(`${artRoot}/art/baked/${entry.normal}`),
      loadImage(`${artRoot}/art/baked/${entry.surface}`),
    ]).then(([normal, surface]) => ({ normal, surface }));
  };

  const baseImg = await loadImage(resolveAsset(layout.base));
  const coverRelief = await baked('base');
  const itemImages = await Promise.all(
    (layout.items || []).map(async (it) => ({
      spec: it,
      img: await loadImage(resolveAsset(it.src)),
      relief: await baked(`layer-${it.id}`),
    })),
  );

  const root = new THREE.Group();
  const center = new THREE.Group();
  root.add(center);

  // Soft studio contact shadow beneath card
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.82,
  });
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(CARD_W * CARD_SHADOW_PAD_X, CARD_H * CARD_SHADOW_PAD_Y),
    shadowMat,
  );
  shadowPlane.position.set(CARD_SHADOW_OFFSET.x, CARD_SHADOW_OFFSET.y, CARD_SHADOW_OFFSET.z);
  root.add(shadowPlane);

  const edgeMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(style.edgeColor || '#e6ddd1'),
    roughness: 0.9,
    metalness: 0,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.8, 0.8),
  });

  const coverMat = new THREE.MeshStandardMaterial({
    map: makeTexture(baseImg, maxAnisotropy),
    roughness: coverRelief ? 1 : 0.84,
    metalness: coverRelief ? 1 : 0.02,
    normalMap: coverRelief ? makeTexture(coverRelief.normal, maxAnisotropy, false) : paperNormalTex,
    normalScale: new THREE.Vector2(1, 1),
    roughnessMap: coverRelief ? makeTexture(coverRelief.surface, maxAnisotropy, false) : null,
    metalnessMap: coverRelief ? makeTexture(coverRelief.surface, maxAnisotropy, false) : null,
    envMap: envRT.texture,
    envMapIntensity: 0.72,
  });

  const insideLeftMat = new THREE.MeshPhysicalMaterial({
    map: makeTexture(createInsideLeftCanvas(baseImg, null, style), maxAnisotropy),
    roughness: 0.86,
    metalness: 0.01,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.9, 0.9),
  });
  const insideRightBaseMat = new THREE.MeshPhysicalMaterial({
    map: makeTexture(createInsideRightBaseCanvas(style), maxAnisotropy),
    roughness: 0.86,
    metalness: 0.01,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.9, 0.9),
  });

  const sheetCanvas = createBlankSheetCanvas(style);
  await drawCardSlotsOnSheet(sheetCanvas, style.defaultCard);
  const insideRightSheetMat = new THREE.MeshPhysicalMaterial({
    map: makeTexture(sheetCanvas, maxAnisotropy),
    roughness: 0.82,
    metalness: 0.01,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.7, 0.7),
  });

  const backMat = new THREE.MeshStandardMaterial({
    map: makeTexture(createBackCanvas(baseImg, null, layout.backLine || style.name, style), maxAnisotropy),
    roughness: 0.88,
    metalness: 0.01,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.9, 0.9),
  });

  for (const m of [edgeMat, coverMat, insideLeftMat, insideRightBaseMat, insideRightSheetMat, backMat]) {
    lampGate.install(m);
  }

  const rightGeo = new THREE.BoxGeometry(CARD_W, CARD_H, CARD_THICKNESS, BEND_SEGMENTS, 1, 1);
  const rightMesh = new THREE.Mesh(rightGeo, [edgeMat, edgeMat, edgeMat, edgeMat, insideRightBaseMat, backMat]);
  rightMesh.position.set(CARD_W / 2, 0, 0);
  rightMesh.castShadow = true;
  rightMesh.receiveShadow = true;
  center.add(rightMesh);

  const sheetGeo = new THREE.BoxGeometry(SHEET_W, SHEET_H, SHEET_THICKNESS, BEND_SEGMENTS, 1, 1);
  const sheetMesh = new THREE.Mesh(sheetGeo, [edgeMat, edgeMat, edgeMat, edgeMat, insideRightSheetMat, edgeMat]);
  sheetMesh.position.set(CARD_W / 2, 0, CARD_THICKNESS * 0.5 + 0.005);
  sheetMesh.castShadow = true;
  sheetMesh.receiveShadow = true;
  center.add(sheetMesh);

  const frontPivot = new THREE.Group();
  frontPivot.position.set(0, 0, CARD_THICKNESS * 0.5 + 0.026);
  center.add(frontPivot);

  const frontGeo = new THREE.BoxGeometry(CARD_W, CARD_H, CARD_THICKNESS, BEND_SEGMENTS, 1, 1);
  const coverMesh = new THREE.Mesh(frontGeo, [edgeMat, edgeMat, edgeMat, edgeMat, coverMat, insideLeftMat]);
  coverMesh.position.set(CARD_W / 2, 0, CARD_THICKNESS * 0.5);
  coverMesh.castShadow = true;
  coverMesh.receiveShadow = true;
  frontPivot.add(coverMesh);

  // Lifted 3D paper-cut cover pieces (with slightly boosted lift factor for crisp 3/4 video depth!)
  const backingTone = new THREE.Color(0.74, 0.7, 0.64);
  const lifted = itemImages.map((item, idx) => {
    const f = layerFrame(item.spec.box, item.img.width, item.img.height);
    const geo = new THREE.PlaneGeometry(f.w, f.h, 16, 1);
    geo.translate(f.cx, f.cy, layerZ(item.spec.lift * 1.45));
    const map = makeTexture(item.img, maxAnisotropy);
    const mat = item.relief
      ? new THREE.MeshStandardMaterial({
          map,
          normalMap: makeTexture(item.relief.normal, maxAnisotropy, false),
          metalnessMap: makeTexture(item.relief.surface, maxAnisotropy, false),
          roughnessMap: makeTexture(item.relief.surface, maxAnisotropy, false),
          metalness: 1,
          roughness: 1,
          envMap: envRT.texture,
          envMapIntensity: 0.98,
          alphaTest: 0.5,
        })
      : new THREE.MeshStandardMaterial({ map, roughness: 0.8, metalness: 0, alphaTest: 0.5 });
    lampGate.install(mat, 1);

    const backingMat = new THREE.MeshStandardMaterial({
      map,
      color: backingTone,
      roughness: 0.9,
      alphaTest: 0.5,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const backing = new THREE.Mesh(geo, backingMat);
    backing.position.z = -LAYER_BACKING_DEPTH * 1.4;
    backing.castShadow = true;
    mesh.add(backing);
    coverMesh.add(mesh);

    return {
      mesh,
      geo,
      bob: item.spec.bob || 0,
      phase: idx * 1.3,
      bend: captureBendBuffers(geo),
    };
  });

  // Cover warm window/cabin glow
  let coverGlow = null;
  if (layout.glow && Array.isArray(layout.glow.at)) {
    const coverW = (layout.size && layout.size[0]) || 940;
    const coverH = (layout.size && layout.size[1]) || 1316;
    const gMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: new THREE.Color(layout.glow.color || '#ffd27a'),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const sp = new THREE.Sprite(gMat);
    const gx = (layout.glow.at[0] / coverW) * CARD_W;
    const gy = (0.5 - layout.glow.at[1] / coverH) * CARD_H;
    sp.position.set(gx, gy, CARD_THICKNESS + 0.055);
    const gs = (layout.glow.size ?? 0.55) * 1.1;
    sp.scale.set(gs, gs, 1);
    frontPivot.add(sp);
    coverGlow = { sprite: sp, mat: gMat };
  }

  // Dynamic 12-layer 3D Left-Page Pop-Out Collage
  const leftCollageRoot = new THREE.Group();
  leftCollageRoot.visible = false;
  coverMesh.add(leftCollageRoot);

  const itemById = new Map(itemImages.map((it) => [it.spec.id, it]));
  const itemBySrc = new Map(itemImages.map((it) => [it.spec.src, it]));
  const leftPieces = [];
  let leftGlow = null;

  if (style.leftCollage && Array.isArray(style.leftCollage.pieces)) {
    for (let idx = 0; idx < style.leftCollage.pieces.length; idx += 1) {
      const ps = style.leftCollage.pieces[idx];
      const cached = itemById.get(ps.id) || itemBySrc.get(ps.src);
      const img = cached ? cached.img : await loadImage(resolveAsset(ps.src));
      const relief = cached ? cached.relief : await baked(`layer-${ps.id}`);

      const w = ps.w || 0.5;
      const h = w * (img.height / Math.max(1, img.width));
      const geo = new THREE.PlaneGeometry(w, h, 1, 1);
      const map = makeTexture(img, maxAnisotropy);
      const mat = relief
        ? new THREE.MeshStandardMaterial({
            map,
            normalMap: makeTexture(relief.normal, maxAnisotropy, false),
            metalnessMap: makeTexture(relief.surface, maxAnisotropy, false),
            roughnessMap: makeTexture(relief.surface, maxAnisotropy, false),
            metalness: 1,
            roughness: 1,
            envMap: envRT.texture,
            envMapIntensity: 0.98,
            alphaTest: 0.5,
          })
        : new THREE.MeshStandardMaterial({ map, roughness: 0.78, metalness: 0.08, alphaTest: 0.5 });
      lampGate.install(mat, 1);

      const backingMat = new THREE.MeshStandardMaterial({
        map,
        color: backingTone,
        roughness: 0.9,
        alphaTest: 0.5,
      });

      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const backing = new THREE.Mesh(geo, backingMat);
      backing.position.z = -LAYER_BACKING_DEPTH * 1.2;
      backing.castShadow = true;
      mesh.add(backing);

      const animGroup = new THREE.Group();
      animGroup.rotation.y = Math.PI;
      animGroup.add(mesh);

      const holder = new THREE.Group();
      holder.add(animGroup);
      leftCollageRoot.add(holder);

      leftPieces.push({
        holder,
        animGroup,
        localX: -(ps.x || 0),
        localY: ps.y || 0,
        lift: (ps.lift || 0.022) * 1.35,
        anim: ps.anim || 'float',
        speed: ps.speed || 1.2,
        amp: ps.amp ?? 0.04,
        phase: idx * 1.17 + 0.4,
      });
    }

    if (style.leftCollage.glow) {
      const lg = style.leftCollage.glow;
      const lMat = new THREE.SpriteMaterial({
        map: glowTex,
        color: new THREE.Color(lg.color || '#ffd98a'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const lSp = new THREE.Sprite(lMat);
      lSp.position.set(-(lg.x || 0), lg.y || 0.3, -(CARD_THICKNESS * 0.5 + 0.06));
      const s = lg.size || 0.88;
      lSp.scale.set(s, s, 1);
      leftCollageRoot.add(lSp);
      leftGlow = { sprite: lSp, mat: lMat };
    }
  }

  const bends = {
    cover: captureBendBuffers(frontGeo),
    right: captureBendBuffers(rightGeo),
    sheet: captureBendBuffers(sheetGeo),
  };

  function setPose(openFrac, elapsed) {
    const p = clamp(openFrac, 0, 1);
    const angle = p * OPEN_MAX;
    const bowMix = Math.sin(Math.min(Math.PI, p) * Math.PI);
    const bend = 0.24 * bowMix;

    frontPivot.rotation.y = -angle;
    applyBow(frontGeo, CARD_W, bend, bends.cover);
    for (const lm of lifted) {
      applyBow(lm.geo, CARD_W, bend, lm.bend);
      lm.mesh.position.z = Math.sin(elapsed * 2.2 + lm.phase) * lm.bob;
    }
    applyBow(rightGeo, CARD_W, bend * 0.35, bends.right);
    applyBow(sheetGeo, SHEET_W, bend * 0.35, bends.sheet);

    const shade = 1 - 0.35 * bowMix;
    insideLeftMat.color.setRGB(1, 1, 1).multiplyScalar(shade);
    center.position.x = (-CARD_W / 2) * (1 - p);

    const footLeft = Math.min(0, CARD_W * Math.cos(angle));
    const footW = CARD_W - footLeft;
    shadowPlane.position.x = center.position.x + (footLeft + CARD_W) / 2 + CARD_SHADOW_OFFSET.x;
    shadowPlane.scale.set(
      (footW + CARD_W * (CARD_SHADOW_PAD_X - 1)) / (CARD_W * CARD_SHADOW_PAD_X),
      1,
      1,
    );

    if (coverGlow) {
      const flick = 1 + Math.sin(elapsed * 5.2) * 0.08 + Math.sin(elapsed * 13.7) * 0.04;
      coverGlow.sprite.visible = p < 0.7;
      coverGlow.mat.opacity = clamp(0.7 * flick * (1 - p * 1.4), 0, 1);
    }

    // Left-page 12-layer animated 3D collage
    const showLeft = p > 0.1;
    leftCollageRoot.visible = showLeft;
    if (showLeft) {
      const pop = smoothstep(0.22, 0.92, p);
      for (let i = 0; i < leftPieces.length; i += 1) {
        const lp = leftPieces[i];
        const ph = elapsed * lp.speed + lp.phase;
        let dx = 0;
        let dy = 0;
        let dz = 0;
        let rotZ = 0;
        let scaleMul = 1;

        switch (lp.anim) {
          case 'spin':
            rotZ = elapsed * lp.speed * 1.35;
            scaleMul = 1 + Math.sin(elapsed * 1.5 + lp.phase) * lp.amp;
            break;
          case 'pendulum':
            rotZ = Math.sin(ph) * lp.amp * 1.25;
            dx = Math.sin(ph) * 0.016;
            break;
          case 'sway':
            rotZ = Math.sin(ph) * lp.amp * 1.2;
            dy = Math.sin(ph * 0.8) * 0.01;
            break;
          case 'drift':
            dx = Math.sin(ph) * lp.amp * 1.3;
            dy = Math.cos(ph * 0.85) * 0.014;
            break;
          case 'perch': {
            const chirp = Math.pow(Math.max(0, Math.sin(ph * 0.75)), 5);
            rotZ = Math.sin(ph) * lp.amp + chirp * 0.16;
            dy = chirp * 0.025;
            break;
          }
          case 'rock':
            rotZ = Math.sin(ph) * lp.amp * 1.3;
            dy = Math.abs(Math.sin(ph)) * 0.022;
            break;
          case 'float':
            dy = Math.sin(ph) * lp.amp * 1.25;
            break;
          case 'breathe':
            scaleMul = 1 + Math.sin(ph) * lp.amp * 1.3;
            break;
          case 'twinkle':
            scaleMul = 1 + Math.sin(ph) * lp.amp * 1.25;
            rotZ = Math.sin(ph * 0.5) * 0.18;
            break;
          default:
            dy = Math.sin(ph) * 0.012;
        }

        const x0 = lp.localX - dx;
        const z0 = -(CARD_THICKNESS * 0.5 + lp.lift * pop + dz);
        if (Math.abs(bend) < 5e-4) {
          lp.holder.position.set(x0, lp.localY + dy, z0);
          lp.holder.rotation.y = 0;
        } else {
          const k = bend / CARD_W;
          const half = CARD_W / 2;
          const th = k * (x0 + half);
          const s = Math.sin(th);
          const c = Math.cos(th);
          lp.holder.position.set(s / k - s * z0 - half, lp.localY + dy, (1 - c) / k + c * z0);
          lp.holder.rotation.y = -th;
        }
        lp.animGroup.rotation.z = rotZ;
        lp.animGroup.scale.setScalar((0.84 + 0.16 * pop) * scaleMul);
      }

      if (leftGlow) {
        const flick = 1 + Math.sin(elapsed * 5.4) * 0.1 + Math.sin(elapsed * 12.1) * 0.05;
        leftGlow.mat.opacity = clamp(0.68 * pop * flick, 0, 1);
      }
    }
  }

  return { root, setPose, shadowMat };
}

/* ── Build a lightweight 3D fanned card slab (for side wing cards in the 5-card carousel) ── */
async function buildWingCard(style, { maxAnisotropy, paperNormalTex, shadowTex }) {
  const artRoot = style.artRoot.replace(/\/$/, '');
  const coverImg = await loadImage(`${artRoot}/art/cover.webp`);
  const root = new THREE.Group();

  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.72,
  });
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(CARD_W * CARD_SHADOW_PAD_X, CARD_H * CARD_SHADOW_PAD_Y),
    shadowMat,
  );
  shadow.position.set(CARD_SHADOW_OFFSET.x, CARD_SHADOW_OFFSET.y, -0.09);
  root.add(shadow);

  const edge = new THREE.MeshStandardMaterial({
    color: new THREE.Color(style.edgeColor || '#e6ddd1'),
    roughness: 0.9,
  });
  const face = new THREE.MeshStandardMaterial({
    map: makeTexture(coverImg, maxAnisotropy),
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.82,
    metalness: 0.08,
  });

  const slab = new THREE.Mesh(new THREE.BoxGeometry(CARD_W, CARD_H, CARD_THICKNESS * 1.4), [
    edge, edge, edge, edge, face, edge,
  ]);
  slab.castShadow = true;
  slab.receiveShadow = true;
  root.add(slab);

  return { root, face, shadowMat };
}

/* ── Kinetic Copy Choreography (Strictly inside Xiaohongshu Safe Zones, Zero Overlap!) ── */
const BEATS = [
  { t0: 0.0,  t1: 2.62, l1: '别再只发一句', l2: '圣诞快乐了',   sub: '',                     gold: true  },
  { t0: 2.86, t1: 5.95, l1: '12层真实纸雕', l2: '流动动态烫金', sub: '棉纸肌理 · 扫光即闪',   gold: true  },
  { t0: 6.22, t1: 10.95,l1: '五款手绘典藏', l2: '左右一滑换款', sub: '每一张都是独立 3D 纸艺', gold: false },
  { t0: 11.25,t1: 14.15,l1: '轻轻一翻',     l2: '内页活起来',   sub: '立体雪花 · 暖光街灯 · 火漆邮戳', gold: true },
  { t0: 14.35,t1: 16.52,l1: '手写祝福信笺', l2: '字句随心写',   sub: '多种字体与墨色实时定制', gold: false },
  { t0: 16.82,t1: 20.05,l1: '把仪式感',     l2: '折进纸里寄给TA', sub: '',                   gold: true  },
];

function updateCopyAt(t) {
  let active = null;
  for (const b of BEATS) {
    if (t >= b.t0 && t <= b.t1) {
      active = b;
      break;
    }
  }
  if (!active) {
    line1El.style.opacity = '0';
    line2WrapEl.style.opacity = '0';
    subLineEl.style.opacity = '0';
    return;
  }

  const localT = t - active.t0;
  const remT = active.t1 - t;
  const isFinal = active === BEATS[BEATS.length - 1];

  const in1 = easeOutCubic(invLerp(0.0, 0.36, localT));
  const in2 = easeOutCubic(invLerp(0.14, 0.50, localT));
  const inSub = easeOutCubic(invLerp(0.28, 0.62, localT));
  const outAll = isFinal ? 1 : easeOutCubic(invLerp(0.0, 0.24, remT));

  line1El.textContent = active.l1;
  line2El.textContent = active.l2;
  subLineEl.textContent = active.sub;

  line1El.style.opacity = (in1 * outAll).toFixed(3);
  line1El.style.transform = `translateY(${((1 - in1) * 28 - (1 - outAll) * 18).toFixed(1)}px)`;

  line2WrapEl.style.opacity = (in2 * outAll).toFixed(3);
  line2WrapEl.style.transform = `translateY(${((1 - in2) * 32 - (1 - outAll) * 18).toFixed(1)}px)`;

  goldBarEl.style.opacity = active.gold ? (in2 * outAll).toFixed(3) : '0';
  goldBarEl.style.transform = `scaleX(${(easeOutCubic(invLerp(0.24, 0.72, localT))).toFixed(3)})`;

  subLineEl.style.opacity = active.sub ? (inSub * outAll).toFixed(3) : '0';
  subLineEl.style.transform = `translateY(${((1 - inSub) * 20).toFixed(1)}px)`;
}

/* ── Main Initialization ── */
async function init() {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearAlpha(0);

  const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const scene = new THREE.Scene();

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(createRoomEnvironment(), 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.28;

  scene.add(new THREE.AmbientLight(0xfff9f8, 1.34));
  scene.add(new THREE.HemisphereLight(0xfffaf6, 0xe0d2cc, 0.48));

  const key = new THREE.DirectionalLight(0xfff8f0, 1.5);
  key.position.set(6.5, 5.0, 4.2);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -5;
  key.shadow.camera.right = 5;
  key.shadow.camera.top = 5;
  key.shadow.camera.bottom = -5;
  key.shadow.bias = -0.0005;
  scene.add(key);

  const rim = new THREE.DirectionalLight(0xdce8ff, 0.65);
  rim.position.set(-5.5, -1.8, 3.0);
  scene.add(rim);

  const lampGate = createLampGate();
  const hoverLamp = new THREE.PointLight(0xfff4de, 1.85, 3.2, 1.3);
  scene.add(hoverLamp);

  const paperNormalTex = makeTexture(pixelsToCanvas(buildPaperNormalTile(512, 24)), maxAnisotropy, false);
  paperNormalTex.wrapS = THREE.RepeatWrapping;
  paperNormalTex.wrapT = THREE.RepeatWrapping;
  paperNormalTex.repeat.set(3.5, 3.5 * (CARD_H / CARD_W));

  const shadowTex = makeTexture(createCardShadowTexture(), maxAnisotropy);
  const glowTex = makeTexture(makeGlowCanvas(), maxAnisotropy);
  const sparkleTex = makeTexture(makeSparkleCanvas(), maxAnisotropy);

  const shared = { renderer, envRT, maxAnisotropy, paperNormalTex, lampGate, glowTex, shadowTex };

  // Build full 3D hero models for the 3 featured hero cards: pine-robin (2), crimson-shop (3), frost-village (0)
  // and lightweight crisp 3D slabs for all 5 wing slots in the fanned showcase!
  const [heroPine, heroCrimson, heroFrost, ...wingCards] = await Promise.all([
    buildFull3DCard(CARD_STYLES[2], shared),
    buildFull3DCard(CARD_STYLES[3], shared),
    buildFull3DCard(CARD_STYLES[0], shared),
    ...CARD_STYLES.map((s) => buildWingCard(s, shared)),
  ]);

  const stageGroup = new THREE.Group();
  stageGroup.position.set(0, -0.34, 0);
  scene.add(stageGroup);

  const heroes = { 2: heroPine, 3: heroCrimson, 0: heroFrost };
  for (const h of Object.values(heroes)) {
    h.root.visible = false;
    stageGroup.add(h.root);
  }
  for (const w of wingCards) {
    w.root.visible = false;
    stageGroup.add(w.root);
  }

  // Deterministic ambient champagne-gold & snow dust motes floating in 3D space
  const dustCount = 72;
  const dustPos = new Float32Array(dustCount * 3);
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustMat = new THREE.PointsMaterial({
    map: sparkleTex,
    color: 0xe2ba5c,
    size: 0.14,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  stageGroup.add(dustPoints);

  // Deterministic golden burst sparkles that erupt right when the card opens at Beat 20 (t = 11.11s)
  const burstCount = 96;
  const burstPos = new Float32Array(burstCount * 3);
  const burstGeo = new THREE.BufferGeometry();
  burstGeo.setAttribute('position', new THREE.BufferAttribute(burstPos, 3));
  const burstMat = new THREE.PointsMaterial({
    map: sparkleTex,
    color: 0xf0c250,
    size: 0.2,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const burstPoints = new THREE.Points(burstGeo, burstMat);
  stageGroup.add(burstPoints);

  const camera = new THREE.PerspectiveCamera(32, W / H, 0.1, 100);

  // Helper: place all 5 cards in a continuous floating circular fan parameterized by continuous `centerSlot`
  function positionFan(centerSlot, fanSpread, activeHeroIdx, elapsed) {
    const N = CARD_STYLES.length;
    for (let i = 0; i < N; i += 1) {
      // Shortest circular distance in [-2.5, +2.5]
      let d = ((i - centerSlot) % N + N) % N;
      if (d > N / 2) d -= N;

      const absD = Math.abs(d);
      const sign = Math.sign(d);
      // Fan geometry tightly composed so all 5 cards peek cleanly in 9:16 vertical!
      const x = d * 1.24 * fanSpread;
      const y = -absD * absD * 0.075 - (1 - fanSpread) * 0.08;
      const z = -absD * 0.42 - (absD > 0.4 ? 0.14 : 0);
      const rotZ = -d * 0.115 * fanSpread;
      const rotY = -sign * Math.min(absD, 1.5) * 0.08 * fanSpread;
      const sc = clamp(1.0 - absD * 0.145, 0.68, 1.0);

      const useFullHero = heroes[i] && absD < 0.48 && i === activeHeroIdx;
      const wc = wingCards[i];
      wc.root.visible = !useFullHero && fanSpread > 0.02;
      wc.root.position.set(x, y + Math.sin(elapsed * 1.4 + i) * 0.015, z);
      wc.root.rotation.set(0.02, rotY, rotZ);
      wc.root.scale.setScalar(sc);

      if (useFullHero) {
        const h = heroes[i];
        h.root.visible = true;
        h.root.position.set(x, y + Math.sin(elapsed * 1.4 + i) * 0.015, z);
        h.root.rotation.set(0.02, rotY, rotZ);
        h.root.scale.setScalar(sc);
        h.setPose(0, elapsed);
      }
    }
  }

  /* ── Pure Deterministic Master Render Function: renderAt(t) ── */
  function renderAt(rawT) {
    const t = clamp(rawT, 0, DURATION);

    // Hide all heroes by default before positioning for current beat
    for (const h of Object.values(heroes)) h.root.visible = false;
    for (const w of wingCards) w.root.visible = false;

    // Default UI states
    styleCaptionEl.style.opacity = '0';
    finaleCtaEl.style.opacity = '0';
    swipeCueEl.style.opacity = '0';

    let camX = 0;
    let camY = 0.05;
    let camZ = 9.0;
    let lookX = 0;
    let lookY = -0.18;
    let lampX = Math.sin(t * 1.9) * 1.1;
    let lampY = Math.cos(t * 1.4) * 0.9;
    let lampZ = 1.65;
    let lampInt = 1.85;

    // ── BEAT 0 (0.00 -> 2.78s): Hook — Pine-Robin 3D Living Sweep ──
    if (t < 5 * BEAT) {
      const p = invLerp(0, 5 * BEAT, t);
      const enter = easeOutCubic(invLerp(0, 0.85, t));
      heroPine.root.visible = true;
      heroPine.root.position.set(0, lerp(-0.35, 0, enter) + Math.sin(t * 1.6) * 0.025, 0);
      heroPine.root.rotation.set(
        lerp(0.14, 0.04, enter),
        lerp(-0.28, 0.22, easeInOutCubic(p)),
        Math.sin(t * 0.9) * 0.012,
      );
      heroPine.root.scale.setScalar(lerp(0.92, 1.0, enter));
      heroPine.setPose(0, t);

      camZ = lerp(11.4, 10.4, easeInOutCubic(p));
      camY = 0.28;
      lookY = 0.14;
      lampX = lerp(-1.1, 1.15, easeInOutCubic(p));
      lampY = lerp(0.95, -0.65, easeInOutCubic(p));
      lampZ = 1.35;
      lampInt = 2.1;

    // ── BEAT 1 (2.78 -> 6.11s): 3/4 Oblique Close-Up on 12-Layer Depth & Gold Foil ──
    } else if (t < 11 * BEAT) {
      const p = invLerp(5 * BEAT, 11 * BEAT, t);
      heroPine.root.visible = true;
      heroPine.root.position.set(0, Math.sin(t * 1.5) * 0.02, 0);

      // Sweep boldly across left & right 3/4 angles so physical Z-layer depth & shadows pop!
      const yaw =
        p < 0.52
          ? lerp(0.22, -0.64, easeInOutCubic(p / 0.52))
          : lerp(-0.64, 0.54, easeInOutCubic((p - 0.52) / 0.48));
      const pitch = lerp(0.04, 0.15, Math.sin(p * Math.PI));
      heroPine.root.rotation.set(pitch, yaw, 0);
      heroPine.root.scale.setScalar(1.0);
      heroPine.setPose(0, t);

      camZ = lerp(10.4, 8.85, Math.sin(clamp(p * 1.1, 0, 1) * Math.PI * 0.85));
      camY = 0.34;
      lookY = 0.22;
      lampX = Math.sin(p * Math.PI * 2.2) * 1.25;
      lampY = Math.cos(p * Math.PI * 1.6) * 1.05;
      lampZ = 1.15;
      lampInt = 2.55;

    // ── BEAT 2 (6.11 -> 11.11s): 5-Card Fanned Gallery + Beat-Synced Swipes ──
    } else if (t < 20 * BEAT) {
      const p = invLerp(11 * BEAT, 20 * BEAT, t);
      const fanIn = easeOutCubic(invLerp(11 * BEAT, 12.6 * BEAT, t));

      // Swipe 1 at Beat 14 (7.78s): 2 (pine-robin) -> 3 (crimson-shop)
      // Swipe 2 at Beat 17 (9.44s): 3 (crimson-shop) -> 5 ≡ 0 (frost-village)
      const s1 = easeInOutCubic(invLerp(13.8 * BEAT, 15.2 * BEAT, t));
      const s2 = easeInOutCubic(invLerp(16.8 * BEAT, 18.2 * BEAT, t));
      const centerSlot = 2 + s1 + s2 * 2;

      const activeHeroIdx = t < 14.5 * BEAT ? 2 : t < 17.5 * BEAT ? 3 : 0;
      positionFan(centerSlot, fanIn, activeHeroIdx, t);

      camZ = lerp(9.4, 14.2, easeOutCubic(invLerp(11 * BEAT, 12.8 * BEAT, t)));
      camY = 0.34;
      lookY = 0.18;
      lampX = Math.sin(t * 2.0) * 1.1;
      lampY = 0.6;
      lampZ = 2.0;

      // Show style badge pill smoothly in lower safe zone
      const styleObj = CARD_STYLES[activeHeroIdx];
      swatchDotEl.style.backgroundColor = styleObj.swatch;
      swatchNameEl.textContent = `${styleObj.name} · 0${activeHeroIdx + 1} / 05`;
      styleCaptionEl.style.opacity = (smoothstep(11.6 * BEAT, 12.4 * BEAT, t) * (1 - smoothstep(19.3 * BEAT, 19.9 * BEAT, t))).toFixed(3);

      // Animated subtle swipe ripple cue during the two beat-synced swipes
      let cueAlpha = 0;
      let cueX = 0;
      if (t >= 13.5 * BEAT && t <= 15.1 * BEAT) {
        const sp = invLerp(13.5 * BEAT, 15.1 * BEAT, t);
        cueAlpha = Math.sin(sp * Math.PI) * 0.85;
        cueX = lerp(120, -120, easeInOutCubic(sp));
      } else if (t >= 16.5 * BEAT && t <= 18.1 * BEAT) {
        const sp = invLerp(16.5 * BEAT, 18.1 * BEAT, t);
        cueAlpha = Math.sin(sp * Math.PI) * 0.85;
        cueX = lerp(130, -130, easeInOutCubic(sp));
      }
      swipeCueEl.style.opacity = cueAlpha.toFixed(3);
      swipeCueEl.style.transform = `translateX(${cueX.toFixed(1)}px) scale(${(0.9 + cueAlpha * 0.15).toFixed(3)})`;

    // ── BEAT 3 (11.11 -> 16.67s): Signature Moment — Real 3D Open + Left 12-Layer Collage + Right Letter ──
    } else if (t < 30 * BEAT) {
      const openFrac = easeInOutCubic(invLerp(20.0 * BEAT, 22.0 * BEAT, t));
      const fanOut = 1 - easeOutCubic(invLerp(20.0 * BEAT, 21.4 * BEAT, t));

      if (fanOut > 0.02) {
        positionFan(0, fanOut * 1.35, 0, t);
      }

      heroFrost.root.visible = true;
      heroFrost.root.position.set(0, 0, 0);
      heroFrost.root.scale.setScalar(1.0);
      heroFrost.setPose(openFrac, t);

      // Camera zooms cleanly onto Left 12-layer Collage (21..25.5), then pans smoothly to Right Letter (25.5..29.5), keeping card strictly below top headline!
      const zoomIn = easeInOutCubic(invLerp(20.0 * BEAT, 22.5 * BEAT, t));
      const panRight = easeInOutCubic(invLerp(25.2 * BEAT, 27.6 * BEAT, t));

      camZ = lerp(14.2, 9.85, zoomIn);
      camX = lerp(0, lerp(-1.14, 1.16, panRight), zoomIn);
      lookX = lerp(0, lerp(-1.14, 1.16, panRight), zoomIn);
      camY = 0.34;
      lookY = 0.22;

      heroFrost.root.rotation.set(
        0.025,
        lerp(0, lerp(0.12, -0.12, panRight), zoomIn),
        0,
      );

      lampX = lookX + Math.sin(t * 2.1) * 0.85;
      lampY = Math.cos(t * 1.7) * 0.75;
      lampZ = 1.4;
      lampInt = 1.95;

    // ── BEAT 4 (16.67 -> 20.00s): Poster Finale — All 5 Fanned Collector Showcase ──
    } else {
      const closeFrac = 1 - easeInOutCubic(invLerp(30.0 * BEAT, 31.6 * BEAT, t));
      const fanReturn = easeOutCubic(invLerp(30.8 * BEAT, 32.8 * BEAT, t));
      const settleCenter = lerp(0, 2, easeInOutCubic(invLerp(30.6 * BEAT, 32.6 * BEAT, t)));

      if (closeFrac > 0.04) {
        heroFrost.root.visible = true;
        heroFrost.root.position.set(0, 0, 0);
        heroFrost.root.rotation.set(0.02, 0, 0);
        heroFrost.root.scale.setScalar(1);
        heroFrost.setPose(closeFrac, t);
      } else {
        positionFan(settleCenter, fanReturn, 2, t);
      }

      const pullOut = easeInOutCubic(invLerp(30.0 * BEAT, 32.6 * BEAT, t));
      camZ = lerp(9.85, 14.3, pullOut);
      camX = lerp(1.16, 0, pullOut);
      lookX = lerp(1.16, 0, pullOut);
      camY = 0.32;
      lookY = 0.16;

      lampX = Math.sin(t * 1.6) * 1.05;
      lampY = 0.55;
      lampZ = 2.1;
      lampInt = 1.75;

      const ctaIn = easeOutCubic(invLerp(31.8 * BEAT, 33.4 * BEAT, t));
      finaleCtaEl.style.opacity = ctaIn.toFixed(3);
      finaleCtaEl.style.transform = `translateY(${((1 - ctaIn) * 20).toFixed(1)}px)`;
    }

    // Update deterministic ambient gold dust motes
    const dAttr = dustGeo.getAttribute('position');
    for (let i = 0; i < dustCount; i += 1) {
      const bx = (hash1(i * 3.1) - 0.5) * 8.4;
      const by = ((hash1(i * 7.3) * 7.6 - t * (0.28 + hash1(i * 11.7) * 0.25)) % 7.6 + 7.6) % 7.6 - 3.8;
      const bz = (hash1(i * 5.9) - 0.5) * 2.4 + 0.4;
      const sway = Math.sin(t * 1.2 + i * 1.7) * 0.16;
      dAttr.setXYZ(i, bx + sway, by, bz);
    }
    dAttr.needsUpdate = true;

    // Update deterministic golden sparkle burst right when card opens (t = 11.11s -> 13.0s)
    const burstAge = t - 20.0 * BEAT;
    if (burstAge >= 0 && burstAge <= 1.85) {
      const bAttr = burstGeo.getAttribute('position');
      for (let i = 0; i < burstCount; i += 1) {
        const ang = hash1(i * 13.1) * Math.PI * 2;
        const spd = 0.75 + hash1(i * 19.7) * 2.1;
        const sx = (hash1(i * 2.3) - 0.5) * 0.45;
        const sy = (hash1(i * 4.7) - 0.5) * 2.2;
        const sz = 0.35 + hash1(i * 8.9) * 0.3;
        const vx = Math.cos(ang) * spd;
        const vy = Math.sin(ang) * spd * 0.75 + 0.45;
        const vz = (hash1(i * 17.3) - 0.15) * 1.3;
        bAttr.setXYZ(
          i,
          sx + vx * burstAge,
          sy + vy * burstAge - 0.42 * burstAge * burstAge,
          sz + vz * burstAge,
        );
      }
      bAttr.needsUpdate = true;
      burstMat.opacity = clamp(1 - burstAge / 1.75, 0, 1) * 0.95;
    } else {
      burstMat.opacity = 0;
    }

    camera.position.set(camX, camY, camZ);
    camera.lookAt(lookX, lookY, 0);

    hoverLamp.position.set(lampX, lampY, lampZ);
    hoverLamp.intensity = lampInt;
    lampGate.update(hoverLamp, camera);

    updateCopyAt(t);
    renderer.render(scene, camera);
  }

  // Warm shader compilation once
  renderAt(0);

  // Expose deterministic frame API for zero-drop MP4 capture
  window.__PROMO_READY = true;
  window.__PROMO_DURATION = DURATION;
  window.__renderAt = renderAt;

  // Interactive autoplay + loop when viewed in browser (disabled in ?clean=1 export mode)
  if (!isClean) {
    let playing = true;
    let curT = 0;
    let lastNow = performance.now();

    const dbgPlay = document.getElementById('dbg-play');
    const dbgScrub = document.getElementById('dbg-scrub');
    const dbgTime = document.getElementById('dbg-time');

    if (dbgPlay) {
      dbgPlay.addEventListener('click', () => {
        playing = !playing;
        dbgPlay.textContent = playing ? '暂停' : '播放';
        lastNow = performance.now();
      });
    }
    if (dbgScrub) {
      dbgScrub.addEventListener('input', () => {
        curT = parseFloat(dbgScrub.value);
        renderAt(curT);
        if (dbgTime) dbgTime.textContent = `${curT.toFixed(2)}s / ${DURATION.toFixed(2)}s`;
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === ' ') {
        e.preventDefault();
        playing = !playing;
        lastNow = performance.now();
      } else if (e.key.toLowerCase() === 'r') {
        curT = 0;
        playing = true;
        lastNow = performance.now();
      }
    });

    const loop = (now) => {
      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      if (playing) {
        curT = (curT + dt) % DURATION;
        renderAt(curT);
        if (dbgScrub) dbgScrub.value = curT.toFixed(3);
        if (dbgTime) dbgTime.textContent = `${curT.toFixed(2)}s / ${DURATION.toFixed(2)}s`;
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
}

init().catch((err) => {
  console.error('Promo init error:', err);
  window.__PROMO_ERROR = String(err);
});
