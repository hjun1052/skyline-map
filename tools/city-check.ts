// Shared cities: the packed file (src/skycity.ts), the list and its limits (worker/city-core.ts), and every request through the
// worker's own code (worker/city.ts) with a database and a file store in memory.
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';
import { gunzipSync, gzipSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { parseCity, type CityData } from '../src/parse';
import { readCmm } from '../src/cmm';
import { readVellummap, vellumToCity } from '../src/vellummap';
import catalog from '../src/lane-catalog.json' with { type: 'json' };
import type { LaneCatalog } from '../src/lane-infer';
import { buildingGroups } from '../src/build';
import { detectTolls } from '../src/tolls';
import { packCity, packMap, SQUARE_PX, SQUARES, unpackCity, unpackMap } from '../src/skycity';
import { WHOLE } from '../src/street/satellite';
import { AccountStore, hash, random } from '../worker/account-core';
import { CITY, CityStore, cityName, newId, newRev } from '../worker/city-core';
import { TALK, commentText } from '../worker/talk-core';
import { jpegSize, PHOTO } from '../worker/photo-core';
import { judge } from '../worker/look';
import { byHand, cutPeople } from '../src/places';
import { MAIL, sendMails } from '../worker/mail';
import { signedClient } from '../worker/room-core';

const ok = (c: unknown, what: string) => { if (!c) { console.error(`✗ ${what}`); process.exitCode = 1; } };
const throws = async (f: () => Promise<unknown>) => { try { await f(); return false; } catch { return true; } };

/** the city that comes back from a packed one is the same, but for the last digits */
async function same(c: CityData, map: Uint8Array, what = '') {
  const d = await unpackMap(map), say = (s: string) => what + s;
  let far = 0; const rough = (k: string, v: unknown) => (typeof v !== 'number' ? v : /^[xyz]$/.test(k) ? 0 : Math.round(v * 1e4) / 1e4);
  const near = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => { far = Math.max(far, Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z)); };
  for (const [id, n] of c.nodes) near(n, d.nodes.get(id)!);
  for (const k of ['segs', 'buildings'] as const) c[k].forEach((s, i) => s.pts.forEach((p, j) => near(p, d[k][i].pts[j])));
  for (const k of ['districts', 'parks'] as const) c[k].forEach((a, i) => near(a, d[k][i]));
  ok(far <= 0.0051, say(`positions to the centimetre (${far.toFixed(4)} m)`));
  // Maps and Sets as lists, undefined left out; the check tools' own notes (extras.cmm, oneway.stats) aren't sent
  const text = (x: unknown) => JSON.stringify(x, (k, v) => (k === 'cmm' || k === 'stats' ? undefined : v instanceof Map || v instanceof Set ? [...v] : ArrayBuffer.isView(v) ? 0 : rough(k, v)));
  for (const k of Object.keys(c) as (keyof CityData)[]) {
    const a = c[k], b = d[k];
    if (a instanceof Float32Array) { let off = 0; a.forEach((v, i) => { off = Math.max(off, Math.abs(v - (b as Float32Array)[i])); }); ok(off <= (what ? 1 / 128 : 0), say(`${k} as exported (${off} m)`)); }
    else ok(ArrayBuffer.isView(a) ? Buffer.compare(a as Uint8Array, b as Uint8Array) === 0 : text(a) === text(b), say(`${k}: nothing but positions differs`));
  }
  const g = c.extras?.districtGrid; if (g) ok(Buffer.compare(g, d.extras!.districtGrid!) === 0, say('the district grid is the export\'s'));
  ok(Object.keys(d).length === Object.keys(c).length, say('every part of the city is there'));
}

