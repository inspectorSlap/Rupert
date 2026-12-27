import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import {
  gateItem, parseExtraction, composePush, calendarLines, EXTRACT_TOOL,
  type SchoolItem, type GateContext,
} from '../src/otto/school-mail-interpret';
import { noteStored } from '../src/otto/edits';
import { verifyOutcome } from '../src/otto/verify';
import { parseSender, senderQuery, senderAllowed } from '../src/otto/school-mail-settings';
import { extractText, htmlToText, addressOf } from '../src/gmail/personal-mail';

const CTX: GateContext = { today: '2026-11-08', grade: 4 };
const item = (o: Partial<SchoolItem>): SchoolItem => ({
  date: '2026-11-13', kind: 'dress_up', label: 'Wear green', audience: 'all', evidence: 'Wear green this Friday!', ...o,
});

describe('requirements: what goes on Child\'s kiosk', () => {
  it('a wear-green day for everyone becomes a whole-day note for that date, with no time', () => {
    const g = gateItem(item({}), CTX);
    expect(g.ok).toBe(true);
    if (!g.ok) return;
    expect(g.write.oneoff).toEqual({ id: 'mail-wear-green-2026-11-13', date: '2026-11-13', label: 'Wear green', source: 'manual', kind: 'note', scope: 'day', ops: [] });
    expect(typeof g.write.edit.proof).toBe('function');   // read from the stored schedule, not a compiled day
    expect(g.write.summary).toBe('Wear green, Fri Nov 13');
  });

  it('spirit week: each day is its own entry', () => {
    const days = ['2026-11-16', '2026-11-17', '2026-11-18'].map((date, i) => gateItem(item({ date, label: ['Pajama day', 'Crazy hair day', 'Jersey day'][i] }), CTX));
    expect(days.every(d => d.ok)).toBe(true);
    expect(new Set(days.map(d => d.ok && d.write.oneoff.id)).size).toBe(3);
  });

  it('skips a date that has passed', () => {
    expect(gateItem(item({ date: '2026-11-06' }), CTX)).toEqual({ ok: false, reason: 'already past' });
  });

  it('allows today', () => {
    expect(gateItem(item({ date: '2026-11-08' }), CTX).ok).toBe(true);
  });

  it('takes items months out: no horizon (Bagel Day 12/23, pizza days into May)', () => {
    expect(gateItem(item({ date: '2026-12-23', label: 'Bagel Day' }), CTX).ok).toBe(true);
    expect(gateItem(item({ date: '2027-05-11', label: 'PTA pizza day' }), CTX).ok).toBe(true);
  });

  it('skips an item with no real date', () => {
    expect(gateItem(item({ date: 'next week' }), CTX).ok).toBe(false);
  });

  it('skips parents-only items', () => {
    expect(gateItem(item({ kind: 'event', audience: 'parents_only', label: 'PTA meeting' }), CTX))
      .toEqual({ ok: false, reason: 'for parents, not Child' });
  });

  it('takes grade-specific items only for his grade', () => {
    expect(gateItem(item({ audience: 'grades', grades: [4, 5] }), CTX).ok).toBe(true);
    expect(gateItem(item({ audience: 'grades', grades: [2] }), CTX)).toEqual({ ok: false, reason: "for grade 2, not Child's (4)" });
    expect(gateItem(item({ audience: 'grades', grades: [] }), CTX).ok).toBe(false);
  });

  it('skips kind none', () => {
    expect(gateItem(item({ kind: 'none' }), CTX).ok).toBe(false);
  });

  it('a school event needs no time: book fair is a day note', () => {
    const g = gateItem(item({ kind: 'event', label: 'Book fair', date: '2026-11-17' }), CTX);
    expect(g.ok && g.write.oneoff).toMatchObject({ kind: 'note', date: '2026-11-17', label: 'Book fair', ops: [] });
    const timed = gateItem(item({ kind: 'event', label: 'Halloween parade', at: '14:40' }), CTX);
    expect(timed.ok && timed.write.oneoff.kind).toBe('note');
  });

  it('bring-item days are day notes too', () => {
    const g = gateItem(item({ kind: 'bring_item', label: 'Bring a canned good' }), CTX);
    expect(g.ok && g.write.oneoff.kind).toBe('note');
  });

  it('no school becomes a day off, verified by School being gone', () => {
    const g = gateItem(item({ kind: 'no_school', label: 'No school: Veterans Day', date: '2026-11-11' }), CTX);
    expect(g.ok && g.write.oneoff.ops).toEqual([{ op: 'setFrame', frame: 'open' }]);
    expect(g.ok && g.write.edit.proof).toMatchObject({ kind: 'absent', id: 'school' });
    expect(g.ok && g.write.oneoff.id).toBe('mail-day-off-2026-11-11');
  });

  it('a half day is a 1:00 PM pickup: School ends at 13:00, checked on the compiled day', () => {
    const g = gateItem(item({ kind: 'early_dismissal', label: 'Half day', date: '2026-11-25' }), CTX);
    expect(g.ok && g.write.oneoff).toMatchObject({ id: 'mail-half-day-2026-11-25', ops: [{ op: 'adjustSchool', end: '13:00' }] });
    expect(g.ok && g.write.edit.proof).toMatchObject({ kind: 'bounds', id: 'school', end: '13:00' });
    expect(g.ok && g.write.summary).toBe('Half day, 1:00 PM pickup, Wed Nov 25');
  });

  it('a pickup time the email states wins over 1:00 PM', () => {
    const g = gateItem(item({ kind: 'early_dismissal', label: 'Early dismissal', end: '12:45' }), CTX);
    expect(g.ok && g.write.edit.proof).toMatchObject({ kind: 'bounds', id: 'school', end: '12:45' });
  });

  it("a day note is only reported set when Otto's stored schedule holds it as written", () => {
    const g = gateItem(item({}), CTX);
    if (!g.ok) throw new Error('expected ok');
    const note = g.write.oneoff;
    expect(noteStored([note], note).verified).toBe(true);
    expect(noteStored([], note)).toMatchObject({ verified: false });
    expect(noteStored([{ ...note, kind: undefined }], note)).toMatchObject({ verified: false });
    expect(noteStored([{ ...note, date: '2026-11-14' }], note)).toMatchObject({ verified: false });
  });

  it('a day off is still confirmed on the compiled day', () => {
    const g = gateItem(item({ kind: 'no_school', label: 'No school', date: '2026-11-11' }), CTX);
    if (!g.ok || typeof g.write.edit.proof === 'function') throw new Error('expected a compiled check');
    expect(verifyOutcome([{ id: 'school', label: 'School', kind: 'school', start: '08:30' }] as any, g.write.edit.proof).verified).toBe(false);
    expect(verifyOutcome([] as any, g.write.edit.proof).verified).toBe(true);
  });
});

