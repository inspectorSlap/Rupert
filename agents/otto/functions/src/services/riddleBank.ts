import { settings } from '../profile/settings';

/**
 * The riddle bank — the riddles Otto posts, in order. Server-side ONLY: the answers never
 * reach the kiosk until a riddle is solved or given up (`riddles/current` carries the question and the
 * hints asked for, nothing else).
 *
 * The ones here are a short sample. Yours go in the settings (`riddles`, the same shape). Keep that file
 * private: a child who can read it has the answers. Riddles to work out go down better than ones to
 * recognize; "I already know this one" is logged (riddleLog), which tells you which kinds are old news.
 *
 * Ids are opaque because `riddles/current` carries the id to the kiosk: a name would give the answer
 * away. Never reuse an id: riddleLog keys on it. Order matters: the bank is posted top to bottom,
 * skipping any already in riddleLog.
 *
 * `answers` are the accepted forms (matched loosely: case, punctuation, "a"/"the", small spelling
 * slips). Anything else goes to the checker (swarm/riddle-check.ts), which judges whether it
 * means the same thing ("a hanging net bed" for "hammock").
 */
export interface Riddle {
  id: string;
  text: string;
  answers: string[];
  /** Two hints, gentle then strong. */
  hints: [string, string];
  /** Shown with the answer: why it works. */
  explain: string;
}

const SAMPLE: Riddle[] = [
  {
    id: 's01', // umbrella
    text: 'I go up when the rain comes down. I have ribs but no heart, and I spend sunny days folded in a corner.',
    answers: ['umbrella', 'an umbrella'],
    hints: ['You hold me over your head.', 'I open with a click and keep you dry.'],
    explain: 'An umbrella goes up in the rain, and its metal arms are called ribs.',
  },
  {
    id: 's02', // 24
    text: 'I’m a two-digit number. My second digit is double my first, and my digits add up to 6. What number am I?',
    answers: ['24', 'twenty four'],
    hints: ['Try 12 first: the second digit is double, but what do the digits add up to?', 'My first digit is 2.'],
    explain: '4 is double 2, and 2 + 4 = 6.',
  },
  {
    id: 's03', // stairs
    text: 'I climb all the way to the top floor and come all the way back down, and I never move.',
    answers: ['stairs', 'the stairs', 'staircase', 'a staircase', 'steps'],
    hints: ['You use me with your feet.', 'You could take the elevator instead.'],
    explain: 'Stairs go up and down but stay where they are.',
  },
  {
    id: 's04', // 5 fence posts
    text: 'You build a straight fence 12 feet long, with a post every 3 feet. How many posts do you need?',
    answers: ['5', 'five', '5 posts', 'five posts'],
    hints: ['Draw it. Where does the first post go?', 'There are 4 gaps, but the fence has two ends.'],
    explain: '12 ÷ 3 makes 4 gaps, and a fence with 4 gaps has 5 posts.',
  },
  {
    id: 's05', // plate-late
    text: 'I hold your lunch. Take away my first letter and I’m what you are when you miss the bus.',
    answers: ['plate', 'a plate'],
    hints: ['The second word means “not on time”.', 'P + LATE.'],
    explain: 'PLATE without the P is LATE.',
  },
  {
    id: 's06', // thursday
    text: 'The day before yesterday was Monday. What day will it be tomorrow?',
    answers: ['thursday'],
    hints: ['First work out what day it is today.', 'If Monday was two days ago, today is Wednesday.'],
    explain: 'Monday was two days ago, so today is Wednesday and tomorrow is Thursday.',
  },
  {
    id: 's07', // switch
    text: 'Two switches in a row control one lamp, and the lamp lights only when both are on. How many of the four ways to set the switches light it?',
    answers: ['1', 'one', '1 way', 'one way'],
    hints: ['List them: off-off, off-on, on-off, on-on.', 'Current has to get through both.'],
    explain: 'Only on-on lets the current through both switches: one way out of four.',
  },
  {
    id: 's08', // 11 candles
    text: 'A box holds red and blue candles. There are 3 more red than blue, and 19 altogether. How many are red?',
    answers: ['11', 'eleven'],
    hints: ['Take the 3 extra red ones away first. How many are left?', 'Split 16 evenly, then give red its 3 back.'],
    explain: '19 − 3 = 16, which is 8 of each. Red gets its 3 back: 11.',
  },
];

export const RIDDLES: Riddle[] = settings.riddles ?? SAMPLE;
