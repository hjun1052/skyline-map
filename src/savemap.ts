// A Cities: Skylines save (.crp) opened as a map, without an export (experimental): the same CityData a .cslmap gives.
//
// A save has every road, building, line and the ground, but only the *name* of each road or building type: what a type is
// (its class, width and lanes, or its service) is in the game's and the Workshop's files. That comes from
// src/asset-names.json (tools/asset-names.ts). A type that isn't in it is estimated from its variants, from similar names
// and from what the save shows of it: lanes, the routes on them, residents and workers. `extras.guessed` counts those.
//
// What no save holds: names the game made up itself (districts, parks, lines) and the usual colour of a line type.
import { readCrp, readSaveMeta, openSaveData, section, endSection, Stream, SaveError, ASSET_DATA, ASSET_SAVE_META, type SaveData } from './sim/reader';
import { readNet, segmentPoints, segmentLanes, type SaveNet } from './sim/net';
import { readBuildings, buildingCorners, type SaveBuildings } from './sim/buildings';
import { md5 } from './sim/md5';
import { readTransport, LINE_CREATED } from './sim/transport';
import { readPaths, type SavePaths } from './sim/vehicles';
import { readGrids, NAT_RES } from './sim/grids';
import { readDistrictData, PARK_TYPES } from './sim/city';
import { readOccupancy, type BuildingOccupancy } from './sim/citizens';
import { builtOrder } from './built';
import type { OneWayResult } from './oneway';
import { FormatError } from './vellummap';
import type { AssetFiles } from './asset-files';
import { waterDepth, type CArea, type CBuilding, type CityData, type CityExtras, type CLane, type CNode, type CSeg, type CSegType, type CTransport, type Unnamed } from './parse';
import { t } from './i18n';

interface RoadFact { icls: string; width: number; highway: boolean; lanes: CLane[] }
interface BuildingFact { srv: string; subsrv: string; icls: string }
export interface Names { roads: Record<string, RoadFact>; buildings: Record<string, BuildingFact>; skip: Set<string> }
/** src/asset-names.json: `lanes` are "type|vehicles|direction|position|width|speed", which `roads` count into; `buildings`
 *  are the names of each "service|subservice|class"; `skip` are the networks an export leaves out (pipes, flight paths) */
export interface AssetNames { v: 1; lanes: string[]; roads: Record<string, [icls: string, width: number, highway: 0 | 1, lanes: number[]]>; buildings: Record<string, string[]>; skip: string[] }
export function namesOf(a: AssetNames): Names {
  const lanes = a.lanes.map((l): CLane => { const [type, vType, dir, pos, width, speed] = l.split('|'); return { type, vType, dir, pos: +pos, width: +width, speed: +speed }; });
  // no prototype: a name in a stranger's save may be "constructor"
  const roads: Names['roads'] = Object.create(null), buildings: Names['buildings'] = Object.create(null);
  for (const [name, [icls, width, highway, l]] of Object.entries(a.roads)) roads[name] = { icls, width, highway: !!highway, lanes: l.map((i) => lanes[i]) };
  for (const [kind, names] of Object.entries(a.buildings)) { const [srv, subsrv, icls] = kind.split('|'), fact = { srv, subsrv, icls }; for (const n of names) buildings[n] = fact; }
  return { roads, buildings, skip: new Set(a.skip) };
}
/** where a prefab's facts came from, best first */
type Source = 'names' | 'files' | 'variant' | 'similar' | 'lanes only' | 'occupancy';
interface Report { nets: Map<string, Source>; buildings: Map<string, Source>; generated: Unnamed; defaultColours: number[]; areaMod: boolean; /** prefabs whose lanes in the table are not as many as the save's own roads have */ otherLanes: string[]; /** districts and parks with no cell in the grid that was read: another area mod keeps them elsewhere */ unplaced: string[] }

const f = Math.fround;
const CREATED = 1, INVERT = 0x10, NODE_UNDERGROUND = 0x80000, NODE_ON_GROUND = 0x4000, UNTOUCHABLE = 0x10;
const ONEWAY_VEHICLES = /Car|Train|Metro|Tram|Monorail/;
const TER = 1081, CELLS = TER * TER, HALF = 8640;
/** a float32 as the export prints it: 7 digits, or 9 where 7 don't give the same float32 back. Not only cosmetic: routes break ties on the last digits */
const short = (v: number) => { const s = +v.toPrecision(7); return f(s) === f(v) ? s : +v.toPrecision(9); };
const bump = <K>(m: Map<K, number>, k: K, by = 1) => m.set(k, (m.get(k) ?? 0) + by);
const top = <K>(m: Map<K, number>): K | undefined => { let best: K | undefined, n = -Infinity; for (const [k, v] of m) if (v > n) { n = v; best = k; } return best; };

// ------------------------------------------------------------------ sections the app has no reader for

function readTerrain(sd: SaveData): Uint16Array {
  const sec = section(sd, 'TerrainManager');
  if (!sec) throw new SaveError('corrupt', 'no TerrainManager section');
  const { s, end } = sec, raw = s.eaU16(CELLS);
  s.eaU16(raw.reduce((n, v) => n + (v ? 1 : 0), 0)); // a second grid, only for cells above height 0
  s.i32(); // soil in stock
  for (let i = 0; i < 3; i++) s.obj();
  endSection(s, end, 'TerrainManager');
  return raw;
}

function readWater(sd: SaveData): { depth: Uint16Array; seaLevel: number } {
  const sec = section(sd, 'WaterSimulation');
  if (!sec) throw new SaveError('corrupt', 'no WaterSimulation section');
  const { s, end } = sec, depth = s.eaU16(CELLS);
  // pollution is kept for wet cells, the flows for cells that are wet or whose next one (east, north) is
  let wet = 0, east = 0, north = 0;
  for (let i = 0; i < CELLS; i++) {
    if (depth[i]) wet++;
    if (depth[i] || (i % TER < TER - 1 && depth[i + 1])) east++;
    if (depth[i] || (i + TER < CELLS && depth[i + TER])) north++;
  }
  s.eaU16(wet); s.eaI16(east); s.eaI16(north);
  s.skip(43 * s.u16()); // water sources
  s.skip(24 * s.u16()); // waves in progress
  const seaLevel = s.f32();
  s.skip(6);
  endSection(s, end, 'WaterSimulation');
  return { depth, seaLevel };
}

const enum Named { Building = 1, District = 3, Segment = 6, Line = 8, Park = 20 }
/** names the player gave, by kind and id */
function readNames(sd: SaveData): (kind: Named, id: number) => string | undefined {
  const sec = section(sd, 'InstanceManager');
  if (!sec) throw new SaveError('corrupt', 'no InstanceManager section');
  const { s, end } = sec, out = new Map<number, string>();
  for (let n = s.u32(); n > 0; n--) { const id = s.u32(), name = s.ustr(); if (name) out.set(id, name); }
  if (!s.u32()) endSection(s, end, 'InstanceManager'); // groups (disasters and what they hit) follow, not needed here
  return (kind, id) => out.get(kind * 0x1000000 + id);
}

