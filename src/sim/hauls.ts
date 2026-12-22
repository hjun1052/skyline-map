// Freight and city services on the road when the game saved: what each vehicle carries or does, and the way it still had
// ahead. Built in the worker with the save's paths; the page gets counts, and the ways when it plays them (flow-ui.ts).
import type { CityData } from '../parse';
import { simplify } from '../geo';
import { along, FLOW_KINDS, near, type Flow, type FollowMap } from './follow';
import type { SaveNet } from './net';
import type { SavePaths, WorkVehicles } from './vehicles';

type XY = [number, number];
/** by TransferManager.TransferReason; the last freight kind is those on the way back with nothing aboard
 *  (a post van's load is what it has collected, so its mail stays mail) */
export const FREIGHT = ['goods', 'farm', 'forest', 'ore', 'oil', 'mail', 'empty'] as const;
const FREIGHT_OF: Record<number, number> = { 17: 0, 105: 0, 16: 1, 32: 1, 97: 1, 98: 1, 108: 1, 15: 2, 37: 2, 99: 2, 100: 2, 14: 3, 19: 3, 103: 3, 104: 3, 13: 4, 31: 4, 101: 4, 102: 4, 92: 5, 93: 5, 94: 5, 95: 5, 96: 5 };
export const SERVICES = ['police', 'fire', 'ambulance', 'hearse', 'garbage', 'upkeep', 'other'] as const;
const SERVICE_OF: Record<number, number> = { 1: 0, 62: 0, 11: 1, 68: 1, 71: 1, 2: 2, 67: 2, 72: 2, 3: 3, 42: 3, 0: 4, 38: 4, 106: 4, 64: 5, 65: 5, 66: 5, 87: 5, 69: 6, 70: 6, 73: 6, 114: 6 };
/** snow, road maintenance and flood water: these vehicles' target may be a road segment, not a building */
const TO_ROAD = new Set([64, 66, 73]), MAIL = 92;
/** Vehicle.Flags: Spawned, Emergency1 | Emergency2 (the blue lights are on), WaitingPath, GoingBack, Importing, Exporting */
const SPAWNED = 4, EMERGENCY = 0xc0, SEARCHING = 0x100, BACK = 0x40000, IMPORT = 0x100000, EXPORT = 0x200000;
const ROAD = FLOW_KINDS.indexOf('drive'), RAIL = FLOW_KINDS.indexOf('rail'), WATER = FLOW_KINDS.indexOf('water'), AIR = FLOW_KINDS.indexOf('air');

/** metres: a wider gap left by demolished roads isn't drawn */
const MAX_GAP = 1000;

/** per kind: how many are on the way, how many of them can be shown, came from or go outside the city, or are on an
 *  emergency; `waiting`, not among them: not out yet, most of them lorries queueing for room to enter the city */
export interface HaulCount { all: number; waiting: number; shown: number; imported: number; exported: number; emergency: number }
export interface Hauls {
  counts: HaulCount[];
  /** the ones whose way is on the map: it follows seg[start[i]]..seg[start[i + 1]], each covered by `pace` (FLOW_KINDS) */
  kind: Uint8Array; x: Float32Array; z: Float32Array; to: Uint16Array;
  start: Uint32Array; seg: Uint16Array; pace: Uint8Array;
  /** lanes inside cargo stations, at sea and in the air, which the export leaves out: a straight line between the save's nodes */
  extra: Map<number, [XY, XY]>;
}

