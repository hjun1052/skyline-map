// Notifications from the browser (Web Push, docs/accounts.md), for those who switch them on in a browser: a comment or a reply at once,
// likes, votes and newer maps with the daily run. What we send to the browser maker's service is empty: public/sw.js asks us what is new
// when it arrives, with the reader's own session, so nobody in between learns more than that there is something.
import { b64 } from './room-core';
import type { Lang } from '../src/lang';
import type { News } from './talk-core';

export const PUSH = {
  site: 'https://skylinemap.app',
  /** none for another comment sooner than this after the last one; the daily run says what came meanwhile */
  gap: 10 * 60_000,
  /** so long the service keeps one for a browser that isn't running, in seconds */
  ttl: 86_400,
};
/** where browsers let themselves be reached: Chrome, every other Chromium that isn't Google's stable Chrome (jmt17), Edge (also WNS), Firefox, Safari. The address comes from the page, and we must not be made to write anywhere else */
const HOST = /^(fcm\.googleapis\.com|jmt17\.google\.com|[a-z0-9-]+\.notify\.windows\.com|([a-z0-9-]+\.)?push\.services\.mozilla\.com|([a-z0-9-]+\.)?push\.apple\.com)$/;
export function endpoint(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  try { const u = new URL(raw); return u.protocol === 'https:' && !u.port && !u.username && !u.password && HOST.test(u.hostname) ? u.href : null; } catch { return null; }
}

/** VAPID_KEY is a private P-256 key as JSON (JWK). `pub`: what browsers are given, so that only we can write to them */
export function keyOf(secret?: string): { jwk: JsonWebKey; pub: string } | null {
  if (!secret) return null;
  try {
    const { kty, crv, x, y, d } = JSON.parse(secret) as Record<string, string>, raw = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const point = '\x04' + raw(x) + raw(y);
    return kty === 'EC' && crv === 'P-256' && d && point.length === 65 ? { jwk: { kty, crv, x, y, d }, pub: b64(Uint8Array.from(point, (c) => c.charCodeAt(0))) } : null;
  } catch { return null; }
}
/** the statement that it is us (RFC 8292), for one service, for twelve hours */
export async function statement(key: { jwk: JsonWebKey; pub: string }, to: string, now: number): Promise<string> {
  const text = (o: object) => b64(new TextEncoder().encode(JSON.stringify(o))), alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const said = `${text({ typ: 'JWT', alg: 'ES256' })}.${text({ aud: new URL(to).origin, exp: Math.floor(now / 1000) + 43_200, sub: PUSH.site })}`;
  const sign = await crypto.subtle.importKey('jwk', key.jwk, alg, false, ['sign']);
  return `vapid t=${said}.${b64(await crypto.subtle.sign(alg, sign, new TextEncoder().encode(said)))}, k=${key.pub}`;
}
/** rings these browsers. `reached`: the service took it; `gone`: there is no such browser any more; the others may work another time. An address is never logged */
export async function ring(to: string[], key: { jwk: JsonWebKey; pub: string }, send: typeof fetch = fetch): Promise<{ reached: string[]; gone: string[] }> {
  const reached: string[] = [], gone: string[] = [];
  for (let i = 0; i < to.length; i += 20) await Promise.all(to.slice(i, i + 20).map(async (e) => {
    try {
      // `Topic`: of several that wait for a browser, it gets the last
      const r = await send(e, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { Authorization: await statement(key, e, Date.now()), TTL: String(PUSH.ttl), Topic: 'news' } });
      if (r.status === 404 || r.status === 410) gone.push(e); else if (r.ok) reached.push(e); else console.error('push', new URL(e).hostname, r.status);
    } catch { console.error('push', new URL(e).hostname, 'unreachable'); }
  }));
  return { reached, gone };
}

type Words = Record<News['kind'], string> & { more: string; none: string };
// as src/share-ui.ts says them in the list
const TEXT: Record<Lang, Words> = {
  en: { comment: '{by} commented on {city}', reply: '{by} replied to you in {city}', voted: 'Votes in your poll in {city}: {n}', loved: 'The mayor of {city} likes your comment', liked: 'Likes for your comment in {city}: {n}', 'city-liked': 'Likes for {city}: {n}', updated: '{city}, a city you like, has been updated', more: 'And {n} more', none: 'See what is new' },
  ko: { comment: '{by}님이 {city}에 댓글을 남겼어요', reply: '{by}님이 {city}에서 답글을 남겼어요', voted: '{city} 투표에 {n}명이 참여했어요', loved: '{city} 시장이 내 댓글을 좋아해요', liked: '{city}에 쓴 내 댓글을 {n}명이 좋아해요', 'city-liked': '{city}: {n}명이 좋아해요', updated: '좋아요한 도시가 업데이트됐어요: {city}', more: '외 {n}개', none: '새 소식이 있는지 확인해 보세요' },
  ru: { comment: '{by}: комментарий к городу {city}', reply: '{by} отвечает вам в городе {city}', voted: 'Голоса в вашем опросе, {city}: {n}', loved: 'Мэру города {city} нравится ваш комментарий', liked: 'Отметки «нравится» вашему комментарию, {city}: {n}', 'city-liked': 'Отметки «нравится», {city}: {n}', updated: 'Город {city}, который вам нравится, обновился', more: 'И ещё {n}', none: 'Посмотрите, что нового' },
  zh: { comment: '{by} 评论了 {city}', reply: '{by} 在 {city} 回复了你', voted: '{city} 的投票已有 {n} 人参与', loved: '{city} 的市长赞了你的评论', liked: '{n} 人赞了你在 {city} 的评论', 'city-liked': '{n} 人赞了 {city}', updated: '你点赞的城市 {city} 有更新', more: '还有 {n} 条', none: '看看有什么新消息' },
};
export interface Note { title: string; body: string; url: string }
/** what the browser shows: the newest thing its reader hasn't seen, and how many more there are */
export function note(fresh: News[], lang: Lang): Note {
  const T = TEXT[lang], [x] = fresh, more = fresh.length - 1;
  if (!x) return { title: 'Skyline Map', body: T.none, url: '/?news' };
  const v: Record<string, unknown> = { by: x.by, city: x.name, n: x.n };
  return { title: T[x.kind].replace(/\{(\w+)\}/g, (_, k: string) => String(v[k])), body: [...(x.text ? [x.text] : []), ...(more ? [T.more.replace('{n}', String(more))] : [])].join('\n'), url: more ? '/?news' : `/c/${x.city}${x.comment ? `?comment=${x.comment}` : ''}` };
}
