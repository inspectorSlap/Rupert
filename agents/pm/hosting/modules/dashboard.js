import { store } from './store.js';
import { ZONE, wallClock, fromWallClock, today, addDays, workWeekOf } from './clock.js';
import { esc, fmtTimestamp, draftTriggerLabel, emailSentDate, brandChip, listLabel } from './utils.js';

let _allAlerts            = [];
let _allClassifications   = [];
let _allBookings          = [];
let _alertBrandFilter     = '';
let _activityActionFilter = '';
let _statPeriod           = 'today';

const db       = () => firebase.firestore();
const callable = (name) => firebase.functions().httpsCallable(name);

document.getElementById('alert-filters').addEventListener('click', (e) => {
  const btn = e.target.closest('.filter-btn');
  if (!btn) return;
  document.querySelectorAll('#alert-filters .filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  _alertBrandFilter = btn.dataset.value;
  renderAlerts(_allAlerts);
});

document.getElementById('activity-filters').addEventListener('click', (e) => {
  const btn = e.target.closest('.filter-btn');
  if (!btn) return;
  document.querySelectorAll('#activity-filters .filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  _activityActionFilter = btn.dataset.value;
  renderActivity(_allClassifications);
});

document.getElementById('alerts-list').addEventListener('click', (e) => {
  const btn = e.target.closest('.btn-create-ticket');
  if (btn) openTicketModal(btn.dataset.id, btn.dataset.subject);
});
document.getElementById('activity-list').addEventListener('click', (e) => {
  const btn = e.target.closest('.btn-create-ticket');
  if (btn) openTicketModal(btn.dataset.id, btn.dataset.subject);
});

document.getElementById('ticket-modal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('ticket-modal')) closeTicketModal();
});

document.querySelectorAll('.snooze-preset').forEach(btn => {
  btn.addEventListener('click', () => {
    const minutes = parseInt(btn.dataset.minutes, 10);
    document.getElementById('snooze-datetime').value =
      minutes === 1440 ? `${addDays(today(), 1)}T09:00` : wallClock(new Date(Date.now() + minutes * 60 * 1000));
  });
});

document.querySelectorAll('.period-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.period-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    loadStats(btn.dataset.period);
  });
});

document.getElementById('clear-alerts-btn').addEventListener('click', async () => {
  const alertClassifications = _allClassifications.filter(c => c.action === 'alert');
  const count = alertClassifications.length || _allAlerts.length;
  if (!count) return;
  if (!window.confirm(`Clear ${count} alert item${count === 1 ? '' : 's'} from the activity feed?\n\nCreated and Updated items are not affected.`)) return;
  try {
    if (_allAlerts.length) {
      const batch = db().batch();
      _allAlerts.forEach(a => batch.delete(db().collection('alerts').doc(a.id)));
      await batch.commit();
    }
    const existing  = JSON.parse(localStorage.getItem('rupert_clearedAlerts') || '[]');
    const merged    = [...new Set([...existing, ...alertClassifications.map(c => c.id)])];
    localStorage.setItem('rupert_clearedAlerts', JSON.stringify(merged.slice(-500)));
    _allClassifications = _allClassifications.filter(c => c.action !== 'alert');
    _allAlerts          = [];
    renderActivity(_allClassifications);
    renderAlerts(_allAlerts);
    loadStats(_statPeriod);
  } catch (err) {
    console.error('Failed to clear alerts', err);
    alert('Failed to clear alerts: ' + err.message);
  }
});

export async function loadDashboard() {
  const dateEl = document.getElementById('dash-date');
  if (dateEl) dateEl.textContent = new Date().toLocaleDateString('en-US', { timeZone: ZONE, weekday: 'long', month: 'long', day: 'numeric' });

  try {
    const [classSnap, alertSnap, bookedSnap] = await Promise.all([
      db().collection('classifications')
        .where('dryRun', '==', false)
        .orderBy('timestamp', 'desc')
        .limit(200)
        .get(),
      db().collection('alerts')
        .where('dryRun', '==', false)
        .where('resolved', '==', false)
        .orderBy('timestamp', 'desc')
        .get(),
      db().collection('pendingMeetings')
        .where('status', '==', 'booked')
        .limit(50)
        .get(),
    ]);

    const clearedIds = new Set(JSON.parse(localStorage.getItem('rupert_clearedAlerts') || '[]'));

    _allClassifications = classSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(c => !(c.action === 'alert' && clearedIds.has(c.id)));
    _allAlerts   = alertSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    _allBookings = bookedSnap.docs.map(d => ({ id: d.id, _type: 'booking', ...d.data() }));

    renderAlerts(_allAlerts);
    renderActivity(_allClassifications);
    updateLastUpdated();
    loadStats(_statPeriod);
  } catch (err) {
    console.error('Failed to load dashboard data', err);
    document.getElementById('activity-list').innerHTML =
      `<p class="empty-state" style="color:var(--red)">Failed to load: ${err.message}</p>`;
  }
}

/** The first day of a period: today, this work week or this month. */
function _periodFirstDay(period) {
  const day = today();
  return period === 'today' ? day : period === 'week' ? workWeekOf(day, store.workingDays).first : `${day.slice(0, 8)}01`;
}

const _startOf = (day) => fromWallClock(`${day}T00:00`);

function _getPeriodStart(period) {
  return _startOf(_periodFirstDay(period));
}

