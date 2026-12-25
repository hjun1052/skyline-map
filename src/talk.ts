// Likes and comments under a shared city, in the panel beside its map (gallery.ts). The server is worker/city.ts (/city/talk).
// Anyone reads them; liking and writing need an account. Loaded only in a build with VITE_ACCOUNTS=1.
import { locale, t } from './i18n';
import { HEART } from './gallery';
import { ask, Refused, why, type SharedCity } from './share-ui';

export interface Comment { id: number; by: string; text: string; at: number; mine: boolean; host: boolean }
interface Talk { on: boolean; likes: number; liked: boolean; n: number; comments: Comment[]; more: number | null; me: { name: string | null } | null; host: boolean }
export interface TalkDeps {
  /** the sign-in dialog, also for choosing a nickname; `again` is called afterwards */
  signIn: (city: string) => void;
  report: (c: Comment) => void;
  /** the numbers under a city, for the list */
  counted: (city: string, likes: number, comments: number) => void;
  /** the panel has another height now */
  resized: () => void;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const n = (v: number) => v.toLocaleString(locale());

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
  const $ = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const say = (text: string) => { $('.t-say').textContent = text; d.resized(); };

  const item = (c: Comment) => `<li data-comment="${c.id}"><p class="t-by"><b>${esc(c.by)}</b>${c.host ? `<span class="t-host">${esc(t('Mayor'))}</span>` : ''}<time datetime="${new Date(c.at).toISOString()}" title="${esc(new Date(c.at).toLocaleString(locale()))}">${esc(new Date(c.at).toLocaleDateString(locale(), { dateStyle: 'medium' }))}</time></p>
    <p class="t-text">${esc(c.text)}</p><p class="t-do">${c.mine || now!.host ? `<button type="button" class="recent-models" data-t="delete">${esc(t('Delete'))}</button>` : ''}${c.mine ? '' : `<button type="button" class="recent-models" data-t="report">${esc(t('Report'))}</button>`}</p></li>`;
  /** everything but what is being written: that field stays as it is */
  const draw = () => {
    if (!now) return;
    const like = $<HTMLButtonElement>('[data-t=like]');
    like.setAttribute('aria-pressed', String(now.liked)); like.querySelector('span')!.textContent = `${t('Like')}${now.likes ? ` ${n(now.likes)}` : ''}`; like.disabled = false;
    $('h3').textContent = t('Comments') + (now.n ? ` (${n(now.n)})` : '');
    const kind = !now.on ? 'off' : !now.me ? 'out' : !now.me.name ? 'nameless' : 'write', slot = $('.t-write');
    if (slot.dataset.kind !== kind) {
      slot.dataset.kind = kind;
      slot.innerHTML = kind === 'off' ? `<p class="t-none">${esc(t('Comments are off for this city.'))}</p>`
        : kind !== 'write' ? `<button type="button" class="pill" data-t="account">${esc(kind === 'out' ? t('Sign in to write a comment') : t('Choose a nickname to write a comment'))}</button>`
        : `<form><textarea rows="2" maxlength="500" required aria-label="${esc(t('Write a comment'))}" placeholder="${esc(t('Write a comment'))}"></textarea><button class="pill primary">${esc(t('Post'))}</button></form>`;
    }
    $('ol').innerHTML = now.comments.map(item).join('');
    $('.t-first').hidden = !now.on || !!now.comments.length;
    $('[data-t=more]').hidden = now.more === null;
    d.counted(city!.id, now.likes, now.n); d.resized();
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
    el = document.createElement('section'); el.className = 'g-talk'; now = null; busy = false; lang = locale();
    el.innerHTML = `<button type="button" class="pill t-like" data-t="like" aria-pressed="false" disabled>${HEART}<span>${esc(t('Like'))}</span></button>
      <h3>${esc(t('Comments'))}</h3><div class="t-write"></div><p class="t-say" role="status"></p><button type="button" class="pill" data-t="again" hidden>${esc(t('Try again'))}</button>
      <p class="t-none t-first" hidden>${esc(t('No comments yet.'))}</p><ol></ol><button type="button" class="pill" data-t="more" hidden>${esc(t('Show more'))}</button>`;
    el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-t]'), c = now?.comments.find((x) => String(x.id) === b?.closest<HTMLElement>('[data-comment]')?.dataset.comment);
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
        if (here()) { now = { ...r, comments: [...now!.comments, ...r.comments] }; draw(); $('ol').children[at]?.querySelector('button')?.focus(); }
      });
      else if (b.dataset.t === 'report' && c) d.report(c);
      else if (b.dataset.t === 'delete' && c && !b.dataset.sure) { b.dataset.sure = '1'; b.textContent = t('Really delete?'); }
      else if (b.dataset.t === 'delete' && c) void during(async (_, here) => {
        await ask('delete', { comment: c.id });
        if (here()) { now = { ...now!, n: now!.n - 1, comments: now!.comments.filter((x) => x !== c) }; draw(); say(t('Deleted')); }
      });
    });
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      const box = $<HTMLTextAreaElement>('textarea'), send = $<HTMLButtonElement>('form button');
      if (!box.value.trim()) return;
      void during(async (id, here) => {
        send.disabled = box.readOnly = true; // what is typed meanwhile would be cleared with it
        try {
          await ask('say', { id, text: box.value }); box.value = '';
          const r = await ask<Talk>(`talk/${id}`); if (here()) { now = r; draw(); }
        } finally { send.disabled = box.readOnly = false; }
      });
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && (e.target as HTMLElement).matches('textarea')) { e.preventDefault(); $<HTMLFormElement>('form').requestSubmit(); }
    });
  };
  return {
    /** puts them into the panel. The same city keeps what is there, also a comment half written */
    mount(host: HTMLElement, c: SharedCity) {
      const same = city?.id === c.id && lang === locale(), draft = city?.id === c.id ? el.querySelector('textarea')?.value : '';
      city = c;
      if (!same) { make(); void load().then(() => { const box = el.querySelector('textarea'); if (draft && box && city?.id === c.id) box.value = draft; }); }
      host.append(el); d.resized();
    },
    /** reads them anew: somebody signed in or out, has another nickname, or deleted something elsewhere */
    again() { if (city && el.isConnected) void load(); else city = null; },
  };
}
