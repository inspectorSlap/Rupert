let _recommended      = [];
let _nearMiss         = [];
let _approved         = new Set();
let _completed        = [];
let _itemAttachments  = new Map();

let _brands           = [];
let _lists            = [];
let _selectedListKeys = new Set();
let _unassignedListKey = '';

let _activeTab        = 'file';

let _sessionId = null;
let _reviewExpiresAtMs = null;
let _pendingFreshAnalysis;
let _reviewListKeys = new Set();
let _pushInProgress = false;
let _analysisInProgress = false;
let _checkpointOwner = null;
let _checkpointDb;
const TRANSCRIPT_PUSH_BATCH_SIZE = 100;
const TRANSCRIPT_ATTACHMENT_LIMIT = 50;
const TRANSCRIPT_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const TRANSCRIPT_REQUEST_BYTES = 8 * 1024 * 1024;
const REVIEW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function _browserReviewOwner() {
  const uid = firebase.auth().currentUser?.uid;
  if (!uid) throw new Error('Sign in again to resume this transcript review.');
  return uid;
}

function _reviewKey(owner, session) {
  return JSON.stringify([owner, session]);
}

function _openCheckpointDb() {
  if (!_checkpointDb) {
    _checkpointDb = new Promise((resolve, reject) => {
      const request = indexedDB.open('rupert-transcript-review', 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        const store = db.objectStoreNames.contains('reviews')
          ? request.transaction.objectStore('reviews')
          : db.createObjectStore('reviews');
        if (!store.indexNames.contains('savedAt')) store.createIndex('savedAt', 'savedAt');
        store.createIndex('ownerAndDate', ['owner', 'savedAt']);
      };
      request.onsuccess = () => {
        const db = request.result;
        const cutoff = IDBKeyRange.upperBound(Date.now() - REVIEW_RETENTION_MS);
        const expired = db.transaction('reviews', 'readwrite').objectStore('reviews').index('savedAt').openCursor(cutoff);
        expired.onsuccess = () => {
          const entry = expired.result;
          if (entry) {
            entry.delete();
            entry.continue();
          }
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => {
      _checkpointDb = null;
      throw error;
    });
  }
  return _checkpointDb;
}

async function _checkpoint(mode, apply, read = request => request.result) {
  const db = await _openCheckpointDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('reviews', mode);
    const request = apply(tx.objectStore('reviews'));
    let value;
    request.onsuccess = () => { value = read(request); };
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

function _saveReview() {
  if (!_sessionId) return Promise.resolve();
  const owner = _browserReviewOwner();
  const key = _reviewKey(owner, _sessionId);
  return _checkpoint('readwrite', store => _recommended.length || _nearMiss.length
    ? store.put({
      owner, savedAt: Date.now(), sessionId: _sessionId, expiresAtMs: _reviewExpiresAtMs, recommended: _recommended, nearMiss: _nearMiss,
      approved: [..._approved], attachments: [..._itemAttachments], selectedListKeys: [..._reviewListKeys],
      unassignedListKey: _unassignedListKey,
    }, key)
    : store.delete(key));
}

function _applyReview(review) {
  const expired = review.expiresAtMs && review.expiresAtMs <= Date.now();
  const resumable = expired ? review.recommended.filter(item => item.submittedListKey && !item.pushOutcome?.editToken) : review.recommended;
  if (expired && !resumable.length) {
    _resetInputState();
    showError('This saved review has expired. Analyze the transcript again to continue.');
    return;
  }
  _sessionId = review.sessionId;
  _reviewExpiresAtMs = review.expiresAtMs ?? null;
  _recommended = resumable;
  _nearMiss = expired ? [] : review.nearMiss;
  _approved = new Set(review.approved);
  _itemAttachments = new Map(review.attachments);
  _reviewListKeys = new Set(review.selectedListKeys);
  _selectedListKeys = new Set(review.selectedListKeys);
  _unassignedListKey = review.unassignedListKey;
  showError(expired
    ? 'This review has expired. You can check already submitted items. Analyze the transcript again to submit new tasks.'
    : 'Restored your saved transcript review.');
  renderResults();
  $('tr-results').style.display = '';
}

async function _restoreReview() {
  const owner = _browserReviewOwner();
  if (_sessionId && _checkpointOwner === owner) return;
  if (_checkpointOwner && _checkpointOwner !== owner) _resetInputState();
  _checkpointOwner = owner;
  const newest = await _checkpoint('readonly', store =>
    store.index('ownerAndDate').openCursor(IDBKeyRange.bound([owner, 0], [owner, Date.now()]), 'prev'),
  request => request.result?.value);
  if (newest) _applyReview(newest);
}

async function _startReview() {
  if (_pushInProgress || _analysisInProgress) return false;
  _analysisInProgress = true;
  try {
    const owner = _browserReviewOwner();
    if (_checkpointOwner && _checkpointOwner !== owner) _resetInputState();
    _checkpointOwner = owner;
    await _saveReview();
    _resetInputState();
    _reviewListKeys = new Set(_selectedListKeys);
    return true;
  } catch {
    _analysisInProgress = false;
    showError('The saved review could not be opened. Check browser storage access and reopen the transcript review.');
    return false;
  }
}

async function _loadAnalysis(analysis) {
  const owner = _browserReviewOwner();
  const review = await _checkpoint('readonly', store => store.get(_reviewKey(owner, analysis.sessionId)));
  if (review) {
    _applyReview(review);
    return;
  }
  _sessionId = analysis.sessionId;
  _reviewExpiresAtMs = analysis.expiresAtMs;
  _recommended = analysis.recommended ?? [];
  _nearMiss = analysis.nearMiss ?? [];
  _recommended.forEach(item => _approved.add(item.id));
  await _saveReview();
}

const $ = id => document.getElementById(id);

function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _safeDomId(str) {
  return String(str).replace(/[^a-zA-Z0-9]/g, '_');
}

function categoryBadge(cat) {
  const map = {
    feature:      ['badge-blue',   'Feature'],
    enhancement:  ['badge-green',  'Enhancement'],
    bug:          ['badge-red',    'Bug'],
    action:       ['badge-purple', 'Action Item'],
    question:     ['badge-orange', 'Question'],
    other:        ['badge-gray',   'Other'],
    ...{{json appConfig.transcriptCategories}},
    both:         ['badge-purple', 'Both'],
  };
  const [cls, label] = map[cat] ?? ['badge-gray', cat ?? 'Other'];
  return `<span class="badge ${cls}">${label}</span>`;
}

function confidencePct(c) { return Math.round(c * 100) + '%'; }

window._transcriptConfigReady = function(brands, lists) {
  _brands = brands;
  _lists  = lists;
  _renderListPicker();
};

function _renderListPicker() {
  const container = $('tr-list-checkboxes');
  if (!container || !_brands.length) return;

  container.innerHTML = _brands.map(brand => {
    const brandLists = _lists.filter(l => l.brandId === brand.id);
    if (!brandLists.length) return '';
    return `
      <div style="margin-bottom:1rem">
        <div style="font-size:0.8rem;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.04em;margin-bottom:6px">
          ${esc(brand.displayName)}
        </div>
        ${brandLists.map(l => `
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:5px 0">
            <input type="checkbox" class="tr-list-cb" data-key="${esc(l.id)}"
              style="width:15px;height:15px;cursor:pointer;accent-color:var(--accent)"
              ${_selectedListKeys.has(l.id) ? 'checked' : ''}>
            <span style="font-size:0.9rem">${esc(l.displayName)}</span>
          </label>
        `).join('')}
      </div>`;
  }).join('');

  container.querySelectorAll('.tr-list-cb').forEach(cb => {
    cb.addEventListener('change', e => {
      const key = e.target.dataset.key;
      if (_analysisInProgress) {
        e.target.checked = _selectedListKeys.has(key);
        return;
      }
      if (e.target.checked) _selectedListKeys.add(key);
      else _selectedListKeys.delete(key);
      _syncUploadState();
    });
  });

  _syncUploadState();
}

function _syncUploadState() {
  const uploadArea  = $('tr-upload-area');
  const hint        = $('tr-upload-hint');
  const pasteBtn    = $('tr-paste-btn');
  const hasLists    = _selectedListKeys.size > 0;

  if (uploadArea) {
    uploadArea.style.opacity      = hasLists ? '1' : '0.45';
    uploadArea.style.pointerEvents = hasLists ? '' : 'none';
  }
  if (hint) {
    hint.style.display = hasLists ? 'none' : '';
  }
  if (pasteBtn) {
    pasteBtn.disabled = !hasLists;
    pasteBtn.title    = hasLists ? '' : 'Select at least one list above first';
  }
}

window._trSwitchTab = function(tab) {
  _activeTab = tab;
  const filePane  = $('tr-pane-file');
  const pastePane = $('tr-pane-paste');
  const fileTab   = $('tr-tab-file');
  const pasteTab  = $('tr-tab-paste');

  if (tab === 'file') {
    if (filePane)  filePane.style.display  = '';
    if (pastePane) pastePane.style.display = 'none';
    if (fileTab)   { fileTab.classList.add('active');    fileTab.style.color = 'var(--text)';       fileTab.style.borderBottomColor = 'var(--accent)'; }
    if (pasteTab)  { pasteTab.classList.remove('active'); pasteTab.style.color = 'var(--text-muted)'; pasteTab.style.borderBottomColor = 'transparent'; }
  } else {
    if (filePane)  filePane.style.display  = 'none';
    if (pastePane) pastePane.style.display = '';
    if (pasteTab)  { pasteTab.classList.add('active');    pasteTab.style.color = 'var(--text)';       pasteTab.style.borderBottomColor = 'var(--accent)'; }
    if (fileTab)   { fileTab.classList.remove('active');  fileTab.style.color = 'var(--text-muted)';  fileTab.style.borderBottomColor = 'transparent'; }
    $('tr-paste-input')?.focus();
  }
};

const STEPS = [
  { pct: 10, label: 'Reading transcript…' },
  { pct: 30, label: 'Extracting text…' },
  { pct: 55, label: 'Analysing with Claude…' },
  { pct: 90, label: 'Organising results…' },
  { pct: 100, label: 'Done' },
];
let _stepIndex = 0, _stepTimer = null;

function startProgress() {
  _stepIndex = 0; setProgress(STEPS[0]);
  $('tr-progress-wrap').style.display = '';
  $('tr-results').style.display = 'none';
}
function setProgress(s) {
  $('tr-progress-bar').style.width = s.pct + '%';
  $('tr-progress-label').textContent = s.label;
}
function advanceProgress() {
  if (_stepIndex < STEPS.length - 2) { _stepIndex++; setProgress(STEPS[_stepIndex]); _stepTimer = setTimeout(advanceProgress, 1800); }
}
function finishProgress() {
  clearTimeout(_stepTimer); setProgress(STEPS[STEPS.length - 1]);
  setTimeout(() => { $('tr-progress-wrap').style.display = 'none'; $('tr-results').style.display = ''; }, 600);
}
function resetProgress() {
  clearTimeout(_stepTimer); _stepIndex = 0; $('tr-progress-wrap').style.display = 'none';
}

function renderResults() {
  _renderBrandGroups();
  _renderNearMiss();
}

function _getGroups() {
  const selected = [..._reviewListKeys];
  const byList = new Map();
  _recommended.forEach(item => {
    const moved = item.listOverride === '_unassigned' || _reviewListKeys.has(item.listOverride);
    const key = item.submittedListKey ?? (moved ? item.listOverride :
      selected.length === 1 ? selected[0] : _reviewListKeys.has(item.list) ? item.list : '_unassigned');
    if (!byList.has(key)) byList.set(key, []);
    byList.get(key).push(item);
  });
  const groups = [...new Set([...selected, ...byList.keys()])]
    .filter(key => byList.has(key))
    .map(listKey => {
      const list = _lists.find(l => l.id === listKey);
      const isUnassigned = listKey === '_unassigned';
      return {
        listKey, listName: isUnassigned ? '⚪ Unassigned' : list?.displayName ?? listKey,
        badgeClass: _brandBadgeFor(list?.brandId), items: byList.get(listKey), isUnassigned,
      };
    });

  return groups;
}

function _brandBadgeFor(brandId) {
  return _brands.find(b => b.id === brandId)?.badgeClass ?? 'badge-gray';
}

function _renderBrandGroups() {
  const container = $('tr-brand-groups');
  if (!container) return;

  const groups = _getGroups();
  if (!groups.length) {
    container.innerHTML = '<p class="empty-state">No recommended items found.</p>';
    return;
  }

  container.innerHTML = groups.map(g => _groupHtml(g)).join('');

  groups.forEach(g => {
    const domKey  = _safeDomId(g.listKey);
    const groupEl = $(`tr-group-${domKey}`);
    if (!groupEl) return;

    if (g.isUnassigned) {
      const sel = $(`tr-gsel-${domKey}`);
      if (sel) {
        if (_unassignedListKey) sel.value = _unassignedListKey;
        sel.addEventListener('change', e => {
          _unassignedListKey = e.target.value;
          _updateGroupButton('_unassigned');
        });
      }
    }

    groupEl.querySelectorAll('.tr-approve-cb').forEach(cb => {
      cb.addEventListener('change', e => {
        const id = e.target.dataset.id;
        if (e.target.checked) _approved.add(id); else _approved.delete(id);
        _updateGroupButton(g.listKey);
      });
    });

    groupEl.querySelectorAll('.tr-title-input').forEach(el => {
      el.addEventListener('input', e => {
        const item = _recommended.find(i => i.id === e.target.dataset.id);
        if (item) item.title = e.target.value;
      });
    });
    groupEl.querySelectorAll('.tr-desc-input').forEach(el => {
      el.addEventListener('input', e => {
        const item = _recommended.find(i => i.id === e.target.dataset.id);
        if (item) item.description = e.target.value;
      });
    });
    groupEl.querySelectorAll('.tr-priority-select').forEach(el => {
      el.addEventListener('change', e => {
        const item = _recommended.find(i => i.id === e.target.dataset.id);
        if (item) item.priority = parseInt(e.target.value);
      });
    });
    groupEl.querySelectorAll('.tr-item-list-select').forEach(el => {
      el.addEventListener('change', e => {
        const item = _recommended.find(i => i.id === e.target.dataset.id);
        if (!item || _itemLocked(item)) return;
        item.listOverride = e.target.value || undefined;
        _saveReview().catch(() => showError('The list change could not be saved in this browser.'));
        renderResults();
      });
    });

    groupEl.querySelectorAll('.tr-attach-zone').forEach(zone => {
      const itemId = zone.dataset.id;
      _renderAttachPreviews(itemId);
      if (_itemLocked(_recommended.find(item => item.id === itemId))) return;
      zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
      zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
      zone.addEventListener('drop', e => {
        e.preventDefault();
        zone.classList.remove('drag-over');
        _handleAttachFiles(itemId, e.dataTransfer.files);
      });
      zone.addEventListener('click', e => {
        if (e.target.closest('.tr-attach-thumb-remove')) return;
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = 'image/*';
        inp.multiple = true;
        inp.onchange = () => _handleAttachFiles(itemId, inp.files);
        inp.click();
      });
    });

    _updateGroupButton(g.listKey);
  });
}

function _groupHtml(g) {
  const domKey = _safeDomId(g.listKey);
  const approvedCount = g.items.filter(i => _approved.has(i.id)).length;

  let listControl = '';
  if (g.isUnassigned) {
    const opts = [..._reviewListKeys].map(k => {
      const l = _lists.find(l => l.id === k);
      return `<option value="${esc(k)}">${esc(l?.displayName ?? k)}</option>`;
    }).join('');
    listControl = `
      <select id="tr-gsel-${domKey}"
        style="padding:5px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-secondary);color:var(--text);font-size:0.85rem">
        <option value="">— Assign to list —</option>
        ${opts}
      </select>`;
  }

  return `
  <div class="card" style="margin-top:1rem" id="tr-group-${domKey}">
    <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding-bottom:0.75rem">
      <div style="display:flex;align-items:center;gap:8px">
        <span class="badge ${g.badgeClass}">${esc(g.listName)}</span>
        <span class="badge badge-gray">${g.items.length} item${g.items.length !== 1 ? 's' : ''}</span>
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        ${listControl}
        <button class="btn btn-create" id="tr-push-${domKey}" disabled
          onclick="window._pushTranscriptGroup('${esc(g.listKey)}')">
          Push ${approvedCount} approved
        </button>
      </div>
    </div>
    <div style="padding:0 1.25rem 1.25rem">
      ${g.items.map(item => _itemHtml(item)).join('')}
    </div>
  </div>`;
}

function _itemHtml(item) {
  const isApproved = _approved.has(item.id);
  const locked = _itemLocked(item);
  const outcome = item.pushOutcome;
  const held = outcome?.status === 'held' || (outcome?.status === 'partial' && outcome.attachments.every(file =>
    file.status === 'uploaded' || file.status === 'uncertain'));
  const files = outcome?.attachments ?? [];
  const remaining = files.filter(file => file.status !== 'uploaded');
  const taskLink = outcome?.taskId
    ? `<a href="https://app.clickup.com/t/${encodeURIComponent(outcome.taskId)}" target="_blank" rel="noopener">View ClickUp task ↗</a>`
    : '';
  const status = outcome ? `<div role="status" style="margin-top:8px">
    ${esc(outcome.message ?? '')} ${taskLink}
    ${files.length ? `<div>${files.length - remaining.length} of ${files.length} attachments uploaded</div>` : ''}
    ${remaining.length ? `<ul>${remaining.map(file =>
      `<li>${esc(file.filename)}. ${esc(file.error ?? 'Waiting to upload.')}</li>`).join('')}</ul>` : ''}
  </div>` : '';
  return `
  <div class="tr-item card" id="tritem-${esc(item.id)}" style="margin-top:0.75rem">
    <div class="tr-item-header">
      <label class="tr-checkbox-wrap">
        <input type="checkbox" class="tr-approve-cb" data-id="${esc(item.id)}" ${isApproved ? 'checked' : ''} ${held ? 'disabled' : ''}>
        <span class="tr-checkbox-label">Approve</span>
      </label>
      <div class="tr-item-meta">
        ${categoryBadge(item.category)}
        <span class="badge badge-gray">${confidencePct(item.confidence)} confidence</span>
        <span class="tr-speaker">— ${esc(item.speaker)}</span>
      </div>
    </div>
    <div class="tr-item-body">
      <input class="tr-title-input" data-id="${esc(item.id)}" value="${esc(item.title)}" placeholder="Task title" maxlength="512" ${locked ? 'readonly' : ''}>
      <textarea class="tr-desc-input" data-id="${esc(item.id)}" placeholder="Description" ${locked ? 'readonly' : ''}>${esc(item.description)}</textarea>
      <div class="tr-priority-row">
        <label>Priority:</label>
        <select class="tr-priority-select" data-id="${esc(item.id)}" ${locked ? 'disabled' : ''}>
          <option value="1" ${item.priority===1?'selected':''}>🔴 Urgent</option>
          <option value="2" ${item.priority===2?'selected':''}>🟠 High</option>
          <option value="3" ${(!item.priority||item.priority===3)?'selected':''}>🟡 Normal</option>
          <option value="4" ${item.priority===4?'selected':''}>🟢 Low</option>
        </select>
        ${_itemListPicker(item, locked)}
      </div>
    </div>
    <div class="tr-attach-zone" id="tr-attach-zone-${esc(item.id)}" data-id="${esc(item.id)}">
      <span class="tr-attach-hint">${locked ? 'Submitted attachments' : 'Drop images to attach · click to browse'}</span>
      <div class="tr-attach-previews" id="tr-attach-previews-${esc(item.id)}"></div>
    </div>
    ${status}
    <details class="tr-reasoning">
      <summary>Why this was flagged</summary>
      <p>${esc(item.reasoning)}</p>
    </details>
  </div>`;
}

function _handleAttachFiles(itemId, fileList) {
  const existing = _itemAttachments.get(itemId) ?? [];
  const images = Array.from(fileList).filter(file => file.type.startsWith('image/'));
  if (images.some(file => file.size > TRANSCRIPT_ATTACHMENT_BYTES)) {
    showError('Each attachment can be up to 4 MiB.');
    return;
  }
  if (existing.length + images.length > TRANSCRIPT_ATTACHMENT_LIMIT) {
    showError(`An item can have up to ${TRANSCRIPT_ATTACHMENT_LIMIT} attachments.`);
    return;
  }
  images.forEach(file => {
    const reader = new FileReader();
    const session = _sessionId;
    reader.onload = e => {
      if (_sessionId !== session || !_recommended.some(item => item.id === itemId && !_itemLocked(item))) return;
      const current = _itemAttachments.get(itemId) ?? [];
      if (current.length >= TRANSCRIPT_ATTACHMENT_LIMIT) {
        showError(`An item can have up to ${TRANSCRIPT_ATTACHMENT_LIMIT} attachments.`);
        return;
      }
      current.push({ filename: file.name, mimeType: file.type, dataUrl: e.target.result });
      _itemAttachments.set(itemId, current);
      _renderAttachPreviews(itemId);
    };
    reader.readAsDataURL(file);
  });
}

function _renderAttachPreviews(itemId) {
  const container = $(`tr-attach-previews-${itemId}`);
  if (!container) return;
  const files = _itemAttachments.get(itemId) ?? [];
  const locked = _itemLocked(_recommended.find(item => item.id === itemId));
  container.innerHTML = files.map((f, idx) => `
    <div class="tr-attach-thumb">
      <img src="${f.dataUrl}" alt="${esc(f.filename)}">
      ${locked ? '' : `<button class="tr-attach-thumb-remove" data-id="${esc(itemId)}" data-idx="${idx}" title="Remove">✕</button>`}
    </div>`).join('');
  container.querySelectorAll('.tr-attach-thumb-remove').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const id  = btn.dataset.id;
      const idx = parseInt(btn.dataset.idx, 10);
      const files = _itemAttachments.get(id) ?? [];
      files.splice(idx, 1);
      if (files.length) _itemAttachments.set(id, files); else _itemAttachments.delete(id);
      _renderAttachPreviews(id);
    });
  });
}

