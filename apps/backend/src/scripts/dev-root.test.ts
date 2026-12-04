import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readEnvFile } from '../instances/index.js';
import { randomSetupCode, writeDevRootSettings } from './dev-root.js';

async function places() {
  const dataDir = await mkdtemp(join(tmpdir(), 'koala-dev-root-'));
  return { dataDir, out: join(dataDir, 'dev') };
}

describe('npm run dev writing root\'s settings', () => {
  it('writes root\'s settings, which only their owner reads, with a new setup code, and the addresses dev serves at', async () => {
    const at = await places();
    await writeDevRootSettings(at, () => 'fresh-code');
    const root = readEnvFile(await readFile(join(at.out, 'root.env'), 'utf8'));
    expect(root).toMatchObject({ ROLE: 'root', ADMIN_SETUP_CODE: 'fresh-code', TEMPORAL_TLS_CA: join(at.dataDir, 'temporal-tls/ca.crt'), DATA_DIR: at.dataDir });
    expect((await stat(join(at.out, 'root.env'))).mode & 0o777).toBe(0o600);
    expect(readEnvFile(await readFile(join(at.out, 'urls.env'), 'utf8'))).toEqual({ ROOT_WEB: 'http://koala.localhost:5175', INSTANCE_WEB: 'http://dev.localhost:5173' });
  });

  it('keeps the setup code it wrote before rather than making a new one each start', async () => {
    const at = await places();
    await writeDevRootSettings(at, () => 'first-code');
    await writeDevRootSettings(at, () => 'second-code');
    expect(readEnvFile(await readFile(join(at.out, 'root.env'), 'utf8')).ADMIN_SETUP_CODE).toBe('first-code');
  });
});

describe('the setup code dev makes for root', () => {
  it('is twelve random bytes, written so it can be typed and pasted, new each time', () => {
    const first = randomSetupCode();
    expect(first).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(randomSetupCode()).not.toBe(first);
  });
});
