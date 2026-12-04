import { existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { processScratch } from '@koala/engine-core/files';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { withSeedBundle } from './seed-bundle.js';

describe('the files a check starts with', () => {
  it('are committed as the checks identity and bundled, and the bundle is handed on', async () => {
    const git = recordingProcesses(() => ({}));
    const handed = await withSeedBundle({ 'README.md': 'hi\n' }, async (bundle) => bundle, git);
    expect(handed).toMatch(/seed\.bundle$/);
    expect(git.ran.map((run) => run.args.filter((arg) => !arg.includes('/')).join(' '))).toEqual(['init -q -b main', '-C add -A', '-C commit -q -m files the check starts with', '-C bundle create --all']);
    expect(git.ran.every((run) => run.command === 'git' && run.env?.['GIT_AUTHOR_NAME'] === 'Koala checks')).toBe(true);
  });

  it('says what git said when it could not commit them', async () => {
    const git = recordingProcesses((run) => (run.args.includes('commit') ? { code: 128, stderr: 'fatal: unable to auto-detect email address\n' } : {}));
    await expect(withSeedBundle({ 'README.md': 'hi\n' }, async () => undefined, git)).rejects.toThrow('unable to auto-detect email address');
  });

  it('are bundled in a folder of the process\'s own scratch that is gone once the work is done, and once it failed', async () => {
    const git = recordingProcesses(() => ({}));
    const done = await withSeedBundle({ 'README.md': 'hi\n' }, async (bundle) => dirname(bundle), git);
    expect(done.startsWith(`${processScratch('koala-scratch')}/`)).toBe(true);
    expect(existsSync(done)).toBe(false);
    let failed = '';
    await expect(withSeedBundle({ 'README.md': 'hi\n' }, async (bundle) => {
      failed = dirname(bundle);
      expect(statSync(failed).isDirectory()).toBe(true);
      throw new Error('the check broke');
    }, git)).rejects.toThrow('the check broke');
    expect(failed.startsWith(`${processScratch('koala-scratch')}/`)).toBe(true);
    expect(existsSync(failed)).toBe(false);
  });
});
