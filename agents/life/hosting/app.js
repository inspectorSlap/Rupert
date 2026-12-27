// ─── Rupert Dashboard ─────────────────────────────────────────────────────────

const FIREBASE_CONFIG = __WEB_CONFIG__;

firebase.initializeApp(FIREBASE_CONFIG);

const auth      = firebase.auth();

// 2026-11-27: getSwarmState, requestDeviceSync and others had been public with no check).
const _operatorFetch = async (url, opts = {}) => {
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : '';
  return fetch(url, { ...opts, headers: { ...(opts.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
};
const db        = firebase.firestore();
const fns       = firebase.app().functions('us-central1');

// TODO: ALLOWED_EMAIL is duplicated in data.js. Move to a shared config
// constant (or an env-injected value) once a build step is introduced.
const ALLOWED_EMAIL = __OPERATOR_EMAIL__;
const ADAPTER_IDS   = ['noaa-kp', 'noaa-bz', 'solar-wind', 'noaa-xray', 'openweather', 'prusa', 'github'];

// ─── One Door (A9): the PWA reads ONLY signal outputs ───────────────────────────
// signalOutputs/{signal}.current.value is the one source — the same one Rupert's analysis reads.
// The raw archive (dailyMetrics, sleepSessions, adapterState, locationHistory, …) is closed to

const SIGNAL_IDS = ['sleep', 'steps', 'heart-rate', 'hrv', 'recovery', 'body', 'solar', 'xray', 'weather',
  'work-activity', 'location', 'calendar', 'printer', 'workload', 'ai-usage'];
const _sigRef = id => db.collection('signalOutputs').doc(id);
const _sigVal = snap => {
  if (!snap || !snap.exists) return null;
  const v = snap.get('current.value'), ci = snap.get('lastCheckIn');
  if (!v && !ci) return null;
  return ci ? { ...(v || {}), lastCheckIn: ci } : v;
};
/** { [signalId]: value } — a signal that can't be read (or has no output yet) is {} (null = no data). */
async function readSignals(ids = SIGNAL_IDS) {
  const snaps = await Promise.all(ids.map(id => _sigRef(id).get().catch(e => { console.warn('signal read', id, e); return null; })));
  return Object.fromEntries(ids.map((id, i) => [id, _sigVal(snaps[i]) || {}]));
}
/** Today's health record for the vitals tiles, assembled from the day-keyed health signals. */
function _healthDay(s) {
  const hrv = s.hrv || {};
  return { ...(s.recovery || {}), ...(s['heart-rate'] || {}),
    steps: s.steps && s.steps.steps != null ? s.steps.steps : null,
    avgSleepHrv: hrv.nightlyHrvMs != null ? hrv.nightlyHrvMs : null,
    hrvAvg: hrv.hrvAvg != null ? hrv.hrvAvg : null,
    intradaySpotAvgMs: hrv.intradaySpotAvgMs != null ? hrv.intradaySpotAvgMs : null };
}
const _passReading = v => (v && Object.keys(v).length)
  ? { value: v.value, label: v.label, unit: v.unit, metadata: v.metadata || {}, timestamp: v.readingAt } : null;
/** An adapter-shaped reading ({value,label,unit,metadata,timestamp}) for a tile, from its owning signal.
 *  Kp / Bz / wind come from the solar signal's display readings (its rule state is what Rupert reasons over). */
function _readingFor(adapterId, s) {
  switch (adapterId) {
    case 'noaa-kp': case 'noaa-bz': case 'solar-wind':
      return _passReading(((s.solar || {}).readings || {})[adapterId]);
    case 'noaa-xray':   return _passReading(s.xray);
    case 'openweather': return _passReading(s.weather);
    case 'github':      return _passReading(s['work-activity']);
    case 'prusa': {
      const p = s.printer || {};
      if (!Object.keys(p).length) return null;
      return { value: p.printerState != null ? p.printerState : null, label: p.printerState != null ? p.printerState : null,
        metadata: { progress: p.currentJob && p.currentJob.progress != null ? p.currentJob.progress : null }, timestamp: null };
    }
  }
  return null;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

auth.onAuthStateChanged(user => {
  if (user && user.email === ALLOWED_EMAIL) {
    document.getElementById('signin-screen').hidden = true;
    document.getElementById('app').hidden = false;
    onSignedIn();
  } else if (user) {
    auth.signOut();
  } else {
    document.getElementById('signin-screen').hidden = false;
    document.getElementById('app').hidden = true;
  }
});

document.getElementById('signin-btn').addEventListener('click', () => {
  const btn = document.getElementById('signin-btn');
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ login_hint: ALLOWED_EMAIL });
  // signInWithPopup avoids third-party cookie dependency that breaks signInWithRedirect
  // in modern Chrome (Privacy Sandbox cookie restrictions)
  auth.signInWithPopup(provider).catch(err => {
    console.error('sign-in failed', err);
    btn.disabled = false;
    btn.textContent = 'Sign in with Google';
  });
});

document.getElementById('btn-signout').addEventListener('click', () => auth.signOut());

// ─── Theme ────────────────────────────────────────────────────────────────────

const html = document.documentElement;
html.setAttribute('data-mode', localStorage.getItem('rl-theme') || 'dark');

const SUN_SVG  = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4 12H2M22 12h-2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/></svg>';
const MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A8.5 8.5 0 1 1 11.2 3 6.6 6.6 0 0 0 21 12.8z"/></svg>';
// The toggle lives in the top bar on desktop and in the menu on the phone (room for 44 px targets, 2026-11-13).
function paintThemeIcon() {
  const dark = html.getAttribute('data-mode') === 'dark';
  document.getElementById('btn-theme').innerHTML = dark ? SUN_SVG : MOON_SVG;
  const icon = document.getElementById('drawer-theme-icon'); if (icon) icon.innerHTML = dark ? SUN_SVG : MOON_SVG;
  const label = document.getElementById('drawer-theme-label'); if (label) label.textContent = dark ? 'Light mode' : 'Dark mode';
}
function toggleTheme() {
  const next = html.getAttribute('data-mode') === 'dark' ? 'light' : 'dark';
  html.setAttribute('data-mode', next);
  localStorage.setItem('rl-theme', next);
  paintThemeIcon();
}
paintThemeIcon();
document.getElementById('btn-theme').addEventListener('click', toggleTheme);
document.getElementById('drawer-theme')?.addEventListener('click', toggleTheme);

// ─── Surface routing ──────────────────────────────────────────────────────────

const SURFACE_LOADERS = {
  home:     loadFeed,
  data:     loadDataSurface,
  signals:  loadSignalsSurface,
  research: loadResearch,
  voice:    loadVoiceTab,
  otto:     loadOttoTab,
  swarm:    loadSwarmTab,
};

const _loadedSurfaces = new Set();

function setSurface(name) {
  document.querySelectorAll('.surface').forEach(s => s.classList.toggle('on', s.id === `s-${name}`));
  document.querySelectorAll('[data-surface]').forEach(b => b.classList.toggle('on', b.dataset.surface === name));
  if (name !== 'home') window.rupertChat?.setOpen(false);   // the phone chat sheet belongs to home
  if (!_loadedSurfaces.has(name) && SURFACE_LOADERS[name]) {
    _loadedSurfaces.add(name);
    SURFACE_LOADERS[name]();
  }
  const sc = document.getElementById('home-scroll'); if (sc) sc.scrollTop = 0;
  closeDrawer();
  localStorage.setItem('rl-surface', name);
  _watchSurface(name);
}

// ── Live pages (2026-11-13: "I am refreshing the page like it's 1999") ──
// Home and Swarm health run on their own listeners; Voice already does. These pages name the records

// together redraw once). A redraw keeps the reader's place: scroll position, expanded rows, open
// details. It never redraws under a field being edited; it waits for the field to lose focus.

// listen to; their refresh button reloads them.
const LIVE_PAGES = {
  data:     { sources: () => [db.collection('signalOutputs'), db.collection('devices').doc('primary')], redraw: () => loadDataSurface() },
  signals:  { sources: () => [db.collection('signals'), db.collection('signalOutputs'), db.collection('settings')], redraw: () => { renderSignalsSgl({ quiet: true }); loadLocationControls(); } },
  research: { sources: () => [db.collection('researchPrograms'), db.collection('researchSnapshots').orderBy('date', 'desc').limit(1)], redraw: () => loadResearch({ quiet: true }) },
};
const LIVE_SETTLE_MS = 2500;   // changes landing together redraw once
let _live = { name: null, unsubs: [], timer: null };
function _watchSurface(name) {
  if (_live.name === name) return;
  _live.unsubs.forEach(u => { try { u(); } catch (e) {} });
  clearTimeout(_live.timer);
  _live = { name, unsubs: [], timer: null };
  const page = LIVE_PAGES[name];
  if (!page) return;
  _live.unsubs = page.sources().map(ref => {
    let first = true;   // a listener's first call is the data already shown
    return ref.onSnapshot(() => { if (first) { first = false; return; } _scheduleRedraw(name); }, e => console.warn('live page', name, e));
  });
}
function _scheduleRedraw(name) {
  clearTimeout(_live.timer);
  _live.timer = setTimeout(() => _redrawSurface(name), LIVE_SETTLE_MS);
}
async function _redrawSurface(name) {
  if (_live.name !== name) return;
  const surface = document.getElementById(`s-${name}`);
  if (!surface) return;
  const a = document.activeElement;
  if (a && surface.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) {
    _scheduleRedraw(name);   // never under a field being edited: look again shortly, until the field is left
    return;
  }
  const scroller = surface.querySelector('.page');
  const top = scroller ? scroller.scrollTop : 0;
  const OPENABLE = '.exprow, .sgl, details';
  const wasOpen = [...surface.querySelectorAll(OPENABLE)].map(el => el.tagName === 'DETAILS' ? el.open : el.classList.contains('open'));
  try { await LIVE_PAGES[name].redraw(); } catch (e) { console.warn('live redraw', name, e); return; }
  // Put every row back exactly as it was, open or closed (some render open by default).
  [...surface.querySelectorAll(OPENABLE)].forEach((el, i) => {
    if (i >= wasOpen.length) return;
    if (el.tagName === 'DETAILS') el.open = wasOpen[i]; else el.classList.toggle('open', wasOpen[i]);
  });
  if (scroller) scroller.scrollTop = top;
}

// PWA has no browser refresh). The non-home surfaces load ONCE (setSurface gates on _loadedSurfaces) and
// then freeze for the session — the source of the "constantly stale" feed. This re-fetches the
// surface you're on by dropping it from the loaded set and re-entering. Home is live (onSnapshot);
// tear its listeners down first so loadFeed re-subscribes fresh — covers a PWA whose socket went
// quiet after being backgrounded.
function refreshCurrentSurface() {
  const cur = localStorage.getItem('rl-surface') || 'home';
  if (cur === 'home') { _feedUnsubs.forEach(u => { try { u(); } catch (e) {} }); _feedUnsubs = []; }
  _loadedSurfaces.delete(cur);
  setSurface(cur);
}
// The pull: a touch that starts with its page scrolled to the top and moves down far enough refreshes the page on
// release. Never inside a field, the open chat, a full-screen card or the health card, and never on a sideways swipe.
const PULL_AT = 64;   // px the indicator travels (half the finger's travel) before a release refreshes
function wirePullToRefresh() {
  const app = document.getElementById('app'), ind = document.getElementById('pull-ind');
  if (!app || !ind) return;
  let y0 = null, x0 = 0, d = 0;
  const scrolledDown = el => {
    for (let n = el; n && n !== app; n = n.parentElement) {
      if (n.scrollTop > 0) return true;
    }
    return false;
  };
  const show = (px, armed) => {
    ind.style.transform = `translate(-50%, ${Math.round(px)}px) rotate(${Math.round(px * 4)}deg)`;
    ind.style.opacity = String(Math.min(1, px / PULL_AT));
    ind.classList.toggle('armed', armed);
  };
  const reset = () => { y0 = null; d = 0; ind.classList.remove('armed'); ind.style.opacity = '0'; ind.style.transform = ''; };
  app.addEventListener('touchstart', e => {
    const t = e.target;
    if (e.touches.length !== 1 || ind.classList.contains('busy')) return;
    if (t.closest('input,textarea,select,[contenteditable],.chatpanel.open,.dc-full,.hp-pull,.drawer.open') || scrolledDown(t)) return;
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; d = 0;
  }, { passive: true });
  app.addEventListener('touchmove', e => {
    if (y0 == null) return;
    const dy = e.touches[0].clientY - y0, dx = Math.abs(e.touches[0].clientX - x0);
    if (dy <= 0 || dx > dy) { reset(); return; }
    d = Math.min(dy / 2, PULL_AT * 1.4);
    show(d, d >= PULL_AT);
  }, { passive: true });
  app.addEventListener('touchend', () => {
    if (y0 == null) return;
    if (d >= PULL_AT) {
      ind.classList.add('busy'); show(PULL_AT, true);
      refreshCurrentSurface();
      setTimeout(() => { ind.classList.remove('busy'); reset(); }, 700);
      y0 = null;
    } else reset();
  }, { passive: true });
  app.addEventListener('touchcancel', reset, { passive: true });
}

// Signals is the old Settings + Signals merged.
function loadSignalsSurface() {
  _wireSignalsPage();
  renderSignalsSgl();          // one tile per signal: live values beside the limits that control them
  loadLocationControls();      // capture, what location feeds, stop detection, routines
  loadSettingsAnalysis();      // Rupert's proposed scripts + the approved ones
  loadSettingsSkills();        // every skill in the bucket and when chat uses it
  loadSignalsSystem();         // data feeds, Rupert's own settings, tools
}

// ─── DATA — everything, tiled ───────────────────────────────────────────────────
// One consolidated surface. Real fields only (per the audit); sources degrade to
// "—" independently. Swarm shows live health for the agents that actually emit
// agent_status (today only rupert_pm); the others read honestly as silent.

function _r(v) { return (v == null || v === '' || isNaN(v)) ? null : Math.round(v); }
function _fcDay(dt) {
  if (!dt) return '';
  const d = new Date(dt * 1000);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' });
}
function _stopTime(a, l) {
  const da = _tsToDate(a), dl = _tsToDate(l);
  if (!da) return '';
  const opt = { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' };
  const day = da.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' });
  const at  = da.toLocaleTimeString('en-US', opt);
  const lt  = dl ? dl.toLocaleTimeString('en-US', opt) : '';
  return `${day} ${at}${lt ? `–${lt}` : ''}`;
}

// ── Data page (redesign 2026-11-13) ──

// tinted band, day + time, real type sizes). Health is the full-width first tile; then weather (real weather
// before space weather), places, the calendar's actual agenda, work, the Claude plan, the printer; space
// weather last and compact. Desktop: a grid; phone: one column in that order. Every number keeps its own
// age, and a missing reading is "—" (null = no data, never 0). The page redraws itself (LIVE_PAGES).
const _TZ = 'America/New_York';
const _dKey = d => d.toLocaleDateString('en-CA', { timeZone: _TZ });
const _dTime = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: _TZ });
const _dShort = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: _TZ });
const _dDayLabel = key => {
  const today = _dKey(new Date()), tom = _dKey(new Date(Date.now() + 864e5)), yest = _dKey(new Date(Date.now() - 864e5));
  if (key === today) return 'Today';
  if (key === tom) return 'Tomorrow';
  if (key === yest) return 'Yesterday';
  return new Date(`${key}T10:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: _TZ });
};
const _hm = m => (m == null || isNaN(m)) ? null : `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;
const _pctTxt = p => (p == null || isNaN(p)) ? '' : `${p > 0 ? '↑' : p < 0 ? '↓' : ''}${Math.abs(Math.round(p))}%`;
const _num = (v, digits = 0) => (v == null || v === '' || isNaN(v)) ? null : Number(v).toFixed(digits);

const _ATT_STATE = { ticketed: 'ticketed', forwarded: 'forwarded', 'replied-resolving': 'being answered', other: '' };
const _ATT_SEV = { high: 0, medium: 1, low: 2 };
/** PM's attention feed as one tile (the Data page). Pure. */
function _attentionTile(a) {
  const items = v => (Array.isArray(v) ? v : []).filter(i => i && i.evidence).sort((x, y) => (_ATT_SEV[x.severity] ?? 3) - (_ATT_SEV[y.severity] ?? 3)).slice(0, 8);
  if (!a || typeof a !== 'object' || !a.computedAt) return _dtile('Needs you at work', 'var(--red)', '', _empty("PM's attention feed isn't on yet: nothing has come from PM."));
  const when = iso => { if (!iso) return ''; const d = new Date(iso); if (isNaN(d)) return String(iso); return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? _dDayLabel(iso) : `${_dDayLabel(_dKey(d))} ${_dTime(d)}`; };
  const row = i => {
    const st = _ATT_STATE[i.resolutionState] || '';
    const meta = [i.senderEmail, i.when ? when(i.when) : '', i.category, st].filter(Boolean).join(' · ');
    const link = i.links && (i.links.thread || i.links.ticket || i.links.event);
    const title = esc(i.subject || '(no subject)');
    return `<div class="att-row att-${esc(i.severity || 'low')}"><div class="att-h">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${title}</a>` : title}</div>${meta ? `<div class="ds-s">${esc(meta)}</div>` : ''}<div class="att-e">${esc(i.evidence)}</div></div>`;
  };
  const sect = (label, xs) => xs.length ? `<div class="dt-sub">${esc(label)} (${xs.length})</div>${xs.map(row).join('')}` : '';
  const dropped = items(a.droppedBalls), meetings = items(a.upcomingMeetings), emails = items(a.bigEmails);
  const body = (a.error ? `<div class="dt-foot warn">PM's sweep hit an error: ${esc(a.error)}. This may be partial.</div>` : '')
    + (sect('Dropped balls', dropped) + sect('Important meetings', meetings) + sect('Big emails', emails) || _empty(`Nothing flagged for the next ${a.lookaheadDays || 0} day(s).`));
  return _dtile('Needs you at work', 'var(--red)', esc(`from PM · ${_ageStr(a.computedAt)}`), `<div class="att">${body}</div>`);
}

function _dtile(kind, color, whenHtml, body, cls = '') {
  return `<article class="fcard dtile ${cls}" style="--c:${color}">
    <div class="c-label"><span class="c-kind">${esc(kind)}</span><span class="c-when">${whenHtml || ''}</span></div>${body}</article>`;
}
function _dstat(label, value, unit, subHtml, cls = '') {
  const has = value != null && value !== '';
  return `<div class="dstat ${cls}"><span class="ds-l">${esc(label)}</span><span class="ds-v">${has ? esc(String(value)) : '—'}${has && unit ? `<small>${esc(unit)}</small>` : ''}</span>${subHtml ? `<span class="ds-s">${subHtml}</span>` : ''}</div>`;
}
const _empty = text => `<p class="dt-empty">${esc(text)}</p>`;

// Unsure stops ("probably") get Yes / No; confident ones a quiet "Wrong?"; unnamed ones "Name it". No / Wrong?
// opens a picker: the nearby places Rupert found, a name box, "I don't know". Answers go to answerStopPlace,
// the same learning path as the "where were you?" card and chat's set_stop_place. The open picker is kept
// across the page's live redraws (_placeEdit).
let _placeEdit = null;           // stopId whose picker is open
const _placeBusy = new Set();    // stopIds being saved
function _stopRow(s) {
  const id = s.id || '';
  const name = s.placeName || '';
  const label = name || s.placeAddress || 'Unknown stop';
  const unsure = !!name && s.placeConfident === false;
  const busy = _placeBusy.has(id);
  const acts = !id ? '' : busy ? '<span class="pl-busy">Saving…</span>'
    : unsure ? `<button class="pl-btn yes" data-pl-yes="${esc(id)}" data-pl-name="${esc(name)}" aria-label="Yes, I was at ${esc(name)}">Yes</button><button class="pl-btn" data-pl-no="${esc(id)}" aria-label="No, I wasn't at ${esc(name)}">No</button>`
    : name ? `<button class="pl-link" data-pl-no="${esc(id)}">Wrong?</button>`
    : `<button class="pl-btn" data-pl-no="${esc(id)}">Name it</button>`;
  let picker = '';
  if (_placeEdit === id && !busy) {
    const cands = (Array.isArray(s.candidates) ? s.candidates : []).map(c => typeof c === 'string' ? c : c && c.name).filter(n => n && n.toLowerCase() !== name.toLowerCase());
    const uniq = [...new Set(cands)].slice(0, 5);
    picker = `<div class="pl-pick" data-pl-stop="${esc(id)}" data-pl-name="${esc(name)}">
      <div class="pl-pq">${name ? `Not ${esc(name)}. ` : ''}Where were you?</div>
      ${uniq.length ? `<div class="pl-chips">${uniq.map(c => `<button class="pl-chip" data-pl-pick="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
      <form class="pl-form" data-pl-form><input id="pl-in-${esc(id)}" class="pl-in" placeholder="Type the place" autocomplete="off" aria-label="Where you were"><button class="pl-btn yes" type="submit">Save</button></form>
      <div class="pl-pa">${name ? '<button class="pl-link" data-pl-unknown>I don’t know, just not there</button>' : ''}<button class="pl-link" data-pl-cancel>Cancel</button></div>
    </div>`;
  }
  return `<div class="dt-row pl-row${unsure ? ' unsure' : ''}"><span class="dt-main"><span class="pl-nm">${esc(label)}${unsure ? ' <span class="pl-q">probably</span>' : ''}</span><span class="pl-when">${esc(_stopTime(s.arrivedAt, s.leftAt))}</span></span><span class="pl-acts">${acts}</span></div>${picker}`;
}
async function _answerStop(stopId, payload, okText) {
  _placeBusy.add(stopId); _placeEdit = null; _renderData();
  try {
    await fns.httpsCallable('answerStopPlace')({ stopId, ...payload });
    showToast(okText);
  } catch (e) { showToast('Couldn’t save: ' + (e.message || 'try again'), true); }
  _placeBusy.delete(stopId);
  loadDataSurface();   // the location signal republished with the answer
}
function _wirePlaces(page) {
  if (page.dataset.plWired) return;
  page.dataset.plWired = '1';
  page.addEventListener('click', e => {
    const el = sel => e.target.closest(sel);
    let n;
    if ((n = el('[data-pl-yes]'))) return _answerStop(n.dataset.plYes, { verdict: 'yes', shownName: n.dataset.plName }, `Confirmed: ${n.dataset.plName}`);
    if ((n = el('[data-pl-no]'))) { _placeEdit = n.dataset.plNo; _renderData(); document.getElementById(`pl-in-${_placeEdit}`)?.focus(); return; }
    const pick = el('.pl-pick');
    if (!pick) return;
    const stopId = pick.dataset.plStop, shownName = pick.dataset.plName;
    if ((n = el('[data-pl-pick]'))) return _answerStop(stopId, { verdict: 'no', shownName, name: n.dataset.plPick }, `Learned: ${n.dataset.plPick}`);
    if (el('[data-pl-unknown]')) return _answerStop(stopId, { verdict: 'no', shownName }, `Noted: not ${shownName}`);
    if (el('[data-pl-cancel]')) { _placeEdit = null; _renderData(); }
  });
  page.addEventListener('submit', e => {
    const form = e.target.closest('[data-pl-form]');
    if (!form) return;
    e.preventDefault();
    const pick = form.closest('.pl-pick');
    const name = form.querySelector('input').value.trim();
    if (!name) return;
    _answerStop(pick.dataset.plStop, { verdict: 'no', shownName: pick.dataset.plName, name }, `Learned: ${name}`);
  });
}

let _pt = null;   // modules/printer-tile.js
async function loadDataSurface() {
  const page = document.getElementById('data-page');
  if (!page) return;
  _wirePlaces(page);
  const g = p => Promise.resolve(p).then(x => x, () => null);
  if (!_pt) _pt = await g(import('./modules/printer-tile.js'));
  const [sig, devS, work] = await Promise.all([
    readSignals(),
    g(db.collection('devices').doc('primary').get()),   // bridge sync metadata only (app state)
    g(_operatorFetch(__STATE_URL__).then(r => r.json()).catch(() => null)),
  ]);
  _dataLast = { sig, devS, work };
  _renderData();
}
// Render from the last fetch: UI clicks (open a picker, cancel) redraw instantly without re-reading.
let _dataLast = null;
function _renderData() {
  const page = document.getElementById('data-page');
  if (!page || !_dataLast) return;
  const { sig, devS, work } = _dataLast;
  const lr = id => _readingFor(id, sig) || {};

  // ── Health (full width) ──
  const sl = sig.sleep || {}, hrv = sig.hrv || {}, hr = sig['heart-rate'] || {}, rec = sig.recovery || {}, body = sig.body || {};
  const steps = sig.steps && sig.steps.steps != null ? sig.steps.steps : null;
  const chr = hr.currentHeartRate;
  const chrAtMs = hr.currentHeartRateAt != null ? (Number(hr.currentHeartRateAt) > 1e12 ? Number(hr.currentHeartRateAt) : Number(hr.currentHeartRateAt) * 1000) : null;
  const chrAge = chrAtMs != null ? Math.round((Date.now() - chrAtMs) / 60000) : null;
  const sleepSub = [_hm(sl.totalDurationMinutes), sl.deepMinutes != null ? `deep ${Math.round(sl.deepMinutes)}m` : null, sl.remMinutes != null ? `REM ${Math.round(sl.remMinutes)}m` : null].filter(Boolean).join(' · ');
  const hrvSub = hrv.sevenDayBaselineMs != null ? `7-day ${Math.round(hrv.sevenDayBaselineMs)}${hrv.deltaPct != null ? ` · ${_pctTxt(hrv.deltaPct)}` : ''}${hrv.thirtyDayBaselineMs != null ? ` · 30-day ${Math.round(hrv.thirtyDayBaselineMs)}` : ''}` : '';
  const hrvCls = hrv.deltaPct != null && hrv.deltaPct <= -10 ? 'warn' : '';
  const nowHr = chr != null ? `now ${Math.round(chr)} bpm${chrAge != null && chrAge > 20 ? ` (${chrAge < 60 ? chrAge + 'm' : Math.floor(chrAge / 60) + 'h'} ago)` : ''}` : '';
  const prevW = body.previousDate ? _dShort(new Date(`${body.previousDate}T10:00:00Z`)) : null;
  const wSub = body.deltaLb != null ? `${body.deltaLb > 0 ? '+' : ''}${Number(body.deltaLb).toFixed(1)} lb${prevW ? ` since ${prevW}` : ''}` : (body.date ? `weighed ${_dShort(new Date(`${body.date}T10:00:00Z`))}` : '');
  const recSub = [rec.movementIndex != null ? `movement ${rec.movementIndex}` : null, rec.vo2Max != null ? `VO₂ max ${rec.vo2Max}` : null].filter(Boolean).join(' · ');
  const health = _dtile('Health', 'var(--green)',
    sl.sessionDate ? esc(`Sleep from ${_dDayLabel(sl.sessionDate).toLowerCase() === 'today' ? 'last night' : _dDayLabel(sl.sessionDate)}`) : '',
    `<div class="dstats">
      ${_dstat('Sleep', _r(sl.sleepScore != null ? sl.sleepScore : sl.score), '', esc(sleepSub))}
      ${_dstat('HRV', _r(hrv.nightlyHrvMs), 'ms', esc(hrvSub), hrvCls)}
      ${_dstat('Resting HR', _r(hr.restingHeartRate), 'bpm', esc(nowHr))}
      ${_dstat('Steps', steps != null ? Number(steps).toLocaleString() : null, '', esc(['today', rec.activeMinutes != null ? `${rec.activeMinutes} active min` : null].filter(Boolean).join(' · ')))}
      ${_dstat('Weight', _num(body.weight_lb, 1), 'lb', esc(wSub))}
      ${_dstat('Body fat', _num(body.body_fat, 1), '%', esc(body.source ? `from ${body.source}` : ''))}
      ${_dstat('Recovery', rec.recoveryIndex, '', esc(recSub))}
    </div>`, 'full');

  // ── Weather (real weather, current + hourly + days) ──
  const owr = lr('openweather'), owm = owr.metadata || {};
  const temp = (owm.current && owm.current.temp) != null ? owm.current.temp : owr.value;
  const wDesc = owm.description || (owm.current && owm.current.description) || '';
  const rain = owm.rain || {};
  const facts = [owm.feelsLike != null ? `Feels ${Math.round(owm.feelsLike)}°` : null, owm.humidity != null ? `humidity ${owm.humidity}%` : null,
    owm.windSpeed != null ? `wind ${Math.round(owm.windSpeed)} mph` : null, owm.uvIndex != null ? `UV ${Math.round(owm.uvIndex)}` : null,
    rain.next3hMm ? `${rain.next3hMm} mm rain in the next 3 h` : null].filter(Boolean).join(' · ');
  const hourly = (Array.isArray(owm.hourlyForecast) ? owm.hourlyForecast : []).slice(0, 8).map(h => {
    const d = h.dt ? new Date(h.dt * 1000) : null;
    const p = h.precipProbability != null ? Math.round(h.precipProbability * (h.precipProbability <= 1 ? 100 : 1)) : null;
    return `<div class="wx-h"><span class="wx-ht">${d ? esc(d.toLocaleTimeString('en-US', { hour: 'numeric', timeZone: _TZ })) : ''}</span><b>${h.temp != null ? Math.round(h.temp) + '°' : '—'}</b><span class="wx-hp">${p != null && p >= 20 ? p + '%' : ''}</span></div>`;
  }).join('');
  const daily = (Array.isArray(owm.dailyForecast) ? owm.dailyForecast : []).slice(0, 5).map(d => {
    const p = d.precipProbabilityDayMax != null ? Math.round(d.precipProbabilityDayMax * (d.precipProbabilityDayMax <= 1 ? 100 : 1)) : null;
    return `<div class="wx-d"><span class="wx-dd">${esc(_fcDay(d.dt))}</span><span class="wx-dx">${esc(d.description || '')}</span><span class="wx-dp">${p != null && p >= 20 ? p + '%' : ''}</span><b>${d.tempMax != null ? Math.round(d.tempMax) : '—'}°</b><span class="wx-dl">${d.tempMin != null ? Math.round(d.tempMin) : '—'}°</span></div>`;
  }).join('');
  const weather = _dtile('Weather', 'var(--blue)', owr.timestamp ? esc(`updated ${_ageStr(owr.timestamp)}`) : '',
    temp == null ? _empty('No weather reading yet.') :
    `<div class="wx-now"><span class="wx-t">${Math.round(temp)}°</span><div class="wx-nd"><b>${esc(wDesc ? wDesc[0].toUpperCase() + wDesc.slice(1) : '')}</b><span>${esc(facts)}</span></div></div>
     ${hourly ? `<div class="wx-hours">${hourly}</div>` : ''}${daily ? `<div class="wx-days">${daily}</div>` : ''}`);

  // ── Places (where now + recent stops, all visible) ──
  const loc = (sig.location && sig.location.device) || {};
  const stops = (sig.location && Array.isArray(sig.location.stops)) ? sig.location.stops : [];
  const nowLine = loc.atHome != null
    ? `<div class="pl-now"><span class="ldot" style="background:${loc.atHome ? 'var(--green)' : 'var(--amber)'}"></span><b>${loc.atHome ? 'Home' : (loc.placeName ? esc(loc.placeName) : 'Away')}</b>${loc.movementState ? `<span> · ${esc(loc.movementState)}</span>` : ''}</div>` : '';
  const stopRows = stops.slice(0, 6).map(_stopRow).join('');
  const places = _dtile('Places', 'var(--cyan)', loc.updatedAt ? esc(`last ping ${_ageStr(loc.updatedAt)}`) : '',
    (nowLine || '') + (stopRows ? `<div class="dt-sub">Recent stops</div><div class="dt-list">${stopRows}</div>` : _empty('No stops in the last 48 hours.')));

  // ── Calendar (the agenda: today, tomorrow, the next days) ──
  const cal = sig.calendar || {};
  const nowMs = Date.now(), todayKey = _dKey(new Date());
  const evs = (Array.isArray(cal.events) ? cal.events : []).map(e => {
    const allDay = !!e.isAllDay;
    const s = allDay ? null : new Date(e.start), en = allDay ? null : new Date(e.end || e.start);
    const key = allDay ? String(e.start || '').slice(0, 10) : (s && !isNaN(s) ? _dKey(s) : null);
    return { title: e.title || '(no title)', allDay, s, en, key };
  }).filter(e => e.key && e.key >= todayKey)
    .sort((a, b) => a.key.localeCompare(b.key) || (a.allDay ? -1 : b.allDay ? 1 : a.s - b.s)).slice(0, 12);
  const upcoming = evs.filter(e => e.allDay || !e.en || e.en.getTime() >= nowMs);
  const next = upcoming.find(e => !e.allDay) || upcoming[0] || null;
  let lastKey = '';
  const agenda = evs.filter(e => e !== next).map(e => {
    const head = e.key !== lastKey ? `<div class="dt-sub">${esc(_dDayLabel(e.key))}</div>` : ''; lastKey = e.key;
    const past = !e.allDay && e.en && e.en.getTime() < nowMs;
    const now = !e.allDay && e.s && e.s.getTime() <= nowMs && e.en && e.en.getTime() >= nowMs;
    const time = e.allDay ? 'All day' : `${_dTime(e.s)}${e.en && e.en > e.s ? `–${_dTime(e.en)}` : ''}`;
    return `${head}<div class="dt-row${past ? ' past' : ''}${now ? ' now' : ''}"><span class="dt-time cal-t">${esc(time)}</span><span class="dt-main">${esc(e.title)}</span></div>`;
  }).join('');

  const nextHtml = next ? (() => {
    const when = next.allDay ? `${_dDayLabel(next.key)} · all day` : `${_dDayLabel(next.key)} · ${_dTime(next.s)}${next.en && next.en > next.s ? `–${_dTime(next.en)}` : ''}`;
    const isNow = !next.allDay && next.s && next.s.getTime() <= nowMs;
    return `<div class="cal-next"><span class="ds-l">${isNow ? 'Now' : 'Next'}</span><b>${esc(next.title)}</b><span class="ds-s">${esc(when)}</span></div>`;
  })() : '';
  const restCount = evs.filter(e => e !== next).length;
  const calendar = _dtile('Calendar', 'var(--amber)', cal.syncedAt ? esc(`synced ${_ageStr(cal.syncedAt)}`) : '',
    next ? `${nextHtml}${restCount ? `<details class="cal-more"><summary>${restCount} more in the next few days</summary><div class="dt-list">${agenda}</div></details>` : ''}`
      : _empty('Nothing on the calendar for the next few days.'));

  // ── Work (GitHub at a glance + the work week) ──
  const ghr = lr('github'), ghm = ghr.metadata || {};
  const byDay = ghm.byDay && typeof ghm.byDay === 'object' ? ghm.byDay : {};
  const days14 = Array.from({ length: 14 }, (_, i) => _dKey(new Date(Date.now() - (13 - i) * 864e5)));
  const counts = days14.map(k => (byDay[k] && byDay[k].commits) || 0);
  const maxC = Math.max(1, ...counts);
  const bars = days14.map((k, i) => `<span class="wk-b${k === todayKey ? ' today' : ''}${byDay[k] && byDay[k].lateNight ? ' late' : ''}" style="height:${Math.max(4, Math.round(counts[i] / maxC * 100))}%" title="${esc(_dDayLabel(k))}: ${counts[i]} commits"></span>`).join('');
  const repos = ghm.commitsByRepo && typeof ghm.commitsByRepo === 'object' ? Object.entries(ghm.commitsByRepo).sort((a, b) => b[1] - a[1]).slice(0, 3) : [];
  const ww = (work && work.state && work.state.workWeek) || {};
  const workWeek = ww.busynessScore != null ? `<div class="dt-foot">Work week: busyness ${ww.busynessScore}/100${ww.calendarFill != null ? ` · calendar ${Math.round(ww.calendarFill * 100)}% full` : ''}${ww.emailVolume != null ? ` · ${ww.emailVolume} emails` : ''}</div>` : '';
  const workTile = _dtile('Work', 'var(--violet)', ghr.timestamp ? esc(`GitHub ${_ageStr(ghr.timestamp)}`) : '',
    ghr.value == null ? _empty('No GitHub reading yet.') :
    `<div class="wk-top">${_dstat('Commits', Number(ghr.value).toLocaleString(), '', 'last 7 days')}${_dstat('Late nights', ghm.lateNightDays7d != null ? ghm.lateNightDays7d : null, '', 'this week')}</div>
     <div class="wk-bars" aria-label="Commits per day, last 14 days">${bars}</div>
     ${repos.length ? `<div class="dt-list">${repos.map(([r, c]) => `<div class="dt-row"><span class="dt-main">${esc(r.split('/').pop())}</span><span class="dt-time">${c}</span></div>`).join('')}</div>` : ''}${workWeek}`);

  // ── Needs you at work: PM's attention feed (2026-11-18) ──
  // PM sends it on its status summary (the workload signal keeps it whole): dropped balls (a commitment or a buried
  // request with no follow-through), important meetings coming up, big emails. Dropped balls first. Its own age shows;
  // nothing sent reads as "not on", never as "nothing needs you".
  const attentionTile = _attentionTile((((sig.workload || {}).agents || {}).rupert_pm || {}).attention);

  // ── Claude plan ──
  const ai = sig['ai-usage'] || {};
  const windows = Array.isArray(ai.windows) ? ai.windows : [];
  const ci = ai.lastCheckIn;
  const checkIn = ci ? `<div class="dt-foot">${esc(ci.status)} · checked ${esc(_ageStr(ci.at))}</div>` : '';
  const plan = _dtile('Claude plan', 'var(--accent)', ai.capturedAt ? esc(`as of ${_ageStr(ai.capturedAt)}`) : '',
    windows.length ? `<div class="dt-list">${windows.map(w => {
      const p = Math.max(0, Math.min(100, Number(w.percentUsed) || 0));
      const resets = w.resetsAt ? (() => { const d = new Date(w.resetsAt); return isNaN(d) ? '' : `resets ${_dDayLabel(_dKey(d)) === 'Today' ? '' : _dDayLabel(_dKey(d)) + ' '}${_dTime(d)}`; })() : '';
      return `<div class="pl-bar"><div class="pl-bl"><span>${esc(w.label)}</span><b>${p}%</b></div><div class="bar"><span class="${p >= 80 ? 'hot' : ''}" style="width:${p}%"></span></div>${resets ? `<span class="ds-s">${esc(resets)}</span>` : ''}</div>`;
    }).join('')}</div>${ai.extraUsage && ai.extraUsage.enabled && ai.extraUsage.spent != null ? `<div class="dt-foot">Extra usage: ${esc(ai.extraUsage.currency || '$')}${Number(ai.extraUsage.spent).toFixed(2)}${ai.extraUsage.monthlyLimit != null ? ` of ${ai.extraUsage.monthlyLimit}` : ''} this month</div>` : ''}${checkIn}`
      : (checkIn || _empty('No usage reading yet.')));

  // ── Printer (modules/printer-tile.js): what is printing, and what came off it this week ──
  const pt = sig.printer || {};
  const printer = _dtile('Printer', 'var(--accent)', pt.lastPrintAt ? esc(`last print ${_ageStr(pt.lastPrintAt)}`) : '',
    _pt ? _pt.printerBody(pt, { nowMs: Date.now(), when: ms => { const d = new Date(ms), day = _dDayLabel(_dKey(d)); return `${day === 'Today' ? 'today' : day === 'Yesterday' ? 'yesterday' : day} ${_dTime(d)}`; } }) : '');

  // ── Space weather (last, compact) ──
  const kpv = lr('noaa-kp').value, bzv = lr('noaa-bz').value, swv = lr('solar-wind').value;
  const xr = (lr('noaa-xray').metadata && lr('noaa-xray').metadata.fluxLabel) || lr('noaa-xray').label;
  const space = _dtile('Space weather', 'var(--subtle)', '',
    `<div class="dstats compact">
      ${_dstat('Kp', kpv != null ? Number(kpv).toFixed(1) : null, '', '', kpv >= 5 ? 'warn' : '')}
      ${_dstat('Bz', bzv != null ? Number(bzv).toFixed(1) : null, 'nT', '', bzv <= -10 ? 'warn' : '')}
      ${_dstat('Solar wind', swv != null ? Math.round(swv) : null, 'km/s', '')}
      ${_dstat('X-ray', xr || null, '', '', (typeof xr === 'string' && /^[MX]/.test(xr)) ? 'warn' : '')}
    </div>`, 'compact');

  const fresh = devS && devS.data && devS.data() && (devS.data().lastFullSyncAt || devS.data().lastDataRefreshAt);
  page.innerHTML = `
    <div class="pagehead"><h2>Data</h2><div style="margin-left:auto;display:flex;align-items:center;gap:9px">${fresh ? `<span class="meta">phone synced ${esc(_ageStr(fresh))}</span>` : ''}<button class="pillbtn" id="data-sync">↻ Sync</button></div></div>
    <div class="dgrid">${health}${weather}${places}${calendar}${attentionTile}${workTile}${plan}${printer}${space}</div>`;

  const syncBtn = document.getElementById('data-sync');
  if (syncBtn) syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true; syncBtn.textContent = 'Syncing…';
    try { await _operatorFetch(SYNC_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
    catch (e) { console.warn('force sync', e); }
    loadDataSurface();
  });
}

// ── Drawer ──
function openDrawer()  { document.getElementById('drawer').classList.add('open');  document.getElementById('scrim').classList.add('open'); }
function closeDrawer() { document.getElementById('drawer').classList.remove('open'); document.getElementById('scrim').classList.remove('open'); }
document.getElementById('btn-menu').addEventListener('click', openDrawer);
document.getElementById('drawer-x').addEventListener('click', closeDrawer);
document.getElementById('scrim').addEventListener('click', closeDrawer);
document.getElementById('btn-home').addEventListener('click', () => setSurface('home'));
document.getElementById('drawer-home').addEventListener('click', () => setSurface('home'));
document.querySelectorAll('[data-surface]').forEach(b => b.addEventListener('click', () => setSurface(b.dataset.surface)));
wirePullToRefresh();
wireHealthPill();
wirePlaceChip();

// address to open; its tap → PWA deep link belongs to the app.
document.getElementById('link-director').addEventListener('click', e => {
  e.preventDefault(); closeDrawer(); showToast('Open the Phone/Auto Bridge app on your phone');
});

(() => {
  const app = document.getElementById('app'), btn = document.getElementById('nav-collapse');
  document.querySelectorAll('#drawer .ditem').forEach(i => { const l = i.querySelector('.dl') || i.querySelector('span:not(.g)'); if (l && !i.title) i.title = l.childNodes[0] ? l.childNodes[0].textContent.trim() : l.textContent.trim(); });
  const set = min => {
    app.classList.toggle('nav-min', min);
    btn.setAttribute('aria-expanded', String(!min));
    btn.title = min ? 'Expand the menu' : 'Collapse the menu'; btn.setAttribute('aria-label', btn.title);
    try { localStorage.setItem('rl-nav-min', min ? '1' : '0'); } catch (e) {}
  };
  let min = false; try { min = localStorage.getItem('rl-nav-min') === '1'; } catch (e) {}
  set(min);
  btn.addEventListener('click', () => set(!app.classList.contains('nav-min')));
})();

// ─── Tick Button ──────────────────────────────────────────────────────────────

document.getElementById('btn-tick').addEventListener('click', async () => {
  closeDrawer();
  showToast('Running a brain tick…');
  try {
    await fns.httpsCallable('runTickNow')({});
    showToast('Brain tick done');
  } catch (e) {
    showToast('Brain tick failed', true);
    console.error('tick failed', e);
  }
});

// ─── Bootstrap on sign-in ─────────────────────────────────────────────────────

function onSignedIn() {
  if (_loadedSurfaces.has('__init__')) return;
  _loadedSurfaces.add('__init__');
  wireHome();
  watchSwarmHealth();
  watchPlace();
  // Notification deep-link: a tap on a pushed notification opens …/?open=<surface|feedId>. A known
  // surface drives straight there; anything else is a feed-entry id (deliver() routes every push to
  // its own feed doc — no dead trails) or a request's id (LC-NNNN, its card) → open Home, wherever he last was,
  // and scroll/flash that card.
  const deep = new URLSearchParams(location.search).get('open');
  const isSurface = !!(deep && SURFACE_LOADERS[deep]);
  _deepFeedId = (deep && !isSurface) ? deep : null;
  const last = isSurface ? deep : _deepFeedId ? 'home' : (localStorage.getItem('rl-surface') || 'home');
  setSurface(SURFACE_LOADERS[last] ? last : "home");                       // 'home' loads the feed; the feed listener fires _highlightFeedEntry
  if (deep) { try { history.replaceState(null, '', location.pathname); } catch (e) {} }  // consume the param
}

// ─── HOME — the briefing feed ───────────────────────────────────────────────────
// The feed is the substrate: Rupert's async output as actionable cards. PR-1 wires
// the two clearly-available sources (the composed morningBrief hero + brainInsights);
// swarm health + the location HIL cards land in their own PRs.

const CHAT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
const _INSIGHT_COLORS = { alert: 'var(--amber)', warning: 'var(--amber)', health: 'var(--green)', location: 'var(--cyan)', system: 'var(--violet)' };

// LIVE feed — subscribes to its sources so cards stay fresh with no manual refresh.
// The old one-shot .get() froze the feed at first paint: any brainInsight created
// after the surface first loaded (e.g. the 08:46 HRV-recovery insight) never showed,
// while earlier space-weather cards did. Attach the listeners once, re-render on every
// change, stay live for the session ("not 2005").
let _feedUnsubs    = [];

//   · `feed`     — the unified delivery feed going forward (every source, written by deliver()).
//   · `insights` — the pre-refactor history (`brainInsights`; frozen — the dispatcher now writes
//                  `feed`). Still read so the history is never dropped.
// `*Older` = pages fetched on demand by "Load earlier", which pages back through BOTH.
const _feedCache   = { feed: [], feedOlder: [], insights: [], insightsOlder: [], briefs: [], briefsOlder: [] };
// ONE time window for every source (2026-11-15). Each source used to load its own latest N: 18 of the feed's

// frozen October history, skipping everything between. Now every source loads everything since _feedFloor,
// so whatever the feed shows is complete back to that date; "Load earlier" moves the floor back for all of them.
const FEED_PAGE_DAYS = 14;
const _dayStartMs = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
let _feedFloor = 0;                // ms: the feed holds EVERY entry from every source at or after this
const _floorTs   = ms => firebase.firestore.Timestamp.fromMillis(ms);
const _floorDate = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
let _feedMoreExhausted = false;   // set once a "Load earlier" page finds nothing older in EITHER collection
let _deepFeedId = null;           // a push deep-links to its own feed entry (?open=<feedId>) → scroll + flash
const _todayET = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

function _feedTs(v) {
  if (!v) return 0;
  if (v.toDate) return v.toDate().getTime();
  const t = new Date(v).getTime();
  return isNaN(t) ? 0 : t;
}

// The brief collapses to one line (remembered for the day; tomorrow's opens expanded). Expanded, it takes
// the whole column and the feed hides: one scroll area, never two. Everything else is the FEED: one
// column, newest first, every card with its day and time, live (new cards arrive marked New).

// (its date + compose time), so any newly delivered brief, even a re-compose the same day, opens expanded.
const BRIEF_COLLAPSED_KEY = 'rl-brief-collapsed';
let _feedPrimedAt = 0;                             // first paint; cards created after it are New
let _feedUpdatedAt = null;

const _briefReady = b => !!(b && b.meta && b.meta.done && ((typeof b.meta.body === 'string' && b.meta.body) || (Array.isArray(b.meta.insights) && b.meta.insights.length)));
const _briefTs = b => _feedTs(b.meta && b.meta.at) || _feedTs(b.meta && b.meta.eventAt) || _feedTs(b.date) || Date.now();
const _briefId = b => `${b.date}@${_briefTs(b)}`;
const _todaysBrief = () => _feedCache.briefs.find(b => b && b.date === _todayET()) || null;
function _briefCollapsed(b) {
  if (!b) return false;
  try { return localStorage.getItem(BRIEF_COLLAPSED_KEY) === _briefId(b); } catch (e) { return false; }
}
function _toggleBrief() {
  const b = _todaysBrief();
  if (!b) return;
  const collapse = !_briefCollapsed(b);
  try { collapse ? localStorage.setItem(BRIEF_COLLAPSED_KEY, _briefId(b)) : localStorage.removeItem(BRIEF_COLLAPSED_KEY); } catch (e) {}
  _renderPinned();
  // Whichever holds the brief now: the feed (collapsed), the whole body (open, one column) or the pinned area (open,

  for (const id of collapse ? ['home-scroll'] : ['home-body', 'pinned']) { const sc = document.getElementById(id); if (sc) sc.scrollTop = 0; }
}
const _briefDay = b => new Date(`${b.date}T10:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/New_York' });
function _briefLead(b) {
  const m = b.meta || {};
  if (m.openingLine) return m.openingLine;
  const first = Array.isArray(m.insights) && m.insights[0];
  return first ? (first.title || first.message || '') : '';
}
// The collapsed brief: one line; tapping anywhere on it expands.
function _briefBar(b) {
  const key = `brief-${b.date}`;
  const side = window.rupertChat?.sideFor(key);
  return `<section class="fcard brief-bar${_chatCls(key)}" style="--c:var(--green)">
    <button class="bb-open" data-brief-toggle aria-expanded="false"><span class="dot"></span><span class="bb-k">Brief</span><span class="bb-t">${esc(_briefDay(b))} morning</span><span class="bb-l">${esc(_briefLead(b))}</span></button>
    ${side ? `<button class="inchat" data-side-focus="${esc(side.id)}"><i></i>In side chat</button>` : ''}
    <button class="bb-x" data-brief-toggle aria-label="Expand the brief">Expand</button>
  </section>`;
}
// A past brief in the feed: its day, its opening line, the full card one tap away.
/** A card's HTML as its words, for the feed search. */
const _plainText = html => String(html).replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ');
function renderPastBrief(b) {
  const lead = _briefLead(b);
  return `<article class="fcard brief-past" style="--c:var(--green)">
    <div class="c-label"><span class="dot"></span><span class="c-kind">Morning brief</span><span class="c-when">${esc(_fmtWhen(new Date(_briefTs(b))))}</span></div>
    <h3 class="c-title">${esc(_briefDay(b))} morning</h3>
    ${lead ? `<div class="c-body"><p>${esc(lead)}</p></div>` : ''}
    <details class="bp-more"><summary>Read the full brief</summary>${renderBriefHero(b)}</details>
  </article>`;
}

function _renderPinned() {
  const pb = document.getElementById('pin-brief');
  const main = document.getElementById('home-main');
  if (!pb || !main) return;
  const today = _todaysBrief();
  if (_briefReady(today)) {
    const collapsed = _briefCollapsed(today);
    pb.innerHTML = collapsed ? _briefBar(today)
      : renderBriefHero(today, { pinned: true }) + '<button class="brief-done" data-brief-toggle>Collapse the brief</button>';
    main.classList.toggle('brief-open', !collapsed);
  } else {
    pb.innerHTML = _composingRow(today);   // progress while today's brief composes; nothing before the wake
    main.classList.remove('brief-open');
  }
}

// under its own header. Narrower (phone, small windows) it is one column by time, both kinds together.
// The split reads each entry's delivery `source` (comms/deliver.ts DELIVERY_SOURCES); pre-refactor
// entries with no source fall back to their category.

// (multi-select; none = all) and a text search narrow what's shown. The tab and the types are remembered per device.
const FEED_TYPE_LABELS = { brief: 'Briefs', sleep: 'Sleep', location: 'Places', calendar: 'Calendar', health: 'Health', weather: 'Weather',
  solar: 'Space weather', environment: 'Environment', otto: 'Otto', insight: 'Insights', summary: 'Summaries', 'life-event': 'Life events',
  reminder: 'Reminders', schedule: 'Scheduling', profile: 'Profile', body: 'Body', news: 'News', system: 'Swarm health', lens: 'Lens', pm: 'Leads',
  alert: 'Alerts', warning: 'Warnings' };

const _SOURCE_TYPES = { 'swarm-health': 'system', 'swarm-alert': 'alert', 'lens-health': 'lens', leads: 'pm' };
const _typeOf = d => _SOURCE_TYPES[d.source] || String(d.category || 'insight').toLowerCase();
const _typeLabel = t => FEED_TYPE_LABELS[t] || (t.charAt(0).toUpperCase() + t.slice(1).replace(/[-_]/g, ' '));
const _lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const _lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
let _feedTypes = new Set(_lsGet('rl-feed-types', []));   // empty = every type
let _feedQuery = '';
function _feedFiltersWire() {
  const bar = document.getElementById('feed-filters');
  if (!bar || bar.dataset.wired) return;
  bar.dataset.wired = '1';
  const ico = d => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2">${d}</svg>`;
  bar.innerHTML = `
    <input class="ff-q" type="search" placeholder="Search" aria-label="Search the feed" hidden />
    <button class="ff-ico" data-ff-search title="Search the feed" aria-label="Search the feed">${ico('<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.5" y2="16.5"/>')}</button>
    <button class="ff-ico" data-ff-types title="Filter by type" aria-label="Filter by type" aria-expanded="false">${ico('<path d="M3 5h18l-7 8v6l-4 2v-8z"/>')}<b class="ff-n"></b></button>
    <div class="ff-chips" role="group" aria-label="Filter by type" hidden></div>`;
  const q = bar.querySelector('.ff-q'), chips = bar.querySelector('.ff-chips'), tbtn = bar.querySelector('[data-ff-types]');
  bar.addEventListener('click', e => {
    if (e.target.closest('[data-ff-search]')) { q.hidden = !q.hidden || !!q.value; if (!q.hidden) q.focus(); return; }
    if (e.target.closest('[data-ff-types]')) { chips.hidden = !chips.hidden; tbtn.setAttribute('aria-expanded', String(!chips.hidden)); return; }
    const chip = e.target.closest('[data-ff-type]');
    if (!chip) return;
    const t = chip.dataset.ffType;
    if (t === '*') _feedTypes.clear(); else _feedTypes.has(t) ? _feedTypes.delete(t) : _feedTypes.add(t);
    _lsSet('rl-feed-types', [..._feedTypes]);
    _renderFeed();
  });
  let deb = null;
  q.addEventListener('input', e => { clearTimeout(deb); deb = setTimeout(() => { _feedQuery = e.target.value.trim().toLowerCase(); _renderFeed(); }, 150); });
  q.addEventListener('keydown', e => { if (e.key === 'Escape') { q.value = ''; _feedQuery = ''; q.hidden = true; _renderFeed(); } });
  q.addEventListener('blur', () => { if (!q.value) q.hidden = true; });
}
// The chips offer the types present in what the reader can see (the active tab on the phone, both sides wide).
function _feedFiltersPaint(scope) {
  const bar = document.getElementById('feed-filters');
  if (!bar) return;
  bar.classList.toggle('two', _feedTwoColNow);
  const chip = (t, label, n, on) => `<button class="ff-chip${on ? ' on' : ''}" data-ff-type="${esc(t)}" aria-pressed="${on}">${esc(label)}${n != null ? `<span>${n}</span>` : ''}</button>`;
  const group = items => {
    const counts = new Map();
    for (const t of items) counts.set(t.type, (counts.get(t.type) || 0) + 1);
    return [...counts.keys()].sort((a, b) => _typeLabel(a).localeCompare(_typeLabel(b))).map(t => chip(t, _typeLabel(t), counts.get(t), _feedTypes.has(t))).join('');
  };

  const groups = group(scope);

  // A remembered type that isn't in view stays selected (it may come back) but shows, so it can be cleared.
  const inView = new Set(scope.map(t => t.type));
  const hidden = [..._feedTypes].filter(t => !inView.has(t)).map(t => chip(t, _typeLabel(t), 0, true)).join('');
  bar.querySelector('.ff-chips').innerHTML = chip('*', 'All', null, !_feedTypes.size) + groups + hidden;
  // The type icon says how many types are picked (none = all), so a narrowed feed never hides the fact.
  const n = bar.querySelector('.ff-n'); if (n) n.textContent = _feedTypes.size ? String(_feedTypes.size) : '';
  bar.querySelector('[data-ff-types]')?.classList.toggle('on', _feedTypes.size > 0);
}
let _feedTwoColNow = false;
const _feedTwoCol = () => false;

function _renderFeed() {
  _renderPinned();
  const feed = document.getElementById('feed');
  if (!feed) return;
  const timed = [];

  for (const b of [..._feedCache.briefs, ..._feedCache.briefsOlder]) {
    try {
      if (!_briefReady(b) || b.date === _todayET()) continue;
      // The search reads the whole brief, not only its opening line (2026-11-21: "Bacari Grill" was in a brief's body).
      const html = renderPastBrief(b);
      timed.push({ ts: _briefTs(b), html, sys: false, type: 'brief', text: `${_briefDay(b)} morning ${b.date} ${_plainText(html)}` });
    } catch (e) { console.warn('feed: past brief', e); }
  }
  // The complete log = the unified feed + the frozen pre-refactor history, plus everything paged in

  // belt-and-braces). EVERY event is present and ordered by time — none dropped, none privileged.
  const merged = [..._feedCache.feed, ..._feedCache.feedOlder, ..._feedCache.insights, ..._feedCache.insightsOlder];
  const seen = new Set();

  // pinned, so the chips, their counts and the search never count it either.
  const entries = merged.filter(d => { const k = d.id || `${d.title}|${_feedTs(d.createdAt)}`; if (seen.has(k)) return false; seen.add(k); return true; })
    ;
  try { entries.forEach(d => timed.push({ ts: _feedTs(d.createdAt), html: renderInsightCard(d), sys: false, type: _typeOf(d), text: `${d.title || ''} ${d.message || d.body || ''} ${d.category || ''}` })); } catch (e) { console.warn('feed: entries', e); }

  timed.sort((a, b) => b.ts - a.ts);   // newest first
  _feedTwoColNow = _feedTwoCol();
  document.getElementById('home-main')?.classList.toggle('two-col', _feedTwoColNow);
  _feedFiltersWire();

  const scope = timed;
  _feedFiltersPaint(scope);
  const q = _feedQuery;

  const sideFilter = items => {
    const here = new Set(items.map(t => t.type));
    const sel = [..._feedTypes].filter(t => here.has(t));
    return items.filter(t => (!sel.length || sel.includes(t.type)) && (!q || String(t.text || '').toLowerCase().includes(q)));
  };
  const shown = [...sideFilter(scope.filter(t => !t.sys)), ...sideFilter(scope.filter(t => t.sys))].sort((a, b) => b.ts - a.ts);
  // Load-more: the feed IS the complete log. Page back through ALL of it on demand (every source),

  const since = _feedFloor ? new Date(_feedFloor).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const more = `<p class="feed-since">${_feedMoreExhausted ? "That's the whole log." : `Everything since ${esc(since)}.`}</p>`
    + (_feedMoreExhausted ? '' : '<button class="feed-more" data-feed-more>Load earlier</button>');
  const none = (_feedTypes.size || q) ? '<p class="empty-state">Nothing matches these filters.</p>' : '<p class="empty-state">Nothing here yet.</p>';

  const col = (title, sub, list) => `<section class="fcol"><div class="fcol-h"><span class="fcol-t">${title}</span><span class="fcol-s">${sub}</span><span class="fcol-n">${list.length}</span></div>${list.map(t => t.html).join('') || none}${more}</section>`;
  const html = (shown.map(t => t.html).join('') || none) + more;

  // A live repaint never moves the reader, whichever element is scrolling: the feed, the whole body
  // (brief expanded), or either column.
  const scrollers = ['home-scroll', 'home-body'].map(id => document.getElementById(id)).filter(Boolean);
  const keep = scrollers.map(el => el.scrollTop);
  const keepCols = [...feed.querySelectorAll('.fcol')].map(el => el.scrollTop);
  feed.innerHTML = html || '<p class="empty-state">Nothing yet — Rupert will post here.</p>';
  scrollers.forEach((el, i) => { el.scrollTop = keep[i]; });
  feed.querySelectorAll('.fcol').forEach((el, i) => { if (keepCols[i] != null) el.scrollTop = keepCols[i]; });
  feed.querySelectorAll('[data-feed-more]').forEach(b => b.addEventListener('click', loadMoreFeed));
  const live = document.getElementById('feed-live');
  if (live && _feedUpdatedAt) live.innerHTML = `<i></i>Live · updated ${esc(_feedUpdatedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }))}`;
}

// Page back: move the floor back for EVERY source at once, so the feed stays complete down to the new floor.
// The new floor is FEED_PAGE_DAYS before the newest entry older than the current one, so a quiet stretch never
// yields an empty page. Nothing older in any source → the log ends here.
async function loadMoreFeed() {
  document.querySelectorAll('[data-feed-more]').forEach(b => { b.disabled = true; b.textContent = 'Loading…'; });
  try {
    const floor = _feedFloor;
    const [nf, ni, nb] = await Promise.all([
      db.collection('feed').where('createdAt', '<', _floorTs(floor)).orderBy('createdAt', 'desc').limit(1).get(),
      db.collection('brainInsights').where('createdAt', '<', _floorTs(floor)).orderBy('createdAt', 'desc').limit(1).get(),
      db.collection('morningBrief').where('date', '<', _floorDate(floor)).orderBy('date', 'desc').limit(1).get(),
    ]);
    const next = Math.max(...nf.docs.map(d => _feedTs(d.get('createdAt'))), ...ni.docs.map(d => _feedTs(d.get('createdAt'))),
      ...nb.docs.map(d => Date.parse(`${d.id}T12:00:00`)), 0);
    if (!next) { _feedMoreExhausted = true; _renderFeed(); return; }
    const newFloor = _dayStartMs(Math.min(next, floor) - FEED_PAGE_DAYS * 864e5);
    const range = coll => db.collection(coll).where('createdAt', '>=', _floorTs(newFloor)).where('createdAt', '<', _floorTs(floor)).get();
    const [f, i, b] = await Promise.all([range('feed'), range('brainInsights'),
      db.collection('morningBrief').where('date', '>=', _floorDate(newFloor)).where('date', '<', _floorDate(floor)).get()]);
    _feedCache.feedOlder.push(...f.docs.map(d => ({ id: d.id, ...d.data() })));
    _feedCache.insightsOlder.push(...i.docs.map(d => ({ id: d.id, ...d.data() })));
    _feedCache.briefsOlder.push(...b.docs.map(d => ({ date: d.id, ...d.data() })));
    _feedFloor = newFloor;
    _renderFeed();
  } catch (e) {
    console.warn('feed: load earlier failed', e);
    document.querySelectorAll('[data-feed-more]').forEach(b => { b.disabled = false; b.textContent = 'Load earlier'; });
  }
}

// A pushed notification deep-links to its OWN feed entry (deliver() sets route = feedId). Scroll to
// it + flash. The feed paints async via onSnapshot, so retry briefly until the card is in the DOM.
function _highlightFeedEntry(id) {
  let tries = 0;
  const tick = () => {
    let el = null;
    try { el = document.querySelector(`[data-feed-id="${window.CSS && CSS.escape ? CSS.escape(id) : id}"], .rc-card[data-request="${window.CSS && CSS.escape ? CSS.escape(id) : id}"]`); } catch (e) {}

    if (el) {
      _deepFeedId = null;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('fcard-flash');
      setTimeout(() => el.classList.remove('fcard-flash'), 2400);
      return;
    }
    if (++tries < 20) setTimeout(tick, 150);
  };
  setTimeout(tick, 120);
}

// is mid-compose: the date-keyed morningBrief/{today} doc exists (so it can't false-positive off the
// 24/7-persistent wake stamp) and at least one stage (ring/weather) is done, but meta hasn't. When
// meta is done the composed hero shows instead; a row stuck at n/3 = a compose that failed LOUD,

function _composingRow(b) {
  if (!b || (b.meta && b.meta.done)) return '';
  // v3: the pipeline's phases (gather → leads → investigate → write); v2: ring + weather of 3.
  const v3 = b.v3 || null;
  const loaded = v3 ? ['gather', 'leads', 'investigate', 'write'].filter(p => v3[p]).length : [b.ring && b.ring.done, b.weather && b.weather.done].filter(Boolean).length;
  const total = v3 ? 4 : 3;
  if (loaded === 0) return '';   // nothing composed yet — no honest progress to show
  return `<div class="composing-row" role="status" aria-live="polite">
    <span class="cr-spin" aria-hidden="true"></span>
    <span class="cr-text">Composing morning brief</span>
    <span class="cr-count">${loaded}/${total} loaded</span>
  </div>`;
}

// its own"; a 2 a.m. card was still pinned at 7 until he pressed refresh). A phone that slept with the PWA open can come

// (Firestore's own network cycle: they resume where they were, nothing unchanged is read again) and Home asks its
// server-call cards again, as the refresh key would, without tearing anything down.
function _resyncOnReturn() {
  if (!auth.currentUser) return;
  db.disableNetwork().then(() => db.enableNetwork()).catch(e => console.warn('resume: reconnect', e));
  let surface = 'home'; try { surface = localStorage.getItem('rl-surface') || 'home'; } catch (e) {}
  if (surface !== 'home' || !_feedUnsubs.length) return;
  loadBookingAsks();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') _resyncOnReturn(); });
window.addEventListener('online', _resyncOnReturn);

function loadFeed() {
  const feed = document.getElementById('feed');
  if (!feed) return;
  loadBookingAsks();      // "Rupert asks" — actionable meeting/car booking confirmations at the very top
  if (_feedUnsubs.length) { _renderFeed(); _paintPlaceQuestions(); return; }   // already live — just repaint
  // The live window starts FEED_PAGE_DAYS back; a re-subscribe (refresh) keeps the floor the reader paged to, so
  // the live listeners cover everything already shown and the paged-in pages are dropped (they'd duplicate).
  if (!_feedFloor) _feedFloor = _dayStartMs(Date.now() - FEED_PAGE_DAYS * 864e5);
  _feedCache.feedOlder = []; _feedCache.insightsOlder = []; _feedCache.briefsOlder = [];
  // Each listener fires immediately with current data (first paint) and again on every
  // change. The swarm card is a network read (not a Firestore doc), refreshed alongside.
  _feedUnsubs.push(
    // The unified delivery feed (comms/deliver.ts) — the durable log of EVERYTHING Rupert surfaces
    // (insights, weather/solar/health alerts, Otto, lens, reminders, scheduling). One collection,
    // forward-only; the live window is everything since _feedFloor, "Load earlier" pages back through the whole log.
    db.collection('feed').where('createdAt', '>=', _floorTs(_feedFloor)).orderBy('createdAt', 'desc')
      .onSnapshot(s => {
        _feedCache.feed = s.docs.map(d => ({ id: d.id, ...d.data() }));
        _feedUpdatedAt = new Date();
        if (!_feedPrimedAt) _feedPrimedAt = Date.now();   // after the first paint, arrivals are marked New
        _renderFeed();
        if (_deepFeedId) _highlightFeedEntry(_deepFeedId);
      }, e => console.warn('feed: feed', e)),
    // The composed morning brief (runMetaBrief) — the enriched, once-per-day synthesis, composed in
    // ONE pass on the android-steps wake. When its meta stage is done it IS the "Morning brief" hero
    // (renderBriefHero) — the only one; there is no raw fallback. Until meta.done a compact progress
    // row shows (_composingRow, today's doc only). Every brief since the floor stays in the scroll-back,
    // each labelled with its OWN date.
    db.collection('morningBrief').where('date', '>=', _floorDate(_feedFloor)).orderBy('date', 'desc')
      .onSnapshot(s => { _feedCache.briefs = s.docs.map(d => ({ date: d.id, ...d.data() })); _renderFeed(); }, e => console.warn('feed: brief', e)),
  );
  // Pre-refactor history: the `brainInsights` collection is frozen (new events go to `feed`) but its
  // records are NOT deleted — load the same window once so the feed shows the COMPLETE log from the first
  // paint, not a wipe. "Load earlier" pages further back through every collection.
  db.collection('brainInsights').where('createdAt', '>=', _floorTs(_feedFloor)).orderBy('createdAt', 'desc').get()
    .then(s => { _feedCache.insights = s.docs.map(d => ({ id: d.id, ...d.data() })); _renderFeed(); })
    .catch(e => console.warn('feed: history', e));

  // The top bar's health ages with it too ("silent for N min"); its listener is watchSwarmHealth, on every page.
  if (!_swarmTick) _swarmTick = setInterval(() => { if (_workloadAgents) _paintHealth(); }, 60000);
  // Live cards that come from server calls: listen to the records behind them and re-ask when they change

  // drive's milestones. "Rupert asks": the pending bookings. (Place questions are drawn from their own listener.)
  const onChange = fn => { let first = true, t = null; return () => { if (first) { first = false; return; } clearTimeout(t); t = setTimeout(fn, 800); }; };
  const warn = what => e => console.warn(`feed: ${what} listener`, e);
  _feedUnsubs.push(
    db.collection('pendingBookings').onSnapshot(onChange(loadBookingAsks), warn('bookings')),

    db.collection('pendingPlaceConfirmations').where('status', '==', 'pending')
      .onSnapshot(s => { _pqDocs = s.docs.map(d => ({ id: d.id, ...d.data() })); _paintPlaceQuestions(); }, warn('place questions')),
  );
}

let _workloadAgents = null, _swarmTick = null;

// One dot in the "health" pill for the whole swarm; a tap pushes down each part's dot, the Swarm health page and the
// chat. LIVE on every page: one listener on the workload signal (every agent's status lands there), from sign-in.
let _hp = null;
function watchSwarmHealth() {
  import('./modules/health-pill.js').then(m => { _hp = m; _paintHealth(); }).catch(e => console.warn('health pill', e));
  _sigRef('workload').onSnapshot(snap => {
    _workloadAgents = (_sigVal(snap) || {}).agents || {};
    _paintHealth();
  }, e => console.warn('swarm health', e));
}
function _paintHealth() {
  if (!_hp) return;
  const dots = _workloadAgents ? _hp.healthDots(_workloadAgents) : [];
  const tone = _hp.overallTone(dots);
  const dot = document.getElementById('health-dot'), pill = document.getElementById('health-pill');
  if (dot) dot.className = `hp-dot hp-${tone}`;
  if (pill) pill.title = `Swarm health: ${tone === 'green' ? 'all green' : tone === 'grey' ? 'waiting for the first report' : 'something needs a look'}`;
  const pull = document.getElementById('health-pull');
  if (pull && !pull.hidden) {
    const key = _cardKey('swarm-health', { kind: 'swarm health', title: 'Swarm health', text: dots.map(d => `${d.name}: ${d.tone}${d.why ? ` (${d.why.replace(/\n/g, '; ')})` : ''}`).join('\n') });
    pull.innerHTML = _hp.renderHealthPull(dots, _chatCtl(key, 'the swarm health'));
  }
}
function _healthPullOpen(open) {
  const pull = document.getElementById('health-pull'), pill = document.getElementById('health-pill');
  if (!pull || !pill) return;
  pull.hidden = !open;
  pill.setAttribute('aria-expanded', String(open));
  if (open) { _placePullOpen(false); _paintHealth(); }
}
function wireHealthPill() {
  const pill = document.getElementById('health-pill'), pull = document.getElementById('health-pull');
  if (!pill || !pull) return;
  pill.addEventListener('click', () => _healthPullOpen(pull.hidden));
  pull.addEventListener('click', e => {
    const el = sel => e.target.closest(sel);
    let n;
    if ((n = el('[data-swarm-at]'))) { _healthPullOpen(false); return window.openSwarmHealth(n.dataset.swarmAt || null); }
    if ((n = el('[data-side-focus]'))) { _healthPullOpen(false); return window.rupertChat?.focusSide(n.dataset.sideFocus); }
    if ((n = el('[data-discuss]'))) { _healthPullOpen(false); return discussCard(n.dataset.discuss, n.dataset.ctx); }
  });
  // It closes on a tap anywhere else, or Escape.
  document.addEventListener('click', e => { if (!pull.hidden && !e.target.closest('#health-pull,#health-pill')) _healthPullOpen(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pull.hidden) _healthPullOpen(false); });
}

// Green HOME or amber AWAY beside "health"; a tap pushes down where Rupert thinks he is now, his last stop and the Data
// page. LIVE on every page: one listener on the location signal, from sign-in.
let _pc = null, _placeLoc = null;
function watchPlace() {
  import('./modules/place-chip.js').then(m => { _pc = m; _paintPlace(); }).catch(e => console.warn('place chip', e));
  _sigRef('location').onSnapshot(snap => { _placeLoc = _sigVal(snap) || null; _paintPlace(); }, e => console.warn('place chip', e));
}
function _paintPlace() {
  if (!_pc) return;
  const chip = _pc.placeChip(_placeLoc);
  const pill = document.getElementById('place-pill'), dot = document.getElementById('place-dot'), lbl = document.getElementById('place-lbl');
  if (!pill) return;
  pill.hidden = false;
  pill.title = chip.title;
  pill.className = `pillbtn chip chip-${chip.tone}`;
  if (dot) dot.className = `hp-dot hp-${chip.tone}`;
  if (lbl) lbl.textContent = chip.label;
  const pull = document.getElementById('place-pull');
  if (pull && !pull.hidden) pull.innerHTML = _pc.renderPlacePull(_placeLoc);
}
function _placePullOpen(open) {
  const pull = document.getElementById('place-pull'), pill = document.getElementById('place-pill');
  if (!pull || !pill) return;
  pull.hidden = !open;
  pill.setAttribute('aria-expanded', String(open));
  if (open) { _healthPullOpen(false); _paintPlace(); }
}
function wirePlaceChip() {
  const pill = document.getElementById('place-pill'), pull = document.getElementById('place-pull');
  if (!pill || !pull) return;
  pill.addEventListener('click', () => _placePullOpen(pull.hidden));
  pull.addEventListener('click', e => { if (e.target.closest('[data-place-data]')) { _placePullOpen(false); setSurface('data'); } });
  document.addEventListener('click', e => { if (!pull.hidden && !e.target.closest('#place-pull,#place-pill')) _placePullOpen(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pull.hidden) _placePullOpen(false); });
}

// ─── "Rupert asks" — booking confirmations (meeting + the in-transit CAR query) ──
// handleSchedulingOptions proposes a slot and sends an interactive phone push (Book It/Skip, or the

// Here it's an actionable card driven by the SAME callables the push buttons use (confirmScheduling) —
// so the car query (and any booking confirm) is actionable from the feed too.
async function loadBookingAsks() {
  const el = document.getElementById('booking-asks');
  if (!el) return;
  try {
    const res = await fns.httpsCallable('getSchedulingQueue')();
    const pending = ((res.data && res.data.bookings) || []).filter(b => b && b.status === 'pending_confirmation');
    if (!pending.length) { el.innerHTML = ''; return; }
    el.innerHTML = pending.map(b => {
      const what = b.title || b.context || (b.attendeeName ? `Meeting with ${b.attendeeName}` : 'a booking');
      const when = b.selectedSlotLabel || '';
      return `<div class="pq-card ask-booking" data-id="${esc(b.requestId)}">
        <div class="pq-q">Rupert: book <strong>${esc(what)}</strong>?${when ? `<span class="pq-ctx"> · ${esc(when)}</span>` : ''}</div>
        <div class="pq-choices">
          <button class="pq-choice pq-yes" onclick="answerBookingAsk(this,'confirm')" data-req="${esc(b.requestId)}">Book it</button>
          <button class="pq-choice" onclick="answerBookingAsk(this,'abort')" data-req="${esc(b.requestId)}">Skip</button>
        </div>
      </div>`;
    }).join('');
  } catch (e) {
    el.innerHTML = '';
    console.warn('booking-asks', e);
  }
}

window.answerBookingAsk = async function (btn, action) {
  const requestId = btn.dataset.req;
  const card = btn.closest('.pq-card');
  if (card) card.style.opacity = '0.5';
  try {
    const r = await fns.httpsCallable('confirmScheduling')({ requestId, action });
    showToast(action !== 'confirm' ? 'Skipped' : r?.data?.needsReview ? (r.data.note || 'PM parked it for review') : 'Booking it…', !!r?.data?.needsReview);
    if (card) card.remove();
    loadBookingAsks();
  } catch (e) {
    showToast('Error: ' + (e.message || 'could not update'), true);
    if (card) card.style.opacity = '1';
  }
};

// Drawn from the pendingPlaceConfirmations listener (loadFeed), not a server call, so it is there with the first paint

// I open the PWA"). A tap shows the pick at once (Saving…, the other choices locked); the card goes when the answer
// is saved, and comes back with its choices if saving fails.
let _pqDocs = [], _pa = null;
const _pqAnswering = new Map();   // requestId → { choiceId }
const _pqDone = new Set();        // answered here; hidden even before the listener sees it answered
import('./modules/place-ask.js').then(m => { _pa = m; _paintPlaceQuestions(); }).catch(e => console.warn('place questions', e));
function _paintPlaceQuestions() {
  const el = document.getElementById('place-questions');
  if (!el || !_pa) return;
  const now = Date.now();
  const qs = _pa.pinnedQuestions(_pqDocs, now).filter(q => !_pqDone.has(q.id));
  el.innerHTML = qs.map(q => _pa.renderPlaceAsk(q, { nowMs: now, answering: _pqAnswering.get(q.id) || null })).join('');
}
document.getElementById('place-questions')?.addEventListener('click', async e => {
  const btn = e.target.closest('[data-pa-choice]');
  if (!btn || btn.disabled || !_pa) return;
  const requestId = btn.dataset.paReq, choiceId = btn.dataset.paChoice;
  const q = _pqDocs.find(x => x.id === requestId);
  const answer = q && _pa.answerFor(q, choiceId);
  if (!answer || _pqAnswering.has(requestId)) return;
  const choice = q.choices.find(c => c.id === choiceId);
  _pqAnswering.set(requestId, { choiceId });
  _paintPlaceQuestions();
  try {
    await fns.httpsCallable('answerPlaceQuestion')(answer);
    _pqDone.add(requestId);
    showToast(choice.kind === 'elsewhere' ? 'Saved: somewhere else' : `Saved: ${choice.label}`);
  } catch (err) {
    showToast('Couldn’t save that: ' + (err.message || 'try again'), true);
  }
  _pqAnswering.delete(requestId);
  _paintPlaceQuestions();
});

function _d1(s) { return (s && s.docs && s.docs[0] && s.docs[0].data()) || {}; }

// The morning brief hero — the ONLY "Morning brief" card. It renders the composed meta insights
// (runMetaBrief), composed in one pass on the wake. There is no raw-metrics fallback: if it hasn't
// composed yet, _composingRow shows a progress row instead, and an empty composed brief shows

// honest "composing", never the parroted Recovery/Sky/steps metrics.
// Rich text for composed cards (B7): **bold** etc. render instead of showing raw "** **". The renderer is
// chat.js's (a module, exposed on window); until it loads, escaped text with line breaks kept.
const _rich = s => (typeof window.renderMarkdown === 'function' ? window.renderMarkdown(String(s || '')) : esc(String(s || '')).replace(/\n/g, '<br>'));

function renderBriefHero(brief, opts = {}) {
  const meta = (brief && brief.meta) || {};
  if (meta.version === 'v3') return renderBriefCardV3(brief, opts);
  const insights = meta.insights || [];
  // Label with the BRIEF's own date (its doc key), never "now" — a past brief must read as its day.
  // 10:00 UTC keeps the YYYY-MM-DD on the same calendar day from Hawaii to New Zealand.
  const bDate = brief && brief.date ? new Date(`${brief.date}T10:00:00Z`) : new Date();
  const isToday = !brief || !brief.date || brief.date === _todayET();
  const day = bDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/New_York' });
  // Stamp the card with the brief's FROZEN GENERATION time (meta.at = when it was composed, ~your

  // 2026-09-15); meta.at is written once at compose, so it never creeps. (meta.eventAt = the wake it's
  // about, kept as a fallback for older briefs.)
  const ev = _tsToDate(meta.at || meta.eventAt);
  const evStr = ev ? ev.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) : '';
  const dayShort = isToday
    ? bDate.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' })
    : bDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
  const when = evStr ? `${dayShort} · ${evStr}` : dayShort;

  // with a fixed 62px label column — the composed titles are full sentences and cram/wrap in 62px
  // ("2 columns and crashing"). Colour the subhead by section.
  const secColor = (cat) => ({ health: 'var(--green)', weather: 'var(--cyan)', environment: 'var(--violet)',
    alert: 'var(--amber)', warning: 'var(--amber)' }[String(cat || '').toLowerCase()] || 'var(--green)');
  const body = insights.map(i =>
    `<div class="bsec" style="--hc:${secColor(i.category)}">${i.title ? `<h4 class="bsec-h">${esc(i.title)}</h4>` : ''}<div class="bsec-t">${_rich(i.message)}</div></div>`
  ).join('');
  const key = _cardKey(`brief-${brief && brief.date}`, {
    kind: 'morning brief', title: `${day} morning brief`, ref: brief && brief.date ? `morningBrief/${brief.date}` : undefined,
    text: insights.map(i => `${i.title ? i.title + ': ' : ''}${i.message || ''}`).join('\n') });
  return `<article class="fcard hero${_chatCls(key)}" style="--c:var(--green)">
    <div class="c-label"><span class="dot"></span><span class="c-kind">Morning brief</span><span class="c-when">${esc(_fmtWhen(ev) || when)}</span>${opts.pinned ? '<button class="b-collapse" data-brief-toggle aria-expanded="true" aria-label="Collapse the brief"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="18 15 12 9 6 15"/></svg><span>Collapse</span></button>' : ''}</div>
    <h3 class="hero-title">${esc(day)} morning</h3>
    ${body}
    <div class="c-actions">${_chatCtl(key, 'my morning brief')}</div>
  </article>`;
}

// Brief v3 (2026-10-12): ONE free-form card — the opening line, the markdown body, and up to three
// exploratory questions. Tapping a question opens chat with that question as the topic; the answer
// flows through the card-reply path like any card's chat.
function renderBriefCardV3(brief, opts = {}) {
  const meta = brief.meta || {};
  const bDate = new Date(`${brief.date}T10:00:00Z`);
  const isToday = brief.date === _todayET();
  const day = bDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/New_York' });
  const ev = _tsToDate(meta.at || meta.eventAt);
  const evStr = ev ? ev.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) : '';
  const dayShort = isToday ? bDate.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' })
    : bDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
  const when = evStr ? `${dayShort} · ${evStr}` : dayShort;
  const ref = `morningBrief/${brief.date}`;
  const cardText = `${meta.openingLine || ''}\n\n${meta.body || ''}`;
  const qs = (Array.isArray(meta.questions) ? meta.questions : []).filter(q => q && q.text);
  const questions = qs.length ? `<div class="bq">${qs.map(q => `<button class="bq-btn${q.answeredAt ? ' bq-answered' : ''}${window.rupertChat?.sideFor(`brief-${brief.date}-${q.id}`) ? ' bq-open' : ''}" data-discuss="${esc(q.text)}" data-ctx="${esc(_cardKey(`brief-${brief.date}-${q.id}`, {
      kind: 'morning brief question', title: q.text, ref, questionId: q.id, placeholder: 'Your answer…',
      text: `${cardText}\n\nQUESTION FOR __DISPLAY_CAPS__: ${q.text}\nWHY RUPERT ASKS: ${q.why || ''}` }))}">${esc(q.text)}</button>`).join('')}</div>` : '';
  const key = _cardKey(`brief-${brief.date}`, { kind: 'morning brief', title: `${day} morning brief`, ref, text: cardText });
  return `<article class="fcard hero${_chatCls(key)}" style="--c:var(--green)">
    <div class="c-label"><span class="dot"></span><span class="c-kind">Morning brief</span><span class="c-when">${esc(_fmtWhen(ev) || when)}</span>${opts.pinned ? '<button class="b-collapse" data-brief-toggle aria-expanded="true" aria-label="Collapse the brief"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="18 15 12 9 6 15"/></svg><span>Collapse</span></button>' : ''}</div>
    <h3 class="hero-title">${esc(day)} morning</h3>
    ${meta.openingLine ? `<p class="hero-lead"><strong>${esc(meta.openingLine)}</strong></p>` : ''}
    <div class="bsec-t">${_rich(meta.body || '')}</div>
    ${questions}
    <div class="c-actions">${_chatCtl(key, 'my morning brief')}</div>
  </article>`;
}

