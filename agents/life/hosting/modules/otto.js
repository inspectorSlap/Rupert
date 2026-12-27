// ─── Otto — __CHILD__'s kiosk, from the parent's side (rebuilt 2026-11-13) ──────────────────────────────────────

// one-to-one onto what Otto really has (schedule v2: day types · weekly activities · per-week changes · one-off

//   • This week — Sun–Sat like the kiosk, all 7 days compiled at once (was one at a time). Tap a day: its kiosk

//   • Activities — the weekly fixtures, edited in place (hidden resolver fields are preserved on edit).
//   • Everyday rhythm — the four day types; saving also keeps the kiosk's own screen timing in step (server side).

// This page only says what should change; Life (src/otto/change.ts) builds it, saves it and checks it.
// Every write is verified against what Otto compiles or stores afterwards — a 200 is not success, the change
// landing is. "Cancel" an activity is a skip of that week's occurrence: Otto ignores one-off cancels for fixtures.
// Every write carries the revision of the schedule it was built from (when Otto has revisions, otto #53). If Otto

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

let _fns = null;
let _sched = null;          // { revision?, tz, baseline, fixtures[], occurrences[], oneoffs[], updatedAt }
let _days = {};             // date → { phases, flags } | { error }
let _week = 0;              // weeks from this one
let _open = null;           // the date whose panel is open
let _mail = null;
let _res = {};              // section → { ok, msg } (the last action's verified result)
let _busy = '';             // the section a write is running in

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FRAME_NAME = { school: 'School days', friday: 'Fridays', open: 'Saturdays and days off', sunday: 'Sundays' };

const esc = s => s == null ? '' : String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const todayET = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const dnum = iso => Math.floor(Date.parse(`${iso}T12:00:00Z`) / 864e5);
const diso = n => new Date(n * 864e5).toISOString().slice(0, 10);
const addDays = (iso, n) => diso(dnum(iso) + n);
const wdOf = iso => new Date(`${iso}T12:00:00Z`).getUTCDay();
const dlabel = iso => `${DAY[wdOf(iso)]} ${MON[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;
const weekStart = iso => addDays(iso, -wdOf(iso));
const toMin = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : null; };
function t12(s) {
  const m = toMin(s); if (m == null) return s || '';
  const h = Math.floor(m / 60), mi = m % 60;
  return `${h % 12 || 12}${mi ? ':' + String(mi).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
}
const dur = m => { m = +m || 0; return m >= 60 && m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`; };
const daysText = days => {
  const d = (days || []).map(Number).sort();
  if (d.join() === '1,2,3,4,5') return 'Weekdays';
  if (d.join() === '0,6') return 'Weekends';
  if (d.length === 7) return 'Every day';
  if (d.length >= 3 && d[d.length - 1] - d[0] === d.length - 1) return `${DAY[d[0]]}–${DAY[d[d.length - 1]]}`;
  return d.map(i => DAY[i]).join(', ');
};
const list = k => Array.isArray(_sched && _sched[k]) ? _sched[k] : [];
// The schedule's revision, when this Otto has one (older Otto returns none, and then none is sent).
const revisionOf = s => (s && Number.isSafeInteger(s.revision) && s.revision >= 0) ? s.revision : undefined;

// ── what a one-off is, and who made it ──
function oneOffWhat(o) {
  if (o.kind === 'note') return o.scope === 'week' ? 'Note, all week' : 'Note';
  const op = (o.ops || [])[0] || {};
  if (op.op === 'setFrame') return op.frame === 'open' ? 'No school' : `Day type: ${op.frame}`;
  if (op.op === 'adjustSchool') return [op.start && `school from ${t12(op.start)}`, op.end && `out at ${t12(op.end)}`, op.wake && `wake ${t12(op.wake)}`].filter(Boolean).join(', ') || 'School times';
  if (op.op === 'insert') return `Event${op.block && op.block.place && op.block.place.at ? ` at ${t12(op.block.place.at)}` : ''}`;
  if (op.op === 'cancel') return 'Removed from the day';
  if (op.op === 'replace') return 'Changed block';
  return 'Change';
}
const oneOffWho = o => String(o.id || '').startsWith('mail-') ? 'school email' : o.source === 'calendar' ? 'your calendar' : 'you';
const frameOf = date => {
  const set = list('oneoffs').filter(o => o.date === date).flatMap(o => o.ops || []).find(op => op.op === 'setFrame');
  return set ? set.frame : ((_sched.baseline && _sched.baseline.dayFrame) || {})[String(wdOf(date))];
};
const notesFor = date => list('oneoffs').filter(o => o.kind === 'note' && (o.date === date || (o.scope === 'week' && weekStart(o.date) === weekStart(date))));
const fixtureById = id => list('fixtures').find(f => f.id === id);

// ─── entry ────────────────────────────────────────────────────────────────────────────────────────────────────
export async function loadOttoTab(db, fns) {
  _fns = fns;
  const c = document.getElementById('otto-tab-content');
  if (!c) return;
  if (!c._otBound) { c.addEventListener('click', onClick); c.addEventListener('change', onChange); c._otBound = true; }
  if (!_sched) c.innerHTML = '<p class="empty-state">Asking Otto for the schedule…</p>';
  const mailP = _fns.httpsCallable('ottoSchoolMail')({}).then(r => { _mail = r.data || null; }, e => { _mail = _mail || { error: e && e.message ? e.message : String(e) }; });
  try {
    _sched = (await _fns.httpsCallable('ottoGetSchedule')()).data || {};
  } catch (e) {
    c.innerHTML = `<p class="empty-state">Couldn't reach Otto: ${esc(e && e.message ? e.message : e)}</p><button class="ds-btn" data-ot="reload">Try again</button>`;
    return;
  }
  render();
  loadWeek();
  mailP.then(render);
}

