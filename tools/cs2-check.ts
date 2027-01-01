// Cities: Skylines II save reader checks: src/cs2save.ts.
//
// 1. Always (CI): a tiny made-up save, written here the way the game writes one (tables, archetypes, packed columns), with a
//    two-way street, a one-way street, a rotated house, a district, a bus line and a lake; then damaged versions of it.
// 2. With a real save (`npm run check:cs2 -- <file.cok>`, or tools/fixtures/local/*.cok, git-ignored): what the save says in
//    two places must agree: roads and the ground under them, curves and junctions, lots and asset names, bus routes and roads.
import { areasOfNow } from '../src/sim/areas';
import { buildingCentres, commuteOfNow } from '../src/sim/people';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { zstdCompressSync } from 'node:zlib';
import { builtById, builtOrder, isBuilt } from '../src/built';
import { isCok, levelled, readCok, serviceOf, tidy, unpackColumn } from '../src/cs2save';
import { isCmm } from '../src/cmm';
import { joinEnds } from '../src/ends';
import { buildCity, laneInfo, makeTerrainSampler } from '../src/build';
import { Router } from '../src/router';
import { detectTolls } from '../src/tolls';
import { hasCityData, packMap, unpackMap } from '../src/skycity';
import { FormatError } from '../src/vellummap';
import type { CityData } from '../src/parse';
import type { CGarden } from '../src/parse';
import { zip } from './zip';
import { inWords } from '../src/savemap';
import { setLang } from '../src/i18n';
import { setMapExtent, USUAL_HALF } from '../src/geo';

let failures = 0;
const ok = (name: string, good: boolean, more: unknown = '') => { console.log(`${good ? '  ok ' : 'FAIL '} ${name}${more === '' ? '' : ` (${more})`}`); if (!good) failures++; };

// ------------------------------------------------------------------ writing a save
const u32 = (...v: number[]) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeInt32LE(x | 0, i * 4)); return b; };
const f32 = (...v: number[]) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeFloatLE(x, i * 4)); return b; };
const text = (s: string) => Buffer.concat([u32(s.length), Buffer.from(s)]); // counted in UTF-16 units, written as UTF-8
/** the reverse of unpackColumn */
function pack(b: Uint8Array, size: number): Buffer {
  const n = b.length / size, out = Buffer.alloc(b.length);
  let last = 0;
  for (let k = 0, i = 0; k < size; k++) for (let j = 0; j < n; j++, i++) { const v = b[j * size + k]; out[i] = v - last; last = v; }
  return out;
}
const FLAG: Record<string, number> = { 'Net.Curve': 34, 'Net.Node': 34, 'Net.Lane': 34, 'Prefabs.PrefabRef': 34, 'Areas.Node': 36, 'Zones.Cell': 36, 'Net.CarLane': 2, 'Routes.Waypoint': 2 };
/** groups of entities: per component one Buffer for all of them, or null for a tag */
type Group = { count: number; parts: Record<string, Buffer | null> };
const PREFABS = ['Small Road', 'Highway Oneway - 2 lanes', 'Car Drive Lane 3', 'Highway Drive Lane 4', 'Pedestrian Lane 3', 'EU_ResidentialLow01_L5_2x4', 'Wieża 水塔 🗼', 'District Area', 'Bus Line', 'EU_BusStop02', 'Bicycle Lane 2', 'EU Residential High', 'Industrial Manufacturing', 'Bus01', 'PopulationCount', 'Money', 'Wellbeing', 'Health', 'EducationCount', 'PassengerCountBus', 'PassengerCountTaxi', 'Grass Surface 01', 'Clip Surface', 'HedgeLow01', 'FenceIndustrialLow01', 'GreenBushWild01', 'OakTree01'];
const P = (n: string) => PREFABS.indexOf(n); // the prefab entities come first, so this is also their id

