import { describe, expect, it } from 'vitest';
import { untilRolledOut } from './rolled-out.js';

const pod = (ready: boolean, waiting?: string) => ({
  kind: 'Pod', metadata: { name: 'web' },
  status: { phase: 'Pending', containerStatuses: [{ name: 'web', ready, restartCount: 0, state: waiting ? { waiting: { reason: waiting, message: `${waiting} for busybox` } } : { running: {} } }] },
});

const answering = (answers: unknown[]) => async () => JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]);
const never = async (): Promise<undefined> => undefined;
const noPause = { pause: async () => undefined };

describe('waiting in a test until a workload on a cluster is ready', () => {
  it('ends once a pod is ready, waiting while it is not', async () => {
    const asked = [pod(false), pod(false), pod(true)];
    await untilRolledOut(answering(asked), 'shop', 'pod/web', never, noPause);
    expect(asked).toHaveLength(1);
  });

  it('fails at once with why when the pod can never become ready', async () => {
    await expect(untilRolledOut(answering([pod(false, 'ErrImagePull')]), 'shop', 'pod/web', never, noPause)).rejects.toThrow(/pod\/web cannot become ready: /);
  });

  it('fails with why once the cluster it waits on has ended', async () => {
    await expect(untilRolledOut(answering([pod(false)]), 'shop', 'pod/web', async () => 'k3s\'s container exited with 1', noPause)).rejects.toThrow('pod/web in shop to be ready: k3s\'s container exited with 1');
  });
});
