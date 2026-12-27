import { store } from './store.js';
import { ZONE }  from './clock.js';

export function esc(str) {
  if (str == null) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function fmtTimestamp(ts, tz = false) {
  let d;
  if (ts?.toDate)    d = ts.toDate();
  else if (ts?._seconds) d = new Date(ts._seconds * 1000);
  else if (ts?.seconds)  d = new Date(ts.seconds  * 1000);
  else                   d = new Date(ts);
  return d.toLocaleString('en-US', {
    timeZone: ZONE,
    month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
    ...(tz ? { timeZoneName: 'short' } : {}),
  });
}

export function formatDate(tsOrStr) {
  if (!tsOrStr) return '';
  let date;
  if (tsOrStr.toDate) {
    date = tsOrStr.toDate();
  } else if (tsOrStr._seconds) {
    date = new Date(tsOrStr._seconds * 1000);
  } else {
    date = new Date(tsOrStr);
  }
  if (isNaN(date.getTime())) return String(tsOrStr);
  return date.toLocaleDateString('en-US', { timeZone: ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function emailSentDate(item, rawDate = false) {
  const src = item.emailDate || item.timestamp;
  if (rawDate) {
    if (src && typeof src === 'object' && src.toDate) return src.toDate();
    return new Date(src);
  }
  return formatDate(src);
}

export function brandChip(brandId) {
  const brand = store.brands.find(b => b.id === brandId);
  if (brand) return `<span class="badge ${brand.badgeClass}">${esc(brand.displayName)}</span>`;
  return `<span class="badge badge-purple">${esc(brandId)}</span>`;
}

export function listLabel(listId) {
  const list = store.lists.find(l => l.id === listId);
  return list ? list.displayName : (listId || '—');
}

export function draftTriggerLabel(status) {
  return {
    complete: 'Complete',
    'in review': 'In Review',
    validate: 'Validate',
    deployed: 'Deployed',
    receipt_ack: 'Receipt reply',
    meeting_booked: 'Meeting confirmation',
    meeting_offer: 'Meeting offer',
    automatic_reply: 'Automatic reply',
  }[status] || 'Task update';
}
