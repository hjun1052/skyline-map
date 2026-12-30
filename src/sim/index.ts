// Optional simulation data from a Cities: Skylines save (.crp), layered on an open CSLMapView map.
// Runs in the worker: reads the save, checks it shows the same city state as the map (validate.ts), and
// returns only values attached to individually matched objects, plus save-wide statistics labelled as such.
// The map itself always comes from the export; nothing here changes it.
import { problemsOf } from './problems';
import type { CityData } from '../parse';
import { SaveError, readCrp, readSaveMeta, openSaveData, loadBytes, ASSET_DATA, ASSET_SAVE_META, type SaveData } from './reader';
import { builtOrder, type Built } from '../built';
import { readNet, segmentLanes, type SaveNet } from './net';
import { readBuildings } from './buildings';
import { readCitizens, CF, type BuildingOccupancy, type SavePeople } from './citizens';
import { aggregatePeople, buildingCentres, type SimPeople } from './people';
import { areasOf, type Areas } from './areas';
import { ridersOf, OUTSIDE } from './riders';
import { moversOf } from './follow';
import { haulsOf, type HaulCount } from './hauls';
import { TOURIST_TYPES } from './visit';
import { readTransport, type SaveLine } from './transport';
import { readCityStats, type CityStats } from './city';
import { readGrids } from './grids';
import { readTmpe, TMPE_UNLIMITED_KMH, type TmpeData } from './tmpe';
import { buildRules, type SimRules } from './rules';
import { md5 } from './md5';
import { sceneryOf, type Scenery } from './scenery';
import { validate, M, type Validation } from './validate';
import type { SavePrefabs } from '../lane-infer';
import { laneInfo } from '../build';
import { readVehicles, readPaths, type Fleet, type SavePaths, type SaveVehicles } from './vehicles';
import { tripsOf, type Locals } from './locals';
import { directionalTraffic, type DirTraffic } from './directional';
import { junctionControls, type Control } from './controls';

/** for a map without lanes (.vellummap): the worker's routing copy rebuilt with the real prefabs a matched save names */
export type VellumRouting = (saved: SavePrefabs) => ReturnType<typeof import('../lane-infer')['routingCopy']>;

export type SimErrorCode = 'not-crp' | 'not-save' | 'unsupported-version' | 'truncated' | 'damaged' | 'corrupt' | 'incompatible' | 'skysave-bad' | 'skysave-newer' | 'no-city' | 'skysave-mismatch' | 'unreadable';

export interface SimSave {
  city: string | null;
  /** when the game wrote the save (its own timestamp, not the file's) */
  savedAt: string | null;
  /** in-game date and time */
  gameDate: string | null;
  format: number | null;
}

export interface SimLine {
  id: number;
  /** "weekly passengers" exactly as the game's line panel shows it (smoothed average) */
  residents: number; tourists: number;
  /** the last completed week, raw counts */
  lastResidents: number; lastTourists: number;
  ageShares: [number, number, number, number, number];
  /** car trips saved, % (the panel shows it for ordinary lines only) */
  tripsSaved: number | null;
  /** a sightseeing bus line's ticket, in cents; null for every other line (absent in .skysave files made before it was read) */
  ticketPrice?: number | null;
}

/** vehicles on matched transit lines at the moment of the save: the stop (node id) each heads for, where it is, and how many are aboard */
export interface LineVehicles { line: Uint16Array; stop: Uint16Array; x: Float32Array; z: Float32Array; riders: Uint16Array }
/** a vehicle that will reach a stop: seconds from the save (an estimate, router.ts arrivals), and where it goes
 *  from there: the station it ends at (`to`), else the next named one (`via`: a circular line, or an end without a name), or the compass octant (geo.ts COMPASS) of the next one. `v`: its index in LineVehicles */
export interface Arrival { v: number; line: number; eta: number; riders: number; to?: string; via?: string; dir?: number }

