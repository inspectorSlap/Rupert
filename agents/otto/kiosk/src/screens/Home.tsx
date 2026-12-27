import { useEffect, useState, type MutableRefObject } from 'react';
import { OttoFace, type OttoState } from '../components/OttoFace';
import { Clock } from '../components/Clock';
import { GuidanceCard } from '../components/GuidanceCard';
import { PhaseTimeline } from '../components/PhaseTimeline';
import { DayHeadline } from '../components/DayHeadline';
import { ReminderLane } from '../components/ReminderLane';
import { StatsRibbon } from '../components/StatsRibbon';
import { kidName } from '../data/schedule';
import { dateKey, guidanceFor, nowMinutes, toMinutes } from '../lib/phases';
import { dayReminders, headlineEvents } from '../lib/headline';
import { pickNudge, type NudgeContext } from '../lib/nudges';
import { riddleNudge, type RiddleView } from '../lib/riddle';
import type { OttoData } from '../store/otto';
import type { Mood, NavKey, Phase } from '../types';

const EMPTY: ReadonlySet<string> = new Set();

export function Home({
  mood,
  data,
  now,
  phases,
  onGetReadyComplete,
  onMarkDone,
  onSkip,
  onMakeup,
  held,
  heldBlockId,
  onToggleHold,
  doneToday,
  totalToday,
  tokens,
  doneByPhase,
  onToggleTask,
  rewardedRef,
  onNavigate,
  clockOverride,
  riddle,
  onOpenRiddle,
}: {
  mood: Mood;
  data: OttoData;
  now: Date;
  phases: Phase[];
  onGetReadyComplete?: (phase: Phase) => void;
  onMarkDone?: (blockId: string) => void;
  onSkip?: (blockId: string) => void; // skip a waiting goal for today
  onMakeup?: (fixtureId: string) => void; // move a once-weekly class to its makeup day
  held?: boolean; // the "bathroom button" pause
  heldBlockId?: string | null; // the task active when paused (for one-tap resolve on return)
  onToggleHold?: (held: boolean, blockId?: string) => void;
  doneToday?: number; // claimable goals completed today (for the stats ribbon)
  totalToday?: number; // total claimable goals today
  tokens?: number; // reward-economy balance today
  doneByPhase: Record<string, Set<string>>; // get-ready ticks, lifted to App (survive screen changes)
  onToggleTask: (phaseId: string, taskId: string) => void;
  rewardedRef: MutableRefObject<Set<string>>; // which get-ready phases already celebrated today
  onNavigate?: (k: NavKey) => void; // jump to a tab (the nudge's "try a brain teaser" → Learn)
  clockOverride?: Date; // DEV: when the harness freezes time, the corner clock follows it
  riddle?: RiddleView | null; // the riddle (chip in the reminder lane; the free-time nudge)
  onOpenRiddle?: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);

  // slide the focus back to "now" after 10s of no timeline activity
  useEffect(() => {
    if (selected == null) return;
    const t = window.setTimeout(() => setSelected(null), 10000);
    return () => window.clearTimeout(t);
  }, [selected]);

  const guide = guidanceFor(phases, now);
  const curId = guide.current?.id ?? null;
  // The task in hand when the day was paused — the paused screen names it and offers a one-tap
  // "done" on return (bathroom → came back, dinner's done → one tap, not two).
  const heldTask = held && heldBlockId ? phases.find((p) => p.id === heldBlockId) ?? null : null;
  // Tiers 1 & 2 of the focus: the week-ahead headline (cheap to recompute; tiny arrays).
  const headline = headlineEvents(data.scheduleV2, now);
  // The top-bar reminder lane: standing day/week notes (wear green, spirit week) — NOT
  // timed events. Kept out of the headline so a bare "remember this" never masquerades as
  // a scheduled block.
  const reminders = dayReminders(data.scheduleV2, now);

  // A word for the child in the tile's quiet moments — heading out to school, or free time.
  // From a parent or Otto (the `nudges` feed). Not shown while prepping or mid-event.
  const nudgeCtx: NudgeContext | null = guide.getReady
    ? null
    : guide.current?.kind === 'school'
      ? 'school'
      : !guide.current && !guide.allDone
        ? 'free'
        : null;
  const picked = nudgeCtx ? pickNudge(data.nudges, nudgeCtx, now) : null;
  // Free time with a riddle open: Otto asks if it's cracked — unless a parent left a word for today.
  const askRiddle = nudgeCtx === 'free' && !(picked && picked.date === dateKey(now) && picked.from !== 'otto') ? riddleNudge(riddle ?? null, now) : null;
  const nudge = askRiddle ?? picked;

  // The get-ready checklist (only phase whose checkboxes the tile shows right now).
  const gr = guide.getReady;
  const grDone = gr ? doneByPhase[gr.id] ?? EMPTY : EMPTY;
  const onToggle = (taskId: string) => {
    if (gr) onToggleTask(gr.id, taskId);
  };

  // Reward once, when a get-ready checklist is fully ticked (never after leaving).
  const grAllDone = Boolean(gr && gr.tasks && gr.tasks.length > 0 && gr.tasks.every((t) => grDone.has(t.id)));
  useEffect(() => {
    if (gr && grAllDone && !rewardedRef.current.has(gr.id)) {
      rewardedRef.current.add(gr.id);
      onGetReadyComplete?.(gr);
    }
  }, [gr, grAllDone, onGetReadyComplete, rewardedRef]);

  const isPreview = selected != null && selected !== curId;
  const preview: Phase | null = isPreview ? phases.find((p) => p.id === selected) ?? null : null;
  const previewKicker =
    preview && toMinutes(preview.start) > nowMinutes(now) ? 'COMING UP' : 'EARLIER TODAY';

  const onSelect = (id: string) => setSelected(id === curId ? null : id);

  const hasWaiting = guide.waiting.length > 0;
  const ottoState: OttoState = held
    ? 'idle' // paused → calm
    : grAllDone
      ? 'happy'
      : guide.getReady || guide.countdown?.alert || (hasWaiting && !guide.current)
        ? 'alert'
        : 'idle';
  const dayStr = now.toLocaleDateString(undefined, { weekday: 'long' }).toUpperCase();
  const dateStr = now.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
  const say = !data.ready
    ? 'Connecting…'
    : held
      ? 'Paused — take your time. 👍'
      : gr
        ? grAllDone
          ? 'Nice — you’re all set!'
          : `Let’s get ready for ${gr.label.toLowerCase()}.`
        : guide.countdown?.alert
          ? `Heads up — ${guide.next?.label} soon!`
          : guide.current
            ? `You’re in: ${guide.current.label}`
            : hasWaiting
              ? `Still on your list: ${guide.waiting[0].label}.`
              : guide.allDone
                ? `All set, ${kidName}. Nice work today.`
                : `Chill mode, ${kidName}. Ping me anytime.`;

  return (
    <>
      <div className="topbar">
        <div className="datestack">
          <div className="day">{dayStr}</div>
          <div className="date">{dateStr}</div>
        </div>
        <Clock now={clockOverride} />
      </div>

      <ReminderLane reminders={reminders} riddle={riddle ?? null} now={now} onOpenRiddle={onOpenRiddle} />

      <DayHeadline events={headline} />

      <div className="hero">
        <div className="otto-card">
          <div className="otto-stage">
            <OttoFace mood={mood} state={ottoState} />
          </div>
          <div className="otto-say">{say}</div>
        </div>
        <GuidanceCard
          guide={guide}
          preview={preview}
          previewKicker={previewKicker}
          done={grDone}
          onToggle={onToggle}
          onMarkDone={onMarkDone}
          onSkip={onSkip}
          onMakeup={onMakeup}
          held={held}
          heldTask={heldTask}
          onToggleHold={onToggleHold}
          nudge={nudge}
          onNudgeCta={askRiddle ? onOpenRiddle : onNavigate ? () => onNavigate('learn') : undefined}
        />
      </div>

      <StatsRibbon bedtime={data.schedule.bedtime} doneToday={doneToday} totalToday={totalToday} tokens={tokens} />

      <PhaseTimeline
        phases={phases}
        currentId={curId}
        selectedId={selected ?? curId}
        now={now}
        wake={data.schedule.wake}
        bed={data.schedule.bedtime}
        onSelect={onSelect}
      />
    </>
  );
}
