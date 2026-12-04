import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localJoinHost } from './host.js';

describe('the files the join keeps on the person\'s own machine', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'join-host-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const host = () => localJoinHost({ env: {}, machineRoot: '/', user: { uid: 1000, name: 'ada', group: 'ada', home: dir }, hostname: 'desk' });

  it('writes a setting whole and readable by the person alone, even over one that was readable by everyone', async () => {
    const file = path.join(dir, '.config', 'koala', 'machine.json');
    await host().writeOwn(file, 'old', 0o644);
    await host().writeOwn(file, '{"key":"secret"}', 0o600);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).toBe('{"key":"secret"}');
    expect(readdirSync(path.dirname(file))).toEqual(['machine.json']);
  });

  it('gives the join a scratch folder of its own and leaves nothing of it once removed', async () => {
    const first = await host().scratch();
    const second = await host().scratch();
    expect(first.dir).not.toBe(second.dir);
    writeFileSync(path.join(first.dir, 'k3s-config.yaml'), 'staged');
    await first.remove();
    expect(existsSync(first.dir)).toBe(false);
    expect(existsSync(second.dir)).toBe(true);
    await second.remove();
    expect(existsSync(second.dir)).toBe(false);
  });

  it('writes a file others read with the mode asked for over one that had another', async () => {
    const file = path.join(dir, 'koala-agent.service');
    writeFileSync(file, 'old', { mode: 0o600 });
    await host().writeOwn(file, '[Unit]', 0o644);
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(readFileSync(file, 'utf8')).toBe('[Unit]');
  });
});
