// The photos of a shared city: screenshots from the game that its mayor puts there. Large at the top of the panel beside the map
// (gallery.ts), and as pins on the map. The server is worker/city.ts (/city/snap, /city/caption); which there are comes along with
// the comments (talk.ts). Loaded only in a build with VITE_ACCOUNTS=1.
import { t, tn } from './i18n';
import { photoUrl } from './gallery';
import { PIN } from './poll';
import { ask, Refused, why, type SharedCity } from './share-ui';
import type { Place } from './talk';

/** as in worker/photo-core.ts */
export interface Photo { id: number; rev: string; w: number; h: number; text: string; place: Place | null; cover: boolean; hidden?: boolean }
export interface PhotoDeps {
  /** the photo's place on the map */
  go: (p: Place, id: number) => void;
  /** those with a place; `on`: the one whose place is being chosen */
  pins: (list: { photo: Photo; place: Place; on: boolean }[]) => void;
  /** the map's next click goes to `put`, or no longer */
  point: (on: boolean) => void;
  report: (p: Photo) => void;
  /** the photo that stands for the city now, if any */
  covered: (city: string, rev: string | null) => void;
  resized: () => void;
}
const MOST = 10, SIDE = 1568, LEAST = 280, BYTES = 400_000; // PHOTO in worker/photo-core.ts takes a megabyte
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const icon = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const CAMERA = icon('M4 8h3.500l1.500-2.500h6L16.500 8H20v11H4zM12 10a3.300 3.300 0 1 0 0 6.600A3.300 3.300 0 1 0 12 10'), PREV = icon('M15 5l-7 7 7 7'), NEXT = icon('M9 5l7 7-7 7'), LARGE = icon('M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7'), SHUT = icon('M6 6l12 12M18 6L6 18');

/** what is uploaded of a screenshot: as large as the check of it takes, a JPEG without anything that the file said about itself. Null: no picture, or too small a one */
export async function shrink(file: Blob): Promise<Blob | null> {
  const b = await createImageBitmap(file).catch(() => null);
  if (!b) return null;
  const k = Math.min(1, SIDE / Math.max(b.width, b.height)), c = document.createElement('canvas');
  c.width = Math.round(b.width * k); c.height = Math.round(b.height * k);
  if (Math.min(c.width, c.height) < LEAST) return null;
  const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(b, 0, 0, c.width, c.height); b.close();
  let jpeg: Blob | null = null;
  for (const q of [0.86, 0.76, 0.64, 0.5]) { jpeg = await new Promise<Blob | null>((done) => c.toBlob(done, 'image/jpeg', q)); if (jpeg && jpeg.size <= BYTES) break; }
  return jpeg;
}
const trouble = (e: unknown): string => {
  const code = e instanceof Refused ? e.code : '';
  if (code === 'not-game') return t('Only screenshots from the game can be added.');
  if (code === 'bad') return t('This picture can\'t be shown here.');
  if (code === 'unchecked' || code === 'off') return t('Pictures can\'t be checked right now. Try again in a while.');
  if (code === 'full') return t('A city can have ten photos at most.');
  if (code === 'busy') return t('Photos have reached their limit for today. Try again tomorrow.');
  if (code === 'invalid') return t('That can\'t be posted.');
  return why(e);
};

