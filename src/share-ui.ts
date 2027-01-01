// Sharing a city by a link: the dialog that uploads the open city, the list of one's own cities, and reading a link's city.
// The server is worker/city.ts, the file src/skycity.ts. Loaded only when used, and only in a build with VITE_ACCOUNTS=1.
// Nothing is sent before "Share" is pressed.
import { ago, locale, t, tn } from './i18n';
import { frame, newsLines, openAccount, whoAmI, type Me } from './account';
import { face, HEART, photoUrl, shot } from './gallery';
import { hasCityData, unpackCity, type FromAbove, type Groups, type Shared } from './skycity';
import type { Outlines } from './shapes';
import type { Photo } from './photos';
import type { Comment } from './talk';

export interface SharedCity { id: string; name: string; by: string; rev: string; size: number; picture: boolean; created: number; updated: number; listed: boolean; buildings: number | null; population: number | null; talk: boolean; likes: number; comments: number; early: number | null; helper: boolean; /** what its mayor asks */ poll?: string | null; /** the photo that stands for it */ cover?: string | null; /** the latest comment that isn't its mayor's own */ last?: { by: string; text: string } | null; declined?: boolean; doubted?: boolean }
interface CommentReport { comment: number; text: string; by: string; city: string; name: string; reasons: string; n: number; at: number }
interface PhotoReport { photo: number; rev: string; text: string; by: string; city: string; name: string; reasons: string; n: number; at: number; hidden: number }
interface Report { city: string; name: string; by: string; reasons: string; n: number; at: number; doubted: number }
/** as in worker/talk-core.ts */
interface News { kind: 'comment' | 'reply' | 'city-liked' | 'liked' | 'loved' | 'voted' | 'updated'; city: string; name: string; at: number; fresh: boolean; comment?: number; by?: string; text?: string; n?: number }
export interface ShareDeps {
  city: string;
  /** a save is loaded over the map */
  hasSave: () => boolean; /** a Cities: Skylines II map, which has its own city data */ secondGame: () => boolean;
  /** and it is the game's own (.crp), which pictures from above need: a .skysave has no scenery */
  ownSave: () => Promise<boolean>;
  buildings: number | null; population: () => number | null;
  /** resolves once the map is drawn and a save on its way is in */
  ready: () => Promise<void>;
  /** asks for what an update of that link lacks (`save`: a save, else the game's models), then opens this dialog again */
  supply: (id: string, save: boolean) => void;
  /** the models of the player's game are at hand, for pictures from above; and what time of day those show */
  canPhotograph: () => Promise<boolean>; time: string;
  /** takes the pictures. `go` hears how many are to go, and says whether to go on */
  photograph: (go: (left: number) => boolean) => Promise<FromAbove | null>;
  /** the open city as one file. `groups`, `outlines`, `north`: the grouped lines, building outlines and north its link has now */
  pack: (save: boolean, name: string, above: FromAbove | null, groups?: Groups, outlines?: Outlines, north?: number) => Promise<ArrayBuffer>;
  /** the map as it is on screen */
  picture: () => Promise<Blob | null>;
  changed: (me: Me) => void;
  /** it has a link now, or a newer file */
  made: () => void;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const linkOf = (id: string) => `${location.origin}/c/${id}`;

export class Refused extends Error { constructor(public status: number, public code: string) { super(code); } }
/** what happened is known already, in the reader's words */
class Told extends Error { constructor(message: string, public damaged = false) { super(message); } }
export async function ask<T>(path: string, body?: object | FormData, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`/city/${path}`, { cache: 'no-store', signal, ...(body && { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Refused(r.status, j.error ?? '');
  return j as T;
}
export const why = (e: unknown): string => {
  if (e instanceof Told) return e.message;
  const { status, code } = e instanceof Refused ? e : { status: 0, code: '' };
  if (code === 'full') return t('You have shared as many cities as an account can. Delete one, or replace one with this city.');
  if (code === 'links') return t('You already have as many cities with the link only as an account can. Put one of them in the gallery, or delete one.');
  if (code === 'today') return t('You have uploaded a lot today. Try again tomorrow.');
  if (code === 'reports') return t('Too many reports today. Try again tomorrow.');
  if (code === 'busy' && status === 429) return t('Sharing has reached its limit for today. Try again tomorrow.');
  if (code === 'blocked') return t('This account can\'t share cities any more.');
  if (code === 'too-large') return t('This city is too large to share.');
  if (code === 'gone' || status === 404) return t('This city isn\'t shared any more.');
  if (code === 'invalid') return t('That name can\'t be used.');
  if (code === 'reload') return t('Reload the page to update Skyline Map, then open it again.');
  if (code === 'pack') return t('Couldn\'t pack the city. Open it again and try once more.');
  if (code === 'pictures') return t('The satellite pictures could not be taken');
  if (status === 401) return t('You have been signed out. Sign in again.');
  return status === 429 ? t('Too many attempts. Wait a minute and try again.') : t('Couldn\'t reach the server. Check your connection and try again.');
};

function dialog(title: string) {
  const dlg = document.createElement('dialog');
  dlg.className = 'card send-phone account share'; dlg.setAttribute('aria-labelledby', 'shTitle');
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-ac=close]')) dlg.close(); });
  const show = (head: string, body: string, actions = '', quiet = '') => { dlg.innerHTML = frame('shTitle', head, body, actions, quiet); };
  const say = (text: string) => { const s = dlg.querySelector('.sp-status'); if (s) s.textContent = text; };
  /** one request at a time; closing is always possible */
  const during = async (f: () => Promise<void>) => {
    const parts = [...dlg.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button:not([data-ac=close]), input:not([readonly]), select')].filter((b) => !b.disabled);
    parts.forEach((b) => (b.disabled = true));
    try { await f(); } catch (e) { say(why(e)); }
    parts.forEach((b) => (b.disabled = false));
  };
  show(title, ''); dlg.showModal();
  return { dlg, show, say, during };
}
/** a city is in the gallery, or its owner keeps it for people with the link; or it was taken out by whoever runs the site, or because of reports, and then its owner can't put it back */
type Shown = Pick<SharedCity, 'id' | 'listed' | 'declined' | 'doubted'>;
const whoSees = (c: Shown) => (c.listed ? t('It is in the gallery.') : c.doubted ? t('Several people reported it, so it is out of the gallery until whoever runs this site has looked at it. Only people with the link see it.') : c.declined ? t('Whoever runs this site took it out of the gallery. Only people with the link see it.') : t('Only people with the link see it.'));
const linkOnly = (c: Shown) => !c.listed && !c.declined && !c.doubted;
const listButton = (c: Shown) => (linkOnly(c) ? `<button type="button" class="pill share-more" data-list="on">${esc(t('Put it in the gallery'))}</button>` : '');
/** which link was made for which map in this browser: a city may be shared under another name than its map has */
const LINKS = 'atlas:shared';
export const links = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(LINKS) ?? '{}') ?? {}; } catch { return {}; } };
const linkField = (id: string) => `<div class="share-link"><input readonly aria-label="${esc(t('Link'))}" value="${esc(linkOf(id))}"><button type="button" class="pill" data-copy="${esc(linkOf(id))}">${esc(t('Copy link'))}</button><a class="pill" href="${esc(linkOf(id))}" target="_blank" rel="noopener">${esc(t('Open'))}</a></div>`;
/** copies, or where that isn't allowed selects the link so that it can be copied by hand */
async function copy(b: HTMLElement, say: (s: string) => void) {
  try { await navigator.clipboard.writeText(b.dataset.copy!); say(t('Link copied')); } catch { b.parentElement!.querySelector('input')?.select(); }
}

/** the choice of notifications and mail, at the end of a dialog that is about what others do */
const offerMail = (dlg: HTMLElement) => void whoAmI().then((me) => newsLines(dlg.querySelector('[data-mail]'), me), () => {});

/** `now`: a link that gets this map. `go`: at once, unless something that is on the link would be lost */
export async function openShare(deps: ShareDeps, now?: { id: string; go: boolean }) {
  const { dlg, show, say, during } = dialog(now ? t('Update the shared city') : t('Share this city')), stop = new AbortController();
  let picture: Blob | null = null, url = '', able = false, adds = false, most = Infinity, cities: SharedCity[] = [], shared: Shown | null = null;
  dlg.addEventListener('close', () => { stop.abort(); if (url) URL.revokeObjectURL(url); });
  const signIn = (text: string) => show(t('Share this city'), `<p>${esc(text)}</p>`, `<button type="button" class="pill primary" data-ac="account">${esc(t('Sign in'))}</button>`);
  dlg.addEventListener('click', (e) => {
    const el = e.target as HTMLElement, c = el.closest<HTMLElement>('[data-copy]');
    if (c) void copy(c, say);
    const as = el.closest<HTMLElement>('[data-as]'); if (as) { form(as.dataset.as!); void during(async () => { await compare(as.dataset.as!); }); }
    const lacks = el.closest<HTMLElement>('[data-supply]'); if (lacks) { dlg.close(); deps.supply(lacks.dataset.supply!, lacks.dataset.of === 'save'); }
    if (el.closest('[data-list]') && shared) { const c = shared; void during(async () => { await ask('list', { id: c.id, on: true }); deps.made(); done({ ...c, listed: true }, true); }); }
    // the account dialog, then back here
    if (el.closest('[data-ac=account]')) { dlg.close(); let who: Me | null = null; openAccount((me) => { who = me; deps.changed(me); }, () => { if (who?.signedIn && who.name) void openShare(deps, now); }); }
  });
  /** its link, and who sees it: after sharing, and when this city was shared before */
  const done = (c: Shown, again: boolean, newer = false) => {
    shared = c;
    show(again ? t('This city is shared') : newer ? t('Your city is updated') : t('Your city is shared'), linkField(c.id) + (adds ? `<a class="pill share-more" href="${esc(linkOf(c.id))}" target="_blank" rel="noopener">${esc(t('Add screenshots from the game'))}</a>` : '') + (again ? listButton(c) : `<p class="rp-note">${esc(t('Your cities and their links are in the menu of your account, at the top right.'))}</p><div data-mail></div>`),
      again ? `<button type="button" class="pill" data-as="${esc(c.id)}">${esc(t('Update it with this map'))}</button><button type="button" class="pill" data-as="">${esc(t('Make another link'))}</button>` : '');
    say(whoSees(c)); dlg.querySelector<HTMLElement>('[data-copy]')!.focus();
    if (!again) offerMail(dlg);
  };
  /** a newer file leaves it where it was */
  const who = (as: string) => {
    const to = cities.find((c) => c.id === as), box = dlg.querySelector<HTMLInputElement>('#shList')!, full = cities.filter(linkOnly).length >= most;
    box.parentElement!.hidden = !!to; box.disabled = full;
    dlg.querySelector('#shWho')!.textContent = to ? whoSees(to) : box.checked ? t('Everyone can see it, with your nickname.') + (full ? ` ${t('You already have {n} cities with the link only, as many as an account can.', { n: most })}` : '') : t('Only people with the link see it. You can put it in the gallery later.');
  };
  /** `as`: the city that gets a newer file, or '' for a new link */
  const form = (as: string) => {
    shared = null; const to = cities.find((c) => c.id === as);
    show(to ? t('Update the shared city') : t('Share this city'), `<form class="share-form" id="shForm">
        ${url ? `<img src="${url}" alt="${esc(t('The picture shown with the link'))}">` : ''}
        <label for="shName">${esc(t('Name'))}</label><input id="shName" required maxlength="60" autocomplete="off" value="${esc(to?.name ?? [...deps.city].slice(0, 60).join(''))}">
        ${cities.length ? `<label for="shAs">${esc(t('Link'))}</label><select id="shAs"><option value="">${esc(t('A new link'))}</option>${cities.map((c) => `<option value="${esc(c.id)}"${c === to ? ' selected' : ''}>${esc(t('Replace {city}', { city: c.name }))}</option>`).join('')}</select>` : ''}
        ${deps.hasSave() ? `<label class="share-check"><input type="checkbox" id="shSave" checked> ${esc(deps.secondGame() ? t('Include the city data: traffic, zones, residents, passengers') : t('Include what the save adds: traffic, passengers, land value, city figures'))}</label>` : ''}
        <label class="share-check"><input type="checkbox" id="shAbove"${able ? '' : ' disabled'}> ${esc(able ? t('Include satellite pictures of the whole city at {time}', { time: deps.time }) : t('Include satellite pictures (open the satellite map once, then share)'))}</label>
        <div id="shLost" role="status" hidden></div>
        <label class="share-check"><input type="checkbox" id="shList" checked> ${esc(t('Show it in the gallery'))}</label>
        <p id="shWho" role="status"></p>
        <p class="rp-note">${esc(t('Uploads the map: roads, buildings, lines, terrain, and the names you gave them. You can delete it at any time.'))} ${esc(t('If you added your game folder, the outlines and heights of its buildings go along, and other cities\' maps can use them too.'))} <a href="/privacy" target="_blank" rel="noopener">${esc(t('Privacy'))}</a></p></form>`, `<button class="pill primary" form="shForm" id="shGo">${esc(to ? t('Update') : t('Share'))}</button>`);
    who(as); dlg.querySelector<HTMLInputElement>('#shName')!.focus();
  };
  /** the link whose content was looked at last */
  let known = '', grouped: Groups | undefined, outlines: Outlines | undefined, north: number | undefined;
  /** a newer file carries what the link has now. What of it can't be made here is said before anything is sent; false then */
  const compare = async (as: string) => {
    const lost = dlg.querySelector<HTMLElement>('#shLost')!, go = dlg.querySelector('#shGo')!, save = dlg.querySelector<HTMLInputElement>('#shSave'), above = dlg.querySelector<HTMLInputElement>('#shAbove')!;
    known = ''; grouped = outlines = north = undefined; lost.hidden = true; go.textContent = as ? t('Update') : t('Share');
    if (!as) return true;
    say(t('Looking at what the link has now…'));
    // nothing can be lost of a file that nobody can open any more
    const had = await fetchShared(as, stop.signal).catch((e) => { if (e instanceof Told && e.damaged && !stop.signal.aborted) return { map: undefined, save: !!save, above: undefined, groups: undefined, outlines: undefined, north: undefined }; throw e; }), file = !await deps.ownSave();
    // the second game's city data is in the map itself
    const figures = !!had.save || (!!had.map && await hasCityData(had.map).catch(() => !!save));
    say(''); known = as; grouped = had.groups; outlines = had.outlines; north = had.north;
    if (save) save.checked = figures;
    above.checked = !!had.above && able;
    const gone = [had.above && !able && t('satellite pictures'), figures && !save && t('traffic and city figures')].filter(Boolean);
    if (!gone.length) return true;
    lost.innerHTML = `<p><b>${esc(t('The link would lose: {what}', { what: gone.join(', ') }))}</b></p><p>${esc(file ? t('To keep them, add the save (.crp) this map was exported from.') : t('To keep them, add the folder with your game.'))}</p><button type="button" class="pill" data-supply="${esc(as)}" data-of="${file ? 'save' : 'models'}">${esc(file ? t('Choose save file') : t('Add the folder'))}</button>`;
    lost.hidden = false; go.textContent = t('Update without them');
    return false;
  };
  dlg.addEventListener('change', (e) => { const as = e.target as HTMLSelectElement; if (as.id === 'shAs') { who(as.value); void during(async () => { await compare(as.value); }); } else if (as.id === 'shList') who(''); });
  dlg.addEventListener('submit', (e) => {
    e.preventDefault();
    const $ = <T extends HTMLElement>(id: string) => dlg.querySelector<T>('#' + id), name = $<HTMLInputElement>('shName')!.value, as = $<HTMLSelectElement>('shAs')?.value ?? '';
    void during(async () => {
      if (as && known !== as && !await compare(as)) return; // it couldn't be looked at before: nothing is replaced unseen
      const save = !!$<HTMLInputElement>('shSave')?.checked, above = $<HTMLInputElement>('shAbove')!.checked, listed = $<HTMLInputElement>('shList')!.checked;
      const seen = above ? await deps.photograph((n) => { say(t('Taking pictures, {n} to go', { n })); return dlg.open; }) : null;
      if (!dlg.open) return; // closed meanwhile: nothing is sent
      if (above && !seen) throw new Refused(0, 'pictures');
      say(t('Packing the city…'));
      const file = new Blob([await deps.pack(save, name, seen, grouped, outlines, north).catch(() => { throw new Refused(0, 'pack'); })]), form = new FormData();
      if (!dlg.open) return;
      form.set('name', name); form.set('file', file); if (picture) form.set('picture', picture); if (as) form.set('id', as);
      if (!as) form.set('gallery', listed ? '1' : '0');
      if (deps.buildings !== null) form.set('buildings', String(deps.buildings));
      if (save && deps.population() !== null) form.set('population', String(deps.population())); // the save's, so only along with it
      say(t('Uploading {size} MB…', { size: (file.size / 1e6).toFixed(1) }));
      const { id } = await ask<{ id: string }>('save', form, stop.signal);
      try { localStorage.setItem(LINKS, JSON.stringify({ ...links(), [deps.city]: id })); } catch { /* storage blocked: found by its name */ }
      deps.made();
      const old = cities.find((c) => c.id === as); done({ id, listed: old?.listed ?? listed, declined: old?.declined, doubted: old?.doubted }, false, !!as);
    });
  });
  await during(async () => {
    const me = await whoAmI(); deps.changed(me);
    if (!me.signedIn || !me.name) return signIn(me.signedIn ? t('Choose a nickname first: it is shown with your city.') : t('Sign in to share a city. Whoever opens the link needs no account.'));
    if (now) { say(t('Opening the newest map…')); await deps.ready(); if (!dlg.open) return; }
    const [mine, shot, can] = await Promise.all([ask<{ cities: SharedCity[]; adds?: boolean; links?: number }>('mine'), deps.picture().catch(() => null), deps.canPhotograph().catch(() => false)]);
    cities = mine.cities; adds = !!mine.adds; most = mine.links ?? 0; able = can; picture = shot; if (shot) url = URL.createObjectURL(shot);
    if (now && cities.some((c) => c.id === now.id)) {
      form(now.id); let same = false;
      await during(async () => { same = await compare(now.id); });
      if (same && now.go && dlg.open) dlg.querySelector<HTMLFormElement>('#shForm')!.requestSubmit();
      return;
    }
    const before = cities.find((c) => c.id === links()[deps.city]) ?? cities.find((c) => c.name === deps.city);
    if (before) done(before, true); else form('');
  });
}

/** one's own cities: open, copy the link, rename, delete. Whoever runs the site also sees what was reported. */
/** `closed`: what waited for whoever runs the site may be dealt with; `at`: the city to show first */
/** `changed`: a city has another name, or (null) is gone, or it went into the gallery or out of it */
export async function openMine(closed: () => void, at?: string, changed: (id: string, name: string | null) => void = () => {}) {
  const { dlg, show, say, during } = dialog(t('Your cities'));
  dlg.addEventListener('close', closed);
  let cities: SharedCity[] = [], open: SharedCity | null = null;
  const day = (ms: number) => new Date(ms).toLocaleDateString(locale(), { dateStyle: 'medium' });
  const list = async () => {
    const m = await ask<{ cities: SharedCity[]; reports?: Report[]; reported?: number; comments?: CommentReport[]; reportedComments?: number; photos?: PhotoReport[]; reportedPhotos?: number }>('mine'); ({ cities } = m); open = null;
    show(t('Your cities'), (cities.length ? `<ul class="share-list">${cities.map((c) => `<li><button type="button" data-city="${esc(c.id)}">${shot(c)}<b>${esc(c.name)}</b><span>${esc([day(c.updated), ...(linkOnly(c) ? [t('Link only')] : []), ...(c.likes ? [t('Likes: {n}', { n: c.likes })] : []), ...(c.comments ? [t('Comments: {n}', { n: c.comments })] : [])].join(' · '))}</span></button></li>`).join('')}</ul>` : `<p>${esc(t('You haven\'t shared a city yet. Open one and press Share above the map.'))}</p>`)
      + (m.reports?.length ? `<h3>${esc(t('Reports'))} (${m.reported})</h3><ul class="share-list">${m.reports.map((r) => `<li class="share-report"><a href="${esc(linkOf(r.city))}" target="_blank" rel="noopener">${esc(r.name)}</a> (${esc(r.by)}, ${esc(day(r.at))}, ${r.n})${r.doubted ? `<p><b>${esc(t('Hidden from the gallery. "Dismiss" puts it back.'))}</b></p>` : ''}<p>${esc(r.reasons)}</p><button type="button" class="pill" data-decline="${esc(r.city)}">${esc(t('Keep out of the gallery'))}</button> <button type="button" class="pill danger" data-down="${esc(r.city)}">${esc(t('Take down'))}</button> <button type="button" class="pill danger" data-block="${esc(r.city)}" data-by="${esc(r.by)}">${esc(t('Block'))}</button> <button type="button" class="pill" data-fine="${esc(r.city)}">${esc(t('Dismiss'))}</button></li>`).join('')}</ul>` : '')
      + (m.comments?.length ? `<h3>${esc(t('Reported comments'))} (${m.reportedComments})</h3><ul class="share-list">${m.comments.map((r) => `<li class="share-report"><b>${esc(r.by)}</b> (<a href="${esc(linkOf(r.city))}" target="_blank" rel="noopener">${esc(r.name)}</a>, ${esc(day(r.at))}, ${r.n})<blockquote>${esc(r.text)}</blockquote><p>${esc(r.reasons)}</p><button type="button" class="pill danger" data-down="c:${r.comment}">${esc(t('Delete'))}</button> <button type="button" class="pill danger" data-block="c:${r.comment}" data-by="${esc(r.by)}">${esc(t('Block'))}</button> <button type="button" class="pill" data-fine="c:${r.comment}">${esc(t('Dismiss'))}</button></li>`).join('')}</ul>` : '')
      + (m.photos?.length ? `<h3>${esc(t('Reported photos'))} (${m.reportedPhotos})</h3><ul class="share-list">${m.photos.map((r) => `<li class="share-report"><b>${esc(r.by)}</b> (<a href="${esc(linkOf(r.city))}" target="_blank" rel="noopener">${esc(r.name)}</a>, ${esc(day(r.at))}, ${r.n})<img src="${photoUrl(r.rev)}" alt="" loading="lazy">${r.text ? `<blockquote>${esc(r.text)}</blockquote>` : ''}${r.hidden ? `<p><b>${esc(t('Hidden for now. "Dismiss" shows it again.'))}</b></p>` : ''}<p>${esc(r.reasons)}</p><button type="button" class="pill danger" data-down="p:${r.photo}">${esc(t('Delete'))}</button> <button type="button" class="pill danger" data-block="p:${r.photo}" data-by="${esc(r.by)}">${esc(t('Block'))}</button> <button type="button" class="pill" data-fine="p:${r.photo}">${esc(t('Dismiss'))}</button></li>`).join('')}</ul>` : ''));
  };
  const one = (c: SharedCity) => {
    open = c;
    show(c.name, `<form><label for="shName">${esc(t('Name'))}</label><input id="shName" required maxlength="60" autocomplete="off" value="${esc(c.name)}"><button class="pill primary">${esc(t('Save'))}</button></form>${linkField(c.id)}
        ${c.declined || c.doubted ? '' : `<label class="share-check"><input type="checkbox" id="shList"${c.listed ? ' checked' : ''}> ${esc(t('Show it in the gallery'))}</label>`}
        <label class="share-check"><input type="checkbox" id="shTalk"${c.talk ? ' checked' : ''}> ${esc(t('People can comment on it'))}</label>`, '', `<button type="button" data-ac="back">${esc(t('Back'))}</button><button type="button" data-ac="ask">${esc(t('Delete'))}</button>`);
    say(whoSees(c));
  };
  /** a city's id, or `c:` and a comment's number, or `p:` and a photo's */
  const what = (v: string) => (v.startsWith('c:') ? { comment: +v.slice(2) } : v.startsWith('p:') ? { photo: +v.slice(2) } : { id: v });
  dlg.addEventListener('click', (e) => {
    const el = e.target as HTMLElement, d = (el.closest<HTMLElement>('[data-city],[data-copy],[data-down],[data-block],[data-fine],[data-decline],[data-ac]') ?? el).dataset;
    if (d.city) one(cities.find((c) => c.id === d.city)!);
    else if (d.copy) void copy(el.closest<HTMLElement>('[data-copy]')!, say);
    else if (d.ac === 'back') void during(list);
    else if (d.ac === 'ask' && open) show(t('Delete {city}?', { city: open.name }), `<p>${esc(t('The link stops working right away, for everyone. This can\'t be undone.'))}</p>`, `<button type="button" class="pill danger" data-ac="delete">${esc(t('Delete'))}</button><button type="button" class="pill" data-ac="back">${esc(t('Back'))}</button>`);
    else if (d.ac === 'delete' && open) { const { id } = open; void during(async () => { await ask('delete', { id }); changed(id, null); await list(); say(t('Deleted')); }); }
    else if (d.down) void during(async () => { await ask('delete', what(d.down!)); await list(); });
    // asked first: it takes everything down that this person shared
    else if (d.block && d.by) show(t('Block {name}?', { name: d.by }), `<p>${esc(t('All cities and comments of this person are deleted, and they can\'t share, like or comment again, even after deleting the account. This can\'t be undone here.'))}</p>`, `<button type="button" class="pill danger" data-block="${esc(d.block)}">${esc(t('Block'))}</button><button type="button" class="pill" data-ac="back">${esc(t('Back'))}</button>`);
    else if (d.block) void during(async () => { await ask('block', what(d.block!)); await list(); });
    else if (d.decline) void during(async () => { await ask('list', { id: d.decline, on: false }); await list(); });
    else if (d.fine) void during(async () => { await ask('settle', what(d.fine!)); await list(); });
  });
  dlg.addEventListener('submit', (e) => {
    e.preventDefault();
    const c = open, name = dlg.querySelector<HTMLInputElement>('#shName')!.value;
    if (c) void during(async () => { await ask('rename', { id: c.id, name }); c.name = name; changed(c.id, name); dlg.querySelector('h2')!.textContent = name; say(t('Saved')); });
  });
  dlg.addEventListener('change', (e) => {
    const box = e.target as HTMLInputElement, c = open, on = box.checked;
    if (box.id === 'shList' && c) void during(async () => { try { await ask('list', { id: c.id, on }); c.listed = on; changed(c.id, c.name); say(whoSees(c)); } catch (err) { box.checked = !on; throw err; } });
    if (box.id === 'shTalk' && c) void during(async () => { try { await ask('comments', { id: c.id, on }); c.talk = on; say(on ? t('Saved') : t('Nobody sees the comments any more. They come back when you switch this on again.')); } catch (err) { box.checked = !on; throw err; } });
  });
  await during(async () => { await list(); const c = cities.find((x) => x.id === at); if (c) one(c); });
}

const NEWER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6c1.66 0 3.140.69 4.220 1.780L13 11h7V4z"/></svg>';
const BARS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 10h3v10H5zm5.500-6h3v16h-3zM16 13h3v7h-3z"/></svg>';
/** when it was closed by pressing what it hangs from: that press must not open it again */
let shutBy: HTMLElement | null = null, shutAt = 0;
/** what others did with one's cities and comments, under `at`. `open`: shows the comment in this page, or false when its link has to be followed; `apart`: in a new tab */
export async function openNews(at: HTMLElement, d: { /** `updated`: it is about a map from then */ open: (city: string, comment?: number, updated?: number) => boolean; apart: boolean; seen: () => void }) {
  if (shutBy === at && performance.now() - shutAt < 400) return;
  const box = document.createElement('div'), r = at.getBoundingClientRect(), wide = document.documentElement.clientWidth, w = Math.min(380, wide - 16);
  box.className = 'card news-pop'; box.popover = 'auto'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-labelledby', 'newsTitle'); box.tabIndex = -1;
  Object.assign(box.style, { width: `${w}px`, top: `${r.bottom + 8}px`, left: `${Math.max(8, Math.min(r.right, wide - 8) - w)}px`, maxHeight: `min(560px, calc(100dvh - ${Math.round(r.bottom) + 20}px))` });
  const show = (body: string) => { box.innerHTML = `<h2 id="newsTitle">${esc(t('Notifications'))}</h2>${body}<div data-mail></div>`; };
  const close = () => { if (box.hidePopover) box.hidePopover(); box.remove(); };
  // an older browser shows it all the same, and doesn't close it by itself
  if (!box.showPopover) { const out = (e: Event) => { if (e instanceof KeyboardEvent ? e.key !== 'Escape' : box.contains(e.target as Node)) return; for (const x of ['pointerdown', 'keydown']) document.removeEventListener(x, out); setTimeout(close); }; for (const x of ['pointerdown', 'keydown']) document.addEventListener(x, out); }
  box.addEventListener('beforetoggle', (e) => { if ((e as ToggleEvent).newState === 'closed') { shutBy = at; shutAt = performance.now(); at.setAttribute('aria-expanded', 'false'); setTimeout(() => box.remove()); } });
  show(`<p>${esc(t('Loading…'))}</p>`); document.body.append(box); box.showPopover?.(); box.focus(); at.setAttribute('aria-expanded', 'true');
  const says = (x: News) => x.kind === 'comment' ? t('{name} commented on {city}', { name: x.by!, city: x.name }) : x.kind === 'reply' ? t('{name} replied to you in {city}', { name: x.by!, city: x.name })
    : x.kind === 'voted' ? tn(x.n!, '{n} person voted in your poll in {city}', '{n} people voted in your poll in {city}', { city: x.name })
    : x.kind === 'updated' ? t('{city}, a city you like, has been updated', { city: x.name })
    : x.kind === 'loved' ? t('The mayor of {city} likes your comment', { city: x.name })
    : x.kind === 'liked' ? tn(x.n!, '{n} person likes your comment in {city}', '{n} people like your comment in {city}', { city: x.name }) : tn(x.n!, '{n} person likes {city}', '{n} people like {city}', { city: x.name });
  let news: News[] = [];
  box.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('a'), x = a && news[+a.dataset.i!];
    if (x && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && d.open(x.city, x.comment, x.kind === 'updated' ? x.at : undefined)) { e.preventDefault(); close(); }
  });
  try { ({ news } = await ask<{ news: News[] }>('news', {})); } catch (e) { show(`<p>${esc(why(e))}</p>`); return; }
  d.seen();
  show(news.length ? `<ul class="news">${news.map((x, i) => `<li><a data-i="${i}" href="/c/${esc(x.city)}${x.comment ? `?comment=${x.comment}` : ''}"${d.apart ? ' target="_blank" rel="noopener"' : ''}${x.fresh ? ' class="fresh"' : ''}>${x.by ? face(x.by) : `<i class="face ${x.kind === 'voted' ? 'poll' : x.kind === 'updated' ? 'newer' : 'heart'}" aria-hidden="true">${x.kind === 'voted' ? BARS : x.kind === 'updated' ? NEWER : HEART}</i>`}<span><b>${esc(says(x))}</b>${x.text ? `<q>${esc(x.text)}</q>` : ''}<small title="${esc(new Date(x.at).toLocaleString(locale()))}">${esc(ago(x.at))}</small></span>${x.fresh ? `<i class="dot" role="img" aria-label="${esc(t('New'))}"></i>` : ''}</a></li>`).join('')}</ul>`
    : `<p>${esc(t('Nothing yet. Comments and likes on your cities, replies to your comments and new maps of cities you like will be here.'))}</p>`);
  offerMail(box);
}

