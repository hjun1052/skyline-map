// The cities people chose to show: on the start page, on a page of their own (/gallery), and in the panel beside the map, where
// one city is changed for another. The server is worker/city.ts (/city/gallery). Loaded only in a build with VITE_ACCOUNTS=1.
import { locale, t } from './i18n';
import { letter } from './letter';
import { cityBadges, mayorBadges, type MayorSigns } from './badges';
import type { SharedCity } from './share-ui';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const n = (v: number) => v.toLocaleString(locale());
const day = (ms: number) => new Date(ms).toLocaleDateString(locale(), { dateStyle: 'medium' });
export const photoUrl = (rev: string) => `/city/photo/${esc(rev)}`;
export const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3 10.7 19C5.6 14.4 2.5 11.6 2.5 8.1 2.5 5.3 4.7 3.2 7.4 3.2c1.7 0 3.4.8 4.6 2.2 1.2-1.4 2.9-2.2 4.6-2.2 2.7 0 4.9 2.1 4.9 4.9 0 3.5-3.1 6.3-8.2 10.9z"/></svg>';
export const BUBBLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-6 5V5a2 2 0 0 1 2-2z"/></svg>';
/** instead of a picture of a person, which we don't have: the first letter of the nickname, in a colour that stays theirs */
const FACES = ['#1967d2', '#c5221f', '#188038', '#9334e6', '#a85500', '#00796b', '#c2185b', '#5f6368'];
export const face = (name: string) => `<i class="face" aria-hidden="true" style="background:${FACES[[...name].reduce((h, c) => (h * 31 + c.codePointAt(0)!) >>> 0, 0) % FACES.length]}">${esc([...name][0]?.toUpperCase() ?? '')}</i>`;
/** what the gallery is narrowed to: words, one mayor's cities, or those the reader likes. It stands in the address of /gallery */
/** `fresh`: the newest first, instead of those where something happened last */
export interface Find { q: string; by: string; liked?: boolean; fresh?: boolean }
interface Mayor extends MayorSigns { name: string; cities: number; population: number | null; likes: number }
const ALL: Find = { q: '', by: '' };
const findOf = (search: string): Find => { const p = new URLSearchParams(search), by = p.get('by')?.trim() ?? '', liked = !by && p.has('liked'); return { q: by || liked ? '' : p.get('q')?.trim() ?? '', by, liked, fresh: !by && !liked && p.has('new') }; };
const query = (f: Find) => (f.liked ? '?liked' : f.by ? `?by=${encodeURIComponent(f.by)}` : f.q ? `?q=${encodeURIComponent(f.q)}${f.fresh ? '&new' : ''}` : f.fresh ? '?new' : '');
/** the two orders of the gallery */
const ORDERS = '<div class="g-order" role="group"><button type="button" data-order=""></button><button type="button" data-order="new"></button></div>';
export const mayorLink = (name: string) => `/gallery${query({ q: '', by: name })}`;
const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg>';
const FLAG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V4h11l-2 4 2 4H6"/></svg>', PEN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19z"/></svg>';
const DOTS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
/** a city's picture: the photo its mayor chose, or its map, or its letter */
export const shot = (c: SharedCity, over = '') => `<span class="shared-shot">${c.cover ? `<img src="${photoUrl(c.cover)}" alt="" loading="lazy" decoding="async">` : c.picture ? `<img src="/city/picture/${esc(c.rev)}" width="1200" height="630" alt="" loading="lazy" decoding="async">` : letter(c.name)}${over}</span>`;
/** how many the start page shows before "Show more" */
const FEW = 12;
/** a list of its own, with a way back to the gallery */
const apart = (f: Find) => !!(f.by || f.liked);
export const titleOf = (search: string) => { const f = findOf(search); return f.by || (f.liked ? t('Cities you like') : t('Gallery')); };

