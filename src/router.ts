// Directions engine: builds walk / bike / drive graphs from road segments and
// a transit graph from the game's lines, then runs Dijkstra. Runs in the worker.
import type { CityData, CNode, CSeg } from './parse';
import { classify, laneInfo, modeOf, buildingGroups } from './build';
import { toLngLat, fromLngLat, pointInRing, distToRing, nearestOnLine, octant, type XY } from './geo';
import type { OneWayResult } from './oneway';
import type { TollData } from './tolls';
import { laneAccess, hasVehicle, type Access } from './access';
import type { Arrival, LineVehicles } from './sim';
import { hopTime, legRideTime, modeParams, type Piece } from './transit-time';
import { t } from './i18n';
import type { SimRules } from './sim/rules';
import { laneStep, type LaneMove } from './sim/lanes';
import type { ControlKind } from './sim/controls';
import { trafficFactor } from './sim/traffic';

export type Mode = 'drive' | 'transit' | 'walk' | 'bike';

/** Road classes with no access part-way along (the game's highway-flagged networks). */
const HIGHWAY = new Set(['motorway', 'motorway_link', 'trunk']);
/** seconds added while searching, never to a time shown: per toll gate and per metre of highway. Any way round beats
 *  even a few metres of highway, but not one against a one-way or where cars are barred; with both to be avoided a gate
 *  counts for more than any length of highway */
const GATE_SHUN = 1e7, HIGHWAY_SHUN = 100, WRONG_SHUN = 1e6;
const highwayMetres = (es: { cls: string; len: number }[]) => es.reduce((m, e) => m + (HIGHWAY.has(e.cls) ? e.len : 0), 0);

/**
 * Joining the network: a graph node to start/end the search at, the seconds it takes to get there, and the
 * piece of edge walked to reach it (from the point where the place meets the path to the node), so the drawn
 * route follows the path instead of a straight line to the node.
 */
/** A point on a drivable road where a trip can join it: edge, position along it (metres and fraction), seconds of extra access. */
/** `node`: a junction standing in for an end (its point is the node, at one end of edge e) */
interface DriveHit { e: number; pt: XY; d: number; along: number; i: number; frac: number; extra: number; node?: boolean; /** the way on foot between the place and here, from the place on (Router.footEnds) */ foot?: { dist: number; time: number; pts: XY[] } }

interface Join { node: number; extra: number; part?: Edge; snap?: { e: number; pt: XY; along: number; i: number; d: number } }

interface Edge {
  id: number; a: number; b: number; len: number; pts: XY[]; cls: string; name: string; speed: number; bike: boolean; brunnel: string;
  /** carriageway width (m), from the export */
  w: number;
  /** the speed limit comes from the segment type's lanes (else `speed` is a class default) */
  limKnown: boolean;
  /** lanes estimated from the road class (.vellummap, no matched save naming it): a TM:PE limit's direction is a guess too */
  guessed?: boolean;
  /** closed for the closure being analysed (see setClosure): unusable by every mode */
  x?: boolean;
  /** one-way: +1 traffic a→b, -1 b→a, 0 two-way; `sure` = backed by transit or keep-right evidence */
  /** one-way direction (+1 start→end, -1 end→start, 0 two-way) and how it is known:
   *  `sure` — inferred with evidence (transit vehicles or keep-right layout), obeyed as a rule;
   *  `confirmed` — backed by transit vehicles (seen driving it, or locked to such a segment by junction
   *  rules): never driven against, even as a last resort. Raw lane values (neither) are only penalised. */
  ow: number; sure: boolean; confirmed: boolean;
  /** booth id when this segment is a toll GATE (driving through it means paying), else 0 */
  gate: number;
  /** who may use it, from the segment type's lanes (see access.ts) */
  acc: Access;
  /** heading leaving node a into the edge, and leaving node b into the edge */
  hA: number; hB: number;
  /** traffic rules from a matched save (see applyRules): car speed per direction a→b / b→a (m/s) */
  spd?: [number, number];
  /** traffic rules from a matched save: every car lane a→b / b→a bars private cars (TM:PE); see restrictFactor */
  noCar?: [boolean, boolean];
  /** traffic-aware routing: driving-time multiplier from the matched save's traffic density (see sim/traffic.ts) */
  tf?: number;
  /** traffic factor per direction [start→end, end→start], where the save's vehicles give enough evidence to split it */
  tfd?: [number, number];
  /** the save's density (0-100 %), and per direction where split (for colouring a route) */
  tp?: number; tpd?: [number, number];
}

type Hop = { pts: XY[]; len: number; time: number; segs: number[]; x?: boolean; /** the line isn't joined here (unfinished) */ gap?: boolean; timeOf: (limit?: PieceLimit) => number };
/** km/h override for a piece of track/road and the vehicle type riding it, or undefined to keep the export's */
type PieceLimit = (seg: CSeg, vType: string) => number | undefined;
type RuleFields = Pick<Edge, 'ow' | 'sure' | 'confirmed' | 'speed' | 'spd' | 'noCar'>;

export interface Step { text: string; dist: number; time: number; at: XY; maneuver: string; road?: string; /** toll steps: the booth passed */ booth?: number }
export interface Leg {
  kind: 'walk' | 'ride' | 'drive' | 'bike';
  dist: number; time: number; coords: XY[]; steps: Step[];
  line?: { id: number; name: string; color: string; mode: string }; from?: string; to?: string; stops?: number; stopNames?: string[];
  /** ride legs: seconds in the vehicle, and the estimated wait before boarding (no timetable in the export) */
  ride?: number; wait?: number;
  /** ride legs: the stop nodes from boarding to alighting (maps the leg onto the schematic map) */
  stopIds?: number[];
  /** driving, walking and biking legs: the roads used, in order, and the metres of each on the route (locals on it: sim/locals.ts) */
  roads?: { seg: number; len: number; /** a toll gate's */ gate?: number }[];
  /** driving legs: the road under each stretch of `coords`, in order (navigation simulation) */
  spans?: Span[];
  /** driving legs with traffic-aware routing on: the save's traffic on each stretch from coords[i], in the direction driven */
  traffic?: TrafficPiece[];
  /** driving legs with a matched save: traffic control facing the car at each junction it drives through, at coords[i] (the junction) */
  controls?: { i: number; kind: ControlKind }[];
}
/** Traffic on a stretch of a driving leg from coords[i]: density 0-100 (-1: no data), and whether it is split by direction;
 *  `delay`: seconds the traffic adds to driving this stretch (its time with traffic less its time without, as routing counts it) */
export interface TrafficPiece { i: number; pct: number; split: boolean; seg: number; delay: number }
/** One road of a driving leg: from coords[i] on, driven at `v` m/s (as driving time counts it, traffic included when on). */
export interface Span {
  i: number; v: number; name: string; cls: string; brunnel: string;
  /** posted limit in km/h, only when the export or the save's rules give one */
  limit?: number;
}
interface TransitOpts { linePenalty?: Map<number, number>; transferPenalty?: number; walkFactor?: number }
export interface TollPass { booth: number; name: string; road: string }
export interface Route {
  mode: Mode; dist: number; time: number; via: string; legs: Leg[];
  /** toll gates driven through, in order */
  tolls?: TollPass[];
  /**
   * driving: no route obeys every inferred one-way, so this one drives against a direction inferred from
   * the road layout (keep-right) that no vehicle has confirmed: where, and on which road. Directions
   * confirmed by transit vehicles are never broken; with no route that respects them there is no route.
   */
  againstLikelyOneWay?: { at: XY; road: string }[];
  /** tolls were to be avoided but no toll-free route exists */
  tollsUnavoidable?: boolean;
  /** driving: the ways on foot from a place on car-free streets to the car ('start') and from the car to one ('end'), in
   *  order; not part of `legs`, but in `dist` and `time`. `stop`: that place is the trip's stop of this number (1, 2, …) */
  walks?: { at: 'start' | 'end'; stop?: number; dist: number; time: number; coords: XY[]; /** the map has no way there */ straight?: boolean }[];
  /** asked for by car, but it is quicker to walk all the way than to and from the car: this is that walk */
  carFree?: boolean;
  /** highways were to be avoided: the metres of them this way still has */
  highwayLeft?: number;
  /** locals going the same way for at least half of it when the save was made: citizens on transit, vehicles when driving (sim/locals.ts) */
  locals?: number;
  /** traffic-aware driving: the same route's time without traffic, and the share of its driven length that has
   *  traffic data from the save (the rest keeps the time without traffic) */
  baseTime?: number;
  trafficShare?: number;
}

const WALK = 1.35, BIKE = 4.6; // m/s
/** a place farther than this from the road is walked to from the car, m */
const OFF_ROAD = 60;
const DRIVE_DEFAULT: Record<string, number> = { motorway: 100, motorway_link: 60, trunk: 80, primary: 60, secondary: 50, tertiary: 50, minor: 40, service: 20, track: 25 };
const LABEL: Record<string, string> = { motorway: 'highway', motorway_link: 'ramp', trunk: 'expressway', primary: 'main road', secondary: 'road', tertiary: 'road', minor: 'street', service: 'service road', track: 'gravel road', footway: 'path', trail: 'trail', pedestrian: 'pedestrian street' };

const len = (p: XY[]) => { let l = 0; for (let i = 1; i < p.length; i++) l += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return l; };

/** lane search states (Router.laneStates) */
interface LaneStates { base: number[]; mask: number[]; id: Map<number, number>; at: Uint8Array }
/** a made-up file can have so many that the memory is full; without them the router keeps to turn bans */
const LANE_STATES = 200_000;
type Way = Pick<Arrival, 'to' | 'via' | 'dir'>;

/**
 * Per stop of a line's lap, the station its vehicles end at from there, by name: where they next turn back. A line that
 * turns back at one end only (it skips stations one way, or runs round a loop at the other) has its other end at the
 * station farthest from that one. Nothing for a circular line, or where the last stop has no name or shares it
 * with the line's other end.
 */
export function headsigns(stops: { name?: string; at?: XY }[]): (string | undefined)[] {
  type S = (typeof stops)[number];
  const far = (a: S, b: S) => (a.at && b.at ? Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) : Infinity);
  // two stations of one name can be far apart; stops without a name are one place when they are across the street
  const same = (a: S, b: S) => (a.name || undefined) === (b.name || undefined) && far(a, b) < (a.name ? 400 : 120);
  const halts: S[] = [], of: number[] = []; // neighbouring platforms of one station are one halt
  for (const s of stops) { if (!halts.length || !same(halts[halts.length - 1], s)) halts.push(s); of.push(halts.length - 1); }
  let n = halts.length;
  if (n > 1 && same(halts[0], halts[n - 1])) { n--; for (let i = of.length - 1; of[i] === n; i--) of[i] = 0; }
  if (n < 2) return stops.map(() => undefined);
  const turns = halts.slice(0, n).map((_, i) => same(halts[(i + n - 1) % n], halts[(i + 1) % n]));
  const one = turns.indexOf(true);
  if (one < 0) return stops.map(() => undefined);
  if (one === turns.lastIndexOf(true)) {
    let end = -1, most = -1;
    for (let i = 0; i < n; i++) { const d = far(halts[one], halts[i]); if (i !== one && d < Infinity && d > most) { most = d; end = i; } }
    if (end >= 0) turns[end] = true;
  }
  // two ends of one name, far apart: the name doesn't tell which way
  const ends = new Map<string, S>(), twice = new Set<string>();
  halts.slice(0, n).forEach((h, i) => { if (!turns[i] || !h.name) return; const e = ends.get(h.name); if (!e) ends.set(h.name, h); else if (!same(e, h)) twice.add(h.name); });
  const to: (string | undefined)[] = [];
  for (let i = 2 * n - 1, next: string | undefined; i >= 0; i--) { to[i % n] = next === halts[i % n].name ? undefined : next; if (turns[i % n]) { const nm = halts[i % n].name; next = nm && !twice.has(nm) ? nm : undefined; } }
  return of.map((i) => to[i]);
}

/** likewise vehicles times stops (see LANE_STATES): see `arrivals` */
const ARRIVALS = 2_000_000, LOOKED = 50_000_000, AHEAD = 256;
const NO_LANES: LaneStates = { base: [], mask: [], id: new Map(), at: new Uint8Array(0) };

class Heap {
  k: number[] = []; v: number[] = [];
  push(key: number, val: number) {
    const { k, v } = this; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; }
  }
  pop(): [number, number] | null {
    const { k, v } = this; if (!k.length) return null;
    const top: [number, number] = [k[0], v[0]]; const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      k[0] = lk; v[0] = lv; let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < k.length && k[l] < k[m]) m = l; if (r < k.length && k[r] < k[m]) m = r; if (m === i) break; [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m; }
    }
    return top;
  }
}

export class Router {
  private nodeIdx = new Map<number, number>();
  /** the game's node id of each graph node */
  private nodeIds: number[] = [];
  /** traffic control a car meets entering a junction from a segment, by "segment:node" (a matched save; see sim/controls.ts) */
  private controls = new Map<string, ControlKind>();
  private pos: XY[] = [];
  private edges: Edge[] = [];
  private adj: number[][] = []; // node index → edge indices
  private lines: { id: number; name: string; color: string; mode: string; stops: number[]; hops: Hop[] }[] = [];
  /** stops of a closed station: lines run through without stopping (see setClosure) */
  private closedStops = new Set<number>();
  private stopWalk = new Map<number, Join[]>(); // stop node → where it joins the walking network (+ seconds to reach)
  /** a node of each small walking network that is the only one beside a stop: an airport's concourse, say. Only transit uses them */
  private islands: number[] = [];
  private stopPos = new Map<number, XY>();

  private booths = new Map<number, { name: string; unconfirmed: boolean; road: string }>();
  private avoidTolls = false;
  private avoidHighways = false;
  /** multi-part assets (stations, stadiums, malls…): their footprints, so a trip to one ends at its edge */
  private assets: { rings: XY[][]; box: [number, number, number, number] }[] = [];
  /** the asset footprints a route endpoint stands in, for the current search (walk/bike/transit only) */
  private ends = new Map<string, XY[][]>();
  /** driving: the road the user picked an end on (the segment drawn on top where they clicked), by end point */
  private picked = new Map<string, number>();
  /** driving on from an intermediate stop: the direction the car arrived in (a stop isn't a place to turn round in
   *  the road), or null for an ordinary start (see departsAlong) */
  private heading: XY | null = null;
  private edgeOfSeg = new Map<number, number>();

