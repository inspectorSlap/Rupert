import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { parseAddNoteRequest } from '../src/services/notes';

const operationId = randomUUID();

it('normalizes whitespace and UUID case and accepts a 500-character body', () => {
  const body = 'a'.repeat(500);
  expect(parseAddNoteRequest({ note: { body: `  ${body}  `, operationId: operationId.toUpperCase() } })).toEqual({ body, operationId });
});

it.each([
  undefined, null, {}, { body: 123, operationId }, { body: [], operationId }, { body: ' ', operationId },
  { body: 'a'.repeat(501), operationId }, { body: 'note', operationId: 'invalid' }, { body: 'note' },
  { body: 'note', operationId, deviceUid: 'fake' },
])('rejects invalid input before any database work (%j)', input => {
  expect(() => parseAddNoteRequest({ note: input })).toThrow(expect.objectContaining({ code: 'invalid-argument' }));
});

it.each([
  null, {}, { note: null }, { body: 'old note' }, { body: 'bare note', operationId },
  { body: 'mixed', note: { body: 'wrapped note', operationId } },
  { operationId, note: { body: 'wrapped note', operationId } },
])('rejects malformed, legacy and mixed callable envelopes (%j)', input => {
  expect(() => parseAddNoteRequest(input)).toThrow(expect.objectContaining({ code: 'invalid-argument' }));
});
