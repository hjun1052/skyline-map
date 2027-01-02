// Checks for opening a save as a map: src/savemap.ts and src/asset-names.json.
//
// 1. Always (CI): the names table holds together, files that aren't saves are refused in words, and what is particular to
//    such a map survives being packed for this browser or a link.
// 2. With a real save and the .cslmap export of the same moment (tools/fixtures/local/match.crp and match.cslmap, git-ignored,
//    or `npm run check:save-map -- <save.crp> <map.cslmap>`): the map from the save is the map from the export, also when the
//    names table knows nothing from the Workshop; and the save loads over it as its city data.
// 3. With a save of format 111015 (tools/fixtures/local/old.crp, git-ignored): what the game laid out differently then is read.
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseCity, type CityData, type CSeg } from '../src/parse';
import { assetFiles } from '../src/asset-files';
import { isAssetFile } from '../src/street/folder';
import { packagesIn } from '../local/package';
import { inBlocks, type Disk } from '../local/disk';
import { findFolders, nodeDisk } from '../local/folders';
import { setLang } from '../src/i18n';
import type { SaveData } from '../src/sim/reader';
import { readPaths } from '../src/sim/vehicles';
import { readCityStats, readDistrictData } from '../src/sim/city';
import { inWords, isCrp, namesOf, readSaveMap, type AssetNames } from '../src/savemap';
import { ASSET_DATA, openSaveData, readCrp, readSaveMeta, SaveError } from '../src/sim/reader';
import { packMap, unpackMap } from '../src/skycity';
import { loadSim } from '../src/sim/index';
import { buildCity } from '../src/build';
import { detectTolls } from '../src/tolls';
import { FormatError } from '../src/vellummap';

let failures = 0;
const ok = (name: string, good: boolean, more: unknown = '') => { console.log(`${good ? '  ok ' : 'FAIL '} ${name}${more === '' ? '' : ` (${more})`}`); if (!good) failures++; };
const table: AssetNames = JSON.parse(readFileSync('src/asset-names.json', 'utf8'));

