/**
 * Otto seed data: a first week, the kiosk's settings and its gates — and (on the emulator) a device auth user
 * so the kiosk can sign in. The week is the settings' own `schedule`, or an invented one.
 *
 * Usage:
 *   Local: firebase emulators:exec --only firestore,auth "npm run seed"
 *   Prod:  OTTO_SEED_PROD=1 npm run seed     (writes to the settings' project; for a NEW installation only)
 * It resets the schedule and the kiosk settings it writes: never run it on a kiosk already in use.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getScheduleCore, setScheduleCore } from '../services/adminSchedule';
import { deviceEnrollmentRef } from '../lib/device-enrollment';
import {
  COLLECTIONS,
  SINGLETON_IDS,
  type AppConfig,
  type DayOverride,
  type Gate,
  type Phase,
  type PhaseTask,
} from '../lib/types';
import { seedBaseline, seedFixtures } from '../lib/scheduleV2/seedData';
import { settings } from '../profile/settings';

const PROJECT = settings.projectId;
const TZ = settings.timezone;

// Dev device credentials (emulator only — never used in prod, where the device
// is provisioned via a one-use enrollment code).
export const DEV_DEVICE = { email: 'device@otto.local', password: 'otto-dev-device' };

function resolveTarget(): { db: Firestore; label: string } {
  const onEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const toProd = process.argv.includes('--prod') || process.env.OTTO_SEED_PROD === '1';
  if (!onEmulator && !toProd) {
    console.error(
      'Refusing to seed: no FIRESTORE_EMULATOR_HOST and --prod not given.\n' +
        '  Local: firebase emulators:exec --only firestore,auth "npm run seed"\n' +
        `  Prod:  OTTO_SEED_PROD=1 npm run seed   (writes to ${PROJECT})`,
    );
    process.exit(1);
  }
  const projectId = onEmulator
    ? process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT ?? 'demo-otto'
    : PROJECT;
  if (getApps().length === 0) initializeApp({ projectId });
  return {
    db: getFirestore(),
    label: onEmulator ? `emulator (${process.env.FIRESTORE_EMULATOR_HOST})` : `PROD ${PROJECT}`,
  };
}

/* ---------- routine (weekly phases) ----------
 * Two phase shapes (see Phase in ../lib/types):
 *   • a phase you're IN → carries `detail` PROSE (shown on the tile, no checklist);
 *   • an EVENT you prep + travel to → carries prepBuffer/travelBuffer (+ tasks); Otto
 *     fires a get-ready alarm (checklist) at start−prep−travel and a "time to go"
 *     alarm at start−travel. A phase that has `tasks` but no buffers (the morning
 *     routine) pops its checklist at its own start.
 */

const getReady: Phase = {
  id: 'getready',
  label: 'Get ready for school',
  kind: 'getready',
  start: '07:00',
  end: '08:15',
  detail: 'Breakfast, brush teeth, get dressed, pack your bag.',
  tasks: [
    { id: 'breakfast', label: 'Breakfast' },
    { id: 'teeth', label: 'Brush teeth' },
    { id: 'dressed', label: 'Get dressed' },
    { id: 'bag', label: 'Pack bag', hint: 'homework · lunch · water' },
  ],
};
const school: Phase = { id: 'school', label: 'School', kind: 'school', start: '08:15', end: '14:45' };
const swimKit: PhaseTask[] = [
  { id: 'suit', label: 'Swimsuit' },
  { id: 'towel', label: 'Towel' },
  { id: 'goggles', label: 'Goggles' },
  { id: 'water', label: 'Water' },
];
// An event to travel to: prep 15m + travel 15m of runway before `start`.
const swimming: Phase = {
  id: 'swimming',
  label: 'Swimming',
  kind: 'sport',
  start: '17:30',
  end: '18:30',
  prepBuffer: 15,
  travelBuffer: 15,
  tasks: swimKit,
  prep: 'swimsuit, towel, goggles, water',
  detail: 'Lesson — listen to the coach.',
};
// Shared wind-down: reading 8:00, brush teeth + in bed 8:30 → lights out 9:00.
const evening: Phase[] = [
  { id: 'reading', label: 'Reading', kind: 'evening', start: '20:00', end: '20:20', leadMinutes: 5, detail: '20 minutes — pick anything.' },
  { id: 'winddown', label: 'Brush teeth + in bed', kind: 'bed', start: '20:30', end: '21:00', leadMinutes: 10 },
];
const dinner = (start: string, end: string): Phase => ({ id: 'dinner', label: 'Dinner', kind: 'dinner', start, end, leadMinutes: 10 });
const hw = (start: string, end: string): Phase => ({
  id: 'hw',
  label: 'Homework',
  kind: 'hw',
  start,
  end,
  confirm: true, // blocking "is it done?" lock at start
  detail: 'Math, English, then 20 min reading.',
  tasks: [{ id: 'hw', label: 'Homework before dinner' }],
});
const shower = (start: string, end: string): Phase => ({ id: 'shower', label: 'Shower', kind: 'evening', start, end, leadMinutes: 5 });

