// The ground under the street: the save's terrain, levelled under buildings and roads as the game does while it runs
// (TerrainModify; the save itself only has the 16 m height grid), and what covers it: grass, paving, gravel or bare soil.
// Game coordinates, metres.
import type { Building, Net } from './assets';
import type { V3 } from './roads';

export interface Terrain { height: Float32Array; water: Float32Array; size: number }
const HALF = 8640, CELL = 16;

const cubic = (a: number, b: number, c: number, d: number, t: number) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
/** the save's terrain, smoothed between its grid points */
export function rawHeight({ height, size }: Terrain, x: number, z: number): number {
  // called millions of times: no closures
  const most = size - 1, gx = Math.max(0, Math.min(size - 1.001, (x + HALF) / CELL)), gz = Math.max(0, Math.min(size - 1.001, (z + HALF) / CELL)), i = Math.floor(gx), j = Math.floor(gz), u = gx - i;
  const a = Math.max(0, i - 1), b = Math.min(most, i), c = Math.min(most, i + 1), d = Math.min(most, i + 2), r0 = Math.max(0, j - 1) * size, r1 = Math.min(most, j) * size, r2 = Math.min(most, j + 1) * size, r3 = Math.min(most, j + 2) * size;
  return cubic(cubic(height[r0 + a], height[r0 + b], height[r0 + c], height[r0 + d], u), cubic(height[r1 + a], height[r1 + b], height[r1 + c], height[r1 + d], u),
    cubic(height[r2 + a], height[r2 + b], height[r2 + c], height[r2 + d], u), cubic(height[r3 + a], height[r3 + b], height[r3 + c], height[r3 + d], u), gz - j);
}

/** `rawHeight` on a grid of w by w points: the same numbers, with every row of the save smoothed only once */
function rawGrid({ height, size }: Terrain, x0: number, z0: number, step: number, w: number): Float32Array {
  const out = new Float32Array(w * w), most = size - 1, rows = new Map<number, Float64Array>(), spot = (v: number) => Math.max(0, Math.min(size - 1.001, (v + HALF) / CELL)), gx = Float64Array.from({ length: w }, (_, i) => spot(x0 + i * step));
  const row = (r: number) => {
    let l = rows.get(r);
    if (!l) { rows.set(r, l = new Float64Array(w)); const o = r * size; for (let i = 0; i < w; i++) { const k = Math.floor(gx[i]); l[i] = cubic(height[o + Math.max(0, k - 1)], height[o + Math.min(most, k)], height[o + Math.min(most, k + 1)], height[o + Math.min(most, k + 2)], gx[i] - k); } }
    return l;
  };
  for (let j = 0; j < w; j++) {
    const gz = spot(z0 + j * step), k = Math.floor(gz), a = row(Math.max(0, k - 1)), b = row(Math.min(most, k)), c = row(Math.min(most, k + 1)), d = row(Math.min(most, k + 2));
    for (let i = 0; i < w; i++) out[j * w + i] = cubic(a[i], b[i], c[i], d[i], gz - k);
  }
  return out;
}

/** the height of the water's surface at a spot; -Infinity where it is dry */
export function waterLevel({ height, water, size }: Terrain, x: number, z: number): number {
  const g = (v: number) => Math.max(0, Math.min(size - 1.001, (v + HALF) / CELL)), i = Math.floor(g(x)), j = Math.floor(g(z)), u = g(x) - i, v = g(z) - j;
  let sum = 0, part = 0;
  for (const [k, w] of [[j * size + i, (1 - u) * (1 - v)], [j * size + i + 1, u * (1 - v)], [(j + 1) * size + i, (1 - u) * v], [(j + 1) * size + i + 1, u * v]]) if (water[k] > 0.08) { sum += (height[k] + water[k]) * w; part += w; }
  return part ? sum / part : -Infinity;
}