export interface SimData {
  ok: true;
  /** one-way roads the open map shows otherwise: segment, and 1 (start to end) or -1 (the worker fills it in) */
  ways?: [number, 1 | -1][];
  save: SimSave;
  v: Validation;
  /** traffic by direction on two-way roads, estimated from the save's vehicles (sim/directional.ts); null when this save's
   *  vehicle records aren't read (older format) */
  trafficDir: DirTraffic | null;
  /** m_trafficDensity (0-100 %) for matched segments only */
  traffic: { ids: Uint16Array | Uint32Array; pct: Uint8Array } | null;
  /** occupancy for matched buildings only; -1 = the building has no units of that kind */
  buildings: { ids: Uint16Array; residents: Int32Array; households: Int32Array; homes: Int32Array; workers: Int32Array; students: Int32Array; visitors: Int32Array; level: Uint8Array; happiness: Uint8Array;
    /** tourists there now, visiting or staying at it as a hotel, by Citizen.TouristType [i * 5 + type] (absent in .skysave files made before it was read) */
    tourists?: Uint16Array;
    /** how many visitors fit (up to 4 too many, sim/citizens.ts), -1 = no visit units; problem icons as in sim/problems.ts, and how many
     *  buildings of the whole save have one, matched or not (all absent in .skysave files made before they were read) */
    visitPlaces?: Int32Array; problems?: Uint32Array; problemTotal?: number } | null;
  /** TM:PE per matched segment: distinct custom lane speed limits (km/h, TMPE_UNLIMITED_KMH = none), the prefab default override, parking */
  tmpe: { segs: { id: number; kmh: number[]; typeDefault: number | null; parking: [boolean, boolean] | null }[]; modVersion: string | null } | null;
  /** ridership for matched lines only */
  lines: SimLine[] | null;
  /** who lives where (absent in .skysave files made before it was added up) */
  areas?: Areas | null;
  /** null when this save's vehicle records aren't read; absent in .skysave files made before they were kept */
  lineVehicles?: LineVehicles | null;
  /** set by the worker's router: per stop node, the vehicles on their way to it, soonest first */
  arrivals?: Map<number, Arrival[]>;
  /** traffic lights and stop/yield signs per junction approach, on matched segments (sim/controls.ts); null if unreadable */
  controls: Control[] | null;
  /** the order the city was built in, for matched roads and buildings (absent in .skysave files made before it was read) */
  built?: Built | null;
  /** save-wide figures for the whole city (not limited to matched objects) */
  city: CityStats | null;
  /** simulation grids (see grids.ts for extents) */
  grids: { landValue: Uint16Array; noise: Uint16Array; crime: Uint16Array; pollution: Uint8Array } | null;
  /** features whose save section could not be read (reason codes, not shown verbatim) */
  unavailable: string[];
  /** routing rules for the worker's router (stripped before the result goes to the page) */
  rules?: SimRules;
  /** what the rules contain, for the page */
  rulesSummary: SimRules['summary'] | null;
  /** .vellummap only: drivable road segments whose lanes now come from their real prefab (named by this save), out of
   *  all drivable ones, and the same as a share of drivable road length (what the page shows) */
  savedLanes: { exact: number; roads: number; lenShare: number } | null;
  /** .vellummap only: what the save says about each matched road or path. `prefab` is the save's own name for it; lanes,
   *  speed (the road type's limit, km/h) and one-way only where the lane catalogue knows that prefab with the save's lane
   *  count. `bike`: true / false where known, undefined where the road type is unknown (a name with Bicycle/Bike counts). */
  roadFacts: Map<number, RoadFact> | null;
  /** .vellummap only: the rebuilt routing copy for the worker's router (stripped before the result goes to the page) */
  routing?: ReturnType<VellumRouting>;
  /** .vellummap only: the save's prefab and lane count per matched road, what `routing` is rebuilt from when a .skysave
   *  opens (kept in the worker; stripped before the result goes to the page) */
  prefabs?: SavePrefabs;
  /** citizens and vehicles added up per building, road and line (sim/people.ts); kept in the worker, which answers the page
   *  one building at a time, 'commute' (stripped before the result goes to the page, and not in a .skysave) */
  people?: SimPeople;
  /** where everything stands, for the street view (scenery.ts); kept in the worker like `people` until the page asks ('scenery') */
  scenery?: Scenery;
  /** set by the worker: it holds this save's `people` and answers 'commute' (false for a .skysave, which has none) */
  commute?: boolean;
  /** set by the worker with `commute`: citizens on the move, and how many of them it can show ('follow') */
  follow?: { shown: number; moving: number };
  /** likewise, set by the worker: freight and city service vehicles on the move, per kind (sim/hauls.ts) */
  hauls?: { freight: HaulCount[]; service: HaulCount[] };
  /** a .skysave's fares and toll prices (unchecked: the page runs them through sanitizeContext) */
  context?: unknown;
  ms: number;
}

