// Route ends on motorways, ramps and highways (issue #16).
// A trip whose start or destination the user put on a motorway, ramp or highway starts or ends on that road, in the
// direction it may be driven; a pin merely near one keeps the usual joins (the nearest ordinary roads).
//   npm run check:route-ends [-- file.cslmap]   (the sample city when no file is given)
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseCity, type CityData, type CNode, type CSeg, type CSegType } from '../src/parse';
import { buildCity, classify, laneInfo } from '../src/build';
import { Router, type Route } from '../src/router';
import { inferOneWay, type OneWayResult } from '../src/oneway';
import { detectTolls } from '../src/tolls';
import { fromLngLat, nearestOnLine, type XY } from '../src/geo';
import catalog from '../src/lane-catalog.json';

let failures = 0;
const fail = (m: string) => { failures++; console.error('  ✗ ' + m); };
const pct = (a: number, b: number) => `${a}/${b} (${b ? ((100 * a) / b).toFixed(1) : '0'}%)`;
const xy = (ll: number[]) => fromLngLat(ll[0], ll[1]);
/** the drawn route between the pins (coords[0] and the last are the pins themselves) */
const line = (r: Route) => r.legs.flatMap((l) => l.coords).slice(1, -1).map(xy);
const types = (catalog as any).types as Record<string, { h?: number; lanes: [string, string, string, number, number, number][] }>;
const segType = (name: string): CSegType => ({ name, highway: !!types[name].h, lanes: types[name].lanes.map(([type, vType, dir, pos, width, speed]) => ({ type, vType, dir, pos, width, speed })) });

// ------------------------------------------------------------------ 1. made-up networks
/** a city from nodes [id, x, z, y?] and segments [id, sn, en, prefab, points?]; one-way directions exact (as from a .cmm) */
function toy(nodes: [number, number, number, number?][], segs: [number, number, number, string, [number, number][]?][], transports: object[] = []) {
  const N = new Map<number, CNode>(nodes.map(([id, x, z, y = 0]) => [id, { id, x, y, z, ug: false, srv: 'Road', subsrv: 'None', dist: 0, og: y === 0, elev: 0 }]));
  const S: CSeg[] = segs.map(([id, sn, en, name, mid = []]) => {
    const a = N.get(sn)!, b = N.get(en)!;
    return { id, sn, en, icls: /Highway/.test(name) ? 'Highway' : 'Small Road', width: types[name].lanes.reduce((w, l) => Math.max(w, Math.abs(l[3]) + l[4] / 2), 0) * 2, name, customName: name, path: null,
      pts: [{ x: a.x, y: a.y, z: a.z }, ...mid.map(([x, z]) => ({ x, y: (a.y + b.y) / 2, z })), { x: b.x, y: b.y, z: b.z }] };
  });
  const city = { name: 'toy', generated: '', seaLevel: 0, nodes: N, segs: S, buildings: [], segTypes: new Map(S.map((s) => [s.name, segType(s.name)])), districts: [], parks: [], transports,
    height: new Float32Array(1081 * 1081), water: new Float32Array(1081 * 1081), terrainSize: 1081, forest: new Uint8Array(512 * 512), forestSize: 512 } as unknown as CityData;
  // one-way: from the prefab's car lanes (all forward = start→end), marked exact so it is never driven against
  const ow: OneWayResult = { dir: new Map(), source: new Map(), truth: new Map(), stats: { oneway: 0, groups: 0, conflicts: 0, bySource: { transit: 0, keepright: 0, prior: 0, exact: 0 } } };
  for (const s of S) { const d = new Set(types[s.name].lanes.filter((l) => l[1] === 'Car' && l[0] === 'Vehicle').map((l) => l[2])); if (d.size === 1 && d.has('Forward')) { ow.dir.set(s.id, 1); ow.source.set(s.id, 'exact'); } }
  return new Router(city, new Map(), ow);
}
const startsOn = (r: Route | undefined, p: XY) => !!r && Math.hypot(line(r)[0][0] - p[0], line(r)[0][1] - p[1]) < 1;
const endsOn = (r: Route | undefined, p: XY) => !!r && Math.hypot(line(r).at(-1)![0] - p[0], line(r).at(-1)![1] - p[1]) < 1;

