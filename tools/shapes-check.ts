// Buildings drawn in their own shape: the outline made from a model, its place on the map, and the list itself.
//   npx tsx tools/shapes-check.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildCity } from '../src/build';
import { ringArea, type XY } from '../src/geo';
import { parseCity, type CBuilding } from '../src/parse';
import { cornersOf, isShape, readOutlines, shapeOf, standing, STEP, type Outlines, type Shapes, type Standing } from '../src/shapes';
import { outlineOf, shapeOfModel } from '../src/outline';
import { packCity, packMap, unpackCity } from '../src/skycity';
import type { Building, MeshData } from '../src/street/assets';
import { agreed } from './shared-shapes';

const quad = (a: number[], b: number[], c: number[], d: number[]) => [[...a, ...b, ...c], [...a, ...c, ...d]];
/** a box without a floor, as the game's models are */
const box = (x0: number, z0: number, x1: number, z1: number, y0: number, y1: number) => [
  ...quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]),
  ...[[x0, z0, x1, z0], [x1, z0, x1, z1], [x1, z1, x0, z1], [x0, z1, x0, z0]].flatMap(([a, b, c, d]) => quad([a, y0, b], [c, y0, d], [c, y1, d], [a, y1, b]))];
const areaOf = (p: XY[][][]) => p.reduce((n, q) => n + q.reduce((m, r) => m + ringArea(r), 0), 0);
const near = (a: number, b: number, by: number, what: string) => assert(Math.abs(a - b) <= by, `${what}: ${a}, not ${b}`);

/** a lot of w x d cells whose front looks along `angle`, corners in the exports' order (buildingCorners in src/sim/buildings.ts) */
const lot = (x: number, z: number, angle: number, w: number, d: number, name = 'L'): CBuilding => {
  const c = Math.cos(angle) * 4, s = Math.sin(angle) * 4;
  return { id: 1, name, myname: '', srv: 'Office', subsrv: '', icls: '', parent: 0, sub: 0, pts: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ x: x + a * w * c + b * d * s, y: 0, z: z + a * w * s - b * d * c })) };
};

// ---- an L-shaped house: 20 x 8 at the back, 8 x 12 to the left of it
const L = shapeOfModel([...box(-10, 4, 10, 12, 0, 9), ...box(-10, -8, -2, 4, 0, 9), ...box(-16, -16, 16, 16, 0, 0.2)], 4);
assert(L && L[1] === 9 && !L[3], 'one block of 9 m');
for (const angle of [0, 0.7, Math.PI / 2, 3, -2]) {
  const s: Standing[] = standing(lot(500, -300, angle, 4, 4), L)!;
  assert.equal(s.length, 1);
  near(areaOf(s[0].polygons), 20 * 8 + 8 * 12, 20, 'its area');
  const ring: XY[] = s[0].polygons[0][0], c = Math.cos(angle), n = Math.sin(angle);
  assert.deepEqual(ring[0], ring.at(-1), 'closed');
  assert(ringArea(ring) > 0, 'outer rings run counter-clockwise');
  // back in the model's own axes, each of its corners has one of the outline's by it
  const own = ring.map(([x, z]) => [c * (x - 500) + n * (z + 300), -n * (x - 500) + c * (z + 300)]);
  for (const [x, z] of [[-10, -8], [-2, -8], [-2, 4], [10, 4], [10, 12], [-10, 12]]) near(Math.min(...own.map((q) => Math.hypot(q[0] - x, q[1] - z))), 0, 1, `corner ${x}, ${z} at angle ${angle}`);
}
// a lot two cells deeper than the type's own: the model keeps to the front, or to the back
const mid = (s: ReturnType<typeof standing>) => { const r = s![0].polygons[0][0], z = r.map((p) => p[1]); return (Math.min(...z) + Math.max(...z)) / 2; };
const usual = mid(standing(lot(0, 0, 0, 4, 4), L));
near(mid(standing(lot(0, 0, 0, 4, 6), L)) - usual, 8, 0.01, 'extra cells at the back');
near(mid(standing(lot(0, 0, 0, 4, 6), [-4, L[1], L[2]])) - usual, -8, 0.01, 'extra cells at the front');

