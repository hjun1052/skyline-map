// The mail about new comments and likes, and newer maps of liked cities (docs/accounts.md): for those who switched it on, once a day at most, and only when
// there is something they haven't seen. It says how much, never what: other people's words don't go out under our name.
import { isLang, type Lang } from '../src/lang';

export const MAIL = {
  from: { email: 'notify@skylinemap.app', name: 'Skyline Map' }, site: 'https://skylinemap.app',
  /** so many a day; whoever has waited longest comes first, the rest the next day. 3,000 a month are part of Cloudflare's plan */
  perDay: 95,
  /** none sooner than this after the last one, also when the daily run comes twice */
  gap: 20 * 3_600_000,
};
/** what somebody hasn't seen. `claimed`: when that was worked out, which counts as their last mail; `before`: when that was until then. `city`: the name of the reader's own city, when it is all about that one */
export interface Due { account: string; mail: string; lang: Lang; stop: string; comments: string; likes: number; votes: number; updates: number; city: string | null; before: number; turn: number; claimed: number }
/** Cloudflare's Email Service */
export interface Mailer { send(m: { to: string; from: { email: string; name: string }; subject: string; html: string; text: string; headers: Record<string, string> }): Promise<unknown> }

const TEXT: Record<Lang, { /** the subject: about one city of theirs, about more, only about cities they like (`fresh`) */ one: string; many: string; comments: string; likes: string; votes: string; updates: string; fresh: string; go: string; why: string; stop: string; ask: string; button: string; off: string; dead: string }> = {
  en: { one: 'New reactions to {city}', many: 'New reactions on Skyline Map', comments: 'Comments and replies: {n}', likes: 'Likes: {n}', votes: 'Votes in your polls: {n}', updates: 'Updated cities you like: {n}', fresh: 'Cities you like have been updated', go: 'See them', why: 'You asked for this mail on skylinemap.app. It comes once a day at most, and only when there is something new.', stop: 'Stop these mails', ask: 'Stop these mails?', button: 'Stop the mails', off: 'No more mails. Your address has been deleted.', dead: 'This link doesn\'t work any more. If mails still come, switch them off under "Your account".' },
  ko: { one: '{city}에 새 반응이 있어요', many: 'Skyline Map에 새 반응이 있어요', comments: '댓글과 답글 {n}개', likes: '좋아요 {n}개', votes: '투표 참여 {n}명', updates: '업데이트된 좋아요한 도시 {n}곳', fresh: '좋아요한 도시가 업데이트됐어요', go: '보러 가기', why: 'skylinemap.app에서 메일 알림을 켜서 보내 드려요. 새 소식이 있을 때만, 하루에 한 번까지만 보냅니다.', stop: '메일 그만 받기', ask: '이 메일을 그만 받을까요?', button: '그만 받기', off: '이제 메일을 보내지 않아요. 메일 주소도 지웠어요.', dead: '이 링크는 이제 쓸 수 없어요. 메일이 계속 오면 "내 계정"에서 꺼 주세요.' },
  ru: { one: 'Новые отклики: {city}', many: 'Новые отклики на Skyline Map', comments: 'Комментарии и ответы: {n}', likes: 'Отметки «нравится»: {n}', votes: 'Голоса в опросах: {n}', updates: 'Обновлённые города, которые вам нравятся: {n}', fresh: 'Города, которые вам нравятся, обновились', go: 'Посмотреть', why: 'Вы включили эти письма на skylinemap.app. Они приходят не чаще раза в день и только когда есть что-то новое.', stop: 'Отписаться', ask: 'Отписаться от этих писем?', button: 'Отписаться', off: 'Писем больше не будет. Ваш адрес удалён.', dead: 'Эта ссылка больше не работает. Если письма продолжают приходить, отключите их в разделе «Ваш аккаунт».' },
  zh: { one: '{city} 有新的反馈', many: 'Skyline Map 上有新的反馈', comments: '评论和回复：{n}', likes: '点赞：{n}', votes: '投票：{n}', updates: '您点赞的城市有更新：{n}', fresh: '您点赞的城市有更新', go: '去看看', why: '您在 skylinemap.app 开启了邮件通知。仅在有新消息时发送，每天最多一封。', stop: '不再接收', ask: '不再接收这些邮件？', button: '不再接收', off: '不会再发送邮件，您的邮箱地址已删除。', dead: '此链接已失效。如仍收到邮件，请在“您的账号”中关闭。' },
};
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const put = (s: string, v: string | number) => s.replace(/\{\w+\}/, () => String(v));

