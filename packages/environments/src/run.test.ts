import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aliveNow, checkoutKey, isCheckoutKey, notOurs, RUN_VARIABLE, runFolder, runOwnedEnv, sweeps, TEST_SWEEP_ROOT_VARIABLE, thisProcess, vmFolderOf, whoseGoneRun } from './run.js';

const errorCoded = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });

describe('what a program a test run starts carries of the run', () => {
  it('carries the run\'s stamp, and nothing else of the environment, so a sweep tells whose it is', () => {
    expect(runOwnedEnv({ [RUN_VARIABLE]: '12:34:/a/checkout', HOME: '/home/someone', PATH: '/bin' })).toEqual({ [RUN_VARIABLE]: '12:34:/a/checkout' });
  });

  it('carries the one place whose sweep may remove it, when its run was given one', () => {
    expect(runOwnedEnv({ [RUN_VARIABLE]: '12:34:/a/checkout', [TEST_SWEEP_ROOT_VARIABLE]: '/a/place', HOME: '/home/someone' })).toEqual({ [RUN_VARIABLE]: '12:34:/a/checkout', [TEST_SWEEP_ROOT_VARIABLE]: '/a/place' });
  });

  it('carries no stamp when it is started outside a run', () => {
    expect(runOwnedEnv({ HOME: '/home/someone' })).toEqual({});
    expect(runOwnedEnv({ [RUN_VARIABLE]: '' })).toEqual({});
  });
});

describe('which folders of a run root a sweep reads as a checkout\'s', () => {
  it('reads a checkout\'s key, and nothing else that shares the root', () => {
    expect(isCheckoutKey(checkoutKey('/home/someone/a/checkout'))).toBe(true);
    for (const other of ['systemd-private-0123-ModemManager.service-abc', 'koala-tests', checkoutKey('/a').toUpperCase(), `${checkoutKey('/a')}0`, checkoutKey('/a').slice(1), `x${checkoutKey('/a').slice(1)}`]) expect(isCheckoutKey(other)).toBe(false);
  });
});

describe('whose a gone test run was, as the sweep names it', () => {
  it('is this checkout\'s by its pid alone', () => {
    expect(whoseGoneRun(42, { own: '/a/checkout', checkout: '/a/checkout', there: true })).toBe('gone test run 42');
  });

  it('is another checkout\'s by its pid and that checkout', () => {
    expect(whoseGoneRun(42, { own: '/a/checkout', checkout: '/a/worktree', there: true })).toBe('gone test run 42 of /a/worktree');
  });

  it('is a gone checkout\'s, said to be gone', () => {
    expect(whoseGoneRun(42, { own: '/a/checkout', checkout: '/a/deleted', there: false })).toBe('test run 42 of /a/deleted, a checkout that is gone');
  });

  it('is of a checkout its folder does not name when no checkout is known', () => {
    expect(whoseGoneRun(42, { own: '/a/checkout', checkout: undefined, there: false })).toBe('gone test run 42 of a checkout its folder does not name');
  });
});

describe('what a sweep takes of a gone run found outside its folders, a process or a container', () => {
  it('takes this checkout\'s, wherever its runs are kept', () => {
    expect(sweeps({ own: '/a/checkout', checkout: '/a/checkout', there: true, kept: false })).toBe(true);
  });

  it('takes another checkout\'s whose runs are kept where it sweeps', () => {
    expect(sweeps({ own: '/a/checkout', checkout: '/a/worktree', there: true, kept: true })).toBe(true);
  });

  it('takes a gone checkout\'s, wherever its runs were kept', () => {
    expect(sweeps({ own: '/a/checkout', checkout: '/a/deleted', there: false, kept: false })).toBe(true);
  });

  it('leaves another checkout\'s whose runs are kept somewhere it does not sweep, as a test\'s private world is', () => {
    expect(sweeps({ own: '/a/checkout', checkout: '/a/worktree', there: true, kept: false })).toBe(false);
  });
});

describe('a process whose environment cannot be read', () => {
  it.each(['ENOENT', 'ESRCH', 'EACCES'])('is not this run\'s on %s: it is gone or another user\'s', (code) => {
    expect(notOurs(errorCoded(code))).toBe(true);
  });

  it('is a failure on anything else, never quietly taken as another\'s', () => {
    expect(notOurs(errorCoded('EIO'))).toBe(false);
    expect(notOurs(new Error('no code'))).toBe(false);
  });
});

describe('whether a process a run named is still the one running', () => {
  const NEVER_A_PID = 2 ** 31 - 1;

  it('is so for a process running since the start it was named with', () => {
    expect(aliveNow(thisProcess())).toBe(true);
  });

  it('is not so for a process of that id that started at another time, as when its id was given to another', () => {
    expect(aliveNow({ ...thisProcess(), started: '1' })).toBe(false);
  });

  it('is not so for a process that is gone', () => {
    expect(aliveNow({ pid: NEVER_A_PID, started: '1' })).toBe(false);
  });
});

describe('where a test run\'s VMs are kept', () => {
  it('is the run\'s own folder on the disk named, so what a killed run left is found once it is gone', () => {
    const env = { [RUN_VARIABLE]: '4242:987:/a/check:out' };
    expect(vmFolderOf(env, '/disk')).toBe(join(runFolder({ root: '/disk', checkout: '/a/check:out', pid: 4242, started: '987' }), 'vms'));
  });

  it.each([
    ['no stamp', {}],
    ['an empty stamp', { [RUN_VARIABLE]: '' }],
    ['a stamp naming no process', { [RUN_VARIABLE]: ':987:/a/checkout' }],
  ])('is refused with %s, saying a VM is made only inside a test run', (_kind, env) => {
    expect(() => vmFolderOf(env, '/disk')).toThrow('a VM is made only inside a test run, so what it leaves is found once the run is gone: start it through npm run test:<suite> or a tier');
  });
});
