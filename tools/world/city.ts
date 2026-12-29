// What the world needs of a shared city: its ground, water and woods every 32 m, its motorways and railways, and where these stop.
import { gzipSync, gunzipSync } from 'node:zlib';
import { classify, laneInfo } from '../../src/build';
import type { CityData } from '../../src/parse';

/** metres to a cell; the side of a city */
export const CELL = 32, SIDE = 17280;
export type Way = 'road' | 'rail';
/** a road or railway that stops near the edge (west, east, south, north), metres from the city's middle; `dx`, `dz`: which way it was going */
export interface End { x: number; z: number; dx: number; dz: number; way: Way; side: number }
export interface Ground {
  /** the first cell lies `off` metres in from the corner; `n` cells each way */
  off: number; n: number;
  /** metres above the sea; metres of water; woods from 0 to 1 */
  h: Float32Array; w: Float32Array; f: Float32Array;
  ends: End[]; ways: { way: Way; pts: [number, number][] }[];
}
/** beyond what can be built on, a save of Cities: Skylines II has only a far coarser map */
const CS2_RIM = 92;

export function ground(c: CityData): Ground {
  const m = c.terrainSize, rim = c.extras?.source === 'cs2' ? CS2_RIM : 0, n = (m - 1 - 2 * rim) / 2 + 1, half = SIDE / 2;
  const h = new Float32Array(n * n), w = new Float32Array(n * n), f = new Float32Array(n * n), wood = (v: number) => Math.min(c.forestSize - 1, Math.floor((v * 2 + rim) * c.forestSize / m));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const p = (y * 2 + rim) * m + x * 2 + rim, q = y * n + x;
    h[q] = c.height[p] - c.seaLevel; w[q] = c.water[p] > 0.05 ? c.water[p] : 0; f[q] = Math.min(1, c.forest[wood(y) * c.forestSize + wood(x)] / 128);
  }
  const meet = new Map<number, number>(), ends: End[] = [], ways: Ground['ways'] = [];
  for (const s of c.segs) for (const e of [s.sn, s.en]) meet.set(e, (meet.get(e) ?? 0) + 1);
  for (const s of c.segs) {
    const type = c.segTypes.get(s.name), { cls } = classify(s, type, laneInfo(type), c.extras?.caps.lanes === false), pts = s.pts;
    if ((cls !== 'motorway' && cls !== 'trunk' && cls !== 'rail') || pts.length < 2) continue;
    const way = cls === 'rail' ? 'rail' : 'road';
    ways.push({ way, pts: pts.map((p) => [p.x, p.z]) });
    for (const [node, p, q] of [[s.sn, pts[0], pts[1]], [s.en, pts[pts.length - 1], pts[pts.length - 2]]] as const) {
      if (meet.get(node) !== 1) continue;
      const to = [p.x + half, half - p.x, p.z + half, half - p.z], near = Math.min(...to), l = Math.hypot(p.x - q.x, p.z - q.z) || 1;
      if (near < 2200) ends.push({ x: p.x, z: p.z, dx: (p.x - q.x) / l, dz: (p.z - q.z) / l, way, side: to.indexOf(near) });
    }
  }
  return { off: rim * 16, n, h, w, f, ends, ways };
}

/** kept between runs, so that only new cities are read */
export const freeze = (g: Ground) => gzipSync(Buffer.concat([Buffer.from(JSON.stringify({ off: g.off, n: g.n, ends: g.ends, ways: g.ways }) + '\n'), ...[g.h, g.w, g.f].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength))]), { level: 1 });
export function thaw(b: Uint8Array): Ground {
  const d = gunzipSync(b), at = d.indexOf(10), head = JSON.parse(d.subarray(0, at).toString()), a = new Float32Array(new Uint8Array(d.subarray(at + 1)).buffer), N = head.n * head.n;
  return { ...head, h: a.subarray(0, N), w: a.subarray(N, 2 * N), f: a.subarray(2 * N) };
}