// all 7 days of the shown week at once; each day draws as it arrives
async function loadWeek(only) {
  const start = addDays(weekStart(todayET()), 7 * _week);
  const dates = only ? [only] : Array.from({ length: 7 }, (_, i) => addDays(start, i));
  dates.forEach(d => { if (!only) delete _days[d]; });
  if (!only) render();
  await Promise.all(dates.map(date => _fns.httpsCallable('ottoPreviewDay')({ date })
    .then(r => { _days[date] = r.data || { phases: [] }; }, e => { _days[date] = { error: e && e.message ? e.message : String(e) }; })
    .then(() => paintDay(date))));
}

function meta() {
  const u = _sched && _sched.updatedAt ? new Date(_sched.updatedAt) : null;
  const el = document.getElementById('otto-meta');
  if (el) el.textContent = u && !isNaN(u) ? `__CHILD__ · schedule changed ${u.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : '__CHILD__';
}

function render(keepDrafts = true) {
  const c = document.getElementById('otto-tab-content');
  if (!c || !_sched) return;
  meta();
  // keep open editors open, with what was typed in them, across a redraw (not after a stale save: those values
  // were typed over a schedule that has since changed, so the editors show what Otto has now)
  const keyOf = d => d.dataset.fx ? `fx:${d.dataset.fx}` : d.dataset.frame ? `fr:${d.dataset.frame}` : null;
  const kept = (keepDrafts ? [...c.querySelectorAll('details[open]')] : []).map(d => ({ k: keyOf(d), vals: [...d.querySelectorAll('[data-f]')].map(el => [el.dataset.f, el.type === 'checkbox' ? el.checked : el.value]) })).filter(x => x.k);
  c.innerHTML = `<div class="ot">${weekTile()}<div class="dgrid sg-grid ot-grid">${comingTile()}${activitiesTile()}${rhythmTile()}${mailTile()}${messageTile()}</div></div>`;
  for (const { k, vals } of kept) {
    const d = c.querySelector(k.startsWith('fx:') ? `details[data-fx="${k.slice(3)}"]` : `details[data-frame="${k.slice(3)}"]`);
    if (!d) continue;
    d.open = true;
    for (const [f, v] of vals) { const el = d.querySelector(`[data-f="${f}"]`); if (el) { if (el.type === 'checkbox') el.checked = v; else el.value = v; } }
  }
}
const resInner = k => _res[k] ? `<p class="ot-res ${_res[k].ok ? 'ok' : 'bad'}">${esc(_res[k].msg)}</p>` : '';
const resLine = k => `<div id="ot-res-${k}">${resInner(k)}</div>`;

// ─── This week ────────────────────────────────────────────────────────────────────────────────────────────────
function weekTile() {
  const start = addDays(weekStart(todayET()), 7 * _week), end = addDays(start, 6);
  // on a phone the week is a list: the open day's panel goes right under that day, not under all seven
  const inline = window.matchMedia('(max-width: 900px)').matches;
  const cells = Array.from({ length: 7 }, (_, i) => addDays(start, i)).map(d => `<button class="ot-day${d === todayET() ? ' today' : ''}${dnum(d) < dnum(todayET()) ? ' past' : ''}${d === _open ? ' open' : ''}" data-ot="day" data-date="${d}" id="ot-day-${d}">${dayCell(d)}</button>${inline && d === _open ? dayPanel(d) : ''}`).join('');
  return `<article class="fcard dtile ot-weektile" style="--c:var(--accent)">
    <div class="c-label"><span class="c-kind">${_week === 0 ? 'This week' : _week === 1 ? 'Next week' : _week === -1 ? 'Last week' : 'Week of'}</span>
      <span class="c-when ot-nav"><button class="ds-btn" data-ot="wk" data-d="-1" aria-label="Previous week">‹</button><span>${esc(`${MON[+start.slice(5, 7) - 1]} ${+start.slice(8, 10)} – ${MON[+end.slice(5, 7) - 1]} ${+end.slice(8, 10)}`)}</span><button class="ds-btn" data-ot="wk" data-d="1" aria-label="Next week">›</button>${_week ? '<button class="ds-btn" data-ot="wk" data-d="0">Today</button>' : ''}</span></div>
    <div class="ot-week">${cells}</div>
    ${_open && dnum(_open) >= dnum(start) && dnum(_open) <= dnum(end) ? (inline ? '' : dayPanel(_open)) : '<p class="ot-hint">Tap a day to see __CHILD__\'s timeline and change it.</p>'}
  </article>`;
}

function dayCell(date) {
  const d = _days[date];
  const head = `<span class="ot-dh"><b>${DAY[wdOf(date)]}</b><span>${+date.slice(8, 10)}</span></span>`;
  const notes = notesFor(date).map(n => `<span class="ot-note">${esc(n.label)}</span>`).join('');
  if (!d) return `${head}<span class="ot-dl ot-wait">compiling…</span>${notes}`;
  if (d.error) return `${head}<span class="ot-dl ot-wait">couldn't compile</span>${notes}`;
  const ph = (d.phases || []).filter(p => p.kind !== 'free');
  const frame = frameOf(date);
  const school = ph.find(p => p.kind === 'school');
  const def = ((_sched.baseline && _sched.baseline.dayFrame) || {})[String(wdOf(date))];
  const type = school ? `School ${t12(school.start)}–${t12(school.end)}` : (def === 'school' || def === 'friday') ? 'No school' : 'Weekend';
  const acts = ph.filter(p => ['sport', 'rec'].includes(p.kind)).map(p => `<span class="ot-dl"><b>${esc(t12(p.start))}</b> ${esc(p.label)}</span>`).join('');
  const bed = ph.find(p => p.kind === 'bed');
  const flags = (d.flags || []).length ? `<span class="ot-flag">${esc((d.flags[0].message || d.flags[0].code || 'Check this day').slice(0, 60))}</span>` : '';
  return `${head}<span class="ot-type${school ? '' : ' off'}">${esc(type)}</span>${acts}${bed ? `<span class="ot-dl ot-bed">Bed ${esc(t12(bed.start))}</span>` : ''}${notes}${flags}`;
}
function paintDay(date) {
  const el = document.getElementById(`ot-day-${date}`);
  if (el) el.innerHTML = dayCell(date);
  if (date === _open) { const p = document.querySelector('.ot-panel'); if (p) p.outerHTML = dayPanel(date); }
}

