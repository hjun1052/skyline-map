// A mail to whoever runs the site when the server itself fails ("When something breaks" in docs/accounts.md). It needs nothing of the
// database, which may be what is broken: the address is a Worker secret, and that one went out is noted in Cloudflare's cache.
import { MAIL, type Mailer } from './mail';

export interface AlertEnv { /** where to; without it nothing is sent */ ALERT_MAIL?: string; EMAIL?: Mailer }
/** no second mail sooner than this. ponytail: every data centre of Cloudflare counts for itself, so a few may come at once */
const QUIET_S = 3600;
const kept = () => (globalThis as { caches?: { default?: Cache } }).caches?.default;

/** logs the error and mails it. Never throws, so it can stand in any `catch` */
export async function alarmed(env: AlertEnv, what: string, e: unknown): Promise<void> {
  console.error(what, e);
  const text = String((e as { message?: unknown } | null)?.message ?? e).slice(0, 300);
  // every deploy cuts off what is running at that moment
  if (!env.ALERT_MAIL || !env.EMAIL || /code was updated/.test(text)) return;
  const at = `${MAIL.site}/alert`;
  try {
    if (await kept()?.match(at)) return;
    await kept()?.put(at, new Response('', { headers: { 'Cache-Control': `max-age=${QUIET_S}` } }));
    const lines = ['서버에서 오류가 났어요. 사람들이 도시 올리기, 좋아요, 댓글 같은 걸 못 하고 있을 수 있어요.', `어디서: ${what}`, `오류: ${text}`, `언제: ${new Date().toISOString()} (UTC)`, '계속 오류가 나도 한 시간 동안은 메일을 더 보내지 않아요.'];
    await env.EMAIL.send({ to: env.ALERT_MAIL, from: MAIL.from, subject: 'Skyline Map 서버 오류', text: lines.join('\n\n'), html: lines.map((l) => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join(''), headers: {} });
  } catch (x) { console.error('alert', (x as { code?: string }).code ?? x); await kept()?.delete(at).catch(() => false); }
}