export function letter(d: Due) {
  const T = TEXT[d.lang], own = d.comments !== '0' || d.likes || d.votes, subject = d.city ? put(T.one, d.city) : own ? T.many : T.fresh, stop = `${MAIL.site}/account/stop?t=${d.stop}&l=${d.lang}`, go = `${MAIL.site}/?news`;
  const lines = [...(d.comments !== '0' ? [put(T.comments, d.comments)] : []), ...(d.likes ? [put(T.likes, d.likes)] : []), ...(d.votes ? [put(T.votes, d.votes)] : []), ...(d.updates ? [put(T.updates, d.updates)] : [])];
  return {
    to: d.mail, from: MAIL.from, subject,
    text: `${subject}\n\n${lines.join('\n')}\n\n${T.go}: ${go}\n\n${T.why}\n${T.stop}: ${stop}\n`,
    html: `<!doctype html><html lang="${d.lang}"><body style="margin:0;padding:24px;font:16px/1.5 -apple-system,'Segoe UI',Roboto,sans-serif;color:#202124"><div style="max-width:480px;margin:0 auto">
<img src="${MAIL.site}/icon-192.png" width="40" height="40" alt="Skyline Map"><h1 style="font-size:20px;margin:16px 0 8px">${esc(subject)}</h1>
<p style="margin:0 0 20px">${lines.map(esc).join('<br>')}</p>
<p style="margin:0 0 28px"><a href="${go}" style="display:inline-block;padding:10px 20px;border-radius:20px;background:#1a73e8;color:#fff;text-decoration:none">${esc(T.go)}</a></p>
<p style="margin:0;font-size:13px;color:#5f6368">${esc(T.why)} <a href="${esc(stop)}" style="color:#5f6368">${esc(T.stop)}</a></p></div></body></html>`,
    // mail programs show their own button for this, which posts to the address
    headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

/** the page behind "Stop these mails". Only its button stops them: mail programs open links by themselves, to look for viruses */
export function stopPage(url: URL, /** null: not pressed yet; false: nobody has this link */ stopped: boolean | null): Response {
  const l = url.searchParams.get('l'), lang = isLang(l) ? l : 'en', T = TEXT[lang];
  return new Response(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>Skyline Map</title>
<p>${esc(stopped === null ? T.ask : stopped ? T.off : T.dead)}</p>${stopped !== null ? '' : `<form method="post"><button>${esc(T.button)}</button></form>`}<p><a href="/">Skyline Map</a></p></html>`, { status: stopped === false ? 404 : 200, headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  } });
}

/** `next`: whoever comes after `last`, claimed at that moment, so that no other run takes them too; null when nobody is left or the day's mails are used up. `back`: it didn't go out, their turn comes again */
interface Book { next(last: Due | null): Promise<Due | null>; back(d: Due, failed: boolean): Promise<void>; unmail(account: string): Promise<void> }
/** the daily run. One at a time: who has switched it off meanwhile gets none, and what is new meanwhile is in the next one */
export async function sendMails(book: Book, mailer: Mailer): Promise<number> {
  let n = 0, bad = 0;
  for (let d = await book.next(null); d; d = await book.next(d)) {
    try { await mailer.send(letter(d)); n++; bad = 0; }
    catch (e) {
      const code = (e as { code?: string }).code ?? 'unknown';
      console.error('mail', code); // never the address
      if (code === 'E_RECIPIENT_SUPPRESSED') { await book.unmail(d.account); continue; } // it bounced, or was called spam
      const full = code.includes('LIMIT'); // the day's limit: not this one's fault, they are the first tomorrow
      await book.back(d, !full);
      if (code === 'E_DELIVERY_FAILED' || code === 'E_VALIDATION_ERROR') continue;
      if (full || ++bad === 3) break; // or nothing works: the rest tomorrow. One that fails must not cost the others theirs, today and every day
    }
  }
  return n;
}
