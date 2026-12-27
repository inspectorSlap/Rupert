/**
 * An invented week in v2 form: what `npm run seed` writes when the settings hold no `schedule` of their own,
 * AND what the resolver tests use, so they can't drift.
 *
 * FOUR frames, decoupling the DAY shape from the NIGHT shape:
 *   school  — Mon–Thu: school day + homework + early (9:00) bed.
 *   friday  — Fri: school day, but a relaxed night — NO homework, later (9:45) bed.
 *   open    — Sat: no school, late wake, relaxed 9:45 night.
 *   sunday  — Sun: no school (late wake) BUT a weekday bedtime (9:00), ready for Monday.
 */
import { settings } from '../../profile/settings';
import type { Baseline, Block, Fixture, FrameId, PhaseTask } from './types';

// ── shared block factories (so school & friday, open & sunday can't drift) ──
const getReadyTasks: PhaseTask[] = [
  { id: 'teeth', label: 'Brush teeth' },
  { id: 'hair', label: 'Brush hair' },
  { id: 'dressed', label: 'Get dressed' },
  { id: 'socks', label: 'Socks' }, // its own checkbox — a real reminder, not a parenthetical
  { id: 'homework', label: 'Homework', hint: 'packed in your backpack' },
  { id: 'lunch', label: 'Lunch' },
  { id: 'water', label: 'Water' },
  { id: 'backpack', label: 'Backpack' },
];

// Pinned school morning: wake 7:00 → breakfast 7:15 → get-ready 7:45 (full checklist alarm)
// → off at 8:15. No prep buffers — each phase happens AT its clock time (place.at walls).
const schoolMorning = (frame: FrameId): Block[] => [
  { id: 'wakeup', label: 'Wake up', kind: 'getready', tag: 'school-prep', frame, duration: 15, move: 'fixed', place: { at: '07:00' }, detail: `Good morning, ${settings.childName}! 🌅` },
  { id: 'breakfast', label: 'Breakfast', kind: 'dinner', tag: 'meal', frame, duration: 30, move: 'fixed', place: { at: '07:15' }, detail: 'Fuel up for the day.' },
  { id: 'getready', label: 'Get ready for school', kind: 'getready', tag: 'school-prep', frame, duration: 30, move: 'fixed', place: { at: '07:45' }, detail: 'Brush up, get dressed, pack up — out the door at 8:15!', prep: { tasks: getReadyTasks } },
];
const schoolAnchor = (frame: FrameId) => ({ id: 'school', label: 'School', tag: 'school' as const, frame, role: 'block' as const, at: '08:15', end: '14:45' });
const dinner = (frame: FrameId): Block => ({ id: 'dinner', label: 'Dinner', kind: 'dinner', tag: 'meal', frame, duration: 45, move: 'bumpable', bumpBias: 'earlier', place: { prefer: '18:00' } });
const shower = (frame: FrameId): Block => ({ id: 'shower', label: 'Shower', kind: 'evening', tag: 'hygiene', frame, duration: 20, minDuration: 10, move: 'compressible', place: { prefer: '19:15' } });
// wind-down anchored to lights-out, so it slides with each frame's bedtime.
const windDown = (frame: FrameId): Block[] => [
  { id: 'reading', label: 'Reading', kind: 'evening', tag: 'wind-down', frame, duration: 20, move: 'bumpable', place: { beforeSleep: 60 }, detail: '20 minutes — pick anything.' },
  { id: 'winddown', label: 'Brush teeth + in bed', kind: 'bed', tag: 'wind-down', frame, duration: 30, move: 'bumpable', place: { beforeSleep: 30 } },
];

export const sampleBaseline: Baseline = {
  frames: {
    // Mon–Thu: school day, homework, early bed.
    school: {
      id: 'school', wake: '07:00', sleep: '21:00',
      anchors: [schoolAnchor('school')],
      blocks: [
        ...schoolMorning('school'),
        { id: 'hw', label: 'Homework', kind: 'hw', tag: 'hw', frame: 'school', duration: 45, move: 'bumpable', bumpBias: 'later', place: { prefer: '16:00' }, detail: 'Math, English, then 20 min reading.', prep: { confirm: true } },
        dinner('school'),
        shower('school'),
        ...windDown('school'),
      ],
    },
    // Friday: school day, but the night gets the "weekend treatment" — NO homework, later bed.
    friday: {
      id: 'friday', wake: '07:00', sleep: '21:45',
      anchors: [schoolAnchor('friday')],
      blocks: [...schoolMorning('friday'), dinner('friday'), shower('friday'), ...windDown('friday')],
    },
    // Saturday: no school, relaxed — late wake, later bed.
    open: {
      id: 'open', wake: '08:30', sleep: '21:45', anchors: [],
      blocks: [dinner('open'), shower('open'), ...windDown('open')],
    },
    // Sunday: no school (late wake) BUT a weekday bedtime to be ready for Monday.
    sunday: {
      id: 'sunday', wake: '08:30', sleep: '21:00', anchors: [],
      blocks: [dinner('sunday'), shower('sunday'), ...windDown('sunday')],
    },
  },
  dayFrame: { '0': 'sunday', '1': 'school', '2': 'school', '3': 'school', '4': 'school', '5': 'friday', '6': 'open' },
};

/** What a new schedule starts from: the family's own week from the settings, else the invented one. Fixtures are for
 *  STABLE weekly commitments only. Seasonal things (practice, games) move and end, so they belong in one-offs or
 *  occurrences, which Life writes from the calendar. */
export const seedBaseline: Baseline = settings.schedule?.baseline ?? sampleBaseline;
export const seedFixtures: Fixture[] = settings.schedule?.fixtures ?? [];
