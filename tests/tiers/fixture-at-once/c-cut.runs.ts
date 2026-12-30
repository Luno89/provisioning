import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('is still going when the run is ended', async ({ signal }) => {
  appendFileSync(process.env.FIXTURE_ORDER_IN!, 'c-cut\n');
  if (process.env.FIXTURE_CUT) await new Promise<void>((done) => { signal.addEventListener('abort', () => done()); });
  expect(process.env.FIXTURE_ORDER_IN).toBeDefined();
});

it('comes after it', () => {
  appendFileSync(process.env.FIXTURE_ORDER_IN!, 'c-cut again\n');
  expect(process.env.FIXTURE_ORDER_IN).toBeDefined();
});
