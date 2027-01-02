// The start screen with a Steam folder, in a real browser: dropped and chosen, the exports in it are listed, one opens, and the newest of each city is there without the folder the next time.
//   node tools/steam-folder-check.mjs <browser>      (after npm run build; no packages: Node's own WebSocket and DevTools)
// On Windows the folder is made where Steam puts it, under Program Files, unless Steam is really there. The game's files in it are empty stand-ins.
import { stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const exe = process.argv[2], dist = path.resolve('dist'), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
assert(exe && fs.existsSync(exe), 'name the browser to use');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steam-folder-'));
const usual = process.platform === 'win32' ? path.join(process.env['ProgramFiles(x86)'], 'Steam') : null;
const steam = usual && !fs.existsSync(usual) ? usual : path.join(tmp, 'Steam'), apps = path.join(steam, 'steamapps');
const game = path.join(apps, 'common', 'Cities_Skylines'), names = ['Port Haven-20260102-101500.cslmap.gz', 'Port Haven-20260101-101500.cslmap.gz', '서랑시-20251231-090000.cslmap.gz'];
const put = (file, data = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
names.forEach((n, i) => { const f = path.join(game, 'CSLMapView', n); put(f, fs.readFileSync('public/samples/seorang.cslmap.gz')); const at = Date.now() / 1000 - i * 86400; fs.utimesSync(f, at, at); });
for (const f of ['CSLMapView/CSLMapView.exe', 'CSLMapView/Styles/a.cslmap', 'Cities.exe', 'Cities_Data/resources.assets', 'Cities_Data/level0', 'Cities_Data/Managed/a.dll']) put(path.join(game, f));
put(path.join(apps, 'workshop', 'content', '255710', '123', 'a.crp')); put(path.join(apps, 'common', 'Another Game', 'data.bin')); put(path.join(tmp, 'nothing', 'a.txt')); put(path.join(tmp, 'bare', 'steamapps', 'common', 'Cities_Skylines', 'Cities_Data', 'resources.assets'));

// more cities than are kept; nothing opens these
for (let i = 1; i <= 35; i++) put(path.join(tmp, 'many', 'CSLMapView', `City ${String(i).padStart(2, '0')}-20250101-101500.cslmap`));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((q, r) => {
  const u = decodeURIComponent(new URL(q.url, 'http://x').pathname), f = path.join(dist, u.endsWith('/') ? `${u}index.html` : u);
  if (!f.startsWith(dist) || !fs.existsSync(f)) { r.writeHead(404).end(); return; }
  r.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const proc = spawn(exe, ['--remote-debugging-port=0', `--user-data-dir=${path.join(tmp, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--headless=new', ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const limit = setTimeout(() => { console.error('took too long'); proc.kill(); process.exit(1); }, 170000);
try {
  const ws = new WebSocket(await new Promise((ok, no) => { let s = ''; proc.stderr.on('data', (d) => { s += d; const m = /ws:\/\/\S+/.exec(s); if (m) ok(m[0]); }); proc.on('exit', () => no(new Error(`the browser closed: ${s.slice(-400)}`))); }));
  await new Promise((ok) => { ws.onopen = ok; });
  let id = 0; const waiting = new Map();
  const said = []; // the page's console, told when something fails
  ws.onmessage = (e) => { const m = JSON.parse(e.data), w = waiting.get(m.id); if (m.method === 'Runtime.consoleAPICalled') said.push(m.params.args.map((a) => a.value ?? a.description).join(' ')); if (m.method === 'Runtime.exceptionThrown') said.push(m.params.exceptionDetails.exception?.description); if (w) { waiting.delete(m.id); if (m.error) w.no(new Error(`${w.method}: ${m.error.message}`)); else w.ok(m.result); } };
  const raw = (method, params = {}, sessionId) => new Promise((ok, no) => { waiting.set(++id, { ok, no, method }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetInfos } = await raw('Target.getTargets'), { sessionId } = await raw('Target.attachToTarget', { targetId: targetInfos.find((t) => t.type === 'page').targetId, flatten: true });
  const send = (method, params) => raw(method, params, sessionId);
  const run = async (fn, ...a) => { const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const until = async (what, fn, ms = 30000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) if (await run(fn).catch(() => false)) return; throw new Error(`${what}: ${await run(() => document.querySelector('dialog[open]')?.innerText ?? 'no dialog')}\n${await run(() => document.querySelector('#mineList')?.innerHTML.slice(0, 1500))}\n${said.slice(-20).join('\n')}`); };
  await send('Page.enable'); await send('DOM.enable'); await send('Runtime.enable');
  const start = async () => { await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }); await until('page', () => document.readyState === 'complete' && document.querySelector('#steamBtn') && !document.querySelector('#steamBtn').hidden); await sleep(300); };
  const drop = async (dir) => { for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: 300, y: 300, data: { items: [], files: [dir], dragOperationsMask: 1 } }); };
  const listed = async (how) => {
    await until(how, () => document.querySelector('#mineList [data-history]'));
    assert.deepEqual(await run(() => [...document.querySelectorAll('#mineList [data-found] b')].map((x) => x.textContent)), ['Port Haven', '서랑시'], how);
    assert.deepEqual(await run(() => { document.querySelector('#mineList [data-history]').click(); const l = [...document.querySelectorAll('#historyList span')].map((x) => x.textContent.normalize('NFC')); document.querySelector('#historyClose').click(); return l; }), names.slice(0, 2), how);
    console.log(`ok   ${how}`);
  };
  const opens = async (how) => { await run(() => document.querySelector('#mineList [data-found]').click()); await until(how, () => !document.querySelector('#topbar').hidden && document.querySelector('#welcome').hidden, 60000); console.log(`ok   ${how}`); };
  console.log((await raw('Browser.getVersion')).product, process.platform, apps);

  await start();
  assert(await run(() => document.querySelector('#steamBtn').classList.contains('primary')), 'the folder is the first button');
  // the desktop app gives the folder without anybody asking (first: nothing is kept in this browser yet)
  const give = async (dir) => { const { root } = await send('DOM.getDocument'), { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#appFolder' }); await send('DOM.setFileInputFiles', { nodeId, files: [dir] }); };
  await until('ready', () => !!document.querySelector('#appFolder')); assert(await run(() => document.querySelector('#noMaps').hidden));
  await give(path.join(tmp, 'bare', 'steamapps')); await until('the app found no maps', () => !document.querySelector('#noMaps').hidden && !document.querySelector('dialog[open]'));
  await give(path.join(game, 'CSLMapView')); await until('and now some', () => document.querySelector('#noMaps').hidden && document.querySelectorAll('#mineList [data-found]').length === 2); console.log('ok   the app says so too, until there are some');
  await start();
  await drop(apps); await listed('steamapps dropped'); await until('kept', () => document.querySelectorAll('#mineList [data-from]').length === 2); await opens('a map from the dropped folder');
  await start(); await until('there without the folder', () => document.querySelectorAll('#mineList [data-found]').length === 2); assert(!await run(() => !!document.querySelector('#mineList [data-history]')), 'one export of each');
  await until('pictures of both', () => [...document.querySelectorAll('#mineList [data-found] img')].filter((x) => x.naturalWidth === 600).length === 2, 60000); await opens('a map kept from the folder');
  await start(); await drop(path.join(game, 'CSLMapView')); await listed('CSLMapView dropped');
  // one's own assets alone: they are seen, and the game is asked for
  put(path.join(tmp, 'mine', 'Assets', 'Houses', 'a.crp')); await start(); await drop(path.join(tmp, 'mine', 'Assets'));
  await until('own assets', () => /Your own assets are here/.test(document.querySelector('dialog[open] .sv-found')?.textContent ?? '')); console.log('ok   one\'s own assets alone');
  await start(); await drop(path.join(tmp, 'nothing')); await until('another folder', () => document.querySelector('dialog[open] .sv-found') && !document.querySelector('dialog.sv-busy')); assert(!await run(() => !!document.querySelector('#mineList [data-history]'))); console.log('ok   another folder is told apart');
  await start(); await drop(path.join(tmp, 'bare', 'steamapps')); await until('the game without exported maps', () => document.querySelector('dialog[open] [data-v=guide]:not([hidden])'));
  await run(() => document.querySelector('dialog[open] [data-v=guide]').click()); await until('the guide instead of the folder', () => document.querySelector('#guide').open && document.querySelectorAll('dialog[open]').length === 1); console.log('ok   no exported maps: how to make one');
  await start(); await run(() => document.querySelector('#steamBtn').click());
  const { root } = await send('DOM.getDocument'), { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'dialog input[webkitdirectory]' });
  await send('DOM.setFileInputFiles', { nodeId, files: [apps] }); await listed('steamapps chosen'); await opens('a map from the chosen folder');
  // the cities opened from a file: thirty, in however many formats, and the save of the last twelve
  await run(() => new Promise((ok, no) => { const r = indexedDB.open('skyline-atlas-cities'); r.onsuccess = () => { const tx = r.result.transaction('maps', 'readwrite'), b = new Blob(['x']);
    for (let i = 1; i <= 40; i++) for (const format of i <= 5 ? ['cslmap', 'cmm'] : ['cslmap']) tx.objectStore('maps').put({ id: `${format}:Old ${i}`, format, name: `Old ${i}`, file: 'a', generated: '', opened: Date.now() - i * 1000, map: b, save: { file: 's', blob: b } }); tx.oncomplete = ok; tx.onabort = no; }; }));
  await start(); await run(() => [...document.querySelectorAll('#mineList [data-found]')].at(0).click()); await until('one more', () => document.querySelector('#welcome').hidden, 60000);
  await until('thirty cities stay', () => new Promise((ok) => { const r = indexedDB.open('skyline-atlas-cities'); r.onsuccess = () => { const q = r.result.transaction('maps').objectStore('maps').getAll(); q.onsuccess = () => { r.result.close(); const l = q.result; ok(new Set(l.map((x) => x.name)).size === 30 && l.filter((x) => x.save).length === 12 && l.some((x) => x.id === 'cmm:Old 5') && !l.some((x) => x.name === 'Old 31')); }; }; })); console.log('ok   thirty cities are kept, the last twelve with their save');
  // a save loaded over the map that is open takes the place of the oldest one at once
  const saves = await run(async (code) => { const { rememberMap, rememberSave, listRecent } = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))), b = new Blob(['x']);
    await rememberMap('cslmap', 'New', 'a', '', b); await rememberSave('cslmap:New', 's', b); return (await listRecent()).filter((r) => r.save).map((r) => r.name); }, stripTypeScriptTypes(fs.readFileSync('src/recent.ts', 'utf8'), { mode: 'transform' }));
  assert.equal(saves.length, 12); assert.equal(saves[0], 'New'); console.log('ok   and no more than that once a save is loaded');
  const shown = () => [...document.querySelectorAll('#mineList li:not(.tile-add)')].filter((x) => x.offsetParent).length, all = () => document.querySelectorAll('#mineList li:not(.tile-add)').length;
  await start(); await drop(path.join(tmp, 'many', 'CSLMapView')); await until('many', () => document.querySelectorAll('#mineList [data-found]').length >= 35);
  const few = await run(shown), many = await run(all); assert(few >= 3 && few < 12 && many > 60, `${few} of ${many} shown`); assert(await run(() => !!document.querySelector('.tile-add').offsetParent), 'the card that opens a city stays');
  await run(() => { const f = document.querySelector('#startFind input'); f.value = 'city 35'; f.dispatchEvent(new Event('input', { bubbles: true })); }); assert.equal(await run(shown), 1, 'the search finds the others too');
  await run(() => { const f = document.querySelector('#startFind input'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#mineAll').click(); }); assert.equal(await run(shown), many);
  assert(await run((n) => document.activeElement.closest('li') === document.querySelectorAll('#mineList li')[n], few), 'the first of the others has the focus');
  await run(() => document.querySelector('#mineAll').click()); assert.equal(await run(shown), few); console.log('ok   two rows of many cities, and all of them');
  console.log('steam folder checks passed');
} finally {
  clearTimeout(limit); proc.kill(); server.close(); await sleep(500);
  if (steam === usual) fs.rmSync(steam, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(0);