function _getPrevPeriodStart(period) {
  const first = _periodFirstDay(period);
  if (period === 'today') return _startOf(addDays(first, -1));
  if (period === 'week')  return _startOf(addDays(first, -7));
  return _startOf(`${addDays(first, -1).slice(0, 8)}01`);
}

export async function loadStats(period = _statPeriod) {
  _statPeriod = period;
  document.querySelectorAll('.period-btn').forEach(b => b.classList.toggle('active', b.dataset.period === period));

  const TS        = firebase.firestore.Timestamp;
  const start     = TS.fromDate(_getPeriodStart(period));
  const prevStart = TS.fromDate(_getPrevPeriodStart(period));

  try {
    const [currSnap, prevSnap, draftSnap] = await Promise.all([
      db().collection('classifications')
        .where('timestamp', '>=', start)
        .get(),
      db().collection('classifications')
        .where('timestamp', '>=', prevStart)
        .where('timestamp', '<', start)
        .get(),
      db().collection('emailDrafts')
        .where('dismissed', '==', false)
        .get(),
    ]);

    const curr = currSnap.docs.map(d => d.data()).filter(c => !c.dryRun);
    const prev = prevSnap.docs.map(d => d.data()).filter(c => !c.dryRun);

    const currEmails  = curr.length;
    const prevEmails  = prev.length;
    const currCreated = curr.filter(c => c.action === 'create').length;
    const prevCreated = prev.filter(c => c.action === 'create').length;

    const pStart = _getPeriodStart(period).getTime();
    const pPrev  = _getPrevPeriodStart(period).getTime();
    const allMtgs = _allBookings.length
      ? _allBookings
      : (await db().collection('pendingMeetings').where('status', '==', 'booked').limit(100).get())
          .docs.map(d => ({ id: d.id, ...d.data() }));
    const tsMs = m => (m.createdAt?.toDate ? m.createdAt.toDate().getTime() : new Date(m.createdAt ?? 0).getTime());
    const currMeetings = allMtgs.filter(m => tsMs(m) >= pStart).length;
    const prevMeetings = allMtgs.filter(m => tsMs(m) >= pPrev && tsMs(m) < pStart).length;

    renderStats({
      emails:        currEmails,
      emailsDelta:   currEmails  - prevEmails,
      created:       currCreated,
      createdDelta:  currCreated - prevCreated,
      meetings:      currMeetings,
      meetingsDelta: currMeetings - prevMeetings,
      pipeline:      draftSnap.size,
      period,
    });
  } catch (err) {
    console.error('Failed to load stats', err);
  }
}
window.loadStats = loadStats;

function renderStats({ emails, emailsDelta, created, createdDelta, meetings, meetingsDelta, pipeline, period }) {
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val ?? '—'; };
  const vs  = period === 'today' ? 'yesterday' : period === 'week' ? 'last week' : 'last month';
  const delta = (n) => {
    if (n == null) return '';
    if (n === 0) return `unchanged vs ${vs}`;
    return `${n > 0 ? '+' : ''}${n} vs ${vs}`;
  };

  set('stat-emails',         emails);
  set('stat-emails-delta',   delta(emailsDelta));
  set('stat-created',        created);
  set('stat-created-delta',  delta(createdDelta));
  set('stat-meetings',       meetings);
  set('stat-meetings-delta', delta(meetingsDelta));
  set('stat-pipeline',       pipeline);
  set('stat-pipeline-delta', pipeline != null ? (pipeline === 0 ? 'none needing action' : `active draft${pipeline !== 1 ? 's' : ''}`) : '');

  ['emails', 'created', 'meetings'].forEach(key => {
    const el = document.getElementById(`stat-${key}-delta`);
    if (!el) return;
    const n = key === 'emails' ? emailsDelta : key === 'created' ? createdDelta : meetingsDelta;
    el.style.color = n > 0 ? 'var(--green)' : n < 0 ? 'var(--red)' : '';
  });
}

function updateLastUpdated() {
  const el = document.getElementById('last-updated');
  if (el) el.textContent = 'Updated ' + new Date().toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: ZONE,
  });
}

function renderAlerts(alerts) {
  const list  = document.getElementById('alerts-list');
  const count = document.getElementById('alert-count');

  const filtered = _alertBrandFilter
    ? alerts.filter(a => a.brand === _alertBrandFilter)
    : alerts;

  if (!filtered || filtered.length === 0) {
    count.textContent = ''; count.style.display = 'none';
    list.innerHTML = alerts.length > 0
      ? '<p class="empty-state">No alerts matching current filter.</p>'
      : '<p class="empty-state">No unresolved alerts.</p>';
    return;
  }

  count.textContent = alerts.length; count.style.display = '';
  list.innerHTML = filtered.map(alert => `
    <div class="alert-item" id="alert-${alert.id}">
      <div style="font-size:20px;margin-top:2px">⚠️</div>
      <div class="alert-body">
        <div class="alert-subject">${esc(alert.subject)}</div>
        <div class="alert-meta">
          ${brandChip(alert.brand)}
          ${alert.list ? `<span class="list-chip">${listLabel(alert.list)}</span>` : ''}
          &nbsp;
          ${esc(alert.from)} &nbsp;·&nbsp; ${emailSentDate(alert)}
        </div>
        <div class="alert-reasoning">Rupert: "${esc(alert.reasoning)}"</div>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;flex-shrink:0;align-items:flex-end">
        ${['booking_recovery', 'receipt_queue_failure'].includes(alert.type) ? '' : `<button class="btn-create-ticket" data-id="${alert.classificationId || alert.id}" data-subject="${esc(alert.subject)}">＋ Create Ticket</button>`}
        <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px" onclick="openSnoozeModal('${alert.id}','${esc(alert.subject)}')">⏰ Snooze</button>
        <button class="btn btn-resolve" onclick="resolveAlert('${alert.id}')">Mark resolved</button>
      </div>
    </div>
  `).join('');
}

