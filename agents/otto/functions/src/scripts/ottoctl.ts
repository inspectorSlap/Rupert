/**
 * ottoctl — the Otto dev harness CLI (EMULATOR ONLY).
 *
 * Drive the local emulator to test schedule permutations without waiting for real time:
 * inject holidays / half days / one-off events, set or skip a fixture occurrence, mark a
 * block done, flip an ambiguity — then either watch the kiosk react live (its Firestore
 * listeners) or print the compiled day right here with `show`.
 *
 *   scripts/ctl.sh show wed            # compile + print Wednesday's day
 *   scripts/ctl.sh holiday tomorrow    # tomorrow → the open frame (no school)
 *   scripts/ctl.sh event Dentist 15:30 60 wed
 *   scripts/ctl.sh occ soccer-game sun 16:00
 *   scripts/ctl.sh done shower         # "already showered" for today
 *   scripts/ctl.sh choice soccer-practice~dinner before wed
 *   scripts/ctl.sh reset               # reseed clean (engine v2)
 *
 * Refuses to run against prod — it only ever talks to the Firestore emulator.
 */
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { seedBaseline, seedFixtures } from '../lib/scheduleV2/seedData';
import { settings } from '../profile/settings';
import { compileDay } from '../lib/scheduleV2/compile';
import { getScheduleCore, setScheduleCore } from '../services/adminSchedule';
import { readScheduleSource, writeScheduleSource } from '../services/scheduleSource';
import { awardTokensCore, markDoneCore, setChoiceCore, setHoldCore, skipBlockCore } from '../services/dayState';
import type { Baseline, Effect, Fixture, Occurrence, OneOff, PhaseKind } from '../lib/scheduleV2/types';

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('✋ ottoctl is emulator-only. Set FIRESTORE_EMULATOR_HOST (the harness does this for you).');
  process.exit(1);
}
initializeApp({ projectId: process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT ?? 'demo-otto' });
const db: Firestore = getFirestore();

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const pad = (n: number) => String(n).padStart(2, '0');
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Does this token look like a date arg (today|tomorrow|mon..sun|YYYY-MM-DD)? */
function isDateToken(s?: string): boolean {
  if (!s) return false;
  const l = s.toLowerCase();
  return l === 'today' || l === 'tomorrow' || /^\d{4}-\d{2}-\d{2}$/.test(s) || WEEKDAYS.includes(l.slice(0, 3));
}

/** today | tomorrow | mon..sun (next such weekday) | YYYY-MM-DD → "YYYY-MM-DD". */
function resolveDate(arg?: string): string {
  const t = new Date();
  if (!arg || arg === 'today') return keyOf(t);
  if (arg === 'tomorrow') return keyOf(new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1));
  if (/^\d{4}-\d{2}-\d{2}$/.test(arg)) return arg;
  const wd = WEEKDAYS.indexOf(arg.toLowerCase().slice(0, 3));
  if (wd >= 0) {
    const delta = (wd - t.getDay() + 7) % 7; // the next such weekday (today counts)
    return keyOf(new Date(t.getFullYear(), t.getMonth(), t.getDate() + delta));
  }
  throw new Error(`bad date "${arg}" — use today|tomorrow|mon..sun|YYYY-MM-DD`);
}
const dateToLocal = (key: string): Date => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
};

const schedRef = () => db.collection('scheduleV2').doc('current');
async function readSched(): Promise<{ baseline: Baseline; fixtures: Fixture[]; occurrences: Occurrence[]; oneoffs: OneOff[] }> {
  const d = (await schedRef().get()).data();
  if (!d?.baseline) throw new Error('scheduleV2/current not seeded — run `scripts/ctl.sh reset`.');
  return {
    baseline: d.baseline as Baseline,
    fixtures: (d.fixtures ?? []) as Fixture[],
    occurrences: (d.occurrences ?? []) as Occurrence[],
    oneoffs: (d.oneoffs ?? []) as OneOff[],
  };
}

/** Apply an emulator edit to the transaction's current source, using production validation. */
async function editSchedule(
  edit: (source: Awaited<ReturnType<typeof readScheduleSource>>['source']) => Parameters<typeof writeScheduleSource>[3],
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const current = await readScheduleSource(tx, db);
    if (!current.source.baseline) throw new Error('scheduleV2/current not seeded — run `scripts/ctl.sh reset`.');
    writeScheduleSource(tx, db, current, edit(current.source));
  });
}

