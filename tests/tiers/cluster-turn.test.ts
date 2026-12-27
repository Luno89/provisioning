import { describe, expect, it } from 'vitest';
import { takeClusterTurn, watchCommand } from './cluster-turn.js';

function aComputer(available: number[], totalMB = 64_000) {
  const did: string[] = [];
  let at = 0;
  return {
    did,
    turn: {
      take: async () => { did.push('turn taken'); },
      memory: () => ({ totalMB, availableMB: available[Math.min(at++, available.length - 1)]! }),
      sweep: async () => { did.push('swept'); },
      again: async () => { did.push('looked again'); },
      say: (line: string) => { did.push(line); },
    },
  };
}

describe('the turn a run that starts clusters takes', () => {
  it('starts as soon as it has the turn when there is memory, sweeping nothing', async () => {
    const { did, turn } = aComputer([30_000]);
    await takeClusterTurn(turn, 20_000);
    expect(did).toEqual(['turn taken']);
  });

  it('first removes what gone runs left when memory is short, and starts once that gave enough', async () => {
    const { did, turn } = aComputer([5_000, 40_000]);
    await takeClusterTurn(turn, 20_000);
    expect(did).toEqual(['turn taken', 'swept']);
  });

  it('waits for memory something else holds, saying once how much it needs and has, and starts the moment there is enough', async () => {
    const { did, turn } = aComputer([5_000, 6_000, 7_000, 21_000]);
    await takeClusterTurn(turn, 20_000);
    expect(did).toEqual(['turn taken', 'swept', 'waiting for memory: a run that starts clusters needs 20000 MB and 6000 MB is available', 'looked again', 'looked again', '21000 MB is available, so the run starts']);
  });

  it('refuses at once on a computer that could never have enough', async () => {
    const { turn } = aComputer([5_000], 16_000);
    await expect(takeClusterTurn(turn, 20_000)).rejects.toThrow('a run that starts clusters needs 20000 MB of memory and this computer has 16000 MB in all');
  });
});

describe('the watcher a run that starts clusters is given', () => {
  const run = { root: '/tmp/koala-tests', checkout: '/work/koala', pid: 42, started: '777' };

  it('runs outside the terminal the run was started from, so what ends the terminal does not end it', () => {
    const { command, args } = watchCommand(run, { containers: true, disk: '/disk' }, { PATH: '/bin', KOALA_TIMED_LOCKS: '/locks', SECRET: 'no' });
    expect(command).toBe('systemd-run');
    expect(args).toEqual(expect.arrayContaining(['--user', '--collect', '--unit=koala-test-watch-42-777', '--setenv=PATH=/bin', '--setenv=KOALA_TIMED_LOCKS=/locks']));
    expect(args.join(' ')).not.toContain('SECRET');
    expect(JSON.parse(args.at(-1)!)).toEqual({ run, leftovers: { containers: true, disk: '/disk' } });
  });
});