export async function resolveAlert(alertId) {
  try {
    await db().collection('alerts').doc(alertId).update({ resolved: true });
    const el = document.getElementById(`alert-${alertId}`);
    if (el) { el.style.opacity = '0.4'; el.style.pointerEvents = 'none'; setTimeout(() => el.remove(), 400); }
    const count = document.getElementById('alert-count');
    const n = parseInt(count.textContent || '0', 10) - 1;
    if (n <= 0) { count.style.display = 'none'; document.getElementById('alerts-list').innerHTML = '<p class="empty-state">No unresolved alerts.</p>'; }
    else count.textContent = n;
  } catch (err) { console.error('Failed to resolve alert', err); alert('Could not resolve alert: ' + err.message); }
}
window.resolveAlert = resolveAlert;

export async function loadDrafts() {
  try {
    const [activeSnap, historySnap] = await Promise.all([
      db().collection('emailDrafts')
        .where('dismissed', '==', false)
        .orderBy('createdAt', 'desc')
        .limit(20)
        .get(),
      db().collection('emailDrafts')
        .orderBy('createdAt', 'desc')
        .limit(100)
        .get(),
    ]);
    const activeDrafts  = activeSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const historyDrafts = historySnap.docs.map(d => d.data());
    renderDrafts(activeDrafts, historyDrafts);
  } catch (err) {
    console.error('Failed to load drafts', err);
  }
}

function _pangramBadge(score) {
  if (!score) return '';
  if (!score.available) {
    return `<span class="badge" style="background:#f5f5f5;color:#aaa;border:1px solid #e0e0e0" title="AI detection unavailable">⚡ pending</span>`;
  }
  const pct = Math.round(score.fraction_human * 100);
  const [bg, color] = pct >= 75
    ? ['#e8f8ee', '#1a7a42']
    : pct >= 50
      ? ['#fff8e6', '#9a6800']
      : ['#fef0ef', '#b03020'];
  return `<span class="badge" style="background:${bg};color:${color};border:1px solid ${color}28" title="${esc(score.prediction)}">${pct}% human</span>`;
}

function emailDeliveryStatus(draft) {
  if (draft.delivery) return draft.delivery;
  return draft.draftUrl ? 'draft' : 'legacy';
}

function emailDeliveryLabel(draft) {
  if (draft.delivery === 'held' && draft.deliveryError) return 'Review automatic reply';
  return {
    draft: 'Gmail draft ready',
    scheduled: 'Automatic send scheduled',
    sending: 'Waiting for Gmail confirmation',
    held: 'Automatic send paused',
    sent: 'Sent through Gmail',
    superseded: 'Thread changed',
    failed: 'Automatic send failed',
    uncertain: draft.autoSendQueueId ? 'Check Gmail Sent' : 'Check Gmail for reply',
    legacy: 'Delivery status unavailable',
  }[emailDeliveryStatus(draft)] || 'Delivery status unavailable';
}

function renderDrafts(drafts, historyDrafts) {
  const section = document.getElementById('drafts-section');
  const list    = document.getElementById('drafts-list');
  const badge   = document.getElementById('draft-count');
  const avgEl   = document.getElementById('drafts-ai-avg');
  if (!section || !list) return;

  if (!drafts.length) { section.style.display = 'none'; return; }

  section.style.display = '';
  if (badge) badge.textContent = drafts.length;

  if (avgEl) {
    const scored = (historyDrafts || drafts).filter(d => d.pangramScore?.available);
    if (scored.length > 0) {
      const avg   = scored.reduce((s, d) => s + d.pangramScore.fraction_human, 0) / scored.length;
      const pct   = Math.round(avg * 100);
      const color = pct >= 75 ? '#1a7a42' : pct >= 50 ? '#9a6800' : '#b03020';
      avgEl.innerHTML = `AI detection avg (last ${scored.length} scored): <span style="color:${color};font-weight:600">${pct}% human</span>`;
      avgEl.style.display = '';
    } else {
      avgEl.style.display = 'none';
    }
  }

  list.innerHTML = drafts.map(d => {
    const hasBody   = !!d.body;
    const previewId = `draft-preview-${d.id}`;
    const toggleId  = `draft-toggle-${d.id}`;

    const bodySection = hasBody ? `
      <div id="${previewId}"
           style="display:none;margin-top:12px;background:var(--surface-sunk);border:0.5px solid var(--border);
                  border-radius:var(--radius-sm);padding:14px 16px;font-size:12.5px;line-height:1.65;
                  color:var(--text);white-space:pre-wrap;font-family:inherit">${esc(d.body)}</div>` : '';

    const previewBtn = hasBody ? `
      <button id="${toggleId}" class="btn btn-ghost"
              style="font-size:0.75rem;padding:3px 10px;color:var(--text-muted)"
              onclick="window.toggleDraftPreview('${d.id}')">Preview</button>` : '';

    return `
    <div class="alert-item" id="draft-${d.id}" style="flex-wrap:wrap">
      <div style="font-size:20px;margin-top:2px">✉️</div>
      <div class="alert-body" style="flex:1;min-width:0">
        <div class="alert-subject">${esc(d.subject)}</div>
        <div class="alert-meta" style="margin-top:4px;display:flex;flex-wrap:wrap;gap:6px;align-items:center">
          <span style="font-size:0.8rem;color:var(--text-muted)">To: ${esc(d.toName)}</span>
          <span class="badge badge-blue">${draftTriggerLabel(d.triggerStatus)}</span>
          <span class="badge" title="${esc(d.deliveryError || '')}">${emailDeliveryLabel(d)}</span>
          ${_pangramBadge(d.pangramScore)}
          <span style="font-size:0.75rem;color:var(--text-muted)">${fmtTimestamp(d.createdAt)}</span>
        </div>
        <div style="margin-top:6px;font-size:0.8rem;color:var(--text-muted)">${esc(d.taskName)}</div>
        ${bodySection}
      </div>
      <div style="flex-shrink:0;display:flex;flex-direction:column;gap:6px;align-items:flex-end">
        ${emailDeliveryStatus(d) === 'draft' && d.draftUrl
          ? `<a href="${esc(d.draftUrl)}" target="_blank" class="btn btn-create" style="font-size:0.8rem;padding:5px 12px;text-decoration:none">Open Draft</a>`
          : ''}
        ${previewBtn}
        <a href="${esc(d.taskUrl)}" target="_blank" class="btn btn-ghost" style="font-size:0.75rem;padding:3px 10px;text-decoration:none">Task</a>
        <button class="btn btn-ghost" style="font-size:0.75rem;padding:3px 10px;color:var(--text-muted)" onclick="dismissDraft('${d.id}')">Dismiss</button>
      </div>
    </div>`;
  }).join('');
}