// Tapping a card's chat icon opens the thread AND sends Rupert a framing message,
// so the conversation is actually about that topic (not the prior chat).
// D4 (Brief v2, 2026-10-10): a card's chat button only QUEUES the card's context — no message, no LLM

// asks the server to fold any durable preference he stated into his profile (processCardReply).
const _cardCtx = new Map();   // stable key (brief date / feed id) → { kind, title, text, ref }
function _cardKey(key, ctx) { _cardCtx.set(String(key), ctx); return String(key); }
function discussCard(topic, ctxKey) {
  const ctx = (ctxKey && _cardCtx.get(ctxKey)) || { kind: 'card', title: topic, text: '' };
  window.rupertChat?.openSide(ctxKey || `topic:${topic}`, ctx);
}
// A card's chat control: the chat button, or, while the card has a side chat open, a pill that jumps to it.
function _chatCtl(key, topic) {
  const side = window.rupertChat?.sideFor(key);
  return side
    ? `<button class="inchat" data-side-focus="${esc(side.id)}"><i></i>In side chat</button>`
    : `<button class="chat" data-discuss="${esc(topic)}" data-ctx="${esc(key)}" aria-label="Chat about this">${CHAT_SVG}</button>`;
}
function _chatCls(key) {
  const side = window.rupertChat?.sideFor(key);
  return side ? (side.active ? ' has-chat chat-active' : ' has-chat') : '';
}