// the open day: its kiosk timeline, and what can change on that date
function dayPanel(date) {
  const d = _days[date] || {};
  const ph = (d.phases || []).filter(p => p.kind !== 'free');
  const timeline = d.error ? `<p class="dt-empty">Couldn't compile this day: ${esc(d.error)}</p>`
    : !_days[date] ? '<p class="dt-empty">Compiling…</p>'
    : ph.map(p => `<div class="ot-ph k-${esc(p.kind)}"><span class="ot-pt">${esc(t12(p.start))}${p.end && p.end !== p.start ? `–${esc(t12(p.end))}` : ''}</span><span class="ot-pl"><b>${esc(p.label)}</b>${p.detail ? `<small>${esc(p.detail)}</small>` : ''}</span></div>`).join('') || '<p class="dt-empty">Nothing scheduled.</p>';
  const ones = list('oneoffs').filter(o => o.date === date);
  const dayOff = ones.find(o => (o.ops || []).some(op => op.op === 'setFrame' && op.frame === 'open'));
  const half = ones.find(o => (o.ops || []).some(op => op.op === 'adjustSchool'));
  const school = ph.find(p => p.kind === 'school');
  const def = ((_sched.baseline && _sched.baseline.dayFrame) || {})[String(wdOf(date))];
  const isSchoolDay = def === 'school' || def === 'friday';
  const fxToday = list('fixtures').filter(f => {
    const occ = list('occurrences').find(o => o.fixtureId === f.id && o.date === date);
    return occ || (f.recur && (f.recur.days || []).map(Number).includes(wdOf(date)));
  });
  const busy = _busy === 'day';
  const schoolRow = !isSchoolDay ? '' : dayOff
    ? `<div class="ot-act"><span><b>No school</b><small>set by ${esc(oneOffWho(dayOff))}</small></span><button class="ds-btn" data-ot="undo" data-id="${esc(dayOff.id)}" ${busy ? 'disabled' : ''}>Undo</button></div>`
    : `<div class="ot-act"><span><b>School</b><small>${school ? `${esc(t12(school.start))}–${esc(t12(school.end))}${half ? ` · half day, set by ${esc(oneOffWho(half))}` : ''}` : 'not on the day'}</small></span>
        <span class="ot-btns">${half ? `<button class="ds-btn" data-ot="undo" data-id="${esc(half.id)}" ${busy ? 'disabled' : ''}>Undo half day</button>` : `<span class="sg-numu"><span class="sg-u">out at</span><input class="sg-in" type="time" data-f="halfEnd" value="12:45"></span><button class="ds-btn" data-ot="half" ${busy ? 'disabled' : ''}>Half day</button>`}
        <button class="ds-btn" data-ot="dayoff" ${busy ? 'disabled' : ''}>No school</button></span></div>`;
  const fxRows = fxToday.map(f => {
    const occ = list('occurrences').find(o => o.fixtureId === f.id && o.date === date);
    const at = (occ && occ.at) || (f.at !== 'varies' ? f.at : '');
    if (occ && occ.skip) return `<div class="ot-act"><span><b>${esc(f.label)}</b><small>skipped this week</small></span><button class="ds-btn" data-ot="unskip" data-fid="${esc(f.id)}" ${busy ? 'disabled' : ''}>Undo</button></div>`;
    return `<div class="ot-act"><span><b>${esc(f.label)}</b><small>${at ? esc(t12(at)) : 'time not set'}${occ && occ.at ? ' this week' : ''}</small></span>
      <span class="ot-btns"><span class="sg-numu"><input class="sg-in" type="time" data-f="mv-${esc(f.id)}" value="${esc(at)}"></span><button class="ds-btn" data-ot="retime" data-fid="${esc(f.id)}" ${busy ? 'disabled' : ''}>Change time</button><button class="ds-btn" data-ot="skip" data-fid="${esc(f.id)}" ${busy ? 'disabled' : ''}>Skip this week</button></span></div>`;
  }).join('');
  const notes = notesFor(date).map(n => `<div class="ot-act"><span><b>${esc(n.label)}</b><small>${esc(oneOffWhat(n))} · from ${esc(oneOffWho(n))}</small></span>${n.source === 'calendar' ? '' : `<button class="ds-btn" data-ot="undo" data-id="${esc(n.id)}" ${busy ? 'disabled' : ''}>Remove</button>`}</div>`).join('');
  return `<section class="ot-panel">
    <div class="ot-ph-h"><h3>${esc(DAY_LONG[wdOf(date)])}, ${esc(MON[+date.slice(5, 7) - 1])} ${+date.slice(8, 10)}</h3><button class="ds-btn" data-ot="close">Close</button></div>
    <div class="ot-cols">
      <div class="ot-timeline"><div class="dt-sub">What __CHILD__ sees</div>${timeline}</div>
      <div class="ot-acts"><div class="dt-sub">Change this day</div>
        ${schoolRow}${fxRows}${notes}
        <div class="ot-add">
          <div class="ot-addrow"><input class="sg-in" type="text" data-f="evName" placeholder="Event, e.g. Dentist"><input class="sg-in" type="time" data-f="evAt"><button class="ds-btn" data-ot="event" ${busy ? 'disabled' : ''}>Add event</button></div>
          <div class="ot-addrow"><input class="sg-in" type="text" data-f="noteText" maxlength="40" placeholder="Note, e.g. Wear green"><label class="ot-chk"><input type="checkbox" data-f="noteWeek"> all week</label><button class="ds-btn" data-ot="note" ${busy ? 'disabled' : ''}>Add note</button></div>
        </div>
        ${resLine('day')}
      </div>
    </div>
  </section>`;
}

