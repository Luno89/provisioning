import { appendFile } from 'node:fs/promises';
import { ignore } from '@koala/engine-core/failures';
import type { GpuVendor } from '@koala/engine-core';
import { GPU_PLUGINS, type ClusterAccess, type MachineOfCluster, type Provisioner, type Reach } from '../infrastructure/index.js';
import { handedReach } from './handed-reach.js';
import { GpusCannotRun, untilGpusAdvertised } from './machine-gpus.js';
import { setupTarget } from './setup-target.js';

export interface VerifyGpuRuntimeArgs {
  clusterId: string;
  reach?: Reach | undefined;
  vendor?: GpuVendor | undefined;
  resource?: string | undefined;
  count?: number | undefined;
  machine?: string | undefined;
  app?: string | undefined;
  device?: MachineOfCluster | undefined;
  startsWithout?: boolean | undefined;
  logFile?: string | undefined;
}

export interface GpuCheckSteps {
  access: Pick<ClusterAccess, 'kubectl' | 'chartCluster'>;
  provisioner: Provisioner;
}

export async function VerifyGpuRuntimeActivity(args: VerifyGpuRuntimeArgs, steps: GpuCheckSteps): Promise<void> {
  if (!args.count || args.count < 1) throw new GpusCannotRun('the deploy did not say how many GPUs it uses: deploy it again, saying 1 or more. Koala runs no model on CPU.');
  if (!args.vendor) throw new GpusCannotRun('the deploy did not say which GPUs it uses: deploy it again, and Koala takes them from what the machine reports');
  if (!args.resource) throw new GpusCannotRun('the deploy did not say which resource its GPUs are offered to pods under: deploy it again, and Koala takes it from what the machine reports');
  const reach = handedReach(args);
  const machine = args.machine ?? args.clusterId;
  const app = args.app ?? 'this app';
  const plugin = GPU_PLUGINS[args.vendor];
  let noted: Promise<void> = Promise.resolve();
  const note = (line: string): void => {
    noted = noted.then(() => (args.logFile ? appendFile(args.logFile, line.split('\n').map((one) => `[gpus] ${one}\n`).join('')).catch(ignore('the log only shows progress, and the check goes on without it')) : undefined));
  };
  const pluginThere = async () => (await steps.access.kubectl(reach, ['get', 'daemonset', plugin.daemonSet, '-n', plugin.namespace, '--ignore-not-found', '-o', 'name'])).trim() !== '';

  try {
    if (!(await pluginThere())) {
      note(`the ${plugin.label} device plugin is not on ${machine} yet: ${args.startsWithout ? `Koala sets ${machine} up, which readies its GPUs, while ${app} starts` : `waiting for Koala to set ${machine} up, which readies its GPUs`}`);
      const run = await steps.provisioner.ensure(setupTarget({ name: app, clusterId: args.clusterId, clusterName: machine, machine: args.device }, reach), 'missing');
      if (args.startsWithout) return;
      const settled = await steps.provisioner.settled(run.id);
      if (settled.state === 'failed') throw new GpusCannotRun(`Koala could not ready the GPUs of ${machine}, which ${app} needs: ${settled.why}`);
      if (!(await pluginThere())) {
        throw new GpusCannotRun(`the ${plugin.label} device plugin is not on ${machine} though Koala has set ${machine} up: ${machine} does not report the ${plugin.label} GPUs this deploy asks for. Check what My Machines shows of ${machine}, then deploy again.`);
      }
    }
    if (args.startsWithout) return;
    await untilGpusAdvertised({ access: steps.access, reach, machine, note, again: 'deploy again' }, { vendor: args.vendor, resource: args.resource, count: args.count });
  } finally {
    await noted;
  }
}
