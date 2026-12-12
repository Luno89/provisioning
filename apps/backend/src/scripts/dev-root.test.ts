import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readEnvFile } from '../instances/index.js';
import { roleFromEnv } from '../platform/index.js';
import { testIdentityKey } from '../platform/testing/keys.js';
import { randomAppSigningKey, randomSetupCode, writeDevRootSettings } from './dev-root.js';

const fresh = (setupCode: string, appSigningKey = `${setupCode}-signing`) => ({ setupCode: () => setupCode, appSigningKey: () => appSigningKey });

async function places() {
  const dataDir = await mkdtemp(join(tmpdir(), 'koala-dev-root-'));
  return { dataDir, out: join(dataDir, 'dev') };
}

describe('npm run dev writing root\'s settings', () => {
  it('writes root\'s settings, which only their owner reads, with a new setup code, and the addresses dev serves at', async () => {
    const at = await places();
    await writeDevRootSettings(at, fresh('fresh-code'));
    const root = readEnvFile(await readFile(join(at.out, 'root.env'), 'utf8'));
    expect(root).toMatchObject({ ROLE: 'root', ADMIN_SETUP_CODE: 'fresh-code', ROOT_APP_SIGNING_KEY: 'fresh-code-signing', TEMPORAL_TLS_CA: join(at.dataDir, 'temporal-tls/ca.crt'), DATA_DIR: at.dataDir });
    expect((await stat(join(at.out, 'root.env'))).mode & 0o777).toBe(0o600);
    expect(readEnvFile(await readFile(join(at.out, 'urls.env'), 'utf8'))).toEqual({ ROOT_WEB: 'http://koala.localhost:5175', INSTANCE_WEB: 'http://dev.localhost:5173' });
  });

  it('keeps the setup code and the key root signs apps\' sign-ins with that it wrote before, rather than making new ones each start', async () => {
    const at = await places();
    await writeDevRootSettings(at, fresh('first-code'));
    await writeDevRootSettings(at, fresh('second-code'));
    expect(readEnvFile(await readFile(join(at.out, 'root.env'), 'utf8'))).toMatchObject({ ADMIN_SETUP_CODE: 'first-code', ROOT_APP_SIGNING_KEY: 'first-code-signing' });
  });
});

describe('the key dev makes for root to sign apps\' sign-ins with', () => {
  it('is one root\'s reader takes as its app signing key, new each time', () => {
    const first = randomAppSigningKey();
    expect(roleFromEnv({ ROLE: 'root', ROOT_IDENTITY_KEY: testIdentityKey(), ROOT_APP_SIGNING_KEY: first }).appSigning).toBeDefined();
    expect(randomAppSigningKey()).not.toBe(first);
  });
});

describe('the setup code dev makes for root', () => {
  it('is twelve random bytes, written so it can be typed and pasted, new each time', () => {
    const first = randomSetupCode();
    expect(first).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(randomSetupCode()).not.toBe(first);
  });
});
