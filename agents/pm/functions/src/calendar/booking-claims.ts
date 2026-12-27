// ─── Booking claims: a chat reply may say "booked" only when a booking backs it ──────────────
//
// The chat model never books. It can only prepare a preview; the event is created when the operator's
// approval reaches booking-consent.ts, which answers without the model. So a model reply that says
// something was booked, moved or cancelled is true only if an earlier booking operation created that
// event. This file finds such claims in a reply and checks them against the booking records.
//
// PM has no operation that moves or cancels a calendar event, so "I moved it" and "I cancelled it"
// are never backed.

import { db } from '../firestore/admin';
import { isPlainApproval } from './booking-consent';
import { zone } from '../profile/settings';

export interface KnownEvent { title: string; start: string; end: string; timeZone: string; people: string[] }
export interface ClaimContext {
  /** What the operator just said. */
  question: string;
  /** PM's previous message in this conversation, if any. */
  lastReply?: string;
  /** Another tool did something this turn (a hold released, a task made), so "Done" or "removed it" can mean that. */
  acted: boolean;
}
interface Claim { sentence: string; firstPerson: boolean; kind: 'booked' | 'changed' | 'cancelled' }

const EVENT = /\b(?:events?|meetings?|calls?|appointments?|invites?|invitations?|bookings?|calendar)\b/;
const OTHER = /\b(?:(?:meeting |calendar )?(?:holds?|requests?|reminders?|conflicts?)|tasks?|tickets?|bugs?|drafts?|previews?|notes?|summar(?:y|ies)|runs?|e-?mails?|repl(?:y|ies)|messages?|lists?|due dates?|status(?:es)?|priorit(?:y|ies)|times? (?:options?|slots?))\b/;
const CLOCK = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/g;
const WEEKDAY = /\b(sun|mon|tue|wed|thu|fri|sat)(?:s|nes|rs|ur)?(?:day)?\b/g;
const MONTH_DAY = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})\b/g;
const VERB = 'booked|rescheduled|scheduled|moved|cancell?ed|added|created|sent|set up|updated|changed|put|pushed|shifted|deleted|removed|blocked|confirmed|invited|extended|shortened|locked in';
const ADVERB = '(?:just|now|all|both|also|already|officially|successfully|gone ahead and|went ahead and|got)';
const FIRST_PERSON = new RegExp(`\\b(?:i|we)(?:'ve| have)?(?: ${ADVERB})* (${VERB})\\b(.*)`);
const STATED = new RegExp(`\\b((?:it|that|this|they|you|both|everything|(?:events?|meetings?|calls?|appointments?|invites?|invitations?|bookings?)\\b.{0,60}?))(?:'s|'re| is| are| was| were| has been| have been)(?: ${ADVERB})* (${VERB}|on (?:the|your) calendar)\\b(.*)`);
const INVITE_OUT = /\b(invit(?:es?|ations?)\b.{0,60}?) (?:sent|gone out|went out|on (?:its|their|the) way)\b(.*)/;
const FILLERS = "(?:(?:yes|yep|ok|okay|sure|great|perfect|done|got it|all set|you're all set|alright|no problem|absolutely) *)*";
const FILLER = new RegExp(`^${FILLERS}[.! ]*$`);
const LEADING = new RegExp(`^${FILLERS}((?:calendar event|event|meeting|call|invites?) )?(${VERB})\\b(.*)`);
const FINISHED = /^(?:it's |that's |you're |all )?(?:done|all set|all done|taken care of|sorted)$/;
/** The clause says it did not happen, might happen, owns up to an earlier mistake, or reports someone else's words. */
const UNREAL = /\b(?:not|no|nothing|never|none|cannot|\w+n't|until|once|if|when|after|before|unless|whether|said|told|claimed|thought|earlier|mistakenly|to be|says|asks|asked|writes|wrote|mentioned|noted|replied|reported|confirms|confirmed|according)\b/;
/** "Once you approve, it's booked": the whole sentence is conditional. */
const CONDITIONAL = /^\W*(?:once|if|unless|as soon as|(?:when|after) you)\b/;
/** Verbs that mean the calendar unless their object says otherwise. */
const CALENDAR_VERB = /^(?:scheduled|moved|cancell?ed|pushed|shifted|blocked|invited|extended|shortened)$/;
const CALENDAR_ASK = /\b(?:book\w*|event|schedul\w*|reschedul\w*|invit\w*|calendar|meetings?|calls?|appointments?)\b/;

const plain = (text: string): string => text.toLowerCase()
  .replace(/[’‘]/g, "'").replace(/\b([ap])\.m\.?/g, '$1m').replace(/[*_`~"“”]/g, '')
  .replace(/[^\S\n]+/g, ' ');

/** A question about what is on the calendar or in the mail: "it's scheduled for 2pm" answers it, and claims nothing. */
function asksForFacts(question: string): boolean {
  const q = plain(question).trim();
  if (!/^(?:what|when|where|who|which|how|why|is|are|was|were|did|does|do|has|have|any|show|list|tell me|find|search|check|agenda|schedule for|my (?:day|week|schedule|calendar|meetings))\b/.test(q)) return false;
  return !/\b(?:book|booked|booking|schedule (?!for)|reschedule|move|moving|cancel|push|invite|sent|set up|go(?:ne)? (?:through|out)|went (?:through|out)|work(?:ed)?)\b/.test(q);
}

function aboutCalendar(verb: string, object: string, acted: boolean): boolean {
  const event = object.search(EVENT);
  const other = object.search(OTHER);
  if (event >= 0 && (other < 0 || event < other)) return true;
  if (other >= 0 || acted) return false;
  if (CALENDAR_VERB.test(verb)) return true;
  return /^\s*(?:it|that|this|them|they|both|those|everything|you)?\s*(?:$|[.!]|(?:to|for|from|at|on|now)\b)/.test(object) ||
    new RegExp(CLOCK.source).test(object) || new RegExp(WEEKDAY.source).test(object);
}

const kindOf = (verb: string): Claim['kind'] => /^(?:cancel|delet|remov)/.test(verb) ? 'cancelled'
  : /^(?:mov|resched|chang|updat|push|shift|extend|short)/.test(verb) ? 'changed' : 'booked';

/** Every sentence of a reply that says a calendar event was made, moved or cancelled. Pure. */
export function findBookingClaims(reply: string, ctx: ClaimContext): Claim[] {
  const aboutQuestion = CALENDAR_ASK.test(plain(ctx.question));
  const aboutLast = CALENDAR_ASK.test(plain(ctx.lastReply ?? ''));
  // Outside a calendar exchange, "the call was moved to Friday" is news from an email, not PM's own doing.
  const facts = asksForFacts(ctx.question) || (!aboutQuestion && !aboutLast);
  const asked = aboutQuestion || (isPlainApproval(ctx.question) && aboutLast);
  const claims: Claim[] = [];
  for (const sentence of plain(reply).split(/(?<=[.!?])\s+|\n+/)) {
    if (CONDITIONAL.test(sentence)) continue;
    const clauses = sentence.split(/[,;—–]| - /).map(c => c.replace(/^[^a-z0-9]+/, '').trim()).filter(Boolean);
    clauses.forEach((clause, i) => {
      if (sentence.trim().endsWith('?') && i === clauses.length - 1) return;
      const add = (m: RegExpExecArray, verb: string, object: string, firstPerson: boolean): void => {
        const before = clause.slice(0, clause.indexOf(m[0]) + m[0].length - (m.at(-1)?.length ?? 0) - verb.length);
        if (UNREAL.test(before)) return;
        const strong = /^(?:booked|rescheduled|on )/.test(verb);
        const other = object.search(OTHER);
        const event = object.search(EVENT);
        if (strong ? other >= 0 && (event < 0 || other < event) : !aboutCalendar(verb, object, ctx.acted)) return;
        claims.push({ sentence, firstPerson, kind: kindOf(verb) });
      };
      const first = FIRST_PERSON.exec(clause);
      if (first) add(first, first[1], first[2], true);
      if (facts) return;
      const stated = STATED.exec(clause);
      if (stated && !/^ by (?!me\b)/.test(stated[3])) add(stated, stated[2], `${stated[1]}${stated[3]}`, false);
      const invite = INVITE_OUT.exec(clause);
      if (invite && !/^ by (?!me\b)/.test(invite[2])) add(invite, 'sent', invite[1], false);
      // "Booked for Friday", "Done, booked", "I found a time and booked it". Not "2pm Dana call — confirmed".
      const opens = clauses.slice(0, i).every(c => FILLER.test(c));
      for (const [j, part] of clause.split(/ and /).entries()) {
        const lead = (j === 0 ? opens : /\b(?:i|we)\b/.test(clause)) ? LEADING.exec(part.trim()) : null;
        if (lead) add(lead, lead[2], `${lead[1] ?? ''}${lead[3]}`, false);
      }
      if (asked && !ctx.acted && FINISHED.test(clause.replace(/[.! ]+$/, ''))) claims.push({ sentence, firstPerson: false, kind: 'booked' });
    });
  }
  return claims;
}

/** What an event looks like when a reply names its time: weekday, month and day, start and end on the clock. */
function shapeOf(event: KnownEvent): { words: Set<string>; clocks: Set<number> } {
  const words = new Set<string>();
  const clocks = new Set<number>();
  // PM writes his own confirmations in the installation's time zone, whatever zone the event was booked in.
  for (const [iso, timeZone] of [event.start, event.end].flatMap(t => [[t, event.timeZone], [t, zone]])) {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) continue;
    const part = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(at).map(p => [p.type, p.value]));
    words.add(part.weekday.toLowerCase());
    words.add(`${part.month.toLowerCase()} ${part.day}`);
    clocks.add(Number(part.hour) * 60 + Number(part.minute));
  }
  return { words, clocks };
}

function whenIn(sentence: string): { words: string[]; clocks: number[] } {
  return {
    words: [
      ...Array.from(sentence.matchAll(WEEKDAY), m => m[1]),
      ...Array.from(sentence.matchAll(MONTH_DAY), m => `${m[1]} ${Number(m[2])}`),
    ],
    clocks: Array.from(sentence.matchAll(CLOCK), m => (Number(m[1]) % 12 + (m[3] === 'pm' ? 12 : 0)) * 60 + Number(m[2] ?? 0)),
  };
}

const names = (event: KnownEvent, text: string): boolean =>
  (event.title.length > 2 && text.includes(plain(event.title))) ||
  event.people.some(person => plain(person).split(/[^a-z0-9]+/).filter(w => w.length > 2)
    .some(w => new RegExp(`\\b${w}\\b`).test(text)));

/** Whether the records bear a claim out: an event the reply names, at every time the sentence gives. Pure. */
export function claimIsBacked(claim: Claim, reply: string, ctx: ClaimContext, booked: KnownEvent[], calendar: KnownEvent[]): boolean {
  if (claim.kind === 'cancelled' || (claim.kind === 'changed' && claim.firstPerson)) return false;
  const text = plain(reply);
  const { words, clocks } = whenIn(claim.sentence);
  const timed = words.length > 0 || clocks.length > 0;
  const fits = (events: KnownEvent[]): boolean => {
    const shapes = events.map(shapeOf);
    return events.length > 0 && words.every(w => shapes.some(s => s.words.has(w))) && clocks.every(c => shapes.some(s => s.clocks.has(c)));
  };
  // Named and timed: a booking PM made, or (when the reply only states it) an event that is on the calendar.
  const known = claim.kind === 'changed' ? calendar : claim.firstPerson ? booked : [...booked, ...calendar];
  if (timed) return fits(known.filter(e => names(e, text)));
  // No time given: only right after PM's own confirmation, or naming an upcoming booking nobody just asked for.
  const last = plain(ctx.lastReply ?? '');
  if (/✅ (?:created|booked):/.test(last)) return booked.some(e => last.includes(plain(e.title)));
  const question = plain(ctx.question).trim();
  const asksForNewOne = isPlainApproval(ctx.question) ||
    (/\b(?:book|schedule|invite|set up)\b/.test(question) && !/^(?:did|is|was|were|are|has|have|when|what|who|which)\b/.test(question));
  return !asksForNewOne &&
    booked.some(e => Date.parse(e.end) > Date.now() && names(e, text));
}

/** Events that booking operations created, latest start first. A failed or pending operation has no `event`. */
export async function bookedEvents(): Promise<KnownEvent[]> {
  const snap = await db.collection('bookingOperations').orderBy('event.start', 'desc').limit(50).get();
  return snap.docs.map(doc => {
    const op = doc.data() as {
      event: { title: string; start: string; end: string };
      calendar?: { timeZone?: string; attendees?: string[] }; meeting?: { fromName?: string };
    };
    return {
      title: op.event.title, start: op.event.start, end: op.event.end,
      timeZone: op.calendar?.timeZone ?? zone,
      people: [...(op.calendar?.attendees ?? []).map(a => a.split('@')[0]), op.meeting?.fromName ?? ''].filter(Boolean),
    };
  });
}

/** The reply's claims that no record backs. Reads the booking records only when there is a claim to check. */
export async function unbackedBookingClaims(reply: string, ctx: ClaimContext, calendar: KnownEvent[]): Promise<string[]> {
  const claims = findBookingClaims(reply, ctx);
  if (!claims.length) return [];
  const booked = await bookedEvents();
  return claims.filter(c => !claimIsBacked(c, reply, ctx, booked, calendar)).map(c => c.sentence);
}
