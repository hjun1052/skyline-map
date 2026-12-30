// Lines drawn on the map for a comment: "why not run the metro like this?". One is a place of the comment (talk.ts) with its corners.
import type { GeoJSONSource, Map as MLMap, MapMouseEvent } from 'maplibre-gl';
import { HALF, toLngLat, type XY } from './geo';
import { t } from './i18n';

/** corners of one line; the same in worker/talk-core.ts, as a request has 8 KB for all of a comment */
export const CORNERS = 30;
export interface Shown { n: number | string; line: XY[]; on: boolean }

export function createSketch(map: MLMap) {
  let shown: Shown[] = [], pts: XY[] = [], hover: XY | null = null, done: ((line: XY[] | null) => void) | null = null;
  const el = document.createElement('div');
  el.id = 'lineBar'; el.className = 'card'; el.hidden = true;
  document.body.append(el);
  const lngLats = (l: XY[]) => l.map((p) => toLngLat(p[0], p[1]));
  const line = (l: XY[], properties: object) => ({ type: 'Feature' as const, properties, geometry: { type: 'LineString' as const, coordinates: lngLats(l) } });
  function render() {
    (map.getSource('sketch') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: [
      ...shown.map((s) => line(s.line, { n: String(s.n), on: s.on || !s.n })),
      ...(pts.length > 1 ? [line(pts, { on: true })] : []),
      ...(pts.length && hover ? [line([pts[pts.length - 1], hover], { next: true })] : []),
      ...lngLats(pts).map((coordinates) => ({ type: 'Feature' as const, properties: { corner: true }, geometry: { type: 'Point' as const, coordinates } })),
    ] });
  }
  function bar() {
    el.hidden = !done;
    if (!done) return;
    const said = !pts.length ? t('Click where the line starts') : pts.length < CORNERS ? t('Click where it goes next') : t('A line can have 30 corners at most.');
    el.innerHTML = `<span role="status">${said}</span><button type="button" class="pill" data-a="undo"${pts.length ? '' : ' disabled'}>${t('Undo')}</button><button type="button" class="pill primary" data-a="done"${pts.length > 1 ? '' : ' disabled'}>${t('Done')}</button><button type="button" class="pill" data-a="cancel">${t('Cancel')}</button>`;
  }
  /** ends the drawing; null: nothing came of it */
  function end(line: XY[] | null) {
    const f = done;
    if (!f) return;
    done = null; pts = []; hover = null;
    document.body.classList.remove('lining'); map.doubleClickZoom.enable(); map.getCanvas().style.cursor = '';
    bar(); render(); f(line);
  }
  const undo = () => { pts.pop(); bar(); render(); }, finish = () => { if (pts.length > 1) end(pts); };
  el.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>('[data-a]')?.dataset.a;
    if (a === 'undo') undo(); else if (a === 'done') finish(); else if (a === 'cancel') end(null);
  });
  const at = (e: MapMouseEvent, from: (lng: number, lat: number) => XY): XY => from(e.lngLat.lng, e.lngLat.lat).map((v) => Math.round(Math.max(-HALF, Math.min(HALF, v)))) as XY;
  map.on('dblclick', (e) => { if (done) { e.preventDefault(); finish(); } });
  window.addEventListener('keydown', (e) => {
    if (!done || (e.target as HTMLElement).closest?.('input, textarea, button, dialog')) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(); }
    if (e.key === 'Backspace' || (e.key === 'z' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); undo(); }
  });
  return {
    isActive: () => !!done,
    /** the map's clicks are corners from now on, until `f` gets the line */
    draw(f: (line: XY[] | null) => void) {
      end(null); done = f; document.body.classList.add('lining'); map.doubleClickZoom.disable(); map.getCanvas().style.cursor = 'crosshair'; bar(); render();
    },
    stop: () => end(null),
    click(e: MapMouseEvent, from: (lng: number, lat: number) => XY) {
      const p = at(e, from), last = pts[pts.length - 1];
      // the second click of a double click is no corner of its own
      if (last) { const a = map.project(toLngLat(last[0], last[1])); if (Math.hypot(a.x - e.point.x, a.y - e.point.y) < 5) return; }
      if (pts.length < CORNERS) pts.push(p);
      bar(); render();
    },
    move(e: MapMouseEvent, from: (lng: number, lat: number) => XY) { if (done && pts.length && pts.length < CORNERS) { hover = at(e, from); render(); } else if (hover) { hover = null; render(); } },
    /** the lines of the comments that are there */
    show(list: Shown[]) { shown = list; render(); },
    /** the comment's line under the pointer, by the number of its pin */
    hit(e: MapMouseEvent): string | null {
      if (!shown.length || !map.getLayer('sketch-line')) return null;
      const r = 8, f = map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: ['sketch-line'] })[0];
      return (f?.properties.n as string | undefined) || null;
    },
    /** the page has another style or language */
    refresh() { bar(); render(); },
  };
}
