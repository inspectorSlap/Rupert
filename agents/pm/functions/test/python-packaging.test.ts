import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const root = resolve(__dirname, '../../../..');
// Packaging reads all four agents' builds. A run that built only some of them has nothing to package.
const built = ['exchange/functions', 'life', 'pm/functions', 'home/functions'].every((a) => existsSync(join(root, 'agents', a, 'lib/index.js')));
const { installation } = createRequire(import.meta.url)(join(root, 'scripts/local/installation.cjs'));
const folders: string[] = [];
afterEach(() => { for (const f of folders.splice(0)) rmSync(f, { recursive: true }); });

function packaged(approvals?: Record<string, unknown>) {
  const folder = mkdtempSync(join(tmpdir(), 'pm-python-'));
  folders.push(folder);
  const { file, config } = installation(folder, { kind: 'direct' }, { web: 1, pmWeb: 2 });
  if (approvals) {
    writeFileSync(join(folder, 'approvals.json'), JSON.stringify(approvals));
    writeFileSync(file, JSON.stringify({ ...config, approvals: 'approvals.json' }));
  }
  execFileSync(process.execPath, [join(root, 'scripts/stage-iam.cjs'), file, join(folder, 'out')], { stdio: 'pipe' });
  return readFileSync(join(folder, 'out/pm/functions/.env.demo-rupert-pm'), 'utf8');
}

const sha256 = 'a'.repeat(64);

it.skipIf(!built)('PM is packaged with its Python tool only when Life has approved a script for it', () => {
  expect(packaged()).not.toContain('PM_PYTHON_EXCHANGE_URL');
  // Life's own scripts, and a grant Life would refuse, give PM nothing to run.
  expect(packaged({ own: { sha256, dataSources: {} }, empty: { sha256, pm: { inputs: ['rows'], fields: [] } } })).not.toContain('PM_PYTHON_EXCHANGE_URL');
  expect(packaged({ count: { sha256, dataSources: {}, pm: { inputs: ['rows'], fields: ['total'] } } })).toContain("PM_PYTHON_EXCHANGE_URL='https://exchange.rupert.test'");
}, 60_000);