function _fmtWhen(d) {
  if (!d) return '';
  const tz = 'America/New_York';
  const key = x => x.toLocaleDateString('en-CA', { timeZone: tz });
  const today = key(new Date()), yest = key(new Date(Date.now() - 864e5)), k = key(d);
  const day = k === today ? 'Today' : k === yest ? 'Yesterday' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz });
  return `${day} · ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz })}`;
}

// stamps every new entry: a model on the lens wrote its words, code built it, or it relays another agent's words.
// Older entries carry nothing and show nothing.
const FEED_CLAMP_CHARS = 700;
function _madeByTag(m) {
  if (!m || !m.kind) return '';
  if (m.kind === 'model') return `<span class="c-made c-made-model" title="Written by a model, through the lens${m.surface ? ` (${esc(m.surface)})` : ''}">AI</span>`;
  if (m.kind === 'relayed') return `<span class="c-made c-made-relayed" title="${esc(m.from || 'Another agent')}’s words, passed on by code">${esc(m.from || 'relayed')}</span>`;
  return '<span class="c-made c-made-code" title="Built in code: no model wrote it">code</span>';
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-c-more]');
  if (!b) return;
  const card = b.closest('.fcard');
  const open = card.classList.toggle('c-open');
  b.textContent = open ? 'Show less' : 'Show all';
});