function _canPushItem(item) {
  const outcome = item.pushOutcome;
  if (!_approved.has(item.id) || outcome?.status === 'held') return false;
  if (_reviewExpiresAtMs && _reviewExpiresAtMs <= Date.now() && (!item.submittedListKey || outcome?.editToken)) return false;
  return outcome?.status !== 'partial' || outcome.attachments.some(file =>
    ['pending', 'uploading', 'failed'].includes(file.status));
}

function _updateGroupButton(listKey) {
  const domKey = _safeDomId(listKey);
  const btn    = $(`tr-push-${domKey}`);
  if (!btn) return;

  const items = _getGroups().find(group => group.listKey === listKey)?.items ?? [];
  const approved = items.filter(_canPushItem).slice(0, TRANSCRIPT_PUSH_BATCH_SIZE);
  const retrying = approved.some(item => item.submittedListKey);
  btn.textContent = approved.length
    ? `${retrying ? 'Resume push for' : 'Push'} ${approved.length} approved item${approved.length !== 1 ? 's' : ''}`
    : 'No items ready';
  btn.disabled = _pushInProgress || !approved.length || (listKey === '_unassigned' && !_unassignedListKey);

}

function _renderNearMiss() {
  const container = $('tr-nearmiss-list');
  if (!container) return;

  if (!_nearMiss.length) {
    container.innerHTML = '<p class="empty-state">No near-miss items.</p>';
    return;
  }

  container.innerHTML = _nearMiss.map(item => {
    const listDoc   = item.list ? _lists.find(l => l.id === item.list) : null;
    const listChip  = listDoc
      ? `<span class="badge badge-gray" style="font-size:0.75rem">${esc(listDoc.displayName)}</span>`
      : '';
    return `
    <div class="tr-nearmiss-item" data-id="${esc(item.id)}">
      <div class="tr-nearmiss-header">
        <span class="tr-nearmiss-title">${esc(item.title)}</span>
        <div class="tr-nearmiss-meta">
          ${categoryBadge(item.category)}
          ${listChip}
          <span class="badge badge-gray">${confidencePct(item.confidence)}</span>
          <button class="btn btn-ghost tr-upgrade-btn" data-id="${esc(item.id)}">Upgrade ↑</button>
        </div>
      </div>
      <p class="tr-nearmiss-desc">${esc(item.description)}</p>
      <details class="tr-reasoning">
        <summary>Why it didn't make the cut</summary>
        <p>${esc(item.reasoning)} <em>(${confidencePct(item.confidence)} — threshold 55%)</em></p>
      </details>
    </div>`;
  }).join('');

  container.querySelectorAll('.tr-upgrade-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      const id  = e.target.dataset.id;
      const idx = _nearMiss.findIndex(i => i.id === id);
      if (idx === -1) return;
      const item = { ..._nearMiss[idx], confidence: 0.56 };
      _nearMiss.splice(idx, 1);
      _recommended.unshift(item);
      _approved.add(item.id);
      renderResults();
    });
  });
}

