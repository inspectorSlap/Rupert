export type CompactionMode = 'conservative' | 'balanced' | 'aggressive';

export interface CompactionResult {
  text:     string;
  original: number;
  removed:  number;
  ratio:    number;
  fellBack: boolean;
}

const HDR_FROM  = /^\s*\**\s*From:\s/i;
const HDR_SENT  = /^\s*\**\s*(Sent|Date):\s/i;
const HDR_TO    = /^\s*\**\s*To:\s/i;
const ATTRIB    = /^\s*On\s.{5,120}\bwrote:\s*$/i;
const QUOTED    = /^\s*>/;
const SIG_NOISE = /(tel:%7[bB]|www\.[A-Za-z0-9.-]+<http|\[[A-Za-z0-9_-]+\.(png|jpe?g|gif)\]|^--\s*$)/;
const DISCLAIMER_START = /(?:this (?:e-?mail|message|information|transmission)\b[^\n]{0,120}(?:confidential|privileged|solely for use)|confidentiality notice)/i;
const DISCLAIMER_END   = /(prohibited|destroy|delete it|delete this|thank you)/i;

const MIN_KEEP_CHARS = 8;

function isHeaderQuartetAt(lines: string[], i: number): boolean {
  if (!HDR_FROM.test(lines[i] ?? '')) return false;
  const window = lines.slice(i + 1, i + 5);
  return window.some(l => HDR_SENT.test(l)) && window.some(l => HDR_TO.test(l));
}

export function stripQuotedTail(body: string, mode: CompactionMode = 'conservative'): CompactionResult {
  const original = body?.length ?? 0;
  if (!body || original === 0) {
    return { text: body ?? '', original, removed: 0, ratio: 1, fellBack: false };
  }

  const lines = body.split('\n');
  const keep: string[] = [];
  let i = 0;
  let inDisclaimer = false;
  let quotedRegionsSeen = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (!inDisclaimer && DISCLAIMER_START.test(line)) { inDisclaimer = true; i++; continue; }
    if (inDisclaimer) {
      if (DISCLAIMER_END.test(line) || line.trim() === '') inDisclaimer = false;
      i++; continue;
    }

    if (QUOTED.test(line))    { i++; continue; }
    if (SIG_NOISE.test(line)) { i++; continue; }

    if (ATTRIB.test(line))    { i++; continue; }

    if ((mode === 'aggressive' || mode === 'balanced') && isHeaderQuartetAt(lines, i)) {
      if (mode === 'balanced' && quotedRegionsSeen === 0) {
        quotedRegionsSeen++;
        keep.push(line);
        i++;
        while (i < lines.length && !isHeaderQuartetAt(lines, i)) { keep.push(lines[i] ?? ''); i++; }
        continue;
      }
      quotedRegionsSeen++;
      i++;
      while (i < lines.length && !isHeaderQuartetAt(lines, i)) i++;
      continue;
    }

    keep.push(line);
    i++;
  }

  const text = keep.join('\n').replace(/(?:[ \t]*\n){3,}/g, '\n\n').trim();

  if (text.length < MIN_KEEP_CHARS) {
    return { text: body, original, removed: 0, ratio: 1, fellBack: true };
  }

  return {
    text,
    original,
    removed: original - text.length,
    ratio:   Number((text.length / original).toFixed(4)),
    fellBack: false,
  };
}
