// A chat reply may say "booked" only when a booking operation backs it. The model never books, so its
// "Done, booked" was false every time: no preview had been approved and nothing was on the calendar.
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
import { claimIsBacked, findBookingClaims, type ClaimContext, type KnownEvent } from '../src/calendar/booking-claims';
import { isPlainApproval } from '../src/calendar/booking-consent';

const ctx = (question: string, over: Partial<ClaimContext> = {}): ClaimContext => ({ question, acted: false, ...over });
const claims = (reply: string, c: ClaimContext) => findBookingClaims(reply, c).length > 0;
const PREVIEW = 'Here is the invite for your call with Dana. Shall I create the event?';

describe('plain approval', () => {
  it.each(['yes', 'Yes please', 'Yes, please.', 'yes please!', 'ok', 'Ok, go ahead', 'Sure, thanks', 'yes, book it', 'Please do',
    'great, book it', "yep, that's right", 'Yes — send the invite', 'perfect, thank you'])('%s approves', t => {
    expect(isPlainApproval(t)).toBe(true);
  });
  it.each(['yes?', 'yes but make it 3pm', 'yes, and invite Lee too', 'no', "don't book it", 'not yet', 'please', 'thanks', 'great',
    'ok what about Friday', 'yes to the other one', 'book it for Friday', ''])('%s does not', t => {
    expect(isPlainApproval(t)).toBe(false);
  });
});

describe('what counts as a claim', () => {
  it.each([
    ['Done, booked!', 'yes'], ['Done — your call with Dana is booked for Friday at 2pm.', 'yes please'],
    ["You're all set! The invite has been sent to Dana.", 'yes'], ["I've booked it.", 'Book a call with Dana'],
    ["I've gone ahead and scheduled the meeting with Dana for 2 p.m.", 'schedule a meeting with Dana'],
    ['✅ Created: "Dana sync" on Fri, Dec 25, 2:00 PM.', 'yes'], ['Done.', 'yes'], ['Invite sent to Dana.', 'Send Dana an invite'],
    ["No problem, I've moved it to 3pm.", 'move the Dana call to 3'], ["I've cancelled the meeting with Dana.", 'cancel the Dana meeting'],
    ["It's booked. Anything else?", 'can you book Dana for Friday?'], ['I found a slot and booked it.', 'find time with Dana and book the call'],
    ['Yes, the invite went out.', 'Did the invite go out?'], ["It's now on your calendar.", 'add lunch to my calendar'],
    ["I've added the call to your calendar.", 'add the call'], ['Booked Dana for Friday.', 'yes'],
  ] as [string, string][])('%s', (reply, question) => {
    expect(claims(reply, ctx(question, { lastReply: PREVIEW }))).toBe(true);
  });

  it.each([
    ['No event was created.', 'yes'], ["I haven't booked anything yet.", 'did you book it?'], ['Nothing is booked.', 'is it booked?'],
    ["Once you approve, it's booked.", 'book Dana'], ['Want me to book it?', 'when is Dana free?'], ['Do you want it moved?', 'move it?'],
    ["I said it was booked, but that was wrong.", "that didn't work"], ['Your call with Dana is scheduled for 2pm Thursday.', "when's my call with Dana?"],
    ['Dana moved the meeting to Friday.', 'what did Dana say about the meeting?'], ['The call was cancelled by Dana.', 'cancel the call'],
    ['I created the ticket: Fix the meeting page.', 'make a ticket for the meeting page bug'], ["I've set a reminder for the call.", 'remind me about the call'],
    ["I've released the hold on Friday.", 'remove the hold'], ['Lee confirmed the launch call is moved to Friday.', 'pull up the launch thread'],
    ['Lee wrote that the meeting is booked for Friday.', 'summarise the meeting thread'], ['You have 3 meetings tomorrow.', "what's tomorrow?"],
    ['Tomorrow:\n2pm Dana call — confirmed\n4pm Lee call — moved from Monday', 'schedule for tomorrow'],
    ['- 2pm Dana call — confirmed', 'walk me through the meetings'],
    ["I've drafted a note about the meeting.", 'draft a note'], ["Which time works for the call: 2pm or 3pm?", 'book Dana'],
  ])('not: %s', (reply, question) => {
    expect(claims(reply, ctx(question, { lastReply: 'We talked about the meeting.' }))).toBe(false);
  });

  it('"Done" after another tool did the work is about that work', () => {
    expect(claims('Done. Removed it.', ctx('Remove the hold for the meeting', { acted: true }))).toBe(false);
    expect(claims("Done. I've booked the call too.", ctx('Remove the hold for the meeting', { acted: true }))).toBe(true);
  });
});

describe('what backs a claim', () => {
  const start = '2030-12-27T19:00:00Z', end = '2030-12-27T19:30:00Z';   // Fri, Dec 27, 2:00 PM Eastern
  const dana: KnownEvent = { title: 'Dana sync', start, end, timeZone: 'America/New_York', people: ['dana.reyes'] };
  const backed = (reply: string, c: ClaimContext, booked = [dana], calendar: KnownEvent[] = []) =>
    findBookingClaims(reply, c).every(claim => claimIsBacked(claim, reply, c, booked, calendar));
  const status = ctx('Did the invite for Dana go out?');

  it('an earlier booking of that person at that time', () => {
    expect(backed('Yes, I booked Dana for Friday at 2pm.', status)).toBe(true);
    expect(backed('Yes, the Dana sync invite was sent.', status)).toBe(true);
    expect(backed('Yes, I booked Dana for Friday at 3pm.', status)).toBe(false);
    expect(backed('Yes, I booked Dana for Thursday at 2pm.', status)).toBe(false);
    expect(backed('Yes, I booked Lee for Friday at 2pm.', status)).toBe(false);
    expect(backed('Yes, I booked Dana for Friday at 2pm.', status, [])).toBe(false);
  });
  it('a thank-you right after the confirmation, but not a fresh request', () => {
    expect(backed("You're all set, it's booked.", ctx('Thanks!', { lastReply: '✅ Created: "Dana sync" on Fri, Dec 27, 2:00 PM.' }))).toBe(true);
    expect(backed("I've booked the call with Dana.", ctx('Book another call with Dana'))).toBe(false);
    expect(backed('Done, booked!', ctx('yes', { lastReply: PREVIEW }))).toBe(false);
  });
  it('the calendar backs a statement, never "I booked", "I moved" or "I cancelled"', () => {
    const c = ctx('is the Dana call booked?');
    expect(backed('Yes, the Dana sync is booked for Friday at 2pm.', c, [], [dana])).toBe(true);
    expect(backed('I booked the Dana sync for Friday at 2pm.', c, [], [dana])).toBe(false);
    expect(backed('I moved the Dana sync to Friday at 2pm.', c, [dana], [dana])).toBe(false);
    expect(backed('I cancelled the Dana sync.', c, [dana], [dana])).toBe(false);
  });
});
