import { describe, expect, it } from 'vitest';
import { matching } from '../../apps/backend/src/platform/lib/test-matchers.js';
import { dailyResume, runDaily, type DailyStage, type StagePassed } from './daily.js';

const STAGES: DailyStage[] = [
  { id: 'root', name: 'root installed on AlmaLinux' },
  { id: 'root-checks', name: 'root\'s own checks' },
  { id: 'join', name: 'this computer joins' },
  { id: 'model', name: 'a chat with the person\'s own model' },
];
const passed = (...ids: string[]) => ids.map((id) => ({ id, minutes: 1, at: '2026-11-30T10:00:00Z' }));

describe('where a daily run picks up', () => {
  it('starts from the first stage with a fresh root when nothing has passed', () => {
    expect(dailyResume(STAGES, [], { alive: false })).toEqual({ from: 'root', fresh: true });
  });

  it('goes back to the root saved after the last stage that passed, and runs the next', () => {
    expect(dailyResume(STAGES, passed('root', 'root-checks', 'join'), { alive: true })).toEqual({ from: 'model', restore: 'after-join' });
  });

  it('starts again with a fresh root when the root that passed is gone, saying why', () => {
    expect(dailyResume(STAGES, passed('root', 'root-checks'), { alive: false })).toEqual({ from: 'root', fresh: true, why: 'the root VM from the stages that passed is gone' });
  });

  it('counts only the stages that passed in order, so one recorded after a gap is run again', () => {
    expect(dailyResume(STAGES, passed('root', 'join'), { alive: true })).toEqual({ from: 'root-checks', restore: 'after-root' });
  });

  it('has nothing to run once every stage passed', () => {
    expect(dailyResume(STAGES, passed('root', 'root-checks', 'join', 'model'), { alive: true })).toEqual({ done: true });
  });
});

describe('a daily run', () => {
  const vmCalls: string[] = [];
  const fakeVm = (id: string) => ({
    state: { name: id, workDir: `/vm/${id}`, port: 1, k3sApiPort: 2, username: 'almalinux', monitorPath: '/m' },
    snapshot: async (label: string) => { vmCalls.push(`${id} save ${label}`); },
    restore: async (label: string) => { vmCalls.push(`${id} load ${label}`); },
    destroy: async () => { vmCalls.push(`${id} destroy`); },
  });
  const stage = (id: string, ran: string[], fails?: string) => ({ id, name: `stage ${id}`, run: async () => { ran.push(id); if (fails) throw new Error(fails); } });

  it('runs each stage in order, saving root after each and recording it as it passes', async () => {
    vmCalls.length = 0;
    const ran: string[] = [];
    const saved: string[][] = [];
    const said: string[] = [];
    const ok = await runDaily([stage('root', ran), stage('join', ran)], {
      passed: [], attach: async () => undefined, create: async () => fakeVm('vm1'),
      save: (passed) => saved.push(passed.map((one) => one.id)), say: (line) => said.push(line), now: () => 0,
    });
    expect(ok).toBe(true);
    expect(ran).toEqual(['root', 'join']);
    expect(vmCalls).toEqual(['vm1 save after-root', 'vm1 save after-join']);
    expect(saved.at(-1)).toEqual(['root', 'join']);
    expect(said).toEqual(expect.arrayContaining([matching(/✓ stage root/), matching(/✓ stage join/)]));
  });

  it('stops at a stage that fails, saying why, and picks up there next time from root as it was before it', async () => {
    vmCalls.length = 0;
    const ran: string[] = [];
    let passed: StagePassed[] = [];
    const said: string[] = [];
    const deps = (fails?: string) => ({
      passed, vmState: fakeVm('vm1').state, attach: async () => fakeVm('vm1'), create: async () => fakeVm('vm2'),
      save: (now: StagePassed[]) => { passed = now; }, say: (line: string) => said.push(line), now: () => 0,
    });
    expect(await runDaily([stage('root', ran), stage('join', ran, 'the join was refused')], { ...deps(), vmState: undefined, attach: async () => undefined })).toBe(false);
    expect(said.at(-1)).toMatch(/✗ stage join: the join was refused/);
    expect(passed.map((one) => one.id)).toEqual(['root']);
    vmCalls.length = 0;
    ran.length = 0;
    expect(await runDaily([stage('root', ran), stage('join', ran)], deps())).toBe(true);
    expect(ran).toEqual(['join']);
    expect(vmCalls).toEqual(['vm1 load after-root', 'vm1 save after-join']);
  });
});
