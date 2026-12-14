import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { excerptEnv } from '../coupling/shell-trace.js';

const REPO = resolve(import.meta.dirname, '..', '..');
const BUSYBOX = 'busybox:1.37';
const made: { containers: string[]; dirs: string[] } = { containers: [], dirs: [] };

afterEach(() => {
  for (const name of made.containers.splice(0)) execFileSync('docker', ['rm', '-f', '-v', name], { stdio: 'ignore' });
  for (const dir of made.dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

describe('putting a restored data folder back under the containers that mount it', () => {
  it('restarts each running container that mounts a folder from it, so it serves what was restored rather than the folder that was deleted', () => {
    const data = mkdtempSync(join(tmpdir(), 'koala-remount-'));
    made.dirs.push(data);
    mkdirSync(join(data, 'keys'));
    writeFileSync(join(data, 'keys', 'key.json'), 'the fresh host\'s key');
    const name = `koala-remount-${Date.now().toString(36)}`;
    docker('run', '-d', '--name', name, '-v', `${join(data, 'keys')}:/srv:ro,z`, BUSYBOX, 'sleep', 'infinity');
    made.containers.push(name);

    rmSync(join(data, 'keys'), { recursive: true });
    mkdirSync(join(data, 'keys'));
    writeFileSync(join(data, 'keys', 'key.json'), 'the restored key');

    execFileSync('bash', ['-c', `source "${join(REPO, 'scripts/root-node/remount.sh')}" && remount_data_users "$1"`, 'remount', data], { encoding: 'utf8', env: { ...process.env, ...excerptEnv() } });
    expect(docker('exec', name, 'cat', '/srv/key.json')).toBe('the restored key');
  });
});
