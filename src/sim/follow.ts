// "Follow a citizen": the way one citizen on the move still had ahead when the game saved, walk by walk and ride by ride.
// The save holds that planned path; only its line between two points (where along a road, across a station) is worked out
// here. Kept packed in the worker (about 3 bytes per road of a path); the page asks for one citizen at a time.
import type { CityData } from '../parse';
import { polylineLength, simplify, toLngLat } from '../geo';
import { ageGroup, CF, education, wealth, type SavePeople } from './citizens';
import type { Fleet, SavePaths } from './vehicles';
import type { SaveNet } from './net';
import { OUTSIDE } from './riders';

type XY = [number, number];
/** instead of a building id: a building that this map doesn't have, or that differs from the save's */
export const GONE = 65534;
/** instead of the building they are going to: a stop of a walking tour */
export const TOUR = 65533;
/** how a stretch is covered; `ride`: from one stop of a transit service to the next */
export const FOLLOW_MODES = ['walk', 'drive', 'cycle', 'ride'] as const;
export type FollowMode = (typeof FOLLOW_MODES)[number];
const WALK = 0, DRIVE = 1, CYCLE = 2, RIDE = 3;
/** CitizenInstance.Flags.WaitingPath (the game is still searching their way) and WaitingTransport */
const SEARCHING = 0x100, WAITING = 0x200;
/** ... RidingBicycle, WaitingTaxi (the taxi that is coming counts them aboard already) and TargetIsNode */
const BICYCLE = 0x100000, TAXI = 0x400000, NODE = 0x8000000;
/** a way that ends farther than this from the middle of the building it leads to stops short of it, metres */
const SHORT = 300;

/** citizens whose whole remaining path is on the map; trip t covers seg/mode start[t]..start[t + 1] */
export interface Movers {
  citizen: Uint32Array; flags: Uint32Array; age: Uint16Array;
  /** buildings: 0 = none, GONE, OUTSIDE = beyond the map; `to` can be TOUR */
  home: Uint16Array; work: Uint16Array; school: Uint16Array; from: Uint16Array; to: Uint16Array;
  /** where they are, metres (their vehicle's place when `aboard`; NaN where the save has none), and whether they stand waiting for a ride */
  x: Float32Array; z: Float32Array; aboard: Uint8Array; waiting: Uint8Array; taxi: Uint8Array;
  start: Uint32Array; seg: Uint16Array; mode: Uint8Array;
  /** segments the export leaves out (footpaths inside stations and buildings): a straight line between the save's nodes */
  extra: Map<number, [XY, XY]>;
}

