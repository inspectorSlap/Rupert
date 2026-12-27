import './fixtures/profile';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});
vi.mock('../src/location/place-corpus', () => ({
  upsertConfirmedPlace: vi.fn(async () => 'place-1'), reinforceConfirmedPlace: vi.fn(async () => {}), recordRejectionsAt: vi.fn(async () => []),
  listConfirmedPlaces: vi.fn(async () => []), PLACE_CATEGORY_AFFINITY: {},
}));

import { buildConfirmChoices, openPlaceConfirmation, answerPlaceConfirmation, leadPendingQuestionWith, confirmPlaceForStop, answerStopFromPwa } from '../src/location/place-confirm';
import { effectivePlace, placeLabel, readStopIdentities, recordLikelyPlace } from '../src/location/stop-identity';
import { acceptedIdentification, itemReportTool, REPORT_TOOL, REPORT_TOOL_WITH_PLACE } from '../src/brain/dispatcher';

const SRC = path.resolve(__dirname, '../src');
const NEARBY = [
  { name: 'Example Bagel Cafe & Deli', distanceM: 11 },
  { name: 'Demo Sushi Noodle House', distanceM: 9 },
  { name: 'Demo Sushi Sushi & Hibachi', distanceM: 11 },
  { name: 'Far Away Mall', distanceM: 900 },
];
const GUESS: any = { guessedName: 'Example Bagel Cafe & Deli', confidence: 0.35, matched: 'candidate', matchRadiusM: 40, rationale: 'top candidate',
  alternatives: [{ name: 'Example Bagel Cafe & Deli', reason: 'top reverse-geocode candidate' }] };
const STOP: any = { lat: 35.1, lng: -120.1, accuracyM: 12, dwellMin: 95, arrivedAtIso: '2026-10-10T20:38:00Z', candidates: NEARBY.map(c => c.name) };
const GROUNDING: any = { candidates: NEARBY.map(c => ({ ...c, prominenceRank: 0, preferenceTier: 'neutral' })), corpusMatch: null, temporalRoutine: null, guessedName: 'Example Bagel Cafe & Deli' };
const labels = (cs: any[]) => cs.map(c => c.label);

describe('1. the place he was most likely at is ALWAYS offered', () => {
  it('every candidate within the radius is a choice — Demo Sushi included (10-10 offered only Example)', () => {
    const cs = buildConfirmChoices(GUESS, { candidates: NEARBY, accuracyM: 12 });
    expect(labels(cs)).toEqual(['Example Bagel Cafe & Deli', 'Demo Sushi Noodle House', 'Demo Sushi Sushi & Hibachi', 'Somewhere else']);
    expect(labels(cs)).not.toContain('Far Away Mall');
  });
  it("the producer's pick LEADS, and the mechanical guess stays tappable", () => {
    const cs = buildConfirmChoices(GUESS, { candidates: NEARBY, accuracyM: 12 }, 'Demo Sushi Sushi & Hibachi');
    expect(cs[0]).toMatchObject({ kind: 'guess', label: 'Demo Sushi Sushi & Hibachi' });
    expect(labels(cs)).toContain('Example Bagel Cafe & Deli');
    expect(cs.at(-1)!.kind).toBe('elsewhere');
  });
});

describe('3. the producer\'s identification is structured, validated, and stored', () => {
  it('location-stop items MUST use the tool that requires place_identification', () => {
    expect(itemReportTool({ payload: { kind: 'location-stop', resolvedGrounding: GROUNDING } } as any)).toBe(REPORT_TOOL_WITH_PLACE);
    expect(itemReportTool({ payload: {} } as any)).toBe(REPORT_TOOL);
    expect(REPORT_TOOL_WITH_PLACE.input_schema.required).toContain('place_identification');
    expect((REPORT_TOOL_WITH_PLACE as any).strict).toBe(true);
  });
  it('only a name from the grounding is accepted — never an invented one', () => {
    expect(acceptedIdentification({ name: 'demo sushi sushi & hibachi', confidence: 0.8, reasoning: 'r' }, GROUNDING)).toMatchObject({ name: 'Demo Sushi Sushi & Hibachi' });
    expect(acceptedIdentification({ name: 'Sample Bistro', confidence: 0.9, reasoning: 'r' }, GROUNDING)).toBeNull();
    expect(acceptedIdentification({ name: 'unknown', confidence: 0, reasoning: '' }, GROUNDING)).toBeNull();
  });
});