/** 4 planes of area ids, then 4 of their strengths, `n` cells a side */
interface AreaGrid { n: number; cells: Uint8Array }
/** the district and park grids: the game's own, or the larger ones of 81 Tiles (version 3) or 81 Tiles 2 (version 4) where that mod kept them */
function readAreas(sd: SaveData) {
  const own = readDistrictData(sd), blob = sd.modData.get('fakeDM');
  let districts: AreaGrid = { n: 512, cells: own.grid }, parks: AreaGrid = { n: 512, cells: own.parkGrid };
  if (blob) {
    try {
      const s = new Stream(blob), version = s.u32(), type = s.obj(), size = 900 * 900 * 8;
      if (!type?.startsWith(version === 3 ? 'EightyOne.' : version === 4 ? 'EightyOne2.' : '?')) throw new Error(`version ${version} (${type})`);
      const both = s.eaU8(2 * size); // one column: its runs go on from one grid into the other
      if (s.p !== blob.length) throw new Error(`${blob.length - s.p} bytes left`);
      districts = { n: 900, cells: both.subarray(0, size) }; parks = { n: 900, cells: both.subarray(size) };
    } catch (err) { console.warn('[atlas] 81 Tiles districts not read, only the game\'s own', err); }
  }
  return { ids: [...own.pop.keys()], parkTypes: new Map(own.parks.map((p) => [p.id, p.type])), districts, parks, mod: !!blob };
}

/** the district of a point as the exporter gets it: bit by bit from the four cells around, weighted by strength */
function districtAt({ n, cells }: AreaGrid, x: number, z: number): number {
  const C = n * n, clamp = (v: number) => Math.max(0, Math.min(n - 1, v));
  const x0 = clamp(Math.trunc(x / 19.2 + n / 2)), z0 = clamp(Math.trunc(z / 19.2 + n / 2)), x1 = clamp(x0 + 1), z1 = clamp(z0 + 1);
  const part = (v: number) => Math.round(v * (256 / 19.2) + n * 128 - n / 4) & 255, u = part(x), w = part(z);
  let id = 0;
  for (let bit = 0; bit < 7; bit++) {
    const at = (i: number) => { let v = 0; for (let q = 0; q < 4; q++) { const a = cells[(4 + q) * C + i] - 128; v = (cells[q * C + i] >> bit) & 1 ? Math.max(v, a) : Math.min(v, -a); } return v; };
    if ((at(z0 * n + x0) * (255 - u) + at(z0 * n + x1) * u) * (255 - w) + (at(z1 * n + x0) * (255 - u) + at(z1 * n + x1) * u) * w > 0) id |= 1 << bit;
  }
  return id;
}

/** where the game puts each area's name: deep inside it and near the middle of its outline, on every other cell */
function labelSpots({ n, cells }: AreaGrid): Map<number, [number, number]> {
  const R = n / 2, at = (i: number) => cells[((i / R) | 0) * 2 * n + (i % R) * 2];
  const depth = new Int32Array(R * R), sx = new Float64Array(256), sz = new Float64Array(256), rim = new Float64Array(256), queue: number[] = [];
  for (let i = 0; i < R * R; i++) {
    const d = at(i), x = i % R, z = (i / R) | 0;
    if (!d) continue;
    if (x === 0 || z === 0 || x === R - 1 || z === R - 1 || at(i - 1) !== d || at(i + 1) !== d || at(i - R) !== d || at(i + R) !== d) { depth[i] = 1; queue.push(i); sx[d] += x; sz[d] += z; rim[d]++; }
  }
  const mid = (sum: Float64Array, d: number) => Math.trunc((sum[d] + (rim[d] >> 1)) / rim[d]);
  const best = new Float64Array(256), spot = new Map<number, number>();
  for (let h = 0; h < queue.length; h++) {
    const i = queue[h], d = at(i), x = i % R, z = (i / R) | 0;
    const score = 262144 - Math.trunc(131072 / depth[i]) - (x - mid(sx, d)) ** 2 - (z - mid(sz, d)) ** 2;
    if (score > best[d]) { best[d] = score; spot.set(d, i); }
    const next = (ok: boolean, j: number) => { if (ok && !depth[j] && at(j) === d) { depth[j] = depth[i] + 1; queue.push(j); } };
    next(x > 0, i - 1); next(x < R - 1, i + 1); next(z > 0, i - R); next(z < R - 1, i + R); // the order settles ties
  }
  const step = f(19.2) * 2, edge = -(n / 2) * 19.2;
  // 81 Tiles divides without rounding for z, so its labels sit up to a cell further north
  return new Map([...spot].map(([d, i]) => [d, [f((i % R) * step + edge), f((n === 900 ? i / R : (i / R) | 0) * step + edge)]]));
}

/** the same grid as `extras.districtGrid` has it: 900 cells a side, each with its 4 areas and their 4 strengths */
function byCell({ n, cells }: AreaGrid): Uint8Array {
  const out = new Uint8Array(900 * 900 * 8), off = (900 - n) / 2, C = n * n;
  for (let i = 0; i < C; i++) { const o = ((((i / n) | 0) + off) * 900 + (i % n) + off) * 8; for (let k = 0; k < 8; k++) out[o + k] = cells[k * C + i]; }
  return out;
}

// ------------------------------------------------------------------ what the exporter leaves out

/** by name, for what `names` doesn't have; by class, for what is read from its file */
const NO_NET = /^(Water Pipe|Transport Connection|Ship Path|Airplane Path)$/;
const SKIP_NET_NAME = /^(Water Pipe|(Airplane|Ship) (Connection )?Path|(Pedestrian|Cargo) Connection\b.*)$/;
const SKIP_BUILDING_CLASS = /^(Water Pipe|Electricity Wire|(Train|Monorail) Track|Pedestrian Path|Gravel Road|(Small|Medium|Large) Road|Highway)$/;
const SKIP_BUILDING_NAME = /Pillar\b|\bPylon\b|^Electricity Pole|^Water Pipe Junction|^(Road|Train) Connection$|^Runway (Landing|Takeoff)/;

// ------------------------------------------------------------------ roads

const VEHICLES: [number, string][] = [[1, 'Car'], [2, 'Metro'], [4, 'Train'], [8, 'Ship'], [16, 'Plane'], [32, 'Bicycle'], [64, 'Tram'], [128, 'Helicopter'], [256, 'Meteor'], [512, 'Vortex'], [1024, 'Ferry'], [2048, 'Monorail'], [4096, 'CableCar'], [8192, 'Blimp'], [16384, 'Balloon'], [32768, 'Rocket'], [65536, 'Trolleybus']];
const enumText = (v: number, table: [number, string][]) => { if (!v) return 'None'; let rest = v; const out: string[] = []; for (const [bit, name] of table) if (v & bit) { out.push(name); rest &= ~bit; } return rest ? String(v) : out.join(', '); };

