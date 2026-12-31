import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connection } from '@temporalio/client';
import { describe, expect, it } from 'vitest';
import { connectionTo } from '@koala/engine-core/testing/temporal';
import { ownTemporal, testTemporalPlace } from '@koala/environments/testing';
import { testKeys } from '../testing/keys.js';
import { OWNER_ATTRIBUTE, PROJECT_ATTRIBUTE } from './workflow-owner.js';
import { setUpTemporal, untilConnected } from '@koala/engine-core/temporal-setup';

async function portNothingListensOn(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((listening) => probe.listen(0, '127.0.0.1', listening));
  const { port } = probe.address() as AddressInfo;
  await new Promise((closed) => probe.close(closed));
  return port;
}

describe('setting up a Temporal that starts after its setup does', () => {
  it('waits, saying why, while nothing answers, then makes the namespace and the search attributes Koala uses once Temporal serves', async () => {
    const port = await portNothingListensOn();
    const said: string[] = [];
    let heardWaiting!: () => void;
    const waiting = new Promise<void>((heard) => { heardWaiting = heard; });
    const say = (line: string): void => { said.push(line); if (line.startsWith('waiting for Temporal to answer')) heardWaiting(); };
    const settingUp = (async () => {
      const connection = await untilConnected(() => Connection.connect({ address: `127.0.0.1:${port}` }), say);
      try {
        await setUpTemporal(connection, 'late', testKeys('temporal-late').temporal, 'koala-temporal-setup', say);
      } finally {
        await connection.close();
      }
    })();

    await waiting;
    const { temporal, remove } = await ownTemporal(await testTemporalPlace(join(tmpdir(), 'temporal-late'), port));
    const connection = await connectionTo(temporal.address());
    try {
      await settingUp;
      const attributes = await connection.operatorService.listSearchAttributes({ namespace: 'late' });
      expect(Object.keys(attributes.customAttributes ?? {})).toEqual(expect.arrayContaining([OWNER_ATTRIBUTE.name, PROJECT_ATTRIBUTE.name]));
      expect(said[0]).toMatch(/^waiting for Temporal to answer: /);
    } finally {
      await connection.close();
      await remove();
    }
  });
});
