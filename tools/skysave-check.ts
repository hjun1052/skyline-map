// .skysave: round trip, refusals (damaged, newer, oversized, out of range, another export), checks on every part, and
// on the local matched save (tools/fixtures/local, when present) that a .skysave gives exactly what the .crp gives.
//   npm run check:skysave
import { AREA_KEYS } from '../src/sim/areas';
import { existsSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { briefOf } from '../src/sim/brief';
import { encodeSkysave, decodeSkysave, loadSkysave, makeSkysave, mapFingerprint, isSkysave, SKYSAVE_VERSION, type Skysave } from '../src/skysave';
import { IMM_RES, NAT_RES } from '../src/sim/grids';
import type { CityData } from '../src/parse';
import { readCitizens } from '../src/sim/citizens';
import { buildRules } from '../src/sim/rules';
import { M } from '../src/sim/validate';

let failures = 0;
const ok = (c: boolean, m: string) => { if (!c) { failures++; console.error('  ✗ ' + m); } };
const isTA = (x: unknown) => ArrayBuffer.isView(x) && !(x instanceof DataView);
function same(a: any, b: any): boolean {
  if (isTA(a) || isTA(b)) return isTA(a) && isTA(b) && a.constructor === b.constructor && a.length === b.length && a.every((v: number, i: number) => Object.is(v, b[i]));
  if (a instanceof Map || b instanceof Map) return a instanceof Map && b instanceof Map && a.size === b.size && [...a].every(([k, v]) => b.has(k) && same(v, b.get(k)));
  if (a instanceof Set || b instanceof Set) return a instanceof Set && b instanceof Set && a.size === b.size && [...a].every((v) => b.has(v));
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
  }
  return Object.is(a, b);
}

// a tiny map, and simulation data with every kind of value a real save produces
const city = {
  name: 'Testville', generated: '2026-11-16T10:00:00',
  nodes: new Map([[1, { id: 1, x: 0, z: 0 }], [2, { id: 2, x: 100, z: 5 }]]),
  segs: [{ id: 7, sn: 1, en: 2 }], buildings: [{ id: 3, name: 'House' }], transports: [{ id: 4 }],
} as unknown as CityData;
const sim = {
  save: { city: 'Testville', savedAt: '2026-11-16', gameDate: '2031-05-01', format: 121034 },
  v: { nodes: { exported: 2, verified: 2, changed: 0, replaced: 0, missing: 0, extraInSave: 0 }, segments: { exported: 1, verified: 1, changed: 0, replaced: 0, missing: 0 }, buildings: { exported: 1, verified: 1, changed: 0, replaced: 0, missing: 0 }, lines: { exported: 1, verified: 1, changed: 0, replaced: 0, missing: 0 }, verdict: 'match', reason: 'same', share: { nodes: 1, segments: 1, buildings: 1 }, saveOnlyShare: 0 },
  traffic: { ids: Uint16Array.from([7]), pct: Uint8Array.from([42]) },
  trafficDir: { ids: Int32Array.from([7]), f: Uint8Array.from([40]), b: Uint8Array.from([44]), evidence: Uint8Array.from([9]), queue: Uint8Array.from([1]), heading: Uint8Array.from([2]), trusted: Uint8Array.from([1]) },
  buildings: { ids: Uint16Array.from([3]), residents: Int32Array.from([4]), households: Int32Array.from([2]), homes: Int32Array.from([2]), workers: Int32Array.from([-1]), students: Int32Array.from([-1]), visitors: Int32Array.from([0]), level: Uint8Array.from([2]), happiness: Uint8Array.from([80]) },
  tmpe: { segs: [{ id: 7, kmh: [30, 50], typeDefault: null, parking: [true, false] }], modVersion: '11.9' },
  lines: [{ id: 4, residents: 120, tourists: 8, lastResidents: 100, lastTourists: 5, ageShares: [0.1, 0.2, 0.3, 0.3, 0.1], tripsSaved: 12 }],
  lineVehicles: null,
  areas: null,
  controls: [{ seg: 7, node: 2, kind: 'signal' }],
  city: {
    population: 1234, workers: 600, workplaces: 700, unemployed: 30, unemploymentPct: 5, educationLevels: [100, 200, 300, 400], educationShares: [10, 20, 30, 40],
    elementary: { graduatedPct: 90, eligible: 100, capacity: 120 }, highSchool: { graduatedPct: 70, eligible: 80, capacity: 90 }, university: { graduatedPct: 40, eligible: 50, capacity: 60 },
    library: { capacity: 10, visitors: 5 }, births: 3, deaths: 2, touristsByWealth: [1, 2, 3], tourists: 6, happiness: 80, crimeRatePct: 2, landValue: 60, groundPollutionPct: 3,
    taxRates: { residentialLow: 9, residentialHigh: 9, commercialLow: 9, commercialHigh: 9, industrial: 9, office: 9 },
  },
  grids: { landValue: new Uint16Array(IMM_RES * IMM_RES).fill(3), noise: new Uint16Array(IMM_RES * IMM_RES), crime: new Uint16Array(IMM_RES * IMM_RES), pollution: new Uint8Array(NAT_RES * NAT_RES).fill(1) },
  unavailable: [],
  rules: {
    oneway: new Map([[7, 1]]), speed: new Map([[7, [50, null]]]), carRestrict: new Map([[7, [false, true]]]), restrictFactor: null,
    uturnBan: [{ seg: 7, node: 2 }], turnBan: [{ from: 7, node: 2, to: 7 }], laneMoves: [{ from: 7, node: 2, to: 8, lanes: [4, 5], targets: [[5], null] }], trackLimit: new Map([[7, new Map([['Car', 60]])]]),
    summary: { oneway: 1, speed: 1, carRestrict: 1, restrictBan: false, uturnBan: 1, turnBan: 1, track: 1, leftHand: false, tmpe: true },
  },
  rulesSummary: { oneway: 1, speed: 1, carRestrict: 1, restrictBan: false, uturnBan: 1, turnBan: 1, track: 1, leftHand: false, tmpe: true },
  savedLanes: { exact: 1, roads: 1, lenShare: 1 },
  roadFacts: new Map([[7, { prefab: 'Basic Road', lanes: 2, speed: 40, oneway: false, bike: false }]]),
  prefabs: new Map([[7, { name: 'Basic Road', lanes: 2 }]]),
};
const context = { format: 'skyline-atlas-context', schema: 1, city: 'Testville', updated: '2026-11-16T10:00:00Z', tollDefault: 3100 };