console.log('\n1. Always');
{ // the paths of a save whose list a mod has made longer: a unit in the second half, which one in the first goes on to
  const unit = (next: number, ...segs: number[]) => [0, 1, 0, 0, 0, 1, segs.length, next >> 16, (next >> 8) & 255, next & 255, 0, 0, 0, 1, 0, 0, 0, 0, 0, ...segs.flatMap((g) => [g >> 8, g & 255, 255, 0])];
  const save = (slots: number, second: number): SaveData => {
    const used = new Uint8Array(2 * (slots - 1) + Math.ceil((slots - 1) / 64)); // EncodedArray, whole values only
    for (let k = 0, at = 0; k < slots - 1; k++) { if (k % 64 === 0) used[at++] = Math.min(64, slots - 1 - k) - 1; used[at + 1] = +(k === 0 || k === second - 1); at += 2; }
    let c = 0x80; const name = [...'PathManager'].map((x) => { const d = (x.charCodeAt(0) - c) & 255; c = x.charCodeAt(0); return d; });
    const bytes = Uint8Array.from(Buffer.concat([Buffer.from([0, 7, 254, 0x80, 0, name.length, ...name]), used, Buffer.from([...unit(second, 11, 12), ...unit(0, 13), 0, 8, ...Array(400).fill(0)])]));
    return { bytes, version: 121034, sections: new Map([['PathManager', 2]]) } as unknown as SaveData; };
  for (const [slots, second] of [[262144, 200000], [524288, 400000], [1048576, 900000], [2097152, 2000000]]) { const p = readPaths(save(slots, second)); ok(`${slots} path units`, p.next[1] === second && p.count[second] === 1 && p.posSeg.join() === '11,12,13', p.posSeg.join()); }
  let why = ''; try { readPaths(save(300000, 280000)); } catch (e) { why = String(e); } ok('no other number of them', /PathManager|early/.test(why), why);
}
{
  const { roads, buildings, skip } = namesOf(table), all = Object.entries(roads);
  ok('the table has the game\'s roads and buildings', all.length > 500 && Object.keys(buildings).length > 3000, `${all.length} roads, ${Object.keys(buildings).length} buildings`);
  ok('every road has a class, a width and whole lanes', all.every(([, r]) => r.icls && r.width >= 0 && r.lanes.every((l) => l && l.type && l.dir && [l.pos, l.width, l.speed].every(Number.isFinite))));
  ok('a highway is one-way with fast lanes', roads.Highway?.highway && roads.Highway.lanes.filter((l) => /Car/.test(l.vType)).every((l) => l.dir === 'Forward' && l.speed === 2));
  ok('every building has a service and a class', Object.values(buildings).every((b) => b.srv && b.subsrv && b.icls));
  ok('pipes are left out, and nothing is both', skip.has('Water Pipe') && [...skip].every((n) => !roads[n]));
  ok('nothing somebody made only for themselves', [...all.map(([n]) => n), ...Object.keys(buildings)].every((n) => /^\d+\./.test(n) || !/_Data\b/.test(n)));
  ok('a name from a stranger\'s file finds nothing it shouldn\'t', roads['constructor'] === undefined && buildings['__proto__'] === undefined);

  // the player's own files: what the Ploppable RICO mod's settings say, the player's before the author's, and nothing from what can't be read
  const files = new Map([
    ['workshop/123/PloppableRICODefinition.xml', '<Buildings><Building name="Big &amp; Tall" service="office" sub-service="" level="3"/><Building name="Off" enable-rico="false" service="office" level="1"/><Building name="Both" service="office" level="1"/><Building name="Not here" service="office" level="1"/></Buildings>'],
    ['rico/LocalRICOSettings.xml', '<Building service="residential" sub-service="high" level="5" name="123.Both_Data" /><Building enable-rico="false" service="office" name="123.Not here_Data" />'], ['workshop/123/broken.crp', 'CRAP, but not a package'], ['workshop/456/list.txt', ''],
  ].map(([k, v]) => [k, new Uint8Array(Buffer.from(v))]));
  const disk: Disk = { list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)), open: (k) => { const b = files.get(k); return b ? inBlocks(k, b.length, (at, n) => b.slice(at, at + n)) : null; } };
  const own = assetFiles(disk), says = (n: string) => { const r = own.rico(n); return r && `${r.kind} ${r.level}`; };
  ok('the mod\'s settings are read', says('123.Big & Tall_Data') === 'office/none 3' && says('123.Both_Data') === 'residential/high 5' && says('123.Off_Data') === null && says('123.Not here_Data') === null && says('Both') === null);
  // one's own assets, also in folders of their own; a Workshop item copied there keeps its number as its name
  const made = (name: string) => new Uint8Array(Buffer.concat([Buffer.from('CRAP\x06\0'), Buffer.from([name.length]), Buffer.from(name), Buffer.alloc(6), Buffer.from([0, 0, 0, 0]), Buffer.alloc(8)])), at = new Map([['addons/a.crp', made('House')], ['addons/Old/Row/b.CRP', made('456')], ['addons/Old/bad.crp', new Uint8Array(8)], ['addons/c.txt', new Uint8Array(1)]]);
  const tree: Disk = { list: (dir) => [...new Set([...at.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1).split('/')[0]))], open: (k) => { const b = at.get(k); return b ? inBlocks(`own ${k}`, b.length, (p, n) => b.slice(p, p + n)) : null; } };
  ok('one\'s own assets are found in folders too', packagesIn(tree, 'addons', true).map((p) => p.name).join() === 'House,456' && packagesIn(tree, 'addons').map((p) => p.name).join() === 'House');
  ok('a type without a file, or with a broken one, has nothing', [own.net('123.Road_Data'), own.building('123.Off_Data'), own.net('999.Road_Data'), own.net('Highway'), own.building('constructor.x')].every((v) => v === null));
  ok('only assets and those settings are looked at', [...files.keys(), 'game/resources.assets', 'maps/a.cslmap'].filter(isAssetFile).length === 3);

  const refused = (b: Uint8Array) => { try { readSaveMap(b, table); return 'opened'; } catch (e) { return e instanceof FormatError ? e.key : String(e); } };
  ok('told by its first bytes', isCrp(Buffer.from('CRAP\x06\x00')) && !isCrp(Buffer.from('PK\x03\x04')) && !isCrp(new Uint8Array(2)));
  // an empty package, as the game writes one: version, name, author, version, main asset, no assets, where they'd start
  const str = (s: string) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s)]), pack = Buffer.concat([Buffer.from('CRAP\x06\x00', 'latin1'), str('City'), str(''), Buffer.alloc(4), str(''), Buffer.alloc(12)]);
  ok('a package without a save', refused(pack).startsWith('This .crp file isn\'t a saved game'));
  ok('one that is cut off', refused(pack.subarray(0, 14)).startsWith('This save is damaged or incomplete'));

  // made-up metadata: a list longer than its file, and a city whose name isn't text
  const int = (n: number) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; }, meta = (type: string, field: string, value: Buffer) => { const b = Buffer.concat([Buffer.alloc(1), str('SaveGameMetaData, x'), str('City'), int(1), Buffer.alloc(1), str(type), str(field), value]); try { return readSaveMeta(b, { name: '', type: 0, offset: 0, size: b.length, checksum: '' }); } catch (e) { return e instanceof SaveError ? e.code : String(e); } };
  ok('a list that can\'t be there is not waited for', meta('System.Boolean[]', 'mods', int(2e9)) === 'corrupt');
  ok('a name that isn\'t text is no name', JSON.stringify(meta('System.Boolean', 'cityName', Buffer.from([1]))) === '{}');

  const turnedDown = (xml: string) => { try { parseCity(xml); return false; } catch { return true; } }, t = Date.now();
  ok('a forest with a side of 30,000 is refused', turnedDown(`<CSLExportXML><City>x</City><Forests>${'<Forest>1</Forest>'.repeat(30_000)}</Forests></CSLExportXML>`));
  parseCity(`<CSLExportXML><City>x</City><Nodes><Node ${'a'.repeat(400_000)}><Pos x="1"/></Node></Nodes></CSLExportXML>`);
  ok('a word of 400,000 letters doesn\'t take minutes', Date.now() - t < 2000, `${Date.now() - t} ms`);
  const sample = parseCity(gunzipSync(readFileSync('public/samples/seorang.cslmap.gz')).toString('utf8')), one = sample.segs[0].id;
  const map: CityData = { ...sample, extras: { source: 'save', caps: { lanes: true, buildingParts: true }, producer: 'Cities: Skylines', districtStats: new Map(), stopInfo: new Map(), guessed: { roads: 3, buildings: 4 }, unnamed: { districts: [sample.districts[1].id], parks: [], lines: [{ id: sample.transports[0].id, kind: 'Metro', n: 7 }, { id: sample.transports[1].id, kind: 'constructor', n: 1 }] }, oneway: { dir: new Map([[one, -1]]), source: new Map([[one, 'exact']]), truth: new Map(), stats: { oneway: 1, groups: 1, conflicts: 0, bySource: { transit: 0, keepright: 0, prior: 0, exact: 1 } } } } };
  const again = await unpackMap(await packMap(map)), back = again.extras!;
  ok('packed and read back', back.source === 'save' && back.guessed?.roads === 3 && back.guessed.buildings === 4 && back.oneway?.dir.get(one) === -1);
  setLang('ko', false); const ko = inWords(again); setLang('en', false); const en = inWords(again);
  ok('names no save holds, in the language of the page', ko.districts[1].name === `지구 ${ko.districts[1].id}` && ko.transports[0].name === '지하철 7호선' && en.transports[0].name === 'Metro Line 7' && ko.districts[2].name === sample.districts[2].name && again.transports[0].name === sample.transports[0].name);
}

