// Trips through stops (issue #26): Router.routeVia joins the best route between each pair of neighbouring points into
// one route, and a car leaves a stop the way it arrived (no turning round in the road, no one-way driven backwards).
//   npm run check:route-stops
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseCity, type CityData, type CNode, type CSeg, type CSegType } from '../src/parse';
import { buildCity } from '../src/build';
import { Router, type Route } from '../src/router';
import { buildPlan } from '../src/nav';
import { inferOneWay, type OneWayResult } from '../src/oneway';
import { detectTolls } from '../src/tolls';
import { fromLngLat, type XY } from '../src/geo';
import catalog from '../src/lane-catalog.json';

let failures = 0;
const ok = (c: boolean, m: string) => { if (!c) { failures++; console.error('  ✗ ' + m); } };
const xy = (ll: number[]) => fromLngLat(ll[0], ll[1]);
const types = (catalog as any).types as Record<string, { h?: number; lanes: [string, string, string, number, number, number][] }>;
const segType = (name: string): CSegType => ({ name, highway: !!types[name].h, lanes: types[name].lanes.map(([type, vType, dir, pos, width, speed]) => ({ type, vType, dir, pos, width, speed })) });

/** a city from nodes [id, x, z] and segments [id, sn, en, prefab]; one-way directions exact */
function toy(nodes: [number, number, number][], segs: [number, number, number, string][], more?: (ow: OneWayResult) => void, tolls?: ReturnType<typeof detectTolls>) {
  const N = new Map<number, CNode>(nodes.map(([id, x, z]) => [id, { id, x, y: 0, z, ug: false, srv: 'Road', subsrv: 'None', dist: 0, og: true, elev: 0 }]));
  const S: CSeg[] = segs.map(([id, sn, en, name]) => {
    const a = N.get(sn)!, b = N.get(en)!;
    return { id, sn, en, icls: 'Small Road', width: 12, name, customName: name + ' ' + id, path: null, pts: [{ x: a.x, y: 0, z: a.z }, { x: b.x, y: 0, z: b.z }] };
  });
  const city = { name: 'toy', generated: '', seaLevel: 0, nodes: N, segs: S, buildings: [], segTypes: new Map(S.map((s) => [s.name, segType(s.name)])), districts: [], parks: [], transports: [],
    height: new Float32Array(1081 * 1081), water: new Float32Array(1081 * 1081), terrainSize: 1081, forest: new Uint8Array(512 * 512), forestSize: 512 } as unknown as CityData;
  const ow: OneWayResult = { dir: new Map(), source: new Map(), truth: new Map(), stats: { oneway: 0, groups: 0, conflicts: 0, bySource: { transit: 0, keepright: 0, prior: 0, exact: 0 } } };
  for (const s of S) { const d = new Set(types[s.name].lanes.filter((l) => l[1] === 'Car' && l[0] === 'Vehicle').map((l) => l[2])); if (d.size === 1 && d.has('Forward')) { ow.dir.set(s.id, 1); ow.source.set(s.id, 'exact'); } }
  more?.(ow);
  return new Router(city, new Map(), ow, tolls);
}
const line = (r: Route) => r.legs.flatMap((l) => l.coords).map(xy);
/** where the joined line passes the stop `p` (index of the nearest point), and which way it goes on from there */
function after(r: Route, p: XY) {
  const L = line(r);
  let k = 0, bd = Infinity;
  L.forEach((q, i) => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; k = i; } });
  for (let j = k + 1; j < L.length; j++) if (Math.hypot(L[j][0] - L[k][0], L[j][1] - L[k][1]) > 3) return [L[j][0] - L[k][0], L[j][1] - L[k][1]] as XY;
  return [0, 0] as XY;
}
const stepsOf = (r: Route) => r.legs[0].steps.map((s) => s.maneuver);

