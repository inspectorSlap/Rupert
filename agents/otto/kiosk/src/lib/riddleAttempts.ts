import type { GuessVerdict, RiddleView } from './riddle';

export type RiddleAction = { action: 'guess'; guess: string } | { action: 'hint' | 'giveUp' | 'known' };
export type RiddleRequest = RiddleAction & { riddleId: string; expectedRevision: number; operationId: string };
export type RiddleTarget = Pick<RiddleView, 'id' | 'revision'>;

interface RiddleReceipt {
  current: RiddleTarget | null;
  verdict: GuessVerdict | null;
  settledRevision: number | null;
}

export type RiddleDelivery =
  | (RiddleReceipt & { status: 'settled' })
  | (RiddleReceipt & { status: 'pending' })
  | (RiddleReceipt & { status: 'superseded' })
  | { status: 'unknown'; message: string }
  | { status: 'rejected'; message: string };

/** Read only projection identity from the response. The Firestore listener owns displayed state. */
export function parseRiddleReceipt(data: unknown): Exclude<RiddleDelivery, { status: 'unknown' | 'rejected' }> | null {
  const receipt = data as { status?: unknown; current?: Partial<RiddleTarget>; verdict?: unknown; settledRevision?: unknown } | null;
  if (!receipt || (receipt.status !== 'settled' && receipt.status !== 'pending' && receipt.status !== 'superseded')) return null;
  const { current, verdict, settledRevision } = receipt;
  if (!current || typeof current.id !== 'string' || typeof current.revision !== 'number' ||
      !Number.isSafeInteger(current.revision) || current.revision < 0) return null;
  if (verdict !== null && verdict !== 'correct' && verdict !== 'close' && verdict !== 'wrong' && verdict !== 'unchecked') return null;
  if (settledRevision !== null && (typeof settledRevision !== 'number' || !Number.isSafeInteger(settledRevision) || settledRevision < 0)) return null;
  return { status: receipt.status, current: { id: current.id, revision: current.revision }, verdict, settledRevision };
}

export interface RiddleDraft {
  riddleId: string;
  text: string;
  request?: RiddleRequest;
}

const storageKey = (owner: string) => `otto.riddle.draft.${owner}`;

export function loadRiddleDraft(storage: Pick<Storage, 'getItem'>, owner: string, riddleId: string = ''): RiddleDraft {
  const empty = { riddleId, text: '' };
  try {
    const draft = JSON.parse(storage.getItem(storageKey(owner)) ?? 'null') as RiddleDraft | null;
    if (typeof draft?.riddleId !== 'string' || typeof draft.text !== 'string' || draft.text.length > 80) return empty;
    const req = draft.request;
    if (!req) return draft.riddleId === riddleId ? { riddleId, text: draft.text } : empty;
    if (req.riddleId !== draft.riddleId || typeof req.operationId !== 'string' ||
        !Number.isSafeInteger(req.expectedRevision) || req.expectedRevision < 0 ||
        !['guess', 'hint', 'giveUp', 'known'].includes(req.action) ||
        (req.action === 'guess' && (typeof req.guess !== 'string' || !req.guess.trim() || req.guess.length > 80))) return empty;
    return draft;
  } catch {
    return empty;
  }
}

export function saveRiddleDraft(
  storage: Pick<Storage, 'setItem' | 'removeItem'>, owner: string, draft: RiddleDraft,
): void {
  if (draft.text || draft.request) storage.setItem(storageKey(owner), JSON.stringify(draft));
  else storage.removeItem(storageKey(owner));
}

export function makeRiddleRequest(target: RiddleTarget, action: RiddleAction, operationId: string): RiddleRequest {
  return { ...action, riddleId: target.id, expectedRevision: target.revision, operationId };
}

export function prepareRiddleAttempt(
  saved: RiddleDraft, latest: RiddleView | null, action: RiddleAction | undefined, text: string, operationId: () => string,
): { checkpoint: RiddleDraft & { request: RiddleRequest }; send: boolean } | null {
  if (saved.request) return { checkpoint: { ...saved, request: saved.request }, send: action === undefined };
  if (!action || latest?.status !== 'open') return null;
  const request = makeRiddleRequest(latest, action, operationId());
  return { checkpoint: { riddleId: latest.id, text, request }, send: true };
}

export function reachedRiddleView(latest: RiddleTarget, expected: RiddleTarget | null): boolean {
  return !expected || (latest.id === expected.id && latest.revision >= expected.revision);
}

/** A guess reply applies only to its own visible, still-open riddle and revision. */
export function visibleGuessVerdict(
  latest: RiddleView | null, request: RiddleRequest, delivery: RiddleDelivery,
): GuessVerdict | null {
  if (delivery.status !== 'settled' || request.action !== 'guess' || latest?.status !== 'open' ||
      latest.id !== request.riddleId || delivery.current?.id !== request.riddleId) return null;
  const revision = delivery.settledRevision;
  return revision != null && revision === delivery.current.revision && revision >= latest.revision ? delivery.verdict : null;
}

export function settledRiddleDraft(
  latest: RiddleView | null, checkpoint: RiddleDraft & { request: RiddleRequest },
  delivery: Exclude<RiddleDelivery, { status: 'pending' | 'unknown' }>,
): RiddleDraft {
  const verdict = visibleGuessVerdict(latest, checkpoint.request, delivery);
  const checked = verdict === 'correct' || verdict === 'close' || verdict === 'wrong';
  return { riddleId: checkpoint.riddleId, text: checked ? '' : checkpoint.text };
}

export async function deliverSavedRiddle(
  request: RiddleRequest,
  send: (request: RiddleRequest) => Promise<RiddleDelivery>,
  mayApply: () => boolean,
): Promise<RiddleDelivery | null> {
  const result = await send(request);
  return mayApply() ? result : null;
}

/**
 * A saved request for a riddle that is no longer the one on screen (an "I already know this one" swap
 * whose reply arrived after the sheet moved to the new riddle) is replayed once on its own, so the new
 * riddle is not left locked behind "Check status".
 */
export function shouldReplayOnMount(draft: RiddleDraft, riddleId: string | undefined): boolean {
  return !!draft.request && draft.request.riddleId !== riddleId;
}

/**
 * The line for a settled action whose riddle has moved on or closed. Only a replay (a saved action
 * confirmed after a reload or a swap) says so; a fresh solve or swap shows its own result instead.
 */
export function recoveryLineFor(
  replay: boolean, status: Exclude<RiddleDelivery, { status: 'pending' | 'unknown' }>['status'],
): string {
  if (!replay) return '';
  return status === 'settled' ? 'Earlier riddle action confirmed.' : 'Earlier riddle action is no longer pending.';
}
