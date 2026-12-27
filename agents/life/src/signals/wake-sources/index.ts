import { db } from '../../firestore/admin';
import { COL } from '../../firestore/collections';
import { TIME, WAKE_DEFAULTS, type WakeSettings, type WakeSource } from './source';
import { SleepAndSteps, SleepEnds } from './sleep';
import { Clock, FirstSteps } from './no-sleep';

export { WakeSource, WAKE_DEFAULTS, type WakeLook, type WakeSettings } from './source';
export { localDate, localMoment } from '../../utils/date';

const sources = new Map<string, WakeSource>([new SleepAndSteps(), new SleepEnds(), new FirstSteps(), new Clock()].map(s => [s.id, s]));

/** For an add-on: another way of knowing that the person is up. Returns a function that takes it out again. */
export function bindWakeSource(source: WakeSource): () => void {
  if (!source.id || sources.has(source.id)) throw new Error('Duplicate or missing wake source id');
  sources.set(source.id, source);
  return () => { if (sources.get(source.id) === source) sources.delete(source.id); };
}

export const wakeSources = (): WakeSource[] => [...sources.values()];

export function wakeSettingsFrom(config: Record<string, unknown> | undefined): WakeSettings {
  const c = config ?? {};
  return Object.fromEntries(Object.entries(WAKE_DEFAULTS).map(([k, v]) => [k, typeof c[k] === typeof v ? c[k] : v])) as unknown as WakeSettings;
}

/** The chosen source and its settings. If they can't be read, or name a source that isn't here, the default runs. */
export async function chosenWake(): Promise<{ source: WakeSource; settings: WakeSettings }> {
  const fallback = sources.get(WAKE_DEFAULTS.wakeSource)!;
  try {
    const snap = await db.collection(COL.scripts).where('functionName', '==', 'wake-detection').limit(1).get();
    const settings = wakeSettingsFrom(snap.empty ? {} : (snap.docs[0].data()?.config as any));
    return { source: sources.get(settings.wakeSource) ?? fallback, settings };
  } catch {
    return { source: fallback, settings: { ...WAKE_DEFAULTS } };
  }
}

/** Why a change from the Signals page can't be saved, or null. */
export function wakeSettingsProblem(config: Record<string, unknown>): string | null {
  if ('wakeSource' in config && !sources.has(String(config.wakeSource))) return 'That way of telling you are up does not exist';
  for (const k of ['wakeAt', 'wakeEarliest']) if (k in config && !TIME.test(String(config[k]))) return 'A time is written as 07:00';
  for (const k of ['armSleepMinutes', 'fireStepThreshold', 'sleepEndedMinutes']) if (k in config && !(typeof config[k] === 'number' && Number.isFinite(config[k]) && (config[k] as number) >= 0)) return 'A number is needed, zero or more';
  return null;
}
