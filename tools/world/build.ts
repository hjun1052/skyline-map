// Joins the shared cities into one world and writes what /world shows: pictures and places. "The world" in docs/accounts.md says when.
//   npm run world [-- --from https://skylinemap.app]     makes it
//   npm run world -- --upload                            puts the one made last where the site shows it (wrangler has to be signed in)
// Reads the gallery like any visitor. What was read stays in .world/ (not in git), so that the next time only new cities are fetched.
// ponytail: the whole world is in memory at once, about 6 GB for 100 cities; in parts, each with its neighbours' edges, when it no longer fits
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unpackCity, unpackMap } from '../../src/skycity';
import { CELL, freeze, ground, SIDE, thaw, type Ground } from './city';
import { world } from './land';
import { paint, png, SEA, smaller } from './paint';
import { place, type Place } from './place';
import { lines, tidy } from './roads';

const arg = (name: string) => { const k = process.argv.indexOf(name); return k < 0 ? null : process.argv[k + 1]; }, site = arg('--from') ?? 'https://skylinemap.app';
const DIR = '.world', TILE = 1024, BUCKET = 'skyline-map-cities'; mkdirSync(join(DIR, 'cities'), { recursive: true });
const t0 = Date.now(); const log = (s: string) => { console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} s  ${s}`); };
if (process.argv.includes('--upload')) {
  const v = readdirSync(DIR).filter((f) => /^\d{13}$/.test(f) && existsSync(join(DIR, f, 'world.json'))).sort().pop(); if (!v) throw new Error('make one first');
  const put = (key: string, file: string) => execFileSync('npx', ['--yes', 'wrangler@4.40.3', 'r2', 'object', 'put', `${BUCKET}/world/${key}`, '--remote', '--file', join(DIR, v, file)], { stdio: ['ignore', 'ignore', 'inherit'] });
  for (const f of readdirSync(join(DIR, v))) if (f.endsWith('.jpg')) put(`${v}/${f}`, f);
  put('now', 'world.json'); // last: until then the old world is shown
  log(`${v} uploaded`); process.exit(0);
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function ask(path: string): Promise<Response> {
  for (let k = 0; ; k++) { const r = await fetch(site + path); if (r.ok || r.status === 404 || k > 4) return r; await wait(20_000); } // 60 a minute are let through
}

// ---- the cities
const listed: { id: string; rev: string }[] = [];
for (let page: number | null = 0; page !== null;) {
  const r = await ask(`/city/gallery${page ? `/${page}` : ''}`); if (!r.ok) throw new Error(`the gallery: ${r.status}`);
  const g = (await r.json()) as { cities: { id: string; rev: string }[]; more: number | null }; listed.push(...g.cities); page = g.more;
}
const cities = new Map<string, Ground>();
for (const { id, rev } of listed) {
  if (!/^[\w-]+$/.test(id) || !/^[\w-]+$/.test(rev)) continue; const file = join(DIR, 'cities', `${rev}.gz`);
  if (!existsSync(file)) {
    const r = await ask(`/city/file/${rev}`); if (!r.ok) { log(`${id}: ${r.status}, left out`); continue; }
    try { writeFileSync(file, freeze(ground(await unpackMap((await unpackCity(new Uint8Array(await r.arrayBuffer()))).map)))); } catch (e) { log(`${id}: ${(e as Error).message}, left out`); continue; }
  }
  cities.set(id, thaw(readFileSync(file)));
}
log(`${cities.size} of ${listed.length} cities`);
if (!cities.size) throw new Error('no cities');

// ---- where they stand: as in the world that is shown now
const now = await ask('/city/world'), old = now.ok ? ((await now.json()) as { places?: Place[] }).places ?? [] : [];
const places = place(cities, old); log(`${old.length} places kept, ${places.length} in all`);
const o = world(cities, places, log);

// ---- pictures: level 0 is one, each further level has twice as many each way
let size = TILE, levels = 0; while (size < Math.max(o.W, o.H)) { size *= 2; levels++; }
const v = String(Date.now()), out = join(DIR, v), raw = mkdtempSync(join(DIR, 'raw-')); mkdirSync(out);
let rgb = paint(o, size);
for (let z = levels, n = size; z >= 0; z--, n /= 2) {
  for (let y = 0; y < n; y += TILE) for (let x = 0; x < n; x += TILE) { const t = new Uint8Array(TILE * TILE * 3); for (let j = 0; j < TILE; j++) t.set(rgb.subarray(((y + j) * n + x) * 3, ((y + j) * n + x + TILE) * 3), j * TILE * 3); if (t.some((c, k) => c !== SEA[k % 3])) writeFileSync(join(raw, `${z}-${x / TILE}-${y / TILE}.png`), png(t, TILE, TILE)); }
  if (z) rgb = smaller(rgb, n);
}
// ponytail: macOS' own converter, since Node has none and the world is made on a Mac; `cwebp` or `sharp` elsewhere
execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', ...readdirSync(raw).map((f) => join(raw, f)), '--out', out], { stdio: 'ignore' });
log(`pictures, ${levels + 1} levels`);

// ---- places and lines, in points of the largest picture
const left = (size - o.W) >> 1, top = (size - o.H) >> 1, X = (x: number) => Math.round((left + x) * 10) / 10, Y = (y: number) => Math.round((top + o.H - y) * 10) / 10, side = SIDE / CELL;
writeFileSync(join(out, 'world.json'), JSON.stringify({
  v, size, levels, places, cities: places.map((p) => ({ id: p.id, x: X((p.x - o.x) / CELL), y: Y((p.z - o.z) / CELL + side), side })),
  lines: tidy(lines(o)).map((l) => ({ way: l.way, ...(l.city && { city: l.city }), pts: l.pts.map(([x, y]) => [X(x), Y(y)]) })),
}));
log(`written to ${out}`);
