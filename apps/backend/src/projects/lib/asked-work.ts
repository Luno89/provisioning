import type { Plan } from './plan-proposals.js';
import type { TreeTypeSpec } from './tree-types.js';
import { MAX_GOAL } from './trees.js';

export interface AskedWork {
  question: string;
  type: string;
  version?: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function askedFrom(raw: Record<string, unknown>): AskedWork | { problem: string } {
  const question = text(raw.question);
  const type = text(raw.type);
  const version = text(raw.version);
  if (!question) return { problem: 'Say what you want to know, or have made.' };
  if (question.length > MAX_GOAL) return { problem: `What you ask has at most ${MAX_GOAL} characters; this has ${question.length}.` };
  if (!type) return { problem: 'Pick what kind of work it is.' };
  return { question, type, ...(version ? { version } : {}) };
}

const LISTED_AS = 80;

export function askedName(question: string): string {
  const line = question.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim();
  if (line.length <= LISTED_AS) return line;
  const cut = line.slice(0, LISTED_AS);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function askedPlan({ treeId, question, type }: {
  treeId: string;
  question: string;
  type: Pick<TreeTypeSpec, 'label' | 'doneMeans'>;
}): Plan {
  const name = askedName(question);
  return {
    treeId,
    planDoc: [
      `# ${name}`,
      question,
      '## Destination',
      type.doneMeans.trim(),
      '## Not yet specified',
      'None. Where the question leaves something open, choose what fits it best and say in the result what was chosen.',
      '## Out of scope',
      'Anything the question does not ask for.',
    ].join('\n\n'),
    branches: [{
      title: type.label.trim(),
      leaves: [{
        key: 'asked',
        title: name,
        body: question,
        brief: `One person asked this for themselves, and is following it as it is worked:\n\n${question}`,
        dependsOn: [],
        tasks: [{ key: 'answer', title: name, description: question, role: 'This is all of what was asked: its result is what the person reads.', doneMeans: type.doneMeans.trim(), dependsOn: [] }],
      }],
    }],
  };
}
