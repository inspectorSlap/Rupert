/**
 * Unit tests are hermetic: no network. The live lens client sends a span to Google Cloud Trace with this
 * machine's Google credentials, and the OTLP exporter uses node's http module, which a stubbed fetch never
 * sees. So no unit test gets Google credentials: a live client here sends its event to the (fake) lens only,
 * exactly as it does in production when Cloud Trace auth fails. A test of the trace channel injects its own
 * headers and a local receiver (lens-call.test.ts).
 */
import { vi } from 'vitest';

vi.mock('google-auth-library', () => ({
  GoogleAuth: class {
    async getAccessToken(): Promise<string> { throw new Error('no Google credentials in unit tests'); }
  },
}));
