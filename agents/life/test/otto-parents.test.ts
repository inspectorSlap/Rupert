import './fixtures/profile';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ otto: {} as Record<string, unknown>, down: false }));
vi.mock('../src/signals/reader', () => ({
  SignalReader: { current: vi.fn(async () => { if (world.down) throw new Error('down'); return { value: { agents: { rupert_otto: world.otto } } }; }) },
}));

import { ottoParents } from '../src/otto/parents';
import { toolsFor } from '../src/chat/rupert';
import { settings } from '../src/profile/settings';

const USUAL = [{ id: 'dad', name: 'Dad' }, { id: 'mom', name: 'Mom' }];
const THREE = [{ id: 'papa', name: 'Papa' }, { id: 'nana', name: 'Granny' }, { id: 'sam', name: 'Sam' }];
const messageTool = async () => toolsFor('dashboard', await ottoParents()).find(t => t.name === settings.childMessageTool)!;
beforeEach(() => { world.otto = {}; world.down = false; });

describe('the message tool offers the parents Otto has', () => {
  it('Dad and Mom from an Otto who does not say, or when his report cannot be read', async () => {
    const usual = await messageTool();
    expect(usual.input_schema.properties).toMatchObject({ from: { enum: ['dad', 'mom'], description: 'Who it is from. Default dad.' } });
    expect(usual.description).toContain('a short message from Dad or Mom on');
    world.down = true;
    expect(await ottoParents()).toEqual(USUAL);
  });
  it('their own ids and names once he reports them', async () => {
    world.otto = { parents: THREE };
    const tool = await messageTool();
    expect(tool.input_schema.properties).toMatchObject({ from: { enum: ['papa', 'nana', 'sam'], description: 'Who it is from: papa is Papa, nana is Granny, sam is Sam. Default papa.' } });
    expect(tool.description).toContain('from Papa, Granny or Sam on');
    world.otto = { parents: [{ id: 'sam', name: 'Sam' }] };
    expect((await messageTool()).description).toContain('a short message from Sam on');
  });
});

it("the Otto page's message tile has a button for each, and none for one", () => {
  const page = readFileSync(join(__dirname, '../hosting/modules/otto.js'), 'utf8').replace(/^export /gm, '');
  const buttons = (parents?: object[]) => {
    const context = { sched: { parents }, tile: '' };
    runInNewContext(`${page}\n_sched = sched; tile = messageTile();`, context);
    return [...(context.tile.split('data-seg="ctx"')[0]!).matchAll(/data-v="([^"]+)">([^<]+)</g)].map(m => `${m[1]}:${m[2]}`);
  };
  expect(buttons()).toEqual(['dad:Dad', 'mom:Mom']);
  expect(buttons(THREE)).toEqual(['papa:Papa', 'nana:Granny', 'sam:Sam']);
  expect(buttons([{ id: 'sam', name: 'Sam' }])).toEqual([]);
});
