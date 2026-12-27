// What a city needs of the player's game, kept in this browser (IndexedDB) once it was read, so that street view and
// satellite pictures open without the folder the next time. A city uses a few thousand of the models in the game and the
// Workshop: of 43 GB, a city full of Workshop items needs 4.5, and compressed 1.4. Nothing leaves the browser.
//
// Tens of thousands of small pieces are written as a few hundred files ("packs") of 8 MB, each with the list of what is in it.
// The descriptions of a city's prefabs come last and all at once: a prefab that is described has its models here too.
import type { CityScene } from './city';
import { cutTexture, HEAD, type Ground, type Info, type Mat, type Model, type Prefab } from './assets';

const DB = 'skyline-game', STORE = 'packs', PACK = 8 << 20, AT_ONCE = 3;
/** the sharpest that is ever asked for: of what a model looks like from close by, and of its other maps */
const SHARP = 2048, OTHERS = 1024;

/** a road from the Workshop that is gone is drawn as one of the game's */
export const ROAD_FALLBACK: [RegExp, string][] = [[/highway/i, 'Highway'], [/large|six|eight|8l|6l/i, 'Large Road'], [/medium|avenue|four|4l/i, 'Medium Road'], [/gravel|dirt/i, 'Gravel Road'], [/road|street|lane|alley|2l|3l/i, 'Basic Road']];

export interface Pack { id?: number; blob: Blob; names: string[]; /** where each piece ends */ ends: number[] }
/** where a piece is */
export interface Place { blob: Blob; at: number; end: number }

export function packed(pieces: [string, BlobPart & { byteLength: number }][]): Pack {
  let end = 0;
  return { blob: new Blob(pieces.map(([, b]) => b)), names: pieces.map(([n]) => n), ends: pieces.map(([, b]) => end += b.byteLength) };
}
/** the later of two pieces with the same name counts */
export const placesIn = (packs: Pack[]) => new Map(packs.flatMap(({ blob, names, ends }) => names.map((n, i): [string, Place] => [n, { blob, at: i ? ends[i - 1] : 0, end: ends[i] }])));
const whole = (p: Place) => p.blob.slice(p.at, p.end);
// both run in the readers (models.worker.ts): on the page they would hold it up
export const zip = (b: ArrayBuffer) => new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
/** a mesh, or a texture without the levels larger than `max` */
export async function unzip(b: Blob | ArrayBuffer, max?: number): Promise<ArrayBuffer> {
  const all = await new Response(new Response(b).body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  if (!max) return all;
  const [kind, w, h, mips] = new Uint32Array(all, 0, 4), cut = cutTexture(kind, w, h, mips, max);
  if (!cut.skip) return all;
  const at = Math.min(cut.skip, all.byteLength - HEAD), out = all.slice(at);
  new Uint32Array(out, 0, 4).set([kind, cut.w, cut.h, cut.mips]);
  return out;
}

/** the prefabs a city asks for by itself; each may ask for more (`partsOf`) */
export function needed(s: CityScene): string[] {
  const out = new Set(ROAD_FALLBACK.flatMap(([, n]) => [`net/${n}`, `net/${n} Elevated`]));
  const add = (kind: string, prefab: ArrayLike<number>, names: (string | null)[], flags?: ArrayLike<number>) => { for (let i = 0; i < prefab.length; i++) { const n = (!flags || flags[i] & 1) && names[prefab[i]]; if (n) out.add(`${kind}/${n}`); } };
  add('building', s.buildings.prefab, s.buildings.prefabNames, s.buildings.flags); add('net', s.net.segPrefab, s.net.prefabNames, s.net.segFlags);
  add('prop', s.props.prefab, s.props.names); add('tree', s.trees.prefab, s.trees.names);
  if (s.cars) add('vehicle', s.cars.prefab, s.cars.names);
  for (const n of s.net.segTree.values()) out.add(`tree/${n}`);
  return [...out];
}
/** the models a prefab is made of, and the props and trees that stand on it or that it turns into */
export function partsOf(p: Prefab | null): { models: Model[]; items: string[] } {
  const models: Model[] = [], items: string[] = [];
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) { if (typeof v[0] === 'object') v.forEach(walk); return; }
    const o = v as Partial<Model> & { prop?: string; tree?: string; variations?: { name: string }[] };
    if (o.mesh && o.mat) { models.push(o as Model); return; }
    if (o.prop) items.push(`prop/${o.prop}`);
    if (o.tree) items.push(`tree/${o.tree}`);
    if (o.variations) items.push(...o.variations.map((x) => `${p!.kind}/${x.name}`));
    Object.values(o).forEach(walk);
  };
  walk(p);
  return { models, items };
}
const texturesOf = (m: Mat): [string, number][] => Object.entries(m.tex).map(([k, key]) => [key, k === '_MainTex' ? SHARP : OTHERS]);

