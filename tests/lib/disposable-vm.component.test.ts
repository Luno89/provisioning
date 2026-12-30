import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DISK_TESTS, vmFolderOf } from '@koala/environments';
import { attachDisposableVm, createDisposableVm, stopQemu } from './disposable-vm.js';
import { freshPlaces } from './fresh-places.js';
import { memoryNow } from './memory.js';
import { MemoryShortError } from '../tiers/room.js';

const folder = freshPlaces('disposable-vm-');
const standIn = (): { pid: number; signal: Promise<string | null> } => {
  const child = spawn('sleep', ['infinity'], { stdio: 'ignore' });
  return { pid: child.pid!, signal: new Promise((done) => { child.once('exit', (_code, signal) => { done(signal); }); }) };
};

describe('a VM let go', () => {
  it('has its process ended and its folder removed', async () => {
    const workDir = join(folder(), 'vm');
    mkdirSync(workDir);
    const qemu = standIn();
    const monitorPath = join(workDir, 'monitor');
    for (const [name, said] of [['qemu.pid', String(qemu.pid)], ['id_ed25519', 'a key'], ['monitor', '']] as const) writeFileSync(join(workDir, name), said);
    const vm = await attachDisposableVm({ name: 'lab', workDir, port: 1, k3sApiPort: 2, username: 'someone', monitorPath });
    await vm!.destroy();
    expect(await qemu.signal).toBe('SIGKILL');
    expect(existsSync(workDir)).toBe(false);
  });

  it('is waited for until its process has ended and given its memory back, so what boots next in its place finds that memory', async () => {
    const qemu = standIn();
    const order: string[] = [];
    await stopQemu('lab', qemu.pid, async (pid, what) => {
      expect([pid, what]).toEqual([qemu.pid, 'lab\'s QEMU']);
      await qemu.signal;
      order.push('its memory is back');
    }).then(() => { order.push('let go'); });
    expect(order).toEqual(['its memory is back', 'let go']);
    await stopQemu('lab', qemu.pid, async () => { order.push('waited for again'); });
    expect(order).toHaveLength(2);
  });
});

describe('a VM this computer has not the memory for', () => {
  const path = process.env.PATH;
  let started: string;
  beforeEach(() => {
    const programs = folder();
    started = join(programs, 'started');
    writeFileSync(join(programs, 'qemu-system-x86_64'), `#!/bin/sh\ntouch '${started}'\nexit 1\n`, { mode: 0o755 });
    process.env.PATH = `${programs}:${path}`;
  });
  afterEach(() => { process.env.PATH = path; });

  it('is refused with the figures before QEMU is started, and leaves no folder behind', async () => {
    const disk = join(folder(), 'base.qcow2');
    const made = spawn('qemu-img', ['create', '-q', '-f', 'qcow2', disk, '1M'], { stdio: 'inherit' });
    expect(await new Promise((done) => { made.once('exit', done); })).toBe(0);
    const refused = await createDisposableVm('too-big', { memoryMB: memoryNow().totalMB * 2, imageCaches: false, baseImage: disk }).catch((err: unknown) => err);
    expect(existsSync(started)).toBe(false);
    expect(refused).toBeInstanceOf(MemoryShortError);
    expect(String(refused)).toMatch(/is free in this computer's memory \(swap not counted\), and [\d.]+ GB is needed for the VM too-big; using it: /);
    expect(readdirSync(vmFolderOf(process.env, DISK_TESTS))).toEqual([]);
  });
});
