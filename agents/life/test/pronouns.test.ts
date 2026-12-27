import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import defaults from '../src/profile/defaults.json';

// Loading the prompts again for other words would open the database twice.
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));

const HE = { subjectPronoun: 'he', objectPronoun: 'him', possessivePronoun: 'his', childPossessive: 'his', childObject: 'him' };
const THEY = { subjectPronoun: 'they', objectPronoun: 'them', possessivePronoun: 'their', childPossessive: 'their', childObject: 'them' };
const SHE = { subjectPronoun: 'she', objectPronoun: 'her', possessivePronoun: 'her', childPossessive: 'her', childObject: 'her' };

beforeAll(() => { vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00Z'), toFake: ['Date'] }); });
afterAll(() => { vi.useRealTimers(); });

/** Every text for a model that speaks of the person or the child, as it is sent. */
async function texts(words: typeof HE): Promise<Record<string, string>> {
  vi.resetModules();
  vi.doMock('../src/profile/settings', () => ({ settings: {
    ...defaults, ...words, operatorName: 'Robin', fullName: 'Robin Sample', childName: 'Alex', timeZoneLabel: 'ET',
    static: { ...defaults.static, timezone: 'America/New_York' },
  } }));
  const { inWords } = await import('../src/profile/pronouns');
  const { TOOLS } = await import('../src/chat/rupert');
  const today = await import('../src/miner/today');
  const compose = await import('../src/miner/compose');
  const { minerSystem } = await import('../src/miner/miner');
  const { investigatorSystem } = await import('../src/miner/investigate');
  const writer = await import('../src/miner/writer');
  const narrative = await import('../src/narrative/extractor-prompts');
  const voice = await import('../src/voices/extractor-prompts');
  const { readerSystem } = await import('../src/otto/school-mail-sync');
  const mail = await import('../src/otto/school-mail-interpret');
  const lead = { id: 'l1', kind: 'trend', priority: 1, investigate: true, summary: 'Invented lead', facts: {} } as any;
  const day = '2026-12-26';
  const gathered = { date: day, dateLabel: 'Saturday, Dec 26', errors: [], analysis: [], lifeEvents: [], notability: [], scripts: [], overnight: { items: [], clearIds: [] }, recentQuestions: [], household: null, workload: null, calendar: null, work: null } as any;
  const out: Record<string, string> = {
    'chat instructions': inWords(defaults.chatInstructions).replace('{{timeZoneLabel}}', 'ET'),
    'miner': minerSystem({ asOf: day, coverage: {}, rows: 2, maxTurns: 5, lifeEvents: [] }),
    'investigator': investigatorSystem(lead, day, { profile: '', lifeEvents: '' }),
    'today': today.todaySystem({ date: day } as any, 30, 5),
    'morning read': compose.writerSystem({ date: day, profile: '', selfEvident: [], findings: [], calendar: null, weather: null }),
    'morning read tool': JSON.stringify(compose.WRITE_TOOL, null, 1),
    'morning card': writer.writerSystem({ gathered, leads: [], investigations: [], overCap: [], partial: [], failures: [] }),
    'morning card tool': JSON.stringify(writer.WRITE_TOOL, null, 1),
    'work context': narrative.buildNarrativeSystemPrompt('x' as any),
    'work context tool': JSON.stringify(narrative.EXTRACT_NARRATIVE_TOOL, null, 1),
    'voice': voice.buildExtractionSystemPrompt(defaults.professionalVoiceId as any),
    'voice tool': JSON.stringify(voice.EXTRACT_VOICE_TOOL, null, 1),
    'school mail': readerSystem(4, 'Maple'),
    'school mail tool': JSON.stringify(mail.EXTRACT_TOOL, null, 1),
    'one school mail': mail.readerInput({ from: 'a@example.com', subject: 'Hats', sentStr: 'Friday', sentDay: day, text: 'Hat day', onKiosk: [], rules: 'No field trips' }),
  };
  for (const t of TOOLS) out[`chat tool ${t.name}`] = JSON.stringify(t, null, 1);
  return out;
}

const SPOKEN_OF = /\b(he|him|his|himself)\b/i;

describe('how Rupert speaks of the person he serves', () => {
  let he: Record<string, string>;
  beforeAll(async () => { he = await texts(HE); }, 60_000);

  // For someone who is "he", this wording was in use before it followed the pronoun settings. A failure here means
  // the text sent to a model changed. If that was the intention, run the test once with `-u` and read the difference.
  it('for "he", every prompt and tool is word for word the one it was', async () => {
    const spoken = Object.entries(he).filter(([, text]) => SPOKEN_OF.test(text));
    await expect(spoken.map(([name, text]) => `===== ${name}\n${text}\n`).join('\n')).toMatchFileSnapshot('./fixtures/prompts-he.txt');
  });

  it.each([['they', THEY], ['she', SHE]])('for "%s", nothing says "he", and every verb agrees', async (_, words) => {
    const all = await texts(words);
    const wrong = Object.entries(all).flatMap(([name, text]) => text.split('\n')
      .filter(l => SPOKEN_OF.test(l) || /\$\{|\{\{(?!operator|child|messageTool)|\bthey (?:only |already |still |explicitly |actually |never )?(is|was|has|does|\w+[^s\W]s)\b|\b(is|was|has|does) they\b|\bthey's\b/i.test(l.replace(/\$\{fmtNowET\(\)\}|\$\{today\}/g, '')))
      .map(l => `${name}: ${l.trim()}`));
    expect(wrong).toEqual([]);
  }, 60_000);

  it('uses the verb that goes with "they"', async () => {
    const all = await texts(THEY);
    expect(all['chat tool set_stop_place']).toContain('when they say so');
    expect(all['chat tool get_work_context']).toContain("what they've dropped or what needs them at work");
    expect(all['chat instructions']).toContain('did they go out yesterday, where were they last Saturday');
    expect(all['voice tool']).toContain('do they use comma');
    expect(all['school mail']).toContain("Otto is the kiosk agent that runs their day");
    expect(all['morning card']).toContain("LIFE EVENTS THEY'VE TOLD YOU ABOUT");
  }, 60_000);

  it('knows the child apart from the person', async () => {
    const all = await texts({ ...HE, childPossessive: 'her', childObject: 'her' });
    expect(all['chat tool otto_message_child']).toContain('while she gets ready for school');
    expect(all['chat tool household_note']).toContain('I take her to');
    expect(all['chat tool household_note']).toContain('about his household, in his words');
  }, 60_000);
});
