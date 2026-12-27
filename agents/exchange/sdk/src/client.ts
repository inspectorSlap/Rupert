import type {
  PostCommandRequest,
  PostCommandResponse,
  GetStateResponse,
  SystemState,
  Command,
  CommandType,
  CommandPayload,
} from './types';

export interface SwarmExchangeConfig {
  baseUrl: string;      // e.g. https://exchange.example.invalid
  apiKey: string;       // agent's API key
  /** Default `production`. The Exchange honours the other modes only from the agents it trusts to test (platform/context.ts). */
  runMode?: Command['runMode'];
}

export class SwarmExchangeClient {
  private baseUrl: string;
  private apiKey: string;
  private runMode: Command['runMode'];

  constructor(config: SwarmExchangeConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.apiKey = config.apiKey;
    this.runMode = config.runMode ?? 'production';
  }

  private async request<T>(path: string, method: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-swarm-api-key': this.apiKey,
        'x-rupert-run-mode': this.runMode,   // postCommand refuses a command without it
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(`SwarmExchange ${method} ${path} → ${res.status}: ${JSON.stringify(err)}`);
    }
    return res.json() as Promise<T>;
  }

  async postCommand(
    type: CommandType,
    payload: CommandPayload,
    idempotencyKey?: string
  ): Promise<PostCommandResponse> {
    const key = idempotencyKey ?? `${type}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return this.request<PostCommandResponse>('/postCommand', 'POST', {
      type,
      idempotencyKey: key,
      payload,
    } satisfies PostCommandRequest);
  }

  async getState(): Promise<SystemState> {
    const res = await this.request<GetStateResponse>('/getState', 'GET');
    return res.state;
  }

  async heartbeat(): Promise<void> {
    await this.request<{ ok: boolean }>('/heartbeat', 'POST');
  }
}
