// "Your city over its saves": the whole-city figures of several saves side by side, a small chart per figure over in-game
// time. The files are read in the worker one after the other (sim/brief.ts); nothing of them is kept but these figures.
import { locale, t } from './i18n';
import type { CityNow } from './parse';
import type { Brief } from './sim/brief';

const num = (v: number) => v.toLocaleString(locale(), { maximumFractionDigits: 0 });
const pct = (v: number) => `${v.toLocaleString(locale(), { maximumFractionDigits: 1 })}%`;
const points = (v: number) => t('{n} pts', { n: v.toLocaleString(locale(), { maximumFractionDigits: 1 }) });
const cash = (v: number) => '₡' + num(v);
const owed = (v: number) => (v < 0 ? '−' : '') + cash(Math.abs(v));
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
interface Figure { label: string; of: (b: Brief) => number | null; show: (v: number) => string; /** how a difference reads, when not the same way */ diff?: (v: number) => string }
// i18n-keys
const FIGURES: Figure[] = [
  { label: 'Population', of: (b) => b.stats.population, show: num },
  { label: 'Jobs', of: (b) => b.stats.workplaces, show: num },
  { label: 'Unemployment', of: (b) => b.stats.unemploymentPct, show: pct, diff: points },
  { label: 'Highly educated', of: (b) => b.stats.educationShares[3], show: pct, diff: points },
  { label: 'Happiness', of: (b) => b.stats.happiness, show: pct, diff: points },
  { label: 'Crime rate', of: (b) => b.stats.crimeRatePct, show: pct, diff: points },
  { label: 'Average land value', of: (b) => b.stats.landValue, show: cash },
  { label: 'Ground pollution', of: (b) => b.stats.groundPollutionPct, show: pct, diff: points },
  { label: 'Tourists', of: (b) => b.stats.tourists, show: num },
  { label: 'Transit passengers a week', of: (b) => b.riders, show: num },
  { label: 'Transit lines', of: (b) => b.lines, show: num },
];
// end i18n-keys
/** why a file couldn't be read: brief.ts error codes */
const why = (code: string) => code === 'not-crp' ? t('This isn\'t a Cities: Skylines save') : code === 'not-save' ? t('This .crp file isn\'t a saved game')
  : code === 'unsupported-version' ? t('This save is from an untested game version') : code === 'truncated' ? t('This save file is incomplete') : code === 'damaged' ? t('This save file is damaged')
  : code === 'skysave-newer' ? t('This .skysave is from a newer version of Skyline Map') : code === 'no-city' ? t('This .skysave holds no city figures')
  : code === 'no-date' ? t('This save has no in-game date') : t('This save couldn\'t be read');

/** `files`: more than one when they hold the same moment and figures, such as a save, a copy of it and its .skysave */
export interface SaveRow { files: string[]; at: number; b: Brief }
/** oldest in-game moment first; files of the same moment with the same figures are one row, which has the transit figures if any of them does */
export function bySaveDate(rows: SaveRow[]): SaveRow[] {
  const seen = new Map<string, SaveRow>();
  for (const r of [...rows].sort((a, b) => a.at - b.at)) {
    const k = JSON.stringify([r.at, r.b.city, r.b.stats]), had = seen.get(k);
    seen.set(k, had ? { ...had, files: [...new Set([...had.files, ...r.files])], b: had.b.lines === null ? r.b : had.b } : r);
  }
  return [...seen.values()];
}
/** a figure's line through a 100 x 100 box, as pieces: a save without the figure leaves a gap, one between two gaps is a dot. `at`: where each save is along it */
export function sparkline(at: number[], v: (number | null)[]): { x: number[]; y: (number | null)[]; d: string } {
  const known = v.filter((n): n is number => n !== null), lo = Math.min(...known), hi = Math.max(...known), a = at[0], span = at[at.length - 1] - a;
  const x = at.map((q) => (span ? ((q - a) / span) * 100 : 50)), y = v.map((n) => (n === null ? null : hi > lo ? 92 - ((n - lo) / (hi - lo)) * 84 : 50));
  return { x, y, d: x.map((q, i) => (y[i] === null ? '' : `${i && y[i - 1] !== null ? 'L' : 'M'}${q.toFixed(2)} ${y[i]!.toFixed(2)}${(y[i - 1] ?? y[i + 1] ?? null) === null ? 'h0' : ''}`)).join('') };
}

interface Line { label: string; v: (number | null)[]; show: (v: number) => string; diff?: (v: number) => string; /** what a moment without a value says, when not `say.none` */ none?: string }
/** charts of several figures over the same moments (`at`), with one slider for all of them; wireCharts makes them work */
export const chartsHtml = (at: number[], figs: Line[], slider: string, sel: number) => `<div class="saves-head"><b></b><input type="range" aria-label="${esc(slider)}" min="0" max="${at.length - 1}" step="1" value="${sel}"></div>
      ${figs.map(({ label, v }) => `<div class="saves-fig"><div><span>${esc(t(label))}</span><b></b><small></small></div><div class="saves-plot" aria-hidden="true"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="${sparkline(at, v).d}"/></svg><i></i><u></u></div></div>`).join('')}`;
