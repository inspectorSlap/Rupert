import { describe, expect, it, vi } from 'vitest';
import { parseRiddle } from '../src/lib/riddle';
import {
  deliverSavedRiddle, loadRiddleDraft, makeRiddleRequest, parseRiddleReceipt, prepareRiddleAttempt, reachedRiddleView, recoveryLineFor,
  saveRiddleDraft, settledRiddleDraft, shouldReplayOnMount, visibleGuessVerdict, type RiddleDelivery,
} from '../src/lib/riddleAttempts';

const open = parseRiddle({ id: 'lake', revision: 4, text: 'What is this?', status: 'open' })!;
const request = makeRiddleRequest(open, { action: 'guess', guess: 'A shadow' }, '7aaea7b5-a588-4512-8294-5bca87982b3e');
const checkpoint = { riddleId: open.id, text: 'A shadow', request };
const current = { id: 'lake', revision: 6 };
const settled: RiddleDelivery = { status: 'settled', current, verdict: 'wrong', settledRevision: 6 };
const pending: RiddleDelivery = { status: 'pending', current, verdict: null, settledRevision: null };

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe('riddle attempt recovery', () => {
  it('sends the original target revision and UUID after an unknown response, a reload and a pending response', async () => {
    const storage = memoryStorage();
    const send = vi.fn<(payload: typeof request) => Promise<RiddleDelivery>>()
      .mockResolvedValueOnce({ status: 'unknown', message: 'timeout' })
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(settled);
    saveRiddleDraft(storage, 'kiosk-a', checkpoint);
    expect(await deliverSavedRiddle(request, send, () => true)).toMatchObject({ status: 'unknown' });

    const restored = loadRiddleDraft(storage, 'kiosk-a', open.id);
    expect(restored).toEqual(checkpoint);
    expect(loadRiddleDraft(storage, 'kiosk-b', open.id).request).toBeUndefined();
    expect(loadRiddleDraft(storage, 'kiosk-a', 'replacement').request).toEqual(request);

    expect(await deliverSavedRiddle(restored.request!, send, () => true)).toEqual(pending);
    expect(await deliverSavedRiddle(loadRiddleDraft(storage, 'kiosk-a', open.id).request!, send, () => true)).toEqual(settled);
    expect(send.mock.calls).toEqual(Array.from({ length: 3 }, () => [{
      action: 'guess', guess: 'A shadow', riddleId: 'lake', expectedRevision: 4,
      operationId: '7aaea7b5-a588-4512-8294-5bca87982b3e',
    }]));
  });

  it.each(['closed', 'replacement'] as const)('recovers a lost terminal reply on a %s view without sending a new action', async (view) => {
    const storage = memoryStorage();
    saveRiddleDraft(storage, 'kiosk-a', checkpoint);
    const latest = view === 'closed' ? { ...open, status: 'solved' as const } : { ...open, id: 'replacement', revision: 0 };
    const newId = vi.fn(() => 'never-create-this');
    const saved = loadRiddleDraft(storage, 'kiosk-a', latest.id);
    const blocked = prepareRiddleAttempt(saved, latest, { action: 'hint' }, '', newId);
    expect(blocked).toEqual({ checkpoint, send: false });
    expect(loadRiddleDraft(storage, 'kiosk-a', latest.id)).toEqual(checkpoint);

    const retry = prepareRiddleAttempt(saved, latest, undefined, '', newId)!;
    const receipt = { ...settled, current: { id: latest.id, revision: latest.revision } };
    const send = vi.fn(async () => receipt);
    expect(await deliverSavedRiddle(retry.checkpoint.request, send, () => true)).toEqual(receipt);
    expect(retry.send).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith(request);
    expect(newId).not.toHaveBeenCalled();
    expect(visibleGuessVerdict(latest, request, receipt)).toBeNull();

    saveRiddleDraft(storage, 'kiosk-a', settledRiddleDraft(latest, retry.checkpoint, receipt));
    expect(loadRiddleDraft(storage, 'kiosk-a', latest.id).request).toBeUndefined();
    if (view === 'replacement') {
      const next = prepareRiddleAttempt(loadRiddleDraft(storage, 'kiosk-a', latest.id), latest, { action: 'hint' }, '', newId);
      expect(next?.checkpoint.request).toMatchObject({ riddleId: 'replacement', operationId: 'never-create-this' });
    }
  });

  it('ignores an in-flight response after the sheet closes without consuming its checkpoint', async () => {
    const storage = memoryStorage();
    saveRiddleDraft(storage, 'kiosk-a', checkpoint);
    let active = true;
    let resolve!: (value: RiddleDelivery) => void;
    const wire = new Promise<RiddleDelivery>((done) => { resolve = done; });
    const reply = deliverSavedRiddle(request, () => wire, () => active);
    active = false;
    resolve(settled);
    expect(await reply).toBeNull();
    expect(loadRiddleDraft(storage, 'kiosk-a', open.id)).toEqual(checkpoint);
  });

  it('suppresses old results for a newer riddle, a closed riddle, or a newer revision of the same riddle', () => {
    expect(visibleGuessVerdict({ ...open, revision: 6 }, request, settled)).toBe('wrong');
    expect(visibleGuessVerdict({ ...open, status: 'solved' }, request, settled)).toBeNull();
    expect(visibleGuessVerdict({ ...open, id: 'replacement' }, request, settled)).toBeNull();
    // A duplicate receipt can include the latest current projection and still carry an older verdict.
    const oldReceipt = { ...settled, current: { ...current, revision: 7 } };
    expect(visibleGuessVerdict({ ...open, revision: 7 }, request, oldReceipt)).toBeNull();
    expect(visibleGuessVerdict(open, request, oldReceipt)).toBeNull();
    expect(reachedRiddleView(open, current)).toBe(false);
    expect(reachedRiddleView({ ...open, revision: 7 }, current)).toBe(true);
  });

  it('accepts an out-of-order settled receipt without displaying its unbound verdict', () => {
    const receipt = parseRiddleReceipt({ ...settled, settledRevision: null })!;
    expect(receipt.status).toBe('settled');
    expect(visibleGuessVerdict(open, request, receipt)).toBeNull();
    expect(parseRiddleReceipt({ ...settled, settledRevision: undefined })).toBeNull();
  });

  it('keeps an editable guess after a stale-target rejection or an unchecked outcome', () => {
    const retained = { riddleId: open.id, text: checkpoint.text };
    expect(settledRiddleDraft(open, checkpoint, { status: 'rejected', message: 'stale' })).toEqual(retained);
    expect(settledRiddleDraft(open, checkpoint, { ...settled, verdict: 'unchecked' })).toEqual(retained);
    expect(settledRiddleDraft({ ...open, revision: 7 }, checkpoint, settled)).toEqual(retained);
    expect(settledRiddleDraft(open, checkpoint, settled)).toEqual({ riddleId: open.id, text: '' });
  });

  it('replays a swapped riddle\'s saved action by itself, and only says "earlier action" for a replay', () => {
    const storage = memoryStorage();
    const swap = makeRiddleRequest(open, { action: 'known' }, '0c3d6f6e-4a3f-4f43-9e65-0d3b1a1f3f11');
    saveRiddleDraft(storage, 'kiosk', { riddleId: open.id, text: '', request: swap });
    // The sheet for the new riddle mounts with the old riddle's request still saved.
    const onNewSheet = loadRiddleDraft(storage, 'kiosk', 'river');
    expect(shouldReplayOnMount(onNewSheet, 'river')).toBe(true);
    expect(shouldReplayOnMount(onNewSheet, open.id)).toBe(false); // same riddle: the child checks the status
    expect(shouldReplayOnMount({ riddleId: 'river', text: '' }, 'river')).toBe(false);
    expect(recoveryLineFor(true, 'settled')).toBe('Earlier riddle action confirmed.');
    expect(recoveryLineFor(false, 'settled')).toBe(''); // a fresh solve shows its own result
  });
});
