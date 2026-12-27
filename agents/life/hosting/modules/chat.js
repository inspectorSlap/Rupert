// ─── Chat: the running conversation + side chats (home redesign, 2026-11-13) ───────────────────────────
//

//   • "Rupert" is ONE running conversation. It ends only when he presses Clear (asked once). No idle reset:
//     the screen, the history sent to Rupert and the conversation id (lens `conversation_id`) all end together,
//     on Clear and nowhere else.
//   • A card's chat button opens a SIDE CHAT in its own tab over the main one: its own history, its own
//     conversation id, the card riding with its first message (D4 cardContext → processCardReply after).
//     Switching tabs never loses either. The × on the tab closes it; it is never mixed into the main chat.
//   • The card shows it has a side chat open (app.js asks `rupertChat.sideFor(key)` on every repaint and
//     repaints on the `rupert-chat-change` event).
//   • Phone: the panel is a full-screen sheet with the same tabs; desktop (≥1024 px): always beside the feed.
//
// Globals: window.rupertChat (the API app.js uses), window.sendChatMessage, window.clearChat,
//          window.renderMarkdown (shared with app.js for brief + insight cards, B7).

import { esc } from './utils.js';
import { renderMarkdown } from './markdown.js';

const STORAGE_KEY  = 'rupert_chat_v1';          // the running conversation's messages
const CONV_ID_KEY  = 'rupert_chat_conv_id';     // its conversation id (until Clear)
const SIDE_KEY     = 'rupert_sidechats_v1';     // open side chats (survive a reload until closed)
const ARCHIVE_KEY  = 'rupert_chat_archive_v1';  // ended conversations, on this device (last 10)
const PENDING_KEY  = 'rupert_chat_pending_v1';  // a turn still running when the app closed
const CONTEXT_MSGS = 40;    // messages sent to Rupert as context (20 exchanges)
const KEEP_MSGS    = 200;   // messages kept on screen
const ARCHIVE_MAX  = 10;
const TURN_WAIT_MS = 9.5 * 60 * 1000;   // the server's own limit (540 s) plus a margin
const DESKTOP_MQ   = '(min-width: 1024px)';

const _uuid = () => { try { return crypto.randomUUID(); } catch (_) { return 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10); } };
const _load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch (_) { return d; } };
const _save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
try { localStorage.removeItem('rupert_chat_conv_ts'); } catch (_) {}   // the retired 30-min idle clock

// ─── State ───────────────────────────────────────────────────────────────────
// A conversation: { id, history: [{role, content, sentAt}], convId, typing, error, notes } (+ side: key, card, cardSent)
const main = { id: 'main', history: _load(STORAGE_KEY, []), convId: null, typing: null, error: null, notes: [] };
try { main.convId = localStorage.getItem(CONV_ID_KEY); } catch (_) {}
let sides = _load(SIDE_KEY, []).filter(s => s && s.id && s.card)
  .map(s => ({ ...s, history: Array.isArray(s.history) ? s.history : [], typing: null, error: null, notes: [] }));
let activeId = 'main';
let confirming = false;

const getConv = id => (id === 'main' ? main : sides.find(s => s.id === id)) || null;
const active  = () => getConv(activeId) || main;