// ---- the packs

const done = <R>(q: IDBRequest<R>) => new Promise<R>((ok, no) => { q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
function db(): Promise<IDBDatabase> {
  const q = indexedDB.open(DB, 1);
  q.onupgradeneeded = () => { q.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true }); };
  return done(q).then((d) => { d.onversionchange = () => d.close(); return d; });
}
/** done once it is written for good: a full disk only shows at the end of a transaction */
async function change(what: (s: IDBObjectStore) => void): Promise<void> {
  const d = await db(), tx = d.transaction(STORE, 'readwrite');
  try { await new Promise<void>((ok, no) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => no(tx.error ?? new Error('not written')); what(tx.objectStore(STORE)); }); } finally { d.close(); places = null; shelves.clear(); }
}
let places: Promise<Map<string, Place>> | null = null;
/** empty when nothing is kept, or storage is blocked */
const all = () => places ??= (async () => { const d = await db(); try { return placesIn(await done(d.transaction(STORE).objectStore(STORE).getAll()) as Pack[]); } finally { d.close(); } })().catch(() => new Map());
// Asking for a piece takes the browser ten times as long as unpacking a small one, and most are small: a pack is read as a whole
// the first time, and its small pieces stay in memory.
// ponytail: up to 120 MB with a city full of Workshop items; let go of the packs used longest ago if that is ever too much
const SMALL = 32 << 10, shelves = new Map<Blob, Promise<Map<number, ArrayBuffer>>>();
async function piece(p: Place): Promise<Blob | ArrayBuffer> {
  if (p.end - p.at >= SMALL) return whole(p);
  let shelf = shelves.get(p.blob);
  if (!shelf) {
    shelf = Promise.all([p.blob.arrayBuffer(), all()]).then(([b, at]) => new Map([...at.values()].filter((q) => q.blob === p.blob && q.end - q.at < SMALL).map((q) => [q.at, b.slice(q.at, q.end)])));
    shelves.set(p.blob, shelf); shelf.catch(() => shelves.delete(p.blob));
  }
  return (await shelf).get(p.at) ?? whole(p);
}
const json = async <X>(name: string): Promise<X | null> => { const p = (await all()).get(name); return p ? await new Response(await piece(p)).json() as X : null; };

let cleared = 0;
export const forgetGame = () => { cleared++; return change((s) => s.clear()); };
/** in bytes */
export async function keptSize(): Promise<number> { return [...new Set([...(await all()).values()].map((p) => p.blob))].reduce((n, b) => n + b.size, 0); }
/** how many of the prefabs this city asks for are not kept; null when it can't be shown at all */
export async function lacking(s: CityScene): Promise<number | null> {
  const at = await all();
  return at.has('info') && at.has(`ground/${s.environment}`) ? needed(s).filter((n) => !at.has(n)).length : null;
}

// ---- read as from the game (models.ts)

