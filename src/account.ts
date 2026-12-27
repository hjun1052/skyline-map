// The account dialog: sign in with Google, choose a nickname, sign out, delete the account. The server is worker/account.ts.
// Loaded only when somebody presses "Sign in" or is signed in, and only in a build with VITE_ACCOUNTS=1.
import { getLang, t } from './i18n';
import { mayorLink } from './gallery';

export type Me = { signedIn: false } | { signedIn: true; name: string | null; /** the nickname from before there were terms to agree to; `name` is null until they do */ was?: string; /** new notifications */ news?: number; /** where mail about them goes, null: they want none, undefined: there is none to be had */ mail?: string | null; /** what waits for whoever runs the site */ todo?: number };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export async function whoAmI(): Promise<Me> {
  const r = await fetch('/account/me', { cache: 'no-store' });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}
const post = (path: string, body?: object) => fetch(`/account/${path}`, { method: 'POST', cache: 'no-store', ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });

const G = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';

/** switches mail about new comments and likes on and off: one line, wherever it fits. Google is asked for the address in a window of
 *  its own, which needs this browser's cookie: in the desktop app that is another browser, so it isn't offered there */
export function mailLine(at: Element | null, me: Me, changed: (me: Me) => void = () => {}) {
  if (!at || !me.signedIn || me.mail === undefined || navigator.userAgent.includes('Electron')) return;
  at.className = 'mail-line';
  at.innerHTML = `<p>${esc(me.mail ? t('New comments and likes also come by mail, to {address}.', { address: me.mail }) : t('Get a mail when there are new comments or likes? Once a day at most, and only when there is something new.'))}</p>
    <button type="button" class="pill">${esc(me.mail ? t('Stop the mails') : t('Get mails'))}</button>
    <p class="rp-note" role="status">${me.mail ? '' : esc(t('Google asks you which address. We delete it when you switch this off.'))}</p>`;
  const b = at.querySelector('button')!, say = (s: string) => { at.querySelector('.rp-note')!.textContent = s; };
  const again = (now: Me) => { changed(now); mailLine(at, now, changed); at.querySelector('button')?.focus(); };
  b.onclick = async () => {
    if (!me.mail) {
      const channel = new BroadcastChannel('account'), path = `/account/login?mail=${getLang()}`;
      channel.onmessage = (e) => { channel.close(); if (e.data === true) whoAmI().then(again, () => {}); else say(t('That didn\'t work. Please try again.')); };
      if (!window.open(path, 'account', 'popup,width=480,height=680')) location.assign(path);
      return;
    }
    b.disabled = true;
    try { const r = await post('mail'); if (!r.ok) throw r; again(await r.json()); } catch { b.disabled = false; say(t('Couldn\'t reach the server. Check your connection and try again.')); }
  };
}

