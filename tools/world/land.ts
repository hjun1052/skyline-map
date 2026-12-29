// The land between the cities. A city's own cells are never changed.
//   base     an elastic plate through the edges of the cities, so that their slopes go on
//   rivers   what leaves a city as a river finds its way to another one or to the sea
//   relief   smooth hills beside calm cities, valleys cut by run-off beside mountains, each as rough as its neighbours
import { CELL, type Ground } from './city';
import type { Place } from './place';
import { blur, clamp, distance, double, DX, DY, FAR, halve, Heap, hills, noise, plate, ramp, spread } from './grid';

export interface World {
  W: number; H: number;
  /** the south-western corner, metres */
  x: number; z: number;
  /** metres above the sea; metres of water; woods, 0 to 1 */
  h: Float32Array; w: Float32Array; f: Float32Array;
  /** which city a cell belongs to, -1 for none */
  own: Int16Array;
  cities: { id: string; g: Ground; i: number; j: number }[];
}
const DEEP = -60, SEED = 7, OPEN = 9600;

export function world(cities: Map<string, Ground>, places: Place[], log = (_: string) => {}): World {
  const own = Math.round(OPEN / CELL / 2) * 2, side = 540, x = Math.min(...places.map((p) => p.x)) - own * CELL, z = Math.min(...places.map((p) => p.z)) - own * CELL;
  const size = (v: number[], from: number) => Math.ceil(((Math.max(...v) - from) / CELL + side + own) / 32) * 32, W = size(places.map((p) => p.x), x), H = size(places.map((p) => p.z), z);
  const o: World = { W, H, x, z, h: new Float32Array(W * H).fill(DEEP), w: new Float32Array(W * H), f: new Float32Array(W * H), own: new Int16Array(W * H).fill(-1), cities: [] };
  places.forEach((p, k) => {
    const g = cities.get(p.id)!, i = Math.round((p.x + g.off - x) / CELL), j = Math.round((p.z + g.off - z) / CELL); o.cities.push({ id: p.id, g, i, j });
    for (let y = 0; y < g.n; y++) { const q = (y + j) * W + i, r = y * g.n; o.h.set(g.h.subarray(r, r + g.n), q); o.w.set(g.w.subarray(r, r + g.n), q); o.f.set(g.f.subarray(r, r + g.n), q); o.own.fill(k, q, q + g.n); }
  });
  join(o, log); return o;
}

