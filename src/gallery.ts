// The cities people chose to show, on the start page. The server is worker/city.ts (/city/gallery); a city opens by its link.
// Loaded only in a build with VITE_ACCOUNTS=1.
import { locale, t } from './i18n';
import type { SharedCity } from './share-ui';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const n = (v: number) => v.toLocaleString(locale());

export function gallery(section: HTMLElement, report: (c: SharedCity) => void) {
  const list = section.querySelector('ul')!, more = section.querySelector<HTMLButtonElement>('[data-more]')!;
  let cities: SharedCity[] = [], next: number | null = null;
  const draw = () => {
    list.innerHTML = cities.map((c) => {
      const size = c.population !== null ? t('Population {n}', { n: n(c.population) }) : c.buildings !== null ? t('Buildings: {n}', { n: n(c.buildings) }) : '';
      return `<li><a href="/c/${esc(c.id)}"><span class="shared-shot">${c.picture ? `<img src="/city/picture/${esc(c.rev)}" width="1200" height="630" alt="" loading="lazy" decoding="async">` : ''}</span><b>${esc(c.name)}</b></a>
        <p><span>${esc(t('Shared by {name}', { name: c.by }))}</span>${size && `<span>${esc(size)}</span>`}<button type="button" class="recent-models" data-report="${esc(c.id)}" aria-label="${esc(t('Report {city}', { city: c.name }))}">${esc(t('Report'))}</button></p></li>`;
    }).join('');
    section.hidden = !cities.length; more.hidden = next === null;
  };
  const load = async (from: number | null) => {
    const r = await fetch('/city/gallery' + (from === null ? '' : `/${from}`));
    if (!r.ok) throw new Error(String(r.status));
    const page = (await r.json()) as { cities: SharedCity[]; more: number | null };
    cities = from === null ? page.cities : [...cities, ...page.cities]; next = page.more;
    draw();
  };
  more.onclick = async () => {
    const at = cities.length; more.disabled = true;
    await load(next).then(() => list.children[at]?.querySelector('a')?.focus(), () => {}); // where the new ones begin
    more.disabled = false;
  };
  list.addEventListener('click', (e) => { const id = (e.target as HTMLElement).closest<HTMLElement>('[data-report]')?.dataset.report, c = cities.find((x) => x.id === id); if (c) report(c); });
  return {
    /** from the newest on; how many there are */
    show: async () => { await load(null); return cities.length; },
    relang: draw,
  };
}
