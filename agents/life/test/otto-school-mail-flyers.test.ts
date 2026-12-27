import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { flyerParts, readFlyers, cleanOcrText, FLYER_LIMITS, type FlyerPart } from '../src/gmail/personal-mail';
import { mailForPrompt, unreadFlyers, flyerColumn, composePush } from '../src/otto/school-mail-interpret';
const PTA_PAYLOAD = {
  mimeType: 'multipart/mixed',
  parts: [
    { mimeType: 'multipart/alternative', filename: '', body: { size: 0 }, parts: [
      { mimeType: 'text/plain', filename: '', body: { size: 1200, data: 'eA' } },
      { mimeType: 'text/html', filename: '', body: { size: 5400, data: 'eA' } },
    ] },
    { mimeType: 'application/pdf', filename: 'Picnic Flyer.pdf', body: { size: 3100000, attachmentId: 'att-1' } },
    { mimeType: 'application/pdf', filename: 'Trunk_or_Treat_Reminders.pdf', body: { size: 3200000, attachmentId: 'att-2' } },
  ],
};
const TRUNK_OCR = 'TRUNKOR TREAT\nREMINDERS\nParking opens at noon.\nPlease use the east lot.\n\n\n\nNo entrance for Trick or\nTreaters before 5 PM.';

const noFetch = async () => Buffer.from('pdf-bytes');

describe('finding flyers in an email', () => {
  it('finds both PDF attachments of the sample PTA email, and not the body parts', () => {
    const parts = flyerParts(PTA_PAYLOAD);
    expect(parts.map(p => [p.filename, p.mimeType, p.attachmentId])).toEqual([
      ['Picnic Flyer.pdf', 'application/pdf', 'att-1'],
      ['Trunk_or_Treat_Reminders.pdf', 'application/pdf', 'att-2'],
    ]);
  });
  it('finds PNG and JPG flyers (the PTA attaches those too)', () => {
    const parts = flyerParts({ mimeType: 'multipart/mixed', parts: [
      { mimeType: 'image/png', filename: 'trunk flyer.png', body: { size: 1963285, attachmentId: 'a' } },
      { mimeType: 'image/jpeg', filename: 'Fall Mini Photos.jpg', body: { size: 3551276, attachmentId: 'b' } },
    ] });
    expect(parts.map(p => p.mimeType)).toEqual(['image/png', 'image/jpeg']);
  });
  it('a PDF sent as application/octet-stream is still a PDF (by its extension)', () => {
    const [p] = flyerParts({ mimeType: 'application/octet-stream', filename: 'Spirit Week.PDF', body: { size: 90_000, attachmentId: 'a' } });
    expect(p.mimeType).toBe('application/pdf');
  });
  it('skips small images: logos and signatures are not flyers', () => {
    expect(flyerParts({ mimeType: 'image/png', filename: 'logo.png', body: { size: FLYER_LIMITS.minImageBytes - 1, attachmentId: 'a' } })).toEqual([]);
  });
  it('keeps a large inline image with no filename (a flyer pasted into the body)', () => {
    const [p] = flyerParts({ mimeType: 'image/jpeg', filename: '', body: { size: 400_000, data: 'eA' } });
    expect(p.filename).toBe('inline image (image/jpeg)');
    expect(p.data).toBe('eA');
  });
  it('ignores Word documents and other types', () => {
    expect(flyerParts({ mimeType: 'application/msword', filename: 'form.doc', body: { size: 90_000, attachmentId: 'a' } })).toEqual([]);
  });
});

