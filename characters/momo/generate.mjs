// characters/momo/generate.mjs  —  `npm run gen:momo`
//
// Draws all 46 real 128×128 PNG frames for the default "Momo" pack — the peach-cat shimeji
// specified in features/momo-shimeji/CHARACTER_SPEC.md (art direction, task T12) — with
// @napi-rs/canvas (a build-time devDependency only). Output is DETERMINISTIC (no RNG; every
// per-frame value is a pure function of the frame index) and COMMITTED, so the runtime/QA
// machine never needs the canvas dep and the T4 loader is exercised against real files.
//
// This is a REAL character, not a blob: a big round head + small egg body, cat ears with
// pink inner-ear, big glossy low-set eyes (2 white speculars), cheek blush, heart nose,
// cat-ω mouth, 4 stubby "mitten" paw limbs, and a curled cream-tipped tail — drawn with a
// dual-keyline outline (dark outline + light halo) + radial volume shading so it reads on
// any page. Every action (walk/climb/sit/fall/drag/grab/throw/sleep/stand) and the 4 AI
// poses (thinking/analyzing-with-magnifier/talking/celebrating) get real pose articulation
// per CHARACTER_SPEC §4, with the §5 expression sheet.
//
// HARD INVARIANTS (drop-in rule + T2/T4 compatibility — do NOT change here):
//   - 128×128 canvas, feet anchor (64,120), exactly 46 frames.
//   - character.json's actions / frameCount / frameSize / anchor / frameDir / persona /
//     license stay BYTE-IDENTICAL. This generator only draws richer pixels; it never edits
//     the manifest. (The frame→action allocation is READ from character.json so the art
//     always matches the manifest the loader validates — single source of truth.)
//
// Run:  npm run gen:momo   →  writes characters/momo/frames/0001.png … 0046.png
//
// Coordinate system: 128×128, origin top-left, x → right, y → down; all numbers at 1.0
// scale. Momo is authored FACING RIGHT; the engine mirrors (scaleX) for leftward travel.

import { createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const FRAMES_DIR = join(HERE, 'frames');
const MANIFEST_PATH = join(HERE, 'character.json');

const SIZE = 128;
const ANCHOR = { x: 64, y: 120 }; // feet anchor
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

// ── Palette (CHARACTER_SPEC §2.1 — DESIGN §1.9 tokens + warm-family additions) ─
const C = {
  outline: '#B26B44', // silhouette outline (all body edges)
  ink: '#7A4A33', // interior ink (mouth, seams)
  halo: 'rgba(255,255,255,0.55)', // outer legibility keyline (dark-page separation)
  body: '#FFC59E', // peach main fill
  shade: '#F2A579', // lower body / lower limbs / tail
  belly: '#FFE7D6', // belly patch / general highlight
  muzzle: 'rgba(255,239,226,0.45)', // #FFEFE2 @45% muzzle soft highlight
  earInner: '#F79C86',
  blush: (a) => `rgba(255,158,138,${a})`, // #FF9E8A
  nose: '#D9806A',
  eye: '#2B2320',
  spec: '#FFFFFF',
  openMouth: '#8A4A38',
  tongue: '#E8836B',
  contact: (a) => `rgba(20,16,12,${a})`,
  magRing: '#6B7280',
  magGlass: 'rgba(120,180,255,0.35)',
  magGlint: 'rgba(255,255,255,0.85)',
  magHandle: '#7A5A45',
  zzz: '#8A91A0',
  accent: '#E85833', // thought "?" + sparkle tips
  sparkleCore: '#FFD36B',
  sparkleStar: '#FFFFFF',
  sparkleTip: '#E85833',
};

// ── Rig geometry (CHARACTER_SPEC §3.4 neutral rig + §3.5 pivots) ──────────────
const Lsh = [44, 80];
const Rsh = [84, 80]; // shoulders
const Lhip = [54, 108];
const Rhip = [74, 108]; // hips
const nLP = [38, 96];
const nRP = [90, 96]; // neutral paws
const nLF = [52, 117];
const nRF = [76, 117]; // neutral feet
const NECK = [64, 74];
const SQUASH = [64, 118];

// ── Manifest validation (standard-format rules; SPEC §7) ─────────────────────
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

// ── Geometry helpers ─────────────────────────────────────────────────────────

/**
 * Rotate `pt` about `pivot` by `specDeg` (CHARACTER_SPEC §3.5 sign: + = forward for the
 * right-facing sprite). Canvas angle = -specDeg so a positive spec angle swings a
 * down-hanging limb toward +x (forward). Returns the transformed endpoint.
 */
function rot(pivot, pt, specDeg) {
  const th = -specDeg * DEG;
  const dx = pt[0] - pivot[0];
  const dy = pt[1] - pivot[1];
  const c = Math.cos(th);
  const s = Math.sin(th);
  return [pivot[0] + dx * c - dy * s, pivot[1] + dx * s + dy * c];
}

/** Closed capsule path (rounded limb): joint circle r1 at (x1,y1), paw circle r2 at (x2,y2). */
function capsulePath(ctx, x1, y1, x2, y2, r1, r2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const d = Math.hypot(dx, dy);
  ctx.beginPath();
  if (d < 0.001) {
    ctx.arc(x1, y1, Math.max(r1, r2), 0, TAU);
    return;
  }
  const ux = dx / d;
  const uy = dy / d;
  const nx = -uy;
  const ny = ux; // unit normal (n = perpendicular to the axis)
  const a = Math.atan2(ny, nx); // angle of +n
  ctx.moveTo(x1 + nx * r1, y1 + ny * r1); // joint + n
  ctx.lineTo(x2 + nx * r2, y2 + ny * r2); // paw + n
  ctx.arc(x2, y2, r2, a, a - Math.PI, true); // paw cap (bulges away from joint) → paw - n
  ctx.lineTo(x1 - nx * r1, y1 - ny * r1); // joint - n
  ctx.arc(x1, y1, r1, a + Math.PI, a, true); // joint cap → joint + n
  ctx.closePath();
}

/** Vertical egg (CHARACTER_SPEC §3.2): narrower/pointier at top, round at bottom. */
function eggPath(ctx, cx, topY, botY, halfW, widestY) {
  const upH = (widestY - topY) * 0.42;
  const loH = (botY - widestY) * 0.55;
  ctx.beginPath();
  ctx.moveTo(cx, topY);
  ctx.bezierCurveTo(cx + halfW * 0.62, topY, cx + halfW, widestY - upH, cx + halfW, widestY);
  ctx.bezierCurveTo(cx + halfW, widestY + loH, cx + halfW * 0.55, botY, cx, botY);
  ctx.bezierCurveTo(cx - halfW * 0.55, botY, cx - halfW, widestY + loH, cx - halfW, widestY);
  ctx.bezierCurveTo(cx - halfW, widestY - upH, cx - halfW * 0.62, topY, cx, topY);
  ctx.closePath();
}

/**
 * The 3-step dual-keyline paint (CHARACTER_SPEC §3.1): (1) halo stroke at lineWidth+3,
 * (2) fill (flat or gradient), (3) dark outline stroke at lineWidth. Gives every silhouette
 * part a dark edge with a thin light rim outside → separates on white AND dark pages.
 */
function paint(ctx, pathFn, fill, opts = {}) {
  const { gradient = null, outlineW = 3 } = opts;
  ctx.save();
  pathFn();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = C.halo;
  ctx.lineWidth = outlineW + 3;
  ctx.stroke();
  ctx.restore();
  ctx.save();
  pathFn();
  ctx.fillStyle = gradient || fill;
  ctx.fill();
  ctx.restore();
  ctx.save();
  pathFn();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = C.outline;
  ctx.lineWidth = outlineW;
  ctx.stroke();
  ctx.restore();
}

// ── Volume gradients (CHARACTER_SPEC §2.2 — top-lit radial shading) ───────────
function headGrad(ctx) {
  const g = ctx.createRadialGradient(56, 38, 6, 64, 52, 34);
  g.addColorStop(0, C.belly);
  g.addColorStop(0.45, C.body);
  g.addColorStop(1, C.shade);
  return g;
}
function bodyGrad(ctx) {
  const g = ctx.createRadialGradient(58, 80, 6, 64, 96, 30);
  g.addColorStop(0, C.belly);
  g.addColorStop(0.4, C.body);
  g.addColorStop(1, C.shade);
  return g;
}

// ── Part drawing (each already inside its own transform where needed) ─────────

function tailPath(ctx) {
  // Comma/curl tail (CHARACTER_SPEC §3.4 row 2): base → tip → inner → back.
  ctx.beginPath();
  ctx.moveTo(82, 108);
  ctx.bezierCurveTo(104, 110, 114, 92, 104, 68);
  ctx.quadraticCurveTo(98, 62, 94, 72);
  ctx.bezierCurveTo(100, 90, 86, 98, 78, 98);
  ctx.closePath();
}

function drawTail(ctx) {
  paint(ctx, () => tailPath(ctx), C.shade, { outlineW: 3 });
  // Cream tip tuft, clipped inside the tail silhouette.
  ctx.save();
  tailPath(ctx);
  ctx.clip();
  ctx.beginPath();
  ctx.ellipse(99, 70, 7, 7, 0, 0, TAU);
  ctx.fillStyle = C.belly;
  ctx.fill();
  ctx.restore();
}

function drawLimb(ctx, pivot, end, r1, r2, fill) {
  paint(ctx, () => capsulePath(ctx, pivot[0], pivot[1], end[0], end[1], r1, r2), fill, { outlineW: 3 });
}

function drawBody(ctx, p) {
  ctx.save();
  ctx.translate(SQUASH[0], SQUASH[1]);
  ctx.scale(p.sx, p.sy);
  ctx.translate(-SQUASH[0], -SQUASH[1]);
  paint(ctx, () => eggPath(ctx, 64, 66, 118, 25, 96), null, { gradient: bodyGrad(ctx) });
  // Belly patch (soft, no outline).
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(64, 97, 14, 17, 0, 0, TAU);
  ctx.fillStyle = C.belly;
  ctx.globalAlpha = 0.85;
  ctx.fill();
  ctx.restore();
  ctx.restore();
}

function drawEars(ctx) {
  // Cat-ear triangles (round joins soften the corners). Tips clamped to y8 (advisory A1).
  paint(ctx, () => {
    ctx.beginPath();
    ctx.moveTo(41, 27);
    ctx.lineTo(46, 8);
    ctx.lineTo(61, 21);
    ctx.closePath();
  }, C.body, { outlineW: 3 });
  paint(ctx, () => {
    ctx.beginPath();
    ctx.moveTo(87, 27);
    ctx.lineTo(82, 8);
    ctx.lineTo(67, 21);
    ctx.closePath();
  }, C.body, { outlineW: 3 });
  // Pink inner ears (fill only).
  ctx.save();
  ctx.fillStyle = C.earInner;
  ctx.beginPath();
  ctx.moveTo(46, 24);
  ctx.lineTo(48, 13);
  ctx.lineTo(57, 20);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(82, 24);
  ctx.lineTo(80, 13);
  ctx.lineTo(71, 20);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawHead(ctx) {
  paint(ctx, () => {
    ctx.beginPath();
    ctx.ellipse(64, 49, 32, 30, 0, 0, TAU);
    ctx.closePath();
  }, null, { gradient: headGrad(ctx) });
  // Muzzle soft highlight (layer 10).
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(64, 63, 11, 8, 0, 0, TAU);
  ctx.fillStyle = C.muzzle;
  ctx.fill();
  ctx.restore();
}

function drawEye(ctx, cx, cy, p, right) {
  const ex = cx + p.lookX;
  const ey = cy + p.lookY;
  const shape = right && p.narrowR ? 'squint' : p.eye;

  if (shape === 'happyClosed') {
    // Upward "^" hump (∩) — happy closed eye.
    ctx.save();
    ctx.strokeStyle = C.eye;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy + 4, 5.2, Math.PI * 1.12, Math.PI * 1.88, false);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (shape === 'sleepyClosed') {
    // Downward "‿" arc (∪) — sleepy closed eye.
    ctx.save();
    ctx.strokeStyle = C.eye;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy - 1, 5, Math.PI * 0.18, Math.PI * 0.82, false);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const ry = shape === 'wide' ? 11 : shape === 'squint' ? 7 : 9;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(ex, ey, 7, ry, 0, 0, TAU);
  ctx.fillStyle = C.eye;
  ctx.fill();
  ctx.restore();

  // Specular highlights (shift an extra look*0.5 per §5 "look" mechanics).
  const hx = ex + p.lookX * 0.5;
  const hy = ey + p.lookY * 0.5;
  ctx.save();
  ctx.fillStyle = C.spec;
  if (shape === 'squint') {
    ctx.beginPath();
    ctx.arc(hx - 2, hy - 2, 2, 0, TAU);
    ctx.fill();
  } else {
    const big = shape === 'wide' ? 2 : 3;
    const small = shape === 'wide' ? 1 : 1.5;
    ctx.beginPath();
    ctx.arc(hx - 3, hy - 4, big, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(hx + 2, hy + 4, small, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawNose(ctx) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(61.5, 58.5);
  ctx.lineTo(66.5, 58.5);
  ctx.lineTo(64, 61.6);
  ctx.closePath();
  ctx.fillStyle = C.nose;
  ctx.fill();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.75;
  ctx.strokeStyle = C.outline;
  ctx.stroke();
  ctx.restore();
}

function drawMouth(ctx, p) {
  const y = 64;
  ctx.save();
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const openEllipse = (rx, ry, tongue) => {
    ctx.beginPath();
    ctx.ellipse(64, y + 1, rx, ry, 0, 0, TAU);
    ctx.fillStyle = C.openMouth;
    ctx.fill();
    if (tongue) {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(64, y + 1, rx, ry, 0, 0, TAU);
      ctx.clip();
      ctx.beginPath();
      ctx.ellipse(64, y + 1 + ry * 0.55, rx * 0.7, ry * 0.55, 0, 0, TAU);
      ctx.fillStyle = C.tongue;
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.ellipse(64, y + 1, rx, ry, 0, 0, TAU);
    ctx.strokeStyle = C.ink;
    ctx.stroke();
  };

  switch (p.mouth) {
    case 'omega':
      // Cat-ω: two small down arcs side by side.
      ctx.beginPath();
      ctx.arc(60.6, y - 0.5, 3.1, Math.PI * 0.06, Math.PI * 0.94);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(67.4, y - 0.5, 3.1, Math.PI * 0.06, Math.PI * 0.94);
      ctx.stroke();
      break;
    case 'smile':
      ctx.beginPath();
      ctx.arc(64, y - 2, 3.6, Math.PI * 0.16, Math.PI * 0.84);
      ctx.stroke();
      break;
    case 'flat':
    case 'gritted':
      ctx.beginPath();
      ctx.moveTo(59.5, y);
      ctx.lineTo(68.5, y);
      ctx.stroke();
      break;
    case 'flatShort':
      ctx.beginPath();
      ctx.moveTo(61, y);
      ctx.lineTo(67, y);
      ctx.stroke();
      break;
    case 'tiny':
      ctx.beginPath();
      ctx.moveTo(62.5, y + 1);
      ctx.lineTo(65.5, y + 1);
      ctx.stroke();
      break;
    case 'o':
      openEllipse(3.2, 3.6, false);
      break;
    case 'openOval':
      openEllipse(4, 5, p.tongue);
      break;
    case 'openMid':
      openEllipse(5, 4, p.tongue);
      break;
    case 'openWide':
      openEllipse(7, 5, p.tongue);
      break;
    case 'openSmile':
      openEllipse(6, 5, p.tongue);
      break;
    default:
      ctx.beginPath();
      ctx.moveTo(60, y);
      ctx.lineTo(68, y);
      ctx.stroke();
  }
  ctx.restore();
}

function drawBrows(ctx, p) {
  if (p.brows === 'none') return;
  ctx.save();
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  if (p.brows === 'determined') {
    ctx.beginPath();
    ctx.moveTo(47, 45);
    ctx.lineTo(55, 47.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(81, 45);
    ctx.lineTo(73, 47.5);
    ctx.stroke();
  } else if (p.brows === 'thinking') {
    ctx.beginPath();
    ctx.arc(76, 44, 4.5, Math.PI * 1.08, Math.PI * 1.92);
    ctx.stroke();
  } else if (p.brows === 'analyzing') {
    ctx.beginPath();
    ctx.moveTo(61, 45.5);
    ctx.lineTo(61, 48.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(67, 45.5);
    ctx.lineTo(67, 48.5);
    ctx.stroke();
  }
  ctx.restore();
}

function drawFace(ctx, p) {
  // Blush (layer 11).
  if (p.blush > 0) {
    ctx.save();
    ctx.fillStyle = C.blush(p.blush);
    ctx.beginPath();
    ctx.ellipse(46, 61, 7, 4, 0, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(82, 61, 7, 4, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  // Eyes + highlights (layers 12–13).
  drawEye(ctx, 52, 54, p, false);
  drawEye(ctx, 76, 54, p, true);
  // Nose + mouth + brows (layers 14–16).
  drawNose(ctx);
  drawMouth(ctx, p);
  drawBrows(ctx, p);
}

// ── Props (layer 17) ─────────────────────────────────────────────────────────

function questionMark(ctx, x, y, size, rotDeg) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotDeg * DEG);
  const u = size / 14;
  ctx.strokeStyle = C.accent;
  ctx.lineWidth = 2.4 * u;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.arc(0, -3 * u, 3.2 * u, Math.PI * 0.92, Math.PI * 2.18, false);
  ctx.lineTo(0.4 * u, 2.4 * u);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0.4 * u, 5.4 * u, 1.35 * u, 0, TAU);
  ctx.fillStyle = C.accent;
  ctx.fill();
  ctx.restore();
}

function drawZ(ctx, x, y, sz) {
  const w = sz * 0.72;
  const h = sz * 0.9;
  const sk = sz * 0.26; // italic skew
  ctx.save();
  ctx.strokeStyle = C.zzz;
  ctx.lineWidth = Math.max(1.4, sz * 0.14);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x + sk, y - h);
  ctx.lineTo(x + w + sk, y - h);
  ctx.lineTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.stroke();
  ctx.restore();
}

function sparkle(ctx, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  for (let k = 0; k < 4; k++) {
    const a = k * (Math.PI / 2);
    const a2 = a + Math.PI / 4;
    if (k === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    ctx.lineTo(Math.cos(a2) * r * 0.32, Math.sin(a2) * r * 0.32);
  }
  ctx.closePath();
  ctx.fillStyle = C.sparkleCore;
  ctx.fill();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1;
  ctx.strokeStyle = C.sparkleTip;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.3, 0, TAU);
  ctx.fillStyle = C.sparkleStar;
  ctx.fill();
  ctx.restore();
}

function magnifier(ctx, rx, ry, glint, spark) {
  // Handle (behind the ring; the right paw — drawn earlier in layer 6 — grips its top).
  paint(ctx, () => capsulePath(ctx, rx + 8, ry + 8, rx + 18, ry + 20, 2.6, 2.6), C.magHandle, {
    outlineW: 2,
  });
  // Lens glass.
  ctx.save();
  ctx.beginPath();
  ctx.arc(rx, ry, 12, 0, TAU);
  ctx.fillStyle = C.magGlass;
  ctx.fill();
  ctx.restore();
  // Glint streak, clipped inside the lens (travels per frame).
  ctx.save();
  ctx.beginPath();
  ctx.arc(rx, ry, 12, 0, TAU);
  ctx.clip();
  let gx = rx;
  let gy = ry;
  if (glint === 'ul') {
    gx = rx - 4;
    gy = ry - 4;
  } else if (glint === 'lr') {
    gx = rx + 4;
    gy = ry + 4;
  }
  ctx.strokeStyle = C.magGlint;
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(gx - 4.5, gy + 4.5);
  ctx.lineTo(gx + 4.5, gy - 4.5);
  ctx.stroke();
  ctx.restore();
  // Ring.
  ctx.save();
  ctx.beginPath();
  ctx.arc(rx, ry, 12, 0, TAU);
  ctx.lineWidth = 3;
  ctx.strokeStyle = C.magRing;
  ctx.stroke();
  ctx.restore();
  // Tiny "!" accent spark (found it) on the last analyzing frame.
  if (spark) {
    ctx.save();
    ctx.strokeStyle = C.accent;
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(96, 46);
    ctx.lineTo(96, 50);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(96, 53, 1.3, 0, TAU);
    ctx.fillStyle = C.accent;
    ctx.fill();
    ctx.restore();
  }
}

function drawProps(ctx, p) {
  const prop = p.prop;
  if (!prop) return;
  if (prop.type === 'question') {
    questionMark(ctx, prop.x, prop.y, prop.size, prop.rot);
  } else if (prop.type === 'magnifier') {
    magnifier(ctx, prop.rx, prop.ry, prop.glint, prop.spark);
  } else if (prop.type === 'zzz') {
    for (const [zx, zy, zs] of prop.zs) drawZ(ctx, zx, zy, zs);
    if (prop.bubble) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(70, 66, 3, 0, TAU);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = C.zzz;
      ctx.stroke();
      ctx.restore();
    }
  } else if (prop.type === 'sparkle') {
    for (const [sx, sy, sr] of prop.stars) sparkle(ctx, sx, sy, sr);
  }
}

// ── Pose model (CHARACTER_SPEC §4 per-action framing + §5 expression sheet) ───

function basePose() {
  return {
    bodyDy: 0,
    sx: 1,
    sy: 1,
    LF: [...nLF],
    RF: [...nRF],
    LP: [...nLP],
    RP: [...nRP],
    headTilt: 0,
    tail: 0,
    eye: 'open',
    lookX: 0,
    lookY: 0,
    narrowR: false,
    mouth: 'omega',
    tongue: false,
    blush: 0.55,
    brows: 'none',
    prop: null,
    shadowRx: 26,
    shadowAlpha: 0.18,
  };
}

function seatedLegs(p) {
  // Splayed forward, feet toward viewer (CHARACTER_SPEC §4.4).
  p.RF = rot(Rhip, nRF, 70);
  p.LF = rot(Lhip, nLF, -70);
}

// Per-frame delta tables, transcribed from CHARACTER_SPEC §4 (i = 0-based within the action).
const WALK = [
  { dy: 0, sx: 1.0, sy: 1.0, Rl: 24, Ll: -24, Ra: -16, La: 16, tail: -14, tilt: 3 },
  { dy: 2, sx: 1.03, sy: 0.97, Rl: 10, Ll: -10, Ra: -8, La: 8, tail: -8, tilt: 2 },
  { dy: -2, sx: 0.98, sy: 1.02, Rl: -6, Ll: 14, Ra: 6, La: -6, tail: 6, tilt: 2 },
  { dy: -1, sx: 1.0, sy: 1.0, Rl: -20, Ll: 8, Ra: 14, La: -14, tail: 12, tilt: 3 },
  { dy: 0, sx: 1.0, sy: 1.0, Rl: -24, Ll: 24, Ra: 16, La: -16, tail: 14, tilt: 3 },
  { dy: 2, sx: 1.03, sy: 0.97, Rl: -10, Ll: 10, Ra: 8, La: -8, tail: 8, tilt: 2 },
  { dy: -2, sx: 0.98, sy: 1.02, Rl: 6, Ll: -14, Ra: -6, La: 6, tail: -6, tilt: 2 },
  { dy: -1, sx: 1.0, sy: 1.0, Rl: 20, Ll: -8, Ra: -14, La: 14, tail: -12, tilt: 3 },
];

const CLIMB = [
  { dy: 1, Rl: -10, Ll: 15, RP: [95, 35], LP: [47, 40] }, // reach R
  { dy: -2, Rl: -5, Ll: -5, RP: [93, 40], LP: [50, 40] }, // pull
  { dy: 1, Rl: 15, Ll: -10, RP: [93, 40], LP: [48, 35] }, // reach L
  { dy: -2, Rl: -5, Ll: -5, RP: [94, 40], LP: [49, 40] }, // pull
];

const SLEEP = [
  { dy: 8, sx: 1.12, sy: 0.85, tilt: 12, zs: [[92, 26, 9]] },
  { dy: 6, sx: 1.1, sy: 0.88, tilt: 12, zs: [[92, 26, 9], [100, 18, 12]] },
  { dy: 8, sx: 1.12, sy: 0.85, tilt: 13, zs: [[92, 26, 9], [100, 18, 12], [108, 10, 14]] },
  { dy: 6, sx: 1.1, sy: 0.88, tilt: 12, bubble: true, zs: [[92, 26, 9], [100, 18, 12], [108, 10, 14]] },
];

const THINK = [
  { dy: 0, tilt: 6, RP: [72, 64], look: [2, -2], q: [98, 18, 13, -8] },
  { dy: -1, tilt: 7, RP: [72, 63], look: [2, -3], q: [100, 14, 14, 0] },
  { dy: 0, tilt: 6, RP: [72, 65], look: [2, -2], q: [98, 18, 13, 8] },
  { dy: 0, tilt: 5, RP: [71, 64], look: [1, -2], q: [100, 16, 14, 0] },
];

const ANALYZE = [
  { tilt: 8, mdx: -3, mdy: 1, glint: 'ul', spark: false },
  { tilt: 9, mdx: 0, mdy: 0, glint: 'c', spark: false },
  { tilt: 10, mdx: 3, mdy: -1, glint: 'lr', spark: false },
  { tilt: 9, mdx: 0, mdy: 1, glint: 'c', spark: true },
];

const TALK = [
  { mouth: 'flatShort', Ra: 6, tongue: false, blush: 0.55 },
  { mouth: 'openOval', Ra: 12, tongue: true, blush: 0.55 },
  { mouth: 'openSmile', Ra: 8, tongue: true, blush: 0.6 },
  { mouth: 'openMid', Ra: 4, tongue: false, blush: 0.55 },
];

const CELEBRATE = [
  { dy: 3, RP: [96, 88], LP: [32, 88], eye: 'open', mouth: 'smile', tongue: false, blush: 0.55, stars: [[100, 26, 6]], sRx: 26, sA: 0.18, feet: null },
  { dy: -4, RP: [102, 52], LP: [26, 52], eye: 'open', mouth: 'openWide', tongue: false, blush: 0.6, stars: [[28, 30, 8], [100, 26, 7]], sRx: 20, sA: 0.14, feet: [[74, 112], [54, 112]] },
  { dy: -6, RP: [104, 36], LP: [24, 36], eye: 'happyClosed', mouth: 'openSmile', tongue: true, blush: 0.65, stars: [[28, 30, 9], [100, 26, 10], [64, 10, 8], [96, 52, 7]], sRx: 17, sA: 0.12, feet: [[72, 109], [56, 109]] },
  { dy: -1, RP: [98, 64], LP: [30, 64], eye: 'open', mouth: 'smile', tongue: false, blush: 0.6, stars: [[28, 30, 6], [96, 52, 7]], sRx: 24, sA: 0.16, feet: null },
];

function poseFor(action, i) {
  const p = basePose();
  switch (action) {
    case 'stand': {
      if (i === 1) {
        p.bodyDy = -1;
        p.sx = 0.99;
        p.sy = 1.02;
      }
      break;
    }
    case 'walk': {
      const w = WALK[i % WALK.length];
      p.bodyDy = w.dy;
      p.sx = w.sx;
      p.sy = w.sy;
      p.RF = rot(Rhip, nRF, w.Rl);
      p.LF = rot(Lhip, nLF, w.Ll);
      p.RP = rot(Rsh, nRP, w.Ra);
      p.LP = rot(Lsh, nLP, w.La);
      p.tail = w.tail;
      p.headTilt = w.tilt;
      p.mouth = 'smile';
      break;
    }
    case 'climb': {
      const c = CLIMB[i % CLIMB.length];
      p.bodyDy = c.dy;
      p.RF = rot(Rhip, nRF, c.Rl);
      p.LF = rot(Lhip, nLF, c.Ll);
      p.RP = c.RP;
      p.LP = c.LP;
      p.tail = -40; // hangs down
      p.lookY = -2; // face kept toward viewer, glancing up
      p.mouth = 'flatShort';
      break;
    }
    case 'sit': {
      p.bodyDy = i === 1 ? 5 : 6;
      p.sx = i === 1 ? 1.09 : 1.1;
      p.sy = i === 1 ? 0.9 : 0.88;
      seatedLegs(p);
      p.RP = rot(Rsh, nRP, 8);
      p.LP = rot(Lsh, nLP, -8);
      p.tail = 18;
      p.mouth = 'smile';
      break;
    }
    case 'fall': {
      p.sx = i === 1 ? 0.93 : 0.94;
      p.sy = i === 1 ? 1.09 : 1.08;
      p.RP = i === 1 ? [100, 50] : [98, 54];
      p.LP = i === 1 ? [28, 58] : [30, 54];
      p.RF = i === 1 ? [74, 99] : [72, 101];
      p.LF = i === 1 ? [54, 103] : [56, 101];
      p.eye = 'wide';
      p.mouth = 'o';
      p.shadowRx = 18;
      p.shadowAlpha = 0.12;
      break;
    }
    case 'drag': {
      p.sx = 0.96;
      p.sy = 1.06;
      p.RP = i === 1 ? [76, 44] : [74, 44];
      p.LP = i === 1 ? [52, 44] : [54, 44];
      p.RF = i === 1 ? [80, 118] : [76, 118];
      p.LF = i === 1 ? [48, 118] : [52, 118];
      p.eye = 'wide';
      p.mouth = 'o';
      p.shadowRx = 20;
      p.shadowAlpha = 0.12;
      break;
    }
    case 'grab': {
      seatedLegs(p);
      const g = [
        { dy: 2, sx: 1.02, sy: 0.98, RP: [96, 104], LP: [86, 106], tilt: 8 },
        { dy: 5, sx: 1.06, sy: 0.94, RP: [94, 108], LP: [88, 108], tilt: 6 },
        { dy: 6, sx: 1.1, sy: 0.9, RP: [92, 106], LP: [90, 106], tilt: 5 },
      ][i];
      p.bodyDy = g.dy;
      p.sx = g.sx;
      p.sy = g.sy;
      p.RP = g.RP;
      p.LP = g.LP;
      p.headTilt = g.tilt;
      p.eye = 'squint';
      p.brows = 'determined';
      p.mouth = i === 2 ? 'gritted' : 'flat';
      p.tail = 14;
      break;
    }
    case 'throw': {
      seatedLegs(p);
      const t = [
        { dy: -2, sx: 0.96, sy: 1.06, RP: [96, 60], LP: [90, 64], tilt: -10, eye: 'squint', mouth: 'flat' },
        { dy: 2, sx: 1.06, sy: 0.94, RP: [100, 96], LP: [92, 100], tilt: 15, eye: 'squint', mouth: 'openMid' },
        { dy: 1, sx: 1.02, sy: 0.98, RP: [104, 72], LP: [96, 80], tilt: 20, eye: 'wide', mouth: 'openWide' },
      ][i];
      p.bodyDy = t.dy;
      p.sx = t.sx;
      p.sy = t.sy;
      p.RP = t.RP;
      p.LP = t.LP;
      p.headTilt = t.tilt;
      p.eye = t.eye;
      p.brows = i === 2 ? 'none' : 'determined';
      p.mouth = t.mouth;
      p.tail = i === 0 ? 20 : -10;
      break;
    }
    case 'sleep': {
      const s = SLEEP[i % SLEEP.length];
      p.bodyDy = s.dy;
      p.sx = s.sx;
      p.sy = s.sy;
      seatedLegs(p);
      p.RP = [86, 111];
      p.LP = [42, 111];
      p.headTilt = s.tilt;
      p.eye = 'sleepyClosed';
      p.mouth = 'tiny';
      p.blush = 0.45;
      p.tail = 18;
      p.prop = { type: 'zzz', zs: s.zs, bubble: !!s.bubble };
      break;
    }
    case 'thinking': {
      const t = THINK[i % THINK.length];
      p.bodyDy = t.dy;
      p.RP = t.RP; // paw at chin
      p.LP = [...nLP];
      p.headTilt = t.tilt;
      p.lookX = t.look[0];
      p.lookY = t.look[1];
      p.brows = 'thinking';
      p.mouth = 'flatShort';
      p.prop = { type: 'question', x: t.q[0], y: t.q[1], size: t.q[2], rot: t.q[3] };
      break;
    }
    case 'analyzing': {
      const a = ANALYZE[i % ANALYZE.length];
      const rx = 92 + a.mdx;
      const ry = 66 + a.mdy;
      p.RP = [rx + 8, ry + 8]; // paw grips the handle top
      p.LP = [40, 92]; // left paw on hip
      p.headTilt = a.tilt;
      p.lookX = 2;
      p.lookY = 1; // peer toward the glass
      p.narrowR = true; // R eye narrowed (focused)
      p.brows = 'analyzing';
      p.mouth = 'o';
      p.prop = { type: 'magnifier', rx, ry, glint: a.glint, spark: a.spark };
      break;
    }
    case 'talking': {
      const t = TALK[i % TALK.length];
      p.bodyDy = i % 2 === 0 ? 0 : -1;
      p.RP = rot(Rsh, nRP, t.Ra);
      p.mouth = t.mouth;
      p.tongue = t.tongue;
      p.blush = t.blush;
      break;
    }
    case 'celebrating': {
      const c = CELEBRATE[i];
      p.bodyDy = c.dy;
      p.RP = c.RP;
      p.LP = c.LP;
      if (c.feet) {
        p.RF = c.feet[0];
        p.LF = c.feet[1];
      }
      p.eye = c.eye;
      p.mouth = c.mouth;
      p.tongue = c.tongue;
      p.blush = c.blush;
      p.tail = 14;
      p.prop = { type: 'sparkle', stars: c.stars };
      p.shadowRx = c.sRx;
      p.shadowAlpha = c.sA;
      break;
    }
    default:
      break;
  }
  return p;
}

// ── Frame composition (draw order: CHARACTER_SPEC §3.3, back → front) ─────────
function drawFrame(action, i) {
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, SIZE, SIZE);
  const p = poseFor(action, i);

  // Layer 1: contact shadow — screen space, NOT part of the bodyΔy group (§3.5).
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(ANCHOR.x, 121, p.shadowRx, 5, 0, 0, TAU);
  ctx.fillStyle = C.contact(p.shadowAlpha);
  ctx.fill();
  ctx.restore();

  // Character group — translated by bodyΔy (layers 2–17).
  ctx.save();
  ctx.translate(0, p.bodyDy);

  // Layer 2: tail (behind body), rotate about (80,104).
  ctx.save();
  ctx.translate(80, 104);
  ctx.rotate(p.tail * DEG);
  ctx.translate(-80, -104);
  drawTail(ctx);
  ctx.restore();

  // Layer 3: legs.
  drawLimb(ctx, Lhip, p.LF, 7, 8, C.shade);
  drawLimb(ctx, Rhip, p.RF, 7, 8, C.shade);

  // Layers 4–5: body egg + belly (squash about (64,118)).
  drawBody(ctx, p);

  // Layer 6: arms (in front of the body sides).
  drawLimb(ctx, Lsh, p.LP, 6, 7, C.body);
  drawLimb(ctx, Rsh, p.RP, 6, 7, C.body);

  // Layers 7–16: head group (tilt about the neck (64,74) — head + ears + face together).
  ctx.save();
  ctx.translate(NECK[0], NECK[1]);
  ctx.rotate(p.headTilt * DEG);
  ctx.translate(-NECK[0], -NECK[1]);
  drawEars(ctx);
  drawHead(ctx);
  drawFace(ctx, p);
  ctx.restore();

  // Layer 17: props (magnifier / "?" / "Zzz" / sparkles).
  drawProps(ctx, p);

  ctx.restore();
  return canvas.toBuffer('image/png');
}

// ── PNG sanity: verify a written file really is a 128×128 PNG (IHDR) ──────────
function assertPng128(buf, label) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) throw new Error(`${label}: not a PNG`);
  }
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w !== SIZE || h !== SIZE) throw new Error(`${label}: expected ${SIZE}×${SIZE}, got ${w}×${h}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────
function main() {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  validateManifest(manifest);
  console.log('✓ character.json valid (46 frames, fully allocated, AI poses declared).');

  const frameMap = buildFrameMap(manifest);
  mkdirSync(FRAMES_DIR, { recursive: true });

  for (let frame = 1; frame <= manifest.frameCount; frame++) {
    const slot = frameMap.get(frame);
    if (!slot) throw new Error(`frame ${frame} has no action slot`);
    const png = drawFrame(slot.action, slot.i);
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

  console.log(
    `✓ Wrote ${pngs.length} frames → ${FRAMES_DIR}/0001.png … ${String(manifest.frameCount).padStart(4, '0')}.png`,
  );
  console.log('✓ All frames verified as 128×128 PNGs. Momo peach-cat pack ready (commit the frames).');
}

main();