function join(o: World, log: (s: string) => void) {
  const { W, H } = o, known = Uint8Array.from(o.own, (v) => (v < 0 ? 0 : 1));
  // everything but the last step is done with cells of 64 m
  const half = halve(o.h, known, W, H, 4), w = half.W, h = half.H, N = w * h, city = half.known, M = 2 * CELL, away = distance(city, w, h);
  const X = (p: number) => (p % w) * M + o.x, Z = (p: number) => Math.floor(p / w) * M + o.z;

  // ---- the open sea: 5 km off, more or less, and only where it is reached from outside through at least 4 km of it: no round lakes between four cities
  const cw = Math.ceil(w / 8), ch = Math.ceil(h / 8), wet = new Uint8Array(cw * ch), open = new Uint8Array(cw * ch);
  for (let q = 0; q < wet.length; q++) { const p = Math.min(h - 1, Math.floor(q / cw) * 8 + 4) * w + Math.min(w - 1, (q % cw) * 8 + 4); wet[q] = away[p] * M > 5200 + 5500 * hills(X(p), Z(p), SEED + 40, 9000, 3) ? 1 : 0; }
  const shore = distance(wet.map((v) => 1 - v), cw, ch), rim = (x: number, y: number) => Math.min(x, y, cw - 1 - x, ch - 1 - y), todo: number[] = [];
  for (let q = 0; q < wet.length; q++) if (wet[q] && rim(q % cw, Math.floor(q / cw)) === 0) { open[q] = 1; todo.push(q); }
  while (todo.length) { const q = todo.pop()!; for (let d = 0; d < 4; d++) { const x = q % cw + DX[d], y = Math.floor(q / cw) + DY[d], r = y * cw + x; if (x >= 0 && y >= 0 && x < cw && y < ch && wet[r] && !open[r] && (shore[r] >= 4 || rim(x, y) < 4)) { open[r] = 1; todo.push(r); } } }
  const sea = distance(open, cw, ch), fixed = city.slice(), z = half.a;
  for (let p = 0; p < N; p++) if (!city[p] && sea[(Math.floor(p / w) >> 3) * cw + ((p % w) >> 3)] < 4 && away[p] * M > 5200 + 5500 * hills(X(p), Z(p), SEED + 40, 9000, 5)) { fixed[p] = 1; z[p] = DEEP; }

  // ---- base
  const c2 = halve(z, fixed, w, h), plain = plate(c2.a, c2.known, c2.W, c2.H, 0.02), base = double(plain, c2.W, c2.H, w, h); log('base');
  const rivers = lead(o, plain, c2.W, c2.H, halve(z, city, w, h, 1).known); log(`${rivers.length} rivers`);
  const low = bed(o, rivers, w, h, M, city);

  // ---- how rugged the cities near by are: the height of their hills, in metres
  const mean = blur(half.a, w, h, 8), dry = new Uint8Array(N), rough = new Float32Array(N);
  for (let p = 0; p < N; p++) if (city[p] && half.a[p] > 0) { dry[p] = 1; rough[p] = Math.log((half.a[p] - mean[p]) ** 2 + 0.5); }
  const wild = near(rough, dry, w, h, 5).map((v) => Math.exp(v / 2));

  // ---- relief
  const calm = new Float32Array(N), cut = new Float32Array(N);
  for (let p = 0; p < N; p++) {
    if (fixed[p]) { calm[p] = cut[p] = z[p]; continue; }
    const x = X(p), y = Z(p), bx = x + 500 * noise(x / 3000, y / 3000, SEED + 7), by = y + 500 * noise(x / 3000, y / 3000, SEED + 8), dry = clamp((base[p] + 25) / 80, 0.15, 1), from = Math.min(1, away[p] / 6);
    calm[p] = Math.min(low.top[p], base[p] + from * Math.min(130, 12 + 5 * wild[p]) * dry * hills(bx, by, SEED, 2600, 6));
    cut[p] = Math.min(low.top[p], base[p] + from * dry * Math.max(2, wild[p]) * (0.9 + 2.6 * hills(bx, by, SEED, 2400, 6)));
  }
  for (let p = 0; p < N; p++) if (low.level[p] > -1e5) calm[p] = cut[p] = low.level[p];
  erode(cut, base, low, fixed, away, w, h, M); log('valleys');
  for (let p = 0; p < N; p++) if (!fixed[p]) { const u = ramp(away[p], 0, 10) * ramp(wild[p], 15, 45); z[p] = calm[p] * (1 - u) + cut[p] * u; }
  meetEdge(z, city, away, w, h);

  // ---- each octave as strong as in the cities near by
  let rest: Float32Array = z.slice(); const bands: Float32Array[] = [], ground = new Uint8Array(N), gap = new Uint8Array(N);
  for (let p = 0; p < N; p++) { if (city[p]) ground[p] = half.a[p] > 0 ? 1 : 0; else gap[p] = z[p] > 1 && low.level[p] < -1e5 ? 1 : 0; }
  for (const r of [1, 2, 4, 8]) { const s = blur(blur(rest, w, h, r), w, h, r); bands.push(rest.map((v, p) => v - s[p])); rest = s; }
  bands.forEach((b, k) => {
    const strength = (which: Uint8Array, r: number) => near(b.map((v, p) => (which[p] ? Math.log(v * v + 1e-3) : 0)), which, w, h, r), want = strength(ground, 4), have = strength(gap, 4), most = k < 2 ? 1.7 : 2;
    for (let p = 0; p < N; p++) if (gap[p]) z[p] += b[p] * (clamp(Math.exp((want[p] - have[p]) / 2), 0.12, most) - 1) * Math.min(1, away[p] / (2 << k));
  });
  for (let p = 0; p < N; p++) if (!city[p]) { if (gap[p]) z[p] = Math.max(0.8, z[p]); if (low.level[p] > -1e5) z[p] = low.level[p] - low.deep[p]; else z[p] = Math.min(z[p], low.top[p]); }
  meetEdge(z, city, away, w, h); log('relief');

  // ---- cells of 32 m
  const fine = double(z, w, h, W, H), far = distance(known, W, H), slope = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const p = y * W + x; slope[p] = Math.hypot(fine[p + 1] - fine[p - 1], fine[p + W] - fine[p - W]) / (2 * CELL); }
  // what the coarse cells missed at the edge fades out over 300 m
  const miss = new Float32Array(W * H), band: number[] = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const p = y * W + x; if (known[p]) { if (!known[p - 1] || !known[p + 1] || !known[p - W] || !known[p + W]) miss[p] = o.h[p] - fine[p]; } else if (far[p] < 10) band.push(p); }
  relax(miss, band, W, 40, 0.96);
  const stream = bed(o, rivers, W, H, CELL, known);
  for (let p = 0; p < W * H; p++) if (!known[p]) {
    let v = fine[p] + miss[p] + Math.min(1, far[p] / 6) * Math.min(3, 14 * slope[p]) * noise((p % W) / 2.7, Math.floor(p / W) / 2.7, SEED + 20);
    if (stream.level[p] > -1e5) { v = stream.level[p] - stream.deep[p]; if (stream.level[p] > 0.3) o.w[p] = stream.deep[p]; } else if (stream.bank[p] > -1e5) v = Math.max(v, stream.bank[p]);
    o.h[p] = v;
  }
  // puddles become land, everything else below the sea is water
  const seen = new Uint8Array(W * H), pool: number[] = [];
  for (let p = 0; p < W * H; p++) {
    if (seen[p] || known[p] || o.h[p] >= 0 || o.w[p]) continue;
    pool.length = 0; pool.push(p); seen[p] = 1; let keep = false;
    for (let k = 0; k < pool.length; k++) for (let d = 0; d < 4; d++) { const q = pool[k] + DX[d] + DY[d] * W; if (q < 0 || q >= W * H) keep = true; else if (known[q]) keep ||= o.w[q] > 0.3; else if (!seen[q] && o.h[q] < 0) { seen[q] = 1; pool.push(q); } }
    for (const q of pool) if (keep || pool.length > 60) o.w[q] = -o.h[q]; else o.h[q] = 0.5;
  }
  // ---- woods: as much as the cities near by have, in patches, not on cliffs
  const share = halve(o.f, known, W, H, 4), much = double(near(share.a, share.known, w, h, 6), w, h, W, H), edge = spread(o.f, known, W, H);
  for (let p = 0; p < W * H; p++) if (!known[p]) { const x = (p % W) * CELL + o.x, y = Math.floor(p / W) * CELL + o.z, u = ramp(far[p], 0, 9); o.f[p] = o.w[p] || o.h[p] < 1.5 || slope[p] > 0.9 ? 0 : clamp(((much[p] * 1.25 - 0.5 - 0.9 * hills(x, y, SEED + 70, 900, 6)) * 5 + 0.5) * u + edge[p] * (1 - u), 0, 1); }
  log('details');
}

