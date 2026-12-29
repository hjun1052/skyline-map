// Schematic transit map layout (Seoul / London style), from the real network.
//
// 1. Topology: stations (stops grouped by station building, as on the map), the
//    track sections between consecutive stops with the lines that run on them,
//    and chains: runs of sections between "key" stations (termini, branches,
//    interchanges where the set of lines changes).
// 2. Octilinear routing: the key stations go on a square grid near where they
//    really are (crowded parts stretched, empty ones shrunk), and each chain is
//    routed between its two ends in the 8 compass directions, by A* with costs
//    for length, bends, crossings and straying from the real course. A line
//    running through an interchange is pulled straight. Then every key station
//    tries the nodes around it, its chains drawn anew each time, and stays where
//    the whole costs least, until nothing gets better.
// 3. Compaction: grid rows/columns crossed only straight are removed where the
//    stations keep their room, and the stations in between are spread along
//    their chain, off the corners and the crossings.
// 4. Parallel lines on a shared section are ordered by where they come from and
//    go to (fewer crossings), then drawn as offset polylines.
// Pure: runs in the worker and in node (tools/schematic-check.ts).

export interface SchemInput {
  stations: { x: number; z: number; name: string }[];
  lines: { id: number; name: string; color: string; mode: string; stations: number[]; stopIds: number[] }[];
  /** lines the player shows as one (line-groups.ts): drawn as a single stroke that branches */
  groups?: { name: string; lines: number[] }[];
}
export type Pt = [number, number];
export type Marker =
  | { kind: 'dot'; x: number; y: number; color: string }
  | { kind: 'pill'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'ring'; x: number; y: number; r: number };
export interface SStation {
  id: number; name: string;
  /** grid position of the station (centre of its lines) */
  x: number; y: number;
  /** real position in game metres (x, z) */
  gx: number; gz: number;
  /** by strand */
  lines: number[]; transfer: boolean; key: boolean;
  marker: Marker;
  /** directions of the track at the station, in compass steps (0 = east, 2 = north), for label placement */
  dirs: number[];
}
export interface SHop { a: number; b: number; pts: Pt[] }
export interface SLine {
  id: number; name: string; color: string; mode: string; loop: boolean; route: number[]; hops: SHop[];
  /** the line it is drawn as: the first of its group, or itself */
  strand: number; /** the group's name */ as?: string;
  /** stations on its route that it runs through without stopping, as others of its group do */
  skips?: number[];
}
/** the hops of a line from one of its stations to another, the shorter way */
export function hopsBetween(l: SLine, a: number, b: number): SHop[] {
  let best: SHop[] = [];
  for (const back of [false, true]) {
    const run = back ? [...l.hops].reverse().map((h) => ({ a: h.b, b: h.a, pts: [...h.pts].reverse() })) : l.hops, n = run.length;
    for (let i = 0; i < n; i++) {
      if (run[i].a !== a) continue;
      for (let k = 1; k <= n && (l.loop || i + k <= n); k++) if (run[(i + k - 1) % n].b === b) { if (!best.length || k < best.length) best = Array.from({ length: k }, (_, j) => run[(i + j) % n]); break; }
    }
  }
  return best;
}
export interface SchemLayout {
  w: number; h: number;
  /** walking transfers between distinct stations that are close on the ground */
  links: { a: number; b: number; m: number; pts?: Pt[] }[];
  /** total bends and drawn length (grid units), for scoring */
  bends: number; length: number;
  stations: SStation[]; lines: SLine[];
  /** stop node id → station id, to map journey-planner legs onto the diagram */
  stopStation: Record<number, number>;
  /** chains that could not be routed on the grid and were drawn straight */
  fallbacks: number;
  ms: number;
}
export const LINE_GAP = 0.13;

const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, -1, -1, -1, 0, 1, 1, 1];
const opp = (d: number) => (d + 4) & 7;
const turn = (a: number, b: number) => { const k = Math.abs(a - b) & 7; return k > 4 ? 8 - k : k; };
const BEND = [0, 1.6, 4, 10, Infinity];
/** where a station may move in one go */
const MOVES = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [0, 2], [-2, 0], [0, -2], [3, 0], [0, 3], [-3, 0], [0, -3], [0, 0]];
const CROSS = 4, CROWD = 2.5;
/** layout knobs; schematic-render tries a few combinations and keeps the most readable result */
export interface LayoutParams {
  /** cost of a diagonal step (orthogonal = 1) */ diag: number;
  /** pull of a station towards its real position, per grid unit */ geo: number;
  /** cost of passing right next to another station (its name needs that room) */ near: number;
  /** pull of a station towards a nearby station it is close to on the ground, per grid unit */ pair: number;
  /** cost per step and grid unit that a line runs away from where it is */ stray: number;
  /** how far crowded parts are stretched and empty ones shrunk: 0 not at all, 1 evenly spread */ even: number;
  /** how often every station may look for a better place */ rounds: number;
}
export const DEFAULT_PARAMS: LayoutParams = { diag: 1.25, geo: 0.55, near: 1.1, pair: 5, stray: 0.3, even: 0.5, rounds: 12 };
/** distinct stations count as one place (kept side by side, linked as a walking transfer) when closer
 * than CLOSE_M, or than CLOSE_NAMED_M if their names share a base ("노리사역" / "노리사선착장") */
