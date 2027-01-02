// Street view without the game: road shapes, levelled ground, water, the dice, the mesh and texture blocks, and what the
// local model server refuses. Run: npm run check:street
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { inBlocks } from '../local/disk.ts';
import { localHandler } from '../local/handler.ts';
import { momTrack, parts, readObj, track } from '../local/mom.ts';
import { parseCity } from '../src/parse.ts';
import type { SaveNet } from '../src/sim/net.ts';
import { cutTexture, packMesh, packTexture, unpackMesh, unpackTexture, type Building, type Net } from '../src/street/assets.ts';
import { City, type CityScene } from '../src/street/city.ts';
import { diskOf, findIn, pickFrom, saveOf } from '../src/street/folder.ts';
import { forgetGame, keepCity, keptData, keptPrefabs, lacking, needed, packed, partsOf, placesIn, unzip, zip } from '../src/street/keep.ts';
import { levelled, rawHeight, waterLevel, type Terrain } from '../src/street/ground.ts';
import { ShaderChunk, ShaderLib } from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { geometry, material, skyCode, sunAt, wholeBlocks } from '../src/street/materials.ts';
import { Dice } from '../src/street/place.ts';
import { at, passes, Roads, type V3 } from '../src/street/roads.ts';
import { around, mark, next, square, within, WIDE, PHOTO, type Tile } from '../src/street/satellite.ts';
import { Glide, Streets } from '../src/street/streets.ts';

