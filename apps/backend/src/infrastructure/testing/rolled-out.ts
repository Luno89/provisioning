import { inject } from 'vitest';
import { assessWorkload, Hopeless, localCommands, ROLLOUT_KINDS, rolloutOfOne, waiting, waitUntil, type CrashTries, type WaitOptions } from '@koala/provision';
import { k3sContainer } from '@koala/environments/k3s';

export type Kubectl = (args: string[]) => Promise<string>;

const quiet = { line: () => undefined };

export const sharedK3sEnded = (): Promise<string | undefined> => k3sContainer(inject('k3s').place).ended({ commands: localCommands(process.env) }, quiet);

export async function untilRolledOut(kubectl: Kubectl, namespace: string, workload: string, ended: () => Promise<string | undefined> = sharedK3sEnded, options: WaitOptions = {}): Promise<void> {
  const [kind] = workload.split('/');
  const tries: CrashTries = {};
  await waitUntil(`${workload} in ${namespace} to be ready`, async () => {
    if (kind === 'pod') {
      const pod = JSON.parse(await kubectl(['get', workload, '-n', namespace, '-o', 'json'])) as unknown;
      const health = assessWorkload({ items: [pod] });
      if (health.health === 'unhealthy') throw new Hopeless(`${workload} cannot become ready: ${health.reason}`);
      return health.health === 'healthy' ? true : waiting(health.reason);
    }
    const rollout = rolloutOfOne(JSON.parse(await kubectl(['get', ROLLOUT_KINDS, '-n', namespace, '-o', 'json'])) as unknown, workload, tries);
    if (rollout.state === 'hopeless') throw new Hopeless(`${workload} cannot become ready: ${rollout.reason}`);
    return rollout.state === 'done' ? true : waiting(rollout.waiting);
  }, ended, options);
}
