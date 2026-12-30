// Starts the household's cart task when a tablet changes the cart, so the change doesn't wait for the task's next scheduled run.
// The task is a Claude scheduled task. Claude gives each one an address that starts it, and a key that can do nothing else. A run
// that has been started and hasn't read the cart yet, or is in the middle of a call, takes the change with it, so taps in a row
// share a run. A start that fails is logged, and the change waits for the next start or the next scheduled run.
import type { Firestore } from 'firebase-admin/firestore';
import { claimStart, dropStart } from './cart';

/** The task's id, as Claude shows it. Without one, nothing is started. */
const TASK = /^trig_[A-Za-z0-9]{1,64}$/;
/** The tablet's change is answered only after this, so it is well under the time the Pi waits. */
const START_MS = 5_000;

export interface CartTask { id: string; key: string }
/** The task to start, from the settings; null when there is none. */
export function cartTask(env: Record<string, string | undefined>, secret: string): CartTask | null {
  const id = env.HOME_CART_TASK?.trim() ?? '', key = env[secret]?.trim() ?? '';
  return TASK.test(id) && key ? { id, key } : null;
}

export interface StartDeps { task: CartTask | null; warn: (why: string) => void; fetchFn?: typeof fetch }

/** Start a run if something waits that no run will pick up. Never throws: the change is kept already. */
export async function startCart(db: Firestore, nowMs: number, { task, warn, fetchFn = fetch }: StartDeps): Promise<'started' | 'not needed' | 'failed'> {
  if (!task) return 'not needed';
  let claimed = false;
  try {
    claimed = await claimStart(db, nowMs);
    if (!claimed) return 'not needed';
    const r = await fetchFn(`https://api.anthropic.com/v1/claude_code/routines/${task.id}/fire`, {
      method: 'POST', headers: { authorization: `Bearer ${task.key}`, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(START_MS),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return 'started';
  } catch (err) {
    warn((err as Error)?.message ?? 'unknown');
    // The next change may try again at once.
    if (claimed) await dropStart(db, nowMs).catch(() => undefined);
    return 'failed';
  }
}