console.log('the file');
const xml = gunzipSync(readFileSync('public/samples/seorang.cslmap.gz')).toString('utf8'), c = parseCity(xml), map = await packMap(c);
{
  await same(c, map);
  ok(map.length < 0.12 * xml.length && map.length < 2.2e6, `small: ${(map.length / 1e6).toFixed(2)} MB of ${(xml.length / 1e6).toFixed(1)}`);
  const save = new TextEncoder().encode('SKYSAVE1 and so on');
  const s = await unpackCity(await packCity({ map, save }));
  ok(Buffer.compare(s.map, map) === 0 && Buffer.compare(s.save!, save) === 0 && (await unpackCity(await packCity({ map }))).save === undefined, 'a map travels with or without its save');
}
{
  // pictures from above: only headers matter here, a browser refuses a picture whose content says otherwise
  const webp = (kind: string, w: number, h: number, more = 20) => {
    const b = Buffer.alloc(30 + more); b.write('RIFF'); b.write('WEBP', 8); b.write(kind, 12);
    if (kind === 'VP8 ') { b.writeUInt16LE(w, 26); b.writeUInt16LE(h, 28); } else if (kind === 'VP8L') { b[20] = 0x2f; b.writeUInt32LE((w - 1) | ((h - 1) << 14), 21); } else { b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); }
    return new Uint8Array(b);
  };
  const px = SQUARE_PX, kinds = ['VP8 ', 'VP8L', 'VP8X'], tiles = Array.from({ length: SQUARES }, (_, i) => webp(kinds[i % 3], px, px, i)), swap = (t: Uint8Array) => tiles.map((x, i) => (i === 7 ? t : x));
  ok(WHOLE.length === SQUARES && new Set(WHOLE.map((a) => `${a.x}/${a.y}`)).size === SQUARES, 'the squares cover the map');
  const s = await unpackCity(await packCity({ map, above: { hour: 11, tiles } }));
  ok(s.above?.hour === 11 && s.above.tiles.length === SQUARES && s.above.tiles.every((t, i) => Buffer.compare(t, tiles[i]) === 0), 'pictures from above travel along');
  const bad: Record<string, object> = {
    'a picture too few': { hour: 11, tiles: tiles.slice(1) }, 'one too many': { hour: 11, tiles: [...tiles, tiles[0]] }, 'an hour that is a text': { hour: '<b>', tiles }, 'hour 24': { hour: 24, tiles }, 'an empty picture': { hour: 11, tiles: swap(new Uint8Array(0)) },
    'another kind of picture': { hour: 11, tiles: swap(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')) }, ...Object.fromEntries(kinds.flatMap((k) => [[`a huge ${k}`, { hour: 11, tiles: swap(webp(k, 16000, px)) }], [`a tall ${k}`, { hour: 11, tiles: swap(webp(k, px, 16000)) }]])),
  };
  for (const [what, above] of Object.entries(bad)) { const f = await packCity({ map, above: above as never }); ok(await throws(() => unpackCity(f)), `refused: ${what}`); }
}
{
  // grouped lines travel along, names in any script and as many as there are; what isn't one is left out
  const groups = Array.from({ length: 300 }, (_, i) => ({ name: `${i}호선`, lines: [1, 2].map((id) => ({ id, name: `서랑선 ${id}`, mode: 'train' })) }));
  const s = await unpackCity(await packCity({ map, groups }));
  ok(JSON.stringify(s.groups) === JSON.stringify(groups), 'grouped lines travel along');
  ok((await unpackCity(await packCity({ map }))).groups === undefined, 'a city without groups has none');
  ok((await unpackCity(await packCity({ map, north: 180 }))).north === 180, 'the north that was set travels along');
  for (const north of [undefined, 0, 360, -90, 1.5, '90', null]) ok((await unpackCity(await packCity({ map, north: north as number }))).north === undefined, `no north of its own: ${north}`);
  const odd = await unpackCity(await packCity({ map, groups: [{ name: 7, lines: 'x' }, null, groups[0]] as never }));
  ok(odd.groups?.length === 1, 'groups that are none are left out');
  ok(await throws(async () => unpackCity(await packCity({ map, groups: [{ name: 'x'.repeat(2e6), lines: [] }] }))), 'refused: groups that swell');
}
{
  // files from strangers: anything that doesn't add up is refused, nothing hangs
  const raw = gunzipSync(map.subarray(8)), n = raw.readUInt32LE(0), head = JSON.parse(raw.subarray(4, 4 + n).toString()), bin = raw.subarray(4 + n);
  const forge = (change: (h: any) => void, tail: Uint8Array = bin) => { const h = structuredClone(head); change(h); const j = Buffer.from(JSON.stringify(h)), l = Buffer.alloc(4); l.writeUInt32LE(j.length); return new Uint8Array(Buffer.concat([map.subarray(0, 8), gzipSync(Buffer.concat([l, j, tail]), { level: 1 })])); };
  ok((await unpackMap(forge(() => {}))).nodes.size === c.nodes.size, 'the forging itself works');
  { ok(await throws(async () => parseCity(xml.slice(0, xml.length * 0.95))), 'an export that was cut off isn\'t shown as a smaller city'); }
  const bad: Record<string, Uint8Array> = {
    'a text that is an object': forge((h) => { h.words[0] = { toString: 'x' }; }), 'a text that is a list': forge((h) => { h.words[0] = ['<img src=x onerror=alert(1)>']; }), 'a name that is a list': forge((h) => { h.name = ['<b>']; }),
    'too few texts': forge((h) => { h.words.length = 3; }), 'a number given as text': forge((h) => { h.nodes.x = '<b>'; }), 'another kind of array': forge((h) => { h.nodes.x.$t = 'f32'; h.nodes.x.n /= 4; }),
    'a missing column': forge((h) => { delete h.segs.cls; }), 'a short column': forge((h) => { h.segs.sn.n -= 4; }), 'an array past the end': forge((h) => { h.height.o = 1e9; }), 'the same bytes many times': forge((h) => { h.extra = Array(400).fill(h.height); }),
    'cut off': map.subarray(0, map.length / 2), 'another file': new Uint8Array(100), 'a later version': Uint8Array.from(map, (x, i) => (i === 7 ? 9 : x)),
    'gigabytes of zeros': new Uint8Array(Buffer.concat([map.subarray(0, 8), gzipSync(Buffer.alloc(200e6), { level: 1 })])),
  };
  for (const [what, f] of Object.entries(bad)) ok(await throws(() => unpackMap(f)), `refused: ${what}`);
  ok(await throws(() => unpackCity(map)) && await throws(async () => unpackMap(await packCity({ map }))), 'a map isn\'t taken for a shared file, or the other way round');
  ok(await throws(async () => unpackCity(await packCity({ map, save: new TextEncoder().encode(xml.slice(0, 1000)) }))), 'refused: a save that isn\'t a .skysave');
  ok(await throws(async () => unpackCity(await packCity({ map: new Uint8Array(Buffer.concat([map, Buffer.alloc(25 * 1024 * 1024)])) }))), 'refused: a shared file that swells');
  for (const [what, m] of Object.entries({ 'an export as it is': new TextEncoder().encode(xml), 'a zip': new Uint8Array(readFileSync('tools/fixtures/minimal-valid.vellummap')) })) { const f = await packCity({ map: m }); ok(await throws(() => unpackCity(f)), `refused behind a link: ${what}`); }
}

for (const f of ['tools/fixtures/seorang.vellummap', 'tools/fixtures/local/match.vellummap', 'tools/fixtures/local/match.cmm.gz']) {
  if (!existsSync(f)) continue;
  const raw = readFileSync(f), bytes = new Uint8Array(raw[0] === 0x1f ? gunzipSync(raw) : raw), v = f.includes('.cmm') ? await readCmm(bytes, catalog as unknown as LaneCatalog) : vellumToCity(await readVellummap(bytes)), p = await packMap(v);
  await same(v, p, `${f}: `);
  console.log(`  ${f}: ${(raw.length / 1e6).toFixed(1)} MB, packed ${(p.length / 1e6).toFixed(2)}`);
}
{
  const tiny: CityData = { ...c, nodes: new Map(), segs: [], buildings: [], segTypes: new Map(), districts: [], parks: [], transports: [], height: new Float32Array(1), water: new Float32Array(1), terrainSize: 1, forest: new Uint8Array(1), forestSize: 1 };
  // what the game can't make: a few bytes of it would fill the memory of whoever opens the link
  const node = (id: number, x: number, y = 0) => [id, { ...[...c.nodes.values()][0], id, x, y, z: 0 }] as const, seg = { ...c.segs[0], sn: 1, en: 2, path: null };
  const roads = (n: number, pts: { x: number; y: number; z: number }[], nodes = [node(1, 0), node(2, 100)]) => ({ nodes: new Map(nodes), segs: Array.from({ length: n }, (_, i) => ({ ...seg, id: i + 1, pts })) });
  const there = { x: -8000, y: 0, z: 0 }, back = { x: 8000, y: 0, z: 0 }, type = { ...[...c.segTypes.values()][0] };
  const wild: Record<string, Partial<CityData>> = {
    'a node off the map': { nodes: new Map([node(1, 1e6)]) }, 'a node in the sky': { nodes: new Map([node(1, 0, 9000)]) }, 'a road off the map': roads(1, [there, { x: 1e7, y: 0, z: 0 }]), 'a road without end': roads(1, Array.from({ length: 3000 }, (_, i) => (i % 2 ? there : back))),
    'a node with 100 roads': roads(100, [there, back]),
    // each on its own two nodes, all on the same 20 metres: every road would be compared with every other
    'thousands of roads on one spot': { nodes: new Map(Array.from({ length: 12_000 }, (_, i) => node(i + 1, (i % 2) * 20))), segs: Array.from({ length: 6000 }, (_, i) => ({ ...seg, id: i + 1, sn: 2 * i + 1, en: 2 * i + 2, pts: [{ x: 0, y: 0, z: 0 }, { x: 20, y: 0, z: 0 }] })) },
    'bent roads with one middle': { segs: Array.from({ length: 6000 }, (_, i) => { const x = i - 3000; return { ...seg, id: i + 1, sn: 2 * i + 1, en: 2 * i + 2, pts: [{ x, y: 0, z: x }, { x: x * 2, y: 0, z: 3000 }, { x: -x, y: 0, z: -x }] }; }) },
    'thousands of buildings on one spot': { buildings: Array.from({ length: 6000 }, (_, i) => ({ ...c.buildings[0], id: i + 1 })) }, 'a building of 5,000 corners': { buildings: [{ ...c.buildings[0], pts: Array(5000).fill(there) }] }, '2,000 lines': { transports: Array(2000).fill(c.transports[0]) }, 'a mountain of 9 km': { height: new Float32Array([9000]) }, 'water below nothing': { water: new Float32Array([-5]) }, 'a sea in the sky': { seaLevel: 9000 },
    'more buildings than any game': { buildings: Array.from({ length: 262_145 }, (_, i) => ({ ...c.buildings[0], id: i + 1, pts: [] })) }, 'a road of 1,000 lanes': { segTypes: new Map([[type.name, { ...type, lanes: Array(1000).fill(type.lanes[0]) }]]) },
  };
  wild['one long name on every building'] = { buildings: Array.from({ length: 40_000 }, (_, i) => ({ ...c.buildings[0], id: i + 1, name: 'N'.repeat(2000), myname: '', parent: 0, pts: [] })) };
  ok((await unpackMap(await packMap({ ...tiny, ...roads(60, [there, back]) }))).segs.length === 60, 'a plain city of long roads works');
  const line = (id: number, stops: number[]) => ({ id, name: 'L', type: 'Bus', color: [1, 2, 3] as [number, number, number], stops });
  Object.assign(wild, { 'more stops than a game has nodes': { transports: Array.from({ length: 1000 }, (_, i) => line(i + 1, Array(60).fill(1))) },
    'lines that take thousands of roads to every stop': { segs: [{ ...roads(1, [there]).segs[0], path: Array(20_000).fill(1) }], transports: Array.from({ length: 200 }, (_, i) => line(i + 1, [roads(1, [there]).segs[0].sn, roads(1, [there]).segs[0].en])) } });
  for (const [what, x] of Object.entries(wild)) { const f = await packMap({ ...tiny, ...x }); ok(await throws(() => unpackMap(f)), `refused: ${what}`); }
  { // booths and toll roads all over the map, and names full of spaces: slow for whoever looks at each with each
    const t0 = performance.now(), N = 20_000, x = (i: number) => (i % 200) * 80 - 8000, z = (i: number) => Math.floor(i / 200) * 80 - 8000, p = (i: number, d: number) => ({ x: x(i) + d, y: 0, z: z(i) + d });
    detectTolls({ ...tiny, buildings: Array.from({ length: N }, (_, i) => ({ ...c.buildings[0], id: i + 1, parent: 0, name: 'Toll Booth', pts: [p(i, 0), p(i, 5), { ...p(i, 0), x: x(i) + 5 }] })), segs: Array.from({ length: N }, (_, i) => ({ ...seg, id: i + 1, sn: 2 * i + 1, en: 2 * i + 2, name: 'Toll Road', pts: [p(i, 20), p(i, 30)] })) });
    ok(performance.now() - t0 < 2000, `20,000 toll booths and roads are read in ${Math.round(performance.now() - t0)} ms`);
  }
  // parts of one building, each hanging from the one before, listed from either end
  for (const step of [1, -1]) {
    const parts = Array.from({ length: 100_000 }, (_, i) => ({ ...c.buildings[0], id: i + 1, parent: i })), t0 = performance.now(), g = buildingGroups(step > 0 ? parts : parts.reverse());
    ok(g.size === 99_999 && [...g.values()].every((h) => h === 1) && performance.now() - t0 < 2000, 'a building of 100,000 parts is one building, found at once');
  }
  // the same strictness for what a .vellummap or .cmm adds
  const evil = '<img src=x>', base = { source: 'cmm' as const, caps: { lanes: true, buildingParts: true }, producer: 'x', districtStats: new Map(), stopInfo: new Map() };
  const tries: Record<string, object> = { 'a population that is a text': { districtStats: new Map([[1, { population: evil }]]) }, 'jobs that are lists': { districtStats: new Map([[1, { jobs: { commercial: [evil], industrial: 1, office: 1 } }]]) }, 'a specialization that is a list': { districtStats: new Map([[1, { specializations: [[evil]] }]]) }, 'a stop name that is a list': { stopInfo: new Map([[1, { name: [evil] }]]) }, 'another producer': { producer: [evil] }, 'another source': { source: evil }, 'a short grid': { districtGrid: new Uint8Array(80) } };
  ok((await unpackMap(await packMap({ ...tiny, extras: base }))).extras?.source === 'cmm', 'a tiny city works');
  for (const [what, x] of Object.entries(tries)) { const f = await packMap({ ...tiny, extras: { ...base, ...x } as never }); ok(await throws(() => unpackMap(f)), `refused: ${what}`); }
}

console.log('the list');
for (const [raw, want] of [['  Seorang \n City ', 'Seorang City'], ['서랑시 🏙️', '서랑시 🏙️'], ['a\u202eb', 'ab'], ['', null], ['   ', null], ['...', null], ['x'.repeat(61), null], [7, null], [['a'], null], ['<b>', '<b>'], ['\u3164', null], ['\u2800\u2800', null], ['A\u{e0041}\u00adB\u200b', 'AB'], ['e' + '\u0316'.repeat(59), 'e' + '\u0316'.repeat(4)]] as const) ok(cityName(raw) === want, `city name ${JSON.stringify(raw)}`);
/** as strict as Cloudflare's SQLite, which refuses a sixth SELECT joined by UNION: Node's takes 500, so a check passed what failed on the site (2026-12-30) */
const sqlOf = (db: DatabaseSync) => (q: string, ...v: (string | number | null)[]) => {
  if ((q.match(/\b(UNION|INTERSECT|EXCEPT)\b/g)?.length ?? 0) > 4) throw new Error(`too many terms in compound SELECT: ${q.slice(0, 80)}`);
  return db.prepare(q).all(...v) as Record<string, unknown>[];
};
{
  const sql = sqlOf(new DatabaseSync(':memory:'));
  sql('CREATE TABLE upload (account TEXT NOT NULL, at INTEGER NOT NULL)'); sql('CREATE INDEX upload_at ON upload (at)'); // as an earlier version left it: uploads work all the same
  sql('CREATE TABLE city (id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, rev TEXT NOT NULL, size INTEGER NOT NULL, picture INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL)'); // so are cities shared before there was a gallery
  sql("INSERT INTO city VALUES ('0123456789', 'gone', 'Old', 'r', 1, 1, 1, 1)");
  const t = 1_800_000_000_000, a = new AccountStore(sql), s = new CityStore(sql); new CityStore(sql);
  { const [o] = sql('SELECT * FROM city'); ok(o.name === 'Old' && o.listed === 0 && o.population === null && o.talk === 1, 'a city from before the gallery is kept, and not in it; people can comment on it'); sql('DELETE FROM city'); }
  const person = (g: string, name: string | null, at = t) => { a.signIn(g, 's' + g, at); if (name) a.rename('s' + g, name, at, true); return a.who('s' + g, at)!; };
  const mina = person('1', 'Mina'), joon = person('2', 'Joon'), none = person('3', null);
  /** each person from an address of their own, unless said otherwise */
  const start = (who: { id: string; name: string | null }, id: string | null, at: number, client = who.id) => s.start(who, id, client, at);
  const up = (who: typeof mina, id: string | null, at = t, name = 'City') => { const r = start(who, id, at); return r.ok && s.finish(who.id, r.id, r.rev, id === null, name, 9, true, at) ? r : null; };
  const no = start(none, null, t); ok(!no.ok && no.error === 'no-name', 'a nickname comes first');
  const c1 = up(mina, null)!;
  ok(CITY.id.test(c1.id) && CITY.rev.test(c1.rev) && s.get(c1.id)?.by === 'Mina' && !s.due(t + 1e9).length, 'a shared city is found by its link');
  ok(!JSON.stringify(s.get(c1.id)).includes(mina.id), 'the account\'s id isn\'t shown');
  const steal = start(joon, c1.id, t);
  ok(!steal.ok && steal.error === 'not-found' && !s.rename(joon.id, c1.id, 'x') && !s.remove(joon.id, c1.id, t) && s.get(c1.id), 'nobody changes someone else\'s city');
  const half = start(joon, null, t); ok(half.ok && !s.finish(joon.id, c1.id, half.rev, false, 'x', 1, false, t) && s.get(c1.id)!.name === 'City', 'nor with a file of their own');
  ok(half.ok && !s.due(t).length && s.due(t + 3_600_000).join() === half.rev && s.nextDue() === t + 3_600_000, 'a broken upload is cleared away an hour later');
  s.gone(s.due(t + 3_600_000));
  const c2 = up(mina, c1.id, t + 5, 'New name')!;
  ok(c2.id === c1.id && s.get(c1.id)!.rev === c2.rev && s.get(c1.id)!.name === 'New name' && !s.due(t + 5).length && s.due(t + 600_005).join() === c1.rev, 'a newer file keeps the link; the old file goes ten minutes later, when nobody is still reading it');
  s.gone([c1.rev]);
  const slow = start(mina, null, t); ok(slow.ok && !s.finish(mina.id, slow.id, slow.rev, true, 'x', 1, true, t + 3_600_000), 'an upload that took over an hour is too late: its file may be gone');
  if (slow.ok) s.gone([slow.rev]);
  const late = start(mina, c1.id, t); s.remove(mina.id, c1.id, t);
  ok(late.ok && !s.finish(mina.id, c1.id, late.rev, false, 'x', 1, true, t) && !s.get(c1.id), 'a city deleted during an upload stays deleted');
  ok(late.ok && !s.finish(mina.id, newId(), newRev(), true, 'x', 1, true, t), 'an upload that never began can\'t end');
  for (let i = 0; i < CITY.perAccountDay; i++) start(joon, null, t + 10);
  const day = start(joon, null, t + 11), next = start(joon, null, t + 10 + 86_400_000);
  ok(!day.ok && day.error === 'today' && next.ok, 'so many uploads a day for one person');
  let day2 = t + 10 * 86_400_000; const full = person('4', 'Full');
  for (let i = 0; i < CITY.perAccount; i++) { if (i % CITY.perAccountDay === 0) day2 += 86_400_001; ok(up(full, null, day2), `city ${i + 1}`); }
  const over = start(full, null, day2 + 86_400_001); ok(!over.ok && over.error === 'full' && start(full, s.of(full.id)[0].id, day2 + 86_400_001).ok, 'so many cities for one person; those can still be renewed');
  const day3 = day2 + 9 * 86_400_000; let n = 0;
  for (let i = 0; i < CITY.perDay; i++) { const p = i % CITY.perAccountDay ? null : person(`p${i}`, `P${i}`, day3); if (p) for (let k = 0; k < CITY.perAccountDay; k++) n += +start(p, null, day3).ok; }
  const busy = start(mina, null, day3); ok(n === CITY.perDay && !busy.ok && busy.error === 'busy', 'so many uploads a day in all');
  const one = s.of(full.id)[0].id; for (let i = 0; i < CITY.reports + 5; i++) s.report(one, 'why', t);
  ok(s.reports().length === 1 && s.reports()[0].n === CITY.reports && s.reports()[0].reasons.split('\n').length === CITY.reports && s.reports()[0].by === 'Full' && !s.report(newId(), 'why', t), 'reports are kept, up to a limit');
  s.settle(one); for (let i = 0; i < 100; i++) s.report(one, 'n' + i, t + i);
  ok(s.reports()[0].reasons.startsWith('n0\nn1\n') && s.reports()[0].reasons.endsWith('n98\nn99') && s.reports()[0].n === CITY.reports, 'the first and the newest reports of a city are kept, whatever comes between');
  const two = s.of(full.id)[1].id; s.report(two, 'why', t + 200); ok(s.reports()[0].city === two && s.reported() === 2, 'the newest report is on top');
  s.removeAll(mina.id, day3); a.remove('s1', day3); ok(!start(person('1', 'Mina', day3), null, day3).ok, 'deleting accounts makes no room for more uploads that day');
  {
    const day4 = day3 + 9 * 86_400_000; let who = person('5', 'Loop', day4), done = 0;
    for (let i = 0; i < 4; i++) { for (let k = 0; k < CITY.perAccountDay; k++) done += +start(who, null, day4, 'c' + i).ok; s.removeAll(who.id, day4); a.remove('s5', day4); who = person('5', 'Loop', day4); }
    ok(done === CITY.perAccountDay, 'the same person under a new account has no more uploads that day');
    let same = 0; for (let i = 0; i < 5; i++) { const q = person(`q${i}`, `Q${i}`, day4); for (let k = 0; k < CITY.perAccountDay; k++) same += +start(q, null, day4, 'one address').ok; }
    ok(same === CITY.perClientDay, 'nor do many accounts at one address');
    s.gone(s.due(Infinity)); ok(s.nextDue() === day4 + 86_400_000, 'what is kept to count uploads is cleared away after a day'); s.forget(day4 + 86_400_000); ok(!sql('SELECT * FROM sent').length && s.nextDue() === null, 'all of it');
    const bad = person('6', 'Bad', day4), b1 = up(bad, null, day4)!, b2 = up(bad, null, day4)!;
    ok(!s.block(b1.id, day4, bad.id) && !s.block(newId(), day4) && s.get(b1.id), 'whoever runs the site can\'t block themselves');
    ok(s.block(b1.id, day4) && !s.get(b1.id) && !s.get(b2.id) && s.due(day4).length === 2, 'a blocked person loses all their cities');
    { const p = person('6b', 'Quick', day4), had = up(p, null, day4)!, on = start(p, null, day4); s.block(had.id, day4); ok(on.ok && !s.finish(p.id, on.id, on.rev, true, 'x', 1, false, day4) && !s.of(p.id).length, 'an upload on its way when someone is blocked is not shown'); }
    a.remove('s6', day4); const back = start(person('6', 'Good', day4), null, day4 + 1e9); ok(!back.ok && back.error === 'blocked', 'and stays blocked with a new account');
    const big = up(person('7', 'Big', day4), null, day4)!; sql('UPDATE city SET size = ? WHERE id = ?', CITY.total, big.id); const more = start(person('8', 'More', day4), null, day4); ok(!more.ok && more.error === 'busy', 'all files together have a limit'); s.removeAll(a.who('s7', day4)!.id, day4);
  }
  {
    const day5 = day3 + 30 * 86_400_000, ann = person('g1', 'Ann', day5), bob = person('g2', 'Bob', day5), seen = () => s.gallery(null).cities.map((c) => c.name).join();
    const put = (who: typeof ann, name: string, listed = true, at = day5) => { const r = start(who, null, at); if (!r.ok) throw new Error(r.error); s.finish(who.id, r.id, r.rev, true, name, 9, true, at, { listed, buildings: 12, population: null }); return r.id; };
    sql('UPDATE city SET listed = -1'); // those of the checks above
    const a1 = put(ann, 'A1'); put(ann, 'A2', false); const b1 = put(bob, 'B1');
    ok(seen() === 'B1,A1', 'everybody\'s city is in the gallery at once'); s.remove(null, b1, day5);
    const a3 = put(ann, 'A3'); ok(seen() === 'A3,A1' && s.gallery(null).cities[0].buildings === 12 && s.gallery(null).cities[0].population === null, 'the newest first; one kept to its link isn\'t');
    ok(s.list(bob.id, a3, false, day5) === 'not-found' && seen() === 'A3,A1', 'nobody takes out somebody else\'s');
    ok(s.decline(a1) && !s.decline(newId()) && seen() === 'A3' && s.get(a1)!.name === 'A1', 'but whoever runs the site; the link still works');
    { const r = start(ann, a1, day5); ok(r.ok && s.finish(ann.id, a1, r.rev, false, 'A1', 9, true, day5, { listed: true, buildings: 12, population: null }) && seen() === 'A3', 'a newer file doesn\'t bring it back'); }
    ok([bob, ann].every((w) => [true, false].every((on) => s.list(w.id, a1, on, day5) === 'not-found')) && seen() === 'A3' && s.of(ann.id).find((c) => c.id === a1)!.declined && !('declined' in s.get(a1)!), 'nor does its owner, who is told why');
    sql('UPDATE city SET listed = 0 WHERE id = ?', a1);
    ok(s.list(bob.id, a1, true, day5) === 'not-found' && s.list(ann.id, a1, true, day5 + 9) === 'ok' && seen() === 'A3,A1' && s.decline(a3) && seen() === 'A1', 'its owner puts one back, at the place it had');
    ok(!JSON.stringify(s.gallery(null)).includes(ann.id), 'no account ids');
    { // with the link only: three for an account, nowhere to be found, and new in the gallery once
      const cat = person('gc', 'Cat', day5), go = (f: { q?: string; by?: string; fresh?: boolean }) => s.gallery(null, f).cities.map((c) => c.name).join(), L = [1, 2, 3].map((i) => put(cat, `L${i}`, false, day5 + i)), had = seen();
      ok(!had.includes('L') && !go({ q: 'cat' }) && !go({ by: 'Cat' }) && !go({ fresh: true }).includes('L') && s.gallery(null, { by: 'Cat' }).mayor === null && s.get(L[0])!.name === 'L1' && !s.get(L[0])!.listed, 'the gallery, a search and the mayor\'s page say nothing of one with the link only; the link works');
      const four = s.start(cat, null, 'n', day5 + 4, false); ok(!four.ok && four.error === 'links', 'a fourth is refused before its file is kept');
      const race = s.start(cat, null, 'n', day5 + 4); ok(race.ok && !s.finish(cat.id, race.id, race.rev, true, 'L4', 9, true, day5 + 4, { listed: false, buildings: null, population: null }), 'and when two arrive at once');
      { const r = start(cat, L[0], day5 + 4); ok(r.ok && s.finish(cat.id, L[0], r.rev, false, 'L1', 9, true, day5 + 4, { listed: true, buildings: null, population: null }) && !s.get(L[0])!.listed && seen() === had, 'a newer file is always possible and doesn\'t put it in the gallery'); }
      const P = put(cat, 'P', true, day5 + 5); ok(s.list(cat.id, P, false, day5 + 5) === 'links' && s.get(P)!.listed && s.list(cat.id, L[1], false, day5 + 5) === 'ok', 'nor does taking one out make a fourth; one that is out already stays out');
      put(ann, 'Later', true, day5 + 6); ok(s.list(cat.id, L[0], true, day5 + 7) === 'ok' && seen().startsWith('L1,Later') && go({ fresh: true }).startsWith('L1,Later') && go({ by: 'Cat' }) === 'L1,P', 'put in the gallery it is new there');
      put(ann, 'Last', true, day5 + 8); ok(s.list(cat.id, L[0], false, day5 + 9) === 'ok' && !seen().includes('L1') && s.list(cat.id, L[0], true, day5 + 10) === 'ok' && seen().startsWith('Last,L1') && go({ fresh: true }).startsWith('Last,L1'), 'but only once');
      for (const w of 'xyz') s.tell(L[1], 'bad', w, day5); ok(s.reports().some((r) => r.city === L[1] && r.n === 3 && !r.doubted) && !s.of(cat.id).find((c) => c.id === L[1])!.doubted, 'one with the link only can be reported');
      s.settle(L[1]); ok(!s.get(L[1])!.listed, 'dismissing that doesn\'t show it to everyone');
      s.decline(L[1]); ok(s.list(cat.id, P, false, day5 + 11) === 'ok', 'one that was taken out for good doesn\'t count');
      { // a database from before
        const was = go({ fresh: true }); sql('ALTER TABLE city DROP COLUMN shown'); const old = new CityStore(sql), at = (id: string) => sql('SELECT shown, created FROM city WHERE id = ?', id)[0];
        ok(old.gallery(null, { fresh: true }).cities.map((c) => c.name).sort().join() === was.split(',').sort().join() && at(L[0]).shown === at(L[0]).created && at(P).shown === null, 'cities from before keep their place'); }
      s.removeAll(cat.id, day5); for (const n of ['Later', 'Last']) s.remove(null, s.of(ann.id).find((c) => c.name === n)!.id, day5);
    }
    s.block(a1, day5); ok(seen() === '', 'with a block, all of them go');
    { // reported from three addresses, a city is hidden until someone has looked
      const id = put(bob, 'B2'), of = () => s.of(bob.id).find((c) => c.id === id)!, about = () => s.reports().find((r) => r.city === id), tell = (...who: string[]) => { for (const w of who) s.tell(id, 'bad', w, day5); return seen(); };
      ok(tell('x', 'x', 'x', 'x', 'y') === 'B2' && !about()!.doubted, 'one person can\'t hide a city, nor can two');
      ok(tell('z') === '' && of().doubted && !of().declined && !of().listed && !!about()!.doubted && !!s.get(id) && !sql('SELECT * FROM doubt').length, 'three do, until someone looks; the link works, and where the reports came from is forgotten');
      ok([true, false].every((on) => s.list(bob.id, id, on, day5) === 'not-found') && seen() === '' && of().doubted, 'its owner can\'t put it back, nor make it one with the link only');
      { const r = start(bob, id, day5); ok(r.ok && s.finish(bob.id, id, r.rev, false, 'B2', 9, true, day5) && s.rename(bob.id, id, 'B2') && seen() === '', 'nor does a newer file or name'); }
      s.settle(id); ok(seen() === 'B2' && !about() && tell('x', 'y', 'z') === 'B2' && about()!.n === 3, 'found harmless, it is back and stays');
      s.rename(bob.id, id, 'B2'); ok(tell('x', 'y', 'z') === 'B2', 'also under the same name'); s.settle(id);
      s.rename(bob.id, id, 'Bad'); ok(tell('x', 'y') === 'Bad' && tell('z') === '', 'another name can be doubted anew'); s.settle(id);
      ok(s.ask(bob, id, 'Which one?', ['a', 'b'].map((text) => ({ text })), 'x', day5) === 'ok' && tell('x', 'y') === 'Bad' && tell('z') === '', 'so can a new question'); s.settle(id);
      { const r = start(bob, id, day5); ok(r.ok && s.finish(bob.id, id, r.rev, false, 'Bad', 9, true, day5) && tell('x', 'y', 'z') === '', 'so can another file'); }
      ok(s.decline(id) && of().declined && !of().doubted && !about(), 'or it is kept out, and its reports are dealt with'); s.settle(id); ok(seen() === '' && of().declined, 'for good');
      const b3 = put(bob, 'B3'); s.tell(b3, 'bad', 'q', day5); ok(sql('SELECT * FROM doubt').length === 1, 'counted'); s.removeAll(bob.id, day5); ok(!sql('SELECT * FROM doubt').length && !s.gallery(null).cities.length, 'nothing of it stays with the account gone');
    }
    {
      const kim = person('f1', '김시장', day5), lee = person('f2', 'Lee_Mayor', day5), hit = (q: string) => s.gallery(null, { q }).cities.map((c) => c.name).join(), of = (by: string) => s.gallery(null, { by });
      const k1 = put(kim, '서랑시'), k2 = put(kim, 'Горный Город'), l1 = put(lee, 'New Harbor'); put(lee, 'Hidden Harbor', false);
      ok(hit('harbor') === 'New Harbor' && hit('ГОРОД') === 'Горный Город' && hit('서랑') === '서랑시' && hit('김시') === 'Горный Город,서랑시' && hit('lee new') === 'New Harbor' && hit('ｎｅｗ') === 'New Harbor' && hit('zzz') === '' && hit('%') === '', 'found by city or mayor, every word, in any letter case and script; not one that isn\'t listed');
      sql('UPDATE city SET population = 1000 WHERE id = ?', k1); s.like(lee.id, k1, true, 'net', day5);
      ok(of('김시장').cities.map((c) => c.id).join() === [k2, k1].join() && JSON.stringify(of('김시장').mayor) === JSON.stringify({ name: '김시장', cities: 2, population: null, likes: 1, early: s.get(k1)!.early, helper: false }), 'a mayor\'s cities and likes; no population while one of them is unknown');
      sql('UPDATE city SET population = 500 WHERE id = ?', k2); ok(of('김시장').mayor!.population === 1500 && of('Lee_Mayor').mayor!.cities === 1 && of('Lee_Mayor').cities[0].id === l1 && !JSON.stringify(of('김시장')).includes(kim.id), 'added up; only what is listed counts; no account ids');
      s.decline(l1); ok(of('Lee_Mayor').mayor === null && of('Nobody').mayor === null && !('mayor' in s.gallery(null)), 'someone without a city there is like nobody');
      for (let i = 0; i < 8; i++) put(kim, `K${i}`, true, day5 + (i < 4 ? 0 : 2 * 86_400_000)); for (let i = 0; i < 6; i++) put(lee, `K-lee ${i}`, true, day5 + 4 * 86_400_000);
      const a = s.gallery(null, { q: 'k' }), b = s.gallery(a.more, { q: 'k' }); ok(a.cities.length === CITY.page && a.cities.length + b.cities.length === 14 && b.more === null && new Set([...a.cities, ...b.cities].map((c) => c.id)).size === 14, 'a search goes on page after page');
      s.removeAll(kim.id, day5); s.removeAll(lee.id, day5); sql('DELETE FROM sent');
    }
    const many = person('g3', 'Many', day5), names: string[] = []; for (let i = 0; i < 15; i++) put(many, `M${i}`, true, day5 + (i < 8 ? 0 : 2 * 86_400_000));
    for (let p = s.gallery(null); ; p = s.gallery(p.more)) { names.push(...p.cities.map((c) => c.name)); if (p.more === null) break; }
    ok(names.join() === Array.from({ length: 15 }, (_, i) => `M${14 - i}`).join() && s.gallery(null).cities.length === CITY.page, 'page after page, each city once');
    { // the gallery's order: where something happened last. Not for what a mayor says under their own city
      const guest = person('g6', 'Guest', day5), [m0, m1, m2] = ['M0', 'M1', 'M2'].map((n) => s.of(many.id).find((c) => c.name === n)!.id), later = day5 + 3 * 86_400_000, top = (find = {}) => s.gallery(null, find).cities.slice(0, 2).map((c) => c.name).join();
      const say = (who: { id: string }, city: string, text: string, at: number, note = false) => ok(s.talk.say(who.id, 'go' + who.id, city, text, note ? [{ name: 'A', x: 1, z: 1 }] : undefined, note, 'net-order', at) === 'ok', 'said');
      say(many, m0, 'Mine', later); say(many, m0, '📍A', later, true); ok(top() === 'M14,M13' && s.get(m0)!.last === null, 'a mayor\'s own comment or note doesn\'t bring a city up');
      say(guest, m0, 'Nice "harbour"', later + 1); ok(top() === 'M0,M14' && JSON.stringify(s.get(m0)!.last) === '{"by":"Guest","text":"Nice \\"harbour\\""}' && !JSON.stringify(s.gallery(null)).includes(guest.id), 'somebody else\'s does, and stands on the card');
      { const r = start(many, m1, later + 2); ok(r.ok && s.finish(many.id, m1, r.rev, false, 'M1', 9, true, later + 2) && top() === 'M1,M0', 'so does a newer file'); }
      ok(top({ fresh: true }) === 'M14,M13' && top({ by: 'Many' }) === 'M14,M13' && top({ q: 'm' }) === 'M1,M0' && top({ q: 'm', fresh: true }) === 'M14,M13', 'the newest first when asked, and on a mayor\'s page; a search has both orders');
      const p1 = s.gallery(null), p2 = s.gallery(p1.more); ok(new Set([...p1.cities, ...p2.cities].map((c) => c.id)).size === 15 && p2.more === null, 'page after page, each city once, in this order too');
      say(guest, m2, 'Bye', later + 3); const id = s.talk.read(m2, null, null)!.comments[0].id; ok(top() === 'M2,M1' && s.talk.unsay(null, id) && top() === 'M1,M0' && s.get(m2)!.last === null, 'a comment that is deleted takes it back');
      s.setTalk(many.id, m0, false); ok(top() === 'M1,M14' && s.get(m0)!.last === null, 'nor do comments count that are switched off'); s.removeAll(guest.id, later);
    }
    { // the list of the cities somebody likes
      const fan = person('g4', 'Fan', day5), other = person('g5', 'Other', day5), all = s.of(many.id).map((c) => c.id).sort(), names = () => { const out: string[] = []; for (let p = s.liked(fan.id, 0); ; p = s.liked(fan.id, p.more)) { out.push(...p.cities.map((c) => c.id)); if (p.more === null) return out; } };
      all.forEach((id, i) => s.like(fan.id, id, true, 'net', day5 + i)); s.like(other.id, all[0], true, 'net', day5 + 99);
      ok(names().join() === [...all].reverse().join() && s.liked(fan.id, 0).cities.length === CITY.page && s.liked(other.id, 0).cities.length === 1 && s.liked(fan.id, CITY.page).cities.at(-1)!.likes === 2, 'the one liked last is first, page after page; everyone has their own');
      s.like(fan.id, all[14], false, 'net', day5); s.remove(many.id, all[13], day5); s.decline(all[12]); ok(names()[0] === all[12] && names().length === 13, 'a like taken back or a city deleted is gone from it; one out of the gallery stays');
      s.removeAll(fan.id, day5); ok(!s.liked(fan.id, 0).cities.length, 'with the account goes its list');
    }
    s.removeAll(many.id, day5);
  }
  {
    const day6 = day3 + 60 * 86_400_000, ann = person('t1', 'Anna', day6), bob = person('t2', 'Bobby', day6), cat = person('t3', 'Cate', day6), shy = person('t4', null, day6);
    const put = (who: typeof ann) => { const r = start(who, null, day6); if (!r.ok) throw new Error(r.error); s.finish(who.id, r.id, r.rev, true, 'Talk', 9, true, day6, { listed: true, buildings: null, population: null }); return r.id; };
    const id = put(ann), other = put(ann), read = (who: typeof ann | null, city = id) => s.talk.read(city, who?.id ?? null, null)!, say = (who: typeof ann, text: unknown, at = day6, client = who.id, city = id, places?: unknown, note = false) => s.say(who, city, text, places, note, client, at);
    ok(s.like(bob.id, id, true, 'net', day6) === 'ok' && s.like(bob.id, id, true, 'net', day6) === 'ok' && s.like(shy.id, id, true, 'net', day6) === 'ok' && read(bob).likes === 2 && read(bob).liked && !read(cat).liked && !read(null).liked && s.get(id)!.likes === 2, 'one like for each person, a nickname isn\'t needed');
    ok(s.like(bob.id, id, false, 'net', day6) === 'ok' && read(bob).likes === 1 && !read(bob).liked && s.like(bob.id, newId(), true, 'net', day6) === 'not-found', 'taken back; none for a city that isn\'t there');
    ok(say(bob, ' Nice\u202e metro \r\n\n\n\nreally ') === 'ok' && read(null).comments[0].text === 'Nice metro\n\nreally' && read(null).comments[0].by === 'Bobby' && s.get(id)!.comments === 1, 'a comment, tidied up');
    ok(say(shy, 'x') === 'no-name' && say(bob, ' \n ') === 'invalid' && say(bob, 5) === 'invalid' && say(bob, 'x'.repeat(TALK.text + 1)) === 'invalid' && say(bob, 'x', day6, 'c', newId()) === 'not-found', 'not without a nickname or a text, nor too long, nor nowhere');
    {
      const at = (places: unknown, text = 'See 📍Main St and 📍서랑역에서') => { const r = say(bob, text, day6, 'p', id, places); const c = read(null).comments[0]; if (r === 'ok') s.talk.unsay(bob.id, c.id); return r === 'ok' ? c.places : r; };
      const st = { name: 'Main St', x: -120, z: 8640 };
      ok(JSON.stringify(at([st, { name: '서랑역', x: 1, z: 2, more: 'x' }, { name: 'Gone', x: 1, z: 2 }, { ...st, x: 5 }])) === JSON.stringify([st, { name: '서랑역', x: 1, z: 2 }]) && !(at(undefined) as unknown[]).length && !(at([]) as unknown[]).length, 'the places a text names stay with it, once each and nothing else');
      const pins = [{ name: 'Pin', x: 1, z: 1 }, { name: 'Pin (2)', x: 900, z: 1 }];
      ok(JSON.stringify(at(pins, 'See 📍Pin (2)')) === JSON.stringify([pins[1]]) && (at(pins, '📍Pin and 📍Pin (2)') as unknown[]).length === 2, 'a name that begins another one is not named by it');
      for (const bad of ['x', {}, null, [null], [{ ...st, x: '1' }], [{ ...st, x: 0.5 }], [{ ...st, z: 1e9 }], [{ x: 1, z: 1 }], [{ ...st, name: 'a\nb' }], [{ ...st, name: 'a'.repeat(81) }], Array(11).fill(st)]) ok(at(bad) === 'invalid', `no place: ${JSON.stringify(bad).slice(0, 60)}`);
      const line = [[0, 0], [-500, 40], [8640, -8640]], drawn = (l: unknown) => at([{ ...st, line: l }]);
      ok(JSON.stringify(drawn(line)) === JSON.stringify([{ ...st, line }]) && Array.isArray(drawn(Array(TALK.corners).fill([1, 1]))), 'a line drawn on the map stays with its place');
      for (const bad of ['x', {}, null, [], [[0, 0]], [[0, 0], [1]], [[0, 0], [1, 2, 3]], [[0, 0], [1, '2']], [[0, 0], [0.5, 1]], [[0, 0], [1e9, 1]], [[0, 0], null], Array(TALK.corners + 1).fill([1, 1])]) ok(drawn(bad) === 'invalid', `no line: ${JSON.stringify(bad).slice(0, 60)}`);
      const live = (who: typeof bob, name: string, x: number, more = {}, note = false) => { const r = say(who, `📍${name} please`, day6, 'p', id, [{ name, x, z: 5, home: true, ...more }], note); return r === 'ok' ? (note ? read(null).notes : read(null).comments)[0].id : r; }, homes = () => read(null).homes.map((h) => `${h.by}:${h.name}:${h.x}`).join();
      const one = live(bob, 'Main St', 1) as number, two = live(ann, 'Quay 1', 2) as number;
      ok(homes() === 'Anna:Quay 1:2,Bobby:Main St:1' && read(null).homes[1].id === one && read(null).comments[0].places[0].home === true, 'where people would like to live, the newest first');
      const moved = live(bob, 'Quay 1', 2) as number;
      ok(homes() === 'Bobby:Quay 1:2,Anna:Quay 1:2', 'one home for each person: another one is a move');
      const sly = say(ann, '📍a"home":true', day6, 'p', id, [{ name: 'a"home":true', x: 9, z: 9 }]), slyId = read(null).comments[0].id;
      ok(sly === 'ok' && homes() === 'Bobby:Quay 1:2,Anna:Quay 1:2', 'a name that looks like the mark is no home');
      s.talk.unsay(bob.id, moved); ok(homes() === 'Anna:Quay 1:2,Bobby:Main St:1', 'the home goes with its comment, and the one before counts again');
      s.setTalk(ann.id, id, false); ok(!read(null).homes.length, 'none with the comments off'); s.setTalk(ann.id, id, true);
      const noted = live(ann, 'Pier', 3, {}, true) as number; ok(typeof noted === 'number' && homes() === 'Anna:Quay 1:2,Bobby:Main St:1', 'a note is no home');
      for (const bad of [{ home: 1 }, { home: false }, { home: 'x' }, { line }]) ok(live(bob, 'Main St', 1, bad) === 'invalid', `no home: ${JSON.stringify(bad)}`);
      ok(say(bob, '📍A 📍B', day6, 'p', id, [{ name: 'A', x: 1, z: 1, home: true }, { name: 'B', x: 2, z: 2, home: true }]) === 'invalid', 'nor two at once');
      for (const [who, c] of [[bob, one], [ann, two], [ann, slyId], [ann, noted]] as const) s.talk.unsay(who.id, c);
      ok(homes() === '', 'all moved out');
    }
    {
      const st = [{ name: 'Old Town', x: 1, z: 2 }], note = (who: typeof ann, places: unknown = st) => say(who, 'Built first: 📍Old Town', day6, 'n', other, places, true), all = () => s.talk.read(other, null, null)!;
      ok(note(ann) === 'ok' && note(bob) === 'invalid' && note(ann, []) === 'invalid' && all().notes.length === 1 && all().notes[0].host && !all().comments.length && !all().n && !s.get(other)!.comments, 'a note on the map: only from whoever shared the city, with a place, and not among the comments');
      s.setTalk(ann.id, other, false); ok(all().notes.length === 1 && note(ann) === 'ok' && all().notes.length === 2 && say(ann, 'x', day6, 'n', other) === 'off' && !s.talk.read(other, null, 9e9)!.notes.length, 'notes stay with the comments off, and are on the first page'); s.setTalk(ann.id, other, true);
      let more = 0; const eve = person('t5', 'Eve', day6), hers = put(eve); for (let i = 0; i < TALK.notes + 3; i++) more += +(say(eve, 'x 📍Old Town', day6, 'e', hers, st, true) === 'ok');
      ok(more === TALK.notes && s.talk.unsay(eve.id, s.talk.read(hers, null, null)!.notes[0].id) && say(eve, 'x 📍Old Town', day6, 'e', hers, st, true) === 'ok', 'so many notes for a city, and room again when one goes');
      s.removeAll(eve.id, day6); for (const c of all().notes) s.talk.unsay(ann.id, c.id);
    }
    {
      const first = read(null).comments[0].id, re = (who: typeof ann, to: unknown, text = 're', where = id, note = false) => s.say(who, where, text, undefined, note, who.id, day6, to as number), top = (who: typeof ann | null = null) => read(who).comments[0];
      ok(re(ann, first, 'one') === 'ok' && re(cat, top().replies![0].id, 'two') === 'ok' && top().replies!.map((c) => c.text).join() === 'one,two' && read(null).comments.length === 1 && read(null).n === 3 && s.get(id)!.comments === 3 && top().replies![0].host, 'answers stand under their comment, the oldest first, and count');
      ok(re(cat, 9e9) === 'not-found' && re(cat, first, 're', other) === 'not-found' && re(ann, first, 're 📍x', id, true) === 'invalid', 'not under one that isn\'t there, or under another city, nor as a note');
      const [one, two] = top().replies!.map((c) => c.id);
      ok(s.like(cat.id, first, true, 'net', day6) === 'ok' && s.like(cat.id, first, true, 'net', day6) === 'ok' && top().likes === 1 && top(cat).liked && !top().liked && !top().loved && s.like(cat.id, 9e9, true, 'net', day6) === 'not-found', 'one like for each person');
      ok(s.like(ann.id, first, true, 'net', day6) === 'ok' && top().loved && top().likes === 2 && s.like(ann.id, one, true, 'net', day6) === 'ok' && !top().replies![0].loved && s.like(ann.id, first, false, 'net', day6) === 'ok' && !top().loved, 'a like from whoever shared the city shows as theirs, but not on their own');
      s.talk.report(two, 'x', day6); s.like(bob.id, two, true, 'net', day6); ok(s.talk.unsay(cat.id, two) && !s.talk.reported() && sql('SELECT * FROM comment_liked WHERE comment = ?', two).length === 0 && top().replies!.length === 1, 'an answer goes with its likes and reports');
      let more = 0; const eve = person('t6', 'Evelyn', day6), fay = person('t7', 'Faye', day6); for (let i = 0; i < 30; i++) more += +(re(eve, first) === 'ok') + +(re(fay, first) === 'ok');
      ok(more === TALK.replies - 1 && re(cat, first) === 'full', 'so many answers to a comment'); s.like(eve.id, first, true, 'net', day6); s.removeAll(eve.id, day6); s.removeAll(fay.id, day6); ok(top().replies!.length === 1 && top().likes === 1, 'with an account go its answers and likes');
      s.setTalk(ann.id, id, false); ok(s.like(cat.id, first, true, 'net', day6) === 'not-found', 'none while the comments are off'); s.setTalk(ann.id, id, true);
      re(ann, first); s.talk.unsay(bob.id, first); ok(!sql('SELECT * FROM comment WHERE city = ?', id).length && !sql('SELECT * FROM comment_liked').length, 'with a comment go its answers'); say(bob, 'Nice metro'); sql('DELETE FROM said');
    }
    {
      const day8 = day6 + 86_400_000, who = (n: string, name: string) => person(n, name, day8), mia = who('n1', 'Mia'), ned = who('n2', 'Ned'), ola = who('n3', 'Ola');
      const put8 = (w: typeof mia) => { const r = start(w, null, day8); if (!r.ok) throw new Error(r.error); s.finish(w.id, r.id, r.rev, true, 'Newtown', 9, true, day8, { listed: true, buildings: null, population: null }); return r.id; };
      const c = put8(mia), told = (w: typeof mia) => s.talk.news(w.id).map((x) => x.kind + (x.by ? ':' + x.by : '') + (x.n ?? '')).join(), fresh = (w: typeof mia) => s.talk.news(w.id).filter((x) => x.fresh).length;
      const say8 = (w: typeof mia, text: string, at: number, to?: number, note = false) => { ok(s.say(w, c, text, note ? [{ name: 'Old', x: 1, z: 1 }] : undefined, note, w.id, day8 + at, to ?? null) === 'ok', text); return Number(sql('SELECT MAX(id) AS n FROM comment')[0].n); };
      const first = say8(ned, 'hello', 1); say8(mia, 'hi', 2, first); say8(mia, '📍Old', 3, undefined, true);
      ok(told(mia) === 'comment:Ned' && told(ned) === 'reply:Mia' && told(ola) === '', 'told of comments on one\'s city and of answers, not of one\'s own or of a note');
      const late = say8(ola, 'me too', 4, first); say8(ned, 'thanks', 5, first);
      ok(told(ola) === 'reply:Ned' && told(ned) === 'reply:Ola,reply:Mia' && told(mia) === 'reply:Ned,reply:Ola,comment:Ned', 'whoever is in a conversation hears what comes after them, the newest first');
      s.like(ned.id, c, true, 'net', day8 + 6); s.like(ola.id, c, true, 'net', day8 + 7); s.like(mia.id, c, true, 'net', day8 + 8); s.like(ola.id, first, true, 'net', day8 + 9); s.like(mia.id, first, true, 'net', day8 + 10); s.like(ned.id, first, true, 'net', day8 + 11);
      ok(told(mia).startsWith('city-liked2,') && told(ned).startsWith('loved1,liked1,') && !JSON.stringify(s.talk.news(mia.id).slice(0, 1)).includes('Ola') && ![ned, ola, mia].some((x) => JSON.stringify(s.talk.news(mia.id)).includes(x.id)), 'likes as a number, without who, the mayor\'s apart; one\'s own don\'t count; no account ids');
      const n = fresh(ned); ok(n === 4 && s.talk.look(ned.id, day8 + 20).filter((x) => x.fresh).length === n && !fresh(ned) && told(ned).startsWith('loved1') && fresh(mia) === 4, 'new until the reader has looked, then still there');
      { // what a mail would say
        const J = JSON.stringify, since = (w: typeof mia, at: number) => J(s.talk.since(w.id, day8 + at));
        ok(since(mia, 0) === J({ comments: '3', likes: 2, votes: 0, updates: 0, city: 'Newtown' }) && since(mia, 5) === J({ comments: '0', likes: 2, votes: 0, updates: 0, city: 'Newtown' }) && since(mia, 7) === 'null', 'how many comments and likes since then, on one\'s own city');
        ok(since(ned, 3) === J({ comments: '1', likes: 2, votes: 0, updates: 0, city: null }) && since(ola, 5) === 'null', 'somebody else\'s city isn\'t named');
        const two = put8(mia); s.like(ned.id, two, true, 'net', day8 + 8); ok(since(mia, 5) === J({ comments: '0', likes: 3, votes: 0, updates: 0, city: null }), 'nor one of several'); s.remove(mia.id, two, day8);
        a.mail('sn1', 'mia@x.y', 'ko', day8 - 10); const w = (at = 100) => a.waiting(day8 + at, 50).map((x) => x.id + x.since).join();
        ok(w() === `${mia.id}${day8 - 10}` && a.mailOf(ned.id) === null, 'only who asked, from then on'); ok(a.claim(mia.id, day8 + 60, 9) && w() === '', 'no two mails close together'); a.unclaim(mia.id, day8 + 59, 1); ok(w() === '', 'only what was claimed is given back'); a.unclaim(mia.id, day8 + 60, day8 + 30); ok(w() === '' && w(110) === `${mia.id}${day8 + 30}`, 'after a mail only what is newer');
        ok(a.claim(mia.id, day8 + 110, 9), 'again'); a.unclaim(mia.id, day8 + 110, day8 + 30, false); ok(w(110) === `${mia.id}${day8 + 30}`, 'whoever hits the day\'s limit keeps their place');
        s.talk.look(mia.id, day8 + 40); ok(w(110) === `${mia.id}${day8 + 40}`, 'nor what was seen on the site'); sql('UPDATE account SET seen = 0 WHERE id = ?', mia.id); a.unmail('id', mia.id); ok(w(110) === '' && !J(sql('SELECT * FROM account')).includes('mia@x.y'), 'off');
      }
      say8(ola, 'again', 21, first); ok(fresh(ned) === 1 && s.talk.news(ned.id)[0].text === 'again', 'what comes later is new');
      s.like(mia.id, first, false, 'net', day8 + 22); s.talk.unsay(ola.id, late); ok(!told(ned).includes('loved') && !s.talk.news(ned.id).some((x) => x.comment === late), 'taken back or deleted, it is gone from here');
      { // a newer file for a city somebody likes
        const update = (at: number) => { const r = start(mia, c, day8 + at); if (!r.ok) throw new Error(r.error); ok(s.finish(mia.id, c, r.rev, false, 'Newtown', 9, true, day8 + at), 'updated'); }, of = (w: typeof mia) => s.talk.news(w.id).filter((x) => x.kind === 'updated').map((x) => `${x.name}@${x.at - day8}${x.fresh ? '!' : ''}`).join();
        ok(of(ned) === '', 'none before'); update(23); ok(of(ned) === 'Newtown@23!' && of(ola) === 'Newtown@23!' && of(mia) === '', 'whoever likes a city hears of its newer map, its mayor doesn\'t');
        ok(JSON.stringify(s.talk.since(ned.id, day8 + 22)) === JSON.stringify({ comments: '0', likes: 0, votes: 0, updates: 1, city: null }) && s.talk.since(ned.id, day8 + 23) === null, 'and in a mail, without its name');
        update(24); ok(of(ned) === 'Newtown@24!', 'once, with the last one'); s.like(ned.id, c, false, 'net', day8 + 25); ok(of(ned) === '', 'not without the like'); s.like(ned.id, c, true, 'net', day8 + 26); ok(of(ned) === '', 'nor what was there before it');
        sql('UPDATE city SET listed = -2 WHERE id = ?', c); ok(of(ola) === '' && s.talk.since(ola.id, day8 + 23) === null, 'nor of one that is hidden'); sql('UPDATE city SET listed = 1 WHERE id = ?', c);
        sql('UPDATE liked SET at = 0, back = 0'); ok(of(ned) === 'Newtown@24!', 'a like from before times were kept counts from the start');
      }
      sql('UPDATE liked SET at = 0, back = 0'); ok(!told(mia).includes('city-liked'), 'a like from before times were kept is no news');
      s.setTalk(mia.id, c, false); ok(told(ned) === 'updated' && !told(mia).includes('comment'), 'nothing of comments that are switched off'); s.setTalk(mia.id, c, true);
      for (let i = 0; i < TALK.news + 5; i++) say8(ola, 'more', 30 + i); ok(s.talk.news(mia.id).length === TALK.news && s.talk.news(mia.id).every((x) => x.text === 'more'), 'the newest so many'); ok(s.talk.since(mia.id, day8 + 25)!.comments === `${TALK.news}+`, 'a mail counts no further either');
      const plan = (q: string, ...v: string[]) => sql('EXPLAIN QUERY PLAN ' + q, ...v).map((r) => r.detail).join(); ok(!/SCAN comment\b/.test(plan('SELECT id FROM comment WHERE parent IN (SELECT COALESCE(parent, id) FROM comment WHERE account = ?)', ned.id)), 'answers are found by an index');
      for (const w of [mia, ned, ola]) s.removeAll(w.id, day8); sql('DELETE FROM said');
    }
    say(ann, 'Thanks'); const [hers, his] = read(bob).comments;
    ok(hers.host && !hers.mine && his.mine && !his.host && !JSON.stringify(read(bob)).includes(bob.id) && !JSON.stringify(read(bob)).includes(ann.id), 'the newest first, whose it is, and no account ids');
    ok(!s.talk.unsay(cat.id, his.id) && !s.talk.unsay(bob.id, hers.id) && s.talk.unsay(bob.id, his.id) && read(null).n === 1, 'nobody deletes someone else\'s comment, everyone their own');
    say(bob, 'rude'); ok(s.talk.unsay(ann.id, read(null).comments[0].id) && read(null).n === 1, 'whoever shared the city deletes any');
    say(bob, 'rude'); ok(s.talk.unsay(null, read(null).comments[0].id) && read(null).n === 1, 'so does whoever runs the site');
    ok(!s.setTalk(bob.id, id, false) && s.setTalk(ann.id, id, false) && !read(ann).on && !read(ann).comments.length && !read(ann).n && !s.get(id)!.comments && say(bob, 'x') === 'off' && read(ann).likes === 1, 'switched off by the owner only: none shown, none taken');
    ok(s.setTalk(ann.id, id, true) && read(null).n === 1, 'they come back');
    for (let i = 0; i < 25; i++) say(cat, 'c' + i); const p1 = read(null), p2 = s.talk.read(id, null, p1.more)!;
    ok(p1.comments.length === TALK.page && p1.n === 26 && [...p1.comments, ...p2.comments].map((c) => c.text).join() === [...Array.from({ length: 25 }, (_, i) => 'c' + (24 - i)), 'Thanks'].join() && p2.more === null, 'page after page, each once');
    let more = 0; for (let i = 0; i < TALK.perAccountDay; i++) more += +(say(cat, 'd') === 'ok');
    ok(more === TALK.perAccountDay - 25 && say(cat, 'd') === 'today' && say(cat, 'd', day6 + 86_400_000) === 'ok', 'so many comments a day for one person');
    s.removeAll(cat.id, day6); a.remove('st3', day6); ok(read(null).n === 1, 'with an account go its comments');
    { const cat2 = person('t3', 'Cate', day6); for (let i = 0; i < TALK.perAccountDay; i++) say(cat2, 'e', day6 + 86_400_000); ok(say(cat2, 'e', day6 + 86_400_000) === 'today', 'a new account gives no new ones for the day'); s.removeAll(cat2.id, day6); }
    { const d7 = day6 + 9 * 86_400_000; let same = 0, all = 0; for (let i = 0; i < 3; i++) { const u = person(`u${i}`, `U${i}`, d7); for (let k = 0; k < TALK.perAccountDay; k++) same += +(say(u, 'f', d7, 'one address') === 'ok'); }
      ok(same === TALK.perClientDay, 'nor do many accounts at one address'); for (let i = 3; i < 45; i++) { const u = person(`u${i}`, `U${i}`, d7); for (let k = 0; k < TALK.perAccountDay; k++) all += +(say(u, 'g', d7) === 'ok'); }
      ok(same + all === TALK.perDay && say(bob, 'x', d7) === 'busy', 'so many comments a day in all'); for (let i = 0; i < 45; i++) { const u = a.who(`su${i}`, d7); if (u) s.removeAll(u.id, d7); }
      ok(read(null).n === 1 && s.nextDue() !== null, 'gone again'); s.forget(d7 + 86_400_000); ok(!sql('SELECT * FROM said').length, 'what is kept to count comments is cleared away after a day'); }
    say(bob, 'spam'); say(bob, 'spam', day6, 'b', other); const spam = read(null).comments[0].id; for (let i = 0; i < 30; i++) s.talk.report(spam, 'r' + i, day6 + i);
    const [r] = s.talk.reports(); ok(s.talk.reported() === 1 && r.comment === spam && r.text === 'spam' && r.by === 'Bobby' && r.city === id && r.n === TALK.reports && r.reasons.startsWith('r0\n') && r.reasons.endsWith('\nr29') && !s.talk.report(9e9, 'x', day6), 'comments are reported like cities');
    s.talk.settle(spam); ok(!s.talk.reports().length && read(null).n === 2, 'found harmless: it stays'); s.talk.report(spam, 'x', day6);
    ok(!s.block(spam, day6, bob.id) && !s.block(9e9, day6) && s.block(spam, day6) && read(null).n === 1 && !read(null, other).n && !s.talk.reported() && say(bob, 'x') === 'blocked' && s.like(bob.id, id, true, 'net', day6) === 'blocked' && !start(bob, null, day6).ok, 'someone blocked for a comment loses all of them and can\'t come back');
    s.like(ann.id, other, true, 'net', day6); say(ann, 'mine', day6, 'a', other); s.talk.report(read(null, other).comments[0].id, 'x', day6);
    ok(s.remove(ann.id, other, day6) && !sql('SELECT 1 FROM comment WHERE city = ?', other).length && !sql('SELECT 1 FROM liked WHERE city = ?', other).length && !s.talk.reported() && !s.talk.read(other, null, null), 'with a city go its likes, comments and reports');
    s.removeAll(ann.id, day6); s.removeAll(shy.id, day6); ok(['comment', 'liked', 'comment_liked', 'comment_report'].every((x) => !sql(`SELECT * FROM ${x}`).length), 'nothing is left over'); s.forget(Infinity);
  }
  s.gone(s.due(Infinity)); s.removeAll(full.id, t); a.remove('s4', day2);
  ok(!s.get(one) && !s.reports().length && s.due(t).length === CITY.perAccount, 'with an account go its cities, their files and what was said about them');
}

{
  ok(cutPeople('@Mina K @Mina, @Mina님 @Minamoto a@Mina @Bo.', ['Mina', 'Mina K', 'Bo.']).join('|') === '|@Mina K| |@Mina|, |@Mina|님 @Minamoto a@Mina |@Bo.|' && ['@Mina_2', '@Mina-K', '@Mina.K', '@Mina-김', '@Mina_', '@x'].every((s) => cutPeople(s, ['Mina']).length === 1) && ['@Mina.', '@Mina - hi', '@Mina... no'].every((s) => cutPeople(s, ['Mina']).length === 3) && cutPeople('@x', []).length === 1, 'people of the conversation are found after an @, whole names only');
  const hand = (text: string, places: string[] = []) => { const r = byHand(text, places.map((name) => ({ name })), ['Park', 'Park Avenue', 'Fort Charlotte', '서랑역', 'Pin']); return [r.text, r.found.join(), r.lost.join()].join('|'); };
  ok(hand('📍Fort Charlotte') === '📍Fort Charlotte|Fort Charlotte|' && hand('Go: 📍 park avenue, 📍서랑역에서') === 'Go: 📍Park Avenue, 📍서랑역에서|Park Avenue,서랑역|', 'a place written by hand is found, in any letter case');
  ok(hand('📍Parking') === '📍Parking||Parking' && hand('📍My house, nice\n📍') === '📍My house, nice\n📍||My house' && hand('📍Pin (2) 📍Park', ['Pin (2)']) === '📍Pin (2) 📍Park|Park|' && hand('no places') === 'no places||', 'and one that isn\'t there is told');
  const flood = 'a' + '\u0301'.repeat(50);
  ok(commentText('👍🏽 1️⃣ ก็ดี') === '👍🏽 1️⃣ ก็ดี'.normalize('NFC') && commentText(flood)!.length <= 6 && commentText('\u200b\u0301') === null && commentText('a\tb\u0000c') === 'a b c' && [...commentText('🏙'.repeat(TALK.text))!].length === TALK.text, 'emoji and other scripts stay, piles of marks and hidden characters don\'t');
  ok(['👨‍👩‍👧 🏳️‍🌈', 'می‌خواهم', 'क्‍ष'].every((x) => commentText(x) === x.normalize('NFC')) && commentText('a \u200d\u200d b\u200c') === 'a  b' && ['\u3164', '\u2800\n\u2800', '\u115f\u200d'].every((x) => commentText(x) === null), 'joiners stay where they join something; what looks empty is empty');
  ok(commentText(Array(250).fill('x').join('\n'))!.split('\n').length === TALK.lines && commentText('a\nb\nc') === 'a\nb\nc', 'a comment isn\'t a tower of lines');
}
{
  // the badges of mayors. A database from before them: numbers go by who shared first, not by who signed up first
  const sql = sqlOf(new DatabaseSync(':memory:')), a = new AccountStore(sql), person = (g: string) => { a.signIn(g, 's' + g, 1); a.rename('s' + g, 'P' + g, 1, true); return a.who('s' + g, 1)!; };
  let s = new CityStore(sql); const share = (who: { id: string; name: string | null }) => { const r = s.start(who, null, who.id, 1); return r.ok && s.finish(who.id, r.id, r.rev, true, 'C', 1, false, 1) ? r.id : ''; };
  const p = Array.from({ length: CITY.early + 3 }, (_, i) => person(String(i))), first = share(p[2]), second = share(p[1]); share(p[2]);
  sql('UPDATE account SET early = NULL'); sql('DELETE FROM early'); s = new CityStore(sql); s = new CityStore(sql);
  ok(s.get(first)!.early === 1 && s.get(second)!.early === 2 && sql('SELECT COUNT(*) AS n FROM account WHERE early IS NOT NULL')[0].n === 2, 'numbers for those who had shared, once');
  s.removeAll(p[2].id, 1); const back = share(p[2]); ok(s.get(back)!.early === 1, 'a number stays when the cities go');
  const again = Array.from({ length: 5 }, (_, i) => { a.signIn('again', 'sa' + i, 1); a.rename('sa' + i, 'Again' + i, 1, true); const me = a.who('sa' + i, 1)!, n = s.get(share(me))!.early; s.removeAll(me.id, 1); a.remove('sa' + i, 1); return n; });
  ok(again.join() === '3,3,3,3,3', 'signing up again and again uses up no numbers');
  sql('DELETE FROM sent'); const ids = p.slice(3).map((x) => share(x)); // the limits aren't what this is about: under 200
  ok(s.get(ids[97])!.early === 100 && s.get(ids[98])!.early === null && s.get(ids[99])!.early === null && s.get(share(p[0]))!.early === null, 'a hundred numbers, no more');
  s.removeAll(p[100].id, 1); a.remove('s100', 1); s = new CityStore(sql); ok(s.get(ids[98])!.early === null && !sql('SELECT 1 FROM account WHERE early = 100').length, 'once all are given, a deleted account\'s number goes to nobody');
  sql('UPDATE city SET listed = 1'); ok(s.helper('P1', true) && s.get(second)!.helper && s.mayor('P1')!.helper && !s.get(back)!.helper && !s.helper('Nobody', true) && s.helper('P1', false) && !s.get(second)!.helper, 'a contributor\'s badge is given and taken back');
}

{
  // polls
  const sql = sqlOf(new DatabaseSync(':memory:')), a = new AccountStore(sql), s = new CityStore(sql), J = JSON.stringify;
  const person = (g: string, name: string | null = 'P' + g) => { a.signIn(g, 's' + g, 1); if (name) a.rename('s' + g, name, 1, true); return a.who('s' + g, 1)!; };
  const ann = person('1'), bob = person('2'), cat = person('3', null), eve = person('4');
  const put = (who: typeof ann) => { const r = s.start(who, null, who.id, 1); if (!r.ok) throw new Error(r.error); s.finish(who.id, r.id, r.rev, true, 'C', 1, false, 1, { listed: true, buildings: null, population: null }); return r.id; };
  const id = put(ann), two = [{ text: ' Old\n Town ', x: 5, z: -7 }, { text: 'Harbour' }], ask = (who: typeof ann, q: unknown = 'Where next?', o: unknown = two, at = 10, where = id) => s.ask(who, where, q, o, who.id, at), of = (who: typeof ann | null) => s.talk.poll(id, who?.id ?? null)!;
  ok(ask(bob) === 'not-found' && ask(cat) === 'no-name' && !s.talk.poll(id, null) && !('poll' in s.talk.read(id, null, null)!) && s.get(id)!.poll === null, 'only whoever shared the city asks');
  for (const [q, o] of [['', two], ['x'.repeat(TALK.question + 1), two], [5, two], ['?!', two], ['q', two.slice(1)], ['q', [...two, ...two]], ['q', Array.from({ length: 5 }, (_, i) => ({ text: 'o' + i }))], ['q', 'ab'], ['q', [null, null]], ['q', [{ text: 'a' }, { text: ' a' }]], ['q', [{ text: 'a', x: 1 }, { text: 'b' }]], ['q', [{ text: 'a', x: 1.5, z: 1 }, { text: 'b' }]], ['q', [{ text: 'a', x: 1, z: 131_073 }, { text: 'b' }]], ['q', [{ text: 'x'.repeat(61) }, { text: 'b' }]]]) ok(ask(ann, q, o) === 'invalid', `no poll: ${J([q, o]).slice(0, 60)}`);
  ok(!sql('SELECT * FROM said').length && ask(ann, 'Where\n next\u202e?') === 'ok' && ask(ann) === 'full', 'one at a time, and it counts as something written');
  ok(J(of(null)) === J({ id: 10, question: 'Where next?', options: [{ text: 'Old Town', x: 5, z: -7 }, { text: 'Harbour' }], n: 0, mine: null, votes: null }) && s.gallery(null).cities[0].poll === 'Where next?' && J(s.talk.read(id, bob.id, 5)!.poll) === J(of(bob)), 'everyone sees it, the gallery its question');
  const vote = (who: typeof ann, o: number, at = 20, poll = 10) => s.vote(who.id, id, poll, o, 'net', at);
  ok(vote(bob, 1) === 'ok' && vote(cat, 1, 21) === 'ok' && vote(eve, 0, 22) === 'ok' && vote(ann, 0) === 'invalid' && [2, -1, 0.5].every((o) => vote(bob, o) === 'invalid') && vote(bob, 0, 20, 9) === 'not-found' && s.vote(bob.id, 'nothing', 10, 0, 'net', 20) === 'not-found', 'one vote each, none for whoever asks, none in another poll');
  ok(J(of(bob).votes) === '[1,2]' && of(bob).mine === 1 && of(null).votes === null && of(null).n === 3 && J(of(ann).votes) === '[1,2]' && of(ann).mine === null, 'whoever has voted sees how it stands, and whoever asks');
  const news = () => s.talk.news(ann.id).map((x) => `${x.kind}${x.n}@${x.at}:${x.text}`).join();
  ok(news() === 'voted3@22:Where next?' && !J(s.talk.news(ann.id)).includes('P2') && J(s.talk.since(ann.id, 20)) === J({ comments: '0', likes: 0, votes: 2, updates: 0, city: 'C' }) && !s.talk.news(bob.id).length, 'told of votes by their number, on the site and by mail');
  ok(vote(eve, 1, 99) === 'ok' && J(of(eve).votes) === '[0,3]' && news().includes('@22:') && s.talk.since(ann.id, 22) === null, 'a changed vote is no news');
  s.setTalk(ann.id, id, false); ok(!!s.talk.read(id, null, null)!.poll, 'it stays with the comments off');
  s.removeAll(cat.id, 100); ok(of(ann).n === 2, 'with an account goes its vote'); s.block(put(eve), 100); ok(of(ann).n === 1 && s.vote(eve.id, id, 10, 0, 'net', 101) === 'blocked' && ask(eve) === 'blocked', 'a block takes it too');
  ok(!s.talk.unask(bob.id, id) && s.talk.unask(ann.id, id) && !s.talk.unask(ann.id, id) && !sql('SELECT * FROM vote').length && !news(), 'taken away, its votes are gone');
  ok(ask(ann, 'Again?', two, 200) === 'ok' && vote(bob, 0, 201) === 'not-found' && vote(bob, 0, 201, 200) === 'ok' && s.talk.unask(null, id), 'a vote for the old one doesn\'t count for the next; whoever runs the site takes any away');
  let n = 2; for (; ask(ann, 'More?', two, 300) === 'ok'; n++) s.talk.unask(ann.id, id); ok(n === TALK.perAccountDay && ask(ann, 'More?', two, 300) === 'today', 'so many a day');
  ok(ask(ann, 'q', two, 300 + 86_400_000) === 'ok' && vote(bob, 0, 400, 300 + 86_400_000) === 'ok' && s.remove(ann.id, id, 1e9) && !sql('SELECT 1 FROM poll').length && !sql('SELECT 1 FROM vote').length, 'nothing is left of it when the city goes');
}

/** the header of a JPEG of that size, with something in front of it */
{ // likes and votes have a day's limit, a like is news once, and a liked city takes more reports
  const db = new DatabaseSync(':memory:'), sql = sqlOf(db), a = new AccountStore(sql), s = new CityStore(sql), DAY = 86_400_000, now = 100 * DAY;
  const person = (g: string) => { a.signIn(g, 's' + g, now); a.rename('s' + g, 'P' + g, now, true); return a.who('s' + g, now)!; };
  const put = (who: { id: string; name: string | null }) => { const r = s.start(who, null, who.id, now); if (!r.ok) throw new Error(r.error); s.finish(who.id, r.id, r.rev, true, 'C', 1, false, now, { listed: true, buildings: null, population: null }); return r.id; };
  const owner = person('own'), fan = person('fan'), id = put(owner), press = (who: string, on: boolean, at: number, client = who) => s.like(who, id, on, client, at), news = () => s.talk.news(owner.id).find((x) => x.kind === 'city-liked')?.at;
  press(fan.id, true, now + 5); press(fan.id, false, now + 6); press(fan.id, true, now + 3 * DAY); ok(news() === now + 5 && !sql('SELECT * FROM unliked').length, 'a like given again is no news');
  const d = now + 10 * DAY; let n = 0; press(fan.id, false, d);
  while (n < 1000 && press(fan.id, true, d) === 'ok') { n++; press(fan.id, false, d); }
  ok(n === TALK.pressesPerAccountDay && press(fan.id, false, d) === 'ok' && press(fan.id, true, d + DAY) === 'ok' && press(fan.id, true, d + DAY) === 'ok', 'so many likes a day, taking back is free, and tomorrow it goes on');
  const e = d + 5 * DAY; for (let i = 0; i < TALK.pressesPerClientDay; i++) s.talk.like('x' + i, 'g' + i, id, true, 'one-net', e);
  ok(s.talk.like('late', 'late', id, true, 'one-net', e) === 'today' && s.talk.like('late', 'late', id, true, 'two-net', e) === 'ok', 'many accounts behind one address too');
  s.forget(e + DAY); ok(!sql('SELECT * FROM pressed').length, 'counted for a day');
  for (let i = 0; i < CITY.hideAtMost - 1; i++) s.tell(id, 'x', 'r' + i, e); ok(s.get(id)!.listed, 'a few reports leave a popular city in the gallery'); s.tell(id, 'x', 'last', e); ok(!s.get(id)!.listed, 'more take it out');
  const quiet = put(owner); for (let i = 0; i < CITY.hideAt; i++) s.tell(quiet, 'x', 'q' + i, e); ok(!s.get(quiet)!.listed, 'one nobody likes goes at three');
  press(fan.id, false, e); s.removeAll(fan.id, e); ok(!sql('SELECT * FROM unliked WHERE account = ?', fan.id).length, 'nothing of it stays with the account gone');
}

const jpeg = (w: number, h: number, more = 0) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, ...new Array(20 + more).fill(0)]);
{
  // photos
  const sql = sqlOf(new DatabaseSync(':memory:')), a = new AccountStore(sql), s = new CityStore(sql), J = JSON.stringify, DAY = 86_400_000;
  const person = (g: string, name: string | null = 'P' + g) => { a.signIn(g, 's' + g, 1); if (name) a.rename('s' + g, name, 1, true); return a.who('s' + g, 1)!; };
  const ann = person('1'), bob = person('2');
  const put = (who: typeof ann) => { const r = s.start(who, null, who.id, 1); if (!r.ok) throw new Error(r.error); s.finish(who.id, r.id, r.rev, true, 'C', 1, true, 1, { listed: true, buildings: null, population: null }); return r.id; };
  const id = put(ann), other = put(ann), snap = (who: typeof ann, now = 10, city = id, client = who.id) => { const r = s.startPhoto(who, city, client, now); return r.ok ? s.finishPhoto(who.id, city, r.rev, 5, 1500, 800, now)! : r.error; };
  ok(J(jpegSize(jpeg(1568, 882))) === J({ h: 882, w: 1568 }) && [new Uint8Array(0), new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]), new TextEncoder().encode('<svg>'), jpeg(9, 9).slice(0, 12)].every((b) => jpegSize(b) === null), 'the size of a JPEG, and nothing of what is none');
  ok(snap(bob) === 'not-found' && snap(person('3', null)) === 'no-name' && s.photos.of(id, true).length === 0, 'only whoever shared the city');
  const one = snap(ann) as number, two = snap(ann) as number, all = () => s.photos.of(id, false);
  ok(all().map((p) => p.id).join() === `${one},${two}` && all()[0].w === 1500 && all()[0].place === null && !s.due(Infinity).length && !J(all()).includes(ann.id), 'the first one first');
  { const r = s.startPhoto(ann, id, 'a', 20); ok(r.ok && s.due(20 + 3_600_000).join() === r.rev && s.finishPhoto(ann.id, id, r.rev, 5, 1500, 800, 20 + 3_600_000) === null, 'one that was refused or never came leaves nothing'); s.gone(s.due(Infinity)); }
  const full = { text: ' The old\n harbour ', place: { name: ' Pier 4 ', x: 10, z: -20 }, cover: true };
  ok(s.photos.edit(ann.id, two, full) === 'ok' && J(all()[1]) === J({ id: two, rev: all()[1].rev, w: 1500, h: 800, text: 'The old harbour', place: { name: 'Pier 4', x: 10, z: -20 }, cover: true }) && s.get(id)!.cover === all()[1].rev && s.gallery(null).cities.find((c) => c.id === id)!.cover === all()[1].rev, 'text, place, and the city\'s picture');
  ok(s.photos.edit(ann.id, one, { text: '', place: null, cover: true }) === 'ok' && all().map((p) => p.cover).join() === 'true,false' && s.photos.edit(ann.id, one, { text: '', place: { name: '', x: 1, z: 1 }, cover: false }) === 'ok' && s.get(id)!.cover === null, 'one picture for a city, or none');
  for (const b of [{}, { ...full, text: 5 }, { ...full, text: 'x'.repeat(PHOTO.text + 1) }, { ...full, text: '?!' }, { ...full, cover: 1 }, { ...full, place: undefined }, { ...full, place: { name: 'a', x: 1.5, z: 1 } }, { ...full, place: { name: 'a', x: 1 } }, { ...full, place: { name: 5, x: 1, z: 1 } }, { ...full, place: { name: 'a', x: 1, z: 131_073 } }]) ok(s.photos.edit(ann.id, two, b) === 'invalid', `refused: ${J(b).slice(0, 60)}`);
  ok(s.photos.edit(bob.id, two, full) === 'not-found' && s.photos.edit(ann.id, 999, full) === 'not-found' && all()[1].text === 'The old harbour', 'nobody else\'s, and a refused change changes nothing');
  s.photos.edit(ann.id, two, full);
  const tell = (client: string, why = 'no') => s.tell({ photo: two }, why, client, 30);
  ok(tell('x') === 'ok' && tell('x') === 'ok' && all().length === 2 && s.photos.reported() === 1 && s.photos.reports()[0].n === 2 && s.photos.reports()[0].by === 'P1', 'reported by one person, however often, it stays');
  ok(tell('y') === 'ok' && all().map((p) => p.id).join() === `${one}` && s.photos.of(id, true)[1].hidden === true && s.get(id)!.cover === null && s.photos.reports()[0].hidden === 1, 'by a second one, only its mayor sees it');
  s.photos.settle(two); ok(all().length === 2 && !s.photos.reports().length && !!s.get(id)!.cover, 'found harmless, it is back');
  tell('z'); tell('w'); tell('v'); ok(all().length === 2 && s.photos.reports()[0].n === 3, 'and stays'); s.photos.edit(ann.id, two, { ...full, text: 'Something else' }); tell('z'); tell('w'); ok(all().length === 1, 'but not with another text');
  for (let i = 0; i < PHOTO.reports * 2; i++) s.photos.report(two, 'r' + i, 'c', 40); ok(s.photos.reports()[0].n === PHOTO.reports && s.photos.reports()[0].reasons.endsWith(`r${PHOTO.reports * 2 - 1}`), 'so many reports are kept');
  s.photos.report(999, 'x', 'c', 40); ok(sql('SELECT * FROM photo_report WHERE photo = 999').length === 0, 'none of what isn\'t there');
  const rev = s.photos.of(id, true)[1].rev;
  ok(!s.removePhoto(bob.id, two, 50) && s.removePhoto(ann.id, two, 50) && s.due(50).join() === rev && !sql('SELECT * FROM photo_report').length && !sql('SELECT * FROM photo_doubt').length && s.removePhoto(null, one, 50) && !s.removePhoto(null, one, 50), 'deleted by whoever shared it or whoever runs the site, with its file and reports'); s.gone(s.due(Infinity));
  let n = 0; while (typeof snap(ann, 60) === 'number') n++; ok(n === PHOTO.perCity && snap(ann, 60) === 'full' && snap(ann, 60, other) === n + 3, 'so many for a city');
  { // the last place is taken while another one is looked at
    for (const p of s.photos.of(other, true)) s.removePhoto(ann.id, p.id, 60); s.gone(s.due(Infinity)); const r = Array.from({ length: PHOTO.perCity + 1 }, () => s.startPhoto(ann, other, 'a', 60)); let kept = 0;
    for (const x of r) if (x.ok && s.finishPhoto(ann.id, other, x.rev, 5, 1500, 800, 61) !== null) kept++; ok(kept === PHOTO.perCity && s.due(Infinity).length === 1, 'also at the same time'); s.gone(s.due(Infinity)); }
  for (const p of s.photos.of(id, true)) s.removePhoto(ann.id, p.id, 70); s.gone(s.due(Infinity)); let more = 0, last: unknown; for (; typeof (last = snap(ann, 70)) === 'number'; more++) s.removePhoto(ann.id, last, 70);
  ok(last === 'today' && sql('SELECT * FROM snapped WHERE google = ?', '1').length === PHOTO.perAccountDay && typeof snap(ann, 70 + DAY) === 'number', 'so many a day, also of those that were deleted again');
  s.gone(s.due(Infinity)); ok(s.nextDue() !== null, 'what is kept to count them is cleared away'); s.forget(70 + 9 * DAY); ok(!sql('SELECT * FROM snapped').length, 'after a day');
  { let same = 0, all2 = 0; const at = 100 * DAY; for (let i = 0; i < 3; i++) { const u = person(`v${i}`), c = put(u); for (let k = 0; k < PHOTO.perAccountDay; k++) { const r = snap(u, at, c, 'one address'); if (typeof r === 'number') { same++; s.removePhoto(u.id, r, at); } } }
    ok(same === PHOTO.perClientDay, 'nor do many accounts at one address give more'); for (let i = 3; i < 20; i++) { const u = person(`v${i}`), c = put(u); for (let k = 0; k < PHOTO.perAccountDay; k++) { const r = snap(u, at, c); if (typeof r === 'number') { all2++; s.removePhoto(u.id, r, at); } } }
    ok(same + all2 === PHOTO.perDay && snap(bob, at, put(bob)) === 'busy', 'so many a day in all'); s.forget(at + DAY); s.gone(s.due(Infinity)); }
  const theirs = put(bob), bad = snap(bob, 200 * DAY, theirs) as number, half = s.startPhoto(bob, theirs, 'b', 200 * DAY);
  ok(!s.block({ photo: 999 }, 200 * DAY) && !s.block({ photo: bad }, 200 * DAY, bob.id) && s.block({ photo: bad }, 200 * DAY) && !s.get(theirs) && !s.photos.of(theirs, true).length && s.startPhoto(bob, id, 'b', 200 * DAY).ok === false && half.ok && s.finishPhoto(bob.id, theirs, half.rev, 5, 1500, 800, 200 * DAY) === null, 'someone blocked for a photo loses everything, and one on its way isn\'t kept');
  s.gone(s.due(Infinity)); s.removeAll(ann.id, 201 * DAY); ok(!sql('SELECT * FROM photo WHERE city = ? OR city = ?', id, other).length && s.due(201 * DAY).length === 2 + 1 + PHOTO.perCity, 'with an account go its photos and their files');

  const said = (city_game: unknown, bad: unknown) => ({ answers: { kind: { probabilities: { city_game } }, bad: { noul: bad } } });
  ok(judge(said(0.95, 0)) === 'ok' && judge(said(0.1, 0.05)) === 'ok' && judge(said(0.09, 0)) === 'not-game' && judge(said(0.95, 0.1)) === 'bad' && judge(said(0, 0.9)) === 'bad' && [null, {}, said('1', 0), said(1, undefined), { answers: {} }].every((x) => judge(x) === 'unchecked'), 'what is let through, and no answer lets nothing through');
}

