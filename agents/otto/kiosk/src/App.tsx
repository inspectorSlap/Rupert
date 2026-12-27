import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { httpsCallable } from 'firebase/functions';
import { SideNav } from './components/SideNav';
import { Home } from './screens/Home';
import { WeekView } from './components/WeekView';
import { CommsSection } from './components/CommsSection';
import { NotesPanel } from './components/NotesPanel';
import { Learn } from './screens/Learn';
import { Skins } from './screens/Skins';
import { Room } from './screens/Room';
import { applySkin, getSkin, loadAutoAt, loadSkinId, registerCustomSkins, saveAutoAt, saveSkinId } from './lib/skins';
import { SkinFrame } from './components/SkinFrame';
import { WakeAlarm } from './components/WakeAlarm';
import { useAlarm } from './store/alarm';
import { useWakeAlarm } from './lib/wakeAlarm';
import { TransitionAlarm, type AlarmPhase, type TakeoverTone } from './components/TransitionAlarm';
import { functions } from './firebase';
import { useOttoData, useDayState } from './store/otto';
import {
  dateKey,
  milestonesForDay,
  nowMinutes,
  prepProse,
  resolveDayPhases,
  type Milestone,
} from './lib/phases';
import { compileDay } from './lib/scheduleV2/compile';
import type { Flag } from './lib/scheduleV2/types';
import { DevBar } from './components/DevBar';
import { useClock } from './lib/devClock';
import { dayState, screenCovered, screensaverMode, type DayWindows, type SaverConfig } from './lib/daytime';
import { kidName } from './data/schedule';
import { sunsetHHMM } from './lib/sun';
import { Screensaver } from './components/Screensaver';
import type { Mood, NavKey, ParentMailReceipt, Phase, SendParentMail } from './types';
import { NOTE_LIMIT } from './lib/noteDraft';
import { useNoteDraft, useNoteOwner } from './store/noteDraft';
import { useRiddle } from './store/riddle';
import { RiddleSheet } from './components/RiddleSheet';

type AlarmMode = 'flashy' | 'subtle' | 'off';
interface Takeover {
  phase: AlarmPhase;
  tone: TakeoverTone;
  blockId?: string; // the block a confirm-lock records against ("YES — done" → markDone)
}