// ─── Coming up: every upcoming note and change ──────────────────────────────────────────────────────────────
function comingTile() {
  const t = dnum(todayET());
  const ones = list('oneoffs').filter(o => dnum(o.date) >= t).map(o => ({ date: o.date, label: o.label, what: oneOffWhat(o), who: oneOffWho(o), id: o.id, cal: o.source === 'calendar' }));
  const occs = list('occurrences').filter(o => dnum(o.date) >= t).map(o => {
    const f = fixtureById(o.fixtureId) || { label: o.fixtureId };
    return { date: o.date, label: f.label, what: o.skip ? 'Skipped' : `Moved to ${t12(o.at)}`, who: 'you', occ: o.fixtureId };
  });
  const rows = [...ones, ...occs].sort((a, b) => a.date.localeCompare(b.date));
  const shown = rows.slice(0, 12);
  const row = r => `<div class="ot-up"><span class="ot-upd">${esc(dlabel(r.date))}</span><span class="ot-upm"><b>${esc(r.label)}</b><small>${esc(r.what)} · from ${esc(r.who)}</small></span>${r.cal ? '<span class="ds-s" title="Remove the #otto tag from the calendar event">on your calendar</span>' : r.occ ? `<button class="ds-btn" data-ot="unocc" data-fid="${esc(r.occ)}" data-date="${esc(r.date)}">Remove</button>` : `<button class="ds-btn" data-ot="undo" data-id="${esc(r.id)}">Remove</button>`}</div>`;
  return `<article class="fcard dtile" style="--c:var(--amber)">
    <div class="c-label"><span class="c-kind">Coming up</span><span class="c-when">${rows.length}</span></div>
    ${rows.length ? `<div class="ot-ups">${shown.map(row).join('')}${rows.length > shown.length ? `<details class="sg-more"><summary>${rows.length - shown.length} more</summary>${rows.slice(12).map(row).join('')}</details>` : ''}</div>` : '<p class="dt-empty">Nothing coming up.</p>'}
    ${resLine('coming')}
  </article>`;
}

