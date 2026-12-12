import { connect } from 'node:net';
import { expect, it } from 'vitest';
import { priceOf } from './price.js';

it('talks to a container its setup started, so its run reached a real thing', async () => {
  await new Promise<void>((closed) => connect(Number(process.env.FIXTURE_CONTAINER_PORT), '127.0.0.1').on('close', () => closed()).resume());
  expect(priceOf(1)).toBe(3);
});
