// Simulation data (.crp) checks against real saves and exports on this computer.
//   npm run check:sim
// Saves:   $CS_SAVES_DIR  (default: the game's Saves folder on macOS)
// Exports: $CSLMAP_DIR    (default: CSLMapView's folder in the game install)
// Pairs that aren't present are reported as skipped, never as passed.
import { gunzipSync } from 'node:zlib';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { gzipSync } from 'node:zlib';
import { parseCity, type CityData } from '../src/parse';
import { loadSim, type SimResult } from '../src/sim';
import { readCrp, openSaveData, ASSET_DATA, section, type SaveData } from '../src/sim/reader';
import { readNet } from '../src/sim/net';
import { readBuildings } from '../src/sim/buildings';
import { readGrids } from '../src/sim/grids';
import { validate } from '../src/sim/validate';
import { buildRules } from '../src/sim/rules';
import { laneStep } from '../src/sim/lanes';
import { readTmpe } from '../src/sim/tmpe';
import { commuteOf, buildingCentres, aggregatePeople } from '../src/sim/people';
import { readCitizens, CF } from '../src/sim/citizens';
import { readCityStats } from '../src/sim/city';
import { lineRidersOf, OTHER } from '../src/sim/riders';
import { AREA_KEYS, areasOf, areaValue } from '../src/sim/areas';
import { coverHalf, localsOn, tripsOf } from '../src/sim/locals';
import { flowOf, FLOW_KINDS, followMap, followOf, jumps, pickMover, GONE } from '../src/sim/follow';
import { FREIGHT, haulFlow, SERVICES } from '../src/sim/hauls';
import { flowRun } from '../src/flow-ui';
import { videoName, videoSize } from '../src/map-video';
import { bySaveDate, sparkline, type SaveRow } from '../src/saves-ui';
import { busyPlaces, parkFee, touristPlaces } from '../src/sim/visit';
import { kindsOf, problemName, problemsOf, SERIOUS } from '../src/sim/problems';
import { vehicleKind, VEHICLE_KINDS } from '../src/sim/vehicles';
import { Router } from '../src/router';
import { trafficFactor } from '../src/sim/traffic';
import { buildCity } from '../src/build';
import { toLngLat } from '../src/geo';
import { inferOneWay } from '../src/oneway';
import { detectTolls } from '../src/tolls';
import { readSaveMap } from '../src/savemap';

const SAVES = process.env.CS_SAVES_DIR ?? path.join(os.homedir(), 'Library/Application Support/Colossal Order/Cities_Skylines/Saves');
const EXPORTS = process.env.CSLMAP_DIR ?? path.join(os.homedir(), 'Library/Application Support/Steam/steamapps/common/Cities_Skylines/CSLMapView');
const WORKSHOP = path.join(os.homedir(), 'Library/Application Support/Steam/steamapps/workshop/content/255710');

let failures = 0, skipped = 0, passed = 0;
const ok = (m: string) => { passed++; console.log('  ✓ ' + m); };
const fail = (m: string) => { failures++; console.error('  ✗ ' + m); };
const skip = (m: string) => { skipped++; console.log('  - skipped: ' + m); };
const check = (cond: boolean, m: string) => (cond ? ok(m) : fail(m));

// exports are stored NFD on macOS; accept either form
const exportFile = (name: string) => { const want = name.normalize('NFC'); const f = existsSync(EXPORTS) ? readdirSync(EXPORTS).find((x) => x.normalize('NFC') === want) : undefined; return f ? path.join(EXPORTS, f) : null; };
const saveFile = (name: string) => { const f = path.join(SAVES, name); return existsSync(f) ? f : null; };
const cities = new Map<string, CityData>();
const city = (f: string) => { if (!cities.has(f)) cities.set(f, parseCity(readFileSync(f, 'utf8'))); return cities.get(f)!; };
const buf = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const sim = (save: string | Uint8Array, c: CityData): Promise<SimResult> => loadSim(buf(typeof save === 'string' ? new Uint8Array(readFileSync(save)) : save), c, () => {});

const REF_EXPORT = '서랑시-20261107-234707.cslmap', REF_SAVE = '!w_nweg_23%002E0%002E1.crp';

