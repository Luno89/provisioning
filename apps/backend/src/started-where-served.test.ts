import { describe, expect, it } from 'vitest';
import * as bundle from './workflows/index.js';
import { executeDestroyAppWorkflow } from './workflows/DestroyAppWorkflow.js';
import { queueOf, roleRuns, WORKFLOWS } from './platform/index.js';
import { APP_JOB_STARTS } from './infrastructure/services/AppJobs.js';
import { BUILD_START } from './infrastructure/services/TemporalBridge.js';
import { INSTALL_START } from './machines/wiring/sides.js';
import { DESTROY_QUEUE } from './activities/app-destroy-started.js';

interface Start { by: string; workflow: (...args: never[]) => unknown; queue: string }

const STARTS: Start[] = [
  ...APP_JOB_STARTS.map((start) => ({ by: 'an app job', ...start })),
  { by: 'a build', ...BUILD_START },
  { by: 'putting Koala on a machine', ...INSTALL_START },
  { by: 'a removal', workflow: executeDestroyAppWorkflow, queue: DESTROY_QUEUE },
];

function servedProblems(starts: readonly Start[], exported: Record<string, unknown>): string[] {
  return starts.flatMap(({ by, workflow, queue }) => {
    const name = workflow.name;
    if (exported[name] !== workflow) return [`${by} starts ${name}, which the bundle every worker loads does not export`];
    const registered = WORKFLOWS[name];
    if (!registered) return [`${by} starts ${name}, which no queue is named for`];
    if (queueOf(registered.place) !== queue) return [`${by} starts ${name} on ${queue}, but its worker serves ${queueOf(registered.place)}`];
    return registered.roles.filter((role) => !roleRuns(role, registered.place)).map((role) => `${by} starts ${name} on ${role}, which runs no ${registered.place} worker`);
  });
}

describe('every workflow Koala starts for a person is one a worker takes', () => {
  it('is in the bundle every worker loads, named on the queue it is started on, which a worker of each role that starts it serves', () => {
    expect(servedProblems(STARTS, bundle as Record<string, unknown>)).toEqual([]);
  });

  it('says which start is wrong and how, so a refusal Temporal would give a person fails here first', () => {
    const missing = async function executeNowhereWorkflow(): Promise<void> {};
    expect(servedProblems([{ by: 'an app job', workflow: missing, queue: 'cluster-ops-queue' }], bundle as Record<string, unknown>)).toEqual(['an app job starts executeNowhereWorkflow, which the bundle every worker loads does not export']);
    expect(servedProblems([{ by: 'a build', workflow: bundle.executePipelineRunWorkflow, queue: 'host-ops-queue' }], bundle as Record<string, unknown>)).toEqual(['a build starts executePipelineRunWorkflow on host-ops-queue, but its worker serves cluster-ops-queue']);
  });
});