  constructor(private city: CityData, private stopNames: Map<number, string>, oneway?: OneWayResult, tolls?: TollData) {
    this.leftHand = !!(city.extras?.left ?? oneway?.left);
    for (const b of tolls?.booths ?? []) this.booths.set(b.id, { name: b.name, unconfirmed: !!b.unconfirmed, road: b.roads[0] ?? '' });
    const node = (id: number): number => {
      let i = this.nodeIdx.get(id);
      if (i === undefined) { const n = city.nodes.get(id); i = this.pos.length; this.nodeIdx.set(id, i); this.nodeIds.push(id); this.pos.push(n ? [n.x, n.z] : [0, 0]); this.adj.push([]); }
      return i;
    };
    const segById = new Map<number, CSeg>();
    for (const seg of city.segs) {
      segById.set(seg.id, seg);
      if (seg.pts.length < 2 || !city.nodes.has(seg.sn) || !city.nodes.has(seg.en)) continue;
      const st = city.segTypes.get(seg.name);
      const lanes = laneInfo(st);
      // on estimated lanes the prefab name is a guess: bridges, tunnels, posted limits and bike lanes come from the file only
      // (roads a matched save names have their real prefab, so those count as known)
      const guessed = !!city.extras?.caps.lanesEstimated && !city.extras.exactLanes?.has(seg.id);
      let acc = laneAccess(seg, st);
      // a guessed bike lane never lets bikes ride where the road itself doesn't (they push on paths, as without one)
      if (guessed && acc.bike && !(acc.drive && !st?.highway) && !/Bicycle|Bike/i.test(seg.icls)) acc = { ...acc, bike: false, bikeWalk: acc.walk };
      if (!acc.walk && !acc.drive && !acc.bike && !acc.bikeWalk) continue;
      const c0 = classify(seg, st, lanes);
      // class only names the edge in instructions and sets default speeds; access comes from lanes
      const c = c0.group === 'road' || c0.group === 'path' ? c0 : { ...c0, cls: acc.drive ? 'minor' : 'footway' };
      const pts: XY[] = seg.pts.map((p) => [p.x, p.z]);
      const both = guessed ? seg.icls : seg.name + ' ' + seg.icls;
      const e: Edge = {
        id: seg.id, a: node(seg.sn), b: node(seg.en), len: Math.max(1, len(pts)), pts, cls: c.cls, name: seg.customName, w: seg.width > 0 ? seg.width : 8,
        // estimated lanes (.vellummap) give a speed to drive at, never a posted limit to show
        speed: (lanes.speed > 0 && lanes.speed < 200 ? lanes.speed : DRIVE_DEFAULT[c.cls] ?? 30) / 3.6, limKnown: lanes.speed > 0 && lanes.speed < 200 && !guessed,
        bike: guessed ? /Bicycle|Bike/i.test(seg.icls) : lanes.bike || /Bicycle|Bike/i.test(seg.name), brunnel: /Tunnel/i.test(both) ? 'tunnel' : /Elevated|Bridge/i.test(both) ? 'bridge' : '',
        ...(guessed ? { guessed: true } : {}), acc, gate: tolls?.gateOf.get(seg.id) ?? 0, ow: oneway?.dir.get(seg.id) ?? 0, sure: !!oneway && oneway.source.get(seg.id) !== 'prior' && oneway.source.has(seg.id), confirmed: oneway?.source.get(seg.id) === 'transit' || oneway?.source.get(seg.id) === 'exact',
        hA: headRad(pts), hB: headRad([...pts].reverse()),
      };
      // a file that states each road's effective limit per direction (.cmm, TM:PE-aware) drives at that, as a matched save does
      const cs = city.extras?.carSpeed?.get(seg.id);
      if (cs && acc.drive) { const f = cs[0] ?? cs[1]!, b = cs[1] ?? cs[0]!; e.spd = [f, b]; e.speed = Math.max(f, b); e.limKnown = true; }
      const ei = this.edges.push(e) - 1;
      this.edgeOfSeg.set(seg.id, ei);
      this.adj[e.a].push(ei); this.adj[e.b].push(ei);
    }

    // transit lines: hop geometry between consecutive stops from the route segments
    const routeSegs = new Map<string, number[]>(), legs = new Set<string>();
    for (const s of city.segs) { if (s.path) routeSegs.set(s.sn + ',' + s.en, s.path); legs.add(s.sn + ',' + s.en); }
    for (const tr of city.transports) {
      const mode = modeOf(tr.type);
      if (tr.stops.length < 2 || mode === 'air' || mode === 'tour') continue; // guided walking tours are sightseeing, not transport
      // a line that isn't finished has no piece from its last stop to its first: nothing rides there
      const joined = tr.stops.some((a, i) => legs.has(a + ',' + tr.stops[(i + 1) % tr.stops.length]));
      const hops = tr.stops.map((a, i) => {
        const b = tr.stops[(i + 1) % tr.stops.length];
        const segs = (routeSegs.get(a + ',' + b) ?? []).filter((id, k, arr) => k === 0 || id !== arr[k - 1]).map((id) => segById.get(id)).filter((s): s is CSeg => !!s);
        const na = city.nodes.get(a), nb = city.nodes.get(b);
        const { pts, head, tail } = ride(segs, city.nodes, na, nb);
        const L = Math.max(30, len(pts));
        // hop time from its pieces; kept as a function so a save's speed rules can recompute it (applyRules)
        const timeOf = (limit?: PieceLimit) => {
          const pcs = this.pieces(segs, mode, na, nb, limit);
          if (pcs.length) { pcs[0].len = Math.max(1, pcs[0].len - head); const z = pcs[pcs.length - 1]; z.len = Math.max(1, z.len - tail); }
          return hopTime(pcs, mode) || L / 8;
        };
        const gap = joined && !legs.has(a + ',' + b);
        return { pts, len: L, time: timeOf(), segs: segs.map((q) => q.id), timeOf, ...(gap && { gap, x: true }) };
      });
      this.lines.push({ id: tr.id, name: tr.name, color: '#' + tr.color.map((v) => v.toString(16).padStart(2, '0')).join(''), mode, stops: tr.stops, hops });
      for (const sid of tr.stops) {
        const n = city.nodes.get(sid);
        if (!n || this.stopWalk.has(sid)) continue;
        this.stopPos.set(sid, [n.x, n.z]);
        let w: Join[] = this.joins([n.x, n.z], 'walk', 3, 160, false);
        if (!w.length) { w = this.joins([n.x, n.z], 'walk', 3, 160, false, () => true); if (w.length) this.islands.push(w[0].node); }
        // from the stop itself to the nearest path
        const gap = Math.min(...w.map((x) => x.snap?.d ?? 0)) / WALK;
        if (w.length) this.stopWalk.set(sid, w.map((x) => ({ ...x, extra: x.extra + gap })));
      }
    }
    const groups = new Map<number, XY[][]>();
    const head = buildingGroups(city.buildings);
    for (const b of city.buildings) {
      if (b.pts.length < 3) continue;
      const g = head.get(b.id) ?? b.id, ring = b.pts.map((p): XY => [p.x, p.z]);
      groups.set(g, [...(groups.get(g) ?? []), ring]);
    }
    for (const rings of groups.values()) {
      if (rings.length < 2) continue;
      const xs = rings.flat().map((p) => p[0]), zs = rings.flat().map((p) => p[1]);
      this.assets.push({ rings, box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] });
    }
  }

  /** Footprints of the multi-part asset standing at p (all its parts), or null. */
  private assetAt(p: XY): XY[][] | null {
    for (const a of this.assets) {
      if (p[0] < a.box[0] || p[0] > a.box[2] || p[1] < a.box[1] || p[1] > a.box[3]) continue;
      if (a.rings.some((r) => pointInRing(p, r))) return a.rings;
    }
    return null;
  }
  /** How far node position q is from endpoint p: to the edge of the asset p stands in, else straight. */
  private reach(p: XY, q: XY): number {
    const rings = this.ends.get(p[0] + ',' + p[1]);
    return rings ? Math.min(...rings.map((r) => distToRing(q, r))) : Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  /** Edges by 64 m cell, for finding the nearest path to a point. */
  private grid: Map<number, number[]> | null = null;
  private edgesNear(p: XY, r: number): number[] {
    const C = 64, key = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
    if (!this.grid) {
      this.grid = new Map();
      this.edges.forEach((e, ei) => {
        const xs = e.pts.map((q) => q[0]), zs = e.pts.map((q) => q[1]);
        for (let i = Math.floor(Math.min(...xs) / C); i <= Math.floor(Math.max(...xs) / C); i++) for (let j = Math.floor(Math.min(...zs) / C); j <= Math.floor(Math.max(...zs) / C); j++) {
          const k = key(i, j); const l = this.grid!.get(k); if (l) l.push(ei); else this.grid!.set(k, [ei]);
        }
      });
    }
    const out = new Set<number>();
    for (let i = Math.floor((p[0] - r) / C); i <= Math.floor((p[0] + r) / C); i++) for (let j = Math.floor((p[1] - r) / C); j <= Math.floor((p[1] + r) / C); j++) for (const ei of this.grid.get(key(i, j)) ?? []) out.add(ei);
    return [...out];
  }
  /**
   * Where a polyline comes closest to an asset's footprints (0 where it runs inside one). A path can run
   * alongside an asset for a while, so return the first and last points of that closest stretch: leaving
   * toward the start node steps off at `lo`, toward the end node at `hi`.
   */
  private nearestToAsset(pts: XY[], rings: XY[][]): { lo: ReturnType<typeof nearestOnLine>; hi: ReturnType<typeof nearestOnLine> } {
    const cand: ReturnType<typeof nearestOnLine>[] = [];
    let run = 0;
    pts.forEach((v, i) => {
      if (i) run += Math.hypot(v[0] - pts[i - 1][0], v[1] - pts[i - 1][1]);
      cand.push({ pt: v, d: Math.min(...rings.map((r) => distToRing(v, r))), along: run, i: Math.min(i, pts.length - 2) });
    });
    for (const r of rings) for (const q of r) { const h = nearestOnLine(q, pts); h.d = Math.min(h.d, ...rings.map((rr) => distToRing(h.pt, rr))); cand.push(h); }
    const dmin = Math.min(...cand.map((c) => c.d)), near = cand.filter((c) => c.d <= dmin + 2);
    const lo = near.reduce((a, b) => (b.along < a.along ? b : a)), hi = near.reduce((a, b) => (b.along > a.along ? b : a));
    return { lo: { ...lo, d: dmin }, hi: { ...hi, d: dmin } };
  }
  /** The stretch of an edge between two points on it, oriented from `h1` to `h2`. */
  private subLine(e: Edge, h1: { pt: XY; along: number; i: number }, h2: { pt: XY; along: number; i: number }): Edge {
    const fwd = h1.along <= h2.along, [x, y] = fwd ? [h1, h2] : [h2, h1];
    const raw: XY[] = [x.pt, ...e.pts.slice(x.i + 1, y.i + 1), y.pt];
    const pts = (fwd ? raw : [...raw].reverse()).filter((q, k, arr) => k === 0 || Math.hypot(q[0] - arr[k - 1][0], q[1] - arr[k - 1][1]) > 0.01);
    if (pts.length < 2) pts.push(pts[0]);
    return { ...e, pts, len: Math.abs(h2.along - h1.along), hA: headRad(pts), hB: headRad([...pts].reverse()) };
  }
  /** The edge from its nearest point to one end node, oriented point → node. */
  private partOf(e: Edge, hit: { pt: XY; along: number; i: number }, toB: boolean): Edge {
    const pts: XY[] = toB ? [hit.pt, ...e.pts.slice(hit.i + 1)] : [hit.pt, ...e.pts.slice(0, hit.i + 1).reverse()];
    const clean = pts.filter((q, k) => k === 0 || Math.hypot(q[0] - pts[k - 1][0], q[1] - pts[k - 1][1]) > 0.01);
    if (clean.length < 2) clean.push(clean[0]);
    return { ...e, pts: clean, len: toB ? Math.max(0, e.len - hit.along) : hit.along, hA: headRad(clean), hB: headRad([...clean].reverse()) };
  }
  /**
   * Where a point joins the network for walking, cycling and transit: the nearest point on each of the few
   * nearest usable edges, continuing along the edge to both of its nodes. Like Google, the route then meets
   * the path beside you rather than cutting straight to the nearest junction. For a point inside a
   * multi-part asset each edge is joined where it comes closest to the asset's footprint. Driving keeps
   * joining at nodes. `only`: the networks to look in, by their number; else those of real size.
   */
  private joins(p: XY, mode: Mode, k = 4, max = 450, fallback = true, only?: (net: number) => boolean): Join[] {
    if (mode === 'drive') return this.nearby(p, mode, k * 2, max, fallback);
    const { id, size } = this.comp(mode);
    const big = Math.min(40, Math.max(...size, 0));
    const rings = this.ends.get(p[0] + ',' + p[1]);
    let reachR = max;
    if (rings) { k = Math.max(k, 40); for (const r of rings) for (const q of r) reachR = Math.max(reachR, max + Math.hypot(q[0] - p[0], q[1] - p[1])); }
    const hits: { e: number; hit: ReturnType<typeof nearestOnLine>; hi?: ReturnType<typeof nearestOnLine>; tie: number }[] = [];
    for (const ei of this.edgesNear(p, reachR)) {
      const e = this.edges[ei];
      if (!this.allowed(e, mode) || id[e.a] < 0 || !(only ? only(id[e.a]) : size[id[e.a]] >= big)) continue;
      const two = rings ? this.nearestToAsset(e.pts, rings) : null, hit = two ? two.lo : nearestOnLine(p, e.pts);
      if (hit.d < max) hits.push({ e: ei, hit, hi: two?.hi, tie: rings ? Math.hypot(hit.pt[0] - p[0], hit.pt[1] - p[1]) : 0 });
    }
    hits.sort((a, b) => a.hit.d - b.hit.d || a.tie - b.tie);
    // nothing in reach (open country): the nearest path farther out, joined the same way
    if (!hits.length && only) return [];
    if (!hits.length) return fallback && max < 3000 ? this.joins(p, mode, k, 3000, fallback) : this.nearby(p, mode, k * 2, max, fallback);
    // Only paths about as near as the nearest one: reaching a farther one means crossing whatever lies
    // between in a straight line, so that extra distance costs double; it must never be cheaper than
    // walking round by the network (the old 64 m shortcut across a block to the next junction).
    const d0 = hits[0].hit.d, speed = WALK, best = new Map<number, Join>();
    // (around an asset the ground between its footprint and a path is usually its own forecourt, and its
    // sides face different streets, so paths up to 60 m out count, at walking cost)
    const slack = rings ? 60 : 30, over = rings ? 1 : 2;
    // A path on another, unconnected network farther out is never used instead: the export's separate
    // walking networks (areas reached only by highway) aren't joined by anything walkable, and in the game
    // nobody can walk between them either, so that walk is reported as impossible, not drawn straight across.
    const pick = hits.filter((h) => h.hit.d <= d0 + slack).slice(0, k);
    for (const { e: ei, hit: lo, hi } of pick) {
      const e = this.edges[ei], full = this.cost(e, mode);
      for (const toB of [false, true]) {
        const hit = toB && hi ? hi : lo, frac = e.len > 0 ? Math.min(1, hit.along / e.len) : 0;
        const node = toB ? e.b : e.a, extra = (over * (hit.d - d0)) / speed + full * (toB ? 1 - frac : frac);
        if ((best.get(node)?.extra ?? Infinity) > extra) best.set(node, { node, extra, part: this.partOf(e, hit, toB), snap: { e: ei, ...hit } });
      }
    }
    return [...best.values()];
  }
  /** Where a transit trip starts or ends: as for walking, and also the small network of a stop (`islands`) where that is
   *  at least about as near. Whatever is farther out costs double, as in `joins`. */
  private tripJoins(p: XY): Join[] {
    const far = this.joins(p, 'walk');
    if (!this.islands.length) return far;
    const { id } = this.comp('walk'), nets = new Set(this.islands.map((n) => id[n])), near = this.joins(p, 'walk', 4, 160, false, (n) => nets.has(n));
    const gap = (j: Join[]) => Math.min(...j.map((x) => x.snap?.d ?? Infinity)), a = gap(near), b = gap(far);
    if (a > b + 30) return far;
    if (b === Infinity) return near.length ? near : far;
    const d0 = Math.min(a, b), late = (j: Join[], d: number) => j.map((x) => ({ ...x, extra: x.extra + (2 * (d - d0)) / WALK }));
    return [...late(near, a), ...late(far, b)];
  }
  /** Where the drawn route ends: the place itself, or for an asset the point of its footprint nearest the path. */
  private endPoint(p: XY, from: XY): XY {
    const rings = this.ends.get(p[0] + ',' + p[1]);
    if (!rings) return p;
    let best = { pt: p, d: Infinity };
    for (const r of rings) { const h = nearestOnLine(from, [...r, r[0]]); if (h.d < best.d) best = h; }
    return best.pt;
  }
  /** Walking-type searches start/end at an asset's nearest edge; driving keeps the clicked point. */
  private withEnds<T>(mode: Mode, pts: XY[], run: () => T): T {
    if (mode !== 'drive') for (const p of pts) { const r = this.assetAt(p); if (r) this.ends.set(p[0] + ',' + p[1], r); }
    try { return run(); } finally { this.ends.clear(); }
  }

  /** Road/track pieces of one hop with their speed limits, and the junction + turn between pieces. */
  private pieces(segs: CSeg[], mode: string, a?: CNode, b?: CNode, override?: PieceLimit): Piece[] {
    const vType = modeParams(mode).vType;
    const out: Piece[] = [];
    const ways = along(segs, this.city.nodes, a, b);
    let prevPts: XY[] | null = null;
    segs.forEach((s, k) => {
      const pts = ways[k];
      const st = this.city.segTypes.get(s.name);
      const lanes = (st?.lanes ?? []).filter((l) => hasVehicle(l.vType, vType) || (vType === 'Car' && hasVehicle(l.vType, 'Tram')));
      const limit = override?.(s, vType) ?? Math.max(0, ...lanes.map((l) => l.speed)) * 50;
      if (prevPts && out.length) {
        // junction between the previous piece and this one
        const shared = [s.sn, s.en].find((n) => n === segs[k - 1].sn || n === segs[k - 1].en);
        const idx = shared !== undefined ? this.nodeIdx.get(shared) : undefined;
        let turn = ((headRad(pts) - (headRad([...prevPts].reverse()) + Math.PI)) * 180) / Math.PI;
        turn = ((turn % 360) + 540) % 360 - 180;
        out[out.length - 1].junction = { degree: idx === undefined ? 2 : this.driveDegree(idx), turn };
      }
      out.push({ len: len(pts), limit, highway: !!st?.highway });
      prevPts = pts;
    });
    return out;
  }

  private allowed(e: Edge, mode: Mode): boolean { return !e.x && this.built(e, mode); }
  /** the same whatever is closed for an analysis: what is kept (`comps`, `degree`) must not come from what a closure leaves */
  private built(e: Edge, mode: Mode): boolean {
    if (mode === 'drive') return e.acc.drive && !(this.restrictBan && e.noCar?.[0] && e.noCar[1]);
    if (mode === 'walk' || mode === 'transit') return e.acc.walk;
    return e.acc.bike || e.acc.bikeWalk;
  }
  private byId: Map<number, Edge> | null = null;
  /** Does this oriented piece run along its road's point order (start → end)? Trimmed and reversed pieces carry
   *  their own points, so measure against the whole road. Only per-direction values (TM:PE limits `spd`, traffic split
   *  `tfd`) need the answer. */
  private drivesForward(p: { ed: Edge; pts: XY[] }): boolean {
    if (!p.ed.spd && !(this.trafficDir && p.ed.tfd)) return true;
    this.byId ??= new Map(this.edges.map((e) => [e.id, e]));
    const whole = this.byId.get(p.ed.id)?.pts ?? p.ed.pts, a = whole[0], z = whole[whole.length - 1];
    if (Math.hypot(a[0] - z[0], a[1] - z[1]) > 0.5) return nearestOnLine(p.pts[p.pts.length - 1], whole).along >= nearestOnLine(p.pts[0], whole).along;
    // a loop starts and ends at one point: judge by the first step, the shorter way round
    const L = len(whole), d = nearestOnLine(p.pts[1], whole).along - nearestOnLine(p.pts[0], whole).along;
    return ((d % L) + L) % L < L / 2;
  }
  /** The moving speed cost() drives an edge at (m/s), without its fixed seconds per minor street. */
  private driveSpeed(e: Edge, fwd: boolean) {
    const v = e.spd ? e.spd[fwd ? 0 : 1] : e.speed;
    const tf = this.tfOf(e, fwd);
    return (v * (/^(motorway|motorway_link|trunk)$/.test(e.cls) ? 1 : 0.85)) / (this.trafficOn && tf ? tf : 1);
  }
  /** the edge's traffic factor in a direction (its segment's when it isn't split), or undefined without traffic */
  private tfOf(e: Edge, fwd?: boolean) { return this.trafficDir && fwd !== undefined && e.tfd ? e.tfd[fwd ? 0 : 1] : e.tf; }
  /** `fwd`: the direction driven, for TM:PE's per-direction limits and traffic; `tdir`: the direction for traffic only (searches
   *  that keep the road's own speed both ways but still drive one way along it) */
  private cost(e: Edge, mode: Mode, fwd?: boolean, tdir?: boolean): number {
    // cars rarely hold the posted limit in town (traffic, signals): 85% on ordinary streets, full speed on highways
    if (mode === 'drive') {
      const v = e.spd && fwd !== undefined ? e.spd[fwd ? 0 : 1] : e.speed;
      const t = e.len / (v * (/^(motorway|motorway_link|trunk)$/.test(e.cls) ? 1 : 0.85)) + (e.cls === 'minor' || e.cls === 'service' ? 2 : 0);
      const tf = this.tfOf(e, fwd ?? tdir);
      return this.trafficOn && tf ? t * tf : t;
    }
    if (mode === 'bike') return e.acc.bike ? (e.len / BIKE) * (e.bike ? 0.8 : 1) : e.len / WALK; // push the bike on footpaths
    return e.len / WALK;
  }

  private comps = new Map<Mode, { id: Int32Array; size: number[] }>();
  /** Connected components per mode, so points never snap onto an isolated scrap of path. */
  private comp(mode: Mode) {
    const m = mode === 'transit' ? 'walk' : mode;
    let c = this.comps.get(m);
    if (c) return c;
    const id = new Int32Array(this.pos.length).fill(-1), size: number[] = [];
    for (let s = 0; s < this.pos.length; s++) {
      if (id[s] >= 0 || !this.adj[s].some((ei) => this.built(this.edges[ei], m))) continue;
      const k = size.length; let n = 0; const stack = [s]; id[s] = k;
      while (stack.length) {
        const u = stack.pop()!; n++;
        for (const ei of this.adj[u]) { const e = this.edges[ei]; if (!this.built(e, m)) continue; const v = e.a === u ? e.b : e.a; if (id[v] < 0) { id[v] = k; stack.push(v); } }
      }
      size.push(n);
    }
    c = { id, size };
    this.comps.set(m, c);
    return c;
  }

  /** Nearest graph node usable by a mode, on a network of real size. */
  nearest(p: XY, mode: Mode, max = 600): number {
    const { id, size } = this.comp(mode);
    const big = Math.min(40, Math.max(...size, 0));
    let best = -1, bd = max;
    for (let i = 0; i < this.pos.length; i++) {
      if (id[i] < 0 || size[id[i]] < big) continue;
      const d = Math.hypot(this.pos[i][0] - p[0], this.pos[i][1] - p[1]);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  /** `fromSeg` / `toSeg`: the road segment drawn on top where the user set that end (a click on a road); used for
   *  driving when it is a motorway, ramp or highway (see highwayEnd), ignored otherwise */
  route(from: XY, to: XY, mode: Mode, opts: { avoidTolls?: boolean; avoidHighways?: boolean; rules?: boolean; fromSeg?: number; toSeg?: number; heading?: XY; /** one part of a trip through stops */ part?: boolean } = {}): Route[] {
    // driving on from a stop: leave in the direction the car arrived. Only if no route does (a dead end that can't be
    // left that way is handled by the U-turn rules at its end, so this is rare) does the stop allow any direction
    if (opts.heading && mode === 'drive' && !this.heading) {
      this.heading = opts.heading;
      let r: Route[];
      try { r = this.route(from, to, mode, { ...opts, heading: undefined }); } finally { this.heading = null; }
      return r.length ? r : this.route(from, to, mode, { ...opts, heading: undefined });
    }
    // the save's traffic rules apply by default once loaded; `rules: false` compares against the export alone
    if (opts.rules === false && this.rulesOn) {
      this.setRules(false);
      try { return this.route(from, to, mode, { ...opts, rules: undefined }); } finally { this.setRules(true); }
    }
    if (opts.fromSeg !== undefined) this.picked.set(from[0] + ',' + from[1], opts.fromSeg);
    if (opts.toSeg !== undefined) this.picked.set(to[0] + ',' + to[1], opts.toSeg);
    try {
      return this.withEnds(mode, [from, to], () => {
        if (mode === 'transit') return this.transit(from, to);
        this.avoidTolls = mode === 'drive' && !!opts.avoidTolls; this.avoidHighways = mode === 'drive' && !!opts.avoidHighways;
        let r: Route[];
        try { r = this.roadRoutes(from, to, mode); } finally { this.avoidTolls = this.avoidHighways = false; }
        if (mode === 'drive' && !opts.part && (this.closedToCars(from) || this.closedToCars(to))) { const w = this.roadRoutes(from, to, 'walk')[0]; if (w && !(w.time > r[0]?.time)) return [{ ...w, carFree: true }]; }
        return r;
      });
    } finally { this.picked.clear(); }
  }

  private roadRoutes(from: XY, to: XY, mode: Mode, S = this.joins(from, mode), T = this.joins(to, mode)): Route[] {
    if (!S.length || !T.length) return [];
    this.leftAt = null;
    this.feet.clear(); // (what is closed may have changed)
    const out: Route[] = [];
    const penalty = new Map<number, number>();
    this.arrivalLanes = null;
    // penalty method: re-search with already-used edges made more expensive, keeping only
    // candidates that are genuinely different (≤70% shared with every kept route) and not much slower
    for (let attempt = 0; attempt < 20 && out.length < 3; attempt++) {
      const found = mode === 'drive' ? this.driveRoute(from, to, penalty) : (() => { const p = this.dijkstra(S, T, mode, penalty); return p && { path: p, time: -1 }; })();
      if (!found) break;
      const path = found.path;
      const hits = 'sHit' in found && found.sHit && found.tHit ? { s: found.sHit, t: found.tHit } : null;
      let r: Route, access: { dist: number; time: number }, driven: Edge[];
      if (hits) {
        // driving joined part-way along roads: its own trimmed pieces, time and access to the joined points
        const parts = this.driveParts(path, hits.s, hits.t);
        r = this.partsRoute(parts, mode, from, to); driven = parts.map((x) => x.ed); // trimmed first and last roads
        const dist = this.reach(from, parts[0].pts[0]) + this.reach(to, parts[parts.length - 1].pts.at(-1)!);
        access = { dist, time: dist / 3 };
        const c = r.legs[0].coords, a = parts[0].pts[0], b = parts[parts.length - 1].pts.at(-1)!, ll = (pts: XY[]) => pts.map((q) => toLngLat(q[0], q[1]));
        // getting to the car and from it: along streets closed to cars, or straight where the map has no way there. Never drawn as driven
        const on = (h: DriveHit, p: XY, q: XY): { dist: number; time: number; pts: XY[]; straight?: true } | null => { const d = this.reach(p, q); return h.foot ?? (d > OFF_ROAD ? { dist: d, time: d / WALK, pts: [p], straight: true } : null); };
        const s = on(hits.s, from, a), t = on(hits.t, to, b);
        if (s || t) {
          const near = (d: number) => ({ dist: d, time: d / 3 }), x = s ?? near(this.reach(from, a)), y = t ?? near(this.reach(to, b));
          access = { dist: x.dist + y.dist, time: x.time + y.time };
          // the drive itself begins and ends on the road (its first and last points stay: `spans` and others count them)
          if (s) c[0] = c[1];
          if (t) c[c.length - 1] = c[c.length - 2];
          r.walks = [...(s ? [{ at: 'start' as const, dist: s.dist, time: s.time, coords: ll([...s.pts, a]), ...(s.straight && { straight: true }) }] : []), ...(t ? [{ at: 'end' as const, dist: t.dist, time: t.time, coords: ll([b, ...[...t.pts].reverse()]), ...(t.straight && { straight: true }) }] : [])];
        }
        r.time = found.time + 30;
      } else {
        r = this.roadRoute(path, mode, from, to, S, T); driven = path.map((q) => this.edges[q.e]);
        access = this.accessCost(path, from, to, mode, S, T);
        if (found.time >= 0) r.time = this.driveTime(path) + 30;
      }
      r.time += access.time; r.dist += access.dist; // getting from the clicked point to the road and back off it
      if (mode === 'drive' && this.trafficOn) {
        // the same route without traffic, for comparison (the reported time already excludes search-only penalties)
        this.trafficOn = false;
        try { r.baseTime = (hits ? this.driveTimeOn(path, hits.s, hits.t) : this.driveTime(path)) + 30 + access.time; } finally { this.trafficOn = true; }
        let known = 0, all = 0;
        for (const e of driven) { all += e.len; if (e.tf !== undefined) known += e.len; }
        r.trafficShare = all > 0 ? known / all : 0;
      }
      if ('bent' in found && found.bent) this.flagAgainst(r, path);
      // with the toll-free ways made dearer and dearer, a gate wins in the end: that is not what was asked for
      if (this.avoidTolls && r.tolls?.length && out.length && !out[0].tolls?.length) break;
      // (the same for highways, and for more of them where the best way can't do without)
      const highway = this.avoidHighways ? highwayMetres(driven) : 0;
      if (out.length && highway > (out[0] as any)._highway * 1.1) break;
      const used = new Set(path.map((p) => p.e));
      // a different set of graph edges can still draw the very same line (joins part-way along a road): that is a copy too
      const line = r.legs.map((l) => l.coords.map((c) => Math.round(c[0]) + ',' + Math.round(c[1])).join(' ')).join('|'); // to the metre
      const overlap = out.some((o) => { if ((o as any)._line === line) return true; const prev = (o as any)._edges as Set<number>; let sh = 0; for (const e of used) if (prev.has(e)) sh += this.edges[e].len; return sh / r.dist > 0.7; });
      if (!out.length) this.leftAt = hits && r.walks?.at(-1)?.at === 'end' ? hits.t.pt : null;
      if (!out.length) this.arrivalLanes = ('endLanes' in found && found.endLanes) || null;
      if (!overlap && (!out.length || r.time <= out[0].time * 1.5)) { (r as any)._edges = used; (r as any)._line = line; (r as any)._highway = highway; out.push(r); }
      // a near-copy means the penalty is too weak to leave a fast road (e.g. an expressway): escalate faster
      for (const e of used) penalty.set(e, (penalty.get(e) ?? 1) * (overlap ? 1.8 : 1.3));
    }
    for (const r of out) { delete (r as any)._edges; delete (r as any)._line; delete (r as any)._highway; }
    // both ends on one edge: walking straight along it beats going out to a junction and back
    if (mode !== 'drive') {
      let direct: Route | null = null;
      for (const a of S) for (const b of T) {
        if (!a.snap || !b.snap || a.snap.e !== b.snap.e || direct) continue;
        const piece = this.subLine(this.edges[a.snap.e], a.snap, b.snap);
        const r = this.partsRoute([{ ed: piece, pts: piece.pts }], mode, from, to);
        const acc = this.reach(from, piece.pts[0]) + this.reach(to, piece.pts[piece.pts.length - 1]);
        r.time += acc / WALK; r.dist += acc;
        direct = r;
      }
      if (direct && (!out.length || direct.time < out[0].time)) return [direct, ...out.filter((o) => o.time <= direct!.time * 1.5)].slice(0, 3);
    }
    return out;
  }

  /** Node Dijkstra from several start candidates to several target candidates (each with an access cost). */
  private dijkstra(starts: { node: number; extra: number }[] | number, targets: { node: number; extra: number }[] | number, mode: Mode, penalty: Map<number, number>) {
    const S = typeof starts === 'number' ? [{ node: starts, extra: 0 }] : starts;
    const T = new Map((typeof targets === 'number' ? [{ node: targets, extra: 0 }] : targets).map((x) => [x.node, x.extra]));
    const N = this.pos.length;
    const dist = new Float64Array(N).fill(Infinity), via = new Int32Array(N).fill(-1);
    const h = new Heap();
    for (const { node, extra } of S) if (extra < dist[node]) { dist[node] = extra; h.push(extra, node); }
    let t = -1, best = Infinity;
    for (let top = h.pop(); top; top = h.pop()) {
      const [d, u] = top;
      if (d > dist[u]) continue;
      if (d >= best) break;
      const te = T.get(u);
      if (te !== undefined && d + te < best) { best = d + te; t = u; }
      for (const ei of this.adj[u]) {
        const e = this.edges[ei];
        if (!this.allowed(e, mode)) continue;
        const v = e.a === u ? e.b : e.a;
        const nd = d + this.cost(e, mode) * (penalty.get(ei) ?? 1);
        if (nd < dist[v]) { dist[v] = nd; via[v] = ei; h.push(nd, v); }
      }
    }
    if (t < 0) return null;
    const path: { e: number; fwd: boolean }[] = [];
    for (let v = t; via[v] !== -1;) { const ei = via[v]; const e = this.edges[ei]; const fwd = e.b === v; path.push({ e: ei, fwd }); v = fwd ? e.a : e.b; }
    return Object.assign(path.reverse(), { end: t }); // `end`: the meeting node when start and end share one (empty path)
  }

  /** Distance/time between the chosen points and where the route joins and leaves the network. */
  private accessCost(path: { e: number; fwd: boolean }[], from: XY, to: XY, mode: Mode, S: Join[] = [], T: Join[] = []) {
    const [n0, n1] = this.pathEnds(path);
    if (n0 < 0) return { dist: 0, time: 0 };
    // to where the route meets the network: the point on the joined edge, else the node itself
    const a = S.find((x) => x.node === n0)?.part?.pts[0] ?? this.pos[n0], b = T.find((x) => x.node === n1)?.part?.pts[0] ?? this.pos[n1];
    const dist = this.reach(from, a) + this.reach(to, b);
    return { dist, time: dist / (mode === 'drive' ? 3 : WALK) };
  }
  /** First and last graph node of a path (the meeting node when it is empty), or -1. */
  private pathEnds(path: { e: number; fwd: boolean }[]): [number, number] {
    const end = (path as { end?: number }).end;
    if (!path.length) return end === undefined ? [-1, -1] : [end, end];
    const first = this.edges[path[0].e], last = this.edges[path[path.length - 1].e];
    return [path[0].fwd ? first.a : first.b, path[path.length - 1].fwd ? last.b : last.a];
  }
  /** The joined edge pieces at both ends of a path, oriented along the trip. */
  private joinParts(path: { e: number; fwd: boolean }[], S: Join[], T: Join[]) {
    const [n0, n1] = this.pathEnds(path);
    const s = S.find((x) => x.node === n0)?.part, t = T.find((x) => x.node === n1)?.part;
    const rev = (e: Edge): Edge => ({ ...e, pts: [...e.pts].reverse(), hA: e.hB, hB: e.hA });
    return { head: s && s.len > 0.5 ? [{ ed: s, pts: s.pts }] : [], tail: t && t.len > 0.5 ? [{ ed: rev(t), pts: [...t.pts].reverse() }] : [] };
  }

  // ------------------------------------------------------------ driving
  /** May a car drive this edge in this direction? Confident one-way rules are hard. */
  private relaxed = false; // last resort: confident one-ways become heavy penalties instead of bans
  /** Mark a last-resort route: where it drives against a likely one-way, with a warning step there. */
  private flagAgainst(r: Route, path: { e: number; fwd: boolean }[]) {
    const spots: { at: XY; road: string }[] = [];
    for (const { e: ei, fwd } of path) {
      const e = this.edges[ei];
      if (e.ow !== 0 && e.sure && (fwd ? 1 : -1) !== e.ow && !spots.some((x) => x.road === e.name && e.name)) spots.push({ at: toLngLat(...(fwd ? e.pts[0] : e.pts[e.pts.length - 1])), road: e.name });
    }
    if (!spots.length) return;
    r.againstLikelyOneWay = spots;
    const steps = r.legs[0].steps;
    for (const sp of [...spots].reverse()) {
      // after the step nearest to where it begins
      let k = 0, bd = Infinity;
      steps.forEach((st, i) => { const d = Math.hypot(st.at[0] - sp.at[0], st.at[1] - sp.at[1]); if (d < bd && st.maneuver !== 'arrive') { bd = d; k = i; } });
      steps.splice(k + 1, 0, { text: sp.road ? t('Drives against the likely one-way direction of {road} (not confirmed)', { road: sp.road }) : t('Drives against the likely one-way direction of this road (not confirmed)'), dist: 0, time: 0, at: sp.at, maneuver: 'warn' });
    }
  }
  /** Inferred one-ways are rules; the last-resort search may break a likely (keep-right) one, never a confirmed one. */
  private driveOk(e: Edge, fwd: boolean) { return this.allowed(e, 'drive') && !(this.restrictBan && e.noCar?.[fwd ? 0 : 1]) && !(e.ow !== 0 && e.sure && (fwd ? 1 : -1) !== e.ow && (!this.relaxed || e.confirmed)); }
  /** Time on the edge; against a likely-but-unproven one-way it is heavily penalised, never banned. */
  /** The fixed parts of driveCost (wrong-way penalty, 'Avoid tolls'): paid in full on any stretch of the edge. */
  private wrongWayFixed(e: Edge, fwd: boolean) { return (e.ow !== 0 && (fwd ? 1 : -1) !== e.ow ? (e.sure ? 600 : 90) : 0) + this.wrongShun(e, fwd) + (this.avoidTolls && e.gate ? GATE_SHUN : 0); }
  /** 'Avoid highways' is no reason to break a rule of the road */
  private wrongShun(e: Edge, fwd: boolean) { return this.avoidHighways && !this.timing && ((e.ow !== 0 && (fwd ? 1 : -1) !== e.ow) || e.noCar?.[fwd ? 0 : 1]) ? WRONG_SHUN : 0; }
  private driveCost(e: Edge, fwd: boolean) {
    let base = this.cost(e, 'drive', fwd) + (this.avoidTolls && e.gate ? GATE_SHUN : 0); // 'Avoid tolls': only the gates that can't be avoided remain
    // TM:PE vehicle restrictions below Strict: the restricted direction costs TM:PE's own factor while searching,
    // never in the reported time (see driveTime)
    if (!this.restrictBan && !this.timing && e.noCar?.[fwd ? 0 : 1]) base *= this.restrictFactor;
    // 'Avoid highways': only the highways that can't be done without remain
    const shun = (this.avoidHighways && !this.timing && HIGHWAY.has(e.cls) ? e.len * HIGHWAY_SHUN : 0) + this.wrongShun(e, fwd);
    if (this.timing !== 'trip' && e.ow !== 0 && (fwd ? 1 : -1) !== e.ow) {
      // the wrong-way penalty scales with the time without traffic, so traffic doesn't multiply it
      const tf = this.tfOf(e, fwd);
      const raw = this.trafficOn && tf ? base / tf : base;
      return base + shun + (e.sure ? raw * 29 + 600 : raw * 5 + 90); // `sure` only reachable when relaxed
    }
    return base + shun;
  }
  private degree = new Map<number, number>();
  private driveDegree(v: number) {
    let d = this.degree.get(v);
    if (d === undefined) { d = this.adj[v].filter((ei) => this.built(this.edges[ei], 'drive')).length; this.degree.set(v, d); }
    return d;
  }
  /** search states: two per edge (2 * edge + 1 when driven b→a), then the lane states (see laneStates) */
  private nStates() { return 2 * this.edges.length + this.lane.base.length; }
  /** the directed edge (2 * edge + direction) of a search state */
  private stBase(st: number) { const E2 = 2 * this.edges.length; return st < E2 ? st : this.lane.base[st - E2]; }
  /** the lane state of directed edge `ns` with lanes `mask`, or the plain directed edge where no search can reach it */
  private laneState(ns: number, mask: number) { return this.lane.id.get(ns * 2147483648 + mask) ?? ns; }
  /**
   * The lane states a search can reach: wherever a lane connection leaves a car in some lanes only (laneMoves), the
   * directed edge it drives on next with those lanes, and on along the moves those lanes lead to.
   */
  private laneStates(moves: Map<number, Map<number, LaneMove>>): LaneStates {
    if (!moves.size) return NO_LANES;
    const out: LaneStates = { base: [], mask: [], id: new Map(), at: new Uint8Array(this.pos.length) };
    const queue: number[] = [];
    const reach = (from: Edge, v: number, mask: number) => {
      for (const m of moves.get(from.id * 1048576 + v)?.values() ?? []) {
        const next = laneStep(m, mask), ei = this.edgeOfSeg.get(m.to);
        if (next <= 0 || ei === undefined) continue;
        const e = this.edges[ei];
        if (e.a === e.b || (e.a !== v && e.b !== v)) continue;
        const ns = 2 * ei + (e.a === v ? 0 : 1), key = ns * 2147483648 + next;
        if (out.id.has(key)) continue;
        out.id.set(key, 2 * this.edges.length + out.base.length);
        out.base.push(ns); out.mask.push(next); queue.push(out.base.length - 1);
      }
    };
    for (const k of moves.keys()) { const v = k % 1048576; out.at[v] = 1; reach(this.edges[this.edgeOfSeg.get(Math.floor(k / 1048576))!], v, -1); }
    while (queue.length) {
      if (out.base.length > LANE_STATES) return NO_LANES;
      const i = queue.pop()!, ns = out.base[i], e = this.edges[ns >> 1];
      reach(e, ns & 1 ? e.a : e.b, out.mask[i]);
    }
    return out;
  }
  /**
   * The state after turning from state `st` (on inE, at node v) onto edge `ei` in direction `fwd`: the directed edge,
   * or a lane state where a lane connection leaves the car in some of its lanes only; -1 where no lane the car can be in
   * leads there. The turn out of a trip's first road (`first`) starts in any lane, as TM:PE's start lanes do.
   */
  private laneNext(st: number, inE: Edge, v: number, ei: number, fwd: boolean, first: boolean) {
    const ns = 2 * ei + (fwd ? 0 : 1);
    if (first || !this.lane.at[v]) return ns;
    const m = this.laneMoves.get(inE.id * 1048576 + v)?.get(this.edges[ei].id);
    if (!m) return ns;
    const E2 = 2 * this.edges.length, next = laneStep(m, st < E2 ? -1 : this.lane.mask[st - E2]);
    return next === -1 ? -1 : next === 0 ? ns : this.laneState(ns, next);
  }
  /** a search state's lanes, for carrying them on from a stop: null when the car may be in any lane */
  private lanesOf(st: number) {
    const E2 = 2 * this.edges.length;
    if (st < E2) return null;
    const b = this.lane.base[st - E2];
    return { e: b >> 1, fwd: !(b & 1), mask: this.lane.mask[st - E2] };
  }
  /** cars drive on the left; and what the rules of a save in use say */
  private leftHand = false;
  private leftRule = false;
  /** Seconds lost at a junction: waiting at crossroads, and turning (right < left < U-turn; on the left the other way round). */
  /** `first`: the turn out of a trip's first road, where TM:PE relaxes lane arrows (CustomPathFind start lanes) */
  private turnCost(inE: Edge, inFwd: boolean, outE: Edge, outFwd: boolean, v: number, first = false) {
    const deg = this.driveDegree(v);
    const uturn = inE === outE;
    if (uturn && this.uturnBan.size && this.uturnBan.has(inE.id + ':' + v)) return Infinity; // a save's rule: no U-turn here
    if (!uturn && !first && this.turnBan.get(v)?.has(inE.id * 65536 + outE.id)) return Infinity; // a save's lane arrows / connections
    if (deg <= 2) return uturn ? (deg === 1 ? 25 : 600) : 0;
    const arrive = (inFwd ? inE.hB : inE.hA) + Math.PI, depart = outFwd ? outE.hA : outE.hB;
    let d = ((depart - arrive) * 180) / Math.PI;
    d = ((d % 360) + 540) % 360 - 180; // + = left (counter-clockwise)
    const ad = Math.abs(d);
    return 3 + (uturn || ad >= 150 ? 45 : ad < 30 ? 0 : d < 0 !== (this.leftHand || (this.rulesOn && this.leftRule)) ? 4 : 10);
  }
  /** Dijkstra over directed edges, so turns and one-way rules can be charged at each junction. */
  /** Like Google: try the few nearest usable roads at each end, paying for the distance to reach them. */
  private driveRoute(from: XY, to: XY, penalty: Map<number, number>): { path: { e: number; fwd: boolean }[]; time: number; sHit?: DriveHit; tHit?: DriveHit; bent?: boolean; endLanes?: Router['arrivalLanes'] } | null {
    // Join the nearest roads where they pass and follow them, one-ways and all, like Google: driving round
    // the block is the real way. Only if that finds no legal route (a point between motorway carriageways)
    // do the nearby junctions become options too, charged double for the straight distance beyond the road.
    // (after a stop that was walked to, the car is where it was left)
    const ends = (p: XY, roadsOnly: boolean): DriveHit[] => {
      const all = joins(p, roadsOnly), at = p === from ? this.parked : null, there = at ? all.filter((h) => Math.hypot(h.pt[0] - at[0], h.pt[1] - at[1]) < 1) : [];
      return there.length ? there : all;
    };
    const joins = (p: XY, roadsOnly: boolean): DriveHit[] => {
      // an end set on a motorway, ramp or highway itself starts or ends on that road, in the directions it may be
      // driven, and nowhere else: no nearby road or junction stands in for it (with no legal route, there is none)
      const on = this.highwayEnd(p);
      if (on.length) return on;
      const feet = this.footEnds(p);
      if (feet) return feet;
      const hits = this.driveHits(p), d0 = hits[0]?.d ?? Infinity;
      if (roadsOnly && hits.length) return hits; // (an end with no road in reach always uses junctions)
      // a junction as a point at the end of each road meeting there, so every way in and out is open
      const nodes = this.nearby(p, 'drive').flatMap(({ node }) => this.adj[node].filter((x) => this.allowed(this.edges[x], 'drive')).map((ei) => {
        const e = this.edges[ei], atA = e.a === node, d = this.reach(p, this.pos[node]);
        return { e: ei, pt: this.pos[node], d, along: atA ? 0 : e.len, i: atA ? 0 : Math.max(0, e.pts.length - 2), frac: atA ? 0 : 1, extra: 0, node: true };
      }));
      // roads and junctions compete on the same footing: distance beyond the nearest of them costs double (a road
      // hit's own extra only counts distance beyond the nearest road, which may be far behind a closer junction)
      const base = Math.min(d0, ...nodes.map((n) => n.d)), beyond = (d: number) => (2 * Math.max(0, d - base)) / 3;
      return [...(base < d0 ? hits.map((h) => ({ ...h, extra: Math.max(h.extra, beyond(h.d)) })) : hits), ...nodes.map((n) => ({ ...n, extra: beyond(n.d) }))];
    };
    const SR = ends(from, true), TR = ends(to, true);
    const onRoads = SR.length && TR.length ? this.driveSearchOn(SR, TR, penalty) : null;
    /** how much of what is to be avoided a way has: any gate first, then metres of highway */
    const unwanted = (x: { path: { e: number }[] }) => { const on = x.path.map((q) => this.edges[q.e]); return (this.avoidTolls && on.some((e) => e.gate) ? GATE_SHUN : 0) + (this.avoidHighways ? highwayMetres(on) : 0); };
    const SH = ends(from, false), TH = ends(to, false);
    if (onRoads) {
      // avoiding tolls or highways: if the road joins only lead through one, a nearby junction may not
      const bad = unwanted(onRoads);
      if (bad) { const [S, T] = this.avoidHighways ? [this.besideOnly(SH), this.besideOnly(TH)] : this.stopOkEnds(from, to, SH, TH); const alt = S.length && T.length ? this.driveSearchOn(S, T, penalty) : null; if (alt && unwanted(alt) < bad) return alt; }
      return onRoads;
    }
    if (!SH.length || !TH.length) return null;
    // an end on a motorway, ramp or highway (highwayEnd) keeps only the road under it (ends() returns nothing else for
    // it). The other end may still use nearby junctions as usual, but only where an ordinary road meets (a car can't
    // stop at a node on a motorway or ramp alone: that would be a jump across to it); and no route drives a likely
    // one-way backwards from or to it
    const onHighway = this.highwayEnd(from).length > 0 || this.highwayEnd(to).length > 0;
    const [S, T] = this.stopOkEnds(from, to, SH, TH);
    const r = this.driveSearchOn(S, T, penalty);
    if (r || onHighway) return r;
    // no route obeys every inferred one-way: as a last resort a likely (keep-right) direction may be driven
    // against, heavily penalised and flagged; a direction confirmed by vehicles never is (then: no route)
    this.relaxed = true;
    try { const b = this.driveSearchOn(SH, TH, penalty); return b ? { ...b, bent: true } : null; } finally { this.relaxed = false; }
  }
  /** the joins without junctions farther out than the nearest road (the slack of driveHits), and without those on a motorway
   *  or ramp alone: a way round starts where the trip does, not across a river from it */
  private besideOnly(H: DriveHit[]) {
    const d0 = Math.min(...H.filter((h) => !h.node).map((h) => h.d));
    return H.filter((h) => !h.node || (h.d <= d0 + 30 && this.onStreet(h)));
  }
  private onStreet(h: DriveHit) { return this.adj[this.edges[h.e][h.frac ? 'b' : 'a']].some((ei) => this.allowed(this.edges[ei], 'drive') && !HIGHWAY.has(this.edges[ei].cls)); }
  /** With an end on a motorway, ramp or highway, the other end's junction stand-ins only where an ordinary road meets
   *  (a car can't stop at a node on a motorway or ramp alone); otherwise the joins unchanged */
  private stopOkEnds(from: XY, to: XY, SH: DriveHit[], TH: DriveHit[]): [DriveHit[], DriveHit[]] {
    if (!this.highwayEnd(from).length && !this.highwayEnd(to).length) return [SH, TH];
    const ok = (h: DriveHit) => !h.node || this.onStreet(h);
    return [SH.filter(ok), TH.filter(ok)];
  }
  /**
   * The road under an end the user put on a motorway, ramp or highway (issue #16): such a road is otherwise never
   * joined while any ordinary road is within 3 km (driveHits), so the route started on a road beside or under it.
   *  - picked: the user clicked a road; the segment drawn on top there (the map's own pick) is that road;
   *  - otherwise (a dragged pin, a typed point): the point lies on a carriageway (within half its width plus 2 m).
   *    Where carriageways overlap at different levels, only those drawn on top count (bridge over ground over tunnel),
   *    as a click there would pick.
   * Only when that road is a motorway, ramp or highway; anything else keeps the usual joins (driveHits).
   */
  private highwayEnd(p: XY): DriveHit[] {
    const { id, size } = this.comp('drive');
    const big = Math.min(40, Math.max(...size, 0));
    const usable = (e: Edge) => this.allowed(e, 'drive') && id[e.a] >= 0 && size[id[e.a]] >= big;
    const hitOn = (ei: number): DriveHit => { const e = this.edges[ei], h = nearestOnLine(p, e.pts); return { e: ei, ...h, frac: e.len > 0 ? Math.min(1, h.along / e.len) : 0, extra: 0 }; };
    const pick = this.picked.get(p[0] + ',' + p[1]);
    if (pick !== undefined) {
      const ei = this.edgeOfSeg.get(pick), e = ei === undefined ? null : this.edges[ei];
      return e && HIGHWAY.has(e.cls) && usable(e) && nearestOnLine(p, e.pts).d <= 200 ? [hitOn(ei!)] : []; // (a click at low zoom may land metres off the centreline)
    }
    const on = this.edgesNear(p, 60).filter((ei) => { const e = this.edges[ei]; return usable(e) && nearestOnLine(p, e.pts).d <= e.w / 2 + 2; });
    const level = (ei: number) => (this.edges[ei].brunnel === 'bridge' ? 2 : this.edges[ei].brunnel === 'tunnel' ? 0 : 1);
    const top = Math.max(-1, ...on.map(level)), shown = on.filter((ei) => level(ei) === top);
    return shown.some((ei) => HIGHWAY.has(this.edges[ei].cls)) ? shown.map(hitOn) : [];
  }
  /**
   * The drivable roads a point can join: the nearest point on each of the few nearest roads a car may use
   * (lane access; big connected network only), as for walking: only roads nearly as close as the nearest,
   * the extra distance at double cost. Inside a multi-part asset, measured from its footprint. A trip can't
   * begin or end part-way along a motorway, ramp or highway (no access there), so those only count when no
   * other road is in reach.
   */
  private driveHits(p: XY, k = 4, max = 450): DriveHit[] {
    // nothing drivable in reach (a point in open country): the nearest road farther out, still a road
    // rather than a single junction that may sit on a motorway carriageway
    // order of preference: an ordinary road in reach; one farther out; only then a motorway/highway
    const near = this.driveHitsWithin(p, k, max, false);
    if (near.length) return near;
    const far = this.driveHitsWithin(p, k, 3000, false);
    return far.length ? far : this.driveHitsWithin(p, k, max, true);
  }
  private driveHitsWithin(p: XY, k: number, max: number, highways: boolean): DriveHit[] {
    const { id, size } = this.comp('drive');
    const big = Math.min(40, Math.max(...size, 0));
    const rings = this.ends.get(p[0] + ',' + p[1]);
    let reachR = max;
    if (rings) for (const r of rings) for (const q of r) reachR = Math.max(reachR, max + Math.hypot(q[0] - p[0], q[1] - p[1]));
    const hits: DriveHit[] = [];
    for (const ei of this.edgesNear(p, reachR)) {
      const e = this.edges[ei];
      if (!this.allowed(e, 'drive') || id[e.a] < 0 || size[id[e.a]] < big) continue;
      const hit = rings ? this.nearestToAsset(e.pts, rings).lo : nearestOnLine(p, e.pts);
      if (hit.d < max) hits.push({ e: ei, ...hit, frac: e.len > 0 ? Math.min(1, hit.along / e.len) : 0, extra: 0 });
    }
    hits.sort((a, b) => a.d - b.d);
    if (!highways) hits.splice(0, hits.length, ...hits.filter((h) => !HIGHWAY.has(this.edges[h.e].cls)));
    if (!hits.length) return [];
    const d0 = hits[0].d, slack = rings ? 60 : 30, over = rings ? 1 : 2;
    return hits.filter((h) => h.d <= d0 + slack).slice(0, rings ? 12 : k).map((h) => ({ ...h, extra: (over * (h.d - d0)) / 3 }));
  }
  /**
   * Directed-edge Dijkstra (turn costs, one-way rules) that starts and ends part-way along a road: from the
   * joined point a car may only head the ways the road allows (a confident one-way only forward), and it
   * arrives once it reaches the target point in an allowed direction.
   */
  private driveSearchOn(SH: DriveHit[], TH: DriveHit[], penalty: Map<number, number>) {
    const NS = this.nStates();
    const dist = new Float64Array(NS).fill(Infinity), prev = new Int32Array(NS).fill(-1), seedOf = new Int32Array(NS).fill(-1);
    const h = new Heap();
    const endNode = (st: number) => { const b = this.stBase(st), e = this.edges[b >> 1]; return b & 1 ? e.a : e.b; };
    const cost = (ei: number, fwd: boolean) => this.driveCost(this.edges[ei], fwd) * (penalty.get(ei) ?? 1);
    // part of an edge: its time scales with the distance, but a wrong-way penalty is paid in full however
    // short the stretch (else bending a one-way at the very start or end would look nearly free)
    const part = (ei: number, fwd: boolean, frac: number) => { const fixed = this.wrongWayFixed(this.edges[ei], fwd); return (cost(ei, fwd) - fixed) * frac + fixed; };
    const targets = new Map<number, DriveHit[]>();
    for (const t of TH) targets.set(t.e, [...(targets.get(t.e) ?? []), t]);
    let best = Infinity, goal: { st: number; from: number; t: DriveHit; s?: DriveHit } | null = null;
    // the part of an edge state's cost from its start to the target point
    const arrive = (st: number, t: DriveHit) => (this.stBase(st) & 1 ? 1 - t.frac : t.frac);
    SH.forEach((s, si) => {
      const e = this.edges[s.e];
      for (const fwd of [true, false]) {
        if (!this.driveOk(e, fwd)) continue;
        if (this.heading && !this.departsAlong(s, fwd)) continue; // leaving a stop: no turning round in the road
        // leaving a stop on the road it arrived by, in the lanes it arrived in
        const dl = this.heading ? this.departLanes : null;
        const st = dl && dl.e === s.e && dl.fwd === fwd ? this.laneState(2 * s.e + (fwd ? 0 : 1), dl.mask) : 2 * s.e + (fwd ? 0 : 1), c = s.extra + part(s.e, fwd, fwd ? 1 - s.frac : s.frac);
        if (c < dist[st]) { dist[st] = c; prev[st] = -1; seedOf[st] = si; h.push(c, st); }
        // the target further along the same road, in this direction
        for (const t of targets.get(s.e) ?? []) {
          if (fwd ? t.frac < s.frac : t.frac > s.frac) continue;
          const g = s.extra + t.extra + part(s.e, fwd, Math.abs(t.frac - s.frac));
          if (g < best) { best = g; goal = { st, from: -2, t, s }; }
        }
      }
    });
    for (let top = h.pop(); top; top = h.pop()) {
      const [d, st] = top;
      if (d > dist[st]) continue;
      if (d >= best) break;
      const sb = this.stBase(st), v = endNode(st), inE = this.edges[sb >> 1], inFwd = !(sb & 1);
      for (const ei of this.adj[v]) {
        const e = this.edges[ei];
        for (const fwd of [true, false]) {
          if ((fwd ? e.a : e.b) !== v || !this.driveOk(e, fwd)) continue;
          // the turn out of a trip's first road starts in any lane (TM:PE start lanes); driving on from a stop it doesn't
          const first = prev[st] === -1 && !this.heading;
          const ns = this.laneNext(st, inE, v, ei, fwd, first);
          if (ns < 0) continue; // no lane the car can be in turns there (TM:PE lane connections)
          const turn = this.turnCost(inE, inFwd, e, fwd, v, first);
          for (const t of targets.get(ei) ?? []) {
            const g = d + turn + part(ei, fwd, arrive(ns, t)) + t.extra;
            if (g < best) { best = g; goal = { st: ns, from: st, t }; }
          }
          const nd = d + turn + cost(ei, fwd);
          if (nd < dist[ns]) { dist[ns] = nd; prev[ns] = st; seedOf[ns] = seedOf[st]; h.push(nd, ns); }
        }
      }
    }
    if (!goal) return null;
    const path: { e: number; fwd: boolean }[] = [];
    if (goal.from !== -2) for (let st = goal.from; st !== -1; st = prev[st]) { const b = this.stBase(st); path.push({ e: b >> 1, fwd: !(b & 1) }); }
    path.reverse();
    const gb = this.stBase(goal.st);
    path.push({ e: gb >> 1, fwd: !(gb & 1) });
    const sHit = goal.s ?? SH[seedOf[goal.from]];
    return { path, time: this.driveTimeOn(path, sHit, goal.t), sHit, tHit: goal.t, endLanes: this.lanesOf(goal.st) };
  }
  /**
   * Leaving an intermediate stop along edge `s.e` in direction `fwd` keeps to the direction the car arrived in: part-way
   * along a road only straight on (no turning round in the road), from a junction any way but back (the turn rules
   * there are those of an ordinary start, so a real U-turn at a junction is still judged by the router's U-turn rules
   * on the next leg's first turn).
   */
  private departsAlong(s: DriveHit, fwd: boolean): boolean {
    const h = this.heading!, e = this.edges[s.e], n = e.pts.length;
    const i = Math.min(Math.max(0, s.node ? (s.frac ? n - 2 : 0) : s.i), n - 2);
    const a = e.pts[i], b = e.pts[i + 1];
    const dx = (b[0] - a[0]) * (fwd ? 1 : -1), dz = (b[1] - a[1]) * (fwd ? 1 : -1);
    const l1 = Math.hypot(dx, dz), l2 = Math.hypot(h[0], h[1]);
    if (!l1 || !l2) return true;
    const cos = (dx * h[0] + dz * h[1]) / (l1 * l2);
    return s.node ? cos > -0.7 : cos > 0;
  }
  /**
   * A trip through stops (`points`: start, stops…, destination; up to 10). Each leg is the best route between two
   * neighbouring points; driving on from a stop keeps the direction the car arrived in (see route / departsAlong). The
   * legs are joined into one route with one leg, so everything that reads a route (directions, the navigation
   * simulation, tolls, traffic) works unchanged; an "Arrive at stop n" step marks each stop. Alternatives are only
   * offered without stops, and transit has no stops: both return what route() does for two points, or nothing.
   */
  routeVia(points: XY[], mode: Mode, opts: { avoidTolls?: boolean; avoidHighways?: boolean; rules?: boolean; segs?: (number | undefined)[]; labels?: string[] } = {}): Route[] {
    const segs = opts.segs ?? [];
    if (points.length < 2 || points.length > 10) return [];
    if (points.length === 2) return this.route(points[0], points[1], mode, { avoidTolls: opts.avoidTolls, avoidHighways: opts.avoidHighways, rules: opts.rules, fromSeg: segs[0], toSeg: segs[1] });
    if (mode === 'transit') return [];
    const parts: Route[] = [];
    let heading: XY | undefined, lanes: Router['departLanes'] = null;
    for (let i = 0; i + 1 < points.length; i++) {
      // driving on from a stop also keeps the lanes the car arrived in (TM:PE lane connections)
      this.departLanes = lanes;
      this.parked = i && mode === 'drive' ? this.leftAt : null;
      let r: Route | undefined;
      try { r = this.route(points[i], points[i + 1], mode, { avoidTolls: opts.avoidTolls, avoidHighways: opts.avoidHighways, rules: opts.rules, fromSeg: segs[i], toSeg: segs[i + 1], heading, part: true })[0]; } finally { this.departLanes = null; this.parked = null; }
      if (!r) return [];
      parts.push(r);
      heading = mode === 'drive' ? arrivalHeading(r) : undefined;
      lanes = mode === 'drive' ? this.arrivalLanes : null;
    }
    return [joinRoutes(parts, opts.labels ?? [])];
  }

  /** Travel time of a path that starts and ends part-way along its first and last roads. */
  private driveTimeOn(path: { e: number; fwd: boolean }[], s: DriveHit, t: DriveHit) {
    const avoid = this.avoidTolls; this.avoidTolls = false; this.timing = 'trip'; // reported time: no search-only penalties
    try {
      const c = (p: { e: number; fwd: boolean }) => this.driveCost(this.edges[p.e], p.fwd);
      const first = path[0], last = path[path.length - 1];
      if (path.length === 1) return c(first) * Math.abs(t.frac - s.frac);
      const skipped = (1 - (first.fwd ? 1 - s.frac : s.frac)) * c(first) + (1 - (last.fwd ? t.frac : 1 - t.frac)) * c(last);
      return this.driveTimeRaw(path) - skipped;
    } finally { this.avoidTolls = avoid; this.timing = false; }
  }
  private feet = new Map<string, DriveHit[] | null>();
  /** driving on from a stop reached on foot: where the car waits (see routeVia); `leftAt`: where the last route left it */
  private parked: XY | null = null;
  private leftAt: XY | null = null;
  /** the streets or paths closed to cars that a place is on, with the nearest road farther off (`road`: how far) */
  private closedToCars(p: XY): { J: Join[]; road: number } | null {
    const J = this.joins(p, 'walk', 4, 450, false).filter((j) => j.snap && j.part);
    if (!J.length) return null;
    const near = J.reduce((a, b) => (b.snap!.d < a.snap!.d ? b : a)).snap!, road = this.driveHits(p)[0]?.d ?? Infinity;
    return this.built(this.edges[near.e], 'drive') || road <= near.d + 40 ? null : { J, road };
  }
  private nodeAt(h: DriveHit) { return this.edges[h.e][h.frac ? 'b' : 'a']; }
  /**
   * For a place on streets or paths closed to cars, with the nearest road farther off: the junctions where a car can wait,
   * reached on foot along those streets rather than straight through the houses. Null anywhere else, or when no way on
   * foot leads to a road without going far round.
   */
  private footEnds(p: XY): DriveHit[] | null {
    const key = p[0] + ',' + p[1], had = this.feet.get(key);
    if (had !== undefined) return had;
    const find = (): DriveHit[] | null => {
      const at0 = this.closedToCars(p);
      if (!at0) return null;
      const { J, road } = at0;
      const { id, size } = this.comp('drive'), big = Math.min(40, Math.max(...size, 0));
      const time = new Map<number, number>(), from = new Map<number, { e: number; n: number }>(), h = new Heap(), out: DriveHit[] = [];
      for (const j of J) if (j.extra < (time.get(j.node) ?? Infinity)) { time.set(j.node, j.extra); h.push(j.extra, j.node); }
      let first = Infinity;
      for (let top = h.pop(); top && out.length < 12 && top[0] <= first + 300; top = h.pop()) {
        const [d, n] = top;
        if (d > time.get(n)!) continue;
        const roads = id[n] >= 0 && size[id[n]] >= big ? this.adj[n].filter((x) => this.allowed(this.edges[x], 'drive') && !HIGHWAY.has(this.edges[x].cls)) : [];
        if (roads.length) {
          const way: XY[][] = [];
          let at = n;
          for (let b = from.get(at); b; b = from.get(at)) { const e = this.edges[b.e]; way.unshift(e.a === b.n ? e.pts : [...e.pts].reverse()); at = b.n; }
          const pts = [p, ...J.find((j) => j.node === at && j.extra === time.get(at))!.part!.pts, ...way.flat()], dist = len(pts), foot = { dist, time: dist / WALK, pts };
          // a path beside a road that it meets only far away: one gets out of the car there and crosses over, as before
          if (!out.length && road < 100 && dist > 4 * road) return null;
          first = Math.min(first, d);
          for (const x of roads) { const e = this.edges[x], atA = e.a === n; out.push({ e: x, pt: this.pos[n], d: dist, along: atA ? 0 : e.len, i: atA ? 0 : Math.max(0, e.pts.length - 2), frac: atA ? 0 : 1, extra: foot.time, node: true, foot }); }
        }
        for (const x of this.adj[n]) {
          const e = this.edges[x], to = e.a === n ? e.b : e.a, nd = d + e.len / WALK;
          if (this.allowed(e, 'walk') && nd < (time.get(to) ?? Infinity)) { time.set(to, nd); from.set(to, { e: x, n }); h.push(nd, to); }
        }
      }
      return out.length ? out : null;
    };
    const r = find();
    this.feet.set(key, r);
    return r;
  }
  /** Drawn pieces of a drive path joined part-way along its first and last roads. */
  private driveParts(path: { e: number; fwd: boolean }[], s: DriveHit, t: DriveHit): { ed: Edge; pts: XY[] }[] {
    const rev = (e: Edge): Edge => ({ ...e, pts: [...e.pts].reverse(), hA: e.hB, hB: e.hA });
    if (path.length === 1) { const p = this.subLine(this.edges[path[0].e], s, t); return [{ ed: p, pts: p.pts }]; }
    const out = path.map(({ e, fwd }) => { const ed = this.edges[e]; return { ed, pts: fwd ? ed.pts : [...ed.pts].reverse() }; });
    const a = this.partOf(this.edges[path[0].e], s, path[0].fwd);
    const last = path[path.length - 1], b = rev(this.partOf(this.edges[last.e], t, !last.fwd));
    out[0] = { ed: a, pts: a.pts }; out[out.length - 1] = { ed: b, pts: b.pts };
    const kept = out.filter((p, i) => p.ed.len > 0.5 || (i > 0 && i < out.length - 1));
    return kept.length ? kept : out;
  }
  /** The few nearest usable nodes for a mode, with the time it takes to reach the farther ones. */
  private nearby(p: XY, mode: Mode, k = 10, max = 450, fallback = true): { node: number; extra: number }[] {
    const { id, size } = this.comp(mode);
    const big = Math.min(40, Math.max(...size, 0));
    const c: { node: number; d: number }[] = [];
    for (let i = 0; i < this.pos.length; i++) {
      if (id[i] < 0 || size[id[i]] < big) continue;
      const d = this.reach(p, this.pos[i]);
      if (d < max) c.push({ node: i, d });
    }
    // inside an asset many nodes sit right at its edge: keep plenty, so every side is an option
    if (this.ends.has(p[0] + ',' + p[1])) { k = Math.max(k, 40); for (const x of c) x.d += Math.hypot(this.pos[x.node][0] - p[0], this.pos[x.node][1] - p[1]) * 1e-6; }
    c.sort((a, b) => a.d - b.d);
    if (!c.length) {
      if (!fallback) return [];
      // nothing within reach: the few nearest junctions within 3 km, not just one (a lone junction may be
      // on a motorway carriageway that can't be reached legally from here)
      for (let i = 0; i < this.pos.length; i++) {
        if (id[i] < 0 || size[id[i]] < big) continue;
        const d = this.reach(p, this.pos[i]);
        if (d < 3000) c.push({ node: i, d });
      }
      c.sort((a, b) => a.d - b.d);
      if (!c.length) return [];
    }
    const d0 = c[0].d, speed = mode === 'drive' ? 3 : WALK; // reaching a farther road: drive-up ~3 m/s, else on foot
    return c.slice(0, k).map((x) => ({ node: x.node, extra: (x.d - d0) / speed }));
  }
  private driveSearch(starts: { node: number; extra: number }[] | number, targets: { node: number; extra: number }[] | number, penalty: Map<number, number>) {
    const S = typeof starts === 'number' ? [{ node: starts, extra: 0 }] : starts;
    const T = new Map((typeof targets === 'number' ? [{ node: targets, extra: 0 }] : targets).map((x) => [x.node, x.extra]));
    const NS = this.nStates();
    const dist = new Float64Array(NS).fill(Infinity), prev = new Int32Array(NS).fill(-1);
    const h = new Heap();
    const endNode = (st: number) => { const b = this.stBase(st), e = this.edges[b >> 1]; return b & 1 ? e.a : e.b; };
    for (const { node: s, extra } of S) for (const ei of this.adj[s]) {
      const e = this.edges[ei];
      for (const fwd of [true, false]) {
        if ((fwd ? e.a : e.b) !== s || !this.driveOk(e, fwd)) continue;
        const st = 2 * ei + (fwd ? 0 : 1), c = extra + this.driveCost(e, fwd) * (penalty.get(ei) ?? 1);
        if (c < dist[st]) { dist[st] = c; h.push(c, st); }
      }
    }
    let goal = -1, best = Infinity;
    for (let top = h.pop(); top; top = h.pop()) {
      const [d, st] = top;
      if (d > dist[st]) continue;
      if (d >= best) break;
      const v = endNode(st);
      const te = T.get(v);
      if (te !== undefined && d + te < best) { best = d + te; goal = st; }
      const sb = this.stBase(st), inE = this.edges[sb >> 1], inFwd = !(sb & 1);
      for (const ei of this.adj[v]) {
        const e = this.edges[ei];
        for (const fwd of [true, false]) {
          if ((fwd ? e.a : e.b) !== v || !this.driveOk(e, fwd)) continue;
          const ns = this.laneNext(st, inE, v, ei, fwd, prev[st] === -1);
          if (ns < 0) continue;
          const nd = d + this.turnCost(inE, inFwd, e, fwd, v, prev[st] === -1) + this.driveCost(e, fwd) * (penalty.get(ei) ?? 1);
          if (nd < dist[ns]) { dist[ns] = nd; prev[ns] = st; h.push(nd, ns); }
        }
      }
    }
    if (goal < 0) return null;
    const path: { e: number; fwd: boolean }[] = [];
    for (let st = goal; st !== -1; st = prev[st]) { const b = this.stBase(st); path.push({ e: b >> 1, fwd: !(b & 1) }); }
    path.reverse();
    return { path, time: this.driveTime(path) };
  }
  /** Travel time of a driving path including junction delays (without alternative-route penalties). */
  private driveTime(path: { e: number; fwd: boolean }[], as: 'trip' | 'compared' = 'trip') {
    const avoid = this.avoidTolls; this.avoidTolls = false; this.timing = as; // report real travel time, not the avoidance penalties
    try { return this.driveTimeRaw(path); } finally { this.avoidTolls = avoid; this.timing = false; }
  }
  private driveTimeRaw(path: { e: number; fwd: boolean }[]) {
    let t = 0;
    path.forEach((p, i) => {
      const e = this.edges[p.e];
      t += this.driveCost(e, p.fwd);
      if (i > 0) { const q = path[i - 1]; t += this.turnCost(this.edges[q.e], q.fwd, e, p.fwd, q.fwd ? this.edges[q.e].b : this.edges[q.e].a, i === 1); }
    });
    return t;
  }

  private roadRoute(path: { e: number; fwd: boolean }[], mode: Mode, from: XY, to: XY, S: Join[] = [], T: Join[] = []): Route {
    const join = this.joinParts(path, S, T);
    const [n0] = this.pathEnds(path);
    return this.partsRoute([...join.head, ...path.map(({ e, fwd }) => { const ed = this.edges[e]; return { ed, pts: fwd ? ed.pts : [...ed.pts].reverse() }; }), ...join.tail], mode, from, to, n0 >= 0 ? this.pos[n0] : undefined);
  }
  /** A route from oriented edge pieces; `meet` is the junction both ends meet at when there are none. */
  private partsRoute(parts: { ed: Edge; pts: XY[] }[], mode: Mode, from: XY, to: XY, meet?: XY): Route {
    const first = parts[0]?.pts[0] ?? meet ?? from;
    const coords: XY[] = [this.endPoint(from, first)];
    if (!parts.length && meet) coords.push(meet);
    let dist = 0, time = 0;
    for (const p of parts) { dist += p.ed.len; time += this.cost(p.ed, mode); }
    const spans: Span[] = [], traffic: TrafficPiece[] = [], controls: { i: number; kind: ControlKind }[] = [];
    for (const p of parts) {
      if (mode === 'drive') {
        const e = p.ed, fwd = this.drivesForward(p);
        // a TM:PE limit on guessed lanes is shown only when both directions agree (which lanes run which way is a guess)
        const lim = e.spd && (!e.guessed || e.spd[0] === e.spd[1]) ? e.spd[fwd ? 0 : 1] * 3.6 : e.limKnown ? e.speed * 3.6 : 0;
        spans.push({ i: coords.length, v: this.driveSpeed(e, fwd), name: e.name, cls: e.cls, brunnel: e.brunnel, ...(lim ? { limit: Math.round(lim) } : {}) });
        if (this.trafficOn) {
          const split = this.trafficDir && !!e.tpd, tf = this.tfOf(e, fwd) ?? 1, c = this.cost(e, 'drive', fwd);
          traffic.push({ i: coords.length, pct: split ? e.tpd![fwd ? 0 : 1] : e.tp ?? -1, split, seg: e.id, delay: tf > 1 ? c - c / tf : 0 });
        }
      }
      coords.push(...p.pts);
      // the junction at the end of this piece, when the route drives on through it: what control faces the car there
      if (mode === 'drive' && this.controls.size && p !== parts[parts.length - 1]) {
        const e = p.ed, end = p.pts[p.pts.length - 1], d = (n: number) => Math.hypot(this.pos[n][0] - end[0], this.pos[n][1] - end[1]);
        const kind = this.controls.get(e.id + ':' + this.nodeIds[d(e.a) <= d(e.b) ? e.a : e.b]);
        if (kind) controls.push({ i: coords.length - 1, kind });
      }
    }
    coords.push(this.endPoint(to, coords[coords.length - 1]));
    const kind = mode === 'drive' ? 'drive' : mode === 'bike' ? 'bike' : 'walk';
    const fw = new Map(parts.map((p) => [p.ed, this.drivesForward(p)]));
    const steps = turnSteps(parts, mode, (ed) => this.cost(ed, mode, undefined, fw.get(ed)));
    // toll gates passed, in order, with a step at the point they are reached
    const tolls: TollPass[] = [];
    if (mode === 'drive') {
      let along = 0;
      const marks: { at: number; pass: TollPass; where: XY }[] = [];
      for (const p of parts) {
        if (p.ed.gate && tolls[tolls.length - 1]?.booth !== p.ed.gate) {
          const b = this.booths.get(p.ed.gate) ?? { name: '', unconfirmed: false, road: '' };
          // the player's name, else a generic label in the UI language (resolved now: the language can change)
          const pass = { booth: p.ed.gate, name: b.name || t(b.unconfirmed ? 'Toll lanes' : 'Toll booth'), road: b.road || p.ed.name };
          tolls.push(pass); marks.push({ at: along, pass, where: p.pts[0] });
        }
        along += p.ed.len;
      }
      for (const m of marks.reverse()) {
        let acc = 0, idx = steps.length - 1;
        for (let i = 0; i < steps.length; i++) { if (acc + steps[i].dist >= m.at) { idx = i + 1; break; } acc += steps[i].dist; }
        steps.splice(Math.min(idx, steps.length - 1), 0, { text: m.pass.road && m.pass.name !== m.pass.road ? t('Pass through the toll at {name} on {road}', { name: m.pass.name, road: m.pass.road }) : t('Pass through the toll at {name}', { name: m.pass.name }), dist: 0, time: 0, at: toLngLat(...m.where), maneuver: 'toll', booth: m.pass.booth });
      }
    }
    const named = new Map<string, number>();
    for (const p of parts) if (p.ed.name) named.set(p.ed.name, (named.get(p.ed.name) ?? 0) + p.ed.len);
    const via = [...named].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    return { mode, dist, time, via, legs: [{ kind, dist, time, coords: coords.map((p) => toLngLat(p[0], p[1])), steps, roads: parts.map((p) => ({ seg: p.ed.id, len: p.ed.len, ...(p.ed.gate && { gate: p.ed.gate }) })), ...(spans.length ? { spans } : {}), ...(traffic.length ? { traffic } : {}), ...(controls.length ? { controls } : {}) }], ...(tolls.length ? { tolls } : {}), ...(tolls.length && this.avoidTolls ? { tollsUnavoidable: true } : {}), ...(this.avoidHighways && highwayMetres(parts.map((p) => p.ed)) ? { highwayLeft: highwayMetres(parts.map((p) => p.ed)) } : {}) };
  }

  // ------------------------------------------------------------ transit
  /** Transit options like Google's: fastest, fewer transfers, less walking, and ones avoiding lines already offered. */
  private transit(from: XY, to: XY): Route[] {
    const found: Route[] = [];
    const sig = (r: Route) => r.legs.filter((l) => l.line).map((l) => l.line!.id).join('>');
    const add = (r: Route | null) => { if (r && !found.some((f) => sig(f) === sig(r))) found.push(r); };
    add(this.transitSearch(from, to));
    if (!found.length) return [];
    add(this.transitSearch(from, to, { transferPenalty: 600 }));   // fewer transfers
    add(this.transitSearch(from, to, { walkFactor: 2.5 }));        // less walking
    // avoid the lines of what is already offered, a few rounds
    const lineIdx = new Map(this.lines.map((l, i) => [l.id, i]));
    const avoid = new Map<number, number>();
    for (let round = 0; round < 4 && found.length < 6; round++) {
      for (const r of found) for (const l of r.legs) if (l.line) avoid.set(lineIdx.get(l.line.id)!, (avoid.get(lineIdx.get(l.line.id)!) ?? 0) + 900);
      const before = found.length;
      add(this.transitSearch(from, to, { linePenalty: avoid }));
      if (found.length === before) break;
    }
    const best = Math.min(...found.map((r) => r.time));
    return found.filter((r) => r.time <= Math.max(best * 1.7, best + 600) && r.time <= best + 1500).sort((a, b) => a.time - b.time).slice(0, 4);
  }

  /** One transit search; options bias it toward alternatives (avoid lines, fewer transfers, less walking). */
  private transitSearch(from: XY, to: XY, o: TransitOpts = {}): Route | null {
    const S = this.tripJoins(from), TJ = this.tripJoins(to), T = new Map(TJ.map((x) => [x.node, x.extra]));
    if (!S.length || !T.size) return null;
    const N = this.pos.length;
    // state ids: walk nodes [0,N); ride states N + offset(line) + stopIndex
    const offs: number[] = []; let total = N;
    for (const l of this.lines) { offs.push(total); total += l.stops.length; }
    const boardAt = new Map<number, { st: number; extra: number }[]>(); // walk node → ride states
    const alight: { node: number; extra: number }[][] = new Array(total - N);
    this.lines.forEach((l, li) => l.stops.forEach((sid, k) => {
      const ws = this.stopWalk.get(sid);
      if (!ws || this.closedStops.has(sid)) return;
      const st = offs[li] + k;
      alight[st - N] = ws;
      for (const w of ws) { const arr = boardAt.get(w.node) ?? []; arr.push({ st, extra: w.extra }); boardAt.set(w.node, arr); }
    }));
    const lineOf = (st: number) => { let lo = 0, hi = offs.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (offs[m] <= st) lo = m; else hi = m - 1; } return lo; };
    const dist = new Float64Array(total).fill(Infinity), prev = new Int32Array(total).fill(-1), prevEdge = new Int32Array(total).fill(-1);
    const h = new Heap();
    for (const { node, extra } of S) if (extra < dist[node]) { dist[node] = extra; h.push(extra, node); }
    const relax = (u: number, v: number, c: number, ei = -1) => { const nd = dist[u] + c; if (nd < dist[v]) { dist[v] = nd; prev[v] = u; prevEdge[v] = ei; h.push(nd, v); } };
    let t = -1, best = Infinity;
    for (let top = h.pop(); top; top = h.pop()) {
      const [d, u] = top;
      if (d > dist[u]) continue;
      if (d >= best) break;
      const te = u < N ? T.get(u) : undefined;
      if (te !== undefined && d + te < best) { best = d + te; t = u; }
      if (u < N) {
        for (const ei of this.adj[u]) { const e = this.edges[ei]; if (!this.allowed(e, 'walk')) continue; relax(u, e.a === u ? e.b : e.a, (e.len / WALK) * (o.walkFactor ?? 1), ei); }
        // waiting, plus a transfer penalty after the first ride so it doesn't hop lines for tiny gains
        const rode = (function f(v: number): boolean { for (let q = prev[v]; q !== -1; q = prev[q]) if (q >= N) return true; return false; })(u);
        for (const { st, extra } of boardAt.get(u) ?? []) { const li = lineOf(st); relax(u, st, extra + modeParams(this.lines[li].mode).wait + (rode ? o.transferPenalty ?? 150 : 0) + (o.linePenalty?.get(li) ?? 0)); }
      } else {
        const li = lineOf(u), l = this.lines[li], k = u - offs[li];
        const nk = (k + 1) % l.stops.length;
        if (!l.hops[k].x) relax(u, offs[li] + nk, l.hops[k].time + modeParams(l.mode).dwell);
        for (const w of alight[u - N] ?? []) relax(u, w.node, w.extra);
      }
    }
    if (t < 0) return null;
    const states: number[] = [];
    for (let v = t; v !== -1; v = prev[v]) states.unshift(v);
    if (!states.some((st) => st >= N)) return null; // walking is faster: walk mode covers that

    const legs: Leg[] = [];
    let i = 0;
    let walkStart: XY = from;
    const stopAt = (st: number) => { const li = lineOf(st); return this.lines[li].stops[st - offs[li]]; };
    const rev = (e: Edge): Edge => ({ ...e, pts: [...e.pts].reverse(), hA: e.hB, hB: e.hA });
    while (i < states.length) {
      if (states[i] < N) {
        // a walk: from the start or the stop just left, along the joined edge piece, the network, and the
        // joined piece into the next stop or the destination (never a straight line to a junction)
        const i0 = i;
        const startJoin = (i0 === 0 ? S : this.stopWalk.get(stopAt(states[i0 - 1])) ?? []).find((x) => x.node === states[i0])?.part;
        const parts: { ed: Edge; pts: XY[] }[] = startJoin && startJoin.len > 0.5 ? [{ ed: startJoin, pts: startJoin.pts }] : [];
        while (i + 1 < states.length && states[i + 1] < N) {
          const ei = prevEdge[states[i + 1]], ed = this.edges[ei];
          parts.push({ ed, pts: ed.a === states[i] ? ed.pts : [...ed.pts].reverse() });
          i++;
        }
        const last = i === states.length - 1;
        const endJoin = (last ? TJ : this.stopWalk.get(stopAt(states[i + 1])) ?? []).find((x) => x.node === states[i])?.part;
        if (endJoin && endJoin.len > 0.5) { const r = rev(endJoin); parts.push({ ed: r, pts: r.pts }); }
        const tip = parts.length ? parts[parts.length - 1].pts.at(-1)! : this.pos[states[i]];
        const end: XY = last ? this.endPoint(to, tip) : this.stopPos.get(stopAt(states[i + 1])) ?? tip;
        const coords = [i0 === 0 ? this.endPoint(from, parts[0]?.pts[0] ?? walkStart) : walkStart, ...(parts.length ? parts.flatMap((p) => p.pts) : [this.pos[states[i0]]]), end];
        // to and from a stop its distance from the path counts too; the trip's own ends are added below
        const off = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]), start = parts[0]?.pts[0] ?? this.pos[states[i0]];
        const d = parts.reduce((a, p) => a + p.ed.len, 0) + (i0 ? off(walkStart, start) : 0) + (last ? 0 : off(tip, end));
        // changing at one and the same place is no walk
        if (d > 5 && !(i0 && !last && off(walkStart, end) < 5)) legs.push({ kind: 'walk', dist: d, time: d / WALK, coords: coords.map((p) => toLngLat(p[0], p[1])), steps: turnSteps(parts, 'walk', (ed) => ed.len / WALK) });
        i++;
      } else {
        const li = lineOf(states[i]), l = this.lines[li];
        const k0 = states[i] - offs[li];
        const ridePts: XY[] = []; let rlen = 0, hops = 0; const hopTimes: number[] = [];
        let j = i;
        while (j + 1 < states.length && states[j + 1] >= N && lineOf(states[j + 1]) === li) {
          const k = states[j] - offs[li];
          ridePts.push(...l.hops[k].pts); rlen += l.hops[k].len; hopTimes.push(l.hops[k].time); hops++; j++;
        }
        const k1 = states[j] - offs[li];
        // boarding and alighting at the same stop is only a walk past the stop, not a ride
        if (!hops) { walkStart = this.stopPos.get(l.stops[k1]) ?? walkStart; i = j + 1; continue; }
        const nameOf = (k: number) => this.stopLabel(l.stops[k]);
        const names: string[] = [];
        const stopIds: number[] = [];
        for (let q = 0; q <= hops; q++) { names.push(nameOf((k0 + q) % l.stops.length)); stopIds.push(l.stops[(k0 + q) % l.stops.length]); }
        const wait = modeParams(l.mode).wait, ride = legRideTime(hopTimes, l.mode);
        legs.push({ kind: 'ride', dist: rlen, time: ride + wait, ride, wait, coords: ridePts.map((p) => toLngLat(p[0], p[1])), steps: [],
          line: { id: l.id, name: l.name, color: l.color, mode: l.mode }, from: nameOf(k0), to: nameOf(k1), stops: hops, stopNames: names, stopIds });
        walkStart = this.stopPos.get(l.stops[k1]) ?? walkStart;
        i = j + 1;
      }
    }
    if (!legs.some((l) => l.kind === 'ride')) return null;
    // a dropped non-ride leaves two walks back to back: join them
    for (let q = legs.length - 1; q > 0; q--) {
      const x = legs[q - 1], y = legs[q];
      if (x.kind === 'walk' && y.kind === 'walk') legs.splice(q - 1, 2, { kind: 'walk', dist: x.dist + y.dist, time: x.time + y.time, coords: [...x.coords, ...y.coords], steps: [...x.steps.filter((st) => st.maneuver !== 'arrive'), ...y.steps.filter((st) => st.maneuver !== 'depart')] });
    }
    // walking from the chosen points onto the street network
    const p0 = S.find((x) => x.node === states[0])?.part?.pts[0] ?? this.pos[states[0]];
    const p1 = TJ.find((x) => x.node === states[states.length - 1])?.part?.pts[0] ?? this.pos[states[states.length - 1]];
    const acc0 = this.reach(from, p0), acc1 = this.reach(to, p1);
    if (legs[0]?.kind === 'walk') { legs[0].dist += acc0; legs[0].time += acc0 / WALK; } else if (acc0 > 5) legs.unshift({ kind: 'walk', dist: acc0, time: acc0 / WALK, coords: [toLngLat(...this.endPoint(from, p0)), toLngLat(...p0)], steps: [] });
    const lastLeg = legs[legs.length - 1];
    if (lastLeg?.kind === 'walk') { lastLeg.dist += acc1; lastLeg.time += acc1 / WALK; } else if (acc1 > 5) legs.push({ kind: 'walk', dist: acc1, time: acc1 / WALK, coords: [toLngLat(...p1), toLngLat(...this.endPoint(to, p1))], steps: [] });
    const distSum = legs.reduce((a, l) => a + l.dist, 0);
    const timeSum = legs.reduce((a, l) => a + l.time, 0);
    return { mode: 'transit', dist: distSum, time: timeSum, via: legs.filter((l) => l.line).map((l) => l.line!.name).join(' → '), legs };
  }

  // ---------------------------------------------------------------- closures (Network criticality)
  /**
   * Close road/rail segments and stations for the searches that follow, until called with nulls. A closed
   * segment can't be driven, walked or cycled, and every line hop running over it is cut (the line still
   * runs on either side: we don't invent diversions). At a closed station lines pass without stopping.
   */
  // ---------------------------------------------------------------- traffic rules from a matched save
  private ruleEdits: { e: Edge; base: RuleFields; rule: RuleFields }[] = [];
  private hopEdits: { h: Hop; base: number; rule: number }[] = [];
  private uturnRule = new Set<string>();
  private uturnBan = new Set<string>();
  /** turns a save's lane arrows / lane connections forbid: node index → in segment id * 65536 + out segment id */
  private turnRule = new Map<number, Set<number>>();
  private turnBan = new Map<number, Set<number>>();
  /** TM:PE lane connections (issue #26): the lane-by-lane moves out of a segment end, by segment id * 2^20 + node index */
  private laneRule = new Map<number, Map<number, LaneMove>>();
  private laneMoves = new Map<number, Map<number, LaneMove>>();
  /** search states past the 2 per edge: a directed edge (base) a car can only be in some lanes of (mask), by key; `at`
   *  marks the nodes with lane moves. Built once per applyRules (laneStateRule), in use while the rules are on */
  private laneStateRule: LaneStates = NO_LANES;
  private lane: LaneStates = NO_LANES;
  /** driving on from a stop: the lanes the car arrived in, on the road it arrived by (see routeVia) */
  private departLanes: { e: number; fwd: boolean; mask: number } | null = null;
  /** the lanes the best route of the last drive search ends in, when lane moves narrow them (else null) */
  private arrivalLanes: { e: number; fwd: boolean; mask: number } | null = null;
  private rulesOn = false;
  /** TM:PE vehicle restrictions: banned (Strict) or a path-cost factor */
  private restrictBan = true;
  private restrictFactor = 1;
  private restrictRule: number | null = null;
  /** computing a reported travel time: search-only penalties are left out */
  /** a time is being worked out, not a way. 'compared': against another way between the same two places, so what made the search prefer one still counts */
  private timing: false | 'trip' | 'compared' = false;

  /**
   * Use the rules a matched save holds (sim/rules.ts): exact one-way directions, TM:PE speed limits and
   * car restrictions, explicit no-U-turn ends, and TM:PE limits on transit pieces. The export's own values
   * are kept, so clearRules (or a `rules: false` route) restores today's behaviour exactly.
   */
  applyRules(r: SimRules) {
    this.clearRules();
    const byId = new Map(this.edges.map((e) => [e.id, e]));
    const ids = new Set([...r.oneway.keys(), ...r.speed.keys(), ...r.carRestrict.keys()]);
    for (const id of ids) {
      const e = byId.get(id);
      if (!e) continue;
      const base: RuleFields = { ow: e.ow, sure: e.sure, confirmed: e.confirmed, speed: e.speed, spd: e.spd, noCar: e.noCar };
      const rule: RuleFields = { ...base };
      const ow = r.oneway.get(id);
      if (ow !== undefined) { rule.ow = ow; rule.sure = true; rule.confirmed = true; }
      const sp = r.speed.get(id);
      if (sp) {
        const f = sp[0] ?? sp[1]!, b = sp[1] ?? sp[0]!;
        rule.spd = [f / 3.6, b / 3.6]; rule.speed = Math.max(f, b) / 3.6;
      }
      const ban = r.carRestrict.get(id);
      if (ban) rule.noCar = ban;
      this.ruleEdits.push({ e, base, rule });
    }
    if (r.trackLimit.size) {
      const limit: PieceLimit = (seg, vType) => {
        const m = r.trackLimit.get(seg.id);
        if (!m) return undefined;
        const v = m.get(vType) ?? (vType === 'Car' ? m.get('Tram') : undefined);
        return v;
      };
      for (const l of this.lines) for (const h of l.hops) {
        if (!h.segs.some((id) => r.trackLimit.has(id))) continue;
        const t2 = h.timeOf(limit);
        if (t2 !== h.time) this.hopEdits.push({ h, base: h.time, rule: t2 });
      }
    }
    for (const u of r.uturnBan) { const v = this.nodeIdx.get(u.node); if (v !== undefined) this.uturnRule.add(u.seg + ':' + v); }
    for (const b of r.turnBan) { const v = this.nodeIdx.get(b.node); if (v !== undefined) (this.turnRule.get(v) ?? this.turnRule.set(v, new Set()).get(v)!).add(b.from * 65536 + b.to); }
    for (const m of r.laneMoves ?? []) {
      const ei = this.edgeOfSeg.get(m.from), v = this.nodeIdx.get(m.node);
      if (ei === undefined || v === undefined) continue;
      const k = m.from * 1048576 + v;
      (this.laneRule.get(k) ?? this.laneRule.set(k, new Map()).get(k)!).set(m.to, m);
    }
    this.laneStateRule = this.laneStates(this.laneRule);
    this.restrictRule = r.restrictFactor; this.leftRule = r.summary.leftHand;
    this.setRules(true);
  }
  // ---------------------------------------------------------------- traffic from a matched save (estimate)
  private trafficEdges: Edge[] = [];
  private trafficOn = false;
  /** traffic-aware routing uses the per-direction estimates where split (experimental, off by default: the game's value per road) */
  private trafficDir = false;
  /** densities (0-100 %) for matched segments, and per direction where the save's vehicles split them with enough
   *  evidence (sim/directional.ts, `trusted`); routing uses them only while setTraffic(true) */
  applyTraffic(ids: ArrayLike<number>, pct: ArrayLike<number>, dir?: { ids: ArrayLike<number>; f: ArrayLike<number>; b: ArrayLike<number>; trusted: ArrayLike<number> }, /** how much slower a road is at its value */ factor = trafficFactor) {
    this.clearTraffic();
    const byId = new Map(this.edges.map((e) => [e.id, e]));
    for (let i = 0; i < ids.length; i++) {
      const e = byId.get(ids[i]);
      if (!e || !e.acc.drive) continue;
      e.tf = factor(pct[i]); e.tp = pct[i]; this.trafficEdges.push(e);
    }
    if (dir) for (let i = 0; i < dir.ids.length; i++) {
      const e = byId.get(dir.ids[i]);
      if (!e || e.tf === undefined || !dir.trusted[i]) continue;
      e.tfd = [factor(dir.f[i]), factor(dir.b[i])]; e.tpd = [dir.f[i], dir.b[i]];
    }
  }
  clearTraffic() {
    for (const e of this.trafficEdges) { delete e.tf; delete e.tfd; delete e.tp; delete e.tpd; }
    this.trafficEdges = []; this.trafficOn = false;
  }
  /** traffic-aware driving on or off (Directions, reach and closures alike); no effect without data */
  setTraffic(on: boolean) { this.trafficOn = on && this.trafficEdges.length > 0; }
  /** use the per-direction estimates while traffic-aware routing is on (otherwise each road's own value both ways) */
  setTrafficDir(on: boolean) { this.trafficDir = on; }
  /** traffic lights and stop/yield signs from a matched save, by the segment a car arrives on and the node it enters */
  applyControls(list: { seg: number; node: number; kind: ControlKind }[]) { this.controls = new Map(list.map((c) => [c.seg + ':' + c.node, c.kind])); }
  clearControls() { this.controls = new Map(); }
  clearRules() {
    this.setRules(false);
    this.leftRule = false; this.ruleEdits = []; this.hopEdits = []; this.uturnRule = new Set(); this.turnRule = new Map(); this.laneRule = new Map(); this.laneStateRule = NO_LANES; this.restrictRule = null;
  }
  /** what the applied rules changed, for the page */
  rulesSummary() { return { edges: this.ruleEdits.length, hops: this.hopEdits.length, uturns: this.uturnRule.size }; }
  private setRules(on: boolean) {
    if (on === this.rulesOn) return;
    for (const x of this.ruleEdits) Object.assign(x.e, on ? x.rule : x.base);
    for (const x of this.hopEdits) x.h.time = on ? x.rule : x.base;
    this.uturnBan = on ? this.uturnRule : new Set();
    this.turnBan = on ? this.turnRule : new Map();
    this.laneMoves = on ? this.laneRule : new Map();
    this.lane = on ? this.laneStateRule : NO_LANES;
    this.restrictBan = !on || this.restrictRule === null; this.restrictFactor = on && this.restrictRule !== null ? this.restrictRule : 1;
    this.rulesOn = on;
    // access may have changed: rebuild components and junction degrees lazily
    this.comps.clear(); this.degree.clear();
  }

  setClosure(segs: Set<number> | null, stops: Set<number> | null) {
    for (const e of this.edges) e.x = !!segs && segs.has(e.id);
    for (const l of this.lines) for (const h of l.hops) h.x = !!h.gap || (!!segs && h.segs.some((id) => segs.has(id)));
    this.closedStops = stops ?? new Set();
  }
  /** Graph node index of an export node id (-1 when it isn't on the walk/drive network). */
  nodeIndex(id: number): number { return this.nodeIdx.get(id) ?? -1; }
  /** Export segment ids that are part of the walk/drive/bike network, with the modes allowed on each. */
  edgeAccess(id: number): { drive: boolean; walk: boolean; bike: boolean; ow: number; sure: boolean } | null {
    const e = this.edges.find((x) => x.id === id);
    return e ? { drive: e.acc.drive, walk: e.acc.walk, bike: e.acc.bike || e.acc.bikeWalk, ow: e.ow, sure: e.sure } : null;
  }
  /** Can a car drive this segment from its start node to its end node (fwd) or back, under the one-way rules? */
  drivable(id: number, fwd: boolean): boolean { const e = this.edges.find((x) => x.id === id); return !!e && this.driveOk(e, fwd); }
  /** Edges at a node usable by a mode (for walking out to the nearest junction). */
  nodeDegree(i: number, mode: Mode): number { return this.adj[i].filter((ei) => this.allowed(this.edges[ei], mode)).length; }
  /** The other end of the single other usable edge at a degree-2 node, coming from `fromSeg`; null otherwise. */
  nextAlong(i: number, fromSeg: number, mode: Mode): { node: number; seg: number } | null {
    const es = this.adj[i].filter((ei) => this.allowed(this.edges[ei], mode));
    if (es.length !== 2) return null;
    const e = this.edges[es[0]].id === fromSeg ? this.edges[es[1]] : this.edges[es[1]].id === fromSeg ? this.edges[es[0]] : null;
    return e ? { node: e.a === i ? e.b : e.a, seg: e.id } : null;
  }

  /**
   * Fastest trip from graph node a to node b, with its geometry. Driving runs over directed edges with the
   * same one-way rules and turn costs as Directions; walking and cycling over the path network.
   */
  nodeRoute(a: number, b: number, mode: 'drive' | 'walk' | 'bike', max = 4 * 3600): { time: number; dist: number; coords: XY[]; segs: number[] } | null {
    if (a < 0 || b < 0) return null;
    const h = new Heap();
    if (mode === 'drive') {
      const NS = this.nStates(), dist = new Float64Array(NS).fill(Infinity), prev = new Int32Array(NS).fill(-1);
      for (const ei of this.adj[a]) {
        const e = this.edges[ei];
        for (const fwd of [true, false]) {
          if ((fwd ? e.a : e.b) !== a || !this.driveOk(e, fwd)) continue;
          const st = 2 * ei + (fwd ? 0 : 1), c = this.driveCost(e, fwd);
          if (c < dist[st]) { dist[st] = c; h.push(c, st); }
        }
      }
      let end = -1;
      for (let top = h.pop(); top; top = h.pop()) {
        const [d, st] = top;
        if (d > dist[st]) continue;
        const sb = this.stBase(st), inE = this.edges[sb >> 1], inFwd = !(sb & 1), v = inFwd ? inE.b : inE.a;
        if (v === b) { end = st; break; }
        for (const ei of this.adj[v]) {
          const e = this.edges[ei];
          for (const fwd of [true, false]) {
            if ((fwd ? e.a : e.b) !== v || !this.driveOk(e, fwd)) continue;
            const ns = this.laneNext(st, inE, v, ei, fwd, prev[st] === -1);
            if (ns < 0) continue;
            const nd = d + this.turnCost(inE, inFwd, e, fwd, v, prev[st] === -1) + this.driveCost(e, fwd);
            if (nd < dist[ns] && nd <= max) { dist[ns] = nd; prev[ns] = st; h.push(nd, ns); }
          }
        }
      }
      if (end < 0) return null;
      const chain: number[] = [];
      for (let st = end; st !== -1; st = prev[st]) chain.unshift(st);
      const path = chain.map((st) => { const b = this.stBase(st); return { e: b >> 1, fwd: !(b & 1) }; });
      return this.pathOut(path, this.driveTime(path, 'compared')); // the search cost can include TM:PE's restriction factor
    }
    const N = this.pos.length, dist = new Float64Array(N).fill(Infinity), via = new Int32Array(N).fill(-1);
    dist[a] = 0; h.push(0, a);
    for (let top = h.pop(); top; top = h.pop()) {
      const [d, u] = top;
      if (d > dist[u]) continue;
      if (u === b) break;
      for (const ei of this.adj[u]) {
        const e = this.edges[ei];
        if (!this.allowed(e, mode)) continue;
        const v = e.a === u ? e.b : e.a, nd = d + this.cost(e, mode, undefined, e.a === u);
        if (nd < dist[v] && nd <= max) { dist[v] = nd; via[v] = ei; h.push(nd, v); }
      }
    }
    if (!(dist[b] < Infinity)) return null;
    const path: { e: number; fwd: boolean }[] = [];
    for (let v = b; via[v] !== -1;) { const e = this.edges[via[v]], fwd = e.b === v; path.unshift({ e: via[v], fwd }); v = fwd ? e.a : e.b; }
    return this.pathOut(path, dist[b]);
  }
  private pathOut(path: { e: number; fwd: boolean }[], time: number) {
    const coords: XY[] = [];
    let dist = 0;
    for (const { e, fwd } of path) { const ed = this.edges[e], p = fwd ? ed.pts : [...ed.pts].reverse(); coords.push(...(coords.length ? p.slice(1) : p)); dist += ed.len; }
    return { time, dist, coords, segs: path.map((p) => this.edges[p.e].id) };
  }

  /**
   * Segments that can no longer be reached from the main network (or left again) by a mode, under the current
   * closure, that could be before it. Driving follows one-way rules both ways; walking ignores direction.
   */
  cutOff(mode: 'drive' | 'walk', closed: Set<number>): number[] {
    const N = this.pos.length;
    const usable = (e: Edge, fwd: boolean) => (mode === 'drive' ? this.driveOk(e, fwd) : this.allowed(e, 'walk'));
    const bfs = (start: number, back: boolean) => {
      const seen = new Uint8Array(N), st = [start]; seen[start] = 1;
      while (st.length) {
        const u = st.pop()!;
        for (const ei of this.adj[u]) {
          const e = this.edges[ei], fwd = e.a === u, v = fwd ? e.b : e.a;
          if (seen[v] || !usable(e, back ? !fwd : fwd)) continue;
          seen[v] = 1; st.push(v);
        }
      }
      return seen;
    };
    const { id, size } = this.comp(mode);
    const big = size.indexOf(Math.max(...size));
    let cx = 0, cz = 0, n = 0;
    for (const e of this.edges) if (closed.has(e.id)) { cx += e.pts[0][0]; cz += e.pts[0][1]; n++; }
    if (!n || big < 0) return [];
    cx /= n; cz /= n;
    const saved = this.edges.map((e) => e.x);
    for (const e of this.edges) e.x = false;
    // the part of the largest network where every place can be driven to and from every other, not a road off the map's
    // edge that only leads in. ponytail: found from up to 16 places, Tarjan if a city ever has it smaller than a tenth
    const all = Array.from(id.keys()).filter((i) => id[i] === big);
    let core = new Uint8Array(N), most = 0;
    for (let k = 0; k < 16 && most < all.length / 2; k++) {
      const s = all[Math.floor(((k + 0.5) * all.length) / 16)], f = bfs(s, false), b = bfs(s, true);
      let c = 0; for (let i = 0; i < N; i++) c += f[i] &= b[i];
      if (c > most) { most = c; core = f; }
    }
    // a reference junction in it, as far from the closure as possible
    let ref = -1, rd = -1;
    for (let i = 0; i < N; i++) if (core[i]) { const d = Math.hypot(this.pos[i][0] - cx, this.pos[i][1] - cz); if (d > rd) { rd = d; ref = i; } }
    this.edges.forEach((e, i) => (e.x = saved[i]));
    const f1 = bfs(ref, false), b1 = bfs(ref, true);
    const lost = (v: number) => core[v] && !(f1[v] && b1[v]);
    return this.edges.filter((e) => !e.x && (mode === 'drive' ? e.acc.drive : e.acc.walk) && lost(e.a) && lost(e.b)).map((e) => e.id);
  }

  /** Line hops cut by the current closure, and lines with stops at closed stations. */
  closureLines(): { cut: { id: number; name: string; color: string; mode: string; a: number; b: number; from: string; to: string; pa: XY | null; pb: XY | null }[]; skipped: { id: number; name: string; color: string; mode: string }[] } {
    const cut: ReturnType<Router['closureLines']>['cut'] = [], skipped: ReturnType<Router['closureLines']>['skipped'] = [];
    for (const l of this.lines) {
      l.hops.forEach((h, k) => {
        if (!h.x || h.gap) return;
        const a = l.stops[k], b = l.stops[(k + 1) % l.stops.length];
        cut.push({ id: l.id, name: l.name, color: l.color, mode: l.mode, a, b, from: this.stopLabel(a), to: this.stopLabel(b), pa: this.stopPos.get(a) ?? null, pb: this.stopPos.get(b) ?? null });
      });
      if (l.stops.some((s) => this.closedStops.has(s))) skipped.push({ id: l.id, name: l.name, color: l.color, mode: l.mode });
    }
    return { cut, skipped };
  }
  /** Walking seconds from a point to the nearest stop not closed, among lines of the given modes, with its label. */
  nearestOpenStop(from: XY, modes: string[]): { time: number; label: string; at: XY } | null {
    const t0 = this.reachTimes(from, 'walk', 3600);
    let best: { time: number; label: string; at: XY } | null = null;
    for (const l of this.lines) {
      if (!modes.includes(l.mode)) continue;
      for (const sid of l.stops) {
        if (this.closedStops.has(sid)) continue;
        for (const w of this.stopWalk.get(sid) ?? []) {
          const tt = t0[w.node] + w.extra;
          if (tt < (best?.time ?? Infinity)) best = { time: tt, label: this.stopLabel(sid), at: this.stopPos.get(sid)! };
        }
      }
    }
    return best;
  }
  /** Fastest of transit and walking between two points: seconds and what it is, or null if neither works. */
  bestTrip(from: XY, to: XY): { time: number; how: 'transit' | 'walk'; via: string; coords: XY[] } | null {
    // the time is the exact optimum (transit search with walking, no preference penalties), so before and after
    // compare fairly; the drawn route is Directions' pick for the same trip
    const out = this.reachTimes(from, 'transit', 4 * 3600);
    const time = this.withEnds('walk', [to], () => Math.min(...this.tripJoins(to).map((j) => out[j.node] + j.extra), Infinity));
    if (!(time < Infinity)) return null;
    // (a walk within an airport's own paths too, as the time above counts it)
    const tr = this.route(from, to, 'transit')[0], wk = this.withEnds('walk', [from, to], () => this.roadRoutes(from, to, 'walk', this.tripJoins(from), this.tripJoins(to)))[0];
    const pick = tr && (!wk || tr.time < wk.time) ? tr : wk;
    const coords = pick ? pick.legs.flatMap((l) => l.coords.map((c) => fromLngLat(c[0], c[1]))) : [];
    return { time, how: pick === tr && tr ? 'transit' : 'walk', via: pick === tr && tr ? tr.via : '', coords };
  }

  /**
   * Every vehicle of a line on its way to each stop: the rest of the hop it is on (by where it is along it), then each
   * further hop with the time spent at the stops between, one lap at most. An estimate on the same times Directions uses.
   */
  arrivals(v: { [K in keyof LineVehicles]: ArrayLike<number> }): Map<number, Arrival[]> {
    const out = new Map<number, Arrival[]>(), byId = new Map(this.lines.map((l) => [l.id, l])), ways = new Map<string, Way>(), ends = new Map<number, (string | undefined)[]>();
    let left = ARRIVALS, look = LOOKED;
    for (let i = 0; i < v.line.length && left > 0; i++) {
      const l = byId.get(v.line[i]), n = l?.stops.length ?? 0, k0 = l ? l.stops.indexOf(v.stop[i]) : -1;
      if (!l || k0 < 0) continue;
      const cur = l.hops[(k0 - 1 + n) % n], dwell = modeParams(l.mode).dwell;
      if ((look -= cur.pts.length) < 0) break;
      // off its line: still coming from the depot, at a time the line's own path can't tell
      const rest = restOf(cur.pts, [v.x[i], v.z[i]]);
      if (rest === null) continue;
      let eta = cur.time * rest;
      left -= n;
      for (let j = 0; j < n; j++) {
        const k = (k0 + j) % n, at = l.id + ':' + k;
        let way = ways.get(at);
        if (!way) {
          let to = ends.get(l.id);
          if (!to) ends.set(l.id, to = headsigns(l.stops.map((s) => ({ name: this.stopNames.get(s), at: this.stopPos.get(s) }))));
          ways.set(at, way = to[k] ? { to: to[k] } : this.towards(l.stops, k));
        }
        if (j) eta += dwell + l.hops[(k - 1 + n) % n].time;
        const list = out.get(l.stops[k]) ?? [];
        if (!list.length) out.set(l.stops[k], list);
        list.push({ v: i, line: l.id, eta, riders: v.riders[i], ...way });
      }
    }
    for (const list of out.values()) list.sort((a, b) => a.eta - b.eta);
    return out;
  }

  /** where a line without a named last stop that way goes from its stop `k`: the next station by name, or which way the next stop lies when the vehicle turns
   *  round at an unnamed one or nothing further on has a name (bus stops) */
  private towards(stops: number[], k: number): Way {
    const n = stops.length, here = this.stopNames.get(stops[k]), a = this.stopPos.get(stops[k]);
    let unnamed = false, dir: number | undefined;
    for (let q = 1; q < n && q <= AHEAD; q++) {
      const s = stops[(k + q) % n], nm = this.stopNames.get(s), b = this.stopPos.get(s);
      // the stop across the street or the next platform says nothing about the way
      if (dir === undefined && a && b && Math.hypot(b[0] - a[0], b[1] - a[1]) > 60) dir = (Math.round(Math.atan2(b[1] - a[1], b[0] - a[0]) / (Math.PI / 4)) + 8) % 8;
      if (!nm) unnamed = true;
      else if (nm !== here) return { via: nm };
      else if (unnamed) break;
    }
    return dir === undefined ? {} : { dir };
  }

  /** Node positions (game metres), indexed like the times from `reachTimes`. */
  nodePositions(): XY[] { return this.pos; }

  /**
   * Seconds from `from` to every network node by `mode`, up to `max` (Infinity beyond). Same costs as
   * Directions: driving obeys one-ways and pays for turns; transit includes the estimated wait at each
   * boarding but no transfer preference penalty, since this is about real time.
   */
  reachTimes(from: XY, mode: Mode, max: number): Float64Array {
    const N = this.pos.length;
    const out = new Float64Array(N).fill(Infinity);
    return this.withEnds(mode, [from], () => {
      const h = new Heap();
      if (mode === 'drive') {
        // edge-direction states, like driveSearch, so one-ways and turn costs apply
        const NS = this.nStates(), dist = new Float64Array(NS).fill(Infinity), seed = new Uint8Array(NS); // seed: a trip's first road
        // a car can only stop (or set off) where an ordinary road meets the node, not on a motorway or ramp
        const stopOk = (v: number) => this.adj[v].some((ei) => this.allowed(this.edges[ei], 'drive') && !HIGHWAY.has(this.edges[ei].cls));
        // same order of preference as Directions (driveHits): an ordinary road in reach, then one up to 3 km out,
        // and only then a motorway node
        const near = this.nearby(from, 'drive', 16);
        let seeds = near.filter((x) => stopOk(x.node));
        if (!seeds.length) seeds = this.nearby(from, 'drive', Infinity, 3000).filter((x) => stopOk(x.node));
        for (const { node: s } of (seeds.length ? seeds : near).slice(0, 8)) {
          const extra = Math.hypot(this.pos[s][0] - from[0], this.pos[s][1] - from[1]) / 3; // drive-up from the point
          if (extra < out[s]) out[s] = extra;
          for (const ei of this.adj[s]) {
            const e = this.edges[ei];
            for (const fwd of [true, false]) {
              if ((fwd ? e.a : e.b) !== s || !this.driveOk(e, fwd)) continue;
              const st = 2 * ei + (fwd ? 0 : 1), c = extra + this.driveCost(e, fwd);
              if (c < dist[st]) { dist[st] = c; seed[st] = 1; h.push(c, st); }
            }
          }
        }
        for (let top = h.pop(); top; top = h.pop()) {
          const [d, st] = top;
          if (d > dist[st] || d > max) continue;
          const sb = this.stBase(st), inE = this.edges[sb >> 1], inFwd = !(sb & 1), v = inFwd ? inE.b : inE.a;
          if (d < out[v]) out[v] = d;
          for (const ei of this.adj[v]) {
            const e = this.edges[ei];
            for (const fwd of [true, false]) {
              if ((fwd ? e.a : e.b) !== v || !this.driveOk(e, fwd)) continue;
              const ns = this.laneNext(st, inE, v, ei, fwd, seed[st] === 1);
              if (ns < 0) continue;
              const nd = d + this.turnCost(inE, inFwd, e, fwd, v, seed[st] === 1) + this.driveCost(e, fwd);
              if (nd < dist[ns] && nd <= max) { dist[ns] = nd; seed[ns] = 0; h.push(nd, ns); }
            }
          }
        }
        for (let v = 0; v < N; v++) if (out[v] < Infinity && !stopOk(v)) out[v] = Infinity;
        return out;
      }
      // walking-type searches start where the point joins the path network, plus the walk to it
      const S = mode === 'transit' ? this.tripJoins(from) : this.joins(from, mode === 'bike' ? 'bike' : 'walk');
      const d0 = Math.min(...S.map((j) => j.snap?.d ?? 0), Infinity);
      const access = Number.isFinite(d0) ? d0 / WALK : 0;
      if (mode !== 'transit') {
        for (const { node, extra } of S) if (extra + access < out[node]) { out[node] = extra + access; h.push(out[node], node); }
        for (let top = h.pop(); top; top = h.pop()) {
          const [d, u] = top;
          if (d > out[u]) continue;
          for (const ei of this.adj[u]) {
            const e = this.edges[ei];
            if (!this.allowed(e, mode)) continue;
            const v = e.a === u ? e.b : e.a, nd = d + this.cost(e, mode, undefined, e.a === u);
            if (nd < out[v] && nd <= max) { out[v] = nd; h.push(nd, v); }
          }
        }
        return out;
      }
      // transit: walk nodes [0, N) and ride states, as in transitSearch
      const offs: number[] = []; let total = N;
      for (const l of this.lines) { offs.push(total); total += l.stops.length; }
      const boardAt = new Map<number, { st: number; extra: number; li: number }[]>();
      const alight: Join[][] = new Array(total - N);
      this.lines.forEach((l, li) => l.stops.forEach((sid, k) => {
        const ws = this.stopWalk.get(sid);
        if (!ws || this.closedStops.has(sid)) return;
        const st = offs[li] + k;
        alight[st - N] = ws;
        for (const w of ws) { const arr = boardAt.get(w.node) ?? []; arr.push({ st, extra: w.extra, li }); boardAt.set(w.node, arr); }
      }));
      const lineOf = (st: number) => { let lo = 0, hi = offs.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (offs[m] <= st) lo = m; else hi = m - 1; } return lo; };
      const dist = new Float64Array(total).fill(Infinity);
      const relax = (v: number, nd: number) => { if (nd < dist[v] && nd <= max) { dist[v] = nd; h.push(nd, v); } };
      for (const { node, extra } of S) relax(node, extra + access);
      for (let top = h.pop(); top; top = h.pop()) {
        const [d, u] = top;
        if (d > dist[u]) continue;
        if (u < N) {
          for (const ei of this.adj[u]) { const e = this.edges[ei]; if (this.allowed(e, 'walk')) relax(e.a === u ? e.b : e.a, d + e.len / WALK); }
          for (const { st, extra, li } of boardAt.get(u) ?? []) relax(st, d + extra + modeParams(this.lines[li].mode).wait);
        } else {
          const li = lineOf(u), l = this.lines[li], k = u - offs[li];
          const nk = (k + 1) % l.stops.length;
          if (!l.hops[k].x) relax(offs[li] + nk, d + l.hops[k].time + modeParams(l.mode).dwell);
          for (const w of alight[u - N] ?? []) relax(w.node, d + w.extra);
        }
      }
      out.set(dist.subarray(0, N));
      return out;
    });
  }

  /** The player's station name, or a description of where the stop is (never an invented name). */
  private stopLabel(sid: number): string {
    const n = this.stopNames.get(sid);
    if (n) return n;
    const p = this.stopPos.get(sid);
    if (!p) return 'Stop';
    let best = '', bd = 120;
    for (const e of this.edges) {
      if (!e.name) continue;
      const q = e.pts[e.pts.length >> 1];
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < bd) { bd = d; best = e.name; }
    }
    return best ? t('Stop on {road}', { road: best }) : t('Unnamed stop');
  }
}

