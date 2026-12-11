import { k3sAnswers, serviceStep, waiting, untilFound, type CommandRunner, type Kubectl, type Progress, type Provider, type ServiceContext, type Step, type StepState, type WipeScope } from '@koala/provision';

const quiet: Progress = { line: () => undefined };

export const K3S_TITLE = 'k3s, its node, DNS and add-ons ready';

export const K3S_IMAGE = 'rancher/k3s:v1.36.4-k3s1@sha256:edad48e12bf81c3a09ac1c05c0c0ffaaa22145980b989d6fae84543a76b83657';

export const K3S_OWN_NAMESPACES = ['default', 'kube-node-lease', 'kube-public', 'kube-system'] as const;

export const K3S_OWN_ADDONS = ['ccm', 'coredns', 'local-storage', 'rolebindings', 'runtimes'] as const;

const ADDONS = 'jsonpath={range .items[*]}{.metadata.name}={.spec.checksum}{"\\n"}{end}';
const AVAILABLE = 'jsonpath={range .items[*]}{.metadata.name}={.status.conditions[?(@.type=="Available")].status}{"\\n"}{end}';

const pairs = (text: string): Array<[string, string]> => text.split('\n').filter(Boolean).map((line) => {
  const at = line.indexOf('=');
  return [line.slice(0, at), line.slice(at + 1)];
});

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function addOnsReady(kubectl: Kubectl): Promise<StepState> {
  try {
    const [account, listed, deployments] = await Promise.all([
      kubectl(['get', 'serviceaccount', 'default', '-n', 'default', '--ignore-not-found', '-o', 'name']),
      kubectl(['get', 'addons', '-n', 'kube-system', '-o', ADDONS]),
      kubectl(['get', 'deployments', '-n', 'kube-system', '-o', AVAILABLE]),
    ]);
    if (!account.trim()) return { done: false, why: 'it has made no default service account yet' };
    const addons = pairs(listed);
    const missing = K3S_OWN_ADDONS.filter((name) => !addons.some(([addon]) => addon === name));
    const unapplied = addons.filter(([, checksum]) => !checksum).map(([name]) => name);
    if (missing.length > 0 || unapplied.length > 0) return { done: false, why: `its own add-ons are not all applied yet: ${[...missing, ...unapplied].join(', ')}` };
    const unavailable = pairs(deployments).filter(([, available]) => available !== 'True').map(([name]) => name);
    if (unavailable.length > 0) return { done: false, why: `${unavailable.join(', ')} in kube-system not available yet` };
    return { done: true };
  } catch (err) {
    return { done: false, why: `its API refuses kubectl while it starts: ${messageOf(err)}` };
  }
}

export function k3sReady(kubectl: Kubectl, since: () => number | Promise<number> = () => 0): () => Promise<StepState> {
  const node = k3sAnswers(kubectl, since);
  return async () => {
    const [answered, addOns] = await Promise.all([node(), addOnsReady(kubectl)]);
    return answered.done ? addOns : answered;
  };
}

const isOwn = (name: string): boolean => (K3S_OWN_NAMESPACES as readonly string[]).includes(name);

const namespacesOn = async (kubectl: Kubectl): Promise<string[]> => (await kubectl(['get', 'namespaces', '-o', 'jsonpath={.items[*].metadata.name}'])).split(' ').filter(Boolean);

interface Volume { metadata: { name: string }; spec: { claimRef?: { namespace?: string }; persistentVolumeReclaimPolicy?: string } }

const volumesClaimedIn = async (kubectl: Kubectl, namespaces: readonly string[]): Promise<Volume[]> =>
  (JSON.parse(await kubectl(['get', 'persistentvolumes', '-o', 'json'])) as { items: Volume[] }).items.filter((volume) => namespaces.includes(volume.spec.claimRef?.namespace ?? ''));

export type Ended<Context> = (ctx: Context, progress: Progress) => Promise<string | undefined>;

