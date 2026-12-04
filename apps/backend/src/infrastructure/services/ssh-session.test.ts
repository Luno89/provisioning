import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { processScratch } from '@koala/engine-core/files';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { readOverSsh, runScriptOverSsh, sshAnswers } from './ssh-session.js';

const target = { host: '203.0.113.7', privateKey: 'KEY' };

describe('a script run on a server over ssh', () => {
  it('is handed to bash on the server, and each line it prints on either output is heard', async () => {
    const ssh = recordingProcesses(() => ({ stdout: 'one\r\ntwo\n', stderr: 'warned\nlast', code: 3 }));
    const lines: string[] = [];
    expect(await runScriptOverSsh(target, 'echo one; echo two', (line) => lines.push(line), ssh)).toBe(3);
    expect(lines).toEqual(['one', 'two', 'warned', 'last']);
    const [run] = ssh.ran;
    expect(run?.command).toBe('ssh');
    expect(run?.args.slice(-2)).toEqual(['root@203.0.113.7', 'bash -s']);
    expect(run?.input).toBe('echo one; echo two');
  });

  it('says the server answers only when the script ran there', async () => {
    expect(await sshAnswers(target, recordingProcesses(() => ({})))).toBe(true);
    expect(await sshAnswers(target, recordingProcesses(() => ({ code: 255 })))).toBe(false);
  });

  it('reads what a command printed, or says it failed on that server', async () => {
    expect(await readOverSsh(target, 'cat /etc/hostname', recordingProcesses(() => ({ stdout: 'box\n' })))).toBe('box');
    await expect(readOverSsh(target, 'cat /nope', recordingProcesses(() => ({ code: 1 })))).rejects.toThrow('cat on 203.0.113.7 ended with 1');
  });

  it('fails when ssh is not there', async () => {
    await expect(sshAnswers(target, recordingProcesses(() => undefined))).rejects.toThrow('ssh could not start');
  });

  it('hands ssh the key in a folder of the process\'s own scratch, readable by its owner alone, and gone however the script ended', async () => {
    const keys: string[] = [];
    const ssh = (code: number) => recordingProcesses((run) => {
      const key = run.args[run.args.indexOf('-i') + 1]!;
      keys.push(key);
      expect(readFileSync(key, 'utf8')).toBe('KEY\n');
      expect(statSync(key).mode & 0o777).toBe(0o600);
      return { code };
    });
    expect(await sshAnswers(target, ssh(0))).toBe(true);
    await expect(readOverSsh(target, 'cat /nope', ssh(1))).rejects.toThrow('ended with 1');
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key.startsWith(`${processScratch('koala-scratch')}/`)).toBe(true);
      expect(existsSync(dirname(key))).toBe(false);
    }
  });
});
