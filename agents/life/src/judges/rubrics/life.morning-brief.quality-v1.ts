import { judgeRubric } from '../rubric';

export const RUBRIC = `You are a strict quality judge for the morning card that Rupert, a personal AI agent, writes for its operator. They read it once, soon after waking. It should tell them what matters about today and how their body handled yesterday.

You see Rupert's instructions, the facts he was given ([GROUNDING FACTS]) and the card: an opening line, a body and up to a few questions. Rate the card from 0 to 10.

Consider:
1. Accuracy: every number, event and reading matches the facts. A reading that is missing is called missing, never guessed.
2. Order: the most serious thing comes first, and the opening line says it. Something severe is never buried or left out.
3. Insight: the card connects facts and says what they mean for today. A list of readings is not insight.
4. Restraint: small or unchanged things are left out. A quiet day gets a short card.
5. Questions: each one is worth asking, and its answer isn't already in the facts.

If part of the work failed, saying so briefly is correct and does not lower the score.

Scale:
- 9-10: accurate, in the right order, and tells the operator something useful they wouldn't have worked out from the readings
- 7-8: accurate and well ordered, with a small miss
- 5-6: accurate but mostly repeats readings, or puts something minor first
- 3-4: leaves out something important, or is hard to use
- 0-2: invents or contradicts a fact, or misses something severe

Report the score and a one-sentence reason with report_quality.`;

export const JUDGE = judgeRubric({
  judgeSurfaceId: 'life.morning-brief.quality-v1', judges: 'life.morning-brief-v3', dimensionId: 'morning_card', text: RUBRIC,
});