const LANE_TYPES: [number, string][] = [[1, 'Vehicle'], [2, 'Pedestrian'], [4, 'Parking'], [8, 'PublicTransport'], [16, 'CargoVehicle'], [32, 'TransportVehicle'], [64, 'EvacuationTransport'], [128, 'Tour']];
const DIRS: Record<number, string> = { 0: 'None', 1: 'Forward', 2: 'Backward', 3: 'Both', 7: 'AvoidBackward', 11: 'AvoidForward', 15: 'AvoidBoth' };
/** a road type as its asset file has it, in the words of an export */
function fromFile(n: NonNullable<ReturnType<AssetFiles['net']>>): RoadFact {
  return { icls: n.icls, width: short(n.halfWidth * 2), highway: /Highway/.test(n.icls), lanes: n.lanes.map((l) => ({ type: enumText(l.m_laneType, LANE_TYPES), vType: enumText(l.m_vehicleType, VEHICLES), dir: DIRS[l.m_direction] ?? String(l.m_direction), pos: short(l.m_position), width: short(l.m_width), speed: short(l.m_speedLimit) })) };
}

/** what the save shows of a prefab's lanes, by lane index */
interface Evidence { lanes: number; forward: number[]; backward: number[]; onFoot: number[]; driven: number[]; arrows: number[]; /** vehicle types whose own routes (trams, trains, metros...) use it */ kinds: number[] }

function laneEvidence(net: SaveNet, paths: SavePaths, leftHand: boolean): Map<string, Evidence> {
  const out = new Map<string, Evidence>(), counts = new Map<string, Map<number, number>>();
  const of = (seg: number) => { const k = net.prefabNames[net.segPrefab[seg]] ?? ''; let e = out.get(k); if (!e) out.set(k, e = { lanes: 0, forward: [], backward: [], onFoot: [], driven: [], arrows: [], kinds: [] }); return e; };
  for (let i = 1; i < net.segCount; i++) {
    if (!(net.segFlags[i] & CREATED)) continue;
    const e = of(i), ids = segmentLanes(net, i), k = net.prefabNames[net.segPrefab[i]] ?? '';
    bump(counts.get(k) ?? counts.set(k, new Map()).get(k)!, ids.length);
    ids.forEach((l, j) => { if (net.laneFlags[l] & 0x70) e.arrows[j] = (e.arrows[j] ?? 0) + 1; });
  }
  for (const [k, c] of counts) out.get(k)!.lanes = top(c)!;
  for (let u = 1; u < paths.start.length; u++) for (let q = paths.start[u], last = q + paths.count[u]; q >= 0 && q < last; q++) {
    const seg = paths.posSeg[q], j = paths.posLane[q], at = paths.posOffset[q];
    if (!(net.segFlags[seg] & CREATED)) continue;
    const e = of(seg);
    if (paths.laneTypes[u] === 2) e.onFoot[j] = (e.onFoot[j] ?? 0) + 1; else if (!(paths.laneTypes[u] & 2)) {
      e.driven[j] = (e.driven[j] ?? 0) + 1;
      const v = paths.vehicleTypes[u];
      if (v && !(v & (v - 1))) e.kinds[j] = (e.kinds[j] ?? 0) | v;
    }
    if (at !== 0 && at !== 255) continue;
    const way = (at === 255) === (!!(net.segFlags[seg] & INVERT) === leftHand) ? e.forward : e.backward;
    way[j] = (way[j] ?? 0) + 1;
  }
  // a stray route left from before a road was changed doesn't make a lane
  for (const e of out.values()) { const busiest = e.driven.reduce((a, n) => Math.max(a, n ?? 0), 0); e.driven.forEach((n, j) => { if (n * 50 < busiest) { delete e.driven[j]; delete e.kinds[j]; } }); }
  return out;
}
const RAILS: [number, string][] = [[4, 'Train'], [2, 'Metro'], [2048, 'Monorail']];
const onFoot = (e: Evidence, j: number) => (e.onFoot[j] ?? 0) > (e.driven[j] ?? 0) && !e.arrows[j];
/** the way a lane is travelled, where enough routes in the save say so */
const travelled = (e: Evidence, j: number): 'Forward' | 'Backward' | null => { const a = e.forward[j] ?? 0, b = e.backward[j] ?? 0; return a + b < 3 ? null : a > 9 * b ? 'Forward' : b > 9 * a ? 'Backward' : null; };

const VARIANT = /\s*\b(Elevated|Bridge|Tunnel|Slope)\d*\b/, DECORATION = /\s*\bDecoration (Trees|Grass)\b/;
const tokens = (name: string) => [...new Set(name.replace(/^\d+\./, '').replace(/_Data\b.*$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]+|\d+/g) ?? [])];

class RoadTable {
  private stems = new Map<string, Map<string, string>>(); // stem → variant word → prefab
  private words = new Map<string, string[]>();
  private weight = new Map<string, number>();
  constructor(private roads: Record<string, RoadFact>) {
    for (const k of Object.keys(roads)) {
      const v = VARIANT.exec(k)?.[1] ?? '', stem = this.stem(k), m = this.stems.get(stem) ?? this.stems.set(stem, new Map()).get(stem)!;
      if (!m.has(v) || !DECORATION.test(k)) m.set(v, k);
      const w = tokens(k); this.words.set(k, w); for (const t of w) bump(this.weight, t);
    }
    for (const [t, n] of this.weight) this.weight.set(t, Math.log(1 + this.words.size / n));
  }
  private stem(k: string) { return k.replace(DECORATION, '').replace(VARIANT, '').trim(); }
  private alike(a: string[], b: string[]) { let both = 0, all = 0; for (const t of new Set([...a, ...b])) { const w = this.weight.get(t) ?? 5; all += w; if (a.includes(t) && b.includes(t)) both += w; } return all ? both / all : 0; }