async function main() {
  const refE = exportFile(REF_EXPORT), refS = saveFile(REF_SAVE);
  console.log('\n0. Rides on the sample map (no save needed)');
  {
    const c = parseCity(gunzipSync(readFileSync('public/samples/seorang.cslmap.gz')).toString('utf8')), fm = followMap(c), one = [0], none = Uint8Array.of(0);
    // its airplane lines end in lanes the export leaves out: the ride still gets to its stop, across a dotted part
    const rides = c.segs.filter((s) => s.path?.some((x) => fm.segs.has(x)) && fm.nodes.has(s.sn) && fm.nodes.has(s.en)).map((s) => {
      const m = { citizen: one, flags: one, age: one, home: one, work: one, school: one, from: one, to: one, x: [NaN], z: [NaN], aboard: none, waiting: none, taxi: none, start: [0, 1], seg: [s.id], mode: [3], extra: new Map() } as unknown as Parameters<typeof followOf>[0];
      const { pts } = followOf(m, 0, fm, new Map(), new Map())!.steps[0], q = pts.at(-1)!, e = fm.nodes.get(s.en)!, g = toLngLat(e.x, e.z);
      return { id: s.id, gap: Math.hypot(q[0] - g[0], q[1] - g[1]) * 111319.49, cut: jumps(pts).length };
    });
    check(rides.length > 500 && rides.every((r) => r.gap < 20) && [516, 1035].every((id) => rides.find((r) => r.id === id)!.cut > 0), `all ${rides.length} rides get to their stop, at most ${Math.max(...rides.map((r) => r.gap)).toFixed(1)} m from it`);
  }
  console.log('\n1. Matching export and save (CSLMapView "Auto export on saving game" pair)');
  if (!refE || !refS) { skip(`${REF_EXPORT} + ${REF_SAVE} not found`); return report(); }
  const c = city(refE);
  const t0 = performance.now();
  const r = await sim(refS, c);
  const ms = Math.round(performance.now() - t0);
  if (!r.ok) { fail('reference pair failed: ' + r.code + ' ' + r.detail); return report(); }
  check(r.v.verdict === 'match', `verdict match (${r.v.verdict}), loaded in ${ms} ms`);
  check(r.v.nodes.verified === r.v.nodes.exported && r.v.segments.verified === r.v.segments.exported && r.v.buildings.verified === r.v.buildings.exported, `every node (${r.v.nodes.exported}), segment (${r.v.segments.exported}) and building (${r.v.buildings.exported}) matched`);
  check(r.unavailable.length === 0, 'every data section read' + (r.unavailable.length ? ': missing ' + r.unavailable.join(', ') : ''));

  // values shown must equal the decoded save, object by object
  const bytes = new Uint8Array(readFileSync(refS));
  const crp = readCrp(bytes); const de = crp.entries.find((e) => e.type === ASSET_DATA)!;
  const sd = openSaveData(bytes.subarray(de.offset, de.offset + de.size));
  const net = readNet(sd), bld = readBuildings(sd);
  let bad = 0;
  for (let i = 0; i < r.traffic!.ids.length; i++) if (net.segTraffic[r.traffic!.ids[i]] !== r.traffic!.pct[i]) bad++;
  check(bad === 0 && r.traffic!.ids.length === r.v.segments.verified, `traffic: ${r.traffic!.ids.length} values equal NetSegment.m_trafficDensity`);
  check(r.city?.population === 204831, `population ${r.city?.population} = save metadata 204,831`);
  const res = r.buildings!.residents.reduce((s, v) => s + Math.max(0, v), 0);
  check(Math.abs(res - 204831) / 204831 < 0.001, `residents in matched buildings ${res} within 0.1% of the city population`);
  check((r.lines?.length ?? 0) === r.v.lines.verified && r.v.lines.verified === r.v.lines.exported, `ridership for all ${r.v.lines.exported} lines`);
  check((r.tmpe?.segs.filter((s) => s.kmh.length).length ?? 0) > 0, `TM:PE speed limits placed on ${r.tmpe?.segs.filter((s) => s.kmh.length).length} matched segments`);
  // citizens, trips, vehicles and park areas (sim/people.ts), against counts read from this save when the readers were written
  const pp = r.people;
  check(pp?.citizens === 232766 && pp.tourists === 27860 && pp.moving === 47151, `citizens ${pp?.citizens} (tourists ${pp?.tourists}), ${pp?.moving} on the move = 232,766 / 27,860 / 47,151`);
  check(pp?.workHomes.to.length === 96743 && pp.schoolHomes.to.length === 78351 && pp.homeWorks.to.length === 96743 && pp.homeSchools.to.length === 78351, `work links ${pp?.workHomes.to.length} = 96,743, school links ${pp?.schoolHomes.to.length} = 78,351 both ways (every building matched)`);
  check(pp?.vehicleKinds?.bus === 138 && pp.vehicleKinds.train === 96 && pp.vehicleKinds.plane === 13 && pp.vehicleKinds.taxi === 425, `vehicles by kind: bus ${pp?.vehicleKinds?.bus}, train ${pp?.vehicleKinds?.train}, plane ${pp?.vehicleKinds?.plane}, taxi ${pp?.vehicleKinds?.taxi}`);
  check((pp?.lineRiders?.filter(Boolean).length ?? 0) === 31, `${pp?.lineRiders?.filter(Boolean).length} lines with passengers aboard = 31`);
  const centres = buildingCentres(c), one = pp ? commuteOf(pp, centres, 20347, 'workers') : null;
  const back = one ? one.places.reduce((n, p) => n + (commuteOf(pp!, centres, p.id, 'jobs')!.places.find((x) => x.id === 20347)?.n ?? 0), 0) : -1;
  check(one?.total === 1615 && one.places.reduce((n, p) => n + p.n, 0) === 1615 && back === 1615 && commuteOf(pp!, centres, NaN, 'workers') === null && commuteOf(pp!, centres, 49152, 'jobs') === null,
    `one workplace: ${one?.total} employees from ${one?.places.length} homes (median ${Math.round(one?.median ?? 0)} m), and those homes' jobs lead back ${back} times; a bad id gives none`);
  const at = (b: number) => pp!.tourists5.subarray(b * 5, b * 5 + 5).reduce((x, y) => x + y, 0);
  let inTown = 0; for (let b = 1; b < 49152; b++) inTown += at(b);
  check(inTown === 9904, `tourists placed at a building: ${inTown} = 9,904 visiting (this city has no hotels; the rest are on the move)`);
  const none = aggregatePeople(readCitizens(sd, bld).people, null, null, () => false);
  check(none.tourists5.every((x) => x === 0) && none.tourists === pp!.tourists && none.workHomes.to.length === 0, 'unmatched buildings get no tourists or links (the city-wide tourist total stays)');
  const kinds: [string, string][] = [['Camper Van 01', 'car'], ['Tesla Cybertruck_Data', 'car'], ['Tractor', 'truck'], ['Pie Van', 'truck'], ['hotdog-van', 'truck'], ['Motorbike', 'car'], ['cable_car_tr_Data', 'cablecar'], ['Train Cargo', 'train']];
  const wrong = kinds.filter(([n, k]) => VEHICLE_KINDS[vehicleKind(n)] !== k);
  check(wrong.length === 0, 'vehicle kinds from prefab names' + (wrong.length ? ': wrong for ' + wrong.map(([n]) => n).join(', ') : ''));
  const amuse = r.city?.parks?.find((x) => x.id === 126);
  check(r.city?.parks?.length === 7 && amuse?.type === 'amusement' && amuse.level === 5 && amuse.weekResidents === 30 && amuse.weekTourists === 96 && amuse.ticketPrice === 1061,
    `${r.city?.parks?.length} park areas; amusement park L${amuse?.level}, ${amuse?.weekResidents}+${amuse?.weekTourists} visitors last week, price scale ${amuse?.ticketPrice}`);
  check(amuse?.attraction === 1800, `attractiveness ${amuse?.attraction}, as the park's own panel shows it`);
  // on a save of another moment a park needs its id and its place; past the central 25 tiles (121, 122, 127) its place can't be checked
  const kept = (parks: { id: number; x: number; z: number }[]) => readCityStats(sd, parks).parks!.map((x) => x.id).join();
  const moved = c.parks.map((x) => (x.id === 126 ? { ...x, x: x.x - 3000 } : x));
  check(kept(c.parks) === '123,124,125,126' && kept(moved) === '123,124,125', `parks of a near save: ${kept(c.parks)}; without one whose id is now elsewhere: ${kept(moved)}`);
  // the fee isn't in the save (ticketPrice only scales an asset default): it comes out of the week's income, always a whole number of cents here
  const fees = [126, 124, 121, 125, 123].map((id) => { const p = r.ok ? r.city?.parks?.find((x) => x.id === id) : undefined; return p ? parkFee(p) : undefined; });
  check(fees.join() === '2122,566,1200,171,', `park fees from last week's income: ${fees.map((f) => f ?? 'none').join(', ')} cents`);
  // riders: every passenger of the lines' vehicles, with the stop they get off at and the line they take next
  const rd = pp!.riders!, lvs = r.lineVehicles!, names = new Map<number, string>(), onLine = (l: number) => lvs.line.reduce((n, x, i) => n + (x === l ? lvs.riders[i] : 0), 0);
  const all = c.transports.map((l) => ({ l, r: lineRidersOf(rd, l.id, centres, names, c.nodes)! })), aboard = all.reduce((n, x) => n + x.r.total, 0);
  check(aboard > 8000 && all.every(({ l, r }) => r.total === onLine(l.id)), `${aboard} riders on ${all.filter((x) => x.r.total).length} lines, on every line as many as its vehicles carry`);
  check(all.every(({ r }) => [r.flows, r.from, r.to].every((x) => x.reduce((n, f) => n + f.n, 0) + r.outside + r.unknown === r.total)), 'every rider is on the map, outside the city or unknown');
  check(all.every(({ l, r }) => r.next.every((x) => x.line !== l.id && (x.line === OTHER || c.transports.some((t) => t.id === x.line))) && r.off.reduce((n, o) => n + o.change, 0) === r.next.reduce((n, x) => n + x.n, 0)), 'riders change to other lines, each at the stop they get off at');
  let ends = 0; for (const { l } of all) for (let i = rd.start[l.id]; i < rd.start[l.id + 1]; i++) if (l.stops.includes(rd.off[i])) ends++;
  check(ends >= aboard - 2 && all.reduce((n, x) => n + x.r.unknown, 0) < 20, `${ends} of them get off at a stop of their own line`);
  // riders who get off at the terminus, walk to its other platform and board the same line again get off there, not where the second ride ends
  const shuttle = c.transports.find((l) => l.name === '산포서림 1001')!, offAt = (k: number) => { let n = 0; for (let i = rd.start[shuttle.id]; i < rd.start[shuttle.id + 1]; i++) if (rd.off[i] === shuttle.stops[k]) n++; return n; };
  check(offAt(13) === 65 && offAt(6) === 28, `산포서림 1001: ${offAt(13)} get off at its terminus, ${offAt(6)} at a stop past it`);
  const noLine = all.reduce((n, x) => n + (x.r.next.find((q) => q.line === OTHER)?.n ?? 0), 0);
  check(noLine >= 114, `${noLine} change to a service without a line (cable cars, intercity)`);
  check(lineRidersOf(rd, 0, centres, names, c.nodes) === null && lineRidersOf(rd, NaN, centres, names, c.nodes) === null && lineRidersOf(rd, 256, centres, names, c.nodes) === null, 'a bad line id gives none');
  // follow a citizen: the way ahead of everyone on the move, from where they are to the door they are going to
  const mv = pp!.movers!, fm = followMap(c), ways = Array.from(mv.citizen.keys(), (t) => followOf(mv, t, fm, centres, names)!), M_DEG = 111319.49; // metres a degree, at the equator, where the map sits
  const far = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) * M_DEG;
  check(mv.citizen.length === 44268 && ways.every((f) => f.steps.length && f.steps.every((s) => s.pts.length > 1 && s.len >= 0 && s.pts.flat().every(Number.isFinite))), `the way ahead of ${mv.citizen.length} of ${pp!.moving} people on the move is on the map`);
  check(ways.every((f) => f.steps.every((s, i) => !i || far(f.steps[i - 1].pts.at(-1)!, s.pts[0]) < 0.1)), 'each stretch starts where the one before it ends');
  const cut = ways.filter((f) => f.steps.some((s) => jumps(s.pts).length)), dry = cut.filter((f) => f.steps.some((s) => jumps(s.pts).length && s.mode !== 'ride')).length;
  check(cut.length < ways.length * 0.1 && dry < 40, `${cut.length} of them cross a part the map lacks, ${dry} of these not on a ride`);
  check(mv.extra.size > 800 && mv.seg.every((id, i) => mv.mode[i] !== 1 || !mv.extra.has(id)), `nobody drives on the ${mv.extra.size} footpaths inside stations and buildings`);
  // the export repeats road ids in a line's path: a ride is no longer than the roads it runs on, each taken once
  const roadLen = (id: number) => { const q = fm.segs.get(id)?.pts ?? []; return q.reduce((n, a, i) => (i ? n + Math.hypot(a.x - q[i - 1].x, a.z - q[i - 1].z) : 0), 0); }, hopLen = new Map<number, number>();
  for (const s of c.segs) if (s.path) hopLen.set(s.id, s.path.filter((x, i, l) => x !== l[i - 1]).reduce((n, x) => n + roadLen(x), 0));
  let rode = 0, roads = 0; ways.forEach((f, t) => { if (f.steps.some((s) => jumps(s.pts).length)) return; f.steps.forEach((s) => { if (s.mode === 'ride') rode += s.len; }); for (let k = mv.start[t]; k < mv.start[t + 1]; k++) if (mv.mode[k] === 3) roads += hopLen.get(mv.seg[k])!; });
  check(rode > roads * 0.8 && rode < roads, `rides are ${(rode / roads * 100).toFixed(1)}% as long as the roads and tracks under them`);
  const nowIs = (k: string) => ways.filter((f) => f.now === k).length;
  check(nowIs('cycle') > 840 && nowIs('taxi') > 140 && ways.every((f) => f.now !== 'taxi' || !jumps(f.steps[0].pts).length), `${nowIs('cycle')} on a bicycle; ${nowIs('taxi')} waiting for a taxi, shown where they stand`);
  // nobody waiting for a ride first goes back to the middle of the stop: they set off for the nearest point of the way
  const back2 = ways.filter((f, t) => { const s = f.steps[0]; return s.mode === 'ride' && !mv.aboard[t] && Number.isFinite(mv.x[t]) && far(s.pts[0], s.pts[1]) > far(s.pts[0], s.pts[2] ?? s.pts[1]) + 1; }).length;
  check(back2 < 30, `${back2} of ${nowIs('wait')} people waiting pass their own spot again on the way`);
  // the city flow: the same ways, everyone's, with the rides they share kept once; the animation takes all of them to their end
  {
    const fl = flowOf(mv, fm, centres);
    const wayLen = (t: number) => { let n = 0, x = fl.at[t * 2], z = fl.at[t * 2 + 1]; for (let k = fl.start[t]; k < fl.start[t + 1]; k++) for (let i = fl.from[fl.way[k]]; i < fl.from[fl.way[k] + 1]; i++) { n += Math.hypot(fl.pts[i * 2] - x, fl.pts[i * 2 + 1] - z); x = fl.pts[i * 2]; z = fl.pts[i * 2 + 1]; } return n; };
    check(fl.start.length === mv.citizen.length + 1 && ways.every((f, t) => { const l = f.steps.reduce((n, s) => n + s.len, 0); return Math.abs(wayLen(t) - l) < 10 + l * 0.01; }), `city flow: ${fl.start.length - 1} ways as long as the citizens' own, ${fl.way.length} stretches in ${fl.kind.length} pieces`);
    const run = flowRun(fl), first = FLOW_KINDS.map((_, k) => ways.filter((_, t) => fl.kind[fl.way[fl.start[t]]] === k).length);
    check([...run.left].join() === first.join() && first[1] === nowIs('cycle') && first[2] === nowIs('drive') + nowIs('taxi') - ways.filter((f) => f.now === 'taxi' && f.steps[0].mode !== 'drive').length, `at the start ${FLOW_KINDS.map((k, i) => `${first[i]} ${k}`).join(', ')}`);
    let secs = 0, alive = mv.citizen.length, back = false; while (run.step(5) && secs < 9000) { secs += 5; const n = run.left.reduce((a, b) => a + b, 0); if (n > alive) back = true; alive = n; }
    const ended = ways.every((_, t) => { const p = fl.from[fl.way[fl.start[t + 1] - 1] + 1] - 1; return run.dots[t * 4] === fl.pts[p * 2] && run.dots[t * 4 + 1] === fl.pts[p * 2 + 1]; });
    check(!back && secs < 9000 && ended, `everyone gets to the end of their way, the last after ${Math.round(secs / 60)} min at an estimated pace`);
    run.restart(); check([...run.left].join() === first.join(), 'and starts over from where they were');
  }
  // freight and services: each to the door it was going to, without wide gaps, and all of them get there
  for (const [of, kinds, all, shown, waiting] of [['freight', FREIGHT, 1622, 1589, 2194], ['service', SERVICES, 391, 371, 0]] as const) {
    const h = pp!.hauls![of], fl = haulFlow(h, fm, centres), run = flowRun(fl), n = fl.start.length - 1;
    const sum = (k: 'all' | 'shown' | 'waiting') => h.counts.reduce((a, x) => a + x[k], 0);
    check(sum('all') === all && sum('shown') === shown && sum('waiting') === waiting && n === shown && kinds.every((_, k) => run.left[k] === h.counts[k].shown), `${of}: ${sum('all')} on the move, ${n} with a way to show, ${sum('waiting')} not out yet (${kinds.map((k, i) => `${h.counts[i].all} ${k}`).join(', ')})`);
    let wide = 0, off = 0, goals = 0;
    for (let i = 0; i < n; i++) {
      for (let k = h.start[i] + 1; k < h.start[i + 1]; k++) { const ends = (id: number) => fm.segs.get(id)?.pts.map((q) => [q.x, q.z]) ?? h.extra.get(id)!, a = ends(h.seg[k - 1]), b = ends(h.seg[k]); if (Math.min(...[a[0], a.at(-1)!].flatMap((p) => [b[0], b.at(-1)!].map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))) > 1100) wide++; }
      const g = centres.get(h.to[i]), e = fl.from[fl.way[fl.start[i + 1] - 1] + 1] - 1;
      if (g) { goals++; if (Math.hypot(fl.pts[e * 2] - g[0], fl.pts[e * 2 + 1] - g[1]) > 300) off++; }
    }
    let secs = 0; while (run.step(5) && secs < 9000) secs += 5;
    // (a load whose way on from the station isn't planned yet ends there)
    check(!wide && off < goals * 0.07 && secs < 9000, `${of}: ${goals - off} of the ${goals} bound for a building on the map get to it, the last after ${Math.round(secs / 60)} min; ${wide} wide gaps`);
  }
  check(pp!.hauls!.service.counts[0].emergency === 28 && pp!.hauls!.freight.counts[0].imported === 225, 'police cars on a call and goods from outside the city, by the flags the game sets');
  // two readings of the save agree: the line of the vehicle they sit in, and the line of the ride their path is on
  const sat = new Map<number, number>(); all.forEach(({ l, r }) => sat.set(l.id, r.total));
  const rides = new Map<number, number>();
  // (left out: 85 people in a broken bus, which the save gives no line and no place)
  ways.forEach((f, t) => { if (f.now === 'ride' && mv.x[t] === mv.x[t] && f.steps[0].line !== undefined) rides.set(f.steps[0].line, (rides.get(f.steps[0].line) ?? 0) + 1); });
  const riding = [...rides.values()].reduce((a, b) => a + b, 0);
  check(riding > aboard * 0.95 && [...rides].every(([l, n]) => n <= sat.get(l)!), `${riding} of the lines' ${aboard} riders are on a ride of that same line, on no line more than its vehicles carry`);
  const short = ways.filter((f) => f.short).length, late = ways.filter((f) => !f.short && centres.has(f.to) && far(f.steps.at(-1)!.pts.at(-1)!, toLngLat(...centres.get(f.to)!)) > 301).length;
  check(short < ways.length * 0.02 && !late, `${ways.length - short} ways lead to the building they are going to; ${short} stop short of it and say so`);
  const homeId = mv.home.find((b) => b > 0 && b < GONE)!, first = pickMover(mv, homeId, 0, () => 0);
  check([mv.home, mv.work, mv.school, mv.from, mv.to].some((a) => a[first] === homeId) && pickMover(mv, 0.5, 0) === -1 && pickMover(mv, null, 0) >= 0 && followOf(mv, -1, fm, centres, names) === null, 'a citizen of a building is linked to it; nobody for a building without one');
  // residents per 160 m square: every living resident with a matched home once at home, and once by day
  const ar = r.areas!, tot = (k: (typeof AREA_KEYS)[number]) => ar[k].reduce((x, y) => x + y, 0), ppl = readCitizens(sd, bld).people;
  let homed = 0, kids = 0; for (let i = 1; i < ppl.flags.length; i++) if (ppl.flags[i] && !(ppl.flags[i] & (CF.dead | CF.tourist)) && centres.has(ppl.home[i])) { homed++; if (ppl.age[i] < 45) kids++; }
  check(tot('residents') === homed && homed === 204868 && tot('young') === kids && tot('young') + tot('adults') === homed && tot('day') <= homed && tot('day') > homed * 0.95, `${tot('residents')} residents in ${ar.cell.length} squares, ${kids} of them children or teens; ${tot('day')} placed by day`);
  check(ar.cell.every((x, i) => (!i || x > ar.cell[i - 1]) && ar.senior[i] <= ar.adults[i] && ar.graduates[i] <= ar.adults[i] && ar.wealthy[i] <= ar.residents[i] && ar.happy[i] <= ar.residents[i] * 100), 'no square has more of a group than it has people');
  const spot = c.buildings.find((x) => ppl.home.includes(x.id))!, [sx, sz] = centres.get(spot.id)!, sq = ar.cell.indexOf((Math.floor(sz / 160) + 54) * 108 + Math.floor(sx / 160) + 54);
  check(sq >= 0 && ar.residents[sq] > 0, 'a home is counted in the square it stands in');
  const few = { residents: [19], young: [5], senior: [0], adults: [14], graduates: [7], wealthy: [0], happy: [1900], day: [1] };
  check(areaValue(few, 0, 'young') === null && areaValue(few, 0, 'population') === 19 && areaValue(few, 0, 'day') === 0.05, 'no share from fewer than 20 people');
  const panel = r.buildings!.residents.reduce((x, y) => x + Math.max(0, y), 0);
  check(tot('residents') === panel, `the squares hold the ${panel} residents the building panels show`);
  // a home with an adult, a child, someone still moving in, a tourist and a dead citizen; the adult works across the map
  const u32 = (...x: number[]) => Uint32Array.from(x), u16 = (...x: number[]) => Uint16Array.from(x), here = 1;
  const five = { flags: u32(0, here, here, here | CF.movingIn, here | CF.tourist, here | CF.dead), age: u16(0, 100, 10, 100, 100, 100), home: u16(0, 1, 1, 1, 1, 1), work: u16(0, 2, 0, 2, 0, 2), school: new Uint16Array(6) };
  const small = areasOf(five as any, Uint8Array.from([0, 80, 0]), new Map([[1, [-8000, -8000]], [2, [8000, 8000]]]), () => true);
  check([...small.residents].join() === '2,0' && [...small.young].join() === '1,0' && [...small.day].join() === '1,1' && small.happy[0] === 160 && small.cell[0] === 4 * 108 + 4 && small.cell[1] === 104 * 108 + 104, 'people moving in, tourists and the dead are left out, and a worker counts by day where the job is');
  // locals: trips under way, compared with routes. A trip covers its own route; the same roads the other way round are not it
  const lo = pp!.locals!, seq = (t: { start: Uint32Array; seg: Uint16Array }, i: number) => [...t.seg.subarray(t.start[i], t.start[i + 1])];
  const longest = Array.from({ length: lo.drives.start.length - 1 }, (_, i) => i).sort((x, y) => lo.drives.start[y + 1] - lo.drives.start[y] - lo.drives.start[x + 1] + lo.drives.start[x])[0];
  const way = seq(lo.drives, longest).map((seg) => ({ seg, len: 1 }));
  // the same count from the textbook longest common subsequence
  const lcs = (a: number[], b: number[]) => { let row = new Array(b.length + 1).fill(0); for (const x of a) { const nx = [0]; b.forEach((y, k) => nx.push(x === y ? row[k] + 1 : Math.max(row[k + 1], nx[k]))); row = nx; } return row[b.length]; };
  const slow = (w: { seg: number }[]) => { const b = w.map((x) => x.seg); let n = 0; for (let i = 0; i + 1 < lo.drives.start.length; i++) { const k = lcs(seq(lo.drives, i), b); if (k > 1 && k * 2 >= w.length) n++; } return n; };
  const there = coverHalf(lo.drives, way, 2), opposite = coverHalf(lo.drives, [...way].reverse(), 2);
  check(lo.rides.start.length - 1 === 21683 && there >= 1 && there === slow(way) && opposite === slow([...way].reverse()) && opposite < there, `${lo.rides.start.length - 1} residents on transit, ${lo.drives.start.length - 1} vehicles on roads; ${there} go the longest drive's way, ${opposite} the other way`);
  check(coverHalf(lo.drives, [], 2) === 0 && localsOn(lo, { mode: 'walk', legs: [] } as any, new Map()) === undefined, 'no count for an empty route or for walking');
  // out and back over the same roads: each half counts; one shared road doesn't tell which way a vehicle goes
  const toy = (...t: number[][]) => ({ start: Uint32Array.from(t.reduce((o, x) => [...o, o[o.length - 1] + x.length], [0])), seg: Uint16Array.from(t.flat()) });
  const loop = [1, 2, 3, 2, 1].map((seg) => ({ seg, len: 1 })), pairOf = [{ seg: 1, len: 9 }, { seg: 2, len: 1 }];
  check(coverHalf(toy([1, 2, 3], [3, 2, 1], [1, 2]), loop, 2) === 2 && coverHalf(toy([2, 1], [1], [1, 2]), pairOf, 2) === 1 && coverHalf(toy([1]), pairOf, 1) === 1, 'both halves of an out-and-back route count, a single shared road does not');
  const four = [1, 2, 3, 4].map((seg) => ({ seg, len: 1 }));
  check(coverHalf(toy([4, 1, 2, 3], [4, 3, 2, 1], [2, 1, 4]), four, 2) === 2, 'crossing the end of a route before joining its start does not hide the rest');
  // one unit of roads 1 2 3 4: a vehicle at position 2 (index 4, or 5 on its way to the next) has only 3 4 left
  const unit = { start: Int32Array.from([-1, 0]), count: Uint8Array.from([0, 4]), next: Uint32Array.from([0, 0]), posSeg: Uint16Array.from([1, 2, 3, 4]) } as any;
  check([[0, 4], [255, 4], [4, 2], [5, 2], [6, 1]].every(([ix, left]) => tripsOf([1], [ix], unit, () => true).seg.length === left), 'a trip starts at its place in the path, not at the start of the unit');
  // next vehicles: each is on the hop before the stop it heads for, and times grow along the line
  const lv = r.lineVehicles!, router2 = new Router(c, new Map(), inferOneWay(c), detectTolls(c)), arr = router2.arrivals(lv);
  const placed = new Set([...arr.values()].flat().map((x) => x.riders + ':' + x.line));
  check(lv.line.length === 233 && arr.size > 380 && [...arr.values()].every((l) => l.every((x, i) => x.eta >= 0 && x.eta < 7200 && (!i || l[i - 1].eta <= x.eta))), `${lv.line.length} line vehicles, next ones at ${arr.size} stops, soonest first (${placed.size} loads)`);
  const named = [...arr.values()].flat();
  check(named.every((x) => x.to || x.via || x.dir !== undefined), 'every next vehicle says where it goes');
  const l0 = c.transports.find((x) => x.id === lv.line[0])!, k0 = l0.stops.indexOf(lv.stop[0]), etaAt = (k: number) => arr.get(l0.stops[(k0 + k) % l0.stops.length])!.filter((x) => x.line === l0.id && x.riders === lv.riders[0]);
  check(etaAt(0)[0].eta < etaAt(1).at(-1)!.eta, 'a vehicle reaches the stop it heads for before the one after');
  const tb = r.buildings!, roots = new Map(c.buildings.map((b) => [b.id, b.parent || b.id]));
  const sum = tb.tourists!.reduce((a, x) => a + x, 0), top = touristPlaces(tb, (id) => roots.get(id));
  check(sum === 9904 && top.reduce((a, x) => a + x.n, 0) === sum && top[0].group === 25441 && top[0].n === 410 && top.every((x, i) => !i || top[i - 1].n >= x.n),
    `${sum} tourists at ${top.length} places, most (${top[0].n}) at ${top[0].group}`);
  check(touristPlaces(tb, () => undefined).length === 0 && touristPlaces({ ...tb, tourists: undefined }, (id) => id).length === 0, 'places the map does not draw, or a save without tourist counts, list nothing');

  const FUN = ['Commercial', 'Monument', 'Beautification'], srv = new Map(c.buildings.map((b) => [b.id, b.srv]));
  const busy = busyPlaces(tb, (id) => (FUN.includes(srv.get(id)!) ? roots.get(id) : undefined)), seen = busy.reduce((a, x) => a + x.n, 0);
  check(seen === 24243 && busy.every((x, i) => x.n > 0 && x.n <= x.places && (!i || busy[i - 1].n >= x.n)), `${seen} visitors at ${busy.length} shops, parks and sights of the save, drawn on the map or not, never more than fit (${busy[0].n} of ${busy[0].places} at the busiest)`);
  const icons = new Map<string, number>(); for (const m of tb.problems!) for (const k of kindsOf(m)) icons.set(problemName(k), (icons.get(problemName(k)) ?? 0) + 1);
  const major = tb.problems!.filter((m) => m & SERIOUS).length;
  check(tb.problemTotal === 322 && major === 265 && icons.get('Not enough raw materials') === 213 && icons.get('Not enough educated workers') === 86 && icons.get('No electricity') === undefined && icons.get('No water') === 4 && icons.get('On fire') === 1 && !icons.has('Other'),
    `building problems: ${[...icons].map(([k, n]) => `${n} ${k}`).join(', ')}; ${major} major`);
  const iconsOf = (flags: number, p1: bigint, p2 = 0n) => { const m = problemsOf({ flags: [flags], problems1: [p1], problems2: [p2] } as any, 0); return kindsOf(m).map(problemName).join() + (m & SERIOUS ? '!' : ''); };
  check(iconsOf(1, 0x80n) === '' && iconsOf(1, 0x82n | 1n << 62n) === 'No electricity!' && iconsOf(0x40001, 1n | 1n << 63n) === 'Abandoned!' && iconsOf(0x400001, 8n | 1n << 63n) === 'Burned down or collapsed!' && iconsOf(0x400001, 0n) === '' && iconsOf(0x400001, 1n << 28n | 1n << 62n) === 'Flooded!' && iconsOf(1, 0n, 8n) === "Can't be reached" && iconsOf(1, 0x20000n) === 'Other' && iconsOf(1, 0x80n | 1n << 62n) === '',
    'problem icons: switched off is none, an abandoned or burned down building is only that, unknown icons are "Other"');

  console.log('\n2. Same bytes under another name / gzipped');
  const again = await sim(bytes, c);
  check(again.ok && again.v.verdict === 'match' && again.traffic!.ids.length === r.traffic!.ids.length, 'identical result from the same bytes (file names and dates are never read)');
  const gz = await sim(new Uint8Array(gzipSync(bytes)), c);
  check(gz.ok && gz.v.verdict === 'match', 'gzipped save gives the same verdict');

  console.log('\n3. Grid alignment');
  const g = readGrids(sd);
  let on = 0, flip = 0, n = 0;
  for (const b of c.buildings) {
    if (!(bld.flags[b.id] & 1)) continue;
    const x = Math.trunc(bld.posX[b.id] / 38.4 + 128), z = Math.trunc(bld.posZ[b.id] / 38.4 + 128);
    if (x < 0 || x > 255 || z < 0 || z > 255) continue;
    on += g.noise[z * 256 + x]; flip += g.noise[(255 - z) * 256 + x]; n++;
  }
  check(on > flip * 2, `noise is higher on buildings than on the same cells mirrored north-south (${(on / n).toFixed(1)} vs ${(flip / n).toFixed(1)}), so rows run along +z`);
  check(g.soil.length === 4 * 512 * 512 && g.soil.some((v, i) => i % 4 === 0 && v !== 128) && g.groundPollution.every((v, i) => !v || g.soil[4 * i + 2] > 0 || v < 5), 'the soil map is read, and polluted where the pollution grid is');

  console.log('\n3b. Routing rules from the save');
  {
    const rules = buildRules(c, net, validate(c, net, bld, null).m.seg, readTmpe(sd.modData), sd.leftHandTraffic);
    check(rules.summary.oneway > 1000 && rules.summary.speed > 50 && rules.summary.carRestrict > 0 && rules.summary.track > 0, `rules built: ${JSON.stringify(rules.summary)}`);
    const ow = inferOneWay(c), tolls = detectTolls(c), built = buildCity(c, undefined, ow, tolls);
    const plain = new Router(c, built.stopNames ?? new Map(), ow, tolls);
    const ruled = new Router(c, built.stopNames ?? new Map(), ow, tolls);
    ruled.applyRules(rules);
    const edges = (ruled as any).edges as { id: number; a: number; b: number; ow: number; confirmed: boolean; pts: [number, number][]; acc: { drive: boolean }; noCar?: [boolean, boolean] }[];
    check(edges.every((e) => !rules.oneway.has(e.id) || (e.ow === rules.oneway.get(e.id) && e.confirmed)), `every matched one-way edge follows the save's exact direction (${rules.oneway.size})`);
    // export-only inference: evidence from transit vehicles must agree with the save (walking tours aren't evidence)
    const truthBad = [...ow.truth].filter(([id, d]) => rules.oneway.has(id) && rules.oneway.get(id) !== d).length;
    const confirmedBad = [...ow.dir].filter(([id, d]) => ow.source.get(id) === 'transit' && rules.oneway.has(id) && rules.oneway.get(id) !== d).length;
    check(truthBad === 0 && confirmedBad === 0, `export-only one-ways: every transit-backed direction agrees with the save (${ow.truth.size} votes, ${truthBad} wrong; ${confirmedBad} wrong "confirmed" segments)`);
    let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const drivable = edges.filter((e) => e.acc.drive);
    const ends: [number, number][][] = [];
    for (let k = 0; k < 150; k++) { const a = drivable[Math.floor(rnd() * drivable.length)], b = drivable[Math.floor(rnd() * drivable.length)]; ends.push([a.pts[a.pts.length >> 1], b.pts[b.pts.length >> 1]]); }
    // legality: no edge against the exact direction, no car-banned direction, no banned U-turn
    let illegal = 0, changed = 0, found = 0;
    const nodeOf = (ruled as any).nodeIdx as Map<number, number>;
    const bans = new Set(rules.uturnBan.map((u) => u.seg + ':' + nodeOf.get(u.node)));
    for (const [p, q] of ends) {
      const r = (ruled as any).driveRoute(p, q, new Map()) as { path: { e: number; fwd: boolean }[]; bent?: boolean } | null;
      if (!r) continue;
      found++;
      r.path.forEach((st, i) => {
        const e = edges[st.e], o = rules.oneway.get(e.id);
        if (o !== undefined && (st.fwd ? 1 : -1) !== o) illegal++;
        if (e.noCar?.[st.fwd ? 0 : 1]) illegal++;
        const prev = r.path[i - 1];
        if (prev && prev.e === st.e && bans.has(e.id + ':' + (prev.fwd ? e.b : e.a))) illegal++;
      });
      const a = plain.route(p, q, 'drive')[0], b = ruled.route(p, q, 'drive')[0];
      if (a && b && (Math.abs(a.time - b.time) > 0.5 || a.dist !== b.dist)) changed++;
    }
    check(illegal === 0 && found > 100, `${found} drives with the save's rules break none of them (${changed} differ from the export-only router)`);
    // the toggle and clearing restore today's behaviour exactly
    let same = 0, sameOff = 0;
    const ruled2 = new Router(c, built.stopNames ?? new Map(), ow, tolls); ruled2.applyRules(rules);
    for (const [p, q] of ends.slice(0, 40)) {
      const a = JSON.stringify(plain.route(p, q, 'drive'));
      if (a === JSON.stringify(ruled2.route(p, q, 'drive', { rules: false }))) sameOff++;
    }
    ruled2.clearRules();
    for (const [p, q] of ends.slice(0, 40)) if (JSON.stringify(plain.route(p, q, 'drive')) === JSON.stringify(ruled2.route(p, q, 'drive'))) same++;
    check(sameOff === 40, `"rules off" gives exactly the export-only routes (${sameOff}/40)`);
    check(same === 40, `clearing the rules restores exactly the export-only routes (${same}/40)`);
    const metro = ((ruled as any).lines as { mode: string; hops: { time: number }[] }[]).filter((l) => l.mode === 'metro');
    const metroPlain = ((plain as any).lines as { mode: string; hops: { time: number }[] }[]).filter((l) => l.mode === 'metro');
    const tR = metro.reduce((s, l) => s + l.hops.reduce((a, h) => a + h.time, 0), 0), tP = metroPlain.reduce((s, l) => s + l.hops.reduce((a, h) => a + h.time, 0), 0);
    check(rules.summary.track > 0 ? tR > tP : true, `metro ride times follow TM:PE's track limits: ${Math.round(tP)} s → ${Math.round(tR)} s over all metro hops`);
    // TM:PE options decide what applies (this save: speed limits, restrictions and junction rules on; U-turns off; aggression High)
    const tm = readTmpe(sd.modData)!;
    check(!!tm.options && tm.options.customSpeedLimits && tm.options.vehicleRestrictions && tm.options.junctionRestrictions && !tm.options.allowUTurns && tm.options.restrictionsAggression === 2, `TM:PE options read from the save: ${JSON.stringify(tm.options)}`);
    check(rules.restrictFactor === 1000 && !rules.summary.restrictBan, 'High aggression: restricted car lanes cost ×1000 (TM:PE PATHFIND_PENALTIES), not a ban');
    const noSpeed = buildRules(c, net, validate(c, net, bld, null).m.seg, { ...tm, options: { ...tm.options!, customSpeedLimits: false, vehicleRestrictions: false } }, false);
    check(noSpeed.speed.size === 0 && noSpeed.trackLimit.size === 0 && noSpeed.carRestrict.size === 0, 'with TM:PE speed limits and restrictions switched off in the save, none are applied');
    const noOpts = buildRules(c, net, validate(c, net, bld, null).m.seg, { ...tm, options: null }, false);
    check(noOpts.speed.size === 0 && noOpts.uturnBan.length === 0 && noOpts.carRestrict.size === 0 && noOpts.oneway.size === rules.oneway.size, 'unknown TM:PE options: no TM:PE rule applied (exact one-ways still are)');
    // reported drive times never include the restriction penalty
    let inflated = 0;
    for (const [p, q] of ends.slice(0, 60)) {
      const r = (ruled as any).driveRoute(p, q, new Map()) as { path: { e: number; fwd: boolean }[]; time: number } | null;
      if (r && r.path.some((st) => edges[st.e].noCar?.[st.fwd ? 0 : 1]) && r.time > 1e5) inflated++;
    }
    check(inflated === 0, 'reported times never include the ×1000 restriction penalty');
    check(rules.summary.uturnBan > 0, `U-turns banned where TM:PE forbids them: ${rules.summary.uturnBan} segment ends`);
    // Phase 2: lane arrows / connections. Bans must agree with the game: no citizen car trip the game routed makes one
    // (except as its first turn, where TM:PE relaxes arrows), and they must never make a reachable trip unreachable.
    const trips = carTripPaths(sd), segOf = new Map(c.segs.map((x) => [x.id, x]));
    const banSet = new Set(rules.turnBan.map((b) => b.from + ':' + b.node + ':' + b.to));
    let moves = 0, against = 0;
    for (const { segs: t } of trips) for (let i = 2; i < t.length; i++) {
      const a = segOf.get(t[i - 1]), b = segOf.get(t[i]); if (!a || !b) continue;
      const n = [a.sn, a.en].find((x) => x === b.sn || x === b.en); if (n === undefined) continue;
      moves++; if (banSet.has(a.id + ':' + n + ':' + b.id)) against++;
    }
    check(rules.turnBan.length > 0 && against === 0 && moves > 100000, `lane-arrow/connection turn bans (${rules.turnBan.length}) agree with ${trips.length} car trips the game routed (${moves} turns, ${against} against a ban)`);
    // Lane moves (issue #26): where a move names the lanes a connected lane leads to, the game's cars take one of them
    const laneMove = new Map((rules.laneMoves ?? []).map((m) => [m.from + ':' + m.node + ':' + m.to, m]));
    let laneHops = 0, laneAgainst = 0;
    for (const { pos } of trips) for (let i = 2; i < pos.length; i++) { // (not out of the first segment: TM:PE's start lanes)
      const [sa, la] = pos[i - 1], [sb, lb] = pos[i]; if (sa === sb) continue;
      const a = segOf.get(sa), b = segOf.get(sb); if (!a || !b) continue;
      const n = [a.sn, a.en].find((x) => x === b.sn || x === b.en); if (n === undefined) continue;
      const m = laneMove.get(sa + ':' + n + ':' + sb), k = m ? m.lanes.indexOf(la) : -1, tg = k >= 0 ? m!.targets[k] : null;
      if (!tg) continue;
      laneHops++; if (!tg.includes(lb)) laneAgainst++;
    }
    // (1 in the reference save: a car that took another lane than its connection names, for a reason not found)
    check((rules.laneMoves?.length ?? 0) > 0 && laneHops > 50 && laneAgainst <= 1, `lane moves (${rules.laneMoves?.length}) agree with the lanes the game's cars take (${laneHops} moves out of connected lanes, ${laneAgainst} into another lane)`);
    // U-turns: a trip that turns back along a segment shows two positions on it in lanes of opposite direction. At a
    // trip's start and end the game places the car on a lane beside the building, so only mid-trip turns count.
    const uBan = new Set(rules.uturnBan.map((u) => u.seg + ':' + u.node));
    const arrive = (sid: number, lane: number) => {
      const x = segOf.get(sid), l = x && c.segTypes.get(x.name)?.lanes[lane]; if (!x || !l || l.type !== 'Vehicle') return null;
      const d = (net.segFlags[sid] & 16) ? (l.dir === 'Forward' ? 'Backward' : l.dir === 'Backward' ? 'Forward' : l.dir) : l.dir;
      return d === 'Forward' ? x.en : d === 'Backward' ? x.sn : null;
    };
    let uturns = 0, uAgainst = 0;
    for (const { pos } of trips) {
      const veh = pos.map(([sg, l]) => arrive(sg, l) !== null), first = veh.indexOf(true), last = veh.lastIndexOf(true);
      for (let i = first + 2; i < last; i++) {
        const [s1, l1] = pos[i - 1], [s2, l2] = pos[i]; if (s1 !== s2 || l1 === l2) continue;
        const n1 = arrive(s1, l1), n2 = arrive(s2, l2); if (n1 === null || n2 === null || n1 === n2) continue;
        uturns++; if (uBan.has(s1 + ':' + n1)) uAgainst++;
      }
    }
    check(uturns > 20 && uAgainst === 0, `U-turn bans agree with car trips: ${uturns} mid-trip U-turns the game routed, ${uAgainst} at a banned segment end`);
    const noTurns = new Router(c, built.stopNames ?? new Map(), ow, tolls); noTurns.applyRules({ ...rules, turnBan: [], laneMoves: [] });
    let lost = 0, turnChanged = 0;
    for (const [p, q] of ends) {
      const a = noTurns.route(p, q, 'drive')[0], b = ruled.route(p, q, 'drive')[0];
      if (a && !b) lost++;
      if (a && b && a.dist !== b.dist) turnChanged++;
    }
    check(lost === 0, `turn bans and lane moves never make a reachable trip unreachable (${ends.length} drives; ${turnChanged} take another way)`);
    // clearing restores reach and transit exactly too
    const ruled3 = new Router(c, built.stopNames ?? new Map(), ow, tolls); ruled3.applyRules(rules); ruled3.clearRules();
    let reachSame = 0, transitSame = 0;
    for (const [p, q] of ends.slice(0, 15)) {
      const a = plain.reachTimes(p, 'drive', 1800), b = ruled3.reachTimes(p, 'drive', 1800);
      if (a.length === b.length && a.every((v, i) => v === b[i])) reachSame++;
      if (JSON.stringify(plain.route(p, q, 'transit')) === JSON.stringify(ruled3.route(p, q, 'transit'))) transitSame++;
    }
    check(reachSame === 15 && transitSame === 15, `after clearing, reach (${reachSame}/15) and transit routes (${transitSame}/15) equal the export-only router`);
  }

  console.log('\n3c. Traffic-aware routing (estimate from the save\'s densities)');
  {
    const f = Array.from({ length: 101 }, (_, d) => trafficFactor(d));
    check(f[0] === 1 && f.every((v, i) => v >= 1 && v <= 4.8 && (i === 0 || v >= f[i - 1])) && trafficFactor(NaN) === 1, `density → time factor is ≥ 1, capped, non-decreasing (1 at 0–5 %, ${f[50].toFixed(2)} at 50 %, ${f[80].toFixed(2)} at 80 %, ${f[100].toFixed(2)} at 100 %)`);
    const rules = buildRules(c, net, validate(c, net, bld, null).m.seg, readTmpe(sd.modData), sd.leftHandTraffic);
    const ow = inferOneWay(c), tolls = detectTolls(c), built = buildCity(c, undefined, ow, tolls);
    const mk = () => { const x = new Router(c, built.stopNames ?? new Map(), ow, tolls); x.applyRules(rules); return x; };
    const base = mk(), tr = mk();
    tr.applyTraffic(r.traffic!.ids, r.traffic!.pct);
    const edges = (tr as any).edges as { id: number; tf?: number; acc: { drive: boolean }; pts: [number, number][] }[];
    const verified = new Set(r.traffic!.ids);
    check(edges.every((e) => e.tf === undefined || (verified.has(e.id) && e.acc.drive)), `traffic factors only on matched drivable roads (${edges.filter((e) => e.tf !== undefined).length} roads)`);
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const drivable = edges.filter((e) => e.acc.drive);
    const ends: [number, number][][] = [];
    for (let k = 0; k < 120; k++) { const a = drivable[Math.floor(rnd() * drivable.length)], b = drivable[Math.floor(rnd() * drivable.length)]; ends.push([a.pts[a.pts.length >> 1], b.pts[b.pts.length >> 1]]); }
    // switched off (the default), nothing changes
    let offSame = 0;
    for (const [p, q] of ends.slice(0, 40)) if (JSON.stringify(base.route(p, q, 'drive')) === JSON.stringify(tr.route(p, q, 'drive'))) offSame++;
    check(offSame === 40, `traffic loaded but switched off: drive routes identical (${offSame}/40)`);
    tr.setTraffic(true);
    // switched on: never faster than without; the comparison time is the same route without traffic; rules still hold
    let found = 0, slower = 0, pathChanged = 0, badCmp = 0, faster = 0, illegal = 0, laneIllegal = 0;
    const nodeIds = (tr as any).nodeIds as number[], laneMoveOf = new Map((rules.laneMoves ?? []).map((m) => [m.from + ':' + m.node + ':' + m.to, m]));
    const nodeOf = (tr as any).nodeIdx as Map<number, number>;
    const uBan = new Set(rules.uturnBan.map((u) => u.seg + ':' + nodeOf.get(u.node))), tBan = new Set(rules.turnBan.map((b) => b.from + ':' + nodeOf.get(b.node) + ':' + b.to));
    for (const [p, q] of ends) {
      const a = base.route(p, q, 'drive')[0], b = tr.route(p, q, 'drive')[0];
      if (!a || !b) { if (!!a !== !!b) illegal++; continue; }
      found++;
      if (b.baseTime === undefined || b.trafficShare === undefined || b.time < b.baseTime - 1e-6) badCmp++;
      // the traffic route can't beat the best route without traffic, up to the search's own access costing (joining
      // a road farther out counts double while searching, once in the shown time)
      if (b.baseTime! < a.time - Math.max(15, 0.03 * a.time)) faster++;
      if (b.time > a.time + 30) slower++;
      const same = JSON.stringify(a.legs.map((l) => l.coords)) === JSON.stringify(b.legs.map((l) => l.coords));
      if (!same) pathChanged++;
      else if (Math.abs(b.baseTime! - a.time) > 1e-6) badCmp++;
      const path = ((tr as any).driveRoute(p, q, new Map()) as { path: { e: number; fwd: boolean }[] } | null)?.path ?? [];
      path.forEach((st, i) => {
        const e = (tr as any).edges[st.e], o = rules.oneway.get(e.id), prev = path[i - 1];
        if (o !== undefined && (st.fwd ? 1 : -1) !== o) illegal++;
        if (prev && prev.e === st.e && uBan.has(e.id + ':' + (prev.fwd ? e.b : e.a))) illegal++;
        if (prev && i > 1 && prev.e !== st.e && tBan.has((tr as any).edges[prev.e].id + ':' + (prev.fwd ? (tr as any).edges[prev.e].b : (tr as any).edges[prev.e].a) + ':' + e.id)) illegal++;
      });
      // and the lanes TM:PE's lane connections leave a car in (the first turn starts in any lane)
      let mask = -1;
      for (let i = 2; i < path.length; i++) {
        const pe = (tr as any).edges[path[i - 1].e], e = (tr as any).edges[path[i].e];
        if (pe === e) { mask = -1; continue; }
        const m = laneMoveOf.get(pe.id + ':' + nodeIds[path[i - 1].fwd ? pe.b : pe.a] + ':' + e.id);
        const next = m ? laneStep(m, mask) : 0;
        if (next === -1) { illegal++; laneIllegal++; break; }
        mask = next === 0 ? -1 : next;
      }
    }
    check(found > 100 && badCmp === 0 && faster === 0, `traffic on: ${found} drives; the without-traffic time is the same route's, never better than the best route without traffic`);
    check(illegal === 0 && laneMoveOf.size > 0, `traffic never overrides a rule: no one-way, U-turn, lane-arrow or lane-connection ban broken (${laneIllegal} lane), no trip lost or gained`);
    check(slower > 0 && pathChanged > 0, `traffic changes ETAs and paths: ${slower} drives at least 30 s slower, ${pathChanged} take another way`);
    // other modes are untouched
    let other = 0;
    for (const [p, q] of ends.slice(0, 12)) for (const m of ['walk', 'bike', 'transit'] as const) if (JSON.stringify(base.route(p, q, m)) === JSON.stringify(tr.route(p, q, m))) other++;
    check(other === 36, `walking, cycling and transit unchanged with traffic on (${other}/36)`);
    // reach follows the same switch: every node is reached no sooner than without traffic
    let early = 0, reachCmp = 0;
    for (const [p] of ends.slice(0, 8)) {
      const a = base.reachTimes(p, 'drive', 1800), b = tr.reachTimes(p, 'drive', 1800);
      for (let i = 0; i < a.length; i++) { if (b[i] < a[i] - 1e-6) early++; if (Number.isFinite(b[i])) reachCmp++; }
    }
    check(early === 0 && reachCmp > 1000, `reach with traffic: no node reached sooner than without (${reachCmp} node times)`);
    tr.setTraffic(false);
    let restored = 0;
    for (const [p, q] of ends.slice(0, 30)) if (JSON.stringify(base.route(p, q, 'drive')) === JSON.stringify(tr.route(p, q, 'drive'))) restored++;
    tr.setTraffic(true); tr.clearTraffic();
    for (const [p, q] of ends.slice(30, 45)) if (JSON.stringify(base.route(p, q, 'drive')) === JSON.stringify(tr.route(p, q, 'drive'))) restored++;
    check(restored === 45, `switching traffic off, or removing it, restores the routes exactly (${restored}/45)`);
  }

  console.log('\n4–5. Export and save from different moments');
  for (const [e, s, want, label] of [
    ['서랑시-20260912-235951.cslmap', REF_SAVE, 'near', 'older export, newer save'],
    [REF_EXPORT, '!w_nweg_22%002E8.crp', 'near', 'newer export, older save'],
    [REF_EXPORT, '!w_nweg_21%002E3.crp', 'incompatible', 'same city, months apart'],
  ] as const) {
    const ef = exportFile(e), sf = saveFile(s);
    if (!ef || !sf) { skip(label); continue; }
    const rr = await sim(sf, city(ef));
    const v = rr.ok ? rr.v : rr.v;
    check(!!v && v.verdict === want, `${label}: ${v?.verdict} (${v?.reason}), worst share ${v ? Math.min(v.share.nodes, v.share.segments, v.share.buildings).toFixed(3) : '?'}`);
    if (rr.ok && rr.traffic) {
      // per-object guard: everything attached is individually verified, rules included
      const { m } = validate(city(ef), readNetOf(sf), readBldOf(sf), null);
      const sdx = readSd(sf), rl = buildRules(city(ef), readNet(sdx), m.seg, readTmpe(sdx.modData), sdx.leftHandTraffic);
      const ruleSegs = [...rl.oneway.keys(), ...rl.speed.keys(), ...rl.carRestrict.keys(), ...rl.trackLimit.keys(), ...rl.uturnBan.map((u) => u.seg)];
      check(ruleSegs.every((id) => m.seg[id] === 1), `${label}: routing rules only on matched segments (${new Set(ruleSegs).size} segments)`);
      check([...rr.traffic.ids].every((id) => m.seg[id] === 1) && [...(rr.buildings?.ids ?? [])].every((id) => m.bld[id] === 1), `${label}: values attached only to matched objects (${rr.traffic.ids.length} roads, ${rr.buildings?.ids.length ?? 0} buildings)`);
    }
  }

  console.log('\n6. A different city');
  const other = saveFile('!u_qudacity_01%002E03.crp');
  if (!other) skip('Quda City save'); else { const rr = await sim(other, c); check(!rr.ok && rr.code === 'incompatible' && rr.v?.reason === 'different-city', `rejected: ${rr.ok ? 'accepted!' : rr.v?.reason}`); }

  console.log('\n7. Missing or malformed data');
  const tr = await sim(bytes.subarray(0, 20_000_000), c);
  check(!tr.ok && tr.code === 'truncated', `truncated save → ${tr.ok ? 'ok?' : tr.code}`);
  const junk = await sim(new TextEncoder().encode('not a save at all'), c);
  check(!junk.ok && junk.code === 'not-crp', `random bytes → ${junk.ok ? 'ok?' : junk.code}`);
  const flipped = bytes.slice(); flipped.fill(0x7f, de.offset + 13_000_000, de.offset + 13_000_400);
  // damaged bytes must never surface as values: the checksum the game stored for the data block catches them
  const fr = await sim(flipped, c);
  check(!fr.ok && fr.code === 'damaged', `400 corrupted bytes in building data → ${fr.ok ? 'accepted!' : fr.code} (the game's MD5 of the data block no longer matches)`);
  const f2 = bytes.slice(); f2[de.offset + 30_000_000] ^= 1; // one flipped bit deep in the vehicle data
  const fr2 = await sim(f2, c);
  check(!fr2.ok && fr2.code === 'damaged', `one flipped bit → ${fr2.ok ? 'accepted!' : fr2.code}`);
  // the same save saying it is of another format, its checksum made one that isn't looked at
  const odd = bytes.slice(); odd[Buffer.from(odd.buffer).indexOf(de.checksum)] = 0x7a; new DataView(odd.buffer).setUint32(de.offset, 117000);
  const ot = await sim(odd, c);
  check(!ot.ok && ot.code === 'unsupported-version', `an unknown format → ${ot.ok ? 'ok?' : ot.code}`);
  // an earlier build of Race Day: the same but for the routes of races. A save says its format three times: at its start,
  // after the metadata and before the managers
  new DataView(odd.buffer).setUint32(de.offset, 121034);
  for (let i = 0, at = de.offset; i < 3; i++, at += 4) { at = Buffer.from(odd.buffer).indexOf(Uint8Array.of(0, 1, 0xd8, 0xca), at); new DataView(odd.buffer).setUint32(at, 121033); }
  const race = await sim(odd, c);
  check(race.ok && race.v.verdict === 'match' && race.unavailable.length === 0, `the same save as format 121033 → ${race.ok ? race.v.verdict + (race.unavailable.length ? ', missing ' + race.unavailable.join(', ') : '') : race.code}`);
  const asset = existsSync(path.join(WORKSHOP, '1174471092/Damaged Road.crp')) ? path.join(WORKSHOP, '1174471092/Damaged Road.crp') : null;
  if (!asset) skip('workshop asset .crp'); else { const rr = await sim(asset, c); check(!rr.ok && rr.code === 'not-save', `asset package → ${rr.ok ? 'ok?' : rr.code}`); }

  console.log('\n8. Format 118011 (previous game build) pair');
  const e118 = exportFile('서랑시-20260308-151443.cslmap'), s118 = saveFile('!w_nweg_21%002E2.crp');
  if (!e118 || !s118) skip('118011 pair'); else { const rr = await sim(s118, city(e118)); check(rr.ok && rr.v.verdict === 'match' && rr.unavailable.length === 0, `118011 pair: ${rr.ok ? rr.v.verdict + (rr.unavailable.length ? ', missing ' + rr.unavailable.join(', ') : '') : rr.code}`); }
  // no export of the same moment as a 117013 save is known: it is opened as a map itself (its .cslmap is four days younger)
  const old = saveFile('20240914_11pm.crp');
  if (!old) skip('117013 save'); else {
    const b = new Uint8Array(readFileSync(old)), m = readSaveMap(b, JSON.parse(readFileSync('src/asset-names.json', 'utf8'))), rr = await sim(b, m);
    check(rr.ok && rr.v.verdict === 'match' && rr.unavailable.length === 0, `117013 save over its own map: ${rr.ok ? rr.v.verdict + (rr.unavailable.length ? ', missing ' + rr.unavailable.join(', ') : '') : rr.code}`);
  }
  report();
}

