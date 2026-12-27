import { type CSSProperties } from 'react';
import type { Nudge, Phase } from '../types';
import { fmt12, fmtCountdown, prepProse, runwayOf, type Guidance } from '../lib/phases';
import { nudgeStyle, parentName } from '../lib/parents';

function Check() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#0b1220" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.5l4.5 4.5L19 7" />
    </svg>
  );
}

/** Small ⏸ control — the "bathroom button". Pauses Otto until the next tap. */
function HoldButton({ onHold }: { onHold?: () => void }) {
  if (!onHold) return null;
  return (
    <button className="g-hold" onClick={onHold} aria-label="Pause Otto" title="Pause">
      ⏸
    </button>
  );
}

/**
 * The one guidance tile. Faces, all at one fixed height (state-not-clock):
 *   • PAUSED — the bathroom button is held: Otto is quiet until the next tap. Wins over all.
 *   • GET READY — inside a phase's get-ready window: tickable checkboxes + a reward.
 *   • ⏳ WAITING — a soft goal is past its window and still open: Otto surfaces it with a
 *     light check-in (Done / Need a few min / Skip) instead of ever saying "nice work".
 *   • NOW / NEXT — the normal merged view: current phase as PROSE + the next event + countdown.
 *   • preview — a tapped timeline chip (COMING UP / EARLIER TODAY), with "already did it"
 *     for an upcoming self-markable block (mark it done early — the sweaty-shower case).
 */
export function GuidanceCard({
  guide,
  preview,
  previewKicker,
  done,
  onToggle,
  onMarkDone,
  onSkip,
  onMakeup,
  held,
  heldTask,
  onToggleHold,
  nudge,
  onNudgeCta,
}: {
  guide: Guidance;
  preview: Phase | null;
  previewKicker: string;
  done: ReadonlySet<string>;
  onToggle: (taskId: string) => void;
  onMarkDone?: (blockId: string) => void;
  onSkip?: (blockId: string) => void;
  onMakeup?: (fixtureId: string) => void; // move a once-weekly class to its makeup day
  held?: boolean;
  heldTask?: Phase | null; // the task active when paused — named + resolvable on the paused screen
  onToggleHold?: (held: boolean, blockId?: string) => void;
  nudge?: Nudge | null; // a word from a parent or Otto for the tile's quiet moments
  onNudgeCta?: () => void; // the nudge's call-to-action ("try a brain teaser →") → Learn
}) {
  // Paused — the bathroom button. Otto goes quiet until the next tap. Wins over all. If a
  // task was on hold, offer a one-tap "finished it" (mark done + resume) on return.
  if (held) {
    const task = heldTask ?? null;
    const onResolve =
      task && task.hard !== true && onMarkDone
        ? () => {
            onMarkDone(task.id);
            onToggleHold?.(false);
          }
        : undefined;
    return <PausedScreen heldTask={task} onResume={() => onToggleHold?.(false)} onResolve={onResolve} />;
  }

  // A tapped timeline chip wins the tile; otherwise a get-ready window; then a waiting goal.
  if (!preview && guide.getReady) {
    return (
      <GetReadyScreen
        phase={guide.getReady}
        minsToLeave={guide.minsToLeave}
        done={done}
        onToggle={onToggle}
        onMakeup={onMakeup}
        onHold={onToggleHold ? () => onToggleHold(true, guide.getReady!.id) : undefined}
      />
    );
  }
  if (!preview && !guide.current && guide.waiting.length > 0) {
    return (
      <WaitingScreen
        waiting={guide.waiting}
        onMarkDone={onMarkDone}
        onSkip={onSkip}
        onHold={onToggleHold ? () => onToggleHold(true, guide.waiting[0]?.id) : undefined}
      />
    );
  }

  const { current, next, allDone, countdown } = guide;
  const top = preview ?? current;
  const acc = top?.accent ?? next?.accent ?? 'var(--ink-dim)';
  const kicker = preview ? previewKicker : current ? 'NOW' : allDone ? '' : 'RIGHT NOW';
  // "already did it" — for the phase you're IN, or an upcoming one tapped on the rail (mark
  // it done early), whenever the resolver says it's self-markable (server-side policy).
  const markTarget = preview ? (preview.selfDone ? preview : null) : current?.selfDone ? current : null;
  const canMarkDone = markTarget != null && onMarkDone != null;

  const topLabel = top?.label ?? (allDone ? 'All done for today' : 'Free time');
  const topDetail = top
    ? top.detail ?? (preview ? prepLine(top) : null)
    : allDone
      ? 'Nice work — the rest of the day is yours.'
      : 'Nothing scheduled right now — enjoy it.';

  const win = top ? `${fmt12(top.start)}${top.end ? ` – ${fmt12(top.end)}` : ''}` : '';

  // A gentle reminder of anything still open mid-phase (never a silent pass).
  const waitingHint =
    !preview && guide.waiting.length > 0 ? guide.waiting.map((w) => w.label).join(' · ') : null;

  return (
    <div className="guide" style={{ '--acc': acc } as CSSProperties}>
      <div className="g-cur">
        <div className="g-top">
          <span className="g-k">{kicker}</span>
          <span className="g-top-r">
            {win && <span className="g-time">{win}</span>}
            {canMarkDone && (
              <button className="g-done" onClick={() => onMarkDone!(markTarget!.id)}>
                already did it ✓
              </button>
            )}
            {top?.canMakeup && onMakeup && (
              <button className="g-makeup" onClick={() => onMakeup(top.id)}>
                Can’t go — move to Saturday ↦
              </button>
            )}
            {!preview && onToggleHold && <HoldButton onHold={() => onToggleHold(true, current?.id)} />}
          </span>
        </div>
        <div className="g-body">
          <div className="g-words">
            <div className="g-phase">{topLabel}</div>
            {topDetail && <div className="g-detail">{topDetail}</div>}
            {waitingHint && <div className="g-waiting-hint">⏳ still on your list: {waitingHint}</div>}
          </div>
          {nudge && !preview && !waitingHint && <NudgeNote nudge={nudge} onCta={onNudgeCta} />}
        </div>
      </div>

      {preview ? (
        <div className="g-hint">‹ returning to now…</div>
      ) : next ? (
        <NextRow next={next} countdown={countdown} onMakeup={onMakeup} />
      ) : (
        <div className="g-hint">{allDone ? '' : 'That’s the whole plan for today.'}</div>
      )}
    </div>
  );
}

