import { useEffect, useState } from 'react';
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  type DocumentData,
  type QueryDocumentSnapshot,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db, ensureSignedIn, onAuthStateChanged } from '../firebase';
import { installation } from '../installation';
import { ACCENT } from '../data/accents';
import type { DayOverride, Message, Note, Nudge, ParentId, Phase, PhaseKind } from '../types';
import type { Baseline, Fixture, Occurrence, OneOff } from '../lib/scheduleV2/types';
import type { Skin, SkinGraphic } from '../lib/skins';
import { isDeliveryStatus, recipientStatuses } from '../lib/composeMail';
import { PARENT_IDS } from '../lib/parents';

/** Time-of-day windows that drive theme + screensaver (editable via appConfig). */
export interface DaySchedule {
  wake: string; // "HH:mm" — morning wake / sleep screensaver ends
  bedtime: string; // "HH:mm" — night sleep / screensaver begins
  nightStart: string | null; // "HH:mm" night theme begins; null → real sunset
  schoolStart: string; // "HH:mm" — weekday "away at school" screensaver begins
  schoolEnd: string; // "HH:mm" — weekday "away at school" screensaver ends
}
export const DEFAULT_SCHEDULE: DaySchedule = {
  ...installation.dayWindows,
  nightStart: null,
};

/** Schedule v2 source doc (`scheduleV2/current`) — the kiosk compiles this on-device. */
export interface ScheduleV2Doc {
  baseline: Baseline;
  fixtures: Fixture[];
  occurrences: Occurrence[];
  oneoffs: OneOff[];
}

/** Today's runtime HIL signals (`dayState/{date}`) fed into compileDay for instant reflow. */
export interface DayHIL {
  done: string[]; // blocks the child marked "already did it"
  choices: Record<string, 'before' | 'after'>; // ambiguity flips
  skipped: string[]; // blocks the child explicitly skipped
  held: boolean; // the "bathroom button" pause
  heldBlockId: string | null; // the task active when paused (one-tap resolve on return)
  tokens: number; // reward-economy balance earned today (bedtime bank)
}
const EMPTY_HIL: DayHIL = { done: [], choices: {}, skipped: [], held: false, heldBlockId: null, tokens: 0 };

export interface OttoData {
  ready: boolean;
  routineWeek: Record<string, Phase[]> | null;
  routineOverrides: Record<string, DayOverride> | null; // per-date patches, keyed "YYYY-MM-DD"
  scheduleEngine: 'v1' | 'v2'; // which schedule the kiosk renders
  scheduleV2: ScheduleV2Doc | null;
  tz: string;
  messages: Message[];
  notes: Note[];
  nudges: Nudge[];
  quietHours: { start: string; end: string } | null;
  schedule: DaySchedule;
  mailTo: readonly ParentId[]; // the parents who can get mail: those with an address, or everyone until Otto says
  customSkin: Skin | null; // server-composed skin (appConfig/skin), or null when none/unsafe
  error: string | null;
}

const EMPTY: OttoData = {
  ready: false,
  routineWeek: null,
  routineOverrides: null,
  scheduleEngine: 'v1',
  scheduleV2: null,
  tz: installation.timezone,
  messages: [],
  notes: [],
  nudges: [],
  quietHours: null,
  schedule: DEFAULT_SCHEDULE,
  mailTo: PARENT_IDS,
  customSkin: null,
  error: null,
};

function hhmm(ts: Timestamp | undefined): string {
  const date = ts?.toDate ? ts.toDate() : new Date();
  return date.toTimeString().slice(0, 5);
}

/** Firestore phase doc → kiosk Phase (adds the client-derived accent). */
function mapPhase(p: DocumentData): Phase {
  return {
    id: p.id,
    label: p.label,
    kind: p.kind as PhaseKind,
    start: p.start,
    end: p.end,
    accent: ACCENT[p.kind as PhaseKind] ?? 'var(--ink-dim)',
    detail: p.detail,
    prepBuffer: p.prepBuffer,
    travelBuffer: p.travelBuffer,
    tasks: p.tasks,
    prep: p.prep,
    confirm: p.confirm,
    leadMinutes: p.leadMinutes,
  };
}

function mapWeek(week: Record<string, DocumentData[]> | undefined): Record<string, Phase[]> {
  const out: Record<string, Phase[]> = {};
  for (const [dayKey, arr] of Object.entries(week ?? {})) {
    out[dayKey] = (arr ?? []).map(mapPhase);
  }
  return out;
}