/** `changed` hears about every change, so that the menu can show who is signed in */
export function openAccount(changed: (me: Me) => void, closed?: () => void) {
  const dlg = document.createElement('dialog');
  dlg.className = 'card send-phone account';
  dlg.setAttribute('aria-labelledby', 'acTitle');
  document.body.appendChild(dlg);
  // the sign-in window says when it is done (worker/account.ts); it may also just have been closed. In the desktop app (desktop/main.js) the browser is that window
  let shown: Me | null = null;
  const channel = new BroadcastChannel('account');
  channel.onmessage = (e) => { if (shown?.signedIn) return; if (e.data === true) void load(); else say(e.data === 'browser' ? t('Your browser has opened. Sign in there, and you will be signed in here.') : t('Signing in didn\'t work. Please try again.')); };
  dlg.addEventListener('close', () => { channel.close(); dlg.remove(); closed?.(); });

  const show = (title: string, body: string, actions = '') => {
    dlg.innerHTML = `<h2 id="acTitle">${esc(title)}</h2>${body}<p class="sp-status" role="status"></p><div class="sp-actions">${actions}<button type="button" class="pill" data-ac="close">${esc(t('Close'))}</button></div>`;
  };
  const say = (text: string) => { const s = dlg.querySelector('.sp-status'); if (s) s.textContent = text; };
  const trouble = (status: number) => say(status === 429 ? t('Too many attempts. Wait a minute and try again.') : t('Couldn\'t reach the server. Check your connection and try again.'));
  const LEAVE = `<button type="button" class="pill danger" data-ac="ask">${esc(t('Delete account'))}</button><button type="button" class="pill" data-ac="logout">${esc(t('Sign out'))}</button>`;
  /** the first visit, or the first since there are (new) terms. Nothing is ticked beforehand, and what isn't needed to join says so */
  const join = (me: Me & { signedIn: true }) => {
    const box = (name: string, text: string, need: boolean, link = '', more = '') => `<div class="agree"><input type="checkbox" id="ac-${name}" name="${name}"${need ? ' required' : ''}><label for="ac-${name}"><b${need ? ' class="need"' : ''}>${esc(need ? t('Required') : t('Optional'))}</b> ${esc(text)}${more && `<small>${esc(more)}</small>`}</label>${link && `<a href="${link}${getLang() === 'ko' ? '#ko' : ''}" target="_blank" rel="noopener" aria-label="${esc(`${t('Read')}: ${text}`)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></a>`}</div>`;
    const mails = me.mail === null && !navigator.userAgent.includes('Electron'); // as in mailLine
    dlg.innerHTML = `<button type="button" class="join-x" data-ac="close" aria-label="${esc(t('Close'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      <h2 id="acTitle">${esc(me.was ? t('We have terms of use now') : t('Choose a nickname'))}</h2>
      <form class="join"><p id="acHint">${esc(me.was ? t('Agree once to go on sharing, liking and commenting.') : t('2 to 20 letters or numbers. Everyone can see it.'))}</p>
        <input id="acName" name="name" required minlength="2" maxlength="20" autocomplete="off" spellcheck="false" placeholder="${esc(t('Nickname'))}" aria-label="${esc(t('Nickname'))}" aria-describedby="acHint" value="${esc(me.was ?? '')}">
        <div class="agree all"><input type="checkbox" id="ac-all"><label for="ac-all">${esc(t('Select all'))}</label></div>
        ${box('age', t('I am at least 14 years old'), true)}${box('terms', t('I agree to the terms of use'), true, '/terms')}${box('privacy', t('I agree to the use of my data'), true, '/privacy')}${mails ? box('mail', t('Mail me about comments and likes'), false, '', t('Once a day at most. You can join without it.')) : ''}
        <p class="sp-status" role="status"></p><button class="pill primary">${esc(t('Agree and continue'))}</button></form>
      <div class="join-out"><button type="button" data-ac="logout">${esc(t('Sign out'))}</button><button type="button" data-ac="ask">${esc(t('Delete account'))}</button></div>`;
    const all = dlg.querySelector<HTMLInputElement>('#ac-all')!, each = [...dlg.querySelectorAll<HTMLInputElement>('.agree input[name]')];
    all.onchange = () => each.forEach((b) => (b.checked = all.checked));
    each.forEach((b) => (b.onchange = () => { all.checked = each.every((x) => x.checked); }));
    if (!me.was) dlg.querySelector<HTMLInputElement>('#acName')!.focus();
  };
  const render = (me: Me) => {
    shown = me;
    changed(me);
    if (!me.signedIn) {
      return show(t('Sign in'), `<p>${esc(t('Everything on the map works without an account.'))}</p>
        <button type="button" class="google" data-ac="google">${G}<span>${esc(t('Sign in with Google'))}</span></button>
        <p class="rp-note">${esc(t('We don\'t get your name or email address from Google. We keep only an ID number that Google gives us and the nickname you choose.'))} <a href="/privacy" target="_blank" rel="noopener">${esc(t('Privacy'))}</a> <a href="/terms" target="_blank" rel="noopener">${esc(t('Terms of use'))}</a></p>`);
    }
    if (!me.name) return join(me);
    show(t('Your account'), `<form><label for="acName">${esc(t('Nickname'))}</label>
        <input id="acName" name="name" required minlength="2" maxlength="20" autocomplete="off" spellcheck="false" value="${esc(me.name)}">
        <button class="pill primary">${esc(t('Save'))}</button></form>
        <p class="rp-note">${esc(t('2 to 20 letters or numbers. Everyone can see it, so don\'t use your real name if you don\'t want to.'))}</p><div data-mail></div>`,
      LEAVE);
    dlg.querySelector('form')!.insertAdjacentHTML('beforebegin', `<button type="button" class="pill" data-ac="cities">${esc(t('Your cities'))}</button> <a class="pill" href="${esc(mayorLink(me.name))}" target="_blank" rel="noopener">${esc(t('Your page'))}</a>`);
    mailLine(dlg.querySelector('[data-mail]'), me, (now) => { shown = now; changed(now); });
  };
  const load = async () => { try { render(await whoAmI()); } catch (e) { if (!dlg.querySelector('h2')) show(t('Your account'), ''); trouble(Number((e as Error).message)); } };
  /** one request at a time: a late answer to the first must not draw over the second */
  const send = async (path: string, body?: object) => {
    const buttons = dlg.querySelectorAll<HTMLButtonElement>('button:not([data-ac=close])');
    buttons.forEach((b) => (b.disabled = true));
    try {
      const r = await post(path, body);
      if (r.ok) return render(await r.json()), true;
      if (r.status === 401) {
        render({ signedIn: false });
        if (path === 'delete') say(t('Your account was not deleted: you had been signed out. Sign in again to delete it.'));
      } else if (r.status === 409) say(t('That nickname is taken.'));
      else if (r.status === 400) say(t('That nickname can\'t be used.'));
      else trouble(r.status);
    } catch { trouble(0); }
    buttons.forEach((b) => (b.disabled = false));
    return false;
  };

  dlg.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-ac]')?.dataset.ac;
    if (act === 'close') dlg.close();
    else if (act === 'cities') { closed = undefined; dlg.close(); void import('./share-ui').then((m) => m.openMine(() => void whoAmI().then(changed, () => {}))); }
    // a window of its own keeps the open city; where windows are blocked, this tab goes to Google and comes back to the start page.
    // The desktop app opens the browser instead of a window
    else if (act === 'google') { say(''); if (!window.open('/account/login', 'account', 'popup,width=480,height=680') && !navigator.userAgent.includes('Electron')) location.assign('/account/login'); }
    else if (act === 'logout') void send('logout');
    else if (act === 'ask') show(t('Delete your account?'), `<p>${esc(t('Your account, your nickname and every city you shared are deleted right away, and their links stop working. This can\'t be undone.'))}</p>`, `<button type="button" class="pill danger" data-ac="delete">${esc(t('Delete account'))}</button>`);
    else if (act === 'delete') void send('delete');
  });
  dlg.addEventListener('submit', (e) => {
    e.preventDefault();
    const joins = !!dlg.querySelector('.join');
    // the window for Google's question is opened while the press still counts as one, or browsers would block it; "Get mails" then uses it
    // (blocked all the same, that button goes to Google in this tab)
    const mails = !!dlg.querySelector<HTMLInputElement>('#ac-mail')?.checked, mail = mails ? window.open('', 'account', 'popup,width=480,height=680') : null;
    void send('name', { name: dlg.querySelector<HTMLInputElement>('#acName')!.value, ...(joins && { agrees: true }) }).then((ok) => {
      if (ok) say(t('Saved'));
      if (!ok) mail?.close();
      else if (mails) dlg.querySelector<HTMLButtonElement>('[data-mail] button')?.click();
    });
  });
  dlg.showModal();
  void load();
}