window.toggleDraftPreview = function (id) {
  const panel  = document.getElementById(`draft-preview-${id}`);
  const toggle = document.getElementById(`draft-toggle-${id}`);
  if (!panel) return;
  const open = panel.style.display === 'none';
  panel.style.display  = open ? 'block' : 'none';
  if (toggle) toggle.textContent = open ? 'Hide' : 'Preview';
};

async function dismissDraft(id) {
  try {
    await db().collection('emailDrafts').doc(id).update({ dismissed: true });
    const el    = document.getElementById(`draft-${id}`);
    const badge = document.getElementById('draft-count');
    if (el) {
      el.style.opacity = '0';
      setTimeout(() => {
        el.remove();
        const remaining = parseInt(badge?.textContent || '0', 10) - 1;
        if (badge) badge.textContent = String(Math.max(0, remaining));
        if (remaining <= 0) {
          const section = document.getElementById('drafts-section');
          if (section) section.style.display = 'none';
        }
      }, 300);
    }
  } catch (err) { console.error('Failed to dismiss draft', err); alert('Could not dismiss draft: ' + err.message); }
}
window.dismissDraft = dismissDraft;

async function dismissAllDrafts() {
  const items = document.querySelectorAll('#drafts-list .alert-item');
  if (!items.length) return;
  const ids = Array.from(items).map(el => el.id.replace('draft-', ''));
  const results = await Promise.allSettled(ids.map(id =>
    db().collection('emailDrafts').doc(id).update({ dismissed: true })
  ));
  const failed = results.filter(r => r.status === 'rejected');
  if (failed.length) {
    console.error('dismissAllDrafts: some writes failed', failed);
    alert(`${failed.length} of ${ids.length} drafts could not be dismissed: ${failed[0].reason?.message}`);
    return;
  }
  items.forEach(el => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); });
  setTimeout(() => {
    const badge = document.getElementById('draft-count');
    if (badge) badge.textContent = '0';
    const section = document.getElementById('drafts-section');
    if (section) section.style.display = 'none';
  }, 350);
}
window.dismissAllDrafts = dismissAllDrafts;