export const CLOSE_M = 120, CLOSE_NAMED_M = 260;
const SUFFIX = /\s*(역|정류장|정류소|선착장|터미널|station|stn\.?|terminal|pier|stop|halt)$/i;
const base = (n: string) => n.trim().replace(SUFFIX, '').replace(/^(도시철도|지하철|metro|subway|rail)\s+/i, '').toLowerCase();
/** do two station names name the same place? (one base contains the other, at least 2 letters) */
export function sameBase(a: string, b: string) {
  const x = base(a), y = base(b);
  return x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x));
}
// a line bending inside an interchange (straight through costs nothing); capped so it never pays for a long detour
const THROUGH = [0, 1.5, 3, 4.5, 6];
const MODE_RANK: Record<string, number> = { train: 0, metro: 1, monorail: 2, tram: 3, ferry: 4, cablecar: 5, bus: 6 };

class Heap {
  k: number[] = []; v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const { k, v } = this; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; }
  }
  pop(): number {
    const { k, v } = this; const top = v[0]; const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      k[0] = lk; v[0] = lv; let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < k.length && k[l] < k[m]) m = l; if (r < k.length && k[r] < k[m]) m = r; if (m === i) break; [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m; }
    }
    return top;
  }
  topKey() { return this.k[0]; }
}

interface Vtx { x: number; y: number; st: number }
interface Chain { stations: number[]; lines: number[]; vs: Vtx[]; order: number[]; /** a walking link between nearby stations, not a line */ walk?: boolean }

