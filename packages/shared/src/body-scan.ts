// Body measurements from a LiDAR scan. The phone stands level on a tripod
// about 2 m away; you turn to four still poses (front, left side, back, right
// side) with your arms held out from your body. Each pose gives the camera's
// outline of you (sharp, from the photo) and a depth map (coarse, from the
// LiDAR), seen through the same lens.
//
// For each site the front outline gives the height to measure at (from your
// joints) and the width across you; the side outline gives the thickness
// front to back. Pixels become metres by how far away that slice is: the
// camera sees your front surface, but the outline's edges are half your
// thickness further back, so width and thickness are worked out together.
// The circumference is then that of an oval (torso, thigh) or a circle
// (upper arm). Real bodies aren't perfect ovals, so scans you also measure
// with a tape teach it your own correction for each site (tapeFactors).
import { z } from 'zod';
import type { DepthScan } from './plate-volume.ts';
import { dateSchema } from './schemas.ts';

export type BodyJoint = 'leftShoulder' | 'rightShoulder' | 'rightElbow' | 'leftHip' | 'rightHip' | 'leftKnee' | 'rightKnee';
type Px = [u: number, v: number];
const NEEDED: BodyJoint[] = ['leftShoulder', 'rightShoulder', 'rightElbow', 'leftHip', 'rightHip', 'leftKnee', 'rightKnee'];

export interface BodyFrame {
  depth: DepthScan;
  /** the person's outline (1 = you), the same view as the depth map, usually sharper */
  mask: { width: number; height: number; data: ArrayLike<number> };
  /** where your joints are, in mask pixels; needed on front frames */
  joints?: Partial<Record<BodyJoint, Px>>;
  /** which way is down, in camera coordinates (x right, y down, z forward); level is [0, 1, 0] */
  gravity?: [number, number, number];
}

export interface BodyScanInput {
  front: BodyFrame[];
  left: BodyFrame[];
  back?: BodyFrame[];
  right?: BodyFrame[];
}

export type BodySite = 'chest' | 'waist' | 'hips' | 'thigh' | 'arm';
export const BODY_SITES: BodySite[] = ['chest', 'waist', 'hips', 'thigh', 'arm'];

export interface SiteMeasure {
  cm: number;
  /** how much the frames disagreed, ± cm */
  spread: number;
  /** height above the camera's centre line, metres, for drawing where it was measured */
  heightM: number;
}

export interface BodyScanResult {
  sites: Partial<Record<BodySite, SiteMeasure>>;
  problems: string[];
}

const median = (xs: number[]) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN;
};
const lerp = (a: Px, b: Px, t: number): Px => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const r1 = (n: number) => Math.round(n * 10) / 10;
/** Ramanujan's oval perimeter, for semi-axes a and b. */
export const ovalPerimeter = (a: number, b: number) => Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));

/** The mask's own lens numbers, scaled from the depth map's (same lens, different size). */
function lens(f: BodyFrame) {
  const sx = f.mask.width / f.depth.width;
  const sy = f.mask.height / f.depth.height;
  return { fx: f.depth.fx * sx, fy: f.depth.fy * sy, cy: f.depth.cy * sy, sx, sy };
}

const inMask = (f: BodyFrame, u: number, v: number) => {
  const x = Math.round(u);
  const y = Math.round(v);
  return x >= 0 && y >= 0 && x < f.mask.width && y < f.mask.height && Boolean(f.mask.data[y * f.mask.width + x]);
};
const holeFor = (f: BodyFrame) => Math.max(2, Math.round(f.mask.width / 200));

/**
 * How far you extend from (u, v) each way along a direction, in mask pixels.
 * Small holes in the outline are stepped over. Null when (u, v) isn't on you,
 * or you reach the edge of the picture.
 */
function span(f: BodyFrame, u: number, v: number, dx: number, dy: number): [number, number] | null {
  if (!inMask(f, u, v)) return null;
  const hole = holeFor(f);
  const reach = (sign: 1 | -1) => {
    let last = 0;
    let miss = 0;
    for (let t = 1; ; t++) {
      const x = u + sign * dx * t;
      const y = v + sign * dy * t;
      if (x < 0 || y < 0 || x >= f.mask.width || y >= f.mask.height) return null;
      if (inMask(f, x, y)) {
        last = t;
        miss = 0;
      } else if (++miss > hole) return last + 0.5;
    }
  };
  const a = reach(-1);
  const b = reach(1);
  return a === null || b === null ? null : [a, b];
}