/** Cut a polyline so it starts at the point nearest `a` and ends at the point nearest `b` (after that start). */
/** the share of a line still ahead of the point on it nearest to `p`; null when `p` is over 100 m off it */
function restOf(pts: XY[], p: XY): number | null {
  let best = Infinity, at = 0, along = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], dx = pts[i][0] - ax, dz = pts[i][1] - az, L = Math.hypot(dx, dz);
    const f = L ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / (L * L))) : 0;
    const d = Math.hypot(ax + dx * f - p[0], az + dz * f - p[1]);
    if (d < best) { best = d; at = along + L * f; }
    along += L;
  }
  return best > 100 ? null : along ? 1 - at / along : 1;
}
/** Each road of a ride in the direction it is driven: on from the node reached, or out by the node shared with the next. Where the nodes can't tell (one road alone, a turn back on the same one) it is the way from where the ride is. */
function along(segs: CSeg[], nodes: CityData['nodes'], a?: CNode, b?: CNode): XY[][] {
  let at: number | undefined, cur: { x: number; z: number } | undefined = a;
  return segs.map((s, k) => {
    const pts = s.pts.map((p): XY => [p.x, p.z]), next = segs[k + 1], z = pts[pts.length - 1];
    const by = (n: { x: number; z: number }) => Math.hypot(z[0] - n.x, z[1] - n.z) < Math.hypot(pts[0][0] - n.x, pts[0][1] - n.z); // it ends there
    if (at !== s.sn && at !== s.en && next) { // the first, or one after a road that is missing from the path
      const on = [s.sn, s.en].filter((n) => n === next.sn || n === next.en);
      if (on.length === 1) at = on[0] === s.sn ? s.en : s.sn;
    }
    const from = at === s.sn || at === s.en ? at : undefined, n = from === undefined ? undefined : nodes.get(from);
    let back = false;
    if (n) back = s.sn !== s.en && by(n);
    else if (segs.length === 1 && a && b) back = nearestOnLine([a.x, a.z], pts).along > nearestOnLine([b.x, b.z], pts).along;
    else if (cur) back = by(cur);
    at = from !== undefined ? (from === s.sn ? s.en : s.sn) : undefined;
    if (back) pts.reverse();
    cur = { x: pts[pts.length - 1][0], z: pts[pts.length - 1][1] };
    return pts;
  });
}
/** A ride from stop a to stop b as one line, and what was cut off its ends: the stops lie part-way along the first and the
 *  last road, but the path lists whole roads. Only those two are cut, so a stop that is passed again on the way isn't the end. */