const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a}, expected ${b}`);

// ---- blocks survive the trip
const mesh = { pos: Float32Array.of(0, 0, 0, 4, 0, 0, 0, 5, 0), normal: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), tangent: null, uv: Float32Array.of(0, 0, 1, 0, 0, 1), color: null, index: Uint32Array.of(0, 1, 2) };
const buffer = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
const back = unpackMesh(buffer(packMesh(mesh)));
assert.deepEqual([...back.pos], [...mesh.pos]); assert.deepEqual([...back.index], [0, 1, 2]); assert.deepEqual([...back.uv!], [...mesh.uv]); assert.equal(back.normal![2], 127); assert.equal(back.tangent, null);
assert.throws(() => packMesh({ ...mesh, index: Uint32Array.of(0, 1, 3) }), /outside/);
const tex = unpackTexture(buffer(packTexture({ kind: 1, w: 4, h: 4, mips: 1, data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) })));
assert.deepEqual([tex.kind, tex.w, tex.h, [...tex.data]], [1, 4, 4, [1, 2, 3, 4, 5, 6, 7, 8]]);

// ---- the game's dice: same id, same street
const a = new Dice(4711), b = new Dice(4711), rolls = Array.from({ length: 2000 }, () => a.roll(100));
assert.deepEqual(rolls, Array.from({ length: 2000 }, () => b.roll(100)));
assert.ok(rolls.every((r) => Number.isInteger(r) && r >= 0 && r < 100)); near(rolls.reduce((x, y) => x + y) / 2000, 49.5, 3, 'mean roll');

// ---- flags: every required bit, none of the forbidden ones
assert.ok(passes([4, 2, 0, 0], 5, 0)); assert.ok(!passes([4, 2, 0, 0], 6, 0)); assert.ok(!passes([4, 0, 0, 0], 1, 0)); assert.ok(!passes([0, 0, 1, 0], 0, 0));

// ---- a straight 80 m road going east, 16 m wide
const type = { halfWidth: 8, pavementWidth: 3, minCornerOffset: 0, flatten: true, lower: false, segments: [{}], nodes: [], lanes: [], turnCos: -1, clipEnds: true } as unknown as Net;
const net = { nodeCount: 3, segCount: 2, nodeFlags: Uint32Array.of(0, 1, 1), nodeX: Float32Array.of(0, 0, 80), nodeY: Float32Array.of(0, 30, 30), nodeZ: new Float32Array(3), nodeBuilding: new Uint16Array(3), nodeLift: new Uint8Array(3), segFlags: Uint32Array.of(0, 1), segStart: Uint16Array.of(0, 1), segEnd: Uint16Array.of(0, 2), segPrefab: new Uint16Array(2), segStartDir: Float32Array.of(0, 0, 0, 1, 0, 0), segEndDir: Float32Array.of(0, 0, 0, -1, 0, 0) } as unknown as SaveNet;
const roads = new Roads(net, () => type, () => 0), [left, right] = roads.edges(1);
for (const t of [0.1, 0.5, 0.9]) { const l = at(left, t), r = at(right, t); near(Math.hypot(l[0] - r[0], l[2] - r[2]), 16, 0.01, `width at ${t}`); near((l[2] + r[2]) / 2, 0, 0.01, 'middle'); near(l[1], 30, 0.01, 'height'); }

// ---- ground: level under a lot and a road, untouched far away, wet where the save has water
const size = 1081, ground: Terrain = { size, height: new Float32Array(size * size).fill(20), water: new Float32Array(size * size) };
near(rawHeight(ground, 13, -400), 20, 1e-3, 'flat terrain');
{ // a whole grid gives the very numbers single spots do, over the edge of the map too
  const rough: Terrain = { size: 1081, height: Float32Array.from({ length: 1081 * 1081 }, (_, i) => (i * 7919) % 613 / 7), water: new Float32Array(1081 * 1081) };
  for (const [x, z, size, n] of [[-128, 256, 128, 64], [1003, -77, 540, 68], [-8700, 8500, 300, 20]]) levelled(rough, x, z, size, n, [], []).forEach((h, k) => assert.equal(h, Math.fround(rawHeight(rough, x + k % (n + 1) * size / n, z + Math.floor(k / (n + 1)) * size / n))));
}
const lot = { info: { flatten: true } as Building, x: 100, y: 26, z: 100, mx: 100, mz: 100, angle: 0.4, width: 4, length: 4 };
const h = levelled(ground, 0, -100, 200, 100, [lot], [{ info: type, line: [[0, 30, 0], [80, 30, 0]] }]), spot = (x: number, z: number) => h[((z + 100) / 2) * 101 + x / 2];
near(spot(100, 100), 26, 1e-3, 'under the lot'); near(spot(40, 0), 30 - 0.58, 0.02, 'under the road'); near(spot(40, -60), 20, 1e-3, 'far away');
assert.ok(spot(40, 12) > 20.5 && spot(40, 12) < 30, 'a slope beside the road');
// a bridge leaves the ground below it where it is, even above a road, and cuts through a hill that is higher than itself
const bridge = { ...type, flatten: false, lower: true } as Net, over = (y: number, road: number | null) => levelled(ground, 0, -100, 200, 100, [], [{ info: bridge, line: [[0, y, 0], [80, y, 0]] }, ...road === null ? [] : [{ info: type, line: [[0, road, 0], [80, road, 0]] as V3[] }]])[50 * 101 + 20];
near(over(30, null), 20, 1e-3, 'under a bridge'); near(over(30, 21), 21 - 0.58, 0.02, 'a road under a bridge'); near(over(15, null), 15 - 0.58, 0.02, 'a hill in the way of a bridge');
{ // where roads lie on top of each other the lowest wins, in whichever order they come and however wide the other is; it is well below both where they are level
  const wide = { ...type, halfWidth: 24 } as Net, strips = (y: number) => [{ info: wide, line: [[0, y, 4], [80, y, 4]] as V3[] }, { info: type, line: [[0, 15, 0], [80, 15, 0]] as V3[] }], on = (l: { info: Net; line: V3[] }[], z: number) => levelled(ground, 0, -100, 200, 100, [], l)[((z + 100) / 2) * 101 + 20];
  for (const l of [strips(26), strips(26).reverse()]) { near(on(l, 0), 15 - 0.58, 0.02, 'a road through a canal'); near(on(l, 18), 26 - 0.58, 0.02, 'the canal beside it'); }
  const climb = [{ info: wide, line: [[0, 19, 0], [80, 19, 0]] as V3[] }, { info: { ...type, halfWidth: 8 } as Net, line: [[0, 0, 0], [35, 17.5, 0], [45, 22.5, 0], [80, 40, 0]] as V3[] }];
  for (const l of [climb, [...climb].reverse()]) near(on(l, 0), 19 - 0.58, 0.02, 'a road that climbs past the other');
  const edge = type.halfWidth - (type.halfWidth % 2 || 2); for (const l of [strips(15), strips(15).reverse()]) near(on(l, edge), 15 - 0.58, 0.02, 'both at one height');
}
const wet = 540 * size + 540; for (const k of [wet, wet + 1, wet + size, wet + size + 1]) ground.water[k] = 5;
near(waterLevel(ground, 8, 8), 25, 1e-3, 'water'); assert.equal(waterLevel(ground, 400, 400), -Infinity);

// ---- satellite pictures: squares meet, wide ones are put together from four, and nothing is left out or done twice
{
  const middle = { z: 14, x: 8192, y: 8191 }, [sx, sz, wide] = square(middle), east = square({ ...middle, x: 8193 }), north = square({ ...middle, y: 8190 });
  near(sx, 0, 1e-6, 'west edge'); near(sz, 0, 1e-6, 'south edge'); near(wide, 2445.98, 0.01, 'width'); near(east[0], sx + wide, 1e-6, 'neighbour to the east'); near(north[1], sz + wide, 1e-6, 'neighbour to the north');
  assert.ok(within({ z: 16, x: 8192 * 4 + 3, y: 8191 * 4 }, middle)); assert.ok(!within(middle, { z: 16, x: 8192 * 4, y: 8191 * 4 })); assert.ok(!within({ z: 16, x: 8193 * 4, y: 8191 * 4 }, middle));
  const taken = new Set<string>(), name = (t: Tile) => `${t.z}/${t.x}/${t.y}`, seen = [{ z: 12, x: 2048, y: 2047 }, { z: 17, x: 65536, y: 65535 }, { z: WIDE, x: 0, y: 0 }], order: Tile[] = [];
  for (let t: Tile | null; (t = next(seen, (q) => taken.has(name(q)))) && order.length < 99;) { if (t.z < PHOTO) for (let k = 0; k < 4; k++) assert.ok(taken.has(name({ z: t.z + 1, x: 2 * t.x + (k & 1), y: 2 * t.y + (k >> 1) }))); taken.add(name(t)); order.push(t); }
  // kept pictures are only for the very same city: what stands there, of which kind and how it is turned
  const city = (kind = 0, angle = 0, name = 'Oak', tree = 'Elm', date = '2041') => mark({ gameDate: date, size: 2, height: Float32Array.of(1, 2), net: { segTraffic: Uint8Array.of(date.length), segTree: new Map([[3, tree]]) }, buildings: { angle: Float32Array.of(angle) }, trees: { x: Float32Array.of(5), prefab: Uint16Array.of(kind), names: [name, null] } } as unknown as CityScene);
  assert.equal(city(), city(0, 0, 'Oak', 'Elm', '20411')); assert.equal(new Set([city(), city(1), city(0, 1), city(0, 0, 'Fir'), city(0, 0, 'Oak', 'Ash')]).size, 5);
  assert.equal(order.length, 16 + 4 + 1 + 1); assert.equal(taken.size, order.length); // the last one is off the map
}

// ---- a corner without a normal, one without a tangent and one whose tangent runs along the normal all get usable ones: anything else is a black hole
const holes = geometry({ pos: new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0]), normal: [0, 0, 0, 0, 0, 127, 0, 0, 0, 127, 0, 0], tangent: [127, 0, 0, 127, 0, 0, 0, 0, 0, 127, 0, 127], uv: null, index: new Uint32Array([0, 1, 2]) }, 127).attributes;
for (let i = 0; i < 3; i++) {
  const n = [holes.normal.getX(i), holes.normal.getY(i), holes.normal.getZ(i)], t = [holes.tangent.getX(i), holes.tangent.getY(i), holes.tangent.getZ(i)];
  near(Math.abs(n[1]), 1, 0.01, `normal ${i}`); near(Math.hypot(...t), 1, 0.01, `tangent ${i}`); assert.ok(Math.abs(n[0] * t[0] + n[1] * t[1] + n[2] * t[2]) < 0.1); assert.ok(holes.tangent.getW(i));
}

// ---- no material hands on a broken value: one pixel of it once turned whole streets black, through the reflections
assert.match(ShaderChunk.opaque_fragment, /isnan\(outgoingLight\)[^]*min\(outgoingLight[^]*gl_FragColor = vec4\( outgoingLight/);

// ---- moving along streets: 1 -(1)- 2 -(2)- 3 is one street with a bend at 2; at 3 it meets (3) north and (4) east, planted in the middle
const node: V3[] = [[0, 0, 0], [0, 0, 0], [50, 0, 0], [100, 0, 0], [100, 0, 80], [200, 0, 0]], ends: Record<number, [number, number]> = { 1: [1, 2], 2: [3, 2], 3: [3, 4], 4: [3, 5] };
const web = new Streets({ line: (s) => ends[s] ? [node[ends[s][0]], node[ends[s][1]]] : null, nodes: (s) => ends[s], at: (n) => [1, 2, 3, 4, 9].filter((s) => ends[s]?.includes(n)), aside: (s) => s === 4 ? 5 : 0 });
const E = Math.PI / 2, start = { seg: 1, s: 20 };
assert.deepEqual(web.exits(start).map((e) => +e.heading.toFixed(3)), [+E.toFixed(3), -(+E.toFixed(3))], 'two ways along a street');
assert.deepEqual(web.step(start, web.toward(start, E, 1)!, 40), [{ seg: 1, from: 20, to: 50 }, { seg: 2, from: 50, to: 40 }], 'on through the bend');
assert.deepEqual(web.step(start, web.toward(start, E, 1)!, 500).at(-1), { seg: 2, from: 50, to: 0 }, 'not past a junction');
assert.equal(web.step(start, web.toward(start, E, 1)!, 76).at(-1)!.to, 0, 'nor to just short of one');
const cross = { seg: 2, s: 0 };
assert.equal(web.exits(cross).length, 3); assert.equal(web.toward(cross, 0, 1)!.seg, 3); assert.equal(web.toward(cross, Math.PI, 1), null, 'no street that way');
const way = web.route(start, { seg: 3, s: 30 }, 200)!;
assert.deepEqual(way.map((l) => l.seg), [1, 2, 3]); assert.equal(web.route(start, { seg: 3, s: 30 }, 100), null, 'too far round');
assert.deepEqual(web.nearest([103, 0, 2], [1, 2, 3, 4], 20)!.spot.s, 0, 'the junction itself'); assert.equal(web.nearest([50, 0, 60], [1, 2], 20), null);
const drive = [{ seg: 4, from: 0, to: 100 }]; near(web.points(drive, false)[0][2], -5, 1e-6, 'right of the planted middle'); near(web.points(drive, true)[0][2], 5, 1e-6, 'left with left-hand traffic');
const g = new Glide(); g.start(web.points(way, false)); let far = 0, turnMost = 0, was: { at: V3; heading: number } | null = null;
for (let i = 0; i < 3000 && g.left; i++) { const m = g.move(1 / 60, 14)!; far = Math.max(far, Math.min(Math.abs(m.at[2]), Math.abs(m.at[0] - 100))); if (was) turnMost = Math.max(turnMost, Math.abs(m.heading - was.heading)); was = m; }
near(was!.at[2], 30, 0.05, 'gets there'); assert.ok(far < 3, 'stays on the street'); assert.ok(turnMost < 0.2, `turns gently (${turnMost})`);

// ---- every building is placed, whatever its id: ids have gaps, so the highest is above the number of buildings
const ids = [1, 2, 7], n = 10, flags = new Uint32Array(n); for (const i of ids) flags[i] = 1; flags[5] = 3;
const none = { id: new Uint32Array(0), x: new Float32Array(0), z: new Float32Array(0) };
const city = new City({ net: { segCount: 0, nodeCount: 0 }, buildings: { count: 4, flags, posX: new Float32Array(n), posZ: new Float32Array(n) }, props: none, trees: none } as unknown as CityScene, null as never, () => {});
assert.deepEqual([...(city as unknown as { blds: Map<number, number[]> }).blds.values()].flat(), ids, 'buildings placed');

// ---- from above things lean away from the middle: a bridge by its height, but not where it meets a road on the ground; a long one is looked for from further off
{
  const kinds = [type, { ...type, flatten: false }], at = [0, 100, 500, 600], m = at.length, span = (f: (i: number) => number) => Uint16Array.from([0, 1, 2, 3], (i) => i && f(i));
  // ground road 100 m, bridge 400 m, bridge 100 m, all 60 m above the land
  const line = { ...net, nodeCount: m + 1, segCount: 4, nodeFlags: new Uint32Array(m + 1).fill(1), nodeX: Float32Array.of(0, ...at), nodeY: new Float32Array(m + 1).fill(80), nodeZ: new Float32Array(m + 1), nodeBuilding: new Uint16Array(m + 1), nodeLift: new Uint8Array(m + 1),
    segFlags: Uint32Array.of(0, 1, 1, 1), segFlags2: new Uint32Array(4), segStart: span((i) => i), segEnd: span((i) => i + 1), segStartDir: Float32Array.from({ length: 12 }, (_, i) => +(i % 3 === 0)), segEndDir: Float32Array.from({ length: 12 }, (_, i) => -(i % 3 === 0)) } as SaveNet;
  const c = new City({ net: line, buildings: { count: 0, flags: new Uint32Array(0) }, props: none, trees: none, height: ground.height, water: new Float32Array(size * size), size } as unknown as CityScene, null as never, () => {}) as unknown as { roads: Roads; above: object; spans(): void; up(n: number): number; under(s: number): (x: number, z: number) => number; footOf(x: number, y: number, z: number): (x: number, z: number) => number; wideRoads: Map<number, number>; segs: Map<number, number[]> };
  c.roads = new Roads(line, (s) => kinds[+(s > 1)], () => 0); c.above = { half: 100, fine: 0.3 }; c.spans();
  assert.deepEqual([1, 2, 3, 4].map((i) => c.up(i)), [0, 0, 60, 60]);
  near(c.under(2)(100, 0), 80, 1e-3, 'level with the road it meets'); near(c.under(2)(500, 0), 20, 1e-3, 'the land under its other end'); near(c.under(3)(500, 0), 20, 1e-3, 'the next one goes on from there');
  near(c.footOf(300, 80, 0)(300, 0), 50, 0.5, 'a car on the bridge leans with it'); near(c.footOf(300, 20, 0)(300, 0), 20, 1e-3, 'one below it stays'); near(c.footOf(300, 80, 60)(300, 60), 20, 1e-3, 'and what is beside it');
  { // the same bridge in a wide bend to the north: its middle is 90 m and more from the straight line between its ends
    const dir = (from: number) => Float32Array.from({ length: 12 }, (_, i) => i > 5 && i < 9 ? +(i === 8) : from * +(i % 3 === 0)), bent = { ...line, segStartDir: dir(1), segEndDir: dir(-1) } as SaveNet;
    const e = new City({ net: bent, buildings: { count: 0, flags: new Uint32Array(0) }, props: none, trees: none, height: ground.height, water: new Float32Array(size * size), size } as unknown as CityScene, null as never, () => {}) as unknown as typeof c;
    e.roads = new Roads(bent, (s) => kinds[+(s > 1)], () => 0); e.above = c.above; e.spans();
    const [x, y, z] = (e as unknown as { strip(s: number): { line: V3[] } }).strip(2).line[7]; assert.ok(z > 80, `bends (${z})`); near(e.footOf(x, y, z)(x, z), e.under(2)(x, z), 1e-3, 'a car in the bend leans with the bridge'); assert.ok(e.under(2)(x, z) > 30);
  }
  const cell = [...c.segs].find(([, l]) => l.includes(2))![0]; assert.ok(c.wideRoads.get(cell)! >= 200, 'half its length away it still shows');
}
// ---- a climbing road cut at a slant where it meets another: the ground stays under it from edge to edge
{
  const at = (x: number, z: number, y: number): V3 => [x, y, z], n = 10, up = (i: number) => 20 + i, edge = (z: number, off: number) => Array.from({ length: n + 1 }, (_, i) => at(off + 6 * i, z, up(i)));
  const l = edge(8, 12), r = edge(-8, 0), line = [at(0, 0, 20), ...l.map((p, i) => at((p[0] + r[i][0]) / 2, 0, p[1])), at(72, 0, 30)], h = levelled(ground, 0, -32, 64, 64, [], [{ info: { ...type, halfWidth: 8, segments: [{}] } as unknown as Net, line, edges: [l, r] }]);
  for (const [x, z] of [[36, 6], [36, 0], [36, -6]]) { const road = 20 + (x - 6 - z * 0.75) / 6; assert.ok(h[(z + 32) * 65 + x] < road - 0.3 && h[(z + 32) * 65 + x] > road - 0.8, `under the road at ${x}, ${z}: ${h[(z + 32) * 65 + x]}, not ${road}`); }
}
// ---- a depth below zero, as the map file has it where ground was raised beside water, is dry land
assert.deepEqual([...parseCity('<CSLExportXML><City>x</City><Terrains><Ter>640:0,640:320,8000:64896,8000:65535</Ter></Terrains></CSLExportXML>', () => {}).water], [0, 5, 0, 0]);

// ---- the model server: this computer only, no paths, no guesses
const server = http.createServer((q, s) => { localHandler(() => null)(q, s, () => s.writeHead(299).end()); });
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const port = (server.address() as AddressInfo).port;
const ask = (path: string, host = `localhost:${port}`) => new Promise<[number, string]>((ok, no) => http.get({ port, host: '127.0.0.1', path, headers: { host } }, (r) => { let s = ''; r.on('data', (d) => { s += d; }).on('end', () => ok([r.statusCode!, s])); }).on('error', no));
try {
  assert.deepEqual(await ask('/local/info'), [200, '{"game":false}']);
  assert.equal((await ask('/local/info', 'evil.example'))[0], 403, 'another site\'s name'); assert.equal((await ask('/local/info', 'localhost.evil.example'))[0], 403);
  assert.equal((await ask('/local/data/..%2f..%2fetc%2fpasswd'))[0], 404); assert.equal((await ask('/index.html'))[0], 299, 'other pages pass through'); assert.equal((await ask('/local/mom.ts'))[0], 299, 'the source of the page itself, while developing');
} finally { server.close(); }
// ---- a map finds its save: the same city, saved within moments of the export
{
  const str = (v: string) => { const b = new TextEncoder().encode(v); return [b.length, ...b]; }, num = (n: number, size: number) => { const b = new DataView(new ArrayBuffer(8)); b.setBigInt64(0, BigInt(n), true); return [...new Uint8Array(b.buffer, 0, size)]; };
  const save = (name: string, city: string, at: number) => {
    const meta = [0, ...str('SaveGameMetaData, x'), ...str('m'), ...num(1, 4), 0, ...str('System.String, y'), ...str('cityName'), ...str(city)], pad = 100000; // what is before it is not read
    return new File([Uint8Array.from([...new TextEncoder().encode('CRAP'), 6, 0, ...str('p'), ...str(''), ...num(1, 4), ...str('m'), ...num(1, 4), ...num(0, 8), ...str('m'), ...str(''), ...num(101, 4), ...num(pad, 8), ...num(meta.length, 8)]), new Uint8Array(pad), Uint8Array.from(meta)].reduce<BlobPart[]>((l, b, k) => { l.push(k === 1 ? b.subarray((l[0] as Uint8Array).length) : b); return l; }, []), name, { lastModified: at });
  };
  const at = Date.parse('12/3/2026 2:58:25 PM'), min = 60_000, saves = [save('other', 'Two', at + 1000), save('later', 'One', at + 5 * min), save('mine', 'One', at + 3000), save('old', 'One', at - 60 * min), new File(['x'], 'broken', { lastModified: at })];
  assert.equal((await saveOf(saves, 'One', at))?.name, 'mine'); assert.equal((await saveOf(saves, 'Two', at))?.name, 'other'); assert.equal(await saveOf(saves, 'One', at + 40 * min), null, 'too far apart'); assert.equal(await saveOf(saves, 'Three', at), null); assert.equal(await saveOf(saves, 'One', NaN), null);
  assert.equal((await saveOf([save('é', 'Cafe\u0301', at)], 'Caf\u00e9', at))?.name, 'é');
}
// ---- what is kept of the game: packed, compressed, and the same when it comes back, at any sharpness
{
  const levels = Uint8Array.from({ length: 32 * 32 / 2 + 16 * 16 / 2 + 8 * 8 / 2 + 8 + 8 + 8 }, (_, i) => i * 31), tex = packTexture({ kind: 1, w: 32, h: 32, mips: 6, data: levels }), image = packTexture({ kind: 3, w: 0, h: 0, mips: 1, data: levels.slice(0, 50) });
  const pieces: [string, ArrayBuffer][] = []; for (const [n, b] of [['t', tex], ['i', image], ['empty', new Uint8Array(0)]] as const) pieces.push([n, await zip(b.slice().buffer)]);
  const at = placesIn([packed([['t', new Uint8Array(3)]]), packed(pieces)]), piece = (n: string) => { const p = at.get(n)!; return p.blob.slice(p.at, p.end); };
  assert.deepEqual(new Uint8Array(await unzip(piece('t'))), tex, 'the later one counts'); assert.deepEqual(new Uint8Array(await unzip(piece('i'), 16)), image); assert.equal((await unzip(piece('empty'))).byteLength, 0);
  for (const max of [64, 32, 16, 8, 1]) { const { skip, ...size } = cutTexture(1, 32, 32, 6, max); assert.deepEqual(unpackTexture(await unzip(piece('t'), max)), { kind: 1, ...size, data: levels.subarray(skip) }, `at most ${max}`); }
  const mat = { shader: '', tex: { _MainTex: 'a' }, color: { _Color: [1, 1, 1, 1] }, float: {} }, model = (mesh: string) => ({ mesh, mat });
  const house = { kind: 'building', main: model('m1'), lod: null, parts: [{ model: model('m2'), lod: model('m3'), flags: [0, 0, 0, 0], pos: [0, 0, 0], angle: 0 }], items: [{ prop: 'Lamp' }, { tree: 'Oak' }], surfaces: [1, 2], paved: [[1, 2]] } as unknown as Building;
  assert.deepEqual([partsOf(house).models.map((m) => m.mesh), partsOf(house).items], [['m1', 'm2', 'm3'], ['prop/Lamp', 'tree/Oak']]); assert.deepEqual(partsOf({ kind: 'tree', main: null, variations: [{ name: 'Fir', prob: 5 }] } as never).items, ['tree/Fir']); assert.deepEqual(partsOf(null).items, []);
  const names = ['gone', 'Used', null], scene = { buildings: { prefab: [1, 0, 2], flags: [1, 0, 1], prefabNames: names }, net: { segPrefab: [1], segFlags: [1], prefabNames: names, segTree: new Map([[1, 'Elm']]) }, props: { prefab: [1], names }, trees: { prefab: [], names }, cars: null } as never;
  assert.deepEqual(needed(scene).filter((n) => !/Road|Highway/.test(n)), ['building/Used', 'net/Used', 'prop/Used', 'tree/Elm']); assert.ok(needed(scene).includes('net/Basic Road Elevated'), 'and what stands in for a lost road');
}
// ---- a city is kept whole or not at all, also when it is removed or the disk fills up in the middle of it
{
  const rows = new Map<number, unknown>(); let last = 0, full = false, added = () => {};
  const answer = <R>(result: R) => { const r = { result } as { result: R; onsuccess?: (e: object) => void }; queueMicrotask(() => r.onsuccess?.({ target: r })); return r; };
  const transaction = () => {
    let refused = false;
    const tx = { oncomplete: () => {}, onabort: () => {}, objectStore: () => ({ getAll: () => answer([...rows.values()]), clear: () => rows.clear(), delete: (id: number) => rows.delete(id), add: (row: unknown) => { const id = ++last; if (full) refused = true; else { rows.set(id, row); setTimeout(added); } return answer(id); } }) };
    setTimeout(() => refused ? tx.onabort() : tx.oncomplete()); return tx;
  }, base = { close() {}, transaction };
  Object.assign(globalThis, { indexedDB: { open: () => answer(base) } });
  const model = { mesh: 'm|1', mat: { shader: '', tex: { _MainTex: 't|1' }, color: {}, float: {} } }, bytes = (k: string) => new TextEncoder().encode(k).slice().buffer;
  const scene = (...names: string[]) => ({ environment: 'Sunny', buildings: { prefab: names.map((_, i) => i), flags: names.map(() => 1), prefabNames: names }, net: { segPrefab: [], segFlags: [], prefabNames: [], segTree: new Map() }, props: { prefab: [], names: [] }, trees: { prefab: [], names: [] }, cars: null }) as never;
  const from = (data: (k: string) => Promise<ArrayBuffer>, stamp = 'a') => ({ info: { game: true, prefabs: 1, packages: 1, themes: 1, assets: [] }, stamp, data, ground: async () => ({ tex: { grass: 't|g' }, tiling: {}, water: [] }) as never, prefabs: async (l: string[]) => l.map((n) => n === 'building/House' ? { kind: 'building', main: model, parts: [], items: [] } as unknown as Building : null) });
  const never = () => false, read = async (k: string) => zip(bytes(k)), big = async () => new ArrayBuffer(9 << 20);
  assert.equal(await lacking(scene('House')), null, 'nothing yet');
  assert.ok(await keepCity(scene('House'), from(read), never) > 0); assert.equal(await lacking(scene('House')), 0); assert.equal(await lacking(scene('House', 'New', 'Newer')), 2);
  assert.equal(new TextDecoder().decode(await unzip(await keptData('m|1'))), 'm|1'); await assert.rejects(keptData('m|2'));
  assert.equal(await keepCity(scene('House'), from(() => assert.fail('it is here already')), never), 0);
  await keepCity(scene('House'), from(read, 'b'), never); assert.equal(rows.size, 2, 'after an update of the game nothing old is left');
  await forgetGame(); assert.equal(await lacking(scene('House')), null);
  let once = false; assert.equal(await keepCity(scene('House'), from(async () => { if (!once) { once = true; await forgetGame(); } return big(); }), never), 0); assert.equal(rows.size, 0, 'removed while a piece was read');
  added = () => { added = () => {}; void forgetGame(); }; assert.equal(await keepCity(scene('House'), from(read), never), 0); assert.equal(rows.size, 0, 'removed while the last pieces were written');
  full = true; await assert.rejects(keepCity(scene('House'), from(big), never), /not written/); full = false; assert.equal(rows.size, 0, 'no room');
  // the game's folder alone, opened after game and Workshop: what the Workshop gave stays
  const tower = '123.Tower_Data', own = { ...from(read), prefabs: async (l: string[]) => l.map((n) => ({ kind: 'building', main: null, parts: [], items: [], own: n })) as never };
  await keepCity(scene('House', tower), own, never);
  await keepCity(scene('House', tower), { ...own, info: { ...own.info, packages: 0 }, prefabs: async (l: string[]) => l.map((n) => n.endsWith('_Data') ? null : { kind: 'building', main: null, parts: [], items: [], own: n }) as never }, never);
  assert.ok((await keptPrefabs([`building/${tower}`]))[0], 'a Workshop building is still there');
  Reflect.deleteProperty(globalThis, 'indexedDB');
}
// ---- the folder dropped on the page: the game, its Workshop items and own assets are found, other games are not looked at
{
  type Dir = { [name: string]: Dir | string };
  const opened: string[] = [], entry = (name: string, at: string, v: Dir | string): FileSystemEntry => {
    const fullPath = `${at}/${name}`;
    if (typeof v === 'string') return { name, fullPath, isDirectory: false, isFile: true, file: (ok: (f: File) => void) => { opened.push(fullPath); ok(new File([v], name)); } } as unknown as FileSystemEntry;
    const find = (path: string, dir: boolean, ok: (e: FileSystemEntry) => void, no: () => void) => { let e: Dir | string | undefined = v; for (const p of path.split('/')) e = typeof e === 'object' ? e[p] : undefined; if (e === undefined || (typeof e === 'object') !== dir) no(); else ok(entry(path.split('/').at(-1)!, [fullPath, ...path.split('/').slice(0, -1)].join('/'), e)); };
    return { name, fullPath, isDirectory: true, isFile: false, getDirectory: (p: string, _: object, ok: never, no: never) => find(p, true, ok, no), getFile: (p: string, _: object, ok: never, no: never) => find(p, false, ok, no),
      createReader: () => { let left = Object.entries(v); return { readEntries: (ok: (l: FileSystemEntry[]) => void) => { ok(left.slice(0, 2).map(([n, x]) => entry(n, fullPath, x))); left = left.slice(2); } }; } } as unknown as FileSystemEntry;
  };
  const data: Dir = { 'resources.assets': 'r', level0: 'l', 'a.resS': 's', Managed: { 'x.dll': 'x' } }, items: Dir = { 1: { 'a.crp': 'a', 'preview.png': 'p' }, 816260433: { models: { 'Rail.obj': 'o' } } };
  const exports: Dir = { 'One-20260101-120000.cslmap': 'm', 'One.cslmap.gz': 'z', 'CSLMapView.exe': 'x', Styles: { 'a.cslmap': 'no' } }, maps = ['maps/One-20260101-120000.cslmap', 'maps/One.cslmap.gz', 'maps/Two.cmm.gz'];
  const game = ['game/a.resS', 'game/level0', 'game/resources.assets'], all = [...game, ...maps, 'workshop/1/a.crp', 'workshop/816260433/models/Rail.obj'];
  const steam: Dir = { common: { Other: { Other_Data: { 'resources.assets': 'no' } }, Cities_Skylines: { Cities_Data: data, CSLMapView: exports, CSLModernMap: { 'Two.cmm.gz': 'n' } } }, workshop: { content: { 255710: items, 4000: { 7: { 'b.crp': 'no' } } } } };
  const look = async (name: string, d: Dir) => [...(await findIn([entry(name, '', d)])).keys()].sort();
  assert.deepEqual(await look('steamapps', steam), all); assert.ok(!opened.some((p) => /Other|4000/.test(p)), 'nothing else is opened');
  assert.deepEqual(await look('Steam', { steamapps: steam }), all); assert.deepEqual(await look('workshop', steam.workshop as Dir), all.slice(6)); assert.deepEqual(await look('255710', items), all.slice(6));
  assert.deepEqual(await look('Cities_Skylines', { 'Cities.app': { Contents: { Resources: { Data: data } } } }), game); assert.deepEqual(await look('Cities.app', { Contents: { Resources: { Data: data } } }), game);
  assert.deepEqual(await look('Cities_Data', data), game); assert.deepEqual(await look('Data', data), game); assert.deepEqual(await look('Other_Data', data), [], 'another game');
  const mine: Dir = { Cities_Skylines: { Addons: { Assets: { 'mine.crp': 'm', 'note.txt': 'n', Houses: { Old: { 'two.crp': 't' } } } }, Saves: { 'one.crp': 's', 'one.png': 'p', Old: { 'x.crp': 'no' } }, Maps: { 'm.crp': 'no' } } }, own = ['addons/Houses/Old/two.crp', 'addons/mine.crp', 'saves/one.crp'];
  assert.deepEqual(await look('Cities_Skylines', mine.Cities_Skylines as Dir), own); assert.deepEqual(await look('Saves', (mine.Cities_Skylines as Dir).Saves as Dir), own.slice(2));
  const addons = (mine.Cities_Skylines as Dir).Addons as Dir; assert.deepEqual(await look('Addons', addons), own.slice(0, 2)); assert.deepEqual(await look('Assets', addons.Assets as Dir), own.slice(0, 2));
  assert.deepEqual(await look('Application Support', { Steam: { steamapps: steam }, 'Colossal Order': mine, Another: { Saves: { 'x.crp': 'no' } } }), [...own, ...all].sort(), 'everything in one');
  assert.deepEqual(await look('CSLMapView', exports), maps.slice(0, 2)); assert.deepEqual(await look('Cities_Skylines', { CSLMapView: exports }), maps.slice(0, 2));
  // chosen instead of dropped: a list of every file
  const flat: File[] = [], walk = (at: string, d: Dir) => { for (const [n, v] of Object.entries(d)) if (typeof v === 'string') flat.push(Object.defineProperty(new File([v], n), 'webkitRelativePath', { value: `${at}/${n}` })); else walk(`${at}/${n}`, v); };
  walk('steamapps', steam); const found = pickFrom(flat); assert.deepEqual([...found.keys()].sort(), all);
  for (const [n, d, want] of [['Cities_Skylines', mine.Cities_Skylines as Dir, own], ['Addons', addons, own.slice(0, 2)], ['Assets', addons.Assets as Dir, own.slice(0, 2)]] as const) { flat.length = 0; walk(n, d); assert.deepEqual([...pickFrom(flat).keys()].sort(), want, `${n} chosen`); }
  // and read in pieces, across the blocks they are kept in
  const long = Uint8Array.from({ length: 200000 }, (_, i) => i * 7), disk = diskOf(found, () => new ArrayBuffer(0));
  assert.deepEqual(disk.list('workshop'), ['1', '816260433']); assert.deepEqual(disk.list('workshop/816260433'), ['models']); assert.equal(disk.open('game/none'), null); assert.deepEqual(disk.list('nowhere'), []);
  const parts = inBlocks('t', long.length, (p, n) => long.slice(p, p + n));
  for (const [p, n] of [[0, 4], [65530, 12], [65536, 65536], [131000, 70 * 100], [100, 150000], [199999, 1], [5, 0]]) assert.deepEqual(parts.read(p, n), long.subarray(p, p + n), `${n} bytes at ${p}`);
  assert.throws(() => parts.read(199999, 2)); assert.throws(() => parts.read(-1, 2));
}
// ---- only the sizes of a texture that will show are read
assert.deepEqual(cutTexture(1, 1024, 512, 11, 512), { skip: 1024 * 512 / 2, w: 512, h: 256, mips: 10 }); assert.deepEqual(cutTexture(2, 8, 8, 4, 2), { skip: 64 + 16, w: 2, h: 2, mips: 2 });
assert.deepEqual(cutTexture(1, 256, 256, 9, 512), { skip: 0, w: 256, h: 256, mips: 9 }); assert.equal(cutTexture(1, 2048, 2048, 1, 512).skip, 0, 'there is nothing smaller');
// ---- a compressed texture the graphics card takes, whatever halving left of it
{
  const sizes = (w: number, h: number, n: number) => { const l = Array.from({ length: n }, (_, i) => ({ width: Math.max(1, w >> i), height: Math.max(1, h >> i) })); wholeBlocks(l); return l.map((m) => `${m.width}x${m.height}`).join(' '); };
  assert.equal(sizes(256, 128, 3), '256x128 128x64 64x32'); assert.equal(sizes(215, 215, 8), '216x216 108x108 54x54 27x27 13x13 6x6 3x3 1x1'); assert.equal(sizes(256, 2, 3), '256x4 128x2 64x1'); assert.equal(sizes(9, 9, 4), '12x12', 'a level with another number of blocks is left out');
}
// ---- what is around the screen: a ring, the middle from closer up, all of it from further away
{
  const screen = [[5, 5], [6, 5], [5, 6], [6, 6]].map(([x, y]) => ({ z: 16, x: 32000 + x, y: 32000 + y })), l = around(screen), of = (z: number) => l.filter((a) => a.z === z);
  assert.equal(of(16).length, 12); assert.equal(of(17).length, 8); assert.ok(of(17).every((a) => within(a, screen[0]) || within(a, screen[1]))); assert.equal(of(15).length, 4); assert.equal(l.length, 24);
  assert.deepEqual(l.map((a) => a.z), [...l.map((a) => a.z)].sort((a, b) => [16, 17, 15].indexOf(a) - [16, 17, 15].indexOf(b)), 'the ring first');
  assert.equal(new Set(l.map((a) => `${a.z}/${a.x}/${a.y}`)).size, 24); assert.deepEqual(around([{ z: 13, x: 4000, y: 4000 }]), []); assert.deepEqual(around([]), []);
  assert.ok(around([{ z: 19, x: 262144, y: 262144 }]).every((a) => a.z <= 19));
}
// ---- satellite pictures are taken again when other assets are there, even as many of them
const has = (...assets: string[]) => mark({ game: true, prefabs: 9, packages: assets.length, themes: 1, assets });
assert.equal(new Set([has(), has('1'), has('2'), has('1', '2')]).size, 4); assert.equal(has('1', '2'), has('1', '2'));

// ---- Metro Overhaul Mod: its tracks by name, and its loose models
assert.equal(track('Metro Track'), null); assert.equal(track('Basic Road'), null);
assert.deepEqual(track('Metro Track Elevated NoBar'), { steel: false, station: false, place: 'Elevated', width: '10m', oneWay: false, bar: false });
assert.deepEqual(track('Steel Metro Station Track Ground Large Dual Island'), { steel: true, station: true, place: 'Ground', width: '31m', oneWay: false, bar: false });
assert.ok(parts(track('Metro Track Ground')!).segments.includes('Ground_Fence') && !parts(track('Metro Track Ground NoBar')!).segments.includes('Ground_Fence'));
{
  const own = { ai: 'MetroTrackAI', lanes: [], segments: [{ model: { mesh: 'm', mat: { shader: 'Custom/Net/TrainBridge', tex: {}, color: {}, float: {} } } }], nodes: [] } as unknown as Net, asked: string[] = [];
  const t = momTrack('Metro Track Elevated NoBar', (n) => { asked.push(n); return own; }, (path) => /Rail_LOD|Rail\.obj|MainTex/.test(path) ? path : null)!;
  assert.deepEqual(asked, ['Metro Track Elevated 01']); assert.equal(t.halfWidth, 5); assert.ok(t.segments.length && t.segments.every((s) => /Rail\.obj$/.test(s.model.mesh)), 'files that are not there are left out');
  assert.equal(momTrack('Metro Track Tunnel', () => own, () => null), own, 'tunnels stay the game\'s');
  const square = readObj('v 0 0 0\nv 2 0 0\nv 2 0 2\nv 0 0 2\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nvn 0 1 0\nf 1/1/1 2/2/1 3/3/1 4/4/1\n', false);
  assert.deepEqual([...square.index], [0, 1, 2, 0, 2, 3]); assert.equal(square.pos.length, 12); assert.deepEqual([...square.tangent.subarray(0, 3)], [1, 0, 0]); assert.equal(square.color[1], 0);
}

// ---- models on the map: what stands under water shows only from the surface up, and all of it moves with a ground that isn't flat
{
  const c = new City({ net: { segCount: 0, nodeCount: 0 }, buildings: { count: 0, flags: new Uint32Array(0) }, props: none, trees: none, height: new Float32Array(9).fill(20), water: new Float32Array(9).fill(15), size: 3 } as unknown as CityScene, null as never, () => {}) as unknown as { flat: object; s: Terrain; sunk(x: number, y: number, z: number): number };
  c.flat = { lift: null }; const top = waterLevel(c.s, 0, 0);
  assert.ok(top > 20); assert.ok(Math.abs(c.sunk(0, 20, 0) - (20 - top)) < 1e-6); assert.equal(c.sunk(0, top + 9, 0), 0, 'a deck over the water stands on it');
  c.flat = { lift: () => 7 }; assert.equal(c.sunk(0, top + 9, 0), 7);
  const noon = sunAt(12), night = sunAt(0); assert.ok(Math.abs(noon.dir.x) < 1e-9 && noon.dir.y > 0.8 && noon.to === noon.dir && noon.night === 0); assert.ok(night.low && night.to.y > 0 && night.night === 1); assert.ok(sunAt(8).dir.x > 0 && sunAt(16).dir.x < 0);
}

// ---- the parts of three's shaders that are changed are still there (`swap` throws when one isn't), and the light of the sky reaches the materials
{
  assert.ok(skyCode(new Sky().material.fragmentShader).includes('smoothstep(.993'));
  assert.ok(ShaderChunk.lights_fragment_begin.includes('open * fromSky(transformNormalByInverseViewMatrix(geometryNormal, viewMatrix))'));
  const tree = { uniforms: {} as Record<string, unknown>, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
  material('tree', {}, {} as never, [1, 1, 1], 'grass', 0).onBeforeCompile(tree as never, null as never);
  assert.ok(tree.fragmentShader.includes('fromSky(vec3(0., 1., 0.))')); assert.ok('open' in tree.uniforms && 'skyLight' in tree.uniforms);
}

console.log('street checks passed');