/** Every stretch of you along row v, as [left, right) in mask pixels. */
function runs(f: BodyFrame, v: number): [number, number][] {
  const out: [number, number][] = [];
  const hole = holeFor(f);
  let start = -1;
  let last = -1;
  for (let u = 0; u < f.mask.width; u++) {
    if (!inMask(f, u, v)) continue;
    if (start >= 0 && u - last > hole + 1) {
      out.push([start, last + 1]);
      start = -1;
    }
    if (start < 0) start = u;
    last = u;
  }
  if (start >= 0) out.push([start, last + 1]);
  return out;
}

/** The depth of your near surface around the middle of a run: the median over its central fifth, a few rows deep. */
function nearDepth(f: BodyFrame, v: number, l: number, r: number): number {
  const { sx, sy } = lens(f);
  const w = r - l;
  const zs: number[] = [];
  for (let y = v - 2; y <= v + 2; y++) {
    for (let x = l + 0.4 * w; x <= r - 0.4 * w; x += 0.5) {
      if (!inMask(f, x, y)) continue;
      const du = Math.min(f.depth.width - 1, Math.max(0, Math.floor(x / sx)));
      const dv = Math.min(f.depth.height - 1, Math.max(0, Math.floor(y / sy)));
      const i = dv * f.depth.width + du;
      const z = Number(f.depth.depth[i]);
      const conf = f.depth.confidence ? Number(f.depth.confidence[i]) : 2;
      if (z > 0 && Number.isFinite(z) && conf >= 1) zs.push(z);
    }
  }
  return median(zs);
}

/** The mask row at a height (metres above the camera's centre line) for something this far away, and back. */
const rowAt = (f: BodyFrame, heightM: number, z: number) => Math.round(lens(f).cy - (heightM * lens(f).fy) / z);
const heightAt = (f: BodyFrame, v: number, z: number) => ((lens(f).cy - v) * z) / lens(f).fy;

/** One frame's reading at one site: the row, the width in pixels and the near-surface depth. */
interface Read {
  v: number;
  px: number;
  z: number;
}

function frontReads(f: BodyFrame, J: Record<BodyJoint, Px>): Partial<Record<BodySite, Read>> {
  const S = lerp(J.leftShoulder, J.rightShoulder, 0.5);
  const P = lerp(J.leftHip, J.rightHip, 0.5);
  const K = lerp(J.leftKnee, J.rightKnee, 0.5);
  const across = (u: number, v: number): Read | null => {
    const s = span(f, u, v, 1, 0);
    return s ? { v, px: s[0] + s[1], z: nearDepth(f, v, u - s[0], u + s[1]) } : null;
  };
  const torso = (t: number) => {
    const [u, v] = lerp(S, P, t);
    return across(u, Math.round(v));
  };
  const rows = (from: number, to: number) => Array.from({ length: Math.max(1, Math.round(to) - Math.round(from) + 1) }, (_, i) => Math.round(from) + i);
  const pick = (list: (Read | null)[], better: (a: Read, b: Read) => boolean) => list.filter((x): x is Read => !!x).reduce<Read | null>((a, b) => (!a || better(b, a) ? b : a), null);

  const out: Partial<Record<BodySite, Read>> = {};
  const chest = torso(0.3);
  if (chest) out.chest = chest;
  // Waist: the narrowest row from half way down the torso to just above the hip joints.
  const waist = pick(rows(lerp(S, P, 0.55)[1], lerp(S, P, 0.95)[1]).map((v) => torso((v - S[1]) / (P[1] - S[1]))), (a, b) => a.px < b.px);
  if (waist) out.waist = waist;
  // Hips: the widest row from the hip joints a fifth of the way down to the knees.
  const hips = pick(rows(P[1], lerp(P, K, 0.2)[1]).map((v) => across(P[0], v)), (a, b) => a.px > b.px);
  if (hips) out.hips = hips;
  // Thigh: the right one, a third of the way from hip to knee.
  const [tu, tv] = lerp(J.rightHip, J.rightKnee, 0.3);
  const thigh = across(tu, Math.round(tv));
  if (thigh) out.thigh = thigh;
  // Upper arm: half way from shoulder to elbow, across the arm rather than along the row.
  const [au, av] = lerp(J.rightShoulder, J.rightElbow, 0.5);
  const dx = J.rightElbow[0] - J.rightShoulder[0];
  const dy = J.rightElbow[1] - J.rightShoulder[1];
  const len = Math.hypot(dx, dy) || 1;
  const arm = span(f, au, av, -dy / len, dx / len);
  if (arm) out.arm = { v: Math.round(av), px: arm[0] + arm[1], z: nearDepth(f, Math.round(av), au - 2, au + 3) };
  return out;
}