// ─── Activities (weekly fixtures) ────────────────────────────────────────────────────────────────────────────
function activitiesTile() {
  const fx = list('fixtures');
  const rows = fx.map(f => fixtureRow(f)).join('');
  return `<article class="fcard dtile" style="--c:var(--green)">
    <div class="c-label"><span class="c-kind">Activities</span><span class="c-when">${fx.length ? `${fx.length} weekly` : ''}</span></div>
    <p class="sg-desc">Weekly things on __CHILD__'s day. Change one week from the day itself.</p>
    <div class="sg-rules">${rows || '<p class="dt-empty">None yet.</p>'}${fixtureRow(null)}</div>
    ${resLine('fx')}
  </article>`;
}
function fixtureRow(f) {
  const n = !f, cur = f || { label: '', recur: { days: [] }, at: '', duration: 60 };
  const days = new Set(((cur.recur && cur.recur.days) || []).map(Number));
  const varies = !n && (cur.at === 'varies' || !cur.at);
  const id = n ? 'new' : cur.id;
  const sum = n ? `<span class="sg-rn"><b class="ot-addlink">+ Add an activity</b></span>` : `<span class="sg-rn"><b>${esc(cur.label)}</b><small>${esc(daysText([...days]))} · ${varies ? 'time varies' : esc(t12(cur.at))} · ${esc(dur(cur.duration))}${cur.detail ? ` · ${esc(cur.detail)}` : ''}</small></span>`;
  return `<details class="sg-rule" data-fx="${esc(id)}"><summary>${sum}</summary><div class="sg-edit">
    <label class="sg-f"><span class="sg-fl">Name</span><span class="sg-ctl"><input class="sg-in" type="text" data-f="label" value="${esc(cur.label)}" placeholder="Soccer practice"></span></label>
    <div class="sg-f"><span class="sg-fl">Days</span><span class="sg-ctl rt-days">${DAY.map((d, i) => `<label class="rt-day"><input type="checkbox" data-f="d${i}" ${days.has(i) ? 'checked' : ''}>${d}</label>`).join('')}</span></div>
    <label class="sg-f"><span class="sg-fl">Time</span><span class="sg-ctl"><input class="sg-in" type="time" data-f="at" value="${esc(varies ? '' : cur.at)}"><label class="ot-chk"><input type="checkbox" data-f="varies" ${varies ? 'checked' : ''}> varies week to week</label></span></label>
    <label class="sg-f"><span class="sg-fl">Length</span><span class="sg-ctl"><span class="sg-numu"><input class="sg-in" type="number" min="5" step="5" data-f="duration" value="${esc(cur.duration || 60)}"><span class="sg-u">min</span></span></span></label>
    <label class="sg-f"><span class="sg-fl">Note for __CHILD__</span><span class="sg-ctl"><input class="sg-in" type="text" data-f="detail" value="${esc(cur.detail || '')}" placeholder="bring supplies"></span></label>
    <span class="ot-btns"><button class="btn btn-sm btn-primary" data-ot="fxsave" data-fid="${esc(id)}">${n ? 'Add' : 'Save'}</button>${n ? '' : `<button class="ds-btn ds-warn" data-ot="fxremove" data-fid="${esc(id)}">Remove</button>`}</span>
  </div></details>`;
}

// ─── Everyday rhythm (the four day types) ────────────────────────────────────────────────────────────────────
function rhythmTile() {
  const b = _sched.baseline || {}, frames = b.frames || {}, df = b.dayFrame || {};
  const order = ['school', 'friday', 'open', 'sunday'].filter(k => frames[k]).concat(Object.keys(frames).filter(k => !['school', 'friday', 'open', 'sunday'].includes(k)));
  const rows = order.map(k => {
    const fr = frames[k], days = Object.keys(df).filter(w => df[w] === k).map(Number);
    const sch = (fr.anchors || []).find(a => a.role === 'block' && a.end);
    const line = [`up ${t12(fr.wake)}`, sch ? `school ${t12(sch.at)}–${t12(sch.end)}` : null, `lights out ${t12(fr.sleep)}`].filter(Boolean).join(' · ');
    return `<details class="sg-rule" data-frame="${esc(k)}"><summary><span class="sg-rn"><b>${esc(FRAME_NAME[k] || k)}</b><small>${esc(days.length ? daysText(days) + ' · ' : '')}${esc(line)}</small></span></summary><div class="sg-edit">
      <label class="sg-f"><span class="sg-fl">Wake up</span><span class="sg-ctl"><input class="sg-in" type="time" data-f="wake" value="${esc(fr.wake || '')}"></span></label>
      ${sch ? `<label class="sg-f"><span class="sg-fl">School</span><span class="sg-ctl"><input class="sg-in" type="time" data-f="schoolAt" value="${esc(sch.at || '')}"><span class="sg-u">to</span><input class="sg-in" type="time" data-f="schoolEnd" value="${esc(sch.end || '')}"></span></label>` : ''}
      <label class="sg-f"><span class="sg-fl">Lights out</span><span class="sg-ctl"><input class="sg-in" type="time" data-f="sleep" value="${esc(fr.sleep || '')}"></span></label>
      <span class="ot-btns"><button class="btn btn-sm btn-primary" data-ot="frsave" data-frame="${esc(k)}">Save</button></span>
    </div></details>`;
  }).join('');
  return `<article class="fcard dtile" style="--c:var(--blue)">
    <div class="c-label"><span class="c-kind">Everyday rhythm</span></div>
    <p class="sg-desc">Each kind of day's wake-up, school and lights out. School-day times also set the kiosk's own day and night screen timing.</p>
    <div class="sg-rules">${rows || '<p class="dt-empty">No day types.</p>'}</div>
    ${resLine('frame')}
  </article>`;
}