/** Citizens' car trips from the save's PathManager (lane types Vehicle+Pedestrian, vehicle type Car): segment sequences.
 *  These paths come from TM:PE's own pathfinder, which makes private cars obey lane arrows (CustomPathFind). */
function carTripPaths(sd: SaveData): { segs: number[]; pos: [number, number][] }[] {
  const sec = section(sd, 'PathManager')!; const s = sec.s;
  const N = 262144, sim = s.eaU16(N - 1);
  const units = new Map<number, { lt: number; vt: number; next: number; pos: [number, number][] }>();
  for (let i = 1; i < N; i++) {
    if (!sim[i - 1]) continue;
    s.u8(); const lt = s.u8(), vt = s.u32(), pc = s.u8(), next = s.u24(); s.u32(); s.f32(); s.u8();
    const pos: [number, number][] = []; for (let k = 0; k < pc; k++) { const seg = s.u16(); s.u8(); pos.push([seg, s.u8()]); }
    units.set(i, { lt, vt, next, pos });
  }
  const isNext = new Set([...units.values()].map((u) => u.next));
  const out: { segs: number[]; pos: [number, number][] }[] = [];
  for (const [id, u] of units) {
    if (isNext.has(id) || (u.lt & 3) !== 3 || !(u.vt & 1)) continue; // trip heads only
    const pos: [number, number][] = []; const seen = new Set<number>();
    for (let x: number | undefined = id; x && !seen.has(x); x = units.get(x)?.next) { seen.add(x); pos.push(...(units.get(x)?.pos ?? [])); }
    const segs = pos.map((p) => p[0]);
    out.push({ segs: segs.filter((v, k) => k === 0 || v !== segs[k - 1]), pos });
  }
  return out;
}

