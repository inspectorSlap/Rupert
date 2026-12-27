#!/usr/bin/env node
// Which checks a change needs: `affected.mjs` compares HEAD with its first parent and prints lines for $GITHUB_OUTPUT.
// A path no rule names needs every check, and so does a comparison git can't make. The phone app is built only for a change to it.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const ALL = ['life', 'pm', 'home', 'otto', 'exchange', 'life-database'];
/** Otto's page alone: its types, lint and tests take seconds and need none of his functions. */
const KIOSK = 'otto-kiosk';
const PHONE = 'phone';
// `shared` is the tests in Life that read every agent's code: the surface contract, Rupert's notes on himself, and the scheduled jobs.
const RULES = [
  // The Exchange's tests hold the credentials page to its list.
  [/^docs\/credentials\.md$/, ['exchange', 'shared']],
  // Rupert's notes point at some guides, and a test checks that those exist.
  [/^docs\//, ['shared']],
  // Read by people only. Notes inside an agent's folder can be read by its code, so they count as that agent.
  [/^[^/]+\.md$|^(LICENSE|NOTICE)$|^scripts\/[^/]+\.md$|^\.gitignore$/, []],
  // An installation's own half has its own workflow.
  [/^private\/|^\.github\/workflows\/(private|deploy)\.yml$/, []],
  [/^\.github\/workflows\/whole-swarm\.yml$/, []], // runs the same check as scripts/local, by the week
  [/^scripts\/local\//, []], // npm run test:local, which needs more than these machines have
  // The house side has its own tests and workflow, and no agent reads it.
  [/^surfaces\/|^\.github\/workflows\/surfaces\.yml$/, []],
  [/^phone\/README\.md$/, []],
  [/^phone\//, [PHONE]],
  // What Rupert knows about himself: any agent's change updates its page there, and only `shared` reads it.
  [/^agents\/life\/src\/self\/features\/[^/]+\.md$/, ['shared']],
  [/^agents\/life\//, ['life', 'life-database']],
  [/^agents\/pm\//, ['pm', 'shared']],
  [/^agents\/exchange\//, ['exchange', 'shared']],
  [/^agents\/home\//, ['home', 'shared']],
  [/^agents\/otto\/schedule\.d\.ts$/, ['life', 'otto', 'life-database']], // Life builds with it
  // Two files of the page are read by the functions' tests too.
  [/^agents\/otto\/kiosk\/src\/lib\/(heartbeat\.ts$|scheduleV2\/)/, ['otto', 'shared']],
  [/^agents\/otto\/kiosk\//, [KIOSK, 'shared']],
  [/^agents\/otto\//, ['otto', 'shared']],
  [/^agents\/model-policy\.ts$/, ['life', 'pm', 'home', 'otto', 'life-database']],
];

export function affected(paths) {
  const checks = new Set(paths?.length ? paths.flatMap((p) => RULES.find(([rule]) => rule.test(p))?.[1] ?? ALL) : [...ALL, PHONE]);
  if (checks.has('life')) checks.delete('shared'); // they are some of Life's own tests
  if (checks.has('otto')) checks.delete(KIOSK); // the page is one of Otto's own checks
  return [...ALL, KIOSK, 'shared', PHONE].filter((c) => checks.has(c));
}

/** The agents those checks install and build. */
export const agentsFor = (checks) => ['exchange', 'life', 'pm', 'home', 'otto', KIOSK].filter((a) => checks.includes(a)
  || (a === 'life' && (checks.includes('shared') || checks.includes('life-database'))));

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
function changed() {
  // Without renames: a file moved out of an agent is a change to that agent.
  try { return git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD').split('\0').filter(Boolean); } catch { return null; }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = affected(changed());
  const database = checks.some((c) => ['pm', 'home', 'otto', 'life-database'].includes(c)); // these start one
  console.log(`checks=${checks.join(' ')}\nagents=${agentsFor(checks).join(' ')}\ndatabase=${database ? 'yes' : ''}`);
}
