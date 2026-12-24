// Reads the models from the folder dropped on the page, away from the page itself. The files stay where they are: only
// the pieces needed are read, when they are needed. What the browser keeps of them (keep.ts) is packed and unpacked here.
import { Library } from '../../local/library';
import { diskOf, type Found } from './folder';
import { unzip, zip } from './keep';

const reader = new FileReaderSync();
let lib: Library | null = null;

const has = (files: Found, dir: string) => { for (const k of files.keys()) if (k.startsWith(dir + '/')) return dir; return null; };

export type Ask = { open: Found; ground: string; prefabs: string[]; data: { key: string; max?: number }; zipped: Ask['data']; kept: { blob: Blob | ArrayBuffer; max?: number } };
function answer(type: keyof Ask, arg: never): unknown {
  if (type === 'kept') { const { blob, max } = arg as Ask['kept']; return unzip(blob, max); }
  if (type === 'zipped') return zip(answer('data', arg) as ArrayBuffer);
  if (type === 'open') { const f = arg as Found; lib = new Library(diskOf(f, (b) => reader.readAsArrayBuffer(b)), { game: 'game', workshop: has(f, 'workshop'), addons: has(f, 'addons') }, true); return lib.info(); }
  if (type === 'data') { const { key, max } = arg as Ask['data'], d = lib!.data(key, max); if (!d) throw new Error('unknown key'); return d.buffer; }
  return type === 'ground' ? lib!.ground(arg) : lib!.prefabs(arg);
}
onmessage = async ({ data: { id, type, arg } }: MessageEvent<{ id: number; type: keyof Ask; arg: never }>) => {
  try { const got = await answer(type, arg); (self as unknown as Worker).postMessage({ id, got }, got instanceof ArrayBuffer ? [got] : []); } catch (e) { (self as unknown as Worker).postMessage({ id, error: (e as Error).message || 'failed' }); }
};
