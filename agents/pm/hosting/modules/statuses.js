import { esc, brandChip } from './utils.js';

const MEANINGS = [
  ['waiting',  'Waiting',                       'Not started.'],
  ['working',  'Being worked on',               'Started, not finished.'],
  ['checking', 'Your team is checking it',      'Internal review.'],
  ['ready',    'Ready for the client to check', 'Done, not live.'],
  ['live',     'Live',                          'Done and in use.'],
  ['closed',   'Closed',                        'No work left. Tickets you answer yourself move here.'],
];
const LABEL = Object.fromEntries(MEANINGS.map(([id, label]) => [id, label]));
const NAMES = MEANINGS.map(([id]) => id);

let _lists = [];

const call = (data) => firebase.functions().httpsCallable('manageTicketStatuses')(data);

/** Whether the list on screen differs from what PM goes by. */
const _unsaved = (list) => !list.saved || list.changed || list.statuses.some(status => status.suggested);

function _draftLabel(list, status) {
  if (!status.meaning || !list.draftOn.includes(status.meaning)) return '';
  const live = list.draftsNow.includes(status.name.trim().toLowerCase());
  return `<span style="color:var(--${live ? 'green' : 'amber'})">Drafts a reply</span>`;
}

function _listHtml(list, index) {
  const used = NAMES.filter(meaning => list.statuses.some(status => status.meaning === meaning));
  const rows = list.statuses.map((status, row) => `
    <div class="status-row">
      <span class="status-dot" style="background:${/^#[0-9a-f]{3,8}$/i.test(status.color) ? status.color : '#cccccc'}"></span>
      <span class="status-name">${esc(status.name)}${list.saved && status.suggested ? ' <span class="badge badge-amber">New</span>' : ''}</span>
      <select class="modal-select" data-list="${index}" data-status="${row}" aria-label="What ${esc(status.name)} means">
        <option value="">Choose…</option>
        ${MEANINGS.map(([id, label]) => `<option value="${id}"${status.meaning === id ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
      <span class="status-draft">${_draftLabel(list, status)}</span>
    </div>`).join('');
  const drafts = used.map(meaning => `
    <label class="status-check"><input type="checkbox" data-list="${index}" data-draft="${meaning}" ${list.draftOn.includes(meaning) ? 'checked' : ''} /> ${LABEL[meaning]}${meaning === 'live' && list.directReleaseTag ? ` <span class="badge badge-blue">${esc(list.directReleaseTag.toUpperCase())}</span>` : ''}</label>`).join('');
  return `
    <div class="config-group status-list">
      <div class="status-head"><span class="title">${esc(list.name)}</span> ${brandChip(list.brandId)}</div>
      ${list.error ? `<p class="status-note" style="color:var(--red)">ClickUp couldn’t be read: ${esc(list.error)}</p>`
        : _unsaved(list) ? '<p class="status-note" style="color:var(--amber)">Save to apply</p>' : ''}
      ${rows || '<p class="status-note">ClickUp lists no statuses here.</p>'}
      ${used.length ? `
        <p class="status-question">Draft a reply to the client when a ticket is</p>
        <div class="status-checks">${drafts}</div>` : ''}
      <div class="status-actions">
        <span id="status-msg-${index}" class="status-note"></span>
        ${list.saved ? `<button class="btn btn-ghost" data-forget="${index}">Reset</button>` : ''}
        <button class="btn btn-primary" data-save="${index}" ${list.error || !list.statuses.length ? 'disabled' : ''}>Save</button>
      </div>
    </div>`;
}

function _render() {
  const page = document.getElementById('ticket-statuses');
  if (!page) return;
  const asking = _lists.filter(list => list.saved && list.statuses.some(status => status.suggested)).length;
  const badge = document.getElementById('ticket-statuses-badge');
  if (badge) badge.textContent = asking ? ` (${asking} new)` : '';
  page.innerHTML = _lists.length
    ? `<dl class="status-meanings">${MEANINGS.map(([, label, about]) => `<dt>${label}</dt><dd>${about}</dd>`).join('')}</dl>${_lists.map(_listHtml).join('')}`
    : '<p class="empty-state">Add a ClickUp list under Routing first.</p>';
}

export async function loadTicketStatuses(fresh = false) {
  const page = document.getElementById('ticket-statuses');
  if (!page) return;
  page.innerHTML = '<p class="empty-state">Reading your lists from ClickUp…</p>';
  try {
    _lists = (await call({ action: 'read', fresh })).data.lists;
    _render();
  } catch (err) {
    page.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${esc(err.message)}</p>`;
  }
}
window.loadTicketStatuses = loadTicketStatuses;

function _say(index, text, tone) {
  const message = document.getElementById(`status-msg-${index}`);
  if (message) { message.textContent = text; message.style.color = `var(--${tone})`; }
}

export async function saveTicketStatuses(index) {
  const list = _lists[index];
  const chosen = list.statuses.filter(status => status.meaning);
  if (!chosen.length) return _say(index, 'Choose a meaning first.', 'red');
  const draftOn = list.draftOn.filter(meaning => chosen.some(status => status.meaning === meaning));
  _say(index, 'Saving…', 'text-muted');
  try {
    await call({ action: 'save', listId: list.listId, statuses: chosen.map(({ name, meaning }) => ({ status: name, meaning })), draftOn });
  } catch (err) {
    return _say(index, `Not saved: ${err.message}`, 'red');
  }
  list.saved = true;
  list.changed = false;
  list.draftOn = draftOn;
  for (const status of list.statuses) status.suggested = !status.meaning;
  list.draftsNow = chosen.filter(status => draftOn.includes(status.meaning)).map(status => status.name.trim().toLowerCase());
  _render();
  _say(index, 'Saved', 'green');
}

export async function forgetTicketStatuses(index) {
  const list = _lists[index];
  if (!confirm(`Reset ${list.name}?`)) return;
  try {
    await call({ action: 'forget', listId: list.listId });
  } catch (err) {
    return _say(index, `Not removed: ${err.message}`, 'red');
  }
  await loadTicketStatuses();
}

export function changeTicketStatus({ list, status, draft }, value) {
  const chosen = _lists[Number(list)];
  chosen.changed = true;
  if (draft) chosen.draftOn = NAMES.filter(meaning => (meaning === draft ? value : chosen.draftOn.includes(meaning)));
  else chosen.statuses[Number(status)].meaning = value || null;
  _render();
  document.querySelector(draft ? `[data-list="${list}"][data-draft="${draft}"]` : `[data-list="${list}"][data-status="${status}"]`)?.focus();
}

document.getElementById('ticket-statuses')?.addEventListener('change', ({ target }) => {
  if (target.dataset.list !== undefined) changeTicketStatus(target.dataset, target.type === 'checkbox' ? target.checked : target.value);
});
document.getElementById('ticket-statuses')?.addEventListener('click', ({ target }) => {
  if (target.dataset.save !== undefined) saveTicketStatuses(Number(target.dataset.save));
  if (target.dataset.forget !== undefined) forgetTicketStatuses(Number(target.dataset.forget));
});
document.getElementById('ticket-statuses-refresh')?.addEventListener('click', () => loadTicketStatuses(true));