function unit() {
  console.log('made-up networks');
  // 'Avoid highways' where a highway bridge is the only way off an island (z >= 0, x = 0): it is taken and said, and the
  // trip doesn't start at a junction afour the water instead
  const isle = toy([[1, 0, 0], [2, 0, 300], [3, 300, 300], [4, 300, 0], [5, 1300, 0]], [[1, 1, 2, 'Basic Road'], [2, 2, 3, 'Highway'], [3, 3, 4, 'Basic Road'], [4, 4, 5, 'Basic Road'], [5, 3, 2, 'Highway']]);
  const off = isle.route([0, 50], [1200, 0], 'drive', { avoidHighways: true })[0];
  if (!off || !startsOn(off, [0, 50]) || Math.round(off.highwayLeft ?? 0) !== 300) fail(`off an island only by highway: ${JSON.stringify(off && [line(off)[0], off.highwayLeft])}`);
  // nor is a one-way road driven against to save a few metres of highway, even one whose direction is a guess
  const close = toy([[1, 0, 0], [2, 300, 0], [3, 360, 0], [4, 700, 0], [5, 300, 200], [6, 360, 200]], [[1, 1, 2, 'Basic Road'], [2, 2, 3, 'Highway'], [3, 3, 4, 'Basic Road'], [4, 2, 5, 'Basic Road'], [5, 6, 5, 'Oneway Road'], [6, 6, 3, 'Basic Road']]);
  Object.assign((close as any).edges.find((e: any) => e.id === 5), { sure: false, confirmed: false });
  if (close.route([50, 0], [650, 0], 'drive', { avoidHighways: true })[0]?.legs[0].roads?.some((r) => r.seg === 5)) fail('avoiding a highway drove against a one-way road');
  // turning afour the other traffic takes longer: left where cars keep right, right where they keep left
  const four = toy([[1, 0, 0], [2, -300, 0], [3, 300, 0], [4, 0, 300], [5, 0, -300]], [[1, 2, 1, 'Basic Road'], [2, 1, 3, 'Basic Road'], [3, 1, 4, 'Basic Road'], [4, 1, 5, 'Basic Road']]);
  const turns = () => [[0, 250], [0, -250]].map((to) => four.route([-250, 0], to as XY, 'drive')[0].time), onRight = turns(); (four as any).leftHand = true;
  const onLeft = turns();
  if (Math.abs(onRight[0] - onRight[1]) < 1 || Math.abs(onRight[0] - onLeft[1]) > 0.01 || Math.abs(onRight[1] - onLeft[0]) > 0.01) fail(`turns on the left are those on the right the other way round: ${onRight} | ${onLeft}`);

  {
    // a quarter of streets without cars, reached from the road at (0, 0) only: the car waits there and the rest is walked along
    // the streets, not straight through the houses; within the quarter it is quicker to walk all the way
    const ped = 'Small Pedestrian Street 01';
    const quarter = toy([[1, 0, 0], [2, 0, -3000], [3, 200, 0], [4, 200, 300], [5, 500, 300]], [[1, 2, 1, 'Basic Road'], [2, 1, 3, ped], [3, 3, 4, ped], [4, 4, 5, ped]]);
    const car = quarter.route([0, -2900], [450, 305], 'drive')[0], w = car?.walks?.[0], on = w?.coords.map(xy) ?? [];
    if (car?.walks?.length !== 1 || w!.at !== 'end' || Math.abs(w!.dist - 755) > 2 || !on.some((p) => Math.hypot(p[0] - 200, p[1] - 300) < 1)) fail(`the walk from the car into a quarter without cars: ${JSON.stringify(car?.walks)}`);
    if (car && (Math.abs(car.dist - 2900 - 755) > 2 || Math.hypot(...xy(car.legs[0].coords.at(-1)!)) > 1)) fail(`the drive ends where the street without cars begins: ${car.dist} m, ${xy(car.legs[0].coords.at(-1)!)}`);
    const back = quarter.route([450, 305], [0, -2900], 'drive')[0];
    if (back?.walks?.[0]?.at !== 'start' || Math.hypot(...xy(back.legs[0].coords[0])) > 1 || Math.hypot(xy(back.walks[0].coords[0])[0] - 450, xy(back.walks[0].coords[0])[1] - 305) > 1) fail(`the walk out of a quarter without cars: ${JSON.stringify(back?.walks)}`);
    const inside = quarter.route([200, 100], [450, 305], 'drive');
    if (inside.length !== 1 || !inside[0].carFree || inside[0].mode !== 'walk') fail(`within a quarter without cars one walks: ${JSON.stringify(inside.map((r) => [r.mode, r.dist]))}`);
    const via = quarter.routeVia([[0, -2900], [450, 305], [0, -2000]], 'drive')[0];
    if (via?.walks?.map((x) => x.at + x.stop).join() !== 'end1,start1') fail(`a stop in a quarter without cars: ${JSON.stringify(via?.walks)}`);
    // streets without cars that no road meets: within them one walks; from outside, the last piece is a walk the map has no
    // way for, never a line drawn as if driven
    const apart = toy([[1, 0, 0], [2, 0, -3000], [3, 300, 0], [4, 300, 300], [5, 600, 300]], [[1, 2, 1, 'Basic Road'], [3, 3, 4, ped], [4, 4, 5, ped]]);
    const within = apart.route([300, 100], [450, 300], 'drive');
    if (within.length !== 1 || !within[0].carFree) fail(`streets no road meets are walked: ${JSON.stringify(within.map((r) => [r.mode, r.dist, r.walks]))}`);
    const into = apart.route([0, -2900], [300, 100], 'drive')[0], end = into && line(into).at(-1)!;
    if (!into?.walks?.[0]?.straight || Math.hypot(end[0], end[1]) > 1) fail(`a place no road meets: the drive ends on the road: ${JSON.stringify([end, into?.walks])}`);
    // with a road on either side of the quarter, the car is driven on from where it was left
    const two = toy([[1, -150, 0], [2, 0, 200], [3, 150, 0], [4, -150, -3000], [5, 150, -3000]], [[1, 1, 2, ped], [2, 2, 3, ped], [3, 4, 1, 'Basic Road'], [4, 5, 3, 'Basic Road'], [5, 4, 5, 'Basic Road']]);
    const on2 = two.routeVia([[-150, -2000], [0, 200], [150, -2000]], 'drive')[0], ll = on2?.legs[0].coords.map(xy) ?? [];
    if (!ll.length || ll.some((p, i) => i && Math.abs(p[0] - ll[i - 1][0]) > 1 && Math.min(p[1], ll[i - 1][1]) > -2999)) fail(`the car moved by itself at a stop: ${JSON.stringify(ll)}`);
    // nor does it cross over when no road meets the streets at the stop
    const gap = toy([[1, -150, 0], [2, 0, -50], [3, 0, 50], [4, -150, -3000], [5, 155, -3000], [6, 155, 0]], [[1, 2, 3, ped], [2, 4, 1, 'Basic Road'], [3, 5, 6, 'Basic Road'], [4, 4, 5, 'Basic Road']]);
    for (const stop of [[0, 0], [4, 0]] as XY[]) {
      const on3 = gap.routeVia([[-150, -2000], stop, [155, -2000]], 'drive')[0], ll = on3?.legs[0].coords.map(xy) ?? [];
      if (!ll.length || ll.some((p, i) => i && Math.abs(p[0] - ll[i - 1][0]) > 1 && Math.min(p[1], ll[i - 1][1]) > -2999)) fail(`the car crossed over by itself at a stop: ${JSON.stringify(ll)}`);
    }
    // a street with cars beside the place is used as ever
    if (quarter.route([20, -100], [0, -2900], 'drive')[0]?.walks) fail('a place on an ordinary road is walked to');
  }

  // an airport's concourse (issue #209): a few paths of their own beside the station, far from the streets. The train is
  // boarded and left there; whoever walks still starts from the streets
  const street = [...Array(45).keys()], air = toy([...street.map((i): [number, number, number] => [i + 1, i * 40, 0]), [100, 0, 1500], [101, 40, 1500], [102, 80, 1500], [200, 40, 1520], [201, 1000, 20]],
    [...street.slice(1).map((i): [number, number, number, string] => [i, i, i + 1, 'Basic Road']), [100, 100, 101, 'Basic Road'], [101, 101, 102, 'Basic Road']], [{ id: 1, name: 'Airport line', type: 'Train', color: [0, 0, 0], stops: [200, 201] }]);
  for (const [a, b] of [[[40, 1510], [1000, 5]], [[1000, 5], [40, 1510]]] as XY[][]) {
    const t = air.route(a, b, 'transit')[0], w = air.route(a, b, 'walk')[0];
    if (t?.legs.filter((l) => l.kind === 'ride').length !== 1 || t.dist - t.legs.find((l) => l.kind === 'ride')!.dist > 200) fail(`the train of an airport: ${JSON.stringify(t && t.legs.map((l) => [l.kind, Math.round(l.dist)]))}`);
    if (!w || w.dist < 1400) fail(`walking from an airport: ${w?.dist}`);
    if (air.bestTrip(a, b)?.how !== 'transit') fail('the best trip from an airport is its train');
  }

  const hall = air.bestTrip([0, 1500], [80, 1500]), hallLen = hall ? hall.coords.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - hall.coords[i][0], q[1] - hall.coords[i][1]), 0) : 0;
  if (hall?.how !== 'walk' || hall.time > 90 || hallLen < 70 || hallLen > 100) fail(`a walk within the concourse is drawn as it is timed: ${hall?.how} ${hall?.time} s, ${Math.round(hallLen)} m`);

  // A retaining wall can be part of a driveable highway prefab or a standalone decoration.
  const wallClass = (name: string, icls: string, st?: CSegType) =>
    classify({ id: 1, sn: 1, en: 2, name, icls, width: 8, customName: '', pts: [], path: null }, st, laneInfo(st)).cls;
  if (wallClass('4L Oneway over Wall_Data', 'Highway', segType('Highway')) !== 'motorway') fail('a highway over a wall should remain a motorway');
  if (wallClass('Ramp over a Concrete wall_Data', 'Highway', segType('HighwayRamp')) !== 'motorway_link') fail('a ramp over a wall should remain a ramp');
  // quays: a wall in the first game, roads and promenades in the second
  const walk = { type: 'Pedestrian', vType: 'None', dir: 'Both', pos: 5, width: 3, speed: 0 }, car = (n: number) => Array.from({ length: n }, (_, i) => ({ type: 'Vehicle', vType: 'Car', dir: i % 2 ? 'Forward' : 'Backward', pos: i * 3, width: 3, speed: 0.8 }));
  const quays = [wallClass('Quay', 'Quay', segType('Quay')), wallClass('Quay', 'Quay'), wallClass('QuayMedium01', '', { name: '', highway: false, lanes: [...car(2), walk] }), wallClass('QuayLarge01', '', { name: '', highway: false, lanes: [...car(4), walk] }), wallClass('QuaySmall01', 'Pedestrian Path', { name: '', highway: false, lanes: [walk] })].join();
  if (quays !== 'skip,skip,minor,tertiary,footway') fail(`quays: ${quays}`);
  if (wallClass('Road Retaining Wall', 'Wall') !== 'skip') fail('a standalone retaining wall is not a road');

  // A one-way motorway west→east (z = 0) with an exit ramp at x = 600 down to a local road (z = 100), which runs
  // parallel to the motorway; the local road joins the motorway's start at x = -600 through an entry ramp.
  //   local:    10 ───────────── 11 ─────────── 12        (two-way, z = 100)
  //             │ entry                ↖ exit
  //   motorway: 1 ──────────────→ 2 ──────────→ 3 → 4      (one-way, z = 0)
  const R = toy(
    [[1, -600, 0], [2, 0, 0], [3, 600, 0], [4, 1200, 0], [10, -700, 100], [11, 0, 100], [12, 700, 100]],
    [[1, 1, 2, 'Highway'], [2, 2, 3, 'Highway'], [3, 3, 4, 'Highway'], [10, 10, 11, 'Basic Road'], [11, 11, 12, 'Basic Road'],
      [20, 10, 1, 'HighwayRamp'], [21, 3, 12, 'HighwayRamp']]);
  const onMw: XY = [-300, 0], east: XY = [650, 100], west: XY = [-650, 100];
  // the issue: a pin on the motorway started on the local road 100 m away (the motorway is never joined while any
  // ordinary road is within reach), drawing a line across to it; now it drives the motorway, then the exit ramp
  const r1 = R.route(onMw, east, 'drive')[0];
  if (!startsOn(r1, onMw)) fail(`a pin on the motorway should start on it: starts at ${r1 && line(r1)[0].map(Math.round)}`);
  if (r1 && !r1.legs[0].spans?.some((s) => s.cls === 'motorway_link')) fail('the route from the motorway should leave by the exit ramp');
  // same pin, picked by clicking the motorway (segment 1): the same
  if (!startsOn(R.route(onMw, east, 'drive', { fromSeg: 1 })[0], onMw)) fail('a click on the motorway should start on it');
  // going west: only by leaving at the exit and driving back along the local road, never backwards on the motorway
  const r2 = R.route(onMw, west, 'drive')[0];
  if (!startsOn(r2, onMw) || !(line(r2!)[1][0] > -300) || !r2!.legs[0].spans?.some((s) => s.cls === 'motorway_link')) fail('west from the eastbound motorway: east to the exit, then back along the local road');
  // destination on the motorway: reached along it, by the entry ramp, also from the east (round by the local road)
  const r3 = R.route(west, onMw, 'drive')[0], r3e = R.route(east, onMw, 'drive')[0];
  if (!endsOn(r3, onMw) || !endsOn(r3e, onMw)) fail(`a destination on the motorway should be reached on it: ends at ${r3 && line(r3).at(-1)!.map(Math.round)}`);
  if (r3e && !(line(r3e).at(-2)![0] < -300)) fail('the eastbound motorway must be reached driving east');

  // no legal route: a one-way motorway that ends without an exit; the local road beside it only feeds it.
  // A pin on it has nowhere to go: no route, rather than a jump across to the local road (the old behaviour)
  const D = toy(
    [[1, -600, 0], [2, 0, 0], [3, 600, 0], [10, -700, 100], [11, 0, 100], [12, 700, 100]],
    [[1, 1, 2, 'Highway'], [2, 2, 3, 'Highway'], [10, 10, 11, 'Basic Road'], [11, 11, 12, 'Basic Road'], [20, 10, 1, 'HighwayRamp']]);
  for (const [what, opts] of [['pin', {}], ['click', { fromSeg: 1 }]] as const) {
    const r = D.route(onMw, east, 'drive', opts);
    if (r.length) fail(`${what} on a dead-end one-way motorway: no legal route, yet one starts at ${line(r[0])[0].map(Math.round)}`);
  }
  // one end on a motorway, the other nearest a street the car can't reach (it only feeds the motorway's far end):
  // that other end still joins a nearby junction as usual, but one where an ordinary road meets, never a motorway node
  //   motorway 1 → 2 → 3 (dead end); exit ramp 2 → 20; local road 20 – 21; street 40 – 41 with an entry ramp 41 → 3
  const C = toy(
    [[1, -600, 0], [2, 0, 0], [3, 600, 0], [20, 100, 100], [21, 400, 100], [40, 500, 170], [41, 800, 170]],
    [[1, 1, 2, 'Highway'], [2, 2, 3, 'Highway'], [22, 2, 20, 'HighwayRamp'], [10, 20, 21, 'Basic Road'], [11, 40, 41, 'Basic Road'], [23, 41, 3, 'HighwayRamp']]);
  const c1 = C.route(onMw, [470, 165], 'drive')[0];
  if (!startsOn(c1, onMw)) fail('one end on a motorway: the other end should fall back to a nearby junction where a legal route exists');
  else { const e = line(c1).at(-1)!; if (Math.hypot(e[0] - 400, e[1] - 100) > 1) fail(`the fallback should end at the local road's junction (400, 100), not ${e.map(Math.round)}`); }
  // and as a destination it is reached, but only along the motorway from its entry
  const d2 = D.route(east, onMw, 'drive')[0];
  if (!endsOn(d2, onMw) || !d2!.legs[0].spans?.some((s) => s.cls === 'motorway_link')) fail('a destination on the dead-end motorway should be reached by its entry ramp');
  // near, not on: a pin 40 m beside the motorway (between it and the local road) keeps the usual joins (the local road)
  const near: XY = [-300, 40];
  const r4 = R.route(near, east, 'drive')[0];
  if (!r4 || r4.legs[0].spans?.[0]?.cls === 'motorway') fail('a pin beside the motorway should still join the ordinary road');
  // a click on the local road (an ordinary road) keeps the usual joins, picked or not: unchanged behaviour
  const onLocal: XY = [-300, 100];
  if (JSON.stringify(R.route(onLocal, east, 'drive', { fromSeg: 10 })) !== JSON.stringify(R.route(onLocal, east, 'drive'))) fail('a click on an ordinary road must route as before');

  // overlapping levels: an elevated motorway (y = 15) crosses over a local road at (0, 0)
  const B = toy(
    [[1, -500, 0, 15], [2, 500, 0, 15], [3, 1000, 0, 0], [10, 0, -500], [11, 0, 500], [12, 900, 400]],
    [[1, 1, 2, 'Highway Elevated'], [2, 2, 3, 'Highway'], [10, 10, 11, 'Basic Road'], [11, 11, 12, 'Basic Road'], [12, 12, 3, 'Basic Road']]);
  const cross: XY = [0, 0];
  // an unpicked pin at the crossing: the road drawn on top (the bridge) is the one under it
  const b1 = B.route(cross, [950, 200], 'drive')[0];
  if (!b1 || b1.legs[0].spans?.[0]?.cls !== 'motorway') fail(`a pin where a motorway bridge crosses a road should start on the bridge (drawn on top): ${b1?.legs[0].spans?.[0]?.cls}`);
  // a click that picked the road below keeps the usual joins (it is an ordinary road)
  const b2 = B.route(cross, [950, 200], 'drive', { fromSeg: 10 })[0];
  if (!b2 || JSON.stringify(b2) !== JSON.stringify(B.route([0, 1], [950, 200], 'drive', { fromSeg: 10 })[0]) && b2.legs[0].spans?.[0]?.cls === 'motorway') fail('a click on the road under a bridge must not start on the bridge');

  // parallel one-way carriageways 30 m apart: a pin on one drives that one, in its direction
  const P = toy(
    [[1, -800, 0], [2, 800, 0], [3, 800, 30], [4, -800, 30], [5, 1500, 15], [6, -1500, 15]],
    [[1, 1, 2, 'Highway'], [2, 3, 4, 'Highway'], [3, 2, 5, 'Highway'], [4, 5, 3, 'Highway'], [5, 4, 6, 'Highway'], [6, 6, 1, 'Highway']]);
  const p1 = P.route([0, 0], [-400, 30], 'drive')[0], p2 = P.route([0, 30], [400, 0], 'drive')[0];
  if (!startsOn(p1, [0, 0]) || !(line(p1!)[1][0] > 0)) fail('a pin on the eastbound carriageway should set off east on it');
  if (!startsOn(p2, [0, 30]) || !(line(p2!)[1][0] < 0)) fail('a pin on the westbound carriageway should set off west on it');
  if (!endsOn(p1, [-400, 30]) || !endsOn(p2, [400, 0])) fail('destinations on parallel carriageways should be reached on the one they are on');
}

