import { settings as installation } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

export function toolStatus(name: string): string {
  const m: Record<string, string> = {
    get_health: 'Checking your health data…', get_environment: 'Checking the weather and environment…', get_location: 'Looking up where you’ve been…',
    set_stop_place: 'Saving that place…', log_life_event: 'Logging that…', retract_life_event: 'Correcting an earlier entry…', end_life_event: 'Marking that as over…', get_life_events: 'Reading what you’ve told me before…',
    update_profile: 'Updating your profile…', revert_profile_change: 'Undoing that profile change…', get_profile: 'Reading your profile…', self_spec: 'Looking up how I work…',
    get_personal_calendar: 'Checking your calendar…', set_reminder: 'Setting the reminder…', run_analysis: 'Running the analysis…', run_inline_python: 'Crunching the numbers…',
    get_research: 'Reading the research…', get_work_context: 'Checking your work…', get_work_alerts: 'Checking work alerts…', home_groceries: 'Checking the groceries…', home_recipes: 'Looking through the recipes…', brief_settings: 'Checking the brief settings…', location_settings: 'Checking the location settings…', [installation.childMessageTool]: `Sending ${installation.childName} a message…`,
    list_signals: 'Reading your signals…', manage_signal: 'Updating a signal…', run_signal: 'Running a signal…', refresh_environment: 'Refreshing the environment data…',
  };
  return m[name] ?? `Working on it (${name.replace(/_/g, ' ')})…`;
}

export function toolFailed(result: string): boolean {
  if (/^Tool error:/.test(result)) return true;
  try { const j = JSON.parse(result); return j && typeof j === 'object' && j.ok === false; } catch { return false; }
}

export class ChatTurn {
  private steps: string[] = [];
  private written: Promise<unknown> = Promise.resolve();
  constructor(private readonly id: string | null) {}
  private ref() { return this.id ? db.collection(COL.chatTurns).doc(this.id) : null; }
  /** Each write waits for the one before, so a turn that ends at once can't be left as working. */
  private write(patch: Record<string, unknown>): void {
    const r = this.ref(); if (!r) return;
    const turn = { ...patch, updatedAt: admin.firestore.Timestamp.now() };
    this.written = this.written.then(() => r.set(turn, { merge: true }))
      .catch(e => logger.warn('chat progress write failed (non-fatal)', { id: this.id, err: e?.message }));
  }
  start(message: string): void { this.write({ status: 'working', message: message.slice(0, 500), steps: [], startedAt: admin.firestore.Timestamp.now() }); }
  step(text: string): void {
    if (this.steps[this.steps.length - 1] === text) return;
    this.steps.push(text);
    this.write({ steps: this.steps.slice(-12) });
  }
  /** This turn uses client data: the dashboard keeps neither the question nor the answer. */
  temporary(): void { this.write({ transient: true }); }
  done(reply: string, extra: Record<string, unknown> = {}): void { this.write({ status: 'done', reply, ...extra }); }
  fail(error: string, extra: Record<string, unknown> = {}): void { this.write({ status: 'failed', error: error.slice(0, 300), ...extra }); }
}
