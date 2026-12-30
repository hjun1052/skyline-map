// The city laid on the real map: true size at any latitude, and the way there and back.
import { under, over, stretch, PLACES, place, sizeOf, type Laid } from '../src/realmap';
import { toLngLat, type XY } from '../src/geo';
let bad = 0;
const ok = (what: string, good: boolean) => { console.log(`${good ? '  ok ' : 'FAIL '} ${what}`); if (!good) bad++; };
const rad = Math.PI / 180, far = (a: XY, b: XY) => { const h = Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((b[0] - a[0]) * rad) / 2) ** 2; return 2 * 6378137 * Math.asin(Math.sqrt(h)); };
for (const [name, lng, lat] of PLACES) {
  const l: Laid = { mid: [800, -300], at: [lng, lat], turn: 35 }, view = (x: number, z: number) => ({ center: toLngLat(x, z), zoom: 13, bearing: 20 });
  const a = under(l, view(-1700, -300)), b = under(l, view(3300, -300)), d = far(a.center, b.center);
  ok(`${name}: five kilometres of city are ${Math.round(d)} m of the world`, Math.abs(d - 5000) < 15);
  const back = over(l, a), want = view(-1700, -300);
  ok(`${name}: and back`, Math.abs(back.center[0] - want.center[0]) < 1e-6 && Math.abs(back.center[1] - want.center[1]) < 1e-6 && Math.abs(back.zoom - 13) < 1e-9 && back.bearing === 20);
  ok(`${name}: its zoom makes up for the stretch`, Math.abs(2 ** (13 - a.zoom) - stretch(lat)) < 1e-9);
}
const east = under({ mid: [0, 0], at: [0, 0], turn: 90 }, { center: toLngLat(0, 1000), zoom: 13, bearing: 0 }).center;
ok('turned clockwise by 90°, what was north lies east', east[0] > 0.0089 && Math.abs(east[1]) < 1e-6);
const box = (d: number): XY[] => [[-d, -d], [d, -d], [d, d], [-d, d], [-d, -d]].map(([x, z]) => toLngLat(x, z) as XY);
ok('a square of 2 km with a hole of 1 km has 3 km²', Math.abs(sizeOf([[box(1000), box(500)]]) - 3e6) < 100);
const seoul: Laid = { mid: [0, 0], at: [126.985, 37.555], turn: 0 }, [p, q] = [place(seoul, toLngLat(-1000, 0)), place(seoul, toLngLat(1000, 0))];
ok('the outline has its true size too', Math.abs(far(p, q) - 2000) < 6);
if (bad) process.exit(1);
console.log('real map checks passed');
