// What the citizens and vehicles of a save add up to, per building, road and line. Built in the worker from the raw
// readers (citizens.ts, vehicles.ts); the raw arrays are dropped afterwards and the page asks for one building at a time.
// Everything here is the moment the game saved, not an average.
import { BUILDING_COUNT } from './buildings';
import type { CityData, CityNow } from '../parse';
import { toLngLat } from '../geo';
import { LINE_COUNT } from './transport';
import { CF, location, type SavePeople } from './citizens';
import type { Locals } from './locals';
import type { Riders } from './riders';
import type { Movers } from './follow';
import type { Hauls } from './hauls';
import { VEHICLE_KINDS, type Fleet, type SavePaths } from './vehicles';

const NSEG = 36864; // NetManager.MAX_SEGMENT_COUNT (net.ts)

/** per building id, the buildings of the people linked to it (`start[b]`..`start[b + 1]` in `to`) */
export interface Links { start: Uint32Array; to: Uint16Array }

export interface SimPeople {
  /** living citizens, of which tourists, and how many were on the move */
  citizens: number; tourists: number; moving: number;
  /** workplace -> homes of its workers; school -> homes of its students; home -> its residents' workplaces and schools
   *  (matched buildings on both ends only) */
  workHomes: Links; schoolHomes: Links; homeWorks: Links; homeSchools: Links;
  /** per matched building: tourists there now (visiting it, or staying at it as a hotel), by Citizen.TouristType [b * 5 + type] */
  tourists5: Uint32Array;
  /** per segment: citizens on the move whose route uses it (people, not vehicles); null when the save's paths weren't read */
  segTrips: Uint32Array | null;
  /** per line id: passengers aboard its vehicles now; null when the save's vehicles couldn't be read */
  lineRiders: Uint32Array | null;
  /** lead vehicles by VEHICLE_KINDS; null when unread */
  vehicleKinds: Record<(typeof VEHICLE_KINDS)[number], number> | null;
  /** the routes people and vehicles are on, for Directions (set by loadSim; absent when the save's paths weren't read) */
  locals?: Locals;
  /** who is on each line's vehicles (set by loadSim like `locals`) */
  riders?: Riders;
  /** citizens on the move whose way can be shown (sim/follow.ts), of the `moving` ones */
  movers?: Movers;
  /** freight and city service vehicles on the move (set by loadSim like `locals`) */
  hauls?: { freight: Hauls; service: Hauls };
}

function links(by: Uint16Array, to: Uint16Array, flags: Uint32Array, ok: (b: number) => boolean): Links {
  const count = new Uint32Array(BUILDING_COUNT + 1);
  const keep = (c: number) => by[c] && to[c] && !(flags[c] & CF.dead) && ok(by[c]) && ok(to[c]);
  for (let c = 1; c < by.length; c++) if (keep(c)) count[by[c] + 1]++;
  for (let b = 0; b < BUILDING_COUNT; b++) count[b + 1] += count[b];
  const out = new Uint16Array(count[BUILDING_COUNT]), at = count.slice();
  for (let c = 1; c < by.length; c++) if (keep(c)) out[at[by[c]]++] = to[c];
  return { start: count, to: out };
}

/** `ok`: a save building id the map matched (only those are linked) */
export function aggregatePeople(p: SavePeople, paths: SavePaths | null, fleet: Fleet | null, ok: (b: number) => boolean): SimPeople {
  let citizens = 0, tourists = 0;
  const tourists5 = new Uint32Array(BUILDING_COUNT * 5);
  for (let c = 1; c < p.flags.length; c++) {
    const f = p.flags[c];
    if (!f || f & CF.dead) continue;
    citizens++;
    if (!(f & CF.tourist)) continue;
    tourists++;
    // Citizen.CurrentLocation: a tourist "at home" is at its hotel (Citizen.cs:470)
    const at = location(f) === 2 ? p.visit[c] : location(f) === 0 ? p.hotel[c] : 0;
    // matched buildings only: on a `near` save the same id can be another building on the map
    if (at && ok(at)) tourists5[at * 5 + Math.min(4, p.touristType[c])]++;
  }
  let segTrips: Uint32Array | null = null;
  if (paths) {
    segTrips = new Uint32Array(NSEG);
    const seen = new Uint32Array(NSEG); // trip number + 1 that last counted the segment (a route can pass one twice)
    const { citizen, path } = p.trips;
    for (let t = 0; t < citizen.length; t++) {
      for (let u: number = path[t], g = 0; u && g < 4096; u = paths.next[u], g++) {
        const s0: number = paths.start[u];
        if (s0 < 0) break;
        for (let k = 0; k < paths.count[u]; k++) {
          const sg = paths.posSeg[s0 + k];
          if (seen[sg] !== t + 1) { seen[sg] = t + 1; segTrips[sg]++; }
        }
      }
    }
  }
  let lineRiders: Uint32Array | null = null, vehicleKinds: SimPeople['vehicleKinds'] = null;
  if (fleet) {
    lineRiders = new Uint32Array(LINE_COUNT);
    vehicleKinds = Object.fromEntries(VEHICLE_KINDS.map((k) => [k, 0])) as NonNullable<SimPeople['vehicleKinds']>;
    for (let i = 0; i < fleet.n; i++) {
      vehicleKinds[VEHICLE_KINDS[fleet.kind[i]]]++;
      if (fleet.line[i]) lineRiders[fleet.line[i]] += fleet.transferSize[i];
    }
  }
  return {
    citizens, tourists, moving: p.trips.citizen.length,
    workHomes: links(p.work, p.home, p.flags, ok), schoolHomes: links(p.school, p.home, p.flags, ok),
    homeWorks: links(p.home, p.work, p.flags, ok), homeSchools: links(p.home, p.school, p.flags, ok),
    tourists5, segTrips, lineRiders, vehicleKinds,
  };
}

