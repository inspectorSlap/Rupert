import { esc, listLabel } from './utils.js';
import { ZONE }           from './clock.js';

let _allTraces       = [];
let _traceTypeFilter = '';
const _traceCache    = new Map();

const db = () => firebase.firestore();

document.getElementById('trace-filters').addEventListener('click', (e) => {
  const btn = e.target.closest('.filter-btn');
  if (!btn) return;
  document.querySelectorAll('#trace-filters .filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  _traceTypeFilter = btn.dataset.value;
  loadTraces();
});

document.getElementById('trace-refresh-btn').addEventListener('click', loadTraces);

window.toggleTrace = function (article, event) {
  if (event.target.closest('a, button, details, summary')) return;
  article.classList.toggle('open');
};

window.copyTraceJson = function (id) {
  const data = _traceCache.get(id);
  if (!data) return;
  navigator.clipboard.writeText(JSON.stringify(data, null, 2)).catch(() => {});
};

async function loadTraces() {
  const listEl = document.getElementById('trace-list');
  listEl.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    let query = db().collection('traces').orderBy('timestamp', 'desc');
    if (_traceTypeFilter) query = query.where('type', '==', _traceTypeFilter);
    const snap = await query.limit(100).get();
    _allTraces = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderTraces();
  } catch (err) {
    listEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${esc(err.message)}</p>`;
  }
}

const TYPE_CFG = {
  classification:    { cls: 'classify',   label: 'Classify'   },
  calendar_booking:  { cls: 'book',       label: 'Booking'    },
  ticket_generation: { cls: 'manual',     label: 'Manual'     },
  transcript:        { cls: 'transcript', label: 'Transcript' },
};

function renderTraces() {
  const listEl   = document.getElementById('trace-list');
  const filtered = _traceTypeFilter
    ? _allTraces.filter(t => t.type === _traceTypeFilter)
    : _allTraces;

  if (!filtered.length) {
    listEl.innerHTML = '<p class="empty-state">No traces yet. They appear here after Rupert processes an email or creates a ticket.</p>';
    return;
  }

  listEl.innerHTML = filtered.map(t => {
    _traceCache.set(t.id, t);

    const ts      = t.timestamp?.toDate ? t.timestamp.toDate() : new Date(t.timestamp);
    const timeStr = ts.toLocaleDateString('en-US', { timeZone: ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const cfg     = TYPE_CFG[t.type] ?? { cls: 'manual', label: t.type ?? '—' };
    const tokens  = `${(t.inputTokens  || 0).toLocaleString()} → ${(t.outputTokens || 0).toLocaleString()} tokens`;
    const latency = t.latencyMs ? `${(t.latencyMs / 1000).toFixed(1)}s` : '—';

    let summaryTitle  = '';
    let summaryDetail = '';
    if (t.type === 'calendar_booking') {
      summaryTitle  = t.eventTitle ?? '(untitled event)';
      summaryDetail = [(t.attendees ?? []).join(', '), timeStr].filter(Boolean).join(' · ');
    } else if (t.type === 'transcript') {
      const mode  = t.transcriptMode ?? 'generic';
      const count = t.totalExtracted != null ? `${t.totalExtracted} extracted` : '';
      summaryTitle  = `Transcript (${mode})`;
      summaryDetail = [count, timeStr].filter(Boolean).join(' · ');
    } else {
      summaryTitle  = t.subject ?? '(no subject)';
      const meta = t.type === 'ticket_generation'
        ? [t.list ? listLabel(t.list) : '', t.guidance ? `"${t.guidance}"` : ''].filter(Boolean).join(' · ')
        : '';
      summaryDetail = [t.fromEmail ?? '', meta, timeStr].filter(Boolean).join(' · ');
    }

    const sections = _buildSections(t);
    const sectionsHtml = sections.map(({ label, rows }) => `
      <div class="detail-section">
        <div class="detail-label">${esc(label)}</div>
        ${rows.map(([k, v]) => `
          <div class="detail-kv">
            <span class="k">${esc(k)}</span>
            <span class="v${k === 'Reasoning' || k === 'Request' ? ' quote' : ''}">${_isHtml(v) ? v : esc(String(v))}</span>
          </div>`).join('')}
      </div>`).join('');

    const rawHtml = (t.rawResponse || t.prompt) ? `
      <div class="detail-section">
        <details>
          <summary style="cursor:pointer;font-size:11px;color:var(--text-muted);user-select:none">Raw prompt &amp; response</summary>
          ${t.prompt ? `<pre style="margin-top:8px;font-size:10.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:240px;overflow-y:auto;padding:10px 12px;background:var(--surface-sunk);border-radius:4px;color:var(--text-muted)">${esc(t.prompt)}</pre>` : ''}
          ${t.rawResponse ? `<pre style="margin-top:6px;font-size:10.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:300px;overflow-y:auto;padding:10px 12px;background:var(--surface-sunk);border-radius:4px">${esc(t.rawResponse)}</pre>` : ''}
        </details>
      </div>` : '';

    const footerHtml = `
      <div class="detail-meta">
        <span>${esc(t.modelUsed || t.model || '—')}</span>
        <span class="bullet">·</span>
        <span>${tokens}</span>
        <span class="bullet">·</span>
        <span>${latency}</span>
        <div class="detail-actions">
          <button class="mini-link" onclick="copyTraceJson('${esc(t.id)}')">Copy JSON</button>
        </div>
      </div>`;

    return `
      <article class="trace" data-type="${esc(t.type)}" onclick="toggleTrace(this, event)">
        <div class="trace-header">
          <span class="trace-tag ${cfg.cls}">${cfg.label}</span>
          <div class="trace-title-stack">
            <div class="trace-title">${esc(summaryTitle)}</div>
            <div class="trace-meta">${esc(summaryDetail)}</div>
          </div>
          <div class="trace-status">
            <span class="trace-time">${timeStr}</span>
          </div>
          <span class="trace-chevron">›</span>
        </div>
        <div class="trace-detail">
          ${sectionsHtml}
          ${rawHtml}
          ${footerHtml}
        </div>
      </article>`;
  }).join('');
}

function _buildSections(t) {
  const sections = [];
  try {
    const r = typeof t.result === 'string' ? JSON.parse(t.result) : (t.result ?? {});

    if (t.type === 'classification') {
      sections.push({ label: 'Input', rows: [
        ['From',    t.fromEmail ?? '—'],
        ['Subject', t.subject   ?? '—'],
      ]});

      const mtg = r.meetingRequest;
      sections.push({ label: 'Claude output', rows: [
        ['Action',     r.action     ?? '—'],
        ['Label',      r.label      ?? '—'],
        r.list ? ['List', listLabel(r.list)] : null,
        ['Confidence', r.confidence ?? '—'],
        ['Reasoning',  r.reasoning  ?? '—'],
        mtg ? ['Meeting req', `${mtg.durationMinutes ?? '?'}min · ${esc(mtg.dateConstraints ?? '')}${mtg.notes ? ' · ' + esc(mtg.notes) : ''}`] : null,
      ].filter(Boolean)});

    } else if (t.type === 'calendar_booking') {
      const req = t.triggerQuestion ?? '';
      if (req) sections.push({ label: 'Request', rows: [['Request', req]] });

      const calUrl    = t.calendarUrl   ?? r.calendarUrl   ?? '';
      const ticketUrl = t.ticketTaskUrl ?? r.ticketTaskUrl ?? '';
      sections.push({ label: 'Result', rows: [
        ['Event',      t.eventTitle ?? r.eventTitle ?? '—'],
        ['Start',      t.eventStart ?? r.eventStart ?? '—'],
        ['End',        t.eventEnd   ?? r.eventEnd   ?? '—'],
        ['Attendees',  (t.attendees ?? r.attendees ?? []).join(', ') || '—'],
        ['Tool chain', (t.toolCallSequence ?? r.toolCallSequence ?? []).join(' → ') || '—'],
        calUrl    ? ['Calendar', `<a href="${esc(calUrl)}" target="_blank" class="mini-link" style="font-size:11.5px">View event ↗</a>`] : null,
        ticketUrl ? ['ClickUp',  `<a href="${esc(ticketUrl)}" target="_blank" class="mini-link" style="font-size:11.5px">Open task ↗</a>`]  : null,
      ].filter(Boolean)});

    } else if (t.type === 'transcript') {
      const chars = t.transcriptLength ? `${(t.transcriptLength / 1000).toFixed(1)}k chars` : '—';
      const reflected = t.reflectionEnabled
        ? `yes — ${t.reflectionItemCount ?? '?'} items`
        : 'off';
      sections.push({ label: 'Analysis', rows: [
        ['Mode',        t.transcriptMode ?? '—'],
        ['Length',      chars],
        ['Extracted',   String(t.totalExtracted ?? '—')],
        ['Recommended', String(r.recommended ?? '—')],
        ['Near-miss',   String(r.nearMiss    ?? '—')],
        ['Reflection',  reflected],
      ]});

    } else {
      sections.push({ label: 'Input', rows: [
        ['From',    t.fromEmail ?? '—'],
        ['Subject', t.subject   ?? '—'],
        t.list     ? ['List',     listLabel(t.list)] : null,
        t.guidance ? ['Guidance', t.guidance]        : null,
      ].filter(Boolean)});

      sections.push({ label: 'Claude output', rows: [
        ['Title',    r.title    ?? '—'],
        ['Priority', r.priority ?? '—'],
        ['Tags',     (r.tags || []).join(', ') || '—'],
      ]});
    }
  } catch (_) {
    sections.push({ label: 'Raw result', rows: [['Data', String(t.result ?? '')]] });
  }
  return sections;
}

function _isHtml(v) {
  return typeof v === 'string' && (v.startsWith('<a ') || v.startsWith('<span'));
}

window.loadBrainTab = function () {
  if (_allTraces.length === 0) loadTraces();
};
