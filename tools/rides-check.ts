// What a map says about lines, one-way roads and stations, on the sample city and changed copies of it:
// rides follow the line, an unfinished line isn't ridden across its gap, left-hand traffic, stations of one name.
//   npm run check:rides
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseCity, type CityData } from '../src/parse';
import { buildCity, laneInfo } from '../src/build';
import { inferOneWay } from '../src/oneway';
import { detectTolls } from '../src/tolls';
import { Router, headsigns } from '../src/router';
import { createClosures, segInfoFrom } from '../src/closure';

let failures = 0;
const ok = (c: boolean, what: string) => { console.log(`  ${c ? '✓' : '✗'} ${what}`); if (!c) failures++; };
const city = parseCity(gunzipSync(readFileSync('public/samples/seorang.cslmap.gz')).toString('utf8'));
const oneway = inferOneWay(city), tolls = detectTolls(city), built = buildCity(city);
const routerOf = (c: CityData, ow = oneway) => new Router(c, buildCity(c).stopNames ?? new Map(), ow, tolls);
type Line = { id: number; name: string; stops: number[]; hops: { pts: [number, number][]; len: number; segs: number[] }[] };
const linesOf = (r: Router) => (r as unknown as { lines: Line[] }).lines;

{ // rides: from stop to stop, without driving back along their own road
  const segs = new Map(city.segs.map((s) => [s.id, s])), lines = linesOf(routerOf(city)), far = (p: [number, number], id: number) => { const n = city.nodes.get(id)!; return Math.hypot(p[0] - n.x, p[1] - n.z); };
  let hops = 0, back = 0, off = 0;
  for (const l of lines) l.hops.forEach((h, i) => {
    if (h.segs.length < 2 || new Set(h.segs).size < h.segs.length) return; // a road used twice may be a real turn back
    const road = h.segs.map((id) => segs.get(id)!);
    if (road.some((s, k) => k && ![s.sn, s.en].some((n) => n === road[k - 1].sn || n === road[k - 1].en))) return; // the file leaves a road out
    hops++;
    if (far(h.pts[0], l.stops[i]) > 81 || far(h.pts[h.pts.length - 1], l.stops[(i + 1) % l.stops.length]) > 81) off++;
    if (h.pts.some((p, k) => { const a = h.pts[k - 1], b = h.pts[k + 1]; if (!a || !b) return false; const u = [p[0] - a[0], p[1] - a[1]], v = [b[0] - p[0], b[1] - p[1]], L = Math.hypot(...u) * Math.hypot(...v); return L > 1 && (u[0] * v[0] + u[1] * v[1]) / L < -0.95; })) back++;
  });
  ok(hops > 250 && !back && !off, `${hops} rides start and end at their stops, ${back} turn back on their own road, ${off} miss a stop`);
}
{ // a line of which only half is built
  const tr = city.transports.find((t) => /Metro/.test(t.type) && t.stops.length > 6)!, half = tr.stops.slice(0, tr.stops.length >> 1), a = city.nodes.get(half[half.length - 1])!, b = city.nodes.get(half[0])!;
  const r = routerOf({ ...city, transports: [{ ...tr, stops: half }] }), trip = r.route([a.x, a.z], [b.x, b.z], 'transit', {});
  ok(!trip.some((x) => x.legs.some((l) => l.kind === 'ride')), 'nobody rides from the last stop of an unfinished line to its first');
}
{ // where a line's vehicles end, from each stop of its lap (one letter a station, a kilometre apart; '.' has no name)
  const lap = (s: string) => headsigns([...s].map((c, i) => ({ name: c === '.' ? undefined : c, at: [c === '.' ? 9000 + i * 1000 : c.charCodeAt(0) * 1000, 0] as [number, number] }))).map((x) => x ?? '-').join('');
  ok(lap('ABCDCB') === 'DDDAAA', 'there and back: the last station that way');
  ok(lap('ABBCDDCBA') === 'DDDDAAAAD', 'two platforms of one station are one stop');
  ok(lap('ABCDB') === 'DDDAA' && lap('AB') === 'BA', 'stations skipped on the way back');
  ok(lap('ABCD') === '----' && lap('AAA') === '---' && lap('') === '', 'a circular line ends nowhere');
  ok(lap('ABC.CB') === '---AAA', 'an end without a name is not said');
  ok(headsigns([0, 1, 2, 3, 4, 3, 2, 1].map((i) => ({ name: 'ABCDA'[i], at: [i * 1000, 0] as [number, number] }))).every((x) => !x), 'two ends of one name far apart: the name would not tell which way');
  const arr = city.transports.filter((t) => /Metro|Train/.test(t.type)).map((t) => { const nm = built.stopNames!; return headsigns(t.stops.map((s) => { const n = city.nodes.get(s)!; return { name: nm.get(s), at: [n.x, n.z] as [number, number] }; })).filter(Boolean).length / t.stops.length; });
  ok(arr.some((x) => x === 1), `${arr.filter(Boolean).length} of ${arr.length} rail lines of the sample city say where they end`);
}
{ // the same city in a mirror drives on the left; its export gives the car lanes the other way round (docs/research/directional-traffic.md)
  const turned = new Map([...city.segTypes].map(([k, t]) => [k, { ...t, lanes: t.lanes.map((l) => (/Vehicle/.test(l.type) ? { ...l, dir: l.dir === 'Forward' ? 'Backward' : l.dir === 'Backward' ? 'Forward' : l.dir } : l)) }]));
  const m = (p: { x: number; y: number; z: number }) => ({ ...p, x: -p.x });
  const left = inferOneWay({ ...city, segTypes: turned, nodes: new Map([...city.nodes].map(([k, n]) => [k, { ...n, x: -n.x }])), segs: city.segs.map((s) => ({ ...s, pts: s.pts.map(m) })) });
  const same = (o: typeof left) => [...oneway.dir].filter(([id, d]) => o.dir.get(id) === d).length / oneway.dir.size;
  ok(same(left) > 0.98, `in a city that drives on the left, ${(same(left) * 100).toFixed(1)}% of the one-way roads are read right`);
  const some = new Set(city.transports.filter((t) => /Bus/.test(t.type)).slice(0, 6).flatMap((t) => t.stops.map((a, i) => a + ',' + t.stops[(i + 1) % t.stops.length])));
  const few = inferOneWay({ ...city, segTypes: turned, nodes: new Map([...city.nodes].map(([k, n]) => [k, { ...n, x: -n.x }])), segs: city.segs.filter((s) => !s.path || some.has(s.sn + ',' + s.en)).map((s) => ({ ...s, pts: s.pts.map(m) })) });
  ok(same(few) > 0.9, `with few lines to tell from, ${(same(few) * 100).toFixed(1)}%`);
}
{ // a bus lane against the traffic
  const s = city.segs.find((x) => oneway.dir.has(x.id) && city.segTypes.get(x.name)!.lanes.some((l) => l.type === 'Vehicle' && l.vType === 'Car'))!, t = city.segTypes.get(s.name)!, car = t.lanes.find((l) => l.type === 'Vehicle' && l.vType === 'Car')!;
  const types = new Map(city.segTypes).set(t.name, { ...t, lanes: [...t.lanes, { ...car, type: 'TransportVehicle', dir: car.dir === 'Forward' ? 'Backward' : 'Forward' }] });
  ok(inferOneWay({ ...city, segTypes: types }).dir.has(s.id), 'a bus lane the other way doesn\'t open a one-way road to cars');
}
{ // two stations of one name
  const st = built.sources.places.features.filter((f) => f.properties!.kind === 'station' && f.properties!.name && f.properties!.sids) as unknown as { properties: { name: string; sids: string }; geometry: { coordinates: [number, number] } }[];
  const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const [one, two] = [st[0], st.reduce((x, y) => (d(st[0].geometry.coordinates, y.geometry.coordinates) > d(st[0].geometry.coordinates, x.geometry.coordinates) ? y : x))].map((f) => f.properties);
  const c = { ...city, buildings: city.buildings.map((b) => (b.myname === two.name || b.name === two.name ? { ...b, myname: one.name } : b)) }, b = buildCity(c);
  const both = b.sources.places.features.filter((f) => f.properties!.kind === 'station' && f.properties!.name === one.name && f.properties!.sids);
  ok(both.length === 2, `two stations called ${one.name} far apart stay two (${both.length})`);
}
{ // closing the way out of a corner of the map
  const r = routerOf(city), closures = createClosures(city, r, segInfoFrom(built as never), built.stopNames ?? new Map());
  const cut = closures.analyze({ kind: 'road', seg: 1586 })?.stranded.drive ?? 0;
  ok(cut > 5000, `roads that a closure cuts off for cars are found (${Math.round(cut)} m)`);
}
{ const t = city.segTypes.get('Basic Road')!; ok(laneInfo(t).driven === 2 && laneInfo(t).vehicle === 4, 'parking isn\'t counted as a lane'); }
{
  const lane = '<Lane type="Vehicle" vType="Car" dir="Forward" pos="0" width="3" speed="1"/>', n = 40_000, t = performance.now();
  const types = (s: string) => [...parseCity(`<CSLExportXML><City>x</City><SegmentTypes>${s}</SegmentTypes></CSLExportXML>`).segTypes.values()].map((x) => x.name + x.lanes.length + x.highway).join();
  ok(types(`<ST name="a" highway="true"/><ST name="b">${lane}</ST><ST name="c" />`) === 'a0true,b1false,c0false' && types('<ST name="a"/>') === 'a0false', 'road types with lanes and without are read');
  types('<ST '.repeat(n)); types('<ST a>'.repeat(n)); types('<ST a>'.repeat(n) + '</ST>'); types('<ST a>' + '<Lane '.repeat(n) + '</ST>');
  ok(performance.now() - t < 2000, 'a broken list of them doesn\'t take minutes');
}
if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