/** what a commute view shows: a building's workers' or students' homes, or where its residents work or study */
export type CommuteKind = 'workers' | 'students' | 'jobs' | 'schools';

export interface Commute {
  kind: CommuteKind; building: number;
  /** the building asked about, and each linked building with how many people link to it (most first) */
  from: [number, number];
  places: { id: number; n: number; at: [number, number] }[];
  /** people linked; half of them are within `median` metres in a straight line (an estimate of distance, not of travel) */
  total: number; median: number;
}

/** building centres from the export (an average of its footprint points), keyed by building id */
export function buildingCentres(city: CityData): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  for (const b of city.buildings) {
    if (!b.pts.length) continue;
    let x = 0, z = 0;
    for (const p of b.pts) { x += p.x; z += p.z; }
    out.set(b.id, [x / b.pts.length, z / b.pts.length]);
  }
  return out;
}

/** one building's commute view; null for a bad id or a building the export doesn't place */
export function commuteOf(sp: SimPeople, centres: Map<number, [number, number]>, b: number, kind: CommuteKind): Commute | null {
  if (!Number.isInteger(b) || b < 1 || b >= BUILDING_COUNT) return null;
  const l = kind === 'workers' ? sp.workHomes : kind === 'students' ? sp.schoolHomes : kind === 'jobs' ? sp.homeWorks : sp.homeSchools;
  const per = new Map<number, number>();
  for (let k = l.start[b]; k < l.start[b + 1]; k++) per.set(l.to[k], (per.get(l.to[k]) ?? 0) + 1);
  return commuteTo(per, centres, b, kind);
}
/** the same from a Cities: Skylines II save */
export function commuteOfNow(trips: CityNow['trips'], centres: Map<number, [number, number]>, b: number, kind: CommuteKind): Commute | null {
  const home = kind === 'jobs' || kind === 'schools', school = kind === 'students' || kind === 'schools' ? 1 : 0;
  return commuteTo(new Map(trips.filter((r) => r.school === school && (home ? r.home : r.to) === b).map((r) => [home ? r.to : r.home, r.n])), centres, b, kind);
}
/** `per`: people by the building at the other end */
function commuteTo(per: Map<number, number>, centres: Map<number, [number, number]>, b: number, kind: CommuteKind): Commute | null {
  const c0 = centres.get(b), dist: [metres: number, people: number][] = [];
  if (!c0) return null;
  for (const [to, n] of per) {
    const c = centres.get(to);
    if (!c) { per.delete(to); continue; }
    dist.push([Math.hypot(c[0] - c0[0], c[1] - c0[1]), n]);
  }
  // the median person, counted and never written out one by one: a shared city can claim any number
  dist.sort((a, b) => a[0] - b[0]);
  const total = dist.reduce((sum, [, n]) => sum + n, 0);
  let i = 0;
  for (let past = dist[0]?.[1] ?? 0; past <= Math.floor(total / 2) && i < dist.length - 1; past += dist[i][1]) i++;
  const places = [...per].sort((a, b) => b[1] - a[1]).map(([id, n]) => { const c = centres.get(id)!; return { id, n, at: toLngLat(c[0], c[1]) as [number, number] }; });
  return { kind, building: b, from: toLngLat(c0[0], c0[1]) as [number, number], places, total, median: dist[i]?.[0] ?? 0 };
}
