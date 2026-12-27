// A bare number ("2", "#2") in reply to a list of times means "offer that slot".
// Offering holds the time and drafts a reply for approval; it books nothing.

import type { ChatTurn, PendingMeetingDoc } from '../firestore/db';

type Meeting = PendingMeetingDoc & { id: string };
type Slot = PendingMeetingDoc['proposedSlots'][number];

export function bareNumber(text: string): number | null {
  const m = /^#?\s*(\d{1,2})[.!)]?$/.exec(text.trim());
  return m ? Number(m[1]) : null;
}

/**
 * The slot a bare number picks, or null when the message should be treated normally. The number answers the
 * latest list PM showed, and only while that list is PM's latest message (one-way notices with no list of their
 * own don't count). The list must still match an open request's slots line by line, so an answered, replaced or
 * different kind of list never places a hold.
 */
export function slotForBareNumber(text: string, history: ChatTurn[], open: Meeting[]): { meeting: Meeting; slot: Slot } | null {
  const n = bareNumber(text);
  if (n === null) return null;
  for (const turn of [...history].reverse()) {
    if (turn.role !== 'assistant') continue;
    const list = Array.from(turn.content.replace(/\*/g, '').matchAll(/^\s*(\d{1,2})[.)]\s+(.+)$/gm), m => ({ n: Number(m[1]), line: m[2] }));
    if (!list.length) {
      if (turn.notice) continue;
      return null;
    }
    if (n > list.length || list.some((l, i) => l.n !== i + 1)) return null;
    const shownIds = Array.from(turn.content.matchAll(/Meeting ID:\s*([A-Za-z0-9_-]+)/g), m => m[1]);
    const matches = open.filter(m => (!shownIds.length || shownIds.includes(m.id)) &&
      list.every((l, i) => !!m.proposedSlots[i] && l.line.includes(m.proposedSlots[i].label)));
    const slot = matches.length === 1 ? matches[0].proposedSlots[n - 1] : undefined;
    return slot && Date.parse(slot.start) > Date.now() ? { meeting: matches[0], slot } : null;
  }
  return null;
}