/** `ok`: a matched segment; `lanes`: its lanes; `building`: a save building's id on this map, 0 when it isn't matched */
export function haulsOf(which: 'freight' | 'service', w: WorkVehicles, paths: SavePaths, net: SaveNet, city: CityData, lanes: (seg: number) => { vType: string }[] | undefined, ok: (seg: number) => boolean, building: (b: number) => number): Hauls {
  const freight = which === 'freight', of = freight ? FREIGHT_OF : SERVICE_OF;
  const segs = new Map(city.segs.map((s) => [s.id, s])), extra: Hauls['extra'] = new Map(), known = new Map<number, number>();
  const counts = (freight ? FREIGHT : SERVICES).map((): HaulCount => ({ all: 0, waiting: 0, shown: 0, imported: 0, exported: 0, emergency: 0 }));
  /** what a segment is covered by; -1: this map lacks it or has another there; -2: gone from the save too, demolished after
   *  the way was planned (the game sends the vehicle another way once it gets there) */
  const look = (id: number): number => {
    const s = segs.get(id), a = net.segStart[id], b = net.segEnd[id];
    if (!a || !b) return -2;
    if (s) return !ok(id) || s.path || s.pts.length < 2 ? -1 : (lanes(id) ?? []).some((l) => /Train/.test(l.vType)) ? RAIL : ROAD;
    const name = net.prefabNames[net.segPrefab[id]] ?? '', m = /Ship/.test(name) ? WATER : /Airplane/.test(name) ? AIR : /^Cargo Connection/.test(name) ? ROAD : -1;
    if (m >= 0) extra.set(id, [[net.nodeX[a], net.nodeZ[a]], [net.nodeX[b], net.nodeZ[b]]]);
    return m;
  };
  const kind: number[] = [], x: number[] = [], z: number[] = [], to: number[] = [], start = [0], seg: number[] = [], pace: number[] = [];
  const apart = (p: number, q: number) => Math.min(...[net.segStart[p], net.segEnd[p]].flatMap((a) => [net.segStart[q], net.segEnd[q]].map((b) => Math.hypot(net.nodeX[a] - net.nodeX[b], net.nodeZ[a] - net.nodeZ[b]))));
  /** adds what is left of a path; false when the map lacks some of it, or roads demolished or rebuilt elsewhere
   *  leave a gap too wide to draw straight */
  const ahead = (u: number, index: number, from: number): boolean => {
    for (let p = index === 255 ? 0 : index >> 1, g = 0; u; u = paths.next[u], g++, p = 0) {
      if (paths.start[u] < 0 || g > 4096) return false;
      for (; p < paths.count[u]; p++) {
        const id = paths.posSeg[paths.start[u] + p];
        let m = known.get(id);
        if (m === undefined) known.set(id, m = look(id));
        if (m === -1) return false;
        const last = seg.length > from ? seg[seg.length - 1] : -1;
        if (m === -2 || last === id) continue;
        if (last >= 0 && apart(last, id) > MAX_GAP) return false;
        seg.push(id); pace.push(m);
      }
    }
    return true;
  };
  for (let i = 0; i < w.n; i++) {
    let k: number | undefined = of[w.type[i]];
    if (k === undefined) continue;
    const f = w.flags[i], from = seg.length;
    const empty = freight && !!(f & BACK) && !w.size[i] && w.type[i] !== MAIL;
    if (empty) k = FREIGHT.length - 1;
    const c = counts[k];
    if (!(f & SPAWNED)) { c.waiting++; continue; }
    c.all++;
    if (freight && !empty) { if (f & IMPORT) c.imported++; else if (f & EXPORT) c.exported++; }
    if (!freight && f & EMERGENCY) c.emergency++;
    if (!w.path[i] || f & SEARCHING || !ahead(w.path[i], w.pathIndex[i], from) || (w.own[i] && !ahead(w.own[i], w.ownIndex[i], from)) || seg.length === from) { seg.length = pace.length = from; continue; }
    c.shown++;
    kind.push(k); x.push(w.x[i]); z.push(w.z[i]); to.push(TO_ROAD.has(w.type[i]) ? 0 : building(w.target[i])); start.push(seg.length);
  }
  return { counts, kind: Uint8Array.from(kind), x: Float32Array.from(x), z: Float32Array.from(z), to: Uint16Array.from(to), start: Uint32Array.from(start), seg: Uint16Array.from(seg), pace: Uint8Array.from(pace), extra };
}

/** everyone's way as the animation plays it: a piece for each stretch by road, rail, water or air */
export function haulFlow(h: Hauls, map: FollowMap, centres: Map<number, [number, number]>): Flow {
  const n = h.kind.length, at = new Float32Array(n * 2), start = [0], from = [0], kind: number[] = [], pace: number[] = [], out: number[] = [];
  const road = (id: number): XY[] => map.segs.get(id)?.pts.map((q): XY => [q.x, q.z]) ?? h.extra.get(id)!;
  for (let i = 0; i < n; i++) {
    const goal = centres.get(h.to[i]) ?? null, z = h.start[i + 1];
    let p: XY = [h.x[i], h.z[i]];
    at.set(p, i * 2);
    for (let k = h.start[i], j = k; k < z; k = j) {
      while (j < z && h.pace[j] === h.pace[k]) j++;
      // up to where the next stretch begins: the point of this one's last road closest to it
      const last = road(h.seg[j - 1]), end = j < z ? road(h.seg[j]).reduce((b, q) => (near(last, q).d < near(last, b).d ? q : b)) : goal;
      const pts = along(Array.from(h.seg.subarray(k, j), road), p, end), e = pts[pts.length - 1];
      if (j === z && goal && Math.hypot(goal[0] - e[0], goal[1] - e[1]) < 150) pts.push(goal);
      p = pts[pts.length - 1];
      for (const q of simplify(pts.slice(1), 3)) out.push(q[0], q[1]);
      from.push(out.length / 2); kind.push(h.kind[i]); pace.push(h.pace[k]);
    }
    start.push(kind.length);
  }
  return { lost: 0, at, start: Uint32Array.from(start), way: Uint32Array.from(kind, (_, i) => i), from: Uint32Array.from(from), kind: Uint8Array.from(kind), pace: Uint8Array.from(pace), pts: Float32Array.from(out) };
}
