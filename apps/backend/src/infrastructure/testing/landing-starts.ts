import { WorkflowNotFoundError, type WorkflowClient } from '@temporalio/client';
import type { mock } from 'vitest-mock-extended';

type Workflows = ReturnType<typeof mock<Pick<WorkflowClient, 'start' | 'getHandle'>>>;

export function landingStarts(workflow: Workflows): { cancelled: string[]; atStart: Promise<void>; release: () => void } {
  const landed = new Set<string>();
  const cancelled: string[] = [];
  workflow.getHandle.mockImplementation(((id: string) => ({ cancel: async () => {
    if (!landed.has(id)) throw new WorkflowNotFoundError('not found', id, undefined);
    cancelled.push(id);
  } })) as never);
  let reachedStart!: () => void;
  const atStart = new Promise<void>((done) => { reachedStart = done; });
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  workflow.start.mockImplementation((async (_type: unknown, options: { workflowId: string }) => { landed.add(options.workflowId); return undefined; }) as never);
  workflow.start.mockImplementationOnce((async (_type: unknown, options: { workflowId: string }) => { reachedStart(); await held; landed.add(options.workflowId); return undefined; }) as never);
  return { cancelled, atStart, release };
}
