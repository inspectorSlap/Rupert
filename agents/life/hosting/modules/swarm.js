// ─── Swarm Health — every swarm element, one page (2026-10-16) ───────────────────────────────
//

// (Rupert Life, RupertPM) reports per-component health in its status summary — connections,
// credentials, services — through the workload signal (One Door). This page shows, per agent: when it

// 10-16: digests never set red), every component with its detail, what PM did on its own (its recent
// auto-actions, when PM sends them), and the outage incidents (open + recent) from swarmIncidents.
// Outages push (down + back); this page is where the whole picture lives.

import { hasExchange, hasLens, inSwarm } from './health-pill.js';

let _db = null;

const AGENTS = [
  { id: 'rupert_life', name: 'Rupert Life', role: 'director: brain, brief, signals, lens' },
  { id: 'rupert_pm', name: 'RupertPM', role: 'work: email → ClickUp, drafts, scheduling' },
  { id: 'rupert_pr', name: 'RupertPR', role: 'public: chat, leads, architecture page' },

  { id: 'rupert_otto', name: 'Otto', role: 'the kiosk agent: calendar, riddles, skins' },
  // RupertHome (2026-12-13): whatever parts he reports are drawn as they come, so the Pi and the tablets need nothing here.
  { id: 'rupert_home', name: 'RupertHome', role: 'the household: weather to the house; the Pi and its tablets as they come' },
];
const CAT_ORDER = ['connection', 'credential', 'service'];
const CAT_LABEL = { connection: 'Connections', credential: 'Credentials', service: 'Services' };
const COLOR = { green: 'var(--green)', yellow: 'var(--amber)', red: 'var(--red)', unknown: 'var(--subtle)' };

