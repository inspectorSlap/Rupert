import { z } from 'zod';
import { approvedScript, digest, runScript } from './sandbox-client';

const request = z.strictObject({
  requestId: z.string().uuid(),
  scriptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  inputs: z.record(z.string(), z.unknown()),
});

type Request = z.infer<typeof request>;
// Only the trusted Life host can supply a decision function and select which
// result fields PM receives. The request never chooses code or Life data sources.
type Decide = (
  job: Readonly<Request & { code: string; sha256: string }>,
) => Promise<null | { fields: readonly string[] }>;

export async function handlePmCompute(authenticatedSender: string, body: unknown, decide: Decide) {
  if (authenticatedSender !== 'rupert-pm') throw Error('PM identity required');
  const job = request.parse(structuredClone(body));
  const { code } = await approvedScript(job.scriptId);
  const sha256 = digest(code);
  const decision = await decide({ ...structuredClone(job), code, sha256 });
  if (!decision?.fields.length) throw Error('Life approval required');
  const result = await runScript(
    job.scriptId,
    job.inputs,
    60,
    { agent: 'rupert-pm', surface: 'life.pm-compute', turn: job.requestId },
    sha256,
  );
  if (!result.ok) throw Error('Computation failed');
  const values = z.record(z.string(), z.unknown()).parse(result.result);
  return Object.fromEntries(
    decision.fields.filter((k) => Object.prototype.hasOwnProperty.call(values, k)).map((k) => [k, values[k]]),
  );
}
