import assert from 'node:assert/strict';
import { alike, commonName } from './line-groups';
import { createContextStore } from './context-ui';

for (const [a, b, c] of [['Line 5 Macheon', 'Line 5 Hanam', 'Line 5'], ['Line 1', 'Line 2', ''], ['Line 1', 'Line 10', ''], ['9호선', '9호선 급행', '9호선'], ['2호선내선', '2호선외선', '2호선'], ['5호선(마천)', '5호선(하남)', '5호선'], ['Red', 'Redwood', ''], ['12', '12 A', '']])
  assert.equal(commonName(a, b), c, `${a} / ${b}`);

const line = (id: number, name: string, stops: string, color = '#000', type = 'metro') => ({ id, name, type, color, stops: stops.length, bbox: null, stopNames: [...stops] });
assert.ok(alike(line(1, '5 Macheon Line', 'ABCDEF'), line(2, '5 Hanam Line', 'ABCDXYZ')), 'branches of one colour');
assert.ok(alike(line(1, 'Local', 'ABCDEFGH'), line(2, 'Fast', 'ACEH', '#fff')), 'local and express, whatever they are called');
assert.ok(!alike(line(1, 'Red', 'ABCDEF'), line(2, 'Blue', 'ABCXYZ', '#fff')), 'two lines that share some track');
assert.ok(!alike(line(1, 'A', 'ABCD'), line(2, 'A', 'ABCD', '#000', 'tram')), 'a metro and a tram');
assert.ok(!alike(line(1, 'Bus 1', ''), line(2, 'Bus 1', '')), 'stops without names say nothing');

// groups are kept by name and id, like fares, and a line is in one group at most
const mem = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v) } });
const city = (ls: ReturnType<typeof line>[]) => ({ meta: { name: 'X', lines: ls }, sources: { places: { features: [] } } }) as any;
const ls = ['a', 'b', 'c', 'd'].map((n, i) => line(i + 1, n, 'ABC')), s = createContextStore();
await s.attach(city(ls));
await s.setGroup(null, 'One', [1, 2]); await s.setGroup(null, 'Two', [2, 3, 4]);
assert.deepEqual(s.groups.map((g) => [g.name, g.lines]), [['Two', [2, 3, 4]]], 'a group of one line is none');
await s.setGroup(0, 'Vier', [4, 3]);
assert.deepEqual(s.groups[0].lines, [4, 3], 'the order is kept: the first gives the colour');
await s.setGroup(0, 'Zwei', [3, 4]);
await s.reset();
assert.deepEqual(s.groups.map((g) => [g.name, g.lines]), [['Zwei', [3, 4]]], 'clearing the prices leaves the groups');
s.importJson(JSON.stringify({ format: 'skyline-atlas-context', city: 'X' }));
await new Promise((r) => setTimeout(r, 20));
const next = createContextStore(); await next.attach(city([line(9, 'c', 'ABC'), line(8, 'd', 'ABC')]));
assert.deepEqual(next.groups.map((g) => g.lines), [[9, 8]], 'found again in a newer export with other ids');
await next.setGroup(0, '', []);
assert.equal(next.groups.length, 0); assert.equal(next.ctx!.groups!.length, 0);
s.leave(); assert.equal(s.groups.length, 0, 'another city starts without this one\'s groups');
await s.attach(city(ls)); await s.setGroup(null, 'One', [1, 2]);
s.importJson(JSON.stringify({ format: 'skyline-atlas-context', city: 'X', groups: [] }));
assert.equal(s.groups.length, 0, 'a file that says there are no groups clears them');
// a shared city brings its own, until the reader changes them; nothing is written before that
await new Promise((r) => setTimeout(r, 20)); mem.clear(); // (the import above is still being kept)
const from = [{ name: 'Theirs', lines: [{ id: 1, name: 'a', mode: 'metro' }, { id: 2, name: 'b', mode: 'metro' }] }], guest = createContextStore();
await guest.attach(city(ls), from);
assert.deepEqual(guest.groups.map((g) => [g.name, g.lines]), [['Theirs', [1, 2]]]);
await guest.setTollDefault(5);
await guest.attach(city(ls), [{ ...from[0], name: 'Renamed' }]);
assert.equal(guest.groups[0].name, 'Renamed', 'a price set here doesn\'t hold back the owner\'s next change');
assert.deepEqual(guest.toShare(), [{ ...from[0], name: 'Renamed' }]);
await guest.setGroup(0, '', []);
await guest.attach(city(ls), from);
assert.equal(guest.groups.length, 0, 'taken apart by the reader');
assert.deepEqual(guest.toShare(from), [], 'and by an owner who updates the link');
mem.clear(); await guest.attach(city(ls));
assert.deepEqual(guest.toShare(from), from, 'a browser that never grouped anything keeps what the link has');
console.log('line group checks passed');

// the north is kept the same way
mem.clear();
const own = createContextStore(); await own.attach(city(ls)); assert.equal(own.north, 0); assert.equal(own.northToShare(90), 90, 'what the link has stays when none was set here');
await own.setNorth(180); await own.reset(); assert.equal(own.north, 180, 'clearing the prices leaves the north');
own.importJson(JSON.stringify({ format: 'skyline-atlas-context', city: 'X' })); assert.equal(own.north, 180); await new Promise((r) => setTimeout(r, 20));
own.leave(); assert.equal(own.north, 0, 'another city starts with its own');
await own.attach(city(ls)); assert.equal(own.north, 180, 'found again'); await own.setNorth(0); assert.equal(own.northToShare(90), 0, 'the game\'s own north, chosen');
mem.clear(); const visitor = createContextStore(); await visitor.attach(city(ls), undefined, 90); assert.equal(visitor.north, 90); assert.equal(mem.size, 0, 'nothing is written');
await visitor.setNorth(45); assert.deepEqual([visitor.north, visitor.givenNorth], [45, 90]);
