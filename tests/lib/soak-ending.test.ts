import { describe, expect, it } from 'vitest';
import type { GateRecord, SoakEnding } from './gates.js';
import { besideIn, earlyEnd, endedRecord, endingSaid, howEnded, lastEndingSaid, ledgerEnded, settledResult, soakBegun, type GroupLook, type RunningProcess } from './soak-ending.js';

const UNIT = 'koala-soak-4242.scope';
const BEGAN = '2026-12-30T09:00:00.000Z';
const AT = '2026-12-30T10:01:27.000Z';
const soaking = { unit: UNIT, began: BEGAN, watchdog: 'active', running: ['test:release-live', 'test:mesh-live'] };
const record: GateRecord = { commit: 'c0de00000000ffff', checked: [{ name: 'v1', script: 'test:v1-live', minutes: 9 }], soaking };
const ending = (how: SoakEnding['how'], more: Partial<SoakEnding> = {}): SoakEnding => ({ unit: UNIT, began: BEGAN, at: AT, how, watchdog: 'active', unfinished: ['test:release-live'], ...more });

describe('how a soak ended', () => {
  it.each([
    ['finished', { code: 0, signal: null }, '', ''],
    ['failed', { code: 1, signal: null }, '', ''],
    ['stopped', { code: null, signal: 'SIGINT' }, 'success', ''],
    ['stopped', { code: 130, signal: null }, 'success', ''],
    ['stopped', { code: null, signal: 'SIGHUP' }, 'success', ''],
    ['killed', { code: null, signal: 'SIGKILL' }, 'success', ''],
    ['watchdog', { code: null, signal: 'SIGKILL' }, 'oom-kill', `${UNIT}: systemd-oomd killed 41 process(es) in this unit.`],
    ['kernel', { code: null, signal: 'SIGTERM' }, 'oom-kill', `${UNIT}: A process of this unit has been killed by the OOM killer.`],
    ['memory', { code: null, signal: 'SIGKILL' }, 'oom-kill', ''],
  ] as const)('is %s for %j with systemd\'s result "%s"', (how, exit, result, journal) => {
    expect(howEnded(exit, result, journal)).toBe(how);
  });
});

describe('what a stop sent to the soak alone is handed on to', () => {
  it('is everything the soak started that a Ctrl-C in its terminal would have reached, and nothing else', () => {
    const at = (pid: number, parent: number, group: number): RunningProcess => ({ pid, parent, group });
    expect(besideIn([at(1, 0, 1), at(10, 1, 10), at(20, 10, 10), at(30, 20, 10), at(31, 30, 10), at(40, 20, 40), at(41, 40, 40), at(50, 10, 10)], 20)).toEqual([30, 31]);
  });
});

describe('what systemd says of the group once the soak is gone', () => {
  function looks(seen: GroupLook[], memoryEnded: boolean): { result: Promise<string>; waits: () => number } {
    let waits = 0;
    return { result: settledResult({ look: async () => seen.shift()!, memoryEnded: async () => memoryEnded, pause: async () => { waits += 1; } }), waits: () => waits };
  }

  it('is waited for while a group ended for memory is still emptying', async () => {
    const { result, waits } = looks([{ active: true, result: 'success', cgroup: '/x' }, { active: true, result: 'success', cgroup: '/x' }, { active: false, result: 'oom-kill', cgroup: '' }], true);
    expect(await result).toBe('oom-kill');
    expect(waits()).toBe(2);
  });

  it('is taken as it is when memory did not end the group, though the dev stack the soak started runs on in it', async () => {
    const { result, waits } = looks([{ active: true, result: 'success', cgroup: '/x' }], false);
    expect(await result).toBe('success');
    expect(waits()).toBe(0);
  });
});

