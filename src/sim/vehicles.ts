// Vehicles on the road and the paths they follow, for direction-aware traffic (sim/directional.ts).
// VehicleManager.Data.Serialize and PathManager.Data.Serialize (format 121034). Older formats lay the vehicle
// records out differently: they throw, and traffic stays per segment as before.
import { SaveError, section, endSection, type SaveData } from './reader';

/** path units: the game's own number, and what mods that lift the limit write into the same section. Twice as many is known
 *  from a real save; four and eight times are read in case there are such mods */
const PATHS = [262144, 524288, 1048576, 2097152] as const;
/** slots for driving and for parked vehicles: the game's own, and those of the More Vehicles mod, which writes its longer
 *  arrays into the same section. The save names the mod, but a renamed copy of it would be missed: the size that reads up to
 *  the section's very end is the right one */
const SLOTS = [[16384, 32768], [65536, 65536]] as const;
const SPAWNED = 0x4, WAITING_PATH = 0x100, UNDERGROUND = 0x10000000;

export interface SaveVehicles {
  /** SimulationManager.m_currentFrameIndex */
  frame: number;
  /** one entry per spawned road vehicle with a path (trailers and cargo carried on another vehicle left out) */
  n: number;
  path: Uint32Array; pathIndex: Uint8Array; // m_path, m_pathPositionIndex (>> 1 = position in the unit)
  velX: Float32Array; velZ: Float32Array; posX: Float32Array; posZ: Float32Array;
  block: Uint8Array; // m_blockCounter: simulation steps in a row it couldn't move (resets when it moves)
  onLine: Uint8Array; // 1: runs on a transit line
  length: Uint8Array; // metres, a guess from the vehicle type (the save has no sizes)
  /** everything on wheels, rails, water or in the air that can be seen: driving, waiting or parked */
  cars: Cars;
  /** every vehicle that leads (not a trailer, not cargo carried on another vehicle), spawned or not */
  fleet: Fleet;
  /** lorries, their loads aboard trains and ships, and city service vehicles, for sim/hauls.ts */
  work: WorkVehicles;
}
/** vehicles off transit lines with a job (m_transferType), those carried on a train, ship or plane too: then x, z, path
 *  and pathIndex are the carrier's, and `own`, `ownIndex` the way on from where it unloads. `flags`: Vehicle.Flags,
 *  WaitingPath when either is still searching, Spawned as the one that moves; `size`: m_transferSize */
export interface WorkVehicles { n: number; type: Uint8Array; size: Uint16Array; flags: Uint32Array; target: Uint16Array; x: Float32Array; z: Float32Array; path: Uint32Array; pathIndex: Uint8Array; own: Uint32Array; ownIndex: Uint8Array }
/** what a vehicle is, from its prefab name (the save stores no type); order matters, first match wins. ponytail: a guess
 *  by name — a mod vehicle whose name says nothing (a farm truck named after a car model) lands in `car` */
export const VEHICLE_KINDS = ['balloon', 'blimp', 'plane', 'helicopter', 'ship', 'monorail', 'cablecar', 'metro', 'train', 'tram', 'tourbus', 'bus', 'fire', 'ambulance', 'police', 'hearse', 'garbage', 'post', 'taxi', 'truck', 'bicycle', 'car'] as const;
const KIND_RE = [/Balloon/i, /Blimp/i, /Aircraft|Airplane|Plane|Jet/i, /Helicopter/i, /Ship|Ferry|Boat/i, /Monorail/i, /Cable.?Car/i, /Metro/i, /Train/i, /Tram/i, /Sightseeing|Tour/i, /Bus|Coach/i, /Fire/i, /Ambulance/i, /Police/i, /Hearse/i, /Garbage/i, /Post|Mail/i, /Taxi/i,
  /Truck|Lorry|Cargo|\bVan\b|Tractor/i, /Bicycle|(?<!Motor)Bike/i];
