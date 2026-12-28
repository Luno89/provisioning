import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { firstModelPutOff } from './first-model.js';
import { onLoopback } from './loopback.js';
import { watched } from './watched-page.js';

const PAGE = `<html><body><button type="button">Remove</button><div role="dialog" aria-label="Give Koala a model" style="position:fixed;inset:0"><button type="button" onclick="this.closest('[role=dialog]').remove()">Later</button></div></body></html>`;

describe('a person asked for a first model', () => {
  it('puts it off with Later, and the page is clear of it, or is asked nothing when they have a default model', async () => {
    const server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end(PAGE); });
    const port = await onLoopback(server);
    const browser = await chromium.launch();
    try {
      const watching = await watched(await browser.newContext(), {});
      await watching.page.goto(`http://127.0.0.1:${port}/`);
      const prompt = watching.page.getByRole('dialog');
      expect(await firstModelPutOff(watching, 'qwen')).toBe('the owner\'s default model is qwen, so nothing asks them for one');
      expect(await prompt.count()).toBe(1);
      expect(await firstModelPutOff(watching, null)).toBe('the owner has no default model, was asked for one and put it off with Later, as a person does');
      expect(await prompt.count()).toBe(0);
    } finally {
      await browser.close();
      server.close();
    }
  });
});