  /** a prefab in no table, estimated from its variants and relatives */
  derive(name: string, e: Evidence): { fact: RoadFact; source: Source } {
    const get = (k: string | undefined) => (k === undefined || k === name ? undefined : this.roads[k]);
    // as many lanes as the save's own, and none of another kind than the traffic seen on it
    const fits = (r: RoadFact | undefined): r is RoadFact => !!r && r.lanes.length === e.lanes && r.lanes.every((l, j) => { const walk = onFoot(e, j), drive = !walk && ((e.driven[j] ?? 0) >= 3 || !!e.arrows[j]); return !(walk && l.type.includes('Vehicle')) && !(drive && !/Vehicle|PublicTransport|Parking/.test(l.type)) && RAILS.every(([bit, kind]) => !((e.kinds[j] ?? 0) & bit) || l.vType.includes(kind)); });
    /** lanes the save's routes travel the other way */
    const against = (r: RoadFact) => r.lanes.filter((l, j) => { const d = travelled(e, j); return d && /^(Forward|Backward)$/.test(l.dir) && l.dir !== d; }).length;
    const variant = VARIANT.exec(name)?.[1] ?? '', stem = this.stem(name), family = this.stems.get(stem);
    // the same road with other decoration
    for (const k of [...this.words.keys()].filter((k) => this.stem(k) === stem).sort((a, b) => +DECORATION.test(b) - +DECORATION.test(a))) {
      const r = get(k);
      if ((VARIANT.exec(k)?.[1] ?? '') !== variant || !fits(r)) continue;
      const theirs = DECORATION.exec(k)?.[1], ours = DECORATION.exec(name)?.[1] ?? '';
      return { source: 'variant', fact: this.checked({ ...r, icls: theirs && r.icls.endsWith(theirs) ? r.icls.slice(0, -theirs.length) + ours : r.icls }, e) };
    }
    // its ground, elevated… version, changed the way the closest other road's changes
    const mine = tokens(stem);
    let best: { r: RoadFact; from: RoadFact; to: RoadFact } | undefined, score = -1;
    for (const [v, k] of family ?? []) {
      const r = get(k);
      if (!r || v === variant) continue;
      for (const [other, m] of this.stems) {
        const from = get(m.get(v)), to = get(m.get(variant));
        if (other === stem || !from || !to) continue;
        const sc = this.alike(mine, tokens(other)) + (from.icls === r.icls ? 1 : 0) + (from.width === r.width ? 0.5 : 0) + (from.lanes.length === r.lanes.length ? 0.3 : 0) + (to.lanes.length === e.lanes ? 0.3 : 0) + (v === '' ? 0.1 : 0);
        if (sc > score) { score = sc; best = { r, from, to }; }
      }
    }
    if (best && (fits(best.r) || fits(best.to))) {
      const { r, from, to } = best, lanes = fits(r)
        ? r.lanes.map((l, i) => { const a = from.lanes[i], b = to.lanes[i]; return a && b && to.lanes.length === from.lanes.length && a.type === l.type && b.type === l.type && a.pos === l.pos ? { ...l, pos: b.pos, width: short(l.width + b.width - a.width), speed: l.speed } : l; })
        : to.lanes;
      return { source: 'variant', fact: this.checked({ icls: from.icls === r.icls ? to.icls : r.icls, width: Math.max(0.5, short(r.width + to.width - from.width)), highway: r.highway, lanes }, e) };
    }
    // the road with the most similar name and the same number of lanes
    let near: RoadFact | undefined, close = 0.2;
    const all = tokens(name);
    for (const [k, w] of this.words) { const r = get(k); if (!fits(r)) continue; const sc = this.alike(all, w) - 0.2 * against(r); if (sc > close) { close = sc; near = r; } }
    if (near) return { source: 'similar', fact: this.checked(near, e) };
    // nothing like it: only what the save shows
    const highway = /highway|motorway|freeway/i.test(name), size = highway ? 4 : 3, lanes: CLane[] = [], driven: number[] = [];
    const seen = e.kinds.reduce((a, k) => a | (k ?? 0), 0), rail = seen & 1 ? undefined : RAILS.find(([bit]) => seen & bit), usual = rail?.[0] ?? (seen & 65 || 1); // what runs on lanes nothing was seen on
    for (let j = 0; j < e.lanes; j++) if (!onFoot(e, j) && ((e.driven[j] ?? 0) > 0 || e.arrows[j])) driven.push(j);
    const oneWay = driven.length < 2 || driven.every((j) => travelled(e, j) === 'Forward') || /one ?-?way/i.test(name);
    for (let j = 0; j < e.lanes; j++) {
      const walk = onFoot(e, j), drive = driven.includes(j); // unseen lanes: the left half comes, the right half goes
      lanes.push({ type: walk ? 'Pedestrian' : drive ? 'Vehicle' : 'None', vType: drive ? enumText(e.kinds[j] || usual, VEHICLES) : 'None', dir: walk ? 'Both' : travelled(e, j) ?? (!drive ? 'None' : oneWay || driven.indexOf(j) >= driven.length / 2 ? 'Forward' : 'Backward'), pos: short((j - (e.lanes - 1) / 2) * size), width: size, speed: walk ? 0.25 : highway ? 2 : 0.8 });
    }
    const runs = rail ? new RegExp(rail[1]) : /\b(Car|Tram)\b/, cars = lanes.filter((l) => runs.test(l.vType)).length, carsOf = (r: RoadFact) => r.lanes.filter((l) => l.type.includes('Vehicle') && runs.test(l.vType)).length;
    const widths = Object.entries(this.roads).filter(([k, r]) => k !== name && r.highway === highway && carsOf(r) === cars && (cars > 0 || r.lanes.length === e.lanes)).map(([, r]) => r.width).sort((a, b) => a - b);
    const width = widths[widths.length >> 1] ?? Math.max(1, e.lanes * size);
    return { source: 'lanes only', fact: { icls: rail ? `${rail[1]} Track${/tunnel/i.test(name) && rail[1] !== 'Monorail' ? ' Tunnel' : ''}` : highway ? 'Highway' : !e.lanes ? 'Beautification Item' : !cars ? 'Pedestrian Way' : width > 24 ? 'Large Road' : width > 16 ? 'Medium Road' : 'Small Road', width, highway, lanes } };
  }
  /** directions the save's own routes contradict are theirs, and a car lane trams run on is a tram lane too */
  private checked(r: RoadFact, e: Evidence): RoadFact {
    return { ...r, lanes: r.lanes.map((l, j) => { const d = l.type.includes('Vehicle') && /^(Forward|Backward)$/.test(l.dir) ? travelled(e, j) : null; const dir = d ?? l.dir, vType = l.vType === 'Car' && (e.kinds[j] ?? 0) & 64 ? 'Car, Tram' : l.vType; return dir !== l.dir || vType !== l.vType ? { ...l, dir, vType } : l; }) };
  }
}