function _itemListPicker(item, locked) {
  if (_reviewListKeys.size < 2 || locked) return '';
  const current = item.listOverride === '_unassigned' || _reviewListKeys.has(item.listOverride) ? item.listOverride
    : _reviewListKeys.has(item.list) ? item.list : '_unassigned';
  const opts = [..._reviewListKeys].map(k => {
    const l = _lists.find(x => x.id === k);
    return `<option value="${esc(k)}" ${k === current ? 'selected' : ''}>${esc(l?.displayName ?? k)}</option>`;
  }).join('');
  return `<label style="margin-left:12px">List:</label>
    <select class="tr-item-list-select" data-id="${esc(item.id)}">
      <option value="_unassigned" ${current === '_unassigned' ? 'selected' : ''}>— Unassigned —</option>${opts}
    </select>`;
}

function _itemLocked(item) {
  return Boolean(item?.submittedListKey && (!item.pushOutcome?.editToken || item.editInFlight));
}

function _pushPayload(item) {
  return {
    itemId: item.id,
    ...(item.pushOutcome?.editToken ? { editToken: item.pushOutcome.editToken } : {}),
    title: item.title,
    description: item.description,
    priority: item.priority ?? 3,
    confidence: item.confidence ?? null,
    attachments: (_itemAttachments.get(item.id) ?? []).map(a => ({
      filename: a.filename, mimeType: a.mimeType, data: a.dataUrl.split(',')[1],
    })),
  };
}