/** `say`: the names of the moments, longer above the charts than in a sentence */
export function wireCharts(el: HTMLElement, at: number[], figs: Line[], say: { head: (i: number) => string; day: (i: number) => string; none: string }, sel: number, moved: (i: number) => void = () => {}) {
  const range = el.querySelector<HTMLInputElement>('.saves-head input')!, plots = [...el.querySelectorAll<HTMLElement>('.saves-fig')], lines = figs.map(({ v }) => sparkline(at, v));
  const point = (i: number) => {
    moved(sel = i); range.value = String(i);
    const head = say.head(i);
    el.querySelector('.saves-head b')!.textContent = head; range.setAttribute('aria-valuetext', head);
    plots.forEach((p, k) => {
      const f = figs[k], n = f.v[i], from = f.v.findIndex((q) => q !== null), d = n === null || i === from ? null : n - f.v[from]!;
      p.querySelector('b')!.textContent = n === null ? f.none ? t(f.none) : say.none : f.show(n);
      p.querySelector('small')!.textContent = d === null ? '' : t('{change} since {date}', { change: (d < 0 ? '−' : d ? '+' : '±') + (f.diff ?? f.show)(Math.abs(d)), date: say.day(from) });
      const dot = p.querySelector<HTMLElement>('i')!, hair = p.querySelector<HTMLElement>('u')!;
      hair.style.left = `${lines[k].x[i]}%`; dot.hidden = n === null;
      if (n !== null) { dot.style.left = `${lines[k].x[i]}%`; dot.style.top = `${lines[k].y[i]}%`; }
    });
  };
  range.oninput = () => point(+range.value);
  const pick = (e: MouseEvent) => {
    const p = (e.target as HTMLElement).closest('.saves-plot');
    if (!p) return;
    const r = p.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * 100, xs = lines[0].x;
    const i = xs.reduce((b, q, j) => (Math.abs(q - x) < Math.abs(xs[b] - x) ? j : b), 0);
    if (i !== sel) point(i);
  };
  // a finger that moves is scrolling or dragging the sheet: on a chart it only taps
  el.onclick = pick; el.onpointermove = (e) => { if (e.pointerType !== 'touch') pick(e); };
  point(sel);
}

// ------------------------------------------------------------------ a Cities: Skylines II save's own record
/** without those that never had a value, such as passengers of a city without transit */
const pastLines = (past: CityNow['past']): Line[] => {
  const share = (v: number) => (v < 0 ? null : v);
  // i18n-keys
  return ([
    { label: 'Population', v: past.map((m) => m.population), show: num },
    { label: 'Happiness', v: past.map((m) => share(m.happy)), show: pct, diff: points },
    { label: 'Highly educated', v: past.map((m) => share(m.educated)), show: pct, diff: points },
    { label: 'Transit passengers a month', v: past.map((m) => share(m.passengers)), show: num, none: 'Month not over yet' },
    { label: 'Money', v: past.map((m) => m.money), show: owed },
  ] as Line[]).filter(({ v }) => v.some((n) => n));
  // end i18n-keys
};
const monthName = (m: number) => new Date(Date.UTC(Math.floor(m / 12), m % 12, 1)).toLocaleDateString(locale(), { year: 'numeric', month: 'short', timeZone: 'UTC' });
/** the city month by month; '' when there is too little to draw. Call `wirePast` once it is on the page */
export const pastHtml = (past: CityNow['past']) => past.length < 3 ? '' : `<h4>${t('City history')}</h4><div class="saves-past">${chartsHtml(past.map((m) => m.month), pastLines(past), t('Month shown'), past.length - 1)}</div>`;
export function wirePast(root: HTMLElement, past: CityNow['past']) {
  const el = root.querySelector<HTMLElement>('.saves-past'), name = (i: number) => monthName(past[i].month);
  if (el) wireCharts(el, past.map((m) => m.month), pastLines(past), { head: name, day: name, none: t('No figure for this month') }, past.length - 1);
}

