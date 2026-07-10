// characters/momo/generate.mjs  —  `npm run gen:momo`
//
// Draws all 46 real 128×128 PNG frames for the default "Momo" pack (a peach cat-blob) with
// @napi-rs/canvas (build-time devDependency only) and validates character.json against the
// standard-format manifest rules (SPEC §7 + DESIGN §1.9 art tokens). Output is DETERMINISTIC
// and COMMITTED, so the runtime/QA machine never needs the canvas dep and the loader is
// exercised against real files.
//
// Run:  npm run gen:momo   →  writes characters/momo/frames/0001.png … 0046.png
//
// The frame→action allocation is read from character.json so the art always matches the
// manifest the loader validates (single source of truth).

import { createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const FRAMES_DIR = join(HERE, 'frames');
const MANIFEST_PATH = join(HERE, 'character.json');

const SIZE = 128;
const ANCHOR = { x: 64, y: 120 }; // feet anchor

// ── DESIGN §1.9 art tokens ──────────────────────────────────────────────────
const C = {
  body: '#FFC59E',
  shade: '#F2A579',
  belly: '#FFE7D6',
  outline: '#B26B44',
  earInner: '#F79C86',
  blush: 'rgba(255,158,138,0.55)', // #FF9E8A @55%
  eye: '#2B2320',
  spec: '#FFFFFF',
  mouth: '#7A4A33',
  contact: 'rgba(20,16,12,0.18)',
  magRing: '#6B7280',
  magGlass: 'rgba(120,180,255,0.35)',
  magHandle: '#7A5A45',
  zzz: '#8A91A0',
  sparkleCore: '#FFD36B',
  sparkleStar: '#FFFFFF',
  accent: '#E85833',
};

// ── Manifest validation (standard-format rules; SPEC §7) ────────────────────
const REQUIRED_CLASSIC = ['stand', 'walk', 'climb', 'sit', 'fall', 'drag', 'grab', 'throw', 'sleep'];
const REQUIRED_AI = ['thinking', 'analyzing', 'talking', 'celebrating'];

function validateManifest(m) {
  const errs = [];
  const need = (cond, msg) => {
    if (!cond) errs.push(msg);
  };

  need(m && typeof m === 'object', 'manifest is not an object');
  need(m.id === 'momo', `id must be "momo" (got ${JSON.stringify(m?.id)})`);
  need(m.frameSize?.width === SIZE && m.frameSize?.height === SIZE, `frameSize must be ${SIZE}×${SIZE}`);
  need(m.frameCount === 46, `frameCount must be 46 (got ${m?.frameCount})`);
  need(m.frameDir === 'frames', `frameDir must be "frames" (got ${JSON.stringify(m?.frameDir)})`);
  need(
    m.anchor && m.anchor.x >= 0 && m.anchor.x <= SIZE && m.anchor.y >= 0 && m.anchor.y <= SIZE,
    'anchor must lie within the frame',
  );
  need(typeof m.persona === 'string' && m.persona.length > 0, 'persona must be a non-empty string');

  const actions = m.actions ?? {};
  for (const name of REQUIRED_CLASSIC) need(actions[name], `missing required classic action "${name}"`);
  for (const name of REQUIRED_AI) {
    need(actions[name], `missing required AI action "${name}"`);
    if (actions[name]) {
      need(actions[name].aiPose === true, `AI action "${name}" must set aiPose:true`);
      need(typeof actions[name].fallback === 'string', `AI action "${name}" must declare a fallback`);
    }
  }

  // Every frame index in range; the union must cover exactly 1..frameCount (fully allocated).
  const seen = new Set();
  for (const [name, spec] of Object.entries(actions)) {
    need(Array.isArray(spec.frames) && spec.frames.length > 0, `action "${name}" has no frames`);
    need(typeof spec.fps === 'number' && spec.fps > 0, `action "${name}" fps must be > 0`);
    need(typeof spec.loop === 'boolean', `action "${name}" loop must be boolean`);
    for (const f of spec.frames ?? []) {
      need(Number.isInteger(f) && f >= 1 && f <= m.frameCount, `action "${name}" frame ${f} out of range`);
      seen.add(f);
    }
  }
  for (let n = 1; n <= (m.frameCount ?? 0); n++) {
    need(seen.has(n), `frame ${n} is not referenced by any action (manifest not fully allocated)`);
  }

  if (errs.length) {
    throw new Error(`character.json failed validation:\n  - ${errs.join('\n  - ')}`);
  }
  return m;
}

/** Build a frame → {action, i, n} lookup from the manifest's action allocation. */
function buildFrameMap(manifest) {
  const map = new Map();
  for (const [action, spec] of Object.entries(manifest.actions)) {
    spec.frames.forEach((frame, i) => {
      // First writer wins (no overlaps in Momo); keeps art stable if a pack ever shares frames.
      if (!map.has(frame)) map.set(frame, { action, i, n: spec.frames.length });
    });
  }
  return map;
}

// ── Drawing ─────────────────────────────────────────────────────────────────
const TAU = Math.PI * 2;

function strokeFill(ctx, fill, lw = 3) {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lw;
  ctx.strokeStyle = C.outline;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

function contactShadow(ctx, scale) {
  if (scale <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(ANCHOR.x, ANCHOR.y, 30 * scale, 7 * scale, 0, 0, TAU);
  ctx.fillStyle = C.contact;
  ctx.fill();
  ctx.restore();
}

function ear(ctx, cx, apexX, apexY, baseY, w) {
  ctx.beginPath();
  ctx.moveTo(cx - w, baseY);
  ctx.lineTo(apexX, apexY);
  ctx.lineTo(cx + w, baseY);
  ctx.closePath();
  strokeFill(ctx, C.body);
  // inner ear
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.5, baseY - 1);
  ctx.lineTo(apexX, apexY + w * 0.7);
  ctx.lineTo(cx + w * 0.5, baseY - 1);
  ctx.closePath();
  ctx.fillStyle = C.earInner;
  ctx.fill();
}

function eyeOpen(ctx, x, y, look = 0) {
  ctx.beginPath();
  ctx.ellipse(x, y, 5.2, 6.2, 0, 0, TAU);
  ctx.fillStyle = C.eye;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x - 1.6 + look, y - 2, 1.7, 0, TAU);
  ctx.fillStyle = C.spec;
  ctx.fill();
}

function eyeClosed(ctx, x, y) {
  ctx.beginPath();
  ctx.arc(x, y + 1, 5, Math.PI * 0.15, Math.PI * 0.85);
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = C.eye;
  ctx.lineCap = 'round';
  ctx.stroke();
}

function eyeHappy(ctx, x, y) {
  ctx.beginPath();
  ctx.arc(x, y + 3, 5.2, Math.PI * 1.1, Math.PI * 1.9);
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = C.eye;
  ctx.lineCap = 'round';
  ctx.stroke();
}

function mouth(ctx, x, y, kind) {
  ctx.lineWidth = 2;
  ctx.strokeStyle = C.mouth;
  ctx.lineCap = 'round';
  if (kind === 'open' || kind === 'o') {
    ctx.beginPath();
    ctx.ellipse(x, y + 2, kind === 'o' ? 3.5 : 5, kind === 'o' ? 4 : 3.5, 0, 0, TAU);
    ctx.fillStyle = '#5A3324';
    ctx.fill();
  } else if (kind === 'smile') {
    // little cat "w"
    ctx.beginPath();
    ctx.arc(x - 3, y, 3, 0, Math.PI);
    ctx.arc(x + 3, y, 3, 0, Math.PI);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(x - 2.5, y);
    ctx.lineTo(x + 2.5, y);
    ctx.stroke();
  }
}

function blush(ctx, x, y) {
  ctx.beginPath();
  ctx.ellipse(x, y, 6, 3.6, 0, 0, TAU);
  ctx.fillStyle = C.blush;
  ctx.fill();
}

/** A small paw (limb tip). */
function paw(ctx, x, y, r = 8) {
  ctx.beginPath();
  ctx.ellipse(x, y, r, r * 0.85, 0, 0, TAU);
  strokeFill(ctx, C.shade, 2.5);
}

function magnifier(ctx, x, y, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  // glass
  ctx.beginPath();
  ctx.arc(0, 0, 11, 0, TAU);
  ctx.fillStyle = C.magGlass;
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = C.magRing;
  ctx.stroke();
  // handle
  ctx.beginPath();
  ctx.moveTo(8, 8);
  ctx.lineTo(18, 18);
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = C.magHandle;
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

function sparkle(ctx, x, y, s) {
  ctx.save();
  ctx.translate(x, y);
  for (const [dx, dy, r] of [
    [0, 0, 5 * s],
    [11, -6, 3 * s],
    [-10, -9, 2.5 * s],
  ]) {
    ctx.save();
    ctx.translate(dx, dy);
    ctx.beginPath();
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * TAU;
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      ctx.lineTo(Math.cos(a + 0.35) * r * 0.4, Math.sin(a + 0.35) * r * 0.4);
    }
    ctx.closePath();
    ctx.fillStyle = C.sparkleCore;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.35, 0, TAU);
    ctx.fillStyle = C.sparkleStar;
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function zzz(ctx, x, y, rise) {
  ctx.fillStyle = C.zzz;
  ctx.font = 'bold 12px sans-serif';
  const zs = [
    [x, y - rise, 10],
    [x + 9, y - 9 - rise, 13],
    [x + 20, y - 20 - rise, 16],
  ];
  for (const [zx, zy, sz] of zs) {
    ctx.font = `bold ${sz}px sans-serif`;
    ctx.fillText('z', zx, zy);
  }
}

function question(ctx, x, y) {
  ctx.fillStyle = C.accent;
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('?', x, y);
}

/** Compute pose parameters for a given (action, frame-in-action, total). */
function poseFor(action, i, n) {
  const t = n > 1 ? i / n : 0; // 0..1 across the action
  const p = {
    cx: 64,
    cy: 74,
    rx: 34,
    ry: 42,
    sx: 1,
    sy: 1,
    tilt: 0,
    bob: 0,
    eye: 'open',
    look: 0,
    mouth: 'smile',
    arms: 'side',
    legs: 'stand',
    legPhase: 0,
    facing: 1,
    overlay: 'none',
    overlayT: t,
    shadow: 1,
    blush: true,
  };

  switch (action) {
    case 'stand':
      p.bob = i === 1 ? 1.5 : 0;
      p.eye = i === 1 ? 'closed' : 'open'; // frame 2 = blink
      break;
    case 'walk': {
      p.legs = 'walk';
      p.legPhase = (i / n) * TAU;
      p.bob = -Math.abs(Math.sin(p.legPhase * 2)) * 2.5;
      p.arms = 'swing';
      break;
    }
    case 'climb':
      p.legs = 'cling';
      p.arms = 'cling';
      p.facing = -1;
      p.tilt = -0.05;
      p.bob = -(i % 2) * 3;
      p.eye = 'open';
      p.blush = false;
      break;
    case 'sit':
      p.sy = 0.9;
      p.sx = 1.08;
      p.cy = 80;
      p.ry = 38;
      p.legs = 'sit';
      p.arms = 'rest';
      p.bob = i === 1 ? 1 : 0;
      break;
    case 'fall':
      p.legs = 'tuck';
      p.arms = 'up';
      p.sy = 1.06;
      p.sx = 0.96;
      p.shadow = 0.4;
      p.tilt = i === 1 ? 0.08 : -0.05;
      p.eye = 'wide';
      break;
    case 'drag':
      p.legs = 'dangle';
      p.arms = 'up';
      p.tilt = i === 0 ? 0.1 : -0.1; // ±6° sway
      p.shadow = 0.35;
      p.eye = 'wide';
      p.mouth = 'o';
      break;
    case 'grab':
      p.arms = i < 2 ? 'reach' : 'hold';
      p.tilt = 0.06;
      p.cx = 66;
      p.eye = 'wide';
      p.mouth = 'small';
      break;
    case 'throw':
      // wind-up → hurl → follow-through
      p.arms = i === 0 ? 'wind' : 'hurl';
      p.tilt = i === 0 ? -0.12 : 0.14;
      p.eye = 'wide';
      p.mouth = 'open';
      break;
    case 'sleep':
      p.eye = 'closed';
      p.mouth = 'small';
      p.sy = 0.94;
      p.sx = 1.05;
      p.cy = 80;
      p.bob = Math.sin((i / n) * TAU) * 2;
      p.legs = 'sit';
      p.arms = 'rest';
      p.overlay = 'zzz';
      p.blush = false;
      break;
    case 'thinking':
      p.arms = 'chin';
      p.eye = 'open';
      p.look = 1.4; // look up-ish
      p.mouth = 'small';
      p.overlay = 'question';
      p.bob = Math.sin((i / n) * TAU) * 1.2;
      break;
    case 'analyzing':
      p.arms = 'hold-mag';
      p.eye = 'wide';
      p.mouth = 'small';
      p.overlay = 'magnifier';
      break;
    case 'talking':
      p.arms = 'side';
      p.eye = 'open';
      p.mouth = i % 2 === 0 ? 'open' : 'smile';
      p.bob = Math.sin((i / n) * TAU) * 1.2;
      break;
    case 'celebrating':
      p.arms = 'up';
      p.eye = 'happy';
      p.mouth = 'open';
      p.bob = -Math.abs(Math.sin((i / n) * Math.PI)) * 8; // hop
      p.shadow = 1 - Math.abs(Math.sin((i / n) * Math.PI)) * 0.6;
      p.overlay = 'sparkle';
      break;
    default:
      break;
  }
  return p;
}

function drawArms(ctx, p) {
  const { cx, cy } = p;
  switch (p.arms) {
    case 'up':
      paw(ctx, cx - 26, cy - 30);
      paw(ctx, cx + 26, cy - 30);
      break;
    case 'swing':
      paw(ctx, cx - 30, cy + 6 + Math.sin(p.legPhase) * 5);
      paw(ctx, cx + 30, cy + 6 - Math.sin(p.legPhase) * 5);
      break;
    case 'rest':
      paw(ctx, cx - 26, cy + 12, 7);
      paw(ctx, cx + 26, cy + 12, 7);
      break;
    case 'cling':
      paw(ctx, cx - 22, cy - 18);
      paw(ctx, cx - 20, cy + 14);
      break;
    case 'reach':
      paw(ctx, cx + 28, cy - 6);
      paw(ctx, cx - 24, cy + 8);
      break;
    case 'hold':
      paw(ctx, cx + 26, cy - 2);
      paw(ctx, cx + 20, cy + 14);
      break;
    case 'wind':
      paw(ctx, cx - 30, cy - 8);
      paw(ctx, cx - 22, cy + 12);
      break;
    case 'hurl':
      paw(ctx, cx + 32, cy - 14);
      paw(ctx, cx + 22, cy + 8);
      break;
    case 'chin':
      paw(ctx, cx + 20, cy + 6, 7); // paw to chin
      paw(ctx, cx - 28, cy + 10, 7);
      break;
    case 'hold-mag':
      paw(ctx, cx + 16, cy + 2, 7);
      paw(ctx, cx - 26, cy + 10, 7);
      break;
    case 'side':
    default:
      paw(ctx, cx - 30, cy + 8);
      paw(ctx, cx + 30, cy + 8);
      break;
  }
}

function drawLegs(ctx, p) {
  const { cx } = p;
  const footY = 114;
  switch (p.legs) {
    case 'walk': {
      const off = Math.sin(p.legPhase) * 6;
      paw(ctx, cx - 10 + off, footY, 9);
      paw(ctx, cx + 10 - off, footY, 9);
      break;
    }
    case 'sit':
      paw(ctx, cx - 16, footY - 2, 10);
      paw(ctx, cx + 16, footY - 2, 10);
      break;
    case 'tuck':
      paw(ctx, cx - 12, footY - 10, 8);
      paw(ctx, cx + 12, footY - 10, 8);
      break;
    case 'dangle':
      paw(ctx, cx - 9, footY + 2, 8);
      paw(ctx, cx + 9, footY + 6, 8);
      break;
    case 'cling':
      paw(ctx, cx - 18, footY - 6, 9);
      paw(ctx, cx - 16, footY - 24, 9);
      break;
    case 'stand':
    default:
      paw(ctx, cx - 11, footY, 9);
      paw(ctx, cx + 11, footY, 9);
      break;
  }
}

function drawFrame(action, i, n) {
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, SIZE, SIZE);
  const p = poseFor(action, i, n);

  // contact shadow is drawn in screen space (not squashed with the body)
  contactShadow(ctx, p.shadow);

  ctx.save();
  // squash / tilt around the feet anchor, plus vertical bob
  ctx.translate(ANCHOR.x, ANCHOR.y);
  ctx.scale(p.sx, p.sy);
  ctx.rotate(p.tilt);
  ctx.translate(-ANCHOR.x, -ANCHOR.y);
  ctx.translate(0, p.bob);

  // legs behind body
  drawLegs(ctx, p);

  // body blob
  ctx.beginPath();
  ctx.ellipse(p.cx, p.cy, p.rx, p.ry, 0, 0, TAU);
  strokeFill(ctx, C.body);

  // lower shade
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(p.cx, p.cy, p.rx, p.ry, 0, 0, TAU);
  ctx.clip();
  ctx.beginPath();
  ctx.ellipse(p.cx, p.cy + p.ry * 0.6, p.rx, p.ry * 0.55, 0, 0, TAU);
  ctx.fillStyle = C.shade;
  ctx.fill();
  // belly highlight
  ctx.beginPath();
  ctx.ellipse(p.cx, p.cy + p.ry * 0.28, p.rx * 0.5, p.ry * 0.42, 0, 0, TAU);
  ctx.fillStyle = C.belly;
  ctx.fill();
  ctx.restore();

  // ears
  ear(ctx, p.cx - 18, p.cx - 22, p.cy - p.ry - 2, p.cy - p.ry + 12, 11);
  ear(ctx, p.cx + 18, p.cx + 22, p.cy - p.ry - 2, p.cy - p.ry + 12, 11);

  // arms in front of body
  drawArms(ctx, p);

  // face
  const eyeY = p.cy - 6;
  const ex = 12;
  if (p.eye === 'closed') {
    eyeClosed(ctx, p.cx - ex, eyeY);
    eyeClosed(ctx, p.cx + ex, eyeY);
  } else if (p.eye === 'happy') {
    eyeHappy(ctx, p.cx - ex, eyeY);
    eyeHappy(ctx, p.cx + ex, eyeY);
  } else {
    const lk = p.eye === 'wide' ? 0 : p.look;
    eyeOpen(ctx, p.cx - ex, eyeY, lk);
    eyeOpen(ctx, p.cx + ex, eyeY, lk);
  }
  if (p.blush) {
    blush(ctx, p.cx - ex - 8, eyeY + 10);
    blush(ctx, p.cx + ex + 8, eyeY + 10);
  }
  mouth(ctx, p.cx, eyeY + 14, p.mouth);

  ctx.restore(); // undo squash/tilt for overlays that live in screen space

  // pose overlays (magnifier is drawn near the face target; sparkle/zzz/? near the head)
  const headX = p.cx;
  const headTop = p.cy - p.ry + p.bob;
  if (p.overlay === 'magnifier') {
    magnifier(ctx, headX + 30, p.cy + 10 + p.bob, 0.3 + p.overlayT * 0.2);
  } else if (p.overlay === 'sparkle') {
    sparkle(ctx, headX + 26, headTop + 6, 0.8 + p.overlayT * 0.6);
    sparkle(ctx, headX - 30, p.cy + p.bob, 0.6 + (1 - p.overlayT) * 0.5);
  } else if (p.overlay === 'zzz') {
    zzz(ctx, headX + 20, headTop + 4, p.overlayT * 8);
  } else if (p.overlay === 'question') {
    question(ctx, headX + 22, headTop + 2 - p.overlayT * 4);
  }

  return canvas.toBuffer('image/png');
}

// ── PNG sanity: verify a written file really is a 128×128 PNG (IHDR) ─────────
function assertPng128(buf, label) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) throw new Error(`${label}: not a PNG`);
  }
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w !== SIZE || h !== SIZE) throw new Error(`${label}: expected ${SIZE}×${SIZE}, got ${w}×${h}`);
}

