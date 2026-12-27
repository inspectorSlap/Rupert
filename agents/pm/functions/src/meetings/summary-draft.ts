import { getGmailApi } from '../gmail/auth';
import { zone } from '../profile/settings';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(s: string): string {
  return escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}

export function summaryToHtml(markdown: string): string {
  const out: string[] = [];
  let depth = 0;
  const closeTo = (d: number) => { while (depth > d) { out.push('</ul>'); depth--; } };
  for (const raw of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const bullet = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      const want = Math.floor(bullet[1].replace(/\t/g, '    ').length / 4) + 1;
      while (depth < want) { out.push('<ul>'); depth++; }
      closeTo(want);
      out.push(`<li>${inline(bullet[2])}</li>`);
      continue;
    }
    closeTo(0);
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) out.push(`<p><b>${inline(heading[1])}</b></p>`);
    else if (line.trim()) out.push(`<p>${inline(line.trim())}</p>`);
  }
  closeTo(0);
  return out.join('\n');
}

function encodeHeader(value: string): string {
  return /^[\x20-\x7E]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export function buildSummaryMime(to: string[], subject: string, summary: string): string {
  const html = summaryToHtml(summary);
  const headers = [
    `To: ${to.join(', ')}`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    'X-Rupert-Author: meeting-summary',
  ];
  const body = Buffer.from(`<div>${html}</div>`, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [...headers, '', body].join('\r\n');
}

const toRaw = (mime: string) => Buffer.from(mime, 'utf8').toString('base64url');

export function summarySubject(title: string, startMs: number, timeZone = zone): string {
  const day = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(startMs));
  return `Notes: ${title} (${day})`;
}

export async function createSummaryDraft(to: string[], subject: string, summary: string): Promise<string> {
  if (!to.length) throw new Error('No attendee addresses for the summary draft');
  const res = await getGmailApi().users.drafts.create({
    userId: 'me',
    requestBody: { message: { raw: toRaw(buildSummaryMime(to, subject, summary)) } },
  }, { retry: false });
  if (!res.data.id) throw new Error('Gmail draft response did not include a draft ID');
  return res.data.id;
}
