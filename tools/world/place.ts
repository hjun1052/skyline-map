// Where each city stands. Cities that have a place keep it; a new one gets the free place whose neighbours' edges are most like its own.
import { SIDE, type Ground } from './city';

/** between two cities, metres; places lie on a grid of STEP */
export const GAP = 7360, STEP = 640;
const PITCH = SIDE + GAP, SAMPLES = 271, EVERY = SIDE / (SAMPLES - 1), OPPOSITE = [1, 0, 3, 2];
/** the south-western corner, metres */
export interface Place { id: string; x: number; z: number }
interface Edge { h: Float32Array; wet: Uint8Array; ends: { at: number; way: string }[] }

function edges(g: Ground): Edge[] {
  return [0, 1, 2, 3].map((side) => {
    const h = new Float32Array(SAMPLES), wet = new Uint8Array(SAMPLES), ends: Edge['ends'] = [], { n } = g;
    for (let k = 0; k < SAMPLES; k++) { const p = Math.round(k * (n - 1) / (SAMPLES - 1)), q = side === 0 ? p * n : side === 1 ? p * n + n - 1 : side === 2 ? p : (n - 1) * n + p; h[k] = Math.max(-40, g.h[q]); wet[k] = g.w[q] > 0.5 ? 1 : 0; }
    for (const e of g.ends) { const at = (side < 2 ? e.z : e.x) + SIDE / 2; if (e.side === side && !ends.some((o) => o.way === e.way && Math.abs(o.at - at) < 250)) ends.push({ at, way: e.way }); }
    return { h, wet, ends };
  });
}
/** how ill two edges go together, 0 for not at all; `b` lies `t` metres further along, `gap` metres away */
function clash(a: Edge, b: Edge, t: number, gap: number): number {
  const d = Math.round(t / EVERY); let n = 0, high = 0, wet = 0, far = 0, ends = 0;
  for (let k = Math.max(0, d); k < Math.min(SAMPLES, SAMPLES + d); k++) { const slope = (a.h[k] - b.h[k - d]) / gap / 0.08; high += Math.min(2, slope * slope); wet += a.wet[k] === b.wet[k - d] ? 0 : 1; n++; }
  for (const [p, q, s] of [[a, b, -1], [b, a, 1]] as const) for (const e of p.ends) { ends++; far += Math.min(1, ...q.ends.filter((o) => o.way === e.way).map((o) => Math.abs(e.at + s * t - o.at) / 6000)); }
  return (high + 0.8 * wet) / n + (ends ? 0.4 * far / ends : 0) + 0.3 * Math.abs(t) / SIDE;
}
/** the same map of the game, or of the workshop, with another city on it */
const alike = (a: Ground, b: Ground) => {
  const see = (g: Ground, k: number) => g.h[Math.round(((k >> 5) + 0.5) / 32 * (g.n - 1)) * g.n + Math.round((k % 32 + 0.5) / 32 * (g.n - 1))];
  const d = Array.from({ length: 1024 }, (_, k) => Math.abs(see(a, k) - see(b, k))).sort((x, y) => x - y); return d[512] < 6;
};

export function place(cities: Map<string, Ground>, kept: Place[] = []): Place[] {
  const put = kept.filter((p) => cities.has(p.id)), left = new Set([...cities.keys()].filter((id) => !put.some((p) => p.id === id)));
  const edge = new Map([...cities].map(([id, g]) => [id, edges(g)])), known = new Map<string, number | boolean>();
  const once = <T extends number | boolean>(key: string, f: () => T) => { let v = known.get(key) as T | undefined; if (v === undefined) known.set(key, v = f()); return v; };
  if (!put.length && left.size) { // the first: with most ways out
    const id = [...left].reduce((a, b) => (edge.get(b)!.reduce((n, e) => n + e.ends.length, 0) > edge.get(a)!.reduce((n, e) => n + e.ends.length, 0) ? b : a));
    put.push({ id, x: 0, z: 0 }); left.delete(id);
  }
  while (left.size) {
    let best = Infinity, at: Place | null = null; const seen = new Set<string>(), mx = put.reduce((s, p) => s + p.x, 0) / put.length, mz = put.reduce((s, p) => s + p.z, 0) / put.length;
    for (const p of put) for (let side = 0; side < 4; side++) for (let t = -7040; t <= 7040; t += STEP) {
      const x = p.x + [-PITCH, PITCH, t, t][side], z = p.z + [t, t, -PITCH, PITCH][side], key = `${x},${z}`;
      if (seen.has(key)) continue; seen.add(key);
      const away = put.map((o) => ({ id: o.id, dx: x - o.x, dz: z - o.z }));
      if (away.some((o) => Math.max(Math.abs(o.dx), Math.abs(o.dz)) < PITCH)) continue;
      const near = away.flatMap(({ id, dx, dz }) => { const wide = Math.abs(dx) > Math.abs(dz), gap = Math.max(Math.abs(dx), Math.abs(dz)) - SIDE, t = wide ? dz : dx, shared = SIDE - Math.abs(t); return gap > 10000 || shared < 4000 ? [] : [{ id, gap, t, shared, side: wide ? (dx > 0 ? 1 : 0) : dz > 0 ? 3 : 2 }]; });
      const shared = near.reduce((s, o) => s + o.shared, 0); if (!shared) continue;
      for (const id of left) {
        if (away.some((o) => Math.max(Math.abs(o.dx), Math.abs(o.dz)) < 2.5 * PITCH && once(`${o.id} ${id}`, () => alike(cities.get(o.id)!, cities.get(id)!)))) continue;
        const ill = near.reduce((s, o) => s + o.shared * once(`${o.id} ${id} ${o.side} ${o.t} ${o.gap}`, () => clash(edge.get(o.id)![o.side], edge.get(id)![OPPOSITE[o.side]], o.t, o.gap)), 0) / shared;
        // one continent rather than a chain: much shared border, not far from the middle
        const v = ill - 0.35 * Math.min(2.5, shared / SIDE) + 0.3 * Math.hypot(x - mx, z - mz) / 50000;
        if (v < best) { best = v; at = { id, x, z }; }
      }
    }
    if (!at) { const id = [...left][0]; at = { id, x: Math.max(...put.map((p) => p.x)) + 3 * PITCH, z: put[0].z }; } // only cities on the same map are left: an island far off
    put.push(at); left.delete(at.id);
  }
  return put;
}