async function addOneOff(
  date: string,
  label: string,
  ops: Effect[],
  extra?: { kind?: OneOff['kind']; scope?: OneOff['scope'] },
): Promise<void> {
  const id = `manual-${date}-${Math.random().toString(36).slice(2, 7)}`;
  await editSchedule(({ oneoffs }) => ({ oneoffs: [...oneoffs, { id, date, label, source: 'manual', ...extra, ops }] }));
  console.log(`✓ ${label} → ${date}   (remove it: scripts/ctl.sh rm ${id}   ·   or: scripts/ctl.sh undo)`);
}

/** Remove a single one-off by id (events, holidays, half days, …). */
async function removeOneOff(id: string): Promise<void> {
  await editSchedule(({ oneoffs }) => {
    const next = oneoffs.filter((o) => o.id !== id);
    if (next.length === oneoffs.length) throw new Error(`no one-off "${id}" — see \`scripts/ctl.sh status\``);
    return { oneoffs: next };
  });
  console.log(`✓ removed one-off ${id}`);
}

async function setOccurrence(fixtureId: string, date: string, occ: Partial<Occurrence>): Promise<void> {
  const clear = occ.at === undefined && occ.skip === undefined;
  await editSchedule(({ fixtures, occurrences }) => {
    if (!fixtures.some((f) => f.id === fixtureId)) {
      throw new Error(`no fixture "${fixtureId}" — known: ${fixtures.map((f) => f.id).join(', ')}`);
    }
    const rest = occurrences.filter((o) => !(o.fixtureId === fixtureId && o.date === date));
    if (!clear) rest.push({ fixtureId, date, ...occ });
    return { occurrences: rest };
  });
  console.log(clear ? `✓ cleared ${fixtureId} @ ${date}` : `✓ ${fixtureId} @ ${date} → ${JSON.stringify(occ)}`);
}

async function show(date: string): Promise<void> {
  const s = await readSched();
  const ds = (await db.collection('dayState').doc(date).get()).data() as { done?: string[]; choices?: Record<string, 'before' | 'after'> } | undefined;
  const engine = ((await db.collection('appConfig').doc('kiosk').get()).data()?.scheduleEngine ?? 'v1') as string;
  const state = { date, done: ds?.done ?? [], choices: ds?.choices ?? {} };
  const { phases, flags } = compileDay(s.baseline, s.fixtures, s.occurrences, s.oneoffs, state, dateToLocal(date));

  const d = dateToLocal(date);
  console.log(`\n  ${date} (${d.toLocaleDateString(undefined, { weekday: 'long' })})   engine=${engine}${engine !== 'v2' ? '  ⚠ kiosk is on v1 — flip with `scripts/ctl.sh engine v2`' : ''}`);
  if (state.done.length) console.log(`  done: ${state.done.join(', ')}`);
  if (Object.keys(state.choices).length) console.log(`  choices: ${JSON.stringify(state.choices)}`);
  console.log('  ┌─────────────┬──────────────────────────┬──────────');
  for (const p of phases) {
    const span = `${p.start}${p.end ? `–${p.end}` : ''}`.padEnd(11);
    const extras = [p.confirm ? 'confirm' : '', p.selfDone ? 'self-done' : '', p.prepBuffer ? `prep${p.prepBuffer}+${p.travelBuffer ?? 0}` : ''].filter(Boolean).join(' ');
    console.log(`  │ ${span} │ ${p.label.padEnd(24)} │ ${p.kind}${extras ? '  ·  ' + extras : ''}`);
  }
  console.log('  └─────────────┴──────────────────────────┴──────────');
  if (flags.length) for (const f of flags) console.log(`  ⚠ ${f.code}: ${f.message}`);
  console.log('  (free-time gaps are filled client-side; not shown here)\n');
}

async function reset(): Promise<void> {
  const { revision } = await getScheduleCore(db);
  await setScheduleCore(db, {
    expectedRevision: revision,
    tz: settings.timezone,
    baseline: seedBaseline,
    fixtures: seedFixtures,
    occurrences: [],
    oneoffs: [],
  });
  await db.collection('appConfig').doc('kiosk').set({ scheduleEngine: 'v2' }, { merge: true });
  const days = await db.collection('dayState').listDocuments();
  await Promise.all(days.map((r) => r.delete()));
  console.log(`✓ reset: scheduleV2 reseeded, engine=v2, ${days.length} dayState doc(s) cleared`);
}

