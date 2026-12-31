import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const stand = vi.hoisted(() => ({ binary: undefined as string | undefined }));

vi.mock('./shared.js', async (original) => {
  const real = await original<typeof import('./shared.js')>();
  return { ...real, temporalTestServerExecutable: () => (stand.binary === undefined ? real.temporalTestServerExecutable() : { type: 'existing-path', path: stand.binary }) };
});

const { temporalTestServerExecutable } = await import('./shared.js');
const { timeSkippingTemporal } = await import('./temporal.js');

const folders: string[] = [];

afterEach(async () => {
  stand.binary = undefined;
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function serverThat(does: string): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), 'koala-time-skipping-'));
  folders.push(folder);
  const script = join(folder, 'server');
  await writeFile(script, `#!/bin/sh\n${does}\n`);
  await chmod(script, 0o755);
  stand.binary = script;
}

const DAY = 24 * 60 * 60 * 1000;

describe('a Temporal whose clock a test moves', () => {
  it('is waited for while its server is still starting, however slow the computer, and then skips time', async () => {
    const { path } = temporalTestServerExecutable();
    await serverThat(`sleep 6\nexec '${path}' "$@"`);
    const env = await timeSkippingTemporal();
    try {
      expect(env.supportsTimeSkipping).toBe(true);
      const before = await env.currentTimeMs();
      await env.sleep(DAY);
      expect(await env.currentTimeMs()).toBeGreaterThanOrEqual(before + DAY);
    } finally {
      await env.teardown();
    }
  });

  it('is given up on as soon as its server ends, with what the server said', async () => {
    await serverThat('echo "no memory for it" >&2\nexit 3');
    await expect(timeSkippingTemporal()).rejects.toThrow(/temporal-test-server exited with 3 \(last said: no memory for it\)/);
  });
});