/** `ok`: a matched segment; `building`: a save building id as in `Movers`, 0 for one that isn't matched; `lanesOf`: a segment's lanes as the save numbers them */
export function moversOf(p: SavePeople, paths: SavePaths, f: Fleet, net: SaveNet, city: CityData, lanesOf: (seg: number) => { type: string; vType: string }[] | undefined, ok: (seg: number) => boolean, building: (b: number) => number): Movers {
  const inside = new Map<number, number>(); // citizen -> vehicle
  for (let i = 0; i < f.n; i++) for (let q = f.unitStart[i]; q < f.unitStart[i + 1]; q++) for (let u = f.units[q], g = 0; u && g < 4096; u = p.units.next[u], g++)
    for (let k = u * 5; k < u * 5 + 5; k++) if (p.units.members[k]) inside.set(p.units.members[k], i);
  const segs = new Map(city.segs.map((s) => [s.id, s])), extra: Movers['extra'] = new Map();
  /** per segment: null = can't be shown; -1 = a ride; else the lanes' modes */
  const known = new Map<number, null | -1 | number[]>();
  const look = (id: number) => {
    const s = segs.get(id);
    if (s) return !ok(id) ? null : s.path ? (s.path.length ? -1 : null) : s.pts.length < 2 ? null
      : (lanesOf(id) ?? []).map((l) => (!l.type.includes('Vehicle') ? WALK : l.vType === 'Bicycle' ? CYCLE : DRIVE));
    const a = net.segStart[id], b = net.segEnd[id];
    if (!/^Pedestrian Connection/.test(net.prefabNames[net.segPrefab[id]] ?? '') || !a || !b) return null;
    extra.set(id, [[net.nodeX[a], net.nodeZ[a]], [net.nodeX[b], net.nodeZ[b]]]);
    return [];
  };
  /** what is left of a path as [segment, lane]; null when the save's list is broken */
  const ahead = (u: number, index: number): [number, number][] | null => {
    const out: [number, number][] = [];
    for (let x = index === 255 ? 0 : index >> 1, g = 0; u; u = paths.next[u], g++, x = 0) {
      if (paths.start[u] < 0 || g > 4096) return null;
      for (; x < paths.count[u]; x++) out.push([paths.posSeg[paths.start[u] + x], paths.posLane[paths.start[u] + x]]);
    }
    return out;
  };
  const T = p.trips, keep: number[] = [], start = [0], seg: number[] = [], mode: number[] = [], car: number[] = [];
  trip: for (let t = 0; t < T.citizen.length; t++) {
    const v = T.flags[t] & TAXI ? -1 : inside.get(T.citizen[t]) ?? -1, own = T.path[t] !== 0, from = seg.length;
    // someone at the wheel has handed their path to the car (ResidentAI.SpawnVehicle)
    if (own && T.flags[t] & SEARCHING) continue;
    const way = own ? ahead(T.path[t], T.pathIndex[t]) : ahead(f.path[v], f.pathIndex[v]);
    if (!way?.length) continue;
    let bike = !!(T.flags[t] & BICYCLE); // they ride on footpaths too, until they get on or in something
    for (const [id, lane] of way) {
      let k = known.get(id);
      if (k === undefined) known.set(id, k = look(id));
      if (k === null) { seg.length = mode.length = from; continue trip; }
      let m = k === -1 ? RIDE : k[lane] ?? (own || extra.has(id) ? WALK : DRIVE);
      if (m === RIDE || m === DRIVE) bike = false; else if (bike) m = CYCLE;
      if (seg.length > from && seg[seg.length - 1] === id && mode[mode.length - 1] === m) continue; // crossing the road
      seg.push(id); mode.push(m);
    }
    keep.push(t); start.push(seg.length); car.push(v);
  }
  const u16 = (g: (t: number) => number) => Uint16Array.from(keep, (t) => (g(t) ? building(g(t)) || GONE : 0)), c = (t: number) => T.citizen[t];
  return {
    citizen: Uint32Array.from(keep, c), flags: Uint32Array.from(keep, (t) => p.flags[c(t)]), age: Uint16Array.from(keep, (t) => p.age[c(t)]),
    home: u16((t) => p.home[c(t)]), work: u16((t) => p.work[c(t)]), school: u16((t) => p.school[c(t)]), from: u16((t) => T.source[t]), to: u16((t) => T.target[t]).map((b, i) => (T.flags[keep[i]] & NODE ? TOUR : b)),
    x: Float32Array.from(keep, (t, i) => (car[i] < 0 ? T.x[t] : f.x[car[i]])), z: Float32Array.from(keep, (t, i) => (car[i] < 0 ? T.z[t] : f.z[car[i]])),
    aboard: Uint8Array.from(car, (v) => (v < 0 ? 0 : 1)), waiting: Uint8Array.from(keep, (t) => (T.flags[t] & WAITING ? 1 : 0)), taxi: Uint8Array.from(keep, (t) => (T.flags[t] & TAXI ? 1 : 0)),
    start: Uint32Array.from(start), seg: Uint16Array.from(seg), mode: Uint8Array.from(mode), extra,
  };
}

/** the points a straight jump leads to: a road is never this long between two of its points, so the map lacks what lies
 *  between (sea and air lanes, a track outside the city) */
export const jumps = (pts: [number, number][]) => pts.flatMap((q, i) => (i && Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) * 111319.49 > 300 ? [i] : [])); // degrees, at the equator
export interface Follow {
  citizen: number; tourist: boolean;
  /** Citizen.AgeGroup 0-4, schools finished 0-3, Citizen.Wealth 0-2 */
  age: number; education: number; wealth: number;
  home: number; work: number; school: number; from: number; to: number;
  /** what they were doing */
  now: FollowMode | 'wait' | 'taxi';
  /** where those buildings are on the map */
  spots: [number, [number, number]][];
  /** the saved way ends well before the place they are going to (TM:PE plans the way to a parked car first, say) */
  short: boolean;
  steps: { mode: FollowMode; /** a ride's line on this map, or what kind of service it is */ line?: number; kind?: string; from?: string | null; to?: string | null; stops?: number; len: number; pts: [number, number][] }[];
}