function ride(segs: CSeg[], nodes: CityData['nodes'], a?: CNode, b?: CNode): { pts: XY[]; head: number; tail: number } {
  const ways = along(segs, nodes, a, b), whole = { pts: ways.flatMap((w, i) => (i ? w.slice(1) : w)), head: 0, tail: 0 };
  if (!a || !b) return whole;
  if (!ways.length) return { ...whole, pts: [[a.x, a.z], [b.x, b.z]] };
  const first = ways[0], last = ways[ways.length - 1], s = nearestOnLine([a.x, a.z], first), e = nearestOnLine([b.x, b.z], last);
  if (s.d > 80 || e.d > 80 || (first === last && e.along <= s.along)) return whole;
  const start: XY[] = [s.pt, ...first.slice(s.i + 1, first === last ? e.i + 1 : undefined)], end: XY[] = first === last ? [e.pt] : [...last.slice(1, e.i + 1), e.pt];
  return { pts: [...start, ...ways.slice(1, -1).flatMap((w) => w.slice(1)), ...end], head: s.along, tail: len(last) - e.along };
}

const headRad = (pts: XY[]) => { let i = 1; while (i < pts.length - 1 && Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]) < 10) i++; return Math.atan2(pts[i][1] - pts[0][1], pts[i][0] - pts[0][0]); };

