// "Your city over its saves": the whole-city figures of several saves side by side, a small chart per figure over in-game
// time. The files are read in the worker one after the other (sim/brief.ts); nothing of them is kept but these figures.
import { locale, t } from './i18n';
import type { Brief } from './sim/brief';

const num = (v: number) => v.toLocaleString(locale(), { maximumFractionDigits: 0 });
const pct = (v: number) => `${v.toLocaleString(locale(), { maximumFractionDigits: 1 })}%`;
const points = (v: number) => t('{n} pts', { n: v.toLocaleString(locale(), { maximumFractionDigits: 1 }) });
const cash = (v: number) => '₡' + num(v);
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
  : code === 'no-date' ? t('This save has no in-game date') : t('This save couldn\'t be read');

export interface SaveRow { file: string; at: number; b: Brief }
/** oldest in-game moment first; the same save picked twice counts once */
export function bySaveDate(rows: SaveRow[]): SaveRow[] {
  const seen = new Set<string>();
  return [...rows].sort((a, b) => a.at - b.at).filter((r) => { const k = JSON.stringify(r.b); return !seen.has(k) && !!seen.add(k); });
}
/** a figure's line through a 100 x 100 box, as pieces: a save without the figure leaves a gap. `at`: where each save is along it */
export function sparkline(at: number[], v: (number | null)[]): { x: number[]; y: (number | null)[]; d: string } {
  const known = v.filter((n): n is number => n !== null), lo = Math.min(...known), hi = Math.max(...known), a = at[0], span = at[at.length - 1] - a;
  const x = at.map((q) => (span ? ((q - a) / span) * 100 : 50)), y = v.map((n) => (n === null ? null : hi > lo ? 92 - ((n - lo) / (hi - lo)) * 84 : 50));
  return { x, y, d: x.map((q, i) => (y[i] === null ? '' : `${i && y[i - 1] !== null ? 'L' : 'M'}${q.toFixed(2)} ${y[i]!.toFixed(2)}`)).join('') };
}

