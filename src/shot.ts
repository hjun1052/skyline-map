// Pictures of cities that were never opened here, for the cards on the start page: a second worker reads the file and a
// small map that nobody sees draws it, one city at a time, while the start page is shown.
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSourceSpecification, StyleSpecification } from 'maplibre-gl';
import { addIcons } from './icons';
import { setShotDem } from './dem';
import type { BuiltCity } from './build';

/** what the picture is made of: the parts of a built city that show when all of it is on screen */
export type ShotCity = Pick<BuiltCity, 'meta' | 'sources' | 'dem'>;

/** draws a file and hands the map to `take` once it is drawn. Rejects when the file can't be read, the map can't be drawn, or `stop` is aborted */
export async function shoot(file: Blob, newWorker: () => Worker, style: StyleSpecification, ready: (map: maplibregl.Map) => void, take: (map: maplibregl.Map, city: ShotCity) => Promise<Blob | null>, stop: AbortSignal): Promise<Blob | null> {
  const buffer = await file.arrayBuffer();
  stop.throwIfAborted();
  const worker = newWorker(), box = document.createElement('div');
  let map: maplibregl.Map | null = null;
  const ended = new Promise<never>((_, no) => stop.addEventListener('abort', () => no(stop.reason), { once: true }));
  ended.catch(() => {}); // aborted when nothing waits for it any more
  try {
    const city = await Promise.race([ended, new Promise<ShotCity>((ok, no) => {
      worker.onmessage = (e) => { if (e.data.type === 'city') ok(e.data.city); else if (e.data.type === 'error') no(new Error(e.data.message)); };
      worker.onerror = () => no(new Error('worker'));
      worker.postMessage({ type: 'load', buffer, shot: true }, [buffer]);
    })]);
    worker.terminate(); console.info('shot: read', performance.now());
    setShotDem(city.dem);
    for (const [k, data] of Object.entries(city.sources)) style.sources[k] = { ...style.sources[k], data } as GeoJSONSourceSpecification; // (the empty ones are one object)
    (style.sources.dem as { tiles: string[] }).tiles = [`csldem://shot/{z}/{x}/{y}?v=${Date.now()}`];
    box.style.cssText = 'position:fixed;left:-2000px;top:0;width:900px;height:900px'; box.inert = true;
    document.body.append(box);
    const m = map = new maplibregl.Map({ container: box, style, bounds: city.meta.bounds, interactive: false, attributionControl: false, fadeDuration: 0, pixelRatio: 1, canvasContextAttributes: { antialias: true } });
    ready(m); let n = 0; m.on('render', () => { if (n++ % 10 === 0) console.info('shot: frame', n, performance.now(), m.loaded(), m.isStyleLoaded(), m.areTilesLoaded()); });
    m.on('error', (e) => console.info('shot: error', String(e.error))); // a tile or a font that is missing: the rest is drawn
    m.once('style.load', () => addIcons(m, [...new Set(city.sources.places.features.filter((f) => f.properties.kind === 'station').map((f) => String(f.properties.color)))]));
    await Promise.race([ended, new Promise((ok) => m.once('idle', ok))]);
    return await Promise.race([ended, take(m, city)]);
  } finally { worker.terminate(); map?.remove(); box.remove(); setShotDem(null); }
}
