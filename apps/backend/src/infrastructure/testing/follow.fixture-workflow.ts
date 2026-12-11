import { ApplicationFailure, condition, defineSignal, setHandler } from '@temporalio/workflow';

export async function deploys(outcome: 'healthy' | 'fails'): Promise<{ workload: string }> {
  if (outcome === 'fails') throw ApplicationFailure.nonRetryable('the app did not come up');
  return { workload: 'healthy' };
}

export async function waitsToBeCancelled(): Promise<void> {
  await condition(() => false);
}

export async function deploysWhenTold(): Promise<{ workload: string }> {
  let told = false;
  setHandler(defineSignal('deploy'), () => { told = true; });
  await condition(() => told);
  return { workload: 'healthy' };
}
