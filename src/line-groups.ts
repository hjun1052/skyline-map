// Several of the game's lines as the one line they stand for: both ways round a circle, branches, local and express.
// The player says which belong together (kept with the city's fares, context.ts); this file proposes them and draws the
// panel's parts. Directions, fares and times go on per game line.
import type { BuiltCity } from './build';
import type { ContextStore } from './context-ui';
import { t, tn } from './i18n';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
type Line = BuiltCity['meta']['lines'][number];

/** what two names begin with, in whole words; nothing when they differ in a number ("Line 5" of "Line 5 Macheon" and "Line 5 Hanam", nothing of "Line 1" and "Line 10") */
export function commonName(a: string, b: string): string {
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const next = [a.slice(i), b.slice(i)];
  if (next.some((s) => /^\p{N}/u.test(s))) return '';
  // Korean and Chinese put words together without a space: there the cut is good where it is
  const word = next.some((s) => /^\p{L}/u.test(s)) && !/[\p{Script=Hangul}\p{Script=Han}]$/u.test(a.slice(0, i));
  const name = a.slice(0, i).replace(word ? /[\p{L}\p{N}]*$/u : '', '').replace(/[^\p{L}\p{N}]+$/u, '');
  return /\p{L}/u.test(name) ? name : '';
}
/** lines that look like one: of one kind, on mostly the same stations, and alike in name or colour, or on nearly all of them */
export function alike(a: Line, b: Line): boolean {
  if (a.type !== b.type || a.id === b.id) return false;
  const A = new Set(a.stopNames?.filter(Boolean)), B = new Set(b.stopNames?.filter(Boolean)), least = Math.min(A.size, B.size);
  const both = [...A].filter((x) => B.has(x)).length;
  if (both < 3) return false; // two stations in common can be chance
  return both / least >= (a.color === b.color || commonName(a.name, b.name).length > 1 ? 0.5 : 0.8);
}

const bullet = (l: Line) => `<i class="swatch" style="background:${l.color}"></i>`;
/** where a line runs, in a few words */
function route(l: Line): string {
  const n = l.stopNames ?? [], a = n[0], b = n[n.length - 1];
  return (l.shape === 'both' && a && b ? `${a} – ${b} · ` : '') + tn(n.length || l.stops, '{n} stop', '{n} stops');
}

