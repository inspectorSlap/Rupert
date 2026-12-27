/** The doors in eslint.config.mjs: each refuses a planted violation, and lets through only the files that need it. */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { ESLint } from 'eslint';
// @ts-ignore a plain module, no types
import config, { EXEMPT } from '../eslint.config.mjs';

const ROOT = path.resolve(__dirname, '..');
const doorsOf = (messages: { message: string }[]) => messages.map((m) => /DOOR (\d):/.exec(m.message)?.[1] ?? m.message);
const eslint = new ESLint({ cwd: ROOT });
const lint = async (code: string, file: string) => doorsOf((await eslint.lintText(code, { filePath: path.join(ROOT, file) }))[0]!.messages);

const NEW = 'src/brain/planted.ts';
const VIOLATIONS: [door: string, what: string, code: string, file?: string][] = [
  ['1', 'the SDK', "import Anthropic from '@anthropic-ai/sdk';"],
  ['1', "the provider's address", "fetch('https://api.anthropic.com/v1/messages');"],
  ['1', "the provider's address in a template", 'fetch(`https://api.anthropic.com/${path}`);'],
  ['1', 'the direct request', "import { directMessages } from '../platform/model-policy';"],
  ['1', 'the direct request from beside it', "import { directProducer } from './model-policy';", 'src/platform/planted.ts'],
  ['1', 'a provider of its own', "import { lifeProvider } from '../platform/providers';"],
  ['2', 'adding to the queue', "db.collection(COL.tick_queue).add({});"],
  ['2', 'setting a queue item', "db.collection(COL.tick_queue).doc('x').set({});"],
  ['2', 'changing a queue item', "db.collection(COL.tick_queue).doc('x').update({});"],
  ['3', 'a raw push', "import { sendOperatorPush } from '../comms/push';"],
  ['3', 'a raw text message', "import { sendSms } from '../comms/sms';"],
  ['3', 'the router', "import { routeMessage } from '../comms/router';"],
  ['4', 'a literal collection', "db.collection('feed');"],
  ['4', 'a collection in a variable', 'db.collection(name);'],
  ['4', 'a looked-up collection', 'db.collection(COL[name]);'],
  ['4', 'a path', "db.doc('feed/x');"],
  ['4', 'a collection group', "admin.firestore().collectionGroup('entries');"],
  ['4', 'a raw archive', "import { RAW } from '../signals/raw-collections';"],
  ['4', 'the raw reader', "import { readRaw } from '../signals/raw-read';"],
  ['4', 'making a signal value', "import { mint } from '../signals/internal/mint';"],
  ['4', 'a raw archive in a new file of the signal layer', "import { RAW } from './raw-collections';", 'src/signals/planted.ts'],
  ['5', 'the way in', "import { refreshDay } from '../ingest/refresh';"],
  ['6', 'writing raw data', "db.collection(RAW.dailyMetrics).doc('x').set({});", 'src/scripts/planted.ts'],
  ['6', 'writing under raw data', "db.collection(RAW.agent_status).doc('x').collection(RAW_SUB.snapshots).add({});", 'src/scripts/planted.ts'],
  ['7', 'the sealed channel', "import { onSealedReady } from '../sealed/client';"],
];

describe('each door refuses', () => {
  it.each(VIOLATIONS)('door %s: %s', async (door, _what, code, file = NEW) => {
    expect(await lint(code, file)).toEqual([door]);
  });

  it('a violation with a comment that turns the rule off', async () => {
    expect(await lint("// eslint-disable-next-line\ndb.collection('feed');", NEW)).toContain('4');
  });
});

describe('each door allows', () => {
  it.each([
    ['the types of the SDK', "import type Anthropic from '@anthropic-ai/sdk';"],
    ['reading the queue', "db.collection(COL.tick_queue).doc('x').get();"],
    ['a data message to the phone, which tells the operator nothing', "import { sendDataMessageToDevice } from '../comms/push';"],
    ['deliver()', "import { deliver } from '../comms/deliver';"],
    ['reading a signal', "import { SignalReader } from '../signals/reader';\ndb.collection(COL.signalOutputs).doc('sleep').get();"],
  ])('%s', async (_what, code) => expect(await lint(code, NEW)).toEqual([]));
});

describe('the exemptions', () => {
  it('name files that exist and still need them, each with a reason', async () => {
    // The same rules with every door shut: what each file is refused is exactly what it is let through.
    const shut = (config as any[]).filter((c) => !c.files || c.files[0] === 'src/**/*.ts');
    const results = await new ESLint({ cwd: ROOT, overrideConfigFile: true, overrideConfig: shut }).lintFiles(['src']);
    const needed: string[] = [];
    for (const r of results) {
      const file = path.relative(path.join(ROOT, 'src'), r.filePath).split(path.sep).join('/');
      for (const door of new Set(doorsOf(r.messages))) needed.push(`${door} ${file}`);
    }
    const given = Object.entries(EXEMPT as Record<string, Record<string, string>>)
      .flatMap(([door, files]) => Object.keys(files).map((f) => `${door[0]} ${f}`));
    expect(given.sort()).toEqual(needed.sort());
    const reasons = Object.values(EXEMPT as Record<string, Record<string, string>>).flatMap((files) => Object.values(files));
    expect(reasons.filter((r) => r.trim().length < 6)).toEqual([]);
  }, 60_000);
});