/** a trip to show: someone who lives, works or studies at a building, or is on the way from or to it; without one, someone
 *  with a ride ahead. -1 = nobody. `not`: the citizen shown last */
export function pickMover(m: Movers, building: number | null, not: number, random = Math.random): number {
  const hit: number[] = [];
  for (let t = 0; t < m.citizen.length; t++) {
    if (m.citizen[t] === not) continue;
    if (building === null ? m.mode.subarray(m.start[t], m.start[t + 1]).includes(RIDE) : m.home[t] === building || m.work[t] === building || m.school[t] === building || m.from[t] === building || m.to[t] === building) hit.push(t);
  }
  if (hit.length) return hit[Math.floor(random() * hit.length)];
  const last = m.citizen.indexOf(not);
  return last >= 0 && building !== null ? last : building === null && m.citizen.length ? Math.floor(random() * m.citizen.length) : -1;
}

/** the closest point of a polyline: how far it is, and where along the line (point index + fraction) */
export function near(pts: XY[], p: XY): { d: number; at: number } {
  let d = Infinity, at = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i], bx = pts[i + 1][0] - ax, bz = pts[i + 1][1] - az, l = bx * bx + bz * bz;
    const f = l ? Math.max(0, Math.min(1, ((p[0] - ax) * bx + (p[1] - az) * bz) / l)) : 0, e = Math.hypot(ax + bx * f - p[0], az + bz * f - p[1]);
    if (e < d) { d = e; at = i + f; }
  }
  return { d, at };
}
/** a polyline from one place along it to another, backwards when `b` comes first */
function slice(pts: XY[], a: number, b: number): XY[] {
  const on = (k: number): XY => { const i = Math.min(pts.length - 2, Math.floor(k)), f = k - i; return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f]; };
  const [lo, hi] = a < b ? [a, b] : [b, a], out: XY[] = [on(lo)];
  for (let i = Math.floor(lo) + 1; i < hi; i++) out.push(pts[i]);
  out.push(on(hi));
  return a < b ? out : out.reverse();
}
/** one line along these roads, from a point to a point (`end` null: to the far end of the last road); `mark`: told how many points it has by the end of the first road */
export function along(roads: XY[][], from: XY, end: XY | null, mark?: (n: number) => void): XY[] {
  const out: XY[] = [from];
  roads.forEach((pts, i) => {
    const next = roads[i + 1], a = near(pts, out[out.length - 1]).at;
    let b = a > (pts.length - 1) / 2 ? 0 : pts.length - 1;
    if (next) {
      // where the two meet: the end of one of them that is closest to the other
      let best = Infinity;
      for (const q of [next[0], next[next.length - 1]]) { const n = near(pts, q); if (n.d < best) { best = n.d; b = n.at; } }
      for (const k of [0, pts.length - 1]) { const n = near(next, pts[k]); if (n.d < best) { best = n.d; b = k; } }
    } else if (end) b = near(pts, end).at;
    out.push(...slice(pts, a, b));
    if (!i) mark?.(out.length);
  });
  return out;
}
const KINDS: [RegExp, string][] = [[/^Cable/, 'cablecar'], [/^Airplane/, 'plane'], [/^Train/, 'train'], [/^Ship/, 'ship'], [/^Ferry/, 'ferry'], [/^Bus/, 'bus'], [/^Metro/, 'metro'], [/^Tram/, 'tram'], [/^Monorail/, 'monorail']];

/** Lookups over the city, made once for a save; `hops`: rides worked out before (tens of thousands share a few hundred) */
export interface FollowMap { segs: Map<number, CityData['segs'][number]>; line: Map<number, number>; nodes: CityData['nodes']; hops: Map<string, { pts: XY[]; first: XY[]; head: number }> }
export function followMap(city: CityData): FollowMap {
  return { segs: new Map(city.segs.map((s) => [s.id, s])), line: new Map(city.transports.flatMap((l) => l.stops.map((n) => [n, l.id] as [number, number]))), nodes: city.nodes, hops: new Map() };
}