function renderInsightCard(i) {
  const kind  = i.category || 'Insight';
  const key   = _cardKey(i.id || `${kind}:${i.title || ''}`, { kind, title: i.title || kind, text: i.message || i.body || '', ref: i.id ? `feed/${i.id}` : undefined });
  const isNew = _feedPrimedAt && _feedTs(i.createdAt) > _feedPrimedAt && Date.now() - _feedTs(i.createdAt) < 10 * 60 * 1000;
  const color = _INSIGHT_COLORS[String(kind).toLowerCase()] || 'var(--blue)';
  const msg   = i.message || i.body || '';   // `feed` entries carry `body`; legacy insights `message`
  const fid   = i.id ? ` data-feed-id="${esc(i.id)}"` : '';
  // "pushed" = this entry also fired a phone notification (deliver() stamps it). Everything is in the
  // feed; the badge marks the tuned subset that reached the phone, so the feed reads as the full log.
  // Also sent to his phone as a notification: a small orange dot, bottom left (was a PUSHED badge in the label).
  const pushed = i.pushed === true ? '<span class="c-pushdot" title="Also sent to your phone" aria-label="Also sent to your phone" role="img"></span>' : '';

  const long = msg.length > FEED_CLAMP_CHARS;
  const updated = Number(i.updates) > 1 ? `<span class="c-upd" title="One card, updated in place">updated ${Number(i.updates)}×</span>` : '';
  return `<article class="fcard${_chatCls(key)}${isNew ? ' fresh' : ''}${long ? ' c-long' : ''}" style="--c:${color}"${fid}>
    <div class="c-label"><span class="dot"></span><span class="c-kind">${esc(kind === 'life-event' ? 'Life event' : kind)}</span>${_madeByTag(i.madeBy)}${isNew ? '<span class="c-new">New</span>' : ''}${updated}<span class="c-when">${esc(_fmtWhen(_tsToDate(i.createdAt)))}</span></div>
    ${i.title ? `<h3 class="c-title">${esc(i.title)}</h3>` : ''}
    <div class="c-body">${_rich(msg)}</div>
    ${long ? '<button class="c-more" data-c-more>Show all</button>' : ''}
    <div class="c-actions">${pushed}${_chatCtl(key, i.title || kind)}</div>
  </article>`;
}

// Drag it (or focus it and use ← →) to set the chat panel's width; double-click returns to the default.
// The width is remembered on this device and kept inside the window (feed ≥ 480 px, chat ≥ 340 px).
const CHAT_W_KEY = 'rl-chat-w';
function wireChatSplit() {
  const home = document.getElementById('home'), split = document.getElementById('cp-split');
  if (!home || !split) return;
  const clampW = w => Math.round(Math.max(340, Math.min(w, home.clientWidth - 8 - 480)));
  const apply = w => {
    if (w == null) { home.style.removeProperty('--chat-w'); return; }
    home.style.setProperty('--chat-w', clampW(w) + 'px');
  };
  const current = () => document.getElementById('chatpanel')?.getBoundingClientRect().width || 420;
  const save = () => { try { localStorage.setItem(CHAT_W_KEY, String(Math.round(current()))); } catch (e) {} };
  let saved = null; try { saved = parseInt(localStorage.getItem(CHAT_W_KEY) || '', 10) || null; } catch (e) {}
  if (saved) apply(saved);
  split.addEventListener('pointerdown', e => {
    e.preventDefault();
    split.setPointerCapture(e.pointerId);
    split.classList.add('dragging'); document.body.classList.add('resizing');
    const right = home.getBoundingClientRect().right;
    const move = ev => apply(right - ev.clientX - 4);
    const up = () => {
      split.removeEventListener('pointermove', move); split.removeEventListener('pointerup', up); split.removeEventListener('pointercancel', up);
      split.classList.remove('dragging'); document.body.classList.remove('resizing');
      save();
    };
    split.addEventListener('pointermove', move); split.addEventListener('pointerup', up); split.addEventListener('pointercancel', up);
  });
  split.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    apply(current() + (e.key === 'ArrowLeft' ? 32 : -32));
    save();
  });
  split.addEventListener('dblclick', () => { apply(null); try { localStorage.removeItem(CHAT_W_KEY); } catch (e) {} });
  window.addEventListener('resize', () => { const w = home.style.getPropertyValue('--chat-w'); if (w) apply(parseInt(w, 10)); });
}

// ── Home wiring (2026-11-13) ──
// One delegated listener for the pinned area + feed (they repaint on every snapshot), the phone Ask bar,
// and a repaint whenever a chat opens/closes/switches so the cards' "In side chat" state stays true.
function wireHome() {
  const main = document.getElementById('home-main');
  main?.addEventListener('click', e => {
    const el = sel => e.target.closest(sel);
    let n;
    if ((n = el('[data-side-focus]'))) return window.rupertChat?.focusSide(n.dataset.sideFocus);
    if ((n = el('[data-discuss]'))) return discussCard(n.dataset.discuss, n.dataset.ctx);
    if ((n = el('[data-swarm-at]'))) return window.openSwarmHealth(n.dataset.swarmAt || null);
    if (el('[data-brief-toggle]')) return _toggleBrief();
  });
  document.getElementById('askbar')?.addEventListener('click', () => window.rupertChat?.showMain(true));
  // Escape closes a full-screen conversation (never while a confirm popup has the key).
  wireChatSplit();
  window.addEventListener('rupert-chat-change', () => {
    const n = window.rupertChat ? window.rupertChat.count() : 0;
    const el = document.getElementById('askbar-n'); if (el) el.textContent = n ? `${n} side chat${n > 1 ? 's' : ''}` : '';
    if (_workloadAgents) _paintHealth();
    _renderFeed();
  });
  const composer = document.getElementById('composer'), input = document.getElementById('chat-input'), mic = document.getElementById('btn-mic');
  if (input && composer) {
    input.addEventListener('focus', () => composer.classList.add('focus'));
    input.addEventListener('blur',  () => composer.classList.remove('focus'));
  }
  if (mic && composer) mic.addEventListener('click', () => {
    const on = composer.classList.toggle('listening');
    if (input) input.placeholder = on ? 'Listening…' : 'Ask Rupert';
  });
}

// ── Vitals ────────────────────────────────────────────────────────────────────

async function loadVitals() {
  try {
    const sig = await readSignals(['sleep', 'steps', 'heart-rate', 'hrv', 'recovery', 'body']);
    if (Object.keys(sig.sleep).length) {
      const d = sig.sleep;
      setVital('v-sleep', d.sleepScore != null ? Math.round(d.sleepScore) : '—');
    }
    {
      const d = _healthDay(sig);

      // noisy intraday spot rmssd (which swings 37–159); HR chip = restingHeartRate (the ring RHR,
      // the field actually written — the old `d.heartRate` was never populated, so the chip was
      // always blank). Steps = the UH-only top-level scalar.
      if (d.avgSleepHrv != null)      setVital('v-hrv', Math.round(d.avgSleepHrv));
      if (d.steps != null)            setVital('v-steps', d.steps.toLocaleString());
      if (d.restingHeartRate != null) setVital('v-hr', Math.round(d.restingHeartRate));
    }
    {
      const d = sig.body;
      if (d.weight_lb != null) setVital('v-weight', d.weight_lb.toFixed(1));
    }
  } catch (e) {
    console.warn('vitals load failed', e);
  }
}

function setVital(chipId, value) {
  const el = document.getElementById(chipId)?.querySelector('.vital-value');
  if (el) el.textContent = String(value);
}

// ── Environment ───────────────────────────────────────────────────────────────

async function loadEnvironment() {
  try {
    const sig = await readSignals(['solar', 'xray', 'weather', 'printer', 'work-activity']);
    ADAPTER_IDS.forEach(id => {
      const reading = _readingFor(id, sig);
      if (reading) renderEnvCell(id, reading);
    });
  } catch (e) {
    console.warn('env load failed', e);
  }
}

function renderEnvCell(adapterId, reading) {
  const cell = document.getElementById(`env-${adapterId}`);
  if (!cell) return;
  const valEl = cell.querySelector('.env-value');
  const subEl = cell.querySelector('.env-sub');
  if (!valEl) return;

  switch (adapterId) {
    case 'noaa-kp':
      valEl.textContent = reading.value != null ? Number(reading.value).toFixed(1) : '—';
      break;
    case 'noaa-bz':
      valEl.textContent = reading.value != null ? Number(reading.value).toFixed(1) : '—';
      break;
    case 'solar-wind':
      valEl.textContent = reading.value != null ? Math.round(reading.value) : '—';
      break;
    case 'noaa-xray':
      valEl.textContent = reading.metadata?.fluxLabel ?? reading.label ?? '—';
      if (subEl) subEl.textContent = '';
      break;
    case 'openweather': {
      const temp = reading.metadata?.current?.temp ?? reading.value;
      valEl.textContent = temp != null ? Math.round(temp) : '—';
      const desc = reading.metadata?.current?.description ?? reading.metadata?.description;
      if (subEl && desc) subEl.textContent = desc;
      break;
    }
    case 'prusa':
      valEl.textContent = reading.label ?? (reading.value != null ? reading.value : '—');
      if (subEl) subEl.textContent = '';
      break;
    case 'github':
      valEl.textContent = reading.value != null ? reading.value : '—';
      if (subEl) subEl.textContent = reading.metadata?.daysSinceLastCommit != null
        ? `${reading.metadata.daysSinceLastCommit}d ago`
        : '';
      break;
  }
}

// ── Brain Insights ────────────────────────────────────────────────────────────

async function loadInsights() {
  const container = document.getElementById('insights-list');
  if (!container) return;
  try {
    const snap = await db.collection('brainInsights').orderBy('createdAt', 'desc').limit(30).get();
    if (snap.empty) { container.innerHTML = '<p class="empty-state">No recent insights</p>'; return; }

    // Group by calendar day (ET)
    const groups = [];
    const keyMap = {};
    snap.docs.forEach(doc => {
      const item = doc.data();
      const d    = _tsToDate(item.createdAt);
      const key  = d ? d.toLocaleDateString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric' }) : 'Unknown';
      if (!keyMap[key]) { keyMap[key] = []; groups.push({ key, items: keyMap[key] }); }
      keyMap[key].push(item);
    });

    container.innerHTML = groups.map(({ key, items }, i) => {
      const rows = items.map(item => {
        const channel = item.channel ?? '';
        const src     = item.sourceId ?? '';
        const d       = _tsToDate(item.createdAt);
        const timeStr = d ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) : '';
        return `<div class="insight-row">
          <div class="insight-row-top">
            ${item.title ? `<span class="insight-title">${esc(item.title)}</span>` : ''}
            ${timeStr ? `<span class="insight-time">${esc(timeStr)}</span>` : ''}
          </div>
          <div class="insight-msg">${esc(item.message ?? '')}</div>
          <div class="insight-footer">
            ${item.category ? `<span class="insight-cat">${esc(item.category)}</span>` : ''}
            ${channel ? `<span class="insight-ch ch-${esc(channel)}">${esc(channel)}</span>` : ''}
            ${src     ? `<span class="insight-src">${esc(src)}</span>` : ''}
          </div>
        </div>`;
      }).join('');
      return `<details ${i === 0 ? 'open' : ''} class="acc-section">
        <summary class="acc-header">
          <span class="acc-chevron">▶</span>
          <span class="acc-title">${esc(key)}</span>
          <span class="acc-count">${items.length}</span>
        </summary>
        <div class="acc-body">${rows}</div>
      </details>`;
    }).join('');
  } catch (e) {
    console.warn('insights load failed', e);
    container.innerHTML = '<p class="empty-state">Could not load insights</p>';
  }
}

// ── Briefing Queue ────────────────────────────────────────────────────────────

async function loadBriefing() {
  const container = document.getElementById('briefing-list');
  const badge     = document.getElementById('briefing-count');
  if (!container) return;
  try {

    const snap = await db.collection('tick_queue')
      .orderBy('createdAt', 'desc')
      .limit(20)
      .get();

    const pending = snap.docs.filter(d => d.data().processed === false);

    if (!pending.length) {
      container.innerHTML = '<p class="empty-state">No pending items</p>';
      if (badge) badge.textContent = '';
      return;
    }

    if (badge) badge.textContent = String(pending.length);
    container.innerHTML = pending.slice(0, 10).map(doc => {
      const d = doc.data();
      return `<div class="briefing-row">
        <span class="briefing-severity sev-${esc(d.severity ?? 'info')}">${esc(d.severity ?? 'info')}</span>
        <span class="briefing-summary">${esc(d.summary ?? '')}</span>
      </div>`;
    }).join('');
  } catch (e) {
    console.warn('briefing load failed', e);
    container.innerHTML = '<p class="empty-state">No pending items</p>';
  }
}

// ── Forecasts (home) ──────────────────────────────────────────────────────────

async function loadForecasts() {
  try {
    const sig = await readSignals(['weather', 'solar']);
    renderHomeForecasts({ lastReading: _readingFor('openweather', sig) }, { lastReading: _readingFor('noaa-kp', sig) });
  } catch (e) {
    console.warn('forecasts load failed', e);
  }
}

function renderHomeForecasts(owState, kpState) {
  const el = document.getElementById('forecast-content');
  if (!el) return;

  const daily      = owState?.lastReading?.metadata?.dailyForecast ?? [];
  const kpForecast = kpState?.lastReading?.metadata?.forecast72h   ?? [];

  // NOTE: named `fcHtml` (not `html`) to avoid shadowing the module-level
  // `const html = document.documentElement` declared at the top of app.js.
  let fcHtml = '';

  if (daily.length) {
    const today    = new Date();
    const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
    // TODO: fcDayName is also copy-pasted into renderDataWeather. Consolidate
    // into utils.js once app.js is converted to an ES module.
    function fcDayName(dt) {
      const d = new Date(dt * 1000);
      if (d.toDateString() === today.toDateString())    return 'Today';
      if (d.toDateString() === tomorrow.toDateString()) return 'Tmrw';
      return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' });
    }
    fcHtml += '<div class="fc-section"><div class="fc-label">Weather</div><div class="fc-row">';
    daily.slice(0, 5).forEach(day => {
      const pop  = day.pop > 0 ? Math.round(day.pop * 100) : 0;
      const desc = (day.description ?? '').split(' ').slice(0, 2).join(' ');
      fcHtml += `<div class="fc-day-cell">
        <div class="fc-dayname">${fcDayName(day.dt)}</div>
        <div class="fc-desc-sm">${esc(desc)}</div>
        <div class="fc-temps-sm"><span class="fc-hi">${day.tempMax ?? '—'}°</span> <span class="fc-lo">${day.tempMin ?? '—'}°</span></div>
        <div class="fc-pop">${pop > 15 ? pop + '%' : ''}</div>
      </div>`;
    });
    fcHtml += '</div></div>';
  }

  if (kpForecast.length) {
    fcHtml += '<div class="fc-section"><div class="fc-label">Kp Forecast</div><div class="fc-row">';
    kpForecast.slice(0, 9).forEach(pt => {
      const d     = new Date(pt.time);
      const label = d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', timeZone: 'America/New_York' });
      const kp    = Number(pt.kp).toFixed(1);
      fcHtml += `<div class="fc-kp-cell">
        <div class="fc-dayname">${esc(label)}</div>
        <div class="fc-kp-val ${Number(pt.kp) >= 5 ? 'fc-alert' : ''}">${kp}</div>
      </div>`;
    });
    fcHtml += '</div></div>';
  }

  el.innerHTML = fcHtml || '<p class="empty-state">No forecast data</p>';
}

// ── Brain Ticks (home) ────────────────────────────────────────────────────────

async function loadBrainTicks() {
  const el   = document.getElementById('tick-log');
  const card = document.getElementById('tick-card');
  if (!el) return;
  try {
    // Fetch enough to find active ticks even after flood of empty ones
    const snap = await db.collection('ticks').orderBy('triggeredAt', 'desc').limit(200).get();
    const active = snap.docs
      .filter(d => (d.data().itemsConsidered ?? 0) > 0 || (d.data().brainCallCount ?? 0) > 0)
      .slice(0, 8);

    if (card) card.hidden = false;

    if (!active.length) {
      // Show last heartbeat so the user knows when the brain last checked in
      const lastTs   = snap.docs[0]?.data()?.triggeredAt;
      const lastStr  = lastTs ? fmtTs(lastTs) : '—';
      el.innerHTML = `<div class="tick-heartbeat">Queue empty · last checked ${esc(lastStr)}</div>`;
      return;
    }

    // Pre-fetch one queue item per grouping to get source + summary
    const tickData = await Promise.all(active.map(async doc => {
      const t        = doc.data();
      const groupings = t.groupings ?? [];
      const qItems   = await Promise.all(groupings.map(async g => {
        const qid = g.queueItemIds?.[0];
        if (!qid) return null;
        const qd = await db.collection('tick_queue').doc(qid).get();
        if (!qd.exists) return null;
        const q = qd.data();
        return { srcId: q.source?.id ?? q.source?.type ?? '?', summary: q.summary ?? '', count: g.queueItemIds?.length ?? 1 };
      }));
      return { t, qItems: qItems.filter(Boolean) };
    }));

    el.innerHTML = tickData.map(({ t, qItems }, i) => {
      const timeStr    = t.triggeredAt ? fmtTs(t.triggeredAt) : '—';
      const type       = t.triggerType ?? 'scheduled';
      const considered = t.itemsConsidered ?? 0;
      const processed  = t.itemsProcessed  ?? 0;
      const deferred   = t.itemsDeferred   ?? 0;
      const expired    = t.itemsExpired    ?? 0;
      const insights   = (t.groupings ?? []).reduce((s, g) => s + (g.insightIds?.length ?? 0), 0);
      const durationS  = t.durationMs != null ? (t.durationMs / 1000).toFixed(1) + 's' : null;
      const tokens     = t.totalTokens ? (t.totalTokens / 1000).toFixed(1) + 'k tok' : null;

      const meta = [
        `${processed}/${considered} processed`,
        insights  ? `${insights} insight${insights !== 1 ? 's' : ''}` : '',
        deferred  ? `${deferred} deferred` : '',
        expired   ? `${expired} expired`   : '',
        durationS ?? '',
        tokens    ?? '',
      ].filter(Boolean).join(' · ');

      const itemRows = qItems.map(q =>
        `<div class="tick-item-row">
          <span class="tick-item-src">${esc(q.srcId)}</span>
          <span class="tick-item-summary">${esc(q.summary)}</span>
        </div>`
      ).join('');

      return `<details ${i === 0 ? 'open' : ''} class="acc-section">
        <summary class="acc-header">
          <span class="acc-chevron">▶</span>
          <span class="acc-title"><span class="tick-type tick-${esc(type)}">${esc(type)}</span> ${esc(timeStr)}</span>
          <span class="acc-count">${considered}</span>
        </summary>
        <div class="acc-body">
          <div class="tick-detail">${esc(meta)}</div>
          ${itemRows ? `<div class="tick-item-list">${itemRows}</div>` : ''}
        </div>
      </details>`;
    }).join('');
  } catch (e) {
    console.warn('brain ticks load failed', e);
    if (card) card.hidden = true;
  }
}

// ─── DATA TAB ─────────────────────────────────────────────────────────────────