describe('2 + 4. his answers ARE the data — end to end through the real code', () => {
  beforeEach(() => fake.current.db._store.clear());

  it('likely pick → question leads with it → his tap confirms it → history shows it (and not Example)', async () => {
    const { requestId } = await openPlaceConfirmation(STOP, GUESS, { action: 'ask_later' } as any, 'stop-1', NEARBY);
    await recordLikelyPlace('stop-1', { name: 'Demo Sushi Sushi & Hibachi', confidence: 0.75, reasoning: 'liked, Saturday dinner dwell' });
    expect(await leadPendingQuestionWith('stop-1', 'Demo Sushi Sushi & Hibachi')).toBe(true);
    const mechanical = { placeName: 'Example Bagel Cafe & Deli', placeConfident: false };
    expect(effectivePlace(mechanical, (await readStopIdentities(['stop-1'])).get('stop-1'))).toMatchObject({ placeName: 'Demo Sushi Sushi & Hibachi', placeConfident: false, placeSource: 'likely' });
    expect((await answerPlaceConfirmation(requestId!, { correct: true })).ok).toBe(true);
    const id = (await readStopIdentities(['stop-1'])).get('stop-1');
    expect(effectivePlace(mechanical, id)).toEqual({ placeName: 'Demo Sushi Sushi & Hibachi', placeConfident: true, placeSource: 'confirmed' });
    expect(id!.rejected).toEqual(expect.arrayContaining(['Example Bagel Cafe & Deli', 'Demo Sushi Noodle House']));
  });

  it('"Somewhere else" rejects every listed place — none of them is ever shown as where he was', async () => {
    const { requestId } = await openPlaceConfirmation(STOP, GUESS, { action: 'ask_later' } as any, 'stop-2', NEARBY);
    await answerPlaceConfirmation(requestId!, { correct: false });
    const id = (await readStopIdentities(['stop-2'])).get('stop-2');
    expect(effectivePlace({ placeName: 'Example Bagel Cafe & Deli', placeConfident: false }, id).placeName).toBeNull();
  });

  it('telling Rupert in chat does the same — confirms the stop AND closes the pending question', async () => {
    const { requestId } = await openPlaceConfirmation(STOP, GUESS, { action: 'ask_later' } as any, 'stop-3', NEARBY);
    const r = await confirmPlaceForStop('stop-3', 'Demo Sushi Sushi & Hibachi', ['Example Bagel Cafe & Deli'], { lat: 35.1, lng: -120.1 });
    expect(r).toEqual({ ok: true, answeredRequestId: requestId });
    const q = await fake.current.db.collection('pendingPlaceConfirmations').doc(requestId).get();
    expect(q.get('status')).toBe('answered');
    expect(effectivePlace({ placeName: 'Example Bagel Cafe & Deli' }, (await readStopIdentities(['stop-3'])).get('stop-3')))
      .toMatchObject({ placeName: 'Demo Sushi Sushi & Hibachi', placeSource: 'confirmed' });
  });
  const COORDS = { lat: 35.1, lng: -120.1, mechanicalName: 'Example Bagel Cafe & Deli' };
  it('PWA "Yes" on the shown name = the question\'s lead → answered correct, stop confirmed', async () => {
    const { requestId } = await openPlaceConfirmation(STOP, GUESS, { action: 'ask_later' } as any, 'pwa-1', NEARBY);
    const r = await answerStopFromPwa('pwa-1', { confirm: 'Example Bagel Cafe & Deli' }, COORDS);
    expect(r).toEqual({ ok: true, answeredRequestId: requestId });
    const q = await fake.current.db.collection('pendingPlaceConfirmations').doc(requestId).get();
    expect(q.get('answer')).toEqual({ correct: true });
    expect(effectivePlace({ placeName: 'Example Bagel Cafe & Deli', placeConfident: false }, (await readStopIdentities(['pwa-1'])).get('pwa-1')))
      .toEqual({ placeName: 'Example Bagel Cafe & Deli', placeConfident: true, placeSource: 'confirmed' });
  });
  it('PWA "Yes" on a name that is NOT the question\'s lead confirms the SHOWN name, not the lead', async () => {
    const { requestId } = await openPlaceConfirmation(STOP, GUESS, { action: 'ask_later' } as any, 'pwa-2', NEARBY);
    await answerStopFromPwa('pwa-2', { confirm: 'Demo Sushi Sushi & Hibachi' }, COORDS);
    const q = await fake.current.db.collection('pendingPlaceConfirmations').doc(requestId).get();
    expect(q.get('answer')).toEqual({ correct: false, actualName: 'Demo Sushi Sushi & Hibachi' });
    expect(effectivePlace({ placeName: 'Example Bagel Cafe & Deli' }, (await readStopIdentities(['pwa-2'])).get('pwa-2')).placeName).toBe('Demo Sushi Sushi & Hibachi');
  });
  it('PWA "No, I was at X" (no question open) confirms X and marks the shown name as not-at', async () => {
    await answerStopFromPwa('pwa-3', { name: 'Northfield Jiu-Jitsu', notAt: ['Oakfield Preschool - Northfield'] }, COORDS);
    const id = (await readStopIdentities(['pwa-3'])).get('pwa-3');
    expect(id!.confirmed).toMatchObject({ name: 'Northfield Jiu-Jitsu', source: 'pwa' });
    expect(id!.rejected).toEqual(['Oakfield Preschool - Northfield']);
  });
  it('PWA "No" alone only rejects the shown name; an open question stays open (it would reject every choice)', async () => {
    const { requestId } = await openPlaceConfirmation(STOP, GUESS, { action: 'ask_later' } as any, 'pwa-4', NEARBY);
    await answerStopFromPwa('pwa-4', { notAt: ['Example Bagel Cafe & Deli'] }, COORDS);
    const q = await fake.current.db.collection('pendingPlaceConfirmations').doc(requestId).get();
    expect(q.get('status')).toBe('pending');
    expect((await readStopIdentities(['pwa-4'])).get('pwa-4')!.rejected).toEqual(['Example Bagel Cafe & Deli']);
  });

  it('a confirmed answer outranks a later likely pick; a rejected name never comes back as "likely"', () => {
    const base = { placeName: 'Example Bagel Cafe & Deli', placeConfident: false };
    expect(effectivePlace(base, { stopId: 's', confirmed: { name: 'A', source: 'chat', at: '' }, likely: { name: 'B', confidence: 0.9, reasoning: '', at: '' } } as any).placeName).toBe('A');
    expect(effectivePlace(base, { stopId: 's', likely: { name: 'Example Bagel Cafe & Deli', confidence: 0.9, reasoning: '', at: '' }, rejected: ['Example Bagel Cafe & Deli'] } as any).placeName).toBeNull();
  });
});