async function save(change: { /** the player named nothing */ nameless?: boolean; size?: number; cut?: number; /** no world map */ lone?: boolean; /** metres to the edge of the playable map */ play?: number; /** the game counts people on their way in, too */ all?: boolean; /** no list of tags and no ids after the asset names, as before 2025 */ old?: boolean; /** format number of the save */ format?: number; /** noise cells of an unknown size */ odd?: boolean } = {}): Promise<Uint8Array> {
  const line = (a: number[], b: number[]) => f32(...[0, 1 / 3, 2 / 3, 1].flatMap((s) => a.map((v, k) => v + (b[k] - v) * s))), Y = 100, HALF = Math.SQRT1_2;
  const np = PREFABS.length, N = np, E = N + 3, L = E + 2, H = L + 6, D = H + 1, S = D + 1, B = S + 2, W = B + 1, V = W + 2 + 2 + 3, X = V + 2 + 3 + 2 + 1;
  const person = (age: number, well: number, health: number) => Buffer.concat([Buffer.from([age, 0, well, health]), Buffer.alloc(10)]);
  const record = (n: number, f: (i: number) => number) => { const b = Buffer.alloc(4 + (n + 1) * 16); b.writeInt32LE(n + 1); for (let i = 0; i < n; i++) { if (change.format) b.writeDoubleLE(f(i), 4 + i * 16); else b.writeBigInt64LE(BigInt(f(i)), 4 + i * 16); } return b; };
  const groups: Group[] = [
    { count: np, parts: { 'Prefabs.PrefabData': u32(...PREFABS.map((_, i) => i)), 'Prefabs.ObjectGeometryData': Buffer.concat(PREFABS.map(() => f32(-7.8, 0, -15.8, 7.8, 9, 15.8))), 'Prefabs.BuildingTerraformData': Buffer.concat(PREFABS.map(() => f32(-4.8, -7.8, -7.8, -9.8, -14.8, -14.8, 7.8, 7.8, 7.8, 14.8, 14.8, 14.8))), 'Prefabs.BuildingData': Buffer.concat(PREFABS.map(() => u32(2, 4, 0))),
      'Prefabs.ZoneData': Buffer.concat(PREFABS.map((n, i) => Buffer.from([i, 0, n === 'EU Residential High' ? 1 : n === 'Industrial Manufacturing' ? 3 : 0, 0]))), 'Prefabs.PublicTransportVehicleData': Buffer.concat(PREFABS.map(() => Buffer.concat([Buffer.alloc(5), u32(40), Buffer.alloc(4)]))),
      'Prefabs.SpawnableBuildingData': Buffer.concat(PREFABS.map((n) => Buffer.concat([u32(-1), Buffer.from([n.includes('_L5_') ? 4 : 0])]))) } },
    { count: 3, parts: { 'Net.Node': Buffer.concat([[0, 0], [100, 0], [100, 200]].map(([x, z]) => f32(x, Y, z, 0, 0, 0, 1))) } },
    // a two-way street eastwards, then a one-way road in an S, drawn northwards but driven southwards, with a bicycle lane against the cars
    { count: 2, parts: { 'Net.BuildOrder': u32(400, 416, 0x9000_0000, 0x9000_0010), 'Net.Edge': u32(N, N + 1, N + 1, N + 2), 'Net.Curve': Buffer.concat([line([0, Y, 0], [100, Y, 0]), f32(100, Y, 0, 140, Y, 60, 60, Y, 140, 100, Y, 200)]), 'Prefabs.PrefabRef': u32(P('Small Road'), P('Highway Oneway - 2 lanes')),
      // cars took four times as long as they needed on the first, longest around 18:00; none drove on the second
      'Net.Road': Buffer.concat([f32(2, 2, 2, 10, 2, 2, 2, 10, ...Array(8).fill(1)), Buffer.from([0]), Buffer.alloc(65)]) } },
    { count: 5, parts: { 'Net.LaneFlow': Buffer.concat([f32(1, 1, 1, 1, 1, 1, 1, 1, 0, 0), f32(3, 3, 3, 19, 1, 1, 1, 1, 0, 0), Buffer.alloc(3 * 40)]), 'Net.Lane': Buffer.alloc(5 * 24), 'Net.EdgeLane': null, 'Common.Owner': u32(E, E, E + 1, E + 1, E + 1),
      'Net.Curve': Buffer.concat([line([0, Y, -1.5], [100, Y, -1.5]), line([100, Y, 1.5], [0, Y, 1.5]), line([98, Y, 200], [98, Y, 0]), line([102, Y, 200], [102, Y, 0]), line([106, Y, 0], [106, Y, 200])]),
      'Net.CarLane': Buffer.concat([22.2222, 22.2222, 55.5556, 55.5556, 0].map((v) => Buffer.concat([u32(-1, 0), f32(v, v), Buffer.alloc(11)]))), 'Prefabs.PrefabRef': u32(P('Car Drive Lane 3'), P('Car Drive Lane 3'), P('Highway Drive Lane 4'), P('Highway Drive Lane 4'), P('Bicycle Lane 2')) } },
    { count: 1, parts: { 'Net.Lane': Buffer.alloc(24), 'Net.EdgeLane': null, 'Net.PedestrianLane': Buffer.alloc(8), 'Common.Owner': u32(E), 'Net.Curve': line([0, Y, 6.5], [100, Y, 6.5]), 'Prefabs.PrefabRef': u32(P('Pedestrian Lane 3')) } },
    // a house turned a quarter: 16 m wide and 32 m deep, so 32 m from west to east
    { count: 1, parts: { 'Buildings.Building': Buffer.alloc(13), 'Buildings.ResidentialProperty': null, 'Objects.Transform': f32(50, Y, 40, 0, HALF, 0, HALF), 'Prefabs.PrefabRef': u32(P('EU_ResidentialLow01_L5_2x4')) } },
    { count: 1, parts: { 'Areas.District': u32(0), 'Areas.Node': Buffer.concat([u32(4), ...[[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, z]) => f32(x, Y, z, 0))]), 'Prefabs.PrefabRef': u32(P('District Area')) } },
    { count: 2, parts: { 'Routes.TransportStop': Buffer.alloc(32), 'Objects.Transform': f32(10, Y, 5, 0, 0, 0, 1, 100, Y, 150, 0, 0, 0, 1) } },
    { count: 1, parts: { 'Routes.TransportLine': f32(0, 150, 0, 0), 'Routes.RouteNumber': u32(7), 'Routes.Color': Buffer.from([10, 20, 30, 255]), 'Prefabs.PrefabRef': u32(P('Bus Line')) } },
    { count: 2, parts: { 'Routes.Waypoint': u32(1, 0), 'Routes.Position': f32(100, Y, 150, 10, Y, 0), 'Routes.Connected': u32(S + 1, S), 'Routes.WaitingPassengers': u32(7, 0, 0, 0), 'Common.Owner': u32(B, B) } },
    // from the first stop along a street lane and a highway lane; the second lane's end is written out (a stop on the way)
    { count: 2, parts: { 'Routes.Segment': u32(0, 1), 'Common.Owner': u32(B, B), 'Pathfind.PathElement': Buffer.concat([u32(2, L), Buffer.from([0x10, 0]), u32(L + 2), Buffer.from([0x20]), f32(0.25), Buffer.from([0]), u32(0)]) } },
    { count: 3, parts: { 'Objects.Tree': Buffer.alloc(6), 'Objects.Transform': f32(...[1, 2, 3].flatMap((i) => [-1000 + i, Y, -1000, 0, 0, 0, 1])) } },
    // a bus of two parts on its way to the first waypoint, one passenger in the front and two behind
    { count: 1, parts: { 'Vehicles.PublicTransport': Buffer.alloc(4), 'Vehicles.LayoutElement': u32(2, V, V + 1), 'Routes.CurrentRoute': u32(B), 'Common.Target': u32(W), 'Objects.Transform': f32(60, Y, 0, 0, 0, 0, 1), 'Prefabs.PrefabRef': u32(P('Bus01')) } },
    { count: 1, parts: { 'Vehicles.PublicTransport': Buffer.alloc(4), 'Routes.CurrentRoute': u32(B), 'Objects.Transform': f32(50, Y, 0, 0, 0, 0, 1), 'Prefabs.PrefabRef': u32(P('Bus01')) } },
    { count: 3, parts: { 'Creatures.CurrentVehicle': u32(V, 0, V + 1, 0, V + 1, 0) } },
    // two zoned blocks: 3 by 2 cells of housing with one cell that is taken away and one that another block has, then 1 by 1 of industry
    { count: 2, parts: { 'Zones.Block': Buffer.concat([f32(200, Y, 200, 0, 1), u32(3, 2), f32(400, Y, 200, 1, 0), u32(1, 1)]), 'Zones.Cell': Buffer.concat([u32(6, 1), ...[0, 0, 3, 0, 0, 1, 2].map((k) => Buffer.from([k === 3 ? 2 : k & 1, 0, k === 2 ? P('Industrial Manufacturing') : P('EU Residential High'), 0, 9, 0]))]) } },
    { count: 1, parts: { 'Common.TimeData': Buffer.concat([u32(1000, 2030), Buffer.from([11, 6, 0])]) } },
    // a shop's building with a company of up to 5 jobs; a household in the house, one on its way in, a commuters' one
    { count: 1, parts: { 'Buildings.Building': Buffer.alloc(13), 'Objects.Transform': f32(50, Y, 340, 0, 0, 0, 1), 'Prefabs.PrefabRef': u32(P('EU_ResidentialLow01_L5_2x4')) } },
    { count: 1, parts: { 'Companies.WorkProvider': u32(5), 'Buildings.PropertyRenter': u32(X) } },
    { count: 2, parts: { 'Citizens.Household': Buffer.from([4, 0]), 'Buildings.PropertyRenter': u32(H, H) } },
    { count: 1, parts: { 'Citizens.Household': Buffer.from([4]), 'Citizens.CommuterHousehold': null } },
    // two adults with a job, one of them dead, and a commuter; a child at a school that isn't on the map; a senior who only is on the way in
    { count: 3, parts: { 'Citizens.Citizen': Buffer.concat([person(1, 80, 60), person(1, 0, 0), person(1, 0, 0)]), 'Citizens.HouseholdMember': u32(X + 2, X + 2, X + 4), 'Citizens.HealthProblem': Buffer.concat([0, 2, 0].map((k) => Buffer.concat([Buffer.alloc(8), Buffer.from([k, 0])]))), 'Citizens.Worker': Buffer.concat([1, 1, 1].map(() => Buffer.concat([u32(X + 1), Buffer.alloc(6)]))) } },
    { count: 1, parts: { 'Citizens.Citizen': person(0, 90, 91), 'Citizens.HouseholdMember': u32(X + 2), 'Citizens.Student': Buffer.concat([u32(N), Buffer.alloc(5)]) } },
    { count: 1, parts: { 'Citizens.Citizen': person(3, 10, 10), 'Citizens.HouseholdMember': u32(X + 3) } },
    // the game's record: 100 values and one being filled; happiness came with an update, for the last 40
    ...[['PopulationCount', 100, (i: number) => 70 + i], ['Money', 100, (i: number) => -8000 + i * 100], ['Wellbeing', 40, () => 90 * 160], ['Health', 40, () => 70 * 160], ['PassengerCountBus', 100, (i: number) => (i < 92 ? 2 : 9)], ['PassengerCountTaxi', 100, () => 50]].map(([n, len, f]) => ({ count: 1, parts: { 'City.CityStatistic': record(len as number, f as (i: number) => number), 'Prefabs.PrefabRef': u32(P(n as string)) } })),
    { count: 5, parts: { 'City.CityStatistic': Buffer.concat([10, 20, 30, 0, 20].map((v) => record(100, () => v))), 'City.StatisticParameter': u32(0, 1, 2, 3, 4), 'Prefabs.PrefabRef': u32(...Array(5).fill(P('EducationCount'))) } },
    { count: 1, parts: { 'City.Population': u32(change.all ? 3 : 2, 9, 80, 80) } },
    { count: 2, parts: { 'Areas.Surface': null, 'Areas.Node': Buffer.concat([u32(3, 3), ...[[0, 0], [40, 10]].flatMap(([x, z]) => [f32(x, Y, z, 0), f32(x + 8, Y, z, 0), f32(x, Y, z + 8.04, 0)])]), 'Prefabs.PrefabRef': u32(P('Grass Surface 01'), P('Clip Surface')) } },
    // beside the house an oak and a hedge; a bush of someone's far out; an oak in the woods and one that was built over; a fence off the map
    { count: 2, parts: { 'Objects.Tree': Buffer.alloc(4), 'Objects.Transform': f32(60, Y, 62.04, 0, 0, 0, 1, 3000, Y, 3000, 0, 0, 0, 1), 'Prefabs.PrefabRef': u32(P('OakTree01'), P('OakTree01')) } },
    { count: 1, parts: { 'Objects.Tree': Buffer.alloc(2), 'Objects.Transform': f32(2000, Y, -2000, 0, 0, 0, 1), 'Common.Owner': u32(H), 'Prefabs.PrefabRef': u32(P('GreenBushWild01')) } },
    { count: 1, parts: { 'Objects.Tree': Buffer.alloc(2), 'Objects.Transform': f32(61, Y, 61, 0, 0, 0, 1), 'Common.Overridden': null, 'Prefabs.PrefabRef': u32(P('OakTree01')) } },
    { count: 2, parts: { 'Net.Lane': Buffer.alloc(48), 'Net.Curve': Buffer.concat([line([30, Y, 20], [30, Y, 60.5]), line([9000, Y, 0], [9010, Y, 0])]), 'Prefabs.PrefabRef': u32(P('HedgeLow01'), P('FenceIndustrialLow01')) } },
  ];
  const types = [...new Set(groups.flatMap((g) => Object.keys(g.parts)))], flag = (t: string) => FLAG[t] ?? (groups.some((g) => g.parts[t]) ? 2 : 1);
  const table = (rows: Buffer[]) => Buffer.concat([u32(rows.length), ...rows.map((r) => Buffer.concat([u32(r.length), r]))]);
  const column = (t: string, b: Buffer, count: number) => {
    if (!(flag(t) & 32)) return b;
    if (t === 'Zones.Cell') { const head = pack(b.subarray(0, 8), 4), rest = pack(b.subarray(8), 6); rest[0] -= b[7]; return Buffer.concat([head, rest]); }
    if (t !== 'Areas.Node') return pack(b, t === 'Net.Curve' ? 12 : b.length / count);
    // counts and corners share one running sum
    const n = count * 4, head = pack(b.subarray(0, n), 4), rest = pack(b.subarray(n), 16); rest[0] -= b[n - 1]; return Buffer.concat([head, rest]);
  };
  const map = (n: number, bytes: number) => Buffer.concat([u32(0), Buffer.alloc(16), u32(n, n), Buffer.alloc(bytes)]);
  // ground 100 m (1600/65535 of 4096 m), a lake 5 m deep in the north-east corner of the playable map
  const flat = Buffer.alloc(4096 * 4096 * 2); for (let i = 0; i < flat.length; i += 2) flat.writeUInt16LE(1600, i);
  const lake = Buffer.alloc(2048 * 2048 * 16); for (let j = 0; j < 2048; j++) for (let i = 0; i < 2048; i++) lake.writeFloatLE(i > 1500 && j > 1500 ? 5 : -20, (j * 2048 + i) * 16);
  const EDGE = change.play ?? 7168, packed = pack(flat, 2), tail = f32(4096, 0, -EDGE, -EDGE, 2 * EDGE, 2 * EDGE, -4 * EDGE, -4 * EDGE, 8 * EDGE, 8 * EDGE, 0, 0);
  // a map without the world around it: no id, and nothing between the two sizes
  const terrain = change.lone ? Buffer.concat([u32(0, 0, 0, 4096, 4096), packed, tail.subarray(0, 24), tail.subarray(8, 24), u32(0, 0)]) : Buffer.concat([map(4096, 0), packed, u32(4096, 4096), packed, tail]);
  // 256 rows of 256 cells; the ground's took four bytes in older saves
  const dirt = (size: number, at: [x: number, z: number, v: number][]) => { const b = Buffer.alloc(65536 * size); for (const [x, z, v] of at) b.writeInt16LE(v, (z * 256 + x) * size); return Buffer.concat([u32(0x208, -65536, b.length), pack(b, size)]); };
  const systems: Record<string, Buffer> = {
    'Simulation.GroundPollutionSystem': dirt(change.old ? 4 : 2, [[3, 200, 32767], [4, 200, 20]]), 'Simulation.AirPollutionSystem': dirt(2, [[255, 0, 16384]]), 'Simulation.NoisePollutionSystem': dirt(change.odd ? 8 : 4, [[0, 1, 4096], [1, 1, 32000], [2, 1, -9]]),
    'Simulation.SimulationSystem': u32(0, 1000 + 262144), // one day of the game, a month of its calendar, after it began
    'Prefabs.PrefabSystem': Buffer.concat([u32(0, PREFABS.length, 0), ...PREFABS.map((n) => Buffer.concat([text(/Road|Highway Oneway/.test(n) ? 'Game.Prefabs.RoadPrefab' : 'Game.Prefabs.OtherPrefab'), text(n), Buffer.alloc(change.old ? 0 : 16)]))]),
    'Simulation.TerrainSystem': terrain, 'Simulation.WaterSystem': Buffer.concat([map(2048, 0), pack(lake, 16)]),
    'UI.NameSystem': change.nameless ? u32(0, 0) : Buffer.concat([u32(0, 2, H), u32(5), Buffer.from('Zażół'), u32(D, 6), Buffer.from('강남 A동')]),
  };
  const blocks = [table(types.map((t) => Buffer.concat([Buffer.from([flag(t)]), text(`Game.${t}, Game`)]))), table(Object.keys(systems).map((n) => text(`Game.${n}, Game`))),
    Buffer.concat([u32(groups.length), ...groups.map((g) => { const ks = Object.keys(g.parts); return u32(0, g.count, ks.length, ...ks.map((k) => types.indexOf(k))); })]),
    ...groups.map((g) => Buffer.concat(Object.entries(g.parts).flatMap(([t, b]) => (b ? [u32(column(t, b, g.count).length), column(t, b, g.count)] : [])))), ...Object.values(systems)];
  const data = Buffer.concat([u32(change.format ?? 0), Buffer.alloc(14), ...(change.old ? [] : [Buffer.from([1, 0]), text('AFix')]), ...blocks.map((b, i) => { const z = zstdCompressSync(b); return Buffer.concat([u32(i === 3 && change.size ? change.size : b.length, z.length), z]); })]);
  return zip([{ name: 'Test.SaveGameData', data: change.cut ? data.subarray(0, change.cut) : data, store: true }, { name: 'Test.SaveGameMetadata', data: Buffer.from('\ufeff' + JSON.stringify({ cityName: 'Próba' })) }]);
}

