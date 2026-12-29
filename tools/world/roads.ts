// Motorways and railways that stop at the edge of a city go on to one of a neighbour that lies ahead: around hills, over valleys and through ridges.
import { CELL, type End, type Way } from './city';
import { Heap } from './grid';
import type { World } from './land';

/** points in cells */
export interface Line { way: Way; pts: [number, number][]; city?: string }
interface Stub { x: number; y: number; dx: number; dy: number; way: Way; city: number }
const DIR = [[1, 0], [2, 1], [1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-2, 1], [-1, 0], [-2, -1], [-1, -1], [-1, -2], [0, -1], [1, -2], [1, -1], [2, -1]], LONG = DIR.map(([x, y]) => Math.hypot(x, y));
const LEAPS = [3, 5, 8, 12, 18, 26, 40, 60], OUT = [[-1, 0], [1, 0], [0, -1], [0, 1]], MAX = 30000;

export function lines(o: World): Line[] {
  const cell = (c: World['cities'][number], x: number, z: number): [number, number] => [c.i + x / CELL + (c.g.n - 1) / 2, c.j + z / CELL + (c.g.n - 1) / 2];
  const own: Line[] = o.cities.flatMap((c) => c.g.ways.map((l) => ({ way: l.way, city: c.id, pts: l.pts.map(([x, z]) => cell(c, x, z)) })));
  const stubs: Stub[] = [];
  o.cities.forEach((c, city) => {
    const mine: (Stub & { side: number })[] = [];
    for (const e of c.g.ends as End[]) {
      const [x, y] = cell(c, e.x, e.z), [a, b] = OUT[e.side];
      // it has to lead outwards; the two carriageways of a motorway are one
      if (e.dx * a + e.dz * b > 0.3 && !mine.some((q) => q.side === e.side && q.way === e.way && Math.hypot(q.x - x, q.y - y) < 10)) mine.push({ x, y, dx: e.dx, dy: e.dz, way: e.way, city, side: e.side });
    }
    stubs.push(...mine);
  });
  const pairs: { cost: number; a: Stub; b: Stub }[] = [];
  for (const a of stubs) for (const b of stubs) {
    if (a.city >= b.city || a.way !== b.way) continue;
    const d = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / d, uy = (b.y - a.y) / d, from = a.dx * ux + a.dy * uy, to = -b.dx * ux - b.dy * uy;
    if (d * CELL < MAX && from > 0.2 && to > 0.2) pairs.push({ cost: d * (3 - from - to), a, b });
  }
  const used = new Set<Stub>(), between = new Map<string, number>(), joined: Line[] = [];
  for (const { a, b } of pairs.sort((p, q) => p.cost - q.cost)) {
    const key = `${a.city} ${b.city} ${a.way}`, n = between.get(key) ?? 0;
    if (used.has(a) || used.has(b) || n >= (a.way === 'rail' ? 1 : 2)) continue;
    const pts = way(o, a, b); if (!pts) continue;
    used.add(a); used.add(b); between.set(key, n + 1); joined.push({ way: a.way, pts });
  }
  return [...own, ...joined];
}

