import { useState } from 'react';

function ShiftIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 4l7 7h-4v6H9v-6H5l7-7z" />
    </svg>
  );
}
function BackspaceIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 5H9L3 12l6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z" />
      <path d="M12 9.5l5 5M17 9.5l-5 5" />
    </svg>
  );
}

/**
 * A touch keyboard for the keyboard-less kiosk — tap it to type (there's no physical
 * keyboard and the Pi's Web Speech mic is dead). Big keys (the global tap floor applies), a
 * one-shot shift, and a numbers/symbols layer. Controlled: it just emits edits to the parent,
 * which owns the text. Used by the message compose; reusable for notes/reminders.
 */
const LETTERS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
];
const SYMBOLS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['!', '?', '.', ',', "'", '@', '#', '-', '_'],
  [':', ';', '/', '(', ')', '+', '='],
];

export function OnscreenKeyboard({
  onInsert,
  onBackspace,
  onSubmit,
  submitLabel = 'Send',
  submitDisabled = false,
}: {
  onInsert: (ch: string) => void;
  onBackspace: () => void;
  onSubmit?: () => void;
  submitLabel?: string;
  submitDisabled?: boolean;
}) {
  const [shift, setShift] = useState(true); // start capitalised (first letter of a message)
  const [symbols, setSymbols] = useState(false);
  const rows = symbols ? SYMBOLS : LETTERS;

  const press = (ch: string) => {
    onInsert(!symbols && shift ? ch.toUpperCase() : ch);
    if (shift && !symbols) setShift(false); // one-shot shift
  };

  return (
    <div className="kbd" role="group" aria-label="On-screen keyboard">
      {rows.map((row, i) => (
        <div className="kbd-row" key={i}>
          {i === 2 && !symbols && (
            <button className={`kbd-key func${shift ? ' on' : ''}`} onClick={() => setShift((s) => !s)} aria-label="Shift" aria-pressed={shift}>
              <ShiftIcon />
            </button>
          )}
          {row.map((ch) => (
            <button key={ch} className="kbd-key" onClick={() => press(ch)}>
              {!symbols && shift ? ch.toUpperCase() : ch}
            </button>
          ))}
          {i === 2 && !symbols && (
            <button className="kbd-key func" onClick={onBackspace} aria-label="Backspace">
              <BackspaceIcon />
            </button>
          )}
        </div>
      ))}
      <div className="kbd-row kbd-bottom">
        <button className="kbd-key func" onClick={() => setSymbols((s) => !s)}>
          {symbols ? 'ABC' : '123'}
        </button>
        {symbols && (
          <button className="kbd-key func" onClick={onBackspace} aria-label="Backspace">
            <BackspaceIcon />
          </button>
        )}
        <button className="kbd-key space" onClick={() => onInsert(' ')}>
          space
        </button>
        {onSubmit && (
          <button className="kbd-key send" onClick={onSubmit} disabled={submitDisabled}>
            {submitLabel}
          </button>
        )}
      </div>
    </div>
  );
}
