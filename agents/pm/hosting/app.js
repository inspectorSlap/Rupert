import { store }                                                    from './modules/store.js';
import { ZONE }                                                     from './modules/clock.js';
import { renderDynamicFilters, populateListDropdown,
         loadDashboard, loadReminders, loadDrafts,
         loadCalendarBookings }                                      from './modules/dashboard.js';
import { loadDigest }                                               from './modules/digest.js';
import './modules/chat.js';
import './modules/config.js';
import './modules/statuses.js';
import './modules/brain.js';
import './modules/attention.js';
import './modules/pipeline.js';

const FIREBASE_CONFIG = {
  apiKey:     '{{deployment.web.apiKey}}',
  authDomain: '{{deployment.web.authDomain}}',
  projectId:  '{{deployment.web.projectId}}',
  appId:      '{{deployment.web.appId}}',
};

firebase.initializeApp(FIREBASE_CONFIG);
const auth = firebase.auth();
const db   = firebase.firestore();

async function loadConfig() {
  try {
    const [brandSnap, listSnap] = await Promise.all([
      db.collection('brands').orderBy('sortOrder').get(),
      db.collection('clickupLists').orderBy('sortOrder').get(),
    ]);
    store.brands = brandSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    store.lists  = listSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderDynamicFilters();
    populateListDropdown();
    window._transcriptConfigReady?.(store.brands, store.lists);
  } catch (err) {
    console.warn('Could not load brands/lists config', err);
  }
}
window.loadConfig = loadConfig;

/** The dashboard starts with the profile's working days, and draws again if other ones were saved. */
async function loadWorkingDays() {
  try {
    const { data } = await firebase.functions().httpsCallable('managePreferences')({ action: 'getSchedule' });
    if (data.prefs.workingDays.join() === store.workingDays.join()) return;
    store.workingDays = data.prefs.workingDays;
    loadDashboard();
  } catch (err) {
    console.warn('Could not load the working days', err);
  }
}

auth.onAuthStateChanged((user) => {
  if (user) {
    document.getElementById('signin-screen').style.display = 'none';
    loadConfig();
    loadWorkingDays();
    loadDashboard();
    loadReminders();
    loadDrafts();
    loadCalendarBookings();
    loadDigest();
    if (typeof window.route === 'function') window.route();
  } else {
    document.getElementById('signin-screen').style.display = 'flex';
  }
});

const GOOGLE_BTN_HTML = `<svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg" style="margin-right:8px;vertical-align:middle"><path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" fill="#4285F4"/><path d="M9 18c2.43 0 4.467-.806 5.956-2.184l-2.908-2.259c-.806.54-1.837.859-3.048.859-2.344 0-4.328-1.584-5.036-3.711H.957v2.332C2.438 15.983 5.482 18 9 18z" fill="#34A853"/><path d="M3.964 10.705A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.705V4.963H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.037l3.007-2.332z" fill="#FBBC05"/><path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0 5.482 0 2.438 2.017.957 4.963L3.964 6.295C4.672 4.169 6.656 3.58 9 3.58z" fill="#EA4335"/></svg>Sign in with Google`;

document.getElementById('google-signin-btn').addEventListener('click', async () => {
  const btn   = document.getElementById('google-signin-btn');
  const errEl = document.getElementById('signin-error');
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  errEl.style.display = 'none';
  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ hd: '{{organization.domain}}' });
    const result = await auth.signInWithPopup(provider);
    if (!result.user) throw new Error('Sign-in did not return a user.');
  } catch (err) {
    btn.disabled = false;
    btn.innerHTML = GOOGLE_BTN_HTML;
    errEl.textContent = err.message || 'Sign-in failed. Please try again.';
    errEl.style.display = 'block';
  }
});

let _autoRefreshTimer = null;
function startAutoRefresh() {
  if (_autoRefreshTimer) clearInterval(_autoRefreshTimer);
  _autoRefreshTimer = setInterval(() => {
    if (!document.hidden) {
      loadDashboard(); loadReminders(); loadDrafts(); loadCalendarBookings(); loadDigest();
    }
  }, 60000);
}

document.getElementById('global-refresh-btn').addEventListener('click', () => {
  loadDashboard(); loadReminders(); loadDrafts(); loadCalendarBookings(); loadDigest();
});