/** private vehicles whose names read like work ones */
const PRIVATE_RE = /Camper|Cybertruck|Motorbike|Motorcycle/i;
export const vehicleKind = (info: string) => { const i = PRIVATE_RE.test(info) ? -1 : KIND_RE.findIndex((r) => r.test(info)); return i < 0 ? KIND_RE.length : i; };
export interface Fleet {
  n: number;
  /** index into VEHICLE_KINDS */
  kind: Uint8Array;
  /** m_sourceBuilding / m_targetBuilding (0 = none; on a transit line the target is the node of the stop it heads for), m_transportLine (0 = none) */
  source: Uint16Array; target: Uint16Array; line: Uint16Array;
  /** position (metres) */
  x: Float32Array; z: Float32Array;
  /** m_transferType (TransferManager.TransferReason) and m_transferSize summed over the vehicle's trailers: passengers
   *  aboard on transit, the load on cargo */
  transferType: Uint8Array; transferSize: Uint32Array;
  /** first citizen units (passenger lists) of vehicle i and its trailers: units[unitStart[i]]..units[unitStart[i + 1]] */
  unitStart: Uint32Array; units: Uint32Array;
  /** m_path (0 = none, or still being searched), m_pathPositionIndex */
  path: Uint32Array; pathIndex: Uint8Array;
}
export interface SavePaths {
  /** per path unit: first position in pos*, position count, next unit */
  start: Int32Array; count: Uint8Array; next: Uint32Array;
  posSeg: Uint16Array; posLane: Uint8Array;
  /** where on the segment the step ends: 255 = its end node, 0 = its start node (so which way the lane is travelled) */
  posOffset: Uint8Array;
  /** per path unit: NetInfo.LaneType bits the search was for (1 vehicle, 2 pedestrian, ...) */
  laneTypes: Uint8Array;
  /** per path unit: VehicleInfo.VehicleType bits the search was for (1 car, 2 metro, 4 train, 64 tram, ...) */
  vehicleTypes: Uint32Array;
}

/** turn: a quaternion each (x, y, z, w, the game's left-handed axes); seed: picks one of the model's colours; line: whose colour it has (0 = none) */
export interface Cars { names: (string | null)[]; prefab: Uint16Array; x: Float32Array; y: Float32Array; z: Float32Array; turn: Float32Array; seed: Uint32Array; line: Uint16Array }

/** a rough length by vehicle type: buses and coaches, lorries and service trucks, else a car */
const lengthOf = (info: string) => (/bus|coach|tram/i.test(info) ? 12 : /truck|lorry|cargo|garbage|fire|semi|tanker|hearse|post/i.test(info) ? 9 : 5);

export function readVehicles(sd: SaveData): SaveVehicles {
  try { return vehiclesOf(sd, ...SLOTS[0]); } catch (err) { try { return vehiclesOf(sd, ...SLOTS[1]); } catch { throw err; } }
}

