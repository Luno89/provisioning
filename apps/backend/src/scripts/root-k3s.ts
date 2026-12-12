import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localCommands, runSteps, StepFailed, terminalReporter, type ComposeContext, type Kubectl, type Terminal } from '@koala/provision';
import { k3sServiceStep, k3sThroughClusterSh, type K3sOnRoot, type K3sStep } from '@koala/environments/k3s/root';
import { clusterAccessOfKubeconfig } from '../infrastructure/index.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const ROOT_K3S_CLUSTER = 'provisioning-lunorica';

export interface RootK3s extends K3sOnRoot {
  kubeconfig: string;
}

export const rootK3sIn = (repo: string): RootK3s => ({ script: join(repo, 'scripts', 'cluster.sh'), cluster: ROOT_K3S_CLUSTER, kubeconfig: `/var/lib/rancher/k3s-${ROOT_K3S_CLUSTER}/kubeconfig.yaml` });

export const kubectlThroughClusterAccess = (root: RootK3s): Kubectl => async (args) => {
  const { access, target } = clusterAccessOfKubeconfig(await readFile(root.kubeconfig, 'utf8'), root.cluster);
  return access.kubectl(target, args);
};

export const rootK3sStep = (root: RootK3s, kubectlOf: (root: RootK3s) => Kubectl = kubectlThroughClusterAccess): K3sStep<ComposeContext> =>
  k3sServiceStep<ComposeContext>(k3sThroughClusterSh(root), () => kubectlOf(root));

export async function rootK3s(env: Readonly<Record<string, string | undefined>>, terminal: Terminal): Promise<void> {
  await runSteps([rootK3sStep(rootK3sIn(REPO))], { commands: localCommands(env) }, terminalReporter(terminal));
}

export async function endOf(check: Promise<void>, errors: Terminal, program: { exitCode?: string | number | null | undefined }): Promise<void> {
  await check.catch((err: unknown) => {
    if (!(err instanceof StepFailed)) errors.write(`root's k3s could not be checked: ${err instanceof Error ? err.message : String(err)}\n`);
    program.exitCode = 1;
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await endOf(rootK3s(process.env, process.stdout), process.stderr, process);
}