/** service and subservice of a network class */
function netService(icls: string): [string, string] {
  const pt = (s: string): [string, string] => ['PublicTransport', 'PublicTransport' + s];
  if (/^(Water|Heating) Pipe/.test(icls)) return ['Water', 'None'];
  if (/^Electricity/.test(icls)) return ['Electricity', 'None'];
  if (/^(Beautification|Landscaping|Transport Connection)/.test(icls)) return ['Beautification', 'None'];
  if (/^Pedestrian (Path|Way|Bridge|Tunnel)/.test(icls)) return ['Beautification', 'BeautificationParks'];
  if (/^CableCar/.test(icls)) return pt('CableCar');
  if (/Monorail/.test(icls)) return pt('Monorail');
  if (/Metro/.test(icls)) return pt('Metro');
  if (/Train/.test(icls)) return pt('Train');
  if (/^Airport Concourse/.test(icls)) return pt('Concourse');
  if (/^Airplane/.test(icls)) return pt('Plane');
  if (/^(Ship|Ferry)/.test(icls)) return pt('Ship');
  if (/^Tram /.test(icls)) return pt('Tram');
  if (/Bus Line$/.test(icls)) return pt(/Trolley/.test(icls) ? 'Trolleybus' : 'Bus');
  if (/^Pedestrian Line/.test(icls)) return pt('Tours');
  if (/^Fishing/.test(icls)) return ['Fishing', 'None'];
  return ['Road', 'None'];
}

// ------------------------------------------------------------------ buildings

/** what the save knows of a building's use */
function use(o: BuildingOccupancy, b: SaveBuildings, id: number, part: boolean): string {
  const size = (n: number) => (n < 0 ? '-' : String(Math.min(6, Math.floor(Math.log2(n + 1) / 1.5))));
  return [`h${size(o.homes[id])}`, `d${o.homes[id] > 0 ? Math.min(6, Math.floor((8 * o.homes[id]) / (b.width[id] * b.length[id]))) : '-'}`, `w${size(o.workers[id])}`, `s${o.students[id] >= 0 ? 1 : 0}`, `v${size(o.visitPlaces[id])}`, `l${b.level[id]}`, `p${+part}`, `a${size(b.width[id] * b.length[id])}`].join(' ');
}
const ZONED = /^(Residential|Commercial|Office|Industrial)\b/;
type Tally = { n: number; words: Map<string, number>; use: Map<string, number>[]; seen: number };

/** Guesses a building's service from the words of its name (learned from `names`) and its use (learned from the
 *  buildings of this save whose prefab `names` has). */
class BuildingTable {
  private kinds = new Map<string, Tally>();
  private classes = new Map<string, Map<string, number>>();
  private vocabulary = new Set<string>();
  /** by class: what buildings of it are */
  readonly of = new Map<string, BuildingFact>();
  constructor(private names: Names['buildings']) {
    for (const [k, r] of Object.entries(names)) {
      const t = this.kind(r); t.n++; if (!this.of.has(r.icls)) this.of.set(r.icls, r);
      for (const w of tokens(k)) { this.vocabulary.add(w); bump(t.words, w); }
      const key = r.srv + '/' + r.subsrv; bump(this.classes.get(key) ?? this.classes.set(key, new Map()).get(key)!, r.icls);
    }
  }
  private kind(r: BuildingFact) { const k = r.srv + '/' + r.subsrv; let t = this.kinds.get(k); if (!t) this.kinds.set(k, t = { n: 0, words: new Map(), use: [], seen: 0 }); return t; }
  observe(r: BuildingFact, how: string) { const t = this.kind(r); t.seen++; how.split(' ').forEach((u, i) => bump(t.use[i] ??= new Map(), u)); }

  /** `how` it is used; empty: unknown */
  guess(name: string, how: string, level: number, head?: BuildingFact): BuildingFact {
    const homes = !how.startsWith('h-'), idle = !how || how.includes('h- d- w- s0 v-');
    if (idle && head) return head; // a part of a larger asset
    const total = Object.keys(this.names).length, words = tokens(name).filter((w) => this.vocabulary.has(w));
    let best = 'Beautification/None', score = -Infinity;
    for (const [k, t] of this.kinds) {
      if (t.n <= 0 || (how && homes !== k.startsWith('Residential')) || (level > 0 && !ZONED.test(k))) continue;
      let sc = Math.log(t.n / total), sum = 0;
      for (const v of t.words.values()) sum += v;
      for (const w of words) sc += Math.log(((t.words.get(w) ?? 0) + 0.1) / (sum + 0.1 * this.vocabulary.size));
      if (how) how.split(' ').forEach((u, i) => { sc += Math.log(((t.use[i]?.get(u) ?? 0) + 0.3) / (t.seen + 3)); });
      if (sc > score) { score = sc; best = k; }
    }
    return this.pick(best, level, name);
  }
  /** the usual class of a service at a level */
  pick(kind: string, level: number, name = ''): BuildingFact {
    const all = this.classes.get(kind) ?? new Map([['', 1]]), lvl = (c: string) => +(/Level ?(\d)/.exec(c)?.[1] ?? 0);
    const max = Math.max(...[...all.keys()].map(lvl)), want = Math.max(1, Math.min(max, level + 1));
    const schools = kind === 'Education/None' ? /universit|college|campus/i.test(name) ? 'University' : /high ?school|\bhs\b/i.test(name) ? 'High School' : 'Elementary School' : undefined;
    const icls = schools ?? top(new Map([...all].filter(([c]) => !max || lvl(c) === want))) ?? top(all)!;
    const [srv, subsrv] = kind.split('/');
    return { srv, subsrv, icls };
  }
}

/** services of the Ploppable RICO mod, which gives buildings other uses than their asset says */
const RICO = new Map(Object.entries({
  'residential/low': 'Residential/ResidentialLow', 'residential/high': 'Residential/ResidentialHigh', 'commercial/low': 'Commercial/CommercialLow', 'commercial/high': 'Commercial/CommercialHigh',
  'commercial/none': 'Commercial/CommercialHigh', 'commercial/tourist': 'Commercial/CommercialTourist', 'commercial/leisure': 'Commercial/CommercialLeisure', 'commercial/eco': 'Commercial/CommercialEco',
  'office/none': 'Office/OfficeGeneric', 'office/high': 'Office/OfficeGeneric', 'office/high tech': 'Office/OfficeHightech', 'office/financial': 'Office/OfficeFinancial', 'office/wall2wall': 'Office/OfficeWallToWall',
  'industrial/none': 'Industrial/IndustrialGeneric', 'industrial/generic': 'Industrial/IndustrialGeneric', 'industrial/farming': 'Industrial/IndustrialFarming', 'industrial/forest': 'Industrial/IndustrialForestry', 'industrial/oil': 'Industrial/IndustrialOil', 'industrial/ore': 'Industrial/IndustrialOre',
}));

// ------------------------------------------------------------------ lines

/** TransportInfo.TransportType by TransportInfo name, where the two differ */
const LINE_TYPES: Record<string, string> = { Ferry: 'Ship', 'Sightseeing Bus': 'TouristBus', 'Cable Car': 'CableCar', Blimp: 'Airplane', 'Intercity Bus': 'Bus' };
/** the game's colour for a line the player gave none, which no save holds; other types are grey */
const LINE_COLOURS: Record<string, [number, number, number]> = { Bus: [44, 142, 191], Metro: [0, 184, 0], Tram: [169, 15, 255], Ferry: [202, 185, 92], Pedestrian: [83, 157, 48] };

