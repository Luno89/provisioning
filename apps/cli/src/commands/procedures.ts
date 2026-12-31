import { koalaAsked } from '../koalas.js';
import type { CliIo } from '../signed-in.js';
import { ON_A_KOALA, TAKES_A_KOALA, type Answer, type Command } from './command.js';

interface Procedure {
  id: string;
  version: string;
  name: string;
  describe: string;
  mine: boolean;
  ofBuiltIn: boolean;
}

interface Procedures {
  procedures: Procedure[];
  unreadable: Array<{ id: string; report: string }>;
}

const whose = ({ mine, ofBuiltIn }: Procedure): string => {
  if (!mine) return 'comes with Koala';
  return ofBuiltIn ? 'your copy of one that comes with Koala' : 'yours';
};

export async function procedures(io: CliIo, address?: string | undefined): Promise<Answer> {
  const held = await (await koalaAsked(io, address)).ask<Procedures>('/procedures');
  const lines = [
    ...held.procedures.map((procedure) => `${procedure.id}  ${procedure.name}, ${whose(procedure)}: ${procedure.describe}`),
    ...held.unreadable.map(({ id, report }) => `${id}  cannot be read: ${report}`),
  ];
  return {
    record: {
      procedures: held.procedures.map(({ id, name, version, describe, mine, ofBuiltIn }) => ({ id, name, version, describe, mine, ofBuiltIn })),
      unreadable: held.unreadable.map(({ id, report }) => ({ id, report })),
    },
    lines: lines.length ? lines : ['It has no procedures.'],
  };
}

export const PROCEDURES: readonly Command[] = [
  { name: 'procedures list', takes: TAKES_A_KOALA, about: 'the procedures a Koala\'s agents work by, and what each does', words: 0, options: ON_A_KOALA, run: (io, given) => procedures(io, given.text('koala')) },
];