function mailTile() {
  const m = _mail;
  if (!m || m.error) return `<article class="fcard dtile" style="--c:var(--violet)"><div class="c-label"><span class="c-kind">School email</span></div><p class="dt-empty">${m ? `Couldn't read the settings: ${esc(m.error)}` : 'Loading…'}</p></article>`;
  const grades = Array.from({ length: 13 }, (_, i) => `<option value="${i}" ${String(m.grade) === String(i) ? 'selected' : ''}>${i === 0 ? 'Kindergarten' : `Grade ${i}`}</option>`).join('');
  return `<article class="fcard dtile${m.enabled ? '' : ' ot-offtile'}" style="--c:var(--violet)">
    <div class="c-label"><span class="c-kind">School email</span><span class="c-when">${m.updatedBy ? `changed via ${esc(m.updatedBy)}` : ''}</span></div>
    <div class="sg-head"><h3>Read school email onto the kiosk</h3><button class="sw ${m.enabled ? 'on' : ''}" data-ot="mailon" role="switch" aria-checked="${!!m.enabled}" aria-label="School email on or off"></button></div>
    <p class="sg-desc">Dress-up days, things to bring, no school and early dismissals from these senders go onto __CHILD__'s days.</p>
    <div class="sg-edit ot-mail">
      <label class="sg-f"><span class="sg-fl">__CHILD__ is in</span><span class="sg-ctl"><select class="sg-sel" data-f="grade">${grades}</select></span></label>
      <label class="sg-f"><span class="sg-fl">Teacher</span><span class="sg-ctl"><input class="sg-in" type="text" data-f="teacher" maxlength="40" placeholder="Example" value="${esc(m.teacher || '')}"></span></label>
      <div class="sg-f"><span class="sg-fl">Senders</span><span class="sg-ctl ot-senders">${(m.senders || []).map(s => `<span class="ot-sender">${esc(s)}<button data-ot="unsend" data-s="${esc(s)}" aria-label="Remove ${esc(s)}">×</button></span>`).join('') || '<span class="ds-s">none yet</span>'}</span></div>
      <label class="sg-f"><span class="sg-fl">Add a sender</span><span class="sg-ctl"><input class="sg-in" type="text" data-f="sender" placeholder="pta@school.example or @school.example"><button class="ds-btn" data-ot="addsend">Add</button></span></label>
      <label class="sg-f"><span class="sg-fl">Your rules</span><span class="sg-ctl"><textarea class="sg-in ot-rules" data-f="rules" maxlength="1000" placeholder="Include special events.">${esc(m.rules || '')}</textarea></span></label>
      <span class="ot-btns"><button class="btn btn-sm btn-primary" data-ot="mailsave">Save</button></span>
    </div>
    ${resLine('mail')}
  </article>`;
}

// The parents on the kiosk, in Otto's order. An Otto who doesn't say has these two.
const parents = () => list('parents').length ? list('parents') : [{ id: 'dad', name: 'Dad' }, { id: 'mom', name: 'Mom' }];