/** a stretch on foot or at the wheel, or one ride from a stop to the next (`ride`: its line segment). From point `own` on it is
 *  the same for everyone with this `hop` */
interface Leg { mode: number; pts: XY[]; ride?: CityData['segs'][number]; hop?: string; own?: number }
/** the way ahead of trip t, in metres: each leg starts where the one before it ends */
function legsOf(m: Movers, t: number, map: FollowMap, centres: Map<number, [number, number]>): Leg[] {
  const road = (id: number): XY[] => map.segs.get(id)?.pts.map((q): XY => [q.x, q.z]) ?? m.extra.get(id) ?? [];
  const stop = (n: number): XY | null => { const q = map.nodes.get(n); return q ? [q.x, q.z] : null; };
  const a = m.start[t], z = m.start[t + 1], legs: Leg[] = [], goal = centres.get(m.to[t]) ?? null;
  let at: XY | null = Number.isFinite(m.x[t] + m.z[t]) ? [m.x[t], m.z[t]] : null;
  const add = (l: Leg) => { legs.push(l); at = l.pts[l.pts.length - 1]; };
  for (let k = a; k < z;) {
    if (m.mode[k] === RIDE) {
      const s = map.segs.get(m.seg[k])!, end = stop(s.en), aboard = k === a && !!m.aboard[t] && !!at, hop = s.id + (aboard ? ',' + at : '');
      let h = map.hops.get(hop);
      if (!h) {
        let roads = (s.path ?? []).filter((x, i, l) => x !== l[i - 1]).map(road).filter((r) => r.length > 1);
        // already on the way to the next stop: the rest of this stretch, from the vehicle
        if (aboard) { let best = Infinity, j = 0; roads.forEach((r, i) => { const d = near(r, at!).d; if (d < best) { best = d; j = i; } }); roads = roads.slice(j); }
        let head = 1;
        const pts = along(roads, (aboard ? at : stop(s.sn)) ?? roads[0][0], end, (n) => { head = n; }), last = pts[pts.length - 1];
        // the map lacks the last lanes of the way (a stop is within 13 m of its road)
        if (end && Math.hypot(end[0] - last[0], end[1] - last[1]) > 20) pts.push(end);
        map.hops.set(hop, h = { pts, first: roads[0] ?? [], head });
      }
      if (k === a && at && !aboard && h.head > 1) {
        // on the platform, some way from the stop itself: along the first road from where they stand
        const own = [at, ...slice(h.first, near(h.first, at).at, near(h.first, h.pts[h.head - 1]).at)];
        add({ mode: RIDE, pts: [...own, ...h.pts.slice(h.head)], ride: s, hop: hop + '+', own: own.length });
      } else add({ mode: RIDE, pts: at ? [at, ...h.pts.slice(1)] : h.pts, ride: s, hop, own: 1 });
      k++;
      continue;
    }
    let j = k;
    while (j < z && m.mode[j] === m.mode[k]) j++;
    // up to the stop they board at, the door of the place they are going to, or where they change (car to foot)
    const next = j < z ? (m.mode[j] === RIDE ? stop(map.segs.get(m.seg[j])!.sn) : road(m.seg[j]).reduce<XY | null>((b, q) => { const l = road(m.seg[j - 1]); return !b || near(l, q).d < near(l, b).d ? q : b; }, null)) : goal;
    const pts = along(Array.from(m.seg.subarray(k, j), road), at ?? road(m.seg[k])[0], next);
    if (j === z && goal && Math.hypot(goal[0] - pts[pts.length - 1][0], goal[1] - pts[pts.length - 1][1]) < 150) pts.push(goal);
    add({ mode: m.mode[k], pts });
    k = j;
  }
  return legs;
}

