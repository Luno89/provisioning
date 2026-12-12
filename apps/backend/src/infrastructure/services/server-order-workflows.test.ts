import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { WorkflowClient, WorkflowHandle } from '@temporalio/client';
import { ownerIn } from '../../platform/index.js';
import { serverOrderWorkflowsOn } from './server-order-workflows.js';

function onTemporal() {
  const workflow = mock<Pick<WorkflowClient, 'start' | 'getHandle'>>();
  const handle = mock<WorkflowHandle>();
  workflow.getHandle.mockReturnValue(handle);
  return { workflow, handle, orders: serverOrderWorkflowsOn({ client: async () => ({ workflow: workflow as unknown as WorkflowClient }), queue: 'koala-host' }) };
}

describe('the workflow that follows a server order', () => {
  it('is started for an order taking over a server the person has, on the host queue, owned by the person, under the order\'s own id', async () => {
    const { workflow, orders } = onTemporal();
    expect(await orders.startFollowing({ id: 'o1', ownerId: 'u1', takeOver: { address: '51.68.10.20', hostKey: 'ssh-ed25519 AAAAHOST' } })).toBe('root-node-o1');
    const [type, options] = workflow.start.mock.calls[0]!;
    expect((type as { name: string }).name).toBe('RootNodeWorkflow');
    expect(options).toMatchObject({ workflowId: 'root-node-o1', taskQueue: 'koala-host', args: ['o1', 'take-over'] });
    expect(ownerIn(options.typedSearchAttributes as never)).toBe('u1');
  });

  it('is started for an order buying a server when the order takes none over', async () => {
    const { workflow, orders } = onTemporal();
    await orders.startFollowing({ id: 'o2', ownerId: 'u1' });
    expect(workflow.start.mock.calls[0]?.[1]).toMatchObject({ workflowId: 'root-node-o2', args: ['o2', 'buy'] });
  });

  it('is told the key is installed, or to make backups again, by the signal the workflow listens for', async () => {
    const { workflow, handle, orders } = onTemporal();
    await orders.signalOrder('root-node-o1', 'keyInstalled');
    await orders.signalOrder('root-node-o1', 'backupsAgain');
    expect(workflow.getHandle.mock.calls.map(([id]) => id)).toEqual(['root-node-o1', 'root-node-o1']);
    expect(handle.signal.mock.calls.map(([signal]) => (signal as { name: string }).name)).toEqual(['keyInstalled', 'backupsAgain']);
  });

  it('is cancelled when the order stops being followed, so it hands back what it holds', async () => {
    const { workflow, handle, orders } = onTemporal();
    await orders.stopFollowing('root-node-o1');
    expect(workflow.getHandle).toHaveBeenCalledWith('root-node-o1');
    expect(handle.cancel).toHaveBeenCalledOnce();
  });
});
