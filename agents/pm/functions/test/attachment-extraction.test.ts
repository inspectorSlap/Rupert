import { describe, it, expect } from 'vitest';
import { collectAttachmentParts } from '../src/gmail/reader';
import { MAX_ATTACHMENT_BYTES } from '../src/utils/constants';

const hdr  = (name: string, value: string) => ({ name, value });
const data = (s: string) => Buffer.from(s).toString('base64');
const names = (payload: any): string[] => collectAttachmentParts(payload).map((p: any) => p.filename);

describe('collectAttachmentParts', () => {
  const check = (label: string, cond: boolean) => it(label, () => expect(cond).toBe(true));

  const c1 = {
    mimeType: 'multipart/mixed',
    parts: [
      { mimeType: 'text/plain', body: { size: 10, data: data('see attached') } },
      {
        mimeType: 'image/png',
        headers: [hdr('Content-Type', 'image/png; name="screenshot.png"'), hdr('Content-Disposition', 'inline'), hdr('Content-ID', '<img001>')],
        body: { size: 50_000, attachmentId: 'att1' },
      },
    ],
  };
  check('inline image named via Content-Type name= is collected', names(c1).includes('screenshot.png'));

  const c2 = {
    mimeType: 'multipart/mixed',
    parts: [
      { mimeType: 'text/plain', body: { size: 5, data: data('fwd') } },
      {
        mimeType: 'message/rfc822',
        parts: [
          {
            mimeType: 'multipart/mixed',
            parts: [
              { mimeType: 'text/plain', body: { size: 3, data: data('orig') } },
              { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: 'stores.xlsx', body: { size: 200_000, attachmentId: 'att2' } },
            ],
          },
        ],
      },
    ],
  };
  check('attachment nested in a forwarded message is collected', names(c2).includes('stores.xlsx'));

  const c3 = { mimeType: 'multipart/mixed', parts: [ { mimeType: 'application/pdf', filename: 'brief.pdf', body: { size: 1_000, attachmentId: 'att3' } } ] };
  check('ordinary top-level attachment is collected', names(c3).includes('brief.pdf'));

  const c4 = { mimeType: 'multipart/related', parts: [ { mimeType: 'text/html', headers: [hdr('Content-Type', 'text/html; name="body.html"'), hdr('Content-Disposition', 'inline')], body: { size: 4_000, data: data('<html>') } } ] };
  check('inline non-image HTML blob is excluded', !names(c4).includes('body.html'));

  const c5 = { mimeType: 'multipart/related', parts: [ { mimeType: 'image/gif', headers: [hdr('Content-Disposition', 'inline'), hdr('Content-ID', '<pixel>')], body: { size: 43, data: data('gif') } } ] };
  check('nameless tracking pixel is excluded', names(c5).length === 0);

  const c6 = { mimeType: 'multipart/mixed', parts: [ { mimeType: 'application/zip', filename: 'huge.zip', body: { size: MAX_ATTACHMENT_BYTES + 1, attachmentId: 'att6' } } ] };
  check('oversized attachment is skipped', !names(c6).includes('huge.zip'));

  const c7 = {
    mimeType: 'multipart/mixed',
    parts: [
      {
        mimeType: 'message/rfc822',
        filename: 'forwarded.eml',
        headers: [hdr('Content-Type', 'message/rfc822; name="forwarded.eml"'), hdr('Content-Disposition', 'attachment; filename="forwarded.eml"')],
        body: { size: 300_000, attachmentId: 'attWrap' },
        parts: [ { mimeType: 'image/jpeg', filename: 'inner.jpg', body: { size: 80_000, attachmentId: 'attInner' } } ],
      },
    ],
  };
  const n7 = names(c7);
  check('inner file of a forwarded .eml is collected', n7.includes('inner.jpg'));
  check('forwarded .eml wrapper is not double-captured', !n7.includes('forwarded.eml'));

  const c8 = { mimeType: 'multipart/mixed', parts: [ { mimeType: 'application/pdf', headers: [hdr('Content-Type', 'application/pdf'), hdr('Content-Disposition', "attachment; filename*=UTF-8''weekly%20report.pdf")], body: { size: 1_000, attachmentId: 'att8' } } ] };
  check('RFC 2231 extended filename is decoded', names(c8).includes('weekly report.pdf'));

  const c9 = { mimeType: 'multipart/related', parts: [ { mimeType: 'image/png', headers: [hdr('Content-Type', 'image/png; name="logo.png"'), hdr('Content-Disposition', 'inline'), hdr('Content-ID', '<logo>')], body: { size: 5_000, attachmentId: 'att9' } } ] };
  check('small inline image (signature logo) is filtered', !names(c9).includes('logo.png'));

  const c10 = { mimeType: 'multipart/related', parts: [ { mimeType: 'image/png', headers: [hdr('Content-Type', 'image/png; name="client-shot.png"'), hdr('Content-Disposition', 'inline'), hdr('Content-ID', '<shot>')], body: { size: 60_000, attachmentId: 'att10' } } ] };
  check('large inline image (screenshot) is kept', names(c10).includes('client-shot.png'));

  const c11 = { mimeType: 'multipart/mixed', parts: [ { mimeType: 'image/png', filename: 'tiny-diagram.png', headers: [hdr('Content-Disposition', 'attachment; filename="tiny-diagram.png"')], body: { size: 5_000, attachmentId: 'att11' } } ] };
  check('small image as explicit attachment is kept', names(c11).includes('tiny-diagram.png'));
});
