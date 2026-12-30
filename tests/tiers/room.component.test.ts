import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryReporter } from '@koala/provision/testing';
import { freshPlaces } from '../lib/fresh-places.js';
import type { Computer, Program } from '../lib/memory.js';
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