function esc(s) { return s == null ? '' : String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function ago(iso) {
  const t = Date.parse(iso || ''); if (!Number.isFinite(t)) return '—';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
}
const partName = id => String(id).replace(/^(feed|job):/, '');
const isJob = c => String(c.id).startsWith('job:');
function tsIso(v) { return v && v.toDate ? v.toDate().toISOString() : (typeof v === 'string' ? v : null); }
const dot = st => `<span class="sw-dot" style="background:${COLOR[st] || COLOR.unknown}"></span>`;

/** Agent colour = worst component, or red when it has stopped reporting (2× its own period, ≥30 min). */
function agentState(snap) {
  if (!snap) return { status: 'unknown', note: 'no status report yet' };
  const last = Date.parse(snap.generatedAt || snap.periodEnd || '');
  const period = snap.periodStart && snap.periodEnd ? (Date.parse(snap.periodEnd) - Date.parse(snap.periodStart)) / 60000 : 15;
  const silentMin = Number.isFinite(last) ? (Date.now() - last) / 60000 : Infinity;
  if (silentMin > Math.max(30, 2 * period)) return { status: 'red', note: `stopped reporting — last status ${ago(snap.generatedAt || snap.periodEnd)}` };
  const comps = Array.isArray(snap.components) ? snap.components : [];
  const bad = comps.filter(c => c.status !== 'green');
  const status = bad.some(c => c.status === 'red') ? 'red' : bad.length ? 'yellow' : comps.length ? 'green' : 'unknown';
  return { status, note: bad.length ? `${bad.length} degraded: ${bad.map(c => partName(c.id)).join(', ')}` : comps.length ? `all ${comps.length} components healthy` : 'reports no components' };
}

const ORDER = { red: 0, yellow: 1, green: 2 };
const byStatus = (x, y) => (ORDER[x.status] ?? 3) - (ORDER[y.status] ?? 3);
const compRow = c => `
      <div class="sw-comp sw-${esc(c.status)}">${dot(c.status)}<span class="sw-cid">${esc(partName(c.id))}</span>
        <span class="sw-cdetail">${esc(c.detail)}</span><span class="sw-cat">${esc(ago(c.checkedAt))}</span></div>`;

/** An agent's scheduled jobs: each one that isn't fine, and how many are. The rest open on a tap. */
export function renderJobs(comps, agent) {
  const jobs = comps.filter(isJob).sort(byStatus), ok = jobs.filter(c => c.status === 'green'), bad = jobs.filter(c => c.status !== 'green');
  if (!jobs.length) return '';
  const fine = ok.length ? `<details class="sw-jobs" data-of="${esc(agent)}"><summary>${bad.length ? `The other ${ok.length}` : `All ${ok.length}`} are fine</summary>${ok.map(compRow).join('')}</details>` : '';
  return `<div class="sw-group"><div class="sw-gh">Scheduled jobs</div>${bad.map(compRow).join('')}${fine}</div>`;
}

function renderAgent(a, snap, openIncidents) {
  const st = agentState(snap);
  const comps = Array.isArray(snap && snap.components) ? snap.components : [];
  const groups = CAT_ORDER.map(cat => {
    const rows = comps.filter(c => !isJob(c) && (c.category || 'service') === cat).sort(byStatus);
    if (!rows.length) return '';
    return `<div class="sw-group"><div class="sw-gh">${CAT_LABEL[cat]}</div>${rows.map(compRow).join('')}</div>`;
  }).join('') + renderJobs(comps, a.id);
  const work = snap ? [
    snap.pendingItemsCount ? `${snap.pendingItemsCount} pending` : '',
    snap.recentEscalationCandidates ? `${snap.recentEscalationCandidates} escalation(s)` : '',
  ].filter(Boolean).join(' · ') : '';
  const auto = Array.isArray(snap && snap.recentAutoActions) ? snap.recentAutoActions : [];
  const autoHtml = a.id === 'rupert_pm' ? `<div class="sw-group"><div class="sw-gh">What PM did on its own (last 24h)</div>${auto.length
    ? auto.map(x => `<div class="sw-auto"><span class="sw-atype">${esc(x.type)}</span> ${esc(x.summary)}${x.ticketLink ? ` <a href="${esc(x.ticketLink)}" target="_blank" rel="noopener">ticket</a>` : ''} <span class="sw-cat">${esc(ago(x.at))}</span></div>`).join('')
    : `<div class="sw-empty">${snap && snap.recentAutoActions ? 'Nothing in the last 24h.' : 'Not reported yet.'}</div>`}</div>` : '';
  const inc = openIncidents.filter(i => i.agent === a.id);
  return `<section class="sw-agent" id="sw-${esc(a.id)}">
    <div class="sw-ah">${dot(st.status)}<h3>${esc(a.name)}</h3><span class="sw-role">${esc(a.role)}</span></div>
    <div class="sw-meta">${esc(st.note)} · last report ${esc(ago(snap && (snap.generatedAt || snap.periodEnd)))}${work ? ' · ' + esc(work) : ''}</div>
    ${inc.length ? `<div class="sw-open">${inc.map(i => `🔴 ${esc(partName(i.component))} down since ${esc(ago(i.openedAt))} — ${esc(i.detail)}`).join('<br>')}</div>` : ''}
    ${groups || '<div class="sw-empty">No components reported.</div>'}
    ${autoHtml}
  </section>`;
}

// The exchange/bridge: real up/down from Life's status posts (Life → exchange → Life), 24 h + 7 d.
function renderBridge(x) {
  if (!x) return '<div class="sw-empty">No exchange checks recorded yet (one per Life status, every 15 min).</div>';
  const strip = (x.recent || []).map(r => `<span class="sw-tick sw-tick-${esc(r)}" title="${esc(r)}"></span>`).join('');
  const rt = x.medianRoundTripMs != null ? `${Math.round(x.medianRoundTripMs / 1000)}s` : '—';
  return `<div class="sw-stats">
      <div><b>${x.uptime24h ?? '—'}%</b><span>up · 24h</span></div>
      <div><b>${x.uptime7d ?? '—'}%</b><span>up · 7d</span></div>
      <div><b>${x.coldBoots24h ?? 0}</b><span>cold boots · 24h</span></div>
      <div><b>${x.failures24h ?? 0}</b><span>failures · 24h</span></div>
      <div><b>${rt}</b><span>round trip</span></div>
    </div>
    <div class="sw-strip" aria-label="recent checks, oldest to newest">${strip}</div>
    <div class="sw-meta">${x.checks24h ?? 0} checks today · last ${esc(ago(x.lastCheckAt))}${x.lastFailure ? ` · last failure ${esc(ago(x.lastFailure.at))}: ${esc(x.lastFailure.why)}` : ' · no failures recorded'}</div>`;
}

// The lens beyond up/down — counts only (quality findings stay quiet; the standup surfaces them).
function renderLens(l) {
  if (!l) return '<div class="sw-empty">No lens health reading yet.</div>';
  const sev = l.attention ? Object.entries(l.attention.bySeverity || {}).map(([k, v]) => `${v} ${esc(k)}`).join(' · ') : '—';
  const tiers = l.verdicts ? Object.entries(l.verdicts.tiers || {}).filter(([k]) => k !== 'total').map(([k, v]) => `${v} ${esc(k)}`).join(' · ') : '—';
  return `<div class="sw-comp sw-${l.up ? 'green' : 'red'}">${dot(l.up ? 'green' : 'red')}<span class="sw-cid">heartbeat</span><span class="sw-cdetail">${l.up ? 'up' : 'DOWN'}</span><span class="sw-cat">${esc(ago(l.polledAt))}</span></div>
    <div class="sw-comp">${dot(l.completenessPct == null ? 'unknown' : l.completenessPct < 90 ? 'red' : l.dark ? 'yellow' : 'green')}<span class="sw-cid">ingest</span><span class="sw-cdetail">${l.completenessPct ?? '—'}% persisted (24h) · ${l.persisted ?? 0} stored · ${l.dark ?? 0} dark</span><span class="sw-cat"></span></div>
    <div class="sw-comp">${dot('unknown')}<span class="sw-cid">attention</span><span class="sw-cdetail">${l.attention ? `${l.attention.total} findings (14d), ${l.attention.untriaged} untriaged — ${sev}` : '—'}</span><span class="sw-cat"></span></div>
    <div class="sw-comp">${dot(l.verdicts && l.verdicts.flagged ? 'yellow' : 'unknown')}<span class="sw-cid">verdicts</span><span class="sw-cdetail">${l.verdicts ? `${l.verdicts.events} judged (24h) — ${tiers}; ${l.verdicts.flagged} flagged` : '—'}</span><span class="sw-cat"></span></div>
    <div class="sw-comp">${dot(l.conformance && l.conformance.fail ? 'yellow' : 'unknown')}<span class="sw-cid">conformance</span><span class="sw-cdetail">${l.conformance ? `${l.conformance.pass} pass · ${l.conformance.fail} fail (7d fixtures)` : '—'}</span><span class="sw-cat"></span></div>
    <div class="sw-comp">${dot('unknown')}<span class="sw-cid">contract</span><span class="sw-cdetail">${l.contract ? `${l.contract.surfaces} surfaces · ${l.contract.proposals} proposals` : '—'}</span><span class="sw-cat"></span></div>`;
}

// Agents that report outages but have no section of their own here.
const OTHER_NAMES = { swarm_exchange: 'Exchange' };
function fmtDur(min) {
  if (min == null || !Number.isFinite(+min)) return '?';
  const m = Math.round(+min);
  if (m < 60) return `${m} min`;
  if (m < 1440) { const h = Math.floor(m / 60), r = m % 60; return r ? `${h} h ${r} min` : `${h} h`; }
  const d = Math.floor(m / 1440), h = Math.round((m % 1440) / 60);
  return h ? `${d} d ${h} h` : `${d} d`;
}
function renderIncidents(list) {
  if (!list.length) return '<div class="sw-empty">No outages recorded.</div>';
  return list.map(i => {
    const who = (AGENTS.find(a => a.id === i.agent) || {}).name || OTHER_NAMES[i.agent] || i.agent;
    const state = i.closedAt ? `back after ${fmtDur(i.durationMin)}` : 'OPEN';
    return `<div class="sw-inc ${i.closedAt ? '' : 'sw-inc-open'}">${dot(i.closedAt ? 'green' : 'red')}<span class="sw-cid">${esc(who)} · ${esc(partName(i.component))}</span>
      <span class="sw-cdetail">${esc(i.detail)}</span><span class="sw-cat"><span class="nw">${esc(ago(i.openedAt))}</span> · <span class="nw">${esc(state)}</span></span></div>`;
  }).join('');
}

// ── Loading (2026-11-13): progressive and live ──

// the slowest held up the rest. Now the agents and outages are LIVE listeners (they paint at once from what the

// section still waiting after a few seconds says so by name. Each section's load time goes to the console (`[swarm]`).
const _sw = { agents: null, incidents: null, ds: null, t0: 0, unsubs: [], timers: [] };
const WAIT = (what, ms) => `<div class="sw-empty sw-wait">${ms > 5000 ? `Still waiting on ${esc(what)} (${Math.round(ms / 1000)} s)…` : 'Loading…'}</div>`;
function _swLog(part) { try { console.info(`[swarm] ${part} in ${Math.round(performance.now() - _sw.t0)} ms`); } catch (_) {} }

function _paintSwarm() {
  const el = document.getElementById('swarm-tab-content');
  if (!el) return;
  const waited = performance.now() - _sw.t0;
  const agents = _sw.agents;
  const incidents = _sw.incidents || [];
  const open = incidents.filter(i => !i.closedAt);
  const meta = document.getElementById('swarm-meta');
  const here = agents ? AGENTS.filter(a => inSwarm(agents, a.id)) : AGENTS, absent = AGENTS.filter(a => !here.includes(a));
  if (meta && agents) {
    const states = here.map(a => agentState(agents[a.id]).status);
    const worst = states.includes('red') ? 'red' : states.includes('yellow') ? 'yellow' : states.every(x => x === 'green') ? 'green' : 'unknown';
    meta.innerHTML = `${dot(worst)} ${worst === 'green' ? 'All systems healthy' : worst === 'red' ? 'Outage' : worst === 'yellow' ? 'Degraded' : 'Partial reports'}`;
  }
  const life = (agents && agents.rupert_life) || {};
  const sec = (id, title, role, body) => `<section class="sw-agent"${id ? ` id="${id}"` : ''}><div class="sw-ah"><h3>${title}</h3><span class="sw-role">${role}</span></div>${body}</section>`;
  // A new report redraws the page; a list that was open stays open.
  const opened = [...el.querySelectorAll('.sw-jobs[open]')].map(d => d.dataset.of);
  el.innerHTML =
    (agents ? here.map(a => renderAgent(a, agents[a.id], open)).join('') : sec('', 'Agents', 'each agent and its components', WAIT('the agents’ status', waited))) +
    (!agents || hasExchange(agents) ? sec('sw-exchange', 'Swarm exchange (the bridge)', 'carries every cross-agent message; measured on Life’s real status posts', agents ? renderBridge(life.exchange) + renderJobs((agents.swarm_exchange || {}).components || [], 'swarm_exchange') : WAIT('the agents’ status', waited)) : '') +
    (!agents || hasLens(agents) ? sec('sw-lens', 'Holonograph lens', 'observes every LLM call; quality numbers here never page', agents ? renderLens(life.lens) : WAIT('the agents’ status', waited)) : '') +
    sec('sw-outages', 'Outages', 'pushed when a component goes down and when it’s back', _sw.incidents ? renderIncidents(incidents) : WAIT('the outage log', waited)) +
    (absent.length ? `<div class="sw-empty">Not part of this swarm so far: ${esc(absent.map(a => a.name).join(', '))}. An agent shows here once he has reported in.</div>` : '');
  el.querySelectorAll('.sw-jobs').forEach(d => { d.open = opened.includes(d.dataset.of); });
}

export async function loadSwarmTab(db) {
  _db = db;
  _sw.unsubs.forEach(u => { try { u(); } catch (_) {} });
  _sw.timers.forEach(clearTimeout);
  Object.assign(_sw, { agents: null, incidents: null, ds: null, t0: performance.now(), unsubs: [], timers: [] });
  _paintSwarm();
  // Repaint while anything is still outstanding, so a slow part names itself.
  _sw.timers = [6000, 15000, 30000].map(ms => setTimeout(() => { if (!_sw.agents || !_sw.incidents || _sw.ds === undefined) _paintSwarm(); }, ms));
  _sw.unsubs.push(
    _db.collection('signalOutputs').doc('workload').onSnapshot(snap => {
      if (!_sw.agents) _swLog('agents');
      _sw.agents = (snap.exists && snap.get('current.value.agents')) || {};
      _paintSwarm();
    }, e => { console.warn('[swarm] agents', e); _sw.agents = {}; _paintSwarm(); }),
    _db.collection('swarmIncidents').orderBy('openedAt', 'desc').limit(20).onSnapshot(snap => {
      if (!_sw.incidents) _swLog('outages');
      _sw.incidents = snap.docs.map(d => { const x = d.data(); return { ...x, openedAt: tsIso(x.openedAt), closedAt: tsIso(x.closedAt) }; });
      _paintSwarm();
    }, e => { console.warn('[swarm] outages', e); _sw.incidents = []; _paintSwarm(); }),
  );
}