async function unit() {
  console.log('format');
  const fp = await mapFingerprint(city);
  const file: Skysave = { app: 'skyline-atlas', v: SKYSAVE_VERSION, created: '2026-11-16T10:00:00Z', map: { name: city.name, fingerprint: fp }, sim: sim as any, context };
  const bytes = await encodeSkysave(file);
  ok(isSkysave(bytes) && bytes[7] === SKYSAVE_VERSION, 'starts with SKYSAVE and its version');
  const d = await decodeSkysave(bytes);
  ok(d.ok && same(d.s, file), 'a .skysave decodes to exactly what was written (typed arrays, maps, nested maps, nulls)');
  const inf = await decodeSkysave(await encodeSkysave({ ...file, sim: { ...sim, rules: { ...sim.rules, restrictFactor: Infinity } } as any }));
  ok(inf.ok && (inf.s.sim as any).rules.restrictFactor === Infinity, 'non-finite numbers survive');

  console.log('refusals');
  const why = async (b: Uint8Array) => { const r = await decodeSkysave(b); return r.ok ? 'ok' : r.why; };
  ok((await why(new TextEncoder().encode('not a skysave at all'))) === 'bad', 'another file is not a .skysave');
  ok((await why(bytes.subarray(0, bytes.length - 40))) === 'bad', 'a cut-off file is refused');
  const flipped = bytes.slice(); flipped[bytes.length - 12] ^= 0xff;
  ok((await why(flipped)) === 'bad', 'a damaged file is refused (gzip checksum)');
  const newer = bytes.slice(); newer[7] = SKYSAVE_VERSION + 1;
  ok((await why(newer)) === 'newer', 'a file from a newer version says so');
  const raw = (header: unknown, bin = new Uint8Array(0)) => { const h = new TextEncoder().encode(JSON.stringify(header)), len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, h.length, true); const gz = gzipSync(Buffer.concat([len, h, bin])); const out = new Uint8Array(8 + gz.length); out.set([0x53, 0x4b, 0x59, 0x53, 0x41, 0x56, 0x45, 1]); out.set(gz, 8); return out; };
  const base = { app: 'skyline-atlas', v: 1, created: '', map: { name: 'x', fingerprint: fp } };
  ok((await why(raw({ ...base, sim: { traffic: { ids: { $t: 'u16', o: 0, n: 1000 } } } }, new Uint8Array(10)))) === 'bad', 'an array pointing past the data is refused');
  ok((await why(raw({ ...base, sim: { x: { $t: 'evil', o: 0, n: 1 } } }, new Uint8Array(10)))) === 'bad', 'an unknown array type is refused');
  ok((await why(raw({ ...base, app: 'other', sim: {} }))) === 'bad', 'a file from another app is refused');
  let deep: unknown = 1; for (let i = 0; i < 100; i++) deep = [deep];
  ok((await why(raw({ ...base, sim: { deep } }))) === 'bad', 'absurdly nested data is refused');
  const bomb = gzipSync(Buffer.alloc(80 * 1024 * 1024)); const bombFile = new Uint8Array(8 + bomb.length); bombFile.set([0x53, 0x4b, 0x59, 0x53, 0x41, 0x56, 0x45, 1]); bombFile.set(bomb, 8);
  ok((await why(bombFile)) === 'bad', `a small file that would unpack to 80 MB is refused (${(bombFile.length / 1024).toFixed(0)} KB)`);

  console.log('loading for a map');
  const step = () => {};
  const good = await loadSkysave(bytes, city, step);
  const order = { segs: Int32Array.from(city.segs, (_, i) => i + 1), blds: new Int32Array(city.buildings.length), lines: new Int32Array(city.transports.length) }, withOrder = async (built: unknown) => (await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, built } as any }), city, step) as any).built;
  ok(same(await withOrder(order), order), 'the order the city was built in comes along');
  ok(await withOrder({ ...order, segs: new Int32Array(city.segs.length + 1) }) === undefined && await withOrder({ ...order, segs: order.segs.map(() => -1) }) === undefined, 'one that fits no such map is left out');
  const { ms: _m, context: ctxBack, ...gotSim } = good as any;
  ok(good.ok && same({ ...gotSim, ok: undefined }, { ...sim }), 'loads every part unchanged for the export it was made from');
  ok(same(ctxBack, context), 'brings its fares and toll prices along');
  const other = { ...city, segs: [{ id: 7, sn: 2, en: 1 }] } as unknown as CityData;
  const mm = await loadSkysave(bytes, other, step);
  ok(!mm.ok && mm.code === 'skysave-mismatch', 'refused for another export of the map (a road joined differently)');
  ok(!(await loadSkysave(bytes, { ...city, generated: 'later' } as CityData, step)).ok, 'refused for a later export of the same map');
  // lane moves (issue #26): a file made before them still has its rules; a malformed one loses them
  const { laneMoves: _lm, ...preLanes } = (sim as any).rules;
  const pre = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, rules: preLanes } as any }), city, step) as any;
  ok(pre.ok && pre.rules && pre.rules.laneMoves === undefined && pre.rules.turnBan.length === 1, 'rules from before lane moves still load');
  const badLanes = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, rules: { ...(sim as any).rules, laneMoves: [{ from: 7, node: 2, to: 8, lanes: [4], targets: [[40]] }] } } as any }), city, step) as any;
  ok(badLanes.ok && badLanes.rules === undefined && badLanes.unavailable.includes('rules'), 'a lane move naming a lane a mask can\'t hold drops the rules');
  const park = { id: 3, type: 'amusement', level: 5, weekResidents: 30, weekTourists: 96, totalVisitors: 49632, ticketPrice: 1061, ticketIncome: 0, capacity: 9606, attractiveness: 18, attraction: 1800 };
  const parks = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, city: { ...sim.city, parks: [park] } } as any }), city, step) as any;
  ok(parks.ok && parks.city?.parks?.[0]?.ticketPrice === 1061, 'park areas load');
  const oldPark = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, city: { ...sim.city, parks: [{ ...park, attraction: undefined }] } } as any }), city, step) as any;
  ok(oldPark.ok && oldPark.city?.parks?.length === 1, 'parks from before their panel figure was read still load');
  const withRules = async (x: object) => (await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, rules: { ...sim.rules, ...x } } as any }), city, step) as any).rules;
  ok(!!(await withRules({})) && !(await withRules({ speed: new Map([[7, [-50, -50]]]) })) && !(await withRules({ trackLimit: new Map([[7, new Map([['Tram', -1]])]]) })) && !(await withRules({ restrictFactor: -1 })), 'speeds below zero are dropped: no route search would end');
  const badPark = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, city: { ...sim.city, parks: [{ ...park, type: '<b>' }] } } as any }), city, step) as any;
  ok(badPark.ok && badPark.city === null && badPark.unavailable.includes('city'), 'a park of an unknown type drops the city figures');
  const fleet = { line: Uint16Array.from([2]), stop: Uint16Array.from([24864]), x: Float32Array.from([1]), z: Float32Array.from([2]), riders: Uint16Array.from([40]) };
  const withFleet = async (lineVehicles: unknown) => await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, lineVehicles } as any }), city, step) as any;
  ok((await withFleet(fleet)).lineVehicles?.riders[0] === 40, 'vehicles on transit lines load');
  ok((await withFleet({ ...fleet, x: new Float32Array(2) })).lineVehicles === null && (await withFleet({ ...fleet, x: Float32Array.from([NaN]) })).lineVehicles === null, 'vehicles with missing or broken positions are dropped');
  const many = { line: new Uint16Array(65537), stop: new Uint16Array(65537), x: new Float32Array(65537), z: new Float32Array(65537), riders: new Uint16Array(65537) };
  ok((await withFleet(many)).lineVehicles === null, 'more vehicles than there can be, even with the More Vehicles mod, are dropped');
  const areas = Object.fromEntries(AREA_KEYS.map((k) => [k, Uint32Array.from([k === 'young' ? 0 : 30])])) as any;
  const withAreas = async (x: unknown) => (await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, areas: x } as any }), city, step) as any).areas;
  ok((await withAreas({ ...areas, happy: Uint32Array.from([3001]) })) === null && (await withAreas(Object.fromEntries(AREA_KEYS.map((k) => [k, Uint32Array.from([areas[k][0], areas[k][0]])])))) === null, 'resident squares that cannot be (happier than 100%, the same square twice) are dropped');
  ok((await withAreas(areas))?.residents[0] === 30 && (await withAreas({ ...areas, cell: Uint32Array.from([108 * 108]) })) === null && (await withAreas({ ...areas, day: new Uint32Array(2) })) === null, 'resident squares load; ones off the map or cut short are dropped');
  const nb = (sim as any).buildings.ids.length;
  const withTourists = async (tourists: unknown) => await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, buildings: { ...(sim as any).buildings, tourists } } as any }), city, step) as any;
  const tr = await withTourists(new Uint16Array(nb * 5).fill(3));
  ok(tr.ok && tr.buildings?.tourists?.length === nb * 5 && tr.buildings.tourists[0] === 3, 'tourists per building load');
  const badTr = await withTourists(new Uint16Array(nb * 5 + 1));
  ok(badTr.ok && badTr.buildings === null && badTr.unavailable.includes('buildings'), 'tourists that do not line up with the buildings drop the building figures');
  // a part that doesn't check out is left out, like an unreadable part of a .crp; the rest still loads
  const broken = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, traffic: { ids: Uint16Array.from([7, 8]), pct: Uint8Array.from([1]) }, controls: [{ seg: 7, node: 2, kind: 'banana' }], grids: { ...sim.grids, pollution: new Uint8Array(5) } } as any }), city, step) as any;
  ok(broken.ok && broken.traffic === null && broken.controls === null && broken.grids === null && broken.buildings !== null, 'malformed parts are dropped, the rest loads');
  ok(broken.unavailable.includes('controls') && broken.unavailable.includes('grids'), 'dropped parts are reported as unavailable');
  const badHeader = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, v: { verdict: 'incompatible' } } as any }), city, step);
  ok(!badHeader.ok && badHeader.code === 'skysave-bad', 'a file without a usable match summary is refused');
  // the panel reads every city figure: an empty or partial set is dropped, not shown broken
  for (const bad of [{}, { ...sim.city, taxRates: undefined }, { ...sim.city, educationLevels: [1, 2] }, { ...sim.city, population: 'many' }]) {
    const r = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, city: bad } as any }), city, step) as any;
    ok(r.ok && r.city === null && r.unavailable.includes('city'), `incomplete city figures are dropped (${JSON.stringify(bad).slice(0, 40)})`);
  }
  // many references to one region of the data would each allocate a copy: refused (the encoder writes every array once)
  const refs = Array.from({ length: 100 }, () => ({ $t: 'u8', o: 0, n: 1 << 20 }));
  ok((await why(raw({ ...base, sim: { refs } }, new Uint8Array(1 << 20)))) === 'bad', 'arrays that add up to more than the data (repeated references) are refused');
  const xss = await loadSkysave(await encodeSkysave({ ...file, sim: { ...sim, roadFacts: new Map([[7, { prefab: 'x'.repeat(5000) }]]) } as any }), city, step) as any;
  ok(xss.ok && xss.roadFacts === null, 'oversized strings are dropped');
  let rebuilt: unknown = null;
  const vel = await loadSkysave(bytes, city, step, (saved) => { rebuilt = saved; return { city } as any; }) as any;
  ok(vel.ok && same(rebuilt, sim.prefabs) && vel.routing, 'on a .vellummap the routing copy is rebuilt from the saved prefabs');
}

