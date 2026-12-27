import { settings } from '../profile/settings';

// What Rupert says about an analysis he proposes. The base only saves the idea. An add-on that builds
// proposals (a queue, a developer agent) says what happens there instead.
export interface ProposalWording {
  saved(title: string, id: string): string;
  already(title: string, id: string): string;
  delivered(title: string): string;
  summaryField: string;
  summaryPrompt: string;
  summaryHeading: string;
  refuseApproval: string;
}

const base: ProposalWording = {
  saved: (title, id) => `Saved the proposal "${title}" (${id}) with the analysis library. Nothing builds it automatically: it runs only once ${settings.analysisReviewer} has written it into the library and released it.`,
  already: (title, id) => `"${title}" is already proposed (${id}).`,
  delivered: (title) => `Proposed a new analysis, "${title}": it's saved with the analysis library and runs once ${settings.analysisReviewer} has built and released it.`,
  summaryField: `It is saved as an idea; it runs only once ${settings.analysisReviewer} has written and released it.`,
  summaryPrompt: 'It is saved as an idea; nothing builds it automatically.',
  summaryHeading: '[ANALYSES ALREADY PROPOSED]',
  refuseApproval: 'A proposed analysis runs only after it is written into the library and released. It cannot be approved here.',
};
let current = base;

export const proposalWording = (): ProposalWording => current;
export function bindProposalWording(wording: Partial<ProposalWording>): () => void {
  current = { ...base, ...wording };
  return () => { current = base; };
}
