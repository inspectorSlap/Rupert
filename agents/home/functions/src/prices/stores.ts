import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { StoreKind } from './kind';

// The household's own store reader, kept outside this repository and copied into the package when it is deployed
// (scripts/stage-iam.cjs). Its index.js exports store(host) and returns a StoreKind. host.load('prices/kind') returns that
// compiled Home module.
export interface StoreHost { load(module: string): any }
export const STORE_DIR = join(__dirname, '..', '..', 'installation.store');

export function installedStore(dir = STORE_DIR): StoreKind | null {
  if (!existsSync(dir)) return null;
  const make: ((host: StoreHost) => StoreKind) | undefined = require(dir).store;
  if (typeof make !== 'function') throw new Error("Home's store must export store(host)");
  return make({
    load(module) {
      if (!/^[a-z][\w-]*(\/[\w-]+)*$/i.test(module)) throw new Error(`Not a Home module: ${module}`);
      return require(join(__dirname, '..', module));
    },
  });
}

/** Null when HOME_STORE names none. A name with no reader behind it stops the start, so prices never go quiet by mistake. */
export function chosenStore(id: string | undefined, installed = installedStore): StoreKind | null {
  const wanted = id?.trim() || 'none';
  if (wanted === 'none') return null;
  const kind = installed();
  if (kind?.id !== wanted) throw new Error(`HOME_STORE is "${wanted}", and the store installed is ${kind ? `"${kind.id}"` : 'none'}`);
  return kind;
}

/** The household's store, or null when prices are off. */
export const STORE = chosenStore(process.env.HOME_STORE);