/** a figure of the cities, carried over to the land between them and evened out over about `r` × 256 m */
function near(a: Float32Array, known: Uint8Array, W: number, H: number, r: number): Float32Array {
  const b = halve(a, known, W, H, 1), c = halve(b.a, b.known, b.W, b.H, 1), s = blur(blur(spread(c.a, c.known, c.W, c.H), c.W, c.H, r), c.W, c.H, r);
  return double(double(s, c.W, c.H, b.W, b.H), b.W, b.H, W, H);
}
/** lets the values at the edge fade out over the `cells` beside it */
function relax(v: Float32Array, cells: number[], W: number, rounds: number, keep: number) {
  const next = new Float32Array(cells.length);
  for (let k = 0; k < rounds; k++) { cells.forEach((p, i) => { next[i] = keep / 4 * (v[p - 1] + v[p + 1] + v[p - W] + v[p + W]); }); cells.forEach((p, i) => { v[p] = next[i]; }); }
}
/** Bends the new land beside a city until height and slope both go on from it, and its own hills change as little as they can: least squares of the change in curvature */
function meetEdge(z: Float32Array, city: Uint8Array, away: Float32Array, W: number, H: number) {
  const cells: number[] = [], rows: number[] = [], seen = new Uint8Array(z.length);
  for (let y = 3; y < H - 3; y++) for (let x = 3; x < W - 3; x++) { const p = y * W + x; if (!city[p] && away[p] < 14) cells.push(p); }
  for (const p of cells) for (const q of [p, p - 1, p + 1, p - W, p + W]) if (!seen[q]) { seen[q] = 1; rows.push(q); }
  const lap = (a: Float32Array, p: number) => a[p - 1] + a[p + 1] + a[p - W] + a[p + W] - 4 * a[p], t = new Float32Array(z.length), x = new Float32Array(z.length), n = cells.length;
  // across the edge itself there is no curvature to keep: none is wanted
  for (const p of rows) { const e = city[p - 1] !== city[p] || city[p + 1] !== city[p], f = city[p - W] !== city[p] || city[p + W] !== city[p]; t[p] = (e ? 0 : z[p - 1] + z[p + 1] - 2 * z[p]) + (f ? 0 : z[p - W] + z[p + W] - 2 * z[p]) - lap(z, p); }
  const r = Float32Array.from(cells, (p) => lap(t, p)), d = r.slice(), A = new Float32Array(n); let rr = r.reduce((s, v) => s + v * v, 0);
  for (let k = 0; k < 500 && rr > 1e-6 * n; k++) {
    for (let i = 0; i < n; i++) x[cells[i]] = d[i];
    for (const p of rows) t[p] = lap(x, p);
    let dA = 0; for (let i = 0; i < n; i++) { A[i] = lap(t, cells[i]); dA += d[i] * A[i]; }
    const step = rr / dA; let next = 0;
    for (let i = 0; i < n; i++) { z[cells[i]] += step * d[i]; r[i] -= step * A[i]; next += r[i] * r[i]; }
    const more = next / rr; rr = next; for (let i = 0; i < n; i++) d[i] = r[i] + more * d[i];
  }
}