function SettingsView({
  alarmMode,
  onAlarmMode,
  onTestAlarm,
  onTestLock,
  onTestCelebrate,
}: {
  alarmMode: AlarmMode;
  onAlarmMode: (m: AlarmMode) => void;
  onTestAlarm: () => void;
  onTestLock: () => void;
  onTestCelebrate: () => void;
}) {
  return (
    <div className="settings">
      <h2>Settings</h2>
      <div className="setrow">
        <div>
          <div className="setlabel">Transition alarm</div>
          <div className="sethint">How boldly Otto grabs your attention when it’s time to switch phases.</div>
        </div>
        <div className="segmented">
          {(['flashy', 'subtle', 'off'] as const).map((m) => (
            <button key={m} className={`seg${alarmMode === m ? ' on' : ''}`} onClick={() => onAlarmMode(m)}>
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className="testrow">
        <button className="testbtn" onClick={onTestAlarm}>
          ▶ Test get-ready alarm
        </button>
        <button className="testbtn" onClick={onTestLock}>
          ▶ Test homework lock
        </button>
        <button className="testbtn" onClick={onTestCelebrate}>
          ▶ Test celebration
        </button>
      </div>
    </div>
  );
}

/* ── milestone → takeover builders ────────────────────────────────────────── */

// Alarms are bare alerts — NEVER checkboxes. The get-ready checklist lives on the
// TILE (the GET READY screen); these just say it's time and dismiss to that screen.

/** get-ready alarm: "time to get ready" → lands on the get-ready checkbox screen. */
function getReadyTakeover(p: Phase): Takeover {
  return {
    phase: {
      label: p.label,
      accent: p.accent,
      kicker: '◤ GET READY ◥',
      sub: `Time to get ready for ${p.label.toLowerCase()}.`,
    },
    tone: 'alert',
  };
}
/** leave alarm: "time to leave" + a prose bring reminder — no checkboxes. */
function leaveTakeover(p: Phase): Takeover {
  const prose = prepProse(p);
  return {
    phase: {
      label: p.label,
      accent: p.accent,
      kicker: '◤ TIME TO LEAVE ◥',
      sub: prose ? `Bring: ${prose}` : 'Head out the door — you’ve got this!',
    },
    tone: 'alert',
  };
}
function confirmTakeover(p: Phase): Takeover {
  return { phase: { label: p.label, accent: p.accent, sub: `Is your ${p.label.toLowerCase()} done?` }, tone: 'confirm', blockId: p.id };
}
function transitionTakeover(p: Phase): Takeover {
  return { phase: { label: p.label, accent: p.accent, sub: 'Let’s go!' }, tone: 'alert' };
}
function rewardTakeover(p: Phase): Takeover {
  return { phase: { label: p.label, accent: 'var(--lime)', sub: 'All set — nice work getting ready! 💪' }, tone: 'celebrate' };
}

/**
 * A calm, non-blocking strip when the compiled day overflows (too much scheduled to fit
 * before lights-out) or is infeasible. For a parent — Otto has already trimmed rec /
 * compressed what it could; this just surfaces that the day is too full.
 */
function FlagBanner({ flags }: { flags: Flag[] }) {
  const flag = flags.find((f) => f.code === 'overflow') ?? flags[0];
  if (!flag) return null;
  return (
    <div className="flagbar" role="status">
      <span className="flagbar-dot">⚠</span>
      <span className="flagbar-msg">{flag.message}</span>
    </div>
  );
}

/** Get-ready checklist ticks persist across screen changes AND reloads, keyed by the day
 *  (so they reset at the rollover). Per-viewer localStorage, wrapped so a locked-down
 *  browser degrades to in-memory and never throws. */
function grKey(dk: string): string {
  return `otto:gr:${dk}`;
}
function loadGr(dk: string): { done: Record<string, Set<string>>; rewarded: Set<string> } {
  try {
    const raw = localStorage.getItem(grKey(dk));
    if (raw) {
      const s = JSON.parse(raw) as { done?: Record<string, string[]>; rewarded?: string[] };
      const done = Object.fromEntries(Object.entries(s.done ?? {}).map(([k, v]) => [k, new Set(v)]));
      return { done, rewarded: new Set(s.rewarded ?? []) };
    }
  } catch {
    /* no/blocked storage — start fresh */
  }
  return { done: {}, rewarded: new Set() };
}
function saveGr(dk: string, done: Record<string, Set<string>>, rewarded: Set<string>): void {
  try {
    const d = Object.fromEntries(Object.entries(done).map(([k, v]) => [k, [...v]]));
    localStorage.setItem(grKey(dk), JSON.stringify({ done: d, rewarded: [...rewarded] }));
  } catch {
    /* ignore */
  }
}

export function App() {
  const [nav, setNav] = useState<NavKey>('home');
  const owner = useNoteOwner();
  const noteEditor = useNoteDraft(owner, 'note');
  const puzzleNote = useNoteDraft(owner, 'puzzle');
  // One notice per action and target, so one tap's success never clears another tap's error.
  const [scheduleNotices, setScheduleNotices] = useState<Record<string, { date: string; text: string }>>({});
  const setScheduleNotice = (key: string, notice: { date: string; text: string } | null) =>
    setScheduleNotices((all) => {
      const next = { ...all };
      if (notice) next[key] = notice;
      else delete next[key];
      return next;
    });
  const scheduleFlight = useRef(new Set<string>());
  const [puzzleNotice, setPuzzleNotice] = useState('');
  // The riddle: one sheet, opened from Home (the riddle chip, the free-time nudge) or Puzzles.
  const riddle = useRiddle();
  const [riddleOpen, setRiddleOpen] = useState(false);
  const [skinId, setSkinId] = useState<string>(() => loadSkinId());
  const [alarmMode, setAlarmMode] = useState<AlarmMode>('flashy');
  const [takeover, setTakeover] = useState<Takeover | null>(null);
  const [moodOverride, setMoodOverride] = useState<Mood | null>(null);
  const [woken, setWoken] = useState(false);
  const [wokeAt, setWokeAt] = useState(0);
  const data = useOttoData();

  // Make the server-composed skin (appConfig/skin) available to getSkin / applySkin / the
  // gallery. Done in render (idempotent, derived purely from the live doc) so this same frame
  // already resolves skinId 'custom' to it.
  registerCustomSkins(data.customSkin ? [data.customSkin] : []);
  // A freshly composed skin takes over the wall once — so emailing Otto a photo visibly lands.
  // Keyed on composedAt (persisted) so a reload, or a manual pick afterwards, isn't re-hijacked.
  const autoAtRef = useRef<number>(loadAutoAt());
  useEffect(() => {
    const at = data.customSkin?.composedAt ?? 0;
    if (at > autoAtRef.current) {
      autoAtRef.current = at;
      saveAutoAt(at);
      setSkinId('custom');
      saveSkinId('custom');
    }
  }, [data.customSkin?.composedAt]);

  // The clock. In prod it's the wall clock; in DEV the harness can freeze / step / jump
  // it (see lib/devClock + the DevBar) to inspect any moment of the day.
  const { now, clock } = useClock();
  const [noSaver, setNoSaver] = useState(false); // DEV: peek under the screensaver

  // The wake-up alarm: the server says when (alarm/current); this plays it on the kiosk clock.
  const alarmView = useAlarm();
  const wake = useWakeAlarm(alarmView, now.getTime());
  const ringing = wake.phase === 'ringing' || wake.phase === 'snoozed';

  // Get-ready checklist ticks — lifted here (App stays mounted across screens) so they
  // survive a screen change, and persisted per-day so a reload keeps them too.
  const [grDone, setGrDone] = useState<Record<string, Set<string>>>({});
  const rewardedRef = useRef<Set<string>>(new Set());

  // Today's plan = the weekly template for this weekday, patched by any per-date
  // override, then gaps between scheduled events filled with explicit Free time (an
  // event never runs into the next — past its `end`, the day reverts to free time).
  // `dk` (the local date) is the memo key — the plan only changes at the day
  // rollover, not on every 10s `now` tick, so `phases` stays a stable identity
  // through the day (which keeps the milestone effect from re-seeding).
  const dk = dateKey(now);
  // Today's runtime HIL signals (done / ambiguity flips) — a markDone/setChoice write
  // lands here via the snapshot and re-runs the compile below, so the day reflows live.
  const hil = useDayState(dk);
  const compiled = useMemo(() => {
    // Schedule engine toggle: v2 compiles rules → Phase[]; v1 reads routine.week.
    if (data.scheduleEngine === 'v2' && data.scheduleV2) {
      const { baseline, fixtures, occurrences, oneoffs } = data.scheduleV2;
      const it = compileDay(
        baseline, fixtures, occurrences, oneoffs,
        { date: dk, done: hil.done, choices: hil.choices, skipped: hil.skipped, held: hil.held, tokens: hil.tokens },
        now,
      );
      return { phases: it.phases, flags: it.flags };
    }
    return { phases: resolveDayPhases(data.routineWeek, data.routineOverrides, now), flags: [] as Flag[] };
    // Free time is a base STATE (the rail's background), not a phase — so we no longer
    // inject "Free time" tiles. `dk` (not `now`) is the key: the plan changes at the day
    // rollover, not every tick; `hil` re-compacts the day when something is marked done.
  }, [data.scheduleEngine, data.scheduleV2, data.routineWeek, data.routineOverrides, dk, hil]);
  const phases = compiled.phases;

  // Time-of-day drives theme + screensaver. Windows come from appConfig (the
  // schedule tool); dusk is the real sunset unless explicitly overridden.
  const dusk = data.schedule.nightStart ?? sunsetHHMM(now);
  const windows: DayWindows = { wake: data.schedule.wake, dusk, bedtime: data.schedule.bedtime };
  const saverCfg: SaverConfig = {
    ...windows,
    schoolStart: data.schedule.schoolStart,
    schoolEnd: data.schedule.schoolEnd,
    schoolOut: phases.find((p) => p.kind === 'school')?.end ?? null,
  };
  const state = dayState(now, windows);
  const saver = import.meta.env.DEV && noSaver ? null : screensaverMode(now, saverCfg);
  const saverActive = saver !== null;
  const covered = screenCovered(saver, woken);
  const autoMood: Mood = state === 'day' ? 'day' : 'night';
  const mood = moodOverride ?? autoMood;

  // The theme = the day/night mood + the chosen skin. A skin re-applies on either change, so
  // every skin breathes day↔night just like Classic. useLayoutEffect → before paint, no flash.
  // `customSkin` is a dep too: a server-composed skin's palette arrives from Firestore AFTER
  // mount, when skinId is already 'custom' and wouldn't otherwise re-trigger this — so without
  // it the hero graphic (recomputed each render) would apply while its palette stayed stale.
  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-mood', mood);
    applySkin(skinId, mood);
  }, [mood, skinId, data.customSkin]);
  // The active skin's graphic manifest — rendered as a background layer behind all UI.
  const activeSkin = getSkin(skinId);
  const hasGraphics = (activeSkin.graphics?.length ?? 0) > 0;
  // The clock reclaims the theme at each day/night boundary (drops manual override).
  useEffect(() => {
    setMoodOverride(null);
  }, [state]);
  // Entering a screensaver window clears any lingering alarm and starts covered.
  useEffect(() => {
    if (saver) setTakeover(null);
    setWoken(false);
  }, [saver]);
  // While woken during a screensaver window, re-arm after 90s of stillness.
  useEffect(() => {
    if (!saverActive || !woken) return;
    const t = window.setTimeout(() => setWoken(false), 90000);
    return () => window.clearTimeout(t);
  }, [saverActive, woken, wokeAt]);

  const wakeScreen = () => {
    setWoken(true);
    setWokeAt(Date.now());
  };
  const bumpActivity = () => {
    if (saverActive && woken) setWokeAt(Date.now());
  };

  // Load the day's saved get-ready ticks; resets at the rollover (new dk → fresh load).
  useEffect(() => {
    const g = loadGr(dk);
    setGrDone(g.done);
    rewardedRef.current = g.rewarded;
  }, [dk]);

  // Today's claimable goals (soft goals the child can retroactively tick done) — the FULL set,
  // before any are dropped — so "done today: X of Y" only counts things that can be claimed
  // (not walls, not ambient beats like wake-up/breakfast).
  const dayGoalIds = useMemo(() => {
    if (data.scheduleEngine === 'v2' && data.scheduleV2) {
      const { baseline, fixtures, occurrences, oneoffs } = data.scheduleV2;
      return compileDay(baseline, fixtures, occurrences, oneoffs, { date: dk, done: [], choices: {}, skipped: [], held: false, tokens: 0 }, now)
        .phases.filter((p) => p.goal === true)
        .map((p) => p.id);
    }
    return [] as string[];
  }, [data.scheduleEngine, data.scheduleV2, dk]);
  // Legacy documents may contain both outcomes; a skipped task is not a completion.
  const doneGoals = dayGoalIds.filter((id) => hil.done.includes(id) && !hil.skipped.includes(id)).length;

  // Bright, well-lead-timed alarms fire on a REAL time crossing only. Each phase's
  // milestones (get-ready / go / confirm / transition) come from lib/phases; we
  // seed everything already-due on load so a refresh never re-fires a past alarm,
  // and reset at the day rollover.
  const firedKeys = useRef<Set<string>>(new Set());
  const initialized = useRef(false);
  const dayRef = useRef('');
  useEffect(() => {
    if (dayRef.current !== dk) {
      dayRef.current = dk;
      firedKeys.current = new Set();
      initialized.current = false;
    }
    if (phases.length === 0) return;
    const t = nowMinutes(now);
    const ms = milestonesForDay(phases);
    const keyOf = (m: Milestone) => `${m.phase.id}:${m.kind}`;

    if (!initialized.current) {
      initialized.current = true;
      for (const m of ms) if (m.at <= t) firedKeys.current.add(keyOf(m));
      return;
    }
    const due = ms.filter((m) => m.at <= t && !firedKeys.current.has(keyOf(m)));
    if (due.length === 0) return;
    for (const m of due) firedKeys.current.add(keyOf(m));
    if (saverActive) return; // asleep / at school — the tile still reflects state
    if (hil.held) return; // the "bathroom button" — hold stops Otto grabbing the screen

    const m = due[due.length - 1]; // if several came due at once, show the latest
    if (m.kind === 'confirm') setTakeover(confirmTakeover(m.phase));
    else if (alarmMode === 'off') return;
    else if (m.kind === 'getready') setTakeover(getReadyTakeover(m.phase));
    else if (m.kind === 'go') setTakeover(leaveTakeover(m.phase));
    else if (m.kind === 'transition' && alarmMode === 'flashy') setTakeover(transitionTakeover(m.phase));
  }, [now, phases, alarmMode, saverActive, dk, hil.held]);

  function savePuzzle(body: string) {
    if (!owner) {
      setPuzzleNotice('The kiosk is signing in. Save this puzzle again once it’s ready.');
      return;
    }
    if (puzzleNote.body || puzzleNote.locked) {
      setPuzzleNotice('Finish saving the earlier puzzle before saving another.');
      return;
    }
    setPuzzleNotice('');
    puzzleNote.edit(body);
    void puzzleNote.save();
  }

  // One request in flight per action and target, so a second tap on the same thing waits (and says
  // so) while a different action, such as pausing, goes straight through.
  async function applySchedule(name: string, input: Record<string, unknown>, label: string, key = name) {
    if (scheduleFlight.current.has(key)) {
      setScheduleNotice(key, { date: dk, text: `${label}… still working on the last tap.` });
      return;
    }
    scheduleFlight.current.add(key);
    setScheduleNotice(key, { date: dk, text: `${label}…` });
    try {
      await httpsCallable(functions, name)(input);
      setScheduleNotice(key, null);
    } catch {
      setScheduleNotice(key, { date: dk, text: 'Otto couldn’t confirm the schedule change. Check the schedule, then tap again if needed.' });
    } finally {
      scheduleFlight.current.delete(key);
    }
  }

  const onMarkDone = (blockId: string) =>
    applySchedule('markDone', { date: dk, blockId, done: true }, 'Marking done', `markDone:${blockId}`);
  const onSkip = (blockId: string) =>
    applySchedule('skipBlock', { date: dk, blockId, skip: true }, 'Skipping this activity', `skipBlock:${blockId}`);
  const onMakeup = (fixtureId: string) =>
    applySchedule('scheduleMakeup', { fixtureId, date: dk }, 'Moving this activity', `scheduleMakeup:${fixtureId}`);
  const onToggleHold = (held: boolean, blockId?: string) =>
    applySchedule('setHold', { date: dk, held, ...(blockId ? { blockId } : {}) }, held ? 'Pausing the schedule' : 'Resuming the schedule');
  const onConfirmBlock = (blockId: string, done: boolean) => {
    if (done) void onMarkDone(blockId);
  };

  // Toggle a get-ready task — persists so it survives screen changes and reloads.
  const toggleGrTask = (phaseId: string, taskId: string) => {
    setGrDone((prev) => {
      const set = new Set(prev[phaseId] ?? []);
      if (set.has(taskId)) set.delete(taskId);
      else set.add(taskId);
      const next = { ...prev, [phaseId]: set };
      saveGr(dk, next, rewardedRef.current);
      return next;
    });
  };
  const onGetReadyDone = (p: Phase) => {
    saveGr(dk, grDone, rewardedRef.current); // persist the reward flag (ref set in Home)
    setTakeover(rewardTakeover(p));
  };
  // Learn → reward seam. BASELINE: rewards are in-session only (streak/score inside the
  // module). The token economy (correct lessons → bedtime bank via the awardTokens callable)
  // wires in HERE once there are earning rules — problems-per-token, a daily cap, mastery
  // vs. raw attempts. Intentionally NOT calling awardTokens yet.
  const onLearnReward = () => {
    /* no earning rules yet */
  };
  // Pick a skin: the layout effect above re-applies it; persisted so it survives a reload.
  const onPickSkin = (id: string) => {
    setSkinId(id);
    saveSkinId(id);
  };
  const onSendCompose = async (input: SendParentMail): Promise<ParentMailReceipt> => {
    const notify = httpsCallable<SendParentMail, ParentMailReceipt>(functions, 'notifyParents');
    const result = await notify(input);
    return result.data;
  };

  const testAlarm = () => setTakeover(getReadyTakeover({ id: 'soccer', label: 'Soccer', kind: 'sport', start: '18:00', accent: 'var(--cyan)' }));
  const testLock = () =>
    setTakeover({ phase: { label: 'Homework', accent: 'var(--violet)', sub: 'Is your homework done?' }, tone: 'confirm' });
  const testCelebrate = () =>
    setTakeover({ phase: { label: 'Morning Routine', accent: 'var(--lime)', sub: 'All done — you crushed it!' }, tone: 'celebrate' });

  return (
    <div className={`shell${hasGraphics ? ' has-sg' : ''}`} onPointerDown={bumpActivity}>
      {hasGraphics && <SkinFrame graphics={activeSkin.graphics} />}
      {!saverActive && <FlagBanner flags={compiled.flags} />}
      <SideNav active={nav} onNavigate={setNav} />
      <main className="main">
        {Object.entries(scheduleNotices).filter(([, n]) => n.date === dk).map(([key, n]) => <div key={key} role="status">{n.text}</div>)}
        {(puzzleNotice || puzzleNote.message || puzzleNote.body) && (
          <div role="status">
            {puzzleNotice || puzzleNote.message || 'A puzzle note is ready to save.'}
            {puzzleNote.body.trim().length > NOTE_LIMIT && (
              <textarea
                className="transcript"
                aria-label="Puzzle note"
                value={puzzleNote.body}
                readOnly={puzzleNote.locked}
                onChange={(event) => puzzleNote.edit(event.target.value)}
              />
            )}
            {puzzleNote.body && (
              <button className="lbtn" disabled={puzzleNote.busy} onClick={() => { setPuzzleNotice(''); void puzzleNote.save(); }}>
                {puzzleNote.pending ? 'Retry puzzle save' : 'Save puzzle note'}
              </button>
            )}
          </div>
        )}
        {nav === 'home' && (
          <Home
            mood={mood}
            data={data}
            now={now}
            phases={phases}
            doneByPhase={grDone}
            onToggleTask={toggleGrTask}
            rewardedRef={rewardedRef}
            onGetReadyComplete={onGetReadyDone}
            onMarkDone={onMarkDone}
            onSkip={onSkip}
            onMakeup={onMakeup}
            held={hil.held}
            heldBlockId={hil.heldBlockId}
            onToggleHold={onToggleHold}
            doneToday={doneGoals}
            totalToday={dayGoalIds.length}
            tokens={hil.tokens}
            onNavigate={setNav}
            clockOverride={clock?.active ? now : undefined}
            riddle={riddle}
            onOpenRiddle={() => setRiddleOpen(true)}
          />
        )}
        {nav === 'week' && <WeekView data={data} now={now} hil={hil} />}
        {nav === 'messages' && (
          <CommsSection key={owner} owner={owner} mailTo={data.mailTo} messages={data.messages} notes={data.notes} mood={mood} onSend={onSendCompose} noteEditor={noteEditor} />
        )}
        {nav === 'notes' && <NotesPanel key={owner} notes={data.notes} editor={noteEditor} />}
        {nav === 'room' && <Room alarm={alarmView} now={now} alarmControls={wake} />}
        {nav === 'skins' && <Skins active={skinId} mood={mood} onPick={onPickSkin} />}
        {nav === 'learn' && (
          <Learn
            onReward={onLearnReward}
            onSaveForLater={savePuzzle}
            riddle={riddle}
            onOpenRiddle={() => setRiddleOpen(true)}
          />
        )}
        {nav === 'settings' && (
          <SettingsView
            alarmMode={alarmMode}
            onAlarmMode={setAlarmMode}
            onTestAlarm={testAlarm}
            onTestLock={testLock}
            onTestCelebrate={testCelebrate}
          />
        )}
      </main>

      {riddleOpen && !covered && <RiddleSheet riddle={riddle} onClose={() => setRiddleOpen(false)} />}

      <AnimatePresence>
        {takeover && (
          <TransitionAlarm
            phase={takeover.phase}
            tone={takeover.tone}
            mood={mood}
            sound={takeover.tone === 'alert' ? alarmMode === 'flashy' : true}
            onConfirm={takeover.blockId ? (done) => void onConfirmBlock(takeover.blockId!, done) : undefined}
            onDismiss={() => setTakeover(null)}
          />
        )}
      </AnimatePresence>

      {/* Manual day/night override; the clock reclaims it at the next boundary. */}
      <button
        className="dev-mood"
        onClick={() => setMoodOverride(mood === 'day' ? 'night' : 'day')}
        aria-label="toggle day/night"
      >
        ◐
      </button>

      <AnimatePresence>
        {covered && saver && <Screensaver now={now} mode={saver} onWake={wakeScreen} />}
      </AnimatePresence>

      <AnimatePresence>
        {ringing && (
          <WakeAlarm
            now={now}
            phase={wake.phase as 'ringing' | 'snoozed'}
            snoozeUntil={wake.snoozeUntil}
            mood={mood}
            status={wake.testing ? wake.testStatus : wake.tapStatus}
            onSnooze={wake.snooze}
            onUp={() => {
              const testing = wake.testing;
              if (!wake.up()) return;
              wakeScreen();
              if (!testing) setTakeover({ phase: { label: 'Good morning!', accent: 'var(--amber)', sub: `Up and at ’em, ${kidName}.` }, tone: 'celebrate' });
            }}
          />
        )}
      </AnimatePresence>

      {import.meta.env.DEV && clock && (
        <DevBar now={now} clock={clock} phases={phases} engine={data.scheduleEngine} noSaver={noSaver} onNoSaver={setNoSaver} />
      )}
    </div>
  );
}