describe('reading flyers', () => {
  const part = (o: Partial<FlyerPart> = {}): FlyerPart => ({ filename: 'Spirit Week.pdf', mimeType: 'application/pdf', bytes: 200_000, attachmentId: 'a', ...o });

  it('keeps the OCR text of a flyer that reads', async () => {
    const [a] = await readFlyers('m1', [part()], noFetch, async () => TRUNK_OCR);
    expect(a.status).toBe('read');
    expect(a.text).toContain('No entrance for Trick or\nTreaters before 5 PM.');
    expect(a.text).not.toMatch(/\n\n\n/);
  });
  it('a flyer with no readable text is "no_text", with a reason, not dropped', async () => {
    const [a] = await readFlyers('m1', [part()], noFetch, async () => '  \n ');
    expect(a).toMatchObject({ status: 'no_text', reason: 'no readable text found on it' });
  });
  it('an OCR failure is "failed" with the error, and the other flyers are still read', async () => {
    let n = 0;
    const out = await readFlyers('m1', [part({ filename: 'a.pdf' }), part({ filename: 'b.pdf' })], noFetch, async () => {
      if (n++ === 0) throw new Error('Vision: quota exceeded');
      return 'Wear green Friday Nov 13';
    });
    expect(out.map(a => a.status)).toEqual(['failed', 'read']);
    expect(out[0].reason).toContain('quota exceeded');
  });
  it('a flyer over the size limit is skipped with the reason, never downloaded', async () => {
    let fetched = false;
    const [a] = await readFlyers('m1', [part({ bytes: FLYER_LIMITS.maxBytes + 1 })], async () => { fetched = true; return Buffer.from(''); }, async () => 'x');
    expect(a.status).toBe('skipped');
    expect(fetched).toBe(false);
  });
  it('reads at most the first few flyers; the rest are listed as skipped', async () => {
    const parts = Array.from({ length: FLYER_LIMITS.maxPerEmail + 1 }, (_, i) => part({ filename: `f${i}.pdf` }));
    const out = await readFlyers('m1', parts, noFetch, async () => 'Pajama day Friday Nov 20');
    expect(out.filter(a => a.status === 'read')).toHaveLength(FLYER_LIMITS.maxPerEmail);
    expect(out[FLYER_LIMITS.maxPerEmail].status).toBe('skipped');
  });
  it('caps a long flyer', () => {
    expect(cleanOcrText('x'.repeat(50), 10)).toBe('xxxxxxxxxx\n[…truncated]');
  });
});

describe('what the reader sees', () => {
  it('the flyer text follows the email body, named, with a note that it came from an image', () => {
    const p = mailForPrompt('See the attached flyer!', [
      { filename: 'Spirit Week.pdf', mimeType: 'application/pdf', bytes: 1, status: 'read', text: 'MON 11/16 PAJAMA DAY' },
    ]);
    expect(p).toContain('See the attached flyer!');
    expect(p).toContain('ATTACHED FLYER "Spirit Week.pdf" (text read from the image');
    expect(p).toContain('MON 11/16 PAJAMA DAY');
  });
  it('a flyer that could not be read is still named, with why, so the reader does not guess', () => {
    const p = mailForPrompt('Flyer attached.', [
      { filename: 'scan.pdf', mimeType: 'application/pdf', bytes: 1, status: 'no_text', reason: 'no readable text found on it' },
    ]);
    expect(p).toContain('ATTACHED FLYER "scan.pdf": not read (no readable text found on it).');
  });
  it('mail ingested before flyers were read is unchanged', () => {
    expect(mailForPrompt('Wear green Friday!')).toBe('Wear green Friday!');
  });
  it('the lens column names each flyer and its status', () => {
    expect(flyerColumn([
      { filename: 'a.pdf', mimeType: 'application/pdf', bytes: 1, status: 'read', text: 'x' },
      { filename: 'b.png', mimeType: 'image/png', bytes: 1, status: 'failed', reason: 'boom' },
    ])).toBe('a.pdf:read; b.png:failed');
    expect(flyerColumn(undefined)).toBe('none');
  });
});

describe('Operator hears about a flyer that was not read', () => {
  const unread = unreadFlyers([
    { filename: 'scan.pdf', mimeType: 'application/pdf', bytes: 1, status: 'no_text', reason: 'no readable text found on it' },
    { filename: 'ok.pdf', mimeType: 'application/pdf', bytes: 1, status: 'read', text: 'x' },
  ]);

  it('lists only the flyers that were not read', () => {
    expect(unread).toEqual([{ filename: 'scan.pdf', reason: 'no readable text found on it' }]);
  });
  it('pushes even when nothing went on the kiosk', () => {
    const p = composePush('Spirit Week!', [], unread);
    expect(p?.title).toBe('Otto · school email, check this');
    expect(p?.body).toContain(`Couldn't read the attached "scan.pdf" (no readable text found on it); check it yourself.`);
    expect(p?.body).not.toContain('undo');
  });
  it('an email whose flyers all read, with nothing for the kiosk, stays quiet', () => {
    expect(composePush('PTA minutes', [], [])).toBeNull();
  });
});
