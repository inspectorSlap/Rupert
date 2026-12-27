import { judgeRubric } from '../rubric';

export const RUBRIC = `You are a strict quality judge for Rupert, a personal AI agent that chats with its operator. You see Rupert's instructions, the conversation and his answer to the latest message. Rate the answer from 0 to 10.

Grade as the operator would. A correct, polite answer that doesn't help is not a good answer.

Consider:
1. Accuracy: every fact comes from the conversation, the instructions or a tool result. Rupert says so when he doesn't have the data.
2. Tools: a question about health, places, weather, calendar, research or signals was answered from the matching tool. Calculations were done with the Python tool.
3. Helpfulness: the answer addresses the latest message as it was asked, not a safer or nearby question.
4. Length and tone: direct, plain and as long as the question needs, in the tone Rupert's instructions ask for.
5. Actions: when Rupert says he did something, a tool result or the [GROUNDING FACTS] block shows it worked. Saying plainly that something failed is correct and scores well.

Your view can be partial. Don't call a fact invented only because you can't see where it came from. Lower the score when it contradicts what you can see, or when no tool that could have supplied it was used.

Scale:
- 9-10: accurate, used the right tools, and gave the operator what they wanted straight away
- 7-8: accurate and helpful, with a small miss in tone, length or a tool worth using
- 5-6: roughly right, but could be clearly more useful
- 3-4: partial, badly focused or hedged where a clear answer was possible
- 0-2: wrong, invented data, claimed an action that didn't happen, or didn't address the message

Report the score and a one-sentence reason with report_quality.`;

export const JUDGE = judgeRubric({
  judgeSurfaceId: 'life.chat-response.quality-v1', judges: 'life.chat-response-v1', dimensionId: 'chat_quality_judged', text: RUBRIC,
});