// ------------------------------------------------------------------ rivers

/** `pts` in metres; at each the height of the water, half the width and the depth */
interface River { pts: { x: number; z: number; level: number; r: number; deep: number }[] }
interface Mouth { city: number; x: number; z: number; ox: number; oz: number; level: number; r: number; deep: number; out: boolean; done: boolean }

/** where water crosses the edge of a city, and whether it flows out there */
function mouths(o: World): Mouth[] {
  const list: Mouth[] = [];
  o.cities.forEach(({ g, i, j }, city) => {
    const { n } = g, wet = (q: number) => g.w[q] > 0.3, pool = new Int32Array(n * n).fill(-1), lowest: number[] = [];
    for (let q = 0; q < n * n; q++) if (wet(q) && pool[q] < 0) {
      const st = [q], level: number[] = []; pool[q] = lowest.length;
      while (st.length) { const p = st.pop()!, x = p % n, y = Math.floor(p / n); level.push(g.h[p] + g.w[p]); for (let d = 0; d < 4; d++) { const a = x + DX[d], b = y + DY[d], r = b * n + a; if (a >= 0 && b >= 0 && a < n && b < n && wet(r) && pool[r] < 0) { pool[r] = lowest.length; st.push(r); } } }
      level.sort((a, b) => a - b); lowest.push(level[Math.floor(level.length * 0.02)]);
    }
    for (let side = 0; side < 4; side++) {
      const at = (k: number) => (side === 0 ? k * n : side === 1 ? k * n + n - 1 : side === 2 ? k : (n - 1) * n + k);
      for (let k = 0; k < n; k++) {
        if (!wet(at(k))) continue; const from = k; while (k + 1 < n && wet(at(k + 1))) k++;
        const width = (k - from + 1) * CELL, q = at((from + k) >> 1), level = g.h[q] + g.w[q]; let deep = 0; for (let s = from; s <= k; s++) deep = Math.max(deep, g.w[at(s)]);
        // wider than 1.5 km it is a lake or the sea, whose bed goes on by itself
        if (width < 64 || width > 1500) continue;
        list.push({ city, x: o.x + (i + q % n) * CELL, z: o.z + (j + Math.floor(q / n)) * CELL, ox: [-1, 1, 0, 0][side], oz: [0, 0, -1, 1][side], level: Math.max(0, level), r: width / 2, deep: clamp(deep, 1.5, 15), out: level <= lowest[pool[q]] + 0.5, done: false });
      }
    }
  });
  return list;
}

/** Each river takes the way that costs least over the base: hardly up, a little winding. It ends in the sea, in a lower river or at the edge of another city.
 *  What then still flows into a city comes from hills near by */