function _mainConvId() {
  if (!main.convId) { main.convId = _uuid(); try { localStorage.setItem(CONV_ID_KEY, main.convId); } catch (_) {} }
  return main.convId;
}
// A turn that used client data is never saved on this device. Only the server knows which turns did, so a message has
// two marks: `transient` once the server said so (it also goes back with the history, which makes later turns temporary
// too), and `unsettled` while the server hasn't said. An unsettled question isn't saved, but it makes nothing temporary.
const _kept = m => !m.transient && !m.unsettled;
/** What the server said about a question: true (temporary), false (keep it), or undefined (it hasn't said). */
function _settle(question, temporary) {
  if (temporary === undefined) return;
  delete question.unsettled;
  if (temporary) question.transient = true;
}
function _persist(conv) {
  if (conv === main) {
    if (main.history.length > KEEP_MSGS) main.history = main.history.slice(-KEEP_MSGS);
    _save(STORAGE_KEY, main.history.filter(_kept));
  } else {
    _save(SIDE_KEY, sides.map(({ id, key, card, history, convId, cardSent }) => ({ id, key, card, history: history.filter(_kept), convId, cardSent })));
  }
}
function _archive(conv) {
  if (!conv.history.length) return;
  const arc = _load(ARCHIVE_KEY, []);
  arc.unshift({ endedAt: new Date().toISOString(), title: conv === main ? 'Rupert' : conv.card.title, messages: conv.history.filter(_kept) });
  _save(ARCHIVE_KEY, arc.slice(0, ARCHIVE_MAX));
}
const _notify = () => window.dispatchEvent(new CustomEvent('rupert-chat-change'));
const _isDesktop = () => { try { return window.matchMedia(DESKTOP_MQ).matches; } catch (_) { return false; } };
const _panel = () => document.getElementById('chatpanel');
const isOpen = () => _isDesktop() || !!_panel()?.classList.contains('open');

// ─── API for app.js ──────────────────────────────────────────────────────────

/** Open (or bring forward) the side chat for one card. `key` is the card's stable key; `card` its context. */
function openSide(key, card) {
  let s = sides.find(x => x.key === key);
  if (!s) {
    s = { id: 's-' + _uuid().slice(0, 8), key, card: card || { kind: 'card', title: key, text: '' }, history: [], convId: _uuid(), cardSent: false, typing: null, error: null, notes: [] };
    sides.push(s);
    _persist(s);
  }
  activeId = s.id; confirming = false;
  setOpen(true);
  render(true);
  _notify();
}
function showMain(open = true) { activeId = 'main'; confirming = false; if (open) setOpen(true); render(true); _notify(); }
function closeSide(id) {
  const s = sides.find(x => x.id === id);
  if (!s) return;
  _archive(s);
  sides = sides.filter(x => x.id !== id);
  _persist(s);
  if (activeId === id) activeId = 'main';
  render();
  _notify();
}
function clearMain() {
  _archive(main);
  main.history = []; main.error = null; main.notes = [];
  main.convId = null;
  try { localStorage.removeItem(CONV_ID_KEY); } catch (_) {}   // Clear ends the conversation: a new id on the next message
  _persist(main);
  confirming = false;
  render(true);
  _notify();
}
/** Phone: show/hide the full-screen chat sheet. Desktop ignores it (the panel is always there). */
function setOpen(open) {
  _panel()?.classList.toggle('open', !!open);
  document.getElementById('app')?.classList.toggle('chat-open', !!open);
  _notify();
}
/** The side chat open for a card key, if any: { id, active } (active = it's the tab in view). */
function sideFor(key) {
  const s = sides.find(x => x.key === key);
  return s ? { id: s.id, active: activeId === s.id && isOpen() } : null;
}
function focusSide(id) { if (getConv(id)) { activeId = id; confirming = false; setOpen(true); render(true); _notify(); } }

// ─── Rendering ───────────────────────────────────────────────────────────────

const _X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const _BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="15 18 9 12 15 6"/></svg>';