export interface RoadFact { prefab: string; lanes?: number; speed?: number; oneway?: boolean; bike?: boolean }

export interface SimFailure { ok: false; code: SimErrorCode; detail: string; save?: SimSave; v?: Validation }

export type SimResult = SimData | SimFailure;

export async function loadSim(buf: ArrayBuffer, city: CityData, step: (s: string) => void, vellum?: VellumRouting): Promise<SimResult> {
  const t0 = performance.now();
  let save: SimSave | undefined;
  try {
    step('Reading save file');
    const bytes = await loadBytes(buf);
    const crp = readCrp(bytes);
    const metaEntry = crp.entries.find((e) => e.type === ASSET_SAVE_META);
    const dataEntry = crp.entries.find((e) => e.type === ASSET_DATA);
    if (!metaEntry || !dataEntry) throw new SaveError('not-save', 'not a saved game');
    if (dataEntry.offset + dataEntry.size > bytes.length) throw new SaveError('truncated', 'save data ends early');
    const meta = readSaveMeta(bytes, metaEntry);
    save = { city: meta.cityName ?? null, savedAt: meta.timeStamp ?? null, gameDate: null, format: null };
    const data = bytes.subarray(dataEntry.offset, dataEntry.offset + dataEntry.size);
    // the game stores the MD5 of the data block; any copy error or damage shows up here, before parsing
    if (/^[0-9a-f]{32}$/.test(dataEntry.checksum) && md5(data) !== dataEntry.checksum) throw new SaveError('damaged', 'data checksum mismatch');
    const formatOf = new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
    save.format = formatOf;
    const sd = openSaveData(data);
    save.gameDate = sd.gameDate;

    step('Checking it matches this map');
    const net = readNet(sd);
    const bld = readBuildings(sd);
    const unavailable: string[] = [];
    const tryRead = <T>(name: string, f: () => T): T | null => { try { return f(); } catch (err) { console.warn('[atlas] sim: ' + name, err); unavailable.push(name); return null; } };
    const transport = tryRead('transit', () => readTransport(sd));
    const { v, m } = validate(city, net, bld, transport ? transport.lines.map((l) => ({ id: l.id, created: (l.flags & 1) !== 0, firstStop: l.firstStop })) : null);
    if (v.verdict === 'incompatible') return { ok: false, code: 'incompatible', detail: v.reason, save, v };

    step('Reading city data');
    // a .vellummap names no prefabs: the save does, for every matched segment. Lanes, TM:PE rules and routing then use
    // those real prefabs wherever the lane catalogue knows them and their lane count lines up with the save's lane chain
    let simCity = city, routing: ReturnType<VellumRouting> | undefined, prefabs: SavePrefabs | undefined, savedLanes: SimData['savedLanes'] = null, roadFacts: SimData['roadFacts'] = null;
    if (vellum) {
      const saved: SavePrefabs = new Map();
      for (const s of city.segs) if (!s.path && m.seg[s.id] === M.Verified) saved.set(s.id, { name: net.prefabNames[net.segPrefab[s.id]] ?? '', lanes: segmentLanes(net, s.id).length });
      routing = vellum(saved); prefabs = saved;
      simCity = routing.city;
      const known = routing.city.extras?.exactLanes ?? new Set<number>(), rSeg = new Map(routing.city.segs.map((x) => [x.id, x]));
      let exact = 0, len = 0, lenExact = 0;
      for (const id of routing.roads) {
        const x = rSeg.get(id); if (!x) continue;
        let l = 0; for (let i = 1; i < x.pts.length; i++) l += Math.hypot(x.pts[i].x - x.pts[i - 1].x, x.pts[i].z - x.pts[i - 1].z);
        len += l; if (known.has(id)) { exact++; lenExact += l; }
      }
      savedLanes = { exact, roads: routing.roads.size, lenShare: len ? lenExact / len : 0 };
      roadFacts = new Map();
      for (const [id, sp] of saved) {
        const named = /Bicycle|Bike/i.test(sp.name);
        const x = known.has(id) ? rSeg.get(id) : undefined;
        if (!x) { roadFacts.set(id, { prefab: sp.name, ...(named ? { bike: true } : {}) }); continue; }
        const li = laneInfo(routing.city.segTypes.get(x.name));
        roadFacts.set(id, { prefab: sp.name, lanes: li.driven, ...(li.speed > 0 && li.speed < 200 ? { speed: li.speed } : {}), oneway: li.oneway, bike: li.bike || named });
      }
    }
    const traffic = trafficOf(city, net, m.seg);
    // .vellummap: only roads whose real lanes the save named (a guessed lane layout can't say which way a lane runs)
    let trafficDir: DirTraffic | null = null;
    // left-hand traffic is skipped like the per-direction rules (no left-hand save tested: lane directions may be mirrored)
    const veh = sd.version >= 121033 ? tryRead('vehicles', () => readVehicles(sd)) : null;
    const paths = veh ? tryRead('vehicles', () => readPaths(sd)) : null;
    if (veh && paths && !sd.leftHandTraffic) trafficDir = tryRead('vehicles', () => directionalTraffic(simCity, net, (id) => m.seg[id] === M.Verified, veh, paths, vellum ? routing?.city.extras?.exactLanes : undefined)) ?? null;
    const cit = tryRead('buildings', () => readCitizens(sd, bld));
    const buildings = cit ? buildingsOf(city, m.bld, cit.occupancy, bld) : null;
    // computed from data already read: a failure here is a bug, logged without marking any section unreadable
    let people: SimPeople | undefined, areas: Areas | null = null;
    try { if (cit) areas = areasOf(cit.people, bld.happiness, buildingCentres(city), (b) => m.bld[b] === M.Verified); if (cit) people = aggregatePeople(cit.people, paths, veh?.fleet ?? null, (b) => m.bld[b] === M.Verified); if (cit && people && veh && paths) {
      people.locals = localsOf(city, m.seg, cit.people, veh, paths);
      const outside = (b: number) => /Connection$/.test(bld.prefabNames[bld.prefab[b]] ?? '');
      const place = (b: number) => (!b ? 0 : outside(b) ? OUTSIDE : m.bld[b] === M.Verified ? b : 0);
      people.riders = ridersOf(cit.people, paths, veh.fleet, city, onLines(veh.fleet, city, m.line), (s) => m.seg[s] === M.Verified, (s) => / Line$/.test(net.prefabNames[net.segPrefab[s]] ?? ''), place);
      const lanes = new Map(simCity.segs.map((s) => [s.id, simCity.segTypes.get(s.name)?.lanes]));
      people.movers = moversOf(cit.people, paths, veh.fleet, net, city, (s) => lanes.get(s), (s) => m.seg[s] === M.Verified, place);
      const haul = (which: 'freight' | 'service') => haulsOf(which, veh.work, paths, net, city, (s) => lanes.get(s), (s) => m.seg[s] === M.Verified, (b) => (m.bld[b] === M.Verified ? b : 0));
      people.hauls = { freight: haul('freight'), service: haul('service') };
    } if (buildings && people) buildings.tourists = touristsOf(buildings.ids, people.tourists5); } catch (err) { console.warn('[atlas] sim: people', err); }
    const tmpeData = tryRead('tmpe', () => readTmpe(sd.modData));
    const tmpe = tmpeData ? tmpeOf(simCity, tmpeData, net, m.seg) : null;
    const rules = tryRead('rules', () => buildRules(simCity, net, m.seg, tmpeData, sd.leftHandTraffic)) ?? undefined;
    // traffic lights and stop/yield signs at junction approaches, on segments the save matched (navigation simulation)
    const tmpeOpt = sd.modData.get('TMPE_Options');
    const controls = tryRead('controls', () => junctionControls(simCity, net, tmpeData, tmpeOpt && tmpeOpt.length > 18 ? tmpeOpt[18] !== 0 : null).filter((c) => m.seg[c.seg] === M.Verified)) ?? null;
    const lines = transport ? linesOf(transport.lines, m.line) : null;
    const lineVehicles = transport && veh ? lineVehiclesOf(veh.fleet, city, m.line) : null;
    const cityStats = tryRead('city', () => readCityStats(sd, v.verdict === 'match' ? undefined : city.parks));
    const g = tryRead('grids', () => readGrids(sd));
    const grids = g ? { landValue: g.landValue, noise: g.noise, crime: g.crime, pollution: g.groundPollution } : null;
    const built = builtOrder(city, (i) => (m.seg[city.segs[i].id] === M.Verified ? net.segBuilt[city.segs[i].id] : NaN), (i) => (m.bld[city.buildings[i].id] === M.Verified ? bld.built[city.buildings[i].id] : NaN));
    return { ok: true, save, v, built, traffic, buildings, tmpe, lines, lineVehicles, areas, city: cityStats, grids, unavailable, rules, rulesSummary: rules?.summary ?? null, trafficDir, controls, savedLanes, roadFacts, routing, prefabs, people, scenery: tryRead('street view', () => sceneryOf(sd, net, bld, veh?.cars ?? null, new Map((transport?.lines ?? []).flatMap((l) => l.customColor ? [[l.id, l.customColor] as const] : [])), g?.soil)) ?? undefined, ms: Math.round(performance.now() - t0) };
  } catch (err) {
    if (err instanceof SaveError) return { ok: false, code: err.code, detail: err.message, save };
    if (err instanceof RangeError) return { ok: false, code: 'truncated', detail: err.message, save };
    return { ok: false, code: 'corrupt', detail: (err as Error).message ?? String(err), save };
  }
}