/** From the side (or the back), at a height: the widest stretch of you on that row. */
function rowRead(f: BodyFrame, heightM: number, z: number): Read | null {
  const v = rowAt(f, heightM, z);
  if (v < 2 || v >= f.mask.height - 2) return null;
  const rs = runs(f, v);
  if (!rs.length) return null;
  const [l, r] = rs.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
  if (l === 0 || r === f.mask.width) return null;
  return { v, px: r - l, z: nearDepth(f, v, l, r) };
}

const LIMITS: Record<BodySite, [number, number]> = { chest: [50, 200], waist: [40, 200], hips: [50, 200], thigh: [25, 110], arm: [15, 70] };

/**
 * Chest, waist, hips, right thigh and right upper arm from a scan. Needs the
 * front and one side; the back and the other side make it steadier.
 */
export function measureBody(scan: BodyScanInput): BodyScanResult {
  const problems: string[] = [];
  if (!scan.front.length || !scan.left.length) return { sites: {}, problems: ['The scan needs you from the front and from the side.'] };
  for (const f of [...scan.front, ...scan.left, ...(scan.back ?? []), ...(scan.right ?? [])]) {
    const g = f.gravity;
    if (g && Math.acos(Math.min(1, g[1] / (Math.hypot(...g) || 1))) > (5 * Math.PI) / 180) return { sites: {}, problems: ['Level the phone on the tripod first: it was tilted.'] };
  }
  const fronts = scan.front.filter((f) => NEEDED.every((j) => f.joints?.[j])).map((f) => ({ f, reads: frontReads(f, f.joints as Record<BodyJoint, Px>) }));
  if (!fronts.length) return { sites: {}, problems: ['Couldn’t find your shoulders, hips and knees. Face the phone with all of you in view.'] };
  const sideFrames = [...scan.left, ...(scan.right ?? [])];
  const sites: BodyScanResult['sites'] = {};

  for (const site of BODY_SITES) {
    const reads = fronts.flatMap(({ f, reads }) => (reads[site] ? [{ f, r: reads[site]! }] : []));
    if (!reads.length) {
      problems.push(site === 'arm' ? 'Couldn’t measure your arm: hold it out from your side.' : `Couldn’t measure your ${site}: is all of you in view?`);
      continue;
    }
    const zNear = median(reads.map((x) => x.r.z));
    if (!(zNear > 1 && zNear < 4)) return { sites: {}, problems: ['Stand about 2 m from the phone.'] };
    const f0 = reads[0]!.f;
    const fx = lens(f0).fx;
    const v0 = median(reads.map((x) => x.r.v));

    if (site === 'arm') {
      // Round enough: the outline's edges are one radius behind the near surface, so r = px·(z + r) / (2·fx).
      const radius = (px: number, z: number) => (px * z) / (2 * fx - px);
      const each = reads.map((x) => 2 * Math.PI * radius(x.r.px, x.r.z) * 100);
      const r = radius(median(reads.map((x) => x.r.px)), zNear);
      const cm = 2 * Math.PI * r * 100;
      if (cm < LIMITS.arm[0] || cm > LIMITS.arm[1]) problems.push('Your arm looked wrong, so it was left out: hold it out from your side.');
      else sites.arm = { cm: r1(cm), spread: r1((Math.max(...each) - Math.min(...each)) / 2), heightM: heightAt(f0, v0, zNear + r) };
      continue;
    }

    // Half the width (a) and half the thickness (b), refined together. You turn on the spot,
    // so your middle is the same distance away in every pose: zNear + b.
    let a = 0.12;
    let b = 0.1;
    let height = 0;
    let sides: { f: BodyFrame; r: Read }[] = [];
    for (let round = 0; round < 5; round++) {
      const centre = zNear + b;
      height = heightAt(f0, v0, centre);
      sides = sideFrames.flatMap((f) => {
        const r = rowRead(f, height, centre);
        return r ? [{ f, r }] : [];
      });
      if (!sides.length) break;
      const backs = site === 'thigh' ? [] : (scan.back ?? []).flatMap((f) => {
        const r = rowRead(f, height, centre);
        return r ? [{ f, r }] : [];
      });
      const widths = [...reads.map((x) => (x.r.px * (x.r.z + b)) / fx), ...backs.map((x) => (x.r.px * (x.r.z + b)) / lens(x.f).fx)];
      a = median(widths) / 2;
      b = median(sides.map((x) => (x.r.px * (x.r.z + a)) / lens(x.f).fx)) / 2;
    }
    if (!sides.length) {
      problems.push(`Couldn’t see your ${site} from the side.`);
      continue;
    }
    const cm = ovalPerimeter(a, b) * 100;
    const each = [
      ...reads.map((x) => ovalPerimeter((x.r.px * (x.r.z + b)) / fx / 2, b)),
      ...sides.map((x) => ovalPerimeter(a, (x.r.px * (x.r.z + a)) / lens(x.f).fx / 2)),
    ].map((m) => m * 100);
    const [lo, hi] = LIMITS[site];
    if (cm < lo || cm > hi) {
      problems.push(`Your ${site} looked wrong, so it was left out.`);
      continue;
    }
    sites[site] = { cm: r1(cm), spread: r1((Math.max(...each) - Math.min(...each)) / 2), heightM: height };
  }
  return { sites, problems };
}

