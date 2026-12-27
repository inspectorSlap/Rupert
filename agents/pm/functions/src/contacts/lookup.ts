import { google } from 'googleapis';
import { getGmailClient } from '../gmail/auth';
import * as logger from 'firebase-functions/logger';
import { op } from '../profile/settings';

export interface Contact {
  name:   string;
  emails: string[];
  org?:   string;
  title?: string;
}

export type ContactLookup = { ok: true; contacts: Contact[] } | { ok: false; error: string };

export async function lookupContacts(query: string): Promise<ContactLookup> {
  const auth   = getGmailClient();
  const people = google.people({ version: 'v1', auth });

  function parsePerson(person: any): Contact | null {
    const name   = person.names?.[0]?.displayName ?? '';
    const emails = (person.emailAddresses ?? []).map((e: any) => e.value ?? '').filter(Boolean);
    if (!emails.length) return null;
    const contact: Contact = { name, emails };
    const org   = person.organizations?.[0]?.name;
    const title = person.organizations?.[0]?.title;
    if (org)   contact.org   = org;
    if (title) contact.title = title;
    return contact;
  }

  try {
    const res = await people.people.searchContacts({
      query,
      readMask: 'names,emailAddresses,organizations',
      pageSize: 10,
    });

    const contacts: Contact[] = [];
    for (const r of (res.data.results ?? [])) {
      if (!r.person) continue;
      const c = parsePerson(r.person);
      if (c) contacts.push(c);
    }

    if (contacts.length) return { ok: true, contacts };

    try {
      const other = await people.otherContacts.search({
        query,
        readMask: 'names,emailAddresses,organizations',
        pageSize: 10,
      });
      for (const r of (other.data.results ?? [])) {
        if (!r.person) continue;
        const c = parsePerson(r.person);
        if (c) contacts.push(c);
      }
    } catch (otherErr: any) {
      logger.info('Other contacts search skipped', { err: otherErr.message });
    }

    return { ok: true, contacts };

  } catch (err: any) {
    logger.warn('Contact lookup failed', { query, err: err.message });
    return { ok: false, error: String(err?.message ?? err) };
  }
}

export function contactLookupText(query: string, r: ContactLookup): string {
  if (!r.ok) return `Google Contacts could not be searched (${r.error.slice(0, 200)}), so it is unknown whether "${query}" is in ${op.name}'s contacts.`;
  if (!r.contacts.length) return `No contacts found for "${query}".`;
  return r.contacts.map(c => `${c.name}${c.org ? ` (${c.org})` : ''}: ${c.emails.join(', ')}`).join('\n');
}