// ------------------------------------------------------------------ ground reshaped when the game loads

/** Cells near a network of the given name: the closest piece's height there, and how far to its side (positive: right of its direction). */
function beside(segs: CSeg[], net: SaveNet, name: RegExp, reach: number, visit: (cell: number, off: number, y: number) => void) {
  const near = new Map<number, { d: number; off: number; y: number }>();
  for (const s of segs) {
    if (!name.test(s.name)) continue;
    const flip = net.segFlags[s.id] & INVERT ? -1 : 1;
    for (let k = 1; k < s.pts.length; k++) {
      const a = s.pts[k - 1], b = s.pts[k], dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz);
      if (!l) continue;
      const lo = (v: number, w: number) => Math.max(0, Math.ceil((Math.min(v, w) - reach + HALF) / 16)), hi = (v: number, w: number) => Math.min(TER - 1, Math.floor((Math.max(v, w) + reach + HALF) / 16));
      for (let z = lo(a.z, b.z); z <= hi(a.z, b.z); z++) for (let x = lo(a.x, b.x); x <= hi(a.x, b.x); x++) {
        const px = x * 16 - HALF - a.x, pz = z * 16 - HALF - a.z, along = (px * dx + pz * dz) / l;
        if ((along < 0 && k === 1) || (along > l && k === s.pts.length - 1)) continue;
        const t = Math.max(0, Math.min(1, along / l)), d = Math.hypot(px - dx * t, pz - dz * t), i = z * TER + x, o = near.get(i);
        if (d <= reach && (!o || d < o.d)) near.set(i, { d, off: ((px * dz - pz * dx) / l) * flip, y: a.y + (b.y - a.y) * t });
      }
    }
  }
  for (const [i, n] of near) visit(i, n.off, n.y);
}

// ------------------------------------------------------------------ the city

/** the save's own time as the export writes its time: the player's wall clock */
function wallClock(stamp: string | undefined): string {
  const m = /^(\d+)-(\d+)-(\d+)T(\d+):(\d+):(\d+)/.exec(stamp ?? '');
  return m ? `${+m[2]}/${+m[3]}/${m[1]} ${+m[4] % 12 || 12}:${m[5]}:${m[6]} ${+m[4] < 12 ? 'AM' : 'PM'}` : '';
}

function openSave(crp: Uint8Array) {
  const pack = readCrp(crp), data = pack.entries.find((e) => e.type === ASSET_DATA), info = pack.entries.find((e) => e.type === ASSET_SAVE_META);
  if (!data) throw new SaveError('not-save', 'no save data in this package');
  if (data.offset + data.size > crp.length) throw new SaveError('truncated', 'save data past end of file');
  if (/^[0-9a-f]{32}$/.test(data.checksum) && md5(crp.subarray(data.offset, data.offset + data.size)) !== data.checksum) throw new SaveError('damaged', 'checksum mismatch');
  return { sd: openSaveData(crp.subarray(data.offset, data.offset + data.size)), meta: info ? readSaveMeta(crp, info) : {} };
}

