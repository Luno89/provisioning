import { until, waiting } from './until.js';
import { pressed, type Ended, type Watched } from './watched-page.js';

const FIRST_MODEL = 'Give Koala a model';

export async function firstModelPutOff(watching: Watched, defaultModelId: string | null, ended?: Ended): Promise<string> {
  if (defaultModelId) return `the owner's default model is ${defaultModelId}, so nothing asks them for one`;
  const prompt = watching.page.getByRole('dialog', { name: FIRST_MODEL });
  await pressed(watching, 'Later on the prompt to give Koala a model', prompt.getByRole('button', { name: 'Later' }), ended);
  await until('the prompt to give Koala a model gone', async () => ((await prompt.count()) === 0 ? true : waiting('the prompt is still open')), ended);
  return 'the owner has no default model, was asked for one and put it off with Later, as a person does';
}
