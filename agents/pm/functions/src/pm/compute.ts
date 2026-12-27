import { randomUUID } from 'node:crypto';
import { connect } from './http.js';
import { pythonRequest, pythonReply } from './python.js';

// The PM host supplies its Exchange credential. No compute URL or worker identity.
export function pmCompute(exchangeUrl: string, key: string) {
  const exchange = connect(exchangeUrl, { id: 'rupert-pm', key });
  return async (scriptId: string, inputs: Record<string, unknown>, requestId: string = randomUUID()) => {
    const payload = pythonRequest.parse({ requestId, scriptId, inputs });
    const receipt = await exchange.send({
      type: 'PYTHON_REQUEST',
      payload,
      correlationId: requestId,
      idempotencyKey: 'python-' + requestId,
      mode: 'production',
    });
    if (receipt?.status !== 'done') throw Error('Life did not return a new approved result');
    const reply = pythonReply.parse(receipt.reply);
    if (reply.requestId !== requestId) throw Error('Unmatched compute reply');
    return reply.result;
  };
}