export function k3sWipe<Context extends ServiceContext>(kubectlIn: (ctx: Context) => Kubectl, ended: Ended<Context>): (ctx: Context, progress: Progress, scope: WipeScope) => Promise<void> {
  return async (ctx, progress, scope) => {
    if (scope.mark === '') throw new Error('a wipe scoped by an empty stamp would remove every namespace; name the stamp, or no scope to wipe everything');
    const kubectl = kubectlIn(ctx);
    const removed = (await namespacesOn(kubectl)).filter((name) => !isOwn(name) && (scope.mark === undefined || name.startsWith(scope.mark)));
    const which = scope.mark === undefined ? 'every namespace but k3s\'s own' : `the namespaces stamped ${scope.mark}`;
    if (removed.length === 0) {
      progress.line(`${which}: none to remove`);
      return;
    }
    const running = new Set((await kubectl(['get', 'pods', '--all-namespaces', '-o', 'jsonpath={.items[*].metadata.namespace}'])).split(' '));
    for (const namespace of removed.filter((name) => running.has(name))) await kubectl(['delete', 'pods', '--all', '-n', namespace, '--grace-period=0', '--force', '--ignore-not-found', '--wait=false']);
    await kubectl(['delete', 'namespace', ...removed, '--ignore-not-found', '--wait=false']);
    await untilFound(`${removed.join(', ')} to be gone`, async () => {
      const left = (await namespacesOn(kubectl)).filter((name) => removed.includes(name));
      return left.length === 0 ? true : waiting(`still there: ${left.join(', ')}`);
    }, () => ended(ctx, progress), ctx.probing);
    const held = await volumesClaimedIn(kubectl, removed);
    const kept = held.filter((volume) => volume.spec.persistentVolumeReclaimPolicy === 'Retain').map((volume) => volume.metadata.name);
    if (kept.length > 0) await kubectl(['delete', 'persistentvolume', ...kept, '--ignore-not-found', '--wait=false']);
    if (held.length > 0) {
      await untilFound(`the volumes ${removed.join(', ')} held to be gone`, async () => {
        const left = await volumesClaimedIn(kubectl, removed);
        return left.length === 0 ? true : waiting(`still there: ${left.map((volume) => `persistentvolume/${volume.metadata.name}`).join(', ')}`);
      }, () => ended(ctx, progress), ctx.probing);
    }
    progress.line(`removed ${which}: ${removed.join(', ')}`);
  };
}

export type K3sStep<Context> = Step<Context> & Required<Pick<Step<Context>, 'check' | 'apply' | 'wipe'>>;

export interface K3sProvider<Context> extends Provider<Context> {
  startedAt(ctx: Context): Promise<number>;
}

const SECOND_MS = 1000;

const toTheSecond = (ms: number): number => Math.floor(ms / SECOND_MS) * SECOND_MS;

export function k3sServiceStep<Context extends ServiceContext>(provider: K3sProvider<Context>, kubectlIn: (ctx: Context) => Kubectl): K3sStep<Context> {
  const step = serviceStep<Context>({ id: 'k3s', title: K3S_TITLE, provider, answers: (ctx) => k3sReady(kubectlIn(ctx), async () => toTheSecond(await provider.startedAt(ctx)))() });
  return { ...step, check: step.check!, apply: step.apply, wipe: k3sWipe(kubectlIn, (ctx, progress) => provider.ended(ctx, progress)) };
}

export interface K3sOnRoot {
  script: string;
  cluster: string;
}

export const k3sUnitOf = (cluster: string): string => `k3s-${cluster}.service`;

const SYSTEMCTL_ANSWERS = [0, 1, 2, 3, 4];

const UNIX_STAMP = /^@(\d+)$/;

export function k3sThroughClusterSh<Context extends ServiceContext & { commands: CommandRunner }>(root: K3sOnRoot): K3sProvider<Context> {
  const unit = k3sUnitOf(root.cluster);
  const activeState = async (ctx: Context): Promise<string> => (await ctx.commands.run({ command: 'systemctl', args: ['show', unit, '--property=ActiveState', '--value'] }, quiet)).stdout.trim();
  return {
    async running(ctx) {
      const state = (await ctx.commands.run({ command: 'systemctl', args: ['is-active', unit], accept: SYSTEMCTL_ANSWERS }, quiet)).stdout.trim();
      return state === 'active' ? { done: true } : { done: false, why: `${unit} is ${state}` };
    },
    async start(ctx, progress) {
      await ctx.commands.run({ command: 'bash', args: [root.script, 'create', root.cluster] }, progress);
    },
    async startedAt(ctx) {
      const said = (await ctx.commands.run({ command: 'systemctl', args: ['show', unit, '--property=InactiveExitTimestamp', '--value', '--timestamp=unix'] }, quiet)).stdout.trim();
      const seconds = UNIX_STAMP.exec(said)?.[1];
      if (seconds === undefined) throw new Error(`${unit} says no time it started: systemd answered "${said}"`);
      return Number(seconds) * SECOND_MS;
    },
    async ended(ctx) {
      const state = await activeState(ctx);
      if (state === 'failed') return `${unit} failed: journalctl -u ${unit} says why`;
      return state === 'inactive' ? `${unit} is inactive since it was started: journalctl -u ${unit} says why` : undefined;
    },
  };
}
