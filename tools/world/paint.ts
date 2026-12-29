// The world as a picture: heights in soft colours, lit from the north-west, water darker where it is deep.
import { crc32, deflateSync } from 'node:zlib';
import { CELL } from './city';
import { clamp } from './grid';
import type { World } from './land';

const LAND: [number, number[]][] = [[0, [214, 226, 196]], [60, [222, 230, 200]], [200, [232, 230, 205]], [450, [226, 214, 190]], [800, [216, 204, 190]], [1300, [240, 238, 236]]];
/** the open sea, also around the picture (src/world.ts has the same) */
export const SEA = [90, 136, 186];

/** `size` × `size` points, north at the top; what lies outside the world is sea */
export function paint(o: World, size: number): Uint8Array {
  const { W, H, h, w } = o, rgb = new Uint8Array(size * size * 3), left = (size - W) >> 1, top = (size - H) >> 1;
  for (let k = 0; k < rgb.length; k++) rgb[k] = SEA[k % 3];
  const at = (x: number, y: number) => { const p = clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1); return h[p] + w[p]; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x, q = ((top + H - 1 - y) * size + left + x) * 3, gx = (at(x + 1, y) - at(x - 1, y)) / CELL, gy = (at(x, y + 1) - at(x, y - 1)) / CELL;
    const light = 0.35 + 0.92 * Math.max(0, (0.5 * gx - 0.5 * gy + Math.SQRT1_2) / Math.sqrt(1 + gx * gx + gy * gy));
    for (let c = 0; c < 3; c++) {
      let v: number;
      if (w[p] > 0.3) v = [150, 196, 226][c] + (SEA[c] - [150, 196, 226][c]) * Math.min(1, w[p] / 22);
      else { let k = 0; while (k < LAND.length - 2 && LAND[k + 1][0] < h[p]) k++; const [a, from] = LAND[k], [b, to] = LAND[k + 1]; v = from[c] + (to[c] - from[c]) * clamp((h[p] - a) / (b - a), 0, 1); v += ([150, 188, 140][c] - v) * o.f[p] * 0.55; }
      rgb[q + c] = clamp(v * light, 0, 255);
    }
  }
  return rgb;
}
/** half as large: the mean of four points */
export function smaller(a: Uint8Array, size: number): Uint8Array {
  const n = size / 2, out = new Uint8Array(n * n * 3);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (let c = 0; c < 3; c++) { const p = (2 * y * size + 2 * x) * 3 + c, q = p + size * 3; out[(y * n + x) * 3 + c] = (a[p] + a[p + 3] + a[q] + a[q + 3] + 2) >> 2; }
  return out;
}
export function png(rgb: Uint8Array, w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1);
  const part = (type: string, d: Buffer) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(type, 4); d.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(raw, { level: 1 })), part('IEND', Buffer.alloc(0))]);
}
