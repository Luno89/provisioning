import type { Step, WipeScope } from '@koala/provision';
import { leftStepOf, type Recorded } from './applied.js';
import { stepOf, type StepRecord, type WorldContext } from './registry.js';

export interface GoneRun {
  pid: number;
  whose: string;
  path: string;
  records: Recorded[];
}

export interface PlannedAction {
  id: string;
  title: string;
  action: 'create' | 'keep' | 'wipe' | 'remove';
  why: string;
}

const SIGN = { create: '+', keep: '=', wipe: '~', remove: '-' } as const;

export async function planWorld(steps: readonly Step<WorldContext>[], ctx: WorldContext, recorded: readonly StepRecord[], gone: readonly GoneRun[], scope?: WipeScope): Promise<PlannedAction[]> {
  const actions: PlannedAction[] = [];
  for (const run of gone) {
    for (const record of run.records) {
      const step = leftStepOf(run.path, run.whose, record);
      actions.push({ id: step.id, title: step.title, action: 'remove', why: `left by ${run.whose}` });
    }
    if (run.records.length === 0) actions.push({ id: `run-folder-${run.pid}`, title: `the folder of ${run.whose}`, action: 'remove', why: `${run.path} is left behind` });
  }
  for (const record of recorded) {
    const step = stepOf(record);
    const state = await step.check(ctx);
    if (!state.done) actions.push({ id: step.id, title: step.title, action: 'remove', why: `drift: this run recorded it, but ${state.why}` });
  }
  for (const step of steps) {
    const state = await step.check(ctx);
    if (!state.done) actions.push({ id: step.id, title: step.title, action: 'create', why: state.why });
    else if (step.wipe && scope?.mark !== undefined) actions.push({ id: step.id, title: step.title, action: 'wipe', why: `what it holds under ${scope.mark} is wiped` });
    else actions.push({ id: step.id, title: step.title, action: 'keep', why: 'already there' });
  }
  return actions;
}

export const planSaid = (actions: readonly PlannedAction[]): string => actions.map((one) => `${SIGN[one.action]} ${one.action} ${one.title}: ${one.why}`).join('\n');
