// Lane-based access rules (src/access.ts) against every network type in the exports.
// Prints the access table and fails if a known case is decided wrongly.
//   npm run check:access [files...]   (default: every export in CSLMAP_DIR)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseCity } from '../src/parse';
import { laneAccess, type Access } from '../src/access';
import { buildCity, classify, laneInfo, underRoads } from '../src/build';
import type { CityData, CSeg, CSegType } from '../src/parse';
import { gunzipSync } from 'node:zlib';
import catalog from '../src/lane-catalog.json';

// ------------------------------------------------------------------ nothing hidden because of a word in its name (always)
let hidden = 0;
const fail = (m: string) => { hidden++; console.error('✗ ' + m); };
type Lane = [string, string, string, number, number, number];
const types = (catalog as unknown as { types: Record<string, { h?: number; lanes: Lane[] }> }).types;
const typeOf = (name: string, lanes: Lane[], highway = false): CSegType => ({ name, highway, lanes: lanes.map(([type, vType, dir, pos, width, speed]) => ({ type, vType, dir, pos, width, speed })) });
const segOf = (name: string, icls: string): CSeg => ({ id: 1, sn: 1, en: 2, icls, width: 16, name, customName: '', pts: [], path: null });
const FOOT: Lane = ['Pedestrian', 'None', 'Both', 5, 3, 0.25], CAR: Lane = ['Vehicle', 'Car', 'Forward', 2, 3, 1];
const drawn = (name: string, icls: string, lanes: Lane[]) => { const st = typeOf(name, lanes); return classify(segOf(name, icls), st, laneInfo(st)).cls; };
/** where people walk or drive must be on the map (the boarding deck of a ferry stop is part of its building) */
const lost = (s: CSeg, st: CSegType | undefined) => { const a = laneAccess(s, st); return (a.walk || a.drive) && classify(s, st, laneInfo(st)).cls === 'skip' && !/Ferry Dock/.test(s.name); };
for (const [name, t] of Object.entries(types)) if (lost(segOf(name, ''), typeOf(name, t.lanes, !!t.h))) fail(`${name} can be walked or driven on, but isn't drawn`);
const sample = parseCity(gunzipSync(readFileSync('public/samples/seorang.cslmap.gz')).toString());
for (const n of new Set(sample.segs.filter((s) => !s.path && lost(s, sample.segTypes.get(s.name))).map((s) => s.name))) fail(`${n} (sample city) can be walked or driven on, but isn't drawn`);
for (const [name, icls, lanes, want] of [
  ['Small Pedestrian Street 01 with Tram Tracks', 'Pedestrian Street', types['Small Pedestrian Street 01 with Tram Tracks']?.lanes ?? [['Vehicle', 'Car, Tram', 'Forward', 2, 3, 1], FOOT], 'pedestrian'],
  ['Tram Track', 'Tram Track', [['Vehicle', 'Tram', 'Forward', 2, 3, 1]], 'tram'],
  ['1397254833.Stone quay fenced_Data', 'Landscaping Quay', [FOOT], 'footway'], ['2083654810.Stone Wall Quay- Tiled_Data', 'Landscaping Quay', [FOOT], 'footway'],
  ['Quay', 'Landscaping Quay', [], 'skip'], ['1418364828.Rot Iron Fence_Data', 'Beautification Item', [], 'skip'], ['1276807684.Brick Wall network_Data', 'Beautification Item', [], 'skip'],
  ['Medium Seaway', 'Ship Path', [CAR], 'ferry'], ['Ship Path', 'Ship Path', [['Vehicle', 'Ship', 'Forward', 0, 30, 1]], 'ferry'], ['Ferry Dockway', 'Ferry Path', [['Vehicle', 'Ferry', 'Forward', 0, 16, 1]], 'skip'],
] as [string, string, Lane[], string][]) { const got = drawn(name, icls, lanes); if (got !== want) fail(`${name} is drawn as ${got}, not ${want}`); }
if (laneAccess(segOf('Medium Seaway', 'Ship Path'), typeOf('Medium Seaway', [CAR])).drive) fail('cars drive on a way for ships');
{
  const at = (i: number) => [[0, 0], [30, 0], [30, 30], [0, 30]].map(([x, z]) => ({ x: x + i * 60, y: 60, z }));
  const all: [string, string, boolean, string?][] = [['759080174.Ministry Of Defence_Data', 'Monument', true], ["747647897.Crématorium d'Amiens Métropole_Data", 'HealthCare', true], ['1383172442.Red Rock Plaza Corner_Data', 'Office', true],
    ['923256841.UK Terrace #1 Fence (R) v2_Data', 'Residential', true], ['Warehouse with Railway Connection', 'PlayerIndustry', true], ['cathedral_of_cologne', 'Monument', true, 'Cathedral of Cologne'], ['london_eye_anim', 'Monument', true, 'London Eye'],
    ['1426004964.Berolinahaus fence_Data', 'Monument', false], ['1395165665.powerpole 4_Data', 'Electricity', false], ['Airplane Connection', 'PublicTransport', false], ['small_stand_01_anim', 'PublicTransport', false], ['Rock Area 01', 'Beautification', false]];
  const built = buildCity({ ...sample, buildings: all.map(([name, srv], i) => ({ id: i + 1, name, myname: '', srv, subsrv: 'None', icls: '', parent: 0, sub: 0, pts: at(i) })) } as CityData);
  const on = new Set(built.sources.lots.features.map((f) => f.id)), labels = built.sources.places.features.map((f) => f.properties.name);
  all.forEach(([name, , want, label], i) => { if (on.has(i + 1) !== want) fail(`${name} is ${want ? 'not ' : ''}on the map`); if (label && !labels.includes(label)) fail(`${name} has no label "${label}"`); });
}
console.log(hidden ? '' : 'nothing hidden by its name: ok');
if (hidden) process.exit(1);