describe('structural guards — these fail if a future change routes around the identity layer', () => {
  const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');
  it('every place that PUBLISHES location stops applies stop identities', () => {
    const files = ['signals/reader.ts', 'ingest/refresh.ts'];
    for (const f of files) {
      const code = read(f);
      if (code.includes('RAW.locationHistory')) expect(code, `${f} reads stops without withStopIdentities`).toContain('withStopIdentities(');
    }
    const offenders: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (p.endsWith('.ts')) { const c = fs.readFileSync(p, 'utf8'); const rel = path.relative(SRC, p);
        if (rel.startsWith('signals' + path.sep) && /RAW\.locationHistory\)[\s\S]{0,80}where\('type', '==', 'stop'\)/.test(c) && !c.includes('withStopIdentities(')) offenders.push(rel); } } };
    walk(SRC);
    expect(offenders, 'a signal-layer reader publishes stops without stop identities').toEqual([]);
  });
  it('a place question always records WHICH stop it asks about', () => {
    expect(read('location/place-confirm.ts')).toMatch(/stopId:\s+stopId \?\? null/);
    expect(read('ingest/location.ts')).toMatch(/openPlaceConfirmation\([^)]*stopRef\.id/);
  });
  it('every answer entry point republishes the location signal (history shows the answer immediately)', () => {
    const idx = read('index.ts');
    expect((idx.match(/answerPlaceConfirmation\(requestId, answer\)|export const answerStopPlace/g) ?? []).length)
      .toBe((idx.match(/refreshLocationSignal\(\)/g) ?? []).length);
    expect(read('chat/rupert.ts')).toMatch(/case 'set_stop_place'[\s\S]{0,900}refreshLocation\(\)/);
  });
});
describe('the best guess names a stop', () => {
  const guessOnly = { placeName: null, placeConfident: false, resolvedGrounding: { guessedName: 'The Sample Diner' } };
  it('falls back to the proposer guess, not confident, source guess', () => {
    expect(effectivePlace(guessOnly, null)).toEqual({ placeName: 'The Sample Diner', placeConfident: false, placeSource: 'guess' });
  });
  it('a mechanical name still wins over the guess, and a confirmed or likely name over both', () => {
    expect(effectivePlace({ ...guessOnly, placeName: 'Demo Market', placeConfident: true }, null).placeName).toBe('Demo Market');
    expect(effectivePlace(guessOnly, { stopId: 's', confirmed: { name: 'Example Gym', source: 'chat', at: 'x' } }).placeName).toBe('Example Gym');
  });
  it('a guess Operator rejected, or an "unknown" one, leaves the stop nameless', () => {
    expect(effectivePlace(guessOnly, { stopId: 's', rejected: ['the sample diner'] }).placeName).toBeNull();
    expect(effectivePlace({ placeName: null, resolvedGrounding: { guessedName: 'unknown' } }, null).placeName).toBeNull();
  });
  it('reads with a ? unless Operator confirmed it', () => {
    expect(placeLabel({ placeName: 'The Sample Diner', placeSource: 'guess' })).toBe('The Sample Diner?');
    expect(placeLabel({ placeName: 'Demo Sushi', placeSource: 'likely' })).toBe('Demo Sushi?');
    expect(placeLabel({ placeName: 'Demo Market', placeSource: 'confirmed' })).toBe('Demo Market');
    expect(placeLabel({ placeName: null, placeSource: 'guess' })).toBeNull();
  });
});
