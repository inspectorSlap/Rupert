import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as index from '../src/index';

it('nothing PM deploys reads the shared key or serves the endpoints it opened', () => {
  const src = new URL('../src', import.meta.url).pathname;
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(50);
  expect(files.filter((f) => readFileSync(join(src, f), 'utf8').includes('SWARM_LLM_API_KEY'))).toEqual([]);
  expect(Object.keys(index).filter((name) => /^(pmClickUpQuery|pmSystemAlert)$/.test(name))).toEqual([]);
});