function convert({ sd, meta }: ReturnType<typeof openSave>, names: Names, files?: AssetFiles): { city: CityData; report: Report } {
  const net = readNet(sd), bld = readBuildings(sd), paths = readPaths(sd), called = readNames(sd), areas = readAreas(sd), { occupancy, unread } = readOccupancy(sd, bld);
  const report: Report = { nets: new Map(), buildings: new Map(), generated: { districts: [], parks: [], lines: [] }, defaultColours: [], areaMod: areas.mod, unplaced: [], otherLanes: [] };

  // ---- networks
  const evidence = laneEvidence(net, paths, sd.leftHandTraffic), table = new RoadTable(names.roads);
  const roads = new Map<number, RoadFact | null>(); // by prefab index; null: the exporter leaves it out
  const road = (p: number): RoadFact | null => {
    let r = roads.get(p);
    if (r !== undefined) return r;
    const name = net.prefabNames[p] ?? '';
    const e = evidence.get(name) ?? { lanes: 0, forward: [], backward: [], onFoot: [], driven: [], arrows: [], kinds: [] };
    let file: ReturnType<AssetFiles['net']> | undefined;
    if (names.roads[name]) { r = names.roads[name]; report.nets.set(name, 'names'); }
    else if (names.skip.has(name) || SKIP_NET_NAME.test(name)) r = null;
    else if ((file = files?.net(name)) && (file.lanes.length === e.lanes || !evidence.has(name))) { r = NO_NET.test(file.icls) ? null : fromFile(file); report.nets.set(name, 'files'); }
    else { const d = table.derive(name, e); r = d.fact; report.nets.set(name, d.source); }
    if (r && evidence.has(name) && r.lanes.length !== e.lanes) report.otherLanes.push(name);
    roads.set(p, r);
    return r;
  };

  const nodes = new Map<number, CNode>();
  for (let id = 1; id < net.nodeCount; id++) {
    const fl = net.nodeFlags[id];
    if (!(fl & CREATED)) continue;
    const p = net.nodePrefab[id], name = net.prefabNames[p] ?? '', x = net.nodeX[id], z = net.nodeZ[id];
    const [srv, subsrv] = netService(road(p)?.icls ?? (/Connection/.test(name) && !/Path$/.test(name) ? 'Transport Connection' : name));
    nodes.set(id, { id, x: short(x), y: short(net.nodeY[id]), z: short(z), ug: !!(fl & NODE_UNDERGROUND), og: !!(fl & NODE_ON_GROUND), elev: net.nodeElevation[id], srv, subsrv, dist: srv === 'PublicTransport' ? districtAt(areas.districts, x, z) : 0 });
  }

  let steps = 0; // along every line: no city comes near the limit, a made-up file could go on for ever
  const segs: CSeg[] = [], segTypes = new Map<string, CSegType>(), nextStop = new Map<number, number>();
  for (let id = 1; id < net.segCount; id++) {
    if (!(net.segFlags[id] & CREATED)) continue;
    const r = road(net.segPrefab[id]), name = net.prefabNames[net.segPrefab[id]] ?? '';
    // (mods can leave a piece behind whose end is gone: it would reach to the middle of the map)
    if (!r || !nodes.has(net.segStart[id]) || !nodes.has(net.segEnd[id])) continue;
    const g = segmentPoints(net, id), pts: CSeg['pts'] = [];
    for (let i = 0; i < g.length; i += 3) pts.push({ x: short(g[i]), y: short(g[i + 1]), z: short(g[i + 2]) });
    let path: number[] | null = null;
    if (net.segPath[id]) {
      path = [];
      for (let u = net.segPath[id]; u; u = paths.next[u]) {
        if (!(paths.start[u] >= 0)) { path = []; break; } // a mod keeps it elsewhere: this piece of the line has no known way
        if (++steps > 1e6) throw new SaveError('corrupt', 'the transit lines\' paths don\'t end');
        for (let k = 0; k < paths.count[u]; k++) path.push(paths.posSeg[paths.start[u] + k]);
      }
    }
    if (/ Line$/.test(r.icls)) nextStop.set(net.segStart[id], net.segEnd[id]);
    segs.push({ id, sn: net.segStart[id], en: net.segEnd[id], icls: r.icls, width: r.width, name, customName: called(Named.Segment, id) ?? '', pts, path });
    if (!segTypes.has(name)) segTypes.set(name, { name, highway: r.highway, lanes: r.lanes });
  }

  // ---- buildings
  const N = bld.flags.length, parent = new Uint16Array(N), onNode = new Uint8Array(N);
  for (let i = 1; i < N; i++) if (bld.flags[i] & CREATED && bld.subBuilding[i]) parent[bld.subBuilding[i]] = i;
  for (let i = 1; i < net.nodeCount; i++) if (net.nodeFlags[i] & CREATED) onNode[net.nodeBuilding[i]] = 1;
  const guesses = new BuildingTable(names.buildings), prefab = (i: number) => bld.prefabNames[bld.prefab[i]] ?? '';
  const first = new Map<string, number>(), level = new Map<string, number>();
  for (let i = 1; i < N; i++) {
    const name = prefab(i);
    if (!(bld.flags[i] & CREATED)) continue;
    level.set(name, Math.max(level.get(name) ?? 0, bld.level[i]));
    if (first.has(name) && !unread.has(first.get(name)!)) continue;
    if (first.has(name) && unread.has(i)) continue;
    first.set(name, i); // the first one whose people could be read, if any
    const known = names.buildings[name];
    if (known && !unread.has(i)) guesses.observe(known, use(occupancy, bld, i, !!parent[i]));
  }
  const kinds = new Map<string, BuildingFact | null>();
  const kindOf = (id: number): BuildingFact | null => {
    const name = prefab(id);
    let r = kinds.get(name);
    if (r !== undefined) return r;
    const i = first.get(name)!, homes = occupancy.homes[i] >= 0, lost = unread.has(i), agrees = (b: BuildingFact | undefined): b is BuildingFact => !!b && (lost || (b.srv === 'Residential') === homes) && (!level.get(name) || ZONED.test(b.srv)); // only homes and businesses have levels
    const known = names.buildings[name];
    const settle = (b: BuildingFact | null, s?: Source) => { kinds.set(name, b); if (s) report.buildings.set(name, s); return b; };
    const rico = files?.rico(name), kind = rico && RICO.get(rico.kind);
    if (kind && agrees(guesses.pick(kind, rico.level - 1))) return settle(guesses.pick(kind, rico.level - 1), 'files');
    if (agrees(known)) return settle(known, 'names');
    const file = known ? null : files?.building(name)?.icls, own = file ? guesses.of.get(file) : undefined;
    if (file && SKIP_BUILDING_CLASS.test(file)) return settle(null);
    if (agrees(own)) return settle(own, 'files');
    if (!known && (SKIP_BUILDING_NAME.test(name) || (onNode[i] && bld.flags[i] & UNTOUCHABLE))) return settle(null);
    kinds.set(name, { srv: 'Beautification', subsrv: 'None', icls: 'Beautification Item' }); // while its head is looked at
    let h = i; for (let g = 0; parent[h] && g < 64; g++) h = parent[h];
    return settle(guesses.guess(name, lost ? '' : use(occupancy, bld, i, !!parent[i]), level.get(name)!, h !== i ? kindOf(h) ?? undefined : undefined), 'occupancy');
  };
  const buildings: CBuilding[] = [];
  for (let id = 1; id < N; id++) {
    if (!(bld.flags[id] & CREATED)) continue;
    const k = kindOf(id);
    if (!k) continue;
    const c = buildingCorners(bld, id), y = short(bld.posY[id]);
    buildings.push({ id, name: prefab(id), myname: (called(Named.Building, id) ?? '').trim(), srv: k.srv, subsrv: k.subsrv, icls: k.icls, parent: parent[id], sub: bld.subBuilding[id], pts: [0, 2, 4, 6].map((j) => ({ x: short(c[j]), y, z: short(c[j + 1]) })) });
  }

  // ---- ground
  const raw = readTerrain(sd), { depth, seaLevel } = readWater(sd);
  const height = Float32Array.from(raw, (v) => v / 64), water = Float32Array.from(depth, (v) => waterDepth(v / 64));
  // a quay levels the ground on one side of it, a canal digs a bed 20 m deep: both are redone at every load, never saved
  beside(segs, net, /^Quay/, 24, (i, off, y) => { if (off >= 0) height[i] = Math.round(64 * (off <= 12 ? y : y + (height[i] - y) * ((off - 12) / 12))) / 64; });
  beside(segs, net, /^Canal/, 13, (i, _, y) => { if (depth[i] >= 64) water[i] = Math.max(0, Math.round(64 * (water[i] + y - 20 - height[i])) / 64); });

  // ---- districts and parks
  /** the surface at a point, between its four terrain cells */
  const surface = (x: number, z: number) => {
    const u = Math.max(0, Math.min(TER - 1.001, (x + HALF) / 16)), w = Math.max(0, Math.min(TER - 1.001, (z + HALF) / 16)), i = Math.floor(w) * TER + Math.floor(u), a = u % 1, b = w % 1, at = (k: number) => height[k] + water[k];
    return (at(i) * (1 - a) + at(i + 1) * a) * (1 - b) + (at(i + TER) * (1 - a) + at(i + TER + 1) * a) * b;
  };
  const areaList = (ids: number[], grid: AreaGrid, kind: Named, word: string, generated: number[], type?: (id: number) => string): CArea[] => {
    const spots = labelSpots(grid);
    return ids.sort((a, b) => a - b).map((id) => {
      const [x, z] = spots.get(id) ?? [-HALF, -HALF];
      const own = called(kind, id);
      if (own === undefined && id) generated.push(id);
      if (id && !spots.has(id)) report.unplaced.push(`${word} ${id}`);
      return { id, name: own ?? (id ? `${word} ${id}` : ''), x: short(x), y: surface(x, z), z: short(z), type: type?.(id) };
    });
  };
  const PARKS: Record<string, string> = { none: 'None', generic: 'Generic', amusement: 'AmusementPark', zoo: 'Zoo', nature: 'NatureReserve', industry: 'Industry', farming: 'Farming', forestry: 'Forestry', ore: 'Ore', oil: 'Oil', campus: 'GenericCampus', tradeSchool: 'TradeSchool', liberalArts: 'LiberalArts', university: 'University', airport: 'Airport', pedestrian: 'PedestrianZone' } satisfies Record<(typeof PARK_TYPES)[number], string>;
  const districts = areaList(areas.ids, areas.districts, Named.District, 'District', report.generated.districts);
  const parks = areaList([0, ...areas.parkTypes.keys()], areas.parks, Named.Park, 'Park', report.generated.parks, (id) => PARKS[areas.parkTypes.get(id) ?? 'none']);

  // ---- transit lines
  const transports: CTransport[] = readTransport(sd).lines.filter((l) => l.flags & LINE_CREATED).map((l) => {
    const stops: number[] = [], kind = l.prefab ?? '';
    for (let n: number | undefined = l.firstStop; n && stops.length < 32768; n = nextStop.get(n)) { stops.push(n); if (nextStop.get(n) === l.firstStop) break; }
    const own = called(Named.Line, l.id), c = l.customColor;
    if (own === undefined) report.generated.lines.push({ id: l.id, kind, n: l.lineNumber });
    if (!c) report.defaultColours.push(l.id);
    return { id: l.id, name: own ?? `${kind} Line ${l.lineNumber}`, type: LINE_TYPES[kind] ?? kind, color: c ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as [number, number, number] : LINE_COLOURS[kind] ?? [128, 128, 128], stops };
  });

  // ---- one-way streets: exact, from each piece's own direction in the save
  const oneway: OneWayResult = { dir: new Map(), source: new Map(), truth: new Map(), stats: { oneway: 0, groups: 0, conflicts: 0, bySource: { transit: 0, keepright: 0, prior: 0, exact: 0 } } };
  for (const s of segs) {
    if (s.path) continue;
    const all = segTypes.get(s.name)!.lanes.filter((l) => ONEWAY_VEHICLES.test(l.vType)), own = all.filter((l) => l.type === 'Vehicle' && /\bCar\b/.test(l.vType)), lanes = own.length ? own : all; // (as in oneway.ts)
    if (!lanes.length) continue;
    let way: 1 | -1 | 0 = lanes.every((l) => l.dir === 'Forward' || l.dir === 'AvoidBackward') ? 1 : lanes.every((l) => l.dir === 'Backward' || l.dir === 'AvoidForward') ? -1 : 0;
    if (!way) continue;
    if (!!(net.segFlags[s.id] & INVERT) !== sd.leftHandTraffic) way = -way as 1 | -1;
    oneway.dir.set(s.id, way); oneway.source.set(s.id, 'exact');
  }
  oneway.stats.oneway = oneway.stats.groups = oneway.stats.bySource.exact = oneway.dir.size;

  const guessed = (m: Map<string, Source>) => new Set([...m].filter(([, s]) => s !== 'names' && s !== 'files').map(([k]) => k)), newRoads = guessed(report.nets), newBuildings = guessed(report.buildings);
  const extras: CityExtras = {
    source: 'save', caps: { lanes: true, buildingParts: true }, producer: 'Cities: Skylines', districtGrid: byCell(areas.districts), districtStats: new Map(), stopInfo: new Map(), oneway,
    guessed: { roads: segs.reduce((n, s) => n + +(!s.path && newRoads.has(s.name)), 0), buildings: buildings.reduce((n, b) => n + +newBuildings.has(b.name), 0) }, unnamed: report.generated,
  };
  extras.built = builtOrder({ segs, buildings, transports }, (i) => net.segBuilt[segs[i].id], (i) => bld.built[buildings[i].id]);
  const city: CityData = { name: meta.cityName || 'Untitled city', generated: wallClock(meta.timeStamp), seaLevel, nodes, segs, buildings, segTypes, districts, parks, transports, height, water, terrainSize: TER, forest: readGrids(sd).forest, forestSize: NAT_RES, extras };
  return { city, report };
}

