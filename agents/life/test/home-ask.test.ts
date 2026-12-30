import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendCommand = vi.fn(), agentInUse = vi.fn();
vi.mock('../src/exchange/se-client', () => ({ sendCommand: (...a: unknown[]) => sendCommand(...a) }));
vi.mock('../src/swarm/in-use', () => ({ agentInUse: (...a: unknown[]) => agentInUse(...a) }));
import { askGroceries, HOME_NOT_IN_USE } from '../src/home/ask';
import { toolFailed } from '../src/chat/progress';

beforeEach(() => { sendCommand.mockReset(); agentInUse.mockReset().mockResolvedValue(true); });

describe('asking Home about the groceries', () => {
  it('passes the question on, with the words to look for, and gives his answer back', async () => {
    sendCommand.mockResolvedValue({ commandId: 'c', status: 'accepted', reply: { list: [] } });
    expect(await askGroceries('  plums ')).toBe('{"list":[]}');
    expect(sendCommand).toHaveBeenLastCalledWith('HOME_QUERY', { ask: 'groceries', find: 'plums' }, { to: 'rupert-home', timeoutMs: 30_000 });
    await askGroceries(' ');
    expect(sendCommand.mock.lastCall![1]).toEqual({ ask: 'groceries' });
  });

  it('says so when Home is not here, does not answer or can not be asked, so none reads as an empty list', async () => {
    sendCommand.mockResolvedValue({ commandId: 'c9', status: 'accepted' });
    expect(await askGroceries()).toContain('Home sent no answer (c9)');
    sendCommand.mockRejectedValue(new Error('HTTP 503'));
    const failed = await askGroceries();
    expect([toolFailed(failed), failed.includes('HTTP 503')]).toEqual([true, true]);
    agentInUse.mockResolvedValue(false); sendCommand.mockClear();
    expect(await askGroceries()).toBe(HOME_NOT_IN_USE);
    expect(sendCommand).not.toHaveBeenCalled();
  });
});
