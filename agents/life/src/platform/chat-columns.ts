// Derive chat event metadata without invoking any scoring service.
export const CHAT_TOPIC_KEYWORDS: Record<string, RegExp[]> = {

  sleep:            [/\bsleep(ing)?\b/i, /\bslept\b/i, /\bnap\b/i, /\bREM\b/i, /\bdeep sleep\b/i],
  HRV:              [/\bHRV\b/i, /\bheart rate variability\b/i],
  heart_rate:       [/\bheart rate\b(?!\s*variability)/i, /\bresting HR\b/i, /\bpulse\b/i, /\bbpm\b/i],
  steps:            [/\bsteps?\b/i, /\bstep count\b/i, /\bwalked\b/i, /\bactivity level\b/i],
  weight:           [/\bweight\b/i, /\bBMI\b/i, /\blbs?\b/i, /\bkg\b/i, /\bpound/i],
  body_composition: [/\bbody comp/i, /\bmuscle mass\b/i, /\bbody fat\b/i, /\blean mass\b/i],

  space_weather:    [/\bspace weather\b/i, /\bgeomagnetic\b/i, /\baurora\b/i, /\bstorm\b(?=.*\b(magnetic|solar))/i],
  Kp:               [/\bKp\b/i, /\bK-index\b/i, /\bK index\b/i],
  Bz:               [/\bBz\b/i],
  solar_wind:       [/\bsolar wind\b/i],
  local_weather:    [/\bweather\b(?!\s*(satellite|station))/i, /\btemperature\b/i, /\brain\b/i, /\bforecast\b/i],
  UV:               [/\bUV\b/i, /\bultraviolet\b/i],

  location:         [/\blocation\b/i, /\bwhere is\b/i, /\bwhere am\b/i],
  current_location: [/\bwhere am I\b/i, /\bmy location\b/i, /\bcurrent location\b/i],
  where_been:       [/\bwhere.*(been|was|went)\b/i, /\bplaces I('ve)? been\b/i],
  travel_history:   [/\btravel history\b/i, /\btrip(s)?\b/i, /\brecent travel/i],

  research_programs:[/\bresearch program/i, /\bcorrelation study\b/i, /\bresearch project/i],
  research_status:  [/\bresearch status\b/i, /\bhypothesis (test|result)/i, /\bstudy result/i],
  active_research:  [/\bactive research\b/i, /\brunning (research|correlation)/i],




  reminder_request: [/\bremind me\b/i, /\bset (a |an |up a )?reminder\b/i, /\bcreate (a )?reminder\b/i],
};

export const NUMERIC_WORK_PATTERNS: RegExp[] = [
  /\bcalculat/i,      // calculate, calculation, calculating
  /\bcompute\b/i,
  /\bhow (much|many)\b/i,
  /\bwhat's the (total|sum|average|mean|median|max|min)/i,
  /\btotal\b/i,
  /\bsum\b/i,
  /\baverage\b/i,
  /\bmean\b(?! (that|the))/i,
  /\bmedian\b/i,
  /\bstdev\b/i, /\bstd\b/i, /\bstandard deviation\b/i,
  /\bvariance\b/i,
  /\bpercent(age)?\b/i, /\b%\b/,
  /\bratio\b/i,
  /\bdifference between\b/i,
  /\bcompare(d)?\b/i,
  /\bstatistic/i,
  /\bcorrelat/i,
  /\btrend\b/i,
  /\bregression\b/i,
  /\bmaximum\b/i, /\bminimum\b/i,
  /\bhistogram\b/i,
  /\bchart\b/i, /\bplot\b/i, /\bgraph\b/i,
];


export const EXPLICIT_COMPUTE_REQUEST_RE = /\b(calculate|compute|analyze|run)\b/i;

export function detectExplicitComputeRequest(userText: string): boolean {
  return EXPLICIT_COMPUTE_REQUEST_RE.test(userText);
}

export function extractChatUserText(messagesOrString: any): string {
  if (typeof messagesOrString === 'string') return messagesOrString;
  if (!Array.isArray(messagesOrString)) return '';













  for (let i = messagesOrString.length - 1; i >= 0; i--) {
    const m = messagesOrString[i];
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string' && m.content.trim()) return m.content;
    if (Array.isArray(m.content)) {
      const textParts: string[] = [];
      for (const b of m.content) {
        if (b?.type === 'text' && typeof b.text === 'string') textParts.push(b.text);
      }
      if (textParts.length > 0) return textParts.join('\n');
    }
  }
  return '';
}

export function classifyChatQueryTopics(userText: string): string {
  const hits: string[] = [];
  for (const [topic, patterns] of Object.entries(CHAT_TOPIC_KEYWORDS)) {
    if (patterns.some(re => re.test(userText))) hits.push(topic);
  }
  return hits.length > 0 ? hits.join(',') : 'other';
}

export function detectHasNumericWork(userText: string): boolean {
  return NUMERIC_WORK_PATTERNS.some(re => re.test(userText));
}


export function extractExchangeToolInvocations(messages: any, rawContent: any[]): string {
  const names: string[] = [];
  const collect = (blocks: any): void => {
    if (!Array.isArray(blocks)) return;
    for (const b of blocks) {
      if (b && b.type === 'tool_use' && typeof b.name === 'string' && !names.includes(b.name)) {
        names.push(b.name);
      }
    }
  };

  if (Array.isArray(messages)) {
    for (const m of messages) {
      if (m?.role === 'assistant') collect(m.content);
    }
  }

  collect(rawContent);
  return names.join(',');
}