describe('parseExtraction', () => {
  const resp = (input: unknown) => [{ type: 'tool_use', name: EXTRACT_TOOL.name, input }];

  it('keeps well-formed items and drops malformed ones', () => {
    const x = parseExtraction(resp({
      reason: 'Spirit week',
      items: [
        { date: '2026-11-16', kind: 'dress_up', label: 'Pajama day', audience: 'all', evidence: 'Monday: pajama day' },
        { date: '2026-11-17', kind: 'party', label: 'x', audience: 'all', evidence: '' },
        { date: '2026-11-18', kind: 'dress_up', label: '', audience: 'all', evidence: '' },
        { date: '2026-11-19', kind: 'dress_up', label: 'Hat day', audience: 'everyone', evidence: '' },
      ],
    }));
    expect(x.items.map(i => i.label)).toEqual(['Pajama day', 'Hat day']);
    expect(x.items[1].audience).toBe('all');
  });

  it('throws when the model did not call the tool (infra retry, nothing recorded)', () => {
    expect(() => parseExtraction([{ type: 'text', text: 'Wear green Friday' }])).toThrow();
  });
});

describe('composePush', () => {
  it('reports only what was verified, and says plainly what failed', () => {
    const p = composePush('Spirit Week!', [
      { date: '2026-11-16', kind: 'dress_up', label: 'Pajama day', outcome: 'applied', reason: 'Pajama day, Mon Nov 16' },
      { date: '2026-11-17', kind: 'dress_up', label: 'Hat day', outcome: 'failed', reason: 'not on the compiled day' },
      { date: '2026-11-20', kind: 'event', label: 'PTA meeting', outcome: 'skipped', reason: 'for parents, not Child' },
    ])!;
    expect(p.body).toContain("On Child's kiosk ✓: Pajama day, Mon Nov 16.");
    expect(p.body).toContain('Did NOT reach the kiosk: Hat day');
    expect(p.body).not.toContain('PTA meeting');
    expect(p.title).toContain('check this');
  });

  it('stays quiet when nothing in the email was for Child', () => {
    expect(composePush('PTA minutes', [{ date: '2026-11-20', kind: 'event', label: 'Meeting', outcome: 'skipped', reason: 'for parents' }])).toBeNull();
  });
});