function trafficOf(city: CityData, net: SaveNet, seg: Uint8Array) {
  const ids: number[] = [], pct: number[] = [];
  for (const s of city.segs) if (seg[s.id] === M.Verified) { ids.push(s.id); pct.push(net.segTraffic[s.id]); }
  return { ids: Uint16Array.from(ids), pct: Uint8Array.from(pct) };
}

function touristsOf(ids: Uint16Array, t5: Uint32Array): Uint16Array {
  const out = new Uint16Array(ids.length * TOURIST_TYPES);
  for (let i = 0; i < ids.length; i++) for (let k = 0; k < TOURIST_TYPES; k++) out[i * TOURIST_TYPES + k] = Math.min(65535, t5[ids[i] * TOURIST_TYPES + k]);
  return out;
}

function buildingsOf(city: CityData, bm: Uint8Array, occ: BuildingOccupancy, bld: ReturnType<typeof readBuildings>): SimData['buildings'] {
  const ids = city.buildings.filter((b) => bm[b.id] === M.Verified).map((b) => b.id);
  const col = (a: Int32Array) => Int32Array.from(ids, (i) => a[i]);
  return {
    ids: Uint16Array.from(ids),
    residents: col(occ.residents), households: col(occ.households), homes: col(occ.homes),
    workers: col(occ.workers), students: col(occ.students), visitors: col(occ.visitors),
    level: Uint8Array.from(ids, (i) => bld.level[i]), happiness: Uint8Array.from(ids, (i) => bld.happiness[i]),
    visitPlaces: col(occ.visitPlaces), problems: Uint32Array.from(ids, (i) => problemsOf(bld, i)), problemTotal: bld.flags.reduce((n, f, i) => n + (f && problemsOf(bld, i) ? 1 : 0), 0),
  };
}