/** the way that costs least in cells of 64 m, turning a little at a time; null where there is none that isn't a long way round */
function way(o: World, a: Stub, b: Stub): [number, number][] | null {
  const EDGE = 70, steep = a.way === 'rail' ? 0.035 : 0.06, x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) / 2) - EDGE), y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) / 2) - EDGE);
  const w = Math.min(o.W >> 1, Math.floor(Math.max(a.x, b.x) / 2) + EDGE) - x0, h = Math.min(o.H >> 1, Math.floor(Math.max(a.y, b.y) / 2) + EDGE) - y0, z = new Float32Array(w * h), wet = new Uint8Array(w * h), no = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y + y0) * 2 * o.W + (x + x0) * 2, q = y * w + x, c = o.own[p]; z[q] = o.h[p] + o.w[p]; wet[q] = o.w[p] > 0.3 ? 1 : 0;
    if (c >= 0) { const { i, j, g } = o.cities[c], X = p % o.W, Y = Math.floor(p / o.W); if (Math.min(X - i, Y - j, i + g.n - X, j + g.n - Y) > 12) no[q] = 1; } // streets nobody planned don't cross a city
  }
  const at = (e: Stub) => (Math.round(e.y / 2 - 0.5) - y0) * w + Math.round(e.x / 2 - 0.5) - x0, head = (x: number, y: number) => DIR.reduce((m, [p, q], k) => ((p * x + q * y) / LONG[k] > (DIR[m][0] * x + DIR[m][1] * y) / LONG[m] ? k : m), 0);
  const goal = at(b), last = head(-b.dx, -b.dy), first = at(a) * 16 + head(a.dx, a.dy), direct = Math.hypot(a.x - b.x, a.y - b.y) / 2;
  // from where they stop to the edge of their city they go on as they came
  for (const e of [a, b]) for (let k = 0; k < 40; k++) for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const x = Math.round(e.x / 2 + e.dx * k) - x0 + i, y = Math.round(e.y / 2 + e.dy * k) - y0 + j; if (x >= 0 && y >= 0 && x < w && y < h) no[y * w + x] = 0; }
  const cost = new Float32Array(w * h * 16).fill(Infinity), from = new Int32Array(w * h * 16).fill(-1), done = new Uint8Array(w * h * 16), heap = new Heap(), gx = goal % w, gy = Math.floor(goal / w), rest = (p: number) => Math.hypot(p % w - gx, Math.floor(p / w) - gy);
  cost[first] = 0; heap.push(rest(first >> 4), first); let end = -1;
  while (heap.n) {
    if (heap.least > direct * 6 + 60) break;
    const v = heap.pop(); if (done[v]) continue; done[v] = 1; const p = v >> 4, d = v & 15, turned = Math.abs(d - last);
    if (p === goal && Math.min(turned, 16 - turned) <= 2) { end = v; break; }
    const go = (dir: number, m: number, turn: number) => {
      const [ex, ey] = DIR[dir], x = p % w + ex * m, y = Math.floor(p / w) + ey * m, q = y * w + x; if (x < 0 || y < 0 || x >= w || y >= h || no[q] || wet[q]) return;
      const L = LONG[dir] * m, grade = Math.abs(z[q] - z[p]) / (L * 2 * CELL); if (grade > steep) return; let c = L * (1 + 2.5 * (grade / steep) ** 2);
      if (m > 1) { // a bridge or a tunnel
        let high = 0, deep = 0, water = false;
        for (let e = 1; e < m; e++) { const r = p + (ey * w + ex) * e, over = z[r] - z[p] - (z[q] - z[p]) * e / m; if (no[r]) return; water ||= !!wet[r]; high = Math.max(high, over); deep = Math.max(deep, -over); }
        if (water && high > 25) return; c = high > deep && !water ? L * 3.2 + 5 : L * (2.4 + deep / 60) + 5;
      }
      const next = q * 16 + dir, t = cost[v] + c + turn; if (t < cost[next]) { cost[next] = t; from[next] = v; heap.push(t + rest(q), next); }
    };
    go(d, 1, 0); go((d + 1) & 15, 1, 0.7); go((d + 15) & 15, 1, 0.7); for (const m of LEAPS) go(d, m, 0);
  }
  if (end < 0) return null;
  let pts: [number, number][] = []; for (let v = end; v >= 0; v = from[v]) pts.unshift([((v >> 4) % w + x0 + 0.5) * 2, (Math.floor((v >> 4) / w) + y0 + 0.5) * 2]);
  if (pts.length < 2) return null; pts[0] = [a.x, a.y]; pts[pts.length - 1] = [b.x, b.y];
  if (pts.reduce((s, p, k) => (k ? s + Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]) : 0), 0) > direct * 2 * 1.5 + 30) return null;
  for (let r = 0; r < 2; r++) pts = [pts[0], ...pts.slice(1).flatMap((q, k): [number, number][] => { const p = pts[k]; return [[p[0] * 0.75 + q[0] * 0.25, p[1] * 0.75 + q[1] * 0.25], [p[0] * 0.25 + q[0] * 0.75, p[1] * 0.25 + q[1] * 0.75]]; }), pts[pts.length - 1]];
  return pts;
}

/** pieces that meet end to end become one, and points that change nothing go (`off`: by how many cells a line may move) */
export function tidy(all: Line[], off = 0.6): Line[] {
  const groups = new Map<string, Line[]>(), out: Line[] = [];
  for (const l of all) { const k = `${l.city} ${l.way}`; groups.set(k, [...(groups.get(k) ?? []), l]); }
  for (const g of groups.values()) {
    const key = (p: [number, number]) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`, meet = new Map<string, Line[]>(), left = new Set(g), add = (p: [number, number], l: Line) => { const k = key(p); meet.set(k, [...(meet.get(k) ?? []), l]); };
    for (const l of g) { add(l.pts[0], l); add(l.pts[l.pts.length - 1], l); }
    for (const l of g) {
      if (!left.delete(l)) continue; let pts = l.pts;
      for (let turn = 0; turn < 2; turn++) { for (;;) { const k = key(pts[pts.length - 1]), here = meet.get(k)!, next = here.length === 2 ? here.find((n) => left.has(n)) : undefined; if (!next) break; left.delete(next); pts = pts.concat((key(next.pts[0]) === k ? next.pts : [...next.pts].reverse()).slice(1)); } pts = [...pts].reverse(); }
      out.push({ ...l, pts: thin(pts, off) });
    }
  }
  return out;
}
function thin(pts: [number, number][], off: number): [number, number][] {
  const keep = new Uint8Array(pts.length), st = [[0, pts.length - 1]]; keep[0] = keep[pts.length - 1] = 1;
  while (st.length) {
    const [i, j] = st.pop()!, [ax, ay] = pts[i], dx = pts[j][0] - ax, dy = pts[j][1] - ay, l = dx * dx + dy * dy; let far = off, at = -1;
    for (let k = i + 1; k < j; k++) { const t = l ? Math.max(0, Math.min(1, ((pts[k][0] - ax) * dx + (pts[k][1] - ay) * dy) / l)) : 0, d = Math.hypot(pts[k][0] - ax - t * dx, pts[k][1] - ay - t * dy); if (d > far) { far = d; at = k; } }
    if (at > 0) { keep[at] = 1; st.push([i, at], [at, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}