/**
 * PAUSED — the bathroom button is held. Calm, non-alarming. Names the task that was on hold
 * and offers a one-tap "finished it" (mark done + resume) so there is no hunting for it after
 * — plus the plain "I'm back" to just resume. With no held task it's a simple resume.
 */
function PausedScreen({
  heldTask,
  onResume,
  onResolve,
}: {
  heldTask: Phase | null;
  onResume: () => void;
  onResolve?: () => void; // mark the held task done + resume, in one tap
}) {
  return (
    <div className="guide paused" style={{ '--acc': 'var(--cyan)' } as CSSProperties}>
      <div className="g-cur">
        <div className="g-top">
          <span className="g-k">⏸ PAUSED</span>
          {heldTask && <span className="g-held-tag">on hold</span>}
        </div>
        <div className="g-phase">{heldTask ? heldTask.label : 'Take your time'}</div>
        <div className="g-detail">
          {heldTask
            ? 'No rush. Tap when you’re back — or check it off if you finished it.'
            : 'No rush — I’ll wait right here. Tap when you’re back.'}
        </div>
      </div>
      <div className="g-pause-actions">
        {onResolve && heldTask && (
          <button className="g-wa done" onClick={onResolve}>
            ✓ Finished {heldTask.label.toLowerCase()}
          </button>
        )}
        <button className="g-resume" onClick={onResume}>
          I’m back ▶
        </button>
      </div>
    </div>
  );
}

/**
 * ⏳ WAITING — a soft goal is overdue and still open. Otto surfaces it with a light check-in
 * rather than moving on or (worse) praising something undone. Done records it; Need a few min
 * pauses Otto; Skip drops it for today (recorded as skipped, never "done").
 */
function WaitingScreen({
  waiting,
  onMarkDone,
  onSkip,
  onHold,
}: {
  waiting: Phase[];
  onMarkDone?: (blockId: string) => void;
  onSkip?: (blockId: string) => void;
  onHold?: () => void;
}) {
  const p = waiting[0];
  const more = waiting.length - 1;
  return (
    <div className="guide waiting" style={{ '--acc': 'var(--amber)' } as CSSProperties}>
      <div className="g-cur">
        <div className="g-top">
          <span className="g-k">⏳ STILL ON YOUR LIST</span>
          {more > 0 && <span className="g-waiting-more">+{more} more</span>}
        </div>
        <div className="g-phase">{p.label}</div>
        <div className="g-detail">{p.detail ?? 'Whenever you’re ready — just tap below.'}</div>
      </div>
      <div className="g-wait-actions">
        {onMarkDone && (
          <button className="g-wa done" onClick={() => onMarkDone(p.id)}>
            ✓ Done
          </button>
        )}
        {onHold && (
          <button className="g-wa need" onClick={onHold}>
            Need a few min
          </button>
        )}
        {onSkip && (
          <button className="g-wa skip" onClick={() => onSkip(p.id)}>
            Skip today
          </button>
        )}
      </div>
    </div>
  );
}

