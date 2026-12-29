// The world made of shared cities (tools/world), with two made-up ones: npm run check:world
import { CELL, freeze, SIDE, thaw, type Ground } from './world/city';
import { blur, distance, double, halve, hills } from './world/grid';
import { world } from './world/land';
import { paint, SEA, smaller } from './world/paint';
import { place, type Place } from './world/place';
import { lines, tidy } from './world/roads';

let bad = 0; const ok = (v: boolean, what: string) => { if (!v) bad++; console.log(`${v ? '  ok ' : 'FAIL '} ${what}`); };
const N = 541, MID = (N - 1) / 2;
/** rolling land with a river from west to east, which falls from `from` to `to` metres, and a motorway along it */
function city(seed: number, from: number, to: number): Ground {
  const g: Ground = { off: 0, n: N, h: new Float32Array(N * N), w: new Float32Array(N * N), f: new Float32Array(N * N), ends: [], ways: [] }, half = SIDE / 2;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const p = y * N + x, level = from + (to - from) * x / (N - 1), d = Math.abs(y - MID);
    g.h[p] = level + 6 + 0.15 * Math.max(0, d - 4) + 30 * hills(x * CELL, y * CELL, seed, 2400, 5) * Math.min(1, d / 60); if (d <= 4) { g.h[p] = level - 4; g.w[p] = 4; } g.f[p] = 0.5;
  }
  for (const [x, side] of [[-half, 0], [half, 1]]) g.ends.push({ x, z: 900, dx: Math.sign(x), dz: 0, way: 'road', side });
  g.ways.push({ way: 'road', pts: [[-half, 900], [0, 900]] }, { way: 'road', pts: [[0, 900], [half, 900]] }); return g;
}
const a = city(1, 60, 40), b = city(2, 38, 20), cities = new Map([['a', a], ['b', b]]);

{ const W = 64, H = 48, v = new Float32Array(W * H).map((_, p) => 3 * (p % W) + 2 * Math.floor(p / W)), all = new Uint8Array(W * H).fill(1), h = halve(v, all, W, H), back = double(h.a, h.W, h.H, W, H);
  ok(v.every((x, p) => p % W < 4 || p % W > W - 5 || p < 4 * W || p >= W * (H - 4) || Math.abs(x - back[p]) < 1e-3), 'a slope halved and doubled is the same slope');
  ok(Math.abs(blur(v, W, H, 3)[20 * W + 20] - v[20 * W + 20]) < 1e-3, 'and blurred too');
  const one = new Uint8Array(W * H); one[10 * W + 10] = 1; ok(distance(one, W, H)[10 * W + 30] === 20, 'distance'); }
{ const t = thaw(freeze(a)); ok(t.n === N && t.h.every((v, k) => v === a.h[k]) && t.f.every((v, k) => v === a.f[k]) && t.ends.length === 2, 'a city kept and read again is the same'); }

const apart = (list: Place[]) => list.every((p, k) => list.every((q, m) => m <= k || Math.max(Math.abs(p.x - q.x), Math.abs(p.z - q.z)) > SIDE + 7000));
const two = place(cities); ok(two.length === 2 && apart(two), 'two cities, apart');
const at = (id: string) => two.find((p) => p.id === id)!; ok(at('b').x > at('a').x && Math.abs(at('b').z - at('a').z) < 3000, 'the river goes on where it arrives');
{ const three = place(new Map([...cities, ['c', city(3, 20, 5)]]), two); ok(three.length === 3 && apart(three) && two.every((p) => three.some((q) => q.id === p.id && q.x === p.x && q.z === p.z)), 'a new city moves nobody');
  ok(place(new Map([['b', b]]), two).length === 1, 'one that is gone has no place');
  const twin = place(new Map([...cities, ['d', { ...a }]]), two); const d = twin.find((p) => p.id === 'd')!, p = at('a'); ok(Math.max(Math.abs(d.x - p.x), Math.abs(d.z - p.z)) > 2 * SIDE, 'the same map twice is not next to itself'); }

const o = world(cities, two); let same = true, finite = true, step = 0, steps = 0;
for (const { g, i, j } of o.cities) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const p = (y + j) * o.W + x + i, q = y * N + x; if (o.h[p] !== g.h[q] || o.w[p] !== g.w[q]) same = false; if (x === N - 1 && y > 20 && y < N - 20 && !g.w[q] && !o.w[p + 1]) { step += Math.abs(o.h[p + 1] - 2 * o.h[p] + o.h[p - 1]); steps++; } }
for (let p = 0; p < o.h.length; p++) if (!Number.isFinite(o.h[p]) || !Number.isFinite(o.w[p]) || !Number.isFinite(o.f[p]) || o.w[p] < 0) finite = false;
ok(same, 'the cities are as they were'); ok(finite, 'every cell has a height'); ok(step / steps < 4, `no step at the edge (${(step / steps).toFixed(2)} m)`);
{ // through water alone from the one river to the other
  const [p, q] = ['a', 'b'].map((id) => o.cities.find((c) => c.id === id)!), from = (p.j + MID) * o.W + p.i + N - 1, to = (q.j + MID) * o.W + q.i, seen = new Uint8Array(o.h.length), st = [from]; seen[from] = 1;
  while (st.length) { const c = st.pop()!; for (const d of [1, -1, o.W, -o.W]) if (!seen[c + d] && o.w[c + d] > 0.05 && (o.own[c + d] < 0 || c + d === to)) { seen[c + d] = 1; st.push(c + d); } } ok(!!seen[to], 'the river reaches the next city'); }
{ const all = lines(o), joined = all.filter((l) => !l.city); ok(joined.length === 1 && joined[0].pts.length > 2, 'so does the motorway');
  const t = tidy(all); ok(t.filter((l) => l.city).length === 2 && t.filter((l) => l.city).every((l) => l.pts.length === 2), 'pieces of one road become one line'); }
{ let size = 1024; while (size < Math.max(o.W, o.H)) size *= 2; const rgb = paint(o, size), s = smaller(rgb, size); ok(SEA.every((v, c) => rgb[c] === v && s[c] === v) && rgb.some((v) => v > 200), 'a picture with land in it, and sea around'); }
if (bad) { console.log(`${bad} failed`); process.exit(1); } console.log('world checks passed');
