import { esc, fmtTimestamp, brandChip } from './utils.js';

const callable = (name) => firebase.functions().httpsCallable(name);
const db = () => firebase.firestore();

const EVENT_TONE = {
  'email-in': 'in', 'client-replied': 'in',
  'ticket-created': 'task', 'ticket-closed': 'task',
  'draft': 'draft',
  'sent': 'good', 'sent-edited': 'good',
  'own-reply': 'own', 'not-sent': 'off', 'superseded': 'off',
};
const CUTS = [
  ['draftType', 'Draft type'], ['client', 'Client'], ['clientDomain', 'Client domain'],
  ['list', 'List'], ['brand', 'Brand'], ['urgency', 'Urgency'],
];

let view = null;
let cut = 'draftType';

window.loadPipeline = async function () {
  const body = document.getElementById('pipeline-body');
  if (!body) return;
  if (!view) body.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const [res, queued] = await Promise.all([callable('managePipeline')({ action: 'view' }), loadQueued()]);
    view = { ...res.data, queued };
    render();
  } catch (err) {
    console.error('loadPipeline failed', err);
    body.innerHTML = `<p class="empty-state" style="color:var(--red)">Couldn't load the pipeline. ${esc(err?.message ?? '')}</p>`;
  }
};

async function loadQueued() {
  try {
    const snap = await db().collection('emailDrafts').where('dismissed', '==', false).orderBy('createdAt', 'desc').limit(60).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(d => ['scheduled', 'sending', 'held'].includes(d.delivery));
  } catch (err) {
    console.error('pipeline: queued sends failed to load', err);
    return [];
  }
}

window._pmPipelineDismiss = async function (key) {
  const ticket = view?.tickets.find(t => t.key === key);
  if (!ticket?.openDrafts.length) return;
  const count = ticket.openDrafts.length;
  if (!confirm(`Close ${count === 1 ? 'this draft' : `these ${count} drafts`} as not sent? The Gmail draft is left alone.`)) return;
  try {
    await Promise.all(ticket.openDrafts.map(d => db().collection('emailDrafts').doc(d.id).update({ dismissed: true })));
    await window.loadPipeline();
  } catch (err) {
    console.error('pipeline: dismiss failed', err);
    alert('Could not close it: ' + err.message);
  }
};

window._pmPipelineCut = function (next) { cut = next; render(); };

const pct = (rate) => rate == null ? '—' : `${Math.round(rate * 100)}%`;

function eventHtml(e) {
  const tone = EVENT_TONE[e.type] ?? 'off';
  return `<span class="tl-event tl-${tone}" title="${esc(e.detail ?? '')}">
      <span class="tl-dot"></span>
      <span class="tl-text"><span class="tl-label">${esc(e.label)}</span>${e.detail && e.type !== 'draft' && e.type !== 'email-in' ? `<span class="tl-detail">${esc(e.detail)}</span>` : ''}<span class="tl-time">${esc(fmtTimestamp(e.at))}</span></span>
    </span>`;
}

function ticketHtml(t) {
  const stateChip = t.state === 'in-inbox' ? '<span class="chip amber">Unread in inbox</span>'
    : t.state === 'unchecked' ? '<span class="chip muted">Not checked yet</span>'
    : t.state === 'waiting' ? '<span class="chip muted">Read</span>' : '';
  const status = t.status ? `<span class="chip accent">${esc(t.status)}</span>` : '';
  const list = t.listName ? `<span class="client-email">${esc(t.listName)}</span>` : '';
  const taskLink = t.taskUrl ? `<a class="ticket-link" href="${esc(t.taskUrl)}" target="_blank" rel="noopener">ClickUp<span class="ext">↗</span></a>` : '';
  const gmail = t.openDrafts.filter(d => d.draftUrl).map(d =>
    `<a href="${esc(d.draftUrl)}" target="_blank" rel="noopener" class="btn btn-primary tl-btn">Open ${esc(d.type)} draft</a>`).join('');
  const dismiss = t.openDrafts.length
    ? `<button class="btn btn-ghost tl-btn" onclick="_pmPipelineDismiss('${esc(t.key)}')">Not sending</button>` : '';
  return `
    <div class="ticket tl-ticket">
      <div class="body">
        <div class="header-line">
          <span class="name">${esc(t.clientName || t.clientEmail)}</span>
          <span class="client-email">${esc(t.clientEmail)}</span>
          ${t.brandId ? brandChip(t.brandId) : ''}${list}${status}${stateChip}
          <span class="timestamp">${esc(fmtTimestamp(t.lastActivityAt))}</span>
        </div>
        <p class="subject">${esc(t.taskName)}</p>
        <div class="tl-line">${t.events.map(eventHtml).join('<span class="tl-join"></span>')}</div>
      </div>
      <div class="row-actions">${gmail}${dismiss}${taskLink}</div>
    </div>`;
}