async function status(): Promise<void> {
  const s = await readSched();
  const engine = (await db.collection('appConfig').doc('kiosk').get()).data()?.scheduleEngine ?? 'v1';
  console.log(`engine=${engine}  fixtures=${s.fixtures.length}  occurrences=${s.occurrences.length}  one-offs=${s.oneoffs.length}`);
  if (!s.oneoffs.length && !s.occurrences.length) console.log('  (no one-offs or occurrences — clean)');
  for (const o of s.oneoffs) console.log(`  one-off  ${o.id}  ${o.date}  ${o.label}  [${o.ops.map((op) => op.op).join(',')}]   (rm: scripts/ctl.sh rm ${o.id})`);
  for (const o of s.occurrences) console.log(`  occ  ${o.date}  ${o.fixtureId}  ${o.skip ? 'SKIP' : o.at}   (clear: scripts/ctl.sh occ ${o.fixtureId} ${o.date} clear)`);
}

async function clearDay(date: string): Promise<void> {
  await editSchedule(({ oneoffs, occurrences }) => ({
    oneoffs: oneoffs.filter((o) => o.date !== date),
    occurrences: occurrences.filter((o) => o.date !== date),
  }));
  await db.collection('dayState').doc(date).delete().catch(() => {});
  console.log(`✓ cleared one-offs, occurrences & dayState for ${date}`);
}

const NUDGE_SENDERS = [...settings.parents.map((p) => p.id), 'otto'];
/** Send a contextual encouragement to the kiosk's tile (a parent or Otto). */
async function addNudge(context: string, from: string, text: string): Promise<void> {
  if (context !== 'school' && context !== 'free') throw new Error("context must be 'school' or 'free'");
  if (!NUDGE_SENDERS.includes(from)) throw new Error(`from must be one of ${NUDGE_SENDERS.join(', ')}`);
  if (!text) throw new Error('a message is required');
  const date = keyOf(new Date()); // dated today → shows right away (vs the evergreen rotation)
  const ref = await db.collection('nudges').add({ context, from, text, date, createdAt: FieldValue.serverTimestamp(), createdBy: 'ctl' });
  console.log(`✓ ${from} → ${settings.childName} (${context}, ${date}): "${text}"   (${ref.id})`);
}

/** Empty Messages + Notes. */
async function clearComms(): Promise<void> {
  let n = 0;
  for (const coll of ['messages', 'notes']) {
    const docs = await db.collection(coll).listDocuments();
    await Promise.all(docs.map((d) => d.delete()));
    n += docs.length;
  }
  console.log(`✓ cleared Messages + Notes (${n} docs)`);
}

function help(): void {
  console.log(`ottoctl — Otto dev harness (emulator only)

  status                        engine + one-offs + occurrences
  show [date]                   compile & print a day (default today)
  engine <v1|v2>                which schedule the kiosk renders

  holiday [date]                → open frame (no school)
  halfday [date] [start] [end]  school 10:00–13:00 by default
  delayed [date] [start]        delayed open (school starts late; default 10:00)
  event <label> <HH:MM> [dur] [date] [kind]   one-off event (default 60m, rec)
  note <label…> [date] [--week]   top-bar reminder (wear green, spirit week) — not a timed event
  dinner [date] [HH:MM]         replace dinner with a fixed meal (default 16:00)
  cancel <tag> [date]           drop a block by tag (e.g. cancel rec)

  occ <fixtureId> <date> <HH:MM|skip|clear>   set/skip a fixture this week
  done <blockId> [date]         "already did it" (validated)
  undone <blockId> [date]       undo it
  skip <blockId> [date]         skip a goal for the day (recorded, not "done")
  unskip <blockId> [date]       undo the skip
  hold [blockId] [date]         pause Otto on a task (the "bathroom button"); unhold [date] resumes
  tokens <amount> [date]        award/deduct reward tokens (bedtime bank)
  choice <key> <before|after|clear> [date]    flip an ambiguity

  nudge <school|free> <${NUDGE_SENDERS.join('|')}> <message…>   send a tile message to the kiosk
  clear-comms                   empty Messages + Notes

  rm <one-off-id>               remove one event/holiday/… (id from status, or shown when added)
  undo                          remove the most recently added one-off
  clear-day [date]              remove that date's one-offs/occurrences/dayState
  reset                         reseed clean (engine v2)

  date = today | tomorrow | mon..sun | YYYY-MM-DD`);
}

