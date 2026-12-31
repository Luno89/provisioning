import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/common';
import { activityFailed, argsOf, ran, resetTemporal, temporal } from './testing/workflow-api.js';

vi.mock('@temporalio/workflow', async () => (await import('./testing/workflow-api.js')).workflowApi);

const { AdoptPlanWorkflow } = await import('./AdoptPlanWorkflow.js');

const ASKED = { ownerId: 'user-1', proposalId: 'p1' };
const ADOPTED = { treeId: 'tree-c', branchIds: [], leafIds: {}, taskIds: {} };
const RECORDS = { adopted: ADOPTED, projectId: 'project-c', treeName: 'Shop', kind: 'change' as const };
const STEPS = ['PlanAdoptProjectActivity', 'PlanAdoptStopActivity', 'PlanAdoptRecordsActivity', 'PlanAdoptDocumentsActivity', 'PlanAdoptSettleActivity'];

beforeEach(() => {
  resetTemporal();
  temporal.answers = {
    PlanAdoptProjectActivity: () => 'project-c',
    PlanAdoptStopActivity: () => [],
    PlanAdoptRecordsActivity: () => RECORDS,
    PlanAdoptDocumentsActivity: () => 'c0ffee',
    PlanAdoptSettleActivity: () => undefined,
    EngineGroveChangedActivity: () => undefined,
    GroveRunInputActivity: () => ({ ticket: { runId: 'grove-run-tree-c~1' }, procedure: {}, inputs: {} }),
    GroveRunNeverStartedActivity: () => undefined,
  };
});

describe('building a plan a person said yes to', () => {
  it('stops what it changes, writes the records and the documents, tells the browser, then starts the tree', async () => {
    expect(await AdoptPlanWorkflow(ASKED)).toEqual({ proposalId: 'p1', status: 'adopted', treeId: 'tree-c', commit: 'c0ffee', growing: { started: true } });
    expect(ran()).toEqual([...STEPS, 'EngineGroveChangedActivity', 'GroveRunInputActivity']);
    expect(argsOf('PlanAdoptDocumentsActivity')).toEqual({ ...ASKED, records: RECORDS });
    expect(argsOf('PlanAdoptSettleActivity')).toEqual({ ...ASKED, status: 'adopted', adopted: { ...ADOPTED, commit: 'c0ffee' } });
    expect(temporal.children).toMatchObject([{ workflow: 'AgentRunWorkflow', workflowId: 'grove-run-tree-c' }]);
  });

  it('names no commit for a change that wrote no document, such as an estimate, and starts no tree when nothing was put back in line', async () => {
    temporal.answers.PlanAdoptRecordsActivity = () => ({ ...RECORDS, grow: false });
    temporal.answers.PlanAdoptDocumentsActivity = () => null;
    expect(await AdoptPlanWorkflow(ASKED)).toEqual({ proposalId: 'p1', status: 'adopted', treeId: 'tree-c', growing: { started: false, reason: 'nothing was put back in line to work' } });
    expect(argsOf('PlanAdoptSettleActivity')).toEqual({ ...ASKED, status: 'adopted', adopted: ADOPTED });
    expect(temporal.children).toEqual([]);
  });

  it('settles the plan as failed, saying why, when its documents cannot be written', async () => {
    temporal.answers.PlanAdoptDocumentsActivity = () => { throw activityFailed('the tree sandbox could not be reached to write the plan'); };
    const reason = 'the tree sandbox could not be reached to write the plan';
    expect(await AdoptPlanWorkflow(ASKED)).toEqual({ proposalId: 'p1', status: 'failed', reason });
    expect(argsOf('PlanAdoptSettleActivity')).toEqual({ ...ASKED, status: 'failed', reason });
    expect(temporal.children).toEqual([]);
  });

  it('is still adopted when the browser cannot be told or the tree cannot start, saying why it is not growing, and ends that run\'s access', async () => {
    temporal.answers.EngineGroveChangedActivity = () => { throw activityFailed('the socket is away'); };
    temporal.childRefused = new Error('no worker takes it');
    expect(await AdoptPlanWorkflow(ASKED)).toMatchObject({ status: 'adopted', commit: 'c0ffee', growing: { started: false, reason: 'no worker takes it' } });
    expect(argsOf('GroveRunNeverStartedActivity')).toEqual({ runId: 'grove-run-tree-c~1' });
  });

  it('counts a tree already running as growing', async () => {
    temporal.childRefused = new WorkflowExecutionAlreadyStartedError('already', 'grove-run-tree-c', 'AgentRunWorkflow');
    expect(await AdoptPlanWorkflow(ASKED)).toMatchObject({ status: 'adopted', growing: { started: true } });
    expect(argsOf('GroveRunNeverStartedActivity')).toEqual({ runId: 'grove-run-tree-c~1' });
  });
});
