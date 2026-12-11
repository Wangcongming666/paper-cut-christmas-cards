/**
 * Standalone Three.js greeting-card scene (the "3d-card-master" template).
 *
 * Ports the project's full living-card studio engine into a self-contained,
 * zero-CDN ES module:
 *   - Layered paper-cut cover with real thickness backings and cast shadows
 *   - Baked cold-press cotton relief + metallic gold foil (./art/baked/)
 *   - Pointer Lamp + LampGate shader (glints on foil/ink/pieces, never washes paper)
 *   - Living movers UV-warp shader (sway, flicker, breathe, twitch, pointer wind,
 *     landing greet, and interactive hotspot taps with spring physics)
 *   - Generalized glow (flickering candle/window light that flares on tap) and
 *     ambient particles (snowflakes, gold motes, or petals carried by pointer wind)
 *   - Golden sparkle bursts on card open and hotspot taps
 *   - Free drag-to-orbit with inertia coasting + lifted-piece release impulse
 *   - Real left-hinged opening with paper bowing and mobile-safe framing
 *
 * All imports are relative (same-origin). No remote requests, no repo paths.
 */
import * as THREE from "./vendor/three.module.min.js";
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
} from "./layout.js";
import { captureBendBuffers, applyBow } from "./bend.js";
import {
  stepHinge,
  stepSpring,
  LAYOUT_SPRING,
  LAYOUT_BEND_AMP,
  HINGE_SPRING_REDUCED,
} from "./motion.js";
import {
  STUDIO_BG_HEX,
  createInsideLeftCanvas,
  createInsideRightBaseCanvas,
  createBlankSheetCanvas,
  createBackCanvas,
  createSnowfallCanvas,
  createSnowMaskCanvas,
  createCardShadowTexture,
  buildPaperNormalTile,
  CARD_SHADOW_PAD_X,
  CARD_SHADOW_PAD_Y,
  CARD_SHADOW_OFFSET,
} from "./surfaces.js";
import { createLampGate } from "./lampGate.js";
import {
  DEFAULT_WINTER_LIVE,
  createLiveRuntime,
  kickMovers,
  stepLive,
  packMoverUniforms,
  resolveLiveTap,
  coverLocalToPx,
  coverPxToLocal,
  installMoverShader,
} from "./live.js";
import { createCardParticles, createSparkleTexture } from "./particles.js";
import { drawCardSlotsOnSheet } from "./slotText.js";

/* ── Constants mirrored from the engine ── */

const CAMERA_FOV = 30;
/** Match src/lib/cardStage.ts framing on full-viewport stage with bottom dock. */
const FIT_HEIGHT = 0.66;
const FIT_WIDTH_CLOSED = 0.74;
const FIT_WIDTH_OPEN = 0.86;
const DOCK_RESERVE = 0.08;
const MOBILE_ASPECT_FLOOR = 0.46;

const LAYER_BACKING_TONE = new THREE.Color(0.74, 0.7, 0.64);
const LIFT_SEGMENTS = 16;
const BOW_AMP = LAYOUT_BEND_AMP;

const ORBIT_LIMIT = { yaw: 1.15, pitch: 0.6 };
const ORBIT_PER_PX = { yaw: 0.0065, pitch: 0.005 };
const COAST_DAMPING = 5;

/** Default winter-moonlight atmosphere when layout omits glow/particles/live. */
const DEFAULT_WINTER = {
  snowArea: [218, 140, 504, 655],
  glow: { at: [418, 640], color: "#ffd27a", size: 0.5, intensity: 0.68, flicker: true },
  particles: { kind: "snow", area: [218, 140, 504, 655], count: 40, size: 0.15 },
};

/* ── Studio background, tone-mapped back onto the page colour ── */

function neutralToneMap(c) {
  const start = 0.8 - 0.04;
  const desat = 0.15;
  const x = Math.min(c[0], c[1], c[2]);
  const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  const shifted = c.map((v) => v - offset);
  const peak = Math.max(...shifted);
  if (peak < start) return shifted;
  const d = 1 - start;
  const newPeak = 1 - (d * d) / (peak + d - start);
  const g = 1 - 1 / (desat * (peak - newPeak) + 1);
  return shifted.map((v) => {
    const scaled = (v * newPeak) / peak;
    return scaled + (newPeak - scaled) * g;
  });
}

function studioBackgroundColor() {
  const target = new THREE.Color(STUDIO_BG_HEX);
  const want = [target.r, target.g, target.b];
  let guess = [...want];
  for (let i = 0; i < 40; i += 1) {
    const out = neutralToneMap(guess);
    guess = guess.map((g, k) => Math.max(0, g + (want[k] - out[k]) * 1.5));
  }
  return new THREE.Color(guess[0], guess[1], guess[2]);
}

/* ── Camera framing ── */

function distanceFor(size, fraction, halfFovTan) {
  return size / (fraction * 2 * halfFovTan);
}

function fitStage(cardW, cardH, fovDeg, aspect) {
  const tanV = Math.tan(THREE.MathUtils.degToRad(fovDeg / 2));
  const aspectClosed = aspect < 1 ? Math.max(aspect, MOBILE_ASPECT_FLOOR) : aspect;
  const aspectOpen = Math.max(aspect, MOBILE_ASPECT_FLOOR);
  // Frame closed view wide enough so all 5 fanned cards (-2..+2) sit cleanly in the viewport!
  const fanWidthFactor = aspect < 0.8 ? 1.85 : 2.65;
  return {
    closedZ: Math.max(
      distanceFor(cardH, FIT_HEIGHT, tanV),
      distanceFor(cardW * fanWidthFactor, 0.94, tanV * aspectClosed),
    ),
    openZ: Math.max(
      distanceFor(cardH, 0.68, tanV),
      distanceFor(cardW * 2, FIT_WIDTH_OPEN, tanV * aspectOpen),
    ),
    camYPerZ: -(DOCK_RESERVE / 2) * 2 * tanV,
  };
}

/* ── Shared renderer & decoded asset caches (eliminates multi-hundred-ms stalls on switch) ── */

const sharedRendererByCanvas = new WeakMap();
const imageCache = new Map();
const jsonCache = new Map();
let cachedPaperNormalCanvas = null;
let cachedShadowCanvas = null;
let cachedGlowCanvas = null;
let cachedSnowfallCanvas = null;

function getSharedRenderer(canvas) {
  let entry = sharedRendererByCanvas.get(canvas);
  if (entry) return entry;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
  } catch {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true });
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearAlpha(0);

  const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  let envRT = null;
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    envRT = pmrem.fromScene(createRoomEnvironment(), 0.04);
    pmrem.dispose();
  } catch {
    envRT = null;
  }

  const paperNormalTex = makeTexture(getPaperNormalCanvas(), maxAnisotropy, false);
  paperNormalTex.wrapS = THREE.RepeatWrapping;
  paperNormalTex.wrapT = THREE.RepeatWrapping;
  paperNormalTex.repeat.set(3.5, 3.5 * (CARD_H / CARD_W));
  const shadowTex = makeTexture(getShadowCanvas(), maxAnisotropy);
  const glowTex = makeTexture(getGlowCanvas(), maxAnisotropy);
  const sparkleTex = createSparkleTexture();

  entry = {
    renderer,
    envRT,
    maxAnisotropy,
    paperNormalTex,
    shadowTex,
    glowTex,
    sparkleTex,
  };
  sharedRendererByCanvas.set(canvas, entry);
  return entry;
}

/** Speculatively decode a style's JSON & WebP art off-main-thread (for hover / idle prewarm). */
export async function preloadStyleImages(style = {}) {
  const artRoot = (style.artRoot || ".").replace(/\/$/, "");
  const resolveAsset = (rel) => {
    if (!rel) return "";
    if (/^(https?:|data:|blob:)/.test(rel)) return rel;
    return `${artRoot}/${rel.replace(/^\.\//, "")}`;
  };
  try {
    const layout = await loadJSON(`${artRoot}/art/layout.json`);
    const tasks = [];
    if (layout.base) tasks.push(loadImage(resolveAsset(layout.base)).catch(() => null));
    if (layout.cover) tasks.push(loadImage(resolveAsset(layout.cover)).catch(() => null));
    for (const it of layout.items || []) {
      if (it.src) tasks.push(loadImage(resolveAsset(it.src)).catch(() => null));
    }
    for (const m of layout.motifs || []) {
      if (m.src) tasks.push(loadImage(resolveAsset(m.src)).catch(() => null));
    }
    if (layout.baked !== false) {
      const manifest = await loadJSON(`${artRoot}/art/baked/manifest.json`).catch(() => null);
      if (manifest && Array.isArray(manifest.entries)) {
        for (const e of manifest.entries) {
          if (e.name === "base" || String(e.name || "").startsWith("layer-")) {
            if (e.normal) tasks.push(loadImage(`${artRoot}/art/baked/${e.normal}`).catch(() => null));
            if (e.surface) tasks.push(loadImage(`${artRoot}/art/baked/${e.surface}`).catch(() => null));
          }
        }
      }
    }
    await Promise.all(tasks);
  } catch {
    // Non-fatal speculative preload
  }
}

function getPaperNormalCanvas() {
  if (!cachedPaperNormalCanvas) {
    cachedPaperNormalCanvas = pixelsToCanvas(buildPaperNormalTile(512, 24));
  }
  return cachedPaperNormalCanvas;
}

function getShadowCanvas() {
  if (!cachedShadowCanvas) cachedShadowCanvas = createCardShadowTexture();
  return cachedShadowCanvas;
}

