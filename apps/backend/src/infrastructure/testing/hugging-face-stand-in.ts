import type { ClusterAccess, Reach } from '../index.js';
import { untilListed, untilRolledOut, type Ending } from './rolled-out.js';

export const STAND_IN_IMAGE = 'python:3.12-slim';

const SERVING = [
  'set -e',
  'mkdir -p api/models/acme/tiny/tree api/models/acme/empty/tree api/models/acme/noconfig/tree acme/tiny/resolve/main acme/noconfig/resolve/main',
  'echo \'[{"type":"file","path":"config.json","size":2},{"type":"file","path":"weights.bin","size":5}]\' > api/models/acme/tiny/tree/main',
  'echo \'[]\' > api/models/acme/empty/tree/main',
  'echo \'[{"type":"file","path":"README.md","size":3}]\' > api/models/acme/noconfig/tree/main',
  'echo \'{}\' > acme/tiny/resolve/main/config.json',
  'printf hello > acme/tiny/resolve/main/weights.bin',
  'echo hi > acme/noconfig/resolve/main/README.md',
  'exec python3 -m http.server 8080',
].join('\n');

export interface HuggingFaceStandIn {
  endpoint: string;
  stop(): Promise<void>;
}

export async function startHuggingFaceStandIn(access: Pick<ClusterAccess, 'kubectl' | 'apply' | 'chartCluster'>, reach: Reach, ending: Ending): Promise<HuggingFaceStandIn> {
  const namespace = `hf-stand-in-${Math.random().toString(36).slice(2, 8)}`;
  await access.kubectl(reach, ['create', 'namespace', namespace]);
  await access.apply(reach, JSON.stringify({ apiVersion: 'v1', kind: 'Pod', metadata: { name: 'hf', namespace, labels: { app: 'hf' } }, spec: { containers: [{ name: 'hf', image: STAND_IN_IMAGE, command: ['sh', '-c', `mkdir -p /srv && cd /srv && ${SERVING}`], ports: [{ containerPort: 8080 }], readinessProbe: { tcpSocket: { port: 8080 }, periodSeconds: 1 } }], terminationGracePeriodSeconds: 0 } }));
  await access.apply(reach, JSON.stringify({ apiVersion: 'v1', kind: 'Service', metadata: { name: 'hf', namespace }, spec: { selector: { app: 'hf' }, ports: [{ port: 8080 }] } }));
  const cluster = access.chartCluster(reach);
  await untilRolledOut(cluster, namespace, 'pod/hf', ending);
  await untilListed(cluster, `the Hugging Face stand-in's service in ${namespace} to send to its ready pod`, [{ kind: 'EndpointSlice', path: `/apis/discovery.k8s.io/v1/namespaces/${namespace}/endpointslices`, labelSelector: 'kubernetes.io/service-name=hf' }], (listed) => {
    const ready = listed.items.some((slice) => ((slice as { endpoints?: { conditions?: { ready?: boolean } }[] }).endpoints ?? []).some((endpoint) => endpoint.conditions?.ready === true));
    return ready ? { done: true } : { waiting: 'no ready endpoint yet' };
  }, ending);
  const endpoint = `http://hf.${namespace}.svc.cluster.local:8080`;
  const answersByName = `import urllib.request; urllib.request.urlopen(${JSON.stringify(`${endpoint}/api/models/acme/tiny/tree/main`)}).read()`;
  await access.kubectl(reach, ['exec', '-n', namespace, 'hf', '--', 'python3', '-c', answersByName]);
  return {
    endpoint,
    stop: async () => { await access.kubectl(reach, ['delete', 'namespace', namespace, '--wait=false', '--ignore-not-found']); },
  };
}
