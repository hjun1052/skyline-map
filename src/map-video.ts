// The map as a video file, recorded in the browser while it plays (MediaRecorder; nothing is uploaded). The map is
// copied to a canvas of its own as it is drawn, with a caption saying what is shown, as the page's panels aren't in it.
import type { Map as MLMap } from 'maplibre-gl';

/** mp4 where the browser can write it (Chrome, Edge, Safari), as most sites take it; Firefox writes webm */
const TYPES = ['video/mp4;codecs=avc1.640033', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
const LONG = 1920, FPS = 30, BITS = 16e6;
const typeOf = () => (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream ? undefined : TYPES.find((x) => MediaRecorder.isTypeSupported(x)));
export const canRecord = () => !!typeOf();

/** width and height of the video: the map's shape, no side over LONG, both even (H.264 takes no odd ones) */
export function videoSize(w: number, h: number): [number, number] {
  const k = Math.min(1, LONG / Math.max(w, h));
  return [w, h].map((v) => Math.max(2, Math.round((v * k) / 2) * 2)) as [number, number];
}
/** a file name out of a city's name, which may hold anything */
export const videoName = (city: string, ext: string) => `${city.replace(/[\\/:*?"<>|\s\u0000-\u001f]+/g, ' ').trim() || 'city'}.${ext}`;

export interface Caption { title: string; note: string; legend: [color: string, label: string][] }

/** starts recording; `stop` ends it and saves the file, then `done` says whether there is one. The times when `live` says no
 *  are left out: call `sync` when that changes without the map being drawn */
export function recordMap(map: MLMap, city: string, caption: Caption, live: () => boolean, done: (ok: boolean, /** an error ended it early */ broke: boolean) => void): { stop: () => void; sync: () => void; seconds: () => number } {
  const src = map.getCanvas(), cv = document.createElement('canvas'), c = cv.getContext('2d', { alpha: false })!, type = typeOf()!;
  [cv.width, cv.height] = videoSize(src.width, src.height);
  const parts: Blob[] = [];
  let time = 0, last = performance.now(), over = false, broke = false;
  const u = Math.min(cv.width, cv.height) / 100, font = (px: number, w = 400) => `${w} ${px * u}px system-ui, sans-serif`;
  function draw() {
    sync();
    if (rec.state !== 'recording') return;
    const now = performance.now();
    time += now - last; last = now;
    // the window may change shape on the way: fill the frame
    const k = Math.max(cv.width / src.width, cv.height / src.height), w = src.width * k, h = src.height * k;
    c.drawImage(src, (cv.width - w) / 2, (cv.height - h) / 2, w, h);
    c.textBaseline = 'alphabetic'; c.shadowColor = 'rgba(0,0,0,.8)'; c.shadowBlur = u;
    let y = cv.height - 4 * u;
    c.fillStyle = '#c9d1e0'; c.font = font(2.1); c.fillText(caption.note, 4 * u, y);
    y -= 3.6 * u; c.font = font(2.3);
    // the colours, in as many rows as they need, the last at the bottom
    const rows: [string, string, number][][] = [[]];
    let x = 4 * u;
    for (const [color, label] of caption.legend) {
      const wide = c.measureText(label).width + 5 * u;
      if (x + wide > cv.width - 4 * u && rows.at(-1)!.length) { rows.push([]); x = 4 * u; }
      rows.at(-1)!.push([color, label, x]); x += wide;
    }
    for (const row of rows.reverse()) {
      for (const [color, label, at] of row) {
        c.fillStyle = color; c.beginPath(); c.arc(at + 0.8 * u, y - 0.8 * u, 0.8 * u, 0, 7); c.fill();
        c.fillStyle = '#fff'; c.fillText(label, at + 2.3 * u, y);
      }
      y -= 3.6 * u;
    }
    c.fillStyle = '#fff'; c.font = font(3.6, 600); c.fillText(caption.title, 4 * u, y - 0.4 * u, cv.width - 8 * u);
    c.shadowBlur = 0;
  }
  // a tab in the background draws nothing: leave the gap out
  function sync() {
    const on = !document.hidden && live();
    if (on && rec.state === 'paused') { last = performance.now(); rec.resume(); } else if (!on && rec.state === 'recording') rec.pause();
  }
  // leaving the page would lose the video: the browser asks first
  const leave = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
  const stream = cv.captureStream(FPS), rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: BITS });
  function end() {
    if (over) return;
    over = true;
    map.off('render', draw); document.removeEventListener('visibilitychange', sync); removeEventListener('beforeunload', leave);
    for (const x of stream.getTracks()) x.stop();
    const blob = new Blob(parts, { type: type.split(';')[0] });
    if (blob.size) {
      const a = document.createElement('a'), url = URL.createObjectURL(blob);
      a.href = url; a.download = videoName(city, type.startsWith('video/mp4') ? 'mp4' : 'webm'); a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    done(blob.size > 0, broke);
  }
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  rec.onerror = () => { broke = true; };
  rec.onstop = end; // (after an error too, with what there is by then)
  try { rec.start(1000); } catch (err) { for (const x of stream.getTracks()) x.stop(); throw err; }
  map.on('render', draw); document.addEventListener('visibilitychange', sync); addEventListener('beforeunload', leave);
  map.triggerRepaint();
  return { stop: () => { if (rec.state !== 'inactive') rec.stop(); }, sync, seconds: () => Math.floor(time / 1000) };
}