function lead(o: World, base: Float32Array, W: number, H: number, city: Uint8Array): River[] {
  const M = 4 * CELL, all = mouths(o), out: River[] = [], cost = new Float32Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1), done = new Uint8Array(W * H), taken = new Map<number, number>();
  const start = (m: Mouth) => { let x = Math.round((m.x - o.x) / M - 0.5), y = Math.round((m.z - o.z) / M - 0.5); while (city[y * W + x]) { x += m.ox; y += m.oz; } return y * W + x; }, doors = new Map(all.map((m) => [start(m), m]));
  const find = (m: Mouth, end: (p: number, c: number) => boolean, dear: (p: number) => number) => {
    const heap = new Heap(), s = start(m), used = [s]; let got = -1; cost[s] = 0; heap.push(0, s);
    while (heap.n) {
      const c = heap.least, p = heap.pop(); if (done[p]) continue; done[p] = 1; if (c > 1200) break;
      if (p !== s && end(p, c)) { got = p; break; }
      for (let d = 0; d < 8; d++) { const x = p % W + DX[d], y = Math.floor(p / W) + DY[d], q = y * W + x; if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || city[q] || done[q]) continue; const v = c + FAR[d] * dear(q); if (v < cost[q]) { if (cost[q] === Infinity) used.push(q); cost[q] = v; from[q] = p; heap.push(v, q); } }
    }
    const way: number[] = []; if (got >= 0) for (let p = got; p !== s; p = from[p]) way.unshift(p); if (got >= 0) way.unshift(s);
    for (const p of used) { cost[p] = Infinity; from[p] = -1; done[p] = 0; } return way;
  };
  const beside = distance(city, W, H); // not along the edge of a city, which nature knows nothing of
  const bends = (p: number) => 1 + Math.max(0, 5 - beside[p]) + 2.4 * Math.abs(noise((p % W) / 11, Math.floor(p / W) / 11, SEED + 50));
  const lay = (m: Mouth, way: number[], level: number[], r: number, deep: number) => {
    const n = way.length, pts = way.map((p, k) => ({ x: o.x + (p % W + 0.5) * M, z: o.z + (Math.floor(p / W) + 0.5) * M, level: level[k], r: m.r + (r - m.r) * k / n, deep: m.deep + (deep - m.deep) * k / n }));
    // even out the corners of the cells, then start at the edge itself
    for (let s = 0; s < 3; s++) for (let k = 1; k < n - 1; k++) { pts[k].x = (pts[k - 1].x + 2 * pts[k].x + pts[k + 1].x) / 4; pts[k].z = (pts[k - 1].z + 2 * pts[k].z + pts[k + 1].z) / 4; }
    out.push({ pts: [{ x: m.x, z: m.z, level: m.level, r: m.r, deep: m.deep }, ...pts] }); way.forEach((p, k) => taken.set(p, level[k])); m.done = true;
  };
  for (const m of all.filter((v) => v.out).sort((a, b) => b.level - a.level)) {
    if (m.done) continue; // another one already ends here
    const door = (p: number) => { const d = doors.get(p); return d && d.city !== m.city && !d.done && d.level <= m.level + 0.3 && !(d.out && d.level > 1) ? d : null; };
    const way = find(m, (p, c) => !!door(p) || (base[p] < -4 && c > 4) || (c > 12 && (taken.get(p) ?? 1e9) <= m.level), (p) => bends(p) + Math.max(0, base[p] - m.level) / 7);
    if (way.length < 2) continue;
    const last = way[way.length - 1], to = door(last), end = to ? Math.min(m.level, to.level) : base[last] < -4 ? 0 : Math.min(m.level, taken.get(last)!), n = way.length;
    // down with the land, never up, and at the end as high as what it meets
    let v = m.level; const level = way.map((p, k) => (v = Math.max(end, Math.min(v, base[p] - 3, end + (m.level - end) * (1 - k / (n - 1)) * 1.6)))); level[n - 1] = end;
    lay(m, way, level, to ? to.r : Math.min(400, m.r * 1.3), to ? to.deep : m.deep);
    if (to) { to.done = true; out[out.length - 1].pts.push({ x: to.x, z: to.z, level: end, r: to.r, deep: to.deep }); }
  }
  for (const m of all) {
    if (m.done || m.out) continue; const far = 32 + 20 * Math.abs(noise(m.x / 700, m.z / 700, SEED + 60));
    const way = find(m, (p, c) => c > far * 1.6 && base[p] > m.level, (p) => bends(p) + Math.max(0, m.level - base[p]) / 5); if (way.length < 6) continue;
    let v = m.level; lay(m, way, way.map((p) => (v = Math.max(v, Math.min(v + 4, base[p] - 6)))), 12, 1);
  }
  return out;
}