// ---- a yard is a hole, a square is nothing, a tower on a base is two blocks, a viewing tower is its stem
const yard = shapeOfModel([...box(-20, -20, 20, -10, 0, 12), ...box(-20, 10, 20, 20, 0, 12), ...box(-20, -10, -10, 10, 0, 12), ...box(10, -10, 20, 10, 0, 12)], 5);
assert(yard && yard[2].length === 1 && yard[2][0].length === 2, 'a yard is a hole');
near(areaOf(standing(lot(0, 0, 1, 5, 5), yard)![0].polygons), 1600 - 400, 30, 'the yard is left out');
assert.equal(shapeOfModel(box(-8, -8, 8, 8, 0, 1), 2), 0);
assert.deepEqual(standing(lot(0, 0, 0, 2, 2), 0), []);
const tower = shapeOfModel([...box(-20, -20, 20, 20, 0, 10), ...box(-8, -8, 8, 8, 10, 90)], 5);
assert(tower && tower[1] === 10 && tower[3] === 90, 'base and tower');
near(areaOf(standing(lot(0, 0, 0, 5, 5), tower)![1].polygons), 256, 20, 'the tower');
const needle = shapeOfModel([...box(-3, -3, 3, 3, 0, 150), ...box(-20, -20, 20, 20, 140, 160)], 5);
assert(needle && needle[1] === 160, 'its height');
near(areaOf(standing(lot(0, 0, 0, 5, 5), needle)![0].polygons), 36, 6, 'its stem');

// ---- the list
const list = JSON.parse(readFileSync('src/building-shapes.json', 'utf8')) as Shapes;
assert(Object.keys(list.at).length > 4000, 'the game has some 4,300 types');
for (const [name, i] of Object.entries(list.at)) assert(list.shapes[i] !== undefined, name);
for (const s of list.shapes) assert(isShape(s), 'a shared city may have it too');
for (const s of list.shapes) if (s) {
  assert(s[1] >= 1 && s[1] < 1500 && (!s[3] || s[3] > s[1]), 'heights');
  for (const p of [s[2], s[4] ?? []]) for (const rings of p) for (const r of rings) {
    assert(r.length >= 6 && r.length % 2 === 0 && r.every(Number.isInteger));
    let x = 0, z = 0;
    for (let k = 0; k < r.length; k += 2) { x += r[k]; z += r[k + 1]; assert(Math.hypot(x, z) * STEP < 1500, 'near its lot'); }
  }
}
for (const name of ['constructor', '__proto__', 'toString', 'no such type']) assert.equal(shapeOf(list, name), undefined);
assert.equal(standing(lot(0, 0, 0, 4, 4), undefined), null);
assert.equal(standing({ ...lot(0, 0, 0, 4, 4), pts: lot(0, 0, 0, 4, 4).pts.slice(0, 3) }, L), null);
assert.equal(standing(lot(0, 0, 0, 0, 4), L), null, 'a lot without a width');

// ---- from the player's own files: parts are added, one that is shown only at times counts only where nothing else stands
const cube = (w: number, h: number): MeshData => { const t = box(-w, -w, w, w, 0, h); return { pos: new Float32Array(t.flat()), index: new Uint32Array(t.length * 3).map((_, i) => i) } as unknown as MeshData; };
const meshes: Record<string, MeshData> = { flat: cube(8, 1), house: cube(4, 12) }, model = (mesh: string) => ({ mesh, mat: {} });
const type = (main: string, part?: { flags: unknown }) => ({ main: model(main), length: 4, expandFront: true, parts: part ? [{ model: model('house'), pos: [6, 0, 0], angle: 0, ...part }] : [] }) as unknown as Building;
const own = await outlineOf(type('house'), (k) => meshes[k] ?? null);
assert(own && own[0] === -4 && own[1] === 12, 'extra cells at the front, its height');
assert.equal(await outlineOf(type('flat'), (k) => meshes[k] ?? null), 0);
assert.equal(await outlineOf(type('gone'), (k) => meshes[k] ?? null), undefined, 'a model that is gone');
assert.equal(await outlineOf(type('house'), () => { throw new Error('damaged'); }), undefined);