console.log('requests');
registerHooks({ resolve: (s, x, next) => (s === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true } : next(s, x)) });
{
  // by names TypeScript doesn't follow: the worker has a type check of its own (npx tsc -p worker)
  const files = ['../worker/account', '../worker/city'];
  { const { default: site } = (await import('../worker/index' as string)) as any, to = async (u: string) => { const r = await site.fetch(new Request(u), { ASSETS: { fetch: async () => new Response('a file') } }); return r.headers.get('Location') ?? `${r.status}`; };
    ok((await to('https://skyline.codz.me/c/RC0LEVmypL?comment=5')) === 'https://skylinemap.app/c/RC0LEVmypL?comment=5' && (await to('https://skyline.codz.me/gallery?by=%EC%84%9C')) === 'https://skylinemap.app/gallery?by=%EC%84%9C'
      && (await to('https://skylinemap.app/gallery')) === '200' && (await to('https://skyline.codz.me/relay/other')) === '200'
      && (await to('https://skyline.codz.me/blog/cities-skylines-city-map')) === 'https://skylinemap.app/blog/cities-skylines-city-map' && (await to('https://skyline.codz.me/showcase')) === 'https://skylinemap.app/showcase'
      && (await to('https://skylinemap.app/blog/cities-skylines-city-map')) === '200' && (await to('https://skyline.codz.me/showcase/d-hero-960.webp')) === '200' && (await to('https://skyline.codz.me/')) === '200', 'pages at the old address go on to the new one, its start page and files stay'); }
  const [{ Accounts }, { city, cityLink, cityPage, galleryPage }] = await Promise.all(files.map((f) => import(f))) as [any, any];
  const r2 = new Map<string, Uint8Array>(); let r2Down = false, alarm = 0;
  const CITIES = { get: async (k: string) => (r2.has(k) ? { body: r2.get(k), size: r2.get(k)!.length } : null), put: async (k: string, v: Blob) => { if (r2Down) throw new Error('R2 is down'); r2.set(k, new Uint8Array(await v.arrayBuffer())); }, delete: async (ks: string[]) => { if (r2Down) throw new Error('R2 is down'); ks.forEach((k) => r2.delete(k)); } };
  const sql = sqlOf(new DatabaseSync(':memory:')), people = new AccountStore(sql), html = readFileSync('index.html', 'utf8'), base = 'http://localhost';
  const env: Record<string, unknown> = { GOOGLE_CLIENT_ID: 'x', CITIES, ACCOUNTS: { idFromName: () => '', get: () => store }, ASSETS: { fetch: async (r: Request) => (new URL(r.url).pathname === '/' ? new Response(html) : new Response('no such page', { status: 404 })) } };
  const restart = () => new Accounts({ storage: { sql: { exec: (q: string, ...v: []) => { const rows = sql(q, ...v); return { toArray: () => rows }; } }, setAlarm: async (t: number) => { alarm = t; } } }, env);
  const store = restart();
  const person = async (g: string, name?: string) => { const s = random(), k = await hash('session', s); people.signIn(g, k, Date.now()); if (name) people.rename(k, name, Date.now(), true); return { cookie: `__Host-session=${s}`, key: k, id: people.who(k, Date.now())!.id }; };
  const send = async (path: string, who?: { cookie: string }, init: { body?: BodyInit; origin?: string; method?: string; length?: string; site?: string; ip?: string } = {}, more: object = {}): Promise<Response> => {
    const body = init.body === undefined ? undefined : new Response(init.body), type = body?.headers.get('Content-Type'), bytes = body && new Uint8Array(await body.arrayBuffer()), url = new URL(base + path);
    const headers: Record<string, string> = { ...(who && { Cookie: who.cookie }), ...(init.origin !== '' && { Origin: init.origin ?? base }), ...(type && { 'Content-Type': type }), ...(bytes && { 'Content-Length': init.length ?? String(bytes.length) }), ...(init.site && { 'Sec-Fetch-Site': init.site }), ...(init.ip && { 'CF-Connecting-IP': init.ip }) };
    return (path.startsWith('/c/') ? cityLink : url.pathname === '/gallery' ? galleryPage : city)(new Request(url, { method: init.method ?? (bytes ? 'POST' : 'GET'), headers, body: bytes }), { ...env, ...more }, url);
  };
  const file = await packCity({ map: new Uint8Array(10) }), jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]);
  const form = (f: Record<string, string | Uint8Array | null> = {}) => { const d = new FormData(); for (const [k, v] of Object.entries({ name: 'Seorang', file, picture: jpg, gallery: '1', ...f })) if (v !== null) d.set(k, typeof v === 'string' ? v : new Blob([v as BlobPart])); return d; };
  const J = JSON.stringify, mina = await person('1', 'Mina'), joon = await person('2', 'Joon'), none = await person('3');

  const up = await send('/city/save', mina, { body: form() }), id = ((await up.clone().json()) as { id: string }).id;
  ok(up.status === 200 && CITY.id.test(id), 'a city is shared');
  const info = (await (await send(`/city/of/${id}`)).json()) as { rev: string; by: string; name: string };
  ok(info.by === 'Mina' && info.name === 'Seorang' && !J(info).includes(mina.id), 'anyone with the link sees its name and nickname, no account id');
  const f = await send(`/city/file/${info.rev}`), p = await send(`/city/picture/${info.rev}`);
  ok(Buffer.compare(new Uint8Array(await f.arrayBuffer()), file) === 0 && f.headers.get('Content-Type') === 'application/octet-stream' && /attachment/.test(f.headers.get('Content-Disposition')!), 'the file comes back, as a download only');
  ok(p.headers.get('Content-Type') === 'image/jpeg' && [f, p].every((r) => r.headers.get('X-Content-Type-Options') === 'nosniff' && /sandbox/.test(r.headers.get('Content-Security-Policy')!)), 'a file can never be a page of this address');

  for (const [what, r, status] of [
    ['signed out', await send('/city/save', undefined, { body: form() }), 401], ['no nickname', await send('/city/save', none, { body: form() }), 409], ['from another site', await send('/city/save', mina, { body: form(), origin: 'https://evil.example' }), 403], ['without saying from where', await send('/city/save', mina, { body: form(), origin: '' }), 403],
    ['no file', await send('/city/save', mina, { body: form({ file: null }) }), 400], ['a file as text', await send('/city/save', mina, { body: form({ file: 'SKYCITY' }) }), 400], ['a web page as the file', await send('/city/save', mina, { body: form({ file: new TextEncoder().encode('<script>') }) }), 400], ['a web page as the picture', await send('/city/save', mina, { body: form({ picture: new TextEncoder().encode('<svg onload=x>') }) }), 400],
    ['a page that still promises only people with the link see it', await send('/city/save', mina, { body: form({ gallery: null }) }), 409], ['no name', await send('/city/save', mina, { body: form({ name: ' ' }) }), 400], ['a file too large', await send('/city/save', mina, { body: form({ file: Buffer.concat([file, Buffer.alloc(CITY.file)]) }) }), 413], ['a picture too large', await send('/city/save', mina, { body: form({ picture: Buffer.concat([jpg, Buffer.alloc(CITY.picture)]) }) }), 413], ['a size that says too much', await send('/city/save', mina, { body: form(), length: '99999999' }), 413],
    ['a new file for someone else\'s city', await send('/city/save', joon, { body: form({ id }) }), 404], ['someone else\'s name', await send('/city/rename', joon, { body: J({ id, name: 'x' }) }), 404], ['deleting someone else\'s', await send('/city/delete', joon, { body: J({ id }) }), 404], ['settling reports', await send('/city/settle', joon, { body: J({ id }) }), 404],
    ['a made-up link', await send(`/city/of/${newId()}`), 404], ['a made-up file', await send(`/city/file/${newRev()}`), 404], ['a path in a file name', await send('/city/file/..%2Fpicture'), 404], ['deleting by link', await send('/city/delete', mina), 405], ['nothing', await send('/city/nothing'), 404], ['a built-in name', await send('/city/constructor'), 404],
    ['giving oneself a badge', await send('/city/helper', mina, { body: J({ name: 'Mina', on: true }) }), 404], ['a badge, signed out', await send('/city/helper', undefined, { body: J({ name: 'Mina', on: true }) }), 401], ['a badge from another site', await send('/city/helper', mina, { body: J({ name: 'Mina', on: true }), origin: 'https://evil.example' }), 403],
    ['blocking someone', await send('/city/block', joon, { body: J({ id }) }), 404], ['blocking, signed out', await send('/city/block', undefined, { body: J({ id }) }), 401],
    ['the file as a download link elsewhere', await send(`/city/file/${info.rev}`, undefined, { site: 'cross-site' }), 403], ['the file\'s address opened by itself', await send(`/city/file/${info.rev}`, undefined, { site: 'none' }), 403], ['the file, asked for by the map', await send(`/city/file/${info.rev}`, undefined, { site: 'same-origin' }), 200], ['a picture on a page elsewhere', await send(`/city/picture/${info.rev}`, undefined, { site: 'cross-site' }), 403], ['a picture for a link\'s preview', await send(`/city/picture/${info.rev}`), 200],
    ['a flood from many addresses of one network', await send(`/city/of/${id}`, undefined, { ip: '2001:db8:7:1::1' }, { NETWORK_LIMIT: { limit: async ({ key }: { key: string }) => ({ success: key !== 'view:2001:db8:7::/48' }) } }), 429], ['another network', await send(`/city/of/${id}`, undefined, { ip: '2001:db8:8:1::1' }, { NETWORK_LIMIT: { limit: async ({ key }: { key: string }) => ({ success: key !== 'view:2001:db8:7::/48' }) } }), 200], ['an IPv4 address', await send(`/city/of/${id}`, undefined, { ip: '1.2.3.4' }, { NETWORK_LIMIT: { limit: async () => ({ success: false }) } }), 200],
    ['a flood of downloads', await send(`/city/file/${info.rev}`, undefined, {}, { ACCOUNT_LIMIT: { limit: async () => ({ success: false }) } }), 429],
    ['writes off: no like', await send('/city/like', mina, { body: J({ id, on: true }) }, { WRITES_OFF: '1' }), 503], ['writes off: looking goes on', await send(`/city/of/${id}`, undefined, {}, { WRITES_OFF: '1' }), 200], ['writes off: reporting too', await send('/city/report', undefined, { body: J({ id: newId(), reason: 'x' }), ip: '198.51.100.77' }, { WRITES_OFF: '1' }), 200],
    ['switched off', await send(`/city/of/${id}`, undefined, {}, { CITIES: undefined }), 503], ['no accounts', await send(`/city/of/${id}`, undefined, {}, { GOOGLE_CLIENT_ID: undefined }), 503], ['a flood', await send(`/city/of/${id}`, undefined, {}, { ACCOUNT_LIMIT: { limit: async () => ({ success: false }) } }), 429],
  ] as [string, Response, number][]) ok(r.status === status, `${what}: ${r.status}, expected ${status}`);

  // likes and comments
  {
    const post = (path: string, who: { cookie: string } | undefined, b: object, init = {}) => send(`/city/${path}`, who, { body: J(b), ...init }), talk = async (who?: { cookie: string }) => (await (await send(`/city/talk/${id}`, who)).json()) as { likes: number; liked: boolean; me: { name: string | null } | null; host: boolean; comments: { id: number; text: string; mine: boolean }[] };
    ok(J(await talk()) === J({ on: true, likes: 0, liked: false, n: 0, notes: [], homes: [], comments: [], more: null, me: null, host: false, owner: false, photos: [], adds: false }), 'anyone reads them');
    ok((await post('say', joon, { id, text: '📍X', places: [{ name: 'X', x: 1, z: 1 }], note: true })).status === 400, 'a note only from whoever shared the city');
    ok((await post('like', joon, { id, on: true })).status === 200 && (await post('say', joon, { id, text: '<img src=x onerror=alert(1)>' })).status === 200, 'signed in, people like and write');
    const j = await talk(joon), m = await talk(mina), c = j.comments[0].id;
    const polled = async (r: Response) => ((await r.json()) as { poll: { id: number; n: number; votes: number[] | null; mine: number | null } }).poll, q = { id, question: 'Next?', options: [{ text: 'A', x: 1, z: 2 }, { text: 'B' }] };
    ok((await post('poll', undefined, q)).status === 401 && (await post('poll', joon, q)).status === 404 && (await post('poll', mina, { ...q, options: [] })).status === 400 && (await post('poll', mina, q, { origin: 'https://evil.example' })).status === 403, 'a poll only from whoever shared the city');
    const p = await polled(await post('poll', mina, q)); ok(J(p.votes) === '[0,0]' && (await post('poll', mina, q)).status === 409, 'and one');
    ok((await post('vote', undefined, { id, poll: p.id, option: 0 })).status === 401 && (await post('vote', joon, { id, poll: p.id })).status === 400 && (await post('vote', joon, { id, poll: p.id, option: '0' })).status === 400 && (await post('vote', mina, { id, poll: p.id, option: 0 })).status === 400 && (await post('vote', joon, { id, poll: p.id + 1, option: 0 })).status === 404, 'votes that don\'t count');
    ok((await post('vote', none, { id, poll: p.id, option: 0 })).status === 409 && (await post('like', none, { id, on: true })).status === 409, 'nor likes and votes of somebody who hasn\'t agreed to the terms');
    ok(J((await polled(await post('vote', joon, { id, poll: p.id, option: 1 }))).votes) === '[0,1]' && (await post('unpoll', none, { id })).status === 404 && (await post('unpoll', mina, { id })).status === 200 && !('poll' in (await talk())), 'one that does; taken away by whoever put it there');
    const liked = async (who?: { cookie: string }, at = '') => { const r = await send('/city/liked' + at, who); return r.ok ? ((await r.json()) as { cities: { id: string }[] }).cities.map((x) => x.id).join() : r.status; };
    ok((await liked(joon)) === id && (await liked(mina)) === '' && (await liked()) === 401 && (await liked(joon, '/12')) === '' && (await liked(joon, '/x')) === 404 && (await liked(joon, '/1/1')) === 404, 'the cities one likes, for nobody else');
    ok(j.liked && j.likes === 1 && j.me!.name === 'Joon' && !j.host && j.comments[0].mine && m.host && !m.liked && !m.comments[0].mine && (await talk(none)).me!.name === null && !J([j, m]).includes(joon.id), 'everyone sees what is theirs');
    for (const [what, r, status] of [
      ['liking, signed out', await post('like', undefined, { id, on: true }), 401], ['writing, signed out', await post('say', undefined, { id, text: 'x' }), 401], ['writing without a nickname', await post('say', none, { id, text: 'x' }), 409], ['from another site', await post('say', joon, { id, text: 'x' }, { origin: 'https://evil.example' }), 403],
      ['a like that is neither', await post('like', joon, { id }), 400], ['no text', await post('say', joon, { id }), 400], ['an empty text', await post('say', joon, { id, text: ' ' }), 400], ['a text too large', await post('say', joon, { id, text: 'x'.repeat(9000) }), 400], ['on a city that isn\'t there', await post('say', joon, { id: newId(), text: 'x' }), 404],
      ['deleting someone else\'s comment', await post('delete', none, { comment: c }), 404], ['a comment and a city at once', await post('delete', joon, { id, comment: 'x' }), 400], ['a comment\'s number as text', await post('delete', joon, { comment: String(c) }), 400], ['renaming a comment', await post('rename', joon, { comment: c, name: 'x' }), 400],
      ['answering', await post('say', mina, { id, text: 'thanks', to: c }), 200], ['answering what isn\'t a comment', await post('say', mina, { id, text: 'x', to: 'x' }), 400], ['answering a comment that isn\'t there', await post('say', mina, { id, text: 'x', to: 9e9 }), 404],
      ['liking a comment', await post('like', mina, { comment: c, on: true }), 200], ['neither', await post('like', mina, { comment: c }), 400], ['signed out', await post('like', undefined, { comment: c, on: true }), 401], ['one that isn\'t there', await post('like', mina, { comment: 9e9, on: true }), 404],
      ['blocking its writer', await post('block', mina, { comment: c }), 404], ['settling its reports', await post('settle', mina, { comment: c }), 404], ['switching comments off for someone else', await post('comments', joon, { id, on: false }), 404], ['a made-up page', await send(`/city/talk/${id}/x`), 404], ['a page of something else', await send(`/city/of/${id}/1`), 404], ['a made-up city', await send(`/city/talk/${newId()}`), 404],
      ['switching comments off', await post('comments', mina, { id, on: false }), 200], ['writing then', await post('say', joon, { id, text: 'x' }), 409], ['and on', await post('comments', mina, { id, on: true }), 200], ['reporting one, signed out', await post('report', undefined, { comment: c, reason: 'x' }), 200], ['one that isn\'t there: the answer doesn\'t tell', await post('report', undefined, { comment: 999, reason: 'x' }), 200],
    ] as [string, Response, number][]) ok(r.status === status, `${what}: ${r.status}, expected ${status}`);
    env.ADMIN = none.id;
    { const s = new CityStore(sql); sql('UPDATE city SET listed = 0'); sql('UPDATE city SET account = ?', none.id); restart(); ok(!s.get(id)!.listed, 'a city with the link only stays so when the server starts anew, also that of whoever runs the site'); sql('UPDATE city SET account = ?, listed = 1', mina.id); }
    const all = (await (await send('/city/mine', none)).json()) as { comments: { comment: number }[] }; ok(all.comments[0].comment === c && !('comments' in (await (await send('/city/mine', mina)).json())) && store.me(none.key)!.todo === 1, 'whoever runs the site sees reported comments, nobody else');
    ok((await post('settle', none, { comment: c })).status === 200 && store.me(none.key)!.todo === 0 && (await post('delete', mina, { comment: c })).status === 200 && !(await talk()).comments.length, 'settled; and whoever shared the city deletes it'); delete env.ADMIN;
    await post('say', joon, { id, text: 'x' });
    {
      const news = (who?: typeof mina) => post('news', who, {}), kinds = async (who: typeof mina) => ((await (await news(who)).json()) as { news: { kind: string; fresh: boolean }[] }).news;
      ok((await news()).status === 401 && (await kinds(mina)).some((x) => x.kind === 'comment' && x.fresh) && (await kinds(mina)).every((x) => !x.fresh), 'notifications: only for whoever is signed in, new once');
    }
  }

  // the page
  const evil = `"><script>alert(1)</script> $& 'x'`;
  ok((await send('/city/rename', mina, { body: J({ id, name: evil }) })).status === 200, 'renamed');
  const page = await send(`/c/${id}`), text = await page.text(), scripts = (s: string) => s.match(/<script/g)!.length;
  ok(page.status === 200 && scripts(text) === scripts(html) && !text.includes(evil) && text.includes('&#60;script&#62;alert(1)&#60;/script&#62; $&#38; &#39;x&#39; · Skyline Map</title>'), 'a hostile name stays text in the page');
  ok(text.includes(`content="${base}/city/picture/${info.rev}"`) && text.includes(`content="${base}/c/${id}"`) && text.includes('noindex') && !text.includes('rel="canonical"'), 'previews show the city; search engines leave it out');
  const csp = page.headers.get('Content-Security-Policy')!; ok(/script-src 'self' [^;]*;/.test(csp) && !/script-src[^;]*unsafe-inline|script-src[^;]*'unsafe-eval'/.test(csp), 'only the site\'s own scripts run there');
  ok(/form-action 'none'/.test(csp) && page.headers.get('Referrer-Policy') === 'strict-origin', 'no forms, and the link itself isn\'t told to other sites');
  ok(cityPage(html, base, null).includes('noindex') && (await send(`/c/${newId()}`)).status === 404 && (await send('/c/x')).status === 404 && await (await send(`/c/${id}`, undefined, {}, { CITIES: undefined })).text() === 'no such page', 'an unknown link says so');
  { const got = async (q: string) => (await (await send('/city/gallery' + q)).json()) as { cities: { by: string }[]; mayor?: { name: string } | null }, name = (await got('')).cities[0].by, q = encodeURIComponent(name);
    ok((await got(`?by=${q}`)).mayor!.name === name && (await got(`?q=${q}`)).cities.length > 0 && !(await got('?q=zzzz')).cities.length && (await got('?by=zzzz')).mayor === null && (await send('/city/gallery?q=' + 'x'.repeat(61))).status === 404, 'searching, and a mayor\'s cities');
    const p = await (await send(`/gallery?by=${q}`)).text(), none2 = await (await send('/gallery?by=%3Cb%3EFree%20money')).text();
    ok(p.includes(`<title>${name} · Skyline Map</title>`) && p.includes('noindex') && !p.includes('rel="canonical"') && !none2.includes('Free money') && none2.includes('noindex'), 'a mayor\'s page has their name, and only of somebody with a city there'); }
  { const g = await send('/gallery'), html2 = await g.text();
    ok((await send('/gallery', undefined, { method: 'HEAD' })).status === 200 && (await send(`/c/${id}`, undefined, { method: 'HEAD' })).status === 200, 'link checkers, which only ask for the head, find both');
    ok(g.status === 200 && html2.includes('<title>Gallery of Cities: Skylines cities · Skyline Map</title>') && html2.includes(`rel="canonical" href="${base}/gallery"`) && !html2.includes('noindex') && scripts(html2) === scripts(html), 'the gallery has a page of its own');
    ok(['Content-Security-Policy', 'Referrer-Policy', 'X-Content-Type-Options'].every((h) => g.headers.get(h) === page.headers.get(h)), 'cities open in it, so it has the rules of their pages');
    ok(await (await send('/gallery', undefined, {}, { CITIES: undefined })).text() === 'no such page', 'none where cities can\'t be shared'); }

  // renewing, reports, whoever runs the site
  const later = async () => { const now = Date.now; Date.now = () => now() + 600_001; try { await store.alarm(); } finally { Date.now = now; } };
  const again = await send('/city/save', mina, { body: form({ id, name: 'Renewed', picture: null }) }), info2 = (await (await send(`/city/of/${id}`)).json()) as { rev: string; name: string; picture: boolean };
  await store.alarm(); ok(r2.has(`file/${info.rev}`), 'whoever asked for the city just before still gets its file');
  await later();
  ok(again.status === 200 && info2.name === 'Renewed' && !info2.picture && info2.rev !== info.rev && !r2.has(`file/${info.rev}`) && !r2.has(`picture/${info.rev}`) && r2.has(`file/${info2.rev}`), 'a newer file behind the same link; the old one is erased');
  ok((await send('/city/report', undefined, { body: J({ id, reason: 'x' }) })).status === 200 && (await send('/city/report', undefined, { body: J({ id, reason: ' ' }) })).status === 400 && (await send('/city/report', undefined, { body: J({ id, reason: 'x'.repeat(9000) }) })).status === 400, 'anyone can report a city');
  { const tell = (at: string, about: object) => send('/city/report', undefined, { body: J({ ...about, reason: 'x' }), ip: at }).then((r) => r.status), rows = () => sql('SELECT client FROM told').map((r) => String(r.client));
    const got: number[] = []; for (let i = 0; i < CITY.reportsPerClientDay + 2; i++) got.push(await tell('203.0.113.7', i % 2 ? { id } : { comment: 900 + i }));
    ok(got.filter((x) => x === 200).length === CITY.reportsPerClientDay && got.at(-1) === 429 && (await tell('203.0.113.8', { id })) === 200, 'so many reports a day from one address, real ones or not');
    const six: number[] = []; for (let i = 0; i < CITY.reportsPerClientDay + 1; i++) six.push(await tell(`2001:db8:1:${i}::1`, { comment: 900 + i })); ok(six.at(-2) === 200 && six.at(-1) === 429 && (await tell('2001:db8:2::1', { comment: 1 })) === 200, 'an IPv6 network of one customer counts as one address');
    ok(!rows().join().includes('203') && rows().includes(await signedClient('203.0.113.7', 'none')) && (await signedClient('203.0.113.7', 'none')) !== (await signedClient('203.0.113.7', 'key')), 'the address is kept under a key');
    const s = new CityStore(sql); for (let i = 0; i < CITY.reportsPerDay; i++) s.tell(id, 'x', 'c' + i, Date.now()); ok(s.tell(id, 'x', 'new', Date.now()) === 'reports' && s.nextDue()! <= Date.now() + 86_400_000, 'and in all');
    s.forget(Date.now() + 86_400_001); ok(!rows().length, 'forgotten after a day'); }
  const troll0 = await person('8', 'Other'), mine = async (w: { cookie: string }) => (await (await send('/city/mine', w)).json()) as { cities: { id: string }[]; reports?: { city: string; n: number }[] };
  ok((await mine(mina)).cities[0].id === id && !(await mine(mina)).reports && !(await mine(joon)).cities.length, 'everyone sees their own cities, and no reports');
  env.ADMIN = joon.id;
  { const give = async (body: object) => (await send('/city/helper', joon, { body: J(body) })).status; ok((await give({ name: 'Nobody here', on: true })) === 404 && (await give({ name: 'Joon' })) === 400 && (await give({ on: true })) === 400 && (await give({ name: 'Joon', on: true })) === 200 && sql('SELECT helper FROM account WHERE id = ?', joon.id)[0].helper === 1, 'whoever runs the site gives a badge'); }
  ok((await mine(joon)).reports![0].city === id && (await send('/city/settle', joon, { body: J({ id }) })).status === 200 && !(await mine(joon)).reports!.length, 'whoever runs the site sees reports and settles them');
  const log = console.error; let logged = 0; console.error = (...x) => { if (x[0] === '/city/save' || x[0] === 'city files') logged++; else log(...x); };
  r2Down = true; ok((await send('/city/save', mina, { body: form() })).status === 503 && (await mine(mina)).cities.length === 1, 'the file store is down: nothing half-shared');
  ok((await send('/city/delete', joon, { body: J({ id }) })).status === 200 && (await send(`/city/of/${id}`)).status === 404 && !(await throws(() => store.alarm())) && alarm > Date.now() + 50_000 && r2.size > 0, 'taken down at once, even then; the file is tried again in a minute');
  r2Down = false; console.error = log; ok(logged === 2, 'the trouble is logged');
  await store.alarm(); ok(!r2.size && alarm > Date.now(), 'and the file goes as soon as it can; what the broken upload left is looked at later');
  await send('/city/save', mina, { body: form() }); ok(r2.size === 2, 'shared again');
  { // a session that ended: the file isn't even read
    const url = new URL(base + '/city/save'); let read = false; const req = { method: 'POST', headers: new Headers({ Origin: base, 'Content-Length': '9', Cookie: `__Host-session=${random()}` }), formData: async () => { read = true; return form(); } };
    ok((await city(req, env, url)).status === 401 && !read, 'nothing is read from someone who isn\'t signed in');
  }
  {
    const shown = async () => ((await (await send('/city/gallery')).json()) as { cities: { name: string; population: number | null; buildings: number | null }[] }).cities, me = async (w: { key: string }) => store.me(w.key);
    const g = ((await (await send('/city/save', mina, { body: form({ name: 'Shown', gallery: '1', buildings: '6247', population: '-5' }) })).json()) as { id: string }).id;
    ok((await shown()).map((c) => c.name).join() === 'Shown,Seorang' && (await me(joon)).todo === 0 && !('todo' in (await me(mina))), 'every new city is in the gallery at once');
    for (const [what, r, status] of [
      ['listing someone else\'s', await send('/city/list', troll0, { body: J({ id: g, on: false }) }), 404],
      ['listing without saying which way', await send('/city/list', mina, { body: J({ id: g }) }), 400], ['listing from another site', await send('/city/list', mina, { body: J({ id: g, on: false }), origin: 'https://evil.example' }), 403], ['a made-up page', await send('/city/gallery/x'), 404], ['the page before the first', await send('/city/gallery/0'), 200],
      ['whoever runs the site can\'t put in what its owner didn\'t', await send('/city/list', joon, { body: J({ id: g, on: true }) }), 404],
    ] as [string, Response, number][]) ok(r.status === status, `${what}: ${r.status}, expected ${status}`);
    const [c] = await shown(); ok(c.name === 'Shown' && c.buildings === 6247 && c.population === null, 'a figure that can\'t be is unknown');
    { const own = ((await (await send('/city/save', joon, { body: form({ name: 'Own', gallery: '0' }) })).json()) as { id: string }).id, move = async (on: boolean) => (await send('/city/list', joon, { body: J({ id: own, on }) })).status, there = async () => (await shown()).some((c) => c.name === 'Own');
      ok(own && !(await there()) && (await move(true)) === 200 && (await there()) && (await move(false)) === 200 && !(await there()) && (await move(true)) === 200 && (await there()) && !(await me(joon)).todo, 'whoever runs the site has one with the link only like everybody, and can put it back');
      ok((await send('/city/delete', joon, { body: J({ id: own }) })).status === 200, 'deleted'); }
    ok((await send('/city/list', joon, { body: J({ id: g, on: false }) })).status === 200 && (await shown()).map((c) => c.name).join() === 'Seorang' && (await send(`/city/of/${g}`)).status === 200, 'taken out, the link works');
    await send('/city/delete', mina, { body: J({ id: g }) });
  }
  { // the first page of the gallery comes from the cache; a change here empties it
    const kept = new Map<string, Response>(), g = globalThis as { caches?: unknown }, was = Object.getOwnPropertyDescriptor(g, 'caches'), real = store.gallery; let asked = 0;
    Object.defineProperty(g, 'caches', { configurable: true, value: { default: { match: async (k: string) => kept.get(k)?.clone(), put: async (k: string, r: Response) => { kept.set(k, r); }, delete: async (k: string) => kept.delete(k) } } });
    store.gallery = (b: number | null, f: object) => { asked++; return real.call(store, b, f); };
    const get = async (path = '') => { const r = await send('/city/gallery' + path); return [r.headers.get('Cache-Control'), await r.text()].join(); }, a = await get(), b = await get();
    ok(a === b && asked === 1 && a.startsWith('private, no-store,') && /public, max-age=60/.test([...kept.values()][0].headers.get('Cache-Control')!), 'the start page asks the database once a minute, not once a visitor');
    await get('/5'); await get('/5'); ok(asked === 3 && kept.size === 1, 'later pages aren\'t kept');
    ok(!(await get('?q=zzzz')).includes('"id"') && (await get()) === a && kept.size === 1, 'nor is a search, and it doesn\'t get the kept page'); asked = 3;
    const mineNow = (await mine(mina)).cities[0].id; await send('/city/rename', mina, { body: J({ id: mineNow, name: 'New name' }) }); ok((await get()).includes('New name') && asked === 4, 'a change shows at once');
    await send('/city/save', mina, { body: form({ id: mineNow, name: 'Newer file' }) }); ok((await get()).includes('Newer file') && asked === 5, 'so does an upload');
    asked = 0; await get('?new'); await get('?new'); ok(asked === 2 && kept.size === 1, 'the other order isn\'t kept, and doesn\'t get the kept page');
    await send('/city/say', joon, { body: J({ id: mineNow, text: 'On the card' }) }); ok((await get()).includes('On the card'), 'a comment shows at once too');
    store.gallery = real; if (was) Object.defineProperty(g, 'caches', was); else delete g.caches;
  }
  { // the daily mails, with the object itself: `during` is what happens while each one goes out
    const own = sqlOf(new DatabaseSync(':memory:')), ps = new AccountStore(own), cs = new CityStore(own), long = Date.now() - 3 * 86_400_000, soon = Date.now() - 3_600_000;
    const box = new Accounts({ storage: { sql: { exec: (q: string, ...v: []) => { const rows = own(q, ...v); return { toArray: () => rows }; } }, setAlarm: async () => {} } }, {});
    const join = (g: string) => { ps.signIn(g, g, long); ps.rename(g, 'M' + g, long, true); const me = ps.who(g, Date.now())!, r = cs.start(me, null, g, long); if (!r.ok) throw new Error(r.error); cs.finish(me.id, r.id, r.rev, true, 'City ' + g, 1, false, long); return { ...me, city: r.id }; };
    const fan = join('fan'), three = ['a', 'b', 'c'].map(join), run = async (during: (to: string) => void = () => {}) => { const got: string[] = []; await sendMails(box, { send: async (m) => { got.push(m.to[0] + /Likes: (\d+)/.exec(m.text)![1]); during(m.to[0]); } }); return got.join(); };
    three.forEach((p, i) => { ps.mail('abc'[i], 'abc'[i] + '@x.y', 'en', long + i); cs.like(fan.id, p.city, true, 'net', soon); });
    ok((await run((to) => { if (to === 'a') { cs.like(three[1].id, three[0].city, true, 'net', Date.now() + 1); ps.unmail('id', three[2].id); } })) === 'a1,b1', 'who switches it off while the mails go out gets none');
    ok((await run()) === '', 'a second run the same day sends nothing twice');
    const older = () => own('UPDATE account SET mailed = mailed - ?', 86_400_000); own('UPDATE liked SET at = at - 86400000'); older(); ok((await run()) === 'a1', 'what came while the mails went out is in the next one');
    ps.mail('c', 'c@x.y', 'en', long); own('UPDATE account SET mailed = 1 WHERE mail IS NOT NULL'); own('UPDATE mails SET n = ?', MAIL.perDay - 2);
    ok((await Promise.all([run(), run()])).filter(Boolean).join().split(',').length === 2 && (await run()) === '' && own('SELECT n FROM mails')[0].n === MAIL.perDay, 'the day\'s mails are counted over all runs, also at the same time');
    own('UPDATE mails SET day = day - 1'); ok((await run()).length === 2 && own('SELECT COUNT(*) AS n FROM mails')[0].n === 1, 'the rest get theirs the next day');
    own('UPDATE account SET mailed = 1 WHERE mail IS NOT NULL'); const error = console.error; console.error = () => {}; let tries = 0;
    await sendMails(box, { send: async () => { tries++; throw Object.assign(new Error(), { code: 'E_DELIVERY_FAILED' }); } }); console.error = error;
    ok(tries === 3 && own('SELECT COUNT(*) AS n FROM account WHERE mailed = 1 AND mail IS NOT NULL')[0].n === 3, 'one that fails is tried once in a run, and again the next day');
    own('UPDATE account SET tried = CASE mail WHEN ? THEN 0 ELSE ? END', 'c@x.y', Date.now() - 86_400_000); ok((await run()).startsWith('c'), 'then after those who weren\'t tried');
  }
  { // photos: every one is looked at first, by a stand-in for the model
    const real = globalThis.fetch, on = { OPENROUTER_KEY: 'secret' }; env.OPENROUTER_KEY = 'secret'; const asked: { url: string; auth: string; body: any }[] = []; let answer = (): Response => new Response('');
    globalThis.fetch = (async (u: string, i: RequestInit) => { asked.push({ url: u, auth: new Headers(i.headers).get('Authorization')!, body: JSON.parse(i.body as string) }); return answer(); }) as typeof fetch;
    const says = (city_game: number, bad: number) => () => new Response(J({ answers: { kind: { probabilities: { city_game } }, bad: { noul: bad } } }));
    const theirs = (await mine(mina)).cities[0].id, pic = (f: Record<string, string | Uint8Array | null> = {}) => { const d = new FormData(); for (const [k, v] of Object.entries({ id: theirs, photo: jpeg(1568, 882, 500), ...f })) if (v !== null) d.set(k, typeof v === 'string' ? v : new Blob([v as BlobPart])); return d; };
    const snap = async (who = mina, f = {}, init = {}, more: object = on) => { const r = await send('/city/snap', who, { body: pic(f), ...init }, more); return `${r.status} ${((await r.json()) as { error?: string }).error ?? ''}`; };
    const seen = async (who?: { cookie: string }) => (await (await send(`/city/talk/${theirs}`, who)).json()) as { photos: { id: number; rev: string; text: string }[]; adds: boolean }, files = () => [...r2.keys()].filter((k) => k.startsWith('photo/'));
    answer = says(0.99, 0);
    ok((await snap(mina, {}, {}, { OPENROUTER_KEY: undefined })) === '503 off' && (delete env.OPENROUTER_KEY, !(await seen(mina)).adds), 'without a key for the model nobody adds any, and nobody is asked to'); env.OPENROUTER_KEY = 'secret';
    for (const [what, got, want] of [['signed out', await snap(undefined as never), '200 '], ['somebody else\'s city', await snap(joon), '404 not-found'], ['from another site', await snap(mina, {}, { origin: 'https://evil.example' }), '403 origin'], ['no city', await snap(mina, { id: null }), '400 invalid'], ['no photo', await snap(mina, { photo: null }), '400 invalid'], ['not a JPEG', await snap(mina, { photo: new TextEncoder().encode('<svg onload=alert(1)>') }), '400 invalid'],
      ['too small', await snap(mina, { photo: jpeg(1568, 200) }), '400 invalid'], ['too wide', await snap(mina, { photo: jpeg(4000, 900) }), '400 invalid'], ['too many bytes', await snap(mina, { photo: jpeg(1568, 882, PHOTO.bytes) }), '413 too-large'], ['said to be huge', await snap(mina, {}, { length: '99999999' }), '413 too-large']] as const) if (what !== 'signed out') ok(got === want, `${what}: ${got}`);
    { const r = await send('/city/snap', undefined, { body: pic() }, on); ok(r.status === 401, 'signed out: refused'); }
    ok(asked.length === 1 && files().length === 1, 'none of those costs anything');
    ok(asked[0].url === 'https://openrouter.ai/api/v1/decisions' && asked[0].auth === 'Bearer secret' && asked[0].body.provider.zdr === true && asked[0].body.state[1].image_url.url === 'data:image/jpeg;base64,' + Buffer.from(jpeg(1568, 882, 500)).toString('base64') && !J(asked[0].body).includes(mina.id) && !J(asked[0].body).includes(theirs), 'the model gets the picture and the question, nothing about whose it is');
    const log = console.error; let logged = 0; console.error = (...x) => { if (x[0] === 'photo check') logged++; else log(...x); };
    for (const [what, a, want] of [['a cat', says(0.02, 0), '422 not-game'], ['something lewd', says(0.9, 0.7), '422 bad'], ['no money left', () => new Response('{}', { status: 402 }), '503 unchecked'], ['nonsense', () => new Response('<html>'), '503 unchecked'], ['no connection', () => { throw new TypeError('down'); }, '503 unchecked']] as [string, () => Response, string][]) { answer = a; const got = await snap(); ok(got === want, `${what}: ${got}`); }
    console.error = log; ok(logged === 3 && files().length === 1, 'refused or not looked at: nothing is kept'); answer = says(0.4, 0);
    const [p] = (await seen()).photos, get = (await send(`/city/photo/${p.rev}`)); ok(get.status === 200 && get.headers.get('Content-Type') === 'image/jpeg' && get.headers.get('X-Content-Type-Options') === 'nosniff' && (await send(`/city/photo/${p.rev}`, undefined, { site: 'cross-site' })).status === 403 && (await seen(mina)).adds && !(await seen()).adds && !(await seen(joon)).adds, 'everyone sees it on the map\'s page, only its mayor adds more');
    const cap = async (who: { cookie: string }, b: object) => (await send('/city/caption', who, { body: J({ photo: p.id, text: 'Harbour', place: { name: 'Pier', x: 1, z: 2 }, cover: true, ...b }) })).status;
    ok((await cap(joon, {})) === 404 && (await cap(mina, { place: 5 })) === 400 && (await cap(mina, { photo: 'x' })) === 400 && (await cap(mina, {})) === 200 && (await seen()).photos[0].text === 'Harbour', 'its mayor says what it shows');
    const page = await (await send(`/c/${theirs}`)).text(); ok(page.includes(`content="${base}/city/photo/${p.rev}"`) && !page.includes('og:image:width') && (await (await send('/gallery?by=Mina')).text()).includes(`/city/photo/${p.rev}`), 'it is the picture in the link\'s preview');
    ok((await send('/city/like', mina, { body: J({ photo: p.id, on: true }) })).status === 400 && (await send('/city/report', undefined, { body: J({ photo: p.id, reason: 'not theirs' }), ip: '9.9.9.1' })).status === 200 && (await store.me(joon.key)).todo === 1 && ((await mine(joon)) as { photos?: { photo: number }[] }).photos![0].photo === p.id, 'a report reaches whoever runs the site');
    ok((await send('/city/settle', mina, { body: J({ photo: p.id }) })).status === 404 && (await send('/city/settle', joon, { body: J({ photo: p.id }) })).status === 200 && (await store.me(joon.key)).todo === 0, 'who settles it');
    ok((await send('/city/delete', none, { body: J({ photo: p.id }) })).status === 404 && (await send('/city/delete', mina, { body: J({ photo: p.id }) })).status === 200 && !(await seen()).photos.length, 'deleted'); await store.alarm(); ok(!files().length, 'and its file');
    ok((await snap()) === '200 ' && files().length === 1, 'another one, which goes with its city'); globalThis.fetch = real; delete env.OPENROUTER_KEY;
  }
  const troll = await person('9', 'Troll'), bad = ((await (await send('/city/save', troll, { body: form() })).json()) as { id: string }).id;
  ok((await send('/city/block', joon, { body: J({ id: bad }) })).status === 200 && (await send(`/city/of/${bad}`)).status === 404 && (await send('/city/save', troll, { body: form() })).status === 403, 'whoever runs the site blocks someone');
  await store.remove(mina.key); await later();
  ok(!r2.size && !sql('SELECT * FROM city').length, 'an account goes with its cities and their files');
}

if (!process.exitCode) console.log('city checks passed');