/**
 * Your outline at real size, for drawing one scan over another: rows from the
 * feet up, 1 cm apart, each [height, left, right, left, right, …] in whole cm,
 * across measured from your middle. Small (a few KB), so it's kept with the scan.
 */
export type BodyOutline = number[][];

export function bodyOutline(f: BodyFrame): BodyOutline {
  const { fx, fy, sx, sy } = lens(f);
  // How far away you are: the median depth of you, plus a little, since the edges are further back than the front.
  const zs: number[] = [];
  let sumU = 0;
  let count = 0;
  let top = Infinity;
  let bottom = -1;
  for (let v = 0; v < f.mask.height; v++) {
    for (let u = 0; u < f.mask.width; u++) {
      if (!f.mask.data[v * f.mask.width + u]) continue;
      sumU += u;
      count++;
      top = Math.min(top, v);
      bottom = Math.max(bottom, v);
      if (u % Math.ceil(sx) === 0 && v % Math.ceil(sy) === 0) {
        const z = Number(f.depth.depth[Math.floor(v / sy) * f.depth.width + Math.floor(u / sx)]);
        if (z > 0 && Number.isFinite(z)) zs.push(z);
      }
    }
  }
  if (!count) return [];
  const z = median(zs) + 0.1;
  const mid = sumU / count;
  const out: BodyOutline = [];
  for (let h = 0; ; h++) {
    const v = Math.round(bottom - (h * 0.01 * fy) / z);
    if (v < top) break;
    const row = [h];
    for (const [l, r] of runs(f, v)) row.push(Math.round(((l - mid) * z * 100) / fx), Math.round(((r - mid) * z * 100) / fx));
    if (row.length > 1 && row.length <= 41) out.push(row);
  }
  return out.slice(0, 260);
}

const outlineSchema = z.array(z.array(z.number().int().min(-300).max(300)).min(3).max(41)).min(20).max(260);

/** A saved scan: the measurements you kept, and the front and side outlines for drawing. */
export const bodyScanSchema = z.object({
  date: dateSchema,
  sites: z.partialRecord(z.enum(['chest', 'waist', 'hips', 'thigh', 'arm']), z.number().min(5).max(300)).refine((s) => Object.keys(s).length > 0, 'Keep at least one measurement.'),
  front: outlineSchema,
  side: outlineSchema.nullable(),
});
export type BodyScanSave = z.infer<typeof bodyScanSchema>;
export type SavedBodyScan = BodyScanSave & { id: string };

/** Scans you also measured with a tape: the last few [scan, tape] cm pairs for each site. */
export type TapePairs = Partial<Record<BodySite, [scan: number, tape: number][]>>;

/** Add one checked pair, keeping the last five for that site. */
export const withTape = (pairs: TapePairs, site: BodySite, scan: number, tape: number): TapePairs => ({ ...pairs, [site]: [...(pairs[site] ?? []), [scan, tape]].slice(-5) });

/**
 * Your own correction for each site: the middle value of tape ÷ scan over the
 * pairs you checked. A pair more than 25% apart is left out as a slip (the
 * wrong spot, or inches typed as cm).
 */
export function tapeFactors(pairs: TapePairs): Partial<Record<BodySite, number>> {
  const out: Partial<Record<BodySite, number>> = {};
  for (const site of BODY_SITES) {
    const ratios = (pairs[site] ?? []).map(([scan, tape]) => tape / scan).filter((r) => r > 0.75 && r < 1.25);
    if (ratios.length) out[site] = median(ratios);
  }
  return out;
}
