import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
import { shownBody } from '../src/comms/push';

describe('the notification text', () => {
  it('a text of a push\'s ordinary length is shown whole', () => {
    const body = 'A question with its options. '.repeat(34);   // 986 characters
    expect(shownBody('The Director has a question', body)).toBe(body);
  });
  it('one the message has no room for shows its start, and still fits', () => {
    expect(shownBody('t', 'é'.repeat(3000))).toHaveLength(240);
  });
});