export function layoutSchematic(input: SchemInput, modes: string[], params: Partial<LayoutParams> = {}): SchemLayout {
  const t0 = Date.now();
  const P = { ...DEFAULT_PARAMS, ...params };
  const want = new Set(modes);

  // ---------------------------------------------------------------- lines → routes
  const lines: SLine[] = [];
  for (const l of input.lines) {
    if (!want.has(l.mode)) continue;
    let seq = l.stations.filter((s, i, a) => i === 0 || s !== a[i - 1]);
    if (seq.length > 1 && seq[0] === seq[seq.length - 1]) seq = seq.slice(0, -1);
    if (new Set(seq).size < 2) continue;
    // game lines are cycles; a back-and-forth line reads as a palindrome around two turnarounds
    const n = seq.length;
    let route = [...seq, seq[0]], loop = true;
    if (n === 2) { route = seq; loop = false; }
    else if (n % 2 === 0) {
      for (let t = 0; t < n; t++) {
        let ok = true;
        for (let i = 1; i < n / 2 && ok; i++) ok = seq[(t - i + n) % n] === seq[(t + i) % n];
        if (ok) { const st = (t + n / 2) % n; route = Array.from({ length: n / 2 + 1 }, (_, i) => seq[(st + i) % n]); loop = false; break; }
      }
    }
    lines.push({ id: l.id, name: l.name, color: l.color, mode: l.mode, loop, route, hops: [], strand: l.id });
  }
  for (const g of input.groups ?? []) {
    const ls = lines.filter((l) => g.lines.includes(l.id)), of = ls.filter((l) => l.mode === ls[0].mode).sort((a, b) => g.lines.indexOf(a.id) - g.lines.indexOf(b.id));
    if (of.length < 2) continue;
    // an express goes by the stations where the others stop: take it along their way, or it would be a line of its own beside them
    const routes = of.map((l) => l.route), long = (r: number[]) => r.slice(1).reduce((s, x, i) => s + Math.hypot(input.stations[x].x - input.stations[r[i]].x, input.stations[x].z - input.stations[r[i]].z), 0);
    const along = (own: number[], a: number, b: number, stops: Set<number>): number[] => {
      let best = [a, b], most = 1.5 * long(best);
      for (const r of routes) for (let i = 0, circle = r[0] === r[r.length - 1], n = circle ? r.length - 1 : r.length; i < n; i++) if (r !== own && r[i] === a) for (const step of [1, -1]) {
        const way = [a];
        for (let k = 1; k < n && (circle || (i + k * step >= 0 && i + k * step < n)); k++) {
          const j = (i + k * step + n) % n;
          way.push(r[j]);
          if (r[j] === b) { const m = long(way); if (way.length > best.length && m <= most || way.length === best.length && m < long(best)) best = way; break; }
          if (stops.has(r[j]) || way.length > 60) break;
        }
      }
      return best;
    };
    of.forEach((l, k) => {
      const stops = new Set(routes[k]), route = [routes[k][0]];
      for (let i = 1; i < routes[k].length; i++) route.push(...along(routes[k], routes[k][i - 1], routes[k][i], stops).slice(1));
      l.route = route; l.strand = of[0].id; l.color = of[0].color; l.as = g.name;
      const skips = [...new Set(route)].filter((s) => !stops.has(s));
      if (skips.length) l.skips = skips;
    });
  }
  lines.sort((a, b) => (MODE_RANK[a.mode] ?? 9) - (MODE_RANK[b.mode] ?? 9) || (a.as ?? a.name).localeCompare(b.as ?? b.name, undefined, { numeric: true }));
  const rank = new Map(lines.map((l, i) => [l.id, i]));

  // ---------------------------------------------------------------- sections and chains
  const ek = (a: number, b: number) => (a < b ? a + ',' + b : b + ',' + a);
  const sect = new Map<string, Set<number>>();
  const adj = new Map<number, Set<number>>();
  const stLines = new Map<number, Set<number>>();
  for (const l of lines) for (let i = 0; i < l.route.length; i++) {
    const a = l.route[i];
    if (!stLines.has(a)) stLines.set(a, new Set());
    stLines.get(a)!.add(l.strand);
    if (i === 0) continue;
    const p = l.route[i - 1];
    if (p === a) continue;
    const k = ek(p, a);
    if (!sect.has(k)) sect.set(k, new Set());
    sect.get(k)!.add(l.strand);
    for (const [x, y] of [[p, a], [a, p]]) { if (!adj.has(x)) adj.set(x, new Set()); adj.get(x)!.add(y); }
  }
  const termini = new Set(lines.filter((l) => !l.loop).flatMap((l) => [l.route[0], l.route[l.route.length - 1]]));
  const sameSet = (a: Set<number>, b: Set<number>) => a.size === b.size && [...a].every((x) => b.has(x));
  const key = new Set<number>();
  for (const [s, nb] of adj) {
    const ns = [...nb];
    if (ns.length !== 2 || termini.has(s) || !sameSet(sect.get(ek(s, ns[0]))!, sect.get(ek(s, ns[1]))!)) key.add(s);
  }
  // stations close on the ground but not connected by a line: keep them together on the diagram
  const S0 = input.stations;
  const usedSt = [...adj.keys()];
  const pairs: { a: number; b: number; m: number }[] = [];
  for (let i = 0; i < usedSt.length; i++) for (let j = i + 1; j < usedSt.length; j++) {
    const a = usedSt[i], b = usedSt[j];
    const m = Math.hypot(S0[a].x - S0[b].x, S0[a].z - S0[b].z);
    const shareLine = [...(stLines.get(a) ?? [])].some((l) => stLines.get(b)?.has(l));
    const close = m < CLOSE_M || (m < CLOSE_NAMED_M && sameBase(S0[a].name, S0[b].name));
    if (close && !adj.get(a)!.has(b) && !shareLine) pairs.push({ a, b, m: Math.round(m) });
  }
  const partners = new Map<number, number[]>();
  for (const p of pairs) { key.add(p.a); key.add(p.b); partners.set(p.a, [...(partners.get(p.a) ?? []), p.b]); partners.set(p.b, [...(partners.get(p.b) ?? []), p.a]); }
  const extract = (): Chain[] => {
    const seen = new Set<string>(), out: Chain[] = [];
    for (const k of key) for (const n0 of adj.get(k) ?? []) {
      if (seen.has(ek(k, n0))) continue;
      const path = [k, n0]; seen.add(ek(k, n0));
      let prev = k, cur = n0;
      while (!key.has(cur)) {
        const next = [...adj.get(cur)!].find((x) => x !== prev)!;
        seen.add(ek(cur, next)); path.push(next); prev = cur; cur = next;
      }
      out.push({ stations: path, lines: [...sect.get(ek(path[0], path[1]))!], vs: [], order: [] });
    }
    // pure cycles (a circle line with no interchange): cut them at two stations
    const left = [...sect.keys()].filter((k) => !seen.has(k));
    if (left.length) { const [a] = left[0].split(',').map(Number); key.add(a); return extract(); }
    // a chain returning to its own start can't be routed as one path: split it
    const self = out.find((c) => c.stations[0] === c.stations[c.stations.length - 1]);
    if (self) { key.add(self.stations[Math.floor(self.stations.length / 2)]); return extract(); }
    return out;
  };
  let chains = extract();
  // parallel chains between the same two stations: split the longer so they route apart
  for (let guard = 0; guard < 50; guard++) {
    const seenPair = new Map<string, Chain>();
    const dup = chains.find((c) => { const k = ek(c.stations[0], c.stations[c.stations.length - 1]); if (seenPair.has(k)) return true; seenPair.set(k, c); return false; });
    if (!dup || dup.stations.length < 3) break;
    key.add(dup.stations[Math.floor(dup.stations.length / 2)]);
    chains = extract();
  }

  // each close pair becomes a one-step chain, routed first so the two land side by side
  for (const p of pairs) chains.push({ stations: [p.a, p.b], lines: [], vs: [], order: [], walk: true });

  // ---------------------------------------------------------------- grid
  const used = [...adj.keys()];
  if (!used.length) return { w: 4, h: 4, links: [], bends: 0, length: 0, stations: [], lines: [], stopStation: {}, fallbacks: 0, ms: Date.now() - t0 };
  const S = input.stations;
  // where the stations are, with the crowded parts of the city stretched and the empty ones shrunk (each axis by itself, so
  // what is north or east of something stays there)
  const evenly = (v: (s: number) => number) => {
    const o = [...used].sort((a, b) => v(a) - v(b)), lo = v(o[0]), size = v(o[o.length - 1]) - lo, out = new Map<number, number>();
    o.forEach((s, i) => out.set(s, (1 - P.even) * (v(s) - lo) + (P.even * size * i) / Math.max(1, o.length - 1)));
    return out;
  };
  const ex = evenly((s) => S[s].x), ey = evenly((s) => -S[s].z);
  /** room a station needs along its line: one step for a name, half of one for a nameless stop */
  const room = (s: number) => (S[s].name ? 1 : 0.5);
  const need = (c: Chain) => (c.walk ? 1 : Math.max(1, c.stations.slice(1).reduce((n, s, i) => n + (room(s) + room(c.stations[i])) / 2, 0)));
  const steps = chains.filter((c) => !c.walk).map((c) => c.stations.slice(1).reduce((n, s, i) => n + Math.hypot(ex.get(s)! - ex.get(c.stations[i])!, ey.get(s)! - ey.get(c.stations[i])!), 0) / need(c)).sort((a, b) => a - b);
  const extentX = Math.max(...ex.values()), extentY = Math.max(...ey.values());
  const cell = Math.max((steps[steps.length >> 1] || 500) / 1.5, Math.max(extentX, extentY, 1) / 150);
  const PAD = 5;
  const W = Math.ceil(extentX / cell) + 2 * PAD + 1, H = Math.ceil(extentY / cell) + 2 * PAD + 1, N = W * H;
  const at = (x: number, y: number) => y * W + x;
  const xy = (n: number): Pt => [n % W, (n / W) | 0];
  const geo = (s: number): Pt => [ex.get(s)! / cell + PAD, ey.get(s)! / cell + PAD];
  const cheb = (a: number, b: number) => { const [ax, ay] = xy(a), [bx, by] = xy(b); return Math.max(Math.abs(ax - bx), Math.abs(ay - by)); };
  const nodeSt = new Int32Array(N).fill(-1); // key station on a node
  const placed = new Map<number, number>();
  const near = new Uint8Array(N); // key stations among the 8 neighbours
  const usedEdge = new Uint8Array(N * 8), axis = new Uint8Array(N * 4); // how many chains use them
  const passes = (n: number) => axis[n * 4] + axis[n * 4 + 1] + axis[n * 4 + 2] + axis[n * 4 + 3];
  const around = (n: number, f: (m: number) => void) => { const [x, y] = xy(n); for (let d = 0; d < 8; d++) { const a = x + DX[d], b = y + DY[d]; if (a >= 0 && b >= 0 && a < W && b < H) f(at(a, b)); } };
  const put = (s: number, n: number) => { const was = placed.get(s); if (was !== undefined) { nodeSt[was] = -1; around(was, (m) => near[m]--); } nodeSt[n] = s; around(n, (m) => near[m]++); placed.set(s, n); };
  const dirTo = (a: number, b: number) => { const [ax, ay] = xy(a), [bx, by] = xy(b); return DX.findIndex((v, k) => v === bx - ax && DY[k] === by - ay); };
  const paths = new Map<Chain, number[]>();
  const mark = (c: Chain, p: number[], by: 1 | -1) => {
    if (by > 0) paths.set(c, p); else paths.delete(c);
    let last = -1;
    for (let i = 1; i < p.length; i++) {
      const d = dirTo(p[i - 1], p[i]);
      usedEdge[p[i - 1] * 8 + d] += by; usedEdge[p[i] * 8 + opp(d)] += by;
      if (i > 1) for (let k = 0; k < 4; k++) if (last !== d || k === (d & 3)) axis[p[i - 1] * 4 + k] += by;
      last = d;
    }
  };
  const incident = new Map<number, Chain[]>();
  for (const c of chains) for (const s of [c.stations[0], c.stations[c.stations.length - 1]]) incident.set(s, [...(incident.get(s) ?? []), c]);

  // ---------------------------------------------------------------- A* routing of one chain between its two ends
  /** what a chain leaving station `s` in direction `d` costs there: its lines should run straight on, others spread out */
  const atEnd = (c: Chain, s: number, d: number) => {
    let p = 0, k = 0;
    for (const o of incident.get(s)!) {
      const q = o !== c && paths.get(o); if (!q) continue;
      const od = q[0] === placed.get(s) ? dirTo(q[0], q[1]) : dirTo(q[q.length - 1], q[q.length - 2]);
      if (turn(d, od) === 1) p += 0.8;
      for (const l of c.lines) if (o.lines.includes(l) && k++ < 2) p += THROUGH[turn(opp(d), od)];
    }
    return p;
  };
  // diagonals crossing mid-cell (an X) count as a crossing
  const crossDiag = (n: number, d: number) => {
    if (!(d & 1)) return 0;
    const dd = DX[d] > 0 ? (DY[d] < 0 ? 3 : 5) : (DY[d] < 0 ? 1 : 7); // the other diagonal of the same cell, from (x+dx, y)
    return usedEdge[(n + DX[d]) * 8 + dd] ? CROSS * 1.5 : 0;
  };
  /** how far each node is from where the chain really runs */
  const strays = new Map<Chain, Float32Array>();
  const stray = (c: Chain) => {
    let f = strays.get(c);
    if (!f) {
      f = new Float32Array(N); const g = c.stations.map(geo);
      for (let n = 0; n < N; n++) {
        const [x, y] = xy(n); let best = Infinity;
        for (let i = 1; i < g.length; i++) { const [ax, ay] = g[i - 1], dx = g[i][0] - ax, dy = g[i][1] - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))); best = Math.min(best, Math.hypot(ax + t * dx - x, ay + t * dy - y)); }
        f[n] = Math.min(2, Math.max(0, best - 1) * P.stray);
      }
      strays.set(c, f);
    }
    return f;
  };
  const dist = new Float64Array(N * 8).fill(Infinity), prev = new Int32Array(N * 8).fill(-1), touched: number[] = [];
  let pops = 0;
  /** the cheapest way, or null when there is none below `most` */
  function route(c: Chain, most: number): { path: number[]; cost: number } | null {
    const from = placed.get(c.stations[0])!, to = placed.get(c.stations[c.stations.length - 1])!, [tx, ty] = xy(to), off = stray(c);
    for (const s of touched) dist[s] = Infinity;
    touched.length = 0;
    const heap = new Heap(); let best = most, bestS = -1;
    const step = (fromS: number, n: number, d: number, cost: number) => {
      const [x, y] = xy(n), a = x + DX[d], b = y + DY[d];
      if (a < 0 || b < 0 || a >= W || b >= H || usedEdge[n * 8 + d]) return;
      const m = at(a, b), s = m * 8 + d;
      if (m !== to && nodeSt[m] >= 0) return;
      if (axis[m * 4 + (d & 3)] && m !== to) return;
      cost += (d & 1 ? P.diag : 1) + crossDiag(n, d);
      if (m === to) cost += atEnd(c, nodeSt[to], opp(d)); else cost += off[m] + (passes(m) ? CROSS : 0) + Math.max(0, near[m] - (fromS < 0 ? 1 : 0)) * P.near;
      if (cost >= dist[s] || cost >= best) return;
      if (dist[s] === Infinity) touched.push(s);
      dist[s] = cost; prev[s] = fromS;
      if (m === to) { best = cost; bestS = s; } else heap.push(cost + Math.max(Math.abs(a - tx), Math.abs(b - ty)), s);
    };
    for (let d = 0; d < 8; d++) step(-1 - from, from, d, atEnd(c, nodeSt[from], d));
    while (heap.size && heap.topKey() < best) {
      const s = heap.pop(), n = (s / 8) | 0, din = s & 7, through = passes(n) > 0; pops++;
      for (let d = 0; d < 8; d++) { const k = turn(din, d); if (k < 4 && !(through && k)) step(s, n, d, dist[s] + BEND[k]); }
    }
    if (bestS < 0) return null;
    const path: number[] = []; for (let s = bestS; ;) { path.push((s / 8) | 0); const p = prev[s]; if (p < 0) { path.push(-1 - p); break; } s = p; }
    return { path: path.reverse(), cost: best };
  }
  const long = (p: number[]) => { let n = 0; for (let i = 1; i < p.length; i++) n += dirTo(p[i - 1], p[i]) & 1 ? Math.SQRT2 : 1; return n; };
  const NONE = 60; // a chain without a way
  const weight = (c: Chain) => (c.walk ? 0 : c.lines.length * 100 + c.stations.length);
  /** routes these chains one after the other; what they cost together, or null at `most` or above */
  const lay = (l: Chain[], most: number): number | null => {
    let sum = 0;
    for (const c of l) {
      if (c.walk) { sum += Math.max(0, cheb(placed.get(c.stations[0])!, placed.get(c.stations[1])!) - 1) * P.pair; continue; }
      const r = route(c, Math.min(NONE, most - sum));
      if (r) { mark(c, r.path, 1); const lack = Math.max(0, need(c) - long(r.path)); sum += r.cost + lack * 3 + lack * lack; } else sum += NONE;
      if (sum >= most) return null;
    }
    return sum;
  };
  const lift = (l: Chain[]) => l.map((c) => { const p = paths.get(c); if (p) mark(c, p, -1); return p; });
  const sits = (s: number, n: number) => { const [x, y] = xy(n), [gx, gy] = geo(s); return Math.hypot(x - gx, y - gy) * P.geo + near[n] * CROWD; };

  // the busiest stations take the free nodes nearest to where they are, then the chains are drawn, the busiest first
  const keys = [...key].filter((s) => incident.has(s)).sort((a, b) => stLines.get(b)!.size - stLines.get(a)!.size || incident.get(b)!.length - incident.get(a)!.length || a - b);
  for (const s of keys) {
    const [gx, gy] = geo(s); let to = 0, bd = Infinity;
    for (let n = 0; n < N; n++) if (nodeSt[n] < 0) { const [x, y] = xy(n), d = Math.hypot(x - gx, y - gy) + near[n] * 0.3; if (d < bd) { bd = d; to = n; } }
    put(s, to);
  }
  const first = [...chains].sort((a, b) => weight(b) - weight(a));
  lay(first, Infinity);
  // then every station tries the nodes around it, its chains drawn anew each time, as long as the whole gets better
  const LIMIT = 6e5; // a net of hundreds of bus stops has to end some time
  for (let round = 0, better = true; better && round < P.rounds && pops < LIMIT; round++) {
    better = false;
    for (const s of keys) {
      if (pops > LIMIT) break;
      const mine = [...incident.get(s)!].sort((a, b) => weight(b) - weight(a)), home = placed.get(s)!, [x, y] = xy(home);
      let old = lift(mine), cost = sits(s, home);
      // what they cost as they are
      mine.forEach((c, i) => { const p = old[i]; cost += c.walk ? Math.max(0, cheb(placed.get(c.stations[0])!, placed.get(c.stations[1])!) - 1) * P.pair : p ? priced(c, p) : NONE; if (p) mark(c, p, 1); });
      let where = home;
      for (const [dx, dy] of MOVES) {
        const a = x + dx, b = y + dy; if (a < 1 || b < 1 || a >= W - 1 || b >= H - 1) continue;
        const n = at(a, b); if (n !== home && nodeSt[n] >= 0) continue;
        lift(mine);
        if (n !== home && passes(n)) { mine.forEach((c, i) => { const p = old[i]; if (p) mark(c, p, 1); }); continue; }
        put(s, n);
        const own = sits(s, n), sum = lay(mine, cost - own - 0.01);
        if (sum !== null) { cost = own + sum; where = n; old = mine.map((c) => paths.get(c)); better = true; }
        else { lift(mine); put(s, where); mine.forEach((c, i) => { const p = old[i]; if (p) mark(c, p, 1); }); }
      }
    }
  }
  /** the cost of a way that is already there, as `route` counts it */
  function priced(c: Chain, p: number[]): number {
    const off = stray(c), e = p.length - 1; let sum = atEnd(c, nodeSt[p[0]], dirTo(p[0], p[1])) + atEnd(c, nodeSt[p[e]], dirTo(p[e], p[e - 1])), last = -1;
    for (let i = 1; i <= e; i++) {
      const d = dirTo(p[i - 1], p[i]); sum += (d & 1 ? P.diag : 1) + crossDiag(p[i - 1], d) + (last < 0 ? 0 : BEND[turn(last, d)]);
      if (i < e) sum += off[p[i]] + (passes(p[i]) ? CROSS : 0) + Math.max(0, near[p[i]] - (i === 1 ? 1 : 0)) * P.near;
      last = d;
    }
    const lack = Math.max(0, need(c) - long(p)); return sum + lack * 3 + lack * lack;
  }

  // ---------------------------------------------------------------- compaction: drop rows/columns crossed only straight, where the stations keep their room
  let fallbacks = 0;
  for (const c of chains) {
    const p = paths.get(c), [a, b] = [c.stations[0], c.stations[c.stations.length - 1]];
    if (p) { c.vs = p.map((n) => { const [x, y] = xy(n); return { x, y, st: -1 }; }); }
    else {
      // no way on the grid: a 45° leg, then a straight one
      const [ax, ay] = xy(placed.get(a)!), [bx, by] = xy(placed.get(b)!), dx = bx - ax, dy = by - ay, dg = Math.min(Math.abs(dx), Math.abs(dy));
      c.vs = [{ x: ax, y: ay, st: -1 }, { x: bx, y: by, st: -1 }];
      if (!c.walk) { fallbacks++; if (dg && Math.abs(dx) !== Math.abs(dy)) c.vs.splice(1, 0, { x: ax + Math.sign(dx) * dg, y: ay + Math.sign(dy) * dg, st: -1 }); }
    }
    c.vs[0].st = a; c.vs[c.vs.length - 1].st = b;
  }
  const lengthOf = (vs: Vtx[]) => vs.slice(1).reduce((n, v, i) => n + Math.hypot(v.x - vs[i].x, v.y - vs[i].y), 0);
  for (const k of ['y', 'x'] as const) {
    const o = k === 'y' ? 'x' : 'y', all = chains.flatMap((c) => c.vs.map((v) => v[k]));
    for (let r = Math.max(...all) - 1; r > Math.min(...all); r--) {
      const ok = chains.every((c) => {
        let gone = 0;
        for (let i = 0; i < c.vs.length; i++) {
          const v = c.vs[i], p = c.vs[i - 1], q = c.vs[i + 1];
          if (p && Math.min(p[k], v[k]) < r && Math.max(p[k], v[k]) > r) { if (p[o] !== v[o]) return false; gone++; }
          if (v[k] !== r) continue;
          if (!p || !q || p[o] !== v[o] || q[o] !== v[o]) return false;
          gone++;
        }
        return !gone || c.walk || lengthOf(c.vs) - gone >= need(c) + 0.5;
      });
      if (!ok) continue;
      for (const c of chains) { c.vs = c.vs.filter((v) => v[k] !== r); for (const v of c.vs) if (v[k] > r) v[k]--; }
    }
  }
  // ---------------------------------------------------------------- the stations in between: evenly, off the corners and the crossings
  const cuts = new Map<Chain, number[]>(chains.map((c) => [c, []]));
  const drawn = chains.filter((c) => !c.walk);
  const segsOf = drawn.map((c) => { let t = 0; return c.vs.slice(1).map((q, i) => { const p = c.vs[i], l = Math.hypot(q.x - p.x, q.y - p.y), s = { p, q, t, l }; t += l; return s; }); });
  for (let i = 0; i < drawn.length; i++) for (let j = i + 1; j < drawn.length; j++) for (const a of segsOf[i]) for (const b of segsOf[j]) {
    const ux = a.q.x - a.p.x, uy = a.q.y - a.p.y, vx = b.q.x - b.p.x, vy = b.q.y - b.p.y, den = ux * vy - uy * vx; if (!den) continue;
    const wx = b.p.x - a.p.x, wy = b.p.y - a.p.y, t = (wx * vy - wy * vx) / den, u = (wx * uy - wy * ux) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) { cuts.get(drawn[i])!.push(a.t + t * a.l); cuts.get(drawn[j])!.push(b.t + u * b.l); }
  }
  drawn.forEach((c, ci) => {
    const n = c.stations.length - 2, segs = segsOf[ci]; if (n < 1) return;
    const total = lengthOf(c.vs), rooms = c.stations.slice(1).map((s, i) => (room(s) + room(c.stations[i])) / 2), sum = rooms.reduce((a, b) => a + b, 0);
    const corners = segs.slice(1).filter((s, i) => Math.abs((s.q.x - s.p.x) * (segs[i].q.y - segs[i].p.y) - (s.q.y - s.p.y) * (segs[i].q.x - segs[i].p.x)) > 1e-6).map((s) => s.t);
    const M = Math.max(8, n + 1, Math.round(total * 8)), T = (i: number) => (total * i) / M; // eighths of a step, or finer where more stations than that share it
    const bad = Array.from({ length: M + 1 }, (_, i) => { let b = 0; for (const t of corners) b += Math.max(0, 0.5 - Math.abs(T(i) - t)) * 6; for (const t of cuts.get(c)!) if (t > 0.01 && t < total - 0.01) b += Math.max(0, 0.45 - Math.abs(T(i) - t)) * 20; return b; });
    let cost = new Float64Array(M + 1).fill(Infinity); cost[0] = 0; const back: Int32Array[] = [];
    for (let j = 0; j <= n; j++) {
      const next = new Float64Array(M + 1).fill(Infinity), from = new Int32Array(M + 1).fill(-1), want = (total * rooms[j]) / sum, most = Math.ceil((4 * want * M) / total) + 2; // (slots: no gap is ever that much too wide)
      for (let i = j + 1; i <= M; i++) { if (j === n && i < M) continue; for (let h = Math.max(j, i - most); h < i; h++) { if (cost[h] === Infinity) continue; const e = (T(i) - T(h)) / want - 1, v = cost[h] + 4 * e * e + (e < 0 ? 8 * e * e : 0) + (j < n ? bad[i] : 0); if (v < next[i]) { next[i] = v; from[i] = h; } } }
      cost = next; back.push(from);
    }
    const where: number[] = []; for (let j = n, i = M; j > 0; j--) { i = back[j][i]; where.unshift(T(i)); }
    where.forEach((t, j) => {
      let acc = 0;
      for (let i = 1; i < c.vs.length; i++) {
        const p = c.vs[i - 1], q = c.vs[i], l = Math.hypot(q.x - p.x, q.y - p.y);
        if (t <= acc + l + 1e-9) {
          const g = (t - acc) / l;
          if (g < 1e-6 && p.st < 0) p.st = c.stations[j + 1]; else if (g > 1 - 1e-6 && q.st < 0) q.st = c.stations[j + 1];
          else c.vs.splice(i, 0, { x: p.x + (q.x - p.x) * g, y: p.y + (q.y - p.y) * g, st: c.stations[j + 1] });
          return;
        }
        acc += l;
      }
    });
  });
  // normalise to start at (2, 2)
  const all = chains.flatMap((c) => c.vs);
  const mx = Math.min(...all.map((v) => v.x)), my = Math.min(...all.map((v) => v.y));
  for (const v of all) { v.x -= mx - 2; v.y -= my - 2; }
  const w = Math.max(...all.map((v) => v.x)) + 2, h = Math.max(...all.map((v) => v.y)) + 2;

  // ---------------------------------------------------------------- line order on shared chains
  const dirOfVec = (dx: number, dy: number) => { const a = Math.atan2(-dy, dx); return ((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8; };
  const endDir = (c: Chain, atStart: boolean) => {
    const v = c.vs;
    if (atStart) { const i = v.findIndex((q, k) => k > 0 && (q.x !== v[0].x || q.y !== v[0].y)); return dirOfVec(v[i].x - v[0].x, v[i].y - v[0].y); }
    const L = v.length - 1; let i = L - 1; while (i > 0 && v[i].x === v[L].x && v[i].y === v[L].y) i--;
    return dirOfVec(v[L].x - v[i].x, v[L].y - v[i].y); // travel direction arriving at the end
  };
  const atStation = new Map<number, { c: Chain; start: boolean }[]>();
  for (const c of chains) for (const [s, start] of [[c.stations[0], true], [c.stations[c.stations.length - 1], false]] as const) {
    if (!atStation.has(s)) atStation.set(s, []);
    atStation.get(s)!.push({ c, start });
  }
  const side = (k: number) => (k >= 1 && k <= 3 ? k : k >= 5 && k <= 7 ? -(8 - k) : 0);
  for (const c of chains) {
    if (c.lines.length < 2) { c.order = c.lines; continue; }
    const dS = endDir(c, true), dE = endDir(c, false);
    const score = new Map<number, number>();
    for (const l of c.lines) {
      let sc = 0;
      for (const o of atStation.get(c.stations[0]) ?? []) {
        if (o.c === c || !o.c.lines.includes(l)) continue;
        const q = o.start ? endDir(o.c, true) : opp(endDir(o.c, false)); // direction the other branch leaves the station
        sc += side((q - dS + 8) % 8);
      }
      for (const o of atStation.get(c.stations[c.stations.length - 1]) ?? []) {
        if (o.c === c || !o.c.lines.includes(l)) continue;
        const q = o.start ? endDir(o.c, true) : opp(endDir(o.c, false));
        sc += side((q - dE + 8) % 8);
      }
      score.set(l, sc);
    }
    c.order = [...c.lines].sort((a, b) => score.get(b)! - score.get(a)! || rank.get(a)! - rank.get(b)!);
  }

  // ---------------------------------------------------------------- offset geometry per line
  function offsetPts(vs: Vtx[], o: number): Pt[] {
    if (!o) return vs.map((v) => [v.x, v.y]);
    const out: Pt[] = [];
    const nrm = (a: Vtx, b: Vtx): Pt | null => { const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy); return L < 1e-9 ? null : [dy / L, -dx / L]; };
    for (let i = 0; i < vs.length; i++) {
      let n1: Pt | null = null, n2: Pt | null = null;
      for (let k = i - 1; k >= 0 && !n1; k--) n1 = nrm(vs[k], vs[i]);
      for (let k = i + 1; k < vs.length && !n2; k++) n2 = nrm(vs[i], vs[k]);
      const a = n1 ?? n2!, b = n2 ?? n1!;
      let mx2 = a[0] + b[0], my2 = a[1] + b[1];
      const ml = Math.hypot(mx2, my2);
      if (ml < 1e-6) { mx2 = a[0]; my2 = a[1]; } else { mx2 /= ml; my2 /= ml; }
      const k = o / Math.max(0.35, mx2 * a[0] + my2 * a[1]);
      out.push([vs[i].x + mx2 * k, vs[i].y + my2 * k]);
    }
    return out;
  }
  const chainOf = new Map<string, { c: Chain; i: number; j: number }>();
  for (const c of chains) {
    const idx = c.stations.map((s) => c.vs.findIndex((v) => v.st === s));
    for (let k = 1; k < c.stations.length; k++) {
      chainOf.set(c.stations[k - 1] + '>' + c.stations[k], { c, i: idx[k - 1], j: idx[k] });
      chainOf.set(c.stations[k] + '>' + c.stations[k - 1], { c, i: idx[k], j: idx[k - 1] });
    }
  }
  const offCache = new Map<Chain, Map<number, Pt[]>>();
  const offsetFor = (c: Chain, l: number) => {
    if (!offCache.has(c)) offCache.set(c, new Map());
    const m = offCache.get(c)!;
    if (!m.has(l)) { const k = c.order.indexOf(l); m.set(l, offsetPts(c.vs, (((c.order.length - 1) / 2) - k) * LINE_GAP)); }
    return m.get(l)!;
  };
  const stationPts = new Map<number, { l: number; p: Pt }[]>();
  const stationDirs = new Map<number, Set<number>>();
  for (const l of lines) {
    for (let k = 1; k < l.route.length; k++) {
      const a = l.route[k - 1], b = l.route[k];
      const hop = chainOf.get(a + '>' + b);
      if (!hop) continue;
      const off = offsetFor(hop.c, l.strand);
      const pts = hop.i <= hop.j ? off.slice(hop.i, hop.j + 1) : off.slice(hop.j, hop.i + 1).reverse();
      l.hops.push({ a, b, pts: pts.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000] as Pt) });
      for (const [s, p] of [[a, pts[0]], [b, pts[pts.length - 1]]] as const) {
        if (!stationPts.has(s)) stationPts.set(s, []);
        if (!stationPts.get(s)!.some((q) => q.l === l.strand)) stationPts.get(s)!.push({ l: l.strand, p });
      }
      const vs = hop.c.vs, ii = hop.i, jj = hop.j;
      const step = ii < jj ? 1 : -1;
      const d1 = dirOfVec(vs[ii + step].x - vs[ii].x, vs[ii + step].y - vs[ii].y), d2 = dirOfVec(vs[jj].x - vs[jj - step].x, vs[jj].y - vs[jj - step].y);
      if (!stationDirs.has(a)) stationDirs.set(a, new Set());
      if (!stationDirs.has(b)) stationDirs.set(b, new Set());
      stationDirs.get(a)!.add(d1 & 3); stationDirs.get(b)!.add(d2 & 3);
    }
  }

  // ---------------------------------------------------------------- stations and markers
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const stations: SStation[] = [];
  for (const c of chains) for (const v of c.vs) {
    if (v.st < 0 || stations.some((s) => s.id === v.st)) continue;
    const pts = stationPts.get(v.st) ?? [];
    const ls = [...(stLines.get(v.st) ?? [])].sort((a, b) => rank.get(a)! - rank.get(b)!);
    const uniq: Pt[] = [];
    for (const q of pts) if (!uniq.some((u) => Math.hypot(u[0] - q.p[0], u[1] - q.p[1]) < 0.02)) uniq.push(q.p);
    let marker: Marker;
    if (ls.length <= 1 && uniq.length <= 1) marker = { kind: 'dot', x: uniq[0]?.[0] ?? v.x, y: uniq[0]?.[1] ?? v.y, color: lineById.get(ls[0])?.color ?? '#555' };
    else {
      // all on one straight cross-line → a pill across the bundle, else a ring around them
      let colinear = uniq.length >= 2;
      if (colinear) {
        const [a, b] = [uniq[0], uniq[uniq.length - 1]];
        let far: [Pt, Pt] = [a, b], fd = 0;
        for (const p of uniq) for (const q of uniq) { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d > fd) { fd = d; far = [p, q]; } }
        const [p, q] = far, dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy) || 1;
        colinear = uniq.every((u) => Math.abs(((u[0] - p[0]) * dy - (u[1] - p[1]) * dx) / L) < 0.04) && (stationDirs.get(v.st)?.size ?? 1) === 1;
        if (colinear) marker = { kind: 'pill', x1: p[0], y1: p[1], x2: q[0], y2: q[1] };
      }
      if (!colinear) {
        const cx = uniq.length ? uniq.reduce((s, p) => s + p[0], 0) / uniq.length : v.x, cy = uniq.length ? uniq.reduce((s, p) => s + p[1], 0) / uniq.length : v.y;
        const r = Math.max(0, ...uniq.map((p) => Math.hypot(p[0] - cx, p[1] - cy)));
        marker = { kind: 'ring', x: cx, y: cy, r };
      }
    }
    const mk = marker!;
    const cx = mk.kind === 'pill' ? (mk.x1 + mk.x2) / 2 : mk.x, cy = mk.kind === 'pill' ? (mk.y1 + mk.y2) / 2 : mk.y;
    stations.push({ id: v.st, name: S[v.st].name, x: cx, y: cy, gx: S[v.st].x, gz: S[v.st].z, lines: ls, transfer: ls.length > 1, key: key.has(v.st), marker: mk, dirs: [...(stationDirs.get(v.st) ?? [])] });
  }
  const stopStation: Record<number, number> = {};
  for (const l of input.lines) if (want.has(l.mode)) l.stopIds.forEach((sid, i) => { if (l.stations[i] !== undefined) stopStation[sid] = l.stations[i]; });

  let bends = 0, length = 0;
  for (const c of chains) if (!c.walk) for (let i = 1; i < c.vs.length; i++) length += Math.hypot(c.vs[i].x - c.vs[i - 1].x, c.vs[i].y - c.vs[i - 1].y);
  for (const c of chains) for (let i = 1; i < c.vs.length - 1 && !c.walk; i++) {
    const a = c.vs[i - 1], b = c.vs[i], q = c.vs[i + 1];
    if (Math.abs((b.x - a.x) * (q.y - b.y) - (b.y - a.y) * (q.x - b.x)) > 1e-6) bends++;
  }
  const have = new Set(stations.map((s) => s.id));
  if (typeof process !== 'undefined' && process.env?.SCHEM_DEBUG) console.log('  ', { W, H, keys: keys.length, chains: chains.length, pops, bends, length, fallbacks });
  return { w, h, length, links: pairs.filter((p) => have.has(p.a) && have.has(p.b)).map((p) => ({ ...p, pts: chains.find((c) => c.walk && c.stations.includes(p.a) && c.stations.includes(p.b))?.vs.map((v) => [v.x, v.y] as Pt) })), bends, stations, lines: lines.filter((l) => l.hops.length), stopStation, fallbacks, ms: Date.now() - t0 };
}
