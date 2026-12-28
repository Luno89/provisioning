import { describe, expect, it } from 'vitest';
import { firstModelPutOff } from './first-model.js';
import { visiting } from './visited-page.js';

const PAGE = `<html><body><button type="button">Remove</button><div role="dialog" aria-label="Give Koala a model" style="position:fixed;inset:0"><button type="button" onclick="this.closest('[role=dialog]').remove()">Later</button></div></body></html>`;

describe('a person asked for a first model', () => {
  it('puts it off with Later, and the page is clear of it, or is asked nothing when they have a default model', async () => {
    await visiting((_request, response) => { response.setHeader('content-type', 'text/html'); response.end(PAGE); }, async (watching) => {
      const prompt = watching.page.getByRole('dialog');
      expect(await firstModelPutOff(watching, 'qwen')).toBe('the owner\'s default model is qwen, so nothing asks them for one');
      expect(await prompt.count()).toBe(1);
      expect(await firstModelPutOff(watching, null)).toBe('the owner has no default model, was asked for one and put it off with Later, as a person does');
      expect(await prompt.count()).toBe(0);
    });
  });
});
