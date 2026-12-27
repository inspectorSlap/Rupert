import { settings } from './settings';

const THEIRS: Record<string, string> = { is: 'are', was: 'were', has: 'have', does: 'do', "'s": "'re" };
/** "says" as it goes with "they": say, try, watch. */
function plural(verb: string): string {
  const [, stem, not] = /^(.*?)(n't)?$/.exec(verb)!;
  return (THEIRS[stem!] ?? stem!.replace(/ies$/, 'y').replace(/(ss|sh|ch|x|o)es$/, '$1').replace(/([^s])s$/, '$1')) + (not ?? '');
}

/**
 * The words for one person, named after the ones they are written with. In a prompt, `${he('says')} so in ${his} words`
 * reads "she says so in her words" or "they say so in their words", whatever the settings hold.
 */
function wordsFor(subject: string, object: string, possessive: string) {
  const many = subject.toLowerCase() === 'they';
  /** The verb alone, for "whether he hedges or commits". Give the other form when it isn't regular. */
  const agree = (verb: string, theirs = plural(verb)) => (many ? theirs : verb);
  /** "he", or "he" with its verb. */
  const he = (verb?: string, theirs?: string) => (verb ? `${subject}${verb.startsWith("'") ? '' : ' '}${agree(verb, theirs)}` : subject);
  const himself = { he: 'himself', she: 'herself', they: 'themselves' }[subject.toLowerCase()] ?? `${object}self`;
  return { he, him: object, his: possessive, himself, agree };
}

export const { he, him, his, himself, agree } = wordsFor(settings.subjectPronoun, settings.objectPronoun, settings.possessivePronoun);
/** The child. Their settings hold no word for "he", so it follows from "his". */
export const kid = wordsFor({ his: 'he', her: 'she', their: 'they' }[settings.childPossessive.toLowerCase()] ?? settings.childName, settings.childObject, settings.childPossessive);
export const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** The same for wording kept in a settings file: {{he}}, {{he says}}, {{him}}, {{his}}, {{himself}}, and {{was}} on its own. */
export const inWords = (text: string): string => text.replace(/{{(he|him|his|himself|is|was|has|does)(?: ([a-z']+))?}}/g, (_, word: string, verb?: string) =>
  word === 'he' ? he(verb) : word === 'him' ? him : word === 'his' ? his : word === 'himself' ? himself : agree(word));
