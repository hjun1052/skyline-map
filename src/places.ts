// Places named in a comment: 📍 and the name stand in the text. Used by the page (talk.ts) and by the server (worker/talk-core.ts).
export const MARK = '📍';
/** the text cut at its places: every second part is a name. The longest name first, as "Park" also begins "Park Avenue" */
export function cutPlaces(text: string, places: { name: string }[]): string[] {
  if (!places.length) return [text];
  const names = places.map((p) => p.name).sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.split(new RegExp(`${MARK}(${names.join('|')})`, 'u'));
}
/** those the text really names: "Pin" isn't in "📍Pin (2)" when both are asked for */
export function placesIn<P extends { name: string }>(text: string, places: P[]): P[] {
  const names = new Set(cutPlaces(text, places).filter((_, i) => i % 2));
  return places.filter((p) => names.has(p.name));
}
