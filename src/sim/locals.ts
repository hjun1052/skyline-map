// "How many locals go this way": the routes citizens and vehicles were on when the game saved, to compare with the routes
// Directions suggests. Kept in the worker (router routes in, one number per route out).
import type { SavePaths } from './vehicles';
import type { Route } from '../router';

const NSEG = 36864; // NetManager.MAX_SEGMENT_COUNT (net.ts)

/** trips as segment ids in travel order, trip t at start[t]..start[t + 1] */
export interface Trips { start: Uint32Array; seg: Uint16Array }
export interface Locals {
  /** the transit line segments (stop to next stop) each resident on the move rides, tourists left out */
  rides: Trips;
  /** the roads each vehicle drives, vehicles of transit lines left out */
  drives: Trips;
}

/** the trips following these path units, keeping only the segments `keep` accepts (trips with none are dropped) */
export function tripsOf(path: ArrayLike<number>, paths: SavePaths, keep: (seg: number) => boolean): Trips {
  const start: number[] = [0], seg: number[] = [];
  for (let t = 0; t < path.length; t++) {
    for (let u: number = path[t], g = 0; u && g < 4096; u = paths.next[u], g++) {
      const s0 = paths.start[u];
      if (s0 < 0) break;
      for (let k = 0; k < paths.count[u]; k++) { const s = paths.posSeg[s0 + k]; if (keep(s) && (seg.length === start[start.length - 1] || seg[seg.length - 1] !== s)) seg.push(s); }
    }
    if (seg.length > start[start.length - 1]) start.push(seg.length);
  }
  return { start: Uint32Array.from(start), seg: Uint16Array.from(seg) };
}

/** How many trips cover at least half of a route (by weight), going the same way. `min`: the segments a trip must share with
 *  it: 2 for roads, whose order tells the direction; 1 for transit lines, whose segments run one way. */
export function coverHalf(trips: Trips, road: { seg: number; len: number }[], min: number): number {
  const route: { seg: number; len: number }[] = [];
  for (const r of road) { const p = route[route.length - 1]; if (p?.seg === r.seg) p.len += r.len; else route.push({ ...r }); }
  // where each segment is on the route, and where it comes up again (out and back over the same road)
  const at = new Int32Array(NSEG).fill(-1), again = new Int32Array(route.length).fill(-1);
  let total = 0, n = 0;
  for (let i = route.length - 1; i >= 0; i--) { const { seg, len } = route[i]; total += len; if (seg < NSEG) { again[i] = at[seg]; at[seg] = i; } }
  if (!total) return 0;
  for (let t = 0; t + 1 < trips.start.length; t++) {
    let last = -1, sum = 0, hits = 0;
    for (let k = trips.start[t]; k < trips.start[t + 1]; k++) {
      let i = at[trips.seg[k]];
      while (i >= 0 && i <= last) i = again[i];
      if (i >= 0) { sum += route[i].len; last = i; hits++; }
    }
    if (hits >= min && sum * 2 >= total) n++;
  }
  return n;
}

/** Locals on a route: residents riding at least half of its stops, or vehicles driving at least half of its length; undefined
 *  for walking and cycling (too few trips to say anything). `hop`: the line segment from one stop node to the next ("a,b") */
export function localsOn(l: Locals, r: Route, hop: Map<string, number>): number | undefined {
  if (r.mode === 'drive') { const roads = r.legs.flatMap((x) => x.roads ?? []); return roads.length ? coverHalf(l.drives, roads, 2) : undefined; }
  if (r.mode !== 'transit') return undefined;
  const ride = r.legs.flatMap((x) => (x.stopIds ?? []).slice(1).map((b, i) => ({ seg: hop.get(x.stopIds![i] + ',' + b) ?? NSEG, len: 1 })));
  return ride.length ? coverHalf(l.rides, ride, 1) : undefined;
}
