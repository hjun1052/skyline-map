// "Who is on this line now": every passenger of a transit line's vehicles when the game saved, with where they set off,
// where they are going, the stop they get off at and the line they change to. The save holds all of it (each vehicle's
// passenger list and each passenger's planned path): nothing here is an estimate. Kept in the worker; the page asks for one
// line at a time and gets sums.
import type { CityData } from '../parse';
import { toLngLat } from '../geo';
import type { SavePeople } from './citizens';
import type { Fleet, SavePaths } from './vehicles';
import { LINE_COUNT } from './transport';

/** instead of a building id: the city's outside connections (at or beyond the edge of the map) */
export const OUTSIDE = 65535;
/** instead of a line id: a ride that is on no line of this map (cable cars, intercity services, a line that didn't match) */
export const OTHER = 65535;
/** the side of the squares flows are drawn between, metres */
const CELL = 640;

/** passengers of line l at start[l]..start[l + 1] */
export interface Riders {
  start: Uint32Array;
  /** buildings (0 = unknown, OUTSIDE = beyond the map) */
  from: Uint16Array; to: Uint16Array;
  /** node of the stop they get off at, and the line they change to there (0 = none, OTHER) */
  off: Uint16Array; next: Uint16Array;
}

/** `seg`: a matched segment; `transit`: a segment of any transit service, on a line of this map or not; `building`: a save building id as in `Riders` */
export function ridersOf(p: SavePeople, paths: SavePaths, f: Fleet, city: CityData, on: number[], seg: (id: number) => boolean, transit: (id: number) => boolean, building: (b: number) => number): Riders {
  const lineOf = new Map<number, number>(), hop = new Map<number, { line: number; start: number; end: number }>();
  for (const l of city.transports) for (const s of l.stops) lineOf.set(s, l.id);
  // a line's own segments run from one stop to the next
  for (const s of city.segs) if (s.path && lineOf.has(s.sn) && seg(s.id)) hop.set(s.id, { line: lineOf.get(s.sn)!, start: s.sn, end: s.en });
  const tripOf = new Map<number, number>();
  p.trips.citizen.forEach((c, t) => tripOf.set(c, t));
  const rows: [number, number, number, number, number][] = [];
  for (const i of on) for (let q = f.unitStart[i]; q < f.unitStart[i + 1]; q++) {
    for (let u = f.units[q], g = 0; u && g < 4096; u = p.units.next[u], g++) for (let k = u * 5; k < u * 5 + 5; k++) {
      const t = p.units.members[k] ? tripOf.get(p.units.members[k]) : undefined;
      if (t === undefined) continue;
      // the path from where the rider is now: hops of this line one after the other, until it goes anywhere else (that is
      // where the game lets them off, HumanAI.TransportArriveAtTarget); then the first transit ride after that
      let off = 0, next = 0, riding = true, x = p.trips.pathIndex[t] === 255 ? 0 : p.trips.pathIndex[t] >> 1;
      walk: for (let un = p.trips.path[t], n = 0; un && n < 4096; un = paths.next[un], n++, x = 0) {
        if (paths.start[un] < 0) break;
        for (; x < paths.count[un]; x++) {
          const id = paths.posSeg[paths.start[un] + x], h = hop.get(id);
          if (riding && h?.line === f.line[i] && (!off || h.start === off)) { off = h.end; continue; }
          if (!off) break walk; // not on a hop of this line: nothing to say about where they get off
          riding = false;
          // the same line again (across a terminus, say) is no change
          if (h || transit(id)) { next = !h ? OTHER : h.line === f.line[i] ? 0 : h.line; break walk; }
        }
      }
      rows.push([f.line[i], building(p.trips.source[t]), building(p.trips.target[t]), off, next]);
    }
  }
  rows.sort((a, b) => a[0] - b[0]);
  const start = new Uint32Array(LINE_COUNT + 1), col = (j: number) => Uint16Array.from(rows, (r) => r[j]);
  for (const r of rows) start[r[0] + 1]++;
  for (let l = 0; l < LINE_COUNT; l++) start[l + 1] += start[l];
  return { start, from: col(1), to: col(2), off: col(3), next: col(4) };
}

export interface LineRiders {
  line: number; total: number;
  /** stops they get off at, most first, stops of one name together (null: a stop without a name); `change`: how many of them take another line next */
  off: { name: string | null; at: [number, number]; n: number; change: number }[];
  /** lines they change to right after this one (or OTHER), most first */
  next: { line: number; n: number }[];
  /** where they set off and where they are going, added up over squares of the map (each at the middle of its trips' ends) */
  from: { at: [number, number]; n: number }[]; to: { at: [number, number]; n: number }[];
  /** trips between those squares (indexes into `from` and `to`), fewest first */
  flows: { from: number; to: number; n: number }[];
  /** trips with an end beyond the map, and with an end that isn't known: neither is in `flows` */
  outside: number; unknown: number;
}

/** one line's passengers; null for a bad id */
export function lineRidersOf(r: Riders, line: number, centres: Map<number, [number, number]>, stopNames: Map<number, string>, nodes: CityData['nodes']): LineRiders | null {
  if (!Number.isInteger(line) || line < 1 || line >= LINE_COUNT) return null;
  const off = new Map<string | number, LineRiders['off'][number]>(), next = new Map<number, number>(), flows = new Map<string, { from: number; to: number; n: number }>();
  // per end: squares by key, each [riders, sum of x, sum of z]
  const ends = [new Map<string, number>(), new Map<string, number>()], sums: number[][][] = [[], []];
  const square = (e: 0 | 1, [x, z]: [number, number]) => {
    const k = Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
    let i = ends[e].get(k);
    if (i === undefined) { ends[e].set(k, i = sums[e].length); sums[e].push([0, 0, 0]); }
    const s = sums[e][i]; s[0]++; s[1] += x; s[2] += z;
    return i;
  };
  const middles = (e: 0 | 1) => sums[e].map(([n, x, z]) => ({ at: toLngLat(x / n, z / n) as [number, number], n }));
  let outside = 0, unknown = 0;
  for (let i = r.start[line]; i < r.start[line + 1]; i++) {
    const stop = nodes.get(r.off[i]);
    if (stop) {
      const name = stopNames.get(r.off[i]) || null, k = name ?? r.off[i], o = off.get(k) ?? { name, at: toLngLat(stop.x, stop.z) as [number, number], n: 0, change: 0 };
      o.n++; if (r.next[i]) o.change++;
      off.set(k, o);
    }
    if (r.next[i]) next.set(r.next[i], (next.get(r.next[i]) ?? 0) + 1);
    if (r.from[i] === OUTSIDE || r.to[i] === OUTSIDE) { outside++; continue; }
    const a = centres.get(r.from[i]), b = centres.get(r.to[i]);
    if (!a || !b) { unknown++; continue; }
    const from = square(0, a), to = square(1, b), k = from + ',' + to, s = flows.get(k) ?? { from, to, n: 0 };
    s.n++;
    flows.set(k, s);
  }
  return {
    line, total: r.start[line + 1] - r.start[line], outside, unknown,
    off: [...off.values()].sort((a, b) => b.n - a.n),
    next: [...next].map(([l, n]) => ({ line: l, n })).sort((a, b) => b.n - a.n),
    from: middles(0), to: middles(1), flows: [...flows.values()].sort((a, b) => a.n - b.n),
  };
}