/** the local matched save: a .skysave of it loads exactly what the .crp loads */
async function real() {
  const L = 'tools/fixtures/local/';
  if (!existsSync(L + 'match.cslmap') || !existsSync(L + 'match.crp')) { console.log('\nno matched .cslmap + save in tools/fixtures/local: real-save checks skipped'); return; }
  const { parseCity } = await import('../src/parse');
  const { loadSim } = await import('../src/sim');
  console.log(`\n${L}match.cslmap + match.crp`);
  const c = parseCity(readFileSync(L + 'match.cslmap', 'utf8'));
  const crp = readFileSync(L + 'match.crp');
  const t0 = performance.now();
  const s: any = await loadSim(crp.buffer.slice(crp.byteOffset, crp.byteOffset + crp.byteLength) as ArrayBuffer, c, () => {});
  const tCrp = performance.now() - t0;
  ok(s.ok, 'the save loads');
  if (!s.ok) return;
  const file = await makeSkysave(s, c, context);
  const t1 = performance.now();
  const back: any = await loadSkysave(file, c, () => {});
  const tSky = performance.now() - t1;
  console.log(`  .crp ${(crp.length / 1e6).toFixed(1)} MB (${(gzipSync(crp).length / 1e6).toFixed(1)} MB gzipped), loads in ${(tCrp / 1000).toFixed(1)} s; .skysave ${(file.length / 1e3).toFixed(0)} KB, loads in ${(tSky / 1000).toFixed(2)} s`);
  ok(file.length < 1e6, `a .skysave of the real save is under 1 MB (${(file.length / 1e3).toFixed(0)} KB)`);
  // the comparison of several saves reads the same city figures from either file
  const whole = (b: Uint8Array) => briefOf(b.slice().buffer as ArrayBuffer), a = await whole(crp), b = await whole(file), { parks: _, ...figures } = s.city;
  ok(same(a.stats, figures) && same(b.stats, figures) && a.gameDate === b.gameDate && a.city === b.city && a.lines === 32 && a.riders! > 4000 && b.lines === null, `the save and its .skysave compare alike (${a.city}, ${a.gameDate?.slice(0, 10)}, ${a.stats.population} people, ${a.lines} lines)`);
  const later = file.slice(); later[7]++;
  ok(await whole(later).then(() => '', (e) => e.code) === 'skysave-newer', 'a .skysave of a later version says so in the comparison');
  for (const k of Object.keys(s)) {
    if (['ms', 'routing', 'ok', 'people', 'scenery'].includes(k)) continue; // people, scenery: kept in the worker only, never in a .skysave
    ok(same(back[k] ?? null, s[k] ?? null), `real save: "${k}" is identical from the .skysave`);
  }
  ok(back.ok && same(back.context, context), 'real save: fares and tolls come along');
}

