import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallableFunction, CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { db } from '../src/firestore/admin';
import { DEFAULT_CONFIG, getConfig, invalidateConfigCache, saveConfig } from '../src/firestore/config';
import { bookMeetingSlotDirect } from '../src/gchat/bot';
import { resolveBookingReview } from '../src/calendar/booking-operations';
import { PreferenceStore } from '../src/preferences/store';
import * as functions from '../src/index';

vi.mock('../src/platform/whereabouts', () => ({ findOperator: async () => {}, learnZones: async () => {} }));
vi.mock('../src/firestore/config', async importOriginal => ({
  ...await importOriginal<typeof import('../src/firestore/config')>(),
  getConfig: vi.fn(),
  invalidateConfigCache: vi.fn(),
  saveConfig: vi.fn(),
}));
vi.mock('../src/gchat/bot', async importOriginal => ({
  ...await importOriginal<typeof import('../src/gchat/bot')>(),
  bookMeetingSlotDirect: vi.fn(),
}));
vi.mock('../src/calendar/booking-operations', async importOriginal => ({
  ...await importOriginal<typeof import('../src/calendar/booking-operations')>(),
  resolveBookingReview: vi.fn(),
}));
vi.mock('../src/firestore/admin', () => ({
  admin: {},
  db: { collection: vi.fn(() => { throw new Error('Unexpected Firestore use'); }) },
}));
vi.mock('firebase-admin/firestore', async importOriginal => ({
  ...await importOriginal<typeof import('firebase-admin/firestore')>(),
  getFirestore: vi.fn(() => { throw new Error('Unexpected Firestore use'); }),
}));

const workEmail = 'robin.ellis@northstar.example';
const personalEmail = 'robin.personal@example.com';
const verifiedOperator = { email: workEmail, email_verified: true, firebase: { sign_in_provider: 'google.com' } };

function auth(token: unknown): CallableRequest['auth'] {
  return { uid: 'fixture-uid', token } as CallableRequest['auth'];
}

function request(claims: CallableRequest['auth'], data: unknown): CallableRequest {
  return { auth: claims, data } as CallableRequest;
}

function isCallable(value: unknown): value is CallableFunction<unknown, Promise<unknown>> {
  return typeof value === 'function' && 'run' in value &&
    '__endpoint' in value && !!value.__endpoint && 'callableTrigger' in (value.__endpoint as object);
}

const callables = Object.entries(functions).flatMap(([name, value]) =>
  isCallable(value) ? [[name, value] as const] : [],
);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
});

afterEach(() => vi.unstubAllGlobals());

it('discovers all exported Firebase callable handlers', () => {
  expect(callables.length).toBeGreaterThanOrEqual(23);
});

