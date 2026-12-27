//
// One dot for the whole swarm in a "health" pill; tapping it pushes down a small card with one dot per part of the
// swarm (Life, PR, PM, Otto, Home, Exchange, Lens), a way to the Swarm health page, and the chat icon. Dots and names only:
// no status words. It replaced the pinned swarm strip on Home.
//
// Pure: each function takes the workload signal's `agents` map (every agent's newest status, the same read the Swarm
// health page uses) and returns data or HTML. Nothing here touches the page, so functions/test/health-pill.test.ts
// loads it without a browser. The wiring is in app.js (_paintHealth).

export function esc(s) { return s == null ? '' : String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

/**
 * An agent is silent (red) once its newest status is older than twice its own reporting period, and never sooner than
 * this: the Swarm health page's rule (modules/swarm.js agentState), so the dot and the page agree.
 */
export const SILENT_MIN = 30;
const periodMin = (snap) => {
  const p = (Date.parse(snap.periodEnd || '') - Date.parse(snap.periodStart || '')) / 60000;
  return Number.isFinite(p) && p > 0 ? p : 15;
};

const worstOf = (statuses) => statuses.includes('red') ? 'red' : statuses.includes('yellow') ? 'amber' : statuses.length && statuses.every(s => s === 'green') ? 'green' : 'grey';

/** One agent's tone from its newest status: silent → red; else its worst component; else its own health. Pure. */
export function agentTone(snap, nowMs) {
  if (!snap) return { tone: 'grey', why: 'no reports' };
  const last = Date.parse(snap.generatedAt || snap.periodEnd || '');
  if (isNaN(last)) return { tone: 'grey', why: 'no report time' };
  const min = Math.round((nowMs - last) / 60000);
  if (min > Math.max(SILENT_MIN, 2 * periodMin(snap))) return { tone: 'red', why: `silent ${min} min`, silent: true };
  const comps = Array.isArray(snap.components) ? snap.components.filter(Boolean) : [];
  if (comps.length) {
    const bad = comps.filter(c => c.status !== 'green');
    return { tone: worstOf(comps.map(c => c.status)), why: bad.length ? bad.map(c => `${c.id} ${c.status}: ${c.detail || ''}`).join('\n') : `${comps.length} components green` };
  }
  const h = snap.health;
  return { tone: h === 'green' ? 'green' : h === 'yellow' ? 'amber' : h === 'red' ? 'red' : 'grey', why: snap.healthReason || '' };
}

/** A part of the swarm Life reports on as its own components (the exchange, the lens): their worst. Pure. */
function partTone(agentsMap, nowMs, match) {
  const life = (agentsMap || {}).rupert_life || null;
  const comps = (Array.isArray(life && life.components) ? life.components : []).filter(c => c && match(c.id));
  if (!comps.length) return { tone: 'grey', why: 'no reports' };
  if (agentTone(life, nowMs).silent) return { tone: 'grey', why: 'Life is silent, so no fresh check' };
  return { tone: worstOf(comps.map(c => c.status)), why: comps.map(c => `${c.id} ${c.status}: ${c.detail || ''}`).join('\n') };
}

const toneWhy = ({ tone, why }) => ({ tone, why });

/** The Exchange: how Life finds it, and its own report of its scheduled jobs. Pure. */
function exchangeTone(agentsMap, nowMs) {
  const seen = partTone(agentsMap, nowMs, id => id === 'exchange');
  if (!(agentsMap || {}).swarm_exchange) return seen;
  const own = agentTone(agentsMap.swarm_exchange, nowMs), rank = ['red', 'amber', 'grey', 'green'];
  return rank.indexOf(own.tone) < rank.indexOf(seen.tone) ? own : seen;
}

/** An agent who has never reported in isn't part of this swarm. Before Life's own first report, nothing is known of any. Pure. */
export const inSwarm = (agentsMap, id) => !(agentsMap || {}).rupert_life || !!agentsMap[id];

/** Life checks the Exchange whenever there is one, so a report without that check means there is none. Pure. */
export const hasExchange = (agentsMap) => {
  const { rupert_life: life, swarm_exchange: own } = agentsMap || {};
  return !life || !!own || !!life.exchange || (Array.isArray(life.components) && life.components.some(c => c && c.id === 'exchange'));
};

/** Life checks Claude himself only when he calls him directly, and then there is no lens. Pure. */
export const hasLens = (agentsMap) => {
  const { rupert_life: life } = agentsMap || {};
  return !(life && Array.isArray(life.components) && life.components.some(c => c && c.id === 'claude'));
};

export function healthDots(agentsMap, nowMs = Date.now()) {
  const a = agentsMap || {};
  const here = { PR: 'rupert_pr', PM: 'rupert_pm', Otto: 'rupert_otto', Home: 'rupert_home' };
  return [
    { name: 'Life', anchor: 'sw-rupert_life', ...toneWhy(agentTone(a.rupert_life, nowMs)) },
    { name: 'PR', anchor: 'sw-rupert_pr', ...toneWhy(agentTone(a.rupert_pr, nowMs)) },
    { name: 'PM', anchor: 'sw-rupert_pm', ...toneWhy(agentTone(a.rupert_pm, nowMs)) },
    { name: 'Otto', anchor: 'sw-rupert_otto', ...toneWhy(agentTone(a.rupert_otto, nowMs)) },
    { name: 'Home', anchor: 'sw-rupert_home', ...toneWhy(agentTone(a.rupert_home, nowMs)) },
    { name: 'Exchange', anchor: 'sw-exchange', ...toneWhy(exchangeTone(a, nowMs)) },
    hasLens(a) ? { name: 'Lens', anchor: 'sw-lens', ...partTone(a, nowMs, id => /^lens/.test(id)) }
      : { name: 'Claude', anchor: 'sw-rupert_life', ...partTone(a, nowMs, id => id === 'claude') },
  ].filter(d => (d.name === 'Exchange' ? hasExchange(a) : !here[d.name] || inSwarm(a, here[d.name])));
}

/**
 * The pill's one dot: red if any part is red, orange if any is orange or can't be read, else green. Before the first
 * read (no agents map yet) it is grey. Pure.
 */
export function overallTone(dots) {
  const tones = (dots || []).map(d => d.tone);
  if (!tones.length) return 'grey';
  return tones.includes('red') ? 'red' : tones.some(t => t !== 'green') ? 'amber' : 'green';
}

/** The pushed-down card: one dot per part (each opens its section), the page, and the chat control (`chat`, HTML). Pure. */
export function renderHealthPull(dots, chat = '') {
  const items = dots.map(d => `<button class="hp-part" data-swarm-at="${esc(d.anchor)}" title="${esc(d.why ? `${d.name}\n${d.why}` : d.name)}"><span class="hp-dot hp-${esc(d.tone)}"></span><span>${esc(d.name)}</span></button>`).join('');
  return `<div class="hp-parts" role="group" aria-label="Each part of the swarm">${items}</div>
    <div class="hp-acts"><button class="hp-page" data-swarm-at="">Swarm health page ›</button>${chat}</div>`;
}