function getGlowCanvas() {
  if (!cachedGlowCanvas) cachedGlowCanvas = makeGlowCanvas();
  return cachedGlowCanvas;
}

function getSnowfallCanvas() {
  if (!cachedSnowfallCanvas) cachedSnowfallCanvas = createSnowfallCanvas();
  return cachedSnowfallCanvas;
}

/* ── Asset loading (same-origin, relative, cached) ── */

function resolveEmbeddedUrl(src) {
  if (!src || /^(https?:|data:|blob:)/.test(src)) return src;
  const assets = typeof window !== "undefined" ? window.__EMBEDDED_ASSETS__ : null;
  if (!assets) return src;
  const key = src.replace(/^\.\//, "");
  return assets[key] || src;
}

function loadImage(src) {
  const key = resolveEmbeddedUrl(src);
  const existing = imageCache.get(key);
  if (existing) return existing;
  const p = new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().catch(() => {}).finally(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => {
      imageCache.delete(key);
      reject(new Error(`Failed to load image: ${src}`));
    };
    img.src = key;
  });
  imageCache.set(key, p);
  return p;
}

async function loadJSON(src) {
  if (jsonCache.has(src)) return jsonCache.get(src);
  const embedded = typeof window !== "undefined" ? window.__EMBEDDED_JSON__ : null;
  if (embedded) {
    const key = src.replace(/^\.\//, "");
    if (embedded[key]) {
      jsonCache.set(src, embedded[key]);
      return embedded[key];
    }
  }
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Failed to load ${src}: ${res.status}`);
  const data = await res.json();
  jsonCache.set(src, data);
  return data;
}

function makeTexture(source, anisotropy, isColor = true) {
  const tex = new THREE.Texture(source);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function surfaceTextures(normalImg, surfaceImg, anisotropy) {
  return {
    normal: makeTexture(normalImg, anisotropy, false),
    surface: makeTexture(surfaceImg, anisotropy, false),
  };
}

function putSurface(mat, s) {
  mat.normalMap = s.normal;
  mat.normalScale.set(1, 1);
  mat.roughnessMap = s.surface;
  mat.metalnessMap = s.surface;
  mat.roughness = 1;
  mat.metalness = 1;
}

function parseColor(value, fallback) {
  if (typeof value === "number") return value;
  if (typeof value === "string") return new THREE.Color(value).getHex();
  return fallback;
}

/* ── The scene ── */

export async function createScene(canvas, card, style = {}, options = {}) {
  if (!canvas || typeof canvas.getContext !== "function") {
    throw new Error("createScene: a canvas element is required");
  }
  const startPaused = Boolean(options.startPaused);
  const artRoot = (style.artRoot || ".").replace(/\/$/, "");
  const resolveAsset = (rel) => {
    if (!rel) return "";
    if (/^(https?:|data:|blob:)/.test(rel)) return rel;
    return `${artRoot}/${rel.replace(/^\.\//, "")}`;
  };

  const {
    renderer,
    envRT,
    maxAnisotropy,
    paperNormalTex,
    shadowTex,
    glowTex,
    sparkleTex,
  } = getSharedRenderer(canvas);

  const scene = new THREE.Scene();
  scene.background = null;
  renderer.setClearAlpha(0);

  if (envRT) {
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.25;
  }

  scene.add(new THREE.AmbientLight(0xfff9f8, 1.3));
  scene.add(new THREE.HemisphereLight(0xfffaf6, 0xe0d2cc, 0.45));
  const key = new THREE.DirectionalLight(0xfff8f0, 1.45);
  key.position.set(6.8, 4.8, 3.2);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 20;
  key.shadow.camera.left = -4;
  key.shadow.camera.right = 4;
  key.shadow.camera.top = 4;
  key.shadow.camera.bottom = -4;
  key.shadow.bias = -0.0006;
  scene.add(key);
  const keyTarget = new THREE.Object3D();
  scene.add(keyTarget);
  key.target = keyTarget;
  const rim = new THREE.DirectionalLight(0xdce8ff, 0.65);
  rim.position.set(-5.5, -2.0, 2.8);
  scene.add(rim);

  /* Card body: three bendable boxes + pointer lamp + LampGate. */
  const outer = new THREE.Group();
  const center = new THREE.Group();
  outer.add(center);
  scene.add(outer);

  const lampGate = createLampGate();
  // Pointer lamp moves across the card face so foil & relief glint sharply.
  const hoverLamp = new THREE.PointLight(0xfff6e5, 0, 1.9, 1.4);
  hoverLamp.position.set(CARD_W / 2, 0, 0.55);
  center.add(hoverLamp);

  // Reuse shared GPU paper normal texture across all 5 pooled scenes (0 duplicate uploads)

  const edge = new THREE.MeshPhysicalMaterial({
    color: parseColor(style.edgeColor, 0xe6ddd1),
    roughness: 0.9,
    metalness: 0,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.8, 0.8),
  });
  const cover = new THREE.MeshStandardMaterial({
    roughness: 0.6,
    metalness: 0.55,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(1, 1),
  });
  const insideLeft = new THREE.MeshPhysicalMaterial({
    roughness: 0.86,
    metalness: 0.01,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.9, 0.9),
  });
  insideLeft.color = new THREE.Color(0xffffff);
  const insideRightBase = new THREE.MeshPhysicalMaterial({
    roughness: 0.86,
    metalness: 0.01,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.9, 0.9),
  });
  const insideRightSheet = new THREE.MeshPhysicalMaterial({
    roughness: 0.82,
    metalness: 0.01,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.7, 0.7),
  });
  const back = new THREE.MeshStandardMaterial({
    roughness: 0.88,
    metalness: 0.01,
    normalMap: paperNormalTex,
    normalScale: new THREE.Vector2(0.9, 0.9),
  });

  // Order matters: moverShader replaces onBeforeCompile; lampGate chains onto it.
  const moverShader = installMoverShader(cover, 940, 1316);
  for (const m of [edge, cover, insideLeft, insideRightBase, insideRightSheet, back]) {
    lampGate.install(m);
  }

  const rightGeo = new THREE.BoxGeometry(CARD_W, CARD_H, CARD_THICKNESS, BEND_SEGMENTS, 1, 1);
  const rightMesh = new THREE.Mesh(rightGeo, [edge, edge, edge, edge, insideRightBase, back]);
  rightMesh.position.set(CARD_W / 2, 0, 0);
  rightMesh.castShadow = true;
  rightMesh.receiveShadow = true;
  center.add(rightMesh);

  const sheetGeo = new THREE.BoxGeometry(SHEET_W, SHEET_H, SHEET_THICKNESS, BEND_SEGMENTS, 1, 1);
  const sheetMesh = new THREE.Mesh(sheetGeo, [edge, edge, edge, edge, insideRightSheet, edge]);
  sheetMesh.position.set(CARD_W / 2, 0, CARD_THICKNESS * 0.5 + 0.005);
  sheetMesh.castShadow = true;
  sheetMesh.receiveShadow = true;
  center.add(sheetMesh);

  const frontPivot = new THREE.Group();
  frontPivot.position.set(0, 0, CARD_THICKNESS * 0.5 + 0.026);
  center.add(frontPivot);

  const frontGeo = new THREE.BoxGeometry(CARD_W, CARD_H, CARD_THICKNESS, BEND_SEGMENTS, 1, 1);
  const coverMesh = new THREE.Mesh(frontGeo, [edge, edge, edge, edge, cover, insideLeft]);
  coverMesh.position.set(CARD_W / 2, 0, CARD_THICKNESS * 0.5);
  coverMesh.castShadow = true;
  coverMesh.receiveShadow = true;
  frontPivot.add(coverMesh);

  /* Contact shadow on the studio sweep (reuses shared GPU shadowTex). */
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.85,
  });
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(CARD_W * CARD_SHADOW_PAD_X, CARD_H * CARD_SHADOW_PAD_Y),
    shadowMat,
  );
  shadowPlane.position.set(CARD_SHADOW_OFFSET.x, CARD_SHADOW_OFFSET.y, CARD_SHADOW_OFFSET.z);
  outer.add(shadowPlane);

  /* Load layout.json + art + optional baked relief maps. */
  const layout = await loadJSON(`${artRoot}/art/layout.json`);
  const coverW = (layout.size && layout.size[0]) || 940;
  const coverH = (layout.size && layout.size[1]) || 1316;
  moverShader.setSize(coverW, coverH);

  const winterEffects = layout.winterEffects !== false;
  let bakedByName = null;
  if (layout.baked !== false) {
    try {
      const manifest = await loadJSON(`${artRoot}/art/baked/manifest.json`);
      bakedByName = new Map(manifest.entries.map((e) => [e.name, e]));
    } catch {
      bakedByName = null;
    }
  }
  const baked = (name) => {
    const entry = bakedByName && bakedByName.get(name);
    if (!entry || !entry.normal || !entry.surface) return Promise.resolve(null);
    return loadImage(`${artRoot}/art/baked/${entry.normal}`)
      .then((normal) =>
        loadImage(`${artRoot}/art/baked/${entry.surface}`).then((surface) => ({ normal, surface })),
      )
      .catch(() => null);
  };

  const baseImg = await loadImage(resolveAsset(layout.base));
  const coverReliefImgs = await baked("base");
  const itemImages = (
    await Promise.all(
      (layout.items || []).map(async (it) => {
        try {
          const img = await loadImage(resolveAsset(it.src));
          const reliefImgs = await baked(`layer-${it.id}`);
          return { spec: it, img, reliefImgs };
        } catch {
          return null;
        }
      }),
    )
  ).filter(Boolean);

  let coverReliefOwned = [];
  let coverBaseTex = makeTexture(baseImg, maxAnisotropy);
  cover.map = coverBaseTex;
  if (coverReliefImgs) {
    const s = surfaceTextures(coverReliefImgs.normal, coverReliefImgs.surface, maxAnisotropy);
    putSurface(cover, s);
    if (envRT) {
      cover.envMap = envRT.texture;
      cover.envMapIntensity = 0.65;
    }
    coverReliefOwned = [s.normal, s.surface];
  } else {
    cover.metalness = 0.02;
    cover.roughness = 0.84;
  }
  cover.needsUpdate = true;

  /* Inside pages + back motif + custom photo support. */
  const motifImg =
    layout.motifs && layout.motifs[0]
      ? await loadImage(resolveAsset(layout.motifs[0].src)).catch(() => null)
      : null;
  const backLine =
    layout.backLine !== undefined
      ? layout.backLine
      : winterEffects
        ? "Warm Wishes · Christmas Card"
        : (card && card.title) || "Warm Wishes";

  let hasCustomPhoto = false;
  let customCoverTex = null;

  function makeCoverWithPhoto(photoImg) {
    const c = document.createElement("canvas");
    c.width = coverW;
    c.height = coverH;
    const ctx = c.getContext("2d");
    ctx.drawImage(baseImg, 0, 0, coverW, coverH);
    // Softly inlay custom photo inside the central recessed arch window (behind the 12 lifted 3D pieces!)
    const cx = coverW * 0.5;
    const rx = coverW * 0.255;
    const topY = coverH * 0.16;
    const botY = coverH * 0.62;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx - rx, botY);
    ctx.lineTo(cx - rx, topY + rx);
    ctx.arc(cx, topY + rx, rx, Math.PI, 0, false);
    ctx.lineTo(cx + rx, botY);
    ctx.closePath();
    ctx.clip();

    const iw = photoImg.naturalWidth || photoImg.width;
    const ih = photoImg.naturalHeight || photoImg.height;
    const boxW = rx * 2;
    const boxH = botY - topY;
    const sc = Math.max(boxW / Math.max(1, iw), boxH / Math.max(1, ih));
    const dw = iw * sc;
    const dh = ih * sc;
    ctx.drawImage(photoImg, cx - dw / 2, topY + (boxH - dh) / 2, dw, dh);

    // Inner recessed arch edge shadow so the photo sits naturally inside the paper-cut diorama
    const edgeGrad = ctx.createRadialGradient(cx, (topY + botY) * 0.5, rx * 0.65, cx, (topY + botY) * 0.5, rx * 1.25);
    edgeGrad.addColorStop(0, "rgba(0,0,0,0)");
    edgeGrad.addColorStop(1, "rgba(20,16,14,0.34)");
    ctx.fillStyle = edgeGrad;
    ctx.fillRect(cx - rx, topY, boxW, boxH);
    ctx.restore();
    return makeTexture(c, maxAnisotropy);
  }

  async function applyCustomPhoto(photoUrl, photoCaption, photoMode) {
    let photoImg = null;
    if (photoUrl) {
      photoImg = await loadImage(photoUrl).catch(() => null);
    }
    hasCustomPhoto = Boolean(photoImg);

    // Update inside-left page (with Polaroid mount when photo is set)
    const prevLeft = insideLeft.map;
    const firstMotif = layout.motifs && layout.motifs[0] ? layout.motifs[0] : null;
    insideLeft.map = makeTexture(
      createInsideLeftCanvas(
        baseImg,
        motifImg && firstMotif
          ? {
              at: firstMotif.at || [0.5, 0.42],
              width: firstMotif.width ?? 0.4,
              turn: firstMotif.turn,
              crop: motifImg,
            }
          : null,
        style,
        photoImg ? { img: photoImg, caption: photoCaption || "" } : null,
      ),
      maxAnisotropy,
    );
    insideLeft.needsUpdate = true;
    if (prevLeft) prevLeft.dispose();

    // Hide only the central medallion 3D sticker (index 0) when photo Polaroid occupies center,
    // keeping all surrounding animated 3D stars/lanterns/wreaths/characters alive around the photo!
    if (leftPieces.length > 0) {
      leftPieces[0].holder.visible = !hasCustomPhoto;
    }

    // Optional cover arch inlay
    if (customCoverTex) {
      customCoverTex.dispose();
      customCoverTex = null;
    }
    if (photoImg && photoMode === "both") {
      customCoverTex = makeCoverWithPhoto(photoImg);
      cover.map = customCoverTex;
    } else {
      cover.map = coverBaseTex;
    }
    cover.needsUpdate = true;
  }

  if (motifImg) {
    const first = layout.motifs[0];
    const backMotif = layout.motifs[1] || first;
    const backMotifImg =
      layout.motifs[1] && layout.motifs[1].src !== first.src
        ? await loadImage(resolveAsset(layout.motifs[1].src)).catch(() => motifImg)
        : motifImg;
    back.map = makeTexture(
      createBackCanvas(
        baseImg,
        {
          at: backMotif.at || [0.5, 0.72],
          width: backMotif.width ?? 0.14,
          turn: backMotif.turn,
          crop: backMotifImg,
        },
        backLine,
        style,
      ),
      maxAnisotropy,
    );
  } else {
    back.map = makeTexture(createBackCanvas(null, null, backLine, style), maxAnisotropy);
  }
  insideRightBase.map = makeTexture(createInsideRightBaseCanvas(style), maxAnisotropy);
  insideRightBase.needsUpdate = true;
  back.needsUpdate = true;

  async function renderInsertSheet(nextCard) {
    const sheetCanvas = createBlankSheetCanvas(style);
    await drawCardSlotsOnSheet(sheetCanvas, nextCard);
    const prevMap = insideRightSheet.map;
    insideRightSheet.map = makeTexture(sheetCanvas, maxAnisotropy);
    insideRightSheet.needsUpdate = true;
    if (prevMap) prevMap.dispose();
  }
  await renderInsertSheet(card);

  /* Raised paper-cut pieces: each with its own relief, foil, and LampGate floor=1. */
  const lifted = itemImages.map((item, idx) => {
    const f = layerFrame(item.spec.box, item.img.width, item.img.height);
    const geo = new THREE.PlaneGeometry(f.w, f.h, LIFT_SEGMENTS, 1);
    geo.translate(f.cx, f.cy, layerZ(item.spec.lift));
    const map = makeTexture(item.img, maxAnisotropy);
    let mat;
    const owned = [];
    if (item.reliefImgs) {
      const relief = surfaceTextures(item.reliefImgs.normal, item.reliefImgs.surface, maxAnisotropy);
      mat = new THREE.MeshStandardMaterial({
        map,
        normalMap: relief.normal,
        metalnessMap: relief.surface,
        roughnessMap: relief.surface,
        metalness: 1,
        roughness: 1,
        envMap: envRT ? envRT.texture : null,
        envMapIntensity: envRT ? 0.92 : 0,
        alphaTest: 0.5,
      });
      owned.push(relief.normal, relief.surface);
    } else {
      mat = new THREE.MeshStandardMaterial({
        map,
        roughness: 0.8,
        metalness: 0,
        alphaTest: 0.5,
      });
    }
    lampGate.install(mat, 1);
    const backingMat = new THREE.MeshStandardMaterial({
      map,
      color: LAYER_BACKING_TONE,
      roughness: 0.9,
      alphaTest: 0.5,
    });
    owned.push(backingMat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const backing = new THREE.Mesh(geo, backingMat);
    backing.position.z = -LAYER_BACKING_DEPTH;
    backing.castShadow = true;
    mesh.add(backing);
    coverMesh.add(mesh);
    return {
      mesh,
      baseZ: item.spec.lift,
      bob: item.spec.bob || 0,
      phase: idx * 1.3,
      impulse: 0,
      geometry: geo,
      material: mat,
      texture: map,
      owned,
      bend: captureBendBuffers(geo),
    };
  });

  /* Dynamic 3D Left-Page Pop-Out Collage (blooms when card opens!) */
  const leftCollageRoot = new THREE.Group();
  leftCollageRoot.visible = false;
  coverMesh.add(leftCollageRoot);

  const itemById = new Map(itemImages.map((it) => [it.spec.id, it]));
  const itemBySrc = new Map(itemImages.map((it) => [it.spec.src, it]));
  const leftSpec = style.leftCollage || null;
  const leftPieces = [];
  const leftTapTargets = [];

  if (leftSpec && Array.isArray(leftSpec.pieces)) {
    const loadedLeft = (
      await Promise.all(
        leftSpec.pieces.map(async (ps) => {
          try {
            const cached = itemById.get(ps.id) || itemBySrc.get(ps.src);
            if (cached) return { ps, img: cached.img, reliefImgs: cached.reliefImgs };
            const img = await loadImage(resolveAsset(ps.src));
            const reliefImgs = await baked(`layer-${ps.id}`);
            return { ps, img, reliefImgs };
          } catch {
            return null;
          }
        }),
      )
    ).filter(Boolean);

    loadedLeft.forEach(({ ps, img, reliefImgs }, idx) => {
      const w = ps.w || 0.5;
      const h = w * (img.height / Math.max(1, img.width));
      const geo = new THREE.PlaneGeometry(w, h, 1, 1);
      const map = makeTexture(img, maxAnisotropy);
      const owned = [];
      let mat;
      if (reliefImgs) {
        const relief = surfaceTextures(reliefImgs.normal, reliefImgs.surface, maxAnisotropy);
        mat = new THREE.MeshStandardMaterial({
          map,
          normalMap: relief.normal,
          metalnessMap: relief.surface,
          roughnessMap: relief.surface,
          metalness: 1,
          roughness: 1,
          envMap: envRT ? envRT.texture : null,
          envMapIntensity: envRT ? 0.96 : 0,
          alphaTest: 0.5,
        });
        owned.push(relief.normal, relief.surface);
      } else {
        mat = new THREE.MeshStandardMaterial({
          map,
          roughness: 0.78,
          metalness: 0.08,
          alphaTest: 0.5,
        });
      }
      lampGate.install(mat, 1);

      const backingMat = new THREE.MeshStandardMaterial({
        map,
        color: LAYER_BACKING_TONE,
        roughness: 0.9,
        alphaTest: 0.5,
      });
      owned.push(backingMat);

      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      const backing = new THREE.Mesh(geo, backingMat);
      backing.position.z = -LAYER_BACKING_DEPTH;
      backing.castShadow = true;
      mesh.add(backing);

      const animGroup = new THREE.Group();
      animGroup.rotation.y = Math.PI;
      animGroup.add(mesh);

      const holder = new THREE.Group();
      holder.add(animGroup);
      leftCollageRoot.add(holder);
      leftTapTargets.push(mesh);

      leftPieces.push({
        holder,
        animGroup,
        mesh,
        geo,
        mat,
        map,
        owned,
        localX: -(ps.x || 0),
        localY: ps.y || 0,
        lift: ps.lift || 0.022,
        anim: ps.anim || 'float',
        speed: ps.speed || 1.2,
        amp: ps.amp ?? 0.04,
        phase: idx * 1.17 + 0.4,
      });
    });
  }

  // Left-page warm lantern/medallion glow (visible when opened)
  let leftGlowSprite = null;
  let leftGlowMat = null;
  let leftGlowLight = null;
  let leftGlowBaseIntensity = 0.65;
  if (leftSpec && leftSpec.glow) {
    const lg = leftSpec.glow;
    const lgHex = parseColor(lg.color, 0xffd880);
    leftGlowBaseIntensity = lg.intensity ?? 0.65;
    leftGlowMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: lgHex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    leftGlowSprite = new THREE.Sprite(leftGlowMat);
    leftGlowSprite.position.set(-(lg.x || 0), lg.y || 0.3, -(CARD_THICKNESS * 0.5 + 0.05));
    const lgs = lg.size ?? 0.85;
    leftGlowSprite.scale.set(lgs, lgs, 1);
    leftCollageRoot.add(leftGlowSprite);

    leftGlowLight = new THREE.PointLight(lgHex, 0, 2.0);
    leftGlowLight.position.set(-(lg.x || 0), lg.y || 0.3, -(CARD_THICKNESS * 0.5 + 0.32));
    leftCollageRoot.add(leftGlowLight);
  }

  // Left-page ambient snow / gold motes drifting over the 3D collage when open
  let leftParticles = null;
  const leftParticleBounds = { xMin: -0.95, xMax: 0.95, yMin: -0.55, yMax: 1.15 };
  if (leftSpec && leftSpec.particles) {
    const lp = leftSpec.particles;
    leftParticles = createCardParticles({
      kind: lp.kind || 'gold',
      count: lp.count || 32,
      size: lp.size || 0.11,
      color: lp.color !== undefined ? parseColor(lp.color, 0xffd97d) : undefined,
      opacity: 0.88,
      z: 0.048,
      bounds: leftParticleBounds,
    });
    const lpGroup = new THREE.Group();
    lpGroup.rotation.y = Math.PI;
    lpGroup.position.set(0, 0, -CARD_THICKNESS * 0.5);
    lpGroup.add(leftParticles.points);
    leftCollageRoot.add(lpGroup);
  }

  // Initialize inside-left texture & optional custom photo after leftPieces are built
  await applyCustomPhoto(card?.photo || null, card?.photoCaption || "", card?.photoMode || "inside");

  /* Living-card spec: explicit layout.live, or bundled winter-moonlight default. */
  const liveSpec =
    layout.live !== undefined ? layout.live : winterEffects ? DEFAULT_WINTER_LIVE : null;
  const liveRt = liveSpec ? createLiveRuntime(liveSpec) : null;
  if (liveSpec) {
    moverShader.setMovers(packMoverUniforms(liveSpec, liveRt));
  }

  /* Ambient particles: explicit layout.particles, or winter snow default. */
  const particleSpec =
    layout.particles !== undefined
      ? layout.particles
      : winterEffects
        ? DEFAULT_WINTER.particles
        : null;
  let snowfallTex = null;
  let snowfallMat = null;
  let snowfallMesh = null;
  let cardParticles = null;
  let particleBounds = { xMin: 0.45, xMax: 2.15, yMin: -0.9, yMax: 1.2 };

  if (particleSpec) {
    const area = particleSpec.area || [160, 120, coverW - 320, coverH - 360];
    particleBounds = {
      xMin: (area[0] / coverW) * CARD_W,
      xMax: ((area[0] + area[2]) / coverW) * CARD_W,
      yMax: (0.5 - area[1] / coverH) * CARD_H,
      yMin: (0.5 - (area[1] + area[3]) / coverH) * CARD_H,
    };
    cardParticles = createCardParticles({
      kind: particleSpec.kind || "snow",
      count: particleSpec.count,
      size: particleSpec.size,
      color: particleSpec.color !== undefined ? parseColor(particleSpec.color, 0xffffff) : undefined,
      opacity: particleSpec.opacity,
      z: CARD_THICKNESS + 0.04,
      bounds: particleBounds,
    });
    frontPivot.add(cardParticles.points);

    // Parallax snowfall plane behind the glass for winter snow themes.
    if ((particleSpec.kind || "snow") === "snow" && winterEffects) {
      snowfallTex = makeTexture(getSnowfallCanvas(), maxAnisotropy, false);
      snowfallTex.wrapS = THREE.RepeatWrapping;
      snowfallTex.wrapT = THREE.RepeatWrapping;
      snowfallMat = new THREE.MeshBasicMaterial({
        map: snowfallTex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      });
      snowfallMesh = new THREE.Mesh(new THREE.PlaneGeometry(CARD_W, CARD_H), snowfallMat);
      snowfallMesh.position.set(CARD_W / 2, 0, CARD_THICKNESS + 0.003);
      frontPivot.add(snowfallMesh);
      if (layout.cover) {
        try {
          const coverComposite = await loadImage(resolveAsset(layout.cover));
          snowfallMat.alphaMap = makeTexture(
            createSnowMaskCanvas(coverComposite, area),
            maxAnisotropy,
            false,
          );
          snowfallMat.needsUpdate = true;
        } catch {
          // Optional composite cover.
        }
      }
    }
  }

  /* Warm glow (candle flame / cottage window / lantern): explicit or winter default. */
  const glowSpec =
    layout.glow !== undefined ? layout.glow : winterEffects ? DEFAULT_WINTER.glow : null;
  let glowSprite = null;
  let glowSpriteMat = null;
  let glowLight = null;
  let glowBaseIntensity = 0.65;
  let glowFlicker = true;
  if (glowSpec && Array.isArray(glowSpec.at)) {
    const glowHex = parseColor(glowSpec.color, 0xffd27a);
    glowBaseIntensity = glowSpec.intensity ?? 0.68;
    glowFlicker = glowSpec.flicker !== false;
    glowSpriteMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: glowHex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    glowSprite = new THREE.Sprite(glowSpriteMat);
    const gx = (glowSpec.at[0] / coverW) * CARD_W;
    const gy = (0.5 - glowSpec.at[1] / coverH) * CARD_H;
    glowSprite.position.set(gx, gy, CARD_THICKNESS + 0.045);
    const gs = (glowSpec.size ?? 0.5) * 1.05;
    glowSprite.scale.set(gs, gs, 1);
    frontPivot.add(glowSprite);
    glowLight = new THREE.PointLight(glowHex, glowBaseIntensity, 1.45);
    glowLight.position.set(gx, gy, CARD_THICKNESS + 0.35);
    frontPivot.add(glowLight);
  }

  /* Golden sparkle burst (fires on card open and live hotspot taps). */
  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const motion = reducedMotion ? 0 : 1;
  const hingeParams = reducedMotion ? HINGE_SPRING_REDUCED : undefined;

  const burstCount = reducedMotion ? 24 : 110;
  const burstPositions = new Float32Array(burstCount * 3);
  const burstVelocities = new Float32Array(burstCount * 3);
  const burstGeo = new THREE.BufferGeometry();
  burstGeo.setAttribute("position", new THREE.BufferAttribute(burstPositions, 3));
  const burstMat = new THREE.PointsMaterial({
    size: 0.17,
    color: 0xe6ac3c,
    map: sparkleTex,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const burstParticles = new THREE.Points(burstGeo, burstMat);
  scene.add(burstParticles);

  let burstTimer = 0;
  function triggerBurst(origin) {
    if (reducedMotion) return;
    burstTimer = origin ? 1.05 : 1.5;
    const posAttr = burstGeo.getAttribute("position");
    const spread = origin ? 0.08 : 1;
    for (let i = 0; i < burstCount; i += 1) {
      posAttr.setXYZ(
        i,
        (origin ? origin.x : 0) + (Math.random() - 0.5) * 0.5 * spread,
        (origin ? origin.y : 0) + (Math.random() - 0.5) * 2.4 * spread,
        (origin ? origin.z : 0.35) + Math.random() * 0.3 * spread,
      );
      const angle = Math.random() * Math.PI * 2;
      const speed = (0.8 + Math.random() * 2.1) * (origin ? 0.42 : 1);
      burstVelocities[i * 3] = Math.cos(angle) * speed;
      burstVelocities[i * 3 + 1] = Math.sin(angle) * speed * 0.75 + 0.4;
      burstVelocities[i * 3 + 2] = (Math.random() - 0.15) * 1.5;
    }
    posAttr.needsUpdate = true;
  }

  /* Camera + framing. */
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 100);
  let stage = fitStage(CARD_W, CARD_H, CAMERA_FOV, 1);
  const raycaster = new THREE.Raycaster();
  const rayNdc = new THREE.Vector2();

  /* Bend buffers for the panels. */
  const bends = {
    cover: captureBendBuffers(frontGeo),
    right: captureBendBuffers(rightGeo),
    sheet: captureBendBuffers(sheetGeo),
  };

  /* Interaction & animation state. */
  let openTarget = 0;
  let hinge = { x: 0, v: 0 };
  let layoutSpring = { x: 0, v: 0 };
  let tiltX = 0;
  let tiltY = 0;
  let orbitX = 0;
  let orbitY = 0;
  let orbitVX = 0;
  let orbitVY = 0;
  let dragging = false;
  let autoRotate = false;
  let autoTime = 0;
  let autoResumeDelay = 0;
  let hoverX = 0;
  let hoverY = 0;
  let pointerOver = false;
  let lampWanted = 0;
  let wind = 0;
  const sweepWind = { x: 0, y: 0 };
  let glowFlare = 0;
  let leftGlowFlare = 0;
  let leftImpulse = 0;
  let releasedImpulse = 0;
  let greeted = false;
  let disposed = false;
  let paused = startPaused;
  let sizeDirty = true;
  let gpuWarmed = false;
  let rafId = 0;
  let elapsed = 0;
  let lastT = performance.now();
  let lastAngle = Number.NaN;
  let lastBend = Number.NaN;
  let cachedRect = { left: 0, top: 0, width: 1, height: 1 };
  let lastPageRectKey = "";
  let lastCardRectKey = "";
  let closedCardRect = { cx: 640, cy: 380, w: 340, h: 476 };

  function refreshCanvasRect() {
    const r = canvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      cachedRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
  }

  function applyTilt(x, y) {
    const nx = Math.min(1, Math.max(-1, Number.isFinite(x) ? x : 0));
    const ny = Math.min(1, Math.max(-1, Number.isFinite(y) ? y : 0));
    tiltX = ny * 0.6;
    tiltY = nx * 0.9;
  }

  function raycastCard(clientX, clientY) {
    const rect = cachedRect;
    if (!rect.width || !rect.height) return false;
    rayNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(2 * ((clientY - rect.top) / rect.height)) + 1,
    );
    raycaster.setFromCamera(rayNdc, camera);
    return raycaster.intersectObjects([coverMesh, sheetMesh, rightMesh], false).length > 0;
  }

  function raycastCover(clientX, clientY) {
    const rect = cachedRect;
    if (!rect.width || !rect.height) return null;
    rayNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(2 * ((clientY - rect.top) / rect.height)) + 1,
    );
    raycaster.setFromCamera(rayNdc, camera);
    const hits = raycaster.intersectObject(coverMesh, false);
    const hit = hits.find((h) => h.face);
    if (!hit) return null;
    return {
      point: hit.point,
      local: coverMesh.worldToLocal(hit.point.clone()),
    };
  }

  const rectProjVec = new THREE.Vector3();
  function pageRectVars() {
    const parent = canvas.parentElement;
    if (!parent || !cachedRect.width || !cachedRect.height) return;
    // Paused scenes can project before their first render updates the camera.
    camera.updateMatrixWorld(true);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [cx, cy] of [
      [-CARD_W / 2, CARD_H / 2],
      [CARD_W / 2, CARD_H / 2],
      [CARD_W / 2, -CARD_H / 2],
      [-CARD_W / 2, -CARD_H / 2],
    ]) {
      rectProjVec.set(cx, cy, 0);
      rightMesh.localToWorld(rectProjVec);
      rectProjVec.project(camera);
      const px = ((rectProjVec.x + 1) / 2) * cachedRect.width;
      const py = ((1 - rectProjVec.y) / 2) * cachedRect.height;
      minX = Math.min(minX, px);
      maxX = Math.max(maxX, px);
      minY = Math.min(minY, py);
      maxY = Math.max(maxY, py);
    }
    const rx = Math.round(minX);
    const ry = Math.round(minY);
    const rw = Math.round(maxX - minX);
    const rh = Math.round(maxY - minY);
    if (![rx, ry, rw, rh].every(Number.isFinite) || rw <= 0 || rh <= 0) return;
    const pageKey = `${rx},${ry},${rw},${rh}`;
    const style = parent.style;
    if (pageKey !== lastPageRectKey) {
      lastPageRectKey = pageKey;
      style.setProperty("--page-x", `${rx}px`);
      style.setProperty("--page-y", `${ry}px`);
      style.setProperty("--page-w", `${rw}px`);
      style.setProperty("--page-h", `${rh}px`);
    }
    // Sync closed hero card dimensions ONLY when upright & closed (never jitter during 3D orbit/tilt!)
    if (
      openTarget < 0.5 &&
      layoutSpring.x < 0.04 &&
      Math.abs(orbitX) < 0.025 &&
      Math.abs(orbitY) < 0.025 &&
      Math.abs(outer.rotation.y) < 0.03
    ) {
      const cw = Math.max(120, rw);
      const ch = Math.max(168, rh);
      const ccx = Math.round((minX + maxX) * 0.5);
      const ccy = Math.round((minY + maxY) * 0.5);
      const cardKey = `${cw},${ch},${ccx},${ccy}`;
      if (cardKey !== lastCardRectKey) {
        lastCardRectKey = cardKey;
        closedCardRect = { cx: ccx, cy: ccy, w: cw, h: ch };
        style.setProperty("--card-w", `${cw}px`);
        style.setProperty("--card-h", `${ch}px`);
        style.setProperty("--card-cx", `${ccx}px`);
        style.setProperty("--card-cy", `${ccy}px`);
      }
    }
  }

  function syncSize(forceRendererResize = true) {
    const parent = canvas.parentElement;
    const w = Math.max(
      1,
      (parent ? parent.clientWidth : 0) || canvas.clientWidth || window.innerWidth,
    );
    const h = Math.max(
      1,
      (parent ? parent.clientHeight : 0) || canvas.clientHeight || window.innerHeight,
    );
    if (forceRendererResize) renderer.setSize(w, h, false);
    camera.aspect = w / h;
    stage = fitStage(CARD_W, CARD_H, CAMERA_FOV, w / h);
    camera.updateProjectionMatrix();
    refreshCanvasRect();
    lastPageRectKey = "";
    lastCardRectKey = "";
    sizeDirty = false;
  }

  function resize() {
    if (paused) {
      sizeDirty = true;
      return;
    }
    syncSize(true);
  }

  function layoutCard(dt) {
    const wasStill = hinge.v === 0 && layoutSpring.v === 0;
    hinge = stepHinge(hinge, openTarget * OPEN_MAX, dt, hingeParams);
    layoutSpring = stepSpring(layoutSpring, openTarget > 0.5 ? 1 : 0, LAYOUT_SPRING, dt);
    const angle = hinge.x;
    const progress = THREE.MathUtils.clamp(angle / OPEN_MAX, 0, 1);

    const bowMix = Math.sin(Math.min(Math.PI, angle / OPEN_MAX) * Math.PI);
    const bend = BOW_AMP * bowMix;
    if (wasStill && bend === 0 && lastBend === 0 && angle === lastAngle) return progress;
    lastBend = bend;
    lastAngle = angle;

    frontPivot.rotation.y = -angle;
    applyBow(frontGeo, CARD_W, bend, bends.cover);
    for (const lm of lifted) applyBow(lm.geometry, CARD_W, bend, lm.bend);
    applyBow(rightGeo, CARD_W, bend * 0.35, bends.right);
    applyBow(sheetGeo, SHEET_W, bend * 0.35, bends.sheet);

    const shade = 1 - 0.45 * bowMix;
    insideLeft.color.setRGB(1, 1, 1).multiplyScalar(shade);
    insideRightBase.color.setRGB(1, 1, 1).multiplyScalar(1 - 0.28 * (1 - shade));

    center.position.x = (-CARD_W / 2) * (1 - layoutSpring.x);

    const footLeft = Math.min(0, CARD_W * Math.cos(angle));
    const footW = CARD_W - footLeft;
    shadowPlane.position.x =
      center.position.x + (footLeft + CARD_W) / 2 + CARD_SHADOW_OFFSET.x;
    shadowPlane.scale.set(
      (footW + CARD_W * (CARD_SHADOW_PAD_X - 1)) / (CARD_W * CARD_SHADOW_PAD_X),
      1,
      1,
    );
    return progress;
  }

  function frame(now) {
    if (disposed || paused) return;
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    elapsed += dt;

    // Gentle landing greeting once the cover is on screen.
    if (!greeted && !reducedMotion && elapsed > 0.45 && liveSpec && liveRt) {
      greeted = true;
      if (liveSpec.greet && liveSpec.greet.length) {
        kickMovers(liveRt, liveSpec.greet, 0.75);
      }
    }

    const progress = layoutCard(dt);
    const openFade = 1 - Math.min(1, progress * 1.4);

    // Inertia coasting after a drag release.
    if (!dragging && (orbitVX !== 0 || orbitVY !== 0)) {
      const decay = Math.exp(-COAST_DAMPING * dt);
      const step = (1 - decay) / COAST_DAMPING;
      orbitY = THREE.MathUtils.clamp(
        orbitY + orbitVX * ORBIT_PER_PX.yaw * step,
        -ORBIT_LIMIT.yaw,
        ORBIT_LIMIT.yaw,
      );
      orbitX = THREE.MathUtils.clamp(
        orbitX + orbitVY * ORBIT_PER_PX.pitch * step,
        -ORBIT_LIMIT.pitch,
        ORBIT_LIMIT.pitch,
      );
      orbitVX *= decay;
      orbitVY *= decay;
      if (Math.hypot(orbitVX, orbitVY) < 5) {
        orbitVX = 0;
        orbitVY = 0;
      }
    }

    // Wind & flare decay smoothly.
    const windDecay = Math.exp(-dt * 4.5);
    wind *= windDecay;
    sweepWind.x *= windDecay;
    sweepWind.y *= windDecay;
    glowFlare = Math.max(0, glowFlare - dt * 1.25);
    leftGlowFlare = Math.max(0, leftGlowFlare - dt * 1.25);
    leftImpulse = Math.max(0, leftImpulse - dt * 2.1);

    // Graceful sculptural auto-rotation while closed & idle (yields cleanly to drag & open)
    if (autoResumeDelay > 0) {
      autoResumeDelay = Math.max(0, autoResumeDelay - dt);
    }
    const autoActive = autoRotate && !reducedMotion && !dragging && autoResumeDelay <= 0 && openFade > 0.2;
    if (autoActive) {
      autoTime += dt;
      // Gently ease manual orbit back toward 0 so auto-rotation glides smoothly around center
      orbitX *= Math.exp(-dt * 1.4);
      orbitY *= Math.exp(-dt * 1.4);
    }
    const autoYaw = autoRotate && !reducedMotion ? Math.sin(autoTime * 0.72) * 0.40 * openFade : 0;
    const autoPitch = autoRotate && !reducedMotion ? Math.sin(autoTime * 0.46) * 0.075 * openFade : 0;

    // Subtle floating breath while closed; rock-steady while open for reading.
    const floatFactor = openFade * motion;
    const floatY = Math.sin(elapsed * 1.15) * 0.018 * floatFactor;
    const floatRotZ = Math.sin(elapsed * 0.8) * 0.005 * floatFactor;
    const baseRotX = 0.012 * openFade;
    const baseRotY = -0.025 * openFade;

    const targetRotX = baseRotX + autoPitch + tiltX + orbitX + hoverY * 0.06 * openFade;
    const targetRotY = baseRotY + autoYaw + tiltY + orbitY + hoverX * 0.08 * openFade;
    const ease = 1 - Math.exp(-dt * 8);
    outer.position.y += (floatY - outer.position.y) * ease;
    outer.rotation.x += (targetRotX - outer.rotation.x) * ease;
    outer.rotation.y += (targetRotY - outer.rotation.y) * ease;
    outer.rotation.z += (floatRotZ - outer.rotation.z) * ease;

    // Key light target drifts slightly with auto-rotation & pointer so gold foil shimmers continuously!
    keyTarget.position.x = THREE.MathUtils.lerp(
      keyTarget.position.x,
      (hoverX + orbitY * 0.4 + autoYaw * 1.3) * 1.2,
      1 - Math.exp(-dt * 4),
    );
    keyTarget.position.y = THREE.MathUtils.lerp(
      keyTarget.position.y,
      (-hoverY - orbitX * 0.4 + autoPitch * 1.5) * 0.9,
      1 - Math.exp(-dt * 4),
    );

    // Pointer lamp eases in/out (works on pointer hover AND gently auto-sweeps gold foil when autoRotate is on!)
    const lampReady = progress < 0.4 || progress > 0.65;
    let targetLamp = 0;
    if (pointerOver && lampReady) {
      targetLamp = lampWanted;
    } else if (autoActive && progress < 0.35) {
      hoverLamp.position.set(
        CARD_W * 0.5 + Math.sin(autoTime * 0.95) * 1.05,
        Math.cos(autoTime * 0.68) * 0.95,
        CARD_THICKNESS + 0.58,
      );
      targetLamp = 1.25;
    }
    hoverLamp.intensity = THREE.MathUtils.lerp(
      hoverLamp.intensity,
      targetLamp,
      1 - Math.exp(-dt * 8),
    );

    // Camera dollies between the closed and open framings, lifting slightly above the dock.
    const zTarget = THREE.MathUtils.lerp(stage.closedZ, stage.openZ, layoutSpring.x);
    camera.position.x = 0;
    camera.position.z += (zTarget - camera.position.z) * Math.min(1, dt * 8);
    camera.position.y = stage.camYPerZ * camera.position.z;

    // Living movers on the cover.
    if (liveRt && !reducedMotion && progress < 0.95) {
      stepLive(liveRt, dt * motion, wind);
      moverShader.writePose(liveRt);
    }

    // Candle / window glow: organic flicker + tap flare.
    if (glowLight && glowSprite && glowSpriteMat) {
      const flick =
        reducedMotion || !glowFlicker
          ? 1
          : 1 +
            Math.sin(elapsed * 5.2) * 0.07 +
            Math.sin(elapsed * 13.7) * 0.04 +
            Math.sin(elapsed * 1.9) * 0.05;
      const flare = 1 + glowFlare * 1.6;
      glowLight.intensity = glowBaseIntensity * flick * flare * (0.15 + 0.85 * openFade);
      glowSprite.visible = progress < 0.7;
      glowSpriteMat.opacity = Math.min(1, 0.68 * flick * flare * (0.2 + 0.8 * openFade));
    }

    // Ambient particles (snow / gold motes / petals), carried by pointer wind.
    if (cardParticles) {
      cardParticles.points.visible = progress < 0.9;
      cardParticles.points.material.opacity =
        (particleSpec.opacity ?? (particleSpec.kind === "gold" ? 0.85 : 0.92)) * openFade;
      cardParticles.update(dt, elapsed, particleBounds, sweepWind, motion);
    }
    if (snowfallMat && snowfallMesh && snowfallTex) {
      snowfallMat.opacity = 0.9 * openFade;
      snowfallMesh.visible = progress < 0.9;
      if (!reducedMotion) snowfallTex.offset.y = (snowfallTex.offset.y - dt * 0.02) % 1;
    }

    // Raised paper-cut pieces bob + react to drag/tap impulse.
    const impulse = releasedImpulse;
    releasedImpulse = Math.max(0, releasedImpulse - dt * 1.8);
    if (!reducedMotion) {
      for (const lm of lifted) {
        lm.impulse = Math.max(lm.impulse, impulse * 0.6);
        const bob = Math.sin(elapsed * 2.1 + lm.phase) * (lm.bob + lm.impulse * 0.015);
        lm.mesh.position.z = bob;
        lm.impulse = Math.max(0, lm.impulse - dt * 2.4);
      }
    }

    // Dynamic 3D Left-Page Pop-Out Collage animation (blooms & stays locked to bent paper arc!)
    if (leftPieces.length > 0) {
      const showLeft = progress > 0.08;
      leftCollageRoot.visible = showLeft;
      if (showLeft) {
        const pop = THREE.MathUtils.smoothstep(progress, 0.2, 0.92);
        const curBend = Number.isFinite(lastBend) ? lastBend : 0;
        const bounce = leftImpulse * Math.sin(elapsed * 16) * 0.016;

        for (let i = 0; i < leftPieces.length; i += 1) {
          const lp = leftPieces[i];
          const ph = elapsed * lp.speed + lp.phase;
          let dx = 0;
          let dy = 0;
          let dz = 0;
          let rotZ = 0;
          let scaleMul = 1;

          if (!reducedMotion) {
            switch (lp.anim) {
              case 'spin':
                rotZ = elapsed * lp.speed;
                scaleMul = 1 + Math.sin(elapsed * 1.3 + lp.phase) * lp.amp;
                dz = Math.sin(elapsed * 1.5 + lp.phase) * 0.004;
                break;
              case 'pendulum':
                rotZ = Math.sin(ph) * lp.amp;
                dx = Math.sin(ph) * 0.014;
                dz = Math.cos(ph) * 0.004;
                break;
              case 'sway':
                rotZ = Math.sin(ph) * lp.amp;
                dy = Math.sin(ph * 0.8) * 0.008;
                break;
              case 'drift':
                dx = Math.sin(ph) * lp.amp;
                dy = Math.cos(ph * 0.85) * 0.012;
                break;
              case 'perch': {
                const chirp = Math.pow(Math.max(0, Math.sin(ph * 0.65)), 6);
                rotZ = Math.sin(ph) * lp.amp * 0.6 + chirp * 0.14;
                dy = chirp * 0.022 + Math.sin(ph * 0.5) * 0.006;
                break;
              }
              case 'rock':
                rotZ = Math.sin(ph) * lp.amp;
                dy = Math.abs(Math.sin(ph)) * 0.016;
                break;
              case 'float':
                dy = Math.sin(ph) * lp.amp;
                rotZ = Math.cos(ph * 0.7) * 0.022;
                break;
              case 'breathe':
                scaleMul = 1 + Math.sin(ph) * lp.amp;
                dz = Math.sin(ph) * 0.004;
                break;
              case 'twinkle':
                scaleMul = 1 + Math.sin(ph) * lp.amp;
                rotZ = Math.sin(ph * 0.5) * 0.16;
                dz = Math.sin(ph) * 0.005;
                break;
              default:
                dy = Math.sin(ph) * 0.012;
            }
            if (leftImpulse > 0.001) {
              dz += leftImpulse * (0.018 + (i % 3) * 0.006);
              rotZ += bounce * (i % 2 === 0 ? 5 : -5);
            }
          }

          const x0 = lp.localX - dx;
          const z0 = -(CARD_THICKNESS * 0.5 + lp.lift * pop + dz);
          if (Math.abs(curBend) < 5e-4) {
            lp.holder.position.set(x0, lp.localY + dy, z0);
            lp.holder.rotation.y = 0;
          } else {
            const k = curBend / CARD_W;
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

        if (leftGlowSprite && leftGlowMat && leftGlowLight) {
          const flick = reducedMotion
            ? 1
            : 1 + Math.sin(elapsed * 4.8) * 0.08 + Math.sin(elapsed * 11.3) * 0.04;
          const flare = 1 + leftGlowFlare * 1.45;
          leftGlowMat.opacity = Math.min(1, 0.58 * pop * flick * flare);
          leftGlowLight.intensity = leftGlowBaseIntensity * pop * flick * flare;
        }

        if (leftParticles) {
          leftParticles.points.material.opacity = 0.85 * pop;
          leftParticles.update(dt, elapsed, leftParticleBounds, sweepWind, motion);
        }
      }
    }

    // Golden sparkle burst.
    if (burstTimer > 0) {
      burstTimer = Math.max(0, burstTimer - dt);
      const bAttr = burstGeo.getAttribute("position");
      for (let i = 0; i < burstCount; i += 1) {
        const bx = bAttr.getX(i) + burstVelocities[i * 3] * dt;
        const by = bAttr.getY(i) + burstVelocities[i * 3 + 1] * dt;
        const bz = bAttr.getZ(i) + burstVelocities[i * 3 + 2] * dt;
        burstVelocities[i * 3 + 1] -= 0.75 * dt;
        bAttr.setXYZ(i, bx, by, bz);
      }
      bAttr.needsUpdate = true;
      burstMat.opacity = Math.min(0.95, burstTimer / 1.05);
    } else {
      burstMat.opacity = 0;
    }

    lampGate.update(hoverLamp, camera);
    renderer.render(scene, camera);
    pageRectVars();
    rafId = requestAnimationFrame(frame);
  }

  syncSize(!startPaused);
  window.addEventListener("resize", resize);
  const resizeObserver =
    canvas.parentElement && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(resize)
      : null;
  if (resizeObserver && canvas.parentElement) resizeObserver.observe(canvas.parentElement);

  camera.position.set(0, stage.camYPerZ * stage.closedZ, stage.closedZ);
  layoutCard(0.016);
  scene.updateMatrixWorld(true);

  if (!startPaused) {
    renderer.render(scene, camera);
    pageRectVars();
    rafId = requestAnimationFrame((t) => {
      lastT = t;
      frame(t);
    });
  } else if (canvas.parentElement && !canvas.parentElement.style.getPropertyValue("--card-w")) {
    // Sync initial --card-w/h/cx/cy bounds without touching rendered canvas pixels
    pageRectVars();
  }

  // Collect all unique GPU textures belonging to this card for time-sliced idle upload
  function collectSceneTextures() {
    const texSet = new Set();
    const keys = ["map", "normalMap", "roughnessMap", "metalnessMap", "alphaMap"];
    scene.traverse((obj) => {
      const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const m of mats) {
        if (!m) continue;
        for (const k of keys) {
          if (m[k] && m[k].isTexture) texSet.add(m[k]);
        }
      }
    });
    return [...texSet];
  }

  return {
    /** Upload this card's textures to GPU in tiny 2-texture idle slices (0 dropped frames!). */
    async warmGPU(shouldYield = () => false) {
      if (disposed || gpuWarmed) return;
      const textures = collectSceneTextures();
      let idx = 0;
      const waitSlice = () =>
        new Promise((resolve) => {
          if (typeof requestIdleCallback === "function") {
            requestIdleCallback(() => resolve(), { timeout: 60 });
          } else {
            window.setTimeout(resolve, 16);
          }
        });
      while (idx < textures.length && !disposed) {
        if (shouldYield()) {
          await new Promise((r) => window.setTimeout(r, 40));
          continue;
        }
        const end = Math.min(textures.length, idx + 2);
        for (; idx < end; idx += 1) {
          try {
            renderer.initTexture(textures[idx]);
          } catch {}
        }
        if (idx < textures.length) await waitSlice();
      }
      if (!disposed) {
        while (shouldYield() && !disposed) {
          await new Promise((r) => window.setTimeout(r, 40));
        }
        await waitSlice();
        if (!disposed && !shouldYield()) {
          try {
            renderer.compile(scene, camera);
          } catch {}
        }
        gpuWarmed = true;
      }
    },
    isGpuWarmed() {
      return gpuWarmed;
    },
    /** Instant <0.5ms activation for a hot-pooled scene (zero rebuild, zero upload!). */
    activate({ open: wantOpen = false, resetPose = true } = {}) {
      if (disposed) return;
      syncSize(true);
      if (resetPose) {
        orbitX = 0;
        orbitY = 0;
        orbitVX = 0;
        orbitVY = 0;
        tiltX = 0;
        tiltY = 0;
        outer.rotation.set(0, 0, 0);
        hoverX = 0;
        hoverY = 0;
        pointerOver = false;
        lampWanted = 0;
        hoverLamp.intensity = 0;
      }
      const nextOpen = wantOpen ? 1 : 0;
      openTarget = nextOpen;
      if (wantOpen) {
        hinge = { x: OPEN_MAX, v: 0 };
        layoutSpring = { x: 1, v: 0 };
        lastAngle = Number.NaN;
        lastBend = Number.NaN;
      } else {
        hinge = { x: 0, v: 0 };
        layoutSpring = { x: 0, v: 0 };
        lastAngle = Number.NaN;
        lastBend = Number.NaN;
      }
      layoutCard(0.016);
      camera.position.set(
        0,
        stage.camYPerZ * THREE.MathUtils.lerp(stage.closedZ, stage.openZ, layoutSpring.x),
        THREE.MathUtils.lerp(stage.closedZ, stage.openZ, layoutSpring.x),
      );
      scene.updateMatrixWorld(true);
      paused = false;
      lastT = performance.now();
      lampGate.update(hoverLamp, camera);
      renderer.render(scene, camera);
      pageRectVars();
      if (!rafId) rafId = requestAnimationFrame(frame);
    },
    /** Pause/resume WebGL rAF when the 3D canvas is hidden behind the gliding conveyor. */
    setPaused(nextPaused) {
      const want = Boolean(nextPaused);
      if (want === paused || disposed) return;
      paused = want;
      if (paused) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      } else {
        if (sizeDirty) syncSize(true);
        else refreshCanvasRect();
        lastT = performance.now();
        renderer.render(scene, camera);
        pageRectVars();
        rafId = requestAnimationFrame(frame);
      }
    },
    /** Read cached closed hero card geometry (px) without forcing layout. */
    getCardRect() {
      return closedCardRect;
    },
    /** Re-render right inside insert sheet live when user edits text/font/ink. */
    async updateText(nextCard) {
      if (disposed) return;
      await renderInsertSheet(nextCard);
    },
    /** Apply or remove a custom user photo on the left Polaroid mount / cover arch. */
    async updatePhoto(photoUrl, photoCaption, photoMode) {
      if (disposed) return;
      await applyCustomPhoto(photoUrl, photoCaption, photoMode);
    },
    /** Toggle smooth continuous 3D auto-rotation. */
    setAutoRotate(enabled) {
      autoRotate = Boolean(enabled);
    },
    /** Open (true) or close (false) the cover; it hinges left, spring-driven. */
    setOpen(open) {
      const next = open ? 1 : 0;
      if (next === 1 && openTarget === 0) {
        triggerBurst();
        leftImpulse = 0.72;
        leftGlowFlare = 0.65;
        orbitX = 0;
        orbitY = 0;
        orbitVX = 0;
        orbitVY = 0;
      }
      openTarget = next;
    },
    /** Normalized tilt, each -1..1: x yaws the card, y pitches it. */
    setTilt(x, y) {
      applyTilt(x, y);
    },
    /** Feed pointer hover + sweep velocity (px/s) for Pointer Lamp & wind. */
    setPointer(clientX, clientY, over, vxPx = 0, vyPx = 0) {
      pointerOver = Boolean(over);
      if (!pointerOver) {
        hoverX = 0;
        hoverY = 0;
        lampWanted = 0;
        return;
      }
      const rect = cachedRect;
      if (rect.width > 0 && rect.height > 0) {
        hoverX = THREE.MathUtils.clamp(((clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
        hoverY = THREE.MathUtils.clamp(((clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      }
      if (Number.isFinite(vxPx)) {
        wind = THREE.MathUtils.clamp(wind + vxPx * 0.0011, -1, 1);
        sweepWind.x = THREE.MathUtils.clamp(sweepWind.x + vxPx * 0.005, -4, 4);
      }
      if (Number.isFinite(vyPx)) {
        sweepWind.y = THREE.MathUtils.clamp(sweepWind.y - vyPx * 0.005, -4, 4);
      }
      const hit = raycastCover(clientX, clientY);
      if (hit) {
        // Place the pointer lamp just above the front cover OR opened left collage surface!
        const inCenter = center.worldToLocal(hit.point.clone());
        hoverLamp.position.set(inCenter.x, inCenter.y, inCenter.z + 0.52);
        lampWanted = openTarget > 0.5 ? 1.45 : 1.65;
      } else {
        lampWanted = 0;
      }
    },
    /** Free drag-orbit: delta pixels from drag start relative to base orbit. */
    setOrbit(rotX, rotY, isDragging = true) {
      dragging = Boolean(isDragging);
      orbitX = THREE.MathUtils.clamp(Number.isFinite(rotX) ? rotX : 0, -ORBIT_LIMIT.pitch, ORBIT_LIMIT.pitch);
      orbitY = THREE.MathUtils.clamp(Number.isFinite(rotY) ? rotY : 0, -ORBIT_LIMIT.yaw, ORBIT_LIMIT.yaw);
      if (dragging) {
        orbitVX = 0;
        orbitVY = 0;
        autoResumeDelay = 2.4;
      }
    },
    /** Return current orbit radians so the host can drag smoothly from it. */
    getOrbit() {
      return { x: orbitX, y: orbitY };
    },
    /** Release drag with pointer velocity (px/s) for inertia coasting + jiggle. */
    releaseOrbit(vxPx = 0, vyPx = 0) {
      dragging = false;
      orbitVX = THREE.MathUtils.clamp(Number.isFinite(vxPx) ? vxPx : 0, -1800, 1800);
      orbitVY = THREE.MathUtils.clamp(Number.isFinite(vyPx) ? vyPx : 0, -1800, 1800);
      releasedImpulse = Math.max(
        releasedImpulse,
        THREE.MathUtils.clamp(Math.hypot(orbitVX, orbitVY) / 1400, 0, 0.7),
      );
    },
    /** True when the pointer lands on the card (cover or inside pages). */
    hitCard(clientX, clientY) {
      return raycastCard(clientX, clientY);
    },
    /**
     * Test a quick tap against live cover hotspots (candle glow, bells, flowers).
     * Returns true when a hotspot handled the tap (stay closed & play reaction);
     * returns false when the host should flip the card.
     */
    tapAt(clientX, clientY) {
      if (openTarget > 0.5) {
        // When opened, tapping any 3D piece in the dynamic left-page collage triggers a lively spring bounce + sparkle shower!
        if (!leftTapTargets.length) return false;
        const rect = cachedRect;
        if (!rect.width || !rect.height) return false;
        rayNdc.set(
          ((clientX - rect.left) / rect.width) * 2 - 1,
          -(2 * ((clientY - rect.top) / rect.height)) + 1,
        );
        raycaster.setFromCamera(rayNdc, camera);
        const hits = raycaster.intersectObjects(leftTapTargets, false);
        if (hits.length > 0) {
          leftImpulse = 1.0;
          leftGlowFlare = 1.0;
          triggerBurst(hits[0].point);
          return true;
        }
        return false;
      }
      if (!liveSpec || !liveRt) return false;
      const hit = raycastCover(clientX, clientY);
      if (!hit) return false;
      const px = coverLocalToPx(hit.local, coverW, coverH);
      const res = resolveLiveTap(liveSpec, px.x, px.y);
      if (res.kind === "glow") {
        glowFlare = 1;
        if (liveSpec.glowKick) kickMovers(liveRt, liveSpec.glowKick, 1.15);
        releasedImpulse = Math.max(releasedImpulse, 0.45);
        triggerBurst(hit.point);
        return true;
      }
      if (res.kind === "tap") {
        if (res.tap.kick) kickMovers(liveRt, res.tap.kick, 1.1);
        if (res.tap.lift) releasedImpulse = Math.max(releasedImpulse, 0.55);
        if (res.tap.sparkle) {
          const loc = coverPxToLocal(res.tap.sparkle, coverW, coverH);
          const pt = coverMesh.localToWorld(new THREE.Vector3(loc.x, loc.y, CARD_THICKNESS + 0.06));
          triggerBurst(pt);
        } else {
          triggerBurst(hit.point);
        }
        return true;
      }
      return false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      if (resizeObserver) resizeObserver.disconnect();
      for (const lm of lifted) {
        lm.mesh.removeFromParent();
        lm.geometry.dispose();
        lm.texture.dispose();
        lm.material.dispose();
        for (const o of lm.owned) o.dispose();
      }
      for (const lp of leftPieces) {
        lp.holder.removeFromParent();
        lp.geo.dispose();
        lp.map.dispose();
        lp.mat.dispose();
        for (const o of lp.owned) o.dispose();
      }
      if (leftParticles) leftParticles.dispose();
      if (leftGlowMat) {
        leftGlowMat.dispose();
      }
      if (leftGlowLight) leftGlowLight.dispose();
      for (const t of coverReliefOwned) t.dispose();
      frontGeo.dispose();
      rightGeo.dispose();
      sheetGeo.dispose();
      if (cardParticles) cardParticles.dispose();
      if (snowfallMesh && snowfallMat && snowfallTex) {
        snowfallMesh.geometry.dispose();
        snowfallMat.alphaMap && snowfallMat.alphaMap.dispose();
        snowfallMat.dispose();
        snowfallTex.dispose();
      }
      if (glowSpriteMat) {
        glowSpriteMat.dispose();
      }
      if (glowLight) glowLight.dispose();
      burstGeo.dispose();
      burstMat.dispose();
      hoverLamp.dispose();
      shadowPlane.geometry.dispose();
      shadowMat.dispose();
      for (const m of [edge, cover, insideLeft, insideRightBase, insideRightSheet, back]) {
        m.dispose();
      }
      // Keep shared paperNormalTex, shadowTex, glowTex, sparkleTex, renderer & PMREM alive for the 5-card pool!
      coverBaseTex && coverBaseTex.dispose();
      customCoverTex && customCoverTex.dispose();
      insideLeft.map && insideLeft.map.dispose();
      insideRightBase.map && insideRightBase.map.dispose();
      back.map && back.map.dispose();
      insideRightSheet.map && insideRightSheet.map.dispose();
      // Keep shared renderer & PMREM environment alive across style switches (0ms reuse!)
      outer.removeFromParent();
      const parent = canvas.parentElement;
      if (parent) {
        for (const k of ["--page-x", "--page-y", "--page-w", "--page-h"]) {
          parent.style.removeProperty(k);
        }
      }
    },
  };
}

/* ── Helpers that need DOM or pixels ── */

function pixelsToCanvas(pixels) {
  const size = Math.round(Math.sqrt(pixels.length / 4));
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.putImageData(new ImageData(pixels, size, size), 0, 0);
  return canvas;
}

function makeGlowCanvas() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2 - 4);
    g.addColorStop(0, "rgba(255, 245, 200, 0.95)");
    g.addColorStop(0.28, "rgba(255, 208, 110, 0.55)");
    g.addColorStop(0.62, "rgba(255, 180, 75, 0.16)");
    g.addColorStop(1, "rgba(255, 180, 75, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  return canvas;
}

/** RoomEnvironment for PMREM, inlined from three's addon (no remote imports). */
function createRoomEnvironment() {
  const envScene = new THREE.Scene();
  const geometry = new THREE.BoxGeometry();
  geometry.deleteAttribute("uv");
  const roomMaterial = new THREE.MeshStandardMaterial({ side: THREE.BackSide });
  const boxMaterial = new THREE.MeshStandardMaterial();
  const mainLight = new THREE.PointLight(0xffffff, 900, 28, 2);
  mainLight.position.set(0.418, 16.199, 0.3);
  envScene.add(mainLight);
  const room = new THREE.Mesh(geometry, roomMaterial);
  room.position.set(-0.757, 13.219, 0.717);
  room.scale.set(31.713, 28.305, 28.591);
  envScene.add(room);
  const boxes = [
    [-10.906, 2.009, 1.846, 0, -0.195, 2.328, 7.905, 4.651],
    [-5.607, -0.754, -0.758, 0, 0.994, 1.97, 1.534, 3.955],
    [6.167, 0.857, 7.803, 0, 0.561, 3.927, 6.285, 3.687],
    [-2.017, 0.018, 6.124, 0, 0.333, 2.002, 4.566, 2.062],
    [2.291, -0.756, -2.621, 0, -0.286, 1.546, 1.552, 1.496],
    [-2.193, -0.369, -5.547, 0, 0.516, 3.875, 3.482, 2.982],
  ];
  for (const b of boxes) {
    const box = new THREE.Mesh(geometry, boxMaterial);
    box.position.set(b[0], b[1], b[2]);
    box.rotation.set(b[3], b[4], 0);
    box.scale.set(b[5], b[6], b[7]);
    envScene.add(box);
  }
  const lights = [
    [-16.116, 14.37, 8.208, 0.1, 2.428, 2.739, 50],
    [-16.109, 18.021, -8.207, 0.1, 2.425, 2.751, 50],
    [14.904, 12.198, -1.832, 0.15, 4.265, 6.331, 17],
    [-0.462, 8.89, 14.52, 4.38, 5.441, 0.088, 43],
    [3.235, 11.486, -12.541, 2.5, 2.0, 0.1, 20],
    [0, 20, 0, 1, 0.1, 1, 100],
  ];
  for (const l of lights) {
    const light = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    light.material.color.setScalar(l[6]);
    light.position.set(l[0], l[1], l[2]);
    light.scale.set(l[3], l[4], l[5]);
    envScene.add(light);
  }
  // Warm front studio softbox + gentle bounce panel facing the card (+Z) so
  // vertical metallic gold foil reflects warm champagne highlights instead of
  // the dark lower room wall (replaces studio.ts RectAreaLight without addons).
  const softboxes = [
    [-4.2, 4.8, 13.8, 11.0, 8.0, 0.2, 0xfff8ec, 6.5],
    [3.8, 1.4, 14.2, 10.0, 7.5, 0.2, 0xfffaf2, 3.2],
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

void studioBackgroundColor;