describe('calendarLines', () => {
  it('gives the weekday for every date so the model never computes one', () => {
    expect(calendarLines('2026-11-10', 4)).toBe('Tue 2026-11-10, Wed 2026-11-11, Thu 2026-11-12, Fri 2026-11-13');
  });
});

describe('sender allowlist', () => {
  it('accepts addresses and @domains, lower-cased', () => {
    expect(parseSender(' PTA@pta.example.test ')).toBe('pta@pta.example.test');
    expect(parseSender('@school.example.test')).toBe('@school.example.test');
    expect(() => parseSender('Example School')).toThrow();
  });
  it('matches exact addresses and any address at a listed domain', () => {
    const s = ['pta@pta.example.test', '@school.example.test'];
    expect(senderAllowed('PTA@pta.example.test', s)).toBe(true);
    expect(senderAllowed('principal@school.example.test', s)).toBe(true);
    expect(senderAllowed('pta@other.example.test', s)).toBe(false);
    expect(senderAllowed('x@notschool.example.test.evil.test', s)).toBe(false);
  });
  it('builds the Gmail search, or none without senders', () => {
    expect(senderQuery(['pta@pta.example.test', '@school.example.test'])).toBe('from:(pta@pta.example.test OR school.example.test) newer_than:30d');
    expect(senderQuery([])).toBeNull();
  });
});

describe('mail text', () => {
  const b64 = (s: string) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');

  it('prefers text/plain', () => {
    expect(extractText({ mimeType: 'multipart/alternative', parts: [
      { mimeType: 'text/plain', body: { data: b64('Wear green Friday!') } },
      { mimeType: 'text/html', body: { data: b64('<p>Wear <b>green</b> Friday!</p>') } },
    ] })).toBe('Wear green Friday!');
  });
  it('falls back to HTML converted to text', () => {
    expect(extractText({ mimeType: 'text/html', body: { data: b64('<style>p{}</style><p>Spirit week</p><ul><li>Mon: PJs</li><li>Tue: hats</li></ul>') } }))
      .toBe('Spirit week\n• Mon: PJs\n• Tue: hats');
  });
  it('caps long mail', () => {
    expect(extractText({ mimeType: 'text/plain', body: { data: b64('x'.repeat(50)) } }, 10)).toBe('xxxxxxxxxx\n[…truncated]');
  });
  it('reads the address out of a From header', () => {
    expect(addressOf('Example PTA <PTA@pta.example.test>')).toBe('pta@pta.example.test');
    expect(addressOf('pta@pta.example.test')).toBe('pta@pta.example.test');
  });
  it('decodes entities', () => {
    expect(htmlToText('Don&rsquo;t forget &amp; bring a can')).toBe("Don't forget & bring a can");
  });
});