export function createSaves(deps: {
  /** the worker's answer for one file */
  read: (buf: ArrayBuffer) => Promise<Brief | { error: string }>;
  /** the save that is open, to go with the picked ones */
  open: () => File | null;
  openPanel: (title: string, sub: string, body: string, refresh: () => void) => void;
  date: (raw: string, time?: boolean) => string;
}) {
  let rows: SaveRow[] = [], bad: { file: string; why: string }[] = [], sel = 0, run = 0;
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.crp,.gz,.skysave'; input.multiple = true; input.hidden = true;
  document.body.appendChild(input);
  input.onchange = () => { const f = [...(input.files ?? [])]; input.value = ''; if (f.length) void load(f); };
  const box = () => document.querySelector<HTMLElement>('#panel:not([hidden]) .saves');

  async function load(files: File[]) {
    const own = ++run, first = deps.open(), all = first ? [first, ...files] : files;
    const got: SaveRow[] = []; rows = []; bad = [];
    const failed: typeof bad = [];
    // in the panel's subtitle, which a phone shows however low the sheet is
    const say = () => t('Reading save {n} of {all}…', { n: num(Math.min(at + 1, all.length)), all: num(all.length) }), sub = () => document.querySelector('#panel .p-sub');
    let at = 0;
    const busy = () => { deps.openPanel(t('Your city over its saves'), say(), '<div class="saves"><div class="sim-progress"><i></i></div></div>', busy); sub()?.setAttribute('role', 'status'); };
    busy();
    for (; at < all.length; at++) {
      const f = all[at];
      if (own !== run || !box()) return; // the panel was closed, or other saves picked
      sub()!.textContent = say();
      const b = await f.arrayBuffer().then(deps.read).catch(() => ({ error: 'corrupt' }));
      const when = 'error' in b ? 0 : Date.parse((b.gameDate ?? '').slice(0, 19) + 'Z'); // (the game knows no time zones)
      if ('error' in b || Number.isNaN(when)) failed.push({ file: f.name, why: 'error' in b ? b.error : 'no-date' }); else got.push({ files: [f.name], at: when, b });
    }
    if (own !== run || !box()) return;
    rows = bySaveDate(got); bad = failed; sel = rows.length - 1;
    show();
  }

  function show() {
    const names = [...new Set(rows.map((r) => r.b.city ?? ''))].filter(Boolean);
    const lost = bad.length ? `<p>${esc(t('Not read: {list}', { list: bad.map((x) => `${x.file} (${why(x.why)})`).join(', ') }))}</p>` : '';
    const same = rows.filter((r) => r.files.length > 1).map((r) => r.files.join(' = ')), twice = same.length ? `<p>${esc(t('Same moment and figures, counted once: {list}.', { list: same.join(', ') }))}</p>` : '';
    const again = `<div class="p-actions"><button class="pill" data-saves="pick">${t('Choose other saves')}</button></div>`;
    if (rows.length < 2) {
      deps.openPanel(t('Your city over its saves'), '', `${again}<div class="saves"><p>${esc(t('It takes two saves from different moments to compare.'))}</p>${twice}${lost}</div>`, show);
      return;
    }
    const at = rows.map((r) => r.at), figs = FIGURES.map((f) => ({ f, v: rows.map((r) => f.of(r.b)) })).filter(({ v }) => v.some((n) => n !== null));
    const lines = figs.map(({ f, v }): Line => ({ label: f.label, v, show: f.show, diff: f.diff }));
    const days = rows.map((r) => deps.date(r.b.gameDate!)), bare = rows.filter((r) => r.b.lines === null).map((r) => r.files[0]);
    /** with the time, when another save is of the same day */
    const day = (r: SaveRow) => { const d = days[rows.indexOf(r)]; return days.filter((x) => x === d).length > 1 ? deps.date(r.b.gameDate!, true) : d; };
    deps.openPanel(t('Your city over its saves'), t('{n} saves, in game {from} to {to}', { n: num(rows.length), from: day(rows[0]), to: day(rows[rows.length - 1]) }), `${again}<div class="saves">
      ${chartsHtml(at, lines, t('Save shown'), sel)}
      <details><summary>${t('Show as a table')}</summary><div class="saves-table"><table><thead><tr><th scope="col">${t('In game')}</th>${figs.map(({ f }) => `<th scope="col">${esc(t(f.label))}</th>`).join('')}<th scope="col">${t('File')}</th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr><th scope="row">${esc(day(r))}</th>${figs.map(({ f, v }) => `<td>${v[i] === null ? '–' : esc(f.show(v[i]!))}</td>`).join('')}<td>${esc(r.files.join(', '))}</td></tr>`).join('')}</tbody></table></div></details>
      <p>${esc(t('Whole-city figures by date in the game. Each chart runs from its lowest to its highest value. The files are not uploaded.'))}${names.length > 1 ? ' ' + esc(t('The saves name more than one city: {list}.', { list: names.join(', ') })) : ''}${bare.length ? ' ' + esc(t('No city-wide transit figures for {list}.', { list: bare.join(', ') })) : ''}</p>${twice}${lost}</div>`, show);
    wireCharts(box()!, at, lines, { head: (i) => [rows[i].b.city, day(rows[i])].filter(Boolean).join(' · '), day: (i) => day(rows[i]), none: t('No figure for this save') }, sel, (i) => { sel = i; });
  }

  document.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-saves]')) input.click(); });
  return { rowHtml: () => `<button class="visit-row act-row" data-saves="pick"><svg viewBox="0 0 24 24"><path d="m16 6 2.3 2.3-4.9 4.9-4-4L2 16.6 3.4 18l6-6 4 4 6.3-6.3L22 12V6z"/></svg><span><b>${t('Compare with other saves')}</b><small>${t('How the city changed from save to save')}</small></span></button>` };
}
