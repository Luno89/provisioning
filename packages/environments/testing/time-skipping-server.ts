import { Connection } from '@temporalio/client';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { temporalTestServerExecutable } from '@koala/engine-core/testing/shared';
import { processProvider, removeSteps, runSteps, serviceStep, type StepState } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { runOwnedEnv } from '../src/run.js';

export interface TimeSkippingServer {
  address: string;
  remove(): Promise<void>;
}

const answersAt = (address: string) => async (): Promise<StepState> => {
  await (await Connection.connect({ address })).close();
  return { done: true };
};

export async function timeSkippingServer(at: { port?: number } = {}): Promise<TimeSkippingServer> {
  const port = at.port ?? await portToHandOn();
  const address = `127.0.0.1:${port}`;
  const provider = processProvider({ name: 'temporal-test-server', command: temporalTestServerExecutable().path, args: [String(port)], env: runOwnedEnv(), cannotStart: /Failed to bind to address/ });
  const step = serviceStep({ id: 'temporal-time-skipping', title: 'Temporal\'s test server, whose clock a test moves,', provider, answers: answersAt(address) });
  const remove = (): Promise<void> => removeSteps([step], {}, memoryReporter());
  try {
    await runSteps([step], {}, memoryReporter());
  } catch (failure) {
    await remove();
    throw failure;
  }
  return { address, remove };
}
