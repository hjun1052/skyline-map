// Likes and comments under a shared city, in the panel beside its map (gallery.ts). The server is worker/city.ts (/city/talk).
// Anyone reads them; liking and writing need an account. Loaded only in a build with VITE_ACCOUNTS=1.
import { locale, t } from './i18n';
import { HEART } from './gallery';
import { byHand, cutPlaces, MARK, placesIn } from './places';
import { ask, Refused, why, type SharedCity } from './share-ui';

/** a place on the map that a comment names, as 📍 and its name; x and z in the game's metres */
export interface Place { name: string; x: number; z: number }
export interface Comment { id: number; by: string; text: string; places: Place[]; at: number; mine: boolean; host: boolean; staff?: boolean }
/** `notes`: from whoever shared the city, for its map; `owner`: the reader did; `host`: may delete, also as whoever runs the site */
interface Talk { on: boolean; likes: number; liked: boolean; n: number; notes?: Comment[]; comments: Comment[]; more: number | null; me: { name: string | null } | null; host: boolean; owner?: boolean }
/** a place on the map with its number, the same as in the text; 0: in what is being written */
export interface Pin { n: number; place: Place; note: boolean }
export interface TalkDeps {
  /** the sign-in dialog, also for choosing a nickname; `again` is called afterwards */
  signIn: (city: string) => void;
  report: (c: Comment) => void;
  /** the numbers under a city, for the list, and whether the reader shared it */
  counted: (city: string, likes: number, comments: number, own: boolean) => void;
  /** a place in a comment was pressed; `n`: its pin's number */
  go: (p: Place, n: number) => void;
  /** all pins there are to show */
  pins: (list: Pin[]) => void;
  /** "Add a place": the map's next click goes to `put`, or no longer */
  point: (on: boolean) => void;
  /** everything on the map that has a name, and what it is */
  known: () => (Place & { kind: string })[];
  /** the panel has another height now */
  resized: () => void;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const n = (v: number) => v.toLocaleString(locale());
const PLACES = 10, NOTES = 30; // as TALK in worker/talk-core.ts
const apart = (a: Place, b: Place) => Math.hypot(a.x - b.x, a.z - b.z);
const PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.5S5 14.6 5 9.5a7 7 0 0 1 14 0c0 5.1-7 12-7 12z"/><circle cx="12" cy="9.5" r="2.3"/></svg>';
/** the text, its places as buttons with the number of their pin */
const textOf = (c: Comment, pin: (p: Place) => Pin | undefined) => cutPlaces(c.text, c.places ?? []).map((s, i) => {
  if (!(i % 2)) return esc(s);
  const k = c.places.findIndex((p) => p.name === s), p = pin(c.places[k]);
  return `<button type="button" class="t-place" data-t="go" data-place="${k}" data-n="${p?.n}"><i class="t-num${p?.note ? ' note' : ''}">${p?.n}</i>${esc(s)}</button>`;
}).join('');

const trouble = (e: unknown): string => {
  const { status, code } = e instanceof Refused ? e : { status: 0, code: '' };
  if (code === 'today') return t('You have written a lot today. Try again tomorrow.');
  if (code === 'busy' && status === 429) return t('Comments have reached their limit for today. Try again tomorrow.');
  if (code === 'blocked') return t('This account can\'t like or comment any more.');
  if (code === 'off') return t('Comments are off for this city.');
  if (code === 'invalid') return t('That can\'t be posted.');
  return why(e);
};

export function talk(d: TalkDeps) {
  let city: SharedCity | null = null, lang = '', el = document.createElement('section'), now: Talk | null = null, busy = false;
  /** what was put into the comment being written; `pointing`: "Add a place" is on */
  let picked: Place[] = [], pointing = false;
  /** what is being written about `city`, and whether as a note: the form may be drawn anew at any time, by a sign-in or another language */
  let text = '', ticked = false, stale = false;
  /** the text that was warned about: posted as it is when "Post" is pressed again; `unplaced`: the name in it that the next place on the map is for */
  let warned = '', unplaced = '';
  const point = (on: boolean) => { if (pointing === on) return; pointing = on; el.querySelector('[data-t=place]')?.setAttribute('aria-pressed', String(on)); d.point(on); };
  /** the places of the notes and of the comments that are loaded; those less than 30 m apart are one */
  let pins: Pin[] = [];
  const pinAt = (p: Place) => pins.find((q) => apart(q.place, p) < 30);
  const number = () => {
    pins = [];
    for (const list of [now?.notes ?? [], now?.comments ?? []]) for (const c of list) for (const p of placesIn(c.text, c.places ?? [])) if (!pinAt(p)) pins.push({ n: pins.length + 1, place: p, note: list === now?.notes });
  };
  const written = () => placesIn(text, picked);
  const showPins = () => d.pins([...pins, ...written().filter((p) => !pinAt(p)).map((place) => ({ n: 0, place, note: false }))]);
  const $ = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const say = (text: string) => { $('.t-say').textContent = text; $('.t-which').replaceChildren(); d.resized(); };
  const add = (name: string, p: Place) => { picked.push({ name, x: Math.round(p.x), z: Math.round(p.z) }); };
  /** before posting: finds the places that were written by hand after a 📍, or whose name was changed. False: the writer is asked */
  const settle = (box: HTMLTextAreaElement): boolean => {
    if (text === warned) return true;
    const kept = written(), gone = picked.filter((p) => !kept.includes(p)), known = d.known().filter((p) => [...p.name].length <= 70), r = byHand(text, kept, known.map((p) => p.name));
    const ask = (why: string) => { box.value = text; warned = text; showPins(); say(why); return false; };
    if (r.text.length <= box.maxLength) text = r.text;
    picked = kept;
    for (const name of r.found) {
      const all = known.filter((p) => p.name === name).filter((p, i, a) => a.findIndex((q) => apart(p, q) < 60) === i);
      if (picked.length >= PLACES) return ask(t('A comment can name ten places at most.'));
      if (all.length === 1) { add(name, all[0]); continue; }
      unplaced = name;
      // two stations of the same name would be two buttons that say the same: those are chosen on the map
      if (new Set(all.map((p) => p.kind)).size < all.length) return ask(t('There are several places called “{name}”. Press “Add a place” to choose yours on the map, or “Post” again to post it without a pin.', { name }));
      ask(t('There are several places called “{name}”. Which one is it?', { name }));
      for (const p of all) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'pill'; b.textContent = p.kind;
        b.onclick = () => { add(name, p); unplaced = warned = ''; showPins(); $<HTMLFormElement>('form').requestSubmit(); };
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

  const item = (c: Comment) => `<li data-comment="${c.id}"><p class="t-by"><b>${esc(c.by)}</b>${c.host && !now!.notes?.includes(c) ? `<span class="t-host">${esc(t('Mayor'))}</span>` : ''}${c.staff ? `<span class="t-host">${esc(t('Site admin'))}</span>` : ''}<time datetime="${new Date(c.at).toISOString()}" title="${esc(new Date(c.at).toLocaleString(locale()))}">${esc(new Date(c.at).toLocaleDateString(locale(), { dateStyle: 'medium' }))}</time></p>
    <p class="t-text">${textOf(c, pinAt)}</p><p class="t-do">${c.mine || now!.host ? `<button type="button" class="recent-models" data-t="delete">${esc(t('Delete'))}</button>` : ''}${c.mine ? '' : `<button type="button" class="recent-models" data-t="report">${esc(t('Report'))}</button>`}</p></li>`;
  /** everything but what is being written: that field stays as it is */
  const draw = () => {
    if (!now) return;
    const like = $<HTMLButtonElement>('[data-t=like]');
    like.setAttribute('aria-pressed', String(now.liked)); like.querySelector('span')!.textContent = `${t('Like')}${now.likes ? ` ${n(now.likes)}` : ''}`; like.disabled = false;
    number();
    $('.t-head').textContent = t('Comments') + (now.n ? ` (${n(now.n)})` : '');
    const kind = !now.on ? (now.owner ? 'notes' : 'off') : !now.me ? 'out' : !now.me.name ? 'nameless' : 'write', slot = $('.t-write');
    if (slot.dataset.kind !== kind) {
      slot.dataset.kind = kind;
      const off = `<p class="t-none">${esc(t('Comments are off for this city.'))}</p>`, label = esc(kind === 'notes' ? t('Write a note') : t('Write a comment'));
      slot.innerHTML = kind === 'off' ? off
        : kind !== 'write' && kind !== 'notes' ? `<button type="button" class="pill" data-t="account">${esc(kind === 'out' ? t('Sign in to write a comment') : t('Choose a nickname to write a comment'))}</button>`
        : `${kind === 'notes' ? off : ''}<form><textarea rows="2" maxlength="500" required aria-label="${label}" placeholder="${label}"></textarea><label class="t-note"><input type="checkbox"${kind === 'notes' ? ' checked disabled' : ''}> ${esc(t('Put it on the map as my note'))}</label><div class="t-row"><button type="button" class="pill" data-t="place" aria-pressed="false">${PIN}${esc(t('Add a place'))}</button><button class="pill primary">${esc(t('Post'))}</button></div></form>`;
    }
    // another account may have signed in while the form stayed
    const note = slot.querySelector<HTMLLabelElement>('.t-note');
    if (note) {
      const box = note.querySelector('input')!;
      if (!now.owner) ticked = false;
      note.hidden = !now.owner; if (!box.disabled) box.checked = ticked;
      const field = slot.querySelector('textarea')!; if (field.value !== text) field.value = text;
    }
    $('.t-list').innerHTML = now.comments.map(item).join('');
    $('.t-notes').hidden = !now.notes?.length; $('.t-notes ol').innerHTML = (now.notes ?? []).map(item).join('');
    $('.t-first').hidden = !now.on || !!now.comments.length;
    $('[data-t=more]').hidden = now.more === null;
    showPins(); d.counted(city!.id, now.likes, now.n, !!now.owner); d.resized();
  };
  /** one request at a time; an answer for a city that isn't shown any more is dropped */
  const during = async (f: (id: string, here: () => boolean) => Promise<void>) => {
    if (busy || !city) return;
    const mine = el, here = () => mine === el; busy = true; mine.setAttribute('aria-busy', 'true'); say('');
    try { await f(city.id, here); } catch (e) { if (here()) say(trouble(e)); } finally { if (here()) busy = false; mine.removeAttribute('aria-busy'); }
  };
  const load = () => during(async (id, here) => {
    $('[data-t=again]').hidden = true;
    try { const r = await ask<Talk>(`talk/${id}`); if (here()) { now = r; draw(); } } catch (e) { if (here()) { $('[data-t=again]').hidden = !!now; } throw e; }
  });

  const make = () => {
    point(false); pins = []; d.pins([]);
    el = document.createElement('section'); el.className = 'g-talk'; now = null; busy = false; lang = locale();
    el.innerHTML = `<div class="t-acts"><button type="button" class="pill t-like" data-t="like" aria-pressed="false" disabled>${HEART}<span>${esc(t('Like'))}</span></button><span class="t-more"></span></div>
      <div class="t-notes" hidden><h3>${esc(t('Notes from the mayor'))}</h3><ol></ol></div>
      <h3 class="t-head">${esc(t('Comments'))}</h3><div class="t-write"></div><p class="t-say" role="status"></p><div class="t-which"></div><button type="button" class="pill" data-t="again" hidden>${esc(t('Try again'))}</button>
      <p class="t-none t-first" hidden>${esc(t('No comments yet.'))}</p><ol class="t-list"></ol><button type="button" class="pill" data-t="more" hidden>${esc(t('Show more'))}</button>`;
    el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-t]'), c = [...now?.notes ?? [], ...now?.comments ?? []].find((x) => String(x.id) === b?.closest<HTMLElement>('[data-comment]')?.dataset.comment);
      // "Delete" asks once more, on the button itself
      for (const x of el.querySelectorAll<HTMLElement>('[data-sure]')) if (x !== b) { delete x.dataset.sure; x.textContent = t('Delete'); }
      if (!b) return;
      if (b.dataset.t === 'again') void load();
      else if (b.dataset.t === 'account' || (b.dataset.t === 'like' && !now?.me)) d.signIn(city!.id);
      else if (b.dataset.t === 'like') void during(async (id, here) => {
        const was = now!, on = !was.liked;
        now = { ...was, liked: on, likes: was.likes + (on ? 1 : -1) }; draw(); // at once; taken back when it doesn't work
        try { await ask('like', { id, on }); } catch (err) { if (here()) { now = was; draw(); } throw err; }
      });
      else if (b.dataset.t === 'more') void during(async (id, here) => {
        const at = now!.comments.length, r = await ask<Talk>(`talk/${id}/${now!.more}`);
        if (here()) { now = { ...r, notes: now!.notes, comments: [...now!.comments, ...r.comments] }; draw(); $('.t-list').children[at]?.querySelector('button')?.focus(); }
      });
      else if (b.dataset.t === 'place') point(!pointing);
      else if (b.dataset.t === 'go' && c) d.go(c.places[+b.dataset.place!], +b.dataset.n!);
      else if (b.dataset.t === 'report' && c) d.report(c);
      else if (b.dataset.t === 'delete' && c && !b.dataset.sure) { b.dataset.sure = '1'; b.textContent = t('Really delete?'); }
      else if (b.dataset.t === 'delete' && c) void during(async (_, here) => {
        // deleted elsewhere meanwhile: gone is gone
        await ask('delete', { comment: c.id }).catch((e) => { if (!(e instanceof Refused && e.status === 404)) throw e; });
        if (here()) { const rest = now!.comments.filter((x) => x !== c); now = { ...now!, n: now!.n - (now!.comments.length - rest.length), notes: now!.notes?.filter((x) => x !== c), comments: rest }; draw(); say(t('Deleted')); }
      });
    });
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      const box = $<HTMLTextAreaElement>('textarea'), send = $<HTMLButtonElement>('form .primary');
      const asNote = el.querySelector<HTMLInputElement>('.t-note input'), note = !!asNote?.checked;
      if (!box.value.trim()) return;
      if (!settle(box)) return;
      if (note && !written().length) { say(t('Add the place it is about first.')); return; }
      if (note && now!.notes!.length >= NOTES) { say(t('A city can have 30 notes at most.')); return; }
      point(false);
      void during(async (id, here) => {
        const sent = text;
        send.disabled = box.readOnly = true; // what is typed meanwhile would be cleared with it
        try {
          await ask('say', { id, text: sent, places: written(), note });
          // a form drawn anew meanwhile can be written in: what isn't what was sent stays
          if (city?.id === id && text === sent) { text = ''; ticked = false; picked = []; warned = unplaced = ''; }
          if (here()) draw(); else if (city?.id === id && now) draw(); // the language was changed meanwhile
          const r = await ask<Talk>(`talk/${id}`).catch(() => null);
          if (!here()) return;
          if (r) { now = r; draw(); } else { say(t('Posted. It will be here once the comments load again.')); $('[data-t=again]').hidden = false; }
        } finally { send.disabled = box.readOnly = false; }
      });
    });
    el.addEventListener('input', (e) => {
      const field = e.target as HTMLInputElement | HTMLTextAreaElement;
      if (field.type === 'checkbox') { ticked = (field as HTMLInputElement).checked; return; }
      text = field.value; if (picked.length) showPins();
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && (e.target as HTMLElement).matches('textarea')) { e.preventDefault(); $<HTMLFormElement>('form').requestSubmit(); }
    });
  };
  return {
    /** puts them into the panel. The same city keeps what is there, also a comment half written */
    mount(host: HTMLElement, c: SharedCity) {
      const same = city?.id === c.id && lang === locale() && !stale;
      if (city?.id !== c.id) { picked = []; text = ''; ticked = false; warned = unplaced = ''; }
      city = c; stale = false;
      if (!same) { make(); void load(); }
      // the panel's own buttons go into one row with "Like"; until this is loaded they stand alone
      const acts = host.querySelector(':scope > .p-actions');
      if (acts) { $('.t-more').replaceChildren(...acts.children); acts.remove(); }
      host.append(el); if (same) showPins(); d.resized();
    },
    /** reads them anew: somebody signed in or out, has another nickname, or deleted something elsewhere */
    again() { if (city && el.isConnected) void load(); else stale = true; },
    pointing: () => pointing,
    /** the caret is in the comment */
    typing: () => document.activeElement === el.querySelector('textarea'),
    begun: () => !!text.trim(),
    stop: () => point(false),
    /** marks the comments that name this pin's place; the first of them */
    find(n: number): HTMLElement | null {
      const all = [...el.querySelectorAll<HTMLElement>('li')].filter((li) => li.querySelector(`[data-n="${n}"]`));
      for (const li of el.querySelectorAll('li')) li.classList.toggle('on', all.includes(li));
      return all[0] ?? null;
    },
    /** the place that was clicked on the map, put where the caret is */
    put(p: Place) {
      const box = el.querySelector('textarea');
      if (!box || box.readOnly) return;
      picked = written();
      if (unplaced && picked.length < PLACES && placesIn(text, [...picked, { name: unplaced }]).length > picked.length) { // it was asked for
        add(unplaced, p); unplaced = warned = ''; point(false); say(''); showPins(); box.focus({ preventScroll: true });
        return;
      }
      // another one of the same name gets a number
      const near = (q: Place) => apart(q, p) < 60, base = [...p.name.replace(/\s+/g, ' ').trim()].slice(0, 70).join('');
      let name = base, i = 1;
      for (let q; (q = picked.find((x) => x.name === name)) && !near(q);) name = `${base} (${++i})`;
      point(false);
      const at = box.selectionStart, end = box.selectionEnd, more = (at && !/\s/.test(box.value[at - 1]) ? ' ' : '') + MARK + name, fresh = !picked.some((q) => q.name === name);
      // setRangeText doesn't mind maxlength, the server does
      const full = fresh && picked.length >= PLACES ? t('A comment can name ten places at most.') : box.value.length - (end - at) + more.length > box.maxLength ? t('The comment is too long for another place.') : '';
      say(full);
      if (full) return;
      if (fresh) add(name, p);
      box.setRangeText(more, at, end, 'end'); text = box.value; showPins();
      box.focus({ preventScroll: true });
    },
  };
}