function _dayLabel(d) {
  const today = new Date(); const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

// What only he can decide is drawn from what was kept, never from Rupert's reply, so what he reads is what is sent.
function _msgHtml(m) {
  const user = m.role === 'user';
  const at = m.sentAt ? new Date(m.sentAt) : null;
  const time = at ? at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
  return `<div class="chat-msg chat-msg--${user ? 'user' : 'rupert'}"><div class="cp-bw">
    <div class="chat-bubble">${user ? esc(m.content).replace(/\n/g, '<br>') : renderMarkdown(m.content)}</div>
    <div class="chat-timestamp">${esc(time)}</div></div></div>`;
}
function _threadHtml(conv) {
  let out = '';
  if (conv !== main) {
    const c = conv.card, text = String(c.text || '').replace(/\s+/g, ' ').trim();
    out += `<div class="cp-ctx"><span class="k">${esc(c.kind || 'Card')}</span><span class="t">${esc(c.title || '')}</span>${text ? `<span class="x">${esc(text.length > 220 ? text.slice(0, 217) + '…' : text)}</span>` : ''}</div>`;
  }
  let lastDay = '';
  for (const m of conv.history) {
    const d = m.sentAt ? new Date(m.sentAt) : null;
    const day = d ? _dayLabel(d) : '';
    if (day && day !== lastDay) { out += `<div class="cp-day">${esc(day)}</div>`; lastDay = day; }
    out += _msgHtml(m);
  }
  if (!conv.history.length && !conv.typing) {
    out += conv === main
      ? `<div class="chat-msg chat-msg--rupert"><div class="cp-bw"><div class="chat-bubble"><p>Hey __DISPLAY__, what's on your mind?</p></div></div></div>`
      : `<div class="cp-hint">${conv.card.questionId ? 'Answer Rupert here. This is its own chat; the main one is untouched.' : 'A side chat about this card. Closing it ends it; the main chat is untouched.'}</div>`;
  }
  out += conv.notes.map(n => `<div class="cp-note">${esc(n)}</div>`).join('');
  if (conv.typing) out += `<div class="chat-msg chat-msg--rupert chat-typing"><div class="chat-bubble"><div class="chat-typing-dots"><span></span><span></span><span></span></div><div class="chat-typing-status" aria-live="polite">${esc(conv.typing.status || '')}</div></div></div>`;
  if (conv.error) out += `<div class="cp-error" role="alert">${esc(conv.error)}</div>`;
  return out;
}

function render(focusInput = false) {
  const tabs = document.getElementById('cp-tabs');
  const head = document.getElementById('cp-head');
  const box  = document.getElementById('chat-messages');
  if (!tabs || !head || !box) return;
  const conv = active();
  tabs.innerHTML = `<button class="cp-back" data-back aria-label="Back to the feed">${_BACK}</button>
    <button role="tab" class="cp-tab${conv === main ? ' on' : ''}" aria-selected="${conv === main}" data-tab="main"><span class="tt">Rupert</span></button>
    ${sides.map(s => `<button role="tab" class="cp-tab side${conv === s ? ' on' : ''}" aria-selected="${conv === s}" data-tab="${s.id}" title="${esc(s.card.title)}"><i></i><span class="tt">${esc(s.card.title)}</span><span class="cp-x" data-close="${s.id}" role="button" aria-label="Close this side chat">${_X}</span></button>`).join('')}`;
  if (conv === main) {
    const first = main.history[0] && main.history[0].sentAt ? new Date(main.history[0].sentAt) : null;
    const since = first ? ` · since ${first.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}` : '';
    head.innerHTML = `<span class="cp-ht">Running conversation${esc(since)}</span><button class="cp-btn danger" data-clear${main.history.length ? '' : ' disabled'}>Clear</button>`;
  } else {
    head.innerHTML = `<span class="cp-ht">Side chat about this ${esc(String(conv.card.kind || 'card').toLowerCase())}</span><button class="cp-btn" data-closeside="${conv.id}">${_X}Close</button>`;
  }
  const confirm = document.getElementById('cp-confirm');
  if (confirm) {
    confirm.hidden = !(confirming && conv === main);
    confirm.innerHTML = `<span>Clear the running conversation?</span><button class="cp-btn yes" data-clearyes>Clear</button><button class="cp-btn" data-clearno>Cancel</button>`;
  }
  box.innerHTML = _threadHtml(conv);
  box.scrollTop = box.scrollHeight;
  const input = document.getElementById('chat-input');
  if (input) {
    input.placeholder = conv === main ? 'Ask Rupert' : (conv.card.placeholder || `Ask about this ${String(conv.card.kind || 'card').toLowerCase()}…`);
    if (focusInput && isOpen()) input.focus({ preventScroll: true });
  }
  const send = document.getElementById('chat-send');
  if (send) send.classList.toggle('busy', !!conv.typing);
}

// ─── Send / receive ──────────────────────────────────────────────────────────
// Live turns (2026-10-13): each message has a turn doc, chatTurns/{requestId}, that the server fills with
// plain-language steps while it works and then the reply. The reply lands from whichever arrives first (the
// request or the doc); a dropped request keeps waiting on the doc; a turn still pending when the app closed
// is picked up on the next open, into the conversation it belongs to.

function _savePending(p) { try { p ? localStorage.setItem(PENDING_KEY, JSON.stringify(p)) : localStorage.removeItem(PENDING_KEY); } catch (_) {} }
function _loadPending() { return _load(PENDING_KEY, null); }

function _setStatus(conv, text) {
  if (!conv.typing) return;
  conv.typing.status = text || '';
  if (conv === active()) { const el = document.querySelector('#chat-messages .chat-typing-status'); if (el) el.textContent = conv.typing.status; }
}

/** What a turn doc says: { temporary: true | false | undefined (not said), message: the question, once it may be saved }. */
function _turnSays(t) {
  if (t?.transient === true) return { temporary: true, message: '' };
  const message = (t && t.message) || '';   // the server writes the question only for a turn it keeps
  return { temporary: message || t?.transient === false || (t?.status === 'done' && t.reply) ? false : undefined, message };
}

/** Wait for one turn's reply: the callable result OR the turn doc, whichever first. Shows steps meanwhile. */
function _awaitTurn(requestId, callablePromise, conv) {
  return new Promise((resolve) => {
    let settled = false, unsub = null, timer = null, turn = null, dropped = !callablePromise;
    const finish = (out) => {
      if (settled) return; settled = true;
      if (unsub) unsub(); if (timer) clearTimeout(timer);
      resolve({ ..._turnSays(turn), ...out });
    };
    // A temporary answer comes only with the request itself: once that is gone, so is the answer.
    const lost = () => finish({ ok: false, error: 'That answer used client data, so it wasn’t saved. Ask again to see it.' });
    try {
      unsub = firebase.firestore().collection('chatTurns').doc(requestId).onSnapshot(snap => {
        const t = snap.exists ? snap.data() : null;
        if (!t) return;
        turn = t;
        if (t.status === 'done' && t.reply) finish({ ok: true, text: t.reply, bug: t.bug || null });
        else if (t.status === 'done') { if (dropped) lost(); }
        else if (t.status === 'failed') finish({ ok: false, error: t.error || 'Rupert hit an error' });
        else if (Array.isArray(t.steps) && t.steps.length) _setStatus(conv, t.steps[t.steps.length - 1]);
      }, () => { /* listener blocked → the callable still answers */ });
    } catch (_) {}
    timer = setTimeout(() => finish({ ok: false, error: 'No answer after 9 minutes. Rupert may have stalled.' }), TURN_WAIT_MS);
    if (callablePromise) callablePromise
      .then(r => finish({ ok: true, temporary: r.data?.transient === true, text: (r && r.data && r.data.text) || 'Sorry, I didn\'t get a response.', bug: (r && r.data && r.data.bug) || null }))
      .catch(() => {
        // The request dropped, but the server may still be working: keep waiting on the turn doc.
        dropped = true;
        if (turn?.status === 'done') return lost();
        _setStatus(conv, 'Connection dropped — Rupert is still working, the answer will appear here…');
      });
  });
}

function _deliver(conv, text, bug = null, transient = false) {
  conv.history.push({ role: 'assistant', ...(transient ? { transient } : {}), content: text, sentAt: new Date().toISOString(), ...(bug && bug.bugId ? { bug: { bugId: bug.bugId, title: bug.title || '', ...(bug.mine === false ? { mine: false } : {}), ...(Array.isArray(bug.questions) && bug.questions.length ? { questions: bug.questions } : {}) } } : {}) });
  _persist(conv);
}

async function sendChatMessage() {
  const input = document.getElementById('chat-input');
  const message = (input?.value || '').trim();
  const conv = active();
  if (!message || conv.typing) return;

  conv.error = null;
  const question = { role: 'user', unsettled: true, content: message, sentAt: new Date().toISOString() };
  conv.history.push(question);
  // D4: a side chat's card rides with its FIRST message, then is consumed.
  const cardContext = conv !== main && !conv.cardSent ? conv.card : null;
  if (cardContext) conv.cardSent = true;
  _persist(conv);
  input.value = '';
  input.style.height = 'auto';
  document.getElementById('chat-send')?.classList.remove('on');

  const requestId = _uuid();
  const sessionId = conv === main ? _mainConvId() : conv.convId;
  conv.typing = { requestId, status: '' };
  _savePending({ requestId, at: Date.now(), conv: conv.id, sessionId });
  render();

  try {
    const chatFn = firebase.functions().httpsCallable('chatWithRupert', { timeout: 540000 });
    const call = chatFn({
      message,
      requestId,
      history: conv.history.slice(-(CONTEXT_MSGS + 1), -1).map(({ role, content, sentAt, transient }) => ({ role, content, sentAt, ...(transient ? { transient } : {}) })),
      sessionId,
      ...(cardContext ? { cardContext } : {}),
    });
    const out = await _awaitTurn(requestId, call, conv);
    conv.typing = null;
    _savePending(null);
    _settle(question, out.temporary);
    if (!out.ok) { conv.error = out.error; _persist(conv); render(); return; }
    _deliver(conv, out.text, out.bug, out.temporary);
    render();
    _notify();

    // reversible). Fire-and-forget; shows a note only when something changed.
    if (cardContext && !out.temporary) {
      firebase.functions().httpsCallable('processCardReply', { timeout: 120000 })({ cardContext, message, reply: out.text, sessionId })
        .then(r => {
          const applied = (r && r.data && r.data.applied) || [];
          if (applied.length) { conv.notes.push(`Profile updated: ${applied.map(a => `${a.op} ${a.path}: “${a.value}”`).join('; ')}. Say "undo that" to revert.`); if (conv === active()) render(); }
        })
        .catch(err => console.warn('processCardReply', err));
    }
  } catch (err) {
    conv.typing = null;
    _savePending(null);
    conv.error = `Error: ${err.message || 'Something went wrong. Try again.'}`;
    render();
  }
}

// A turn still pending when the app was closed or reloaded: pick its answer up from the turn doc.
// Its question wasn't saved here, because the server hadn't said it could be. If the server kept it, it goes back too.
(function _resumePendingTurn() {
  const p = _loadPending();
  if (!p || !p.requestId) return;
  const conv = getConv(p.conv || 'main');
  if (!conv) { _savePending(null); return; }
  const putBack = message => {
    if (!message || (p.sessionId && p.sessionId !== conv.convId)) return;   // temporary, or the conversation was cleared since
    const sentAt = new Date(p.at).toISOString();
    const later = conv.history.findIndex(m => m.sentAt > sentAt);
    conv.history.splice(later < 0 ? conv.history.length : later, 0, { role: 'user', content: message, sentAt });
    _persist(conv);
  };
  if (Date.now() - (p.at || 0) > TURN_WAIT_MS) {
    Promise.resolve().then(() => firebase.firestore().collection('chatTurns').doc(p.requestId).get()).then(snap => {
      putBack(_turnSays(snap.exists ? snap.data() : null).message);
      if (_loadPending()?.requestId === p.requestId) _savePending(null);
      render();
    }).catch(() => { /* offline: the next open asks again */ });
    return;
  }
  conv.typing = { requestId: p.requestId, status: 'Picking up Rupert’s answer…' };
  _awaitTurn(p.requestId, null, conv).then(out => {
    conv.typing = null;
    _savePending(null);
    putBack(out.message);
    if (out.ok) _deliver(conv, out.text, out.bug); else conv.error = out.error;
    render();
    _notify();
  });
})();

// ─── Wiring ──────────────────────────────────────────────────────────────────

function _wire() {
  const input = document.getElementById('chat-input');
  const send  = document.getElementById('chat-send');
  input?.addEventListener('input', function () {
    this.style.height = 'auto';
    this.style.height = Math.min(this.scrollHeight, 405) + 'px';
    send?.classList.toggle('on', !!this.value.trim());
  });
  input?.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChatMessage(); } });
  send?.addEventListener('click', () => sendChatMessage());
  _panel()?.addEventListener('click', e => {
    const el = s => e.target.closest(s);
    let n;
    if ((n = el('[data-close]'))) { e.stopPropagation(); return closeSide(n.dataset.close); }
    if ((n = el('[data-tab]'))) { activeId = n.dataset.tab; confirming = false; render(true); return _notify(); }
    if (el('[data-back]')) return setOpen(false);
    if ((n = el('[data-closeside]'))) return closeSide(n.dataset.closeside);
    if (el('[data-clear]')) { confirming = true; return render(); }
    if (el('[data-clearyes]')) return clearMain();
    if (el('[data-clearno]')) { confirming = false; return render(); }
  });
  // Crossing the desktop breakpoint changes whether the panel is "in view" → card indicators repaint.
  try { window.matchMedia(DESKTOP_MQ).addEventListener('change', () => _notify()); } catch (_) {}
  render();
}
_wire();