/** TM:PE rules, attached through the save's own lane chains to matched segments only. */
function tmpeOf(city: CityData, t: TmpeData, net: SaveNet, seg: Uint8Array): SimData['tmpe'] {
  const laneSeg = new Map<number, number>();
  for (const s of city.segs) {
    if (seg[s.id] !== M.Verified) continue;
    // the lane chain must line up with the export's lane list, or lane-level rules can't be placed
    const lanes = segmentLanes(net, s.id);
    const st = city.segTypes.get(s.name);
    if (!st || st.lanes.length !== lanes.length) continue;
    for (const l of lanes) laneSeg.set(l, s.id);
  }
  const per = new Map<number, { id: number; kmh: number[]; typeDefault: number | null; parking: [boolean, boolean] | null }>();
  const get = (id: number) => { let e = per.get(id); if (!e) per.set(id, (e = { id, kmh: [], typeDefault: null, parking: null })); return e; };
  for (const sl of t.speedLimits) { const id = laneSeg.get(sl.lane); if (id !== undefined) { const e = get(id); if (!e.kmh.includes(sl.kmh)) e.kmh.push(sl.kmh); } }
  const defaults = new Map(t.customDefaultSpeedLimits.map((d) => [d.prefab, d.kmh]));
  // by the save's own prefab name: on a .vellummap the city's road name can be an estimate (on a .cslmap they are the same)
  if (defaults.size) for (const s of city.segs) { const n = net.prefabNames[net.segPrefab[s.id]] ?? ''; if (seg[s.id] === M.Verified && defaults.has(n)) get(s.id).typeDefault = defaults.get(n)!; }
  for (const p of t.parking) if (seg[p.segment] === M.Verified) get(p.segment).parking = [p.forward, p.backward];
  for (const e of per.values()) e.kmh.sort((a, b) => a - b);
  void TMPE_UNLIMITED_KMH;
  return { segs: [...per.values()], modVersion: t.modVersion };
}

