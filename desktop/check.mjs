// The app with an invented Steam folder and no internet: the cities are there by themselves, one opens, and what the game exports or saves meanwhile shows up.
//   node check.mjs [the packed app]      (after npm run build in the folder above)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { folders, registered } from './steam.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), sample = gunzipSync(fs.readFileSync('../public/samples/seorang.cslmap.gz')).toString();
const city = (name, date) => gzipSync(sample.replace(/<City>[^<]*/, `<City>${name}`).replace(/<Generated>[^<]*/, `<Generated>${date}`));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skyline-desktop-')), steam = path.join(tmp, 'Steam'), other = path.join(tmp, 'Games "2"'.replaceAll('"', process.platform === 'win32' ? '' : '"')), own = path.join(tmp, 'own'), later = path.join(tmp, 'later');
const put = (file, data = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); const day = /-(\d{4})(\d\d)(\d\d)-\d{6}/.exec(file); if (day) fs.utimesSync(file, new Date(), new Date(+day[1], day[2] - 1, +day[3])); };
// the game is in a second library, as on another disk
put(path.join(steam, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n"0"\n{\n"path"\t\t${JSON.stringify(steam)}\n}\n"1"\n{\n"path"\t\t${JSON.stringify(other)}\n}\n}\n`);
const game = path.join(other, 'steamapps', 'common', 'Cities_Skylines'), maps = path.join(game, 'CSLMapView');
put(path.join(maps, 'Port Haven-20251201-101500.cslmap.gz'), city('Port Haven', '12/1/2025 10:15:00 AM')); put(path.join(maps, 'Port Haven-20260101-101500.cslmap.gz'), city('Port Haven', '1/1/2026 10:15:00 AM')); put(path.join(game, 'Cities_Data', 'resources.assets'));
put(path.join(maps, 'Port Haven-20250901-101500.cslmap.gz'), city('Port Haven', '9/1/2025 10:15:00 AM').subarray(0, 40000)); // cut off
 put(path.join(steam, 'steamapps', 'common', 'Another Game', 'data.bin'));
put(path.join(other, 'steamapps', 'workshop', 'content', '255710', '123', 'a.crp')); put(path.join(own, 'Saves', 'a.crp'));
put(path.join(game, 'CSLModernMap', 'Port Haven-20251101-101500.cslmap.gz'), city('Port Haven', '11/1/2025 10:15:00 AM')); // a second folder with exports
// the game was in the first library before: its exports stayed there
const left = path.join(steam, 'steamapps', 'common', 'Cities_Skylines');
put(path.join(left, 'CSLMapView', 'Port Haven-20251001-101500.cslmap.gz'), city('Port Haven', '10/1/2025 10:15:00 AM'));
assert.deepEqual(folders(steam, own), { games: [game, left], fresh: [maps, path.join(game, 'CSLModernMap'), path.join(left, 'CSLMapView'), path.join(own, 'Saves')], all: [game, path.join(left, 'CSLMapView'), path.join(other, 'steamapps', 'workshop', 'content', '255710'), path.join(own, 'Saves')] });
assert.deepEqual(folders(path.join(tmp, 'none'), path.join(tmp, 'none')), { games: [], fresh: [], all: [] });
if (process.platform !== 'win32') { // a folder that may not be read: the others still count
  const closed = path.join(other, 'steamapps', 'workshop', 'content', '255710'); fs.chmodSync(closed, 0);
  assert.deepEqual(folders(steam, own).all, [game, path.join(left, 'CSLMapView'), path.join(own, 'Saves')]); fs.chmodSync(closed, 0o755);
} else {
  const key = 'HKCU\\Software\\SkylineMapCheck';
  execFileSync('reg', ['add', key, '/v', 'SteamPath', '/d', 'd:/게임/Steam', '/f']);
  try { assert.equal(registered(key), 'd:\\게임\\Steam'); } finally { execFileSync('reg', ['delete', key, '/f']); }
}
console.log('ok   folders are found, in a second library too');

const exe = process.argv[2] ? path.resolve(process.argv[2]) : createRequire(import.meta.url)('electron');
const proc = spawn(exe, [...(process.argv[2] ? [] : ['.']), '--host-resolver-rules=MAP * ~NOTFOUND', `--steam=${steam}`, `--own=${later}`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--remote-debugging-port=0', '--remote-allow-origins=*'], { stdio: ['ignore', 'pipe', 'pipe'] });
const limit = setTimeout(() => { console.error('took too long'); proc.kill(); process.exit(1); }, 150000);
let failed = null;
try {
  let said = '', closed = false; proc.stderr.on('data', (d) => { said += d; }); proc.on('exit', () => { closed = true; });
  const note = path.join(tmp, 'profile', 'DevToolsActivePort'); // written once the app listens
  for (let i = 0; !fs.existsSync(note) && i < 300; i++) { assert(!closed, `the app closed: ${said.slice(-600)}`); await sleep(100); }
  const at = `127.0.0.1:${fs.readFileSync(note, 'utf8').split('\n')[0]}`;
  let page; for (let i = 0; !page && i < 100; i++) { page = (await (await fetch(`http://${at}/json`)).json()).find((t) => t.type === 'page' && t.url.startsWith('https://skylinemap.app/')); await sleep(100); }
  assert(page, 'the site is in the window');
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((ok) => { ws.onopen = ok; });
  let id = 0; const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m.result); waiting.delete(m.id); };
  const run = (fn) => new Promise((ok, no) => { waiting.set(++id, (r) => r.exceptionDetails ? no(new Error(r.exceptionDetails.exception?.description)) : ok(r.result.value)); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(${fn})()`, awaitPromise: true, returnByValue: true } })); });
  const until = async (what, fn, ms = 40000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) if (await run(fn).catch(() => false)) { console.log(`ok   ${what}`); return; } throw new Error(`${what}: ${await run(() => document.querySelector('#mineList')?.innerText ?? location.href)} ${await run(() => document.querySelector('#timelapse')?.innerText ?? '')}`); };
  await until('the city of the folder is there by itself', () => [...document.querySelectorAll('#mineList [data-found] b')].map((x) => x.textContent).join() === 'Port Haven');
  assert(await run(() => scrollY === 0 && !document.querySelector('dialog[open]') && typeof require === 'undefined'), 'nothing asks, and the page has no powers');
  assert(await run(() => !document.querySelector('#mineList .forget')), 'what the app brings can\'t be removed');
  put(path.join(maps, '서랑시-20260102-101500.cslmap.gz'), city('서랑시', '1/2/2026 10:15:00 AM'));
  await until('a new export shows up', () => [...document.querySelectorAll('#mineList [data-found] b')].map((x) => x.textContent.normalize('NFC')).sort().join() === 'Port Haven,서랑시');
  await until('a city gets its picture', () => document.querySelectorAll('#mineList [data-found] img').length === 2, 60000);
  await run(() => [...document.querySelectorAll('#mineList [data-found]')].find((x) => x.textContent.includes('Port Haven')).click());
  await until('a city opens', () => document.querySelector('#welcome').hidden && !document.querySelector('#topbar').hidden);
  await run(() => document.querySelector('#timelapseBtn').click());
  await until('its time-lapse has the older exports of all folders and plays, without the damaged one', () => document.querySelector('#timelapse .tl-range')?.max === '3' && /1/.test(document.querySelector('#toast').textContent));
  const taken = await run(() => document.querySelector('#appFolder').dataset.taken);
  put(path.join(later, 'Saves', 'a.crp')); // the game's first save: there was no such folder when the app started
  await until('a folder for saves made later is found', `() => document.querySelector('#appFolder').dataset.taken > ${taken}`, 20000);
  await run(() => { location.href = '/showcase'; });
  await until('the tour opens without the internet', () => location.pathname === '/showcase' && document.querySelectorAll('h2').length > 3);
  // the sample is called Seorang, and so is a city in the folder: that one's exports aren't its past
  for (const m of [1, 2]) put(path.join(maps, `Seorang-2025010${m}-101500.cslmap.gz`), city('Seorang', `1/${m}/2025 10:15:00 AM`));
  await run(() => { location.href = '/?sample'; });
  await until('the sample opens, with the folder there', () => !document.querySelector('#topbar').hidden && [...document.querySelectorAll('#mineList [data-found] b')].some((x) => x.textContent === 'Seorang'));
  await run(() => document.querySelector('#timelapseBtn').click()); await sleep(1500);
  assert(await run(() => !!document.querySelector('#timelapse [data-a=pick]') && !document.querySelector('#timelapse .tl-range')), 'the sample takes no exports of a city with the same name');
  console.log('desktop checks passed');
} catch (e) { failed = e; } finally {
  clearTimeout(limit); proc.kill(); await sleep(1500);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
if (failed) { console.error(failed); process.exit(1); }
process.exit(0);
