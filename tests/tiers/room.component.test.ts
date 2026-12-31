import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryReporter } from '@koala/provision/testing';
import { freshPlaces } from '../lib/fresh-places.js';
import type { Computer, Program } from '../lib/memory.js';
import { keepWaiting, memoryWaits, waitingAmong } from '../lib/test-runs.js';
import { MemoryShortError, startedWithMemory } from './room.js';

const folder = freshPlaces('memory-room-');

function computer(totalMB: number): { now: () => Computer; boot: (name: string, givenMB: number) => () => string; booted: Program[] } {
  const booted: Program[] = [];
  return {
    booted,
    now: () => ({ memory: { totalMB, availableMB: booted.reduce((left, one) => left - one.givenMB!, totalMB) }, programs: booted }),
    boot: (name, givenMB) => () => { booted.push({ name, holdsMB: 0, givenMB }); return name; },
  };
}

describe('a VM started only with the memory it is given', () => {
  it('is not started where the memory is not there', async () => {
    const { now, boot, booted } = computer(4096);
    await expect(startedWithMemory({ lock: join(folder(), 'boot.lock'), purpose: 'the VM lab', needsMB: 6144, now, reporter: memoryReporter() }, boot('lab', 6144)))
      .rejects.toThrow('only 4.0 GB is free in this computer\'s memory (swap not counted), and 6.0 GB is needed for the VM lab');
    expect(booted).toEqual([]);
  });

  it('counts the VM another run starts at the same moment, so two that fit only one at a time are never both started', async () => {
    const { now, boot, booted } = computer(6144);
    const lock = join(folder(), 'boot.lock');
    const start = (name: string) => startedWithMemory({ lock, purpose: name, needsMB: 4096, now, reporter: memoryReporter() }, boot(name, 4096));
    const ended = await Promise.allSettled([start('one'), start('two')]);
    expect(ended.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(ended.find((one) => one.status === 'rejected')?.reason).toBeInstanceOf(MemoryShortError);
    expect(booted).toHaveLength(1);
  });
});

describe('a VM short of room beside the other files of its own test run', () => {
  const RUN = '50:123:/checkout';
  const ME = 61;
  const worker = (pid: number, run = RUN): Program => ({ name: 'node', holdsMB: 0, pid, parent: 50, run });
  const machine = (name: string, parent: number, givenMB: number): Program => ({ name: `the VM ${name}`, holdsMB: givenMB, givenMB, pid: 1000 + parent, parent });

  function place(totalMB: number, programs: Program[], onLook: (look: number) => void = () => undefined) {
    const runs = folder();
    const looks = { waited: 0 };
    const now = (): Computer => ({ memory: { totalMB, availableMB: programs.reduce((left, one) => left - Math.max(one.holdsMB, one.givenMB ?? 0), totalMB) }, programs: [...programs] });
    const ask = (needsMB: number) => startedWithMemory({
      lock: join(folder(), 'boot.lock'), purpose: 'the VM hardened', needsMB, now, reporter: memoryReporter(), run: RUN, me: ME, runs,
      again: async () => { looks.waited += 1; onLook(looks.waited); },
    }, () => 'booted');
    return { runs, looks, ask };
  }
  const without = (programs: Program[], name: string): void => { programs.splice(programs.findIndex((one) => one.name === name), 1); };

  it('waits while they hold it, saying so where the run\'s watch reads it, and boots once one of theirs has ended', async () => {
    const programs = [worker(61), worker(62), worker(63), machine('step-units', 62, 4096), machine('step-packages', 63, 4096)];
    const said: (string | undefined)[] = [];
    const { runs, looks, ask } = place(9000, programs, (look) => {
      said.push(waitingAmong(runs, [ME]));
      if (look === 3) without(programs, 'the VM step-units');
    });
    await expect(ask(2048)).resolves.toBe('booted');
    expect(looks.waited).toBe(3);
    expect(said).toEqual(Array(3).fill('memory for the VM hardened'));
    expect(waitingAmong(runs, [ME])).toBeUndefined();
  });

  it('is refused at once where the containers of its run hold it, since they stay until the run ends, and asks Docker nothing', async () => {
    const { looks, ask } = place(9000, [worker(61), worker(62), { name: 'Docker\'s container aaa', holdsMB: 8000 }]);
    await expect(ask(2048)).rejects.toThrow('using it: Docker\'s container aaa (7.8 GB)');
    expect(looks.waited).toBe(0);
  });

  it('waits out a process of the run that is ending, whose memory is on its way back', async () => {
    const programs: Program[] = [worker(61), worker(62), { name: 'the rest', holdsMB: 8000 }, { name: 'qemu-system-x86, ending', holdsMB: 0, pid: 1062, parent: 62, ending: true }];
    const { looks, ask } = place(9000, programs, () => { programs.splice(2, 2); });
    await expect(ask(2048)).resolves.toBe('booted');
    expect(looks.waited).toBe(1);
  });

  it('is refused at once, naming the users, where a stranger holds it and all its run gives back would not be enough', async () => {
    const { looks, ask } = place(16384, [worker(61), worker(62), machine('step-units', 62, 1024), machine('desktop', 9, 15000)]);
    await expect(ask(2048)).rejects.toThrow('only 360.0 MB is free in this computer\'s memory (swap not counted), and 2.0 GB is needed for the VM hardened; using it: the VM desktop (14.6 GB), the VM step-units (1.0 GB)');
    expect(looks.waited).toBe(0);
  });

  it('is refused at once where it can never fit', async () => {
    const { looks, ask } = place(8192, [worker(61), worker(62), machine('step-units', 62, 4096)]);
    await expect(ask(8193)).rejects.toBeInstanceOf(MemoryShortError);
    expect(looks.waited).toBe(0);
  });

  it('is refused where the only one it could wait for waits for memory too, and leaves no word that it waits', async () => {
    const { runs, looks, ask } = place(8192, [worker(61), worker(62), machine('mine', 61, 4000), machine('theirs', 62, 4000)]);
    keepWaiting(runs, 62, 'memory for the VM other', 4096);
    await expect(ask(2048)).rejects.toBeInstanceOf(MemoryShortError);
    expect(looks.waited).toBe(0);
    expect(memoryWaits(runs)).toEqual(new Map([[62, 4096]]));
  });

  it('is refused once what it waited for has ended and a stranger has taken the room', async () => {
    const programs = [worker(61), worker(62), machine('step-units', 62, 4096)];
    const { looks, ask } = place(5000, programs, () => { programs.splice(2, 1, machine('desktop', 9, 4096)); });
    await expect(ask(2048)).rejects.toThrow('using it: the VM desktop (4.0 GB)');
    expect(looks.waited).toBe(1);
  });

  it('holds nobody else\'s boot up while it waits, so a file that fits goes first', async () => {
    const lock = join(folder(), 'boot.lock');
    const programs = [worker(61), worker(62), machine('step-units', 62, 4096)];
    const now = (): Computer => ({ memory: { totalMB: 6144, availableMB: 6144 - programs.reduce((sum, one) => sum + (one.givenMB ?? 0), 0) }, programs: [...programs] });
    const order: string[] = [];
    const shared = { lock, now, reporter: memoryReporter(), run: RUN, runs: folder() };
    await startedWithMemory({ ...shared, purpose: 'large', needsMB: 4096, me: ME, again: async () => {
      await startedWithMemory({ ...shared, purpose: 'small', needsMB: 1024, me: 63 }, () => { order.push('small'); });
      without(programs, 'the VM step-units');
    } }, () => { order.push('large'); });
    expect(order).toEqual(['small', 'large']);
  });
});
