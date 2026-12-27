/**
 * Puzzle chapters — the Learn tab's curriculum. A chapter is either a lab page served from
 * kiosk/public/lab/<id>/ and run in an iframe (bridged to the room by lib/labBridge.ts), or a game
 * built into the kiosk (`game`). The shell shows a chapter loading screen first either way.
 * Chapters 1 (Circuit Lab) and 4 (Otto Lies, starting with Two Truths and a Lie) are live; the rest
 * are planned and show as "coming soon" to show what's ahead.
 */
export interface Chapter {
  id: string;
  number: number;
  title: string;
  tagline: string;
  /** What it is about, shown on the loading screen and the coming-soon card. */
  topics: string[];
  /** Served path of the lab page (an iframe lab). */
  src?: string;
  /** A game built into the kiosk instead of a lab page. Neither src nor game = not built yet. */
  game?: 'two-truths';
  /** The lab drives the ceiling lights while it's open. */
  lights?: boolean;
  accent: string;
  /** Lines the loading screen "boots" through while the lab loads. */
  boot?: string[];
  /** The badge (server catalog id) for finishing every lesson and puzzle in the chapter. */
  badge?: { id: string; title: string; level: number; glyph?: 'bolt' | 'eye'; goal?: string };
}

/** Built — has a lab page or a game. */
export const isLive = (c: Chapter): boolean => Boolean(c.src || c.game);

export const CHAPTERS: Chapter[] = [
  {
    id: 'circuit',
    number: 1,
    title: 'Circuit Lab',
    tagline: 'Wire logic gates that run your real ceiling lights.',
    topics: ['Wires & fan-out', 'BOTH · EITHER · FLIP gates', 'Colour lights', 'Boss: the stairway switch', 'Boss: an adding machine'],
    src: '/lab/circuit/index.html',
    lights: true,
    accent: 'var(--amber)',
    badge: { id: 'electrician-1', title: 'Electrician', level: 1, glyph: 'bolt', goal: 'Finish every lesson and puzzle to earn it' },
    boot: [
      'linking ceiling light L1 … left bulb',
      'linking ceiling light L2 … right bulb',
      'charging the switch bank',
      'calibrating BOTH · EITHER · FLIP',
      'lights going dark — your circuit turns them on',
    ],
  },
  {
    id: 'spatial',
    number: 2,
    title: '3D Spatial',
    tagline: 'Rotate, fold and build shapes in your head.',
    topics: ['Antibody docking (and the mirror piece that never fits)', 'Shadow puzzles: build from 3 silhouettes', 'Folding nets into boxes'],
    accent: 'var(--cyan)',
  },
  {
    id: 'realworld',
    number: 3,
    title: 'Real-World Codes',
    tagline: 'The puzzles leave the screen and go into the house.',
    topics: ['Morse code through the room lights', 'Codes you have to measure', 'Crack a substitution cipher', 'Split clues: half here, half from Otto'],
    accent: 'var(--lime)',
  },
  {
    id: 'lies',
    number: 4,
    title: 'Otto Lies',
    tagline: 'Someone is not telling the truth. Find out who.',
    topics: ['Two truths and a lie — catch Otto', 'Knights & knaves with Rupert’s agents (soon)', 'Find the bug in Otto’s reasoning (soon)', 'Final boss: write a puzzle for Otto (soon)'],
    game: 'two-truths',
    accent: 'var(--violet)',
    badge: { id: 'lie-detector-1', title: 'Lie Detector', level: 1, glyph: 'eye', goal: 'Catch 25 of Otto’s lies to earn it' },
    boot: [
      'loading 53 facts … and a few fibs',
      'shuffling truths and lies',
      'calibrating the lie detector',
      'Otto is practising his poker face',
    ],
  },
];
