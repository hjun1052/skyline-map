// Where a city's north is. The compass turns the map to it and opens this: a small map of the city that stays as the game has it,
// with a red arrow on its edge at the north, an arrow on each side to put it there, and a slider for what lies between.
import type { Map as MLMap } from 'maplibre-gl';
import type { BuiltCity } from './build';
import { getNorth } from './geo';
import { t } from './i18n';

const SIZE = 132, EDGE = 80;
const ARROW = '<svg viewBox="0 0 16 12" aria-hidden="true"><path d="M8 1 15 11H1z"/></svg>';
/** a place on the edge of the small map, that many degrees clockwise from its top; the arrow there points away from that side */
const onEdge = (deg: number) => { const a = (deg * Math.PI) / 180, x = Math.sin(a), y = -Math.cos(a), k = EDGE / Math.max(Math.abs(x), Math.abs(y)); return `translate(${(x * k).toFixed(1)}px, ${(y * k).toFixed(1)}px) rotate(${(Math.round(deg / 90) % 4) * 90}deg)`; };

export function createNorth(map: MLMap, deps: {
  city: () => BuiltCity | null;
  /** a colour of the map as it is drawn now */
  paint: (layer: string, prop: string) => unknown;
  /** the bearing the compass turns the map to */
  upright: () => number;
  /** the north this city came with */
  original: () => number;
  /** shows this north on the map; `done`: not in the middle of a drag */
  set: (deg: number, done: boolean) => void;
}) {
  const btn = document.getElementById('compass')!, el = document.getElementById('northPop')!;
  const close = () => { el.hidden = true; btn.setAttribute('aria-expanded', 'false'); document.body.classList.remove('north-open'); };

  /** water, built-up land and the main roads: enough to know the city by */
  function draw(c: HTMLCanvasElement, city: BuiltCity) {
    const dpr = Math.min(3, devicePixelRatio || 1), ctx = c.getContext('2d')!, [[w, s], [e, n]] = city.meta.bounds as [[number, number], [number, number]], k = SIZE / Math.max(e - w, n - s);
    c.width = c.height = SIZE * dpr; ctx.scale(dpr, dpr);
    const colour = (l: string, p: string, or: string) => { const v = deps.paint(l, p); return typeof v === 'string' ? v : or; };
    const trace = (line: number[][]) => line.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo']((x - (w + e) / 2) * k + SIZE / 2, SIZE / 2 - (y - (s + n) / 2) * k));
    ctx.fillStyle = colour('background', 'background-color', '#f4f3f0'); ctx.fillRect(0, 0, SIZE, SIZE);
    /** its parts: rings of a polygon, or lines */
    const parts = (g: { type: string; coordinates: unknown }): number[][][] => (g.type === 'MultiPolygon' ? (g.coordinates as number[][][][]).flat() : g.type === 'LineString' ? [g.coordinates as number[][]] : /^(Polygon|MultiLineString)$/.test(g.type) ? (g.coordinates as number[][][]) : []);
    const areas = (features: { properties: unknown; geometry: any }[], kind: string, fill: string) => {
      ctx.fillStyle = fill; ctx.beginPath();
      for (const f of features) if ((f.properties as { kind?: string }).kind === kind) parts(f.geometry).forEach(trace);
      ctx.fill('evenodd');
    };
    areas(city.sources.land.features, 'urban', colour('urban', 'fill-color', '#e8eaed'));
    areas(city.sources.water.features, 'water', colour('water', 'fill-color', '#a2cdf3'));
    ctx.strokeStyle = getComputedStyle(el).color; ctx.lineWidth = 0.8; ctx.beginPath();
    for (const f of city.sources.roads.features) if (/^(motorway|trunk|primary)$/.test(String(f.properties.cls))) parts(f.geometry as any).forEach(trace);
    ctx.stroke();
  }
  /** the arrows, the slider and the number say what is set */
  function sync() {
    if (el.hidden) return;
    const north = getNorth();
    el.querySelector<HTMLElement>('.np-now')!.style.transform = onEdge(north);
    el.querySelectorAll<HTMLElement>('[data-north]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.north! === north)));
    const r = el.querySelector('input')!; if (+r.value !== north) r.value = String(north);
    r.setAttribute('aria-valuetext', `${north}°`); el.querySelector('output')!.textContent = `${north}°`;
    el.querySelector<HTMLElement>('[data-original]')!.classList.toggle('off', north === deps.original());
  }
  function open() {
    const city = deps.city();
    if (!city) return;
    const side = (deg: number, name: string) => `<button type="button" data-north="${deg}" style="transform: ${onEdge(deg)}" aria-label="${name}" title="${name}">${ARROW}</button>`;
    el.innerHTML = `<b>${t('North of this city')}</b>
      <div class="np-map"><canvas aria-hidden="true"></canvas>${side(0, t('North is at the top'))}${side(90, t('North is on the right'))}${side(180, t('North is at the bottom'))}${side(270, t('North is on the left'))}<span class="np-now">${ARROW}</span></div>
      <label class="np-row"><input type="range" class="tl-range" min="0" max="359" step="1" aria-label="${t('North of this city')}"><output></output></label>
      <button type="button" class="pill" data-original>${t('Back to the original')}</button>`;
    el.hidden = false; btn.setAttribute('aria-expanded', 'true'); document.body.classList.add('north-open');
    draw(el.querySelector('canvas')!, city); sync();
  }
  btn.onclick = () => { map.easeTo({ bearing: deps.upright(), pitch: 0 }); if (!el.hidden) close(); else if (!document.body.classList.contains('real-on')) open(); };
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (b) deps.set(b.dataset.north ? +b.dataset.north : deps.original(), true);
  });
  el.addEventListener('input', (e) => deps.set(+(e.target as HTMLInputElement).value, false));
  el.addEventListener('change', (e) => deps.set(+(e.target as HTMLInputElement).value, true));
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); btn.focus(); } });
  document.addEventListener('click', (e) => { if (!el.hidden && !el.contains(e.target as Node) && !btn.contains(e.target as Node)) close(); });
  return { close, sync };
}