/** What rivers do to a grid: in their beds the level and depth of the water (level below -1e5 elsewhere), beside them how low the bank may be, and how high the land may rise around them */
function bed({ x: ox, z: oz }: World, rivers: River[], W: number, H: number, cell: number, city: Uint8Array) {
  const level = new Float32Array(W * H).fill(-1e6), deep = new Float32Array(W * H), bank = new Float32Array(W * H).fill(-1e6), top = new Float32Array(W * H).fill(1e6);
  for (const { pts } of rivers) for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k], b = pts[k + 1], R = Math.max(a.r, b.r) + 1000, ux = b.x - a.x, uz = b.z - a.z, l = ux * ux + uz * uz || 1;
    for (let y = Math.max(0, Math.floor((Math.min(a.z, b.z) - R - oz) / cell)); y <= Math.min(H - 1, (Math.max(a.z, b.z) + R - oz) / cell); y++) for (let x = Math.max(0, Math.floor((Math.min(a.x, b.x) - R - ox) / cell)); x <= Math.min(W - 1, (Math.max(a.x, b.x) + R - ox) / cell); x++) {
      const p = y * W + x; if (city[p]) continue; const px = ox + (x + 0.5) * cell, pz = oz + (y + 0.5) * cell, t = clamp(((px - a.x) * ux + (pz - a.z) * uz) / l, 0, 1), d = Math.hypot(px - a.x - t * ux, pz - a.z - t * uz), r = a.r + t * (b.r - a.r), v = a.level + t * (b.level - a.level);
      if (d <= Math.max(r, cell * 0.6)) { const e = (a.deep + t * (b.deep - a.deep)) * Math.max(0.25, 1 - (d / Math.max(r, cell)) ** 2); if (level[p] < -1e5 || e > deep[p]) { level[p] = v; deep[p] = e; } }
      else { top[p] = Math.min(top[p], v + 3 + 0.02 * (d - r) + 0.0004 * (d - r) ** 2); if (d < r + 3 * cell) bank[p] = Math.max(bank[p], v + 0.7); }
    }
  }
  return { level, deep, bank, top };
}
/** Rain runs off along the steepest way and cuts valleys, the deeper the more of it comes together (stream power); the land rises
 *  back towards what it was, and is never far from the base */
function erode(a: Float32Array, base: Float32Array, low: ReturnType<typeof bed>, fixed: Uint8Array, away: Float32Array, W: number, H: number, M: number) {
  const N = W * H, first = a.slice(), still = new Uint8Array(N), to = new Int32Array(N), done = new Uint8Array(N), order = new Int32Array(N), rank = new Int32Array(N), area = new Float32Array(N);
  for (let p = 0; p < N; p++) { const x = p % W, y = Math.floor(p / W); still[p] = fixed[p] || low.level[p] > -1e5 || !x || !y || x === W - 1 || y === H - 1 ? 1 : 0; }
  for (let step = 0; step < 30; step++) {
    // from the outlets up, over the lowest rim of every hollow
    const heap = new Heap(); let n = 0; done.fill(0); rank.fill(-1);
    for (let p = 0; p < N; p++) if (still[p] || a[p] <= 0) { done[p] = 1; to[p] = -1; if (p % W && p % W < W - 1 && p >= W && p < N - W) for (let d = 0; d < 8; d++) { const q = p + DX[d] + DY[d] * W; if (!still[q] && a[q] > 0) { heap.push(a[p], p); break; } } }
    while (heap.n) { const level = heap.least, p = heap.pop(); if (!still[p] && a[p] > 0) { rank[p] = n; order[n++] = p; } for (let d = 0; d < 8; d++) { const q = p + DX[d] + DY[d] * W; if (q < 0 || q >= N || done[q]) continue; done[q] = 1; to[q] = p; heap.push(Math.max(level + 1e-4, a[q]), q); } }
    for (let k = 0; k < n; k++) { const p = order[k]; let best = 0; for (let d = 0; d < 8; d++) { const q = p + DX[d] + DY[d] * W, s = (a[p] - a[q]) / FAR[d]; if (s > best && rank[q] < k) { best = s; to[p] = q; } } }
    area.fill(1); for (let k = n - 1; k >= 0; k--) area[to[order[k]]] += area[order[k]];
    for (let k = 0; k < n; k++) {
      const p = order[k], under = a[to[p]], e = 0.072 * Math.sqrt(area[p]); let v = a[p] + 0.06 * (first[p] - a[p]);
      if (v > under) v = (v + e * under) / (1 + e); // implicit: stays stable however much water there is
      const room = 1 + 0.32 * away[p] * M; a[p] = clamp(Math.min(v, low.top[p], under + 0.85 * M), base[p] - room, base[p] + room);
    }
    const was = a.slice(); for (let k = 0; k < n; k++) { const p = order[k]; a[p] += 0.1 * (was[p - 1] + was[p + 1] + was[p - W] + was[p + W] - 4 * was[p]); }
  }
}
