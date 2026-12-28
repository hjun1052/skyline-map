// Builds src/asset-names.json, what each road and building type of the game is (class, width and lanes, or service), for
// opening a save without an export (src/savemap.ts): from the installed game's own files, and from the .cslmap exports on
// this computer (the newest of each city, or the files given), which also have what mods add and what they change. Only type
// names and those facts go in; no models, places or anything personal. Types someone made for themselves (no Workshop number) are left out.
// With --shared, also from the shared cities of the site: of those only Workshop types (the name starts with the item's number),
// and only what is said the same way by most of the cities that have it. The files are read and dropped, never kept or committed.
//   npx tsx tools/asset-names.ts [--shared] [files...]
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { findFolders, nodeDisk } from '../local/folders';
import { UnityGame, type Ref } from '../local/unity';
import { parseCity, type CLane } from '../src/parse';
import type { AssetNames } from '../src/savemap';
import { unpackCity, unpackMap } from '../src/skycity';

const at = findFolders();
if (!at) throw new Error('Cities: Skylines is not installed here');
const dir = path.join(at.game.split('/Cities_Skylines/')[0], 'Cities_Skylines/CSLMapView');
let files = process.argv.slice(2).filter((a) => a !== '--shared');
if (!files.length) {
  const seen = new Set<string>(), time = (f: string) => statSync(path.join(dir, f)).mtimeMs;
  files = readdirSync(dir).filter((f) => /\.cslmap$/i.test(f)).sort((a, b) => time(b) - time(a))
    .filter((f) => { const c = f.normalize('NFC').replace(/-\d{8}-\d{6}\.cslmap$|\.cslmap$/i, ''); return !seen.has(c) && seen.add(c); }).map((f) => path.join(dir, f));
}
const shared = (name: string) => /^\d+\./.test(name) || !/_Data\b/.test(name);

type Road = { icls: string; width: number; highway: boolean; lanes: CLane[] };
const roads = new Map<string, Road>(), buildings = new Map<string, string>(), skip = new Set<string>();
/** by class: its service and subservice, and whether its roads are highways, as the exports write them */
const service = new Map<string, [string, string]>(), highway = new Set<string>();
for (const f of files) {
  const b = readFileSync(f), c = parseCity((f.endsWith('.gz') ? gunzipSync(b) : b).toString('utf8'));
  for (const s of c.segs) { const st = c.segTypes.get(s.name); if (!st) continue; if (st.highway) highway.add(s.icls); if (shared(s.name) && !roads.has(s.name)) roads.set(s.name, { icls: s.icls, width: s.width, highway: st.highway, lanes: st.lanes }); }
  for (const x of c.buildings) { service.set(x.icls, [x.srv, x.subsrv]); if (shared(x.name) && !buildings.has(x.name)) buildings.set(x.name, `${x.srv}|${x.subsrv}|${x.icls}`); }
}
const exported = [roads.size, buildings.size];

