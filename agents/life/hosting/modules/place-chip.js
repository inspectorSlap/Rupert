//
// A small chip beside "health": green HOME or amber AWAY. A tap pushes down a tray with where Rupert thinks he is now
// and the last place he stopped, and a way to the Data page for every visit. It replaced the stop cards in the feed
// ("I know. I don't need to be told").
//
// Pure: each function takes the location signal's value ({ device, stops }, the same read the Data page's Places tile
// uses) and returns data or HTML. Nothing here touches the page, so functions/test/place-chip.test.ts loads it
// without a browser. The wiring is in app.js (watchPlace).

export function esc(s) { return s == null ? '' : String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

const TZ = 'America/New_York';
/** Milliseconds from an ISO string, a number or a Firestore Timestamp; null when it can't be read. Pure. */
export function ms(x) {
  if (x == null) return null;
  if (typeof x === 'number') return Number.isFinite(x) ? x : null;
  if (typeof x.toMillis === 'function') return x.toMillis();
  if (typeof x.seconds === 'number') return x.seconds * 1000;
  if (typeof x._seconds === 'number') return x._seconds * 1000;
  const t = Date.parse(String(x));
  return Number.isNaN(t) ? null : t;
}
export const clock = (t) => new Date(t).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const dayKey = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: TZ });
/** "Today · 5:37 PM", "Yesterday · 5:37 PM", "Dec 8 · 5:37 PM". Pure. */
export function when(t, nowMs) {
  if (t == null) return '';
  const day = dayKey(t) === dayKey(nowMs) ? 'Today' : dayKey(t) === dayKey(nowMs - 864e5) ? 'Yesterday'
    : new Date(t).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
  return `${day} · ${clock(t)}`;
}
/** "24 min", "1h 5m". Pure. */
export function dur(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m} min`;
}
function age(t, nowMs) {
  const m = Math.round((nowMs - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

/** The chip: green Home, amber Away, grey before the first fix. Pure. */
export function placeChip(loc) {
  const d = loc && loc.device;
  if (!d || typeof d.atHome !== 'boolean') return { tone: 'grey', label: 'Where', title: 'Where you are: no fix yet' };
  return d.atHome ? { tone: 'green', label: 'Home', title: 'You are home' } : { tone: 'amber', label: 'Away', title: 'You are away from home' };
}

export function renderPlacePull(loc, nowMs = Date.now()) {
  const d = (loc && loc.device) || null;
  const chip = placeChip(loc);
  let now = '<div class="pc-now"><span class="hp-dot hp-grey"></span><b>No location yet</b></div>';
  if (d && typeof d.atHome === 'boolean') {
    const moving = d.movementState === 'moving' || d.status === 'in_transit';
    const miles = typeof d.distMeters === 'number' && !d.atHome ? `${(d.distMeters / 1609.34).toFixed(d.distMeters < 16093 ? 1 : 0)} mi from home` : '';
    const where = d.atHome ? 'Home' : d.placeName ? d.placeName : moving ? 'On the move' : 'Away';
    const facts = [!d.atHome && !moving && d.placeName == null ? 'stopped' : '', miles].filter(Boolean).join(' · ');
    const ping = ms(d.updatedAt);
    now = `<div class="pc-now"><span class="hp-dot hp-${esc(chip.tone)}"></span><b>${esc(where)}</b>${facts ? `<span>${esc(facts)}</span>` : ''}</div>
      ${ping != null ? `<div class="pc-sub">Last location ${esc(age(ping, nowMs))}</div>` : ''}`;
  }
  const stop = (Array.isArray(loc && loc.stops) ? loc.stops : [])[0];
  let last = '';
  if (stop) {
    const a = ms(stop.arrivedAt), l = ms(stop.leftAt);
    const name = stop.placeName || stop.placeAddress || 'An unnamed place';
    const unsure = !!stop.placeName && stop.placeConfident === false;
    const span = a != null && l != null ? `${when(a, nowMs)} to ${clock(l)}` : a != null ? when(a, nowMs) : '';
    const dwell = stop.signal && stop.signal.dwellMin != null ? dur(stop.signal.dwellMin) : '';
    last = `<div class="pc-last"><div class="pc-lbl">Last stop</div><div class="pc-stop"><b>${esc(name)}</b>${unsure ? '<span class="pc-unsure">not confirmed</span>' : ''}</div>${span || dwell ? `<div class="pc-sub">${esc([span, dwell].filter(Boolean).join(' · '))}</div>` : ''}</div>`;
  }
  return `${now}${last}<div class="hp-acts"><button class="hp-page" data-place-data>All visits on the Data page ›</button></div>`;
}