/** Firestore overrides map → kiosk DayOverride map (phases get accents too). */
function mapOverrides(
  overrides: Record<string, DocumentData> | undefined,
): Record<string, DayOverride> | null {
  if (!overrides) return null;
  const out: Record<string, DayOverride> = {};
  for (const [date, ov] of Object.entries(overrides)) {
    out[date] = {
      upsert: Array.isArray(ov?.upsert) ? ov.upsert.map(mapPhase) : undefined,
      remove: Array.isArray(ov?.remove) ? ov.remove : undefined,
      replaceDay: ov?.replaceDay === true ? true : undefined,
    };
  }
  return out;
}

const CHANNELS: ReadonlySet<string> = new Set(['chat', 'email', 'facechat']);
export const mapMessage = (d: QueryDocumentSnapshot<DocumentData>): Message => {
  const x = d.data();
  const who: Message['who'] = typeof x.from === 'string' && x.from !== 'otto-device' && x.from !== 'system' ? x.from : 'you';
  const ids = (value: unknown): ParentId[] | undefined =>
    Array.isArray(value) ? [...new Set(value.filter((id): id is ParentId => typeof id === 'string'))] : undefined;
  const channel = typeof x.method === 'string' && CHANNELS.has(x.method) ? (x.method as Message['channel']) : null;
  const when = x.createdAt?.toDate ? x.createdAt.toDate() : new Date();
  return {
    id: d.id,
    who,
    whoAny: ids(x.fromAny),
    body: x.body ?? '',
    channel,
    when,
    conversationId: x.conversationId ?? d.id,
    emailMessageId: typeof x.emailMessageId === 'string' ? x.emailMessageId : undefined,
    to: typeof x.to === 'string' ? x.to : undefined,
    participants: ids(x.participants),
    deliveryStatus: isDeliveryStatus(x.deliveryStatus) ? x.deliveryStatus : undefined,
    recipientStatuses: recipientStatuses(x.recipientStatuses),
  };
};
const mapNote = (d: QueryDocumentSnapshot<DocumentData>): Note => {
  const x = d.data();
  return { id: d.id, body: x.body, at: hhmm(x.createdAt) };
};
/**
 * appConfig/skin → a kiosk Skin (or null). The server composes this (image → Vision → crop/
 * flip + palette) and writes the finished day/night tokens + a hero graphic manifest; the
 * kiosk just renders it. Refuses a skin flagged unsafe, or one missing its palettes.
 */
function mapCustomSkin(d: DocumentData | undefined): Skin | null {
  if (!d || d.safe === false) return null;
  const { day, night } = d;
  if (!day || typeof day !== 'object' || !night || typeof night !== 'object') return null;
  const graphics: SkinGraphic[] | undefined = Array.isArray(d.graphics)
    ? d.graphics
        .filter((g: DocumentData) => g && typeof g.src === 'string' && typeof g.slot === 'string')
        .map((g: DocumentData) => ({
          slot: g.slot as SkinGraphic['slot'],
          src: g.src as string,
          flip: g.flip === true,
          scale: typeof g.scale === 'number' ? g.scale : undefined,
          offsetX: typeof g.offsetX === 'number' ? g.offsetX : undefined,
          offsetY: typeof g.offsetY === 'number' ? g.offsetY : undefined,
          intensity: typeof g.intensity === 'number' ? g.intensity : undefined,
        }))
    : undefined;
  return {
    id: 'custom',
    name: typeof d.name === 'string' ? d.name : 'Custom',
    blurb: typeof d.blurb === 'string' ? d.blurb : 'Made for you',
    day: day as Record<string, string>,
    night: night as Record<string, string>,
    graphics,
    composedAt: typeof d.composedAt === 'number' ? d.composedAt : undefined,
  };
}

const mapNudge = (d: QueryDocumentSnapshot<DocumentData>): Nudge => {
  const x = d.data();
  return {
    id: d.id,
    context: (typeof x.context === 'string' ? x.context : 'free') as Nudge['context'],
    from: typeof x.from === 'string' && x.from ? x.from : 'otto',
    text: x.text ?? '',
    cta: typeof x.cta === 'string' ? x.cta : undefined,
    date: typeof x.date === 'string' ? x.date : undefined,
  };
};

/**
 * Live Otto state from Firestore. This is the ONLY thing that changed to go
 * live — the components render exactly as they did against the mock.
 */