function readSd(f: string) { const b = new Uint8Array(readFileSync(f)); const e = readCrp(b).entries.find((x) => x.type === ASSET_DATA)!; return openSaveData(b.subarray(e.offset, e.offset + e.size)); }
const readNetOf = (f: string) => readNet(readSd(f));
const readBldOf = (f: string) => readBuildings(readSd(f));

function report() {
  console.log(`\nsim: ${passed} passed, ${failures} failed, ${skipped} skipped`);
  if (failures) process.exit(1);
}

// a video of the map: even sides no longer than 1920, and a file name any system takes
check(videoSize(2560, 1600).join() === '1920,1200' && videoSize(751, 1625).join() === '752,1626', 'video sizes are even and at most 1920');
check(videoName('A/B: "C"?', 'mp4') === 'A B C.mp4' && videoName('//', 'webm') === 'city.webm', 'video file names hold no reserved characters');
// several saves side by side: by in-game time, one picked twice once; a chart leaves a gap where a save lacks the figure
{
  const row = (file: string, at: number, population: number) => ({ files: [file], at, b: { stats: { population }, lines: null } }) as unknown as SaveRow;
  check(bySaveDate([row('b', 2, 20), row('a', 1, 10), row('b copy', 2, 20), row('c', 2, 21)]).map((r) => r.files.join('=')).join() === 'a,b=b copy,c', 'saves go by their date in the game, the same one once');
  const s = sparkline([0, 1, 2, 4], [10, 20, null, 15]), flat = sparkline([5, 5], [3, 3]);
  check(s.x.join() === '0,25,50,100' && s.y.join() === '92,8,,50' && s.d === 'M0.00 92.00L25.00 8.00M100.00 50.00h0' && flat.d === 'M50.00 50.00L50.00 50.00', 'a figure\'s line: placed by time, lowest to highest, with a gap where a save has none');
}
await main();
