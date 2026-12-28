// Where the operator is, in the top bar, and the place question pinned on Home (hosting/modules/place-chip.js,
// hosting/modules/place-ask.js). The chip: green HOME, amber AWAY; its tray says where Rupert thinks he is and his last
// stop. The question: pinned from the moment he got home, labelled with that time, drawn from the listener.
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// @ts-ignore plain ES modules from hosting/, no types
(await import('../hosting/modules/local-time.js')).follow('America/New_York');
const pc = await import('../hosting/modules/place-chip.js');
// @ts-ignore
const pa = await import('../hosting/modules/place-ask.js');
const read = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8');

// 2026-12-10 18:50 ET
const NOW = Date.parse('2026-12-10T23:50:00Z');
const ts = (iso: string) => ({ toMillis: () => Date.parse(iso) });

describe('the location chip', () => {
  it('green Home, amber Away, grey before the first fix', () => {
    expect(pc.placeChip({ device: { atHome: true } })).toMatchObject({ tone: 'green', label: 'Home' });
    expect(pc.placeChip({ device: { atHome: false } })).toMatchObject({ tone: 'amber', label: 'Away' });
    expect(pc.placeChip(null).tone).toBe('grey');
    expect(pc.placeChip({ device: {} }).tone).toBe('grey');
  });
  it('the tray: where he is now, the last stop with its times, and the Data page', () => {
    const html = pc.renderPlacePull({
      device: { atHome: false, movementState: 'stationary', distMeters: 3200, updatedAt: '2026-12-10T23:46:00Z' },
      stops: [{ placeName: "Shop Example's Corner", placeConfident: false, arrivedAt: '2026-12-10T22:01:00Z', leftAt: '2026-12-10T22:25:00Z', signal: { dwellMin: 24 } }],
    }, NOW);
    expect(html).toContain('<b>Away</b>');
    expect(html).toContain('2.0 mi from home');
    expect(html).toContain('Last location 4 min ago');
    expect(html).toContain('Shop Example&#39;s Corner');
    expect(html).toContain('not confirmed');
    expect(html).toContain('Today · 5:01 PM to 5:25 PM · 24 min');
    expect(html).toContain('data-place-data');
  });
  it('home says Home, and no last stop when there is none', () => {
    const html = pc.renderPlacePull({ device: { atHome: true, distMeters: 20 }, stops: [] }, NOW);
    expect(html).toContain('<b>Home</b>');
    expect(html).not.toContain('mi from home');
    expect(html).not.toContain('Last stop');
  });
  it('the top bar carries the full name and both chips', () => {
    const html = read('../hosting/index.html');
    expect(html).toContain('id="btn-home" title="Feed"><b>R</b>upert.</span>');
    expect(html).toMatch(/class="pillbtn chip hp-pill" id="health-pill"/);
    expect(html).toMatch(/id="place-pill"/);
    expect(html).toMatch(/id="place-pull"/);
  });
});

const q = (over: Record<string, any> = {}) => ({
  id: 'q1', requestId: 'q1', status: 'pending', question: "Were you at Example's Corner Marketplace?",
  deliveredAt: ts('2026-12-10T22:37:00Z'), expiresAt: ts('2026-12-17T22:37:00Z'),
  stop: { arrivedAtIso: '2026-12-10T22:01:00Z', dwellMin: 24 },
  choices: [
    { id: 'guess', label: "Example's Corner Marketplace", kind: 'guess' },
    { id: 'alt-1', label: "Shop Example's Corner", kind: 'alt', category: 'shop' },
    { id: 'elsewhere', label: 'Somewhere else', kind: 'elsewhere' },
  ],
  ...over,
});

describe('the place question pinned on Home', () => {
  it('pins only what is pending, delivered (he got home) and not expired, newest first', () => {
    const docs = [
      q({ id: 'old', deliveredAt: ts('2026-12-09T22:00:00Z') }),
      q({ id: 'waiting', deliveredAt: null }),
      q({ id: 'answered', status: 'answered' }),
      q({ id: 'expired', expiresAt: ts('2026-12-10T00:00:00Z') }),
      q({ id: 'new' }),
      q({ id: 'nochoices', choices: [] }),
    ];
    expect(pa.pinnedQuestions(docs, NOW).map((x: any) => x.id)).toEqual(['new', 'old']);
  });
  it('is labelled with the time it was asked, not when the page opened', () => {
    const [p] = pa.pinnedQuestions([q()], NOW);
    const html = pa.renderPlaceAsk(p, { nowMs: NOW });
    expect(html).toContain('Today · 5:37 PM');
    expect(html).toContain('You stopped 5:01 PM to 5:25 PM (24 min)');
    expect(html).toContain('class="c-label"');
    expect(html).toContain('class="ho-opts"');
    expect(html.match(/data-pa-choice=/g)).toHaveLength(3);
  });
  it('a tap shows the pick at once and locks the rest', () => {
    const [p] = pa.pinnedQuestions([q()], NOW);
    const html = pa.renderPlaceAsk(p, { nowMs: NOW, answering: { choiceId: 'alt-1' } });
    expect(html).toContain('pa-busy');
    expect(html).toMatch(/pa-picked"[^>]*data-pa-choice="alt-1"[^>]*disabled><b>Shop Example&#39;s Corner<\/b><span>Saving…<\/span>/);
    expect(html.match(/disabled/g)).toHaveLength(3);
  });
  it('each choice sends the answer the server takes', () => {
    expect(pa.answerFor(q(), 'guess')).toEqual({ requestId: 'q1', correct: true });
    expect(pa.answerFor(q(), 'alt-1')).toEqual({ requestId: 'q1', correct: false, actualName: "Shop Example's Corner", actualCategory: 'shop' });
    expect(pa.answerFor(q(), 'elsewhere')).toEqual({ requestId: 'q1', correct: false });
    expect(pa.answerFor(q(), 'nope')).toBeNull();
  });
  it('the PWA draws it from the listener, never a server call', () => {
    const app = read('../hosting/app.js');
    expect(app).not.toContain("httpsCallable('getPlaceQuestions')");
    expect(app).toContain("collection('pendingPlaceConfirmations').where('status', '==', 'pending')");
  });
});
