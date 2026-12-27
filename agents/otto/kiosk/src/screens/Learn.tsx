import { useCallback, useEffect, useRef, useState } from 'react';
import { CHAPTERS, isLive, type Chapter } from '../lib/chapters';
import { parseLabMessage } from '../lib/labBridge';
import { LIE_DETECTOR_GOAL } from '../lib/twoTruths';
import type { RiddleView } from '../lib/riddle';
import { labLights } from '../store/labLights';
import { awardBadge, useBadges, type Badge } from '../store/badges';
import { BadgeMark } from '../components/BadgeMark';
import { TwoTruths } from './TwoTruths';

/**
 * Learn — the puzzle chapters, and the riddle. The hub shows the live chapters (Circuit Lab,
 * Otto Lies), what's coming, and the current riddle. Picking a chapter opens its loading screen,
 * then Start opens it.
 *
 * A lab chapter is a page in a hidden iframe that loads while the screen boots. While a lab with
 * `lights` is open it owns the ceiling lights: every board change drives the real bulbs, and
 * leaving puts the room back the way it was — through the app-wide controller (store/labLights.ts).
 * The lab holds no credentials; it posts to this shell. A game chapter (Two Truths) is a component.
 *
 * Leaving the tab mid-round (to check the calendar, say) doesn't lose it: coming back to Puzzles
 * goes straight back into the chapter — no hub, no boot.
 */

type View = { view: 'hub' } | { view: 'chapter'; chapter: Chapter; resume?: boolean };

const BOOT_STEP_MS = 520;

/** The chapter that was open when the tab was left (cleared by "‹ Chapters"). Lives for the session. */
let openChapterId: string | null = null;