export interface GalleryDeps {
  section: HTMLElement; body: HTMLElement;
  /** the cities the reader likes, on the start page */
  liked: HTMLElement;
  /** the search field at the top of the start page and of /gallery */
  search: HTMLFormElement;
  /** whether a city opens in this page (main.ts, GUARDED); elsewhere its link is followed */
  inPlace: boolean;
  open: (c: SharedCity) => void;
  /** go to /gallery (`at`), and whether it is what is shown */
  all: (at: string) => void; isAll: () => boolean;
  report: (c: SharedCity) => void;
  /** for whoever runs the site: gives a mayor the badge of a contributor, or takes it back; null for everybody else */
  helper: () => ((name: string, on: boolean) => Promise<unknown>) | null;
  /** the reader's own city: rename, comments on or off, delete */
  manage: (c: SharedCity) => void;
  /** the reader's nickname, once it is known */
  me: () => string | null;
  /** `snap`: how high it stands on a phone; left out, it stays where it is */
  panel: (html: string, refresh: () => void, snap?: 'peek' | 'half' | 'full') => void;
  current: () => SharedCity | null;
  /** what the open map and save say, where the server doesn't know */
  figures: () => { buildings: number | null; population: number | null };
  /** photos (photos.ts) */
  photos: (host: HTMLElement, c: SharedCity) => void;
  /** likes and comments (talk.ts) */
  talk: (host: HTMLElement, c: SharedCity) => void;
  toast: (text: string) => void;
}

