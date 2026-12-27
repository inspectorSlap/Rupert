import { describe, it, expect, vi, beforeEach } from 'vitest';

const people = vi.hoisted(() => ({ search: vi.fn(), other: vi.fn() }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/gmail/auth', () => ({ getGmailClient: () => ({}) }));
vi.mock('googleapis', () => ({ google: { people: () => ({ people: { searchContacts: people.search }, otherContacts: { search: people.other } }) } }));

import { lookupContacts, contactLookupText } from '../src/contacts/lookup';

const person = (name: string, email: string) => ({ person: { names: [{ displayName: name }], emailAddresses: [{ value: email }] } });

beforeEach(() => { people.search.mockReset(); people.other.mockReset(); });

describe('lookup_contact', () => {
  it('a revoked token is a failed lookup, and says so, never "not found"', async () => {
    people.search.mockRejectedValue(new Error('invalid_grant: Token has been expired or revoked.'));
    const r = await lookupContacts('Nikhil');
    expect(r).toEqual({ ok: false, error: 'invalid_grant: Token has been expired or revoked.' });
    const text = contactLookupText('Nikhil', r);
    expect(text).toContain('could not be searched');
    expect(text).toContain('unknown whether "Nikhil"');
    expect(text).not.toMatch(/no contacts found/i);
  });

  it('a search that ran and found nobody says no contacts found', async () => {
    people.search.mockResolvedValue({ data: { results: [] } });
    people.other.mockResolvedValue({ data: { results: [] } });
    const r = await lookupContacts('Nobody');
    expect(r).toEqual({ ok: true, contacts: [] });
    expect(contactLookupText('Nobody', r)).toBe('No contacts found for "Nobody".');
  });

  it('matches come back as name and email, from Other contacts too', async () => {
    people.search.mockResolvedValue({ data: { results: [] } });
    people.other.mockResolvedValue({ data: { results: [person('Owen Park', 'owen.park@northstar.example')] } });
    const r = await lookupContacts('Owen');
    expect(contactLookupText('Owen', r)).toBe('Owen Park: owen.park@northstar.example');
  });
});
