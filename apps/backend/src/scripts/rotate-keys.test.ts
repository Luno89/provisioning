import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decryptValue, encryptValue } from '../platform/lib/crypto.js';
import { KEY_NAMES } from '../platform/lib/keys.js';
import { testKeyEnv } from '../platform/testing/keys.js';
import { readEnvFile } from '../instances/index.js';
import { rotateKeys, writeMissingKeys, type Resealed } from './rotate-keys.js';

const LEGACY = 'the-old-jwt-secret-every-secret-was-sealed-under';

async function box(envText = '') {
  const dataDir = await mkdtemp(join(tmpdir(), 'koala-keys-'));
  const envFile = join(dataDir, '.env');
  if (envText) await writeFile(envFile, envText);
  return { dataDir, envFile };
}

describe('npm run keys -- --write-env', () => {
  it('writes every key that is missing, where only its owner reads them, and leaves the settings already there', async () => {
    const { envFile } = await box('MONGO_URI=mongodb://127.0.0.1:1/koala');
    const said: string[] = [];
    await writeMissingKeys(envFile, (line) => said.push(line));
    const written = readEnvFile(await readFile(envFile, 'utf8'));
    expect(written.MONGO_URI).toBe('mongodb://127.0.0.1:1/koala');
    for (const name of Object.values(KEY_NAMES)) expect(written[name]?.length).toBeGreaterThanOrEqual(32);
    expect(written.ROOT_IDENTITY_KEY).toBeTruthy();
    expect(written.ROOT_APP_SIGNING_KEY).toBeTruthy();
    expect((await stat(envFile)).mode & 0o777).toBe(0o600);
    expect(said).toHaveLength(1);
    await writeMissingKeys(envFile, (line) => said.push(line));
    expect(said.at(-1)).toBe(`keys: all of them are already in ${envFile}`);
    expect(readEnvFile(await readFile(envFile, 'utf8'))).toEqual(written);
  });

  it('runs from the command line with --write-env, writing a file that was not there', async () => {
    const at = await box();
    await rotateKeys(['--write-env'], { ...at, env: {}, log: () => undefined, reseal: async () => { throw new Error('nothing is re-sealed while writing keys'); } });
    expect(Object.keys(readEnvFile(await readFile(at.envFile, 'utf8')))).toEqual(expect.arrayContaining([...Object.values(KEY_NAMES), 'ROOT_IDENTITY_KEY', 'ROOT_APP_SIGNING_KEY']));
  });
});

describe('npm run keys, moving what was sealed under JWT_SECRET onto DATA_KEY', () => {
  const keys = testKeyEnv('rotate-keys');
  const envText = `MONGO_URI=mongodb://127.0.0.1:1/koala\nJWT_SECRET=${LEGACY}\n${Object.entries(keys).map(([name, value]) => `${name}=${value}`).join('\n')}\n`;
  const resealing = (counts: Resealed) => {
    const asked: Array<{ databases: readonly string[]; apply: boolean }> = [];
    return { asked, reseal: async (_uri: string, databases: readonly string[], _ring: unknown, apply: boolean) => { asked.push({ databases, apply }); return counts; } };
  };

  it('refuses to touch a database it was not named, or any Mongo it was not told of', async () => {
    const named = await box(envText);
    const { reseal, asked } = resealing({ counts: [], unreadable: [] });
    await expect(rotateKeys([], { ...named, env: {}, log: () => undefined, reseal })).rejects.toThrow('name every database to re-seal with --database <name>');
    const unnamed = await box('JWT_SECRET=x\n');
    await expect(rotateKeys(['--database', 'koala'], { ...unnamed, env: {}, log: () => undefined, reseal })).rejects.toThrow('MONGO_URI is not set');
    expect(asked).toEqual([]);
  });

  it('says what it would rewrite on a dry run, the databases\' values and the key files alike, and rewrites nothing', async () => {
    const at = await box(envText);
    const sealed = encryptValue('gitea-admin-token-value', LEGACY);
    await writeFile(join(at.dataDir, '.gitea-admin-token'), sealed);
    const { reseal, asked } = resealing({ counts: [{ at: 'koala.users', values: 2 }], unreadable: [] });
    const said: string[] = [];
    await rotateKeys(['--database', 'koala'], { ...at, env: {}, log: (line) => said.push(line), reseal });
    expect(asked).toEqual([{ databases: ['koala'], apply: false }]);
    expect(said).toEqual(expect.arrayContaining(['  koala.users: 2 value(s)', '  data/.gitea-admin-token: 1 value', 'would rewrite 3 value(s)']));
    expect(await readFile(join(at.dataDir, '.gitea-admin-token'), 'utf8')).toBe(sealed);
  });

  it('rewrites the key files onto DATA_KEY with --apply, and says every secret is moved only when none was left unreadable', async () => {
    const at = await box(envText);
    await writeFile(join(at.dataDir, '.headscale-api-key'), encryptValue('headscale-api-key-value', LEGACY));
    const clean = resealing({ counts: [], unreadable: [] });
    const said: string[] = [];
    await rotateKeys(['--database', 'koala', '--apply'], { ...at, env: {}, log: (line) => said.push(line), reseal: clean.reseal });
    expect(decryptValue(await readFile(join(at.dataDir, '.headscale-api-key'), 'utf8'), keys[KEY_NAMES.data]!)).toBe('headscale-api-key-value');
    expect(said.at(-1)).toMatch(/^Every stored secret is on DATA_KEY/);

    const stuck = resealing({ counts: [], unreadable: ['koala.users/ann: credentials.ovh.appKey'] });
    const told: string[] = [];
    await rotateKeys(['--database', 'koala', '--apply'], { ...at, env: {}, log: (line) => told.push(line), reseal: stuck.reseal });
    expect(told.slice(-2)).toEqual(['1 value(s) look encrypted but no key this platform holds opens them, so they were left as they are:', '  koala.users/ann: credentials.ovh.appKey']);
  });
});
