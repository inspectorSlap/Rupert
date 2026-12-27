import { esc, fmtTimestamp } from './utils.js';

let _currentDate = todayDateStr();

function todayDateStr() {
  return new Date().toISOString().slice(0, 10);
}

const callable = (name) => firebase.functions().httpsCallable(name);

export async function loadDigest(date) {
  _currentDate = date ?? todayDateStr();
  const el = document.getElementById('digest-section');
  if (!el) return;

  try {
    const fn  = callable('manageDigest');
    const res = await fn({ action: 'get', date: _currentDate });
    renderDigest(res.data?.digest ?? null);
  } catch (err) {
    console.error('loadDigest failed', err);
    renderDigest(null);
  }
}

function renderDigest(digest) {
  const section    = document.getElementById('digest-section');
  const listEl     = document.getElementById('digest-list');
  const countBadge = document.getElementById('digest-count');
  const ackBtn     = document.getElementById('digest-ack-btn');
  const dateLabel  = document.getElementById('digest-date-label');

  if (!section || !listEl) return;

  if (dateLabel) {
    dateLabel.textContent = _currentDate === todayDateStr()
      ? 'Today'
      : formatDisplayDate(_currentDate);
  }

  if (!digest || !digest.actions || digest.actions.length === 0) {
    section.style.display = 'none';
    return;
  }

  section.style.display = '';

  const count = digest.actions.length;
  if (countBadge) {
    countBadge.textContent = String(count);
    countBadge.style.display = '';
    countBadge.className = 'chip ' + (digest.status === 'acknowledged' ? 'green' : 'amber');
  }

  if (ackBtn) {
    if (digest.status === 'acknowledged') {
      ackBtn.textContent = '✓ Reviewed';
      ackBtn.disabled = true;
      ackBtn.style.opacity = '0.5';
    } else {
      ackBtn.textContent = 'Mark reviewed';
      ackBtn.disabled = false;
      ackBtn.style.opacity = '';
    }
  }

  listEl.innerHTML = digest.actions.map(action => renderActionRow(action)).join('');
}

function renderActionRow(action) {
  const typeLabel = ACTION_TYPE_LABELS[action.type] ?? action.type;
  const timeStr   = action.timestamp
    ? fmtTimestamp(action.timestamp._seconds
        ? new Date(action.timestamp._seconds * 1000)
        : new Date(action.timestamp))
    : '';

  const ticketLink = action.ticketLink
    ? `<a href="${esc(action.ticketLink)}" target="_blank" class="task-link">${esc(action.ticketId ?? 'View ticket')}</a>`
    : (action.ticketId ? `<span class="mono">${esc(action.ticketId)}</span>` : '');

  const reasoningSection = action.reasoning
    ? `<details class="reasoning-expander">
        <summary>Reasoning</summary>
        <p class="reasoning-text">${esc(action.reasoning)}</p>
       </details>`
    : '';

  return `
    <div class="digest-action-row">
      <div class="action-meta">
        <span class="action-type-chip">${esc(typeLabel)}</span>
        ${ticketLink}
        <span class="action-time">${esc(timeStr)}</span>
      </div>
      <div class="action-summary">${esc(action.summary)}</div>
      ${reasoningSection}
    </div>`;
}

const ACTION_TYPE_LABELS = {
  'ticket-closed':                    'Ticket closed',
  'ticket-commented':                 'Comment added',
  'ticket-description-updated':       'Description updated',
  'draft-cancelled':                  'Draft cancelled',
  'draft-regenerated':                'Draft regenerated',
  'pending-condition-set':            'Condition set',
  'pending-condition-default-triggered': 'Condition triggered',
};

function formatDisplayDate(dateStr) {
  try {
    const d = new Date(dateStr + 'T12:00:00Z');
    return d.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  } catch {
    return dateStr;
  }
}

window.acknowledgeDigest = async function () {
  const ackBtn = document.getElementById('digest-ack-btn');
  if (ackBtn) {
    ackBtn.textContent = 'Acknowledging…';
    ackBtn.disabled = true;
  }
  try {
    const fn = callable('manageDigest');
    await fn({ action: 'acknowledge', date: _currentDate });
    await loadDigest(_currentDate);
  } catch (err) {
    console.error('acknowledgeDigest failed', err);
    if (ackBtn) {
      ackBtn.textContent = 'Mark reviewed';
      ackBtn.disabled = false;
    }
  }
};

window.navigateDigestDate = async function (direction) {
  const d    = new Date(_currentDate + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + direction);
  const next = d.toISOString().slice(0, 10);
  if (next > todayDateStr()) return;
  await loadDigest(next);
};
