// A made-up person of known size, drawn the way the phone would see them,
// must measure back to their real circumferences.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyOutline, measureBody, ovalPerimeter, tapeFactors, withTape, type BodyFrame, type TapePairs } from './body-scan.ts';

// Parts in the body's own frame: x across, z front to back, h metres above the floor.
type Part = { up: true; cx: number; a: number; b: number; h0: number; h1: number } | { up: false; h: number; r: number; x0: number; x1: number };
const body: Part[] = [
  { up: true, cx: 0, a: 0.17, b: 0.12, h0: 1.2, h1: 1.5 }, // chest
  { up: true, cx: 0, a: 0.15, b: 0.11, h0: 1.0, h1: 1.2 }, // waist
  { up: true, cx: 0, a: 0.18, b: 0.12, h0: 0.84, h1: 1.0 }, // hips
  { up: true, cx: -0.1, a: 0.08, b: 0.08, h0: 0, h1: 0.84 }, // right leg
  { up: true, cx: 0.1, a: 0.08, b: 0.08, h0: 0, h1: 0.84 }, // left leg
  { up: false, h: 1.42, r: 0.05, x0: -0.75, x1: -0.15 }, // right arm, held out
  { up: false, h: 1.42, r: 0.05, x0: 0.15, x1: 0.75 }, // left arm
];
const D = 2.2; // body centre from the camera
const CAM_H = 1.0;
const W = 576;
const H = 768;
const F = 579; // mask focal length, px
const DS = 3; // depth map is a third of the mask's size

/** Distance along the ray (= camera depth) to the nearest part, or Infinity. */
function hit(u: number, v: number, turn: number): number {
  const [dxc, dy] = [(u - W / 2) / F, (v - H / 2) / F];
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  // camera → body frame: undo the turn about the vertical axis through the body's centre
  const ox = s * D;
  const oz = -c * D;
  const dx = c * dxc - s;
  const dz = s * dxc + c;
  let best = Infinity;
  const quad = (A: number, B: number, C: number) => {
    const disc = B * B - 4 * A * C;
    return disc < 0 ? null : (-B - Math.sqrt(disc)) / (2 * A);
  };
  for (const p of body) {
    if (p.up) {
      const t = quad(dx * dx / p.a ** 2 + dz * dz / p.b ** 2, 2 * ((ox - p.cx) * dx / p.a ** 2 + oz * dz / p.b ** 2), (ox - p.cx) ** 2 / p.a ** 2 + oz * oz / p.b ** 2 - 1);
      if (t !== null && t < best && CAM_H - t * dy >= p.h0 && CAM_H - t * dy <= p.h1) best = t;
    } else {
      // along x: (h - p.h)² + z² = r², with h = CAM_H - t·dy
      const t = quad(dy * dy + dz * dz, 2 * (-(CAM_H - p.h) * dy + oz * dz), (CAM_H - p.h) ** 2 + oz * oz - p.r ** 2);
      const x = t === null ? 0 : ox + t * dx;
      if (t !== null && t < best && x >= p.x0 && x <= p.x1) best = t;
    }
  }
  return best;
}

function frame(turn: number, gravity: [number, number, number] = [0, 1, 0]): BodyFrame {
  const mask = new Uint8Array(W * H);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) mask[v * W + u] = hit(u, v, turn) < 10 ? 1 : 0;
  const dw = W / DS;
  const dh = H / DS;
  const depth = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) depth[y * dw + x] = Math.min(4, hit(x * DS + 1, y * DS + 1, turn));
  // joints on the body's centre line, front view only
  const at = (x: number, h: number): [number, number] => [W / 2 + (F * x) / D, H / 2 + (F * (CAM_H - h)) / D];
  const joints = turn === 0 ? { rightShoulder: at(-0.2, 1.45), leftShoulder: at(0.2, 1.45), rightElbow: at(-0.5, 1.42), rightHip: at(-0.1, 0.95), leftHip: at(0.1, 0.95), rightKnee: at(-0.1, 0.5), leftKnee: at(0.1, 0.5) } : undefined;
  return { depth: { width: dw, height: dh, depth, fx: F / DS, fy: F / DS, cx: W / 2 / DS, cy: H / 2 / DS }, mask: { width: W, height: H, data: mask }, joints, gravity };
}

const cm = (a: number, b: number) => ovalPerimeter(a, b) * 100;
const scan = { front: [frame(0)], left: [frame(Math.PI / 2)], back: [frame(Math.PI)], right: [frame(-Math.PI / 2)] };

test('a body of known size measures back to within a centimetre and a half', () => {
  const r = measureBody(scan);
  assert.deepEqual(r.problems, []);
  const want = { chest: cm(0.17, 0.12), waist: cm(0.15, 0.11), hips: cm(0.18, 0.12), thigh: cm(0.08, 0.08), arm: 2 * Math.PI * 5 };
  for (const [site, c] of Object.entries(want)) {
    const got = r.sites[site as keyof typeof want];
    assert.ok(got, `${site} measured`);
    assert.ok(Math.abs(got.cm - c) < 1.5, `${site}: ${got.cm} cm, really ${c.toFixed(1)}`);
  }
});

test('a tilted phone or a missing side view is said plainly, with no numbers', () => {
  const tilted = measureBody({ ...scan, front: [frame(0, [0, 0.98, 0.17])] });
  assert.deepEqual(tilted.sites, {});
  assert.match(tilted.problems[0]!, /Level the phone/);
  assert.match(measureBody({ front: scan.front, left: [] }).problems[0]!, /from the side/);
});

test('the outline is close to life size: 1.5 m tall, and the waist 30 cm across', () => {
  const o = bodyOutline(scan.front[0]!);
  const top = o.at(-1)![0]!;
  // A little tall: the top and bottom edges are nearer the camera than your middle, so they spread
  // further. Every scan has the same lean, so one drawn over another still lines up.
  assert.ok(Math.abs(top - 150) <= 10, `${top} cm tall`);
  const waist = o.find((r) => r[0] === 110)!;
  assert.equal(waist.length, 3, 'one stretch across at the waist');
  assert.ok(Math.abs(waist[2]! - waist[1]! - 30) <= 2, `waist ${waist[2]! - waist[1]!} cm across`);
  const legs = o.find((r) => r[0] === 40)!;
  assert.equal(legs.length, 5, 'two legs');
});

test('a tape measure teaches each site its own correction, and a slip is ignored', () => {
  let pairs: TapePairs = {};
  for (const [scan, tape] of [[88, 85], [87, 84.5], [89, 85.5], [88, 35]] as const) pairs = withTape(pairs, 'waist', scan, tape); // the last: inches typed as cm
  const f = tapeFactors(withTape(pairs, 'arm', 33, 34));
  assert.ok(Math.abs(f.waist! - 85 / 88) < 0.005, `waist × ${f.waist}`);
  assert.equal(f.arm, 34 / 33);
  assert.equal(f.hips, undefined, 'no tape, no change');
  for (let i = 0; i < 7; i++) pairs = withTape(pairs, 'waist', 90, 90);
  assert.equal(pairs.waist!.length, 5, 'keeps the last five');
  assert.equal(tapeFactors(pairs).waist, 1);
});
