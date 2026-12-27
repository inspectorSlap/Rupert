import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as logger from 'firebase-functions/logger';
import { addNotes } from './self/lookup';

// An installation's own server code, kept outside this repository and copied into the package when it is
// deployed (scripts/package-addon.cjs). Its index.js exports install(host) and may return cloud functions.
// host.load('swarm/signal') returns that compiled Life module, so an add-on can use every binding Life has. A notes.md
// beside it says what the add-on does, in the format of self/spec.ts, so that Rupert knows it is his.
export interface AddonHost { load(module: string): any }
export type Install = (host: AddonHost) => { functions?: Record<string, unknown> } | void;

export const ADDON_DIR = join(__dirname, '..', 'installation.addon');

export function loadAddon(builtin: Record<string, unknown>, dir = ADDON_DIR): Record<string, unknown> {
  if (!existsSync(dir)) return {};
  // A broken add-on stops the start. Life running without it would look healthy with half of itself missing.
  const install: Install | undefined = require(dir).install;
  if (typeof install !== 'function') throw new Error('The Life add-on must export install(host)');
  const functions = install({
    load(module) {
      if (!/^[a-z][\w-]*(\/[\w-]+)*$/i.test(module)) throw new Error(`Not a Life module: ${module}`);
      return require(join(__dirname, module));
    },
  })?.functions ?? {};
  const notes = join(dir, 'notes.md');
  if (existsSync(notes)) addNotes(readFileSync(notes, 'utf8'));
  const taken = Object.keys(functions).filter((name) => name in builtin);
  if (taken.length) throw new Error(`The Life add-on redefines ${taken.join(', ')}`);
  logger.info('Life add-on installed', { functions: Object.keys(functions).length });
  return functions;
}
