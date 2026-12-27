// The dashboard's chat and client data (hosting/modules/chat.js). A question or answer that used client data is never
// saved on the device. A turn the server never called temporary is saved, and never makes a later turn temporary.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Turn = Record<string, unknown>;
let stored: Map<string, string>;
let input: any;
let sent: any[];               // what chatWithRupert was sent
let calls: string[];           // every function the page called
let turns: Map<string, Turn>;  // chatTurns
let listeners: Map<string, (turn: Turn) => void>;
let answer: (data: any) => Promise<unknown>;

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const snapshot = (turn?: Turn) => ({ exists: !!turn, data: () => turn });
const saved = () => JSON.parse(stored.get('rupert_chat_v1') ?? '[]').map((m: any) => m.content);
const allSaved = () => JSON.stringify([...stored.values()]);
const history = (i: number) => sent[i].history.map((m: any) => [m.content, !!m.transient]);

/** The server writes this turn's record. */
async function record(id: string, turn: Turn) {
  turns.set(id, { ...turns.get(id), ...turn });
  listeners.get(id)?.(turns.get(id)!);
  await flush();
}
async function open() {
  vi.resetModules();
  listeners = new Map();
  await import('../hosting/modules/chat.js' as string);
  await flush();
}
async function ask(text: string) {
  input.value = text;
  void (globalThis as any).window.sendChatMessage();
  await flush();
  return sent.at(-1).requestId as string;
}

beforeEach(async () => {
  stored = new Map(); sent = []; calls = []; turns = new Map();
  answer = () => Promise.reject(new Error('internal'));
  input = { value: '', style: {}, addEventListener() {}, focus() {} };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k),
  });
  vi.stubGlobal('window', { dispatchEvent() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  vi.stubGlobal('document', { getElementById: (id: string) => (id === 'chat-input' ? input : null), querySelector: () => null });
  vi.stubGlobal('firebase', {
    auth: () => ({ onAuthStateChanged() {} }),
    functions: () => ({ httpsCallable: (name: string) => (data: any) => {
      calls.push(name);
      if (name !== 'chatWithRupert') return Promise.resolve({ data: {} });
      sent.push(data);
      return answer(data);
    } }),
    firestore: () => ({ collection: () => ({ doc: (id: string) => ({
      onSnapshot(next: (s: unknown) => void) {
        listeners.set(id, turn => next(snapshot(turn)));
        next(snapshot(turns.get(id)));
        return () => listeners.delete(id);
      },
      get: async () => snapshot(turns.get(id)),
    }) }) }),
  });
  await open();
});

const replies = (text: string, extra = {}) => () => Promise.resolve({ data: { text, ...extra } });

describe('a chat turn that fails', () => {
  it('is saved, and leaves the next turns ordinary', async () => {
    const id = await ask('How did I sleep?');
    await record(id, { status: 'failed', error: 'down', transient: false, message: 'How did I sleep?' });
    expect(saved()).toEqual(['How did I sleep?']);

    answer = replies('Well.');
    await ask('And now?');
    expect(history(1)).toEqual([['How did I sleep?', false]]);
    expect(saved()).toEqual(['How did I sleep?', 'And now?', 'Well.']);
  });

  it('that the server never spoke about is not saved, and still leaves the next turns ordinary', async () => {
    vi.useFakeTimers();
    try {
      const id = await ask('How did I sleep?');
      await record(id, { status: 'working', message: '', steps: ['Checking…'] });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    } finally { vi.useRealTimers(); }
    expect(allSaved()).not.toContain('How did I sleep?');

    answer = replies('Well.');
    await ask('And now?');
    expect(history(1)).toEqual([['How did I sleep?', false]]);
    expect(saved()).toEqual(['And now?', 'Well.']);
  });

  it('after it used client data is never saved, and the next turn stays temporary', async () => {
    const id = await ask('Client sales?');
    await record(id, { transient: true });
    await record(id, { status: 'failed', error: 'down' });
    answer = replies('More.', { transient: true });
    await ask('And last week?');
    expect(history(1)).toEqual([['Client sales?', true]]);
    expect(allSaved()).not.toMatch(/Client sales|last week|More/);
  });
});

describe('client data', () => {
  it('is never saved, while the ordinary turns around it are', async () => {
    answer = replies('Well.');
    await ask('How did I sleep?');
    answer = replies('73429', { transient: true });
    await ask('Client sales?');
    expect(saved()).toEqual(['How did I sleep?', 'Well.']);
    expect(allSaved()).not.toMatch(/Client sales|73429/);
    await ask('And last week?');
    expect(history(2)).toEqual([['How did I sleep?', false], ['Well.', false], ['Client sales?', true], ['73429', true]]);
  });

  it('a card reply is applied after an ordinary answer, never after a temporary one', async () => {
    const { rupertChat } = (globalThis as any).window;
    rupertChat.openSide('card-1', { kind: 'card', title: 'Sleep', text: '' });
    answer = replies('73429', { transient: true });
    await ask('Client sales?');
    expect(calls).not.toContain('processCardReply');
    rupertChat.openSide('card-2', { kind: 'card', title: 'Sleep', text: '' });
    answer = replies('Noted.');
    await ask('Stop telling me that');
    expect(calls).toContain('processCardReply');
  });

  it('says so at once when the request drops and the answer went with it', async () => {
    const id = await ask('Client sales?');
    await record(id, { transient: true, status: 'done', reply: '' });
    expect(stored.has('rupert_chat_pending_v1')).toBe(false);   // no longer waiting
    expect(allSaved()).not.toContain('Client sales');
  });
});

describe('the app closing before the answer', () => {
  beforeEach(() => { answer = () => new Promise(() => {}); });

  it('saves the question with its answer once the server has kept it', async () => {
    const id = await ask('How did I sleep?');
    expect(allSaved()).not.toContain('How did I sleep?');   // not known yet
    await open();
    await record(id, { status: 'done', reply: 'Well.', message: 'How did I sleep?' });
    expect(saved()).toEqual(['How did I sleep?', 'Well.']);

    answer = replies('Yes.');
    await ask('Sure?');
    expect(history(1)).toEqual([['How did I sleep?', false], ['Well.', false]]);
  });

  it('puts the question back when it is opened again much later', async () => {
    const id = await ask('How did I sleep?');
    await record(id, { status: 'done', reply: 'Well.', message: 'How did I sleep?' });
    stored.set('rupert_chat_v1', JSON.stringify([{ role: 'assistant', content: 'A later notice', sentAt: '2999-01-01T00:00:00.000Z' }]));
    stored.set('rupert_chat_pending_v1', JSON.stringify({ requestId: id, at: Date.now() - 3_600_000, conv: 'main', sessionId: stored.get('rupert_chat_conv_id') }));
    await open();
    expect(saved()).toEqual(['How did I sleep?', 'A later notice']);
    expect(stored.has('rupert_chat_pending_v1')).toBe(false);
  });

  it('puts nothing back when the turn used client data, or the conversation was cleared', async () => {
    const id = await ask('Client sales?');
    await open();
    await record(id, { transient: true, status: 'done', reply: '' });
    expect(saved()).toEqual([]);
    expect(allSaved()).not.toContain('Client sales');

    const next = await ask('How did I sleep?');
    (globalThis as any).window.clearChat();
    await open();
    await record(next, { status: 'failed', error: 'down', transient: false, message: 'How did I sleep?' });
    expect(saved()).toEqual([]);
  });
});
