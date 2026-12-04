interface Container { name: string; securityContext?: { privileged?: boolean } }
interface Volume { name: string; hostPath?: { path: string } }
interface PodSpec {
  hostNetwork?: boolean;
  hostIPC?: boolean;
  hostIpc?: boolean;
  hostPID?: boolean;
  serviceAccountName?: string;
  serviceAccount?: string;
  automountServiceAccountToken?: boolean;
  containers?: Container[];
  initContainers?: Container[];
  volumes?: Volume[];
  container?: Container[];
  initContainer?: Container[];
  volume?: Volume[];
}
interface Manifest { kind?: string; metadata?: { name?: string }; automountServiceAccountToken?: boolean; spec?: PodSpec & { template?: { spec?: PodSpec } } }

const POD_TEMPLATES = new Set(['Job', 'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet']);

export interface PodAllowances {
  account?: string;
  hostFolder?: string;
  needsApi?: string;
  readsTheHost?: string;
}

export function koalaRightsIn(manifests: readonly unknown[], allowed: PodAllowances = {}): string[] {
  const accountsMount = new Map((manifests as Manifest[]).filter((manifest) => manifest.kind === 'ServiceAccount').map((manifest) => [manifest.metadata?.name ?? 'default', manifest.automountServiceAccountToken !== false]));
  const pods = (manifests as Manifest[]).flatMap((manifest) => {
    const name = `${manifest.kind}/${manifest.metadata?.name}`;
    if (manifest.kind === 'Pod' && manifest.spec) return [{ name, pod: manifest.spec }];
    if (POD_TEMPLATES.has(manifest.kind ?? '') && manifest.spec?.template?.spec) return [{ name, pod: manifest.spec.template.spec }];
    return [];
  });
  if (pods.length === 0) return ['no pod in what was built'];
  return pods.flatMap(({ name, pod }) => {
    const account = pod.serviceAccountName ?? pod.serviceAccount;
    const mountsToken = pod.automountServiceAccountToken ?? accountsMount.get(account ?? 'default') ?? true;
    const host = allowed.readsTheHost === undefined;
    return [
      ...(account === undefined || account === allowed.account ? [] : [`${name} runs as service account ${account}`]),
      ...(mountsToken && allowed.needsApi === undefined ? [`${name} mounts a service account token`] : []),
      ...[...(pod.containers ?? pod.container ?? []), ...(pod.initContainers ?? pod.initContainer ?? [])].filter((c) => c.securityContext?.privileged).map((c) => `${name}'s ${c.name} is privileged`),
      ...(pod.volumes ?? pod.volume ?? []).filter((v) => host && v.hostPath && v.hostPath.path !== allowed.hostFolder).map((v) => `${name} mounts the host's ${v.hostPath!.path}`),
      ...(host && pod.hostNetwork ? [`${name} shares the host's network`] : []),
      ...(pod.hostIPC ?? pod.hostIpc ? [`${name} shares the host's IPC`] : []),
      ...(host && pod.hostPID ? [`${name} shares the host's processes`] : []),
    ];
  });
}