async function made() {
  console.log('a made-up save');
  const b = await save(), c = await readCok(b), seg = (n: string) => c.segs.find((s) => s.name === n)!;
  ok('recognised by its contents, and not as a .cmm', isCok(b) && !isCmm(b) && !isCok(new Uint8Array(40)) && isCok(b.subarray(0, 400)));
  ok('name from the file’s own data', c.name === 'Próba', c.name);
  const street = seg('Small Road'), one = seg('Highway Oneway - 2 lanes'), st = c.segTypes.get('Small Road')!, li = laneInfo(st);
  ok('two-way street: two car lanes, a sidewalk, 40 km/h', li.vehicle === 2 && !li.oneway && li.speed === 40 && st.lanes.some((l) => l.type === 'Pedestrian') && !c.extras!.oneway!.dir.has(street.id), JSON.stringify(li));
  ok('one-way road is driven against its drawing, 100 km/h', c.extras!.oneway!.dir.get(one.id) === -1 && laneInfo(c.segTypes.get(one.name)).speed === 100 && Math.abs(c.extras!.carSpeed!.get(one.id)![1]! * 3.6 - 100) < 0.1 && c.extras!.carSpeed!.get(one.id)![0] === null);
  ok('a bend like an S keeps its shape', one.pts.length > 4 && Math.max(...one.pts.map((p) => p.x)) > 108 && Math.min(...one.pts.map((p) => p.x)) < 92 && street.pts.length === 2, `${one.pts.length} points`);
  const h = c.buildings[0], w = Math.max(...h.pts.map((p) => p.x)) - Math.min(...h.pts.map((p) => p.x)), d = Math.max(...h.pts.map((p) => p.z)) - Math.min(...h.pts.map((p) => p.z));
  ok('a turned lot', Math.abs(w - 32) < 0.01 && Math.abs(d - 16) < 0.01 && h.height === 9 && h.srv === 'Residential' && h.name === 'Residential Low', `${w.toFixed(1)} × ${d.toFixed(1)}, ${h.name}`);
  ok('its walls, a corner cut out, and the ground beside it; no holes', JSON.stringify(h.shape) === JSON.stringify([4, 9, [[[-34, -49, 10, 0, 0, -20, 58, 0, 0, 138, -68, 0]]]]) && JSON.stringify(c.extras!.ground!.map((g) => [g.kind, g.ring.map((p) => p.map((v) => +v.toFixed(2)))])) === '[[0,[[0,0],[8,0],[0,8.04]]]]', JSON.stringify([h.shape, c.extras!.ground]));
  const plants = (g?: CGarden) => JSON.stringify(g && [g.trees, g.bushes, g.hedges, g.fences].map((v) => [...v]));
  ok('trees near buildings, a planted bush, a hedge; not the woods, what was built over or off the map', plants(c.extras!.garden) === '[[600,620],[20000,-20000],[300,200,300,605],[]]', plants(c.extras!.garden));
  { // the roads are numbered 400 and (beyond 31 bits) later
    const o = c.extras!.built!, at = (n: number) => o.segs[c.segs.findIndex((s) => s.id === n)], roads = c.segs.filter((s) => !s.path);
    ok('the order the roads were built in', at(roads[0].id) === 1 && at(roads[1].id) === 2, [...o.segs].join());
    const seg = (id: number, sn: number, en: number, path: number[] | null = null) => ({ id, sn, en, path }), city = { segs: [seg(1, 1, 2), seg(2, 2, 3), seg(3, 7, 8, [1, 2]), seg(4, 8, 7, [2])], buildings: [{ id: 5 }, { id: 6 }], transports: [{ id: 9, stops: [7, 8] }] } as any, put = (s: number[], b: number[]) => { const o = builtOrder(city, (i) => s[i], (i) => b[i]); return JSON.stringify([[...o.segs], [...o.blds], [...o.lines]]); };
    ok('roads and buildings in one order, a line with its first piece', put([10, 30, 35, 20], [20, 40]) === '[[1,3,3,2],[2,4],[2]]', put([10, 30, 35, 20], [20, 40]));
    ok('a line without numbers comes with its newest road; what has none is unknown', put([10, 30, NaN, NaN], [NaN, 40]) === '[[1,2,0,0],[0,3],[2]]');
    ok('and comes last', JSON.stringify(builtById(city, builtOrder(city, (i) => [10, 30, NaN, NaN][i], (i) => [NaN, 40][i])).bld) === '[[5,3],[6,3]]');
  }
  { // four corners cut, one cut too small to count, and nonsense
    const lot = { w: 40, d: 40, h: 20 }, of = (...e: number[]) => levelled(e, lot)?.[2][0][0].length ?? null;
    ok('cut corners', of(-10, -19, -10, -10, -19, -10, 10, 19, 10, 10, 19, 10) === 24 && of(-18, -19, -18, -18, -19, -18, 18, 19, 18, 18, 19, 18) === 8 && of(-17.8, -19, -18, -17.8, -19, -18, 18, 19, 18, 18, 19, 18) === 8);
    ok('nothing where there is no sensible one', of(19, 19, 19, -19, -19, -19, -19, -19, -19, 19, 19, 19) === null && of(NaN, -19, -19, -19, -19, -19, 19, 19, 19, 19, 19, 19) === null && of(-19, -90, -19, -19, -19, -19, 19, 19, 19, 19, 19, 19) === null && of(12, -19, -19, 12, -19, -19, -12, 19, 19, 19, 19, 19) === null);
  }
  ok('names the player gave', h.myname === 'Zażół' && c.districts[0].name === '강남 A동', h.myname + ', ' + c.districts[0].name);
  ok('district on the grid', c.nodes.get(street.sn)!.dist === 1 && Math.abs(c.districts[0].x) < 20);
  const t = c.transports[0], legs = c.segs.filter((s) => s.icls === 'Bus Line');
  ok('bus line, its stops in order and its way', t.name === 'Bus 7' && t.stops.length === 2 && c.nodes.get(t.stops[0])!.x === 10 && legs[0].path?.join() === `${street.id},${one.id}` && legs[1].path === null, legs.map((l) => String(l.path)).join(' | '));
  const T = makeTerrainSampler(c);
  ok('ground and lake', Math.abs(T.ground(0, 0) - 100) < 0.1 && T.surf(0, 0) === T.ground(0, 0) && Math.abs(T.surf(5000, 5000) - T.ground(5000, 5000) - 5) < 0.01 && Math.abs(c.seaLevel - 105) < 0.1);
  ok('trees', c.forest.reduce((a, v) => a + v, 0) === 420);
  const now = c.extras!.now!, line = now.lines[0];
  ok('traffic: how much cars were slowed; a road without any has no value', now.roads.length === 1 && now.roads[0].id === street.id && now.roads[0].slow === 75, JSON.stringify(now.roads));
  const jam = now.roads[0];
  ok('traffic around four times of the day', [jam.t0, jam.t1, jam.t2, jam.t3].join() === '50,50,50,90', JSON.stringify(jam));
  ok('traffic by direction: free eastwards, slow westwards, worst around 18:00', jam.head === 0 && jam.f === 0 && jam.b === 86 && jam.f3 === 0 && jam.b3 === 95 && !now.left);
  ok('passengers of a bus of two parts, its places, who waits, the interval', line.id === t.id && line.riders === 3 && line.room === 80 && line.vehicles === 1 && line.waiting === 7 && line.every === 150 && now.waiting[0].stop === t.stops[1] && now.vehicles[0].stop === t.stops[1], JSON.stringify(line));
  const cells = (k: number) => now.zones.filter((z) => z.kind === k).reduce((n, z) => n + z.w * z.d, 0);
  ok('zoned land, in its place', cells(2) === 4 && cells(5) === 1 && now.zones.length === 2 && now.zones[0].x === 204 && now.zones[0].z === 200, JSON.stringify(now.zones));
  const [home, shop] = now.people;
  ok('residents without the dead and those on their way in, as the game counts them; their happiness', now.people.length === 2 && home.id === h.id && home.residents === 2 && home.young === 1 && home.senior === 0 && home.away === 2 && home.happy === 80, JSON.stringify(now.people));
  ok('jobs of a company in its building, commuters from outside among the workers', shop.workers === 2 && shop.jobs === 5 && shop.residents === 0 && shop.happy === -1);
  const counted = (await readCok(await save({ all: true }))).extras!.now!.people[0];
  ok('a game that counts people on their way in', counted.residents === 3 && counted.senior === 1);
  ok('the way to work, both ends on the map', JSON.stringify(now.trips) === JSON.stringify([{ home: home.id, to: shop.id, school: 0, n: 1 }]));
  const centres = buildingCentres(c), work = commuteOfNow(now.trips, centres, shop.id, 'workers')!, jobs = commuteOfNow(now.trips, centres, home.id, 'jobs')!;
  ok('commutes from either end, 300 m apart', work.total === 1 && work.places[0].id === home.id && jobs.places[0].id === shop.id && Math.abs(jobs.median - 300) < 0.1 && commuteOfNow(now.trips, centres, home.id, 'schools')!.total === 0);
  {
    const at = new Map<number, [number, number]>([[1, [0, 0]], [2, [100, 0]], [3, [200, 0]], [4, [300, 0]]]), of = (...n: number[]) => commuteOfNow(n.map((n, i) => ({ home: i + 2, to: 1, school: 0, n })), at, 1, 'workers')!;
    ok('half of the people live nearer than the median, whatever a shared city claims', of(1, 1, 1).median === 200 && of(3, 1, 1).median === 100 && of(1, 1, 2).median === 300 && of(2, 2).median === 200 && of(1, 2 ** 31 - 1, 5).median === 200 && of(1, 2 ** 31 - 1, 5).total === 2 ** 31 + 5);
  }
  const squares = areasOfNow(now, centres);
  ok('squares of residents, and where they are by day', squares.residents.join() === '2,0' && squares.day.join() === '0,1' && squares.happy[0] === 160, `${squares.residents} | ${squares.day}`);
  // at 6:00 on the first day of the year (a day is a month): 8 of the 32 values are of the new month
  const past = JSON.stringify([{ month: 2030 * 12 + 10, population: 129, money: -2100, happy: -1, educated: 25, passengers: 64 }, { month: 2030 * 12 + 11, population: 161, money: 1100, happy: 79.5031, educated: 25, passengers: 64 }, { month: 2031 * 12, population: 169, money: 1900, happy: 75.7396, educated: 25, passengers: -1 }]);
  const told = (c: { extras?: { now?: { past: { happy: number }[] } } }) => JSON.stringify(c.extras!.now!.past.map((m) => ({ ...m, happy: +m.happy.toFixed(4) })));
  ok('the city month by month, as it was at the end of each; no passengers of a month not over yet; no happiness before the game recorded it; taxis left out', told(c) === past, told(c));
  ok('the same from a newer save, which writes fractions', told(await readCok(await save({ format: 87 }))) === past);
  const spots = (c: { extras?: { now?: typeof now } }) => { const p = c.extras!.now!.pollution; return p ? (['ground', 'air', 'noise'] as const).map((k) => [...p[k]].flatMap((v, i) => (v ? [`${i % 256},${Math.floor(i / 256)}: ${v}`] : [])).join(' ')).join(' | ') : 'none'; };
  ok('pollution of the ground and the air, noise; traces and what is less than none count as none', spots(c) === '3,200: 255 | 255,0: 128 | 0,1: 128 1,1: 255', spots(c));
  ok('what could not be read is named, also in a kept map, and nothing is when all was', (await unpackMap(await packMap(await readCok(await save({ odd: true }))))).extras!.unread?.join() === 'pollution' && !(await readCok(await save())).extras!.unread);
  ok('pollution of another layout stays away, the rest is there', spots(await readCok(await save({ odd: true }))) === 'none' && (await readCok(await save({ odd: true }))).extras!.now!.past.length === 3);
  ok('the year, after a new year', now.year === 2031, String(now.year));
  ok('a building’s level is the save’s, not the one in the asset’s name', /Level4$/.test(h.icls), h.icls);
  const r = new Router(c, new Map(), c.extras!.oneway, detectTolls(c));
  ok('the bus is on the board of its next stop', !!r.arrivals({ line: [now.vehicles[0].line], stop: [now.vehicles[0].stop], x: [now.vehicles[0].x], z: [now.vehicles[0].z], riders: [3] }).get(t.stops[1])?.length);
  ok('homes of medium density are called so', /^High/.test(serviceOf((n) => n === 'Buildings.ResidentialProperty', 'EU_ResidentialHigh01_L1_4x4')[2]) && /^Medium/.test(serviceOf((n) => n === 'Buildings.ResidentialProperty', 'EU_ResidentialMedium01_L1_4x4')[2]));
  const other = await readCok(await save({ lone: true, old: true })), O = makeTerrainSampler(other);
  ok('an older save, and a map without a world around it', other.segs.length === c.segs.length && Math.abs(O.ground(0, 0) - 100) < 0.1 && Math.abs(O.ground(8000, 0) - 100) < 0.1 && Math.abs(O.surf(5000, 5000) - O.ground(5000, 5000) - 5) < 0.01);
  ok('the older save’s wider cells', spots(other) === spots(c), spots(other));
  ok('the usual map is as it always was', c.half === undefined && c.terrainSize === 1081 && c.forestSize === 512 && c.extras!.districtGrid!.length === 900 * 900 * 8 && !!c.extras!.now!.pollution);
  for (const [play, side] of [[28672, 1887], [57344, 1839], [114688, 1817]]) { // maps made larger by a mod
    const big = await readCok(await save({ play })), again = await unpackMap(await packMap(big)), half = big.half!;
    setMapExtent(half); const g = makeTerrainSampler(again), m = play * 0.75, drawn = buildCity(again), deep = (x: number) => g.surf(x, m) - g.ground(x, m), lake = [deep(m), deep(-m)]; setMapExtent(USUAL_HALF);
    ok(`a map of ${play * 2 / 1000} km: its size survives sharing, the lake is where it was`, half >= play + 1472 && again.half === half && Math.abs(big.terrainSize - side) < 4 && big.terrainSize <= 2048 && Math.abs(lake[0] - 5) < 0.01 && lake[1] < 0.01 && drawn.dem.half === half, `${half}, ${big.terrainSize}`);
    ok('the same roads, houses and districts; no pollution in the wrong place', big.segs.length === c.segs.length && big.buildings.length === c.buildings.length && big.nodes.values().next().value!.dist === c.nodes.values().next().value!.dist && Math.abs(big.districts[0].x - c.districts[0].x) < 80 && !big.extras!.now!.pollution);
    ok('a road out there may be shared, one beyond the map not', await unpackMap(await packMap({ ...big, nodes: new Map([...big.nodes].map(([k, n], i) => [k, i ? n : { ...n, x: play }])) })).then(() => true) && await unpackMap(await packMap({ ...big, nodes: new Map([...big.nodes].map(([k, n], i) => [k, i ? n : { ...n, x: half + 9999 }])) })).then(() => false, () => true));
  }
  for (const half of [100, 8640.5, 1e9]) ok(`refused in a shared city: a map ${half} m to its edge`, await unpackMap(await packMap({ ...c, half })).then(() => false, () => true));
  const back = await unpackMap(await packMap(c));
  const near = (a: any, b: any): boolean => (typeof a === 'number' ? Math.abs(a - b) < 0.06 : Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => near(a[k], b[k])));
  ok('and the order it was built in', isBuilt(back.extras!.built, back) && JSON.stringify([...back.extras!.built.segs, ...back.extras!.built.blds]) === JSON.stringify([...c.extras!.built!.segs, ...c.extras!.built!.blds]));
  ok('refused in a shared city: an order for fewer buildings', await unpackMap(await packMap({ ...c, extras: { ...c.extras!, built: { ...c.extras!.built!, blds: new Int32Array(0) } } })).then(() => false, () => true));
  ok('and its trees and hedges', plants(back.extras!.garden) === plants(c.extras!.garden));
  ok('refused in a shared city: a tree far off the map', await unpackMap(await packMap({ ...c, extras: { ...c.extras!, garden: { ...c.extras!.garden!, trees: Int32Array.from([99999, 0]) } } })).then(() => false, () => true));
  ok('and its walls and ground', JSON.stringify(back.buildings.map((b) => b.shape)) === JSON.stringify(c.buildings.map((b) => b.shape)) && back.extras!.ground!.length === 1 && back.extras!.ground![0].ring[2][1] === 8);
  for (const [what, bad] of [['ground of an unknown kind', { extras: { ...c.extras!, ground: [{ kind: 7, ring: [[0, 0], [1, 0], [0, 1]] }] } }], ['ground of two corners', { extras: { ...c.extras!, ground: [{ kind: 0, ring: [[0, 0], [1, 0]] }] } }], ['ground far off the map', { extras: { ...c.extras!, ground: [{ kind: 0, ring: [[0, 0], [9e5, 0], [0, 1]] }] } }], ['walls of a thousand corners', { buildings: [{ ...h, shape: [4, 9, [[Array.from({ length: 2000 }, (_, i) => i % 3 - 1)]]] }] }]] as [string, any][])
    ok('refused in a shared city: ' + what, await unpackMap(await packMap({ ...c, ...bad })).then(() => false, () => true));
  ok('and its city data', near(now, back.extras!.now));
  for (const [what, bad] of [['more children than residents', { people: [{ ...home, young: 9 }] }], ['a happiness over 100', { people: [{ ...home, happy: 101 }] }], ['a way of nobody', { trips: [{ ...now.trips[0], n: 0 }] }], ['a zone far off the map', { zones: [{ ...now.zones[0], x: 1e6 }] }], ['months out of order', { past: [...now.past].reverse() }], ['a thousand years and more of months', { past: Array.from({ length: 12_001 }, (_, i) => ({ ...now.past[0], month: i })) }], ['more lines than a city can have', { lines: Array.from({ length: 1025 }, () => now.lines[0]) }], ['fewer than no people', { past: [{ ...now.past[0], population: -1 }] }], ['a huge zone', { zones: [{ ...now.zones[0], w: 5000 }] }], ['an unknown zone', { zones: [{ ...now.zones[0], kind: 9 }] }], ['a road slowed by 900 %', { roads: [{ ...now.roads[0], slow: 900 }] }], ['a direction slowed by 900 %', { roads: [{ ...now.roads[0], b3: 900 }] }]] as [string, object][])
    ok('refused in a shared city: ' + what, await unpackMap(await packMap({ ...c, extras: { ...c.extras!, now: { ...now, ...(bad as Partial<typeof now>) } } })).then(() => false, () => true));
  { // roads whose curves end before the junction (src/ends.ts)
    const node = { y: 10, ug: false, srv: 'Road', subsrv: 'None', dist: 0, og: true, elev: 0 }, road = (id: number, sn: number, en: number, icls: string, ...xz: number[][]) => ({ id, sn, en, icls, width: 12, name: 'R', customName: '', pts: xz.map(([x, z]) => ({ x, y: 0, z })), path: null });
    const gappy = { ...c, nodes: new Map([[1, 0], [2, 100], [3, 200], [4, 500]].map(([id, x]) => [id, { ...node, id, x, z: 0 }])), segs: [
      road(1, 1, 2, '', [0, 0], [60, 0]), road(2, 2, 3, '', [130, 0], [200, 0]), // a hole of 70 m
      road(3, 9, 2, '', [100, 90], [100, 20]), // from the side: to the junction
      road(4, 9, 3, '', [190, 40], [190, 10]), // meets road 2 beside the junction
      road(5, 3, 4, '', [200, 0], [300, 0]), // 200 m short: not a junction's hole
      road(6, 1, 2, 'Pedestrian Path', [0, 5], [60, 5]) ] };
    const ends = joinEnds(gappy as unknown as CityData), xz = (i: number, k: number) => { const p = ends[i].pts.at(k)!; return [p.x, p.z].map(Math.round).join(); };
    ok('roads go on to their junction', xz(0, -1) === '100,0' && xz(1, 0) === '100,0' && xz(2, -1) === '100,0' && ends[0].pts.at(-1)!.y === 10 && xz(0, 0) === '0,0', [xz(0, -1), xz(1, 0), xz(2, -1)].join(' '));
    ok('or until they meet another road of it', xz(3, -1) === '190,0', xz(3, -1));
    ok('not over long distances, and no footpaths', ends[4] === gappy.segs[4] as unknown && ends[5] === gappy.segs[5] as unknown);
    ok('done again it changes nothing', joinEnds({ ...gappy, segs: ends } as unknown as CityData).every((s, i) => s === ends[i]));
  }
  setLang('ko', false); const ko = inWords(await unpackMap(await packMap(await readCok(await save({ nameless: true }))))); setLang('en', false);
  ok('what the player gave no name is called by its number in the language of the page', ko.transports[0].name === '버스 7호선' && ko.districts[0].name === '지구 1', `${ko.transports[0].name}, ${ko.districts[0].name}`);
  ok('the same after sharing', back.extras!.source === 'cs2' && back.buildings[0].height === 9 && back.segs.length === c.segs.length && back.extras!.oneway!.dir.get(one.id) === -1);
  ok('a shared city says whether it brings city data, and keeps the side of the road without it', await hasCityData(await packMap(c)) && !(await hasCityData(await packMap({ ...c, extras: { ...c.extras!, now: undefined } }))) && c.extras!.left === false
    && (await unpackMap(await packMap({ ...c, extras: { ...c.extras!, now: undefined, left: true } }))).extras!.left === true);
  ok('asset names', tidy('EU_CommercialLow01_L5_2x6') === 'Commercial Low' && tidy('HighSchool01') === 'High School' && tidy('CCP4_CommercialLowSignature11') === 'Commercial Low Signature' && tidy('My Own Tower') === 'My Own Tower');
  ok('unpacking undoes packing', Buffer.from(unpackColumn(pack(Buffer.from([1, 2, 250, 4, 5, 6]), 3), 3)).equals(Buffer.from([1, 2, 250, 4, 5, 6])));
  const bad = async (name: string, f: Uint8Array) => { let e: unknown; try { await readCok(f); } catch (x) { e = x; } ok(name, e instanceof FormatError, e instanceof Error ? e.message : 'opened'); };
  await bad('a save cut off in the middle', await save({ cut: 3000 }));
  await bad('a part that is not the size it says', await save({ size: 77 }));
  await bad('a part that says it unpacks to 2 GB', await save({ size: 2 ** 31 - 1 }));
  await bad('a zip cut off', b.subarray(0, b.length - 100));
  await bad('a file of nothing but empty parts', await zip([{ name: 'x.SaveGameData', data: new Uint8Array(1 << 20) }]));
  await bad('a zip that says it unpacks to 3 GB', await zip([{ name: 'x.SaveGameData', data: new Uint8Array(1000), fakeSize: 3 * 2 ** 30 }]));
  const said = await readCok(await save({ size: 77 })).catch((e) => e.params.cs2);
  ok('what the player can report: the format and the part', said === 'format 0: a part has the wrong size', said);
}