// ---- along with a shared city; anything a stranger's file has instead is refused
const line = (n: number, by = [4, 0]) => Array.from({ length: n }, (_, i) => (i % 2 ? by.map((v) => -v) : by)).flat();
assert(isShape(L) && isShape(tower) && isShape(0) && cornersOf(L) >= 6);
for (const bad of [null, 1, '', {}, [], [4, 9], [4, 0, L[2]], [4, 9.5, L[2]], [4, 9, []], [4, 9, [[]]], [4, 9, [[[1, 2, 3, 4]]]], [4, 9, [[['1', 2, 3, 4, 5, 6]]]], [4, 9, [[[NaN, 2, 3, 4, 5, 6]]]], [1e9, 9, L[2]],
  [4, 9, [[[1e6, 0, 0, 5, 5, 0]]]], [4, 9, L[2], 5, L[2]], [4, 9, L[2], 50], [4, 9, [[line(3001)]]], [4, 1e6, L[2]], [4, 9, Array.from({ length: 1001 }, () => [[0, 0, 5, 0, 0, 5]])]]) assert(!isShape(bad), JSON.stringify(bad)?.slice(0, 80));
for (const bad of [{}, [['a']], [[1, 0]], [['a', 5]], [['x'.repeat(301), 0]], Array.from({ length: 20_001 }, (_, i) => [String(i), 0])]) assert.throws(() => readOutlines(bad));
const small = parseCity(gunzipSync(readFileSync('public/samples/seorang.cslmap.gz')).toString('utf8')), map = await packMap(small), along: Outlines = [['1234567.House_Data', L], ['constructor', tower], ['__proto__', 0]];
assert.deepEqual((await unpackCity(await packCity({ map, outlines: along }))).outlines, along);
assert.equal((await unpackCity(await packCity({ map }))).outlines, undefined);
assert.deepEqual((await unpackCity(await packCity({ map, outlines: [...along, ['a', [4, 9, [[line(3001)]]]], ['b', [4, 9, [[[1e7, 0, 0, 1, 1, 0]]]]]] }))).outlines, along, 'one that nobody could read stays behind');
const many: Outlines = Array.from({ length: 1500 }, (_, i) => [`건물 ${i}`, [4, 9, [[line(1000)]]]]);
assert((await unpackCity(await packCity({ map, outlines: many }))).outlines!.length > 500, 'as many as fit');

// ---- which of those go into the list
const item = '1234567.House_Data', from = (by: string, shape: Outlines[number][1], name = item) => ({ by, outlines: [[name, shape]] as Outlines, buildings: [lot(9, 9, 1, 4, 4, name)] }), none = () => false;
assert.deepEqual(agreed([from('a', L)], none).get(item)?.shape, L);
assert.equal(agreed([from('a', L)], () => true).size, 0, 'the list has it');
assert.equal(agreed([from('a', L, 'My house_Data')], none).size, 0, 'someone\'s own');
assert.equal(agreed([{ ...from('a', L), buildings: [] }], none).size, 0, 'not in the city');
assert.equal(agreed([from('a', L), from('b', 0)], none).size, 0, 'one says this, one that');
assert.deepEqual(agreed([from('a', 0), from('a', 0), from('b', L), from('c', L)], none).get(item)?.shape, L, 'owners count, not cities');
assert.equal(agreed([from('a', [4, 9, [[[1000, 0, 50, 0, 0, 50]]]])], none).size, 0, 'far from its lot');

// ---- on the map
const file = process.argv[2];
if (file) {
  const c = parseCity(readFileSync(file, 'utf8')), plain = buildCity(c).sources, real = buildCity(c, undefined, undefined, undefined, undefined, (n) => shapeOf(list, n)).sources;
  assert.deepEqual(real.lots, plain.lots, 'the lots stay');
  const first = real.buildings.features.filter((f) => !f.properties.up), own = first.filter((f) => f.geometry.type === 'MultiPolygon').length;
  assert.equal(new Set(first.map((f) => f.id)).size, first.length, 'one outline each on the flat map');
  assert(first.length <= plain.buildings.features.length);
  const lots = new Map(real.lots.features.map((f) => [f.id, f.properties.area as number]));
  assert([...first].every((f) => lots.has(f.id)));
  console.log(`${own} of ${plain.buildings.features.length} buildings in their own shape, ${real.buildings.features.length - first.length} towers`);
}
console.log('building shapes: ok');
