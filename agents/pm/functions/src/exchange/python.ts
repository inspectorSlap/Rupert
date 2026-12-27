import { pmCompute } from '../pm/compute';
import { exchangeApiKey } from './key';

// Asks Life to run one of its approved Python scripts.
export async function requestPython(scriptId: string, inputs: Record<string, unknown>, requestId?: string): Promise<Record<string, unknown>> {
  const url = process.env.PM_PYTHON_EXCHANGE_URL?.trim();
  if (!url) throw new Error('Python requests are off. Set PM_PYTHON_EXCHANGE_URL to turn them on.');
  return pmCompute(url, await exchangeApiKey())(scriptId, inputs, requestId);
}