export function photos(d: PhotoDeps) {
  let city: SharedCity | null = null, host: HTMLElement = document.createElement('div'), list: Photo[] | null = null, mine = false, adds = false, at = 0, pointing = false, busy = false, turn = 0, said = '', still = 0; // `still`: the row is looked at once it has stopped, not on its way past others
  /** what is being written about a photo, and those just added that are still to come */
  let edit: { id: number; text: string; place: Place | null; cover: boolean } | null = null, todo: number[] = [];
  const $ = <T extends HTMLElement>(s: string) => host.querySelector<T>(s);
  const now = () => list?.[at];
  const say = (text: string) => { said = text; const p = $('.ph-say'); if (p) p.textContent = text; d.resized(); };
  const point = (on: boolean) => { if (pointing === on) return; pointing = on; $('[data-ph=place]')?.setAttribute('aria-pressed', String(on || !!edit?.place)); d.point(on); };
  const showPins = () => d.pins((list ?? []).flatMap((photo) => { const on = edit?.id === photo.id, place = on ? edit!.place : photo.place; return place ? [{ photo, place, on }] : []; }));
  const nameOf = (p: Photo, i: number) => p.text || p.place?.name || t('Photo {n}', { n: i + 1 });

  /** under the picture: what is said about it, or the form for that */
  const drawAbout = () => {
    const box = $('.ph-about'), p = now();
    if (!box || !p) return;
    $('.ph-count')!.textContent = `${at + 1} / ${list!.length}`;
    $<HTMLButtonElement>('[data-ph=prev]')!.disabled = !at; $<HTMLButtonElement>('[data-ph=next]')!.disabled = at === list!.length - 1;
    const placed = edit?.id === p.id ? edit.place : p.place, place = (does: string, more = '') => `<button type="button" class="pill" data-ph="${does}"${more}>${PIN}<span>${esc(placed ? placed.name || t('Show on the map') : t('Add a place'))}</span></button>`;
    box.innerHTML = edit?.id === p.id
      ? `<form><input maxlength="120" value="${esc(edit.text)}" aria-label="${esc(t('What does it show?'))}" placeholder="${esc(t('What does it show?'))}">
          ${place('place', ` aria-pressed="${pointing || !!placed}" title="${esc(placed ? t('Remove the place') : t('Add a place'))}"`)}
          <label class="t-note"><input type="checkbox"${edit.cover ? ' checked' : ''}> ${esc(t('Use it as the city\'s picture in the gallery'))}</label>
          <div class="t-row"><button type="button" class="pill" data-ph="delete">${esc(t('Delete'))}</button><button class="pill primary">${esc(t('Save'))}</button></div></form>`
      : `${p.text ? `<p>${esc(p.text)}</p>` : ''}${p.hidden ? `<p class="t-none">${esc(t('Several people reported this photo, so only you see it until it has been looked at.'))}</p>` : ''}
         <div class="t-row">${placed ? place('go') : '<span></span>'}<button type="button" class="recent-models" data-ph="${mine ? 'edit' : 'report'}">${esc(mine ? t('Edit') : t('Report'))}</button></div>`;
    lock(); d.resized();
  };
  const draw = () => {
    const n = list?.length ?? 0; at = Math.max(0, Math.min(at, n - 1));
    if (edit && !list?.some((p) => p.id === edit!.id)) edit = null;
    const slide = (rev: string, i: number, p?: Photo) => `<li${p?.hidden ? ' class="hidden-one"' : ''}><button type="button" data-ph="see"${p ? '' : ' disabled'} title="${esc(p?.place ? t('Show on the map') : t('Enlarge'))}"><img src="${photoUrl(rev)}" alt="${esc(p ? nameOf(p, i) : '')}"${i ? ' loading="lazy"' : ''} decoding="async"></button></li>`;
    // until the list is there, the one that is known already
    const slides = list ? list.map((p, i) => slide(p.rev, i, p)).join('') : city?.cover ? slide(city.cover, 0) : '';
    host.innerHTML = `${slides && `<div class="ph-box"><ol class="ph-row">${slides}</ol>${n ? `<span class="ph-count"${n > 1 ? '' : ' hidden'}></span><button type="button" class="ph-big" data-ph="large" title="${esc(t('Enlarge'))}" aria-label="${esc(t('Enlarge'))}">${LARGE}</button>
        ${['prev', 'next'].map((x) => `<button type="button" class="ph-step ${x}" data-ph="${x}"${n > 1 ? '' : ' hidden'} aria-label="${esc(x === 'prev' ? t('Previous photo') : t('Next photo'))}">${x === 'prev' ? PREV : NEXT}</button>`).join('')}` : ''}</div>${n ? '<div class="ph-about"></div>' : ''}`}
      ${!adds || n >= MOST ? '' : n ? `<button type="button" class="pill ph-add" data-ph="add">${CAMERA}${esc(t('Add photos'))}</button>`
        : `<button type="button" class="ph-none" data-ph="add">${CAMERA}<b>${esc(t('Add screenshots from the game'))}</b><span>${esc(t('Whoever opens your city sees them first. Ten at most.'))}</span></button><p class="t-none">${esc(t('An AI model checks each one before it appears.'))} <a href="/privacy" target="_blank" rel="noopener">${esc(t('Privacy'))}</a></p>`}
      <p class="ph-say" role="status">${esc(said)}</p><input type="file" accept="image/*" multiple hidden>`;
    const row = $('.ph-row');
    if (row) { row.scrollLeft = at * row.clientWidth; row.onscroll = () => { clearTimeout(still); still = window.setTimeout(() => { const i = Math.round(row.scrollLeft / (row.clientWidth || 1)); if (row.isConnected && i !== at && list?.[i]) { at = i; drawAbout(); } }, 90); }; }
    $<HTMLInputElement>('input[type=file]')!.onchange = (e) => { const files = [...(e.target as HTMLInputElement).files ?? []]; (e.target as HTMLInputElement).value = ''; if (files.length) void add(files); };
    drawAbout(); lock(); showPins(); d.resized();
  };
  /** while something is sent, nothing can be written that its answer would then undo */
  const lock = () => { host.classList.toggle('busy', busy); for (const b of host.querySelectorAll<HTMLButtonElement | HTMLInputElement>('.ph-about input, [data-ph=add], [data-ph=edit], [data-ph=place], [data-ph=delete], .primary')) b.disabled = busy; };
  const show = (i: number, smooth = true) => {
    const row = $('.ph-row'); if (!row || !list?.[i]) return;
    at = i; drawAbout(); row.scrollTo({ left: i * row.clientWidth, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' });
  };
  const write = (p: Photo) => {
    // the first of the first ones stands for the city unless its mayor says otherwise
    edit = { id: p.id, text: p.text, place: p.place, cover: p.cover || (p === list![0] && todo.length === list!.length) };
    show(list!.indexOf(p)); showPins(); $<HTMLInputElement>('.ph-about input')?.focus({ preventScroll: true });
  };
  const covered = () => { const rev = list!.find((p) => p.cover && !p.hidden)?.rev ?? null; city!.cover = rev; d.covered(city!.id, rev); };
  /** one request at a time; what comes for a city that isn't shown any more is dropped */
  const during = async (f: (id: string, here: () => boolean) => Promise<void>) => {
    if (busy || !city) return;
    const { id } = city, then = turn, here = () => turn === then; busy = true; lock(); say('');
    try { await f(id, here); } catch (e) { if (here()) say(trouble(e)); }
    if (here()) { busy = false; lock(); }
  };
  const add = (files: File[]) => during(async (id, here) => {
    const room = MOST - list!.length, some = files.slice(0, room), wrong: string[] = []; let good = 0;
    for (const [i, file] of some.entries()) {
      say(some.length > 1 ? t('Checking photo {n} of {all}…', { n: i + 1, all: some.length }) : t('Checking the photo…'));
      try {
        const photo = await shrink(file);
        if (!photo) { wrong.push(`${file.name}: ${t('This picture is too small, or it can\'t be read.')}`); continue; }
        const form = new FormData(); form.set('id', id); form.set('photo', photo);
        const r = await ask<{ photo: Photo }>('snap', form);
        if (!here()) return;
        list!.push(r.photo); todo.push(r.photo.id); good++; draw();
      } catch (e) {
        if (!here()) return;
        wrong.push(`${file.name}: ${trouble(e)}`);
        if (!(e instanceof Refused && (e.code === 'not-game' || e.code === 'bad' || e.code === 'invalid'))) break; // the next one would fare no better
      }
    }
    say([...(good ? [tn(good, '{n} photo added', '{n} photos added')] : []), ...wrong, ...(files.length > room ? [t('A city can have ten photos at most.')] : [])].join('\n'));
    const first = list!.find((p) => p.id === todo[0]);
    if (first && !edit) write(first);
  });
  const save = () => during(async (_, here) => {
    const e = { ...edit! }, p = list!.find((x) => x.id === e.id)!;
    point(false);
    await ask('caption', { photo: e.id, text: e.text, place: e.place, cover: e.cover });
    if (!here()) return;
    if (e.cover) for (const x of list!) x.cover = false;
    Object.assign(p, { text: e.text.trim(), place: e.place, cover: e.cover }); covered();
    todo = todo.filter((x) => x !== e.id); edit = null;
    const next = list!.find((x) => x.id === todo[0]);
    if (next) write(next); else { drawAbout(); showPins(); $('[data-ph=edit]')?.focus({ preventScroll: true }); }
    say(next ? '' : t('Saved'));
  });
  const remove = (p: Photo) => during(async (_, here) => {
    point(false);
    await ask('delete', { photo: p.id }).catch((e) => { if (!(e instanceof Refused && e.status === 404)) throw e; });
    if (!here()) return;
    list = list!.filter((x) => x !== p); todo = todo.filter((x) => x !== p.id); edit = null; covered(); draw(); say(t('Deleted')); $('[data-ph=add]')?.focus({ preventScroll: true });
  });
  /** the whole picture, over everything */
  const large = () => {
    const dlg = document.createElement('dialog'); dlg.className = 'ph-large'; dlg.tabIndex = -1; let i = at;
    const step = (by: number) => { if (list?.[i + by]) { i += by; fill(); } };
    const fill = () => { const p = list![i]; dlg.innerHTML = `<img src="${photoUrl(p.rev)}" width="${p.w}" height="${p.h}" alt="${esc(nameOf(p, i))}">${p.text ? `<p>${esc(p.text)}</p>` : ''}
      <button type="button" class="ph-shut" data-x="0" aria-label="${esc(t('Close'))}">${SHUT}</button>${list!.length > 1 ? `<button type="button" class="ph-step prev" data-x="-1"${i ? '' : ' disabled'} aria-label="${esc(t('Previous photo'))}">${PREV}</button><button type="button" class="ph-step next" data-x="1"${i < list!.length - 1 ? '' : ' disabled'} aria-label="${esc(t('Next photo'))}">${NEXT}</button>` : ''}`; };
    fill(); dlg.setAttribute('aria-label', t('Photos'));
    dlg.onclick = (e) => { const x = (e.target as HTMLElement).closest<HTMLElement>('[data-x]')?.dataset.x; if (x && x !== '0') { step(+x); dlg.querySelector<HTMLElement>(`[data-x="${x}"]:not(:disabled), .ph-shut`)?.focus(); } else if (x || e.target === dlg) dlg.close(); };
    dlg.onkeydown = (e) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); step(by); dlg.focus(); } };
    dlg.onclose = () => { dlg.remove(); show(i, false); $('[data-ph=large]')?.focus({ preventScroll: true }); };
    document.body.append(dlg); dlg.showModal();
  };
  const make = () => {
    host.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-ph]'), p = now(), what = b?.dataset.ph;
      // "Delete" asks once more, on the button itself
      for (const x of host.querySelectorAll<HTMLElement>('[data-sure]')) if (x !== b) { delete x.dataset.sure; x.textContent = t('Delete'); }
      if (!b) return;
      if (what === 'add') { $<HTMLInputElement>('input[type=file]')!.click(); return; }
      if (!p) return;
      if (what === 'prev' || what === 'next') show(at + (what === 'next' ? 1 : -1));
      else if (what === 'go' || (what === 'see' && p.place && edit?.id !== p.id)) d.go(p.place!, p.id);
      else if (what === 'see' || what === 'large') large();
      else if (what === 'edit') write(p);
      else if (what === 'report') d.report(p);
      else if (what === 'place' && edit) { if (edit.place) { edit.place = null; point(false); drawAbout(); showPins(); } else point(!pointing); }
      else if (what === 'delete' && !b.dataset.sure) { b.dataset.sure = '1'; b.textContent = t('Really delete?'); }
      else if (what === 'delete') void remove(p);
    });
    host.addEventListener('input', (e) => { const x = e.target as HTMLInputElement; if (!edit || x.type === 'file') return; if (x.type === 'checkbox') edit.cover = x.checked; else edit.text = x.value; });
    host.addEventListener('submit', (e) => { e.preventDefault(); if (edit) void save(); });
  };
  return {
    /** puts them into the panel; the same city keeps what is there, also a text half written */
    mount(to: HTMLElement, c: SharedCity) {
      if (city?.id !== c.id) { turn++; list = null; mine = adds = false; at = 0; edit = null; todo = []; said = ''; busy = false; point(false); }
      city = c; host = to; make(); draw();
    },
    /** which there are, whether they are the reader's own, and whether more can be added (`adds` is also false when the server has no key for the check) */
    set(id: string, photos: Photo[], owner: boolean, may: boolean) { if (city?.id !== id || busy) return; list = photos; mine = owner; adds = may; draw(); },
    /** its pin on the map was pressed */
    show(id: number) { const i = list?.findIndex((p) => p.id === id) ?? -1; if (i >= 0) show(i); return host; },
    pointing: () => pointing,
    stop: () => point(false),
    /** the place that was clicked on the map */
    put(p: Place) {
      if (!edit) return;
      edit.place = { name: p.name === t('Pin') ? '' : [...p.name.replace(/\s+/g, ' ').trim()].slice(0, 80).join(''), x: Math.round(p.x), z: Math.round(p.z) };
      point(false); drawAbout(); showPins();
    },
  };
}
