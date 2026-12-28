// ─── Voice Tab (Stage 2.4) ────────────────────────────────────────────────────
//

// Lets him review, edit, approve, and republish each voice.
//
// Sections per voice:
//   1. Sidebar card — status/version/corpus size + Bootstrap button
//   2. Editor pane — tone, posture, vocabulary, lenses (editable, auto-saved)
//   3. Structure stats — read-only extracted metrics
//   4. Style markers — read-only statistical counts
//   5. Modification history
//
// Receives compat db + fns from app.js to avoid the modular/compat SDK
// registry split (compat is loaded via <script> tags, not ES modules).
// ─────────────────────────────────────────────────────────────────────────────

import { sayWhen } from './local-time.js';
const KNOWN_VOICES = [__PROFESSIONAL__, __PERSONAL__];

// ─── State ────────────────────────────────────────────────────────────────────

let _db        = null;
let _fns       = null;
let _voices    = {};          // voiceId → VoiceDoc
let _selected  = null;        // currently shown voiceId
let _unsub     = null;        // Firestore listener
let _saveTimer = null;        // debounce for auto-save

// ─── Public entry point ───────────────────────────────────────────────────────

export async function loadVoiceTab(db, fns) {
  _db  = db;
  _fns = fns;

  const container = document.getElementById('voice-tab-content');
  if (!container) return;

  // Stacked top/bottom (was a 280px | 1fr left/right split — illegible on mobile).
  // No fixed height / internal scroll: it flows so the parent .page scrolls the whole thing.
  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:0">
      <div id="voice-sidebar" style="border-bottom:1px solid var(--border);padding:2px 0 16px">
        <p class="empty-state">Loading…</p>
      </div>
      <div id="voice-editor-pane" style="padding:16px 0 0">
        <p class="empty-state" style="padding:24px 0">Select a voice to edit.</p>
      </div>
    </div>
  `;

  _subscribe();
}

// ─── Firestore subscription ───────────────────────────────────────────────────

function _subscribe() {
  if (_unsub) _unsub();

  _unsub = _db.collection('voices').onSnapshot(
    snap => {
      snap.docs.forEach(d => { _voices[d.id] = d.data(); });
      _renderSidebar();
      if (_selected) _renderEditor(_selected);
    },
    err => {
      console.error('[voice] onSnapshot error', err);
      _toast(`Firestore error: ${err.message}`, true);
    }
  );
}

// ─── Sidebar ──────────────────────────────────────────────────────────────────

function _renderSidebar() {
  const el = document.getElementById('voice-sidebar');
  if (!el) return;

  el.innerHTML = `
    <div style="font-weight:600;font-size:0.8rem;letter-spacing:.06em;color:var(--text-muted);margin-bottom:12px">VOICES</div>
    <div style="display:flex;flex-direction:column;gap:8px">
      ${KNOWN_VOICES.map(id => _voices[id] ? _voiceCard(id, _voices[id]) : _missingCard(id)).join('')}
    </div>
  `;

  el.querySelectorAll('[data-select]').forEach(btn => {
    btn.addEventListener('click', () => {
      _selected = btn.dataset.select;
      el.querySelectorAll('.vc').forEach(c => c.classList.remove('vc-active'));
      btn.closest('.vc')?.classList.add('vc-active');
      _renderEditor(_selected);
    });
  });

  el.querySelectorAll('[data-bootstrap]').forEach(btn => {
    btn.addEventListener('click', e => { e.stopPropagation(); _runBootstrap(btn.dataset.bootstrap, btn); });
  });
}

function _voiceCard(id, v) {
  const approved = v.status === 'approved';
  const dot      = approved ? '●' : '○';
  const dotColor = approved ? 'var(--green)' : 'var(--amber-base)';
  return `
    <div class="vc card" style="padding:12px;cursor:pointer${_selected === id ? ';border-color:var(--accent)' : ''}" data-select="${id}">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <span style="font-weight:600;font-size:0.85rem">${esc(v.display_name ?? id)}</span>
        <span style="color:${dotColor};font-size:0.8rem" title="${approved ? 'Approved' : 'Draft'}">${dot}</span>
      </div>
      <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px">
        v${v.version ?? 1} · ${v.source_corpus_size ?? 0} msgs · ${_ago(v.last_modified_at)}
      </div>
    </div>
  `;
}

function _missingCard(id) {
  const label = id === __PROFESSIONAL__ ? 'Professional' : 'Personal';
  return `
    <div class="vc card" style="padding:12px;opacity:0.75">
      <div style="font-weight:600;font-size:0.85rem">__DISPLAY__ — ${label}</div>
      <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px">Not yet extracted</div>
      <button class="btn btn-primary btn-sm" style="margin-top:8px;width:100%" data-bootstrap="${id}">Run Bootstrap</button>
    </div>
  `;
}

// ─── Editor pane ──────────────────────────────────────────────────────────────

function _renderEditor(voiceId) {
  const pane = document.getElementById('voice-editor-pane');
  if (!pane) return;

  const v = _voices[voiceId];
  if (!v) {
    pane.innerHTML = `<p class="empty-state" style="padding:24px">Run Bootstrap to generate this voice.</p>`;
    return;
  }

  const approved     = v.status === 'approved';
  const approveTxt   = approved ? 'Revoke approval' : 'Approve for agents';
  const approveCls   = approved ? 'btn-ghost' : 'btn-primary';

  pane.innerHTML = `
    <div style="padding:24px;max-width:740px">

      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px">
        <h2 style="margin:0;font-size:1rem;font-weight:700">${esc(v.display_name)}</h2>
        <div style="display:flex;gap:8px">
          <button class="btn btn-ghost btn-sm" id="vbtn-republish">↑ Republish</button>
          <button class="btn ${approveCls} btn-sm" id="vbtn-approve">${approveTxt}</button>
        </div>
      </div>
      <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:22px">
        v${v.version} · ${v.source_corpus_size} msgs ·
        ${approved ? '<span style="color:var(--green)">✓ agents will use this voice</span>' : '<span style="color:var(--amber-base)">◦ draft — agents use default style</span>'}
        ${v.skills_bucket_path ? ` · <span title="${esc(v.skills_bucket_path)}" style="cursor:help">📦 published</span>` : ''}
      </div>

      ${_field('Tone', 'tone', v.tone, 4, 'How __DISPLAY__ sounds — register, energy, warmth. 3–5 sentences.')}
      ${_field('Posture', 'posture', v.posture, 3, 'Directness, confidence, formality — how he positions himself.')}

      <div style="margin-bottom:18px">
        <label style="font-size:0.8rem;font-weight:600;display:block;margin-bottom:3px">Preferred phrases</label>
        <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:4px">One per line — phrases __DISPLAY__ actually uses.</div>
        <textarea class="voice-ta" rows="6" data-field="vocabulary.preferred_terms">${esc((v.vocabulary?.preferred_terms ?? []).join('\n'))}</textarea>
      </div>

      <div style="margin-bottom:22px">
        <label style="font-size:0.8rem;font-weight:600;display:block;margin-bottom:3px">Avoided phrases</label>
        <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:4px">One per line — things that would sound unlike __DISPLAY__.</div>
        <textarea class="voice-ta" rows="4" data-field="vocabulary.avoided_terms">${esc((v.vocabulary?.avoided_terms ?? []).join('\n'))}</textarea>
      </div>

      <div style="font-weight:600;font-size:0.85rem;margin-bottom:10px">Context lenses</div>
      ${_lenses(v.lenses ?? {})}

      <!-- Syntactic quirks — editable -->
      <div style="margin-top:24px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <div>
            <span style="font-weight:600;font-size:0.85rem">Syntactic quirks</span>
            <span style="font-size:0.75rem;color:var(--text-muted);margin-left:8px">Intentional idiosyncrasies — reproduced exactly by agents, never corrected</span>
          </div>
          <button class="btn btn-ghost btn-sm" id="vbtn-add-quirk">+ Add quirk</button>
        </div>
        <div id="quirks-list">
          ${_quirksEditor(v.syntactic_quirks ?? [])}
        </div>
      </div>

      <!-- Read-only stats -->
      <details style="margin-top:24px">
        <summary style="cursor:pointer;font-weight:600;font-size:0.85rem;color:var(--text-muted)">Structure (extracted — read only)</summary>
        <div style="margin-top:10px;padding:14px;background:var(--surface-2);border-radius:8px;font-size:0.82rem">
          ${_structureStats(v.structure ?? {})}
        </div>
      </details>

      <details style="margin-top:10px">
        <summary style="cursor:pointer;font-weight:600;font-size:0.85rem;color:var(--text-muted)">Style markers</summary>
        <div style="margin-top:10px;padding:14px;background:var(--surface-2);border-radius:8px;font-size:0.82rem">
          ${_markers(v.markers ?? {})}
        </div>
      </details>

      <!-- History -->
      <details style="margin-top:10px">
        <summary style="cursor:pointer;font-weight:600;font-size:0.85rem;color:var(--text-muted)">Modification history</summary>
        <div style="margin-top:8px;font-size:0.78rem">${_history(v.modification_history ?? [])}</div>
      </details>

      <!-- Re-extract — intentionally buried -->
      <details style="margin-top:24px">
        <summary style="cursor:pointer;font-size:0.78rem;color:var(--text-muted)">Re-extract from corpus</summary>
        <div style="margin-top:10px;padding:14px;background:var(--surface-2);border-radius:8px">
          <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px">Rebuilds the voice doc from __DISPLAY__'s last 1,000 sent emails. Overwrites tone, posture, vocabulary, structure, and quirks. Costs ~$3–6. Only run after significant corpus changes.</div>
          <button class="btn btn-ghost btn-sm" id="vbtn-bootstrap" style="color:var(--amber-base)">↺ Re-extract voice</button>
        </div>
      </details>

    </div>
  `;

  // Wire textareas
  pane.querySelectorAll('.voice-ta').forEach(ta => {
    ta.addEventListener('input', () => _scheduleSave(voiceId));
  });

  // Wire existing quirk card inputs + textarea
  pane.querySelectorAll('.quirk-card .voice-input').forEach(inp => {
    inp.addEventListener('input', () => _scheduleSave(voiceId));
  });

  // Delete buttons for existing quirk cards
  pane.querySelectorAll('.quirk-delete').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.closest('.quirk-card')?.remove();
      _scheduleSave(voiceId);
    });
  });

  // Add quirk button — appends a blank card and wires its events
  document.getElementById('vbtn-add-quirk')?.addEventListener('click', () => {
    const list = document.getElementById('quirks-list');
    if (!list) return;
    const empty = list.querySelector('#quirks-empty');
    if (empty) empty.remove();
    const count = list.querySelectorAll('.quirk-card').length;
    const tmp = document.createElement('div');
    tmp.innerHTML = _quirkCard({ name: '', description: '', pattern: '', reproduction_note: '', example: '' }, count);
    const card = tmp.firstElementChild;
    list.appendChild(card);
    card.querySelectorAll('.voice-input').forEach(inp => {
      inp.addEventListener('input', () => _scheduleSave(voiceId));
    });
    card.querySelector('.quirk-delete')?.addEventListener('click', () => {
      card.remove();
      _scheduleSave(voiceId);
    });
    card.querySelector('.quirk-name')?.focus();
  });

  document.getElementById('vbtn-republish')?.addEventListener('click', () => _republish(voiceId));
  document.getElementById('vbtn-approve')?.addEventListener('click', () => _setApproval(voiceId, !approved));
  document.getElementById('vbtn-bootstrap')?.addEventListener('click', e => {
    const btn = e.currentTarget;
    _runBootstrap(voiceId, btn);
  });
}

function _field(label, field, value, rows, hint) {
  return `
    <div style="margin-bottom:18px">
      <label style="font-size:0.8rem;font-weight:600;display:block;margin-bottom:3px">${label}</label>
      <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:4px">${hint}</div>
      <textarea class="voice-ta" rows="${rows}" data-field="${field}">${esc(value ?? '')}</textarea>
    </div>
  `;
}

function _lenses(lenses) {
  return [
    ['delivering_bad_news', 'Delivering bad news'],
    ['asking_for_things',   'Asking for things'],
    ['declining',           'Declining'],
    ['acknowledging',       'Acknowledging'],
    ['pushing_back',        'Pushing back'],
  ].map(([key, label]) => `
    <div style="margin-bottom:12px">
      <label style="font-size:0.78rem;color:var(--text-muted);display:block;margin-bottom:3px">${label}</label>
      <textarea class="voice-ta" rows="2" data-field="lenses.${key}">${esc(lenses[key] ?? '')}</textarea>
    </div>
  `).join('');
}

function _quirksEditor(quirks) {
  if (!quirks.length) {
    return `<div id="quirks-empty" style="font-size:0.8rem;color:var(--text-muted);padding:8px 0">No quirks extracted yet. Click "+ Add quirk" to add one manually.</div>`;
  }
  return quirks.map((q, i) => _quirkCard(q, i)).join('');
}

function _quirkCard(q, i) {
  return `
    <div class="quirk-card" data-quirk-index="${i}" style="border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:10px;position:relative">
      <button class="btn btn-ghost btn-sm quirk-delete" data-quirk-index="${i}" style="position:absolute;top:8px;right:8px;padding:2px 8px;font-size:0.75rem;color:var(--text-muted)">✕</button>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:8px">
        <div>
          <label style="font-size:0.75rem;color:var(--text-muted);display:block;margin-bottom:3px">Name (camelCase)</label>
          <input type="text" class="voice-input quirk-name" value="${esc(q.name ?? '')}" placeholder="e.g. greetingEnDash" style="width:100%;font-size:0.82rem;padding:4px 8px;border:1px solid var(--border);border-radius:4px;background:var(--surface);color:var(--text)">
        </div>
        <div>
          <label style="font-size:0.75rem;color:var(--text-muted);display:block;margin-bottom:3px">Pattern (literal, {placeholder} for vars)</label>
          <input type="text" class="voice-input quirk-pattern" value="${esc(q.pattern ?? '')}" placeholder="e.g. Hi {Name}– " style="width:100%;font-family:monospace;font-size:0.82rem;padding:4px 8px;border:1px solid var(--border);border-radius:4px;background:var(--surface);color:var(--text)">
        </div>
      </div>
      <div style="margin-bottom:8px">
        <label style="font-size:0.75rem;color:var(--text-muted);display:block;margin-bottom:3px">Description</label>
        <input type="text" class="voice-input quirk-description" value="${esc(q.description ?? '')}" placeholder="One sentence: what this quirk is." style="width:100%;font-size:0.82rem;padding:4px 8px;border:1px solid var(--border);border-radius:4px;background:var(--surface);color:var(--text)">
      </div>
      <div style="margin-bottom:8px">
        <label style="font-size:0.75rem;color:var(--text-muted);display:block;margin-bottom:3px">Reproduction rule</label>
        <textarea class="voice-input quirk-reproduction-note" rows="2" placeholder="Character-precise: exact Unicode char, spacing, casing." style="width:100%;font-size:0.82rem;padding:4px 8px;border:1px solid var(--border);border-radius:4px;background:var(--surface);color:var(--text);resize:vertical">${esc(q.reproduction_note ?? '')}</textarea>
      </div>
      <div>
        <label style="font-size:0.75rem;color:var(--text-muted);display:block;margin-bottom:3px">Example from corpus</label>
        <input type="text" class="voice-input quirk-example" value="${esc(q.example ?? '')}" placeholder="Verbatim snippet showing this quirk." style="width:100%;font-family:monospace;font-size:0.82rem;padding:4px 8px;border:1px solid var(--border);border-radius:4px;background:var(--surface);color:var(--text)">
      </div>
    </div>
  `;
}

function _structureStats(s) {
  const len     = s.typical_length_words ?? {};
  const fmt     = s.formatting ?? {};
  const openers = (s.opener_patterns ?? []).slice(0, 5).map(p => `<li>${esc(p)}</li>`).join('');
  const closers = (s.closer_patterns ?? []).slice(0, 5).map(p => `<li>${esc(p)}</li>`).join('');

  return `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div>
        <strong>Length:</strong> ${len.min??'?'}–${len.max??'?'} words (med ${len.median??'?'})<br>
        <strong>Paragraphs:</strong> ${fmt.paragraph_norm??'?'}<br>
        <strong>Bullets:</strong> ${fmt.uses_bullets??'?'}<br>
        <strong>Emphasis:</strong> ${fmt.uses_emphasis??'?'}
      </div>
    </div>
    <div style="margin-top:10px;display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div><strong>Opens:</strong><ol style="margin:4px 0 0 14px;padding:0">${openers||'<li>—</li>'}</ol></div>
      <div><strong>Closes:</strong><ol style="margin:4px 0 0 14px;padding:0">${closers||'<li>—</li>'}</ol></div>
    </div>
  `;
}

function _markers(m) {
  return `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
      <span style="color:var(--text-muted)">Em dash (—):</span><span>${m.em_dash_rate?.toFixed(1)??'—'}</span>
      <span style="color:var(--text-muted)">En dash (–):</span><span>${m.en_dash_rate?.toFixed(1)??'—'}</span>
      <span style="color:var(--text-muted)">Semicolons:</span><span>${m.semicolon_rate?.toFixed(1)??'—'}</span>
      <span style="color:var(--text-muted)">Rhetorical questions:</span><span>${m.rhetorical_question_rate?.toFixed(1)??'—'}</span>
      <span style="color:var(--text-muted)">Self-references (I/me/my):</span><span>${m.self_reference_rate?.toFixed(1)??'—'}</span>
    </div>
  `;
}

function _history(history) {
  if (!history.length) return `<p class="empty-state">No history yet.</p>`;
  return history.slice(-8).reverse().map(h => `
    <div style="padding:4px 0;border-bottom:1px solid var(--border);color:var(--text-muted)">
      <strong style="color:var(--text)">${h.modified_by}</strong> · ${sayWhen(h.timestamp, 'America/New_York', 'date-time', '')} — ${esc(h.summary)}
    </div>
  `).join('');
}

// ─── Auto-save ────────────────────────────────────────────────────────────────

function _scheduleSave(voiceId) {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => _saveEdits(voiceId), 1500);
}

async function _saveEdits(voiceId) {
  const v    = _voices[voiceId];
  const pane = document.getElementById('voice-editor-pane');
  if (!v || !pane) return;

  const updates = {};
  pane.querySelectorAll('.voice-ta').forEach(ta => {
    const field = ta.dataset.field;
    const raw   = ta.value.trim();
    if (field === 'tone')    updates.tone    = raw;
    if (field === 'posture') updates.posture = raw;
    if (field === 'vocabulary.preferred_terms')
      updates.vocabulary = { ...(updates.vocabulary ?? v.vocabulary ?? {}), preferred_terms: raw.split('\n').map(s => s.trim()).filter(Boolean) };
    if (field === 'vocabulary.avoided_terms')
      updates.vocabulary = { ...(updates.vocabulary ?? v.vocabulary ?? {}), avoided_terms: raw.split('\n').map(s => s.trim()).filter(Boolean) };
    if (field.startsWith('lenses.')) {
      const key = field.slice(7);
      updates.lenses = { ...(updates.lenses ?? v.lenses ?? {}), [key]: raw };
    }
  });

  // Collect syntactic quirks from editable cards
  const quirkCards = pane.querySelectorAll('.quirk-card');
  const quirks = [];
  quirkCards.forEach(card => {
    const name              = card.querySelector('.quirk-name')?.value.trim() ?? '';
    const pattern           = card.querySelector('.quirk-pattern')?.value.trim() ?? '';
    const description       = card.querySelector('.quirk-description')?.value.trim() ?? '';
    const reproduction_note = card.querySelector('.quirk-reproduction-note')?.value.trim() ?? '';
    const example           = card.querySelector('.quirk-example')?.value.trim() ?? '';
    if (name || pattern) {
      quirks.push({ name, description, pattern, reproduction_note, example });
    }
  });
  updates.syntactic_quirks = quirks;

  const now  = new Date().toISOString();
  const hist = { timestamp: now, modified_by: 'human', summary: 'Edited in Voice tab' };
  const history = [...(v.modification_history ?? []), hist].slice(-20);

  await _db.collection('voices').doc(voiceId).set(
    { ...updates, last_modified_at: now, last_modified_by: 'human', modification_history: history },
    { merge: true }
  );

  _toast('Saved');
}

// ─── Actions ──────────────────────────────────────────────────────────────────

async function _runBootstrap(voiceId, btn) {
  const orig = btn.textContent;
  btn.disabled = true; btn.textContent = 'Extracting…';
  try {
    const res = await _fns.httpsCallable('voiceExtractBootstrap')({ voiceId });
    _toast(`Bootstrap complete — v${res.data.version}, ${res.data.corpusSize ?? '?'} msgs`);
  } catch (err) {
    console.error('[voice] bootstrap error', err);
    const msg = err.message?.includes('invalid_grant')
      ? 'Gmail OAuth expired — re-run setup:oauth'
      : (err.message ?? 'Bootstrap failed');
    _toast(`Error: ${msg}`, true);
  } finally { btn.disabled = false; btn.textContent = orig; }
}

async function _republish(voiceId) {
  const btn = document.getElementById('vbtn-republish');
  if (btn) { btn.disabled = true; btn.textContent = 'Publishing…'; }
  try {
    const res = await _fns.httpsCallable('republishVoice')({ voiceId });
    _toast(`Published v${res.data.version} to skills bucket`);
  } catch (err) {
    console.error('[voice] republish error', err);
    _toast(`Error: ${err.message ?? 'Failed'}`, true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = '↑ Republish'; } }
}

async function _setApproval(voiceId, approved) {
  const btn = document.getElementById('vbtn-approve');
  if (btn) { btn.disabled = true; btn.textContent = approved ? 'Approving…' : 'Revoking…'; }
  try {
    await _fns.httpsCallable('approveVoice')({ voiceId, approved });
    _toast(approved ? '✓ Approved — agents will use this voice' : 'Reverted to draft');
  } catch (err) {
    console.error('[voice] setApproval error', err);
    _toast(`Error: ${err.message ?? 'Failed'}`, true);
  } finally { if (btn) btn.disabled = false; }
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function esc(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function _ago(iso) {
  if (!iso) return '—';
  const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 60)  return `${min}m ago`;
  if (min < 1440) return `${Math.floor(min/60)}h ago`;
  return `${Math.floor(min/1440)}d ago`;
}

function _toast(msg, isError = false) {
  const t = document.getElementById('save-toast');
  if (!t) return;
  t.textContent = msg;
  t.style.background = isError ? 'var(--red)' : '';
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; t.style.background = ''; }, isError ? 10_000 : 3500);
}
