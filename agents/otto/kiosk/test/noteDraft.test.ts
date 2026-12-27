import { describe, expect, it, vi } from 'vitest';
import { NoteDraft, NoteDraftRegistry, SAVED_MESSAGE_MS, type NoteResult } from '../src/lib/noteDraft';
import { canSoftReload, holdSoftReload } from '../src/lib/softReload';

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}
const confirmed = { status: 'saved' } as const;
const uuid = 'f63f7ad4-1448-467b-9e6d-25fe65bd4789';

describe('note drafts', () => {
  it('clears "Note saved." after a few seconds unless something newer replaced it', async () => {
    const timers: { task: () => void; ms: number }[] = [];
    const draft = new NoteDraft(storage(), 'alice', 'note', () => {}, (task, ms) => { timers.push({ task, ms }); });
    draft.edit('Hello');
    expect(await draft.save(async () => confirmed, () => uuid)).toBe(true);
    expect(draft.message).toBe('Note saved.');
    expect(timers.map((t) => t.ms)).toEqual([SAVED_MESSAGE_MS]);
    timers[0].task();
    expect(draft.message).toBe('');
    draft.edit('Second');
    await draft.save(async () => confirmed, () => uuid);
    draft.edit('Typing again');
    timers[1].task(); // a stale timer never wipes newer state
    expect(draft.body).toBe('Typing again');
  });

  it('persists unsent text by owner and keeps puzzle and manual slots independent', () => {
    const disk = storage();
    new NoteDraft(disk, 'alice', 'note').edit('Unsaved note');
    new NoteDraft(disk, 'alice', 'puzzle').edit('Puzzle draft');
    expect(new NoteDraft(disk, 'alice', 'note').body).toBe('Unsaved note');
    expect(new NoteDraft(disk, 'alice', 'puzzle').body).toBe('Puzzle draft');
    expect(new NoteDraft(disk, 'bob', 'note').body).toBe('');
  });

  it.each(['note', 'puzzle'] as const)('checkpoints a %s before the call and retries the same body and ID after lost acknowledgement', async (slot) => {
    const disk = storage();
    const draft = new NoteDraft(disk, 'alice', slot);
    draft.edit(' Original answer ');
    const send = vi.fn(async (request) => {
      expect(new NoteDraft(disk, 'alice', slot).request).toEqual(request);
      throw new Error('lost reply');
    });
    expect(await draft.save(send, () => uuid)).toBe(false);
    expect(draft.body).toBe(' Original answer ');
    const reloaded = new NoteDraft(disk, 'alice', slot);
    expect(reloaded.locked).toBe(true);
    reloaded.edit('different text');
    const retry = vi.fn(async () => confirmed);
    const noNewId = vi.fn(() => 'new');
    expect(await reloaded.save(retry, noNewId)).toBe(true);
    expect(retry).toHaveBeenCalledExactlyOnceWith({ body: 'Original answer', operationId: uuid });
    expect(noNewId).not.toHaveBeenCalled();
    expect(await reloaded.save(retry, noNewId)).toBe(false);
    expect(new NoteDraft(disk, 'alice', slot).body).toBe('');
  });

  it('keeps text editable for definite rejection and does not dispatch an oversized puzzle', async () => {
    const disk = storage();
    const draft = new NoteDraft(disk, 'alice', 'puzzle');
    const long = 'x'.repeat(501);
    draft.edit(long);
    const send = vi.fn(async (): Promise<NoteResult> => ({ status: 'rejected', message: 'Edit and try again.' }));
    expect(await draft.save(send, () => uuid)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(new NoteDraft(disk, 'alice', 'puzzle').body).toBe(long);
    draft.edit('shortened');
    await draft.save(send, () => uuid);
    expect(draft.message).toBe('Edit and try again.');
    expect(draft.locked).toBe(false);
    expect(new NoteDraft(disk, 'alice', 'puzzle').body).toBe('shortened');
  });

  it('retains local text and refuses to call if storage cannot checkpoint', async () => {
    const disk = { ...storage(), setItem: () => { throw new Error('full'); } };
    const draft = new NoteDraft(disk, 'alice', 'note');
    draft.edit('Only copy');
    const send = vi.fn(async () => confirmed);
    expect(await draft.save(send, () => uuid)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(draft.durable).toBe(false);
    expect(draft.body).toBe('Only copy');
    expect(draft.message).toContain('could not be saved on the kiosk');
  });

  it('retains a local-only draft and reload guard across enrollment remount and owner changes', async () => {
    const disk = storage();
    const setItem = disk.setItem;
    disk.setItem = () => { throw new Error('full'); };
    const registry = new NoteDraftRegistry(disk, holdSoftReload);
    const beforeUnmount = registry.get('alice', 'note');
    beforeUnmount.edit('Uncheckpointed');
    expect(canSoftReload()).toBe(false);

    const replacement = registry.get('bob', 'note');
    expect(replacement.body).toBe('');
    expect(canSoftReload()).toBe(false);
    const afterRemount = registry.get('alice', 'note');
    expect(afterRemount).toBe(beforeUnmount);
    expect(afterRemount.body).toBe('Uncheckpointed');

    disk.setItem = setItem;
    const send = vi.fn(async () => confirmed);
    await afterRemount.save(send, () => uuid);
    expect(send).toHaveBeenCalledExactlyOnceWith({ body: 'Uncheckpointed', operationId: uuid });
    expect(afterRemount.body).toBe('');
    expect(canSoftReload()).toBe(true);
  });

  it('keeps the exact operation when a confirmed save cannot clear storage', async () => {
    const disk = storage();
    const removeItem = disk.removeItem;
    disk.removeItem = () => { throw new Error('write denied'); };
    const registry = new NoteDraftRegistry(disk, holdSoftReload);
    const draft = registry.get('alice', 'note');
    draft.edit('Already saved');
    const send = vi.fn(async () => confirmed);
    expect(await draft.save(send, () => uuid)).toBe(false);
    expect(draft.body).toBe('Already saved');
    expect(draft.request?.operationId).toBe(uuid);
    expect(canSoftReload()).toBe(false);

    disk.removeItem = removeItem;
    const noNewId = vi.fn(() => 'different');
    expect(await registry.get('alice', 'note').save(send, noNewId)).toBe(true);
    expect(send.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ body: 'Already saved', operationId: uuid }]));
    expect(noNewId).not.toHaveBeenCalled();
    expect(new NoteDraft(disk, 'alice', 'note').body).toBe('');
    expect(canSoftReload()).toBe(true);
  });

  it('does not clear a fresh draft when a duplicate older acknowledgement arrives', async () => {
    const disk = storage();
    const first = new NoteDraft(disk, 'alice', 'note');
    first.edit('First');
    let resolve!: (value: NoteResult) => void;
    const response = new Promise<NoteResult>((done) => { resolve = done; });
    const flight = first.save(() => response, () => uuid);
    const resumed = new NoteDraft(disk, 'alice', 'note');
    await resumed.save(async () => confirmed);
    resumed.edit('Fresh draft');
    resolve(confirmed);
    expect(await flight).toBe(true);
    expect(new NoteDraft(disk, 'alice', 'note').body).toBe('Fresh draft');
  });

  it('prevents another editor from overwriting a pending exact request', async () => {
    const disk = storage();
    const first = new NoteDraft(disk, 'alice', 'note');
    const second = new NoteDraft(disk, 'alice', 'note');
    first.edit('First');
    await first.save(async () => { throw new Error('unknown'); }, () => uuid);
    second.edit('Second');
    const send = vi.fn(async () => confirmed);
    expect(await second.save(send, () => 'second-uuid')).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(second.body).toBe('Second');
    expect(new NoteDraft(disk, 'alice', 'note').request?.body).toBe('First');
  });
});

it('waits to reload until all active edit guards release', () => {
  const note = holdSoftReload();
  const message = holdSoftReload();
  expect(canSoftReload()).toBe(false);
  note();
  note();
  expect(canSoftReload()).toBe(false);
  message();
  expect(canSoftReload()).toBe(true);
});