export function createSaves(deps: {
  /** the worker's answer for one file */
  read: (buf: ArrayBuffer) => Promise<Brief | { error: string }>;
  /** the save that is open, to go with the picked ones */
  open: () => File | null;
  openPanel: (title: string, sub: string, body: string, refresh: () => void) => void;
  date: (raw: string) => string;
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
    const say = (n: number) => `<p class="saves-busy" role="status">${esc(t('Reading save {n} of {all}…', { n: num(n), all: num(all.length) }))}</p><div class="sim-progress"><i></i></div>`;
    let at = 0;
    const busy = () => deps.openPanel(t('Your city over its saves'), '', `<div class="saves">${say(at + 1)}</div>`, busy);
    busy();
    for (; at < all.length; at++) {
      const f = all[at], el = box();
      if (own !== run || !el) return; // the panel was closed, or other saves picked
      el.innerHTML = say(at + 1);
      const b = await f.arrayBuffer().then(deps.read).catch(() => ({ error: 'corrupt' }));
      const when = 'error' in b ? 0 : Date.parse((b.gameDate ?? '').replace(/(\.\d{3})\d+/, '$1'));
      if ('error' in b || Number.isNaN(when)) failed.push({ file: f.name, why: 'error' in b ? b.error : 'no-date' }); else got.push({ file: f.name, at: when, b });
    }
    if (own !== run || !box()) return;
    rows = bySaveDate(got); bad = failed; sel = rows.length - 1;
    show();
  }

  function show() {
    const names = [...new Set(rows.map((r) => r.b.city ?? ''))].filter(Boolean);
    const lost = bad.length ? `<p>${esc(t('Not read: {list}', { list: bad.map((x) => `${x.file} (${why(x.why)})`).join(', ') }))}</p>` : '';
    const again = `<div class="p-actions"><button class="pill" data-saves="pick">${t('Choose other saves')}</button></div>`;
    if (rows.length < 2) {
      deps.openPanel(t('Your city over its saves'), '', `${again}<div class="saves"><p>${esc(t('It takes two saves from different moments to compare.'))}</p>${lost}</div>`, show);
      return;
    }
    const at = rows.map((r) => r.at), figs = FIGURES.map((f) => ({ f, v: rows.map((r) => f.of(r.b)) })).filter(({ v }) => v.some((n) => n !== null));
    const day = (r: SaveRow) => deps.date(r.b.gameDate!);
    deps.openPanel(t('Your city over its saves'), t('{n} saves, in game {from} to {to}', { n: num(rows.length), from: day(rows[0]), to: day(rows[rows.length - 1]) }), `${again}<div class="saves">
      <div class="saves-head"><label for="savesAt"></label><input type="range" id="savesAt" min="0" max="${rows.length - 1}" step="1" value="${sel}"></div>
      ${figs.map(({ f, v }) => { const s = sparkline(at, v); return `<div class="saves-fig"><div><span>${esc(t(f.label))}</span><b></b><small></small></div><div class="saves-plot" aria-hidden="true"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="${s.d}"/></svg><i></i><u></u></div></div>`; }).join('')}
      <details><summary>${t('Show as a table')}</summary><div class="saves-table"><table><thead><tr><th scope="col">${t('In game')}</th>${figs.map(({ f }) => `<th scope="col">${esc(t(f.label))}</th>`).join('')}<th scope="col">${t('File')}</th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr><th scope="row">${esc(day(r))}</th>${figs.map(({ f, v }) => `<td>${v[i] === null ? '–' : esc(f.show(v[i]!))}</td>`).join('')}<td>${esc(r.file)}</td></tr>`).join('')}</tbody></table></div></details>
      <p>${esc(t('Whole-city figures as each save holds them, placed by the date in the game. Each chart runs from its own lowest to its highest value. The files stay on this device.'))}${names.length > 1 ? ' ' + esc(t('The saves name more than one city: {list}.', { list: names.join(', ') })) : ''}</p>${lost}</div>`, show);
    const el = box()!, range = el.querySelector<HTMLInputElement>('#savesAt')!, plots = [...el.querySelectorAll<HTMLElement>('.saves-fig')];
    const lines = figs.map(({ v }) => sparkline(at, v));
    const point = (i: number) => {
      sel = i; range.value = String(i);
      const head = [rows[i].b.city, day(rows[i])].filter(Boolean).join(' · ');
      el.querySelector('label')!.textContent = head; range.setAttribute('aria-valuetext', head);
      plots.forEach((p, k) => {
        const { f, v } = figs[k], n = v[i], from = v.findIndex((q) => q !== null), d = n === null || i === from ? null : n - v[from]!;
        p.querySelector('b')!.textContent = n === null ? t('Not in this save') : f.show(n);
        p.querySelector('small')!.textContent = d === null ? '' : t('{change} since {date}', { change: (d < 0 ? '−' : d ? '+' : '±') + (f.diff ?? f.show)(Math.abs(d)), date: day(rows[from]) });
        const dot = p.querySelector<HTMLElement>('i')!, hair = p.querySelector<HTMLElement>('u')!;
        hair.style.left = `${lines[k].x[i]}%`; dot.hidden = n === null;
        if (n !== null) { dot.style.left = `${lines[k].x[i]}%`; dot.style.top = `${lines[k].y[i]}%`; }
      });
    };
    range.oninput = () => point(+range.value);
    el.onpointermove = (e) => {
      const p = (e.target as HTMLElement).closest('.saves-plot');
      if (!p) return;
      const r = p.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * 100, xs = lines[0].x;
      const i = xs.reduce((b, q, j) => (Math.abs(q - x) < Math.abs(xs[b] - x) ? j : b), 0);
      if (i !== sel) point(i);
    };
    point(sel);
  }

  document.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-saves]')) input.click(); });
  return { buttonHtml: () => `<button class="pill" data-saves="pick">${t('Compare with other saves')}</button>` };
}
