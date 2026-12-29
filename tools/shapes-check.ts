// Buildings drawn in their own shape: the outline made from a model, its place on the map, and the list itself.
//   npx tsx tools/shapes-check.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCity } from '../src/build';
import { ringArea, type XY } from '../src/geo';
import { parseCity, type CBuilding } from '../src/parse';
import { shapeOf, standing, STEP, type Shapes, type Standing } from '../src/shapes';
import { shapeOfModel } from './outline';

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

// ---- on the map
const file = process.argv[2];
if (file) {
  const c = parseCity(readFileSync(file, 'utf8')), plain = buildCity(c).sources, real = buildCity(c, undefined, undefined, undefined, undefined, list).sources;
  assert.deepEqual(real.lots, plain.lots, 'the lots stay');
  const first = real.buildings.features.filter((f) => !f.properties.up), own = first.filter((f) => f.geometry.type === 'MultiPolygon').length;
  assert.equal(new Set(first.map((f) => f.id)).size, first.length, 'one outline each on the flat map');
  assert(first.length <= plain.buildings.features.length);
  const lots = new Map(real.lots.features.map((f) => [f.id, f.properties.area as number]));
  assert([...first].every((f) => lots.has(f.id)));
  console.log(`${own} of ${plain.buildings.features.length} buildings in their own shape, ${real.buildings.features.length - first.length} towers`);
}
console.log('building shapes: ok');