// TODO: _tsToDate() duplicates timestamp-parsing logic from fmtTs() above and
// from tsToDate() in data.js. Consolidate into utils.js when app.js becomes a
// module. _tsToDate returns null on invalid input; fmtTs returns '—'; tsToDate
// in data.js falls back to `new Date()`. Keep them separate for now since the
// calling context for each differs (null-safe checks vs. display formatting).
function _tsToDate(ts) {
  if (!ts) return null;
  if (ts.toDate)   return ts.toDate();           // Firestore Timestamp
  if (ts._seconds) return new Date(ts._seconds * 1000);
  if (ts.seconds)  return new Date(ts.seconds  * 1000);
  const d = new Date(ts);
  return isNaN(d.getTime()) ? null : d;
}

function _ageStr(ts) {
  const d = _tsToDate(ts);
  if (!d) return '';
  const m = Math.round((Date.now() - d.getTime()) / 60000);
  if (m < 1)  return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const dd = Math.round(h / 24);
  if (dd < 14)  return `${dd}d ago`;
  if (dd < 60)  return `${Math.round(dd / 7)}w ago`;
  if (dd < 365) return `${Math.round(dd / 30)}mo ago`;
  return `${Math.round(dd / 365)}y ago`;
}

function _setAge(id, ts) {
  const el = document.getElementById(id);
  if (el && ts) el.textContent = _ageStr(ts);
}

async function loadData() {
  const ENV_IDS  = ['noaa-kp', 'noaa-bz', 'noaa-xray', 'solar-wind', 'openweather', 'prusa', 'github'];

  try {
    const [sig, deviceSnap] = await Promise.all([
      readSignals(),
      db.collection('devices').doc('primary').get(),   // bridge sync metadata only (app state)
    ]);
    const has      = v => v && Object.keys(v).length ? v : null;
    const sleep    = has(sig.sleep);
    const metrics  = _healthDay(sig);
    const body     = has(sig.body);
    const device   = deviceSnap.data()            ?? {};
    const calendar = has(sig.calendar);
    const env      = {};
    ENV_IDS.forEach(id => { const r = _readingFor(id, sig); if (r) env[id] = { lastReading: r }; });

    renderDataHealth(sleep, metrics, body, sig.hrv);
    renderDataLocation(sig.location && sig.location.device);
    renderDataSpace(env);
    renderDataWeather(env['openweather']);
    renderDataGithub(env['github']);
    renderDataPrusa(env['prusa']);
    renderDataCalendar(calendar);
    renderBridgeSync(device);

    // RupertPM work week — separate HTTP fetch (SwarmExchange proxy)
    _operatorFetch(__STATE_URL__)
      .then(r => r.json())
      .then(json => renderDataRupertPM(json?.state))
      .catch(() => {
        const el = document.getElementById('data-rupertpm');
        if (el) el.innerHTML = '<p class="empty-state">Unavailable</p>';
      });
  } catch (e) {
    console.warn('loadData error', e);
  }
}

// ─── RupertPM work week card ──────────────────────────────────────────────────

function renderDataRupertPM(state) {
  const el = document.getElementById('data-rupertpm');
  if (!el) return;
  const ww = state?.workWeek;
  if (!ww) { el.innerHTML = '<p class="empty-state">No data</p>'; return; }

  _setAge('data-rupertpm-age', ww.updatedAt);

  const busyColor = ww.busynessScore >= 70 ? 'var(--red)' : ww.busynessScore >= 45 ? 'var(--amber-base)' : 'var(--green-fg)';
  const fillPct   = ww.calendarFill != null ? Math.round(ww.calendarFill * 100) : null;
  const netTickets = ww.ticketCreationRate != null && ww.ticketCompletionRate != null
    ? ww.ticketCreationRate - ww.ticketCompletionRate : null;

  el.innerHTML = `
    <div class="lm-tile">
      <div class="lm-label">Busyness</div>
      <div class="lm-value" style="color:${busyColor}">${ww.busynessScore ?? '—'}<span style="font-size:0.7rem;font-weight:400;color:var(--text-muted)">/100</span></div>
      ${ww.weekOf ? `<div class="lm-sub">week of ${esc(ww.weekOf)}</div>` : ''}
    </div>
    ${fillPct != null ? `<div class="lm-tile"><div class="lm-label">Calendar fill</div><div class="lm-value">${fillPct}%</div></div>` : ''}
    ${ww.emailVolume != null ? `<div class="lm-tile"><div class="lm-label">Email volume</div><div class="lm-value">${ww.emailVolume}</div></div>` : ''}
    ${ww.ticketCompletionRate != null ? `<div class="lm-tile"><div class="lm-label">Tickets done / created</div><div class="lm-value">${ww.ticketCompletionRate} / ${ww.ticketCreationRate ?? '?'}${netTickets != null ? `<span style="font-size:0.7rem;color:${netTickets > 0 ? 'var(--amber-base)' : 'var(--green-fg)'};margin-left:4px">(${netTickets > 0 ? '+' : ''}${netTickets} net)</span>` : ''}</div></div>` : ''}
    ${ww.forecastNote ? `<div class="lm-tile" style="grid-column:1/-1"><div class="lm-label">Forecast</div><div class="lm-sub" style="margin-top:4px;line-height:1.5">${esc(ww.forecastNote)}</div></div>` : ''}
  `;
}

// ─── Bridge Sync panel ────────────────────────────────────────────────────────

const SYNC_URL = __SYNC_URL__;

function renderBridgeSync(device) {
  const el = document.getElementById('data-bridge-sync');
  if (!el) return;

  const sources   = device.lastSyncSources ?? {};
  const syncedAt  = device.lastFullSyncAt;
  const refreshAt = device.lastDataRefreshAt;

  _setAge('data-bridge-sync-age', syncedAt ?? refreshAt);

  const sourceOrder = ['health', 'body', 'prusa'];   // location is event-driven, not part of the sync
  const rows = sourceOrder.map(key => {
    const s = sources[key];
    if (!s) return '';
    const badge = s.status === 'ok'      ? '<span class="sync-ok">ok</span>'
                : s.status === 'skipped' ? '<span class="sync-skip">skip</span>'
                :                          '<span class="sync-err">err</span>';
    // The text that goes with this status (a record merged before 2026-11-21 can hold another run's detail).
    const detail = (s.status === 'ok' ? s.detail : s.status === 'skipped' ? s.reason : s.error) ?? '';
    return `<div class="sync-row">${badge} <span class="sync-src">${key}</span> <span class="sync-detail">${esc(detail)}</span></div>`;
  }).join('');

  // Latest raw ingest diagnostics (from bridge payload)
  const diagSnap = device.lastDiagnostics;
  let diagHtml = '';
  if (diagSnap) {
    const fields = [
      diagSnap.samsungSleepPoints != null ? `Samsung points: ${diagSnap.samsungSleepPoints}` : null,
      diagSnap.samsungSleepFound  != null ? `Samsung found: ${diagSnap.samsungSleepFound}`   : null,
      diagSnap.hcSleepFound       != null ? `HC found: ${diagSnap.hcSleepFound}`             : null,
      diagSnap.hcSteps            != null ? `HC steps: ${diagSnap.hcSteps}`                  : null,
      diagSnap.windowStart                ? `window: ${diagSnap.windowStart} → ${diagSnap.windowEnd ?? '…'}` : null,
      diagSnap.samsungSleepError          ? `Samsung err: ${diagSnap.samsungSleepError}`     : null,
    ].filter(Boolean);
    if (fields.length) {
      diagHtml = `<div class="sync-diag">${fields.map(f => `<span>${esc(f)}</span>`).join('')}</div>`;
    }
  }

  el.innerHTML = rows
    ? `<div class="sync-sources">${rows}</div>${diagHtml}`
    : `<p class="empty-state">No sync data yet</p>`;
}

document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('btn-force-sync');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const label = document.getElementById('sync-status');
    btn.disabled = true;
    if (label) { label.textContent = 'syncing…'; label.className = 'sync-status-label syncing'; }
    try {
      const res  = await _operatorFetch(SYNC_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json();
      if (label) { label.textContent = `done · bridge: ${data.refresh?.bridge?.status ?? '?'}`; label.className = 'sync-status-label ok'; }
      await loadData();
    } catch (e) {
      if (label) { label.textContent = 'failed'; label.className = 'sync-status-label err'; }
      console.error('force sync failed', e);
    } finally {
      btn.disabled = false;
    }
  });
});

function renderDataHealth(sleep, metrics, body, hrv) {
  const el = document.getElementById('data-health');
  if (!el) return;

  const score  = sleep?.sleepScore ?? sleep?.score ?? null;
  const durMin = sleep?.durationMinutes ?? sleep?.totalSleepMinutes ?? sleep?.totalDurationMinutes ?? null;
  const durStr = durMin ? `${Math.floor(durMin / 60)}h ${durMin % 60}m` : '—';

  // Sleep stages
  const stageMap = {};
  (sleep?.stages ?? []).forEach(s => {
    const t = (s.type ?? '').toLowerCase();
    stageMap[t] = (stageMap[t] ?? 0) + (s.durationMinutes ?? 0);
  });
  function fmtMin(m) {
    if (m == null) return '—';
    return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
  }

  // The hrv signal: NIGHTLY recovery HRV vs its 7-day baseline (W1' — never an intraday spot).
  const morningHrv = hrv?.nightlyHrvMs ?? null;
  const avgHrv     = hrv?.sevenDayBaselineMs ?? null;

  const weightVal = body?.weight_lb ?? (body?.weight_kg ? body.weight_kg * 2.20462 : null);
  const fatPct    = body?.body_fat  ?? null;
  const bmi       = body?.bmi       ?? null;
  const muscleKg  = body?.muscle_kg ?? null;
  const boneKg    = body?.bone_kg   ?? null;

  _setAge('data-health-age', metrics?.derivedAt ?? sleep?.wakeConfirmedAt ?? sleep?.endTime);

  el.innerHTML = `
    <div class="lm-tile">
      <div class="lm-label">Sleep Score</div>
      <div class="lm-value">${score != null ? score : '—'}</div>
      <div class="lm-sub">${sleep?.sessionDate ?? ''}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Sleep Time</div>
      <div class="lm-value lm-value--sm">${durStr}</div>
      <div class="lm-sub">total</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">REM</div>
      <div class="lm-value lm-value--sm">${fmtMin(stageMap['rem'] ?? null)}</div>
      <div class="lm-sub">rem</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Deep</div>
      <div class="lm-value lm-value--sm">${fmtMin(stageMap['deep_sleep'] ?? null)}</div>
      <div class="lm-sub">deep</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Light</div>
      <div class="lm-value lm-value--sm">${fmtMin(stageMap['light_sleep'] ?? null)}</div>
      <div class="lm-sub">light</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Awake</div>
      <div class="lm-value lm-value--sm">${fmtMin(stageMap['awake'] ?? null)}</div>
      <div class="lm-sub">in bed</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">HRV</div>
      <div class="lm-value">${morningHrv != null ? Math.round(morningHrv) : '—'}<span class="lm-unit">${morningHrv != null ? 'ms' : ''}</span></div>
      <div class="lm-sub">${avgHrv ? `7d ${Math.round(avgHrv)}ms` : ''}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Resting HR</div>
      <div class="lm-value">${metrics?.heartRate ?? metrics?.restingHeartRate ?? '—'}<span class="lm-unit">${(metrics?.heartRate || metrics?.restingHeartRate) ? 'bpm' : ''}</span></div>
      <div class="lm-sub">${metrics?.date ?? ''}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Steps</div>
      <div class="lm-value">${metrics?.steps ? metrics.steps.toLocaleString() : '—'}</div>
      <div class="lm-sub">${metrics?.date ?? ''}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Weight</div>
      <div class="lm-value">${weightVal != null ? Number(weightVal).toFixed(1) : '—'}<span class="lm-unit">${weightVal != null ? 'lb' : ''}</span></div>
      <div class="lm-sub">${body?.date ?? ''}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Body Fat</div>
      <div class="lm-value">${fatPct != null ? Number(fatPct).toFixed(1) : '—'}<span class="lm-unit">${fatPct != null ? '%' : ''}</span></div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">BMI</div>
      <div class="lm-value lm-value--sm">${bmi != null ? Number(bmi).toFixed(1) : '—'}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Muscle</div>
      <div class="lm-value lm-value--sm">${muscleKg != null ? Number(muscleKg).toFixed(1) : '—'}<span class="lm-unit">${muscleKg != null ? 'kg' : ''}</span></div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Bone</div>
      <div class="lm-value lm-value--sm">${boneKg != null ? Number(boneKg).toFixed(1) : '—'}<span class="lm-unit">${boneKg != null ? 'kg' : ''}</span></div>
    </div>`;
}

function renderDataLocation(loc) {
  const el = document.getElementById('data-location');
  if (!el) return;
  if (!loc || loc.atHome === undefined) {
    el.innerHTML = '<p class="empty-state">No data — open RupertAI to sync.</p>';
    return;
  }
  _setAge('data-location-age', loc.updatedAt);
  el.innerHTML = `
    <div class="lm-tile" style="grid-column:1/-1">
      <div class="lm-label">Status</div>
      <div class="lm-value ${loc.atHome ? 'lm-home' : 'lm-away'}">${loc.atHome ? '● Home' : '● Away'}</div>
      <div class="lm-sub">${_ageStr(loc.updatedAt)}</div>
    </div>`;
}

function renderDataSpace(env) {
  const el = document.getElementById('data-space');
  if (!el) return;

  const kp   = env['noaa-kp']?.lastReading;
  const bz   = env['noaa-bz']?.lastReading;
  const sw   = env['solar-wind']?.lastReading;
  const xray = env['noaa-xray']?.lastReading;

  const newest = [kp, bz, sw, xray].map(r => r?.timestamp).filter(Boolean).sort().pop();
  _setAge('data-space-age', newest);

  const kpVal  = kp?.value  != null ? Number(kp.value).toFixed(1)  : '—';
  const bzVal  = bz?.value  != null ? Number(bz.value).toFixed(1)  : '—';
  const swVal  = sw?.value  != null ? Math.round(sw.value)          : '—';
  const xrClass = xray?.metadata?.fluxLabel ?? xray?.label ?? '—';

  const kpAlert  = kp?.value  != null && kp.value  >= 5;
  const bzAlert  = bz?.value  != null && bz.value  <= -10;
  const xrAlert  = ['M', 'X'].some(c => String(xrClass).startsWith(c));

  el.innerHTML = `
    <div class="lm-tile">
      <div class="lm-label">Kp Index</div>
      <div class="lm-value ${kpAlert ? 'lm-alert' : ''}">${kpVal}</div>
      <div class="lm-sub">geomagnetic</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Bz</div>
      <div class="lm-value ${bzAlert ? 'lm-alert' : ''}">${bzVal}<span class="lm-unit">${bzVal !== '—' ? 'nT' : ''}</span></div>
      <div class="lm-sub">southward &lt;0</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Solar Wind</div>
      <div class="lm-value">${swVal}<span class="lm-unit">${swVal !== '—' ? 'km/s' : ''}</span></div>
      <div class="lm-sub"></div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">X-Ray</div>
      <div class="lm-value lm-value--sm ${xrAlert ? 'lm-alert' : ''}">${xrClass}</div>
      <div class="lm-sub">flux class</div>
    </div>`;
}

function renderDataWeather(owState) {
  const el = document.getElementById('data-weather');
  if (!el) return;
  const r = owState?.lastReading;
  if (!r) { el.innerHTML = '<p class="empty-state">No data</p>'; return; }
  _setAge('data-weather-age', r.timestamp ?? owState?.lastPollAt);

  const temp      = r.value;
  const desc      = r.metadata?.description ?? '';
  const humidity  = r.metadata?.humidity;
  const feelsLike = r.metadata?.feelsLike;
  const windSpeed = r.metadata?.windSpeed;
  const uvIndex   = r.metadata?.uvIndex;
  const pressure  = r.metadata?.pressure;
  const daily     = r.metadata?.dailyForecast ?? [];

  // TODO: duplicate of the fcDayName inner function in renderHomeForecasts.
  // Consolidate into utils.js once app.js is converted to an ES module.
  function fcDayName(dt) {
    const d = new Date(dt * 1000);
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return 'Today';
    return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' });
  }

  const fcRows = daily.slice(0, 5).map(day => `
    <tr>
      <td class="fc-td-day">${fcDayName(day.dt)}</td>
      <td class="fc-td-desc">${esc(day.description ?? '')}</td>
      <td class="fc-td-temp">${day.tempMax ?? '—'}° / ${day.tempMin ?? '—'}°</td>
      <td class="fc-td-pop">${day.pop > 0 ? Math.round(day.pop * 100) + '%' : ''}</td>
    </tr>`).join('');

  el.innerHTML = `
    <div class="lm-tile">
      <div class="lm-label">Temp</div>
      <div class="lm-value">${temp != null ? Math.round(temp) : '—'}<span class="lm-unit">${temp != null ? '°F' : ''}</span></div>
      <div class="lm-sub">${esc(desc)}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Feels Like</div>
      <div class="lm-value">${feelsLike != null ? Math.round(feelsLike) : '—'}<span class="lm-unit">${feelsLike != null ? '°F' : ''}</span></div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Humidity</div>
      <div class="lm-value">${humidity != null ? humidity : '—'}<span class="lm-unit">${humidity != null ? '%' : ''}</span></div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Wind</div>
      <div class="lm-value">${windSpeed != null ? Math.round(windSpeed) : '—'}<span class="lm-unit">${windSpeed != null ? 'mph' : ''}</span></div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">UV Index</div>
      <div class="lm-value">${uvIndex != null ? Number(uvIndex).toFixed(1) : '—'}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Pressure</div>
      <div class="lm-value lm-value--sm">${pressure != null ? pressure : '—'}<span class="lm-unit">${pressure != null ? 'hPa' : ''}</span></div>
    </div>
    ${fcRows ? `<div class="lm-tile" style="grid-column:1/-1">
      <div class="lm-label" style="margin-bottom:8px">5-Day Forecast</div>
      <table class="fc-table"><tbody>${fcRows}</tbody></table>
    </div>` : ''}`;
}

function renderDataPrusa(prusaState) {
  const el = document.getElementById('data-prusa');
  if (!el) return;
  const r = prusaState?.lastReading;
  if (!r) { el.innerHTML = '<p class="empty-state">No data</p>'; return; }
  _setAge('data-prusa-age', r.timestamp ?? prusaState?.lastPollAt);

  const status   = r.label ?? r.value ?? '—';
  const progress = r.metadata?.progress;
  const file     = r.metadata?.file ?? r.metadata?.fileName ?? '';
  const eta      = r.metadata?.eta;

  el.innerHTML = `
    <div class="lm-tile">
      <div class="lm-label">Status</div>
      <div class="lm-value lm-value--sm">${status}</div>
      <div class="lm-sub">${file}</div>
    </div>
    <div class="lm-tile">
      <div class="lm-label">Progress</div>
      <div class="lm-value">${progress != null ? progress + '%' : '—'}</div>
      <div class="lm-sub">${eta != null ? eta + ' min left' : ''}</div>
    </div>`;
}

function renderDataGithub(githubState) {
  const el = document.getElementById('data-github');
  if (!el) return;
  const r = githubState?.lastReading;
  if (!r) { el.innerHTML = '<p class="empty-state">No data</p>'; return; }
  _setAge('data-github-age', r.timestamp ?? githubState?.lastPollAt);

  const totalCommits  = r.value ?? 0;
  const daysSince     = r.metadata?.daysSinceLastCommit;
  const commitsByRepo = r.metadata?.commitsByRepo ?? {};
  const recentCommits = (r.metadata?.recentCommits ?? []).slice(0, 5);

  const repoRows = Object.entries(commitsByRepo)
    .sort(([, a], [, b]) => b - a)
    .map(([repo, n]) => `<tr><td class="fc-td-day">${esc(repo)}</td><td class="fc-td-temp">${n}</td></tr>`)
    .join('');

  const commitRows = recentCommits.map(c => {
    const d = new Date(c.timestamp);
    const dt = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
    return `<div class="lm-commit"><span class="lm-commit-repo">${esc(c.repo)}</span> ${esc(c.message)}<span class="lm-commit-date">${dt}</span></div>`;
  }).join('');

  el.innerHTML = `
    <div class="lm-tile">
      <div class="lm-label">Commits (7d)</div>
      <div class="lm-value">${totalCommits}</div>
      <div class="lm-sub">${daysSince != null ? `last ${daysSince}d ago` : ''}</div>
    </div>
    ${repoRows ? `<div class="lm-tile" style="grid-column:1/-1">
      <div class="lm-label" style="margin-bottom:6px">By Repo</div>
      <table class="fc-table"><tbody>${repoRows}</tbody></table>
    </div>` : ''}
    ${commitRows ? `<div class="lm-tile" style="grid-column:1/-1">
      <div class="lm-label" style="margin-bottom:6px">Recent</div>
      <div>${commitRows}</div>
    </div>` : ''}`;
}

function renderDataCalendar(calendarData) {
  const el = document.getElementById('data-calendar');
  if (!el) return;
  if (!calendarData?.events?.length) {
    el.innerHTML = '<p class="empty-state">No upcoming events</p>';
    return;
  }
  _setAge('data-calendar-age', calendarData.syncedAt);

  const now   = Date.now();
  const today = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });

  const rows = calendarData.events.map(ev => {
    if (ev.isAllDay) {
      const d = new Date(ev.start).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });
      return `<tr><td class="fc-td-day">${d === today ? 'Today' : d}</td><td class="fc-td-desc">${esc(ev.title)}</td><td class="fc-td-temp">all day</td></tr>`;
    }
    const s    = new Date(ev.start);
    const e    = new Date(ev.end);
    const opts = { timeZone: 'America/New_York' };
    const day  = s.toLocaleDateString('en-US', { ...opts, weekday: 'short', month: 'short', day: 'numeric' });
    const t    = s.toLocaleTimeString('en-US', { ...opts, hour: 'numeric', minute: '2-digit', hour12: true })
               + '–' + e.toLocaleTimeString('en-US', { ...opts, hour: 'numeric', minute: '2-digit', hour12: true });
    return `<tr><td class="fc-td-day">${day === today ? 'Today' : day}</td><td class="fc-td-desc">${esc(ev.title)}</td><td class="fc-td-temp">${t}</td></tr>`;
  }).join('');

  el.innerHTML = `<div class="lm-tile" style="grid-column:1/-1">
    <table class="fc-table"><tbody>${rows}</tbody></table>
  </div>`;
}

// ─── CHAT ─────────────────────────────────────────────────────────────────────

// ─── SIGNALS TAB ──────────────────────────────────────────────────────────────

// ── Signals as per-signal expandable tuning cards (the approved mock `.sgl`,
//    with the live monitoring/firing state added back in per rule). Each card
//    merges what used to be three screens: on/off + interval + threshold editor.
const _OP_SYM = { '>=': '≥', '<=': '≤', '>': '>', '<': '<', '==': '=', '!=': '≠' };
const _opSym  = op => _OP_SYM[op] || op || '≥';

