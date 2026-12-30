// Likes, a poll and comments under a shared city, in the panel beside its map (gallery.ts). The server is worker/city.ts (/city/talk).
// Anyone reads them; liking and writing need an account. Loaded only in a build with VITE_ACCOUNTS=1.
import { ago, locale, t, tn } from './i18n';
import { face, HEART, mayorLink } from './gallery';
import { byHand, cutPeople, cutPlaces, MARK, placesIn } from './places';
import { draftHtml, letterOf, newDraft, PIN, pollHtml, type Draft, type Poll } from './poll';
import type { Photo } from './photos';
import { ask, Refused, why, type SharedCity } from './share-ui';

/** a place on the map that a comment names, as 📍 and its name; x and z in the game's metres */
export interface Place { name: string; x: number; z: number; /** a line that was drawn there: its corners */ line?: [number, number][]; /** a building where whoever wrote it would like to live */ home?: true }
/** where somebody would like to live, by their newest comment that says so; `id`: that comment */
interface Home { id: number; by: string; name: string; x: number; z: number }
export interface Comment { id: number; by: string; text: string; places: Place[]; at: number; mine: boolean; host: boolean; staff?: boolean; likes?: number; liked?: boolean; /** whoever shared the city likes it */ loved?: boolean; /** the oldest first */ replies?: Comment[] }
/** `notes`: from whoever shared the city, for its map; `owner`: the reader did; `host`: may delete, also as whoever runs the site */
interface Talk { poll?: Poll; on: boolean; likes: number; liked: boolean; n: number; notes?: Comment[]; homes?: Home[]; comments: Comment[]; more: number | null; me: { name: string | null } | null; host: boolean; owner?: boolean; photos?: Photo[]; adds?: boolean }
/** a place on the map with its number, the same as in the text; 0: in what is being written; or the letter of a poll's option */
export interface Pin { n: number | string; place: Place; note: boolean; /** those who would like to live there, and their faces: it stands for them, `n` is `h` and the newest one's comment */ who?: string[]; faces?: string }
export interface TalkDeps {
  /** the sign-in dialog, also for choosing a nickname; `again` is called afterwards */
  signIn: () => void;
  report: (c: Comment) => void;
  /** the numbers under a city, for the list, and whether the reader shared it */
  counted: (city: string, likes: number, comments: number, own: boolean, poll: string | null) => void;
  /** a place in a comment was pressed; `n`: its pin's number */
  go: (p: Place, n: number | string) => void;
  /** the photos of the city, and whether the reader may add some: they come along with the comments (photos.ts) */
  photos: (city: string, list: Photo[], owner: boolean, adds: boolean) => void;
  /** all pins there are to show */
  pins: (list: Pin[]) => void;
  /** "Add a place": the map's next click goes to `put`, or no longer; `home`: only one on a building */
  point: (on: boolean, home: boolean) => void;
  /** "Draw a line": the map takes its corners, and gives null when it was left; null: no longer */
  draw: (done: ((line: [number, number][] | null) => void) | null) => void;
  /** everything on the map that has a name, and what it is */
  known: () => (Place & { kind: string })[];
  /** the server says that the reader is signed in */
  signed: () => void;
  /** the comment that the page's address asks for, once; 0: none */
  wanted: () => number;
  /** scrolls the panel to a comment */
  bring: (li: HTMLElement) => void;
  /** the panel has another height now */
  resized: () => void;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const n = (v: number) => v.toLocaleString(locale());
const LINE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 16.3 9.5 11l5 2.5 3.2-5.8"/><circle cx="5.3" cy="18.3" r="2.3"/><circle cx="18.8" cy="5.7" r="2.3"/></svg>';
const HOUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.5 12 4.5l8 7M6.5 9.5V19.5h11V9.5M10 19.5v-5h4v5"/></svg>';
const PLACES = 10, NOTES = 30; // as TALK in worker/talk-core.ts
const apart = (a: Place, b: Place) => Math.hypot(a.x - b.x, a.z - b.z);
const people = (s: string, names: string[], mark: (at: string) => string) => cutPeople(s, names).map((x, i) => (i % 2 ? mark(x) : esc(x))).join('');
/** the text, its places as buttons with the number of their pin, and the people of this conversation */
const textOf = (c: Comment, pin: (p: Place) => Pin | undefined, names: string[]) => cutPlaces(c.text, c.places ?? []).map((s, i) => {
  if (!(i % 2)) return people(s, names, (x) => `<a class="t-name" href="${esc(mayorLink(x.slice(1)))}">${esc(x)}</a>`);
  const k = c.places.findIndex((p) => p.name === s), p = pin(c.places[k]);
  if (c.places[k].home) return `<button type="button" class="t-place" data-t="go" data-place="${k}" data-n="${p?.n ?? ''}"><i class="t-num home">${HOUSE}</i>${esc(s)}</button>`;
  return `<button type="button" class="t-place" data-t="go" data-place="${k}" data-n="${p?.n}"><i class="t-num${p?.note ? ' note' : ''}">${p?.n}</i>${esc(s)}</button>`;
}).join('');

const facesOf = (who: string[]) => who.slice(0, 3).map(face).join('') + (who.length > 3 ? `<b>+${n(who.length - 3)}</b>` : '');
const trouble = (e: unknown): string => {
  const { status, code } = e instanceof Refused ? e : { status: 0, code: '' };
  if (code === 'today') return t('That was a lot for one day. Try again tomorrow.');
  if (code === 'busy' && status === 429) return t('Comments have reached their limit for today. Try again tomorrow.');
  if (code === 'blocked') return t('This account can\'t like or comment any more.');
  if (code === 'off') return t('Comments are off for this city.');
  if (code === 'full') return t('This comment has as many replies as it can take.');
  if (code === 'invalid') return t('That can\'t be posted.');
  return why(e);
};

export function talk(d: TalkDeps) {
  let city: SharedCity | null = null, lang = '', el = document.createElement('section'), now: Talk | null = null, busy = false;
  /** what was put into the comment being written; `pointing`: "Add a place" is on */
  let picked: Place[] = [], pointing = false, moving = false;
  /** what is being written about `city`, and whether as a note: the form may be drawn anew at any time, by a sign-in or another language */
  let text = '', ticked = false, stale = false;
  /** the text that was warned about: posted as it is when "Post" is pressed again; `unplaced`: the name in it that the next place on the map is for */
  let warned = '', unplaced = '';
  /** what is being answered, and the form stands under: `under` is the comment at the top. `open`: those with all their answers shown */
  let to: { id: number; by: string; under: number } | null = null;
  const open = new Set<number>(), SHOWN = 3;
  /** a place for the comment that nobody can write yet: this is still loading, or the reader has to sign in first */
  let waiting: { place: Place; home: boolean; /** the sign-in was opened for it */ asked?: boolean } | null = null;
  /** the poll that is being written about `city`, and the option that the map's next click is for */
  let draft: Draft | null = null, spot: number | null = null;
  const all = () => [...now?.notes ?? [], ...now?.comments ?? []].flatMap((c) => [c, ...c.replies ?? []]);
  const point = (on: boolean, at: number | null = null, home = false) => {
    if (pointing === on && spot === at && moving === home) return;
    const was = pointing ? moving : null; pointing = on; spot = at; moving = home;
    el.querySelector('[data-t=place]')?.setAttribute('aria-pressed', String(on && at === null && !home));
    el.querySelector('[data-t=home]')?.setAttribute('aria-pressed', String(on && home));
    el.querySelectorAll('[data-t=spot]').forEach((b, i) => b.setAttribute('aria-pressed', String(i === at || !!draft?.options[i].place)));
    if (was !== (on ? home : null)) d.point(on, home);
  };
  /** the places of the notes and of the comments that are loaded; those less than 30 m apart are one */
  let pins: Pin[] = [], homes: Pin[] = [];
  const pinAt = (p: Place) => pins.find((q) => (p.line || q.place.line ? q.place === p : apart(q.place, p) < 30));
  const number = () => {
    pins = [];
    for (const c of all()) for (const p of placesIn(c.text, c.places ?? [])) if (!p.home && !pinAt(p)) pins.push({ n: pins.length + 1, place: p, note: !!now!.notes?.includes(c) });
    homes = [];
    for (const { id, by, ...place } of now!.homes ?? []) { const h = homes.find((q) => apart(q.place, place) < 5); if (h) h.who!.push(by); else homes.push({ n: `h${id}`, place, note: false, who: [by] }); }
    for (const h of homes) h.faces = facesOf(h.who!);
  };
  /** the pin a place in a comment leads to; a home that was left for another one has none */
  const pinOf = (c: Comment) => (p: Place) => (!p.home ? pinAt(p) : now!.homes?.some((h) => h.id === c.id) ? homes.find((h) => apart(h.place, p) < 5) : undefined);
  const written = () => placesIn(text, picked);
  const pollPins = (): Pin[] => (draft ? draft.options.map((o) => o.place) : now?.poll?.options.map((o) => (o.x === undefined ? undefined : { name: o.text, x: o.x, z: o.z! })) ?? [])
    .flatMap((place, i) => (place ? [{ n: letterOf(i), place, note: true }] : []));
  /** whoever wrote here, or shared the city: an `@` before their names stands for them */
  let names: string[] = [];
  /** a field can't colour its text, so what is named in it is shaded by a copy that lies under it */
  const shade = () => {
    const box = el.querySelector<HTMLTextAreaElement>('.t-write textarea'), under = box?.previousElementSibling as HTMLElement | null;
    if (!box || !under) return;
    under.innerHTML = cutPlaces(text, written()).map((s, i) => (i % 2 ? `<b>${MARK}${esc(s)}</b>` : people(s, names, (x) => `<b>${esc(x)}</b>`))).join('') + '\n';
    under.style.font = getComputedStyle(box).font; under.style.width = `${box.clientWidth}px`; under.scrollTop = box.scrollTop;
  };
  const showPins = () => { shade(); d.pins([...pollPins(), ...pins, ...homes, ...written().filter((p) => p.home || !pinAt(p)).map((place) => ({ n: 0, place, note: false, ...(place.home && { faces: facesOf([now?.me?.name ?? '']) }) }))]); };
  const $ = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const say = (text: string) => { $('.t-told').textContent = ''; $('.t-say').textContent = text; $('.t-which').replaceChildren(); d.resized(); };
  /** about the poll: where that is */
  const tell = (text: string) => { $('.t-told').textContent = text; d.resized(); };
  const add = (name: string, p: Place) => { picked.push({ name, x: Math.round(p.x), z: Math.round(p.z), ...(p.line && { line: p.line }), ...(p.home && { home: true }) }); };
  /** before posting: finds the places that were written by hand after a 📍, or whose name was changed. False: the writer is asked */
  const settle = (box: HTMLTextAreaElement): boolean => {
    if (text === warned) return true;
    const kept = written(), gone = picked.filter((p) => !kept.includes(p)), known = d.known().filter((p) => [...p.name].length <= 70), r = byHand(text, kept, known.map((p) => p.name));
    const ask = (why: string) => { box.value = text; warned = text; showPins(); say(why); return false; };
    if (r.text.length <= box.maxLength) text = r.text;
    picked = kept;
    for (const name of r.found) {
      const same = known.filter((p) => p.name === name).filter((p, i, a) => a.findIndex((q) => apart(p, q) < 60) === i);
      if (picked.length >= PLACES) return ask(t('A comment can name ten places at most.'));
      if (same.length === 1) { add(name, same[0]); continue; }
      unplaced = name;
      // two stations of the same name would be two buttons that say the same: those are chosen on the map
      if (new Set(same.map((p) => p.kind)).size < same.length) return ask(t('There are several places called “{name}”. Press “Add a place” to choose yours on the map, or “Post” again to post it without a pin.', { name }));
      ask(t('There are several places called “{name}”. Which one is it?', { name }));
      for (const p of same) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'pill'; b.textContent = p.kind;
        b.onclick = () => { add(name, p); unplaced = warned = ''; showPins(); $<HTMLFormElement>('.t-write form').requestSubmit(); };
        $('.t-which').append(b);
      }
      d.resized();
      return false;
    }
    if (r.lost.length === 1 && gone.length === 1) { add(r.lost[0], gone[0]); return true; } // it was given another name
    if (!r.lost.length || picked.length >= PLACES) return true;
    unplaced = r.lost[0];
    return ask(t('“{name}” isn\'t a place on this map. Press “Add a place” to show where it is, or “Post” again to post it without a pin.', { name: unplaced }));
  };

