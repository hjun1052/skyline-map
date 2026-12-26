// The cities people chose to show: on the start page, on a page of their own (/gallery), and in the panel beside the map, where
// one city is changed for another. The server is worker/city.ts (/city/gallery). Loaded only in a build with VITE_ACCOUNTS=1.
import { locale, t } from './i18n';
import type { SharedCity } from './share-ui';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const n = (v: number) => v.toLocaleString(locale());
const day = (ms: number) => new Date(ms).toLocaleDateString(locale(), { dateStyle: 'medium' });
export const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3 10.7 19C5.6 14.4 2.5 11.6 2.5 8.1 2.5 5.3 4.7 3.2 7.4 3.2c1.7 0 3.4.8 4.6 2.2 1.2-1.4 2.9-2.2 4.6-2.2 2.7 0 4.9 2.1 4.9 4.9 0 3.5-3.1 6.3-8.2 10.9z"/></svg>';
export const BUBBLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-6 5V5a2 2 0 0 1 2-2z"/></svg>';
/** how many the start page shows before "See all" */
const FEW = 6;

export interface GalleryDeps {
  section: HTMLElement; body: HTMLElement;
  /** whether a city opens in this page (main.ts, GUARDED); elsewhere its link is followed */
  inPlace: boolean;
  open: (c: SharedCity) => void;
  /** go to /gallery, and whether it is what is shown */
  all: () => void; isAll: () => boolean;
  report: (c: SharedCity) => void;
  /** the reader's own city: rename, comments on or off, delete */
  manage: (c: SharedCity) => void;
  /** `snap`: how high it stands on a phone; left out, it stays where it is */
  panel: (html: string, refresh: () => void, snap?: 'peek' | 'half') => void;
  current: () => SharedCity | null;
  /** what the open map and save say, where the server doesn't know */
  figures: () => { buildings: number | null; population: number | null };
  /** likes and comments (talk.ts) */
  talk: (host: HTMLElement, c: SharedCity) => void;
  toast: (text: string) => void;
}