function _pushBatch(candidates, listKey) {
  const encoder = new TextEncoder();
  let bytes = encoder.encode(JSON.stringify({ data: { sessionId: _sessionId, listKey, items: [] } })).length;
  const selected = [];
  const items = [];
  for (const item of candidates.slice(0, TRANSCRIPT_PUSH_BATCH_SIZE)) {
    const payload = _pushPayload(item);
    const nextBytes = encoder.encode(JSON.stringify(payload)).length + (items.length ? 1 : 0);
    if (bytes + nextBytes > TRANSCRIPT_REQUEST_BYTES) break;
    bytes += nextBytes;
    items.push(payload);
    selected.push(item);
  }
  return { items, selected };
}

window._pushTranscriptGroup = async function(groupKey) {
  if (_pushInProgress || _analysisInProgress) return;
  const listKey = groupKey === '_unassigned' ? _unassignedListKey : groupKey;
  const group = _getGroups().find(g => g.listKey === groupKey);
  const candidates = (group?.items ?? []).filter(_canPushItem);
  if (!listKey || !candidates.length) return;
  const { items, selected: toPush } = _pushBatch(candidates, listKey);
  if (!toPush.length) {
    showError('This item exceeds the 8 MiB submission limit. Remove or reduce its attachments before pushing.');
    return;
  }
  if (toPush.some(item => !item.title.trim())) {
    showError('Enter a task title for each approved item.');
    return;
  }
  _pushInProgress = true;
  const newlySubmitted = toPush.filter(item => !item.submittedListKey);
  toPush.forEach(item => { item.submittedListKey = listKey; item.editInFlight = true; });
  renderResults();
  const btn = $(`tr-push-${_safeDomId(listKey)}`);
  if (btn) btn.textContent = 'Pushing…';

  try {
    await _saveReview();
  } catch {
    newlySubmitted.forEach(item => { delete item.submittedListKey; });
    toPush.forEach(item => { delete item.editInFlight; });
    _pushInProgress = false;
    renderResults();
    showError('The approved items could not be saved for retry. Check browser storage access and try again.');
    return;
  }

  try {
    const fn = firebase.functions().httpsCallable('pushTranscriptItems', { timeout: 65000 });
    const { data } = await fn({ sessionId: _sessionId, items, listKey });
    const completed = new Set();
    const byId = new Map(toPush.map(item => [item.id, item]));
    const listName = _lists.find(list => list.id === listKey)?.displayName ?? listKey;
    const pushedAt = new Date().toLocaleString('en-US', { timeZone: '{{dashboard.timezone}}', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    for (const outcome of data.results) {
      const item = byId.get(outcome.itemId);
      if (!item) continue;
      delete item.editInFlight;
      if (outcome.status === 'complete') {
        completed.add(item.id);
        _completed.push({ title: outcome.title ?? item.title, url: outcome.taskUrl, listName, pushedAt });
        _approved.delete(item.id);
        _itemAttachments.delete(item.id);
      } else {
        item.pushOutcome = outcome;
      }
    }
    _recommended = _recommended.filter(item => !completed.has(item.id));
    renderCompleted();
    const unfinished = toPush.length - completed.size;
    if (unfinished) {
      showError(`${completed.size} complete. ${unfinished} still need attention. See the details on each item.`);
    } else if (candidates.length > toPush.length) {
      showError(`${completed.size} complete. Push again for the remaining approved items.`);
    } else {
      $('tr-error').style.display = 'none';
    }
    await _saveReview();
    if (!_recommended.length && !_nearMiss.length) {
      $('tr-results').style.display = 'none';
      $('tr-summary').style.display = 'none';
      const fi = $('tr-file-input');
      if (fi) fi.value = '';
      window._trCloseUpload?.();
      window.loadTranscriptTab?.();
    }
  } catch (error) {
    if (error?.code === 'functions/invalid-argument') {
      newlySubmitted.forEach(item => { delete item.submittedListKey; });
      toPush.forEach(item => { delete item.editInFlight; });
      showError(error.message);
      await _saveReview().catch(() => {});
    } else if (error?.code === 'functions/failed-precondition') {
      showError(error.message);
    } else {
      showError('The push did not finish confirming progress. Resume the saved submission to check its status.');
    }
  } finally {
    _pushInProgress = false;
    if (_recommended.length || _nearMiss.length) renderResults();
  }

};

function renderCompleted() {
  const wrap = $('tr-completed-wrap');
  if (!wrap) return;
  if (!_completed.length) { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  $('tr-completed-list').innerHTML = _completed.map(item => `
    <div class="tr-completed-item">
      <span class="tr-completed-title">${esc(item.title)}</span>
      <div class="tr-completed-meta">
        ${item.listName ? `<span class="badge badge-gray" style="font-size:0.75rem">${esc(item.listName)}</span>` : ''}
        <span class="tr-completed-at">${esc(item.pushedAt)}</span>
        ${item.url ? `<a class="tr-completed-link" href="${esc(item.url)}" target="_blank" rel="noopener">View in ClickUp ↗</a>` : ''}
      </div>
    </div>
  `).join('');
}

function showError(msg) {
  const el = $('tr-error');
  el.textContent = msg; el.style.display = '';
}

const FRESH_ANALYSIS_STORAGE_KEY = 'rupert-transcript-fresh-analysis';
async function _freshAnalysisOptions(input) {
  if (!$('tr-force-analysis')?.checked) return {};
  const key = JSON.stringify([_browserReviewOwner(), [..._reviewListKeys].sort(), input]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const fingerprint = [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, '0')).join('');
  let pending = _pendingFreshAnalysis;
  try {
    pending ??= JSON.parse(sessionStorage.getItem(FRESH_ANALYSIS_STORAGE_KEY) ?? 'null');
  } catch {
  }
  const generation = pending?.fingerprint === fingerprint ? pending.generation : crypto.randomUUID();
  _pendingFreshAnalysis = { fingerprint, generation };
  try { sessionStorage.setItem(FRESH_ANALYSIS_STORAGE_KEY, JSON.stringify(_pendingFreshAnalysis)); } catch {}
  return { forceGeneration: generation };
}

function _clearFreshAnalysis() {
  _pendingFreshAnalysis = undefined;
  try { sessionStorage.removeItem(FRESH_ANALYSIS_STORAGE_KEY); } catch {}
}

function _finishFreshAnalysis(options) {
  if (!options.forceGeneration) return;
  _clearFreshAnalysis();
  const checkbox = $('tr-force-analysis');
  if (checkbox) checkbox.checked = false;
}

async function processFile(file) {
  if (!file) return;

  if (!_selectedListKeys.size) {
    showError('Select at least one list before uploading.');
    return;
  }

  const ext = file.name.toLowerCase().split('.').pop();
  if (!['md', 'txt', 'docx'].includes(ext)) {
    showError('Unsupported file type. Please upload a .md, .txt, or .docx file.');
    return;
  }

  if (!await _startReview()) return;
  startProgress();
  _stepTimer = setTimeout(advanceProgress, 1200);

  try {
    const base64 = await fileToBase64(file);
    const fn     = firebase.functions().httpsCallable('processTranscript', { timeout: 120000 });
    const options = await _freshAnalysisOptions(base64);
    const result = await fn({
      ...options,
      fileContent:      base64,
      fileName:         file.name,
      selectedListKeys: [..._reviewListKeys],
    });

    await _loadAnalysis(result.data);
    _finishFreshAnalysis(options);

    finishProgress();
    renderResults();
    _showSummary(result.data.transcriptLength, file.name);

  } catch (err) {
    resetProgress();
    if (err?.code === 'functions/failed-precondition') _clearFreshAnalysis();
    showError('Processing failed: ' + (err.message ?? 'Unknown error'));
    console.error(err);
  } finally {
    _analysisInProgress = false;
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = e => resolve(e.target.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

window._processPastedText = async function() {
  const textarea = $('tr-paste-input');
  const rawText  = textarea?.value?.trim() ?? '';

  if (!rawText) {
    showError('Paste some transcript text first.');
    return;
  }

  if (!_selectedListKeys.size) {
    showError('Select at least one list before processing.');
    return;
  }

  if (!await _startReview()) return;
  startProgress();
  _stepTimer = setTimeout(advanceProgress, 1200);

  try {
    const fn     = firebase.functions().httpsCallable('processTranscript', { timeout: 120000 });
    const options = await _freshAnalysisOptions(rawText);
    const result = await fn({
      ...options,
      rawText,
      selectedListKeys: [..._reviewListKeys],
    });

    await _loadAnalysis(result.data);
    _finishFreshAnalysis(options);

    finishProgress();
    renderResults();
    _showSummary(rawText.length, null);

  } catch (err) {
    resetProgress();
    if (err?.code === 'functions/failed-precondition') _clearFreshAnalysis();
    showError('Processing failed: ' + (err.message ?? 'Unknown error'));
    console.error(err);
  } finally {
    _analysisInProgress = false;
  }
};

function _resetInputState() {
  _recommended = []; _nearMiss = []; _approved = new Set(); _unassignedListKey = ''; _itemAttachments = new Map();
  _sessionId = null;
  _reviewExpiresAtMs = null;
  $('tr-results').style.display = 'none';
  $('tr-error').style.display   = 'none';
}

function _showSummary(charCount, sourceName) {
  const isSingle = _reviewListKeys.size === 1;
  const modeNote = isSingle ? '' : ` — attributed across ${_selectedListKeys.size} lists`;
  const chars    = (charCount / 1000).toFixed(0);
  const prefix   = sourceName ? `"${sourceName}" · ` : '';
  $('tr-summary').textContent =
    `${prefix}Found ${_recommended.length} recommended item${_recommended.length !== 1 ? 's' : ''} ` +
    `and ${_nearMiss.length} near-miss${_nearMiss.length !== 1 ? 'es' : ''} ` +
    `from ${chars}k characters${modeNote}.`;
  $('tr-summary').style.display = '';
}

window._trToggleUpload = async function () {
  const modal = document.getElementById('tr-upload-modal');
  if (!modal) return;
  modal.style.display = 'flex';
  try {
    await _restoreReview();
  } catch {
    showError('The saved review could not be opened. Check browser storage access to resume.');
  }
  if (_brands.length) _renderListPicker();
  _syncUploadState();
};

window._trCloseUpload = function () {
  const modal = document.getElementById('tr-upload-modal');
  if (modal) modal.style.display = 'none';
};

window._trOpenRun = async function (runId) {
  if (_pushInProgress || _analysisInProgress) return;
  const modal = $('tr-upload-modal');
  if (modal) modal.style.display = 'flex';
  showError('Opening the ticket run…');
  let result;
  try {
    const fn = firebase.functions().httpsCallable('transcriptRuns', { timeout: 60000 });
    result = (await fn({ action: 'open', runId })).data;
  } catch (err) {
    showError('Could not open the ticket run: ' + (err.message ?? 'Unknown error'));
    return;
  }
  _selectedListKeys = new Set(result.run.lists.map(l => l.listKey));
  if (!await _startReview()) return;
  try {
    await _loadAnalysis(result);
    if (_brands.length) _renderListPicker();
    renderResults();
    $('tr-results').style.display = '';
    $('tr-error').style.display = 'none';
    _showSummary(result.transcriptLength ?? 0, result.run.title);
  } catch (err) {
    showError('Could not open the ticket run: ' + (err.message ?? 'Unknown error'));
  } finally {
    _analysisInProgress = false;
  }
};

async function _loadRunList() {
  const el = $('tr-run-list');
  if (!el) return;
  let runs = [];
  try {
    const fn = firebase.functions().httpsCallable('transcriptRuns', { timeout: 30000 });
    runs = (await fn({ action: 'list' })).data.runs ?? [];
  } catch (err) {
    console.warn('Could not load ticket runs:', err);
    return;
  }
  if (!runs.length) { el.style.display = 'none'; return; }
  const when = iso => iso ? new Date(iso).toLocaleString([], { timeZone: '{{dashboard.timezone}}', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const rows = runs.map(r => {
    const c = r.counts;
    const detail = r.status === 'ready' && c
      ? `${c.recommended} item${c.recommended !== 1 ? 's' : ''}${c.unassigned ? ` (${c.unassigned} with no list)` : ''}${c.nearMiss ? ` · ${c.nearMiss} near miss` : ''}`
      : r.status === 'failed' ? `failed: ${r.error ?? ''}` : 'working…';
    const action = r.status === 'ready'
      ? `<button class="btn btn-primary" onclick="window._trOpenRun('${esc(r.runId)}')">Review</button>` : '';
    return `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-top:0.5px solid var(--border)">
      <div><div style="font-weight:500">${esc(r.title)}</div>
        <div style="font-size:0.8rem;color:var(--text-muted)">${esc(when(r.startIso))} · ${esc(detail)}</div></div>
      ${action}</div>`;
  }).join('');
  el.innerHTML = `<div class="card-header"><h2>Ticket runs from meetings</h2></div>
    <p class="card-desc">Started from chat ("pull tickets from …"). Nothing goes to ClickUp until you push it from the review.</p>
    <div style="padding:0 1.25rem 0.75rem">${rows}</div>`;
  el.style.display = '';
}

function _openRunFromHash() {
  const query = window.location.hash.split('?')[1];
  const runId = query ? new URLSearchParams(query).get('run') : null;
  if (!runId) return;
  history.replaceState(null, '', '#transcripts');
  window._trOpenRun(runId);
}

window.loadTranscriptTab = async function () {
  if (!window.firebase?.apps?.length) {
    setTimeout(window.loadTranscriptTab, 500);
    return;
  }

  if (_brands.length) _renderListPicker();
  _loadRunList();
  if (firebase.auth().currentUser) _openRunFromHash();
  else firebase.auth().onAuthStateChanged(user => { if (user) _openRunFromHash(); });

  const sessionListEl = document.getElementById('tr-session-list');
  if (!sessionListEl) return;
  sessionListEl.innerHTML = '<p class="empty-state">Loading…</p>';

  const cutoff = new Date('2026-04-07');

  const _tsMs = (ts) => {
    if (ts?.toDate)   return ts.toDate().getTime();
    if (ts?.seconds)  return ts.seconds * 1000;
    if (ts?._seconds) return ts._seconds * 1000;
    return new Date(ts ?? 0).getTime();
  };

  try {
    const [tracesSnap, pushSnap] = await Promise.all([
      firebase.firestore().collection('traces')
        .where('type', '==', 'transcript')
        .orderBy('timestamp', 'desc')
        .limit(20)
        .get()
        .catch(() => ({ docs: [] })),
      firebase.firestore().collection('transcriptPushLog')
        .orderBy('pushedAt', 'desc')
        .limit(500)
        .get(),
    ]);

    const traces = tracesSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(t => _tsMs(t.timestamp) >= cutoff.getTime());

    const pushItems = pushSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(item => _tsMs(item.pushedAt) >= cutoff.getTime());

    if (!pushItems.length && !traces.length) {
      sessionListEl.innerHTML = '<p class="empty-state">No transcript sessions yet. Click "+ Upload transcript" to get started.</p>';
      return;
    }

    const sessions = [];
    const SESSION_GAP_MS = 4 * 60 * 60 * 1000;

    if (pushItems.length) {
      let group = [pushItems[0]];
      let anchor = _tsMs(pushItems[0].pushedAt);
      for (let i = 1; i < pushItems.length; i++) {
        const itemTs = _tsMs(pushItems[i].pushedAt);
        if (Math.abs(anchor - itemTs) <= SESSION_GAP_MS) {
          group.push(pushItems[i]);
        } else {
          sessions.push(group);
          group  = [pushItems[i]];
          anchor = itemTs;
        }
      }
      sessions.push(group);
    }

    traces.forEach(t => {
      const tMs = _tsMs(t.timestamp);
      const alreadyCovered = sessions.some(g =>
        Math.abs(_tsMs(g[0].pushedAt) - tMs) <= SESSION_GAP_MS
      );
      if (!alreadyCovered) sessions.push({ _traceOnly: t });
    });

    const rendered = sessions.map(group => {
      if (group._traceOnly) return _renderSession({ trace: group._traceOnly, items: [] }, _tsMs);
      const sessionTs = _tsMs(group[0].pushedAt);
      const trace = traces.find(t => Math.abs(_tsMs(t.timestamp) - sessionTs) <= SESSION_GAP_MS) ?? null;
      return _renderSession({ trace, items: group }, _tsMs);
    });

    sessionListEl.innerHTML = rendered.join('');
  } catch (err) {
    sessionListEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${esc(err.message)}</p>`;
    console.warn('Could not load transcript history:', err);
  }
};

function _renderSession({ trace: t, items }, _tsMs) {
  const tsMs    = t ? _tsMs(t.timestamp) : (items[0] ? _tsMs(items[0].pushedAt) : Date.now());
  const ts      = new Date(tsMs);
  const dateStr = ts.toLocaleDateString('en-US', { timeZone: '{{dashboard.timezone}}', month: 'short', day: 'numeric', year: 'numeric' });
  const total   = t?.totalExtracted ?? items.length;
  const pushed  = items.length;
  const allPushed = pushed > 0 && pushed >= total;
  const statusText  = pushed === 0 ? '—' : allPushed ? 'all pushed' : `${pushed} pushed`;
  const statusClass = allPushed ? 'status-green' : pushed > 0 ? 'status-amber' : '';

  const listNames   = [...new Set(items.map(i => i.listName).filter(Boolean))];
  const chips       = listNames.slice(0, 4).map(n => `<span class="badge badge-purple chip">${esc(n)}</span>`).join('');
  const sourceName  = t?.sourceName ?? t?.fileName ?? t?.filename
    ?? items[0]?.sourceName ?? items[0]?.fileName ?? items[0]?.filename ?? '';
  const displayName = sourceName || `Transcript — ${dateStr}`;

  const itemsHtml = items.length
    ? items.map(item => {
        const conf      = item.confidence ?? 1;
        const confClass = conf >= 0.75 ? '' : conf >= 0.5 ? 'med' : 'low';
        const confPct   = Math.round(conf * 100) + '%';
        return `
          <div class="extracted-item">
            <div class="item-body">
              <div class="item-title">${esc(item.title ?? '—')}</div>
              <div class="item-meta">
                ${item.listName ? `<span class="badge badge-gray chip">${esc(item.listName)}</span>` : ''}
                <span class="conf ${confClass}">${confPct}</span>
              </div>
            </div>
            <div class="item-right">
              ${(item.taskUrl ?? item.url)
                ? `<a href="${esc(item.taskUrl ?? item.url)}" target="_blank" class="status-chip pushed">View ↗</a>`
                : '<span class="status-chip pending">Pending</span>'}
            </div>
          </div>`;
      }).join('')
    : '<p class="empty-state" style="padding:12px 0;font-size:0.85rem">No items pushed for this session yet.</p>';

  return `
    <details class="transcript">
      <summary>
        <span class="file-icon">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6L9 2z"/><path d="M9 2v4h4"/></svg>
        </span>
        <div class="file-stack">
          <div class="file-title">${esc(displayName)}</div>
          <div class="file-sub">
            <span>${esc(dateStr)}</span>
            ${chips ? `<span class="sep">·</span>${chips}` : ''}
          </div>
        </div>
        <div class="counts">
          <span class="primary">${total} items</span>
          <span class="sep">·</span>
          <span class="${statusClass}">${esc(statusText)}</span>
        </div>
        <span class="chevron">›</span>
      </summary>
      <div class="transcript-body">
        <div class="items-list">${itemsHtml}</div>
      </div>
    </details>`;
}

document.addEventListener('DOMContentLoaded', () => {
  const listPicker = $('tr-list-checkboxes');
  if (listPicker) {
    listPicker.insertAdjacentHTML('afterend', `
      <label style="display:flex;align-items:center;gap:8px;margin-top:8px">
        <input type="checkbox" id="tr-force-analysis"> Run a fresh analysis
      </label>`);
  }
  const fileInput = $('tr-file-input');
  if (fileInput) {
    fileInput.addEventListener('change', e => processFile(e.target.files[0]));
  }

  const dropArea = $('tr-pane-file');
  if (dropArea) {
    dropArea.addEventListener('dragover',  e => { e.preventDefault(); dropArea.classList.add('drag-over'); });
    dropArea.addEventListener('dragleave', () => dropArea.classList.remove('drag-over'));
    dropArea.addEventListener('drop', e => {
      e.preventDefault();
      dropArea.classList.remove('drag-over');
      processFile(e.dataTransfer.files[0]);
    });
  }

  const pasteInput = $('tr-paste-input');
  const charCount  = $('tr-paste-charcount');
  if (pasteInput && charCount) {
    const updateCount = () => {
      const n = pasteInput.value.length;
      charCount.textContent = n > 0 ? `${(n / 1000).toFixed(1)}k chars` : '';
    };
    pasteInput.addEventListener('input', updateCount);
  }

  _syncUploadState();
});
