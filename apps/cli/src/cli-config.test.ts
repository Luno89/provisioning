import { chmodSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withScratch } from '@koala/engine-core/files';
import { clearCliConfig, cliConfigFile, loadCliConfig, saveCliConfig, settingsFolderOf, type CliConfig } from './cli-config.js';

const SIGN_IN: CliConfig = { rootUrl: 'https://root.test', accessToken: 'at', refreshToken: 'rt', expiresAtMs: 123, person: { id: 'ada', email: 'ada@example.com' }, koalaId: 'inst-1' };
const modeOf = (path: string): number => statSync(path).mode & 0o777;

describe('where the CLI keeps a person\'s sign-in', () => {
  it('is a file only they read, in a folder only they open, written whole, and gone when forgotten', async () => {
    await withScratch('koala-cli', async (home) => {
      const folder = join(home, 'config', 'koala');
      expect(await loadCliConfig(folder)).toBeUndefined();
      await saveCliConfig(folder, SIGN_IN);
      expect(await loadCliConfig(folder)).toEqual(SIGN_IN);
      expect([modeOf(folder), modeOf(cliConfigFile(folder))]).toEqual([0o700, 0o600]);
      expect(readdirSync(folder)).toEqual(['cli.json']);
      await clearCliConfig(folder);
      expect(await loadCliConfig(folder)).toBeUndefined();
    });
  });

  it('is closed to others when the folder and the file were open to them before', async () => {
    await withScratch('koala-cli', async (home) => {
      const folder = join(home, 'koala');
      mkdirSync(folder);
      chmodSync(folder, 0o755);
      writeFileSync(cliConfigFile(folder), '{}', { mode: 0o644 });
      await saveCliConfig(folder, SIGN_IN);
      expect([modeOf(folder), modeOf(cliConfigFile(folder))]).toEqual([0o700, 0o600]);
    });
  });

  it.each(['{"not":"a sign-in"}', '[]', 'null', 'half a fi'])('is refused, saying what to do, when it holds something else (%s)', async (held) => {
    await withScratch('koala-cli', async (folder) => {
      writeFileSync(cliConfigFile(folder), held);
      await expect(loadCliConfig(folder)).rejects.toThrow(`${cliConfigFile(folder)} is not a sign-in the CLI can read: delete it and run koala login`);
    });
  });

  it('is beside the machine\'s own settings', () => {
    expect(settingsFolderOf({ XDG_CONFIG_HOME: '/x' }, '/home/ada')).toBe('/x/koala');
    expect(settingsFolderOf({}, '/home/ada')).toBe('/home/ada/.config/koala');
  });
});