/** a save with two citizens in two homes, written as the game writes it; the list of building 1 goes on in unit `next` */
function twoHomes(next: number, first = 5) {
  const NC = 1048576, NU = 524288, o: number[] = [], u = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) o.push(Math.floor(v / 2 ** (8 * i)) & 255); };
  const col = (n: number, w: number, at: Record<number, number> = {}) => {
    let i = 0;
    const zeros = (k: number) => { for (let j = 0; j < 2 && k; j++, k--) { o.push(0); u(0, w); } while (k > 0) { const r = Math.min(128, k); o.push(127 + r); k -= r; } };
    for (const k of Object.keys(at).map(Number)) { zeros(k - i); o.push(0); u(at[k], w); i = k + 1; }
    zeros(n - i);
  };
  const name = 'CitizenManager'; o.push(254); u(name.length | 0x800000, 3); let c = 0x80; for (const ch of name) { o.push((ch.charCodeAt(0) - c) & 255); c = ch.charCodeAt(0); }
  col(NC - 1, 4, { 0: 1, 1: 1 }); for (const w of [1, 1, 2, 1, 1, 1]) col(2, w);
  col(NU - 1, 2, { 4: 0x11, 6: 0x11 }); o.push(0x21); u(1, 3); u(next, 3); o.push(0x01); u(2, 3);
  col(2, 2); col(65535, 4); u(0, 2); u(0, 8); o.push(0, 0);
  const flags = new Uint32Array(49152), citizenUnits = new Uint32Array(49152); flags[1] = flags[2] = 1; citizenUnits[1] = first; citizenUnits[2] = 7;
  return readCitizens({ bytes: Uint8Array.from(o), version: 121034, sections: new Map([['CitizenManager', 0]]) } as never, { flags, citizenUnits } as never).occupancy.residents;
}
function reading() {
  ok(twoHomes(0)[1] === 1 && twoHomes(0)[2] === 1, 'citizens counted by building');
  for (const [what, r] of [['a list that goes on', twoHomes(600_000)], ['a list that starts', twoHomes(0, 600_000)]] as const) ok(r[1] === -1 && r[2] === 1, `${what} past the game's own units (a mod's): that building is unknown, the others are read`);
  // TM:PE's "no limit" on a lane is no 1,000 km/h: the export's figure stays
  const seg = { id: 1, sn: 1, en: 2, name: 'Highway' }, n = (id: number) => [id, { id, srv: 'Road' }] as const, lanes = [{ type: 'Vehicle', vType: 'Car', dir: 'Forward', speed: 2 }];
  const map = { segs: [seg], segTypes: new Map([['Highway', { lanes }]]), nodes: new Map([n(1), n(2)]) }, z = (k: number) => new Uint32Array(k);
  const net = { segFlags: new Uint32Array([0, 1]), segPrefab: new Uint16Array(2), prefabNames: ['Highway'], segFirstLane: new Uint32Array([0, 7]), laneNext: z(8), laneFlags: z(8).fill(1), laneSegment: new Uint16Array(8).fill(1), nodeFlags: z(3), nodeFlags2: z(3), segStart: new Uint16Array([0, 1]), segEnd: new Uint16Array([0, 2]) };
  const speed = (kmh: number) => buildRules(map as never, net as never, Uint8Array.from([0, M.Verified, M.Verified, M.Verified]), { options: { customSpeedLimits: true, vehicleRestrictions: false, junctionRestrictions: false, laneConnector: false, highwayRules: true, allowUTurns: false, restrictionsAggression: 1 },
    speedLimits: [{ lane: 7, kmh }], customDefaultSpeedLimits: [{ prefab: 'Highway', gameUnits: 1.6, kmh: 80 }], vehicleRestrictions: [], junctionRestrictions: [], laneArrows: [], laneConnections: [] } as never, false).speed.get(1);
  ok(speed(120)?.[0] === 120 && !speed(1000), `a lane's own limit counts, "no limit" doesn't turn into the road's default (${speed(120)}, ${speed(1000)})`);
}

await unit();
reading();
await real();
if (failures) { console.error(`\n${failures} .skysave check(s) failed`); process.exit(1); }
console.log('\n.skysave checks passed');
