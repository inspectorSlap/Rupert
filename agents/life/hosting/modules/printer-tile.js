//
// Says what is printing now and how long is left, then what came off the printer this week: each file once, with how
// many times it ran, how long it took in all, and when it last finished. A file's own name is shown whole and wraps;
// the slicer's settings on its end (nozzle, layer, material, printer, estimate) are read off it, and the material is
// kept in words. Pure: takes the printer signal, returns HTML (functions/test/printer-tile.test.ts).

import { esc } from './utils.js';

const WEEK = 7 * 864e5;
/** PrusaSlicer's own ending: `_0.4n_0.2mm_PETG_COREONE_7h25m`, any part after the layer height. */
const SLICED = /_\d+(?:\.\d+)?n_\d+(?:\.\d+)?mm_([^_]+)_[^_]+(?:_(?:\d+d)?(?:\d+h)?(?:\d+m)?)?$/;

export function printName(fileName) {
  const raw = String(fileName || '').replace(/\.(bgcode|gcode)$/i, '');
  const m = SLICED.exec(raw);
  return { name: (m ? raw.slice(0, m.index) : raw).replace(/_/g, ' ').trim() || 'A print with no name', material: m ? m[1] : null };
}

/** Minutes as he reads them: 33m, 7h 39m. Pure. */
export const span = (mins) => { const m = Math.round(mins); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`; };

/** This week's prints, each file once, the one that finished last first. Pure. */
export function weekOf(prints, nowMs) {
  const files = new Map();
  for (const p of prints || []) {
    const at = Date.parse(p.endAt);
    if (!(nowMs - at <= WEEK)) continue;
    const f = files.get(p.fileName) || { ...printName(p.fileName), times: 0, secs: 0, lastAt: 0 };
    f.times += 1; f.secs += p.durationSecs || 0; f.lastAt = Math.max(f.lastAt, at);
    files.set(p.fileName, f);
  }
  return [...files.values()].sort((a, b) => b.lastAt - a.lastAt);
}

const STATES = { FINISHED: 'Not printing', IDLE: 'Not printing', READY: 'Not printing', OPERATIONAL: 'Not printing', STOPPED: 'Stopped', PAUSED: 'Paused', ATTENTION: 'Needs you at the printer', ERROR: 'Printer error', OFFLINE: 'Offline', BUSY: 'Busy', PRINTING: 'Printing' };

/** The tile's body from the printer signal. `when(ms)` writes a finish time as the page does. Pure. */
export function printerBody(pt, { nowMs, when }) {
  const s = String(pt.printerState || '').toUpperCase();
  const state = STATES[s] || (pt.printerState ? String(pt.printerState) : 'No word from the printer');
  const job = pt.currentJob && pt.currentJob.fileName && !/^(FINISHED|STOPPED|IDLE|READY|OPERATIONAL)$/.test(s) ? pt.currentJob : null;
  // How far along is worked out from its times: what unit the printer's own `progress` is in was never seen (2026-12-13).
  const all = job ? (Number(job.timeElapsed) || 0) + (Number(job.timeRemaining) || 0) : 0;
  const pct = all ? Math.round((Number(job.timeElapsed) || 0) / all * 100) : null;
  const now = `<div class="pl-now"><b>${esc(state)}</b>${pct != null ? `<span> · ${pct}%</span>` : ''}${job && job.timeRemaining ? `<span> · ${esc(span(job.timeRemaining / 60))} left</span>` : ''}</div>`
    + (job ? `<div class="pr-name">${esc(printName(job.fileName).name)}</div>` : '')
    + (pct != null ? `<div class="bar"><span style="width:${pct}%"></span></div>` : '');
  const week = weekOf(pt.recentPrints, nowMs);
  const n = week.reduce((a, f) => a + f.times, 0);
  const total = week.reduce((a, f) => a + f.secs, 0) / 60;
  const rows = week.map((f) => `<div class="dt-row pr-row"><span class="dt-main">${esc(f.name)}<small>${esc([f.times > 1 ? `${f.times} times` : null, f.material, `last ${when(f.lastAt)}`].filter(Boolean).join(' · '))}</small></span>${f.secs ? `<span class="dt-time">${esc(span(f.secs / 60))}</span>` : ''}</div>`).join('');
  return now + (n ? `<div class="dt-sub">This week: ${n} print${n === 1 ? '' : 's'}${total ? `, ${esc(span(total))} of printing` : ''}</div><div class="dt-list">${rows}</div>` : '<div class="dt-foot">Nothing printed in the last 7 days.</div>');
}
