const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** a city's picture when there is none: its first letter, on a colour that stays its own */
export const letter = (name: string) => `<i class="tile-letter" aria-hidden="true" style="--h:${[...name].reduce((h, c) => (h * 31 + c.codePointAt(0)!) % 360, 0)}">${esc([...name][0] ?? '?')}</i>`;