/** a building's lot: centre, height, angle, cells */
export interface Lot { info: Building; x: number; y: number; z: number; mx: number; mz: number; angle: number; width: number; length: number }
/** a road, track or path on the ground, as points along its middle */
export interface Strip { info: Net; line: V3[]; /** both edges, where it climbs and an end is cut at a slant, so that one edge is higher than the other */ edges?: [V3[], V3[]] }
/** the height of a road's surface at a spot between its edges, which are given at the same places along it */
function across([l, r]: [V3[], V3[]], x: number, z: number): number {
  const past = (i: number) => (r[i][0] - l[i][0]) * (z - l[i][2]) - (r[i][2] - l[i][2]) * (x - l[i][0]), last = l.length - 1, way = Math.sign(past(0) - past(last));
  let i = 0, a = past(0) * way, b = past(1) * way;
  while (b > 0 && i < last - 1) { i++; a = b; b = past(i + 1) * way; }
  const t = Math.max(0, Math.min(1, a / (a - b || 1))), at = (e: V3[], k: number) => e[i][k] + (e[i + 1][k] - e[i][k]) * t, ex = at(r, 0) - at(l, 0), ez = at(r, 2) - at(l, 2), w = Math.max(0, Math.min(1, ((x - at(l, 0)) * ex + (z - at(l, 2)) * ez) / (ex * ex + ez * ez || 1)));
  return at(l, 1) + (at(r, 1) - at(l, 1)) * w;
}

const smooth = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
/** how far below a road's own mesh the ground is kept, and how wide the slope beside it is */
const UNDER = 0.55, SLOPE = 7;

/** heights on an (n+1) x (n+1) grid over a square of `size` metres whose corner is (x0, z0) */
export function levelled(t: Terrain, x0: number, z0: number, size: number, n: number, lots: Lot[], strips: Strip[]): Float32Array {
  const step = size / n, w = n + 1, out = rawGrid(t, x0, z0, step, w);
  const each = (ax: number, az: number, bx: number, bz: number, f: (k: number, x: number, z: number) => void) => {
    const i0 = Math.max(0, Math.ceil((ax - x0) / step)), i1 = Math.min(n, Math.floor((bx - x0) / step)), j0 = Math.max(0, Math.ceil((az - z0) / step)), j1 = Math.min(n, Math.floor((bz - z0) / step));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) f(j * w + i, x0 + i * step, z0 + j * step);
  };
  for (const l of lots) {
    if (!l.info.flatten) continue;
    const c = Math.cos(l.angle), s = Math.sin(l.angle), hw = l.width * 4, hl = l.length * 4, r = Math.hypot(hw, hl) + SLOPE;
    each(l.x - r, l.z - r, l.x + r, l.z + r, (k, x, z) => {
      const dx = x - l.x, dz = z - l.z, u = Math.max(Math.abs(dx * c + dz * s) - hw, 0), v = Math.max(Math.abs(dz * c - dx * s) - hl, 0), d = Math.hypot(u, v);
      if (d < SLOPE) out[k] += (l.y - out[k]) * (1 - smooth(d / SLOPE));
    });
  }
  // The nearest road wins beside them, with a slope back to the terrain, and where they lie on top of each other the lowest, as in the game: a road
  // through a wide canal stays open. What only lowers the ground
  // (`lower` without `flatten`: bridges, elevated roads) cuts through a hill in its way and leaves what lies below it alone
  const near = new Float32Array(w * w).fill(Infinity), level = new Float32Array(w * w), sunk = new Uint8Array(w * w), own = near.slice(), high = new Float32Array(w * w), cut = new Float32Array(w * w).fill(Infinity), most = cut.slice();
  for (const { info, line, edges } of strips) {
    if (!info.flatten && !info.lower) continue;
    const touched: number[] = [], hw = info.halfWidth, r = hw + SLOPE, covered = info.segments.length > 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i], b = line[i + 1], ex = b[0] - a[0], ez = b[2] - a[2], len = ex * ex + ez * ez || 1e-6, far = r * r;
      each(Math.min(a[0], b[0]) - r, Math.min(a[2], b[2]) - r, Math.max(a[0], b[0]) + r, Math.max(a[2], b[2]) + r, (k, x, z) => {
        const u = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[2]) * ez) / len)), dx = x - a[0] - ex * u, dz = z - a[2] - ez * u;
        if (dx * dx + dz * dz >= far) return;
        const d = Math.hypot(dx, dz) - hw;
        if (!info.flatten) { const y = a[1] + (b[1] - a[1]) * u - 0.03 - (covered ? UNDER * smooth(-d / 1.5) : 0); if (d <= 0) most[k] = Math.min(most[k], y); else if (out[k] > y) cut[k] = Math.min(cut[k], y + (out[k] - y) * smooth(d / SLOPE)); return; }
        if (d >= own[k]) return;
        if (own[k] === Infinity) touched.push(k);
        own[k] = d; high[k] = edges && i && i + 2 < line.length ? across(edges, x, z) : a[1] + (b[1] - a[1]) * u;
      });
    }
    for (const k of touched) { // only now is it known how high this one is there
      const d = own[k], both = d < 0 && near[k] < 0; own[k] = Infinity;
      if (!both && d >= near[k]) continue;
      if (!both || high[k] < level[k]) level[k] = high[k];
      sunk[k] = covered || both && sunk[k] ? 1 : 0; near[k] = Math.min(near[k], d);
    }
  }
  for (let k = 0; k < out.length; k++) {
    const d = near[k];
    if (d > 0) out[k] = Math.min(out[k], cut[k]);
    if (d > 0 && d < Infinity) out[k] += (level[k] - 0.03 - out[k]) * (1 - smooth(d / SLOPE));
    else if (d <= 0) out[k] = level[k] - (sunk[k] ? 0.03 + UNDER * smooth(-d / 1.5) : 0);
    out[k] = Math.min(out[k], most[k]);
  }
  return out;
}

