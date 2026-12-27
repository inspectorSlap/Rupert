import { z } from 'zod';
import { sendCommand } from '../exchange/se-client';
import { randomUUID } from 'node:crypto';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

// Preserve explicit routing for existing clients.
export function workQuestion(message: string, target?: unknown): string | undefined {
  if (target === 'rupert-pm') return message.trim();
  return /^\/pm\s+/i.test(message.trim()) ? message.trim().slice(4).trim() : undefined;
}

export async function pmAnalytics(query: string) {
  if (process.env.LIFE_PM_ANALYTICS !== 'true') throw Error('PM analytics disabled');
  const requestId = randomUUID();
  const { reply } = await sendCommand(
    'BIGQUERY_QUERY',
    { requestId, query },
    {
      to: 'rupert-pm',
      timeoutMs: 295000,
      idempotencyKey: 'bigquery-' + requestId,
      transient: true,
    },
  );
  const { rows, columns } = z
    .strictObject({
      requestId: z.literal(requestId),
      transient: z.literal(true),
      columns: z.array(z.string()).min(1),
      rows: z.array(z.array(z.string().nullable())),
    })
    .parse(reply);
  if (rows.some((r) => r.length !== columns.length)) throw Error('PM report has inconsistent rows');
  await db.collection(COL.pmRequests).doc(requestId).create({
    source: 'rupert-pm',
    rowCount: rows.length,
    at: admin.firestore.FieldValue.serverTimestamp(),
    transient: true,
  });
  return {
    data: rows.map(row => Object.fromEntries(columns.map((key, i) => [key, row[i]]))),
  };
}
