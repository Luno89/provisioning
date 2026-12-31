import { koalaAsked, type Asks } from '../koalas.js';
import type { CliIo } from '../signed-in.js';
import { ON_A_KOALA, TAKES_A_KOALA, type Answer, type Command } from './command.js';

export interface Model {
  id: string;
  name: string;
  model: string;
  chatProblem?: string;
}

export const modelsOf = async (ask: Asks): Promise<{ held: Model[]; byDefault: string | null }> => {
  const [held, { defaultModelId }] = await Promise.all([ask<Model[]>('/models'), ask<{ defaultModelId: string | null }>('/models/default')]);
  return { held, byDefault: defaultModelId };
};

export async function models(io: CliIo, address?: string | undefined): Promise<Answer> {
  const { held, byDefault } = await modelsOf((await koalaAsked(io, address)).ask);
  return {
    record: held.map(({ id, name, model, chatProblem }) => ({ id, name, model, byDefault: id === byDefault, chatProblem })),
    lines: held.length ? held.map(({ id, name, model, chatProblem }) => `${id === byDefault ? '*' : ' '} ${name}  ${model}${chatProblem ? `  cannot chat: ${chatProblem}` : ''}`) : ['It has no models yet.'],
  };
}

export const MODELS: readonly Command[] = [
  { name: 'models list', takes: TAKES_A_KOALA, about: 'a Koala\'s models, the default marked', words: 0, options: ON_A_KOALA, run: (io, given) => models(io, given.text('koala')) },
];
