import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readEnvFile } from '../instances/index.js';
import { testIdentityKey } from '../platform/testing/keys.js';
import { randomSetupCode, writeDevRootSettings } from './dev-root.js';

async function places() {
  const dataDir = await mkdtemp(join(tmpdir(), 'koala-dev-root-'));
  return { dataDir, out: join(dataDir, 'dev'), backendEnv: join(dataDir, '.env'), say: () => undefined };
}

describe('npm run dev writing root\'s settings', () => {
  it('writes root\'s settings, which only their owner reads, with a new setup code, and the addresses dev serves at', async () => {
    const at = await places();
    await writeDevRootSettings(at, () => 'fresh-code');
    const root = readEnvFile(await readFile(join(at.out, 'root.env'), 'utf8'));
    expect(root).toMatchObject({ ROLE: 'root', ADMIN_SETUP_CODE: 'fresh-code', TEMPORAL_TLS_CA: join(at.dataDir, 'temporal-tls/ca.crt'), DATA_DIR: at.dataDir, MAIL_SMTP_URL: 'smtp://127.0.0.1:1025', MAIL_FROM: 'koala@koala.localhost' });
    expect((await stat(join(at.out, 'root.env'))).mode & 0o777).toBe(0o600);
    expect(readEnvFile(await readFile(join(at.out, 'urls.env'), 'utf8'))).toEqual({ ROOT_WEB: 'http://koala.localhost:5175', INSTANCE_WEB: 'http://dev.localhost:5173' });
  });

  it('keeps the setup code it wrote before rather than making a new one each start', async () => {
    const at = await places();
    await writeDevRootSettings(at, () => 'first-code');
    await writeDevRootSettings(at, () => 'second-code');
    expect(readEnvFile(await readFile(join(at.out, 'root.env'), 'utf8')).ADMIN_SETUP_CODE).toBe('first-code');
  });

  it('writes the keys the backend\'s .env lacks there, as npm run keys does, keeping each one already there, and none into root\'s settings', async () => {
    const at = await places();
    const identity = testIdentityKey();
    await writeFile(at.backendEnv, `MONGO_URI=mongodb://127.0.0.1:1/koala\nROOT_IDENTITY_KEY=${identity}\n`);
    await writeDevRootSettings(at, () => 'code');
    const backend = readEnvFile(await readFile(at.backendEnv, 'utf8'));
    expect(backend).toMatchObject({ MONGO_URI: 'mongodb://127.0.0.1:1/koala', ROOT_IDENTITY_KEY: identity });
    expect(backend.ROOT_APP_SIGNING_KEY).toBeTruthy();
    const root = readEnvFile(await readFile(join(at.out, 'root.env'), 'utf8'));
    expect(Object.keys(root).filter((name) => name in backend && name !== 'MONGO_URI')).toEqual([]);
    const written = await readFile(at.backendEnv, 'utf8');
    await writeDevRootSettings(at, () => 'code');
    expect(await readFile(at.backendEnv, 'utf8')).toBe(written);
  });
});

describe('the setup code dev makes for root', () => {
  it('is twelve random bytes, written so it can be typed and pasted, new each time', () => {
    const first = randomSetupCode();
    expect(first).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(randomSetupCode()).not.toBe(first);
  });
});