describe('the commit\'s record once its soak ended', () => {
  it('keeps every pass, says how the soak ended, and names each suite that was running as not finished, with the reason', () => {
    const kept = endedRecord(record, ending('watchdog', { unfinished: soaking.running }));
    expect(kept.checked).toEqual(record.checked);
    expect(kept.soaking).toBeUndefined();
    expect(kept.soakEndings).toEqual([ending('watchdog', { unfinished: soaking.running })]);
    expect(kept.failed!.map((failed) => failed.script)).toEqual(['test:release-live', 'test:mesh-live']);
    expect(kept.failed![0]!.why).toEqual([expect.stringMatching(/^not finished: the memory watchdog ended the soak's group .*Result=oom-kill/)]);
  });

  it('names no suite as unfinished work of its own when the person stopped the soak', () => {
    const kept = endedRecord(record, ending('stopped'));
    expect(kept.failed).toBeUndefined();
    expect(kept.soakEndings).toHaveLength(1);
  });

  it('keeps how the soaks before it ended', () => {
    const kept = endedRecord({ ...record, soakEndings: [ending('stopped')] }, ending('finished', { unfinished: [] }));
    expect(kept.soakEndings!.map((one) => one.how)).toEqual(['stopped', 'finished']);
  });

  it('turns a soak nothing recorded the end of into one whose end is unknown when the next begins', () => {
    const begun = soakBegun(record, { unit: 'koala-soak-9.scope', watchdog: 'inactive' }, AT);
    expect(begun.soaking).toEqual({ unit: 'koala-soak-9.scope', began: AT, watchdog: 'inactive', running: [] });
    expect(begun.soakEndings).toEqual([{ unit: UNIT, began: BEGAN, at: AT, how: 'unknown', watchdog: 'active', unfinished: soaking.running }]);
  });
});

describe('what the next soak says of the last', () => {
  it('says nothing after one that finished or failed by itself, or where there was none', () => {
    expect(lastEndingSaid({ commit: 'c' })).toBeUndefined();
    for (const how of ['finished', 'failed'] as const) expect(lastEndingSaid({ commit: 'c', soakEndings: [ending('watchdog'), ending(how)] })).toBeUndefined();
  });

  it('says that the memory watchdog ended it, when, systemd\'s own result and what had not finished', () => {
    expect(lastEndingSaid({ commit: 'c', soakEndings: [ending('watchdog')] })).toBe(`the last soak of this commit, begun ${BEGAN}, did not finish: the memory watchdog ended the soak's group at ${AT}, as this computer ran short of memory (systemd: ${UNIT}, Result=oom-kill). Not finished then: release-live`);
  });

  it('counts a suite that was running each time memory ended a soak of this commit, so one that causes it is noticed', () => {
    const said = lastEndingSaid({ commit: 'c', soakEndings: [ending('kernel'), ending('stopped'), ending('watchdog', { unfinished: ['test:release-live', 'test:mesh-live'] })] });
    expect(said).toContain('release-live has been running each of the 2 times memory ended a soak of this commit');
    expect(said).not.toContain('mesh-live has been running');
  });

  it.each([
    ['stopped', /it was stopped/], ['kernel', /the kernel's out-of-memory killer ended/], ['memory', /for memory.*Result=oom-kill/], ['killed', /it was killed.*nothing to do with memory/],
    ['unknown', /nothing recorded how it ended.*still running.*restart/],
  ] as const)('says plainly of one that was %s', (how, words) => {
    expect(endingSaid(ending(how))).toMatch(words);
  });

  it('says of one ended without the watchdog that it was not running', () => {
    expect(endingSaid(ending('kernel', { watchdog: 'inactive' }))).toContain('the memory watchdog was not running (inactive)');
  });

  describe('that ran in the terminal\'s own group', () => {
    const { watchdog: _none, ...there } = ending('unknown', { unit: 'koala-soak-4242', ungrouped: 'there is no systemd here' });

    it('says that nothing recorded its end and where it ran, naming memory as one thing that could have ended both', () => {
      expect(lastEndingSaid({ commit: 'c', soakEndings: [there] })).toBe(`the last soak of this commit, begun ${BEGAN}, did not finish: nothing recorded how it ended; it ran in the terminal's own group (there is no systemd here), so a memory shortage, the terminal closing or a restart may have ended it with what records it, or it is still running. Not finished then: release-live`);
    });

    it('says of one that was killed that nothing there can tell whether memory was why, and of one stopped where it ran', () => {
      expect(endingSaid({ ...there, how: 'killed' })).toBe(`it was killed at ${AT}, and nothing here can say whether for memory; it ran in the terminal's own group (there is no systemd here)`);
      expect(endingSaid({ ...there, how: 'stopped' })).toMatch(/^it was stopped at .*; it ran in the terminal's own group \(there is no systemd here\)$/);
    });

    it('keeps the fact on the commit\'s record from its start to its end', () => {
      const begun = soakBegun({ commit: 'c' }, { unit: 'koala-soak-9', ungrouped: 'there is no systemd here' }, AT);
      expect(begun.soaking).toEqual({ unit: 'koala-soak-9', ungrouped: 'there is no systemd here', began: AT, running: [] });
      expect(soakBegun(begun, { unit: 'koala-soak-10.scope', watchdog: 'active' }, AT).soakEndings).toEqual([{ unit: 'koala-soak-9', ungrouped: 'there is no systemd here', began: AT, at: AT, how: 'unknown', unfinished: [] }]);
    });
  });
});

describe('the ledger\'s commit for a soak that did not end by itself', () => {
  it('says how it ended and what had not finished', () => {
    expect(ledgerEnded('c0de00000000ffff', ending('watchdog'))).toBe('The live ledger records c0de00000000 ending early in the soak, ended by the memory watchdog, with release-live not finished');
    expect(ledgerEnded('c0de00000000ffff', ending('stopped', { unfinished: [] }))).toBe('The live ledger records c0de00000000 ending early in the soak, stopped');
  });

  it('is made only for an ending the soak could not record itself', () => {
    expect((['finished', 'failed', 'stopped', 'watchdog', 'kernel', 'memory', 'killed'] as const).filter(earlyEnd)).toEqual(['stopped', 'watchdog', 'kernel', 'memory', 'killed']);
  });
});
