import { store } from './store.js';

export function esc(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtTimestamp(ts, tz = false) {
  let d;
  if (ts?.toDate)        d = ts.toDate();
  else if (ts?._seconds) d = new Date(ts._seconds * 1000);
  else if (ts?.seconds)  d = new Date(ts.seconds  * 1000);
  else                   d = new Date(ts);
  if (!d || isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
    ...(tz ? { timeZoneName: 'short' } : {}),
  });
}

export function brandChip(brandId) {
  if (!brandId) return '';
  const brand = store.brands.find(b => b.id === brandId);
  const label = brand?.displayName ?? brandId;
  const cls   = brand?.badgeClass  ?? 'badge-purple';
  return `<span class="badge ${esc(cls)}">${esc(label)}</span>`;
}

export function listLabel(listId) {
  if (!listId) return '';
  const list = store.lists.find(l => l.id === listId);
  return list?.displayName ?? listId;
}

export function draftTriggerLabel(status) {
  const MAP = {
    'in review': 'In Review',
    'complete':  'Complete',
    'review':    'In Review',
  };
  return MAP[status] ?? (status ? String(status) : '—');
}

export function emailSentDate(classification, asDate = false) {
  // Classifications store the originating email's sent time in `sentAt`;
  // fall back to the classification timestamp if sentAt is absent.
  const ts = classification?.sentAt ?? classification?.timestamp ?? null;
  let d;
  if (ts?.toDate)        d = ts.toDate();
  else if (ts?._seconds) d = new Date(ts._seconds * 1000);
  else if (ts?.seconds)  d = new Date(ts.seconds  * 1000);
  else if (ts)           d = new Date(ts);
  else                   d = new Date(0);

  if (asDate) return d;
  if (!d || isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}