/** paints what covers the ground: red = paving, green = gravel, blue = bare soil, white = nothing (a building's own floor) */
export function paint(g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, px: number, x0: number, z0: number, size: number, lots: Lot[], strips: Strip[]) {
  const k = px / size, cover = (bits: number) => bits & 1 ? '#fff' : bits & 6 ? '#f00' : bits & 0x10 ? '#0f0' : bits & 0x28 ? '#00f' : '';
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#000'; g.fillRect(0, 0, px, px);
  for (const { info, x, z, mx, mz, angle, width, length } of lots) {
    const c = Math.cos(angle) * k, s = Math.sin(angle) * k, W = width * 4, L = length * 4, front = info.roadside ? 4 : 0;
    // from here: x across the lot, z towards the road
    g.setTransform(c, s, -s, c, (x - x0) * k, (z - z0) * k);
    if (info.fullPavement || info.fullGravel) { g.fillStyle = info.fullPavement ? '#f00' : '#0f0'; g.fillRect(-W, -L, 2 * W, 2 * L + front); }
    if (info.clip) { g.fillStyle = '#fff'; g.fillRect(-W + 0.25, -L + 0.25, 2 * W - 0.5, 2 * L - 0.5); }
    else if (info.surfaces.length) {
      const rows = Math.floor(info.surfaces.length / width), skip = info.expandFront ? rows - length : 0, off = (length - info.length) * (info.expandFront ? -4 : 4);
      for (let l = 0; l < length; l++) for (let m = 0; m < width; m++) {
        const f = cover(info.surfaces[(l + skip) * width + m] ?? 0);
        // row 0 is at the front
        if (f) { g.fillStyle = f; g.fillRect(m * 8 - W - 0.05, L - off - (l + 1) * 8 - 0.05, 8.1, 8.1 + (l === 0 ? front : 0)); }
      }
    }
    if (info.paved.length) {
      g.setTransform(c, s, -s, c, (mx - x0) * k, (mz - z0) * k);
      g.fillStyle = '#f00';
      for (let i = 0; i + 3 < info.paved.length; i += 4) { g.beginPath(); for (let j = 0; j < 4; j++) { const [u, v] = info.paved[i + j]; g.lineTo(u, info.roadside && v > L - 0.1 ? L + 4 : v); } g.fill(); }
    }
  }
  g.setTransform(k, 0, 0, k, -x0 * k, -z0 * k);
  g.lineJoin = g.lineCap = 'round';
  const along = ({ info, line }: Strip, colour: string, more: number) => { g.strokeStyle = colour; g.lineWidth = info.halfWidth * 2 + more; g.beginPath(); for (const p of line) g.lineTo(p[0], p[2]); g.stroke(); };
  for (const s of strips) {
    const { info } = s;
    if (info.lower || !info.pavement && !info.gravel) continue; // a bridge has its own
    along(s, info.pavement ? '#f00' : '#0f0', info.segments.length ? 0.6 : 0);
  }
  // canals and trenches are deep: their banks and bed are their own
  g.lineCap = 'butt';
  for (const s of strips) if (s.info.clip && s.info.segments.length && /^(Canal|DecorationWall)AI$/.test(s.info.ai)) along(s, '#fff', -0.5);
}