function linesOf(lines: SaveLine[], lm: Uint8Array): SimLine[] {
  return lines.filter((l) => lm[l.id] === M.Verified).map((l) => ({
    id: l.id,
    residents: l.weekly.residents, tourists: l.weekly.tourists,
    lastResidents: l.lastWeek.residents, lastTourists: l.lastWeek.tourists,
    ageShares: l.ageShares,
    tripsSaved: l.lineType === 'default' ? l.tripsSaved : null,
    ticketPrice: l.ticketPrice,
  }));
}

function localsOf(city: CityData, seg: Uint8Array, p: SavePeople, veh: SaveVehicles, paths: SavePaths): Locals {
  // 1: a matched road or path, 2: a matched stop-to-stop segment of a transit line
  const kind = new Uint8Array(seg.length);
  for (const s of city.segs) if (seg[s.id] === M.Verified) kind[s.id] = s.path ? 2 : 1;
  const resident = (_: number, i: number) => !(p.flags[p.trips.citizen[i]] & CF.tourist), offLine = (_: number, i: number) => !veh.onLine[i];
  return { rides: tripsOf(p.trips.path.filter(resident), p.trips.pathIndex.filter(resident), paths, (s) => kind[s] === 2), drives: tripsOf(veh.path.filter(offLine), veh.pathIndex.filter(offLine), paths, (s) => kind[s] === 1) };
}

/** the vehicles (index in the fleet) of matched lines that head for one of their line's stops */
function onLines(f: Fleet, city: CityData, lm: Uint8Array): number[] {
  const stops = new Map(city.transports.map((t) => [t.id, new Set(t.stops)]));
  return Array.from(f.line.keys()).filter((i) => f.line[i] && lm[f.line[i]] === M.Verified && stops.get(f.line[i])?.has(f.target[i]));
}

function lineVehiclesOf(f: Fleet, city: CityData, lm: Uint8Array): LineVehicles {
  const on = onLines(f, city, lm);
  return { line: Uint16Array.from(on, (i) => f.line[i]), stop: Uint16Array.from(on, (i) => f.target[i]), x: Float32Array.from(on, (i) => f.x[i]), z: Float32Array.from(on, (i) => f.z[i]),
    riders: Uint16Array.from(on, (i) => Math.min(65535, f.transferSize[i])) };
}

/** typed arrays to transfer to the page */
export function transferables(r: SimResult): ArrayBuffer[] {
  if (!r.ok) return [];
  const out: ArrayBufferLike[] = [];
  if (r.traffic) out.push(r.traffic.ids.buffer, r.traffic.pct.buffer);
  if (r.trafficDir) out.push(r.trafficDir.ids.buffer, r.trafficDir.f.buffer, r.trafficDir.b.buffer, r.trafficDir.evidence.buffer, r.trafficDir.queue.buffer, r.trafficDir.heading.buffer, r.trafficDir.trusted.buffer);
  if (r.buildings) for (const k of ['ids', 'residents', 'households', 'homes', 'workers', 'students', 'visitors', 'level', 'happiness'] as const) out.push(r.buildings[k].buffer);
  if (r.lineVehicles) for (const a of Object.values(r.lineVehicles)) out.push(a.buffer);
  if (r.areas) for (const a of Object.values(r.areas)) out.push(a.buffer);
  for (const a of [r.buildings?.tourists, r.buildings?.visitPlaces, r.buildings?.problems]) if (a) out.push(a.buffer);
  if (r.grids) out.push(r.grids.landValue.buffer, r.grids.noise.buffer, r.grids.crime.buffer, r.grids.pollution.buffer);
  return [...new Set(out)] as ArrayBuffer[];
}
