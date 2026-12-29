// Recent cities: the last few maps opened from a file, kept in this browser (IndexedDB) so they reopen in one
// click. A save loaded over a map is kept with it and reloads too. Files are stored gzip-compressed; the worker
// reads gzip either way. Nothing leaves the browser.
//
// One entry per city and file format: a newer export of the same city in the same format replaces the older one (and
// keeps its save only when it is the very same export), while a .cslmap and a .vellummap of one city are separate.

export type MapFormat = 'cslmap' | 'vellummap' | 'cmm' | 'cs2' | 'save' | 'tpf2';

export interface Recent {
  id: string; // `${format}:${name}`, see recentId
  format: MapFormat;
  name: string; // city name from the export
  file: string; // file name as opened
  generated: string; // export time, from the file
  opened: number; // ms, last opened here
  map: Blob;
  save?: { file: string; blob: Blob };
  /** the map as it was drawn when it was opened, small (JPEG). Not there for cities last opened before these were kept */
  picture?: Blob;
}

/** the entry a map belongs to */
export const recentId = (format: MapFormat, name: string) => `${format}:${name}`;

/** the newest export of a city that was in the Steam folder when it was last opened: a browser can't come back to that folder by itself */
export interface FromFolder {
  name: string; // city name from the file name, and the key
  file: string;
  mtime: number; // ms
  map: Blob;
  picture?: Blob; // taken by itself (shot.ts)
}

// v1 kept one entry per city name (store 'cities', keyed by name); v2 keys them by format and name (store 'maps');
// v3 adds the exports of the Steam folder (store 'folder')
const DB = 'skyline-atlas-cities', STORE = 'maps', OLD_STORE = 'cities', FOLDER = 'folder', KEEP = 30, KEEP_SAVES = 12;