async function main(): Promise<void> {
  const [cmd, ...a] = process.argv.slice(2);
  switch (cmd) {
    case undefined:
    case 'help':
      return help();
    case 'status':
      return status();
    case 'show':
      return show(resolveDate(a[0]));
    case 'engine': {
      const e = a[0];
      if (e !== 'v1' && e !== 'v2') throw new Error('engine must be v1 or v2');
      await db.collection('appConfig').doc('kiosk').set({ scheduleEngine: e }, { merge: true });
      return console.log(`✓ engine → ${e}`);
    }
    case 'holiday':
      return addOneOff(resolveDate(a[0]), 'Holiday', [{ op: 'setFrame', frame: 'open' }]);
    case 'halfday':
      return addOneOff(resolveDate(a[0]), 'Half day', [{ op: 'adjustSchool', start: a[1] ?? '10:00', end: a[2] ?? '13:00' }]);
    case 'delayed':
      return addOneOff(resolveDate(a[0]), 'Delayed open', [{ op: 'adjustSchool', start: a[1] ?? '10:00', wake: a[1] ?? '10:00' }]);
    case 'event': {
      // Label may be several words (no quotes needed): the time is the first HH:MM
      // token, everything before it is the label, and [durMin] [date] [kind] follow.
      const ti = a.findIndex((x) => /^\d{1,2}:\d{2}$/.test(x));
      if (ti < 1) throw new Error('usage: event <label…> <HH:MM> [durMin] [date] [kind]   (e.g. event Soccer Practice 18:00 90 tue)');
      const label = a.slice(0, ti).join(' ');
      const at = a[ti];
      const rest = a.slice(ti + 1);
      let duration = 60;
      if (rest[0] && /^\d+$/.test(rest[0])) duration = Number(rest.shift());
      if (!Number.isFinite(duration) || duration <= 0) throw new Error(`bad duration — minutes, e.g. 60`);
      const dateArg = isDateToken(rest[0]) ? rest.shift() : undefined;
      const kind = rest[0];
      const id = `evt-${label.toLowerCase().replace(/\W+/g, '-')}`;
      return addOneOff(resolveDate(dateArg), label, [
        { op: 'insert', block: { id, label, kind: (kind as PhaseKind) ?? 'rec', tag: 'activity', duration, move: 'fixed', place: { at } } },
      ]);
    }
    case 'note': {
      // A top-bar REMINDER (not a timed event): note <label…> [date] [--week]
      //   note Wear green thu          → a day note on Thursday
      //   note Spirit Week mon --week  → a week note spanning that whole week
      const wk = a.indexOf('--week');
      const scope: OneOff['scope'] = wk >= 0 ? 'week' : 'day';
      const rest = wk >= 0 ? a.filter((_, i) => i !== wk) : [...a];
      const dateArg = isDateToken(rest[rest.length - 1]) ? rest.pop() : undefined;
      const label = rest.join(' ');
      if (!label) throw new Error('usage: note <label…> [date] [--week]   (e.g. note Wear green thu  ·  note Spirit Week mon --week)');
      return addOneOff(resolveDate(dateArg), label, [], { kind: 'note', scope });
    }
    case 'dinner':
      return addOneOff(resolveDate(a[0]), 'Dinner out', [
        { op: 'replace', target: { tag: 'meal' }, with: { id: 'dinner-out', label: 'Dinner out', kind: 'dinner', tag: 'meal', duration: 60, move: 'fixed', place: { at: a[1] ?? '16:00' } } },
      ]);
    case 'cancel': {
      if (!a[0]) throw new Error('usage: cancel <tag> [date]');
      return addOneOff(resolveDate(a[1]), `Cancel ${a[0]}`, [{ op: 'cancel', target: { tag: a[0] } }]);
    }
    case 'occ': {
      const [fixtureId, dateArg, val] = a;
      if (!fixtureId || !dateArg || !val) throw new Error('usage: occ <fixtureId> <date> <HH:MM|skip|clear>');
      const date = resolveDate(dateArg);
      if (val === 'skip') return setOccurrence(fixtureId, date, { skip: true });
      if (val === 'clear') return setOccurrence(fixtureId, date, {});
      return setOccurrence(fixtureId, date, { at: val });
    }
    case 'done':
      if (!a[0]) throw new Error('usage: done <blockId> [date]');
      return void (await markDoneCore(db, { date: resolveDate(a[1]), blockId: a[0], done: true }).then((r) => console.log(`✓ done: ${JSON.stringify(r.done)}`)));
    case 'undone':
      if (!a[0]) throw new Error('usage: undone <blockId> [date]');
      return void (await markDoneCore(db, { date: resolveDate(a[1]), blockId: a[0], done: false }).then((r) => console.log(`✓ done: ${JSON.stringify(r.done)}`)));
    case 'choice': {
      const [key, side, dateArg] = a;
      if (!key || !side) throw new Error('usage: choice <key> <before|after|clear> [date]');
      const value = side === 'clear' ? null : (side as 'before' | 'after');
      return void (await setChoiceCore(db, { date: resolveDate(dateArg), key, value }).then((r) => console.log(`✓ choices: ${JSON.stringify(r.choices)}`)));
    }
    case 'skip':
      if (!a[0]) throw new Error('usage: skip <blockId> [date]');
      return void (await skipBlockCore(db, { date: resolveDate(a[1]), blockId: a[0], skip: true }).then((r) => console.log(`✓ skipped: ${JSON.stringify(r.skipped)}`)));
    case 'unskip':
      if (!a[0]) throw new Error('usage: unskip <blockId> [date]');
      return void (await skipBlockCore(db, { date: resolveDate(a[1]), blockId: a[0], skip: false }).then((r) => console.log(`✓ skipped: ${JSON.stringify(r.skipped)}`)));
    case 'hold':
      return void (await setHoldCore(db, { date: resolveDate(a[1]), held: true, blockId: a[0] }).then((r) => console.log(`✓ held (paused${r.heldBlockId ? ` on ${r.heldBlockId}` : ''})`)));
    case 'unhold':
      return void (await setHoldCore(db, { date: resolveDate(a[0]), held: false }).then(() => console.log('✓ resumed')));
    case 'tokens':
      if (!a[0]) throw new Error('usage: tokens <amount> [date]   (reward-economy bedtime bank)');
      return void (await awardTokensCore(db, { date: resolveDate(a[1]), amount: Number(a[0]), reason: 'ctl' }).then((r) => console.log(`✓ tokens: ${r.tokens}`)));
    case 'nudge': {
      const [context, from, ...rest] = a;
      if (!context || !from || rest.length === 0) throw new Error(`usage: nudge <school|free> <${NUDGE_SENDERS.join('|')}> <message…>`);
      return addNudge(context, from, rest.join(' '));
    }
    case 'clear-comms':
      return clearComms();
    case 'rm':
    case 'remove':
      if (!a[0]) throw new Error('usage: rm <one-off-id>   (see `scripts/ctl.sh status`)');
      return removeOneOff(a[0]);
    case 'undo': {
      const { oneoffs } = await readSched();
      if (!oneoffs.length) throw new Error('nothing to undo — no one-offs.');
      return removeOneOff(oneoffs[oneoffs.length - 1].id);
    }
    case 'clear-day':
      return clearDay(resolveDate(a[0]));
    case 'reset':
      return reset();
    default:
      throw new Error(`unknown command "${cmd}" — try \`scripts/ctl.sh help\``);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    // The emulator isn't up (or was torn down) → a cryptic gRPC error. Say it plainly.
    if (/UNAVAILABLE|ECONNREFUSED|No connection established|DEADLINE_EXCEEDED/i.test(msg)) {
      console.error(`✗ Can't reach the Firestore emulator at ${process.env.FIRESTORE_EMULATOR_HOST}.\n  Is the harness running? Start it in another tab with:  scripts/harness.sh`);
    } else {
      console.error(`✗ ${msg}`);
    }
    // Exit 0 on a handled error: this is an interactive, emulator-only dev CLI — the ✗
    // line is the signal, and a non-zero code just makes npm print a banner
    // that reads like a crash. Real bugs still surface via the message above.
    process.exit(0);
  });