startAutoRefresh();

(function () {
  function todayStr() {
    return new Date().toISOString().slice(0, 10);
  }

  function addDaysToDate(dateStr, n) {
    const d = new Date(dateStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function formatDisplayDate(dateStr) {
    try {
      const d = new Date(dateStr + 'T12:00:00Z');
      return d.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
    } catch { return dateStr; }
  }

  const ACTION_TYPE_LABELS = {
    'ticket-closed':                       'Ticket closed',
    'ticket-commented':                    'Comment added',
    'ticket-description-updated':          'Description updated',
    'draft-cancelled':                     'Draft cancelled',
    'draft-regenerated':                   'Draft regenerated',
    'pending-condition-set':               'Condition set',
    'pending-condition-default-triggered': 'Condition triggered',
  };

  function esc(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderActionRow(action) {
    const typeLabel = ACTION_TYPE_LABELS[action.type] ?? action.type;
    const ts = action.timestamp
      ? new Date((action.timestamp.seconds ?? action.timestamp._seconds)
          ? (action.timestamp.seconds ?? action.timestamp._seconds) * 1000
          : action.timestamp).toLocaleTimeString('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' })
      : '';
    const ticketLink = action.ticketLink
      ? `<a href="${esc(action.ticketLink)}" target="_blank" class="task-link">${esc(action.ticketId ?? 'View ticket')}</a>`
      : (action.ticketId ? `<span class="mono">${esc(action.ticketId)}</span>` : '');
    const reasoning = action.reasoning
      ? `<details class="reasoning-expander"><summary>Reasoning</summary><p class="reasoning-text">${esc(action.reasoning)}</p></details>`
      : '';
    return `
      <div class="digest-action-row">
        <div class="action-meta">
          <span class="action-type-chip">${esc(typeLabel)}</span>
          ${ticketLink}
          <span class="action-time">${esc(ts)}</span>
        </div>
        <div class="action-summary">${esc(action.summary)}</div>
        ${reasoning}
      </div>`;
  }

  async function loadDateDigest(dateStr) {
    const bodyEl = document.getElementById('pm-digest-body');
    if (!bodyEl) return;
    bodyEl.innerHTML = '<p class="empty-state">Loading…</p>';

    try {
      const snap = await db.collection('dailyDigests').doc(dateStr).get();
      const digest = snap.exists ? snap.data() : null;

      if (!digest || !digest.actions || digest.actions.length === 0) {
        bodyEl.innerHTML = `<p class="empty-state">No actions recorded for ${esc(formatDisplayDate(dateStr))}.</p>`;
        return;
      }

      const statusChip = digest.status === 'acknowledged'
        ? `<span class="chip green" style="font-size:11px">Reviewed</span>`
        : `<span class="chip amber" style="font-size:11px">${digest.actions.length} action${digest.actions.length !== 1 ? 's' : ''}</span>`;

      const ackBtn = digest.status !== 'acknowledged'
        ? `<button class="btn btn-primary" style="padding:5px 14px;font-size:12px"
             onclick="window._pmDigestAck('${esc(dateStr)}')">Mark reviewed</button>`
        : '';

      bodyEl.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px">
          ${statusChip}
          ${ackBtn}
        </div>
        <div>${digest.actions.map(renderActionRow).join('')}</div>`;
    } catch (err) {
      console.error('pm-digest: loadDateDigest failed', err);
      bodyEl.innerHTML = '<p class="empty-state">Failed to load digest. Check console for details.</p>';
    }
  }

  function buildDateBar(selectedDate) {
    const barEl = document.getElementById('pm-digest-date-bar');
    if (!barEl) return;
    const today = todayStr();
    const dates = [];
    for (let i = 0; i < 7; i++) {
      dates.push(addDaysToDate(today, -i));
    }
    barEl.innerHTML = dates.map(d => {
      const label = d === today ? 'Today' : formatDisplayDate(d);
      const active = d === selectedDate ? 'style="opacity:1;font-weight:600"' : 'style="opacity:0.6"';
      return `<button class="btn btn-ghost" ${active}
                onclick="window._pmDigestNav('${esc(d)}')">${esc(label)}</button>`;
    }).join('');
  }

  let _activeDate = todayStr();

  window._pmDigestNav = function (dateStr) {
    _activeDate = dateStr;
    buildDateBar(_activeDate);
    loadDateDigest(_activeDate);
  };

  window._pmDigestAck = async function (dateStr) {
    try {
      const fn = firebase.functions().httpsCallable('manageDigest');
      await fn({ action: 'acknowledge', date: dateStr });
      loadDateDigest(dateStr);
    } catch (err) {
      console.error('pm-digest: acknowledge failed', err);
    }
  };

  window.loadPmDigestTab = function () {
    _activeDate = todayStr();
    buildDateBar(_activeDate);
    loadDateDigest(_activeDate);

    if (typeof window.loadPmQualityTab === 'function') window.loadPmQualityTab();
  };

}());

(function () {
  const QUALITY_LABELS = {
    'draft-heavy-edit': 'HEAVY EDIT',
    'clickup-fp':       'FALSE POSITIVE',
    'clickup-fn':       'FALSE NEGATIVE',
  };

  const QUALITY_STYLES = {
    'draft-heavy-edit': 'background:rgba(248,113,113,0.12);color:var(--red);border-color:rgba(248,113,113,0.25)',
    'clickup-fp':       'background:var(--amber-bg);color:var(--amber);border-color:rgba(245,158,11,0.25)',
    'clickup-fn':       'background:var(--accent-soft-bg);color:var(--accent-soft-fg);border-color:rgba(212,55,122,0.25)',
  };

  const SEVERITY_COLORS = {
    high:   'var(--red)',
    medium: 'var(--amber-base, #F59E0B)',
    low:    'var(--text-muted)',
  };

  function esc(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  let _failures = [];
  let _filter   = 'all';

  async function loadQualityFailures() {
    const listEl = document.getElementById('pm-quality-list');
    if (!listEl) return;

    listEl.innerHTML = '<p class="empty-state">Loading…</p>';
    try {
      const fn = firebase.functions().httpsCallable('manageQualityFailure');

      const [listResult, statsResult] = await Promise.allSettled([
        fn({ action: 'list' }),
        fn({ action: 'stats' }),
      ]);

      _failures = listResult.status === 'fulfilled' ? (listResult.value.data.failures ?? []) : [];
      _filter   = 'all';

      const stats = statsResult.status === 'fulfilled' ? (statsResult.value.data.stats ?? []) : [];
      renderCorpusStats(stats);
      renderQualityList();
    } catch (err) {
      console.error('pm-quality: load failed', err);
      listEl.innerHTML = '<p class="empty-state">Failed to load quality signals.</p>';
    }
  }

  function renderCorpusStats(stats) {
    const el = document.getElementById('pm-corpus-stats');
    if (!el) return;
    stats = stats || [];

    const BQ_THRESHOLD = 50;
    const anyReady     = stats.some(s => s.bigQueryReady);

    const totalEdited = stats.reduce((n, s) => n + (s.editedPairs || 0), 0);
    const totalPairs  = stats.reduce((n, s) => n + (s.totalPairs  || 0), 0);
    const brandCount  = stats.filter(s => s.totalPairs > 0).length;

    const headline = `
      <div style="display:flex;align-items:baseline;gap:10px;margin-bottom:4px">
        <span style="font-size:28px;font-weight:500;color:var(--accent);line-height:1">${totalEdited}</span>
        <span style="font-size:13px;color:var(--text-muted)">draft rewrites ingested</span>
      </div>
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:12px">
        ${totalPairs} total drafts learned${brandCount ? ` · ${brandCount} client${brandCount === 1 ? '' : 's'}` : ''}
      </div>`;

    const rows = stats
      .filter(s => s.totalPairs > 0)
      .map(s => {
        const pct      = Math.min(100, Math.round((s.totalPairs / BQ_THRESHOLD) * 100));
        const barColor = s.bigQueryReady ? 'var(--green)' : 'var(--accent)';
        const readyTag = s.bigQueryReady
          ? `<span class="chip green" style="font-size:10px;padding:1px 7px;margin-left:6px">BQ ready</span>`
          : '';
        return `
          <div style="display:flex;align-items:center;gap:10px;padding:5px 0;border-bottom:0.5px solid var(--border)">
            <span style="font-size:12px;font-weight:500;min-width:90px">${esc(s.brandId)}</span>
            <div style="flex:1;height:4px;background:var(--surface-sunk);border-radius:2px;overflow:hidden">
              <div style="width:${pct}%;height:100%;background:${barColor};border-radius:2px;transition:width 0.4s"></div>
            </div>
            <span style="font-size:11px;color:var(--text-muted);min-width:70px;text-align:right">
              ${s.editedPairs} rewrites / ${s.totalPairs}
            </span>
            ${readyTag}
          </div>`;
      }).join('');

    const bqNote = anyReady
      ? `<div style="margin-top:10px;font-size:12px;color:var(--green)">
           ● A client has crossed ${BQ_THRESHOLD} pairs — eligible for BigQuery semantic search.
         </div>`
      : '';

    el.innerHTML =
      `<div style="margin-bottom:8px;font-size:11px;font-weight:500;color:var(--text-muted);letter-spacing:0.03em">VOICE TRAINING</div>` +
      headline +
      (rows || `<div style="font-size:12px;color:var(--text-muted)">No rewrites ingested yet — edit a Rupert draft and send it.</div>`) +
      bqNote;
  }

  function renderQualityList() {
    const listEl  = document.getElementById('pm-quality-list');
    const countEl = document.getElementById('pm-quality-count');
    if (!listEl) return;

    if (countEl) {
      if (_failures.length > 0) {
        countEl.textContent = `${_failures.length} open`;
        countEl.style.display = 'inline';
      } else {
        countEl.style.display = 'none';
      }
    }

    document.querySelectorAll('.pm-qf-chip').forEach(el => {
      const active = el.dataset.qfType === _filter;
      el.style.opacity    = active ? '1'   : '0.5';
      el.style.fontWeight = active ? '600' : '400';
    });

    const visible = _filter === 'all'
      ? _failures
      : _failures.filter(f => f.type === _filter);

    if (!visible.length) {
      listEl.innerHTML = `<p class="empty-state">${
        _failures.length ? 'No issues match this filter.' : 'No open quality signals — all clear.'
      }</p>`;
      return;
    }

    listEl.innerHTML = visible.map(renderFailureRow).join('');
  }

  function renderFailureRow(f) {
    const label    = QUALITY_LABELS[f.type] ?? f.type.toUpperCase();
    const style    = QUALITY_STYLES[f.type] ?? '';
    const sevColor = SEVERITY_COLORS[f.severity] ?? 'var(--text-muted)';

    const secs = f.detectedAt?._seconds ?? f.detectedAt?.seconds;
    const ts   = secs
      ? new Date(secs * 1000).toLocaleDateString('en-US', {
          timeZone: ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
        })
      : '';

    const subject  = f.subject
      ? `<div class="action-summary" style="margin:5px 0 3px">${esc(f.subject)}</div>`
      : '';

    const taskLink = f.taskId
      ? ` <a href="https://app.clickup.com/t/${esc(f.taskId)}" target="_blank" class="task-link">${esc(f.taskId)}</a>`
      : '';

    return `
      <div class="digest-action-row" id="qf-row-${esc(f.id)}">
        <div class="action-meta">
          <span class="action-type-chip" style="${style}">${esc(label)}</span>
          <span style="font-size:11px;color:${sevColor};font-weight:500">● ${esc(f.severity)}</span>
          ${taskLink}
          <span class="action-time">${esc(ts)}</span>
          <button class="btn btn-ghost" style="padding:2px 10px;font-size:11px;margin-left:6px"
                  onclick="window._pmQfDismiss('${esc(f.id)}')">Dismiss</button>
        </div>
        ${subject}
        <div style="font-size:12px;color:var(--text-muted);line-height:1.5;margin-top:2px">${esc(f.evidence)}</div>
      </div>`;
  }

  window._pmQfFilter = function (type) {
    _filter = type;
    renderQualityList();
  };

  window._pmQfDismiss = async function (id) {
    const row = document.getElementById(`qf-row-${id}`);
    if (row) row.style.opacity = '0.35';
    try {
      const fn = firebase.functions().httpsCallable('manageQualityFailure');
      await fn({ action: 'dismiss', id });
      _failures = _failures.filter(f => f.id !== id);
      renderQualityList();
    } catch (err) {
      console.error('pm-quality: dismiss failed', err);
      if (row) row.style.opacity = '1';
    }
  };

  window.loadPmQualityTab = loadQualityFailures;
}());