function unit() {
  console.log('made-up networks');
  // A square block of two-way streets (200 m), with a dead-end street going south from its south-east corner:
  //   4 ────────── 3
  //   │            │
  //   1 ── s → ─── 2
  //                │ (dead end)
  //                5
  const R = toy([[1, 0, 0], [2, 200, 0], [3, 200, 200], [4, 0, 200], [5, 200, -150]],
    [[1, 1, 2, 'Basic Road'], [2, 2, 3, 'Basic Road'], [3, 3, 4, 'Basic Road'], [4, 4, 1, 'Basic Road'], [5, 2, 5, 'Basic Road']]);
  const start: XY = [20, 0], stop: XY = [150, 0], behind: XY = [100, 0];
  // the car arrives at the stop heading east; the next destination lies 50 m behind it
  const via = R.routeVia([start, stop, behind], 'drive', { labels: ['A', 'Shop', 'B'] })[0];
  ok(!!via, 'a trip through a stop is found');
  if (via) {
    const go = after(via, stop);
    ok(go[0] > 0, `the car drives on from the stop the way it arrived, not turning round in the road (heads ${go.map(Math.round)})`);
    const direct = R.route(stop, behind, 'drive')[0];
    ok(!!direct && via.dist > R.route(start, stop, 'drive')[0].dist + direct.dist + 50, 'so the leg after the stop is longer than reversing on the spot would be');
    ok(via.legs.length === 1 && stepsOf(via).filter((m) => m === 'stop').length === 1 && stepsOf(via).at(-1) === 'arrive', 'one leg, one "arrive at stop" step, and the arrival at the end');
    const stopStep = via.legs[0].steps.find((s) => s.maneuver === 'stop')!;
    ok(/1/.test(stopStep.text) && /Shop/.test(stopStep.text), `the stop step names it ("${stopStep.text}")`);
    ok(via.legs[0].spans!.every((s, i, a) => s.i >= 0 && s.i < via.legs[0].coords.length && (i === 0 || s.i >= a[i - 1].i)), 'road spans point into the joined line, in order');
  }
  // a stop set off the road (a building 25 m north of it): the car still arrives eastbound and drives on east; the short
  // link from the road to the stop says nothing about which way the car was going
  // (a long block, so no junction is near the stop to stand in for it)
  const Long = toy([[1, 0, 0], [2, 1000, 0], [3, 1000, 200], [4, 0, 200]],
    [[1, 1, 2, 'Basic Road'], [2, 2, 3, 'Basic Road'], [3, 3, 4, 'Basic Road'], [4, 4, 1, 'Basic Road']]);
  const off = Long.routeVia([[100, 0], [500, 25], [450, 0]], 'drive')[0];
  // where the car goes once it is back on the road after the stop (past the link up to the stop and back)
  const leaving = (r: Route, pin: XY): XY => {
    const L = line(r);
    let k = 0, bd = Infinity;
    L.forEach((q, i) => { const d = Math.hypot(q[0] - pin[0], q[1] - pin[1]); if (d < bd) { bd = d; k = i; } });
    const j = L.findIndex((q, i) => i > k && Math.abs(q[1]) < 1);
    const m = L.findIndex((q, i) => j >= 0 && i > j && Math.hypot(q[0] - L[j][0], q[1] - L[j][1]) > 3);
    // it must rejoin the road right below the stop, not at some junction it jumps to
    if (j < 0 || m < 0 || Math.hypot(L[j][0] - pin[0], L[j][1] - pin[1]) > 40) return [0, 0];
    return [L[m][0] - L[j][0], L[m][1] - L[j][1]];
  };
  ok(!!off && leaving(off, [500, 25])[0] > 0, `a stop beside the road: the car rejoins the road below it and drives on the way it arrived (heads ${off ? leaving(off, [500, 25]).map(Math.round) : '-'})`);
  // the same trip on foot: a pedestrian may simply turn round at the stop
  const walk = R.routeVia([start, stop, behind], 'walk')[0];
  ok(!!walk && after(walk, stop)[0] < 0, 'walking: turning round at the stop is fine');
  // a stop at the end of the dead-end street: the only way on is back out (turning at the dead end, as the router allows)
  const dead = R.routeVia([start, [200, -140], [100, 200]], 'drive')[0];
  ok(!!dead, 'a stop at a dead end still leads on (turning round at its end)');

  // A one-way street east (1→2) beside a two-way loop: a stop on the one-way never sends the car back up it
  //   4 ────────── 3
  //   │            │
  //   1 ═══ → ════ 2   (one-way)
  const O = toy([[1, 0, 0], [2, 300, 0], [3, 300, 200], [4, 0, 200]],
    [[1, 1, 2, 'Oneway Road'], [2, 2, 3, 'Basic Road'], [3, 3, 4, 'Basic Road'], [4, 4, 1, 'Basic Road']]);
  const ow = O.routeVia([[10, 0], [200, 0], [50, 0]], 'drive')[0];
  ok(!!ow && after(ow, [200, 0])[0] > 0, 'a stop on a one-way: the car continues along it, never back against it');
  const segsAgainst = ow ? line(ow).some((p, i, L) => i > 0 && Math.abs(p[1]) < 1 && Math.abs(L[i - 1][1]) < 1 && p[0] < L[i - 1][0] - 1) : true;
  ok(!segsAgainst, 'and no stretch of the trip drives the one-way westwards');

  console.log('what is reported');
  // two towns and one bridge: a closure that was only looked at changes nothing
  {
    const nodes: [number, number, number][] = [], segs: [number, number, number, string][] = [];
    const town = (first: number, n: number, x: number) => { for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const v = first + i * n + j; nodes.push([v, x + i * 100, j * 100]); if (i) segs.push([segs.length + 1, v - n, v, 'Basic Road']); if (j) segs.push([segs.length + 1, v - 1, v, 'Basic Road']); } };
    town(1000, 7, 0); town(2000, 5, 1600); const bridge = segs.length + 1; segs.push([bridge, 1044, 2002, 'Basic Road']);
    const T = toy(nodes, segs), trip = () => JSON.stringify(T.route([50, 3], [1850, 3], 'drive')), fresh = JSON.stringify(toy(nodes, segs).route([50, 3], [1850, 3], 'drive'));
    T.setClosure(new Set([bridge]), new Set()); ok(!T.route([50, 3], [1850, 3], 'drive').length, 'no way over a closed bridge');
    T.setClosure(null, null); ok(trip() === fresh && fresh.length > 2, 'the same route after a closure is undone as before any');
  }
  // against a one-way that is only a guess: dearer to choose, not slower to drive
  {
    const pts: [number, number, number][] = [[1, 0, 0], [2, 100, 0], [3, 200, 0], [4, 300, 0]], road: [number, number, number, string][] = [[1, 1, 2, 'Basic Road'], [2, 2, 3, 'Basic Road'], [3, 3, 4, 'Basic Road']];
    const time = (guess: boolean) => toy(pts, road, (ow) => { if (guess) { ow.dir.set(2, -1); ow.source.set(2, 'prior'); } }).route([10, 0], [290, 0], 'drive')[0].time;
    ok(Math.abs(time(true) - time(false)) < 1, `a guess doesn't make the trip longer (${Math.round(time(true))} s, ${Math.round(time(false))} s)`);
  }
  // a toll road and a longer way round without one
  {
    const booth = { id: 77, name: 'Booth', roads: [] }, A = toy([[1, 0, 0], [2, 300, 0], [3, 1300, 0], [4, 1600, 0], [5, 300, 500], [6, 1300, 500]],
      [[1, 1, 2, 'Basic Road'], [2, 2, 3, 'Basic Road'], [3, 3, 4, 'Basic Road'], [4, 2, 5, 'Basic Road'], [5, 5, 6, 'Basic Road'], [6, 6, 3, 'Basic Road']], undefined, { booths: [booth], gateOf: new Map([[2, 77]]), boothOf: new Map(), orphans: [] } as never);
    ok(!!A.route([50, 0], [1550, 0], 'drive')[0].tolls?.length, 'the short way has a toll');
    const free = A.route([50, 0], [1550, 0], 'drive', { avoidTolls: true }); ok(!!free.length && free.every((r) => !r.tolls?.length), 'avoiding tolls offers no way with one');
  }
  // a highway and a longer way round without one; then only the highway
  {
    const pts: [number, number, number][] = [[1, 0, 0], [2, 300, 0], [3, 1300, 0], [4, 1600, 0], [5, 300, 500], [6, 1300, 500]];
    const way: [number, number, number, string][] = [[1, 1, 2, 'Basic Road'], [2, 2, 3, 'Highway'], [3, 3, 4, 'Basic Road']];
    const round: typeof way = [[4, 2, 5, 'Basic Road'], [5, 5, 6, 'Basic Road'], [6, 6, 3, 'Basic Road']], on = (r: Route) => r.legs.some((l) => l.roads?.some((x) => x.seg === 2));
    const A = toy(pts, [...way, ...round]), B = toy(pts, way), fast = A.route([50, 0], [1550, 0], 'drive'), slow = A.route([50, 0], [1550, 0], 'drive', { avoidHighways: true });
    ok(on(fast[0]) && !fast[0].highwayLeft, 'the short way is a highway');
    ok(!!slow.length && !slow.some(on) && !slow[0].highwayLeft, 'avoiding highways offers no way with one');
    const forced = B.route([50, 0], [1550, 0], 'drive', { avoidHighways: true })[0], plain = B.route([50, 0], [1550, 0], 'drive')[0];
    ok(!!forced && on(forced) && !!forced.highwayLeft && Math.abs(forced.time - plain.time) < 0.01, 'the only way is still offered, says so, and takes as long as before');
    ok(!A.routeVia([[50, 0], [250, 0], [1550, 0]], 'drive', { avoidHighways: true }).some(on), 'and through a stop');
    // 20 m of highway against 4 km round
    const C = toy([[1, 0, 0], [2, 300, 0], [3, 320, 0], [4, 620, 0], [5, 300, 2000], [6, 320, 2000]], [[1, 1, 2, 'Basic Road'], [2, 2, 3, 'Highway'], [3, 3, 4, 'Basic Road'], ...round]);
    ok(!C.route([50, 0], [570, 0], 'drive', { avoidHighways: true }).some(on), 'however short the highway and long the way round');
    // both to be avoided: 1 km of highway without a gate, or an ordinary road through one
    const D = toy(pts, [...way, ...round], undefined, { booths: [{ id: 77, name: 'Booth', roads: [] }], gateOf: new Map([[5, 77]]), boothOf: new Map(), orphans: [] } as never), both = D.route([50, 0], [1550, 0], 'drive', { avoidTolls: true, avoidHighways: true });
    ok(!!both.length && both.every((r) => on(r) && !r.tolls?.length && !!r.highwayLeft), 'with both to be avoided, a gate weighs more than a highway');
  }

  console.log('limits');
  ok(R.routeVia([start, stop, behind], 'transit').length === 0, 'transit has no stops');
  ok(R.routeVia(Array.from({ length: 11 }, (_, i) => [10 + i * 15, 0] as XY), 'drive').length === 0, 'more than 10 points are refused');
  const two = R.routeVia([start, behind], 'drive'), plain = R.route(start, behind, 'drive');
  ok(JSON.stringify(two) === JSON.stringify(plain), 'two points: exactly what an ordinary route gives (alternatives included)');
}