/** The GET READY screen — the checkbox face of the tile, with a reward on finish. */
function GetReadyScreen({
  phase,
  minsToLeave,
  done,
  onToggle,
  onMakeup,
  onHold,
}: {
  phase: Phase;
  minsToLeave: number | null;
  done: ReadonlySet<string>;
  onToggle: (taskId: string) => void;
  onMakeup?: (fixtureId: string) => void; // "can't go" bail BEFORE leaving (→ the makeup day)
  onHold?: () => void;
}) {
  const tasks = phase.tasks ?? [];
  const allDone = tasks.length > 0 && tasks.every((t) => done.has(t.id));
  const leave = minsToLeave != null ? (minsToLeave <= 0 ? 'now' : fmtCountdown(minsToLeave)) : null;

  return (
    <div className="guide getready" style={{ '--acc': phase.accent } as CSSProperties}>
      <div className="g-cur">
        <div className="g-top">
          <span className="g-k">◤ GET READY ◥</span>
          <span className="g-top-r">
            {leave && <span className="g-time">leave in {leave}</span>}
            {phase.canMakeup && onMakeup && (
              <button className="g-makeup" onClick={() => onMakeup(phase.id)}>
                Can’t go — move to Saturday ↦
              </button>
            )}
            <HoldButton onHold={onHold} />
          </span>
        </div>
        <div className="g-phase gr">{phase.label}</div>
        <div className="gr-tasks">
          {tasks.map((t) => (
            <button
              key={t.id}
              className={`task${done.has(t.id) ? ' done' : ''}`}
              onClick={() => onToggle(t.id)}
            >
              <span className="box">{done.has(t.id) && <Check />}</span>
              <span className="label">{t.label}</span>
              {t.hint && <span className="hint">{t.hint}</span>}
            </button>
          ))}
        </div>
      </div>
      <div className={`g-reward${allDone ? ' on' : ''}`}>
        {allDone ? '✓ All set — nice work getting ready! 💪' : 'Check things off as you go.'}
      </div>
    </div>
  );
}

/** A word from a parent or Otto, tucked into the tile's empty space. The CTA (e.g. "try a
 *  brain teaser →") is tappable when a handler is given — it opens Learn. */
function NudgeNote({ nudge, onCta }: { nudge: Nudge; onCta?: () => void }) {
  return (
    <div className="g-nudge" style={nudgeStyle(nudge.from)}>
      <div className="g-nudge-text">{nudge.text}</div>
      <div className="g-nudge-meta">
        <span className="g-nudge-from">{parentName(nudge.from)}</span>
        {nudge.cta &&
          (onCta ? (
            <button className="g-nudge-cta tap" onClick={onCta}>
              {nudge.cta}
            </button>
          ) : (
            <span className="g-nudge-cta">{nudge.cta}</span>
          ))}
      </div>
    </div>
  );
}

/** The prose prep line for a phase (from `prep` or the checklist labels). */
function prepLine(p: Phase): string | null {
  const prose = prepProse(p);
  if (!prose) return null;
  return runwayOf(p).hasRunway ? `bring: ${prose}` : prose;
}

function NextRow({ next, countdown, onMakeup }: { next: Phase; countdown: Guidance['countdown']; onMakeup?: (fixtureId: string) => void }) {
  const r = runwayOf(next);
  const alert = countdown?.alert ?? false;
  const mins = countdown?.mins ?? null;

  let k = 'NEXT';
  let phrase = mins != null ? `in ${fmtCountdown(mins)}` : '';
  if (countdown?.to === 'getready') {
    k = 'NEXT UP';
    phrase = `get ready in ${fmtCountdown(mins ?? 0)}`;
  } else if (countdown?.to === 'go') {
    k = '⚡ GET READY';
    phrase = `leave in ${fmtCountdown(mins ?? 0)}`;
  } else if (countdown?.to === 'start' && r.hasRunway) {
    k = '🏃 TIME TO LEAVE';
    phrase = `starts in ${fmtCountdown(mins ?? 0)}`;
  } else if (alert) {
    k = '⚡ COMING UP';
  }

  const prose = prepProse(next);

  return (
    <div className={`g-next${alert ? ' alert' : ''}`}>
      <div className="g-next-line">
        <span className="g-next-k">{k}</span>
        <span className="g-next-lbl">{next.label}</span>
        <span className="g-next-count">{phrase}</span>
        {next.canMakeup && onMakeup && (
          <button className="g-makeup" onClick={() => onMakeup(next.id)}>
            Can’t go — move to Saturday ↦
          </button>
        )}
      </div>
      {prose && (
        <div className="g-prep">
          {r.hasRunway ? 'bring: ' : ''}
          {prose}
        </div>
      )}
    </div>
  );
}