/** a city, or a comment or a photo of one */
export function openReport(c: SharedCity | Comment | Photo) {
  const photo = 'w' in c, what = photo ? { photo: c.id } : 'text' in c ? { comment: c.id } : { id: c.id }, title = photo ? t('Report this photo') : 'text' in c ? t('Report this comment') : t('Report this city');
  const { dlg, show, say, during } = dialog(title);
  show(title, (photo ? `<img class="share-photo" src="${photoUrl(c.rev)}" alt="${esc(c.text)}">` : 'text' in c ? `<blockquote>${esc(c.text)}</blockquote>` : '') + `<form class="share-form" id="shForm"><label for="shWhy">${esc(t('What is wrong with it?'))}</label><textarea id="shWhy" required maxlength="500" rows="4"></textarea><p class="rp-note">${esc(t('Only whoever runs this site reads it. Your name isn\'t sent.'))}</p></form>`, `<button class="pill primary" form="shForm">${esc(t('Send'))}</button>`);
  dlg.addEventListener('submit', (e) => {
    e.preventDefault();
    void during(async () => { await ask('report', { ...what, reason: dlg.querySelector('textarea')!.value }); show(title, `<p>${esc(t('Thank you. It will be looked at.'))}</p>`); say(''); });
  });
}

/** the city behind a link: what is known about it, its map, and what else its file has (skycity.ts) */
export async function fetchShared(id: string, signal: AbortSignal): Promise<{ city: SharedCity } & Shared> {
  try {
    const city = await ask<SharedCity>(`of/${id}`), r = await fetch(`/city/file/${city.rev}`, { signal });
    if (!r.ok) throw new Refused(r.status, '');
    const bytes = new Uint8Array(await r.arrayBuffer());
    // a broken archive is a TypeError too, like a lost connection
    return { city, ...(await unpackCity(bytes).catch((e: Error) => { throw new Error(e.message); })) };
  } catch (e) {
    const newer = (e as Error).message === 'newer';
    throw e instanceof Refused || e instanceof TypeError ? new Told(why(e)) : new Told(newer ? t('Reload the page to update Skyline Map, then open it again.') : t('The file is damaged.'), !newer);
  }
}
