import { ActivityFailure, ApplicationFailure, CancelledFailure, RetryState, type SearchAttributePair } from '@temporalio/common';
import { isCancellation } from '@temporalio/workflow/lib/errors.js';

type Answer = (...args: never[]) => unknown;

export interface Called { activity: string; args: unknown[]; taskQueue: string | undefined }

interface Waiting { until: () => boolean; done: () => void }

export interface WorkflowStandIn {
  called: Called[];
  answers: Record<string, Answer>;
  unpatched: Set<string>;
  slept: string[];
  children: Array<{ workflow: string; workflowId: string | undefined; taskQueue: string | undefined; args: unknown[] }>;
  childResult: (workflowId: string | undefined) => Promise<unknown>;
  workflowId: string;
  searchAttributes: SearchAttributePair[];
  handlers: Map<string, (...args: never[]) => unknown>;
  waiting: Waiting[];
  cancelled: number;
  pending: Array<(err: Error) => void>;
  blocking: Array<() => void>;
}

const fresh = (): WorkflowStandIn => ({
  called: [],
  answers: {},
  unpatched: new Set(),
  slept: [],
  children: [],
  childResult: async () => undefined,
  workflowId: 'workflow-under-test',
  searchAttributes: [],
  handlers: new Map(),
  waiting: [],
  cancelled: 0,
  pending: [],
  blocking: [],
});

export const untilCancelled = (): Promise<never> => new Promise<never>((_done, fail) => { temporal.pending.push(fail); });

export const temporal: WorkflowStandIn = fresh();

export function resetTemporal(): void {
  Object.assign(temporal, fresh());
}

export const ran = (): string[] => temporal.called.map((call) => call.activity);

export const argsOf = (activity: string): unknown => temporal.called.find((call) => call.activity === activity)?.args[0];

function wake(): void {
  for (const waiter of [...temporal.waiting]) {
    if (!waiter.until()) continue;
    temporal.waiting.splice(temporal.waiting.indexOf(waiter), 1);
    waiter.done();
  }
}

export async function signal(name: string, ...args: unknown[]): Promise<void> {
  const handler = temporal.handlers.get(name);
  if (!handler) throw new Error(`the workflow set no handler for ${name}`);
  await (handler as (...given: unknown[]) => unknown)(...args);
  wake();
}

export const blocks = (): Promise<void> => new Promise<void>((heard) => { temporal.blocking.push(heard); });

export const activityFailed = (message: string): ActivityFailure =>
  new ActivityFailure('Activity task failed', 'Activity', 'activity', RetryState.NON_RETRYABLE_FAILURE, 'worker', ApplicationFailure.nonRetryable(message, 'Failed'));

export const cancelled = (): CancelledFailure => new CancelledFailure('the workflow was cancelled');

export const workflowApi = {
  proxyActivities: (options: { taskQueue?: string } = {}) => new Proxy({}, {
    get: (_target, activity: string) => async (...args: unknown[]) => {
      temporal.called.push({ activity, args, taskQueue: options.taskQueue });
      const answer = temporal.answers[activity];
      if (!answer) throw new Error(`the workflow ran ${activity}, which the test does not answer`);
      return (answer as (...given: unknown[]) => unknown)(...args);
    },
  }),
  patched: (id: string) => !temporal.unpatched.has(id),
  sleep: async (duration: string) => { temporal.slept.push(duration); },
  condition: (until: () => boolean) => new Promise<void>((done) => {
    if (until()) done();
    else {
      temporal.waiting.push({ until, done });
      for (const heard of temporal.blocking.splice(0)) heard();
    }
  }),
  defineSignal: (name: string) => name,
  defineQuery: (name: string) => name,
  setHandler: (name: string, handler: (...args: never[]) => unknown) => { temporal.handlers.set(name, handler); },
  workflowInfo: () => ({ workflowId: temporal.workflowId, typedSearchAttributes: temporal.searchAttributes }),
  startChild: async (workflow: { name: string }, options: { workflowId?: string; taskQueue?: string; args?: unknown[] }) => {
    temporal.children.push({ workflow: workflow.name, workflowId: options.workflowId, taskQueue: options.taskQueue, args: options.args ?? [] });
    return { workflowId: options.workflowId, result: () => temporal.childResult(options.workflowId) };
  },
  CancellationScope: {
    cancellable: <T>(work: () => Promise<T>) => work(),
    nonCancellable: <T>(work: () => Promise<T>) => work(),
    current: () => ({
      cancel: () => {
        temporal.cancelled += 1;
        for (const fail of temporal.pending.splice(0)) fail(new CancelledFailure('the scope was cancelled'));
      },
    }),
  },
  isCancellation,
  log: { info: () => undefined, warn: () => undefined },
  ApplicationFailure,
  ActivityFailure,
};
