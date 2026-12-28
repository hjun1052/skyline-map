/** gunzip, refusing to grow past `max` bytes (a small file can't unpack into gigabytes) */
export async function gunzip(b: Uint8Array, max: number): Promise<Uint8Array> {
  const r = new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = []; let n = 0;
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    n += value.length;
    if (n > max) { void r.cancel(); throw new Error('too large'); }
    chunks.push(value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** an opened file's bytes, unzipped when it is gzip. A large city's export has 100 to 200 MB of text; a browser can't hold a text of more than 512 */
export async function loadBytes(buf: ArrayBuffer): Promise<Uint8Array> {
  const b = new Uint8Array(buf);
  return b[0] === 0x1f && b[1] === 0x8b ? gunzip(b, 512 * 1024 * 1024) : b;
}