/** An invented v1 week: the consistent core, plus swimming on Mondays. The kiosk shows it only while
 *  `scheduleEngine` is 'v1'. Deliberately clean: no per-date overrides — those are v2 one-offs. */
function phasesForDay(day: number): Phase[] {
  // The weekend — open day + dinner + wind-down.
  if (day === 0 || day === 6) return [{ id: 'free', label: 'Free time', kind: 'free', start: '08:30' }, dinner('18:00', '18:45'), ...evening];
  // Monday — swimming before dinner.
  if (day === 1) return [getReady, school, hw('15:30', '16:15'), swimming, dinner('18:45', '19:15'), shower('19:15', '19:35'), ...evening];
  // Every other weekday — the consistent core (HW before dinner).
  return [getReady, school, hw('16:00', '16:45'), dinner('18:00', '18:45'), shower('19:15', '19:35'), ...evening];
}

// Clean baseline — no per-date overrides. (v2 one-offs replace this layer.)
const overrides: Record<string, DayOverride> = {};

const appConfig: AppConfig = {
  version: '0.1.0',
  theme: 'day',
  quietHours: { start: '21:00', end: '06:45' },
  features: { chat: false, callDad: true, callMom: true, emergency: true, sandbox: false },
  scheduleEngine: 'v1', // flip to 'v2' to render the compiled schedule
};

const gates: Record<string, Gate> = {
  'screen-time': { label: 'Screen Time', unlocked: false, unlockedBy: 'schedule', autoLockAt: null, linkedChecklistId: 'getready' },
  games: { label: 'Games', unlocked: false, unlockedBy: 'schedule', autoLockAt: null, linkedChecklistId: null },
};

async function seedDeviceAuth(db: Firestore): Promise<void> {
  const loopback = /^(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]+$/;
  if (!loopback.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')
    || !loopback.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '')) return;
  const auth = getAuth();
  let uid: string;
  try {
    uid = (await auth.getUserByEmail(DEV_DEVICE.email)).uid;
  } catch {
    uid = (await auth.createUser({ email: DEV_DEVICE.email, password: DEV_DEVICE.password })).uid;
  }
  await auth.setCustomUserClaims(uid, { device: 'otto-kiosk' });
  await deviceEnrollmentRef(db).set({ activeUid: uid });
  console.log(`✓ device auth user ${DEV_DEVICE.email} (claim device=otto-kiosk)`);
}

async function seed(): Promise<void> {
  const { db, label } = resolveTarget();
  console.log(`Seeding Otto → ${label}`);

  await db.collection(COLLECTIONS.appConfig).doc(SINGLETON_IDS.appConfig).set(appConfig, { merge: true });

  const week: Record<string, Phase[]> = {};
  for (let d = 0; d < 7; d++) week[String(d)] = phasesForDay(d);
  await db
    .collection(COLLECTIONS.routine)
    .doc(SINGLETON_IDS.routine)
    .set({ tz: TZ, week, overrides, updatedAt: FieldValue.serverTimestamp() });

  // Schedule v2 source (the kiosk compiles this when scheduleEngine === 'v2').
  const { revision } = await getScheduleCore(db);
  await setScheduleCore(db, {
    expectedRevision: revision,
    tz: TZ,
    baseline: seedBaseline,
    fixtures: seedFixtures,
    occurrences: [],
    oneoffs: [],
  });

  for (const [id, gate] of Object.entries(gates)) {
    await db.collection(COLLECTIONS.gates).doc(id).set(gate, { merge: true });
  }

  // Messages, notes and nudges start empty. A nudge is a real word from a parent (sent through Life)
  // or from Otto; a made-up one attributed to a parent would mislead.

  await seedDeviceAuth(db);

  console.log(`✓ appConfig · routine (7 days) · ${Object.keys(gates).length} gates`);
}

if (require.main === module) {
  seed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
