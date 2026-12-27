import { esc, brandChip } from './utils.js';
import { store }          from './store.js';
import { DAYS, DAY_LABELS, ZONE, ZONE_LABEL } from './clock.js';

let _senderBeingEdited = null;
let _brandBeingEdited  = null;
let _listBeingEdited   = null;

async function loadConfigTab() {
  loadSenders();
  loadBrands();
  loadClickUpLists();
  loadSmsSenders();
  loadKnownContacts();
  loadSchedulePrefs();
  loadTrainingCorpus();
  loadPersonasSection();
  window.loadTicketStatuses?.();
}

async function loadSenders() {
  const listEl = document.getElementById('senders-list');
  listEl.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const snap    = await firebase.firestore().collection('senders').orderBy('displayName').get();
    const senders = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderSenders(senders);
  } catch (err) {
    listEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load senders: ${esc(err.message)}</p>`;
  }
}

function renderSenders(senders) {
  const listEl     = document.getElementById('senders-list');
  const brandLabel = {{json dashboard.brandLabels}};
  const brandBadge = {{json dashboard.brandBadges}};

  if (!senders || senders.length === 0) {
    listEl.innerHTML = '<p class="empty-state">No senders configured. Add one above.</p>';
    return;
  }
  listEl.innerHTML = `
    <table style="width:100%;border-collapse:collapse">
      <thead>
        <tr style="text-align:left;border-bottom:1px solid var(--border)">
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Name</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Email</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Brand</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Status</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Role</th>
          <th style="padding:10px 12px"></th>
        </tr>
      </thead>
      <tbody>
        ${senders.map(s => {
          const hasMeetingPrefs = !!(s.meetingPreferences && (
            s.meetingPreferences.noMeetingsBefore || s.meetingPreferences.notes ||
            s.meetingPreferences.preferredDays?.length
          ));
          return `
          <tr style="border-bottom:${hasMeetingPrefs ? 'none' : '1px solid var(--border)'}">
            <td style="padding:12px 12px;font-weight:500">${esc(s.displayName)}</td>
            <td style="padding:12px 12px;font-size:0.85rem;color:var(--text-muted);font-family:monospace">${esc(s.email)}</td>
            <td style="padding:12px 12px"><span class="badge ${brandBadge[s.brand] || 'badge-purple'}">${brandLabel[s.brand] || esc(s.brand)}</span></td>
            <td style="padding:12px 12px"><span style="font-size:0.8rem;color:${s.active ? 'var(--green)' : 'var(--text-muted)'}">${s.active ? '● Active' : '○ Inactive'}</span></td>
            <td style="padding:12px 12px">${s.isAdmin ? '<span class="badge badge-red" title="Bypasses brand isolation">Admin</span>' : '<span style="font-size:0.8rem;color:var(--text-muted)">Client</span>'}</td>
            <td style="padding:12px 12px;text-align:right;white-space:nowrap">
              <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;margin-right:4px" onclick="openClientPrefs('${esc(s.email)}','${esc(s.displayName)}')" title="Meeting scheduling preferences">
                🗓️<span style="font-size:0.75rem;margin-left:3px;color:${hasMeetingPrefs ? 'var(--accent)' : 'var(--text-muted)'}">Prefs${hasMeetingPrefs ? ' ●' : ''}</span>
              </button>
              <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;margin-right:6px" onclick="editSender(${JSON.stringify(s).replace(/"/g, '&quot;')})">Edit</button>
              <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;color:var(--red);border-color:rgba(230,101,80,0.3)" onclick="confirmDeleteSender('${esc(s.email)}', '${esc(s.displayName)}')">Delete</button>
            </td>
          </tr>
          ${hasMeetingPrefs ? `
          <tr style="border-bottom:1px solid var(--border)">
            <td colspan="6" style="padding:0 12px 10px">
              <span style="font-size:0.78rem;color:var(--text-muted)">
                📅 Meeting prefs: ${s.meetingPreferences.noMeetingsBefore ? `no meetings before ${s.meetingPreferences.noMeetingsBefore}` : ''}${s.meetingPreferences.noMeetingsAfter ? ` · after ${s.meetingPreferences.noMeetingsAfter}` : ''}${s.meetingPreferences.preferredDays?.length ? ` · prefers ${s.meetingPreferences.preferredDays.join(', ')}` : ''}${s.meetingPreferences.notes ? ` · ${esc(s.meetingPreferences.notes)}` : ''}
              </span>
            </td>
          </tr>` : ''}
          <!-- Expandable prefs panel (hidden by default) -->
          <tr style="display:none" id="client-prefs-row-${CSS.escape(s.email)}">
            <td colspan="6" style="padding:0 12px 12px;border-bottom:1px solid var(--border)">
              <div id="client-prefs-${CSS.escape(s.email)}" style="display:none"></div>
            </td>
          </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
}

document.getElementById('add-sender-btn').addEventListener('click', () => {
  _senderBeingEdited = null;
  document.getElementById('sender-form-title').textContent  = 'Add Sender';
  document.getElementById('sf-email').value                 = '';
  document.getElementById('sf-email').disabled              = false;
  document.getElementById('sf-name').value                  = '';
  document.getElementById('sf-isAdmin').checked             = false;
  _populateSenderBrandDropdown();
  document.getElementById('sf-error').style.display         = 'none';
  document.getElementById('sf-submit').disabled             = false;
  document.getElementById('sf-submit').textContent          = 'Save Sender';
  document.getElementById('sender-form-card').style.display = '';
  document.getElementById('sf-email').focus();
});

function editSender(sender) {
  _senderBeingEdited = sender.email;
  document.getElementById('sender-form-title').textContent  = 'Edit Sender';
  document.getElementById('sf-email').value                 = sender.email;
  document.getElementById('sf-email').disabled              = true;
  document.getElementById('sf-name').value                  = sender.displayName;
  document.getElementById('sf-isAdmin').checked             = !!sender.isAdmin;
  _populateSenderBrandDropdown(sender.brand);
  document.getElementById('sf-error').style.display         = 'none';
  document.getElementById('sf-submit').disabled             = false;
  document.getElementById('sf-submit').textContent          = 'Save Changes';
  document.getElementById('sender-form-card').style.display = '';
  document.getElementById('sf-name').focus();
}

function cancelSenderForm() {
  document.getElementById('sender-form-card').style.display = 'none';
  _senderBeingEdited = null;
}

async function submitSenderForm() {
  const email       = document.getElementById('sf-email').value.trim().toLowerCase();
  const displayName = document.getElementById('sf-name').value.trim();
  const brand       = document.getElementById('sf-brand').value;
  const isAdmin     = document.getElementById('sf-isAdmin').checked;
  const errEl       = document.getElementById('sf-error');
  const submitBtn   = document.getElementById('sf-submit');
  errEl.style.display = 'none';

  if (!email || !displayName || !brand) {
    errEl.textContent = 'All fields are required.'; errEl.style.display = 'block'; return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errEl.textContent = 'Please enter a valid email address.'; errEl.style.display = 'block'; return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving…';
  try {
    const manageSender = firebase.functions().httpsCallable('manageSender');
    await manageSender({ action: 'upsert', sender: { email, displayName, brand, isAdmin } });
    cancelSenderForm();
    await loadSenders();
  } catch (err) {
    errEl.textContent = err.message || 'Failed to save. Please try again.';
    errEl.style.display = 'block';
    submitBtn.disabled = false;
    submitBtn.textContent = _senderBeingEdited ? 'Save Changes' : 'Save Sender';
  }
}

async function confirmDeleteSender(email, name) {
  if (!window.confirm(`Remove ${name} (${email}) from Rupert's monitoring list?\n\nThis will stop Rupert from processing emails from this address.`)) return;
  try {
    const manageSender = firebase.functions().httpsCallable('manageSender');
    await manageSender({ action: 'delete', sender: { email } });
    await loadSenders();
  } catch (err) {
    alert('Failed to delete sender: ' + (err.message || 'Unknown error'));
  }
}

async function loadBrands() {
  const listEl = document.getElementById('brands-list');
  listEl.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const snap   = await firebase.firestore().collection('brands').orderBy('sortOrder').get();
    const brands = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderBrands(brands);
  } catch (err) {
    listEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${esc(err.message)}</p>`;
  }
}

function renderBrands(brands) {
  const listEl = document.getElementById('brands-list');
  if (!brands.length) { listEl.innerHTML = '<p class="empty-state">No brands configured.</p>'; return; }
  listEl.innerHTML = `
    <table style="width:100%;border-collapse:collapse">
      <thead><tr style="text-align:left;border-bottom:1px solid var(--border)">
        <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">ID</th>
        <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Display Name</th>
        <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Badge</th>
        <th style="padding:10px 12px"></th>
      </tr></thead>
      <tbody>${brands.map(b => `
        <tr style="border-bottom:1px solid var(--border)">
          <td style="padding:12px;font-family:monospace;font-size:0.85rem">${esc(b.id)}</td>
          <td style="padding:12px;font-weight:500">${esc(b.displayName)}</td>
          <td style="padding:12px"><span class="badge ${esc(b.badgeClass)}">${esc(b.displayName)}</span></td>
          <td style="padding:12px;text-align:right;white-space:nowrap">
            <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;margin-right:6px" onclick="editBrand(${JSON.stringify(b).replace(/"/g, '&quot;')})">Edit</button>
            <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;color:var(--red);border-color:rgba(230,101,80,0.3)" onclick="confirmDeleteBrand('${esc(b.id)}','${esc(b.displayName)}')">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

document.getElementById('add-brand-btn').addEventListener('click', () => {
  _brandBeingEdited = null;
  document.getElementById('brand-form-title').textContent   = 'Add Brand';
  document.getElementById('bf-id').value                    = '';
  document.getElementById('bf-id').disabled                 = false;
  document.getElementById('bf-name').value                  = '';
  document.getElementById('bf-badge').value                 = 'badge-blue';
  document.getElementById('bf-error').style.display         = 'none';
  document.getElementById('bf-submit').disabled             = false;
  document.getElementById('bf-submit').textContent          = 'Save Brand';
  document.getElementById('brand-form-card').style.display  = '';
});

function editBrand(brand) {
  _brandBeingEdited = brand.id;
  document.getElementById('brand-form-title').textContent   = 'Edit Brand';
  document.getElementById('bf-id').value                    = brand.id;
  document.getElementById('bf-id').disabled                 = true;
  document.getElementById('bf-name').value                  = brand.displayName;
  document.getElementById('bf-badge').value                 = brand.badgeClass;
  document.getElementById('bf-error').style.display         = 'none';
  document.getElementById('bf-submit').disabled             = false;
  document.getElementById('bf-submit').textContent          = 'Save Changes';
  document.getElementById('brand-form-card').style.display  = '';
}

function cancelBrandForm() {
  document.getElementById('brand-form-card').style.display = 'none';
  _brandBeingEdited = null;
}

async function submitBrandForm() {
  const id    = document.getElementById('bf-id').value.trim().toLowerCase().replace(/\s+/g, '_');
  const name  = document.getElementById('bf-name').value.trim();
  const badge = document.getElementById('bf-badge').value;
  const errEl = document.getElementById('bf-error');
  const btn   = document.getElementById('bf-submit');
  errEl.style.display = 'none';
  if (!id || !name) { errEl.textContent = 'ID and display name are required.'; errEl.style.display = 'block'; return; }
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const manageConfig = firebase.functions().httpsCallable('manageConfig');
    await manageConfig({ entity: 'brand', action: 'upsert', data: { id, displayName: name, badgeClass: badge, sortOrder: 99 } });
    cancelBrandForm();
    await Promise.all([loadBrands(), window.loadConfig?.()]);
  } catch (err) {
    errEl.textContent = err.message || 'Failed to save.'; errEl.style.display = 'block';
    btn.disabled = false; btn.textContent = _brandBeingEdited ? 'Save Changes' : 'Save Brand';
  }
}

async function confirmDeleteBrand(id, name) {
  if (!confirm(`Delete brand "${name}"?\n\nThis will not delete associated senders or lists.`)) return;
  try {
    const manageConfig = firebase.functions().httpsCallable('manageConfig');
    await manageConfig({ entity: 'brand', action: 'delete', data: { id } });
    await Promise.all([loadBrands(), window.loadConfig?.()]);
  } catch (err) { alert('Failed to delete: ' + err.message); }
}

async function loadClickUpLists() {
  const listEl = document.getElementById('lists-list');
  listEl.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const snap  = await firebase.firestore().collection('clickupLists').orderBy('sortOrder').get();
    const lists = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderClickUpLists(lists);
  } catch (err) {
    listEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${esc(err.message)}</p>`;
  }
}

function renderClickUpLists(lists) {
  const listEl = document.getElementById('lists-list');
  if (!lists.length) { listEl.innerHTML = '<p class="empty-state">No lists configured.</p>'; return; }
  listEl.innerHTML = `
    <table style="width:100%;border-collapse:collapse">
      <thead><tr style="text-align:left;border-bottom:1px solid var(--border)">
        <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">List Key</th>
        <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Display Name</th>
        <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Brand</th>
        <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Assignees</th>
        <th style="padding:10px 12px"></th>
      </tr></thead>
      <tbody>${lists.map(l => `
        <tr style="border-bottom:1px solid var(--border)">
          <td style="padding:12px;font-family:monospace;font-size:0.85rem">${esc(l.id)}</td>
          <td style="padding:12px;font-weight:500">${esc(l.displayName)}</td>
          <td style="padding:12px">${brandChip(l.brandId)}</td>
          <td style="padding:12px;font-size:0.8rem;color:var(--text-muted)">${(l.assigneeEmails ?? []).map(e => esc(e.split('@')[0])).join(', ') || '—'}</td>
          <td style="padding:12px;text-align:right;white-space:nowrap">
            <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;margin-right:6px" onclick="editClickUpList(${JSON.stringify(l).replace(/"/g, '&quot;')})">Edit</button>
            <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;color:var(--red);border-color:rgba(230,101,80,0.3)" onclick="confirmDeleteList('${esc(l.id)}','${esc(l.displayName)}')">Delete</button>
          </td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

document.getElementById('add-list-btn').addEventListener('click', () => {
  _listBeingEdited = null;
  document.getElementById('list-form-title').textContent    = 'Add ClickUp List';
  document.getElementById('lf-id').value                    = '';
  document.getElementById('lf-id').disabled                 = false;
  document.getElementById('lf-name').value                  = '';
  document.getElementById('lf-clickupid').value             = '';
  document.getElementById('lf-desc').value                  = '';
  document.getElementById('lf-assignees').value             = '';
  document.getElementById('lf-error').style.display         = 'none';
  document.getElementById('lf-submit').disabled             = false;
  document.getElementById('lf-submit').textContent          = 'Save List';
  _populateBrandDropdown('');
  document.getElementById('list-form-card').style.display   = '';
});

function editClickUpList(list) {
  _listBeingEdited = list.id;
  document.getElementById('list-form-title').textContent    = 'Edit ClickUp List';
  document.getElementById('lf-id').value                    = list.id;
  document.getElementById('lf-id').disabled                 = true;
  document.getElementById('lf-name').value                  = list.displayName;
  document.getElementById('lf-clickupid').value             = list.clickupListId;
  document.getElementById('lf-desc').value                  = list.promptDescription || '';
  document.getElementById('lf-assignees').value             = (list.assigneeEmails ?? []).join('\n');
  document.getElementById('lf-error').style.display         = 'none';
  document.getElementById('lf-submit').disabled             = false;
  document.getElementById('lf-submit').textContent          = 'Save Changes';
  _populateBrandDropdown(list.brandId);
  document.getElementById('list-form-card').style.display   = '';
}

function cancelListForm() {
  document.getElementById('list-form-card').style.display = 'none';
  _listBeingEdited = null;
}

async function submitListForm() {
  const id      = document.getElementById('lf-id').value.trim().toLowerCase().replace(/\s+/g, '_');
  const name    = document.getElementById('lf-name').value.trim();
  const brandId = document.getElementById('lf-brand').value;
  const cupId   = document.getElementById('lf-clickupid').value.trim();
  const desc    = document.getElementById('lf-desc').value.trim();
  const assigneeEmails = document.getElementById('lf-assignees').value
    .split('\n').map(e => e.trim().toLowerCase()).filter(Boolean);
  const errEl   = document.getElementById('lf-error');
  const btn     = document.getElementById('lf-submit');
  errEl.style.display = 'none';
  if (!id || !name || !brandId || !cupId) {
    errEl.textContent = 'List key, name, brand, and ClickUp List ID are required.';
    errEl.style.display = 'block'; return;
  }
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const manageConfig = firebase.functions().httpsCallable('manageConfig');
    await manageConfig({ entity: 'list', action: 'upsert', data: { id, displayName: name, brandId, clickupListId: cupId, promptDescription: desc, assigneeEmails, sortOrder: 99 } });
    cancelListForm();
    await Promise.all([loadClickUpLists(), window.loadConfig?.()]);
  } catch (err) {
    errEl.textContent = err.message || 'Failed to save.'; errEl.style.display = 'block';
    btn.disabled = false; btn.textContent = _listBeingEdited ? 'Save Changes' : 'Save List';
  }
}

async function confirmDeleteList(id, name) {
  if (!confirm(`Delete ClickUp list "${name}"?\n\nRupert will stop routing to this list.`)) return;
  try {
    const manageConfig = firebase.functions().httpsCallable('manageConfig');
    await manageConfig({ entity: 'list', action: 'delete', data: { id } });
    await Promise.all([loadClickUpLists(), window.loadConfig?.()]);
  } catch (err) { alert('Failed to delete: ' + err.message); }
}

function _populateBrandDropdown(selectedId) {
  const sel = document.getElementById('lf-brand');
  sel.innerHTML = '<option value="">— select brand —</option>';
  store.brands.forEach(b => {
    const opt = document.createElement('option');
    opt.value = b.id; opt.textContent = b.displayName;
    if (b.id === selectedId) opt.selected = true;
    sel.appendChild(opt);
  });
}

function _populateSenderBrandDropdown(selectedId = '') {
  const sel = document.getElementById('sf-brand');
  if (!sel) return;
  sel.innerHTML = '<option value="">— select a brand —</option>';
  store.brands.forEach(b => {
    const opt = document.createElement('option');
    opt.value = b.id; opt.textContent = b.displayName;
    if (b.id === selectedId) opt.selected = true;
    sel.appendChild(opt);
  });
}

let _smsSenderBeingEdited = null;

async function loadSmsSenders() {
  const listEl = document.getElementById('sms-senders-list');
  if (!listEl) return;
  listEl.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const snap    = await firebase.firestore().collection('smsSenders').orderBy('name').get();
    const senders = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderSmsSenders(senders);
  } catch (err) {
    listEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${esc(err.message)}</p>`;
  }
}

function renderSmsSenders(senders) {
  const listEl = document.getElementById('sms-senders-list');
  if (!senders.length) {
    listEl.innerHTML = '<p class="empty-state">No SMS senders configured. Add one above.</p>';
    return;
  }
  listEl.innerHTML = `
    <table style="width:100%;border-collapse:collapse">
      <thead>
        <tr style="text-align:left;border-bottom:1px solid var(--border)">
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Name</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Phone</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Status</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Role</th>
          <th style="padding:10px 12px"></th>
        </tr>
      </thead>
      <tbody>
        ${senders.map(s => `
          <tr style="border-bottom:1px solid var(--border)">
            <td style="padding:12px;font-weight:500">${esc(s.name)}</td>
            <td style="padding:12px;font-family:monospace;font-size:0.85rem;color:var(--text-muted)">${esc(s.phone)}</td>
            <td style="padding:12px">
              <span style="font-size:0.8rem;color:${s.enabled ? 'var(--green)' : 'var(--text-muted)'}">
                ${s.enabled ? '● Enabled' : '○ Disabled'}
              </span>
            </td>
            <td style="padding:12px">${s.isAdmin ? '<span class="badge badge-red">Admin</span>' : '<span style="font-size:0.8rem;color:var(--text-muted)">User</span>'}</td>
            <td style="padding:12px;text-align:right;white-space:nowrap">
              <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;margin-right:6px" onclick="editSmsSender(${JSON.stringify(s).replace(/"/g, '&quot;')})">Edit</button>
              <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;color:${s.enabled ? 'var(--text-muted)' : 'var(--green)'};border-color:rgba(100,100,100,0.3)" onclick="toggleSmsSender('${esc(s.id)}',${!s.enabled})">${s.enabled ? 'Disable' : 'Enable'}</button>
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

function showSmsSenderForm() {
  _smsSenderBeingEdited = null;
  document.getElementById('sms-sender-form-title').textContent = 'Add SMS Sender';
  document.getElementById('ssf-phone').value    = '';
  document.getElementById('ssf-phone').disabled = false;
  document.getElementById('ssf-name').value     = '';
  document.getElementById('ssf-isAdmin').checked  = false;
  document.getElementById('ssf-enabled').checked  = true;
  document.getElementById('ssf-error').style.display = 'none';
  document.getElementById('ssf-submit').disabled = false;
  document.getElementById('ssf-submit').textContent = 'Save SMS Sender';
  document.getElementById('sms-sender-form-card').style.display = '';
  document.getElementById('ssf-phone').focus();
}

function editSmsSender(sender) {
  _smsSenderBeingEdited = sender.id;
  document.getElementById('sms-sender-form-title').textContent = 'Edit SMS Sender';
  document.getElementById('ssf-phone').value    = sender.phone;
  document.getElementById('ssf-phone').disabled = true;
  document.getElementById('ssf-name').value     = sender.name;
  document.getElementById('ssf-isAdmin').checked  = !!sender.isAdmin;
  document.getElementById('ssf-enabled').checked  = !!sender.enabled;
  document.getElementById('ssf-error').style.display = 'none';
  document.getElementById('ssf-submit').disabled = false;
  document.getElementById('ssf-submit').textContent = 'Save Changes';
  document.getElementById('sms-sender-form-card').style.display = '';
  document.getElementById('ssf-name').focus();
}

function cancelSmsSenderForm() {
  document.getElementById('sms-sender-form-card').style.display = 'none';
  _smsSenderBeingEdited = null;
}

async function submitSmsSenderForm() {
  const phone   = document.getElementById('ssf-phone').value.trim();
  const name    = document.getElementById('ssf-name').value.trim();
  const isAdmin = document.getElementById('ssf-isAdmin').checked;
  const enabled = document.getElementById('ssf-enabled').checked;
  const errEl   = document.getElementById('ssf-error');
  const btn     = document.getElementById('ssf-submit');
  errEl.style.display = 'none';

  if (!phone || !name) {
    errEl.textContent = 'Phone number and name are required.';
    errEl.style.display = 'block';
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    const db = firebase.firestore();
    const data = { phone, name, isAdmin, enabled };
    if (_smsSenderBeingEdited) {
      await db.collection('smsSenders').doc(_smsSenderBeingEdited).set(data, { merge: true });
    } else {
      await db.collection('smsSenders').add(data);
    }
    cancelSmsSenderForm();
    await loadSmsSenders();
  } catch (err) {
    errEl.textContent = err.message || 'Failed to save. Please try again.';
    errEl.style.display = 'block';
    btn.disabled = false;
    btn.textContent = _smsSenderBeingEdited ? 'Save Changes' : 'Save SMS Sender';
  }
}

async function toggleSmsSender(id, enabled) {
  try {
    await firebase.firestore().collection('smsSenders').doc(id).update({ enabled });
    await loadSmsSenders();
  } catch (err) {
    alert('Failed to update SMS sender: ' + err.message);
  }
}

let _contactBeingEdited = null;

async function loadKnownContacts() {
  const listEl = document.getElementById('known-contacts-list');
  if (!listEl) return;
  listEl.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const snap     = await firebase.firestore().collection('knownContacts').orderBy('name').get();
    const contacts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderKnownContacts(contacts);
  } catch (err) {
    listEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${esc(err.message)}</p>`;
  }
}

function renderKnownContacts(contacts) {
  const listEl = document.getElementById('known-contacts-list');
  if (!contacts.length) {
    listEl.innerHTML = '<p class="empty-state">No known contacts yet. Add people Rupert should recognize by name.</p>';
    return;
  }
  listEl.innerHTML = `
    <table style="width:100%;border-collapse:collapse">
      <thead>
        <tr style="text-align:left;border-bottom:1px solid var(--border)">
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Name</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Email</th>
          <th style="padding:10px 12px;font-size:0.8rem;color:var(--text-muted);font-weight:500">Notes</th>
          <th style="padding:10px 12px"></th>
        </tr>
      </thead>
      <tbody>
        ${contacts.map(c => `
          <tr style="border-bottom:1px solid var(--border)">
            <td style="padding:12px;font-weight:500">${esc(c.name)}</td>
            <td style="padding:12px;font-family:monospace;font-size:0.85rem;color:var(--text-muted)">${esc(c.email)}</td>
            <td style="padding:12px;font-size:0.85rem;color:var(--text-muted)">${c.notes ? esc(c.notes) : '—'}</td>
            <td style="padding:12px;text-align:right;white-space:nowrap">
              <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;margin-right:6px" onclick="editKnownContact(${JSON.stringify(c).replace(/"/g, '&quot;')})">Edit</button>
              <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px;color:var(--red);border-color:rgba(230,101,80,0.3)" onclick="confirmDeleteKnownContact('${esc(c.id)}','${esc(c.name)}')">Delete</button>
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

function showKnownContactForm() {
  _contactBeingEdited = null;
  document.getElementById('kcf-title').textContent          = 'Add Contact';
  document.getElementById('kcf-name').value                 = '';
  document.getElementById('kcf-email').value                = '';
  document.getElementById('kcf-email').disabled             = false;
  document.getElementById('kcf-notes').value                = '';
  document.getElementById('kcf-error').style.display        = 'none';
  document.getElementById('kcf-submit').disabled            = false;
  document.getElementById('kcf-submit').textContent         = 'Save Contact';
  document.getElementById('known-contact-form-card').style.display = '';
  document.getElementById('kcf-name').focus();
}

function editKnownContact(contact) {
  _contactBeingEdited = contact.id;
  document.getElementById('kcf-title').textContent          = 'Edit Contact';
  document.getElementById('kcf-name').value                 = contact.name;
  document.getElementById('kcf-email').value                = contact.email;
  document.getElementById('kcf-email').disabled             = true;
  document.getElementById('kcf-notes').value                = contact.notes || '';
  document.getElementById('kcf-error').style.display        = 'none';
  document.getElementById('kcf-submit').disabled            = false;
  document.getElementById('kcf-submit').textContent         = 'Save Changes';
  document.getElementById('known-contact-form-card').style.display = '';
  document.getElementById('kcf-name').focus();
}

function cancelKnownContactForm() {
  document.getElementById('known-contact-form-card').style.display = 'none';
  _contactBeingEdited = null;
}

async function submitKnownContactForm() {
  const name   = document.getElementById('kcf-name').value.trim();
  const email  = document.getElementById('kcf-email').value.trim().toLowerCase();
  const notes  = document.getElementById('kcf-notes').value.trim();
  const errEl  = document.getElementById('kcf-error');
  const btn    = document.getElementById('kcf-submit');
  errEl.style.display = 'none';

  if (!name || !email) {
    errEl.textContent = 'Name and email are required.'; errEl.style.display = 'block'; return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errEl.textContent = 'Please enter a valid email address.'; errEl.style.display = 'block'; return;
  }

  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    const fn = firebase.functions().httpsCallable('manageKnownContacts');
    await fn({ action: 'upsert', contact: { name, email, ...(notes ? { notes } : {}) } });
    cancelKnownContactForm();
    await loadKnownContacts();
  } catch (err) {
    errEl.textContent = err.message || 'Failed to save. Please try again.';
    errEl.style.display = 'block';
    btn.disabled = false;
    btn.textContent = _contactBeingEdited ? 'Save Changes' : 'Save Contact';
  }
}

async function confirmDeleteKnownContact(id, name) {
  if (!window.confirm(`Remove ${name} from Rupert's known contacts?`)) return;
  try {
    const fn = firebase.functions().httpsCallable('manageKnownContacts');
    await fn({ action: 'delete', contact: { id } });
    await loadKnownContacts();
  } catch (err) {
    alert('Failed to delete contact: ' + (err.message || 'Unknown error'));
  }
}

let _schedPrefs = null;

async function loadSchedulePrefs() {
  const formEl = document.getElementById('schedule-prefs-form');
  if (!formEl) return;
  formEl.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const managePreferences = firebase.functions().httpsCallable('managePreferences');
    const result = await managePreferences({ action: 'getSchedule' });
    _schedPrefs = result.data.prefs;
    renderSchedulePrefs(_schedPrefs);
  } catch (err) {
    formEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load: ${esc(err.message)}</p>`;
  }
}

function renderSchedulePrefs(p) {
  const formEl = document.getElementById('schedule-prefs-form');
  if (!formEl) return;

  const dayWeightRows = DAYS.map(d => {
    const v = p.dayWeights?.[d] ?? 0.5;
    const works = p.workingDays.includes(d);
    return `
      <div style="display:grid;grid-template-columns:72px 1fr 48px;gap:10px;align-items:center;margin-bottom:8px">
        <label style="display:flex;align-items:center;gap:6px;font-size:0.85rem;font-weight:500;cursor:pointer">
          <input type="checkbox" id="sched-wd-${d}" ${works ? 'checked' : ''} style="accent-color:var(--accent);cursor:pointer"
                 onchange="document.getElementById('sched-dw-${d}').disabled=!this.checked" />
          ${DAY_LABELS[d]}
        </label>
        <input type="range" id="sched-dw-${d}" min="0" max="1" step="0.05" value="${v}" ${works ? '' : 'disabled'} aria-label="${DAY_LABELS[d]} preference"
               style="accent-color:var(--accent);cursor:pointer"
               oninput="document.getElementById('sched-dw-${d}-val').textContent=parseFloat(this.value).toFixed(2)" />
        <span id="sched-dw-${d}-val" style="font-size:0.85rem;font-weight:600;color:var(--accent);text-align:right">${parseFloat(v).toFixed(2)}</span>
      </div>`;
  }).join('');

  const renderBlockTable = (blocks, idPrefix) => {
    if (!blocks?.length) return `<p style="font-size:0.85rem;color:var(--text-muted);margin:4px 0 8px">None configured.</p>`;
    return blocks.map((b, i) => `
      <div style="display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--border)">
        <span style="flex:1;font-size:0.9rem">${esc(b.label)}</span>
        <span style="font-size:0.8rem;color:var(--text-muted);min-width:120px">${_fmtHour(b.startHour)}–${_fmtHour(b.endHour)}</span>
        <span style="font-size:0.75rem;padding:2px 7px;border-radius:4px;background:${b.overridable ? 'rgba(59,130,246,0.15)' : 'rgba(239,68,68,0.15)'};color:${b.overridable ? 'var(--accent)' : 'var(--red)'}">${b.overridable ? 'Soft' : 'Hard'}</span>
        <button class="btn btn-ghost" style="font-size:0.75rem;padding:3px 8px;color:var(--red)" onclick="removeScheduleBlock('${idPrefix}',${i})">✕</button>
      </div>`).join('');
  };

  formEl.innerHTML = `
    <div style="display:grid;gap:1.5rem">

      <!-- Day Weights -->
      <div>
        <p style="font-weight:600;font-size:0.85rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.05em;margin:0 0 10px">Working Days and Preference</p>
        <p style="font-size:0.8rem;color:var(--text-muted);margin:0 0 12px">Tick the days you work. PM offers no meeting times on the others. The slider ranks the days: 0.0 = avoid · 1.0 = most preferred.</p>
        ${dayWeightRows}
      </div>

      <hr style="border:none;border-top:1px solid var(--border)">

      <!-- Preferred Window -->
      <div>
        <p style="font-weight:600;font-size:0.85rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.05em;margin:0 0 10px">Preferred Meeting Window</p>
        <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
          <div>
            <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">Earliest (24h)</label>
            <input type="number" id="sched-win-start" min="0" max="23" step="0.5" value="${p.preferredWindow?.startHour ?? {{schedule.preferredWindow.startHour}}}"
                   class="modal-select" style="width:90px" />
          </div>
          <div>
            <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">Latest (24h)</label>
            <input type="number" id="sched-win-end" min="0" max="24" step="0.5" value="${p.preferredWindow?.endHour ?? {{schedule.preferredWindow.endHour}}}"
                   class="modal-select" style="width:90px" />
          </div>
          <div>
            <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">Absolute cutoff (24h)</label>
            <input type="number" id="sched-cutoff" min="0" max="24" step="0.5" value="${p.absoluteCutoff ?? 17}"
                   class="modal-select" style="width:90px" />
          </div>
        </div>
        <p style="font-size:0.78rem;color:var(--text-muted);margin:8px 0 0">Slots outside the preferred window are scored lower but still offered when necessary. Absolute cutoff eliminates slots entirely.</p>
      </div>

      <hr style="border:none;border-top:1px solid var(--border)">

      <!-- Hard Blocks -->
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <div>
            <p style="font-weight:600;font-size:0.85rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.05em;margin:0">Hard Blocks</p>
            <p style="font-size:0.78rem;color:var(--text-muted);margin:2px 0 0">Never scheduled — non-negotiable ({{examples.hardBlockHint}} etc.)</p>
          </div>
          <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px" onclick="addScheduleBlock('hard')">＋ Add</button>
        </div>
        <div id="sched-hard-list">${renderBlockTable(p.hardBlocks, 'hard')}</div>
        <div id="sched-hard-form" style="display:none;margin-top:8px;padding:12px;background:var(--bg-secondary);border-radius:8px">
          ${_blockFormHtml('hard')}
        </div>
      </div>

      <hr style="border:none;border-top:1px solid var(--border)">

      <!-- Soft Blocks -->
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <div>
            <p style="font-weight:600;font-size:0.85rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.05em;margin:0">Soft Blocks</p>
            <p style="font-size:0.78rem;color:var(--text-muted);margin:2px 0 0">Deprioritised but overridable — client emergencies can override</p>
          </div>
          <button class="btn btn-ghost" style="font-size:0.8rem;padding:4px 10px" onclick="addScheduleBlock('soft')">＋ Add</button>
        </div>
        <div id="sched-soft-list">${renderBlockTable(p.softBlocks, 'soft')}</div>
        <div id="sched-soft-form" style="display:none;margin-top:8px;padding:12px;background:var(--bg-secondary);border-radius:8px">
          ${_blockFormHtml('soft')}
        </div>
      </div>

    </div>`;
}

function _blockFormHtml(type) {
  return `
    <div style="display:grid;gap:8px">
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <div>
          <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">Label</label>
          <input id="sched-${type}-label" type="text" class="modal-select" style="width:200px" placeholder="e.g. {{examples.hardBlock}}" />
        </div>
        <div>
          <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">Start (24h)</label>
          <input id="sched-${type}-start" type="number" class="modal-select" style="width:90px" min="0" max="23" step="0.5" placeholder="{{examples.blockStart}}" />
        </div>
        <div>
          <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">End (24h)</label>
          <input id="sched-${type}-end" type="number" class="modal-select" style="width:90px" min="0" max="24" step="0.5" placeholder="{{examples.blockEnd}}" />
        </div>
        ${type === 'soft' ? `<div>
          <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">Override label</label>
          <input id="sched-soft-override" type="text" class="modal-select" style="width:180px" placeholder="e.g. Client emergency" />
        </div>` : ''}
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn btn-ghost" style="font-size:0.8rem" onclick="cancelScheduleBlock('${type}')">Cancel</button>
        <button class="btn btn-create" style="font-size:0.8rem" onclick="saveScheduleBlock('${type}')">Add Block</button>
      </div>
    </div>`;
}

function _fmtHour(h) {
  const whole = Math.floor(h);
  const mins  = Math.round((h - whole) * 60);
  const ampm  = whole >= 12 ? 'pm' : 'am';
  const h12   = whole > 12 ? whole - 12 : whole === 0 ? 12 : whole;
  return mins ? `${h12}:${String(mins).padStart(2,'0')}${ampm}` : `${h12}${ampm}`;
}

function addScheduleBlock(type) {
  document.getElementById(`sched-${type}-form`).style.display = '';
}
function cancelScheduleBlock(type) {
  document.getElementById(`sched-${type}-form`).style.display = 'none';
}

function removeScheduleBlock(type, index) {
  const key = type === 'hard' ? 'hardBlocks' : 'softBlocks';
  if (!_schedPrefs) return;
  _readDays();
  _schedPrefs[key] = (_schedPrefs[key] || []).filter((_, i) => i !== index);
  renderSchedulePrefs(_schedPrefs);
}

function saveScheduleBlock(type) {
  const label     = document.getElementById(`sched-${type}-label`)?.value.trim();
  const startHour = parseFloat(document.getElementById(`sched-${type}-start`)?.value);
  const endHour   = parseFloat(document.getElementById(`sched-${type}-end`)?.value);
  if (!label || isNaN(startHour) || isNaN(endHour)) {
    alert('Label, start, and end are required.');
    return;
  }
  const block = { label, startHour, endHour, overridable: type === 'soft' };
  if (type === 'soft') {
    const override = document.getElementById('sched-soft-override')?.value.trim();
    if (override) block.overrideLabel = override;
  }
  const key = type === 'hard' ? 'hardBlocks' : 'softBlocks';
  _readDays();
  _schedPrefs[key] = [...(_schedPrefs[key] || []), block];
  document.getElementById(`sched-${type}-form`).style.display = 'none';
  renderSchedulePrefs(_schedPrefs);
}

/** Takes the ticks and sliders into the form's data. Saturday and Sunday have a preference only when they are worked. */
function _readDays() {
  if (!_schedPrefs) _schedPrefs = {};
  _schedPrefs.workingDays = DAYS.filter(d => document.getElementById(`sched-wd-${d}`)?.checked);
  _schedPrefs.dayWeights = Object.fromEntries(DAYS
    .filter(d => !['sat', 'sun'].includes(d) || _schedPrefs.workingDays.includes(d))
    .map(d => [d, parseFloat(document.getElementById(`sched-dw-${d}`)?.value ?? '0.5')]));
}

async function saveSchedulePrefs() {
  const btn   = document.getElementById('save-schedule-btn');
  const msgEl = document.getElementById('schedule-save-msg');
  if (!btn) return;
  btn.disabled = true; btn.textContent = 'Saving…';
  msgEl.style.display = 'none';

  try {
    _readDays();
    if (!_schedPrefs.workingDays.length) throw new Error('Tick at least one working day.');
    _schedPrefs.preferredWindow = {
      startHour: parseFloat(document.getElementById('sched-win-start')?.value ?? '{{schedule.preferredWindow.startHour}}'),
      endHour:   parseFloat(document.getElementById('sched-win-end')?.value ?? '{{schedule.preferredWindow.endHour}}'),
    };
    _schedPrefs.absoluteCutoff = parseFloat(document.getElementById('sched-cutoff')?.value ?? '17');

    const managePreferences = firebase.functions().httpsCallable('managePreferences');
    await managePreferences({ action: 'saveSchedule', prefs: _schedPrefs });
    store.workingDays = _schedPrefs.workingDays;
    msgEl.textContent = 'Schedule preferences saved.';
    msgEl.style.color = 'var(--green)';
    msgEl.style.display = 'block';
    setTimeout(() => { msgEl.style.display = 'none'; }, 4000);
  } catch (err) {
    msgEl.textContent = 'Failed to save: ' + (err.message || 'Unknown error');
    msgEl.style.color = 'var(--red)';
    msgEl.style.display = 'block';
  } finally {
    btn.disabled = false; btn.textContent = 'Save Changes';
  }
}

let _clientPrefsOpen = null;

async function openClientPrefs(email, name) {
  _clientPrefsOpen = email;
  const row       = document.getElementById(`client-prefs-row-${CSS.escape(email)}`);
  const container = document.getElementById(`client-prefs-${CSS.escape(email)}`);
  if (!container) return;
  if (row) row.style.display = '';
  container.innerHTML = '<p style="font-size:0.85rem;color:var(--text-muted);padding:8px 0">Loading…</p>';
  container.style.display = '';

  try {
    const managePreferences = firebase.functions().httpsCallable('managePreferences');
    const result = await managePreferences({ action: 'getClientPrefs', email });
    const prefs  = result.data.prefs || {};
    container.innerHTML = _clientPrefsFormHtml(email, prefs);
  } catch (err) {
    container.innerHTML = `<p style="font-size:0.85rem;color:var(--red);padding:8px 0">Failed: ${esc(err.message)}</p>`;
  }
}

function closeClientPrefs(email) {
  const row       = document.getElementById(`client-prefs-row-${CSS.escape(email)}`);
  const container = document.getElementById(`client-prefs-${CSS.escape(email)}`);
  if (container) container.style.display = 'none';
  if (row) row.style.display = 'none';
  _clientPrefsOpen = null;
}

function _clientPrefsFormHtml(email, prefs) {
  const days = DAYS.filter(d => store.workingDays.includes(d) || (prefs.preferredDays || []).includes(d));
  const dayChecks = days.map(d =>
    `<label style="display:flex;align-items:center;gap:5px;font-size:0.85rem;cursor:pointer">
      <input type="checkbox" id="cp-${esc(email)}-${d}" ${(prefs.preferredDays||[]).includes(d) ? 'checked' : ''}
             style="accent-color:var(--accent);cursor:pointer" />
      ${DAY_LABELS[d]}
    </label>`
  ).join('');

  return `
    <div style="padding:12px 0;display:grid;gap:10px">
      <div style="display:flex;gap:16px;flex-wrap:wrap">
        <div>
          <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">No meetings before (HH:MM ${ZONE_LABEL})</label>
          <input id="cp-${esc(email)}-before" type="text" class="modal-select" style="width:100px" placeholder="12:30"
                 value="${esc(prefs.noMeetingsBefore || '')}" />
        </div>
        <div>
          <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">No meetings after (HH:MM ${ZONE_LABEL})</label>
          <input id="cp-${esc(email)}-after" type="text" class="modal-select" style="width:100px" placeholder="17:00"
                 value="${esc(prefs.noMeetingsAfter || '')}" />
        </div>
        <div>
          <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">Client timezone</label>
          <input id="cp-${esc(email)}-tz" type="text" class="modal-select" style="width:180px" placeholder="America/Los_Angeles"
                 value="${esc(prefs.timezone || '')}" />
        </div>
      </div>
      <div>
        <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:6px">Preferred days</label>
        <div style="display:flex;gap:14px;flex-wrap:wrap">${dayChecks}</div>
      </div>
      <div>
        <label style="font-size:0.8rem;color:var(--text-muted);display:block;margin-bottom:4px">Notes (shown in dashboard, used by Rupert)</label>
        <input id="cp-${esc(email)}-notes" type="text" class="modal-select" style="width:100%"
               placeholder="e.g. West coast — never before noon ${ZONE_LABEL}"
               value="${esc(prefs.notes || '')}" />
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn btn-ghost" style="font-size:0.8rem" onclick="clearClientPrefs('${esc(email)}')">Clear All</button>
        <button class="btn btn-ghost" style="font-size:0.8rem" onclick="closeClientPrefs('${esc(email)}')">Cancel</button>
        <button class="btn btn-create" style="font-size:0.8rem" onclick="submitClientPrefs('${esc(email)}')">Save Prefs</button>
      </div>
    </div>`;
}

async function submitClientPrefs(email) {
  const before = document.getElementById(`cp-${email}-before`)?.value.trim() || undefined;
  const after  = document.getElementById(`cp-${email}-after`)?.value.trim()  || undefined;
  const tz     = document.getElementById(`cp-${email}-tz`)?.value.trim()     || undefined;
  const notes  = document.getElementById(`cp-${email}-notes`)?.value.trim()  || undefined;
  const preferredDays = DAYS.filter(d => document.getElementById(`cp-${email}-${d}`)?.checked);

  const prefs = {};
  if (before) prefs.noMeetingsBefore = before;
  if (after)  prefs.noMeetingsAfter  = after;
  if (tz)     prefs.timezone         = tz;
  if (notes)  prefs.notes            = notes;
  if (preferredDays.length) prefs.preferredDays = preferredDays;

  const container = document.getElementById(`client-prefs-${CSS.escape(email)}`);
  try {
    const managePreferences = firebase.functions().httpsCallable('managePreferences');
    await managePreferences({ action: 'saveClientPrefs', email, prefs: Object.keys(prefs).length ? prefs : null });
    container.innerHTML = `<p style="font-size:0.85rem;color:var(--green);padding:6px 0">✓ Saved</p>`;
    setTimeout(() => { container.style.display = 'none'; }, 1500);
  } catch (err) {
    container.innerHTML += `<p style="font-size:0.85rem;color:var(--red)">Failed: ${esc(err.message)}</p>`;
  }
}

async function clearClientPrefs(email) {
  if (!confirm(`Clear all meeting preferences for ${email}?`)) return;
  try {
    const managePreferences = firebase.functions().httpsCallable('managePreferences');
    await managePreferences({ action: 'saveClientPrefs', email, prefs: null });
    closeClientPrefs(email);
  } catch (err) {
    alert('Failed to clear: ' + err.message);
  }
}

const SETTINGS_SCHEMA = [
  {
    section: 'Claude Models',
    fields: [
      { key: 'classificationModel', label: 'Classification Model', type: 'text', hint: 'Opus for email classification' },
      { key: 'chatModel',           label: 'Chat Model',           type: 'text', hint: 'Sonnet for GChat bot' },
      { key: 'draftModel',          label: 'Draft Model',          type: 'text', hint: 'Sonnet for email draft generation' },
    ],
  },
  {
    section: 'Context Windows',
    fields: [
      { key: 'classificationsLimit', label: 'Classifications Limit', type: 'number', hint: 'Recent classifications fed to bot' },
      { key: 'alertsLimit',          label: 'Alerts Limit',          type: 'number', hint: 'Unresolved alerts fed to bot' },
      { key: 'tasksLimit',           label: 'Tasks Limit',           type: 'number', hint: 'ClickUp tasks fetched per query' },
      { key: 'chatHistoryLimit',     label: 'Chat History Limit',    type: 'number', hint: 'Conversation turns kept per session' },
    ],
  },
  {
    section: 'Email & Drafts',
    fields: [
      { key: 'draftTriggerStatuses', label: 'Draft Trigger Statuses', type: 'csv',      hint: 'Comma-separated ClickUp statuses that trigger a draft (e.g. in review, complete). Lists saved under Ticket statuses don’t use it' },
      { key: 'receiptAckEnabled',    label: 'Receipt Ack Enabled',    type: 'checkbox', hint: 'Send immediate receipt on ticket creation' },
      {
        key: 'responseMode', label: 'Response Mode', type: 'select',
        options: ['draft-only', '{{clients.testBrand.slug}}-only', 'automated'],
        optionLabels: [
          'Draft only — all replies held for review',
          '{{clients.testBrand.name}} only — auto-send to test client, drafts for everyone else',
          'Automated — auto-send to all clients (enable after validation)',
        ],
        hint: 'Controls whether Rupert auto-sends replies or holds them as Gmail drafts',
      },
    ],
  },
  {
    section: 'Response Timing',
    hint: 'Human-plausible send delays for auto-sent emails. Disabled = send immediately.',
    fields: [
      { key: 'responseTimingEnabled', label: 'Timing Enabled', type: 'checkbox', hint: 'Master switch — off means all auto-sends go immediately' },
      { key: 'responseTimingMinMinutes', label: 'Standard Min (minutes)', type: 'number', hint: 'Fastest a normal-priority reply goes out (default 15)' },
      { key: 'responseTimingMaxMinutes', label: 'Standard Max (minutes)', type: 'number', hint: 'Slowest a normal-priority reply goes out (default 240 = 4 h)' },
      { key: 'responseTimingUrgencyMin', label: 'Urgent Min (minutes)',   type: 'number', hint: 'High-urgency floor (default 5)' },
      { key: 'responseTimingUrgencyMax', label: 'Urgent Max (minutes)',   type: 'number', hint: 'High-urgency ceiling (default 30)' },
      { key: 'responseTimingUrgencyBypassHours', label: 'Urgent Bypasses Business Hours', type: 'checkbox', hint: 'High-urgency replies ignore the business hours window' },
      {
        key: 'responseTimingDistribution', label: 'Distribution', type: 'select',
        options: ['biased-toward-faster', 'uniform'],
        optionLabels: ['Biased toward faster (recommended — median ~71 min on 15–240 range)', 'Uniform (flat random)'],
        hint: 'Shape of the delay distribution within the min–max range',
      },
      { key: 'responseTimingBusinessHoursEnabled', label: 'Business Hours Only', type: 'checkbox', hint: 'Clip sends to business hours window (no emails at 2 AM)' },
      { key: 'responseTimingBusinessStart', label: 'Business Hours Start', type: 'text', hint: `HH:MM in ${ZONE_LABEL}, e.g. 08:30` },
      { key: 'responseTimingBusinessEnd',   label: 'Business Hours End',   type: 'text', hint: `HH:MM in ${ZONE_LABEL}, e.g. 18:00` },
      { key: 'responseTimingWeekendsOff',   label: 'No Weekend Sends',     type: 'checkbox', hint: 'Hold sends on days off until the next working day. Working days are set under Scheduling' },
    ],
  },
  {
    section: 'Scheduling',
    fields: [
      { key: 'workdayStartHour',      label: 'Workday Start Hour (24h)',   type: 'number', hint: `Earliest slot hour ${ZONE_LABEL} (default 9)` },
      { key: 'workdayEndHour',        label: 'Workday End Hour (24h)',     type: 'number', hint: `Latest slot end hour ${ZONE_LABEL} (default 18)` },
      { key: 'slotStepMinutes',       label: 'Slot Step (minutes)',        type: 'number', hint: 'Slot grid granularity (default 30)' },
      { key: 'unrespondedAlertHours', label: 'Unresponded Alert Hours',   type: 'number', hint: 'Hours before unresponded-email alert fires' },
    ],
  },
  {
    section: 'Calendar',
    fields: [
      { key: 'calendarDaysContext',      label: 'Calendar Days (Chat Context)',    type: 'number' },
      { key: 'calendarDaysSlotFinder',   label: 'Calendar Days (Slot Finder)',     type: 'number' },
      { key: 'calendarMaxResultsChat',   label: 'Max Results (Chat Context)',      type: 'number' },
      { key: 'calendarMaxResultsSlots',  label: 'Max Results (Slot Finder)',       type: 'number' },
    ],
  },
  {
    section: 'ClickUp',
    fields: [
      { key: 'fuzzyMatchThreshold', label: 'Fuzzy Match Threshold (0–1)', type: 'number', step: '0.05', hint: 'Word-overlap ratio required to match an existing task' },
    ],
  },
  {
    section: 'Meetings (Wispr Flow)',
    hint: 'After each calendar meeting with other people, Rupert looks for its Wispr recording. Connect Wispr below.',
    panel: 'wispr',
    fields: [
      { key: 'meetingChecksEnabled',       label: 'Check Meetings',            type: 'checkbox', hint: 'Look for a Wispr summary and transcript after every calendar meeting with other people' },
      { key: 'meetingCheckDelaysMinutes',  label: 'Check After (minutes)',     type: 'numbers',  hint: 'Minutes after the meeting ends to look, comma-separated (default 20, 60, 180). After the last one, a meeting with no recording gets a note.' },
      { key: 'meetingSummaryDraftsEnabled', label: 'Summary Draft to Attendees', type: 'checkbox', hint: 'Put Wispr\'s summary in a Gmail draft to all attendees once it is ready. Never sent.' },
      { key: 'meetingTriageEnabled',       label: 'Suggest Ticket Runs',       type: 'checkbox', hint: 'Rupert reads each summary and suggests a transcript-to-ClickUp run when a discussed project has a ClickUp list. Nothing runs until you ask.' },
    ],
  },
  {
    section: 'SMS',
    fields: [
      { key: 'smsBatchWindowMinutes',  label: 'SMS Batch Window (minutes)', type: 'number', hint: 'Merge consecutive SMS within this window' },
      { key: 'smsConfidenceThreshold', label: 'SMS Confidence Threshold (0–1)', type: 'number', step: '0.05', hint: 'Below this score, ask {{operator.name}} to classify manually' },
    ],
  },
  {
    section: 'Email Filtering',
    fields: [
      { key: 'spamFilterEnabled',         label: 'Spam Filter',              type: 'checkbox', hint: 'Detect spam, promotional, and cold-sales emails — move to Rupert-Monitored folder and mark read' },
      { key: 'employeeMonitoringEnabled', label: 'Employee Monitoring',      type: 'checkbox', hint: 'Monitor ex-employee emails — flag business emails you\'re not CC\'d on; archive everything else' },
      { key: 'monitoredEmployees',        label: 'Monitored Employee Emails', type: 'csv',     hint: 'Comma-separated ex-employee addresses to monitor (e.g. {{examples.formerEmployeeEmail}})' },
      { key: 'spamFilterWhitelist',       label: 'Spam Filter Whitelist',    type: 'csv',      hint: 'Senders that always bypass the spam filter. Supports full addresses ({{examples.allowlistEmail}}) or domains (@{{examples.allowlistDomain}})' },
    ],
  },
];

let _settingsBaseline = new Map();

function _settingControlState(field, el) {
  return field.type === 'checkbox' ? el.checked : el.value;
}

async function _loadWisprPanel() {
  const el = document.getElementById('wispr-panel');
  if (!el) return;
  let s;
  try {
    s = (await firebase.functions().httpsCallable('manageWisprMeetings')({ action: 'status' })).data;
  } catch (err) {
    el.innerHTML = `<p class="empty-state" style="color:var(--red)">Could not read the Wispr connection: ${esc(err.message)}</p>`;
    return;
  }
  const wispr = s.wispr ?? {};
  const label = { connected: '🟢 Connected', disconnected: '🔴 Signed out', pending: '⚪ Sign-in not finished', never: '⚪ Not connected' }[wispr.status] ?? esc(wispr.status);
  const since = wispr.lastRefreshAtMs ? ` · token refreshed ${new Date(wispr.lastRefreshAtMs).toLocaleString(undefined, { timeZone: ZONE })}` : '';
  const err = wispr.status === 'disconnected' && wispr.lastError ? `<div style="font-size:0.8rem;color:var(--red)">${esc(wispr.lastError)}</div>` : '';
  const watch = s.watch?.started
    ? `🟢 Calendar watch live until ${new Date(s.watch.expirationMs).toLocaleString(undefined, { timeZone: ZONE })}`
    : '⚪ Calendar watch not started';
  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 0">
      <span style="font-size:0.9rem">${label}${esc(since)}</span>
      <button class="btn btn-primary" onclick="window._wisprConnect()">${wispr.status === 'connected' ? 'Reconnect' : 'Connect Wispr'}</button>
      <button class="btn" onclick="window._wisprCopyLink()">Copy sign-in link</button>
    </div>${err}
    <div id="wispr-link-box" style="display:none;padding:6px 0">
      <input id="wispr-link" type="text" readonly style="width:100%;font-size:0.75rem" onclick="this.select()">
    </div>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 0">
      <span style="font-size:0.9rem">${watch}</span>
      <button class="btn" onclick="window._wisprStartWatch()">${s.watch?.started ? 'Restart watch' : 'Start watch'}</button>
    </div>
    <div id="wispr-panel-msg" style="font-size:0.8rem;color:var(--text-muted)"></div>`;
}

window._wisprConnect = async function () {
  const msg = document.getElementById('wispr-panel-msg');
  const tab = window.open('about:blank', '_blank');
  try {
    const { url } = (await firebase.functions().httpsCallable('manageWisprMeetings')({ action: 'connect' })).data;
    if (tab) tab.location.href = url; else window.location.href = url;
    if (msg) msg.textContent = 'Sign in to Wispr in the new tab, then come back and reload this page.';
  } catch (err) {
    tab?.close();
    if (msg) msg.textContent = 'Could not start the Wispr sign-in: ' + err.message;
  }
};

window._wisprCopyLink = async function () {
  const msg = document.getElementById('wispr-panel-msg');
  if (msg) msg.textContent = 'Making a sign-in link…';
  try {
    const { url } = (await firebase.functions().httpsCallable('manageWisprMeetings')({ action: 'connect' })).data;
    const box = document.getElementById('wispr-link-box');
    const input = document.getElementById('wispr-link');
    if (input) input.value = url;
    if (box) box.style.display = '';
    let copied = false;
    try { await navigator.clipboard.writeText(url); copied = true; } catch { input?.select(); }
    if (msg) msg.textContent = (copied ? 'Link copied. ' : 'Copy the link above. ')
      + 'Paste it into the browser you sign in with, before opening it anywhere else, and finish the sign-in there. It lasts 15 minutes; then reload this page.';
  } catch (err) {
    if (msg) msg.textContent = 'Could not make a Wispr sign-in link: ' + err.message;
  }
};

window._wisprStartWatch = async function () {
  const msg = document.getElementById('wispr-panel-msg');
  if (msg) msg.textContent = 'Starting the calendar watch…';
  try {
    await firebase.functions().httpsCallable('manageWisprMeetings')({ action: 'startWatch' });
    _loadWisprPanel();
  } catch (err) {
    if (msg) msg.textContent = 'Could not start the calendar watch: ' + err.message;
  }
};

async function loadSettingsTab() {
  const formEl = document.getElementById('settings-form');
  if (!formEl) return;
  _settingsBaseline = new Map();
  formEl.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const getAppConfig = firebase.functions().httpsCallable('getAppConfig');
    const result = await getAppConfig();
    const cfg    = result.data;
    renderSettingsForm(cfg);
  } catch (err) {
    formEl.innerHTML = `<p class="empty-state" style="color:var(--red)">Failed to load config: ${esc(err.message)}</p>`;
  }
}

function renderSettingsForm(cfg) {
  const formEl = document.getElementById('settings-form');
  let html = '';

  for (const group of SETTINGS_SCHEMA) {
    html += `<div style="margin-bottom:1.5rem">`;
    html += `<p style="font-weight:600;font-size:0.9rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.05em;margin:0 0 0.75rem">${esc(group.section)}</p>`;
    html += `<div style="display:grid;gap:12px">`;

    for (const field of group.fields) {
      const val = cfg[field.key];
      html += `<div style="display:grid;grid-template-columns:260px 1fr;gap:12px;align-items:start">`;
      html += `<div>`;
      html += `<label style="font-size:0.9rem;font-weight:500;display:block">${esc(field.label)}</label>`;
      if (field.hint) html += `<p style="font-size:0.78rem;color:var(--text-muted);margin:2px 0 0">${esc(field.hint)}</p>`;
      html += `</div>`;

      if (field.type === 'locked') {
        html += `<div style="font-size:0.85rem;color:var(--text-muted);padding:8px 0">${esc(field.hint || 'Locked')}</div>`;
      } else if (field.type === 'range') {
        const rangeVal = val ?? field.min ?? 0;
        const [labelLow, , labelHigh] = field.labels || ['', '', ''];
        html += `<div style="display:flex;align-items:center;gap:10px;padding:6px 0">
          <span style="font-size:0.75rem;color:var(--text-muted);min-width:72px">${esc(labelLow)}</span>
          <input type="range" id="setting-${esc(field.key)}" min="${field.min ?? 0}" max="${field.max ?? 10}" value="${rangeVal}"
                 style="flex:1;accent-color:var(--accent);cursor:pointer"
                 oninput="document.getElementById('setting-${esc(field.key)}-val').textContent=this.value" />
          <span style="font-size:0.75rem;color:var(--text-muted);min-width:72px;text-align:right">${esc(labelHigh)}</span>
          <span id="setting-${esc(field.key)}-val" style="min-width:28px;text-align:center;font-weight:700;font-size:1rem;color:var(--accent)">${rangeVal}</span>
        </div>`;
      } else if (field.type === 'checkbox') {
        html += `<label style="display:flex;align-items:center;gap:8px;padding:8px 0;cursor:pointer">
          <input type="checkbox" id="setting-${esc(field.key)}" ${val ? 'checked' : ''} style="width:16px;height:16px;cursor:pointer;accent-color:var(--accent)" />
          <span style="font-size:0.9rem">${val ? 'Enabled' : 'Disabled'}</span>
        </label>`;
      } else if (field.type === 'select') {
        html += `<select id="setting-${esc(field.key)}" class="modal-select" style="width:100%;max-width:240px">`;
        (field.options || []).forEach((opt, i) => {
          const label = field.optionLabels ? field.optionLabels[i] : opt;
          html += `<option value="${esc(opt)}" ${val === opt ? 'selected' : ''}>${esc(label || opt)}</option>`;
        });
        html += `</select>`;
      } else if (field.type === 'csv' || field.type === 'numbers') {
        const csvVal = Array.isArray(val) ? val.join(', ') : (val || '');
        html += `<input id="setting-${esc(field.key)}" type="text" class="modal-select" style="width:100%" value="${esc(csvVal)}" />`;
      } else if (field.type === 'textarea') {
        html += `<textarea id="setting-${esc(field.key)}" class="modal-textarea" rows="3" style="width:100%;max-width:300px;font-family:monospace;font-size:0.85rem">${esc(String(val ?? ''))}</textarea>`;
      } else if (field.type === 'number') {
        html += `<input id="setting-${esc(field.key)}" type="number" class="modal-select" style="width:100%;max-width:140px" value="${esc(String(val ?? ''))}" ${field.step ? `step="${field.step}"` : ''} />`;
      } else {
        html += `<input id="setting-${esc(field.key)}" type="text" class="modal-select" style="width:100%" value="${esc(String(val ?? ''))}" />`;
      }

      html += `</div>`;
    }

    html += `</div>`;
    if (group.panel === 'wispr') html += `<div id="wispr-panel" style="margin-top:12px"><p class="empty-state">Loading Wispr connection…</p></div>`;
    html += `</div>`;
    html += `<hr style="border:none;border-top:1px solid var(--border);margin-bottom:1.5rem">`;
  }

  formEl.innerHTML = html;
  _loadWisprPanel();
  const baseline = new Map();
  for (const { fields } of SETTINGS_SCHEMA) {
    for (const field of fields) {
      const el = document.getElementById(`setting-${field.key}`);
      if (field.type !== 'locked' && el) baseline.set(field.key, _settingControlState(field, el));
    }
  }
  _settingsBaseline = baseline;
}

async function saveSettings() {
  const btn    = document.getElementById('save-settings-btn');
  const msgEl  = document.getElementById('settings-save-msg');
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = 'Saving…';
  msgEl.style.display = 'none';

  try {
    const updates = {};
    const baseline = _settingsBaseline;
    const submitted = new Map();
    for (const group of SETTINGS_SCHEMA) {
      for (const field of group.fields) {
        if (field.type === 'locked') continue;
        const el = document.getElementById(`setting-${field.key}`);
        if (!el || !baseline.has(field.key)) continue;
        const edit = _settingControlState(field, el);
        if (edit === baseline.get(field.key)) continue;
        submitted.set(field.key, edit);

        if (field.type === 'checkbox') {
          updates[field.key] = el.checked;
        } else if (field.type === 'range') {
          updates[field.key] = parseInt(el.value, 10);
        } else if (field.type === 'csv') {
          updates[field.key] = el.value.split(',').map(s => s.trim()).filter(Boolean);
        } else if (field.type === 'numbers') {
          const values = el.value.split(',').map(s => s.trim()).filter(Boolean).map(Number);
          if (!values.length || values.some(v => !Number.isInteger(v) || v <= 0)) throw new Error(`Enter whole minutes, comma-separated, for ${field.label}.`);
          updates[field.key] = values;
        } else if (field.type === 'textarea') {
          updates[field.key] = el.value;
        } else if (field.type === 'number') {
          if (!el.value || !Number.isFinite(Number(el.value))) throw new Error(`Enter a number for ${field.label}.`);
          updates[field.key] = Number(el.value);
        } else {
          updates[field.key] = el.value.trim();
        }
      }
    }

    if (submitted.size) {
      const updateAppConfig = firebase.functions().httpsCallable('updateAppConfig');
      await updateAppConfig(updates);
      for (const [key, value] of submitted) baseline.set(key, value);
    }
    msgEl.style.color = '';
    msgEl.textContent   = submitted.size ? 'Settings saved. Changes propagate within 5 minutes.' : 'No settings changes to save.';
    msgEl.style.display = 'block';
    setTimeout(() => { msgEl.style.display = 'none'; }, 5000);
  } catch (err) {
    msgEl.textContent   = 'Failed to save: ' + (err.message || 'Unknown error');
    msgEl.style.color   = 'var(--red)';
    msgEl.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Changes';
  }
}

async function loadTrainingCorpus() {
  const el = document.getElementById('training-corpus-panel');
  const badge = document.getElementById('corpus-count-badge');
  if (!el) return;

  try {
    const fn  = firebase.functions().httpsCallable('getTrainingCorpusStats');
    const res = await fn({});
    const { total, oldestSavedAt, newestSavedAt, recent } = res.data;

    if (badge) badge.textContent = `${total} entries`;

    if (total === 0) {
      el.innerHTML = '<p class="empty-state">No entries yet — corpus grows as you send emails on untracked threads.</p>';
      return;
    }

    const fmtDate = iso => iso ? iso.slice(0, 10) : '—';
    const ago = iso => {
      if (!iso) return '—';
      const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
      if (min < 60)   return `${min}m ago`;
      if (min < 1440) return `${Math.floor(min / 60)}h ago`;
      return `${Math.floor(min / 1440)}d ago`;
    };

    el.innerHTML = `
      <div style="display:flex;gap:24px;margin-bottom:14px;font-size:0.82rem;color:var(--text-muted)">
        <span><strong style="color:var(--text)">${total}</strong> total entries</span>
        <span>Oldest: <strong style="color:var(--text)">${fmtDate(oldestSavedAt)}</strong></span>
        <span>Newest: <strong style="color:var(--text)">${fmtDate(newestSavedAt)}</strong> (${ago(newestSavedAt)})</span>
      </div>
      <div style="font-size:0.78rem;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-bottom:6px">Most recent 30</div>
      <div style="border:1px solid var(--border);border-radius:8px;overflow:hidden">
        ${recent.map((e, i) => `
          <div style="display:flex;gap:12px;align-items:baseline;padding:7px 12px;${i % 2 === 0 ? 'background:var(--surface-2)' : ''}">
            <span style="color:var(--text-muted);font-size:0.75rem;min-width:68px">${fmtDate(e.savedAt)}</span>
            <span style="font-size:0.82rem;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(e.subject)}</span>
            <span style="font-size:0.75rem;color:var(--text-muted);max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(e.to)}">${esc(e.to)}</span>
          </div>
        `).join('')}
      </div>
    `;
  } catch (err) {
    if (el) el.innerHTML = `<p class="empty-state" style="color:var(--red)">Error: ${esc(err.message)}</p>`;
  }
}

async function loadPersonasSection() {
  const el = document.getElementById('personas-list');
  if (!el) return;
  el.innerHTML = '<p class="empty-state">Loading…</p>';

  try {
    const listPersonas = firebase.functions().httpsCallable('listPersonas');
    const res = await listPersonas({});
    const personas = res.data.personas ?? [];

    if (personas.length === 0) {
      el.innerHTML = '<p class="empty-state">No personas yet — they are auto-extracted the first time Rupert drafts a reply to a new recipient.</p>';
      return;
    }

    const confidenceDot = c => c === 'high' ? '●' : c === 'medium' ? '◑' : '○';
    const confidenceColor = c => c === 'high' ? 'var(--green)' : c === 'medium' ? 'var(--amber-base)' : 'var(--text-muted)';
    const formalityBadge = f => `<span style="font-size:0.72rem;padding:2px 6px;border-radius:4px;background:var(--surface-2);color:var(--text-muted)">${f}</span>`;
    const ago = iso => {
      if (!iso) return '—';
      const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
      if (min < 60) return `${min}m ago`;
      if (min < 1440) return `${Math.floor(min / 60)}h ago`;
      return `${Math.floor(min / 1440)}d ago`;
    };

    el.innerHTML = personas.map(p => `
      <div style="border:1px solid var(--border);border-radius:8px;padding:14px 16px;margin-bottom:10px">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap">
          <div>
            <span style="font-weight:600;font-size:0.88rem">${esc(p.recipientName)}</span>
            <span style="color:var(--text-muted);font-size:0.8rem;margin-left:8px">${esc(p.recipientEmail)}</span>
            <span style="margin-left:8px">${formalityBadge(p.formality)}</span>
            <span style="margin-left:8px;font-size:0.8rem" title="${p.confidence} confidence" style="color:${confidenceColor(p.confidence)}">${confidenceDot(p.confidence)}</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <span style="font-size:0.75rem;color:var(--text-muted)">${p.sourceMessageCount} msgs · ${ago(p.lastUpdatedAt)}</span>
            <button class="btn btn-ghost btn-sm" onclick="extractPersonaForContact('${esc(p.recipientEmail)}','${esc(p.brandId)}',this)">↺ Refresh</button>
          </div>
        </div>
        ${p.detectedPatterns?.length ? `
          <ul style="margin:8px 0 8px 16px;padding:0;font-size:0.8rem;color:var(--text-muted)">
            ${p.detectedPatterns.map(pat => `<li>${esc(pat)}</li>`).join('')}
          </ul>` : ''}
        <div style="margin-top:8px;display:flex;gap:8px;align-items:center">
          <input type="text" value="${esc(p.manualNotes ?? '')}"
            placeholder="Manual notes (preserved across re-extractions)…"
            style="flex:1;font-size:0.8rem;padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text)"
            data-persona-id="${esc(p.id)}"
            onchange="savePersonaNotes('${esc(p.id)}', this.value, this)" />
        </div>
      </div>
    `).join('');
  } catch (err) {
    el.innerHTML = `<p class="empty-state" style="color:var(--red)">Error loading personas: ${esc(err.message)}</p>`;
  }
}

async function extractPersonaForContact(recipientEmail, brandId, btn) {
  const orig = btn.textContent;
  btn.disabled = true; btn.textContent = 'Extracting…';
  try {
    const fn = firebase.functions().httpsCallable('extractPersonaCallable');
    const res = await fn({ recipientEmail, brandId });
    btn.textContent = `✓ ${res.data.confidence}`;
    setTimeout(() => loadPersonasSection(), 800);
  } catch (err) {
    btn.textContent = 'Error';
    setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 2500);
    console.error('extractPersona error', err);
  }
}

async function savePersonaNotes(personaId, notes, inputEl) {
  try {
    const fn = firebase.functions().httpsCallable('updatePersonaNotes');
    await fn({ personaId, manualNotes: notes });
    inputEl.style.borderColor = 'var(--green)';
    setTimeout(() => { inputEl.style.borderColor = ''; }, 1500);
  } catch (err) {
    inputEl.style.borderColor = 'var(--red)';
    console.error('savePersonaNotes error', err);
  }
}

window.loadConfigTab        = loadConfigTab;
window.loadSchedulePrefs    = loadSchedulePrefs;
window.saveSchedulePrefs    = saveSchedulePrefs;
window.addScheduleBlock     = addScheduleBlock;
window.cancelScheduleBlock  = cancelScheduleBlock;
window.saveScheduleBlock    = saveScheduleBlock;
window.removeScheduleBlock  = removeScheduleBlock;
window.openClientPrefs      = openClientPrefs;
window.closeClientPrefs     = closeClientPrefs;
window.submitClientPrefs    = submitClientPrefs;
window.clearClientPrefs     = clearClientPrefs;
window.editSender           = editSender;
window.cancelSenderForm     = cancelSenderForm;
window.submitSenderForm     = submitSenderForm;
window.confirmDeleteSender  = confirmDeleteSender;
window.editBrand            = editBrand;
window.cancelBrandForm      = cancelBrandForm;
window.submitBrandForm      = submitBrandForm;
window.confirmDeleteBrand   = confirmDeleteBrand;
window.editClickUpList      = editClickUpList;
window.cancelListForm       = cancelListForm;
window.submitListForm       = submitListForm;
window.confirmDeleteList    = confirmDeleteList;
window.showSmsSenderForm    = showSmsSenderForm;
window.editSmsSender        = editSmsSender;
window.cancelSmsSenderForm  = cancelSmsSenderForm;
window.submitSmsSenderForm  = submitSmsSenderForm;
window.toggleSmsSender      = toggleSmsSender;
window.showKnownContactForm    = showKnownContactForm;
window.editKnownContact        = editKnownContact;
window.cancelKnownContactForm  = cancelKnownContactForm;
window.submitKnownContactForm  = submitKnownContactForm;
window.confirmDeleteKnownContact = confirmDeleteKnownContact;
window.loadSettingsTab         = loadSettingsTab;
window.saveSettings            = saveSettings;
window.loadTrainingCorpus      = loadTrainingCorpus;
window.loadPersonasSection     = loadPersonasSection;
window.extractPersonaForContact = extractPersonaForContact;
window.savePersonaNotes        = savePersonaNotes;
