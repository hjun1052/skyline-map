// The game's folders as the readers here see them: from Node (folders.ts), or a folder dropped on the page
// (src/street/models.worker.ts). Paths are joined with "/". Read-only.

export interface Disk {
  /** what is directly in a folder; empty when it isn't there */
  list(dir: string): string[];
  /** null when there is no such file */
  open(path: string): Bytes | null;
}
/** the bytes given out may be shared: nobody writes to them */
export interface Bytes { size: number; read(at: number, n: number): Uint8Array }

const BLOCK = 1 << 16, KEEP = 512;
const blocks = new Map<string, Uint8Array>();
/** The game's files are read in very many tiny pieces: those come out of blocks kept in memory (32 MB of the latest). */
export function inBlocks(path: string, size: number, raw: (at: number, n: number) => Uint8Array): Bytes {
  const block = (i: number) => {
    const k = `${i}:${path}`;
    let b = blocks.get(k);
    if (b) blocks.delete(k); else b = raw(i * BLOCK, Math.min(BLOCK, size - i * BLOCK));
    blocks.set(k, b);
    if (blocks.size > KEEP) blocks.delete(blocks.keys().next().value!);
    return b;
  };
  return { size, read(at, n) {
    if (!(at >= 0 && n >= 0 && at + n <= size)) throw new Error('file ends early');
    if (n > BLOCK) return raw(at, n);
    if (!n) return new Uint8Array(0);
    const i = Math.floor(at / BLOCK), p = at - i * BLOCK, a = block(i);
    if (p + n <= BLOCK) return a.subarray(p, p + n);
    const out = new Uint8Array(n);
    out.set(a.subarray(p)); out.set(block(i + 1).subarray(0, p + n - BLOCK), BLOCK - p);
    return out;
  } };
}

export const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true }), one = new TextDecoder('latin1');
export const text = (b: Uint8Array, from = 0, to = b.length) => utf8.decode(b.subarray(from, to));
export const latin = (b: Uint8Array, from = 0, to = b.length) => one.decode(b.subarray(from, to));
export const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);