const COMPASS = ['east', 'northeast', 'north', 'northwest', 'west', 'southwest', 'south', 'southeast'];
// i18n-keys: sentences built from templates above (direction and side filled in)
const STEP_KEYS = [
  'Head east', 'Head northeast', 'Head north', 'Head northwest', 'Head west', 'Head southwest', 'Head south', 'Head southeast',
  'Head east on {road}', 'Head northeast on {road}', 'Head north on {road}', 'Head northwest on {road}', 'Head west on {road}', 'Head southwest on {road}', 'Head south on {road}', 'Head southeast on {road}',
  'Take the exit on the left', 'Take the exit on the right', 'Take the exit on the left toward {road}', 'Take the exit on the right toward {road}',
  'Take the ramp on the left', 'Take the ramp on the right', 'Take the ramp on the left to {road}', 'Take the ramp on the right to {road}',
  'Slight left', 'Slight right', 'Slight left onto {road}', 'Slight right onto {road}',
  'Turn left', 'Turn right', 'Turn left onto {road}', 'Turn right onto {road}', 'Turn left onto the path', 'Turn right onto the path',
  'Turn sharp left', 'Turn sharp right', 'Turn sharp left onto {road}', 'Turn sharp right onto {road}',
  'Merge onto the highway', 'Merge onto {road}', 'Continue straight', 'Continue', 'Continue onto {road}', 'Make a U-turn', 'Make a U-turn onto {road}',
];
// end i18n-keys
void STEP_KEYS;
/** the direction a route's car is driving as it arrives (world x/z), from the last road it drives: the line's final
 *  point is the stop itself (partsRoute's endPoint), joined to the road by a connector that says nothing about the
 *  direction of travel (a stop north of an eastbound road would read as northbound) */