// ---- the game's own types
const game = new UnityGame(nodeDisk, at.game);
/** an item class: its name, then its service, subservice and level as numbers */
const itemClass = (r: Ref | null) => { if (!r) return null; const c = r.file.read(r.id); c.p += 28; return { name: c.str(), srv: c.i32(), sub: c.i32() }; };
const all = [...game.prefabs.get('BuildingInfo')!].flatMap(([name, r]) => { const cls = itemClass(game.fields(r, 'BuildingInfo').m_class); return cls ? [{ name, cls }] : []; });
// the numbers' names: those no export here has a building of, then the rest from the classes the exports do have
const srvName = new Map<number, string>([[15, 'PoliceDepartment'], [20, 'Disaster'], [21, 'PlayerIndustry'], [22, 'PlayerEducation'], [24, 'VarsitySports'], [25, 'Fishing'], [26, 'ServicePoint'], [27, 'Hotel'], [28, 'Race']]);
const subName = new Map<number, string>([[0, 'None'], [6, 'IndustrialForestry'], [7, 'IndustrialFarming'], [8, 'IndustrialOil'], [9, 'IndustrialOre'], [26, 'ResidentialHighEco'], [28, 'PublicTransportPost'], [29, 'PlayerIndustryForestry'], [30, 'PlayerIndustryFarming'], [31, 'PlayerIndustryOil'], [32, 'PlayerIndustryOre'], [33, 'PlayerEducationTradeSchool'], [34, 'PlayerEducationLiberalArts'], [35, 'PlayerEducationUniversity'], [36, 'PublicTransportTrolleybus'], [38, 'ResidentialWallToWall'], [39, 'CommercialWallToWall'], [40, 'OfficeWallToWall'], [41, 'PoliceDepartmentBank'], [42, 'OfficeFinancial']]);
for (const { cls } of all) { const s = service.get(cls.name); if (s) { srvName.set(cls.srv, s[0]); subName.set(cls.sub, s[1]); } }
const unnamed = new Set<string>();
const LANES: [number, string][] = [[1, 'Vehicle'], [2, 'Pedestrian'], [4, 'Parking'], [8, 'PublicTransport'], [16, 'CargoVehicle'], [32, 'TransportVehicle'], [64, 'EvacuationTransport'], [128, 'Tour']];
const VEHICLES: [number, string][] = [[1, 'Car'], [2, 'Metro'], [4, 'Train'], [8, 'Ship'], [16, 'Plane'], [32, 'Bicycle'], [64, 'Tram'], [128, 'Helicopter'], [256, 'Meteor'], [512, 'Vortex'], [1024, 'Ferry'], [2048, 'Monorail'], [4096, 'CableCar'], [8192, 'Blimp'], [16384, 'Balloon'], [32768, 'Rocket'], [65536, 'Trolleybus']];
const DIRS: Record<number, string> = { 0: 'None', 1: 'Forward', 2: 'Backward', 3: 'Both', 7: 'AvoidBackward', 11: 'AvoidForward', 15: 'AvoidBoth' };
const text = (v: number, of: [number, string][]) => { if (!v) return 'None'; let rest = v; const out: string[] = []; for (const [bit, name] of of) if (v & bit) { out.push(name); rest &= ~bit; } return rest ? String(v) : out.join(', '); };
const short = (v: number) => +v.toPrecision(7);
/** what an export leaves out */
const NO_NET = /^(Water Pipe|Transport Connection|Ship Path|Airplane Path)$/, NO_BUILDING = /^(Water Pipe|Electricity Wire|(Train|Monorail) Track|Pedestrian Path|Gravel Road|(Small|Medium|Large) Road|Highway)$/;
let differ = 0;
for (const { name, cls } of all) {
  if (NO_BUILDING.test(cls.name) || /^Cable Car Pylon/.test(name)) continue;
  const srv = srvName.get(cls.srv), sub = subName.get(cls.sub);
  if (!srv || !sub) { unnamed.add(`${cls.name} ${cls.srv}/${cls.sub}`); continue; }
  const own = `${srv}|${sub}|${cls.name}`, theirs = buildings.get(name);
  if (theirs && theirs !== own) differ++;
  if (!theirs) buildings.set(name, own);
}
for (const [name, r] of game.prefabs.get('NetInfo')!) {
  const f = game.fields(r, 'NetInfo'), icls = itemClass(f.m_class)?.name;
  if (!icls) continue;
  if (NO_NET.test(icls)) { skip.add(name); continue; }
  const own: Road = { icls, width: short(f.m_halfWidth * 2), highway: highway.has(icls) || /Highway/.test(icls), lanes: f.m_lanes.map((l: Record<string, number>) => ({ type: text(l.m_laneType, LANES), vType: text(l.m_vehicleType, VEHICLES), dir: DIRS[l.m_direction] ?? String(l.m_direction), pos: short(l.m_position), width: short(l.m_width), speed: short(l.m_speedLimit) })) };
  const theirs = roads.get(name);
  if (theirs && (theirs.icls !== own.icls || theirs.width !== own.width || theirs.lanes.length !== own.lanes.length)) differ++;
  if (!theirs) roads.set(name, own);
}

