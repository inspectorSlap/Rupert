//

// (functions/src/location/place-questions-drainer.ts), and from that moment it is pinned here, labelled with that
// time ("pinned at 5:37, not some arbitrary time after that when I open the PWA"). It is drawn straight from the
// pendingPlaceConfirmations listener, so it is there with the first paint like every other card, and a tap shows at
// once what was picked, the choices locked, until the answer lands and the card goes.
//
// Pure: functions/test/place-ask.test.ts loads it without a browser. The wiring is in app.js (watchPlaceQuestions).
import { esc, ms, when, clock, dur } from './place-chip.js';

/** The questions to pin: pending, delivered (he got home), not expired, with choices; newest first. Pure. */
export function pinnedQuestions(docs, nowMs = Date.now()) {
  return (docs || [])
    .map((x) => ({ ...x, _at: ms(x.deliveredAt), _exp: ms(x.expiresAt) }))
    .filter((x) => x.status === 'pending' && x._at != null && (x._exp == null || x._exp > nowMs) && Array.isArray(x.choices) && x.choices.length)
    .sort((a, b) => b._at - a._at);
}

/** "You stopped 5:01 to 5:25 PM (24 min)". Pure. */
export function stopLine(stop) {
  const a = ms(stop && stop.arrivedAtIso);
  const dwell = stop && typeof stop.dwellMin === 'number' ? stop.dwellMin : null;
  if (a == null) return dwell != null ? `You stopped for ${dur(dwell)}` : '';
  return dwell != null ? `You stopped ${clock(a)} to ${clock(a + dwell * 60000)} (${dur(dwell)})` : `You stopped at ${clock(a)}`;
}

export function renderPlaceAsk(q, { nowMs = Date.now(), answering = null } = {}) {
  const id = esc(q.requestId || q.id);
  const busy = answering && !answering.failed;
  const opts = q.choices.map((c) => {
    const picked = busy && answering.choiceId === c.id;
    const hint = c.kind === 'guess' ? 'Yes, I was there' : c.kind === 'elsewhere' ? 'None of these' : '';
    return `<button class="ho-opt pa-opt${picked ? ' pa-picked' : ''}" data-pa-req="${id}" data-pa-choice="${esc(c.id)}"${busy ? ' disabled' : ''}><b>${esc(c.label)}</b>${picked ? '<span>Saving…</span>' : hint ? `<span>${esc(hint)}</span>` : ''}</button>`;
  }).join('');
  const line = stopLine(q.stop);
  return `<article class="fcard pa-card${busy ? ' pa-busy' : ''}" data-pa="${id}" style="--c:var(--amber)">
    <div class="c-label"><span class="dot"></span><span class="c-kind">Where were you?</span><span class="c-when">${esc(when(q._at ?? ms(q.deliveredAt), nowMs))}</span></div>
    <h3 class="c-title">${esc(q.question || '')}</h3>
    ${line ? `<div class="pa-ctx">${esc(line)}</div>` : ''}
    <div class="ho-opts" role="group" aria-label="Your answer">${opts}</div>
  </article>`;
}

/** What a tapped choice sends to answerPlaceQuestion. Pure. */
export function answerFor(q, choiceId) {
  const c = (q.choices || []).find((x) => x.id === choiceId);
  if (!c) return null;
  const requestId = q.requestId || q.id;
  if (c.kind === 'guess') return { requestId, correct: true };
  if (c.kind === 'alt') return { requestId, correct: false, actualName: c.label, ...(c.category ? { actualCategory: c.category } : {}) };
  return { requestId, correct: false };
}
