import * as logger from 'firebase-functions/logger';

export interface TranscriptionOptions {
  audioBuffer: Buffer;
  mimeType:    string;
  language?:   string;
  model?:      string;
  diarize?:    boolean;
}

export interface TranscriptionResult {
  transcript: string;
  confidence: number;
  duration?:  number;
  speakers?:  Array<{
    speaker:    number;
    transcript: string;
    start:      number;
    end:        number;
  }>;
}

export async function transcribeAudio(options: TranscriptionOptions): Promise<TranscriptionResult> {
  logger.warn('transcribeAudio called but Deepgram integration is not yet implemented');
  throw new Error('Deepgram transcription not yet implemented — see voice/transcription.ts');
}