function real(c: CityData) {
  const now = c.extras!.now!, ids = new Set(c.segs.map((s) => s.id)), stopsOf = new Set(c.transports.flatMap((l) => l.stops)), sum = (k: 'riders' | 'room' | 'vehicles' | 'waiting') => now.lines.reduce((n, l) => n + l[k], 0);
  ok('traffic is on roads of the map', now.roads.length > 0 && now.roads.every((r) => ids.has(r.id)), `${now.roads.length} roads`);
  // (the game lets a few more board: 86 on a bus for 80)
  ok('no line carries far more than fits, and people wait at its stops', now.lines.every((l) => l.riders <= l.room * 1.1) && now.waiting.every((w) => stopsOf.has(w.stop)), `${sum('riders')} of ${sum('room')} places in ${sum('vehicles')} vehicles, ${sum('waiting')} waiting`);
  const all = (k: 'residents' | 'workers' | 'jobs' | 'students' | 'away') => now.people.reduce((n, b) => n + b[k], 0), lots0 = new Set(c.buildings.map((b) => b.id));
  ok('people live and work in buildings of the map, few places have more workers than jobs', all('residents') > 0 && now.people.every((b) => lots0.has(b.id)) && now.trips.every((r) => lots0.has(r.home) && lots0.has(r.to)) && now.people.filter((b) => b.workers > b.jobs).length < now.people.length * 0.02, `${all('residents')} residents, ${all('workers')} of ${all('jobs')} jobs, ${all('students')} students, happiness ${(now.people.reduce((n, b) => n + b.residents * Math.max(0, b.happy), 0) / all('residents')).toFixed(1)}`);
  const last = now.past[now.past.length - 1], mean = now.people.reduce((n, b) => n + b.residents * Math.max(0, b.happy), 0) / all('residents');
  ok('the city month by month, to the year of the save, ending near what is there now', now.past.length > 1 && Math.floor(last.month / 12) === now.year && Math.abs(last.population / all('residents') - 1) < 0.08 && now.past.every((m, i) => !i || m.month === now.past[i - 1].month + 1), `${now.past.length} months, ${last.population} of ${all('residents')} people, happiness ${last.happy.toFixed(1)} (now ${mean.toFixed(1)}), ${last.educated.toFixed(1)} % highly educated, ${now.past[now.past.length - 2].passengers} passengers the month before, money ${last.money}`);
  {
    // on average: at industry and at busy roads, and at the same places with the map turned round or its axes swapped
    const p = now.pollution!, at = (k: 'ground' | 'air' | 'noise', l: { x: number; z: number }[], f: (x: number, z: number) => [number, number]) => l.reduce((n, q) => { const [x, z] = f(q.x, q.z).map((v) => Math.floor((v + 7168) / 56)); return n + (x >= 0 && z >= 0 && x < 256 && z < 256 ? p[k][z * 256 + x] : 0); }, 0) / Math.max(1, l.length);
    const works = now.zones.filter((z) => z.kind === 5), busy = new Set(now.roads.filter((r) => r.busy >= 80).map((r) => r.id)), streets = c.segs.filter((s) => busy.has(s.id)).map((s) => s.pts[Math.floor(s.pts.length / 2)]);
    const three = (k: 'ground' | 'air' | 'noise', l: { x: number; z: number }[]) => [at(k, l, (x, z) => [x, z]), at(k, l, (x, z) => [-x, -z]), at(k, l, (x, z) => [z, x])].map((v) => +v.toFixed(1)), g = three('ground', works), n = three('noise', streets), a = three('air', works);
    ok('polluted ground is where industry is, noise where the traffic is', g[0] > 2 * g[1] && g[0] > g[2] && n[0] > 2 * Math.max(n[1], n[2]), `ground ${g.join(' / ')}, noise ${n.join(' / ')}, air ${a.join(' / ')} (there / turned / swapped)`);
  }
  ok('no more trips than people who go out', now.trips.reduce((n, r) => n + r.n, 0) <= all('away') * 1.01);
  const T = makeTerrainSampler(c), pct = (n: number, all: number) => `${(100 * n / Math.max(1, all)).toFixed(1)}%`;
  const flat = [...c.nodes.values()].filter((n) => n.og && n.srv === 'Road' && Math.abs(n.x) < 7100 && Math.abs(n.z) < 7100), near = flat.filter((n) => Math.abs(n.y - T.ground(n.x, n.z)) < 3).length;
  ok('junctions on the ground are within 3 m of it', near > flat.length * 0.9, pct(near, flat.length));
  const roads = c.segs.filter((s) => s.id > 0), ends = roads.filter((s) => [[s.pts[0], s.sn], [s.pts.at(-1)!, s.en]].every(([p, n]: any) => { const d = c.nodes.get(n)!; return Math.hypot(p.x - d.x, p.z - d.z) < Math.max(12, s.width); })).length; // (a ramp joins at the side of a wide road, not at its middle)
  ok('roads end at their junctions', ends > roads.length * 0.96, pct(ends, roads.length));
  const lots = c.buildings.filter((b) => /^(Residential|Commercial|Office|Industrial)$/.test(b.srv)), dry = lots.filter((b) => b.pts.some((p) => T.surf(p.x, p.z) - T.ground(p.x, p.z) < 0.5)).length;
  ok('no house stands wholly in water', dry >= lots.length * 0.999, pct(dry, lots.length));
  const byId = new Map(roads.map((s) => [s.id, s])), legs = c.segs.filter((s) => s.id < 0), ways = legs.filter((s) => s.path);
  let joins = 0, joined = 0, wrong = 0, driven = 0;
  for (const l of ways) l.path!.forEach((id, i) => {
    const a = byId.get(id)!, b = byId.get(l.path![i + 1]);
    if (!b) return;
    joins++; const at = [b.sn, b.en].find((n) => n === a.sn || n === a.en); if (at !== undefined) joined++;
    const o = c.extras!.oneway!.dir.get(id); if (o && at !== undefined) { driven++; const way = at === a.en ? 1 : -1, own = way > 0 ? 'Forward' : 'Backward'; if (way !== o && !c.segTypes.get(a.name)!.lanes.some((x) => x.type === 'TransportVehicle' && x.dir === own)) wrong++; } // (a bus lane may run against the cars)
  });
  ok('lines run along roads and tracks that meet', !ways.length || joined > joins * 0.97, `${ways.length} of ${legs.length} legs with a way, ${pct(joined, joins)} of the joints`);
  ok('lines follow the one-way streets', wrong <= driven * 0.02, `${driven} one-way roads driven, ${wrong} against`);
  const built = buildCity(c, () => {}, c.extras!.oneway, detectTolls(c)), r = new Router(c, built.stopNames ?? new Map(), c.extras!.oneway, detectTolls(c));
  let found = 0; const n = 40, some = (i: number) => { const p = lots[Math.floor(i * 7919) % lots.length].pts[0]; return [p.x, p.z] as [number, number]; };
  for (let i = 1; i <= n; i++) if (r.route(some(i), some(i + 101), 'drive', {}).length) found++;
  if (lots.length > 50) ok('trips by car between homes and shops', found > n * 0.9, `${found} of ${n}`);
  // as the worker does it
  const oneway = c.extras!.oneway!.dir, both = now.roads.filter((x) => x.f >= 0 && x.b >= 0), against = now.roads.filter((x) => oneway.has(x.id) && (oneway.get(x.id) === 1 ? x.b : x.f) >= 0);
  ok('two-way roads have traffic each way, one-way roads almost never against it', both.length > now.roads.length / 5 && against.length <= oneway.size / 50, `${both.length} both ways, ${against.length} of ${oneway.size} the wrong way, drives on the ${now.left ? 'left' : 'right'}`);
  r.applyTraffic(now.roads.map((x) => x.id), now.roads.map((x) => x.slow), undefined, (slow) => 100 / Math.max(10, 100 - slow));
  const trip = () => Array.from({ length: 10 }, (_, i) => r.route(some(i + 1), some(i + 102), 'drive', {})[0]?.time ?? 0).reduce((a, v) => a + v, 0), free = trip(); r.setTraffic(true); const held = trip();
  ok('trips take longer with traffic', held > free, `${(held / free).toFixed(2)} times as long`);
  console.log(`  ${c.name}: ${roads.length} roads and tracks, ${c.buildings.length} buildings, ${c.transports.length} lines, ${c.districts.length} districts, water at ${c.seaLevel.toFixed(1)} m`);
}

await made();
const dir = new URL('./fixtures/local/', import.meta.url).pathname, given = process.argv.slice(2).filter((a) => a.endsWith('.cok'));
const files = given.length ? given : existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.cok')).map((f) => dir + f) : [];
for (const f of files) { console.log(`\n${f.split('/').pop()}`); real(await readCok(new Uint8Array(readFileSync(f)))); }
if (!files.length) console.log('\nno .cok in tools/fixtures/local: real-save comparison skipped');
if (failures) { console.error(`\n${failures} problems`); process.exit(1); }
console.log('\nCities: Skylines II save checks passed (real-save numbers describe that save, not a guarantee for other cities)');
