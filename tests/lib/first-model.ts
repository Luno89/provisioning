import assert from 'node:assert/strict';
import { drawn, pressed, reached, type Ended, type Watched } from './watched-page.js';

export async function firstModelAsked(watching: Watched, defaultModelId: string | null, ended?: Ended): Promise<string> {
  const { page } = watching;
  await reached(watching, 'Home', (url) => url.hash === '#/home', ended);
  const steps = page.getByRole('list', { name: 'First steps' });
  if (defaultModelId) {
    await drawn(watching, 'what Koala thinks with, on Home', page.getByRole('list', { name: 'Koala thinks with' }), ended);
    assert.equal(await steps.count(), 0, `Home still shows first steps, though the default model is ${defaultModelId}`);
    return `the owner's default model is ${defaultModelId}: Home names what Koala thinks with and asks for nothing`;
  }
  await drawn(watching, 'Home\'s first steps asking for a model', steps.getByText('Give Koala a model to think with', { exact: true }), ended);
  await drawn(watching, 'the first step\'s way to choose a model', steps.getByRole('link', { name: 'Choose a model' }), ended);
  await pressed(watching, 'Projects, with the first step not answered', page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Projects/ }), ended);
  await reached(watching, 'Projects, with the first step not answered', (url) => url.hash === '#/projects', ended);
  return 'the owner has no default model: Home asks for one among its first steps, and they went on to Projects without answering';
}
