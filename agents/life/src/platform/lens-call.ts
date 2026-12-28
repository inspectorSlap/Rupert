import type Anthropic from '@anthropic-ai/sdk';
import { settings } from '../profile/settings';
import { modelInputInLocalTime } from './local-time';

export interface LensRequest {
  transient?: boolean;
  intent: string;
  billingIntent?: string;
  system: string;
  user?: string;
  messages?: Anthropic.MessageParam[];
  tools?: Anthropic.Tool[];
  toolChoice?: Anthropic.ToolChoice;
  model: string;
  pinModel?: boolean;
  maxTokens?: number;
  substrate?: Record<string, string | number | boolean | null | undefined>;
  correlationId: string;
  runMode?: 'production' | 'eval' | 'test' | 'replay';
  timeoutMs?: number;
  callSiteDepth?: number;

}

export interface LensResponse {
  ok: boolean;
  content: Anthropic.ContentBlock[];
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  model: string;
  surfaceId: string;
  correlationId: string;
  pathTaken: string;
  durationMs: number;
  keyUsed: string;
  eventId?: string;
  lensError?: string;
}

// Private hosts attach their own rubric objects inside this binding.
export type LifeModel = (surfaceId: string, request: LensRequest) => Promise<LensResponse>;
let model: LifeModel | undefined;
export function bindLifeModel(call: LifeModel): void { model = call; }
export function lensCall(surfaceId: string, request: LensRequest): Promise<LensResponse> {
  if (!model) throw new Error('A Life model binding is required for ' + surfaceId);
  // The servers run in UTC. Everything the model reads goes in on the local clock, whoever wrote it.
  return model(surfaceId, modelInputInLocalTime(request, settings.static.timezone));
}
