// What a building's model looks like from above: its outline and height, for the list (tools/building-shapes.ts) and, for types
// the list doesn't have, from the player's own game files (street/models.worker.ts).
import { assemblePolygons, isolines, ringArea, simplify, type XY } from './geo';
import { STEP, type Packed, type Shape } from './shapes';
import type { Building, MeshData } from './street/assets';
import { passes } from './street/roads';

/** what lies lower than this is ground: paving, kerbs, fences, hedges */
const LOW = 2;
/** a finished building in use: Created, Active, Completed */
const FLAGS = 0x30001;

/** the polygons round a grid's marked cells, simplified */
function outline(on: Uint8Array, w: number, h: number, cell: number, x0: number, z0: number): XY[][][] {
  const grow = (s: Uint8Array, want: number) => {
    const o = s.slice();
    for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) {
      const q = j * w + i;
      if (s[q] !== want && (s[q - 1] === want || s[q + 1] === want || s[q - w] === want || s[q + w] === want)) o[q] = want;
    }
    return o;
  };
  // gaps of a cell or two are closed, then what is as thin as that goes: rails, wires, masts
  const clean = grow(grow(grow(grow(on, 1), 0), 0), 1);
  const rings = isolines(clean, w, h, 0.5, false).filter((r) => r.closed)
    .map((r) => simplify(r.pts.map(([i, j]): XY => [x0 + i * cell, z0 + j * cell]), Math.max(0.6, cell))).filter((r) => r.length > 3);
  const all = assemblePolygons(rings, 9), big = Math.max(0, ...all.map((p) => ringArea(p[0])));
  return all.filter((p) => ringArea(p[0]) > big * 0.02);
}
const pack = (polygons: XY[][][]): Packed => polygons.map((rings) => rings.map((ring) => {
  const out: number[] = [];
  let x = 0, z = 0;
  for (const [px, pz] of ring.slice(0, -1)) { const a = Math.round(px / STEP), b = Math.round(pz / STEP); out.push(a - x, b - z); x = a; z = b; }
  return out;
}));
const area = (polygons: XY[][][]) => polygons.reduce((n, p) => n + p.reduce((m, r) => m + ringArea(r), 0), 0);

