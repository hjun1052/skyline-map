// Skyline Map as an app: a window with skylinemap.app in it. All the app adds is that the game's folders are there without
// being chosen, new exports show up by themselves, and it opens without the internet from the copy of the site it came with.
// The page gets no powers of its own: the folders are put into its folder field (src/street/ui.ts) as if someone had chosen them.
import { app, BrowserWindow, Menu, protocol, session, shell } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { folders, ownDir, some, steamDir } from './steam.js';

const SITE = 'https://skylinemap.app', here = import.meta.dirname, korean = () => app.getLocale().startsWith('ko');
const COPY = app.isPackaged ? path.join(process.resourcesPath, 'site') : path.join(here, '..', 'dist');
const given = (name) => app.commandLine.getSwitchValue(name) || undefined;
let win = null, offline = false;

// ------------------------------------------------------------------ without the internet
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2' };
/** the copy of the site stands in at the site's own address, so that what is kept there (cities, settings) is the same */
async function fromCopy(request) {
  const url = new URL(request.url);
  if (url.origin !== SITE) return new Response(null, { status: 503 });
  let file = path.join(COPY, decodeURIComponent(url.pathname));
  if (file.endsWith(path.sep)) file = path.join(file, 'index.html');
  if (!file.startsWith(COPY + path.sep)) return new Response(null, { status: 404 });
  // the live site answers /showcase with showcase.html, and a folder with its index
  for (const f of [file, `${file}.html`, path.join(file, 'index.html')]) try { return new Response(await fs.promises.readFile(f), { headers: { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' } }); } catch { /* the next */ }
  return new Response(null, { status: 404 });
}
function load(copy = false) {
  if (copy !== offline) { if (copy) protocol.handle('https', fromCopy); else protocol.unhandle('https'); offline = copy; }
  win.loadURL(`${SITE}/`).catch(() => {}); // did-fail-load has it
}

// ------------------------------------------------------------------ the folders
let where; // Windows has to be asked for it
const steam = () => folders(...(where ??= [given('steam') ?? steamDir(), given('own') ?? ownDir()]));
/** puts folders into the page's field, one group after another. False when it isn't there: another page, or the site is still loading */
let giving = Promise.resolve();
const give = (dirs) => (giving = giving.then(() => giveNow(dirs)));
async function giveNow(dirs) {
  const page = win?.webContents, tool = page?.debugger;
  if (!tool || !dirs.length || new URL(page.getURL() || 'about:blank').origin !== SITE) return false;
  try {
    if (!tool.isAttached()) tool.attach('1.3');
    const { root } = await tool.sendCommand('DOM.getDocument'), { nodeId } = await tool.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#appFolder' });
    if (!nodeId) return false;
    const taken = async () => { const { attributes: a } = await tool.sendCommand('DOM.getAttributes', { nodeId }), i = a.indexOf('data-taken'); return i < 0 ? '0' : a[i + 1]; };
    // the field takes one folder at a time, and listing a big one takes a while. One without files is never taken
    const { games } = steam(), full = dirs.filter(some);
    for (const dir of full) {
      const before = await taken(), say = (name, value) => tool.sendCommand('DOM.setAttributeValue', { nodeId, name, value });
      await say('data-from', String(games.findIndex((g) => dir === g || path.dirname(dir) === g)));
      await say('data-more', dir === full.at(-1) ? '' : '1');
      await tool.sendCommand('DOM.setFileInputFiles', { nodeId, files: [dir] });
      for (let i = 0; i < 300 && await taken() === before; i++) await new Promise((r) => setTimeout(r, 100));
    }
    return true;
  } catch { return false; /* the page went away meanwhile */ } finally { if (tool.isAttached()) tool.detach(); }
}
let turn = 0;
async function giveAll() {
  const mine = ++turn;
  for (let i = 0; i < 60 && mine === turn && win; i++) { if (await give(steam().all)) break; await new Promise((r) => setTimeout(r, 500)); }
}
const watched = new Map();
/** a folder the game wrote to is given again, once it has been quiet for a moment. Those that weren't there yet are returned */
function watch() {
  const fresh = steam().fresh, news = fresh.filter((dir) => !watched.has(dir));
  for (const [dir, w] of watched) if (!fresh.includes(dir)) { w.close(); watched.delete(dir); }
  for (const dir of news) {
    let due;
    try {
      const w = fs.watch(dir, () => { clearTimeout(due); due = setTimeout(() => void give([dir]), 2000); });
      w.on('error', () => w.close());
      watched.set(dir, w);
    } catch { watched.set(dir, { close() {} }); /* can't be watched: what is new in it is there after the next start */ }
  }
  return news;
}

// ------------------------------------------------------------------ the window
/** the only page in here is the site's; the rest opens in the browser */
const outside = (url) => { if (/^https:\/\//.test(url)) void shell.openExternal(url); };
const signIn = (url) => new URL(url).origin === SITE && new URL(url).pathname.startsWith('/account/');
/** for the account dialog, as the site's own sign-in window says it (src/account.ts) */
const tell = (what) => win?.webContents.executeJavaScript(`new BroadcastChannel('account').postMessage(${JSON.stringify(what)})`).catch(() => {});
let door = null;
/**
 * Google only lets people sign in in a real browser. That one brings a code to a door on this computer, open for as long as it takes;
 * the site gives the session for it only together with the secret, which never leaves the app but for that (worker/account.ts).
 */
function signInOutside() {
  door?.close();
  const secret = randomBytes(32).toString('base64url'), hash = createHash('sha256').update(`app:${secret}`).digest('base64url');
  const mine = door = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://door'), code = url.searchParams.get('code');
    if (req.method !== 'GET' || url.pathname !== '/' || code === null) return res.writeHead(404, { Connection: 'close' }).end();
    mine.close();
    // the app's own cookies: the page has the session from here on
    const ok = !!code && await session.defaultSession.fetch(`${SITE}/account/app`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', Origin: SITE }, body: JSON.stringify({ code, secret }) }).then((r) => r.ok, () => false);
    const text = ok ? (korean() ? '로그인했어요. 이 탭을 닫고 Skyline Map 앱으로 돌아가세요.' : 'You are signed in. Close this tab and go back to the Skyline Map app.')
      : korean() ? '로그인하지 못했어요. Skyline Map 앱에서 다시 시도해 주세요.' : 'Signing in didn\'t work. Please try again in the Skyline Map app.';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", Connection: 'close' })
      .end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Skyline Map</title><p style="font:18px/1.6 system-ui;max-width:26em;margin:20vh auto;padding:0 20px">${text}</p>`);
    void tell(ok);
    if (win?.isMinimized()) win.restore();
    app.focus({ steal: true }); win?.focus();
  });
  mine.on('error', () => void tell(false));
  mine.listen(0, '127.0.0.1', () => { outside(`${SITE}/account/login?app=${hash}&port=${mine.address().port}`); void tell('browser'); });
  setTimeout(() => mine.close(), 10 * 60_000).unref();
}
function open() {
  win = new BrowserWindow({ width: 1440, height: 900, minWidth: 360, minHeight: 480, backgroundColor: '#f1f0eb', autoHideMenuBar: true, title: 'Skyline Map' });
  const page = win.webContents;
  page.setWindowOpenHandler(({ url }) => { if (signIn(url)) signInOutside(); else outside(url); return { action: 'deny' }; });
  page.on('will-navigate', (e) => { if (signIn(e.url)) e.preventDefault(); else if (new URL(e.url).origin !== SITE) { e.preventDefault(); outside(e.url); } });
  page.on('did-fail-load', (_e, code, _why, _url, main) => { if (main && code !== -3 && !offline) load(true); }); // -3: another page was opened instead
  page.on('did-finish-load', () => void giveAll());
  win.on('closed', () => { win = null; });
  load();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    const may = new Set(['clipboard-sanitized-write', 'persistent-storage', 'fullscreen', 'pointerLock']);
    session.defaultSession.setPermissionRequestHandler((_page, what, answer) => answer(may.has(what)));
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []), { role: 'editMenu' },
      { label: korean() ? '보기' : 'View', submenu: [{ label: korean() ? '새로고침' : 'Reload', accelerator: 'CmdOrCtrl+R', click: () => load() }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
      { role: 'windowMenu' },
    ]));
    open(); watch();
    setInterval(() => void give(watch()), 5000); // the game makes the folders for exports and saves when it first needs them
  });
}