export function useOttoData(): OttoData {
  const [state, setState] = useState<OttoData>(EMPTY);

  useEffect(() => {
    let cancelled = false;
    const unsubs: Array<() => void> = [];
    const set = (patch: Partial<OttoData>) => setState((s) => ({ ...s, ...patch }));

    ensureSignedIn().catch((e) => set({ error: String(e) }));

    const off = onAuthStateChanged(auth, (user) => {
      if (!user || cancelled || unsubs.length) return;

      unsubs.push(
        onSnapshot(
          doc(db, 'routine', 'current'),
          (snap) => {
            const d = snap.data();
            if (d)
              set({
                routineWeek: mapWeek(d.week),
                routineOverrides: mapOverrides(d.overrides),
                tz: d.tz ?? EMPTY.tz,
                ready: true,
              });
          },
          (err) => set({ error: String(err) }),
        ),
      );
      // Schedule v2 source — compiled on-device when scheduleEngine === 'v2'.
      unsubs.push(
        onSnapshot(doc(db, 'scheduleV2', 'current'), (snap) => {
          const d = snap.data();
          set({
            scheduleV2: d
              ? { baseline: d.baseline as Baseline, fixtures: (d.fixtures ?? []) as Fixture[], occurrences: (d.occurrences ?? []) as Occurrence[], oneoffs: (d.oneoffs ?? []) as OneOff[] }
              : null,
          });
        }),
      );
      // All comms — the child's own (from 'otto-device' → 'you') and parent replies,
      // newest first. Chat and email share one card; the channel is just a note.
      unsubs.push(
        onSnapshot(query(collection(db, 'messages'), orderBy('createdAt', 'desc')), (snap) =>
          set({ messages: snap.docs.map(mapMessage) }),
        ),
      );
      unsubs.push(
        onSnapshot(query(collection(db, 'notes'), orderBy('createdAt', 'desc')), (snap) =>
          set({ notes: snap.docs.map(mapNote) }),
        ),
      );
      // Contextual encouragements (a parent's or Otto's) shown in the tile's quiet moments.
      unsubs.push(
        onSnapshot(query(collection(db, 'nudges'), orderBy('createdAt', 'desc')), (snap) =>
          set({ nudges: snap.docs.map(mapNudge) }),
        ),
      );
      // Server-composed skin (an emailed photo → a Vision-built skin). The kiosk applies it
      // through the same path as a built-in skin (see App + lib/skins).
      unsubs.push(
        onSnapshot(
          doc(db, 'appConfig', 'skin'),
          (snap) => set({ customSkin: mapCustomSkin(snap.data()) }),
          () => set({ customSkin: null }),
        ),
      );
      unsubs.push(
        onSnapshot(doc(db, 'appConfig', 'kiosk'), (snap) => {
          const d = snap.data();
          if (!d) return;
          set({
            quietHours: d.quietHours ?? null,
            mailTo: Array.isArray(d.mailTo) ? PARENT_IDS.filter((id) => d.mailTo.includes(id)) : PARENT_IDS,
            scheduleEngine: d.scheduleEngine === 'v2' ? 'v2' : 'v1',
            schedule: {
              wake: d.wake ?? DEFAULT_SCHEDULE.wake,
              bedtime: d.bedtime ?? DEFAULT_SCHEDULE.bedtime,
              nightStart: d.nightStart ?? DEFAULT_SCHEDULE.nightStart,
              schoolStart: d.schoolStart ?? DEFAULT_SCHEDULE.schoolStart,
              schoolEnd: d.schoolEnd ?? DEFAULT_SCHEDULE.schoolEnd,
            },
          });
        }),
      );
    });

    return () => {
      cancelled = true;
      off();
      unsubs.forEach((u) => u());
    };
  }, []);

  return state;
}

/**
 * Today's Schedule v2 HIL signals (`dayState/{dateKey}`) — the child's "already did it"
 * drops and ambiguity flips. Keyed by the local date so it re-subscribes at the day
 * rollover (the kiosk runs 24/7). App feeds this into compileDay so a tap re-compacts
 * the day instantly. Empty until the doc exists (the common case: nothing marked yet).
 */
export function useDayState(dateKey: string): DayHIL {
  const [hil, setHil] = useState<DayHIL>(EMPTY_HIL);

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | undefined;
    setHil(EMPTY_HIL); // a new day starts clean until its doc loads

    ensureSignedIn().catch(() => {});
    const off = onAuthStateChanged(auth, (user) => {
      if (!user || cancelled || unsub) return;
      unsub = onSnapshot(
        doc(db, 'dayState', dateKey),
        (snap) => {
          const d = snap.data();
          setHil(
            d
              ? {
                  done: Array.isArray(d.done) ? (d.done as string[]) : [],
                  choices: (d.choices ?? {}) as Record<string, 'before' | 'after'>,
                  skipped: Array.isArray(d.skipped) ? (d.skipped as string[]) : [],
                  held: d.held === true,
                  heldBlockId: typeof d.heldBlockId === 'string' ? (d.heldBlockId as string) : null,
                  tokens: typeof d.tokens === 'number' ? (d.tokens as number) : 0,
                }
              : EMPTY_HIL,
          );
        },
        () => setHil(EMPTY_HIL),
      );
    });

    return () => {
      cancelled = true;
      off();
      unsub?.();
    };
  }, [dateKey]);

  return hil;
}