export function createLineGroups(d: { store: ContextStore; lines: () => Line[]; redraw: () => void; /** a phone's sheet all the way up */ raise: () => void; show: (group: number) => void; line: (id: number) => void }) {
  /** the form that is open: for a group there is, or a new one around a line */
  let form: { group: number | null; at: number; ids: Set<number>; name: string } | null = null;
  const linesOf = (ids: number[]) => ids.flatMap((id) => d.lines().find((l) => l.id === id) ?? []);
  const services = (ls: Line[], here?: number) => ls.map((l) => `<button class="arr-row" data-line="${l.id}"${l.id === here ? ' aria-current="true"' : ''}>${bullet(l)}<span class="nm"><b>${esc(l.name)}</b><small>${esc(route(l))}</small></span></button>`).join('');
  const near = (l: Line) => d.lines().filter((x) => alike(l, x) && !d.store.groupOf(x.id));

  function formHtml() {
    const f = form!, first = d.lines().find((l) => l.id === f.at)!;
    const rows = d.lines().filter((l) => l.type === first.type && (f.ids.has(l.id) || !d.store.groupOf(l.id) || d.store.groupOf(l.id)!.i === f.group))
      .map((l) => [l.id === first.id ? 0 : f.ids.has(l.id) ? 1 : alike(first, l) ? 2 : 3, l] as const).sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name, undefined, { numeric: true }));
    return `<form class="lg lg-form"><label class="lg-name">${t('Name')}<input name="name" maxlength="100" required autocomplete="off" value="${esc(f.name)}"></label>
      <div class="lg-pick" role="group" aria-label="${esc(t('Lines in this group'))}">${rows.map(([, l]) => `<label><input type="checkbox" value="${l.id}"${f.ids.has(l.id) ? ' checked' : ''}>${bullet(l)}<span>${esc(l.name)}<small>${esc(route(l))}</small></span></label>`).join('')}</div>
      <div class="p-actions"><button class="pill primary"${f.ids.size < 2 ? ' disabled' : ''}>${t('Save')}</button><button type="button" class="pill ghost" data-lg="cancel">${t('Cancel')}</button>${f.group === null ? '' : `<button type="button" class="pill danger" data-lg="split">${t('Ungroup')}</button>`}</div></form>`;
  }
  const open = (group: number | null, at: number, ids: number[], name: string) => { form = { group, at, ids: new Set(ids), name }; d.redraw(); d.raise();
    const el = document.querySelector<HTMLFormElement>('.lg-form');
    // on a phone the name would bring up the keyboard over the list
    el?.querySelector<HTMLInputElement>(matchMedia('(pointer: coarse)').matches ? '.lg-pick input' : 'input[name=name]')?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'nearest' });
  };

  /** the part of a panel about groups took a press */
  function press(what: string, line: number) {
    if (what === 'cancel') { form = null; return d.redraw(); }
    if (what === 'split') { const at = form!.at, g = form!.group!; form = null; d.line(at); return void d.store.setGroup(g, '', []); }
    if (what === 'edit') { const g = d.store.groups[line]; return open(g.i, g.lines[0], g.lines, g.name); }
    const l = d.lines().find((x) => x.id === line);
    if (!l) return;
    const like = what === 'like' ? near(l) : [];
    open(null, l.id, [l.id, ...like.map((x) => x.id)], like.reduce((n, x) => commonName(n, x.name), l.name) || l.name);
  }
  function wire(body: HTMLElement) {
    body.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-lg]'); if (b) press(b.dataset.lg!, Number(b.dataset.of)); });
    body.addEventListener('input', (e) => {
      const x = e.target as HTMLInputElement, f = x.closest<HTMLFormElement>('.lg-form');
      if (!f || !form) return;
      if (x.name === 'name') form.name = x.value;
      else { if (x.checked) form.ids.add(+x.value); else form.ids.delete(+x.value); f.querySelector<HTMLButtonElement>('.primary')!.disabled = form.ids.size < 2; }
    });
    body.addEventListener('submit', (e) => {
      if (!(e.target as HTMLElement).matches('.lg-form')) return;
      e.preventDefault();
      const f = form, name = f?.name.trim();
      if (!f || !name || f.ids.size < 2) return;
      form = null;
      const ids = [f.at, ...f.ids].filter((id, i, a) => f.ids.has(id) && a.indexOf(id) === i); // the one it was made from gives the colour
      void d.store.setGroup(f.group, name, ids);
      const i = d.store.groups.findIndex((g) => g.lines.includes(ids[0]));
      if (i >= 0) d.show(i);
    });
  }
  return {
    wire, close: () => { form = null; }, linesOf, services,
    /** in a line's panel: the line it is a part of, or what it could be grouped with */
    lineHtml(l: Line): string {
      if (l.type === 'tour' || l.type === 'air') return '';
      if (form && form.at === l.id && form.group === null) return formHtml();
      const g = d.store.groupOf(l.id);
      if (g) return `<div class="lg"><h4 class="arr-h">${esc(t('Part of {name}', { name: g.name }))}</h4>${services(linesOf(g.lines), l.id)}<div class="p-actions"><button class="pill" data-group="${g.at}">${esc(t('Show {name}', { name: g.name }))}</button></div></div>`;
      const like = near(l);
      return `<div class="lg">${like.length ? `<p class="p-note">${esc(t('Shares most of its stations with {names}.', { names: like.map((x) => x.name).join(', ') }))}</p>` : ''}<div class="p-actions"><button class="pill" data-lg="${like.length ? 'like' : 'new'}" data-of="${l.id}">${t('Group as one line')}</button></div></div>`;
    },
    /** in a group's panel: its lines */
    groupHtml(at: number): string {
      const g = d.store.groups[at];
      return form && form.group === g.i ? formHtml() : `<div class="lg">${services(linesOf(g.lines))}<div class="p-actions"><button class="pill" data-lg="edit" data-of="${at}">${t('Edit')}</button></div></div>`;
    },
  };
}