function queuedHtml(d) {
  return `
    <div class="ticket tl-ticket">
      <div class="body">
        <div class="header-line">
          <span class="name">${esc((d.toName || '').replace(/\s*<[^>]*>/, ''))}</span>
          <span class="client-email">${esc(d.toEmail || '')}</span>
          <span class="chip muted">${esc(d.delivery)}</span>
          <span class="timestamp">${esc(fmtTimestamp(d.createdAt))}</span>
        </div>
        <p class="subject">${esc(d.subject || '')}</p>
      </div>
    </div>`;
}

function statsHtml(stats) {
  const row = (r) => `
    <tr>
      <td>${esc(r.key)}</td><td class="num">${r.total}</td>
      <td class="num">${r.sent}</td><td class="num">${r.sentEdited}</td><td class="num">${r.ownReply}</td>
      <td class="num">${r.notSent}</td><td class="num">${r.superseded}</td><td class="num">${r.open}</td>
      <td class="num tl-rate">${pct(r.usedRate)}</td>
    </tr>`;
  const tabs = CUTS.map(([key, label]) =>
    `<button class="btn btn-ghost tl-btn${key === cut ? ' active' : ''}" onclick="_pmPipelineCut('${key}')">${label}</button>`).join('');
  const rows = (stats.by[cut] ?? []).slice(0, 40);
  const unlabeled = stats.overall.unlabeled
    ? `<p class="tl-note">${stats.overall.unlabeled} older closed draft${stats.overall.unlabeled === 1 ? ' is' : 's are'} not labeled yet; the sweep labels 40 every 30 minutes.</p>` : '';
  return `
    <div class="tl-cuts">${tabs}</div>
    <table class="tl-table">
      <thead><tr><th></th><th class="num">Drafts</th><th class="num">Sent</th><th class="num">Edited</th><th class="num">Own reply</th>
        <th class="num">Not sent</th><th class="num">Replaced</th><th class="num">Open</th><th class="num">Used</th></tr></thead>
      <tbody>${rows.map(row).join('')}${row({ ...stats.overall, key: 'All drafts' })}</tbody>
    </table>
    <p class="tl-note">Used = sent as written or edited, out of drafts {{operator.name}} decided on (replaced and open drafts are not decisions).</p>${unlabeled}`;
}

function render() {
  const body = document.getElementById('pipeline-body');
  if (!body || !view) return;
  const by = (state) => view.tickets.filter(t => t.state === state);
  const section = (title, tickets, empty) => `
    <div class="section">
      <div class="section-head"><span>${title}</span><span class="count">${tickets.length}</span><span class="line"></span></div>
      ${tickets.length ? tickets.map(ticketHtml).join('') : `<p class="empty-state">${empty}</p>`}
    </div>`;
  const closed = by('closed');
  const checked = view.lastSweepAt ? `Gmail last checked ${esc(fmtTimestamp(view.lastSweepAt))}` : 'Gmail not checked yet: outcomes appear after the first sweep';
  body.innerHTML = `
    <div class="tl-summary">
      <span><strong>${view.counts['in-inbox']}</strong> unread in your inbox</span>
      <span><strong>${view.counts.waiting}</strong> waiting</span>
      <span><strong>${pct(view.stats.overall.usedRate)}</strong> of decided drafts used</span>
      <span class="tl-checked">${checked}</span>
    </div>
    ${section('Unread in your inbox', by('in-inbox'), 'Nothing drafted is sitting unread in your inbox.')}
    ${by('unchecked').length ? section('New, not checked yet', by('unchecked'), '') : ''}
    ${section('Waiting, read or archived', by('waiting'), 'No open drafts on read threads.')}
    ${view.queued.length ? `
    <div class="section">
      <div class="section-head"><span>Sending on its own</span><span class="count">${view.queued.length}</span><span class="line"></span></div>
      ${view.queued.map(queuedHtml).join('')}
    </div>` : ''}
    <details class="section-collapsible">
      <summary><span>Closed, last 30 days</span><span class="count">${closed.length}</span><span class="line"></span></summary>
      ${closed.length ? closed.map(ticketHtml).join('') : '<p class="empty-state">Nothing closed in the last 30 days.</p>'}
    </details>
    <details class="section-collapsible" open>
      <summary><span>Which drafts get used</span><span class="line"></span></summary>
      ${statsHtml(view.stats)}
    </details>`;
}