const _CONFIG_LABELS = {
  v_static_kmh: 'Static speed — at/below = stopped', T_settle_min: 'Settle — still before a stop opens',
  T_leave_min: 'Leave — moving before a stop closes', home_radius_m: 'Home radius — inside this = home',
  min_meaningful_dwell_min: 'Min dwell — shorter is a hang, not a visit', max_period_hours: 'Max stop duration — safety cap',
  scoreLowThreshold: 'Poor when the score is under', scoreCriticalThreshold: 'Critical when the score is under',
  durationShortMinutes: 'Short when under', deepMinMinutes: 'Too little deep sleep under', remMinMinutes: 'Too little REM under',
  absoluteLowMs: 'Fires when HRV is under', baselineCriticalDropPct: 'Fires on a drop vs the 7-day baseline of',
  baselineWarningDropPct: 'Fires on a drop vs the 7-day baseline of', stepsDailyGoal: 'Daily step goal',
  activityWindowEndHour: 'Day wraps at hour', hrElevatedBpm: 'Fires over', hrElevatedClearBpm: 'Clears under',
  hrHighBpm: 'Fires over', hrHighClearBpm: 'Clears under', hrLowBpm: 'Fires under', hrLowClearBpm: 'Clears over',
  currentHrHighBpm: 'Fires over', currentHrHighClearBpm: 'Clears under', currentHrLowBpm: 'Fires under', currentHrLowClearBpm: 'Clears over',
  currentHrFreshWindowMin: 'A heart-rate reading counts as current for',
  tempThresholdF: 'Cold day under', stepGoal: 'Step goal',
  armSleepMinutes: 'Arms after a sleep of at least', fireStepThreshold: 'Fires when phone steps since the reset reach',
  wakeSource: 'What tells Rupert you are up', sleepEndedMinutes: 'Fires after the sleep has been over for',
  wakeEarliest: 'Steps count from', wakeAt: 'Fires at', sleepSource: 'Where your sleep comes from',
};
// Settings that are a choice or a time of day. test/wake-sources.test.ts holds these equal to the server's own lists.
const _CFG_CHOICES = {
  wakeSource: { 'sleep-and-steps': 'Sleep, then steps on the phone', 'sleep-ends': 'When a sleep has ended', 'first-steps': 'First steps of the day on the phone', clock: 'At a set time' },
  sleepSource: { ultrahuman: 'Ultrahuman ring', phone: 'My phone (Health Connect or Samsung Health)' },
};
const _CFG_TIMES = new Set(['wakeEarliest', 'wakeAt']);
const _WAKE_USES = { 'sleep-and-steps': ['armSleepMinutes', 'fireStepThreshold'], 'sleep-ends': ['armSleepMinutes', 'sleepEndedMinutes'], 'first-steps': ['wakeEarliest', 'fireStepThreshold'], clock: ['wakeAt'] };
// What a script saved before these settings existed is running with.
const _CFG_DEFAULTS = {
  'wake-detection': { wakeSource: 'sleep-and-steps', armSleepMinutes: 120, fireStepThreshold: 10, sleepEndedMinutes: 30, wakeEarliest: '05:00', wakeAt: '07:00' },
  'sleep-quality': { sleepSource: 'ultrahuman' },
};
const _cfgTime = v => { const [h, m] = String(v).split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const _cfgLabel = k => _CONFIG_LABELS[k] || k.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
// A config key in minutes shows as a duration (hours, days…); everything else keeps its unit.
const _cfgIsDur = k => /Minutes$|_min$|WindowMin$/.test(k);
function _cfgUnit(k) {
  if (/Ms$|_ms$/.test(k)) return 'ms';
  if (/Pct$|Percent$/.test(k)) return '%';
  if (/Bpm$/i.test(k)) return 'bpm';
  if (/Hours$|_hours$/.test(k)) return 'h';
  if (/kmh$/.test(k)) return 'km/h';
  if (/radius_m$|_m$/.test(k)) return 'm';
  if (/ThresholdF$/.test(k)) return '°F';
  if (/Threshold$/.test(k)) return '';
  if (/[Ss]teps?|Goal$/.test(k)) return /Hour$/.test(k) ? '' : 'steps';
  return '';
}

// "the form UI is atrocious… the signals themselves are super tiny… and very disconnected from the threshold
// forms that control them". One tile per signal, like the Data page. Each rule shows its live value, its state
// and its fire/clear line together, with a gauge of how close it is; tapping the rule opens its controls right
// there. Rules whose limits live in the script's config (yes/no checks) show those settings as their line.
// Times read as people say them ("every week", not 10,080 min). Edits collect per tile behind one Save.
const _SG_KIND = {
  'solar-storm': ['Space weather', 'var(--violet)'], 'weather-check': ['Weather', 'var(--blue)'],
  'daily-metrics': ['Body', 'var(--green)'], 'hrv-analysis': ['Recovery', 'var(--green)'],
  'sleep-quality': ['Sleep', 'var(--cyan)'], 'wake-detection': ['Wake', 'var(--amber)'],
  'data-monitor': ['Watch', 'var(--subtle)'],
};
// Yes/no rules whose limits are config values: the rule → its settings, shown as the rule's line.
const _RULE_KNOBS = {
  'hr-high': ['hrHighBpm', 'hrHighClearBpm'], 'hr-elevated': ['hrElevatedBpm', 'hrElevatedClearBpm'], 'hr-low': ['hrLowBpm', 'hrLowClearBpm'],
  'current-hr-high': ['currentHrHighBpm', 'currentHrHighClearBpm'], 'current-hr-low': ['currentHrLowBpm', 'currentHrLowClearBpm'],
  'steps-day-report': ['stepsDailyGoal', 'activityWindowEndHour'],
  'sleep-score-critical': ['scoreCriticalThreshold'], 'sleep-score-low': ['scoreLowThreshold'], 'sleep-duration-short': ['durationShortMinutes'],
  'deep-sleep-insufficient': ['deepMinMinutes'], 'rem-sleep-insufficient': ['remMinMinutes'],
  'hrv-absolute-low': ['absoluteLowMs'], 'hrv-baseline-drop-significant': ['baselineCriticalDropPct'], 'hrv-baseline-drop-mild': ['baselineWarningDropPct'],
};
const _SG_STATE = { armed: ['Watching', 'st-watch'], sustaining: ['Building', 'st-build'], firing: ['Firing', 'st-fire'], cooling: ['Cooling down', 'st-cool'] };

// durations: stored in minutes, shown and edited in the largest whole unit
const _DUR_UNITS = [['week', 10080], ['day', 1440], ['hour', 60], ['min', 1]];
function _durParts(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  if (!m) return [0, 'min'];
  for (const [u, k] of _DUR_UNITS) if (m % k === 0) return [m / k, u];
  return [m, 'min'];
}
function _durText(min) { const [n, u] = _durParts(min); return u === 'min' ? `${n} min` : `${n} ${u}${n !== 1 ? 's' : ''}`; }
function _durInput(min, attrs) {
  const [n, u] = _durParts(min);
  return `<span class="sg-dur" ${attrs}><input class="sg-in" type="number" min="0" inputmode="numeric" value="${esc(n)}" aria-label="amount"><select class="sg-sel" aria-label="unit">${_DUR_UNITS.map(([x]) => `<option value="${x}" ${x === u ? 'selected' : ''}>${x === 'min' ? 'min' : x + 's'}</option>`).join('')}</select></span>`;
}
const _durRead = el => { const n = parseFloat(el.querySelector('input').value); const k = (_DUR_UNITS.find(([x]) => x === el.querySelector('select').value) || [0, 1])[1]; return Number.isFinite(n) ? Math.round(n * k) : null; };
function _sgOpSelect(prop, current) {
  let ops = ['>=', '<=', '>', '<'];
  if (current && !ops.includes(current)) ops = [current, ...ops];   // never silently rewrite an unknown operator
  return `<select class="sg-sel sg-op" data-prop="${esc(prop)}" aria-label="comparison">${ops.map(o => `<option value="${esc(o)}" ${o === current ? 'selected' : ''}>${esc(_opSym(o))}</option>`).join('')}</select>`;
}
// a rule stored without a name falls back to its dataPoint ("currentHrHigh"): say it as words
const _sgRuleName = rule => { const n = _ruleName(rule); return n === String(rule.dataPoint ?? '') ? n.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/\bhr\b/g, 'HR').replace(/^./, c => c.toUpperCase()) : n; };
const _sgNum = v => typeof v !== 'boolean' && v !== '' && v != null && Number.isFinite(Number(v));
const _sgFmt = v => { const n = Number(v); return Number.isFinite(n) ? (Math.abs(n) >= 100 ? String(Math.round(n * 10) / 10) : String(Math.round(n * 100) / 100)) : String(v); };
function _cfgValText(k, v) { if (_CFG_CHOICES[k]) return _CFG_CHOICES[k][v] || String(v); if (_CFG_TIMES.has(k)) return _cfgTime(v); return _cfgIsDur(k) ? _durText(v) : `${_sgFmt(v)}${_cfgUnit(k) ? ` ${_cfgUnit(k)}` : ''}`; }
function _cfgInput(sc, k) {
  const v = sc.config[k], at = `data-cfg="${esc(k)}" data-script-id="${esc(sc.id)}"`;
  if (_CFG_CHOICES[k]) {
    const all = _CFG_CHOICES[k][v] ? _CFG_CHOICES[k] : { ..._CFG_CHOICES[k], [v]: String(v) };   // an add-on's own source
    return `<select class="sg-sel sg-choice" ${at}>${Object.entries(all).map(([id, name]) => `<option value="${esc(id)}" ${id === v ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>`;
  }
  if (_CFG_TIMES.has(k)) return `<input class="sg-in" type="time" ${at} value="${esc(v)}">`;
  return _cfgIsDur(k) ? _durInput(v, `data-cfg="${esc(k)}" data-script-id="${esc(sc.id)}"`)
    : `<span class="sg-numu"><input class="sg-in" type="number" step="any" data-cfg="${esc(k)}" data-script-id="${esc(sc.id)}" value="${esc(v)}">${_cfgUnit(k) ? `<span class="sg-u">${esc(_cfgUnit(k))}</span>` : ''}</span>`;
}

// how close a value is to its fire line: clear (dashed) and fire (solid) marks, the fire side shaded, the value a dot
function _sgGauge(rule, value) {
  const f = Number(rule.fireValue), c = Number(rule.clearValue), v = Number(value);
  if (!Number.isFinite(f)) return '';
  const pts = [f, Number.isFinite(c) ? c : f, Number.isFinite(v) ? v : f];
  let lo = Math.min(...pts), hi = Math.max(...pts);
  const pad = (hi - lo) * 0.25 || Math.abs(f) * 0.25 || 1; lo -= pad; hi += pad;
  const pct = x => `${((x - lo) / (hi - lo) * 100).toFixed(1)}%`;
  const up = rule.fireWhen === '>' || rule.fireWhen === '>=';
  const zone = up ? `left:${pct(f)};right:0` : `left:0;width:${pct(f)}`;
  return `<span class="sg-gauge" aria-hidden="true"><i class="sg-zone" style="${zone}"></i>${Number.isFinite(c) ? `<i class="sg-clear" style="left:${pct(c)}"></i>` : ''}<i class="sg-fire" style="left:${pct(f)}"></i>${Number.isFinite(v) ? `<i class="sg-dot" style="left:${pct(v)}"></i>` : ''}</span>`;
}

let _sgLast = null;   // { docs, scripts, scriptBySignal } — redraws without re-reading
async function renderSignalsSgl(opts = {}) {
  const container = document.getElementById('signals-sgl');
  if (!container) return;
  // a live redraw never throws away edits that haven't been saved
  if (opts.quiet && container.querySelector('.sg-tile.is-dirty')) return;
  if (!opts.quiet) container.innerHTML = '<p class="empty-state">Loading…</p>';
  try {
    const snap = await db.collection('signals').orderBy('createdAt', 'asc').get();
    const docs = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(s => s.status !== 'archived' && !_sgIsLegacyLocation(s));
    const ids = [...new Set(docs.flatMap(s => s.scriptIds || []))];
    const got = await Promise.allSettled(ids.map(id => db.collection('scripts').doc(id).get()));
    const scripts = {};
    got.forEach((r, i) => { if (r.status === 'fulfilled' && r.value.exists) scripts[ids[i]] = { id: ids[i], ...r.value.data() }; });
    _sgLast = { docs, scripts };
    _renderSignalTiles();
  } catch (e) {
    console.error('signals load failed', e);
    container.innerHTML = `<p class="empty-state">Failed to load signals: ${esc(e.message)}</p>`;
  }
}
// The old "Location Signal" doc (event-driven, last ran 2026-09-08) is not how location runs any more; the
// Location section below has the real controls.
const _sgIsLegacyLocation = s => s.id === 'location-signal';

function _renderSignalTiles() {
  const container = document.getElementById('signals-sgl');
  if (!container || !_sgLast) return;
  const { docs, scripts } = _sgLast;
  const tiles = docs.map(s => _sgTile(s, (s.scriptIds || []).map(id => scripts[id]).filter(Boolean)));
  const on = docs.filter(s => s.status === 'active').length, firing = container.ownerDocument ? docs.filter(s => _sgFiring(s, scripts)).length : 0;
  const meta = document.getElementById('signals-meta');
  if (meta) meta.textContent = `${on} on${firing ? ` · ${firing} firing now` : ''}`;
  container.innerHTML = tiles.length ? `<div class="dgrid sg-grid">${tiles.join('')}</div>` : '<p class="empty-state">No signals configured</p>';
}
const _sgFiring = (s, scripts) => s.status === 'active' && (s.scriptIds || []).some(id => { const st = (scripts[id] || {}).currentState || {}; return Object.values(st).some(x => x && x.state === 'firing'); });

function _sgTile(signal, scripts) {
  const on = signal.status === 'active';
  const fn = (scripts[0] || {}).functionName;
  const [kind, color] = _SG_KIND[fn] || ['Check-in', 'var(--accent)'];
  const claimed = new Set();
  scripts = scripts.map(sc => _CFG_DEFAULTS[sc.functionName] ? { ...sc, config: { ..._CFG_DEFAULTS[sc.functionName], ...(sc.config || {}) } } : sc);
  const rules = [];
  scripts.forEach(sc => (sc.thresholds || []).forEach(rule => rules.push({ sc, rule })));
  let firing = false;
  const ruleRows = rules.map(({ sc, rule }) => {
    const st = (sc.currentState || {})[rule.id] || {};
    // a paused signal's rule states are whatever they were when it stopped: show none of them
    const [stLabel, stCls] = on ? (_SG_STATE[st.state] || _SG_STATE.armed) : ['Paused', 'st-off'];
    if (on && st.state === 'firing') firing = true;
    const chip = `<span class="sg-chip ${stCls}">${stLabel}</span>`;
    const ids = `data-rule-id="${esc(rule.id)}" data-script-id="${esc(sc.id)}"`;
    if (_sgNum(rule.fireValue)) {
      const line = `fires ${_opSym(rule.fireWhen)} ${_sgFmt(rule.fireValue)}${_sgNum(rule.clearValue) ? ` · clears ${_opSym(rule.clearWhen)} ${_sgFmt(rule.clearValue)}` : ''}${rule.sustainMinutes ? ` · after ${_durText(rule.sustainMinutes)}` : ''}`;
      const val = _sgNum(st.lastValue) ? _sgFmt(st.lastValue) : '—';
      return `<details class="sg-rule ${stCls}" ${ids}>
        <summary><span class="sg-rn"><b>${esc(_sgRuleName(rule))}</b><small>${esc(line)}</small></span><span class="sg-rv"><span class="sg-val">${esc(val)}</span>${chip}</span>${_sgGauge(rule, st.lastValue)}</summary>
        <div class="sg-edit">
          <label class="sg-f"><span class="sg-fl">Fires when</span><span class="sg-ctl">${_sgOpSelect('fireWhen', rule.fireWhen)}<input class="sg-in" type="number" step="any" data-prop="fireValue" value="${esc(rule.fireValue)}"></span></label>
          <label class="sg-f"><span class="sg-fl">Clears when</span><span class="sg-ctl">${_sgOpSelect('clearWhen', rule.clearWhen)}<input class="sg-in" type="number" step="any" data-prop="clearValue" value="${esc(rule.clearValue)}"></span></label>
          <label class="sg-f"><span class="sg-fl">Must hold for</span><span class="sg-ctl">${_durInput(rule.sustainMinutes ?? 0, 'data-dur="sustainMinutes"')}</span></label>
          <label class="sg-f"><span class="sg-fl">Then quiet for</span><span class="sg-ctl">${_durInput(rule.cooldownMinutes ?? 0, 'data-dur="cooldownMinutes"')}</span></label>
        </div>
      </details>`;
    }
    const knobs = (_RULE_KNOBS[rule.id] || []).filter(k => sc.config && k in sc.config);
    knobs.forEach(k => claimed.add(`${sc.id}/${k}`));
    if (!knobs.length) return `<div class="sg-rule sg-flat ${stCls}"><div class="sg-sum"><span class="sg-rn"><b>${esc(_sgRuleName(rule))}</b></span><span class="sg-rv">${chip}</span></div></div>`;
    const line = knobs.map(k => `${_cfgLabel(k).toLowerCase()} ${_cfgValText(k, sc.config[k])}`).join(' · ');
    return `<details class="sg-rule ${stCls}" ${ids}>
      <summary><span class="sg-rn"><b>${esc(_sgRuleName(rule))}</b><small>${esc(line)}</small></span><span class="sg-rv">${chip}</span></summary>
      <div class="sg-edit">${knobs.map(k => `<label class="sg-f"><span class="sg-fl">${esc(_cfgLabel(k))}</span><span class="sg-ctl">${_cfgInput(sc, k)}</span></label>`).join('')}</div>
    </details>`;
  }).join('');
  // settings no rule owns (the wake rule's two numbers, a freshness window…)
  const loose = scripts.flatMap(sc => Object.keys(sc.config || {}).filter(k => !claimed.has(`${sc.id}/${k}`)).map(k => ({ sc, k })));
  // the choice comes first, and a wake setting the chosen way doesn't use is out of sight
  loose.sort((a, b) => (_CFG_CHOICES[b.k] ? 1 : 0) - (_CFG_CHOICES[a.k] ? 1 : 0));
  const unused = ({ sc, k }) => sc.functionName === 'wake-detection' && k !== 'wakeSource' && !(_WAKE_USES[sc.config.wakeSource] || []).includes(k);
  const looseRows = loose.length ? `<div class="sg-settings"><div class="dt-sub">Settings</div>${loose.map(({ sc, k }) => `<details class="sg-rule sg-set"${sc.functionName === 'wake-detection' ? ` data-wake-set="${esc(k)}"` : ''}${unused({ sc, k }) ? ' hidden' : ''}><summary><span class="sg-rn"><b>${esc(_cfgLabel(k))}</b></span><span class="sg-rv"><span class="sg-val sm">${esc(_cfgValText(k, sc.config[k]))}</span></span></summary><div class="sg-edit"><label class="sg-f"><span class="sg-fl">${esc(_cfgLabel(k))}</span><span class="sg-ctl">${_cfgInput(sc, k)}</span></label></div></details>`).join('')}</div>` : '';

  const evt = signal.triggerType === 'event' || !(signal.intervalMinutes > 0);
  const wakes = (signal.eventTriggers || []).includes('wake_detected');
  const cadence = evt
    ? `<div class="sg-cad"><span>${wakes ? 'Runs when you wake' : fn === 'wake-detection' ? 'Checks each time your phone syncs, and every 15 minutes' : 'Runs when its event happens'}</span></div>`
    : `<details class="sg-cad sg-rule sg-set"><summary><span class="sg-rn"><b>Checks every ${esc(_durText(signal.intervalMinutes))}</b></span></summary><div class="sg-edit"><label class="sg-f"><span class="sg-fl">Check every</span><span class="sg-ctl">${_durInput(signal.intervalMinutes, 'data-interval="1"')}</span></label></div></details>`;
  const when = fn === 'wake-detection' ? '' : !on ? 'Paused' : signal.lastFiredAt ? `fired ${_ageStr(signal.lastFiredAt)}` : signal.lastRanAt ? `ran ${_ageStr(signal.lastRanAt)}` : '';
  const desc = !rules.length && signal.description ? `<p class="sg-desc">${esc(signal.description)}</p>` : '';
  return `<article class="fcard dtile sg-tile${on ? '' : ' off'}${firing ? ' is-firing' : ''}" style="--c:${color}" data-signal-id="${esc(signal.id)}">
    <div class="c-label"><span class="c-kind">${esc(kind)}</span><span class="c-when">${firing ? `<span class="firing-badge">${_FIRE_ICON}firing</span>` : esc(when)}</span></div>
    <div class="sg-head"><h3>${esc(signal.name)}</h3><button class="sw ${on ? 'on' : ''}" data-toggle role="switch" aria-checked="${on}" aria-label="${esc(signal.name)} on or off"></button></div>
    ${desc}${cadence}
    ${ruleRows ? `<div class="sg-rules">${ruleRows}</div>` : ''}${looseRows}
    <div class="sg-save"><span>Unsaved changes</span><button class="ds-btn" data-sg-cancel>Cancel</button><button class="btn btn-sm btn-primary" data-sg-save>Save</button></div>
  </article>`;
}

async function _sgToggle(tile, btn) {
  const signalId = tile.dataset.signalId, turningOn = !btn.classList.contains('on');
  btn.classList.toggle('on', turningOn); btn.setAttribute('aria-checked', String(turningOn)); btn.disabled = true;
  try {
    await fns.httpsCallable('updateSignalConfig')({ signalId, updates: { status: turningOn ? 'active' : 'paused' } });
    const s = _sgLast && _sgLast.docs.find(x => x.id === signalId); if (s) s.status = turningOn ? 'active' : 'paused';
    tile.classList.toggle('off', !turningOn);
    showToast(turningOn ? 'Signal on' : 'Signal paused');
  } catch (e) {
    btn.classList.toggle('on', !turningOn); btn.setAttribute('aria-checked', String(!turningOn));
    showToast('Error: ' + e.message, true);
  } finally { btn.disabled = false; }
}

async function _sgSave(tile) {
  const signalId = tile.dataset.signalId;
  {
    const byScript = {};
    const slot = sid => (byScript[sid] = byScript[sid] || { rules: {}, config: {} });
    tile.querySelectorAll('.sg-rule[data-rule-id]').forEach(row => {
      const edits = {};
      row.querySelectorAll('[data-prop]').forEach(el => {
        if (el.dataset.prop === 'fireWhen' || el.dataset.prop === 'clearWhen') edits[el.dataset.prop] = el.value;
        else { const v = el.value.trim(); if (v !== '') edits[el.dataset.prop] = parseFloat(v); }
      });
      row.querySelectorAll('[data-dur]').forEach(el => { const m = _durRead(el); if (m != null) edits[el.dataset.dur] = m; });
      if (Object.keys(edits).length) slot(row.dataset.scriptId).rules[row.dataset.ruleId] = edits;
    });
    tile.querySelectorAll('[data-cfg]').forEach(el => {
      if (el.closest('[hidden]')) return;
      const text = _CFG_CHOICES[el.dataset.cfg] || _CFG_TIMES.has(el.dataset.cfg);
      const v = text ? (el.value || null) : el.classList.contains('sg-dur') ? _durRead(el) : parseFloat(el.value);
      if (v != null && !Number.isNaN(v)) slot(el.dataset.scriptId).config[el.dataset.cfg] = v;
    });
    // merge onto the stored script so untouched and yes/no rules pass through unchanged
    await Promise.all(Object.keys(byScript).map(async sid => {
      const snap = await db.collection('scripts').doc(sid).get();
      if (!snap.exists) return;
      const data = snap.data();
      const thresholds = (data.thresholds || []).map(rule => ({ ...rule, ...(byScript[sid].rules[rule.id] || {}) }));
      const hasCfg = Object.keys(byScript[sid].config).length;
      await fns.httpsCallable('updateScriptConfig')({ scriptId: sid, updates: { thresholds, ...(hasCfg ? { config: { ...(data.config || {}), ...byScript[sid].config } } : {}) } });
    }));
    const intEl = tile.querySelector('[data-interval]');
    const interval = intEl ? _durRead(intEl) : null;
    const was = ((_sgLast && _sgLast.docs.find(x => x.id === signalId)) || {}).intervalMinutes;
    if (interval != null && interval > 0 && interval !== was) await fns.httpsCallable('updateSignalConfig')({ signalId, updates: { intervalMinutes: interval } });
  }
}

const _FIRE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2c.9 3-1 5-2.4 6.4C8.1 9.8 7 11.5 7 13.6A5 5 0 0 0 17 13.6c0-1.6-.6-2.9-1.5-4-.4.7-1 1.1-1.7 1.1 1.1-2.1.3-4.9-1.8-8.7z"/></svg>';
// A threshold rule's display NAME — the stored `label` with every threshold number stripped, so the
// card never shows a value that disagrees with the Fire/Clear inputs (bz-sustained's label said
// "≤ -10 nT" while fireValue was -5). MIRRORS functions/src/scripts/threshold-render.ts
// stripThresholdNumbers (test/threshold-label-door.test.ts checks they agree). New writes store the
// name only (updateScriptConfig normalizes server-side).
// <threshold-name>
function _ruleName(rule) {
  const OP = /^[≤≥<>=!≠~]+$/, NUM = /^[≤≥<>=!≠~]*[-+−]?\d[\d.,]*[a-z%°/+]*$/i;
  const UNIT = /^(?:nT|km\/s|min(?:ute)?s?|m|h|hrs?|hours?|%|°[FC]?|mm|in|bpm|ms|kg|lbs?|steps?)\.?$/i;
  const WINDOW = /^(?:next|last|past|per|within|every)$/i;
  const DANGLING = /^(?:for|at|over|above|below|under|of|when|than|by|to|from|and|or)$/i;
  const kept = [];
  let afterNumber = false;
  for (const raw of String(rule?.label ?? '').replace(/\([^)]*\d[^)]*\)/g, ' ').split(/\s+/).filter(Boolean)) {
    const t = raw.replace(/[,;:]+$/, '');
    const windowWord = WINDOW.test(kept[kept.length - 1] ?? '');   // "next 6h", "last 7 days" — a window, not a threshold
    if (!windowWord && (NUM.test(t) || OP.test(t) || (afterNumber && UNIT.test(t)))) { afterNumber = NUM.test(t); continue; }
    afterNumber = false;
    kept.push(raw);
  }
  while (kept.length && (DANGLING.test(kept[kept.length - 1]) || /^[-–—:,;(]+$/.test(kept[kept.length - 1]))) kept.pop();
  return kept.join(' ').replace(/[\s\-–—:,;(]+$/, '').trim() || String(rule?.dataPoint ?? '');
}
// </threshold-name>

// ─── RESEARCH TAB ─────────────────────────────────────────────────────────────

// ── Research (redesign 2026-11-13) ──

//   · the study at a glance: how long it has run, clean nights recorded, the window the correlations use
//     (the program's own windowDays; the old page called the count of recorded nights a "65-day window"),
//   · nightly HRV over the whole study, the window shaded, and each solar rule's firing nights drawn on the
//     same plot as coloured columns (several rules on one night stack in the column), with a legend

//   · the evidence per rule over the window: nights fired, HRV on those nights vs the rest, r, and whether
//     there are enough firing nights for any of it to mean something,
//   · each hypothesis with its latest verdict, the reasoning, and its recent verdicts,
//   · the latest report in full, then earlier reports as one flat list (no nested accordions).
// Only the clean nightly-HRV axis is research; runs on the poisoned intraday axis are excluded (W1'/W5b).
// Rule names and thresholds come live from the solar signal's output (its `rules`), never hard-coded.
const RS_MIN_FIRING = 5;   // firing nights in the window before a rule's numbers can say anything
const RS_VERDICT = { supports: { mark: '✓', label: 'Supports' }, contradicts: { mark: '✗', label: 'Contradicts' }, inconclusive: { mark: '·', label: 'Inconclusive' } };
let _researchLast = null;  // { progs, runs, rules } — redraws on resize without re-reading

async function loadResearch(opts = {}) {
  const container = document.getElementById('research-list');
  if (!container) return;
  if (!opts.quiet) container.innerHTML = '<p class="empty-state">Loading…</p>';   // a live redraw keeps what's there
  try {
    const [progRes, runRes, solar] = await Promise.allSettled([
      db.collection('researchPrograms').get(),
      db.collection('researchSnapshots').orderBy('date', 'desc').limit(150).get(),
      _sigRef('solar').get(),
    ]);
    if (progRes.status !== 'fulfilled' || progRes.value.empty) {
      container.innerHTML = '<p class="empty-state">No research programs yet</p>'; return;
    }
    _researchLast = {
      progs: progRes.value.docs.map(d => ({ id: d.id, ...d.data() })),
      runs: runRes.status === 'fulfilled' ? runRes.value.docs.map(d => d.data()) : [],
      rules: solar.status === 'fulfilled' ? ((_sigVal(solar.value) || {}).rules || []) : [],
    };
    _renderResearch();
  } catch (e) {
    console.error('research load failed', e);
    container.innerHTML = `<p class="empty-state">Failed to load research: ${esc(e.message)}</p>`;
  }
}
function _renderResearch() {
  const container = document.getElementById('research-list');
  if (!container || !_researchLast) return;
  const { progs, runs, rules } = _researchLast;
  container.innerHTML = progs.map(p => renderProgram(p, runs.filter(r => !r.programId || r.programId === p.id), rules)).join('');
  container.querySelectorAll('.rs-chart').forEach(_wireResearchChart);
  if (!container.dataset.rsWired) {
    container.dataset.rsWired = '1';
    container.addEventListener('click', e => {
      const b = e.target.closest('[data-rs-more]');
      if (b) { b.closest('.rs-reports').classList.add('all'); b.remove(); }
    });
    // Redraw the charts at a new WIDTH only (a height change, e.g. "Show all", must not redraw).
    let t = null, lastW = container.clientWidth;
    try { new ResizeObserver(() => { const w = container.clientWidth; if (w === lastW) return; lastW = w; clearTimeout(t); t = setTimeout(_renderResearch, 150); }).observe(container); } catch (e) {}
  }
}

const _rsDay = iso => Math.round(Date.parse(`${iso}T12:00:00Z`) / 864e5);
const _rsDate = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const _rsMean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
// A hypothesis names a rule's threshold as {fire:<ruleId>}: shown as that rule's configured fire condition
// from the solar signal (never a typed number; threshold-render resolveRuleTokens is the server's twin).
const _rsRuleTokens = (text, rules) => String(text).replace(/\{fire:([a-z0-9-]+)\}/gi, (_m, id) => {
  const r = (rules || []).find(x => x.ruleId === id);
  return r && r.fire ? r.fire : `(per the ${r ? r.name : id} rule)`;
});

function renderProgram(prog, runs, rules) {
  const isClean = r => !!(r && r.contextValues && ('hrv.nightly' in r.contextValues));
  const isPoisoned = r => !!(r && r.contextValues && ('hrv.morningBaseline' in r.contextValues) && !isClean(r));
  const poisonedCount = runs.filter(isPoisoned).length;
  // One night per date (the newest run for that date), oldest → newest.
  const byDate = new Map();
  for (const r of runs.filter(isClean)) if (r.date && !byDate.has(r.date)) byDate.set(r.date, r);
  const cleanRuns = [...byDate.values()];                     // newest first
  const preds = (prog.variables && Array.isArray(prog.variables.predictors)) ? prog.variables.predictors : [];
  const nights = cleanRuns.map(r => {
    const cv = r.contextValues || {};
    const hrv = Number(cv['hrv.nightly']);
    return { date: r.date, hrv: Number.isFinite(hrv) ? hrv : null, fire: Object.fromEntries(preds.map(k => [k, Number(cv[k]) || 0])) };
  }).reverse();
  const latest = cleanRuns[0] || null;
  const winDays = Number(prog.windowDays) || 30;

  const head = `<div class="rs-head"><h3>${esc(prog.title ?? prog.id)}</h3>${prog.status ? `<span class="rs-status rs-${esc(prog.status)}">${esc(prog.status)}</span>` : ''}</div>
    ${prog.description ? `<p class="rs-desc">${esc(prog.description)}</p>` : ''}`;
  if (!nights.length) return `<section class="rs-prog">${head}<p class="dt-empty">No clean nights recorded yet.</p></section>`;

  const lastDay = _rsDay(nights[nights.length - 1].date);
  const winStart = lastDay - winDays + 1;
  const inWin = nights.filter(n => _rsDay(n.date) >= winStart);
  const winHrv = inWin.map(n => n.hrv).filter(v => v != null);
  const winAvg = _rsMean(winHrv);
  // activatedAt is a Firestore Timestamp (2026-11-21: new Date() of one read "NaN days since Invalid Date").
  const actRaw = prog.activatedAt;
  const activated = actRaw ? (actRaw.toDate ? actRaw.toDate() : new Date(actRaw)) : null;
  const ranDays = activated && !isNaN(activated) ? Math.max(1, Math.round((Date.now() - activated.getTime()) / 864e5)) : null;

  // ── the study at a glance ──
  const glance = `<div class="dstats rs-glance">
    ${_dstat('Running', ranDays, ranDays === 1 ? 'day' : 'days', activated && !isNaN(activated) ? esc(`since ${_dShort(activated)}`) : '')}
    ${_dstat('Clean nights', nights.length, '', 'recorded on the nightly HRV axis')}
    ${_dstat('Window', winDays, 'nights', esc(`correlations use ${_rsDate(nights[Math.max(0, nights.length - inWin.length)].date)} to ${_rsDate(nights[nights.length - 1].date)}`))}
    ${_dstat('Last night', nights[nights.length - 1].hrv, 'ms', winAvg != null ? esc(`window average ${Math.round(winAvg)} ms`) : '')}
  </div>`;

  // ── rule names from the solar signal ──
  const ruleOf = k => { const id = String(k).split('.')[1] || k; return rules.find(r => r.ruleId === id) || { name: id, rendered: '' }; };
  const ruleWhen = r => { const t = String(r.rendered || ''); const i = t.indexOf(': '); return i >= 0 ? t.slice(i + 2) : t; };

  // ── evidence per rule, over the window ──
  const latestCorr = (latest && latest.correlations) || {};
  const ev = preds.map(k => {
    const fired = inWin.filter(n => n.fire[k] > 0 && n.hrv != null), other = inWin.filter(n => !(n.fire[k] > 0) && n.hrv != null);
    const mF = _rsMean(fired.map(n => n.hrv)), mO = _rsMean(other.map(n => n.hrv));
    const r = Number(latestCorr[k]);
    return { k, rule: ruleOf(k), fired: fired.length, allFired: nights.filter(n => n.fire[k] > 0).length, mF, mO, r: Number.isFinite(r) ? r : null, enough: fired.length >= RS_MIN_FIRING };
  });
  const rBar = r => {
    if (r == null) return '';
    const w = Math.min(50, Math.abs(r) * 50);
    return `<span class="rs-rbar" aria-hidden="true"><span class="rs-r0"></span><span class="rs-rfill ${r < 0 ? 'neg' : 'pos'}" style="${r < 0 ? `right:50%` : `left:50%`};width:${w}%"></span></span>`;
  };
  const strength = r => { const a = Math.abs(r); return a >= 0.5 ? 'strong' : a >= 0.3 ? 'moderate' : a >= 0.1 ? 'weak' : 'none'; };
  const sgn = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v))}`;
  const evRows = ev.map((e, i) => {
    const diff = e.mF != null && e.mO != null ? e.mF - e.mO : null;
    const verdict = !e.fired ? `Never fired` : !e.enough ? `Too few nights (needs ${RS_MIN_FIRING})`
      : e.r == null ? 'No correlation computed' : `${strength(e.r) === 'none' ? 'No' : strength(e.r)[0].toUpperCase() + strength(e.r).slice(1)} relationship`;
    const rTxt = e.enough && e.r != null ? `${e.r > 0 ? '+' : e.r < 0 ? '−' : ''}${Math.abs(e.r).toFixed(2)}` : '—';
    return `<div class="rs-et-r${e.enough ? '' : ' thin'}" role="row">
      <div class="rs-et-rule" role="cell"><span class="rs-sw" style="--c:var(--rs-c${i + 1})"></span><span><b>${esc(e.rule.name)}</b><small>${esc(ruleWhen(e.rule))}</small><em class="rs-et-vm">${esc(verdict)}</em></span></div>
      <div class="rs-et-n" role="cell">${e.fired}<small>/${inWin.length}</small></div>
      <div class="rs-et-n rs-et-wide" role="cell">${e.mF != null ? Math.round(e.mF) : '—'}</div>
      <div class="rs-et-n rs-et-wide" role="cell">${e.mO != null ? Math.round(e.mO) : '—'}</div>
      <div class="rs-et-n" role="cell">${diff != null ? sgn(diff) : '—'}</div>
      <div class="rs-et-n" role="cell">${rTxt}${e.enough ? rBar(e.r) : ''}</div>
      <div class="rs-et-v" role="cell">${esc(verdict)}</div>
    </div>`;
  }).join('');
  const evHead = `<div class="rs-et-h" role="row"><span role="columnheader">Rule</span><span role="columnheader">Nights fired</span><span role="columnheader" class="rs-et-wide">HRV when fired</span><span role="columnheader" class="rs-et-wide">HRV other nights</span><span role="columnheader">HRV diff (ms)</span><span role="columnheader">r</span><span role="columnheader" class="rs-et-v">Read</span></div>`;
  const testable = ev.filter(e => e.enough).length;
  const evidence = `<div class="rs-block">
    <div class="rs-bh"><h4>Evidence over the last ${winDays} nights</h4><span class="ds-s">${testable} of ${ev.length} rules fired often enough to test</span></div>
    <p class="rs-note">r is how strongly last night's HRV moves with the minutes a rule fired overnight: −1 to +1, near 0 means no relationship. It only means something once a rule has fired on at least ${RS_MIN_FIRING} nights in the window.</p>
    ${evRows ? `<div class="rs-et" role="table">${evHead}${evRows}</div><p class="rs-note">HRV in ms, averaged over the window's nights. Rules that fired on fewer than ${RS_MIN_FIRING} nights are greyed: their difference is mostly noise.</p>` : '<p class="dt-empty">No predictors defined.</p>'}
  </div>`;

  // ── the chart: nightly HRV + where each rule fired ──
  const chart = `<div class="rs-block">
    <div class="rs-bh"><h4>Nightly HRV and solar activity</h4><span class="ds-s">${_rsDate(nights[0].date)} to ${_rsDate(nights[nights.length - 1].date)}</span></div>
    <div class="rs-chart" data-nights="${esc(JSON.stringify(nights))}" data-preds="${esc(JSON.stringify(ev.map((e, i) => ({ k: e.k, name: e.rule.name, all: e.allFired, c: i + 1 }))))}" data-win="${winStart}"></div>
  </div>`;

  // ── hypotheses: latest verdict + reasoning + recent verdicts ──
  const hyps = Array.isArray(prog.hypotheses) ? prog.hypotheses : [];
  const hist = cleanRuns.slice(0, 14).reverse();
  const hypCards = hyps.map(h => {
    const m = String(h).match(/^\s*(H\d+|H-auto|Auto)\b\s*(?:\(([^)]*)\))?[^:]*:\s*([\s\S]*)$/i);
    const tag = m ? m[1] : '•', dir = m && m[2] ? m[2].toLowerCase() : '', text = _rsRuleTokens(m ? m[3] : String(h), rules);
    const expects = dir.startsWith('pos') ? 'expects HRV ↑' : dir.startsWith('neg') ? 'expects HRV ↓' : '';
    const find = r => ((r.aiFindings && r.aiFindings.hypothesisResults) || []).find(x => String(x.label).toLowerCase().replace('h-auto', 'auto') === tag.toLowerCase().replace('h-auto', 'auto'));
    const cur = latest ? find(latest) : null;
    const v = cur ? (RS_VERDICT[cur.verdict] || RS_VERDICT.inconclusive) : null;
    const dots = hist.map(r => { const x = find(r); return `<span class="rs-vd rs-v-${esc(x ? x.verdict : 'none')}" title="${esc(`${r.date}: ${x ? x.verdict : 'not assessed'}`)}"></span>`; }).join('');
    return `<div class="rs-hyp">
      <div class="rs-hh"><span class="rs-tag">${esc(tag)}</span>${expects ? `<span class="rs-exp">${esc(expects)}</span>` : ''}${v ? `<span class="rs-verdict rs-v-${esc(cur.verdict)}">${v.mark} ${v.label}</span>` : '<span class="rs-verdict">Not assessed</span>'}</div>
      <p class="rs-ht">${esc(text)}</p>
      ${cur && cur.reasoning ? `<p class="rs-why">${esc(cur.reasoning)}</p>` : ''}
      ${dots ? `<div class="rs-hist" aria-label="Verdicts over the last ${hist.length} reports, oldest first">${dots}<span class="ds-s">last ${hist.length} reports</span></div>` : ''}
    </div>`;
  }).join('');
  const hypotheses = `<div class="rs-block"><div class="rs-bh"><h4>Hypotheses</h4></div><div class="rs-hyps">${hypCards || '<p class="dt-empty">None defined.</p>'}</div></div>`;

  // ── reports: the latest in full, then a flat list ──
  const af = latest && latest.aiFindings;
  const latestReport = af ? `<div class="rs-latest">
      <div class="rs-bh"><h4>Latest report · ${esc(_rsDate(latest.date))}</h4>${af.dataQuality ? `<span class="rs-dq rs-dq-${esc(af.dataQuality)}">data ${esc(af.dataQuality)}</span>` : ''}</div>
      ${af.summary ? `<p class="rs-sum">${esc(af.summary)}</p>` : ''}
      ${Array.isArray(af.novelPatterns) && af.novelPatterns.length ? `<div class="dt-sub">Novel patterns</div><ul class="rs-novel">${af.novelPatterns.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
    </div>` : '';
  const earlier = cleanRuns.slice(1);
  const repRow = r => {
    const a = r.aiFindings;
    const hrv = Number((r.contextValues || {})['hrv.nightly']);
    const chips = a && Array.isArray(a.hypothesisResults) ? a.hypothesisResults.map(x => `<span class="rs-chip rs-v-${esc(x.verdict)}" title="${esc(x.reasoning || '')}">${(RS_VERDICT[x.verdict] || RS_VERDICT.inconclusive).mark} ${esc(x.label)}</span>`).join('') : '';
    return `<div class="rs-rep"><div class="rs-rh"><b>${esc(_rsDate(r.date))}</b><span>${Number.isFinite(hrv) ? `HRV ${hrv} ms` : ''}</span><span class="rs-chips">${chips}</span></div>
      ${a && a.summary ? `<p>${esc(a.summary)}</p>` : a === null ? '<p class="dt-empty">Assessment cleared; the night’s data is intact.</p>' : ''}</div>`;
  };
  const SHOWN = 5;
  const reports = `<div class="rs-block">${latestReport}
    ${earlier.length ? `<div class="rs-reports"><div class="dt-sub">Earlier reports</div>${earlier.map((r, i) => `<div class="${i >= SHOWN ? 'rs-more' : ''}">${repRow(r)}</div>`).join('')}
      ${earlier.length > SHOWN ? `<button class="feed-more" data-rs-more>Show all ${earlier.length} earlier reports</button>` : ''}</div>` : ''}
    ${poisonedCount ? `<p class="rs-note">${poisonedCount} earlier run${poisonedCount !== 1 ? 's' : ''} discarded: they used the intraday HRV axis, which isn’t valid for this study.</p>` : ''}
  </div>`;

  return `<section class="rs-prog">${head}${glance}${chart}${evidence}${hypotheses}${reports}</section>`;
}

// The HRV chart, drawn at the element's real width. Each night a rule fired is a coloured column behind
// the line; several rules on one night split the column into stacked segments (fixed rule order, colour by
// rule, never by rank). Legend above, nearest-night tooltip on hover/touch.
function _wireResearchChart(el) {
  const nights = JSON.parse(el.dataset.nights || '[]'), preds = JSON.parse(el.dataset.preds || '[]'), winStart = Number(el.dataset.win);
  if (!nights.length) return;
  const W = Math.max(280, el.clientWidth || 800), H = W < 600 ? 220 : 260, padL = 38, padR = 14, padT = 26, padB = 24;
  const d0 = _rsDay(nights[0].date), d1 = _rsDay(nights[nights.length - 1].date), span = Math.max(1, d1 - d0);
  const pw = W - padL - padR, ph = H - padT - padB;
  const x = iso => padL + (_rsDay(iso) - d0) / span * pw;
  const vals = nights.map(n => n.hrv).filter(v => v != null);
  let lo = Math.floor((Math.min(...vals) - 5) / 10) * 10, hi = Math.ceil((Math.max(...vals) + 5) / 10) * 10;
  if (hi - lo < 20) hi = lo + 20;
  const y = v => padT + (1 - (v - lo) / (hi - lo)) * ph;
  const ticks = []; const step = (hi - lo) > 60 ? 20 : 10; for (let t = lo; t <= hi; t += step) ticks.push(t);
  // the line, broken where nights are missing
  let path = '', prev = null;
  for (const n of nights) {
    if (n.hrv == null) { prev = null; continue; }
    const gap = prev && _rsDay(n.date) - _rsDay(prev.date) > 1;
    path += `${!prev || gap ? 'M' : 'L'}${x(n.date).toFixed(1)},${y(n.hrv).toFixed(1)}`;
    prev = n;
  }
  // firing columns: one per night with any rule firing, split into one segment per rule (2px surface gap)
  const dayW = pw / (span + 1), colW = Math.max(3, Math.min(9, dayW - 2));
  const cols = nights.map(n => {
    const on = preds.filter(p => n.fire[p.k] > 0);
    if (!on.length) return '';
    const gap = on.length > 1 ? 2 : 0, segH = (ph - gap * (on.length - 1)) / on.length, cx = x(n.date) - colW / 2;
    return on.map((p, i) => `<rect x="${cx.toFixed(1)}" y="${(padT + ph - (i + 1) * segH - i * gap).toFixed(1)}" width="${colW.toFixed(1)}" height="${segH.toFixed(1)}" rx="2" class="rs-fire" style="--c:var(--rs-c${p.c})"></rect>`).join('');
  }).join('');
  const wx = padL + Math.max(0, winStart - d0) / span * pw;
  const winAvg = _rsMean(nights.filter(n => _rsDay(n.date) >= winStart && n.hrv != null).map(n => n.hrv));
  const last = [...nights].reverse().find(n => n.hrv != null);
  const xl = [nights[0].date, nights[nights.length - 1].date];
  const svg = `<svg class="rs-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Nightly HRV over the study, with the nights each solar rule fired">
    <rect x="${wx.toFixed(1)}" y="${padT}" width="${(W - padR - wx).toFixed(1)}" height="${ph}" class="rs-win"></rect>
    <text x="${(wx + 6).toFixed(1)}" y="${padT - 8}" class="rs-wl">last ${Math.round(d1 - winStart + 1)} nights ▸</text>
    ${ticks.map(t => `<line x1="${padL}" x2="${W - padR}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" class="rs-grid"></line><text x="${padL - 6}" y="${(y(t) + 4).toFixed(1)}" class="rs-yt">${t}</text>`).join('')}
    ${cols}
    ${winAvg != null ? `<line x1="${wx.toFixed(1)}" x2="${W - padR}" y1="${y(winAvg).toFixed(1)}" y2="${y(winAvg).toFixed(1)}" class="rs-avg"></line>` : ''}
    <path d="${path}" class="rs-line"></path>
    ${last ? `<circle cx="${x(last.date).toFixed(1)}" cy="${y(last.hrv).toFixed(1)}" r="4" class="rs-last"></circle>` : ''}
    <text x="${padL}" y="${H - 6}" class="rs-xt">${esc(_rsDate(xl[0]))}</text>
    <text x="${W - padR}" y="${H - 6}" class="rs-xt" text-anchor="end">${esc(_rsDate(xl[1]))}</text>
    <text x="${padL - 6}" y="11" class="rs-yt">ms</text>
    <line class="rs-cross" x1="0" x2="0" y1="${padT}" y2="${H - padB}" style="display:none"></line>
  </svg>`;
  const legend = `<div class="rs-legend">
    <span class="rs-lg"><i class="rs-lg-line"></i>Nightly HRV</span>
    ${winAvg != null ? `<span class="rs-lg"><i class="rs-lg-avg"></i>Window average</span>` : ''}
    ${preds.map(p => `<span class="rs-lg${p.all ? '' : ' off'}"><i class="rs-sw" style="--c:var(--rs-c${p.c})"></i>${esc(p.name)} <small>${p.all ? `${p.all} night${p.all !== 1 ? 's' : ''}` : 'never fired'}</small></span>`).join('')}
  </div>`;
  el.innerHTML = `${legend}<div class="rs-plot">${svg}<div class="rs-tip" hidden></div></div>`;
  // hover / touch: the nearest night
  const plot = el.querySelector('.rs-plot'), tip = el.querySelector('.rs-tip'), cross = el.querySelector('.rs-cross');
  const show = ev => {
    const r = plot.getBoundingClientRect(), px = ev.clientX - r.left;
    if (px < padL || px > W - padR) { tip.hidden = true; cross.style.display = 'none'; return; }
    const day = d0 + Math.round((px - padL) / pw * span);
    const n = nights.reduce((b, c) => Math.abs(_rsDay(c.date) - day) < Math.abs(_rsDay(b.date) - day) ? c : b, nights[0]);
    const nx = x(n.date);
    cross.setAttribute('x1', nx); cross.setAttribute('x2', nx); cross.style.display = '';
    const fired = preds.filter(p => n.fire[p.k] > 0).map(p => `<span class="rs-tf"><i class="rs-sw" style="--c:var(--rs-c${p.c})"></i>${esc(p.name)}: ${n.fire[p.k]} min</span>`);
    tip.innerHTML = `<b>${esc(_rsDate(n.date))}</b><span>HRV ${n.hrv != null ? n.hrv + ' ms' : '—'}</span>${fired.length ? fired.join('') : '<span class="rs-tq">no solar rule fired</span>'}`;
    tip.hidden = false;
    const tipW = tip.offsetWidth;
    tip.style.left = `${Math.min(Math.max(0, nx + 10), W - tipW - 2)}px`;
  };
  plot.addEventListener('pointermove', show);
  plot.addEventListener('pointerdown', show);
  plot.addEventListener('pointerleave', () => { tip.hidden = true; cross.style.display = 'none'; });
}

// ─── DIGEST TAB ───────────────────────────────────────────────────────────────

// ─── VOICE ────────────────────────────────────────────────────────────────────

async function loadVoiceTab() {
  const { loadVoiceTab: _load } = await import('./modules/voice.js');
  return _load(db, fns);
}

// ─── OTTO ─────────────────────────────────────────────────────────────────────

async function loadOttoTab() {
  const { loadOttoTab: _load } = await import('./modules/otto.js');
  return _load(db, fns);
}

// Swarm health page (2026-10-16): every agent, component and outage (modules/swarm.js). The home swarm
// row opens it (app.js is a module — inline handlers need window).
// The home strip opens it at one agent: `anchor` is that section's id (sw-<agentId>, sw-lens). The page
// renders async, so wait for the section (up to ~8 s) and then bring it into view.
window.openSwarmHealth = (anchor) => {
  setSurface('swarm');
  if (!anchor) return;
  let tries = 0;
  const go = () => {
    const el = document.getElementById(anchor);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.classList.add('sw-flash'); setTimeout(() => el.classList.remove('sw-flash'), 2000); return; }
    if (++tries < 50) setTimeout(go, 160);
  };
  go();
};
async function loadSwarmTab() {
  const { loadSwarmTab: _load } = await import('./modules/swarm.js');
  return _load(db);
}

// there and open a side chat with the card as its context, the way a feed card's chat button does.
window.openCardChat = (key, ctx) => {
  setSurface('home');
  window.rupertChat?.openSide(String(key), ctx);
};

// ─── SETTINGS TAB ─────────────────────────────────────────────────────────────

async function loadSettingsAiTraining() {
  // Check whether a narrative doc already exists and show its status
  const statusEl = document.getElementById('narrative-extract-status');
  const btn      = document.getElementById('btn-narrative-extract');
  if (!btn) return;

  try {
    const snap = await db.collection('narrative').doc(__PROFESSIONAL__).get();
    if (snap.exists) {
      const d = snap.data();
      const date = d.last_modified_at?.slice(0, 10) ?? '?';
      if (statusEl) statusEl.textContent = `Last extracted ${date} · v${d.version ?? 1} · ${d.status ?? 'draft'}`;
    } else {
      if (statusEl) statusEl.textContent = 'Not yet extracted';
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = '';
  }

  btn.addEventListener('click', async () => {
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Extracting… (up to 5 min)';
    if (statusEl) statusEl.textContent = '';
    try {
      const fn  = fns.httpsCallable('narrativeExtractBootstrap');
      const res = await fn({ narrativeId: __PROFESSIONAL__ });
      if (statusEl) statusEl.textContent = `Done · v${res.data.version}`;
      showToast('Narrative extracted and published to skills bucket');
    } catch (err) {
      console.error('[narrative] extract error', err);
      const msg = err.message?.includes('invalid_grant')
        ? 'Gmail OAuth expired — re-run setup:oauth'
        : (err.message ?? 'Extraction failed');
      showToast(`Error: ${msg}`, true);
    } finally {
      btn.disabled  = false;
      btn.textContent = orig;
    }
  });

  // News-novelty smoke button — same section, fires a canned scoring so
  // life.news-novelty-score-v1 emits its first event on the lens.
  const newsBtn      = document.getElementById('btn-news-novelty-smoke');
  const newsStatusEl = document.getElementById('news-novelty-status');
  if (newsBtn) {
    newsBtn.addEventListener('click', async () => {
      const orig = newsBtn.textContent;
      newsBtn.disabled  = true;
      newsBtn.textContent = 'Scoring…';
      if (newsStatusEl) newsStatusEl.textContent = '';
      try {
        const fn  = fns.httpsCallable('newsNoveltyExtractBootstrap');
        const res = await fn({});
        const score = res.data?.noveltyScore;
        if (newsStatusEl) newsStatusEl.textContent = `Done · novelty=${score}`;
        showToast(`News novelty scored: ${score}/100`);
      } catch (err) {
        console.error('[news-novelty] smoke error', err);
        showToast(`Error: ${err.message ?? 'News novelty failed'}`, true);
      } finally {
        newsBtn.disabled  = false;
        newsBtn.textContent = orig;
      }
    });
  }
}

let _routinePlaces = [];
let _routineOriginalIds = [];
const _DOW = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
function _minToTime(m) { const h = Math.floor((m || 0) / 60), mm = (m || 0) % 60; return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; }
function _timeToMin(s) { const [h, m] = String(s || '0:0').split(':').map(n => parseInt(n, 10)); return (h || 0) * 60 + (m || 0); }

// ── Location: capture (the Location Signal's own status — it is the live capture switch), what location feeds
// (settings/location, enforced server-side: location/settings.ts), stop detection's main numbers, routines ──
const LOCATION_SIGNAL = 'location-signal', LOCATION_SCRIPT = 'location-signal-v1';
const _LOC_SWITCHES = [
  ['askToConfirmPlaces', 'Ask me to confirm places', "When Rupert isn't sure where you stopped, he asks you in the Feed and on the Data page."],
  ['rupertReviewsStops', 'Rupert names each stop', 'He looks at what was nearby and names the place: one model call per stop.'],
  ['weatherFollowsPhone', 'Weather follows my phone', 'Off: weather is always for home.'],
  ['placesInBrief', 'Places in the morning brief', "The brief can mention where you've been."],
];
// stop detection, main numbers first; the rest under "Fine-tuning"
const _LOC_PARAMS = [
  ['home_radius_m', 'Home is within', 'm', true], ['min_meaningful_dwell_min', 'A stop counts after', 'dur', true],
  ['T_settle_min', 'Still for this long opens a stop', 'dur', false], ['T_leave_min', 'Moving for this long ends it', 'dur', false],
  ['v_static_kmh', 'Slower than this counts as still', 'km/h', false], ['max_period_hours', 'Longest a stop can run', 'h', false],
  // a 5th value is the engine's default (LOCATION_SIGNAL_DEFAULTS), shown until a value is saved
  ['relocate_radius_m', 'Settling farther than this is a new place', 'm', false, 300],
  ['walk_spread_m', 'Walking the whole time over more than this is a walk, not a stop', 'm', false, 150],
];
const _routineText = r => {
  const d = Array.isArray(r.days) ? [...r.days].sort() : [];
  const days = d.join() === '1,2,3,4,5' ? 'Weekdays' : d.join() === '0,6' ? 'Weekends' : d.length === 7 ? 'Every day' : d.map(i => _DOW[i]).join(' ');
  const t = m => { const h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`; };
  return `${days || 'No days'} · ${t(r.startMin || 0)}–${t(r.endMin || 0)}`;
};
let _locLast = null;
const _rtPlaceOpts = (places, sel) => places.map(p => `<option value="${esc(p.id)}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
function _rtRowHtml(r, places) {
  const place = (places.find(p => p.id === r.placeId) || {}).name || 'a place';
  const days = Array.isArray(r.days) ? r.days : [];
  return `<details class="sg-rule rt-item" data-id="${esc(r.id || '')}">
    <summary><span class="sg-rn"><b>${esc(r.label || place)}</b><small>${esc(_routineText(r))} · ${esc(place)} · within ${esc(r.radiusM || 500)} m</small></span><span class="sg-rv"><button class="sw sm ${r.enabled !== false ? 'on' : ''}" data-rt-on role="switch" aria-checked="${r.enabled !== false}" aria-label="routine on or off"></button></span></summary>
    <div class="sg-edit rt-edit">
      <label class="sg-f"><span class="sg-fl">Place</span><span class="sg-ctl"><select class="sg-sel rt-place">${_rtPlaceOpts(places, r.placeId)}</select></span></label>
      <label class="sg-f"><span class="sg-fl">Name</span><span class="sg-ctl"><input class="sg-in rt-label" type="text" placeholder="${esc(place)}" value="${esc(r.label || '')}"></span></label>
      <div class="sg-f"><span class="sg-fl">Days</span><span class="sg-ctl rt-days">${_DOW.map((d, i) => `<label class="rt-day"><input type="checkbox" data-day="${i}" ${days.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</span></div>
      <label class="sg-f"><span class="sg-fl">From</span><span class="sg-ctl"><input class="sg-in rt-start" type="time" value="${_minToTime(r.startMin)}"> to <input class="sg-in rt-end" type="time" value="${_minToTime(r.endMin)}"></span></label>
      <label class="sg-f"><span class="sg-fl">Within</span><span class="sg-ctl"><span class="sg-numu"><input class="sg-in rt-radius" type="number" min="50" max="3000" step="50" value="${r.radiusM || 500}"><span class="sg-u">m</span></span></span></label>
      <button class="ds-btn ds-warn" data-rt-remove>Remove</button>
    </div>
  </details>`;
}
async function loadLocationControls() {
  const el = document.getElementById('sg-location');
  if (!el) return;
  if (el.querySelector('.is-dirty')) return;
  const g = p => Promise.resolve(p).then(x => x, () => null);
  const [sig, sc, st, out, rt] = await Promise.all([
    g(db.collection('signals').doc(LOCATION_SIGNAL).get()), g(db.collection('scripts').doc(LOCATION_SCRIPT).get()),
    g(db.collection('settings').doc('location').get()), g(_sigRef('location').get()), g(fns.httpsCallable('getRoutineConfig')()),
  ]);
  _locLast = {
    on: !sig || !sig.exists || (sig.data().status || 'active') === 'active',
    cfg: (sc && sc.exists && sc.data().config) || {},
    sw: (st && st.exists && st.data()) || {},
    dev: (_sigVal(out) || {}).device || null,
    routines: (rt && rt.data && rt.data.routines) || [], places: (rt && rt.data && rt.data.places) || [],
  };
  _routinePlaces = _locLast.places;
  _routineOriginalIds = _locLast.routines.map(r => r.id);
  _renderLocation();
}
function _renderLocation() {
  const el = document.getElementById('sg-location');
  if (!el || !_locLast) return;
  const { on, cfg, sw, dev, routines, places } = _locLast;
  const where = dev ? [dev.atHome ? 'Home' : dev.distMeters != null ? `${dev.distMeters >= 1000 ? (dev.distMeters / 1000).toFixed(1) + ' km' : dev.distMeters + ' m'} from home` : null,
    dev.movementState === 'moving' ? 'moving' : 'still'].filter(Boolean).join(' · ') : 'No position yet';
  const lastFix = dev && (dev.updatedAt || dev.lastWaypointAt) ? `last fix ${_ageStr(dev.updatedAt || dev.lastWaypointAt)}` : '';
  const swRow = ([k, title, sub]) => `<div class="sg-sw"><span><b>${esc(title)}</b><small>${esc(sub)}</small></span><button class="sw ${sw[k] !== false ? 'on' : ''}" data-loc-switch="${k}" role="switch" aria-checked="${sw[k] !== false}" aria-label="${esc(title)}"></button></div>`;
  const param = ([k, label, unit, , dflt]) => {
    const v = k in cfg ? cfg[k] : (dflt ?? null);
    if (v == null) return '';
    const shown = unit === 'dur' ? _durText(v) : `${_sgFmt(v)} ${unit}`;
    const input = unit === 'dur' ? _durInput(v, `data-loccfg="${k}"`) : `<span class="sg-numu"><input class="sg-in" type="number" step="any" data-loccfg="${k}" value="${esc(v)}"><span class="sg-u">${esc(unit)}</span></span>`;
    return `<details class="sg-rule sg-set"><summary><span class="sg-rn"><b>${esc(label)}</b></span><span class="sg-rv"><span class="sg-val sm">${esc(shown)}</span></span></summary><div class="sg-edit"><label class="sg-f"><span class="sg-fl">${esc(label)}</span><span class="sg-ctl">${input}</span></label></div></details>`;
  };
  const main = _LOC_PARAMS.filter(p => p[3]).map(param).join(''), fine = _LOC_PARAMS.filter(p => !p[3]).map(param).join('');
  const capture = `<article class="fcard dtile sg-tile${on ? '' : ' off'}" style="--c:var(--cyan)" data-save="locparams">
    <div class="c-label"><span class="c-kind">Location</span><span class="c-when">${esc(lastFix)}</span></div>
    <div class="sg-head"><h3>Location capture</h3><button class="sw ${on ? 'on' : ''}" data-loc-capture role="switch" aria-checked="${on}" aria-label="Location capture on or off"></button></div>
    <div class="sg-cad"><span>${esc(on ? where : 'Off: nothing new is recorded')}</span></div>
    <div class="dt-sub">What location feeds</div>
    <div class="sg-sws">${_LOC_SWITCHES.map(swRow).join('')}</div>
    <div class="dt-sub">Stops</div>
    <div class="sg-rules">${main}${fine ? `<details class="sg-more"><summary>Fine-tuning</summary>${fine}</details>` : ''}</div>
    <div class="sg-save"><span>Unsaved changes</span><button class="ds-btn" data-sg-cancel>Cancel</button><button class="btn btn-sm btn-primary" data-sg-save>Save</button></div>
  </article>`;
  const routinesTile = `<article class="fcard dtile sg-tile" style="--c:var(--cyan)" data-save="routines">
    <div class="c-label"><span class="c-kind">Routine places</span><span class="c-when">${routines.length ? `${routines.filter(r => r.enabled !== false).length} on` : ''}</span></div>
    <p class="sg-desc">Where you usually are at a time, like weekdays 3pm at school. A match names a stop even when you park somewhere odd.</p>
    ${places.length ? `<div class="sg-rules rt-list">${routines.map(r => _rtRowHtml(r, places)).join('') || '<p class="dt-empty" data-empty>No routines yet.</p>'}</div>
      <button class="ds-btn" data-rt-add>+ Add a routine</button>` : '<p class="dt-empty">Confirm a place first: a routine points at one of your confirmed places.</p>'}
    <div class="sg-save"><span>Unsaved changes</span><button class="ds-btn" data-sg-cancel>Cancel</button><button class="btn btn-sm btn-primary" data-sg-save>Save</button></div>
  </article>`;
  el.innerHTML = capture + routinesTile;
}

// ── Feeds and Rupert's own settings ──
const _FEED_NAME = { 'noaa-kp': 'Geomagnetic Kp (NOAA)', 'noaa-bz': 'Magnetic field Bz (NOAA)', 'solar-wind': 'Solar wind (NOAA)', 'noaa-xray': 'Solar X-ray (NOAA)', openweather: 'Weather (OpenWeather)', prusa: 'Printer (Prusa)', github: 'GitHub' };
let _sysLast = null;
async function loadSignalsSystem() {
  const el = document.getElementById('sg-system');
  if (!el) return;
  const g = p => Promise.resolve(p).then(x => x, () => null);
  const [ad, tick, brief] = await Promise.all([
    g(fns.httpsCallable('getAdapterConfig')({ adapterIds: ADAPTER_IDS })),
    g(db.collection('tick_config').doc('singleton').get()), g(db.collection('settings').doc('briefPipeline').get()),
  ]);
  const ov = (ad && ad.data && ad.data.pollIntervalMinutes) || {};
  const td = (tick && tick.exists && tick.data()) || {}, bd = (brief && brief.exists && brief.data()) || {};
  _sysLast = { feeds: ADAPTER_IDS.map(id => ({ id, min: ov[id] ?? adapterDefaultInterval(id) })), maxItems: td.maxItemsPerTick ?? 10,
    cap: typeof bd.investigatorDailyCapUsd === 'number' ? bd.investigatorDailyCapUsd : 1, capDefault: !(brief && brief.exists) };
  _renderSignalsSystem();
  loadSettingsAiTraining();
}
function _renderSignalsSystem() {
  const el = document.getElementById('sg-system');
  if (!el || !_sysLast) return;
  const { feeds, maxItems, cap, capDefault } = _sysLast;
  const feedRows = feeds.map(f => `<details class="sg-rule sg-set" data-feed="${esc(f.id)}"><summary><span class="sg-rn"><b>${esc(_FEED_NAME[f.id] || f.id)}</b></span><span class="sg-rv"><span class="sg-val sm">every ${esc(_durText(f.min))}</span></span></summary><div class="sg-edit"><label class="sg-f"><span class="sg-fl">Check every</span><span class="sg-ctl">${_durInput(f.min, 'data-feed-int')}</span></label></div></details>`).join('');
  el.innerHTML = `<article class="fcard dtile sg-tile" style="--c:var(--blue)" data-save="feeds">
      <div class="c-label"><span class="c-kind">Data feeds</span></div>
      <p class="sg-desc">How often each outside source is checked.</p>
      <div class="sg-rules">${feedRows}</div>
      <div class="sg-save"><span>Unsaved changes</span><button class="ds-btn" data-sg-cancel>Cancel</button><button class="btn btn-sm btn-primary" data-sg-save>Save</button></div>
    </article>
    <article class="fcard dtile sg-tile" style="--c:var(--accent)" data-save="rupert">
      <div class="c-label"><span class="c-kind">Rupert</span></div>
      <div class="sg-rules">
        <details class="sg-rule sg-set"><summary><span class="sg-rn"><b>Brain tick</b><small>items he works through each tick</small></span><span class="sg-rv"><span class="sg-val sm">up to ${esc(maxItems)}</span></span></summary>
          <div class="sg-edit"><label class="sg-f"><span class="sg-fl">Up to</span><span class="sg-ctl"><span class="sg-numu"><input class="sg-in" type="number" min="1" max="50" data-tick-max value="${esc(maxItems)}"><span class="sg-u">items</span></span></span></label></div></details>
        <details class="sg-rule sg-set"><summary><span class="sg-rn"><b>Morning brief research</b><small>most the brief may spend a day digging into leads${capDefault ? ' (default)' : ''}</small></span><span class="sg-rv"><span class="sg-val sm">$${esc(cap.toFixed(2))}</span></span></summary>
          <div class="sg-edit"><label class="sg-f"><span class="sg-fl">Up to</span><span class="sg-ctl"><span class="sg-numu"><span class="sg-u">$</span><input class="sg-in" type="number" min="0" max="20" step="0.25" data-brief-cap value="${esc(cap)}"><span class="sg-u">a day</span></span></span></label></div></details>
      </div>
      <div class="sg-save"><span>Unsaved changes</span><button class="ds-btn" data-sg-cancel>Cancel</button><button class="btn btn-sm btn-primary" data-sg-save>Save</button></div>
    </article>
    <article class="fcard dtile" style="--c:var(--subtle)">
      <div class="c-label"><span class="c-kind">Tools</span></div>
      <div class="sg-tool"><span><b>Professional narrative</b><small>Reads up to 50 of your sent emails for PM's drafting context (about $1–3).</small><small id="narrative-extract-status"></small></span><button id="btn-narrative-extract" class="ds-btn">Extract</button></div>
      <div class="sg-tool"><span><b>News novelty scorer</b><small>Scores a sample article so its lens surface gets events.</small><small id="news-novelty-status"></small></span><button id="btn-news-novelty-smoke" class="ds-btn">Run</button></div>
    </article>`;
}

// ── Analysis library: Rupert's proposals wait for you; approved scripts and what they last found ──
const _AN_SCHED = [['wake', 'Before the brief'], ['weekly', 'Weekly'], ['manual', 'When I run it']];
async function loadSettingsAnalysis() {
  const el = document.getElementById('settings-analysis');
  if (!el) return;
  let lib;
  try { lib = (await fns.httpsCallable('getAnalysisLibrary')({})).data; }
  catch (e) { el.innerHTML = `<p class="empty-state">Unavailable: ${esc(e.message || '')}</p>`; return; }
  const who = p => /rupert/i.test(String(p || '')) ? 'Rupert' : (p || 'someone');

  const pending = (lib.proposed || []).map(p => `<div class="an-card"><div class="an-h"><b>${esc(p.title)}</b><span class="ds-s">${esc(p.state === 'running' ? 'being built' : 'in Later')}</span></div>
      ${p.question ? `<p>${esc(p.question)}</p>` : ''}</div>`).join('');
  const active = (lib.active || []).map(a => {
    const r = a.result, failed = r && !r.ok;
    return `<div class="an-row${failed ? ' failed' : ''}">
      <div class="an-h"><b>${esc(a.id)}</b><span class="an-pill">${esc((_AN_SCHED.find(s => s[0] === a.schedule) || [0, a.schedule])[1])}</span><span class="ds-s">${failed ? 'failed ' : 'ran '}${esc(r && r.ranAt ? _ageStr(r.ranAt) : 'never')}</span><button class="ds-btn" data-run="${esc(a.id)}">Run now</button></div>
      <p class="an-sum">${esc(r && r.summary ? r.summary : a.description || '')}</p>
    </div>`;
  }).join('');
  el.innerHTML = `<div class="dgrid sg-grid">
    ${pending ? `<article class="fcard dtile" style="--c:var(--amber)"><div class="c-label"><span class="c-kind">Proposed</span><span class="c-when">${(lib.proposed || []).length}</span></div>
      ${pending}</article>` : ''}
    <article class="fcard dtile ${pending ? '' : 'full'}" style="--c:var(--violet)"><div class="c-label"><span class="c-kind">Approved</span><span class="c-when">${(lib.active || []).length}</span></div>
      <p class="sg-desc">Scripts over your signal data. Before-the-brief scripts run right before it, and the brief reads what they find.</p>${active || '<p class="dt-empty">None yet.</p>'}</article>
  </div>`;
  el.onclick = async e => {
    const go = e.target.closest('[data-surface]');
    if (go) return setSurface(go.dataset.surface);
    const sum = e.target.closest('.an-sum');
    if (sum) { sum.classList.toggle('open'); return; }
    const run = e.target.closest('[data-run]');
    if (run) {
      run.disabled = true; run.textContent = 'Running…';
      try { await fns.httpsCallable('runAnalysisNow', { timeout: 300000 })({ id: run.dataset.run }); } catch (err) { showToast('Error: ' + err.message, true); }
      return loadSettingsAnalysis();
    }
  };
}

// ── Skills: every SKILL.md in the skills bucket and when chat uses it (settings/skills; chat: skill_settings) ──
const _SK_MODES = [['always', 'Every reply'], ['drafting', 'When drafting'], __REPORT_MODE__, ['off', 'Off']];
async function loadSettingsSkills() {
  const el = document.getElementById('settings-skills');
  if (!el) return;
  let st;
  try { st = (await fns.httpsCallable('getSkills')({})).data; }
  catch (e) { el.innerHTML = `<p class="empty-state">Unavailable: ${esc(e.message || '')}</p>`; return; }
  const skills = st.skills || [];
  const inUse = _SK_MODES.filter(([m]) => m !== 'off').map(([m, l]) => {
    const names = skills.filter(k => k.mode === m).map(k => esc(k.name));
    return `<div class="sk-use"><span class="ds-s">${l}</span><span>${names.length ? names.join(', ') : '<span class="ds-s">none</span>'}</span></div>`;
  }).join('');
  const rows = skills.map(k => `<div class="an-row" data-skill="${esc(k.id)}">
      <div class="an-h"><b>${esc(k.name)}</b><span class="ds-s">${esc(k.id)}${k.isDefault ? ' · default' : ''}</span></div>
      ${k.description ? `<p>${esc(k.description)}</p>` : ''}
      <div class="an-run"><span class="an-seg" role="radiogroup">${_SK_MODES.map(([m, l]) => `<button class="${k.mode === m ? 'on' : ''}" data-skmode="${m}" role="radio" aria-checked="${k.mode === m}">${l}</button>`).join('')}</span></div>
    </div>`).join('');
  el.innerHTML = `<div class="dgrid sg-grid">
    <article class="fcard dtile" style="--c:var(--accent)"><div class="c-label"><span class="c-kind">In use</span></div>
      <p class="sg-desc">Every reply: in Rupert's instructions on every chat turn. When drafting: loaded when you ask him to draft something.</p>${inUse}</article>
    <article class="fcard dtile" style="--c:var(--violet)"><div class="c-label"><span class="c-kind">All skills</span><span class="c-when">${skills.length}</span></div>${rows || '<p class="dt-empty">None in the bucket.</p>'}</article>
  </div>`;
  el.onclick = async e => {
    const b = e.target.closest('[data-skmode]');
    if (!b || b.classList.contains('on')) return;
    const row = b.closest('[data-skill]');
    row.querySelectorAll('[data-skmode]').forEach(x => { x.disabled = true; });
    try { await fns.httpsCallable('updateSkillMode')({ skill: row.dataset.skill, mode: b.dataset.skmode }); showToast('Saved'); }
    catch (err) { showToast('Error: ' + err.message, true); }
    loadSettingsSkills();
  };
}

function adapterDefaultInterval(id) {
  return id === 'openweather' ? 15 : 2;
}

// ── one listener for the whole page: dirty tracking, Save / Cancel per tile, the switches ──
function _wireSignalsPage() {
  const root = document.querySelector('#s-signals .page');
  if (!root || root.dataset.sgWired) return;
  root.dataset.sgWired = '1';
  const mark = e => {
    const t = e.target.closest('.sg-tile'); if (!t || !e.target.closest('.sg-edit')) return;
    t.classList.add('is-dirty');
    if (e.target.dataset.cfg === 'wakeSource') t.querySelectorAll('[data-wake-set]').forEach(row => {
      if (row.dataset.wakeSet === 'wakeSource') return;
      row.hidden = !(_WAKE_USES[e.target.value] || []).includes(row.dataset.wakeSet);
      if (!row.hidden) row.open = true;
    });
  };
  root.addEventListener('input', mark);
  root.addEventListener('change', mark);
  root.addEventListener('click', async e => {
    const tile = e.target.closest('.sg-tile');
    if (!tile) return;
    const t = e.target;
    if (t.closest('[data-toggle]')) { e.preventDefault(); return _sgToggle(tile, t.closest('[data-toggle]')); }
    if (t.closest('[data-loc-capture]')) { e.preventDefault(); return _locCapture(t.closest('[data-loc-capture]')); }
    if (t.closest('[data-loc-switch]')) { e.preventDefault(); return _locSwitch(t.closest('[data-loc-switch]')); }
    if (t.closest('[data-rt-on]')) { e.preventDefault(); const b = t.closest('[data-rt-on]'); b.classList.toggle('on'); b.setAttribute('aria-checked', String(b.classList.contains('on'))); tile.classList.add('is-dirty'); return; }
    if (t.closest('[data-rt-remove]')) { t.closest('.rt-item').remove(); tile.classList.add('is-dirty'); return; }
    if (t.closest('[data-rt-add]')) { _rtAdd(tile); return; }
    if (t.closest('[data-sg-cancel]')) {
      tile.classList.remove('is-dirty');
      const s = tile.dataset.save;
      if (s === 'locparams' || s === 'routines') _renderLocation(); else if (s === 'feeds' || s === 'rupert') { _renderSignalsSystem(); loadSettingsAiTraining(); } else _renderSignalTiles();
      return;
    }
    const save = t.closest('[data-sg-save]');
    if (save) {
      save.disabled = true;
      try {
        const s = tile.dataset.save;
        if (s === 'locparams') await _locSaveParams(tile);
        else if (s === 'routines') await _rtSave(tile);
        else if (s === 'feeds') await _feedsSave(tile);
        else if (s === 'rupert') await _rupertSave(tile);
        else await _sgSave(tile);
        tile.classList.remove('is-dirty');
        showToast('Saved');
        if (s === 'locparams' || s === 'routines') loadLocationControls(); else if (s === 'feeds' || s === 'rupert') loadSignalsSystem(); else renderSignalsSgl({ quiet: true });
      } catch (err) { showToast('Error: ' + err.message, true); }
      finally { save.disabled = false; }
    }
  });
}

async function _locCapture(btn) {
  const on = !btn.classList.contains('on');
  btn.classList.toggle('on', on); btn.setAttribute('aria-checked', String(on)); btn.disabled = true;
  try { await fns.httpsCallable('updateSignalConfig')({ signalId: LOCATION_SIGNAL, updates: { status: on ? 'active' : 'paused' } }); _locLast.on = on; _renderLocation(); showToast(on ? 'Location capture on' : 'Location capture off'); }
  catch (e) { btn.classList.toggle('on', !on); btn.setAttribute('aria-checked', String(!on)); showToast('Error: ' + e.message, true); }
  finally { btn.disabled = false; }
}
async function _locSwitch(btn) {
  const k = btn.dataset.locSwitch, on = !btn.classList.contains('on');
  btn.classList.toggle('on', on); btn.setAttribute('aria-checked', String(on)); btn.disabled = true;
  try { const res = await fns.httpsCallable('updateLocationSettings')({ patch: { [k]: on } }); _locLast.sw = res.data || { ..._locLast.sw, [k]: on }; showToast('Saved'); }
  catch (e) { btn.classList.toggle('on', !on); btn.setAttribute('aria-checked', String(!on)); showToast('Error: ' + e.message, true); }
  finally { btn.disabled = false; }
}
async function _locSaveParams(tile) {
  const edits = {};
  tile.querySelectorAll('[data-loccfg]').forEach(el => { const v = el.classList.contains('sg-dur') ? _durRead(el) : parseFloat(el.value); if (v != null && !Number.isNaN(v)) edits[el.dataset.loccfg] = v; });
  const snap = await db.collection('scripts').doc(LOCATION_SCRIPT).get();
  const data = snap.exists ? snap.data() : {};
  // updateScriptConfig writes config whole: merge onto what is stored
  await fns.httpsCallable('updateScriptConfig')({ scriptId: LOCATION_SCRIPT, updates: { config: { ...(data.config || {}), ...edits } } });
}
function _rtAdd(tile) {
  const list = tile.querySelector('.rt-list');
  const empty = list.querySelector('[data-empty]'); if (empty) empty.remove();
  list.insertAdjacentHTML('beforeend', _rtRowHtml({ days: [1, 2, 3, 4, 5], startMin: 900, endMin: 930, radiusM: 500, enabled: true, placeId: (_locLast.places[0] || {}).id }, _locLast.places));
  list.lastElementChild.open = true;
  tile.classList.add('is-dirty');
}
async function _rtSave(tile) {
  const rows = [...tile.querySelectorAll('.rt-item')];
  const upserts = rows.map(row => ({
    id: row.dataset.id || undefined,
    placeId: row.querySelector('.rt-place').value,
    label: row.querySelector('.rt-label').value.trim(),
    days: [...row.querySelectorAll('[data-day]')].filter(c => c.checked).map(c => parseInt(c.dataset.day, 10)),
    startMin: _timeToMin(row.querySelector('.rt-start').value),
    endMin: _timeToMin(row.querySelector('.rt-end').value),
    radiusM: parseInt(row.querySelector('.rt-radius').value, 10) || 500,
    enabled: row.querySelector('[data-rt-on]').classList.contains('on'),
  }));
  const present = new Set(rows.map(r => r.dataset.id).filter(Boolean));
  await fns.httpsCallable('updateRoutinePlaces')({ upserts, deletes: _routineOriginalIds.filter(id => !present.has(id)) });
}
async function _feedsSave(tile) {
  const changed = [...tile.querySelectorAll('[data-feed]')].map(row => ({ id: row.dataset.feed, min: _durRead(row.querySelector('[data-feed-int]')) }))
    .filter(f => f.min != null && f.min > 0 && f.min !== (_sysLast.feeds.find(x => x.id === f.id) || {}).min);
  for (const f of changed) await fns.httpsCallable('updateAdapterConfig')({ adapterId: f.id, pollIntervalMinutes: f.min });
}
async function _rupertSave(tile) {
  const max = parseInt(tile.querySelector('[data-tick-max]').value, 10), cap = Number(tile.querySelector('[data-brief-cap]').value);
  if (max !== _sysLast.maxItems) await fns.httpsCallable('updateTickConfig')({ maxItemsPerTick: max });
  if (cap !== _sysLast.cap) {
    if (!Number.isFinite(cap) || cap < 0 || cap > 20) throw new Error('the brief cap must be between $0 and $20');
    await db.collection('settings').doc('briefPipeline').set({ investigatorDailyCapUsd: Math.round(cap * 100) / 100, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), updatedBy: 'pwa' }, { merge: true });
  }
}

// ─── Toast ────────────────────────────────────────────────────────────────────

let _toastTimer;
function showToast(msg = 'Saved', isError = false) {
  const el = document.getElementById('save-toast');
  if (!el) return;
  el.textContent = msg;
  el.className   = `toast${isError ? ' toast-error' : ''}`;
  el.hidden      = false;
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { el.hidden = true; }, 2500);
}
window.showToast = showToast;   // chat.js (its own module) says what a tap did

// ─── Helpers ──────────────────────────────────────────────────────────────────
// TODO: esc() and fmtTs() duplicate exports from modules/utils.js. app.js is
// not currently an ES module (it uses global firebase directly), so it cannot
// import from utils.js. If app.js is ever converted to a module, replace these
// with imports of `esc` and `fmtTimestamp` from './modules/utils.js'.

function esc(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTs(ts) {
  let d;
  if (ts?.toDate)       d = ts.toDate();
  else if (ts?.seconds) d = new Date(ts.seconds * 1000);
  else                  d = new Date(ts);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}
