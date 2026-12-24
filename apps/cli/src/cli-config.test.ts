import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { clearCliConfig, cliConfigFile, configFromTokens, loadCliConfig, saveCliConfig } from './cli-config.js';

const tokens = { accessToken: 'at', idToken: 'it', refreshToken: 'rt', expiresAtMs: 123 };

describe('the CLI sign-in store', () => {
  it('keeps the tokens where only the person can read them, and forgets them on logout', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'koala-cli-'));
    const env = { KOALA_CLI_CONFIG: path.join(dir, 'cli.json') } as NodeJS.ProcessEnv;
    try {
      expect(await loadCliConfig(env)).toBeUndefined();
      await saveCliConfig(configFromTokens('https://root', tokens, { koalaId: 'koala-1', koala: 'http://koala-1' }), env);
      expect(await loadCliConfig(env)).toEqual({
        rootUrl: 'https://root',
        accessToken: 'at',
        idToken: 'it',
        refreshToken: 'rt',
        expiresAtMs: 123,
        koalaId: 'koala-1',
        koala: 'http://koala-1',
      });
      const mode = (await stat(cliConfigFile(env))).mode & 0o777;
      expect(mode & 0o077).toBe(0);
      await clearCliConfig(env);
      expect(await loadCliConfig(env)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a store that is not a sign-in', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'koala-cli-'));
    const env = { KOALA_CLI_CONFIG: path.join(dir, 'cli.json') } as NodeJS.ProcessEnv;
    try {
      await writeFile(cliConfigFile(env), '{"not":"a sign-in"}');
      await expect(loadCliConfig(env)).rejects.toThrow(/not the sign-in it should be/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
