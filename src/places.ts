// Places named in a comment: 📍 and the name stand in the text. Used by the page (talk.ts) and by the server (worker/talk-core.ts).
export const MARK = '📍';
/** the text cut at its places: every second part is a name. The longest name first, as "Park" also begins "Park Avenue" */
export function cutPlaces(text: string, places: { name: string }[]): string[] {
  return places.length ? text.split(new RegExp(`${MARK}(${either(places.map((p) => p.name))})`, 'u')) : [text];
}
const either = (names: string[]) => [...names].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
/** the same for people: every second part is `@` and one of `names`. In "@Mina님" it is found, in "@Minamoto", "@Mina-K" and "a@Mina" it isn't */
export function cutPeople(text: string, names: string[]): string[] {
  return names.length ? text.split(new RegExp(`(?<![\\p{L}\\p{N}])(@(?:${either(names)}))(?![._-]*[\\p{Script=Latin}\\p{Script=Cyrillic}\\p{N}]|_|-\\p{L})`, 'u')) : [text];
}
/** those the text really names: "Pin" isn't in "📍Pin (2)" when both are asked for */
export function placesIn<P extends { name: string }>(text: string, places: P[]): P[] {
  const names = new Set(cutPlaces(text, places).filter((_, i) => i % 2));
  return places.filter((p) => names.has(p.name));
}
/** Places written by hand, after a 📍 that none of `places` stands at: each is what the longest of `names` there says, whatever its
 *  letter case. `text`: with them spelled as in `names`; `lost`: what stands after the marks that lead nowhere */
export function byHand(text: string, places: { name: string }[], names: string[]): { text: string; found: string[]; lost: string[] } {
  const found = new Set<string>(), lost: string[] = [], sorted = [...new Set(names)].sort((a, b) => b.length - a.length);
  const out = cutPlaces(text, places).map((s, i) => (i % 2 ? MARK + s : s.replace(new RegExp(`${MARK}([^${MARK}\\n]+)`, 'gu'), (all, rest: string) => {
    const r = rest.trimStart(), low = r.toLowerCase();
    // "Park" isn't in "📍Parking"; a name may go on where words aren't parted by spaces
    const name = sorted.find((n) => low.startsWith(n.toLowerCase()) && !/^[\p{Script=Latin}\p{Script=Cyrillic}\p{N}]/u.test(r.slice(n.length)));
    if (name) { found.add(name); return MARK + name + r.slice(name.length); }
    const what = r.split(/[.,!?;:()。，！？]/)[0].trim();
    if (!what) return all;
    lost.push([...what].slice(0, 70).join('').trim());
    return MARK + r;
  })));
  return { text: out.join(''), found: [...found], lost: [...new Set(lost)] };
}