export async function loadCalendarBookings() {
  const list = document.getElementById('calendar-list');
  if (list) list.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const snap = await db().collection('pendingMeetings')
      .orderBy('createdAt', 'desc')
      .limit(40)
      .get();
    const all = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(m => {
        const ts = m.createdAt?.toDate ? m.createdAt.toDate() : new Date(m.createdAt);
        return ts >= cutoff;
      });
    _renderMeetingRequests(all);
  } catch (err) {
    console.error('Failed to load meeting requests', err);
    const list2 = document.getElementById('calendar-list');
    if (list2) list2.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${err.message}</p>`;
  }
}

function _fmtMeetingTime(isoString) {
  try {
    return new Date(isoString).toLocaleString('en-US', {
      timeZone: ZONE,
      weekday: 'short', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit',
    });
  } catch { return isoString || '—'; }
}

function _renderMeetingRequests(meetings) {
  const section = document.getElementById('calendar-section');
  const list    = document.getElementById('calendar-list');
  const badge   = document.getElementById('calendar-count');
  if (!section || !list) return;

  if (!meetings.length) { section.style.display = 'none'; return; }
  section.style.display = '';

  const answered   = (m) => m.status === 'held' && !!m.reply;
  const active     = meetings.filter(m => m.status === 'pending' || m.status === 'conflict' || answered(m));
  const queued     = meetings.filter(m => m.status === 'superseded');
  const resolved   = meetings.filter(m => m.status === 'booked'  || m.status === 'declined');

  if (badge) badge.textContent = (active.length + queued.length) || '';

  const STATUS_CONF = {
    pending:    { icon: '📅', label: 'Pending',   color: 'var(--blue)',       bg: 'rgba(59,130,246,.1)'  },
    conflict:   { icon: '⚠️', label: 'Conflict',  color: 'var(--orange)',     bg: 'rgba(249,115,22,.1)'  },
    held:       { icon: '📅', label: 'Answered',  color: 'var(--green)',      bg: 'rgba(34,197,94,.1)'   },
    superseded: { icon: '🕐', label: 'Queued',    color: 'var(--text-muted)', bg: 'rgba(107,114,128,.1)' },
    booked:     { icon: '✅', label: 'Booked',    color: 'var(--green)',      bg: 'rgba(34,197,94,.1)'   },
    declined:   { icon: '🚫', label: 'Dismissed', color: 'var(--text-muted)', bg: 'transparent'          },
  };

  const renderRequest = (m) => {
    const cfg      = STATUS_CONF[m.status] ?? STATUS_CONF.declined;
    const isActive = m.status === 'pending' || m.status === 'conflict' || m.status === 'superseded' || answered(m);
    const isDone   = !isActive;
    const ts       = m.createdAt?.toDate ? m.createdAt.toDate() : new Date(m.createdAt);
    const age      = ts.toLocaleDateString('en-US', { timeZone: ZONE, month: 'short', day: 'numeric' });

    let slotsHtml = '';
    if (isActive && m.proposedSlots?.length) {
      const slotItems = m.proposedSlots.slice(0, 5).map((s, i) => answered(m) && !m.offeredSlots?.includes(s.start) ? '' :
        `<div style="display:flex;align-items:center;gap:8px;padding:3px 0">
           <span style="font-size:0.78rem;min-width:16px;font-weight:600;color:var(--text)">${i + 1}.</span>
           <span style="font-size:0.78rem;color:var(--text-muted);flex:1">${esc(s.label)}</span>
           <button data-slot-start="${esc(s.start)}" data-slot-end="${esc(s.end)}" onclick="bookMeetingSlotFromDashboard('${esc(m.id)}', ${i + 1}, this)"
             style="font-size:0.72rem;padding:2px 10px;border:1px solid var(--blue);border-radius:4px;background:transparent;cursor:pointer;color:var(--blue);white-space:nowrap;flex-shrink:0">
             Book
           </button>
         </div>`
      ).join('');
      const hint = m.status === 'conflict'
        ? `<div style="font-size:0.75rem;color:var(--orange);margin-bottom:6px">⚠️ No availability in requested window — showing alternatives</div>`
        : answered(m) ? `<div style="font-size:0.78rem;color:var(--text);margin-bottom:6px;white-space:pre-wrap">“${esc(m.reply.text)}”</div>` : '';
      slotsHtml = `
        <div style="margin-top:8px;padding:8px 10px;background:var(--bg-alt);border-radius:6px;border:1px solid var(--border)">
          ${hint}
          <div style="font-size:0.72rem;font-weight:600;color:var(--text-muted);letter-spacing:.06em;text-transform:uppercase;margin-bottom:6px">${answered(m) ? 'On hold' : 'Proposed slots'}</div>
          ${slotItems}
        </div>`;
    } else if (m.status === 'booked' && m.bookedAt) {
      slotsHtml = `<div style="margin-top:6px;font-size:0.8rem;color:var(--green)">✅ Booked: ${_fmtMeetingTime(m.bookedAt)}</div>`;
    }

    const dismissBtn = isActive
      ? `<button onclick="dismissMeetingRequest('${esc(m.id)}')"
           style="font-size:0.75rem;padding:3px 10px;border:1px solid var(--border);border-radius:4px;background:transparent;cursor:pointer;color:var(--text-muted)">
           Dismiss
         </button>`
      : '';

    return `
      <div class="alert-item" id="meeting-req-${esc(m.id)}" style="${isDone ? 'opacity:0.55' : ''}">
        <div style="font-size:18px;margin-top:3px;flex-shrink:0">${cfg.icon}</div>
        <div class="alert-body" style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="alert-subject" style="margin:0">${esc(m.fromName)}</span>
            <span style="font-size:0.72rem;font-weight:600;padding:1px 7px;border-radius:10px;background:${cfg.bg};color:${cfg.color}">${cfg.label}</span>
            <span style="font-size:0.75rem;color:var(--text-muted)">${age}</span>
          </div>
          <div style="font-size:0.82rem;color:var(--text-muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(m.subject)}">${esc(m.subject)}</div>
          <div style="margin-top:3px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <span style="font-size:0.75rem;color:var(--text-muted)">${esc(m.durationMinutes)}min</span>
            <span style="font-size:0.75rem;color:var(--text-muted)">·</span>
            <span style="font-size:0.75rem;color:var(--text-muted);font-style:italic">${esc(m.dateConstraints || 'flexible')}</span>
            <span style="font-size:0.75rem;color:var(--text-muted)">·</span>
            <span style="font-size:0.75rem;color:var(--text-muted)">${esc(m.fromEmail)}</span>
          </div>
          ${slotsHtml}
        </div>
        <div style="flex-shrink:0;display:flex;flex-direction:column;gap:6px;align-items:flex-end">
          ${dismissBtn}
        </div>
      </div>`;
  };

  const rows = [];
  if (active.length) {
    rows.push(`<div style="padding:4px 14px 8px;font-size:0.72rem;font-weight:600;color:var(--text-muted);letter-spacing:.08em;text-transform:uppercase">Active (in GChat)</div>`);
    active.forEach(m => rows.push(renderRequest(m)));
  }
  if (queued.length) {
    const hasAbove = active.length > 0;
    rows.push(`<div style="padding:${hasAbove ? '12px' : '4px'} 14px 8px;${hasAbove ? 'margin-top:8px;border-top:1px solid var(--border);' : ''}font-size:0.72rem;font-weight:600;color:var(--text-muted);letter-spacing:.08em;text-transform:uppercase">Queue (book from dashboard)</div>`);
    queued.forEach(m => rows.push(renderRequest(m)));
  }

  list.innerHTML = rows.join('');
}

window.dismissMeetingRequest = async function(id) {
  const row = document.getElementById(`meeting-req-${id}`);
  if (row) row.style.opacity = '0.4';
  try {
    await db().collection('pendingMeetings').doc(id).update({ status: 'declined' });
    if (row) {
      row.style.transition = 'opacity 0.3s';
      row.style.opacity = '0';
      setTimeout(() => { row.remove(); loadCalendarBookings(); }, 350);
    }
  } catch (err) {
    console.error('Failed to dismiss meeting request', err);
    if (row) row.style.opacity = '1';
    alert('Could not dismiss: ' + err.message);
  }
};

window.bookMeetingSlotFromDashboard = async function(meetingId, slotIndex, btn) {
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '…';
  btn.style.opacity = '0.6';

  const row = document.getElementById(`meeting-req-${meetingId}`);
  const allBtns = row ? row.querySelectorAll('button[onclick^="bookMeetingSlotFromDashboard"]') : [];
  allBtns.forEach(b => { b.disabled = true; b.style.opacity = '0.4'; });

  try {
    const result = await callable('bookMeetingSlot')({ meetingId, slotIndex, slotStart: btn.dataset.slotStart, slotEnd: btn.dataset.slotEnd });
    if (result.data.pending) {
      btn.textContent = result.data.needsReview ? 'Needs review — see alerts' : 'Approval saved — pending';
      btn.style.opacity = '1';
      setTimeout(() => loadCalendarBookings(), 5000);
      return;
    }
    const { title, start, calendarUrl } = result.data;

    const slotRow = btn.closest('div[style*="display:flex"]');
    if (slotRow) {
      const fmt = new Date(start).toLocaleString('en-US', {
        timeZone: ZONE,
        weekday: 'short', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit',
      });
      slotRow.innerHTML = `
        <span style="font-size:0.8rem;color:var(--green);font-weight:600">✅ Booked — ${fmt}${result.data.needsReview ? ' · follow-up needs review' : result.data.followUpPending ? ' · follow-up pending' : ''}</span>
        <a href="${esc(calendarUrl)}" target="_blank" rel="noopener noreferrer"
           style="font-size:0.72rem;padding:2px 10px;border:1px solid var(--green);border-radius:4px;color:var(--green);text-decoration:none;white-space:nowrap;flex-shrink:0">
          View calendar
        </a>`;
    }

    if (row) {
      row.style.transition = 'opacity 0.5s';
      row.style.opacity = '0.55';
    }
    setTimeout(() => loadCalendarBookings(), 1800);

  } catch (err) {
    console.error('bookMeetingSlotFromDashboard failed', err);
    btn.disabled = false;
    btn.textContent = originalText;
    btn.style.opacity = '1';
    allBtns.forEach(b => { b.disabled = false; b.style.opacity = '1'; });
    const slotsBlock = row?.querySelector('[style*="background:var(--bg-alt)"]');
    if (slotsBlock) {
      let errEl = slotsBlock.querySelector('.book-error');
      if (!errEl) {
        errEl = document.createElement('div');
        errEl.className = 'book-error';
        errEl.style.cssText = 'font-size:0.75rem;color:var(--red);margin-top:6px;padding-top:6px;border-top:1px solid var(--border)';
        slotsBlock.appendChild(errEl);
      }
      errEl.textContent = '⚠️ ' + (err.message || 'Booking failed — please try again.');
    } else {
      alert('Booking failed: ' + (err.message || 'Unknown error'));
    }
  }
};

export async function loadReminders() {
  try {
    const result = await callable('manageReminder')({ action: 'list' });
    renderReminders(result.data.reminders || []);
  } catch (err) {
    console.error('Failed to load reminders', err);
  }
}

function renderReminders(reminders) {
  const list = document.getElementById('reminders-list');
  if (!list) return;

  const byDueAsc  = (a, b) => (a.dueAt?._seconds ?? 0) - (b.dueAt?._seconds ?? 0);
  const byDueDesc = (a, b) => (b.dueAt?._seconds ?? 0) - (a.dueAt?._seconds ?? 0);
  const upcoming  = reminders.filter(r => !r.notified && !r.dismissed).sort(byDueAsc);
  const past      = reminders.filter(r => r.notified  && !r.dismissed).sort(byDueDesc);

  if (!upcoming.length && !past.length) {
    list.innerHTML = '<p class="empty-state">No upcoming reminders.</p>';
    return;
  }

  const renderRow = (r) => {
    const isPast = r.notified;
    return `
      <div class="alert-item" id="reminder-${r.id}" style="${isPast ? 'opacity:0.5' : ''}">
        <div style="font-size:20px;margin-top:2px">${isPast ? '✅' : '⏰'}</div>
        <div class="alert-body">
          <div class="alert-subject">${esc(r.message)}</div>
          <div class="alert-meta" style="margin-top:4px">
            <span style="font-size:0.8rem;color:var(--text-muted)">${isPast ? 'Delivered' : 'Due'}: ${fmtTimestamp(r.dueAt, true)}</span>
            ${r.source === 'alert' ? '<span class="badge badge-purple" style="margin-left:6px">from alert</span>' : ''}
          </div>
        </div>
        <div style="flex-shrink:0">
          <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;color:var(--red);border-color:rgba(230,101,80,0.3)" onclick="dismissReminder('${r.id}')">Dismiss</button>
        </div>
      </div>`;
  };

  list.innerHTML = [
    ...upcoming.map(renderRow),
    ...(past.length ? [`<div style="padding:${upcoming.length ? '12px' : '14px'} 0 8px;${upcoming.length ? 'margin-top:16px;border-top:1px solid var(--border);' : ''}font-size:0.72rem;font-weight:600;color:var(--text-muted);letter-spacing:.08em;text-transform:uppercase">Delivered</div>`] : []),
    ...past.map(renderRow),
  ].join('');
}

async function dismissReminder(id) {
  try {
    await callable('manageReminder')({ action: 'dismiss', reminder: { id } });
    const el = document.getElementById(`reminder-${id}`);
    if (el) { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }
  } catch (err) { console.error('Failed to dismiss reminder', err); }
}
window.dismissReminder = dismissReminder;

let _snoozeAlertId = null;

function openSnoozeModal(alertId, subject) {
  _snoozeAlertId = alertId;
  document.getElementById('snooze-alert-id').value      = alertId;
  document.getElementById('snooze-message').value       = `Follow up on alert: "${subject}"`;
  document.getElementById('snooze-subject').textContent = subject;
  document.getElementById('snooze-datetime').value      = '';
  document.getElementById('snooze-modal').style.display = 'flex';
}

function closeSnoozeModal() {
  document.getElementById('snooze-modal').style.display = 'none';
  _snoozeAlertId = null;
}

async function submitSnooze() {
  const msg = document.getElementById('snooze-message').value;
  const dt  = document.getElementById('snooze-datetime').value;
  const aid = document.getElementById('snooze-alert-id').value;
  if (!dt) { alert('Please select a time.'); return; }
  const dueDate = fromWallClock(dt.slice(0, 16));
  if (isNaN(dueDate.getTime())) { alert('Invalid date/time.'); return; }
  try {
    await callable('manageReminder')({ action: 'create', reminder: {
      message: msg,
      dueAt:   { _seconds: Math.floor(dueDate.getTime() / 1000) },
      alertId: aid || null,
    }});
    closeSnoozeModal();
    await loadReminders();
  } catch (err) { console.error('Failed to snooze', err); alert('Failed to set reminder.'); }
}

window.openSnoozeModal  = openSnoozeModal;
window.closeSnoozeModal = closeSnoozeModal;
window.submitSnooze     = submitSnooze;

function _isThisWorkWeek(date) {
  const day = wallClock(date).slice(0, 10);
  const { first, last } = workWeekOf(today(), store.workingDays);
  return day >= first && day <= last;
}

function renderActivity(classifications) {
  const list = document.getElementById('activity-list');

  const classEvents = classifications.map(c => ({
    ...c, _type: 'classification',
    _ts: emailSentDate(c, true),
  }));
  const bookingEvents = _allBookings.map(m => ({
    ...m, _type: 'booking', action: 'booking',
    _ts: m.createdAt?.toDate ? m.createdAt.toDate() : new Date(m.createdAt ?? 0),
  }));
  const allEvents = [...classEvents, ...bookingEvents]
    .sort((a, b) => b._ts - a._ts);

  let filtered;
  if (!_activityActionFilter) {
    filtered = allEvents;
  } else if (_activityActionFilter === 'booking') {
    filtered = allEvents.filter(e => e._type === 'booking');
  } else {
    filtered = allEvents.filter(e => e._type === 'classification' && e.action === _activityActionFilter);
  }

  if (!filtered.length) {
    list.innerHTML = allEvents.length > 0
      ? '<p class="empty-state">No activity matching current filter.</p>'
      : '<p class="empty-state">No activity yet. Rupert is waiting for emails.</p>';
    document.getElementById('clear-alerts-btn').style.display = 'none';
    return;
  }

  const rows = [];
  let dividerInserted = false;
  filtered.forEach(e => {
    const thisWeek = _isThisWorkWeek(e._ts);
    if (!thisWeek && !dividerInserted) {
      dividerInserted = true;
      rows.push(`<div class="week-divider"><span class="week-divider-label">Earlier</span><span class="week-divider-line"></span></div>`);
    }

    if (e._type === 'booking') {
      const dateStr = e._ts.toLocaleDateString('en-US', { timeZone: ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const bookedFmt = e.bookedAt
        ? new Date(e.bookedAt).toLocaleDateString('en-US', { timeZone: ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        : '';
      rows.push(`
        <div class="activity-item${thisWeek ? ' activity-item--this-week' : ''}" id="activity-booking-${e.id}">
          <div class="activity-icon icon-created">📅</div>
          <div class="activity-body">
            <div class="activity-subject">${esc(e.subject ?? '(no subject)')}</div>
            <div class="activity-meta">
              <span>${esc(e.fromEmail ?? e.fromName ?? '')}</span>
              <span>·</span><span>${esc(dateStr)}</span>
              ${bookedFmt ? `<span>·</span><span>${esc(bookedFmt)}</span>` : ''}
            </div>
          </div>
          <div class="activity-right">
            <span class="label-chip" style="background:var(--green-bg);color:var(--green-fg)">booked</span>
            ${e.calendarUrl ? `<a href="${esc(e.calendarUrl)}" target="_blank" class="btn-task-link">↗ Calendar</a>` : ''}
          </div>
        </div>`);
    } else {
      const icon      = e.action === 'create' ? '✅' : e.action === 'edit' ? '✏️' : '⚠️';
      const iconClass = `icon-${e.action === 'create' ? 'created' : e.action === 'edit' ? 'edited' : 'alert'}`;
      const taskLink  = e.taskUrl
        ? `<a href="${e.taskUrl}" target="_blank" class="btn-task-link">↗ ClickUp</a>`
        : `<button class="btn-create-ticket" data-id="${e.id}" data-subject="${esc(e.subject)}">＋ Create Ticket</button>`;
      rows.push(`
        <div class="activity-item${thisWeek ? ' activity-item--this-week' : ''}" id="activity-${e.id}">
          <div class="activity-icon ${iconClass}">${icon}</div>
          <div class="activity-body">
            <div class="activity-subject">${esc(e.subject)}</div>
            <div class="activity-meta">
              ${brandChip(e.brand)}
              <span>${listLabel(e.list)}</span>
              <span>·</span><span>${esc(e.fromEmail)}</span>
              <span>·</span><span>${emailSentDate(e)}</span>
            </div>
            <div class="activity-reasoning">${esc(e.reasoning)}</div>
          </div>
          <div class="activity-right">
            <span class="label-chip label-${e.label}">${e.label === 'edited' ? 'updated' : e.label}</span>
            <span class="confidence-chip">${e.confidence}</span>
            ${taskLink}
          </div>
        </div>`);
    }
  });

  list.innerHTML = rows.join('');
  document.getElementById('clear-alerts-btn').style.display =
    filtered.some(e => e._type === 'classification' && e.action === 'alert') ? '' : 'none';
}

let _modalClassificationId = null;

function openTicketModal(classificationId, subject) {
  _modalClassificationId = classificationId;
  document.getElementById('modal-subject').textContent    = subject;
  document.getElementById('modal-list').value             = '';
  document.getElementById('modal-guidance').value         = '';
  document.getElementById('modal-result').style.display   = 'none';
  document.getElementById('modal-result').innerHTML       = '';
  document.getElementById('modal-submit').disabled        = false;
  document.getElementById('modal-submit').textContent     = 'Generate & Create Ticket';
  document.getElementById('ticket-modal').style.display   = 'flex';
}

function closeTicketModal() {
  document.getElementById('ticket-modal').style.display = 'none';
  _modalClassificationId = null;
}

async function submitTicketModal() {
  const list      = document.getElementById('modal-list').value;
  const guidance  = document.getElementById('modal-guidance').value.trim();
  const submitBtn = document.getElementById('modal-submit');
  const resultEl  = document.getElementById('modal-result');
  if (!list) {
    resultEl.className = 'modal-result-error';
    resultEl.textContent = 'Please select a ClickUp list.';
    resultEl.style.display = 'block'; return;
  }
  submitBtn.disabled = true;
  submitBtn.textContent = 'Claude is generating task…';
  resultEl.style.display = 'none';
  try {
    const result = await callable('createTicket')({
      classificationId: _modalClassificationId,
      list,
      guidance: guidance || undefined,
    });
    const { taskUrl, taskTitle } = result.data;
    resultEl.className = 'modal-result-success';
    resultEl.innerHTML = `✅ Ticket created: <strong>${esc(taskTitle)}</strong><br><a href="${taskUrl}" target="_blank">↗ Open in ClickUp</a>`;
    resultEl.style.display = 'block';
    submitBtn.textContent = 'Created!';
    setTimeout(loadDashboard, 1500);
    setTimeout(closeTicketModal, 4000);
  } catch (err) {
    resultEl.className = 'modal-result-error';
    resultEl.textContent = `Error: ${err.message || 'Failed to create ticket. Please try again.'}`;
    resultEl.style.display = 'block';
    submitBtn.disabled = false;
    submitBtn.textContent = 'Generate & Create Ticket';
  }
}

window.openTicketModal   = openTicketModal;
window.closeTicketModal  = closeTicketModal;
window.submitTicketModal = submitTicketModal;

export function renderDynamicFilters() {
  const container = document.getElementById('alert-brand-filters-dynamic');
  if (container) {
    container.innerHTML = store.brands.map(b =>
      `<button class="filter-btn" data-filter="brand" data-value="${esc(b.id)}">${esc(b.displayName)}</button>`
    ).join('');
  }
}

export function populateListDropdown() {
  const select = document.getElementById('modal-list');
  if (!select) return;
  const placeholder = select.options[0];
  select.innerHTML = '';
  select.appendChild(placeholder);
  store.brands.forEach(brand => {
    const brandLists = store.lists.filter(l => l.brandId === brand.id);
    if (!brandLists.length) return;
    const group = document.createElement('optgroup');
    group.label = brand.displayName;
    brandLists.forEach(l => {
      const opt = document.createElement('option');
      opt.value = l.id; opt.textContent = l.displayName;
      group.appendChild(opt);
    });
    select.appendChild(group);
  });
}

