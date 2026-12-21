// What the citizens and vehicles of a save add up to, per building, road and line. Built in the worker from the raw
// readers (citizens.ts, vehicles.ts); the raw arrays are dropped afterwards and the page asks for one building at a time.
// Everything here is the moment the game saved, not an average.
import { BUILDING_COUNT } from './buildings';
import { LINE_COUNT } from './transport';
import { CF, location, type SavePeople } from './citizens';
import { VEHICLE_KINDS, type Fleet, type SavePaths } from './vehicles';

const NSEG = 36864; // NetManager.MAX_SEGMENT_COUNT (net.ts)

/** per building id, the home buildings of the people linked to it (`start[b]`..`start[b + 1]` in `home`) */
export interface Links { start: Uint32Array; home: Uint16Array }

export interface SimPeople {
  /** living citizens, of which tourists, and how many were on the move */
  citizens: number; tourists: number; moving: number;
  /** workplace -> homes of its workers; school -> homes of its students (matched buildings on both ends only) */
  workHomes: Links; schoolHomes: Links;
  /** per matched building: tourists there now (visiting it, or staying at it as a hotel), by Citizen.TouristType [b * 5 + type] */
  tourists5: Uint32Array;
  /** per segment: citizens on the move whose route uses it (people, not vehicles); null when the save's paths weren't read */
  segTrips: Uint32Array | null;
  /** per line id: passengers aboard its vehicles now; null when the save's vehicles couldn't be read */
  lineRiders: Uint32Array | null;
  /** lead vehicles by VEHICLE_KINDS; null when unread */
  vehicleKinds: Record<(typeof VEHICLE_KINDS)[number], number> | null;
}

function links(by: Uint16Array, home: Uint16Array, flags: Uint32Array, ok: (b: number) => boolean): Links {
  const count = new Uint32Array(BUILDING_COUNT + 1);
  const keep = (c: number) => by[c] && home[c] && !(flags[c] & CF.dead) && ok(by[c]) && ok(home[c]);
  for (let c = 1; c < by.length; c++) if (keep(c)) count[by[c] + 1]++;
  for (let b = 0; b < BUILDING_COUNT; b++) count[b + 1] += count[b];
  const out = new Uint16Array(count[BUILDING_COUNT]), at = count.slice();
  for (let c = 1; c < by.length; c++) if (keep(c)) out[at[by[c]]++] = home[c];
  return { start: count, home: out };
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
    tourists5, segTrips, lineRiders, vehicleKinds,
  };
}

/** homes of a building's workers and students, for the page (one building at a time); null for an id that isn't a building slot */
export function buildingLinks(sp: SimPeople, b: number) {
  if (!Number.isInteger(b) || b < 1 || b >= BUILDING_COUNT) return null;
  const of = (l: Links) => l.home.slice(l.start[b], l.start[b + 1]);
  return { workHomes: of(sp.workHomes), schoolHomes: of(sp.schoolHomes), tourists: Array.from(sp.tourists5.subarray(b * 5, b * 5 + 5)) };
}