function hull(p: XY[]): XY[] {
  const s = [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = (q: XY[]) => {
    const o: XY[] = [];
    for (const c of q) { while (o.length > 1 && (o.at(-1)![0] - o.at(-2)![0]) * (c[1] - o.at(-2)![1]) - (o.at(-1)![1] - o.at(-2)![1]) * (c[0] - o.at(-2)![0]) <= 0) o.pop(); o.push(c); }
    return o.slice(0, -1);
  };
  const o = [...half(s), ...half(s.reverse())];
  return ringArea([...o, o[0]]) > 0 ? [...o, o[0]] : [o[0], ...o.reverse()];
}

/** tri: a model's triangles, nine numbers each; cells: the depth of the type's own lot, negative where extra cells go to the front */
export function shapeOfModel(tri: number[][], cells: number): Shape | 0 {
  const up = tri.filter((q) => Math.max(q[1], q[4], q[7]) > LOW);
  if (!up.length) return 0;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const q of up) for (let i = 0; i < 9; i += 3) { x0 = Math.min(x0, q[i]); x1 = Math.max(x1, q[i]); z0 = Math.min(z0, q[i + 2]); z1 = Math.max(z1, q[i + 2]); }
  const cell = Math.max(0.4, Math.max(x1 - x0, z1 - z0) / 700);
  x0 -= 3 * cell; z0 -= 3 * cell;
  const w = Math.ceil((x1 - x0) / cell) + 4, h = Math.ceil((z1 - z0) / cell) + 4, top = new Float32Array(w * h);
  for (const [ax, ay, az, bx, by, bz, cx, cy, cz] of up) {
    const D = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(D) < 1e-4) continue; // a wall
    const i1 = Math.floor((Math.max(ax, bx, cx) - x0) / cell), j1 = Math.floor((Math.max(az, bz, cz) - z0) / cell);
    for (let j = Math.ceil((Math.min(az, bz, cz) - z0) / cell); j <= j1; j++) for (let i = Math.ceil((Math.min(ax, bx, cx) - x0) / cell); i <= i1; i++) {
      const x = x0 + i * cell - cx, z = z0 + j * cell - cz, u = ((bz - cz) * x + (cx - bx) * z) / D, v = ((cz - az) * x + (ax - cx) * z) / D;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      const y = u * ay + v * by + (1 - u - v) * cy;
      if (y > LOW && y > top[j * w + i]) top[j * w + i] = y;
    }
  }
  const mark = (over: number) => Uint8Array.from(top, (y) => +(y > over));
  const all = outline(mark(LOW), w, h, cell, x0, z0);
  if (!all.length) return 0;
  const ys = Float64Array.from(top.filter((y) => y > LOW)).sort(), height = (q: number, of = ys) => Math.max(1, Math.round(of[Math.floor((of.length - 1) * q)]));
  const high = height(0.95), split = high * 0.6, low = ys.filter((y) => y <= split), tall = ys.filter((y) => y > split);
  // a wide top on a thin stem (a viewing tower): the map shows the stem, cut at two fifths of its height
  if (high > 30 && tall.length > ys.length * 0.5) {
    const cut: XY[] = [], y = high * 0.4;
    for (const q of up) for (const [a, b] of [[0, 3], [3, 6], [6, 0]]) if (q[a + 1] > y !== q[b + 1] > y) { const t = (y - q[a + 1]) / (q[b + 1] - q[a + 1]); cut.push([q[a] + t * (q[b] - q[a]), q[a + 2] + t * (q[b + 2] - q[a + 2])]); }
    if (cut.length > 2) { const stem = simplify(hull(cut), 0.6), size = ringArea(stem); if (stem.length > 3 && size > 9 && size < area(all) * 0.3) return [cells, high, pack([[stem]])]; }
  }
  // a tower on a wide base: two blocks
  if (high > 20 && low.length > ys.length * 0.25 && tall.length > ys.length * 0.04 && height(0.8, low) < high * 0.5) {
    const tower = outline(mark(split), w, h, cell, x0, z0);
    if (tower.length) return [cells, height(0.8, low), pack(all), height(0.5, tall), pack(tower)];
  }
  return [cells, height(0.9), pack(all)];
}

/** reads a mesh of the game or a Workshop item; null where it can't */
export type Meshes = (key: string) => MeshData | null | Promise<MeshData | null>;
/** the triangles of a building's model, nine numbers each; null where a mesh can't be read */
async function triangles(b: Building, mesh: Meshes, all: boolean): Promise<number[][] | null> {
  const out: number[][] = [];
  const add = async (key: string, [px, py, pz]: number[], angle: number) => {
    const m = await mesh(key);
    if (!m) return false;
    const c = Math.cos(angle), s = Math.sin(angle), p = m.pos;
    const v = (i: number) => [px + c * p[i * 3] - s * p[i * 3 + 2], py + p[i * 3 + 1], pz + s * p[i * 3] + c * p[i * 3 + 2]];
    for (let i = 0; i < m.index.length; i += 3) out.push([...v(m.index[i]), ...v(m.index[i + 1]), ...v(m.index[i + 2])]);
    return true;
  };
  if (!b.main || !await add(b.main.mesh, [0, 0, 0], 0)) return null;
  for (const p of b.parts) if ((all || passes(p.flags, FLAGS, 0)) && !await add(p.model.mesh, p.pos, p.angle * Math.PI / 180)) return null;
  return out;
}
/** undefined: not known, as the building has no model or it can't be read. Where nothing stands without the parts shown only at
 *  times (a building that is one such part), those count too */
export async function outlineOf(b: Building, mesh: Meshes): Promise<Shape | 0 | undefined> {
  let s: Shape | 0 | undefined;
  for (const all of b.parts.length ? [false, true] : [false]) {
    const tri = await triangles(b, mesh, all).catch(() => null);
    s = tri ? shapeOfModel(tri, b.expandFront ? -b.length : b.length) : undefined;
    if (s) break;
  }
  return s;
}