export function followOf(m: Movers, t: number, map: FollowMap, centres: Map<number, [number, number]>, stopNames: Map<number, string>): Follow | null {
  if (!(t >= 0 && t < m.citizen.length)) return null;
  const a = m.start[t], steps: Follow['steps'] = [], goal = centres.get(m.to[t]) ?? null;
  let at: XY | null = null, off = -1; // where they got to, and the stop the last ride ended at
  for (const { mode, pts, ride: s } of legsOf(m, t, map, centres)) {
    const len = polylineLength(pts), ll = pts.map((q) => toLngLat(q[0], q[1]) as [number, number]), p = steps[steps.length - 1];
    at = pts[pts.length - 1];
    if (!s) { steps.push({ mode: FOLLOW_MODES[mode], len, pts: ll }); off = -1; continue; }
    const line = map.line.get(s.sn), kind = KINDS.find(([r]) => r.test(s.name))?.[1] ?? 'other', to = stopNames.get(s.en) ?? null;
    if (off === s.sn && p?.line === line && p.kind === kind) { p.len += len; p.pts.push(...ll.slice(1)); p.to = to; p.stops!++; }
    else steps.push({ mode: 'ride', line, kind, from: stopNames.get(s.sn) ?? null, to, stops: 1, len, pts: ll });
    off = s.en;
  }
  const f = m.flags[t], first = FOLLOW_MODES[m.mode[a]];
  return { citizen: m.citizen[t], tourist: !!(f & CF.tourist), age: ageGroup(m.age[t]), education: education(f), wealth: wealth(f),
    home: m.home[t], work: m.work[t], school: m.school[t], from: m.from[t], to: m.to[t],
    spots: [...new Set([m.home[t], m.work[t], m.school[t], m.from[t], m.to[t]])].flatMap((b): Follow['spots'] => { const q = centres.get(b); return q ? [[b, toLngLat(q[0], q[1])]] : []; }),
    now: m.taxi[t] ? 'taxi' : first === 'ride' && !m.aboard[t] ? (m.waiting[t] ? 'wait' : 'walk') : first,
    short: !!goal && !!at && Math.hypot(at[0] - goal[0], at[1] - goal[1]) > SHORT, steps };
}

/** what everyone moves by, in the crowd's animation ("City flow") */
export const FLOW_KINDS = ['walk', 'cycle', 'drive', 'bus', 'rail', 'water', 'air'] as const;
const FLOW_RIDE: [RegExp, number][] = [[/Pedestrian/, 0], [/bus/i, 3], [/Ship|Ferry/i, 5], [/Airplane|Helicopter|Blimp|Balloon/i, 6]];
/** the way ahead of everyone in `Movers`, without who they are: person t starts at at[2t], at[2t + 1] and covers pieces
 *  way[start[t]]..way[start[t + 1] - 1]; piece p leads through points from[p]..from[p + 1] - 1 (x, z in metres). Rides are
 *  shared by all who take them. `lost`: how many the save has no place for (they start where their way does) */
export interface Flow { lost: number; at: Float32Array; start: Uint32Array; way: Uint32Array; from: Uint32Array; kind: Uint8Array; /** what each piece is covered by, as in FLOW_KINDS */ pace: Uint8Array; pts: Float32Array }
export function flowOf(m: Movers, map: FollowMap, centres: Map<number, [number, number]>): Flow {
  const at = new Float32Array(m.citizen.length * 2), start = [0], way: number[] = [], from = [0], kind: number[] = [], out: number[] = [], shared = new Map<string, number>();
  let lost = 0;
  for (let t = 0; t < m.citizen.length; t++) {
    const legs = legsOf(m, t, map, centres);
    at.set(legs[0].pts[0], t * 2);
    if (!Number.isFinite(m.x[t] + m.z[t])) lost++;
    for (const l of legs) {
      // points a..b of the leg as a piece; the first one is where they come from (`at`, the end of the piece before), so it is left out
      const add = (a: number, b?: number) => {
        kind.push(l.ride ? FLOW_RIDE.find(([r]) => r.test(l.ride!.name))?.[1] ?? 4 : l.mode === WALK ? 0 : l.mode === CYCLE ? 1 : 2);
        for (const q of simplify(l.pts.slice(a, b), 3)) out.push(q[0], q[1]);
        from.push(out.length / 2);
        return kind.length - 1;
      };
      if (l.hop === undefined) { way.push(add(1)); continue; }
      if (l.own! > 1) way.push(add(1, l.own));
      let p = shared.get(l.hop);
      if (p === undefined) shared.set(l.hop, p = add(l.own!));
      way.push(p);
    }
    start.push(way.length);
  }
  return { lost, at, start: Uint32Array.from(start), way: Uint32Array.from(way), from: Uint32Array.from(from), kind: Uint8Array.from(kind), pace: Uint8Array.from(kind), pts: Float32Array.from(out) };
}