// running conversation adds each one this device hasn't shown as Rupert's message, so it is said in chat and rides as

const NOTICES_SEEN_KEY = 'rupert_chat_notices_seen_v1';
const NOTICE_DAYS = 2;
const NOTICES_SEEN_MAX = 200;
let _noticesUnsub = null;
function _watchNotices() {
  if (_noticesUnsub || typeof firebase === 'undefined') return;
  const since = new Date(Date.now() - NOTICE_DAYS * 864e5).toISOString();
  try {
    _noticesUnsub = firebase.firestore().collection('chatNotices').where('at', '>=', since).orderBy('at', 'asc').onSnapshot(snap => {
      const seen = new Set(_load(NOTICES_SEEN_KEY, []));
      const fresh = snap.docs.filter(d => !seen.has(d.id));
      if (!fresh.length) return;
      for (const d of fresh) {
        const n = d.data() || {};
        if (typeof n.text === 'string' && n.text.trim()) main.history.push({ role: 'assistant', content: n.text, sentAt: n.at || new Date().toISOString() });
        seen.add(d.id);
      }
      _persist(main);
      _save(NOTICES_SEEN_KEY, [...seen].slice(-NOTICES_SEEN_MAX));
      if (main === active()) render();
    }, () => { /* blocked → the card in the feed still says it */ });
  } catch (_) {}
}
try { firebase.auth().onAuthStateChanged(u => { if (u) _watchNotices(); else if (_noticesUnsub) { _noticesUnsub(); _noticesUnsub = null; } }); } catch (_) {}

// ─── Global Exports ────────────────────────────────────────────────────────────

window.rupertChat = { openSide, showMain, closeSide, focusSide, sideFor, setOpen, isOpen, count: () => sides.length };
window.sendChatMessage = sendChatMessage;
// Shared with app.js (classic script): brief + insight cards render the same markdown as chat (B7).
window.renderMarkdown = renderMarkdown;
window.clearChat       = clearMain;