function vehiclesOf(sd: SaveData, NV: number, NPARKED: number): SaveVehicles {
  if (sd.version < 121033) throw new SaveError('unsupported-version', 'vehicle records of this save format are not read');
  const sm = section(sd, 'SimulationManager');
  if (!sm) throw new SaveError('corrupt', 'no SimulationManager section');
  sm.s.u32(); const frame = sm.s.u32() >>> 0;
  const sec = section(sd, 'VehicleManager');
  if (!sec) throw new SaveError('corrupt', 'no VehicleManager section');
  const { s, end } = sec;
  const flags = s.eaU32(2 * (NV - 1)); // m_flags, then m_flags2
  const parked = s.eaU16(NPARKED - 1);
  const live: number[] = [];
  for (let k = 0; k < NV - 1; k++) if (flags[k]) live.push(k);
  let nParked = 0;
  for (let k = 0; k < NPARKED - 1; k++) if (parked[k]) nParked++;
  const infoIdx = s.eaU16(live.length + nParked);
  const names: (string | null)[] = [];
  for (let k = s.u16(); k > 0; k--) names.push(s.ustr());
  const n = live.length;
  s.eaU8(n); s.eaU16(n); s.eaU8(n); s.eaU8(n); s.eaU16(n); // gate index, race team, teammate, racer index, water source
  const keep: number[] = [];
  const tmp = { path: new Uint32Array(n), pi: new Uint8Array(n), vx: new Float32Array(n), vz: new Float32Array(n), px: new Float32Array(n), pz: new Float32Array(n), block: new Uint8Array(n), len: new Uint8Array(n) };
  const trailers = new Set<number>();
  const fk = new Uint8Array(n), fsrc = new Uint16Array(n), fdst = new Uint16Array(n), fline = new Uint16Array(n), ftype = new Uint8Array(n), fsize = new Uint16Array(n), ftrail = new Uint16Array(n), fparent = new Uint16Array(n), funit = new Uint32Array(n);
  const seen: number[][] = []; // prefab, x, y, z, turn (4), seed, line
  for (let k = 0; k < n; k++) {
    tmp.vx[k] = s.f32(); s.f32(); tmp.vz[k] = s.f32(); // velocity
    tmp.px[k] = s.f32(); const py = s.f32(); tmp.pz[k] = s.f32(); // position
    const turn = [s.f32(), s.f32(), s.f32(), s.f32()];
    s.skip(4 + 16 * 4); // angle velocity, target positions 0-3
    fsrc[k] = s.u16(); fdst[k] = s.u16(); fline[k] = s.u16(); fsize[k] = s.u16(); ftype[k] = s.u8(); s.u8(); // wait counter
    tmp.block[k] = s.u8();
    funit[k] = s.u24();
    tmp.path[k] = s.u24(); tmp.pi[k] = s.u8(); s.u8(); // path, position index, last path offset
    const trailing = s.u16(), cargoParent = s.u16(); s.u16(); // custom
    if (trailing) trailers.add(trailing);
    ftrail[k] = trailing; fparent[k] = cargoParent;
    fk[k] = vehicleKind(names[infoIdx[k]] ?? '');
    const f = flags[live[k]];
    if (!cargoParent && f & SPAWNED && !(f & UNDERGROUND)) seen.push([infoIdx[k], tmp.px[k], py, tmp.pz[k], ...turn, fsize[k], fline[k]]);
    if (cargoParent || !(f & SPAWNED) || (f & WAITING_PATH) || !tmp.path[k]) continue;
    const info = names[infoIdx[k]] ?? '';
    if (/bicycle|bike|aircraft|airplane|helicopter|ship|ferry|train|metro|monorail|cable|blimp|balloon|rocket/i.test(info)) continue;
    tmp.len[k] = lengthOf(info);
    keep.push(k);
  }
  // parked vehicles, the last first: position, rotation, owner (the prefabs are in slot order)
  for (let k = NPARKED - 1, i = n + nParked - 1; k > 0; k--) if (parked[k - 1]) seen.push([infoIdx[i--], s.f32(), s.f32(), s.f32(), s.f32(), s.f32(), s.f32(), s.f32(), s.u24() & 0xffff, 0]);
  s.u32(); s.u32(); s.u8(); s.u32(); s.u32(); // traffic flow totals, vehicle counts
  endSection(s, end, 'VehicleManager');
  const ids = keep.filter((k) => !trailers.has(live[k] + 1));
  // vehicle id = slot + 1; a lead's trailers add their load to it (a metro's cars, a train's wagons)
  const slot = new Map<number, number>(live.map((v, k) => [v + 1, k]));
  const leads: number[] = [];
  for (let k = 0; k < n; k++) if (!fparent[k] && !trailers.has(live[k] + 1)) leads.push(k);
  const fleet: Fleet = { n: leads.length, kind: new Uint8Array(leads.length), source: new Uint16Array(leads.length), target: new Uint16Array(leads.length),
    line: new Uint16Array(leads.length), x: new Float32Array(leads.length), z: new Float32Array(leads.length), transferType: new Uint8Array(leads.length), transferSize: new Uint32Array(leads.length), unitStart: new Uint32Array(leads.length + 1), units: new Uint32Array(0), path: new Uint32Array(leads.length), pathIndex: new Uint8Array(leads.length) };
  const units: number[] = [];
  leads.forEach((k, i) => {
    let size = fsize[k];
    if (funit[k]) units.push(funit[k]);
    for (let t = ftrail[k], g = 0; t && g < 64; g++) { const j = slot.get(t); if (j === undefined) break; size += fsize[j]; if (funit[j]) units.push(funit[j]); t = ftrail[j]; }
    fleet.unitStart[i + 1] = units.length;
    fleet.kind[i] = fk[k]; fleet.source[i] = fsrc[k]; fleet.target[i] = fdst[k]; fleet.line[i] = fline[k]; fleet.x[i] = tmp.px[k]; fleet.z[i] = tmp.pz[k]; fleet.transferType[i] = ftype[k]; fleet.transferSize[i] = size; fleet.path[i] = flags[live[k]] & WAITING_PATH ? 0 : tmp.path[k]; fleet.pathIndex[i] = tmp.pi[k];
  });
  fleet.units = Uint32Array.from(units);
  const jobs: number[] = [];
  for (let k = 0; k < n; k++) if (!trailers.has(live[k] + 1) && !fline[k] && ftype[k] !== 255) jobs.push(k);
  const by = jobs.map((k) => (fparent[k] ? slot.get(fparent[k]) ?? k : k)); // the vehicle that does the moving
  const work: WorkVehicles = { n: jobs.length, type: Uint8Array.from(jobs, (k) => ftype[k]), flags: Uint32Array.from(jobs, (k, i) => (flags[live[k]] & ~SPAWNED) | (flags[live[by[i]]] & (WAITING_PATH | SPAWNED))), size: Uint16Array.from(jobs, (k) => fsize[k]),
    target: Uint16Array.from(jobs, (k) => fdst[k]), x: Float32Array.from(by, (k) => tmp.px[k]), z: Float32Array.from(by, (k) => tmp.pz[k]), path: Uint32Array.from(by, (k) => tmp.path[k]), pathIndex: Uint8Array.from(by, (k) => tmp.pi[k]),
    own: Uint32Array.from(jobs, (k, i) => (by[i] === k ? 0 : tmp.path[k])), ownIndex: Uint8Array.from(jobs, (k) => tmp.pi[k]) };
  // the game now and then flings the back of a bus out of the world: that one is nowhere to be seen
  const there = seen.filter((c) => Math.max(...c.slice(1, 4).map(Math.abs)) < 20000);
  const cars: Cars = { names, prefab: Uint16Array.from(there, (c) => c[0]), x: Float32Array.from(there, (c) => c[1]), y: Float32Array.from(there, (c) => c[2]), z: Float32Array.from(there, (c) => c[3]), turn: Float32Array.from(there.flatMap((c) => c.slice(4, 8))), seed: Uint32Array.from(there, (c) => c[8]), line: Uint16Array.from(there, (c) => c[9]) };
  const pick = <T extends Uint8Array | Uint32Array | Float32Array>(a: T, ctor: new (n: number) => T) => { const o = new ctor(ids.length); ids.forEach((k, i) => (o[i] = a[k])); return o; };
  return { frame, n: ids.length, path: pick(tmp.path, Uint32Array), pathIndex: pick(tmp.pi, Uint8Array), velX: pick(tmp.vx, Float32Array), velZ: pick(tmp.vz, Float32Array),
    posX: pick(tmp.px, Float32Array), posZ: pick(tmp.pz, Float32Array), block: pick(tmp.block, Uint8Array), onLine: Uint8Array.from(ids, (k) => (fline[k] ? 1 : 0)), length: pick(tmp.len, Uint8Array), cars, fleet, work };
}

