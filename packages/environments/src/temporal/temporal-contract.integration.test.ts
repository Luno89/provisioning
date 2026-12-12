import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { temporalContract } from '../../testing/temporal-contract.js';
import { ownTemporal, testTemporalPlace, type OwnTemporal } from '../../testing/temporal.js';
import { connectedTo } from './temporal.js';

let folder = '';
let own: OwnTemporal | undefined;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'koala-temporal-contract-'));
  own = await ownTemporal(await testTemporalPlace(join(folder, 'temporal')));
});

afterAll(async () => {
  await own?.remove();
  await rm(folder, { recursive: true, force: true });
});

temporalContract('Temporal\'s dev server, dialled as Koala dials it', () => {
  if (!own) throw new Error('the contract\'s Temporal did not start');
  return connectedTo(own.temporal.at);
});