export function Learn({
  onReward,
  onSaveForLater,
  riddle,
  onOpenRiddle,
}: {
  onReward?: (level: number, stars: number) => void;
  /** "Think about it later" on a boss puzzle → saved to Notes. */
  onSaveForLater?: (text: string) => void;
  riddle?: RiddleView | null;
  onOpenRiddle?: () => void;
}) {
  const [screen, setScreen] = useState<View>(() => {
    const open = CHAPTERS.find((c) => c.id === openChapterId && isLive(c));
    return open ? { view: 'chapter', chapter: open, resume: true } : { view: 'hub' };
  });
  const badges = useBadges();

  if (screen.view === 'chapter') {
    return (
      <ChapterRunner
        chapter={screen.chapter}
        resume={screen.resume}
        onExit={() => {
          openChapterId = null;
          setScreen({ view: 'hub' });
        }}
        onReward={onReward}
        onSaveForLater={onSaveForLater}
      />
    );
  }

  const live = CHAPTERS.filter(isLive);
  const soon = CHAPTERS.filter((c) => !isLive(c));
  return (
    <div className="learn">
      <div className="learn-head">
        <h2>Puzzles</h2>
        <div className="learn-sub">one idea at a time · no timers</div>
      </div>
      <div className="chapter-hub">
        {live.map((c) => {
          const earned = c.badge ? badges.some((b) => b.id === c.badge!.id) : false;
          return (
            <button key={c.id} className="chapter-card live" style={{ '--acc': c.accent } as React.CSSProperties} onClick={() => setScreen({ view: 'chapter', chapter: c })}>
              <span className="ch-num">CHAPTER {String(c.number).padStart(2, '0')}</span>
              <span className="ch-title">{c.title}</span>
              <span className="ch-tag">{c.tagline}</span>
              <ul className="ch-topics">
                {c.topics.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              {c.badge && (
                <span className={`ch-badge${earned ? ' earned' : ''}`}>
                  <BadgeMark level={c.badge.level} accent={c.accent} earned={earned} size={88} glyph={c.badge.glyph} />
                  <span className="ch-badge-text">
                    <b>
                      {c.badge.title} · Lv {c.badge.level}
                    </b>
                    <span>{earned ? 'Badge earned' : c.badge.goal}</span>
                  </span>
                </span>
              )}
              <span className="ch-go">Open ▶</span>
            </button>
          );
        })}
        <div className="chapter-side">
          <RiddleCard riddle={riddle ?? null} onOpen={onOpenRiddle} />
          {soon.map((c) => (
            <div key={c.id} className="chapter-card soon" style={{ '--acc': c.accent } as React.CSSProperties}>
              <span className="ch-num">CHAPTER {String(c.number).padStart(2, '0')}</span>
              <span className="ch-title">{c.title}</span>
              <span className="ch-soon-topics">{c.topics.join('  ·  ')}</span>
              <span className="ch-lock">COMING SOON</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The current riddle on the Puzzles hub — the same one as on Home. */
function RiddleCard({ riddle, onOpen }: { riddle: RiddleView | null; onOpen?: () => void }) {
  const open = riddle?.status === 'open';
  return (
    <button className="riddle-card" onClick={onOpen} disabled={!onOpen}>
      <span className="rc-k">🧩 RIDDLE{riddle && !open ? (riddle.status === 'solved' ? ' · CRACKED ✓' : ' · ANSWERED') : ''}</span>
      <span className="rc-text">{riddle ? riddle.text : 'Your first riddle shows up tomorrow morning.'}</span>
      {riddle && <span className="rc-go">{open ? 'Answer ▶' : 'See answer ▶'}</span>}
    </button>
  );
}

/** One chapter: the loading screen, then the lab or game — and, for a lights lab, the light bridge. */
function ChapterRunner({
  chapter,
  resume,
  onExit,
  onReward,
  onSaveForLater,
}: {
  chapter: Chapter;
  /** Coming back to a chapter left mid-round: skip the boot, straight in. */
  resume?: boolean;
  onExit: () => void;
  onReward?: (level: number, stars: number) => void;
  onSaveForLater?: (text: string) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const isLab = Boolean(chapter.src);
  const [labReady, setLabReady] = useState(!isLab); // a built-in game is ready at once
  const boot = chapter.boot ?? [];
  const [bootStep, setBootStep] = useState(resume ? boot.length : 0);
  const [playing, setPlaying] = useState(false);
  const booted = bootStep >= boot.length;
  const [celebrate, setCelebrate] = useState<Badge | null>(null);
  const askedRef = useRef(false);

  // Keep the latest callbacks without re-subscribing the message listener.
  const cbs = useRef({ onReward, onSaveForLater, onComplete: () => {} });
  cbs.current = {
    onReward,
    onSaveForLater,
    // Badge earned → ask the server for it (once per visit); celebrate only a first award.
    onComplete: () => {
      if (!chapter.badge || askedRef.current) return;
      askedRef.current = true;
      void awardBadge(chapter.badge.id).then((r) => {
        if (r?.awarded) setCelebrate(r.badge);
        else if (!r) askedRef.current = false; // offline: try again on the next report
      });
    },
  };

  useEffect(() => {
    openChapterId = chapter.id;
    if (!isLab) return;
    if (chapter.lights) labLights.enter();
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== frameRef.current?.contentWindow) return;
      const m = parseLabMessage(e.data);
      if (!m) return;
      if (m.type === 'ready') setLabReady(true);
      else if (m.type === 'lights') {
        if (chapter.lights) labLights.push(m.lights);
      } else if (m.type === 'solved') cbs.current.onReward?.(m.level, m.stars);
      else if (m.type === 'later') cbs.current.onSaveForLater?.(`Puzzle to think about — ${m.title}: ${m.story}`);
      else if (m.type === 'progress' && m.complete) cbs.current.onComplete();
    };
    window.addEventListener('message', onMsg);
    return () => {
      window.removeEventListener('message', onMsg);
      // Leaving (Back, or another tab): the controller puts the room back and confirms it.
      if (chapter.lights) labLights.leave();
    };
  }, [chapter.id, chapter.lights, isLab]);

  // The loading screen's boot checklist ticks through on its own clock, independent of the load.
  useEffect(() => {
    if (booted) return;
    const t = setTimeout(() => setBootStep((s) => s + 1), BOOT_STEP_MS);
    return () => clearTimeout(t);
  }, [bootStep, booted]);

  const start = useCallback(() => setPlaying(true), []);
  const ready = labReady && booted;
  // Resuming: no Start tap — in as soon as it's ready.
  useEffect(() => {
    if (resume && ready) setPlaying(true);
  }, [resume, ready]);
  const pct = Math.round(((Math.min(bootStep, boot.length) + (labReady ? 1 : 0)) / (boot.length + 1)) * 100);

  return (
    <div className={`learn lab-run${playing ? ' playing' : ''}`} style={{ '--acc': chapter.accent } as React.CSSProperties}>
      <div className="lab-bar">
        <button className="round-back" onClick={onExit} aria-label="Back to chapters">
          ‹ Chapters
        </button>
        <span className="lab-bar-title">
          Chapter {chapter.number} · {chapter.title}
        </span>
        {playing && chapter.lights && <span className="lab-bar-note">your circuit is running the ceiling lights</span>}
      </div>
      <div className="lab-stage">
        {chapter.src && <iframe ref={frameRef} className="lab-frame" src={chapter.src} title={chapter.title} />}
        {chapter.game === 'two-truths' && playing && (
          <TwoTruths onCaught={(total) => (total >= LIE_DETECTOR_GOAL ? cbs.current.onComplete() : undefined)} />
        )}
        {!playing && (
          <div className="lab-loading">
            <div className="ll-num">CHAPTER {String(chapter.number).padStart(2, '0')}</div>
            <div className="ll-title">{chapter.title}</div>
            <div className="ll-tag">{chapter.tagline}</div>
            <ul className="ll-boot">
              {boot.map((line, i) => (
                <li key={line} className={i < bootStep ? 'done' : i === bootStep ? 'now' : ''}>
                  <span className="ll-mark">{i < bootStep ? '✓' : i === bootStep ? '›' : '·'}</span>
                  {line}
                </li>
              ))}
            </ul>
            <div className="ll-bar">
              <i style={{ width: `${pct}%` }} />
            </div>
            <button className="lbtn primary wide ll-start" disabled={!ready} onClick={start}>
              {ready ? 'Start ▶' : 'Loading…'}
            </button>
          </div>
        )}
        {celebrate && (
          <div className="badge-win" role="dialog" aria-label="Badge earned">
            <div className="bw-card">
              <div className="bw-kicker">BADGE EARNED</div>
              <BadgeMark level={celebrate.level} accent={chapter.accent} size={220} glyph={chapter.badge?.glyph} />
              <div className="bw-title">
                {celebrate.title} <span>Lv {celebrate.level}</span>
              </div>
              <div className="bw-blurb">{celebrate.blurb}</div>
              <button className="lbtn primary wide" onClick={() => setCelebrate(null)}>
                Nice! ▶
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