export function readPaths(sd: SaveData): SavePaths {
  let first: unknown;
  for (const n of PATHS) try { return pathsOf(sd, n); } catch (err) { first ??= err; }
  throw first;
}

function pathsOf(sd: SaveData, NPATH: number): SavePaths {
  const sec = section(sd, 'PathManager');
  if (!sec) throw new SaveError('corrupt', 'no PathManager section');
  const { s, end } = sec;
  const used = sd.version < 121011 ? s.eaU8(NPATH - 1) : s.eaU16(NPATH - 1);
  const start = new Int32Array(NPATH).fill(-1), count = new Uint8Array(NPATH), next = new Uint32Array(NPATH);
  const seg: number[] = [], lane: number[] = [], offset: number[] = [], laneTypes = new Uint8Array(NPATH), vehicleTypes = new Uint32Array(NPATH);
  for (let u = 1; u < NPATH; u++) {
    if (!used[u - 1]) continue;
    s.u8(); laneTypes[u] = s.u8(); vehicleTypes[u] = sd.version >= 113001 ? s.u32() : s.u16(); // path-find flags, lane types, vehicle types
    const pc = s.u8(); next[u] = s.u24(); s.u32(); s.f32(); s.u8(); // count, next unit, build index, length, speed
    start[u] = seg.length; count[u] = pc;
    for (let k = 0; k < pc; k++) { seg.push(s.u16()); offset.push(s.u8()); lane.push(s.u8()); } // segment, offset, lane
  }
  // the last section has no next tag to land on: its end tag must be the string after the one that closed the section before
  if (end === null && s.dv.getUint16(s.p) !== s.dv.getUint16(sd.sections.get('PathManager')! - 2) + 1) throw new SaveError('corrupt', 'PathManager: parse misaligned');
  endSection(s, end, 'PathManager');
  return { start, count, next, posSeg: Uint16Array.from(seg), posLane: Uint8Array.from(lane), posOffset: Uint8Array.from(offset), laneTypes, vehicleTypes };
}
