import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as logger from 'firebase-functions/logger';
import { getConfig, invalidateConfigCache, readClickUpWebhookSignatureEnforcement, saveConfig } from '../src/firestore/config';

const firestore = vi.hoisted(() => ({ doc: vi.fn(), get: vi.fn(), set: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({
  db: {
    doc: firestore.doc,
    runTransaction: async (fn: any) => fn({
      get: async () => ({ data: () => ({}) }),
      set: (_ref: unknown, ...args: any[]) => firestore.set(...args),
    }),
  },
}));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  firestore.doc.mockReturnValue({ get: firestore.get, set: firestore.set });
  invalidateConfigCache();
});

afterEach(() => vi.restoreAllMocks());

it('checks ClickUp signatures and recovers completions when nothing is stored', async () => {
  firestore.get.mockResolvedValue({ exists: false, data: () => undefined });
  expect(await getConfig()).toMatchObject({
    clickupWebhookEnforceSignature: true,
    bookingRecoveryEnabled: false,
    completionDraftRecoveryEnabled: true,
  });
  await expect(readClickUpWebhookSignatureEnforcement()).resolves.toBe(true);
  firestore.get.mockResolvedValue({ exists: true, data: () => ({ fuzzyMatchThreshold: 0.25 }) });
  await expect(readClickUpWebhookSignatureEnforcement()).resolves.toBe(true);
});

it('keeps existing and newly saved switch values', async () => {
  const stored = { clickupWebhookEnforceSignature: true, fuzzyMatchThreshold: 0.25 };
  firestore.get.mockResolvedValue({ exists: true, data: () => stored });
  expect(await getConfig()).toMatchObject(stored);
  await saveConfig({
    clickupWebhookEnforceSignature: false,
    bookingRecoveryEnabled: true,
    completionDraftRecoveryEnabled: false,
  });
  expect(firestore.set).toHaveBeenCalledExactlyOnceWith({
    clickupWebhookEnforceSignature: false,
    bookingRecoveryEnabled: true,
    completionDraftRecoveryEnabled: false,
  }, { merge: true });
});

it('reads the latest webhook mode and surfaces a store failure', async () => {
  firestore.get.mockResolvedValueOnce({ exists: true, data: () => ({ clickupWebhookEnforceSignature: false }) });
  expect((await getConfig()).clickupWebhookEnforceSignature).toBe(false);
  firestore.get.mockResolvedValueOnce({ data: () => ({ clickupWebhookEnforceSignature: true }) });
  await expect(readClickUpWebhookSignatureEnforcement()).resolves.toBe(true);
  firestore.get.mockRejectedValueOnce(new Error('Firestore unavailable'));
  await expect(readClickUpWebhookSignatureEnforcement()).rejects.toThrow('Firestore unavailable');
});

it.each(['clickupWebhookEnforceSignature', 'bookingRecoveryEnabled', 'completionDraftRecoveryEnabled'])('requires a boolean for %s', async field => {
  await expect(saveConfig({ [field]: 'true' } as any)).rejects.toThrow();
  expect(firestore.set).not.toHaveBeenCalled();
});

const snapshot = (mode: unknown) => ({ data: () => ({ clickupWebhookEnforceSignature: mode }) });

it('preserves a recent confirmed shadow mode for 30 seconds without extending it on failure', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
  firestore.get.mockResolvedValueOnce(snapshot(false)).mockRejectedValue(new Error('Firestore unavailable'));
  await expect(readClickUpWebhookSignatureEnforcement()).resolves.toBe(false);
  clock.mockReturnValue(30_999);
  await expect(readClickUpWebhookSignatureEnforcement()).resolves.toBe(false);
  expect(logger.warn).toHaveBeenCalledWith('ClickUp webhook settings unavailable; using recently confirmed shadow mode');
  clock.mockReturnValue(31_000);
  await expect(readClickUpWebhookSignatureEnforcement()).rejects.toThrow('Firestore unavailable');
  expect(firestore.get).toHaveBeenCalledTimes(3);
});

it('fails closed on a cold settings-store failure', async () => {
  firestore.get.mockRejectedValue(new Error('Firestore unavailable'));
  await expect(readClickUpWebhookSignatureEnforcement()).rejects.toThrow('Firestore unavailable');
});

it.each([true, 'invalid'])('clears prior shadow evidence after a successful read with mode %s', async (mode) => {
  firestore.get.mockResolvedValueOnce(snapshot(false)).mockResolvedValueOnce(snapshot(mode))
    .mockRejectedValue(new Error('Firestore unavailable'));
  await expect(readClickUpWebhookSignatureEnforcement()).resolves.toBe(false);
  if (mode === true) {
    await expect(readClickUpWebhookSignatureEnforcement()).resolves.toBe(true);
  } else {
    await expect(readClickUpWebhookSignatureEnforcement()).rejects.toThrow('Invalid ClickUp webhook signature mode');
  }
  await expect(readClickUpWebhookSignatureEnforcement()).rejects.toThrow('Firestore unavailable');
});

it('a local settings update fences an in-flight shadow read and clears fallback evidence', async () => {
  let finishRead!: (result: ReturnType<typeof snapshot>) => void;
  firestore.get.mockResolvedValueOnce(snapshot(false)).mockImplementationOnce(() =>
    new Promise(resolve => { finishRead = resolve; }))
    .mockRejectedValue(new Error('Firestore unavailable'));
  await expect(readClickUpWebhookSignatureEnforcement()).resolves.toBe(false);
  const pending = readClickUpWebhookSignatureEnforcement();
  expect(readClickUpWebhookSignatureEnforcement()).toBe(pending);
  await saveConfig({ clickupWebhookEnforceSignature: true });
  finishRead(snapshot(false));
  await expect(pending).rejects.toThrow('settings changed');
  await expect(readClickUpWebhookSignatureEnforcement()).rejects.toThrow('Firestore unavailable');
});