function arrivalHeading(r: Route): XY | undefined {
  const c = r.legs[r.legs.length - 1]?.coords;
  if (!c || c.length < 3) return undefined;
  const b = fromLngLat(...(c[c.length - 2] as [number, number]));
  for (let i = c.length - 3; i >= 0; i--) {
    const a = fromLngLat(...(c[i] as [number, number]));
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 3) return [b[0] - a[0], b[1] - a[1]];
  }
  return undefined;
}
/** routes between neighbouring stops joined into one route with one leg (see Router.routeVia); `labels`: the points' names */
export function joinRoutes(parts: Route[], labels: string[]): Route {
  const coords: XY[] = [], steps: Step[] = [], spans: Span[] = [], traffic: TrafficPiece[] = [], controls: { i: number; kind: ControlKind }[] = [];
  const roads: NonNullable<Leg['roads']> = [], tolls: TollPass[] = [];
  let legDist = 0, legTime = 0;
  parts.forEach((r, k) => {
    const last = k === parts.length - 1;
    // a stop on a toll gate: the two parts are one passage
    const gate = roads.at(-1)?.gate, same = gate && gate === r.legs[0]?.roads?.[0]?.gate && r.tolls?.[0]?.booth === gate;
    tolls.push(...(r.tolls ?? []).slice(same ? 1 : 0));
    let skip = same ? gate : 0;
    for (const l of r.legs) {
      const off = coords.length;
      coords.push(...l.coords);
      legDist += l.dist; legTime += l.time;
      if (l.roads) roads.push(...l.roads);
      if (l.spans) spans.push(...l.spans.map((x) => ({ ...x, i: x.i + off })));
      if (l.traffic) traffic.push(...l.traffic.map((x) => ({ ...x, i: x.i + off })));
      if (l.controls) controls.push(...l.controls.map((x) => ({ ...x, i: x.i + off })));
      for (const st of l.steps) {
        if (skip && st.booth === skip) { skip = 0; continue; }
        if (st.maneuver === 'arrive' && !last) {
          const name = labels[k + 1];
          steps.push({ ...st, text: t('Arrive at stop {n}', { n: k + 1 }) + (name ? ' · ' + name : ''), maneuver: 'stop' });
        } else steps.push(st);
      }
    }
  });
  const leg: Leg = { kind: parts[0].legs[0]?.kind ?? 'drive', dist: legDist, time: legTime, coords, steps, roads };
  if (spans.length) leg.spans = spans;
  if (traffic.length) leg.traffic = traffic;
  if (controls.length) leg.controls = controls;
  const dist = parts.reduce((a, r) => a + r.dist, 0);
  const out: Route = { mode: parts[0].mode, dist, time: parts.reduce((a, r) => a + r.time, 0), via: parts.reduce((a, r) => (r.dist > a.dist ? r : a)).via, legs: [leg] };
  if (tolls.length) out.tolls = tolls;
  const walks = parts.flatMap((r, k) => (r.walks ?? []).map((w) => { const stop = w.at === 'start' ? k : k + 1; return stop && stop < parts.length ? { ...w, stop } : w; }));
  if (walks.length) out.walks = walks;
  const against = parts.flatMap((r) => r.againstLikelyOneWay ?? []);
  if (against.length) out.againstLikelyOneWay = against;
  if (parts.some((r) => r.tollsUnavoidable)) out.tollsUnavoidable = true;
  if (parts.some((r) => r.highwayLeft)) out.highwayLeft = parts.reduce((a, r) => a + (r.highwayLeft ?? 0), 0);
  if (parts.every((r) => r.baseTime !== undefined)) out.baseTime = parts.reduce((a, r) => a + r.baseTime!, 0);
  if (parts.every((r) => r.trafficShare !== undefined) && dist > 0) out.trafficShare = parts.reduce((a, r) => a + r.trafficShare! * r.dist, 0) / dist;
  return out;
}
const heading = (a: XY, b: XY) => Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
const tailHeading = (pts: XY[]) => { const n = pts.length; let i = n - 2; while (i > 0 && Math.hypot(pts[n - 1][0] - pts[i][0], pts[n - 1][1] - pts[i][1]) < 8) i--; return heading(pts[Math.max(0, i)], pts[n - 1]); };
const headHeading = (pts: XY[]) => { let i = 1; while (i < pts.length - 1 && Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]) < 8) i++; return heading(pts[0], pts[i]); };

