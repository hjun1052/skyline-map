// Whether a picture is a screenshot from Cities: Skylines, or something that has no place here. Asked of Jev, a model that answers
// a question with probabilities, through OpenRouter. How the limits were found: "Photos" in docs/accounts.md.
export interface LookEnv {
  /** the key for OpenRouter, a Worker secret; without it nobody can add photos */
  OPENROUTER_KEY?: string;
  /** test-only: a stand-in for OpenRouter; unset in production */
  OPENROUTER_URL?: string;
}
const QUESTIONS = {
  kind: { type: 'choice', instructions: 'What is the picture?', criteria: {
    city_game: 'a screenshot from a city building game such as Cities: Skylines, however realistic it looks', other_game: 'a picture from or about another kind of game', photo: 'a photograph of the real world',
    screen: 'a map, a website or a program\'s window', drawing: 'a drawing, a logo, a poster or text', empty: 'nearly one colour, nothing to see',
  } },
  bad: { type: 'noul', instructions: 'The picture shows nudity, sexual content, gore, or a hateful symbol.' },
};
/** below this it is certainly no city. What lies between is mostly photographs of real cities, which hurt nobody: those are let through, and reports do the rest */
export const CITY_AT = 0.1, BAD_AT = 0.1;

export type Look = 'ok' | 'not-game' | 'bad' | 'unchecked';
export function judge(answer: unknown): Look {
  const a = (answer as { answers?: { kind?: { probabilities?: { city_game?: unknown } }; bad?: { noul?: unknown } } } | null)?.answers, city = a?.kind?.probabilities?.city_game, bad = a?.bad?.noul;
  if (typeof city !== 'number' || typeof bad !== 'number') return 'unchecked';
  return bad >= BAD_AT ? 'bad' : city < CITY_AT ? 'not-game' : 'ok';
}
export async function look(jpeg: Uint8Array, env: LookEnv): Promise<Look> {
  let s = '';
  for (let i = 0; i < jpeg.length; i += 0x8000) s += String.fromCharCode(...jpeg.subarray(i, i + 0x8000));
  try {
    const r = await fetch(env.OPENROUTER_URL ?? 'https://openrouter.ai/api/v1/decisions', {
      method: 'POST', headers: { Authorization: `Bearer ${env.OPENROUTER_KEY}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20_000),
      // zdr: only where the picture isn't kept
      body: JSON.stringify({ model: 'typesafe/jev-1.16', provider: { zdr: true }, state: ['A picture that somebody wants to add to the page of a city they built in the game Cities: Skylines:', { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${btoa(s)}` } }], questions: QUESTIONS }),
    });
    const said = r.ok ? judge(await r.json()) : 'unchecked';
    if (said === 'unchecked') console.error('photo check', r.status);
    return said;
  } catch (e) { console.error('photo check', e); return 'unchecked'; }
}