// ── Main ────────────────────────────────────────────────────────────────────
function main() {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  validateManifest(manifest);
  console.log('✓ character.json valid (46 frames, fully allocated, AI poses declared).');

  const frameMap = buildFrameMap(manifest);
  mkdirSync(FRAMES_DIR, { recursive: true });

  for (let frame = 1; frame <= manifest.frameCount; frame++) {
    const slot = frameMap.get(frame);
    if (!slot) throw new Error(`frame ${frame} has no action slot`);
    const png = drawFrame(slot.action, slot.i, slot.n);
    assertPng128(png, `frame ${frame} (${slot.action})`);
    const name = `${String(frame).padStart(4, '0')}.png`;
    writeFileSync(join(FRAMES_DIR, name), png);
  }

  // Post-write verification: exactly 46 PNGs, each a valid 128×128 PNG.
  const pngs = readdirSync(FRAMES_DIR).filter((f) => /^\d{4}\.png$/.test(f));
  if (pngs.length !== manifest.frameCount) {
    throw new Error(`expected ${manifest.frameCount} PNGs, found ${pngs.length}`);
  }
  for (const f of pngs) assertPng128(readFileSync(join(FRAMES_DIR, f)), f);

  console.log(`✓ Wrote ${pngs.length} frames → ${FRAMES_DIR}/0001.png … ${String(manifest.frameCount).padStart(4, '0')}.png`);
  console.log('✓ All frames verified as 128×128 PNGs. Momo pack ready (commit the frames).');
}

main();
