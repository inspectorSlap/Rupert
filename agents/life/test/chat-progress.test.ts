// Each chat request has its own document with plain-language steps and the reply, so a dropped request still gets its answer.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
import { toolStatus, toolFailed } from '../src/chat/progress';

const read = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8');

describe('what the operator sees while waiting', () => {
  it('a known tool reads as plain language', () => {
    expect(toolStatus('set_stop_place')).toBe('Saving that place…');
    expect(toolStatus('log_life_event')).toBe('Logging that…');
  });
  it('an unknown tool still says something', () => expect(toolStatus('hn_search')).toMatch(/^Working on it \(hn search\)/));
  it('a failed tool result is recognized', () => {
    expect(toolFailed(JSON.stringify({ ok: false, error: 'unknown stopId (last 30 days) — call get_location first' }))).toBe(true);
    expect(toolFailed('Tool error: boom')).toBe(true);
    expect(toolFailed(JSON.stringify({ ok: true }))).toBe(false);
    expect(toolFailed('plain text result')).toBe(false);
  });
});

describe('wiring', () => {
  it('the chat function fills the turn doc: start, steps, done/failed', () => {
    const idx = read('../src/index.ts');
    expect(idx).toMatch(/const turn = new ChatTurn\(/);
    expect(idx).toMatch(/onStep: s => turn\.step\(s\)/);
    expect(idx).toMatch(/turn\.done\(result\.text/);
    expect(idx).toMatch(/turn\.fail\(/);
  });
  it('the web app waits on the turn doc, so a dropped request still gets its answer', () => {
    const js = read('../hosting/modules/chat.js');
    expect(js).toMatch(/collection\('chatTurns'\)\.doc\(requestId\)\.onSnapshot/);
    expect(js).toMatch(/Connection dropped — Rupert is still working/);
    expect(js).toMatch(/_resumePendingTurn/);
  });
  it('the running chat ends only on Clear: no idle clock, and Clear ends the id with the history', () => {
    const js = read('../hosting/modules/chat.js');
    expect(js).not.toMatch(/CONV_IDLE_MS|IDLE/);                       // no idle reset of the main conversation
    expect(js).toMatch(/function clearMain\(\) \{[\s\S]{0,400}main\.convId = null;[\s\S]{0,200}removeItem\(CONV_ID_KEY\)/);
    // the main chat sends its own id; a side chat sends its own, and its card rides with its FIRST message only
    expect(js).toMatch(/const sessionId = conv === main \? _mainConvId\(\) : conv\.convId;/);
    expect(js).toMatch(/const cardContext = conv !== main && !conv\.cardSent \? conv\.card : null;/);
    expect(js).toMatch(/history: conv\.history\.slice\(/);              // a conversation's own history, never another's
  });
  it("a card's chat opens a side chat, and the card shows it", () => {
    const app = read('../hosting/app.js');
    expect(app).toMatch(/function discussCard[\s\S]{0,300}window\.rupertChat\?\.openSide\(/);
    expect(app).toMatch(/function _chatCtl\(key, topic\)[\s\S]{0,200}sideFor\(key\)[\s\S]{0,200}In side chat/);
  });
  it('the web app may read the turn docs (and only read)', () => expect(read('../firestore.rules.template')).toMatch(/match \/chatTurns\/\{id\}\s+\{ allow read: if isOperator\(\); allow write: if false; \}/));
});