// a road on top of a quay keeps its height in 3D, and the road at the foot of the wall isn't buried by it
{
  const n = 1081, cell = 16, x0 = 540 * cell - 8640, land = new Float32Array(n * n).map((_, i) => (i % n < 540 ? 50 : 40)); // a wall of 10 m along x0
  const road = (id: number, name: string, x: number, y: number) => ({ id, name, icls: 'Small Road', sn: id * 2, en: id * 2 + 1, width: 16, pts: [{ x, y, z: -200 }, { x, y, z: 200 }] });
  const ground = (...segs: ReturnType<typeof road>[]) => underRoads({ terrainSize: n, segs, nodes: new Map(segs.flatMap((s) => [s.sn, s.en].map((k) => [k, { og: true, ug: false }]))) } as never, land, cell);
  const at = (g: Float32Array, i: number) => g[540 * n + i];
  const top = ground(road(1, 'Quay Road', x0, 50)), both = ground(road(1, 'Quay Road', x0, 50), road(2, 'Basic Road', x0 + 24, 40)), bridge = ground(road(1, 'Basic Road Bridge', x0, 50));
  const bad = at(top, 540) !== 50 || at(top, 541) !== 50 || at(top, 543) !== 40 || at(both, 541) !== 40 || at(both, 542) !== 40 || at(bridge, 540) !== 40 || at(land, 540) !== 40;
  console.log(bad ? 'FAIL: the ground below roads' : 'the ground below roads: ok');
  if (bad) process.exit(1);
}

const dir = process.env.CSLMAP_DIR ?? path.join(os.homedir(), 'Library/Application Support/Steam/steamapps/common/Cities_Skylines/CSLMapView');
const files = process.argv.slice(2).length ? process.argv.slice(2) : existsSync(dir) ? readdirSync(dir).filter((f) => /\.cslmap$/i.test(f)).map((f) => path.join(dir, f)) : [];
if (!files.length) { console.log('no exports found; pass files as arguments'); process.exit(0); }

const table = new Map<string, { n: number; a: Access }>();
for (const f of files) {
  const city = parseCity(readFileSync(f, 'utf8'));
  for (const s of city.segs) {
    if (s.path) continue;
    const t = table.get(s.name);
    if (t) { t.n++; continue; }
    table.set(s.name, { n: 1, a: laneAccess(s, city.segTypes.get(s.name)) });
  }
}

// [type, walk, drive, bike-able (ride or push)]
const EXPECT: [string, boolean, boolean, boolean][] = [
  ['Basic Road', true, true, true], ['Highway', false, true, false], ['HighwayRamp', false, true, false], ['Two Lane Highway', false, true, false],
  ['Pedestrian Pavement', true, false, true], ['Pedestrian Gravel', true, false, true], ['Pedestrian Tunnel', true, false, true], ['Pedestrian Elevated', true, false, true],
  ['Small Busway', true, false, true], ['Bus Station Way', false, false, false], ['Bus Station Stop', true, false, true], ['CableCar Path', false, false, false],
  ['Zonable Promenade', true, false, true], ['Zonable Pedestrian Boardwalk Tiny', true, false, true],
  ['Medium Road Monorail', true, true, true], ['Small Road Monorail', true, true, true], ['1174471092.Damaged Road_Data', true, true, true],
  ['Metro Station Track Tunnel', false, false, false], ['Train Station Track', false, false, false], ['CableCar Stop', false, false, false],
  ['Airport Area Taxiway', false, false, false], ['DLC Small Airplane Stop', false, false, false], ['Ship Dock', false, false, false],
  ['1498212506.R69 Racetrack_Data', false, false, false], ['Medium Road Bicycle', true, true, true], ['Pedestrian Pavement Bicycle', false, false, true],
  ['Train Track', false, false, false], ['Gravel Road', true, true, true], ['Basic Road Tunnel', true, true, true],
];
let bad = 0, checked = 0;
for (const [name, w, d, b] of EXPECT) {
  const t = table.get(name);
  if (!t) continue;
  checked++;
  const got = [t.a.walk, t.a.drive, t.a.bike || t.a.bikeWalk];
  if (got[0] !== w || got[1] !== d || got[2] !== b) { bad++; console.error(`✗ ${name}: walk ${got[0]} drive ${got[1]} bike ${got[2]} — expected ${w}/${d}/${b}`); }
}
const yes = (v: boolean) => (v ? '✓' : '·');
console.log('type'.padEnd(46) + 'segs  walk drive bike  note');
for (const [name, { n, a }] of [...table].filter(([, t]) => t.a.walk || t.a.drive || t.a.bike || t.a.bikeWalk || t.a.reason).sort((x, y) => y[1].n - x[1].n))
  console.log(name.slice(0, 45).padEnd(46) + String(n).padStart(5) + `   ${yes(a.walk)}    ${yes(a.drive)}    ${a.bike ? '✓' : a.bikeWalk ? 'push' : '·'}   ${a.reason ?? ''}`);
console.log(`\nexpectations: ${checked - bad}/${checked} hold`);
if (bad) process.exit(1);
