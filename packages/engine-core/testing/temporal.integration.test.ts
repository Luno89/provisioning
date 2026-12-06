import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localTemporal, testPayloads } from './temporal.js';
import { temporalServerExecutable } from './shared.js';

const SLOW_START_SECONDS = 8;

function slowToStart(): string {
  const script = join(mkdtempSync(join(tmpdir(), 'koala-slow-temporal-')), 'temporal');
  writeFileSync(script, `#!/bin/sh\nsleep ${SLOW_START_SECONDS}\nexec "${temporalServerExecutable().path}" "$@"\n`);
  chmodSync(script, 0o755);
  return script;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('a Temporal dev server of a test\'s own', () => {
  it('is waited for until it answers, however long it takes to start, with Koala\'s search attributes, and is gone once torn down', async () => {
    const temporal = await localTemporal(testPayloads(), { executable: slowToStart() });
    const pid = temporal.serverPid;
    expect(pid).toBeGreaterThan(0);
    try {
      const attributes = await temporal.connection.operatorService.listSearchAttributes({ namespace: 'default' });
      expect(Object.keys(attributes.customAttributes ?? {})).toEqual(expect.arrayContaining(['KoalaOwner', 'KoalaProject']));
    } finally {
      await temporal.teardown();
    }
    expect(alive(pid)).toBe(false);
  });
});
