// The poll of a shared city: how it looks in the panel, and the form that makes one. What a press does is in talk.ts.
import { fmtFixed, locale, t, tn } from './i18n';

/** as in worker/talk-core.ts */
export interface Poll { id: number; question: string; options: { text: string; x?: number; z?: number }[]; n: number; mine: number | null; votes: number[] | null }
/** a poll that is being written; `place`: the name of what was pressed on the map */
export interface Draft { question: string; options: { text: string; place?: { name: string; x: number; z: number } }[] }
export const newDraft = (): Draft => ({ question: '', options: [{ text: '' }, { text: '' }] });
const MOST = 4; // TALK.options

/** an option's letter, in the panel and on its pin */
export const letterOf = (i: number) => 'ABCD'[i];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** `owner`: the reader asks, and doesn't vote; `host`: may take it away */
export function pollHtml(p: Poll, owner: boolean, host: boolean): string {
  const most = Math.max(1, ...p.votes ?? []);
  const options = p.options.map((o, i) => {
    const v = p.votes?.[i], mine = p.mine === i, share = v === undefined || !p.n ? 0 : (v / p.n) * 100;
    const inside = `<b class="t-letter">${letterOf(i)}</b><span>${esc(o.text)}</span>${v === undefined ? '' : `<em>${fmtFixed(share, 0)}% <small>(${v.toLocaleString(locale())})</small></em>`}`;
    const look = `class="t-opt${v !== undefined && v === most ? ' most' : ''}" style="--share:${share.toFixed(1)}%"`;
    return `<li>${owner ? `<div ${look}>${inside}</div>` : `<button type="button" ${look} data-t="vote" data-o="${i}" aria-pressed="${mine}">${inside}</button>`}${o.x === undefined ? '' : `<button type="button" class="pill" data-t="see" data-o="${i}" data-n="${letterOf(i)}" title="${esc(t('Show on the map'))}" aria-label="${esc(`${t('Show on the map')}: ${o.text}`)}">${PIN}</button>`}</li>`;
  }).join('');
  const hint = owner ? '' : p.votes ? t('You can change your vote.') : t('The result shows once you have voted.');
  return `<h3>${esc(p.question)}</h3><ol>${options}</ol><p class="t-none">${esc(tn(p.n, '{n} vote', '{n} votes', { n: p.n.toLocaleString(locale()) }))}${hint && ` · ${esc(hint)}`}${host ? ` <button type="button" class="recent-models" data-t="unpoll">${esc(t('Delete'))}</button>` : ''}</p>`;
}

export function draftHtml(d: Draft, pointing: number | null): string {
  const options = d.options.map((o, i) => `<li><b class="t-letter">${letterOf(i)}</b><input maxlength="60" required data-o="${i}" value="${esc(o.text)}" aria-label="${esc(t('Option {n}', { n: letterOf(i) }))}" placeholder="${esc(t('Option {n}', { n: letterOf(i) }))}">
    <button type="button" class="pill" data-t="spot" data-o="${i}" aria-pressed="${pointing === i || !!o.place}" title="${esc(o.place?.name ?? t('Add a place'))}" aria-label="${esc(o.place ? `${letterOf(i)}: ${o.place.name}` : `${letterOf(i)}: ${t('Add a place')}`)}">${PIN}</button></li>`).join('');
  return `<form><h3>${esc(t('New poll'))}</h3><input maxlength="120" required data-q value="${esc(d.question)}" aria-label="${esc(t('Question'))}" placeholder="${esc(t('Where should the next metro station go?'))}"><ol>${options}</ol>
    ${d.options.length < MOST ? `<button type="button" class="recent-models t-add" data-t="option">${esc(t('Add an option'))}</button>` : ''}<p class="t-none">${esc(t('The pin gives an option a place on the map.'))}</p>
    <div class="t-row"><button type="button" class="pill" data-t="unwrite">${esc(t('Cancel'))}</button><button class="pill primary">${esc(t('Start the poll'))}</button></div></form>`;
}
export const PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.5S5 14.6 5 9.5a7 7 0 0 1 14 0c0 5.1-7 12-7 12z"/><circle cx="12" cy="9.5" r="2.3"/></svg>';