describe.each(callables)('%s operator authorization', (_name, callable) => {
  afterEach(() => {
    for (const effect of [getConfig, saveConfig, invalidateConfigCache, bookMeetingSlotDirect, resolveBookingReview, getFirestore, db.collection, fetch]) {
      expect(effect).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['anonymous', undefined, 'unauthenticated'],
    ['verified non-operator', auth({ ...verifiedOperator, email: 'someone@example.test' }), 'permission-denied'],
    ['unverified operator', auth({ ...verifiedOperator, email_verified: false }), 'permission-denied'],
    ['operator with a different sign-in provider', auth({ ...verifiedOperator, firebase: { sign_in_provider: 'password' } }), 'permission-denied'],
  ] as const)('refuses %s before reading input', async (_scenario, claims, code) => {
    const readData = vi.fn(() => { throw new Error('Request data read before authorization'); });
    const input = { auth: claims, get data() { return readData(); } } as unknown as CallableRequest;
    await expect(callable.run(input)).rejects.toMatchObject({ code });
    expect(readData).not.toHaveBeenCalled();
  });

  it('ignores spoofed operator identity in the payload and headers', async () => {
    const input = request(auth({ ...verifiedOperator, email: 'someone@example.test' }), {
      ...verifiedOperator,
      auth: auth(verifiedOperator),
    });
    Object.assign(input, { rawRequest: { headers: { 'x-user-email': workEmail } } });
    await expect(callable.run(input)).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('booking review callable', () => {
  const operationId = 'a1'.repeat(32);
  it.each(['retry', 'release'])('passes the approved %s action to the booking service', async action => {
    const claims = auth(verifiedOperator);
    await expect(functions.resolveBookingReview.run(request(claims, { operationId, action })))
      .resolves.toEqual({ success: true, operationId, action });
    expect(resolveBookingReview).toHaveBeenCalledExactlyOnceWith(operationId, action);
  });

  it.each([null, {}, { operationId, action: 'replay' }, { operationId: '../wrong', action: 'retry' }])(
    'rejects invalid action data (%j) before booking recovery',
    async data => {
      await expect(functions.resolveBookingReview.run(request(auth(verifiedOperator), data)))
        .rejects.toMatchObject({ code: 'invalid-argument' });
      expect(resolveBookingReview).not.toHaveBeenCalled();
    },
  );
});

describe('operator callable requests', () => {
  it.each([
    undefined,
    {},
    { ...verifiedOperator, email_verified: undefined },
    { ...verifiedOperator, email_verified: 'true' },
    { ...verifiedOperator, email: undefined },
    { ...verifiedOperator, email: [workEmail] },
    { ...verifiedOperator, firebase: undefined },
    { ...verifiedOperator, firebase: {} },
  ])('rejects malformed or missing claims (%j)', async token => {
    await expect(functions.getAppConfig.run(request(auth(token), {})))
      .rejects.toMatchObject({ code: 'permission-denied' });
    expect(invalidateConfigCache).not.toHaveBeenCalled();
    expect(getConfig).not.toHaveBeenCalled();
  });

  it('lets the verified work account update settings through the existing config path', async () => {
    vi.mocked(saveConfig).mockResolvedValue(undefined);
    const updates = { fuzzyMatchThreshold: 0.55 };
    const input = request(auth(verifiedOperator), { ...updates, allowDirectReply: true });
    await expect(functions.updateAppConfig.run(input)).resolves.toEqual({ success: true });
    expect(saveConfig).toHaveBeenCalledExactlyOnceWith(updates);
  });

  it('lets the verified personal account reach the existing booking path', async () => {
    const booking = {
      title: 'Meeting',
      start: '2026-11-18T16:00:00Z',
      end: '2026-11-18T16:30:00Z',
      calendarUrl: 'https://calendar.example.test/event',
    };
    vi.mocked(bookMeetingSlotDirect).mockResolvedValue(booking);
    const input = request(auth({ ...verifiedOperator, email: personalEmail }), { meetingId: 'meeting-1', slotIndex: 2, slotStart: '2026-11-20T15:00:00Z', slotEnd: '2026-11-20T15:30:00Z' });
    await expect(functions.bookMeetingSlot.run(input)).resolves.toEqual({ success: true, ...booking });
    expect(bookMeetingSlotDirect).toHaveBeenCalledExactlyOnceWith('meeting-1', 2, '2026-11-20T15:00:00Z', '2026-11-20T15:30:00Z');
  });

  it('normalizes the verified account email case for the config read path', async () => {
    vi.mocked(getConfig).mockResolvedValue(DEFAULT_CONFIG);
    const input = request(auth({ ...verifiedOperator, email: workEmail.toUpperCase() }), {});
    await expect(functions.getAppConfig.run(input)).resolves.toBe(DEFAULT_CONFIG);
    expect(invalidateConfigCache).toHaveBeenCalledOnce();
    expect(getConfig).toHaveBeenCalledOnce();
  });
});

it.each([null, [], { responseMode: 'guess' }, { receiptAckEnabled: 'false' }, { unknownSetting: true }])('operator config rejects invalid input before storage (%j)', async data => {
  await expect(functions.updateAppConfig.run(request(auth(verifiedOperator), data))).rejects.toMatchObject({ code: 'invalid-argument' });
  expect(saveConfig).not.toHaveBeenCalled();
});

it('the schedule can be saved again with the save time the page read back', async () => {
  const save = vi.spyOn(PreferenceStore, 'save').mockResolvedValue(undefined);
  const prefs = { workingDays: ['sun', 'mon'], dayWeights: { sun: 0.5 } };
  const ask = (sent: unknown) => functions.managePreferences.run(request(auth(verifiedOperator), { action: 'saveSchedule', prefs: sent }));
  await expect(ask({ ...prefs, updatedAt: { _seconds: 1, _nanoseconds: 0 } })).resolves.toEqual({ success: true });
  expect(save).toHaveBeenCalledExactlyOnceWith('calendar', prefs);
  await expect(ask({ ...prefs, workingDays: [] })).rejects.toMatchObject({ code: 'invalid-argument' });
  expect(save).toHaveBeenCalledOnce();
});
