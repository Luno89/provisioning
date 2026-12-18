import type { Decision, Words } from './decisions.js';
import type { Said } from './said.js';

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();

const sameTime = (words: Words, said: Said): boolean => said.at.slice(0, words.at.length) === words.at;

const firstHeard = (said: readonly Said[]): string | undefined => said.reduce<string | undefined>((first, entry) => (first === undefined || entry.at < first ? entry.at : first), undefined);

const allWords = (decision: Decision): Words[] => [...decision.words, ...(decision.replaced ?? []).map((replaced) => replaced.words)];

const before = (words: Words, from: string | undefined): boolean => from === undefined || words.at < from.slice(0, words.at.length);

export const unheardIn = (decisions: readonly Decision[], said: readonly Said[]): Words[] => {
  const from = firstHeard(said);
  return decisions.flatMap(allWords).filter((words) => before(words, from));
};

export function sourceOf(words: Words, said: readonly Said[]): Said | undefined {
  const text = flat(words.text);
  return said.find((entry) => sameTime(words, entry)
    && flat(entry.text).includes(text)
    && (words.asked === undefined ? entry.question === undefined : entry.question !== undefined && flat(entry.question).includes(flat(words.asked))));
}

export function registerProblems(decisions: readonly Decision[], said: readonly Said[]): string[] {
  const problems: string[] = [];
  const from = firstHeard(said);
  const ids = new Set<string>();
  for (const decision of decisions) {
    if (ids.has(decision.id)) problems.push(`${decision.id}: the id is used twice`);
    ids.add(decision.id);
    if (decision.words.length === 0) problems.push(`${decision.id}: no words of the owner's behind it`);
    if (decision.terms.length === 0) problems.push(`${decision.id}: no terms, so drift cannot find what it is about`);
    for (const words of allWords(decision)) {
      if (!before(words, from) && !sourceOf(words, said)) problems.push(`${decision.id}: "${words.text.slice(0, 80)}" is not what the owner said at ${words.at}`);
    }
  }
  return problems;
}