export const keptInfo = () => json<Info>('info');
export const keptGround = async (theme: string) => (await json<Ground>(`ground/${theme}`))!;
export const keptPrefabs = (names: string[]) => Promise.all(names.map((n) => json<Prefab>(n)));
/** a mesh or a texture, to `unzip` */
export async function keptData(key: string): Promise<Blob | ArrayBuffer> {
  const at = await all(), p = at.get(key) ?? at.get(`${key}@${SHARP}`) ?? at.get(`${key}@${OTHERS}`);
  if (!p) throw new Error('not kept');
  return piece(p);
}

export interface Source { info: Info; /** tells one version of the game's files from another */ stamp: string; ground(theme: string): Promise<Ground>; prefabs(names: string[]): Promise<(Prefab | null)[]>; /** through `zip` */ data(key: string, max?: number): Promise<ArrayBuffer> }
/** Keeps everything `s` needs that isn't here yet. The number of new pieces; `ended` stops it early, what was written until then is good for the next time */
export async function keepCity(s: CityScene, from: Source, ended: () => boolean): Promise<number> {
  const text = new TextEncoder(), stamp = await json<string>('stamp'), mine: number[] = [];
  // ids in the game's files mean something else after an update
  if (stamp !== from.stamp) await forgetGame();
  const at = await all(), since = cleared, stop = () => ended() || cleared !== since; // removed on the start screen in the meantime
  let pieces: Parameters<typeof packed>[0] = [], size = 0, news = 0, failed = false, writing = Promise.resolve();
  const flush = () => { const p = packed(pieces); pieces = []; size = 0; return writing = writing.then(() => change((o) => { if (cleared === since) o.add(p).onsuccess = (e) => { mine.push((e.target as IDBRequest<number>).result); }; })); };
  const add = (name: string, b: BlobPart & { byteLength: number }) => { pieces.push([name, b]); size += b.byteLength; news++; return size > PACK ? flush() : undefined; };
  const say = (name: string, v: unknown) => add(name, text.encode(JSON.stringify(v)));
  if (stamp !== from.stamp) { void say('stamp', from.stamp); news = 0; }

  const found = new Map<string, Prefab | null>(), data = new Map<string, number>(), ground = await from.ground(s.environment);
  const want = (k: string, max: number) => { if (max > (data.get(k) ?? -1)) data.set(k, max); };
  for (const k of Object.values(ground.tex)) if (k) want(k, SHARP);
  for (let next = needed(s); next.length;) {
    const l = await from.prefabs(next), more = new Set<string>();
    if (stop()) return 0;
    next.forEach((n, i) => { found.set(n, l[i]); const { models, items } = partsOf(l[i]); items.forEach((x) => more.add(x)); for (const m of models) { want(m.mesh, 0); for (const [k, max] of texturesOf(m.mat)) want(k, max); } });
    next = [...more].filter((n) => !found.has(n));
  }
  try {
    const left = [...data].map(([k, max]) => ({ k, max, name: max ? `${k}@${max}` : k })).filter((x) => !at.has(x.name)).values();
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (const { k, max, name } of left) {
        if (stop() || failed) return;
        const b = await from.data(k, max || undefined).catch(() => null); // damaged, or gone: it is missing with the folder as well
        if (b && cleared === since) await add(name, b);
      }
    }));
    if (pieces.length) await flush();
    if (stop()) return 0;
    const now: [string, unknown][] = [...found, [`ground/${s.environment}`, ground], ['info', from.info]];
    for (const [name, v] of now) {
      const p = at.get(name);
      if (!v && p && !from.info.packages) continue; // the Workshop folder isn't there this time: what was kept of it is still good
      const b = text.encode(JSON.stringify(v)); if (!p || await whole(p).text() !== JSON.stringify(v)) { pieces.push([name, b]); news++; }
    }
    if (pieces.length) await flush();
    return cleared === since ? news : 0;
  } catch (e) {
    failed = true;
    if (stop()) return 0; // the files it was reading from were changed for others
    // no room: half a city is of no use, and the space may be needed
    await writing.catch(() => {}); await change((o) => { for (const id of mine) o.delete(id); }).catch(() => {});
    throw e;
  }
}