// ---- Workshop types only the shared cities have
let strangers = 0;
if (process.argv.includes('--shared')) {
  const SITE = 'https://skylinemap.app/city/', revs = new Set<string>();
  for (let page: number | null = 0, n = 0; page !== null && n < 200; n++) { const d = await (await fetch(`${SITE}gallery${page ? `/${page}` : ''}`)).json() as { cities: { rev: string }[]; more: number | null }; for (const c of d.cities) revs.add(c.rev); page = d.more; }
  // anyone can share a file with anything in it: names and classes have to look like the game's
  const roadClass = new Set([...roads.values()].map((r) => r.icls)), buildingKind = new Set(buildings.values()), named = (n: string) => /^\d{6,12}\.[^<>\p{C}]{1,120}$/u.test(n);
  const sound = (r: Road) => roadClass.has(r.icls) && r.width > 0 && r.width <= 200 && r.lanes.length <= 64 && r.lanes.every((l) => [l.pos, l.width, l.speed].every((v) => Number.isFinite(v) && Math.abs(v) <= 200) && [l.type, l.vType, l.dir].every((t) => /^[A-Za-z0-9, ]{1,120}$/.test(t)));
  const votes = [new Map<string, Map<string, number>>(), new Map<string, Map<string, number>>()];
  const vote = (m: Map<string, Map<string, number>>, name: string, says: string) => { const v = m.get(name) ?? m.set(name, new Map()).get(name)!; v.set(says, (v.get(says) ?? 0) + 1); };
  for (const rev of revs) {
    const c = await unpackMap((await unpackCity(new Uint8Array(await (await fetch(`${SITE}file/${rev}`)).arrayBuffer()))).map).catch(() => null);
    if (!c || c.extras) continue; // estimated itself, or of another game
    strangers++;
    const seen = new Set<string>(), once = (n: string) => !seen.has(n) && !!seen.add(n);
    for (const s of c.segs) { const st = c.segTypes.get(s.name), r = st && { icls: s.icls, width: s.width, highway: st.highway, lanes: st.lanes.map(({ type, vType, dir, pos, width, speed }) => ({ type, vType, dir, pos, width, speed })) }; if (r && !roads.has(s.name) && named(s.name) && once(s.name) && sound(r)) vote(votes[0], s.name, JSON.stringify(r)); }
    for (const b of c.buildings) { const k = `${b.srv}|${b.subsrv}|${b.icls}`; if (!buildings.has(b.name) && named(b.name) && once(b.name) && buildingKind.has(k)) vote(votes[1], b.name, k); }
  }
  const most = (v: Map<string, number>) => { const [a, b] = [...v].sort((x, y) => y[1] - x[1]); return !b || a[1] > b[1] ? a[0] : null; };
  for (const [name, v] of votes[0]) { const r = most(v); if (r) roads.set(name, JSON.parse(r)); }
  for (const [name, v] of votes[1]) { const k = most(v); if (k) buildings.set(name, k); }
}

const lanes = new Map<string, number>(), out: AssetNames = { v: 1, lanes: [], roads: {}, buildings: {}, skip: [...skip].sort() };
const by = <T>(m: Map<string, T>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1));
for (const [name, r] of by(roads)) out.roads[name] = [r.icls, r.width, r.highway ? 1 : 0, r.lanes.map((l) => { const k = [l.type, l.vType, l.dir, l.pos, l.width, l.speed].join('|'); let i = lanes.get(k); if (i === undefined) { lanes.set(k, i = lanes.size); out.lanes.push(k); } return i; })];
for (const [name, kind] of by(buildings)) (out.buildings[kind] ??= []).push(name);
const json = JSON.stringify(out);
writeFileSync('src/asset-names.json', json + '\n');
console.log(`${files.length} cities, ${strangers} shared ones and the game → ${roads.size} roads (${exported[0]} exported), ${buildings.size} buildings (${exported[1]} exported), ${skip.size} left out; ${differ} differ between the two; ${(json.length / 1024).toFixed(0)} KB (${(Buffer.from(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).length / 1024).toFixed(0)} KB packed)`);
if (unnamed.size) console.log('classes whose service no export names:', [...unnamed].join('; '));