const [save = 'tools/fixtures/local/match.crp', exported = 'tools/fixtures/local/match.cslmap'] = process.argv.slice(2);
for (const f of process.argv.slice(2)) ok(`${f} is there`, existsSync(f));
if (existsSync(save) && existsSync(exported)) {
  console.log('\n2. A real save beside its export');
  const crp = new Uint8Array(readFileSync(save)), truth = parseCity(readFileSync(exported, 'utf8'));
  const workshop = (n: string) => /^\d+\./.test(n);
  const less: AssetNames = { ...table, roads: Object.fromEntries(Object.entries(table.roads).filter(([n]) => !workshop(n))), buildings: Object.fromEntries(Object.entries(table.buildings).map(([k, l]) => [k, l.filter((n) => !workshop(n))])) };
  const map = readSaveMap(crp, table), cars = (c: CityData, s: CSeg) => (c.segTypes.get(s.name)?.lanes ?? []).filter((l) => /Car/.test(l.vType)).map((l) => l.dir).join();
  const at = findFolders(), real = (p: string) => p.replace(/^workshop/, at?.workshop ?? '/none').replace(/^addons/, at?.addons ?? '/none').replace(/^rico/, `${at?.game.split('/Cities_Skylines/')[0]}/Cities_Skylines`);
  const steam = at?.workshop ? assetFiles({ list: (d) => nodeDisk.list(real(d)), open: (f) => nodeDisk.open(real(f)) }) : null;
  for (const [what, c, floor] of [['the whole table', map, 1], ['nothing from the Workshop', readSaveMap(crp, less), 0.9], ...(steam ? [['nothing, but the player\'s files', readSaveMap(crp, less, steam), 1] as const] : [])] as const) {
    const segs = new Map(c.segs.map((s) => [s.id, s])), blds = new Map(c.buildings.map((b) => [b.id, b])), real = truth.segs.filter((s) => !s.path);
    const share = (n: number, of: number) => n / of;
    const same = (f: (s: CSeg, m: CSeg) => boolean) => share(real.filter((s) => { const m = segs.get(s.id); return m && f(s, m); }).length, real.length);
    const road = [same((s, m) => s.icls === m.icls), same((s, m) => Math.abs(s.width - m.width) < 0.01), same((s, m) => cars(truth, s) === cars(c, m)), same((s, m) => s.sn === m.sn && s.en === m.en && s.pts.length === m.pts.length && s.customName === m.customName)];
    const bld = share(truth.buildings.filter((b) => blds.get(b.id)?.srv === b.srv).length, truth.buildings.length), pct = (v: number) => `${(100 * v).toFixed(2)}%`;
    ok(`${what}: roads' class, width, car lanes and shape`, road.every((v) => v >= floor * 0.999), road.map(pct).join(', '));
    ok(`${what}: what buildings are`, bld >= floor * 0.99, pct(bld));
  }
  const lines = new Map(map.transports.map((l) => [l.id, l]));
  ok('the same lines with the same stops', truth.transports.length === map.transports.length && truth.transports.every((l) => lines.get(l.id)?.stops.join() === l.stops.join()), truth.transports.length);
  const off = truth.height.reduce((n, h, i) => n + +(Math.abs(h - map.height[i]) > 0.5), 0), wet = truth.water.reduce((n, h, i) => n + +((h > 0.5) !== (map.water[i] > 0.5)), 0);
  ok('the same ground and water', off < truth.height.length * 0.002 && wet < truth.height.length * 0.002, `${off} and ${wet} of ${truth.height.length} cells differ`);
  const kept = await unpackMap(await packMap(map)), r = await loadSim(crp.slice().buffer as ArrayBuffer, kept, () => {});
  ok('its own save loads over it', r.ok && r.v.verdict === 'match', r.ok ? `${r.v.segments.verified} roads, ${r.v.buildings.verified} buildings` : r.code);
  ok('its one-way roads are the save\'s', r.ok && !!r.rules?.oneway.size && [...r.rules.oneway].every(([id, way]) => map.extras!.oneway!.dir.get(id) === way), r.ok ? r.rules?.oneway.size : '');
  const built = buildCity(kept, () => {}, kept.extras!.oneway, detectTolls(kept));
  ok('and it is drawn', built.meta.source?.format === 'save' && built.sources.roads.features.length > 1000 && built.sources.districts.features.length > 0, `${built.sources.roads.features.length} roads, ${built.meta.stats.buildings} buildings`);
} else console.log('\n2. Skipped: no real save here');

