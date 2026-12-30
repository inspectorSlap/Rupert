// Who may call the house endpoint. Each channel has its own credential, stored only as a SHA-256: the document id is the
// hash of a random token, so a lookup is one read and the store never holds a usable secret. Rotation is two live
// documents for the change-over, then `notAfter` on the old one.
import { createHash, randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COL } from '../firestore/collections';

/** The channels of Rupert-Surfaces docs/integration/ruperthome-agent-guide.md that are built here, and `cart`: the Claude task
 *  that reads the Instacart cart (groceries/cart.ts), which can send a cart and nothing else. `recipes` can send the recipes and read nothing. */
export const CHANNELS = ['home-data', 'groceries', 'cart', 'recipes'] as const;
export type Channel = (typeof CHANNELS)[number];

export const HouseCredentialSchema = z.strictObject({
  home: z.string().regex(/^[a-z0-9-]{1,32}$/),
  channel: z.enum(CHANNELS),
  /** ISO time after which the credential is refused; null while it is current. */
  notAfter: z.iso.datetime().nullable(),
});
export type HouseCredential = z.infer<typeof HouseCredentialSchema>;

/** 256 bits or more, base64url: enough that a plain hash is safe to store. */
const TOKEN = /^Bearer ([A-Za-z0-9_-]{43,128})$/;
export const credentialId = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Issue a credential. `save` is handed the token, once, before the record exists: nothing is live that was not saved. */
export async function mintHouseCredential(db: Firestore, home: string, channel: string, save: (token: string) => void): Promise<{ id: string }> {
  const record = HouseCredentialSchema.parse({ home, channel, notAfter: null });
  const token = randomBytes(32).toString('base64url');
  save(token);
  const id = credentialId(token);
  await db.collection(COL.houseCredentials).doc(id).create(record);
  return { id };
}

/** The home this request speaks for, or null. */
export async function authorizeHouse(db: Firestore, authorization: string | undefined, channel: Channel, nowMs: number): Promise<string | null> {
  const token = TOKEN.exec(authorization ?? '')?.[1];
  if (!token) return null;
  const doc = await db.collection(COL.houseCredentials).doc(credentialId(token)).get();
  const cred = HouseCredentialSchema.safeParse(doc.data());
  if (!cred.success || cred.data.channel !== channel) return null;
  if (cred.data.notAfter !== null && Date.parse(cred.data.notAfter) <= nowMs) return null;
  return cred.data.home;
}
