// Where the models come from: the folder dropped on the page, what this browser kept of it the last time, or the server
// this copy of the app was started with (`npm run local`, `npm run dev`).
import { MOM } from '../../local/mom';
import type { Ground, Info, Prefab } from './assets';
import type { CityScene } from './city';
import { isAssetFile, type Found } from './folder';
import { forgetGame, keepCity, keptData, keptGround, keptInfo, keptPrefabs } from './keep';
import type { Ask } from './models.worker';
import type { Outlines } from '../shapes';

/** reading is most of the wait: several do it at once */
const POOL = Math.max(1, Math.min(4, Math.floor(navigator.hardwareConcurrency / 2)));
let pool: { worker: Worker; busy: number }[] = [], known: Info | null = null, kept: Info | null = null, asked = 0, opening: Promise<unknown> | null = null;
const waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();
const files: Found = new Map();

function ask<K extends keyof Ask>(type: K, arg: Ask[K], who = pool.reduce((a, b) => b.busy < a.busy ? b : a)): Promise<unknown> {
  who.busy++;
  return new Promise((ok, no) => { waiting.set(++asked, { ok, no }); who.worker.postMessage({ id: asked, type, arg }); }).finally(() => { who.busy--; });
}
function stop(why: string) { for (const p of pool) p.worker.terminate(); pool = []; known = kept = null; for (const w of waiting.values()) w.no(new Error(why)); waiting.clear(); }

function start() {
  stop('other files');
  const mine: typeof pool = pool = Array.from({ length: POOL }, () => reader((why) => { if (pool === mine) stop(why); }));
  return mine;
}
function reader(broke: (why: string) => void) {
  const worker = new Worker(new URL('./models.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: m }) => { const a = waiting.get(m.id); waiting.delete(m.id); if (m.error) a?.no(new Error(m.error)); else a?.ok(m.got as never); };
  worker.onerror = (e) => broke(e.message || 'the reader stopped');
  return { worker, busy: 0 };
}

let opened = () => {};
/** tells when the game's folder can be read */
export const onFolder = (f: () => void) => { opened = f; };
/** Adds what was found in a folder to what is there, or still is being looked for. Null while the game itself is still missing */
export function addFiles(more: Found | Promise<Found>): Promise<Info | null> { const p = open(more); opening = p.catch(() => {}); return p; }
async function open(more: Found | Promise<Found>): Promise<Info | null> {
  for (const [k, f] of await more) files.set(k, f);
  if (![...files.keys()].some((k) => k.startsWith('game/'))) return null;
  const mine = start();
  try { known = (await Promise.all(mine.map((w) => ask('open', files, w))))[0] as Info; opened(); return known; } catch (e) { if (pool === mine) { stop('no game'); files.clear(); } throw e; }
}

/** the files that say what a road or building type is, for opening a save as a map; undefined without a folder */
export function typeFiles(): Found | undefined { const l = [...files].filter(([k]) => isAssetFile(k)); return l.length ? new Map(l) : undefined; }

/** what there is to read from; null when nothing is */
export async function modelInfo(): Promise<Info | null> {
  await opening;
  if (known || kept) return known ?? kept;
  // the public site has no such address, or answers it with a page
  const info = await fetch('/local/info').then((r) => r.ok ? r.json() as Promise<Info> : null).catch(() => null);
  return info?.game ? info : null;
}
/** Shows a city with what was kept of the game (keep.ts), of which it lacks `without` things; false with another city, which has to be looked at first */
export async function useKept(yes: boolean, without = 0): Promise<boolean> {
  const info = yes ? await keptInfo() : null;
  if (known) return true; // the folder itself is open
  if (kept && !info) stop('another city');
  if (info && !kept) { start(); kept = without ? { ...info, without } : info; }
  return !!kept;
}
/** which game the files belong to: an update changes some of them, and what the numbers in them stand for */
function stamp(): string {
  let h = 0x811c9dc5;
  for (const k of [...files.keys()].filter((k) => k.startsWith('game/') || k.startsWith(`workshop/${MOM}/`)).sort()) { const f = files.get(k)!; for (const c of `${k}:${f.size}:${f.lastModified};`) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193); }
  return (h >>> 0).toString(36);
}
/** keeps what a city needs of the folder's files; null without a folder */
export async function keepFor(s: CityScene, stop: () => boolean) {
  const mine = pool;
  return known ? keepCity(s, { info: known, stamp: stamp(), ground: groundOf, prefabs: prefabsOf, data: (key, max) => ask('zipped', { key, max }) as Promise<ArrayBuffer> }, () => stop() || pool !== mine) : null;
}
/** removes what was kept, and stops using it */
export const forgetKept = () => { void useKept(false); return forgetGame().catch(() => {}); };
const got = async (r: Response) => { if (!r.ok) throw new Error(`${r.url}: ${r.status}`); return r; };
export const groundOf = async (theme: string) => (kept ? await keptGround(theme) : pool.length ? await ask('ground', theme) : await (await got(await fetch('/local/ground?theme=' + encodeURIComponent(theme)))).json()) as Ground;
/** a Workshop item is always asked of the same reader, which has it open */
async function split(names: string[]) {
  const of = (n: string) => (parseInt(n.slice(n.indexOf('/') + 1)) || 0) % pool.length, out: (Prefab | null)[] = [];
  await Promise.all(pool.map(async (w, i) => { const at = names.flatMap((n, k) => of(n) === i ? [k] : []); if (at.length) (await ask('prefabs', at.map((k) => names[k]), w) as (Prefab | null)[]).forEach((p, k) => { out[at[k]] = p; }); }));
  return out;
}
export const prefabsOf = async (names: string[]) => (kept ? await keptPrefabs(names) : pool.length ? await split(names) : await (await got(await fetch('/local/prefabs', { method: 'POST', body: JSON.stringify(names) }))).json()) as (Prefab | null)[];
/** a mesh, or a texture without the levels larger than `max` pixels */
export const dataOf = async (key: string, max?: number) => (kept ? await ask('kept', { blob: await keptData(key), max }) : pool.length ? await ask('data', { key, max }) : await (await got(await fetch(`/local/data/${key}${max ? `?max=${max}` : ''}`))).arrayBuffer()) as ArrayBuffer;

/** What building types look like from above, as far as the open folder has them or this browser kept them; `ended` stops between two bundles */
export async function outlinesOf(names: string[], ended: () => boolean): Promise<Outlines> {
  await opening;
  const folder = !!known, out: Outlines = [];
  if (!names.length || (!folder && !await keptInfo())) return out;
  let broke = () => {}; const broken = new Promise<never>((_, no) => { broke = () => no(new Error('the reader stopped')); }); broken.catch(() => {});
  const readers = folder ? pool : [reader(broke)], left = readers.map((_, i) => names.filter((n) => (parseInt(n) || 0) % readers.length === i));
  try {
    await Promise.all(readers.map(async (w, i) => { while (left[i].length && !ended()) out.push(...await Promise.race([broken, ask('outlines', left[i].splice(0, 20), w) as Promise<Outlines>])); }));
  } finally { if (!folder) readers[0].worker.terminate(); }
  return out;
}
