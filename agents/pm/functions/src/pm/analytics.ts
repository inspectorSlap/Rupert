import { z } from 'zod';

const inquiry = z.strictObject({ requestId: z.uuid(), query: z.string().trim().min(1) });
const answer = z.strictObject({
  requestId: z.uuid(),
  transient: z.literal(true),
  columns: z.array(z.string()).min(1),
  rows: z.array(z.array(z.string().nullable())),
});
export type Inquiry = z.infer<typeof inquiry>;

// The PM host binds its own authorized query and report implementation here.
// The host must authenticate Exchange before dispatch, as for ClickUp queries.
export async function handlePmAnalytics(
  command: unknown,
  report: (query: string) => Promise<{ columns: string[]; rows: (string | null)[][] }>,
) {
  const { payload } = z
    .object({
      type: z.literal('BIGQUERY_QUERY'),
      fromAgentId: z.literal('rupert-life'),
      payload: inquiry,
    })
    .parse(command);
  return {
    ok: true,
    reply: answer.parse({
      ...(await report(payload.query)),
      requestId: payload.requestId,
      transient: true,
    }),
  };
}