// ─── Message __CHILD__ ──────────────────────────────────────────────────────────────────────────────────────────
function messageTile() {
  return `<article class="fcard dtile" style="--c:var(--cyan)">
    <div class="c-label"><span class="c-kind">Message __CHILD__</span></div>
    <p class="sg-desc">A short note on his kiosk tile.</p>
    <div class="sg-edit ot-msg">
      <label class="sg-f"><span class="sg-fl">Message</span><span class="sg-ctl"><textarea class="sg-in ot-rules" data-f="msg" maxlength="240" placeholder="Proud of you, buddy."></textarea></span></label>
      ${parents().length > 1 ? `<div class="sg-f"><span class="sg-fl">From</span><span class="sg-ctl"><span class="an-seg" data-seg="from">${parents().map((p, i) => `<button${i ? '' : ' class="on"'} data-v="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</span></span></div>` : ''}
      <div class="sg-f"><span class="sg-fl">Shows</span><span class="sg-ctl"><span class="an-seg" data-seg="ctx"><button class="on" data-v="free">Free time</button><button data-v="school">Getting ready for school</button></span></span></div>
      <label class="sg-f"><span class="sg-fl">On</span><span class="sg-ctl"><input class="sg-in" type="date" data-f="msgDate" value="${esc(todayET())}"><label class="ot-chk"><input type="checkbox" data-f="msgAny"> any day</label></span></label>
      <span class="ot-btns"><button class="btn btn-sm btn-primary" data-ot="send">Send</button></span>
    </div>
    ${resLine('msg')}
  </article>`;
}

// ─── events ──────────────────────────────────────────────────────────────────────────────────────────────────
const val = (root, k) => { const el = root && root.querySelector(`[data-f="${k}"]`); return !el ? '' : el.type === 'checkbox' ? el.checked : el.value; };
function onChange(e) {
  const v = e.target.closest('[data-f="varies"]');
  if (v) { const at = v.closest('.sg-edit').querySelector('[data-f="at"]'); if (at) at.disabled = v.checked; }
}
function onClick(e) {
  const seg = e.target.closest('.an-seg button');
  if (seg) { seg.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === seg)); return; }
  const t = e.target.closest('[data-ot]');
  if (!t || t.disabled) return;
  const a = t.dataset.ot;
  if (a === 'reload') return void loadOttoTab(null, _fns);
  if (a === 'wk') { _week = t.dataset.d === '0' ? 0 : _week + Number(t.dataset.d); _open = null; render(); return void loadWeek(); }
  if (a === 'day') { _open = _open === t.dataset.date ? null : t.dataset.date; _res.day = null; return render(); }
  if (a === 'close') { _open = null; return render(); }
  const panel = t.closest('.ot-panel');
  if (a === 'dayoff') return void act('day', { kind: 'day_off', date: _open }, [_open], `No school on ${dlabel(_open)}`);
  if (a === 'half') {
    const end = val(panel, 'halfEnd');
    if (!toMin(end)) return note('day', false, 'Pick when school lets out.');
    return void act('day', { kind: 'half_day', date: _open, end }, [_open], `Half day, out at ${t12(end)} on ${dlabel(_open)}`);
  }
  if (a === 'undo') {
    const o = list('oneoffs').find(x => x.id === t.dataset.id);
    const sec = panel ? 'day' : 'coming';
    return void act(sec, { kind: 'remove', id: t.dataset.id }, o ? [o.date] : [], `Removed${o ? ` “${o.label}”` : ''}`);
  }
  if (a === 'skip' || a === 'unskip' || a === 'retime') {
    const f = fixtureById(t.dataset.fid);
    const week = { date: _open, fixtureId: f.id, label: f.label }, on = dlabel(_open);
    if (a === 'unskip') return void act('day', { kind: 'restore', ...week, onDay: true }, [_open], `${f.label} is back on ${on}`);
    if (a === 'skip') return void act('day', { kind: 'occurrence', ...week, skip: true }, [_open], `${f.label} skipped on ${on}`);
    const at = val(panel, `mv-${f.id}`);
    if (!toMin(at)) return note('day', false, 'Pick a time.');
    return void act('day', { kind: 'occurrence', ...week, at }, [_open], `${f.label} at ${t12(at)} on ${on}`);
  }
  if (a === 'unocc') {
    const f = fixtureById(t.dataset.fid) || { label: t.dataset.fid };
    return void act('coming', { kind: 'restore', date: t.dataset.date, fixtureId: t.dataset.fid, label: f.label }, [t.dataset.date], `${f.label} is back to normal on ${dlabel(t.dataset.date)}`);
  }
  if (a === 'event') {
    const name = String(val(panel, 'evName')).trim(), at = val(panel, 'evAt');
    if (!name) return note('day', false, 'Give the event a name.');
    if (!toMin(at)) return note('day', false, 'Pick a time.');
    return void act('day', { kind: 'add', date: _open, label: name, at }, [_open], `Added ${name} at ${t12(at)} on ${dlabel(_open)}`);
  }
  if (a === 'note') {
    const text = String(val(panel, 'noteText')).trim();
    if (!text) return note('day', false, 'Write the note.');
    return void act('day', { kind: 'note', date: _open, label: text, scope: val(panel, 'noteWeek') ? 'week' : 'day' }, [], `Note added: ${text}`);
  }
  if (a === 'fxsave' || a === 'fxremove') return void saveFixture(t.closest('[data-fx]'), t.dataset.fid, a === 'fxremove');
  if (a === 'frsave') return void saveFrame(t.closest('details[data-frame]'), t.dataset.frame);
  if (a === 'mailon') return void mail({ enabled: !_mail.enabled }, _mail.enabled ? 'School email is off' : 'School email is on');
  if (a === 'unsend') return void mail({ senders: (_mail.senders || []).filter(s => s !== t.dataset.s) }, `Removed ${t.dataset.s}`);
  if (a === 'addsend') {
    const s = String(val(t.closest('.sg-edit'), 'sender')).trim();
    if (!s) return note('mail', false, 'Type an address or @domain.');
    return void mail({ senders: [...(_mail.senders || []), s] }, `Added ${s}`);
  }
  if (a === 'mailsave') { const ed = t.closest('.sg-edit'); return void mail({ grade: Number(val(ed, 'grade')), teacher: String(val(ed, 'teacher')).trim(), rules: String(val(ed, 'rules')) }, 'Saved'); }
  if (a === 'send') return void sendMessage(t.closest('.sg-edit'));
}
// a message in one tile, without redrawing the page (so nothing typed is lost)
function note(sec, ok, msg) { _res[sec] = { ok, msg }; const el = document.getElementById(`ot-res-${sec}`); if (el) el.innerHTML = resInner(sec); else render(); }

// Say what should change. Life builds it, saves it on Otto, and answers with the proof and the schedule as it is now.
async function act(sec, edit, days, done) {
  if (_busy) return;
  _busy = sec; _res[sec] = { ok: true, msg: 'Saving…' }; render();
  let r;
  try { r = (await _fns.httpsCallable('ottoChange', { timeout: 120000 })({ edit, days, expectedRevision: revisionOf(_sched) ?? null })).data || {}; }
  catch (e) {
    if (e && e.code === 'functions/aborted') return stale(sec, days);
    _busy = ''; return note(sec, false, `Not saved: ${e && e.message ? e.message : e}`);
  }
  if (r.schedule) _sched = r.schedule;
  Object.assign(_days, r.days);
  const kiosk = r.kioskWindows ? ` Kiosk screen timing: ${r.kioskWindows}.` : '';
  _busy = ''; _res[sec] = r.verified ? { ok: true, msg: `Done: ${done}.${kiosk}` } : { ok: false, msg: `Saved, but not confirmed: ${r.reason}` }; render();
}
// Re-read the schedule and recompile the touched days.
async function reread(dates) {
  try { _sched = (await _fns.httpsCallable('ottoGetSchedule')()).data || _sched; } catch (e) { /* the verify says so */ }
  await Promise.all([...new Set(dates)].filter(Boolean).map(d => _fns.httpsCallable('ottoPreviewDay')({ date: d }).then(x => { _days[d] = x.data || { phases: [] }; }, () => {})));
}
// Otto refused the save as stale: something else changed the schedule since this page read it. Nothing was saved.

async function stale(sec, dates) {
  await reread(dates);
  _busy = '';
  _res[sec] = { ok: false, msg: "Not saved: Otto's schedule changed while you were editing (another change landed first). This page now shows the current schedule; check it and make your change again if you still want it." };
  render(false);
}
async function saveFixture(row, fid, remove) {
  if (remove) return act('fx', { kind: 'remove_activity', id: fid }, weekDates(), `Removed ${(fixtureById(fid) || { label: fid }).label}`);
  const label = String(val(row, 'label')).trim();
  const days = [0, 1, 2, 3, 4, 5, 6].filter(i => val(row, 'd' + i));
  const varies = !!val(row, 'varies'), at = varies ? 'varies' : val(row, 'at');
  if (!label) return note('fx', false, 'Give it a name.');
  if (!days.length) return note('fx', false, 'Pick at least one day.');
  if (!varies && !toMin(at)) return note('fx', false, 'Pick a time, or tick "varies".');
  const edit = { kind: 'activity', label, days, at, duration: parseInt(val(row, 'duration'), 10) || 60, detail: String(val(row, 'detail')).trim() };
  return fid === 'new' ? act('fx', edit, weekDates(), `Added ${label}`) : act('fx', { ...edit, id: fid }, weekDates(), `Saved ${label}`);
}
const weekDates = () => { const s = addDays(weekStart(todayET()), 7 * _week); return Array.from({ length: 7 }, (_, i) => addDays(s, i)); };

async function saveFrame(row, k) {
  const fr = ((_sched.baseline || {}).frames || {})[k];
  if (!fr) return note('frame', false, 'That day type is gone.');
  const edit = { kind: 'frame', frame: k, wake: val(row, 'wake'), sleep: val(row, 'sleep') };
  if (!toMin(edit.wake) || !toMin(edit.sleep)) return note('frame', false, 'Wake up and lights out both need a time.');
  if ((fr.anchors || []).some(a => a.role === 'block' && a.end)) {
    edit.schoolStart = val(row, 'schoolAt'); edit.schoolEnd = val(row, 'schoolEnd');
    if (!toMin(edit.schoolStart) || !toMin(edit.schoolEnd) || toMin(edit.schoolEnd) <= toMin(edit.schoolStart)) return note('frame', false, 'School needs a start and a later end.');
  }
  return act('frame', edit, weekDates(), `Saved ${FRAME_NAME[k] || k}`);
}

async function mail(patch, okMsg) {
  if (_busy) return;
  _busy = 'mail'; _res.mail = { ok: true, msg: 'Saving…' }; render();
  try { _mail = (await _fns.httpsCallable('ottoSchoolMail')({ patch })).data || _mail; _res.mail = { ok: true, msg: okMsg }; }
  catch (e) { _res.mail = { ok: false, msg: e && e.message ? e.message : String(e) }; }
  _busy = ''; render();
}

async function sendMessage(ed) {
  const text = String(val(ed, 'msg')).trim();
  if (!text) return note('msg', false, 'Write the message.');
  const seg = s => (ed.querySelector(`[data-seg="${s}"] .on`) || {}).dataset?.v;
  const body = { text, from: seg('from') || parents()[0].id, context: seg('ctx') || 'free', ...(val(ed, 'msgAny') ? {} : { date: val(ed, 'msgDate') }) };
  _busy = 'msg'; _res.msg = { ok: true, msg: 'Sending…' }; render();
  try { const r = (await _fns.httpsCallable('ottoSendNudge')(body)).data || {}; _res.msg = r.ok === false ? { ok: false, msg: 'Otto did not take it.' } : { ok: true, msg: `Sent${body.date ? ` for ${dlabel(body.date)}` : ''}.` }; }
  catch (e) { _res.msg = { ok: false, msg: e && e.message ? e.message : String(e) }; }
  _busy = ''; render();
}
