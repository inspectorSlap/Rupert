import { esc, fmtTimestamp } from './utils.js';
import { ZONE }              from './clock.js';

const callable = (name) => firebase.functions().httpsCallable(name);

const NEEDLE_LABEL = {
  'important-meeting':  'Meeting',
  'big-email':          'Big email',
  'commitment-dropped': 'Dropped ball',
  'buried-request':     'Buried request',
};
const RESOLUTION_LABEL = {
  'unresolved':        'no ticket',
  'ticketed':          'ticketed',
  'forwarded':         'forwarded to dev',
  'replied-resolving': 'answered',
  'other':             'unknown',
  'n/a':               '',
};

function tsToDate(ts) {
  if (!ts) return null;
  if (typeof ts === 'string') return new Date(ts);
  if (ts._seconds) return new Date(ts._seconds * 1000);
  return new Date(ts);
}

function fmtWhen(iso) {
  const d = tsToDate(iso);
  if (!d || isNaN(d.getTime())) return '';
  try { return d.toLocaleString('en-US', { timeZone: ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  catch { return iso; }
}

window.loadAttentionTab = async function () {
  const body = document.getElementById('pm-attention-body');
  if (!body) return;
  body.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const res      = await callable('manageAttention')({ action: 'list' });
    const findings = res.data?.findings ?? [];
    renderAttention(findings);
  } catch (err) {
    console.error('loadAttentionTab failed', err);
    body.innerHTML = `<p class="empty-state">Couldn't load the attention feed. ${esc(err?.message ?? '')}</p>`;
  }
};

function renderAttention(findings) {
  const body = document.getElementById('pm-attention-body');
  if (!body) return;

  if (!findings.length) {
    body.innerHTML = `<p class="empty-state">Nothing flagged right now. When the sweep is enabled, important meetings, big emails, and dropped balls will appear here.</p>`;
    return;
  }

  const meetings = findings.filter(f => f.needleType === 'important-meeting');
  const emails   = findings.filter(f => f.needleType === 'big-email');
  const dropped  = findings.filter(f => f.needleType === 'commitment-dropped' || f.needleType === 'buried-request');

  const group = (title, items) => items.length ? `
    <div style="display:flex;align-items:center;gap:10px;margin:28px 0 10px">
      <h2 style="font-size:15px;font-weight:500;letter-spacing:-0.01em;color:var(--text-muted)">${esc(title)}</h2>
      <span class="chip">${items.length}</span>
    </div>
    ${items.map(renderFindingRow).join('')}` : '';

  body.innerHTML =
    group('UPCOMING MEETINGS', meetings) +
    group('BIG EMAILS', emails) +
    group('DROPPED BALLS', dropped);
}

function renderFindingRow(f) {
  const typeLabel = NEEDLE_LABEL[f.needleType] ?? f.needleType;
  const sevClass  = f.severity === 'high' ? 'red' : f.severity === 'medium' ? 'amber' : '';
  const whenStr   = f.when ? fmtWhen(f.when) : '';
  const resLabel  = RESOLUTION_LABEL[f.resolutionState] ?? '';
  const detected  = f.detectedAt ? fmtTimestamp(tsToDate(f.detectedAt)) : '';
  const ticket    = f.links?.ticket
    ? `<a href="${esc(f.links.ticket)}" target="_blank" class="task-link">ticket</a>` : '';

  const meta = [
    `<span class="action-type-chip">${esc(typeLabel)}</span>`,
    `<span class="chip ${sevClass}">${esc(f.severity ?? '')}</span>`,
    f.brandId ? `<span class="mono">${esc(f.brandId)}</span>` : '',
    whenStr ? `<span class="action-time">${esc(whenStr)}</span>` : '',
    resLabel ? `<span class="action-time">${esc(resLabel)}</span>` : '',
    ticket,
  ].filter(Boolean).join(' ');

  const who = f.senderEmail ? `<span class="mono" style="color:var(--text-muted)">${esc(f.senderEmail)}</span>` : '';

  return `
    <div class="digest-action-row">
      <div class="action-meta">${meta}</div>
      <div class="action-summary">${esc(f.subject ?? '(no subject)')} ${who}</div>
      <p class="reasoning-text" style="margin:6px 0 0">“${esc(f.evidence ?? '')}”</p>
      <details class="reasoning-expander" style="margin-top:6px">
        <summary>Why it was read${f.confidence != null ? ` · confidence ${Math.round(f.confidence * 100)}%` : ''}</summary>
        <p class="reasoning-text">${esc(f.selectionReason ?? '')}${f.resolutionDetail ? ` — ${esc(f.resolutionDetail)}` : ''}${detected ? ` · detected ${esc(detected)}` : ''}${f.correlationId ? ` · lens ${esc(f.correlationId)}` : ''}</p>
      </details>
      <div style="display:flex;gap:6px;margin-top:10px">
        <button class="btn btn-ghost" style="font-size:11px;padding:3px 10px" onclick="window._pmAttentionReview('${esc(f.id)}','confirm')">Confirm</button>
        <button class="btn btn-ghost" style="font-size:11px;padding:3px 10px" onclick="window._pmAttentionReview('${esc(f.id)}','dismiss')">Dismiss</button>
        <button class="btn btn-ghost" style="font-size:11px;padding:3px 10px" onclick="window._pmAttentionReview('${esc(f.id)}','promote')">Promote</button>
      </div>
    </div>`;
}

window._pmAttentionReview = async function (id, action) {
  try {
    await callable('manageAttention')({ action, id });
    await window.loadAttentionTab();
  } catch (err) {
    console.error('attention review failed', err);
  }
};