/** the sample city: real roads, one-ways, traffic rules absent */
function real() {
  const city = parseCity(gunzipSync(readFileSync('public/samples/seorang.cslmap.gz')).toString('utf8'));
  const ow = inferOneWay(city), tl = detectTolls(city);
  const R = new Router(city, buildCity(city, () => {}, ow, tl).stopNames ?? new Map(), ow, tl);
  console.log('\nsample city');
  const nodes = [...city.nodes.values()].filter((n) => !n.ug && n.srv === 'Road');
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let tried = 0, found = 0, sane = 0, simOk = 0;
  for (let i = 0; i < 25; i++) {
    const pts = Array.from({ length: 4 }, () => { const n = nodes[Math.floor(rnd() * nodes.length)]; return [n.x, n.z] as XY; });
    tried++;
    const r = R.routeVia(pts, 'drive', { labels: ['a', 'b', 'c', 'd'] })[0];
    if (!r) continue;
    found++;
    const parts = [0, 1, 2].map((k) => R.route(pts[k], pts[k + 1], 'drive')[0]);
    const steps = stepsOf(r);
    // each leg is at least as long as the best route between its two points (keeping the heading can only add)
    if (r.legs.length === 1 && steps.filter((m) => m === 'stop').length === 2 && steps.at(-1) === 'arrive' && parts.every(Boolean) && r.time >= parts.reduce((a, p) => a + p!.time, 0) - 1) sane++;
    const plan = buildPlan(r);
    if (plan && plan.maneuvers.some((m) => m.man === 'stop') && plan.maneuvers.at(-1)!.man === 'arrive') simOk++;
  }
  console.log(`  ${found}/${tried} trips through 2 stops routed`);
  ok(found >= tried * 0.8, `most random trips through stops are found (${found}/${tried})`);
  ok(sane === found, `every one is one leg with two stop steps and no faster than its separate legs (${sane}/${found})`);
  ok(simOk === found, `the navigation simulation plans every one, stops included (${simOk}/${found})`);
}

unit();
real();
if (failures) { console.error(`\n${failures} route stop check(s) failed`); process.exit(1); }
console.log('\nroute stop checks passed');