export function gallery(d: GalleryDeps) {
  const list = d.section.querySelector('ul')!, more = d.section.querySelector<HTMLButtonElement>('[data-more]')!, note = d.section.querySelector<HTMLElement>('.g-empty')!, field = d.search.querySelector('input')!;
  /** `loved`: the first of those the reader likes, on the start page */
  let loved: SharedCity[] = [], likes = 0;
  let cities: SharedCity[] = [], next: number | null = null, trouble = false, out = false, scroll = 0, few = true;
  /** what `cities` was asked for, and before a mayor's page was opened; `turn`: an answer to an earlier question is dropped */
  let find = ALL, before = ALL, mayor: Mayor | null = null, turn = 0, timer = 0;
  /** the city beside whose map a name was pressed: from that person's page one goes back to where one was reading */
  let came: { city: SharedCity; find: Find; at: number; link: HTMLElement } | null = null, shown: SharedCity | null = null;
  const narrow = (f: Find) => {
    clearTimeout(timer); // what was typed before it no longer counts
    if (query(f) === query(find)) return;
    if (apart(f) && !apart(find)) before = find;
    find = f; cities = []; next = null; mayor = null; trouble = false; scroll = 0; turn++;
  };
  /** the city that the reader shared, once the server has said so */
  let own = '';
  const mine = (c: SharedCity) => c.id === own || c.by === d.me();
  const empty = () => (out ? t('Sign in to see the cities you like.') : trouble ? t('Couldn\'t reach the server. Check your connection and try again.') : find.q ? t('No city or mayor matches “{q}”.', { q: find.q }) : find.by ? t('{name} has no cities here.', { name: find.by }) : find.liked ? t('Press “Like” beside a city\'s map, and you find it here again.') : t('Nobody has put a city here yet. When you share yours, you can be the first.'));
  const count = (icon: string, v: number, text: string) => (v ? `<span class="g-count" role="img" aria-label="${esc(text)}">${icon}${n(v)}</span>` : '');
  const sharer = (c: SharedCity) => `<a class="g-by" href="${esc(mayorLink(c.by))}">${esc(c.by)}</a>`;
  /** the top of a mayor's page */
  const head = () => {
    if (find.liked) return `<div class="g-mayor"><div><h2 class="p-title" tabindex="-1">${esc(t('Cities you like'))}</h2><div class="g-facts">${esc(t('Only you see this list.'))}</div></div></div>`;
    const fact = (k: string, v: number) => `<span>${esc(k)} <b>${n(v)}</b></span>`;
    return `<div class="g-mayor">${face(find.by)}<div><h2 class="p-title" tabindex="-1">${esc(find.by)}${mayor ? mayorBadges(mayor) : ''}</h2>${mayor ? `<div class="g-facts">${fact(t('Cities'), mayor.cities)}${mayor.population === null ? '' : fact(t('Population'), mayor.population)}${fact(t('Likes'), mayor.likes)}</div>${d.helper() ? `<button type="button" class="pill" data-helper>${esc(mayor.helper ? t('Take back the contributor badge') : t('Give the contributor badge'))}</button>` : ''}` : ''}</div></div>`;
  };
  const item = (c: SharedCity, report: boolean) => {
    const size = c.population !== null ? t('Population {n}', { n: n(c.population) }) : c.buildings !== null ? t('Buildings: {n}', { n: n(c.buildings) }) : '';
    const facts = `${size && `<span class="g-with">${esc(size)}${cityBadges(c)}</span>`}${count(HEART, c.likes, t('Likes: {n}', { n: n(c.likes) }))}${count(BUBBLE, c.comments, t('Comments: {n}', { n: n(c.comments) }))}`, poll = c.poll ? `<p class="g-poll"><b>${esc(t('Poll'))}</b> ${esc(c.poll)}</p>` : c.last ? `<p class="g-last"><a href="/c/${esc(c.id)}" tabindex="-1">${BUBBLE}<span>${esc(c.last.by)}</span> ${esc(c.last.text)}</a></p>` : '';
    const does = mine(c) ? `${t('Manage')}: ${c.name}` : t('Report {city}', { city: c.name });
    // always who, and under it how large: cards side by side line up
    const [first, ...rest] = [...(find.by ? [] : [sharer(c)]), facts || '&nbsp;'].map((x) => `<p>${x}</p>`);
    return `<li><a href="/c/${esc(c.id)}"${c.id === d.current()?.id ? ' aria-current="true"' : ''}>${shot(c, report ? `<span class="g-open" aria-hidden="true">${esc(t('Open map'))}</span>` : '')}<b>${esc(c.name)}</b></a>
      ${report ? `<div>${first}<button type="button" class="g-do${mine(c) ? ' mine' : ''}" data-report="${esc(c.id)}" title="${esc(mine(c) ? t('Manage') : t('Report'))}" aria-label="${esc(does)}">${mine(c) ? PEN : FLAG}</button></div>` : first}${rest.join('')}${poll}</li>`;
  };
  const orders = (box: HTMLElement) => {
    box.querySelector('.g-order')!.setAttribute('aria-label', t('Order'));
    for (const b of box.querySelectorAll<HTMLElement>('[data-order]')) { b.textContent = b.dataset.order ? t('Newest') : t('Recent activity'); b.setAttribute('aria-pressed', String(!!b.dataset.order === !!find.fresh)); }
  };
  const draw = () => {
    const all = d.isAll();
    list.innerHTML = (all || !few ? cities : cities.slice(0, FEW)).map((c) => item(c, true)).join('');
    const top = d.section.querySelector<HTMLElement>('.g-top')!;
    d.section.classList.toggle('g-one', all && apart(find)); top.innerHTML = all && apart(find) ? `<a class="g-back" href="/gallery${esc(query(before))}">${BACK}${esc(t('Gallery'))}</a>${head()}` : '';
    d.section.hidden = !cities.length && !all && !find.q; more.hidden = next === null && (all || !few || cities.length <= FEW);
    note.hidden = !!cities.length; note.textContent = empty();
    orders(d.section); d.section.querySelector<HTMLElement>('.g-order')!.hidden = !cities.length || (all && apart(find));
  };
  const drawLoved = () => { d.liked.hidden = !loved.length; d.liked.querySelector<HTMLElement>(':scope > a')!.hidden = loved.length <= 4; d.liked.querySelector('ul')!.innerHTML = loved.slice(0, 4).map((c) => item(c, true)).join(''); };
  const load = async (from: number | null) => {
    const mine = from === null ? ++turn : turn;
    try {
      const r = await fetch(`/city/${find.liked ? 'liked' : 'gallery'}${from === null ? '' : `/${from}`}${find.liked ? '' : query(find)}`);
      if (mine === turn && (out = !!find.liked && r.status === 401)) { cities = []; next = null; } // signed out: the list was theirs
      if (!r.ok) throw new Error(String(r.status));
      const page = (await r.json()) as { cities: SharedCity[]; more: number | null; mayor?: Mayor | null };
      if (mine !== turn) return;
      if (from === null) mayor = page.mayor ?? null;
      // read anew, the pages loaded before stay behind the first: whoever comes back finds the place again
      const seen = from === null && page.more !== null && !find.liked ? cities.findIndex((c) => c.id === page.cities.at(-1)?.id) + 1 : 0, rest = seen ? cities.slice(seen).filter((c) => !page.cities.some((x) => x.id === c.id)) : [];
      cities = from === null ? [...page.cities, ...rest] : [...cities, ...page.cities.filter((c) => !cities.some((x) => x.id === c.id))]; if (!rest.length) next = page.more; trouble = false;
    } catch (e) { if (mine !== turn) return; trouble = true; throw e; } finally { if (mine === turn) draw(); }
  };
  /** the next page; the keyboard goes on where the new ones begin */
  const loadMore = async (button: HTMLButtonElement, redraw: () => Element) => {
    const at = cities.length; button.disabled = true;
    try { await load(next); redraw().children[at]?.querySelector('a')?.focus(); } catch { d.toast(empty()); }
    button.disabled = false;
  };
  /** what is typed is looked for once the typing pauses */
  const seek = (input: HTMLInputElement, now: boolean, then: () => void) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => { const q = input.value.trim(); if (apart(find) ? !q : q === find.q && !trouble) return; narrow({ q, by: '', fresh: find.fresh }); void load(null).catch(() => {}).then(() => { if (find.q === q) then(); }); }, now ? 0 : 350);
  };
  const onFind = (form: HTMLElement, then: () => void) => {
    const input = form.querySelector('input')!;
    form.oninput = () => seek(input, false, then); form.onsubmit = (e) => { e.preventDefault(); seek(input, true, then); };
  };
  // from a mayor's page the search goes back to the gallery: the page before stays a step back
  onFind(d.search, () => {
    if (!d.isAll()) return;
    // the address tells, not "find": an earlier search may have changed that and been overtaken by this one
    const wasBy = apart(findOf(location.search));
    history[wasBy ? 'pushState' : 'replaceState'](null, '', `/gallery${query(find)}`);
    if (wasBy) document.title = `${t('Gallery')} · Skyline Map`;
  });
  more.onclick = () => {
    const rest = few && !d.isAll() && cities.length > FEW;
    few = false;
    if (rest) { draw(); list.children[FEW].querySelector('a')?.focus(); } else void loadMore(more, () => list);
  };

  // ---------------------------------------------------------------- the panel beside the map
  const listed = () => d.body.querySelector('.g-list');
  /** a city; `opening`: its map is still on the way */
  const about = (c: SharedCity, opening = false, snap?: 'peek' | 'half' | 'full') => {
    const box = d.body.parentElement!, at = box.scrollTop, held = document.activeElement as HTMLElement | null, writing = held?.closest('.g-talk');
    if (listed()) scroll = at;
    shown = c;
    const f = opening ? { buildings: null, population: null } : d.figures(), fact = (k: string, v: string | null) => (v ? `<span>${esc(k)} <b>${esc(v)}</b></span>` : '');
    const population = c.population ?? f.population, buildings = c.buildings ?? f.buildings;
    d.panel(`<div class="g-view"><button type="button" class="link-btn g-back" data-g="list">${BACK}${esc(titleOf(query(find)))}</button>
      <div class="p-head"><div><h2 class="p-title">${esc(c.name)}</h2><div class="p-sub">${sharer(c)}</div></div></div>
      <div class="g-photos" data-g="photos"></div>
      ${opening && c.picture && !c.cover ? `<span class="shared-shot"><img src="/city/picture/${esc(c.rev)}" width="1200" height="630" alt=""></span>` : ''}
      <div class="g-facts">${fact(t('Population'), population === null ? null : n(population))}${fact(t('Buildings'), buildings === null ? null : n(buildings))}${fact(t('Shared'), day(c.created))}${c.updated > c.created ? fact(t('Updated'), day(c.updated)) : ''}<span class="g-with">${cityBadges({ population, buildings })}</span></div>
      <div data-g="talk"><div class="p-actions"><button type="button" class="pill" data-g="copy">${esc(t('Copy link'))}</button><details class="g-more"><summary class="pill" title="${esc(t('More'))}" aria-label="${esc(t('More'))}">${DOTS}</summary><div class="card"><button type="button" class="menu-item" data-t="poll" hidden>${esc(t('Make a poll'))}</button><button type="button" class="menu-item" data-g="report">${esc(mine(c) ? t('Manage') : t('Report'))}</button></div></details></div></div></div>`, () => about(c, opening), snap);
    d.photos(d.body.querySelector<HTMLElement>('[data-g=photos]')!, c);
    d.talk(d.body.querySelector<HTMLElement>('[data-g=talk]')!, c);
    // drawn anew where it was, not opened: whoever reads or writes there goes on
    if (!snap) { box.scrollTop = at; if (writing?.contains(held)) held!.focus({ preventScroll: true }); }
    d.body.querySelector<HTMLElement>('[data-g=copy]')!.onclick = () => void navigator.clipboard.writeText(`${location.origin}/c/${c.id}`).then(() => d.toast(t('Link copied')), () => d.toast(`${location.origin}/c/${c.id}`));
    d.body.querySelector<HTMLElement>('[data-g=report]')!.onclick = () => (mine(c) ? d.manage(c) : d.report(c));
    d.body.querySelector<HTMLDetailsElement>('.g-more')!.onkeydown = (e) => { const m = e.currentTarget as HTMLDetailsElement; if (e.key === 'Escape' && m.open) { e.stopPropagation(); m.open = false; m.querySelector('summary')!.focus(); } };
    d.body.querySelector<HTMLElement>('[data-g=list]')!.onclick = () => void browse();
  };
  const drawList = (snap?: 'half') => {
    d.panel(`<div class="g-view">${apart(find) ? `<button type="button" class="link-btn g-back" data-g="all">${BACK}${esc(came ? came.city.name : t('Gallery'))}</button>${head()}` : `<div class="p-head"><div><h2 class="p-title" tabindex="-1">${esc(t('Gallery'))}</h2></div></div>
      <form class="g-find" role="search"><input type="search" maxlength="60" autocomplete="off" spellcheck="false" enterkeyhint="search" value="${esc(find.q)}" placeholder="${esc(t('Search cities and mayors'))}" aria-label="${esc(t('Search cities and mayors'))}"></form>${ORDERS}`}
      <div class="g-found"></div></div>`, () => drawList(), snap);
    fill();
    if (!apart(find)) orders(d.body);
    const all = d.body.querySelector<HTMLElement>('[data-g=all]'), form = d.body.querySelector<HTMLElement>('.g-find');
    if (all) all.onclick = () => {
      if (!came) return void browse(before);
      const { city, find: was, at, link } = came; came = null; narrow(was); about(city, false, at ? 'full' : undefined); // on a phone it is scrolled only when it is all open
      d.body.parentElement!.scrollTop = at; link.focus({ preventScroll: true });
    };
    if (form) onFind(form, () => { if (form.isConnected) fill(); });
  };
  /** the cities under it: the field above stays, somebody may be typing in it */
  const fill = () => {
    d.body.querySelector('.g-found')!.innerHTML = `${cities.length ? `<ul class="g-list">${cities.map((c) => item(c, false)).join('')}</ul>` : `<p class="p-note">${esc(empty())}</p><ul class="g-list"></ul>`}
      ${next === null ? '' : `<div class="p-actions"><button type="button" class="pill" data-g="more">${esc(t('Show more'))}</button></div>`}`;
    const b = d.body.querySelector<HTMLButtonElement>('[data-g=more]');
    if (b) b.onclick = () => void loadMore(b, () => { fill(); return listed()!; });
  };
  const browse = async (f = find, from: typeof came = null) => {
    came = from; narrow(f);
    drawList('half'); d.body.querySelector<HTMLElement>('.p-title')!.focus({ preventScroll: true });
    d.body.parentElement!.scrollTop = scroll;
    if (cities.length) return;
    const found = d.body.querySelector<HTMLElement>('.g-found')!;
    found.innerHTML = `<p class="p-note">${esc(t('Loading…'))}</p>`;
    await load(null).catch(() => {});
    if (!found.isConnected) return; // its reader went on to something else
    if (apart(find)) drawList(); else fill(); // a mayor's page has their figures at its top
  };

  document.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    for (const m of document.querySelectorAll<HTMLDetailsElement>('.g-more[open]')) if (!m.contains(el) || el.closest('.menu-item')) m.open = false;
    const box = el.closest('.g-view') ?? [d.section, d.liked].find((x) => x.contains(el));
    if (!box) return;
    const sign = el.closest<HTMLElement>('[data-badge]'); if (sign) return d.toast(sign.title);
    const order = el.closest<HTMLElement>('[data-order]');
    if (order) {
      const fresh = !!order.dataset.order, here = box === d.section;
      if (fresh === !!find.fresh) return;
      narrow({ ...find, fresh });
      if (here && d.isAll()) history.replaceState(null, '', `/gallery${query(find)}`);
      orders(here ? d.section : d.body);
      void load(null).catch(() => {}).then(() => { if (!here && order.isConnected) { fill(); d.body.parentElement!.scrollTop = 0; } });
      return;
    }
    const give = el.closest<HTMLButtonElement>('[data-helper]');
    if (give && mayor) { const m = mayor; give.disabled = true; void d.helper()?.(m.name, !m.helper).then(() => { m.helper = !m.helper; for (const c of cities) if (c.by === m.name) c.helper = m.helper; if (box === d.section) draw(); else drawList(); }, () => { give.disabled = false; d.toast(t('Couldn\'t reach the server. Check your connection and try again.')); }); return; }
    const report = el.closest<HTMLElement>('[data-report]')?.dataset.report, known = [...cities, ...loved], reported = known.find((c) => c.id === report);
    if (reported) return mine(reported) ? d.manage(reported) : d.report(reported);
    const to = el.closest('a')?.getAttribute('href');
    if (!to || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab stays a new tab
    const c = known.find((x) => to === `/c/${x.id}`);
    // a page that may not open cities in place still turns the pages of the panel
    if (c ? d.inPlace : /^\/gallery(\?|$)/.test(to) && (d.inPlace || box.matches('.g-view'))) { e.preventDefault(); if (c) d.open(c); else if (!box.matches('.g-view')) d.all(to); else void browse(findOf(to.slice('/gallery'.length)), listed() || !shown ? null : { city: shown, find, at: d.body.parentElement!.scrollTop, link: el.closest('a')! }); }
  });
  return {
    /** the start page's or /gallery's, from the newest on; how many there are */
    show: async () => { narrow(d.isAll() ? findOf(location.search) : { q: field.value.trim(), by: '', fresh: find.fresh }); await load(null); return cities.length; },
    relang: () => { draw(); drawLoved(); },
    /** the row on the start page; `signed`: there is somebody whose it is */
    loved: async (signed: boolean) => {
      const mine = ++likes; let now: SharedCity[] = [];
      if (signed) try { const r = await fetch('/city/liked'); if (!r.ok) throw new Error(String(r.status)); now = ((await r.json()) as { cities: SharedCity[] }).cities; } catch { return; } // what is there stays
      if (mine === likes) { loved = now; drawLoved(); }
    },
    find: (id: string) => [...cities, ...loved].find((c) => c.id === id),
    counted: (id: string, likes: number, comments: number, yours: boolean, poll: string | null) => {
      for (const c of [...cities, ...loved]) if (c.id === id) { c.likes = likes; c.comments = comments; c.poll = poll; }
      if (yours !== (own === id)) own = yours ? id : '';
      const b = d.body.querySelector('[data-g=report]'); if (b && d.current()?.id === id) b.textContent = yours ? t('Manage') : t('Report');
    },
    /** another photo stands for the city, or its map again */
    covered: (id: string, rev: string | null) => { for (const c of [...cities, ...loved]) if (c.id === id) c.cover = rev; },
    own: () => own,
    about, browse: () => void browse(),
    /** its map is there. Whoever went on looking at the list keeps it */
    opened: (c: SharedCity) => { if (listed() && !d.body.parentElement!.hidden) drawList(); else about(c, false, 'peek'); },
  };
}
