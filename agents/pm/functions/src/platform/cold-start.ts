import * as logger from 'firebase-functions/logger';

const LOADED_AT = Date.now();
const MAX_MARKS = 40;
let reported = false;
const marks: string[] = [];

export const instanceAgeMs = (): number => Date.now() - LOADED_AT;

export function coldMark(stage: string): void {
  if (!reported && marks.length < MAX_MARKS) marks.push(`${stage}@${instanceAgeMs()}`);
}

export function withColdTiming<A extends unknown[], R>(entryPoint: string, fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    coldMark(`${entryPoint} start`);
    try {
      return await fn(...args);
    } finally {
      if (!reported) {
        reported = true;
        logger.info('cold start timing', { entryPoint, marks, totalMs: instanceAgeMs() });
      }
    }
  };
}