function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 3);
    r.onupgradeneeded = () => {
      const d = r.result, tx = r.transaction!;
      if (!d.objectStoreNames.contains(FOLDER)) d.createObjectStore(FOLDER, { keyPath: 'name' });
      const store = d.objectStoreNames.contains(STORE) ? tx.objectStore(STORE) : d.createObjectStore(STORE, { keyPath: 'id' });
      if (!d.objectStoreNames.contains(OLD_STORE)) return;
      // move v1 entries over, save included. The upgrade can't read the stored file (that would end it), so the format
      // comes from the file name it was opened as; anything not named .vellummap was a .cslmap
      const old = tx.objectStore(OLD_STORE).openCursor();
      old.onsuccess = () => {
        const c = old.result;
        if (!c) { d.deleteObjectStore(OLD_STORE); return; }
        const v = c.value as Omit<Recent, 'id' | 'format'>;
        const format: MapFormat = /\.vellummap(\.gz)?$/i.test(v.file ?? '') ? 'vellummap' : 'cslmap';
        store.put({ ...v, format, id: recentId(format, v.name) });
        c.continue();
      };
    };
    // a later version opened in another tab can upgrade: let go of this connection instead of blocking it
    r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); res(r.result); }; r.onerror = () => rej(r.error);
  });
}
async function req<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, name = STORE): Promise<T> {
  const d = await db();
  return new Promise((res, rej) => { const q = fn(d.transaction(name, mode).objectStore(name)); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}

async function gzipped(b: Blob): Promise<Blob> {
  const h = new Uint8Array(await b.slice(0, 2).arrayBuffer());
  if (h[0] === 0x1f && h[1] === 0x8b) return b;
  return new Response(b.stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

/** writes run one after another: a save remembered while its map is still being gzipped and stored must land on that
 *  record, not be dropped (no record yet) or overwritten by the map's write */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(f: () => Promise<T>): Promise<T> => { const p = queue.then(f, f); queue = p.catch(() => {}); return p; };

/** newest first, after any write still running (a save just loaded shows up); [] when storage is blocked */
export const listRecent = (): Promise<Recent[]> => serial(listNow);
async function listNow(): Promise<Recent[]> {
  try { return ((await req('readonly', (s) => s.getAll())) as Recent[]).sort((a, b) => b.opened - a.opened); }
  catch { return []; }
}

/** remember a map that just opened; keeps the stored save only if it is the same file being reopened, and gives it back */
/** `better`: takes the place of the map kept from the same moment (a save read again, now with the folder that knows its types) */
export const rememberMap = (format: MapFormat, name: string, file: string, generated: string, map: Blob, better = false) => serial(() => rememberMapNow(format, name, file, generated, map, better));
async function rememberMapNow(format: MapFormat, name: string, file: string, generated: string, map: Blob, better: boolean): Promise<Recent['save']> {
  try {
    const id = recentId(format, name);
    const old = (await req('readonly', (s) => s.get(id))) as Recent | undefined;
    const same = !!old && old.generated === generated;
    const rec: Recent = { id, format, name, file, generated, opened: Date.now(), map: same && !better ? old!.map : await gzipped(map), save: same ? old!.save : undefined, picture: old?.picture };
    await req('readwrite', (s) => s.put(rec));
    await trim();
    return rec.save;
  } catch { /* storage blocked or full: the city simply isn't remembered */ }
  return undefined;
}

/** so many cities, whatever formats each was opened in. A save is many times the size of its map: only the last ones keep it */
async function trim(): Promise<void> {
  const all = await listNow(), names = new Set([...new Set(all.map((r) => r.name.normalize('NFC')))].slice(0, KEEP));
  let saves = 0;
  for (const r of all) {
    if (!names.has(r.name.normalize('NFC'))) await forgetNow(r.id);
    else if (r.save && ++saves > KEEP_SAVES) await req('readwrite', (s) => s.put({ ...r, save: undefined }));
  }
}

/** remember the save loaded over a remembered map (`id`: the map's entry, taken when the save was loaded) */
export const rememberSave = (id: string, file: string, save: Blob) => serial(() => rememberSaveNow(id, file, save));
async function rememberSaveNow(id: string, file: string, save: Blob): Promise<void> {
  await add(id, { save: { file, blob: await gzipped(save) } });
  await trim().catch(() => {}); // the next map that is opened tries again
}

/** and what the map looks like, for the start page */
export const rememberPicture = (id: string, picture: Blob) => serial(() => add(id, { picture }));

async function add(id: string, more: Pick<Recent, 'save' | 'picture'>): Promise<void> {
  try {
    const rec = (await req('readonly', (s) => s.get(id))) as Recent | undefined;
    if (rec) await req('readwrite', (s) => s.put({ ...rec, ...more }));
  } catch { /* ignore */ }
}

/** newest first; [] when storage is blocked */
export async function listFolder(): Promise<FromFolder[]> {
  try { return ((await req('readonly', (s) => s.getAll(), FOLDER)) as FromFolder[]).sort((a, b) => b.mtime - a.mtime); }
  catch { return []; }
}
/** keeps the newest export of each city in the folder, one after another; those already kept are left alone. True if anything was kept */
export async function keepFolder(cities: { name: string; map: File }[]): Promise<boolean> {
  let any = false;
  const had = new Map((await listFolder()).map((k) => [k.name, k]));
  for (const { name, map } of cities.slice(0, KEEP)) {
    const old = had.get(name);
    if (old && old.mtime >= map.lastModified) continue;
    try {
      const rec: FromFolder = { name, file: map.name, mtime: map.lastModified, map: await gzipped(map) };
      await req('readwrite', (s) => s.put(rec), FOLDER); any = true;
    } catch { /* storage full or the file is gone: it opens from the folder while that is open */ }
  }
  for (const k of (await listFolder()).slice(KEEP)) await forgetFolder(k.name);
  return any;
}
/** what that export looks like. Not when a newer one took its place or it was removed meanwhile */
export async function pictureFolder(of: FromFolder, picture: Blob): Promise<void> {
  try {
    const s = (await db()).transaction(FOLDER, 'readwrite').objectStore(FOLDER);
    await new Promise<void>((res, rej) => {
      s.transaction.oncomplete = () => res(); s.transaction.onabort = () => rej(s.transaction.error);
      const q = s.get(of.name); q.onsuccess = () => { const now = q.result as FromFolder | undefined; if (now?.mtime === of.mtime) s.put({ ...now, picture }); };
    });
  } catch { /* storage full: drawn again next time */ }
}
export async function forgetFolder(name: string): Promise<void> {
  try { await req('readwrite', (s) => s.delete(name), FOLDER); } catch { /* ignore */ }
}

export const forget = (id: string) => serial(() => forgetNow(id));
async function forgetNow(id: string): Promise<void> {
  try { await req('readwrite', (s) => s.delete(id)); } catch { /* ignore */ }
}