export function gallery(d: GalleryDeps) {
  const list = d.section.querySelector('ul')!, more = d.section.querySelector<HTMLButtonElement>('[data-more]')!, note = d.section.querySelector<HTMLElement>('.g-empty')!;
  let cities: SharedCity[] = [], next: number | null = null, trouble = false, scroll = 0;
  /** the city that the reader shared, once the server has said so */
  let own = '';
  const empty = () => (trouble ? t('Couldn\'t reach the server. Check your connection and try again.') : t('Nobody has put a city here yet. When you share yours, you can be the first.'));
  const count = (icon: string, v: number, text: string) => (v ? `<span class="g-count" role="img" aria-label="${esc(text)}">${icon}${n(v)}</span>` : '');
  const item = (c: SharedCity, report: boolean) => {
    const size = c.population !== null ? t('Population {n}', { n: n(c.population) }) : c.buildings !== null ? t('Buildings: {n}', { n: n(c.buildings) }) : '';
    const facts = `<p><span>${esc(t('Shared by {name}', { name: c.by }))}</span>${size && `<span>${esc(size)}</span>`}${count(HEART, c.likes, t('Likes: {n}', { n: n(c.likes) }))}${count(BUBBLE, c.comments, t('Comments: {n}', { n: n(c.comments) }))}</p>`;
    return `<li><a href="/c/${esc(c.id)}"${c.id === d.current()?.id ? ' aria-current="true"' : ''}><span class="shared-shot">${c.picture ? `<img src="/city/picture/${esc(c.rev)}" width="1200" height="630" alt="" loading="lazy" decoding="async">` : ''}</span><b>${esc(c.name)}</b></a>
      ${report ? `<div>${facts}<button type="button" class="recent-models" data-report="${esc(c.id)}" aria-label="${esc(t('Report {city}', { city: c.name }))}">${esc(t('Report'))}</button></div>` : facts}</li>`;
  };
  const draw = () => {
    const all = d.isAll();
    list.innerHTML = (all ? cities : cities.slice(0, FEW)).map((c) => item(c, true)).join('');
    d.section.hidden = !cities.length && !all; more.hidden = !all || next === null;
    note.hidden = !!cities.length; note.textContent = empty();
  };
  const load = async (from: number | null) => {
    try {
      const r = await fetch('/city/gallery' + (from === null ? '' : `/${from}`));
      if (!r.ok) throw new Error(String(r.status));
      const page = (await r.json()) as { cities: SharedCity[]; more: number | null };
      // read anew, the pages loaded before stay behind the first: whoever comes back finds the place again
      const seen = from === null && page.more !== null ? cities.findIndex((c) => c.id === page.cities.at(-1)?.id) + 1 : 0, rest = seen ? cities.slice(seen) : [];
      cities = from === null ? [...page.cities, ...rest] : [...cities, ...page.cities]; if (!rest.length) next = page.more; trouble = false;
    } catch (e) { trouble = true; throw e; } finally { draw(); }
  };
  /** the next page; the keyboard goes on where the new ones begin */
  const loadMore = async (button: HTMLButtonElement, redraw: () => Element) => {
    const at = cities.length; button.disabled = true;
    try { await load(next); redraw().children[at]?.querySelector('a')?.focus(); } catch { d.toast(empty()); }
    button.disabled = false;
  };
  more.onclick = () => void loadMore(more, () => list);

  // ---------------------------------------------------------------- the panel beside the map
  const listed = () => d.body.querySelector('.g-list');
  /** a city; `opening`: its map is still on the way */
  const about = (c: SharedCity, opening = false, snap?: 'peek' | 'half') => {
    const box = d.body.parentElement!, at = box.scrollTop, held = document.activeElement as HTMLElement | null, writing = held?.closest('.g-talk');
    if (listed()) scroll = at;
    const f = opening ? { buildings: null, population: null } : d.figures(), fact = (k: string, v: string | null) => (v ? `<span>${esc(k)} <b>${esc(v)}</b></span>` : '');
    const population = c.population ?? f.population, buildings = c.buildings ?? f.buildings;
    d.panel(`<div class="g-view"><button type="button" class="link-btn g-back" data-g="list"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg>${esc(t('Gallery'))}</button>
      <div class="p-head"><div><h2 class="p-title">${esc(c.name)}</h2><div class="p-sub">${esc(t('Shared by {name}', { name: c.by }))}</div></div></div>
      ${opening && c.picture ? `<span class="shared-shot"><img src="/city/picture/${esc(c.rev)}" width="1200" height="630" alt=""></span>` : ''}
      <div class="g-facts">${fact(t('Population'), population === null ? null : n(population))}${fact(t('Buildings'), buildings === null ? null : n(buildings))}${fact(t('Shared'), day(c.created))}${c.updated > c.created ? fact(t('Updated'), day(c.updated)) : ''}</div>
      <div data-g="talk"></div></div>`, () => about(c, opening), snap);
    d.talk(d.body.querySelector<HTMLElement>('[data-g=talk]')!, c);
    // in one row with "Like"
    d.body.querySelector('.t-more')!.innerHTML = `<button type="button" class="pill" data-g="copy">${esc(t('Copy link'))}</button><button type="button" class="pill" data-g="report">${esc(own === c.id ? t('Manage') : t('Report'))}</button>`;
    // drawn anew where it was, not opened: whoever reads or writes there goes on
    if (!snap) { box.scrollTop = at; if (writing?.contains(held)) held!.focus({ preventScroll: true }); }
    d.body.querySelector<HTMLElement>('[data-g=copy]')!.onclick = () => void navigator.clipboard.writeText(`${location.origin}/c/${c.id}`).then(() => d.toast(t('Link copied')), () => {});
    d.body.querySelector<HTMLElement>('[data-g=report]')!.onclick = () => (own === c.id ? d.manage(c) : d.report(c));
    d.body.querySelector<HTMLElement>('[data-g=list]')!.onclick = () => void browse();
  };
  const drawList = (snap?: 'half') => {
    d.panel(`<div class="g-view"><div class="p-head"><div><h2 class="p-title" tabindex="-1">${esc(t('Gallery'))}</h2></div></div>
      ${cities.length ? `<ul class="g-list">${cities.map((c) => item(c, false)).join('')}</ul>` : `<p class="p-note">${esc(empty())}</p><ul class="g-list"></ul>`}
      ${next === null ? '' : `<div class="p-actions"><button type="button" class="pill" data-g="more">${esc(t('Show more'))}</button></div>`}</div>`, () => drawList(), snap);
    const b = d.body.querySelector<HTMLButtonElement>('[data-g=more]');
    if (b) b.onclick = () => void loadMore(b, () => { drawList(); return listed()!; });
  };
  const browse = async () => {
    if (!cities.length) await load(null).catch(() => {});
    drawList('half'); d.body.querySelector<HTMLElement>('.p-title')!.focus({ preventScroll: true });
    d.body.parentElement!.scrollTop = scroll;
  };

  document.addEventListener('click', (e) => {
    const el = e.target as HTMLElement, box = el.closest('.g-view') ?? (d.section.contains(el) ? d.section : null);
    if (!box) return;
    const report = el.closest<HTMLElement>('[data-report]')?.dataset.report, reported = cities.find((c) => c.id === report);
    if (reported) return d.report(reported);
    const to = el.closest('a')?.getAttribute('href');
    if (!to || !d.inPlace || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab stays a new tab
    const c = cities.find((x) => to === `/c/${x.id}`);
    if (c) { e.preventDefault(); d.open(c); } else if (to === '/gallery') { e.preventDefault(); d.all(); }
  });
  return {
    /** the start page's or /gallery's, from the newest on; how many there are */
    show: async () => { await load(null); return cities.length; },
    relang: draw,
    find: (id: string) => cities.find((c) => c.id === id),
    counted: (id: string, likes: number, comments: number, mine: boolean) => {
      const c = cities.find((x) => x.id === id); if (c) { c.likes = likes; c.comments = comments; }
      if (mine !== (own === id)) own = mine ? id : '';
      const b = d.body.querySelector('[data-g=report]'); if (b && d.current()?.id === id) b.textContent = mine ? t('Manage') : t('Report');
    },
    own: () => own,
    about, browse: () => void browse(),
    /** its map is there. Whoever went on looking at the list keeps it */
    opened: (c: SharedCity) => { if (listed() && !d.body.parentElement!.hidden) drawList(); else about(c, false, 'peek'); },
  };
}
