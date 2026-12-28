// A tiny zip writer for the format checks (vellummap-check.ts, cmm-check.ts).
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const deflate = async (b: Uint8Array) => new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
export interface ZEntry { name: string; data: Uint8Array; store?: boolean; fakeSize?: number; flags?: number; localName?: string; localMethod?: number; aliasOf?: string }
/** a zip writer that can also forge archives: wrong declared sizes, flags, local headers, entries sharing data, trailing bytes */
export async function zip(entries: ZEntry[], o: { trailing?: Uint8Array; disk?: number } = {}): Promise<Uint8Array> {
  const parts: Uint8Array[] = [], central: Uint8Array[] = [], at = new Map<string, number>();
  let off = 0;
  for (const e of entries) {
    const name = new TextEncoder().encode(e.name), body = e.store ? e.data : await deflate(e.data), crc = crc32(e.data), usize = e.fakeSize ?? e.data.length, method = e.store ? 0 : 8;
    let start = off;
    if (e.aliasOf) start = at.get(e.aliasOf)!; // central record only, pointing at another entry's data
    else {
      const lname = new TextEncoder().encode(e.localName ?? e.name), lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, e.flags ?? 0, true); lh.setUint16(8, e.localMethod ?? method, true); lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, usize, true); lh.setUint16(26, lname.length, true);
      parts.push(new Uint8Array(lh.buffer), lname, body); at.set(e.name, off);
      off += 30 + lname.length + body.length;
    }
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, e.flags ?? 0, true); ch.setUint16(10, method, true); ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, usize, true); ch.setUint16(28, name.length, true); ch.setUint32(42, start, true);
    central.push(new Uint8Array(ch.buffer), name);
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(4, o.disk ?? 0, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer), o.trailing ?? new Uint8Array()], out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let p = 0; for (const b of all) { out.set(b, p); p += b.length; }
  return out;
}
