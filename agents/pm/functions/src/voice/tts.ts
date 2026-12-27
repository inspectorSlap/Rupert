import * as logger from 'firebase-functions/logger';

export interface TTSOptions {
  text:     string;
  voiceId?: string;
  model?:   string;
}

export interface TTSResult {
  audioBuffer: Buffer;
  mimeType:    'audio/mpeg';
  durationMs?: number;
}

export async function synthesizeSpeech(options: TTSOptions): Promise<TTSResult> {
  logger.warn('synthesizeSpeech called but ElevenLabs integration is not yet implemented');
  throw new Error('ElevenLabs TTS not yet implemented — see voice/tts.ts');
}
