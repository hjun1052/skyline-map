// Where the models come from: the folder dropped on the page, or the server this copy of the app was started with
// (`npm run local`, `npm run dev`).
import type { Ground, Info, Prefab } from './assets';
import type { Found } from './folder';
import type { Ask } from './models.worker';

/** reading is most of the wait: several do it at once */
const POOL = Math.max(1, Math.min(4, Math.floor(navigator.hardwareConcurrency / 2)));
let pool: { worker: Worker; busy: number }[] = [], known: Info | null = null, asked = 0, opening: Promise<unknown> | null = null;
const waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();
const files: Found = new Map();

function ask<K extends keyof Ask>(type: K, arg: Ask[K], who = pool.reduce((a, b) => b.busy < a.busy ? b : a)): Promise<unknown> {
  who.busy++;
  return new Promise((ok, no) => { waiting.set(++asked, { ok, no }); who.worker.postMessage({ id: asked, type, arg }); }).finally(() => { who.busy--; });
}
function stop(why: string) { for (const p of pool) p.worker.terminate(); pool = []; known = null; for (const w of waiting.values()) w.no(new Error(why)); waiting.clear(); }

/** Adds what was found in a folder to what is there. Null while the game itself is still missing */
export function addFiles(more: Found): Promise<Info | null> { const p = open(more); opening = p.catch(() => {}); return p; }
async function open(more: Found): Promise<Info | null> {
  for (const [k, f] of more) files.set(k, f);
  if (![...files.keys()].some((k) => k.startsWith('game/'))) return null;
  stop('other files');
  const mine = pool = Array.from({ length: POOL }, () => {
    const worker = new Worker(new URL('./models.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: m }) => { const a = waiting.get(m.id); waiting.delete(m.id); if (m.error) a?.no(new Error(m.error)); else a?.ok(m.got as never); };
    worker.onerror = (e) => { if (pool === mine) stop(e.message || 'the reader stopped'); };
    return { worker, busy: 0 };
  });
  try { return known = (await Promise.all(mine.map((w) => ask('open', files, w))))[0] as Info; } catch (e) { if (pool === mine) { stop('no game'); files.clear(); } throw e; }
}

/** what there is to read from; null when nothing is */
export async function modelInfo(): Promise<Info | null> {
  await opening;
  if (known) return known;
  // the public site has no such address, or answers it with a page
  const info = await fetch('/local/info').then((r) => r.ok ? r.json() as Promise<Info> : null).catch(() => null);
  return info?.game ? info : null;
}
const got = async (r: Response) => { if (!r.ok) throw new Error(`${r.url}: ${r.status}`); return r; };
export const groundOf = async (theme: string) => (pool.length ? await ask('ground', theme) : await (await got(await fetch('/local/ground?theme=' + encodeURIComponent(theme)))).json()) as Ground;
/** a Workshop item is always asked of the same reader, which has it open */
async function split(names: string[]) {
  const of = (n: string) => (parseInt(n.slice(n.indexOf('/') + 1)) || 0) % pool.length, out: (Prefab | null)[] = [];
  await Promise.all(pool.map(async (w, i) => { const at = names.flatMap((n, k) => of(n) === i ? [k] : []); if (at.length) (await ask('prefabs', at.map((k) => names[k]), w) as (Prefab | null)[]).forEach((p, k) => { out[at[k]] = p; }); }));
  return out;
}
export const prefabsOf = async (names: string[]) => (pool.length ? await split(names) : await (await got(await fetch('/local/prefabs', { method: 'POST', body: JSON.stringify(names) }))).json()) as (Prefab | null)[];
/** a mesh, or a texture without the levels larger than `max` pixels */
export const dataOf = async (key: string, max?: number) => (pool.length ? await ask('data', { key, max }) : await (await got(await fetch(`/local/data/${key}${max ? `?max=${max}` : ''}`))).arrayBuffer()) as ArrayBuffer;