/** Turn a list of oriented road parts into Google-style instructions. */
function turnSteps(parts: { ed: Edge; pts: XY[] }[], mode: Mode, cost: (e: Edge) => number): Step[] {
  if (!parts.length) return [{ text: t('Arrive at your destination'), dist: 0, time: 0, at: [0, 0], maneuver: 'arrive' }];
  const label = (e: Edge) => e.name || '';
  const kindOf = (e: Edge) => LABEL[e.cls] ?? 'road';
  const steps: Step[] = [];
  const h0 = headHeading(parts[0].pts);
  const dir = COMPASS[octant(h0)];
  let cur: Step = { text: label(parts[0].ed) ? t(`Head ${dir} on {road}`, { road: label(parts[0].ed) }) : t(`Head ${dir}`), dist: 0, time: 0, at: toLngLat(...parts[0].pts[0]), maneuver: 'depart', road: label(parts[0].ed) };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (i > 0) {
      const prev = parts[i - 1];
      let d = headHeading(p.pts) - tailHeading(prev.pts);
      d = ((d + 540) % 360) - 180; // + = left (counter-clockwise)
      const nm = label(p.ed), pn = label(prev.ed);
      const sameRoad = nm === pn && (nm !== '' || kindOf(p.ed) === kindOf(prev.ed));
      const ad = Math.abs(d);
      const enteringRamp = p.ed.cls === 'motorway_link' && prev.ed.cls !== 'motorway_link';
      const merging = p.ed.cls === 'motorway' && prev.ed.cls === 'motorway_link';
      const exiting = p.ed.cls === 'motorway_link' && prev.ed.cls === 'motorway';
      const newStep = (sameRoad && ad < 35 && !enteringRamp && !merging && !exiting) ? null
        : ad < 20 && !nm && !enteringRamp && !merging && !exiting && cur.dist < 30 ? null
        : ad < 20 && !enteringRamp && !merging && !exiting && (nm === pn || !nm) ? null : true;
      if (newStep) {
        steps.push(cur);
        const side = d > 0 ? 'left' : 'right';
        // whole sentences per case, so each language can order the words its own way
        const say = (base: string, withRoad: string) => (nm ? t(withRoad, { road: nm }) : t(base));
        let text: string, man: string;
        if (exiting) { text = say(`Take the exit on the ${side}`, `Take the exit on the ${side} toward {road}`); man = 'exit-' + side; }
        else if (enteringRamp) { text = say(`Take the ramp on the ${side}`, `Take the ramp on the ${side} to {road}`); man = 'ramp-' + side; }
        else if (merging) { text = say('Merge onto the highway', 'Merge onto {road}'); man = 'merge'; }
        else if (ad < 20) { text = say(mode === 'drive' ? 'Continue straight' : 'Continue', 'Continue onto {road}'); man = 'straight'; }
        else if (ad < 50) { text = say(`Slight ${side}`, `Slight ${side} onto {road}`); man = 'slight-' + side; }
        else if (ad < 140) { text = !nm && mode !== 'drive' && p.ed.cls === 'footway' ? t(`Turn ${side} onto the path`) : say(`Turn ${side}`, `Turn ${side} onto {road}`); man = 'turn-' + side; }
        else { text = mode === 'drive' ? say('Make a U-turn', 'Make a U-turn onto {road}') : say(`Turn sharp ${side}`, `Turn sharp ${side} onto {road}`); man = 'uturn'; }
        cur = { text, dist: 0, time: 0, at: toLngLat(...p.pts[0]), maneuver: man, road: nm };
      }
    }
    cur.dist += p.ed.len; cur.time += cost(p.ed);
  }
  steps.push(cur);
  const last = parts[parts.length - 1].pts;
  steps.push({ text: t('Arrive at your destination'), dist: 0, time: 0, at: toLngLat(...last[last.length - 1]), maneuver: 'arrive' });
  return steps;
}