/** the city with its numbered areas and lines in the language of the page. The map that is kept and shared stays as it was read, for others to see in theirs */
export function inWords(city: CityData): CityData {
  const u = city.extras?.unnamed;
  if (!u) return city;
  // i18n-keys: kinds of line, as the save names them
  const kinds = ['Bus', 'Metro', 'Tram', 'Ferry', 'Train', 'Monorail', 'Trolleybus', 'Sightseeing Bus', 'Intercity Bus', 'Cable Car', 'Blimp', 'Helicopter', 'Pedestrian', 'Subway', 'Airplane', 'Ship'];
  // end i18n-keys
  const named = <T extends { id: number; name: string }>(l: T[], of: Map<number, string>) => l.map((x) => (of.has(x.id) ? { ...x, name: of.get(x.id)! } : x));
  return {
    ...city, districts: named(city.districts, new Map(u.districts.map((id) => [id, t('District {n}', { n: String(id) })]))), parks: named(city.parks, new Map(u.parks.map((id) => [id, t('Park {n}', { n: String(id) })]))),
    transports: named(city.transports, new Map(u.lines.map((l) => [l.id, t('{kind} Line {n}', { kind: kinds.includes(l.kind) ? t(l.kind) : l.kind, n: String(l.n) })]))),
  };
}

export const isCrp = (b: Uint8Array) => b.length >= 4 && b[0] === 0x43 && b[1] === 0x52 && b[2] === 0x41 && b[3] === 0x50;

// i18n-keys: reading errors, shown translated by the page
void ['This .crp file isn\'t a saved game. Open one from the game\'s Saves folder.', 'This save is from a version of the game that Skyline Map can\'t open yet (format {version}). Load the city in the game, save it again, and open the new save.', 'This save is damaged or incomplete. Try the original file, or save again in the game.', 'This save couldn\'t be read. A mod may have changed how the game stores something.'];
// end i18n-keys
/** a save as a map; what it can't read is a FormatError, with the technical reason in `params.save` for a report */
export function readSaveMap(crp: Uint8Array, names: AssetNames, files?: AssetFiles): CityData {
  try { return convert(openSave(crp), namesOf(names), files).city; } catch (err) {
    const code = err instanceof SaveError ? err.code : 'corrupt', save = `${code}: ${err instanceof Error ? err.message : err}`.slice(0, 200);
    if (code === 'not-crp' || code === 'not-save') throw new FormatError('This .crp file isn\'t a saved game. Open one from the game\'s Saves folder.');
    if (code === 'unsupported-version') throw new FormatError('This save is from a version of the game that Skyline Map can\'t open yet (format {version}). Load the city in the game, save it again, and open the new save.', { version: /\d{5,}/.exec(save)?.[0] ?? '?', save });
    if (code === 'truncated' || code === 'damaged') throw new FormatError('This save is damaged or incomplete. Try the original file, or save again in the game.');
    throw new FormatError('This save couldn\'t be read. A mod may have changed how the game stores something.', { save });
  }
}
