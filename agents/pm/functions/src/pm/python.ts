import { z } from 'zod';

export const pythonRequest = z.strictObject({
  requestId: z.uuid(),
  scriptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  inputs: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), z.json()),
});
export const pythonReply = z.strictObject({
  requestId: z.uuid(),
  result: z.record(z.string(), z.json()),
});