const old = 'tools/fixtures/local/old.crp';
if (existsSync(old)) { // every section checks for itself that it was read to its last byte
  console.log('\n3. A save from 2019\'s format');
  const crp = new Uint8Array(readFileSync(old)), e = readCrp(crp).entries.find((x) => x.type === ASSET_DATA)!, sd = openSaveData(crp.subarray(e.offset, e.offset + e.size));
  const s = readCityStats(sd), d = readDistrictData(sd), map = readSaveMap(crp, table), rates = Object.values(s.taxRates);
  ok('format 111015', sd.version === 111015, sd.version);
  ok('its people by schooling add up to its population', s.population > 0 && s.educationLevels.reduce((a, b) => a + b) === s.population, s.population);
  ok('taxes and shares are what the game allows', rates.every((x) => x >= 1 && x <= 29) && [s.happiness, s.unemploymentPct, s.crimeRatePct, s.groundPollutionPct].every((x) => x >= 0 && x <= 100), rates.join());
  ok('what wasn\'t counted then is left out, not 0', s.elementary.eligible === undefined);
  ok('the cells\' areas are the save\'s', [...new Set(d.grid.subarray(0, 512 * 512))].every((id) => d.pop.has(id)) && [...new Set(d.parkGrid.subarray(0, 512 * 512))].every((id) => !id || d.parks.some((p) => p.id === id)), `${d.pop.size} districts, ${d.parks.length} parks`);
  const kept = await unpackMap(await packMap(map)), r = await loadSim(crp.slice().buffer as ArrayBuffer, kept, () => {});
  ok('its own save loads over it, with nothing unread', r.ok && r.v.verdict === 'match' && !r.unavailable.length, r.ok ? r.unavailable.join() || `${r.v.segments.verified} roads, ${r.v.buildings.verified} buildings` : r.code);
  ok('and it is drawn', buildCity(kept, () => {}, kept.extras!.oneway, detectTolls(kept)).sources.districts.features.length > 0);
} else console.log('\n3. Skipped: no old save here');

console.log(failures ? `\n${failures} failed` : '\nAll good');
process.exit(failures ? 1 : 0);
