// Lines beside each other keep their sides along a track whose pieces point either way (src/sides.ts).
import assert from 'node:assert';
import type { CSeg } from './parse';
import { swappedSides } from './sides';

const seg = (id: number, sn: number, en: number, a: [number, number], b: [number, number]): CSeg =>
  ({ id, sn, en, icls: '', width: 8, name: '', customName: '', pts: [{ x: a[0], y: 0, z: a[1] }, { x: b[0], y: 0, z: b[1] }], path: null });
const users = (segs: CSeg[]) => new Map(segs.map((s) => [s.id, [1, 2]]));
const agree = (l: Set<number>, a: number, b: number) => l.has(a) === l.has(b);

// a straight track; the second piece points backwards
let segs = [seg(1, 1, 2, [0, 0], [100, 0]), seg(2, 3, 2, [200, 0], [100, 0]), seg(3, 3, 4, [200, 0], [300, 0])];
let l = swappedSides(segs, users(segs));
assert(agree(l, 1, 3) && !agree(l, 1, 2));
// a ring of four, two of them backwards, comes out even all round
segs = [seg(1, 1, 2, [0, 0], [100, 60]), seg(2, 3, 2, [200, 0], [100, 60]), seg(3, 3, 4, [200, 0], [100, -60]), seg(4, 1, 4, [0, 0], [100, -60])];
l = swappedSides(segs, users(segs));
assert(!agree(l, 1, 2) && agree(l, 1, 4) === false && agree(l, 2, 3) === false);
// two tracks beside each other, one for each direction
segs = [seg(1, 1, 2, [0, 0], [100, 0]), seg(2, 3, 4, [100, 8], [0, 8])];
l = swappedSides(segs, users(segs));
assert(!agree(l, 1, 2));
// one line alone, or two that part, leave everything as it is
assert.equal(swappedSides(segs, new Map([[1, [1]], [2, [2]]])).size, 0);
console.log('sides: ok');