// ------------------------------------------------------------------ 2. a real city
function real(file: string) {
  const city = parseCity(file.endsWith('.gz') ? gunzipSync(readFileSync(file)).toString('utf8') : readFileSync(file, 'utf8'));
  const ow = inferOneWay(city), tl = detectTolls(city);
  const built = buildCity(city, () => {}, ow, tl);
  const R = new Router(city, built.stopNames ?? new Map(), ow, tl) as any;
  const HW = new Set(['motorway', 'motorway_link', 'trunk']);
  console.log(`\n${file}`);
  const hw = (R.edges as any[]).map((e, ei) => ({ e, ei })).filter(({ e }) => HW.has(e.cls) && e.len >= 60 && R.allowed(e, 'drive'));
  const mid = (pts: XY[]) => pts[Math.floor(pts.length / 2)];
  const ordinary = R.edges.find((e: any) => !HW.has(e.cls) && R.allowed(e, 'drive') && e.len > 100); // a far destination on an ordinary road
  const dest: XY = ordinary.pts[Math.floor(ordinary.pts.length / 2)];
  let n = 0, start = 0, legal = 0, none = 0, endOk = 0, endN = 0, picked = 0;
  for (const { e, ei } of hw) {
    const p = mid(e.pts) as XY;
    // only where the point is on this road alone at the top level (else another road at that spot is as valid)
    const others = R.edgesNear(p, 60).filter((j: number) => j !== ei && R.allowed(R.edges[j], 'drive') && nearestOnLine(p, R.edges[j].pts).d <= R.edges[j].w / 2 + 2);
    if (others.length) continue;
    n++;
    const r = R.route(p, dest, 'drive')[0];
    if (!r) { none++; continue; }
    if (startsOn(r, p)) start++;
    // sets off the way the road may be driven: along the road's one-way direction when it has one
    const c = line(r), ahead = nearestOnLine(c[Math.min(c.length - 1, 2)], e.pts).along - nearestOnLine(c[0], e.pts).along;
    if (!e.ow || !(e.sure || e.confirmed) || Math.sign(ahead) === e.ow || Math.abs(ahead) < 0.5) legal++;
    if (startsOn(R.route(p, dest, 'drive', { fromSeg: e.id })[0], p)) picked++;
    const back = R.route(dest, p, 'drive')[0];
    if (back) { endN++; if (endsOn(back, p)) endOk++; }
  }
  console.log(`  pins on a motorway, ramp or highway (alone there): ${n}, no legal route ${none}`);
  console.log(`  route starts on the road under the pin: ${pct(start, n - none)}; clicked: ${pct(picked, n - none)}; sets off in a legal direction: ${pct(legal, n - none)}`);
  console.log(`  destination reached on the road under the pin: ${pct(endOk, endN)}`);
  if (start < (n - none) * 0.99 || picked < (n - none) * 0.99) fail('routes should start on the motorway, ramp or highway under the pin');
  if (legal !== n - none) fail('every route from a one-way road should set off in its direction');
  if (endOk < endN * 0.99) fail('destinations on a motorway, ramp or highway should be reached on it');
  // near, not on: points 40 m to the side of a motorway are not on any carriageway, so the new rule never applies to
  // them and they join roads exactly as before (an ordinary road when one is in reach)
  let nearN = 0, nearOn = 0;
  for (const { e } of hw.slice(0, 600)) {
    if (e.cls !== 'motorway') continue;
    const [a, b] = [e.pts[0], e.pts[1]], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, p: XY = [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / L) * (e.w / 2 + 40), (a[1] + b[1]) / 2 + ((b[0] - a[0]) / L) * (e.w / 2 + 40)];
    if (R.edgesNear(p, 60).some((j: number) => R.allowed(R.edges[j], 'drive') && nearestOnLine(p, R.edges[j].pts).d <= R.edges[j].w / 2 + 2)) continue; // on some other road there
    nearN++;
    if (R.highwayEnd(p).length) nearOn++;
  }
  console.log(`  pins 40 m beside a motorway treated as on a highway: ${nearOn}/${nearN} (want 0: they keep the usual joins)`);
  if (nearOn) fail('pins beside a motorway must keep the usual joins');
}

unit();
const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
for (const f of files.length ? files : ['public/samples/seorang.cslmap.gz']) real(f);
if (failures) { console.error(`\n${failures} route-end check(s) failed`); process.exit(1); }
console.log('\nroute-end checks passed');