  const item = (c: Comment, hidden = false): string => `<li${hidden ? ' hidden' : ''} data-comment="${c.id}"><p class="t-by"><a class="t-who" href="${esc(mayorLink(c.by))}">${face(c.by)}<b>${esc(c.by)}</b></a>${c.host && !now!.notes?.includes(c) ? `<span class="t-host">${esc(t('Mayor'))}</span>` : ''}${c.staff ? `<span class="t-host">${esc(t('Site admin'))}</span>` : ''}<time datetime="${new Date(c.at).toISOString()}" title="${esc(new Date(c.at).toLocaleString(locale()))}">${esc(ago(c.at))}</time></p>
    <p class="t-text">${textOf(c, pinOf(c), names)}</p><p class="t-do"><button type="button" class="t-heart" data-t="like" aria-pressed="${!!c.liked}" aria-label="${esc(t('Like'))}${c.likes ? ` ${n(c.likes)}` : ''}">${HEART}<span>${c.likes ? n(c.likes) : ''}</span></button>${c.loved ? `<span class="t-loved" title="${esc(t('The mayor likes this'))}">${HEART}${esc(t('Mayor'))}</span>` : ''}${now!.on && !now!.notes?.includes(c) ? `<button type="button" class="recent-models" data-t="reply">${esc(t('Reply'))}</button>` : ''}${c.mine || now!.host ? `<button type="button" class="recent-models" data-t="delete">${esc(t('Delete'))}</button>` : ''}${c.mine ? '' : `<button type="button" class="recent-models" data-t="report">${esc(t('Report'))}</button>`}</p>${answers(c)}</li>`;
  const answers = (c: Comment) => {
    const r = c.replies ?? [], more = open.has(c.id) ? 0 : Math.max(0, r.length - SHOWN);
    return r.length ? `<ol>${r.map((x, i) => item(x, i >= r.length - more)).join('')}</ol>${more ? `<button type="button" class="recent-models t-open" data-t="open">${esc(tn(more, 'Show {n} more reply', 'Show {n} more replies'))}</button>` : ''}` : '';
  };
  /** what goes with the field is there once somebody writes */
  const unfold = (on = true) => { el.querySelector('.t-write form')?.classList.toggle('on', on); d.resized(); };
  /** the form at the top, or under the comment that is being answered. The list is drawn anew each time, the form is not */
  const home = (list?: () => void) => {
    const slot = $('.t-write'), line = $('.t-to'), box = slot.querySelector('textarea'), had = !!box && document.activeElement === box, [a, b] = [box?.selectionStart ?? 0, box?.selectionEnd ?? 0];
    // moved only when it has to be: what is being composed in it would be lost
    if (slot.previousElementSibling !== $('.t-head')) { $('.t-head').after(slot); slot.after($('.t-say'), $('.t-which')); }
    list?.();
    if (to && !all().some((c) => c.id === to!.id)) to = null;
    const li = to && box ? el.querySelector(`.t-list > [data-comment="${to.under}"]`) : null;
    if (li) li.append(slot, $('.t-say'), $('.t-which'));
    line.hidden = !li; line.querySelector('span')!.textContent = li ? t('Replying to {name}', { name: to!.by }) : '';
    slot.prepend(line);
    if (box) { const label = li ? t('Write a reply') : box.dataset.label!; box.placeholder = label; box.setAttribute('aria-label', label); }
    if (had) { box.focus({ preventScroll: true }); box.setSelectionRange(a, b); }
    return li;
  };
  const answer = (c: Comment | null) => {
    const box = el.querySelector<HTMLTextAreaElement>('.t-write textarea'), was = to && `@${to.by} `;
    if (was && text.startsWith(was)) text = text.slice(was.length);
    const under = c && now!.comments.find((x) => x === c || x.replies?.includes(c));
    to = c && under ? { id: c.id, by: c.by, under: under.id } : null;
    if (c && under && c !== under) text = `@${c.by} ${text}`;
    ticked = false; draw(); say('');
    if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(text.length, text.length); $('.t-write').scrollIntoView({ block: 'nearest' }); }
  };
  /** whoever shared the city can ask something: one poll at a time */
  const menu = () => { const b = el.querySelector<HTMLElement>('.g-more [data-t=poll]'); if (b) b.hidden = !now?.owner || !now.me?.name || !!now.poll || !!draft; };
  /** the poll, or the form for one. Drawn anew only when it is another one */
  let drawn = '';
  const drawPoll = (focus = '') => {
    if (!now) return;
    if (!now.owner || now.poll) draft = null;
    const html = draft ? draftHtml(draft, spot) : now.poll ? pollHtml(now.poll, !!now.owner, now.host) : '';
    menu();
    const key = draft && !focus ? 'draft' : html;
    if (key !== drawn) { drawn = draft ? 'draft' : html; $('.t-poll').innerHTML = html; }
    if (focus) (el.querySelector<HTMLElement>(`.t-poll ${focus}`) ?? el.querySelector<HTMLElement>(focus))?.focus({ preventScroll: true });
    showPins(); d.resized();
  };
  /** everything but what is being written: that field stays as it is */
  const draw = () => {
    if (!now) return;
    const like = $<HTMLButtonElement>('[data-t=like]');
    like.setAttribute('aria-pressed', String(now.liked)); like.querySelector('span')!.textContent = `${t('Like')}${now.likes ? ` ${n(now.likes)}` : ''}`; like.disabled = false;
    number(); names = [...new Set([city!.by, ...all().map((c) => c.by)])];
    $('.t-head').textContent = t('Comments') + (now.n ? ` (${n(now.n)})` : '');
    if (!now.me?.name) to = null;
    const kind = !now.on ? (now.owner ? 'notes' : 'off') : !now.me ? 'out' : !now.me.name ? 'nameless' : 'write', slot = $('.t-write');
    if (slot.dataset.kind !== kind) {
      slot.dataset.kind = kind; slot.after($('.t-to')); // it stays when the form goes
      const off = `<p class="t-none">${esc(t('Comments are off for this city.'))}</p>`, label = esc(kind === 'notes' ? t('Write a note') : t('Write a comment'));
      slot.innerHTML = kind === 'off' ? off
        : kind !== 'write' && kind !== 'notes' ? `<button type="button" class="pill" data-t="account">${esc(kind === 'out' ? t('Sign in to write a comment') : t('Choose a nickname to write a comment'))}</button>`
        : `${kind === 'notes' ? off : ''}<form><div class="t-field"><div class="t-shade" aria-hidden="true"></div><textarea rows="2" maxlength="500" required data-label="${label}" aria-label="${label}" placeholder="${label}"></textarea></div><label class="t-note"><input type="checkbox"${kind === 'notes' ? ' checked disabled' : ''}> ${esc(t('Put it on the map as my note'))}</label><div class="t-row"><button type="button" class="pill" data-t="place" aria-pressed="false">${PIN}${esc(t('Add a place'))}</button><button type="button" class="pill" data-t="line" aria-pressed="false">${LINE}${esc(t('Draw a line'))}</button><button type="button" class="pill" data-t="home" aria-pressed="false">${HOUSE}${esc(t('Move in'))}</button><button class="pill primary">${esc(t('Post'))}</button></div></form>`;
    }
    // another account may have signed in while the form stayed
    const note = slot.querySelector<HTMLLabelElement>('.t-note');
    if (note) {
      const box = note.querySelector('input')!;
      if (!now.owner) ticked = false;
      note.hidden = !now.owner || !!to; if (!box.disabled) box.checked = ticked;
      const field = slot.querySelector('textarea')!; if (field.value !== text) field.value = text;
      if (text) unfold();
    }
    home(() => { $('.t-list').innerHTML = now!.comments.map((c) => item(c)).join(''); });
    $('.t-notes').hidden = !now.notes?.length; $('.t-notes ol').innerHTML = (now.notes ?? []).map((c) => item(c)).join('');
    $('.t-first').hidden = !now.on || !!now.comments.length;
    $('[data-t=more]').hidden = now.more === null;
    drawPoll(); d.counted(city!.id, now.likes, now.n, !!now.owner, now.poll?.question ?? null);
    if (waiting) about(waiting.place, waiting.home, waiting.asked);
  };
  /** one request at a time; an answer for a city that isn't shown any more is dropped */
  const during = async (f: (id: string, here: () => boolean) => Promise<void>, tells = say) => {
    if (busy || !city) return;
    const mine = el, here = () => mine === el; busy = true; mine.setAttribute('aria-busy', 'true'); say('');
    try { await f(city.id, here); } catch (e) { if (here()) tells(trouble(e)); } finally { if (here()) busy = false; mine.removeAttribute('aria-busy'); }
  };
  const load = () => during(async (id, here) => {
    $('[data-t=again]').hidden = true;
    try { const r = await ask<Talk>(`talk/${id}`); if (!here()) return; now = r; draw(); d.photos(id, r.photos ?? [], !!r.owner, !!r.adds); if (r.me) d.signed(); } catch (e) { if (here()) { $('[data-t=again]').hidden = !!now; } throw e; }
    await seek(id, here);
  });

  /** a notification was opened, or somebody's home: its comment may be some pages down */
  const seek = async (id: string, here: () => boolean, want = d.wanted()) => {
    const top = () => [...now!.notes ?? [], ...now!.comments].find((c) => c.id === want || c.replies?.some((r) => r.id === want));
    if (!want) return;
    // the server takes 60 requests a minute
    for (let i = 0; i < 40 && !top() && now!.more !== null; i++) {
      const r = await ask<Talk>(`talk/${id}/${now!.more}`);
      if (!here()) return;
      now = { ...r, notes: now!.notes, comments: [...now!.comments, ...r.comments] };
    }
    const c = top();
    if (c) open.add(c.id);
    draw();
    const li = el.querySelector<HTMLElement>(`[data-comment="${want}"]`);
    if (li) { li.classList.add('on'); d.bring(li); } else say(now!.more === null ? t('That comment isn\'t there any more.') : t('That comment is further down. Press “Show more” to go on.'));
  };

  /** a vote, or a poll that was put there or taken away. When it is another one by now, that is shown */
  const onPoll = (f: (id: string) => Promise<Poll | undefined>, focus: () => string) => during(async (id, here) => {
    let poll: Poll | undefined, gone = false;
    try { poll = await f(id); } catch (e) {
      if (!(e instanceof Refused && (e.status === 404 || e.code === 'full'))) throw e;
      gone = true; poll = (await ask<Talk>(`talk/${id}`)).poll;
    }
    if (city?.id === id && !gone) draft = null;
    if (!here()) return;
    now = { ...now!, poll }; draw(); drawPoll(focus());
    if (gone) tell(t('This poll has changed. Take another look.'));
  }, tell);
  /** the place that was clicked on the map, put where the caret is */
  const put = (p: Place, live = moving) => {
    const o = spot === null ? undefined : draft?.options[spot];
    if (o) {
      const at = spot; o.place = { name: p.name, x: Math.round(p.x), z: Math.round(p.z) };
      if (!o.text) o.text = p.name === t('Pin') ? '' : [...p.name].slice(0, 60).join('');
      point(false); drawPoll(`input[data-o="${at}"]`);
      return;
    }
    const box = el.querySelector('textarea');
    if (!box || box.readOnly) return;
    picked = written();
    const old = live ? picked.find((q) => q.home) : undefined;
    if (old) { // one home in a comment: the other one takes its place
      let i = 0;
      for (const [k, s] of cutPlaces(text, picked).entries()) { if (k % 2 && s === old.name) break; i += s.length + (k % 2 ? MARK.length : 0); }
      picked = picked.filter((q) => q !== old); box.setSelectionRange(i, i + MARK.length + old.name.length);
    }
    if (!live && unplaced && picked.length < PLACES && placesIn(text, [...picked, { name: unplaced }]).length > picked.length) { // it was asked for
      add(unplaced, p); unplaced = warned = ''; point(false); say(''); showPins(); box.focus({ preventScroll: true });
      return;
    }
    // another one of the same name gets a number; no two lines are the same one, and a home is that very building
    const near = (q: Place) => !p.line && !q.line && apart(q, p) < (live ? 2 : 60), base = [...p.name.replace(/\s+/g, ' ').trim()].slice(0, 70).join('');
    let name = base, i = 1;
    for (let q; (q = picked.find((x) => x.name === name)) && !near(q);) name = `${base} (${++i})`;
    point(false);
    const say1 = live && !text.trim() ? ` ${t('I want to live here!')}` : '';
    const at = box.selectionStart, end = box.selectionEnd, more = (at && !/\s/.test(box.value[at - 1]) ? ' ' : '') + MARK + name + say1, fresh = !picked.some((q) => q.name === name);
    // setRangeText doesn't mind maxlength, the server does
    const full = fresh && picked.length >= PLACES ? t('A comment can name ten places at most.') : box.value.length - (end - at) + more.length > box.maxLength ? t('The comment is too long for another place.') : '';
    say(full);
    if (full) return;
    if (fresh) add(name, { ...p, home: undefined });
    if (live) picked.find((q) => q.name === name)!.home = true;
    box.setRangeText(more, at, end, 'end'); text = box.value; showPins();
    box.focus({ preventScroll: true }); unfold();
    if (say1) box.setSelectionRange(text.length - say1.length + 1, text.length); // to be written over with a reason
  };
  /** a place whose panel is open, put after what is already written */
  const about = (place: Place, home: boolean, asked = false) => {
    const box = el.querySelector<HTMLTextAreaElement>('.t-write textarea');
    waiting = box || (now && !now.on && !now.owner) ? null : { place, home, asked: asked || !!now };
    if (waiting && now && !asked) d.signIn();
    if (!box) return;
    point(false); d.draw(null); unplaced = '';
    box.setSelectionRange(text.length, text.length);
    const there = written().find((q) => !q.line && apart(q, place) < 2);
    if (!there) put(place, home);
    else { // it is named already
      if (home) { for (const q of picked) delete q.home; there.home = true; }
      showPins(); unfold(); box.focus({ preventScroll: true });
    }
    d.bring(el.querySelector<HTMLElement>('.t-write')!);
  };
  const sketch = () => {
    const b = el.querySelector('[data-t=line]'), on = b?.getAttribute('aria-pressed') === 'true';
    point(false); d.draw(null);
    if (on) return;
    if (written().length >= PLACES) { say(t('A comment can name ten places at most.')); return; }
    b?.setAttribute('aria-pressed', 'true');
    d.draw((line) => {
      el.querySelector('[data-t=line]')?.setAttribute('aria-pressed', 'false');
      // its pin stands at the corner in the middle
      if (line) { const [x, z] = line[line.length >> 1]; unplaced = ''; put({ name: t('Drawn line'), x, z, line }); }
    });
  };
  const make = () => {
    point(false); d.draw(null); drawn = ''; pins = []; homes = []; d.pins([]);
    el = document.createElement('section'); el.className = 'g-talk'; now = null; busy = false; lang = locale();
    el.innerHTML = `<div class="t-acts"><button type="button" class="pill t-like" data-t="like" aria-pressed="false" disabled>${HEART}<span>${esc(t('Like'))}</span></button><span class="t-more"></span></div>
      <div class="t-poll"></div><p class="t-told" role="status"></p>
      <div class="t-notes" hidden><h3>${esc(t('Notes from the mayor'))}</h3><ol></ol></div>
      <h3 class="t-head">${esc(t('Comments'))}</h3><div class="t-write"></div><p class="t-to" hidden><span></span> <button type="button" class="recent-models" data-t="cancel">${esc(t('Cancel'))}</button></p><p class="t-say" role="status"></p><div class="t-which"></div><button type="button" class="pill" data-t="again" hidden>${esc(t('Try again'))}</button>
      <p class="t-none t-first" hidden>${esc(t('No comments yet.'))}</p><ol class="t-list"></ol><button type="button" class="pill" data-t="more" hidden>${esc(t('Show more'))}</button>`;
    el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-t]'), c = all().find((x) => String(x.id) === b?.closest<HTMLElement>('[data-comment]')?.dataset.comment);
      // "Delete" asks once more, on the button itself
      for (const x of el.querySelectorAll<HTMLElement>('[data-sure]')) if (x !== b) { delete x.dataset.sure; x.textContent = t('Delete'); }
      if (!b) return;
      const option = +(b.dataset.o ?? -1);
      if (b.dataset.t === 'again') void load();
      else if (b.dataset.t === 'poll') { draft = newDraft(); drawPoll('[data-q]'); }
      else if (b.dataset.t === 'unwrite') { point(false); draft = null; tell(''); drawPoll('.g-more summary'); }
      else if (b.dataset.t === 'option' && draft) { draft.options.push({ text: '' }); drawPoll(`input[data-o="${draft.options.length - 1}"]`); }
      // pressed again: no place after all
      else if (b.dataset.t === 'spot' && draft) { const o = draft.options[option], on = !o.place && spot !== option; delete o.place; point(on, on ? option : null); drawPoll(`[data-t=spot][data-o="${option}"]`); }
      else if (b.dataset.t === 'see') { const o = now!.poll!.options[option]; d.go({ name: o.text, x: o.x!, z: o.z! }, letterOf(option)); }
      else if (b.dataset.t === 'vote') { const poll = now!.poll!.id; if (!now!.me?.name) d.signIn(); else if (option !== now!.poll!.mine) void onPoll(async (id) => (await ask<{ poll: Poll }>('vote', { id, poll, option })).poll, () => `[data-t=vote][data-o="${option}"]`); }
      else if (b.dataset.t === 'unpoll' && !b.dataset.sure) { b.dataset.sure = '1'; b.textContent = t('Really delete?'); }
      else if (b.dataset.t === 'unpoll') void onPoll(async (id) => { await ask('unpoll', { id }); return undefined; }, () => '.g-more summary');
      else if (b.dataset.t === 'account' || (b.dataset.t === 'like' && !now?.me?.name)) d.signIn();
      else if (b.dataset.t === 'like' && c) void during(async (_, here) => {
        const was = { likes: c.likes ?? 0, liked: !!c.liked, loved: c.loved }, on = !was.liked, focus = () => el.querySelector<HTMLElement>(`[data-comment="${c.id}"] > .t-do > .t-heart`)?.focus({ preventScroll: true });
        Object.assign(c, { liked: on, likes: was.likes + (on ? 1 : -1), loved: now!.owner && !c.host ? on : was.loved }); draw(); focus();
        try { await ask('like', { comment: c.id, on }); } catch (err) { if (here()) { Object.assign(c, was); draw(); focus(); } throw err; }
      });
      else if (b.dataset.t === 'reply' && c) { if (now!.me?.name) answer(c); else d.signIn(); }
      else if (b.dataset.t === 'cancel') answer(null);
      else if (b.dataset.t === 'open' && c) { const at = SHOWN; open.add(c.id); draw(); el.querySelectorAll<HTMLElement>(`[data-comment="${c.id}"] > ol > li`)[at]?.querySelector<HTMLElement>('button')?.focus(); }
      else if (b.dataset.t === 'like') void during(async (id, here) => {
        const was = now!, on = !was.liked;
        now = { ...was, liked: on, likes: was.likes + (on ? 1 : -1) }; draw(); // at once; taken back when it doesn't work
        try { await ask('like', { id, on }); } catch (err) { if (here()) { now = was; draw(); } throw err; }
      });
      else if (b.dataset.t === 'more') void during(async (id, here) => {
        const at = now!.comments.length, r = await ask<Talk>(`talk/${id}/${now!.more}`);
        if (here()) { now = { ...r, notes: now!.notes, comments: [...now!.comments, ...r.comments] }; draw(); $('.t-list').children[at]?.querySelector('button')?.focus(); }
      });
      else if (b.dataset.t === 'place') { d.draw(null); point(!pointing || moving); }
      else if (b.dataset.t === 'home') { d.draw(null); point(!moving, null, !moving); }
      else if (b.dataset.t === 'line') sketch();
      else if (b.dataset.t === 'go' && c) d.go(c.places[+b.dataset.place!], b.dataset.n!);
      else if (b.dataset.t === 'report' && c) d.report(c);
      else if (b.dataset.t === 'delete' && c && !b.dataset.sure) { b.dataset.sure = '1'; b.textContent = t('Really delete?'); }
      else if (b.dataset.t === 'delete' && c) void during(async (_, here) => {
        // deleted elsewhere meanwhile: gone is gone
        await ask('delete', { comment: c.id }).catch((e) => { if (!(e instanceof Refused && e.status === 404)) throw e; });
        // whoever moved out may have an earlier home
        const homes = (await ask<Talk>(`talk/${city!.id}`).catch(() => null))?.homes;
        if (here()) { const note = now!.notes?.includes(c); const left = [c, ...c.replies ?? []].map((x) => x.id); now = { ...now!, homes: homes ?? now!.homes?.filter((h) => !left.includes(h.id)), n: now!.n - (note ? 0 : left.length), notes: now!.notes?.filter((x) => x !== c), comments: now!.comments.filter((x) => x !== c).map((x) => ({ ...x, replies: x.replies?.filter((r) => r !== c) })) }; draw(); say(t('Deleted')); }
      });
    });
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      if ((e.target as HTMLElement).closest('.t-poll')) {
        const { question, options } = draft!, sent = { question, options: options.map(({ text, place }) => ({ text, ...(place && { x: place.x, z: place.z }) })) };
        point(false);
        if (new Set(options.map((o) => o.text.trim())).size < options.length) tell(t('Two options are the same.'));
        else void onPoll(async (id) => (await ask<{ poll: Poll }>('poll', { id, ...sent })).poll, () => '');
        return;
      }
      const box = $<HTMLTextAreaElement>('textarea'), send = $<HTMLButtonElement>('.t-write .primary');
      const asNote = el.querySelector<HTMLInputElement>('.t-note input'), note = !!asNote?.checked;
      if (!box.value.trim() || send.disabled) return;
      if (!settle(box)) return;
      if (note && !written().length) { say(t('Add the place it is about first.')); return; }
      if (note && now!.notes!.length >= NOTES) { say(t('A city can have 30 notes at most.')); return; }
      point(false);
      const mine = el;
      send.disabled = box.readOnly = true;
      // a like or a vote may still be on its way
      const turn = async () => { while (busy && mine === el) await new Promise((r) => setTimeout(r, 50)); };
      void turn().then(() => mine !== el ? undefined : during(async (id, here) => {
        const sent = text, at = to;
        send.disabled = box.readOnly = true; // what is typed meanwhile would be cleared with it
        try {
          await ask('say', { id, text: sent, places: written(), note, ...(at && { to: at.id }) });
          // a form drawn anew meanwhile can be written in: what isn't what was sent stays
          if (city?.id === id && text === sent) { text = ''; ticked = false; picked = []; warned = unplaced = ''; to = null; }
          if (!text && here()) unfold(false);
          if (here()) draw(); else if (city?.id === id && now) draw(); // the language was changed meanwhile
          // of an answer only its own comment is read anew, so that everything stays where it is
          const r = await ask<Talk>(at ? `talk/${id}/${at.under + 1}` : `talk/${id}`).catch(() => null);
          if (!here()) return;
          if (r && at) { open.add(at.under); now = { ...now!, n: r.n, homes: r.homes, comments: now!.comments.flatMap((x) => (x.id !== at.under ? [x] : r.comments[0]?.id === x.id ? [r.comments[0]] : [])) }; draw(); el.querySelector(`[data-comment="${at.under}"] > ol > li:last-child`)?.scrollIntoView({ block: 'nearest' }); }
          else if (r) { now = r; draw(); } else { say(t('Posted. It will be here once the comments load again.')); $('[data-t=again]').hidden = false; }
          if (!note) void import('./account').then((a) => a.offerRing($('.t-write')));
        } finally { send.disabled = box.readOnly = false; }
      }));
    });
    el.addEventListener('input', (e) => {
      const field = e.target as HTMLInputElement | HTMLTextAreaElement;
      if (field.closest('.t-poll')) { if (field.dataset.o) draft!.options[+field.dataset.o].text = field.value; else draft!.question = field.value; return; }
      if (field.type === 'checkbox') { ticked = (field as HTMLInputElement).checked; return; }
      text = field.value; unfold(); if (picked.length) showPins(); else shade();
    });
    el.addEventListener('scroll', (e) => { if ((e.target as HTMLElement).matches?.('.t-write textarea')) shade(); }, true);
    el.addEventListener('focusin', (e) => { if ((e.target as HTMLElement).matches('.t-write textarea')) unfold(); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && (e.target as HTMLElement).matches('textarea')) { e.preventDefault(); $<HTMLFormElement>('.t-write form').requestSubmit(); }
    });
  };
  return {
    /** puts them into the panel. The same city keeps what is there, also a comment half written */
    mount(host: HTMLElement, c: SharedCity) {
      const same = city?.id === c.id && lang === locale() && !stale;
      if (city && city.id !== c.id) waiting = null;
      if (city?.id !== c.id) { picked = []; text = ''; ticked = false; warned = unplaced = ''; to = null; open.clear(); draft = null; }
      city = c; stale = false;
      if (!same) { make(); void load(); }
      // the panel's own buttons go into one row with "Like"; until this is loaded they stand alone
      const acts = host.querySelector(':scope > .p-actions');
      if (acts) { $('.t-more').replaceChildren(...acts.children); acts.remove(); menu(); }
      host.append(el); if (same) showPins(); d.resized();
    },
    /** reads them anew: somebody signed in or out, has another nickname, or deleted something elsewhere */
    again() { if (city && el.isConnected) void load(); else stale = true; },
    pointing: () => pointing,
    /** "Move in" is on: only a building will do */
    moving: () => moving,
    /** the caret is in the comment */
    typing: () => document.activeElement === el.querySelector('textarea'),
    begun: () => !!text.trim(),
    /** comments aren't switched off here; true until that is known */
    open: () => !now || now.on || !!now.owner,
    /** "Comment" or "Move in" in the panel of a place */
    about: (place: Place, home: boolean) => about(place, home),
    stop: () => { point(false); d.draw(null); },
    /** marks the comments that name this pin's place; the first of them */
    find(n: number | string): HTMLElement | null {
      const named = [...el.querySelectorAll<HTMLElement>(`[data-n="${n}"]`)].map((x) => x.closest('li')!);
      for (const li of el.querySelectorAll('li')) { li.classList.toggle('on', named.includes(li)); if (named.includes(li)) li.hidden = false; }
      if (!named.length && String(n)[0] === 'h') void during((id, here) => seek(id, here, +String(n).slice(1))); // not loaded yet
      return named[0] ?? null;
    },
    put,
  };
}
