import type { ClusterAccess, Reach } from '../index.js';
import { NAME_NOT_FOUND, stillDown } from '@koala/engine-core/failures';
import { CONNECT_MS } from '@koala/engine-core/http';
import { reopening, untilAnswered, type Reopening } from '@koala/engine-core/reopening';
import { until, type Source } from '@koala/engine-core/until';
import { informers, type Listed, type Resource } from '@koala/provision';
import { endedBy, untilListed, untilRolledOut, type Ending } from './rolled-out.js';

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

const ASKED_BY_NAME = `
import errno, http.client, json, socket, sys, urllib.parse
url = urllib.parse.urlsplit(sys.argv[1])
connect_limit = float(sys.argv[2])
class Limited(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.create_connection((self.host, self.port), connect_limit)
        self.sock.settimeout(None)
def said(code, err):
    print(json.dumps({'code': code, 'said': str(err)}))
try:
    connection = Limited(url.hostname, url.port or 80)
    connection.request('GET', url.path)
    answer = connection.getresponse()
    answer.read()
    print(json.dumps({'status': answer.status}))
except socket.gaierror as err:
    said('ENOTFOUND' if err.errno == socket.EAI_NONAME else 'EAI_AGAIN', err)
except (socket.timeout, TimeoutError) as err:
    said('ETIMEDOUT', err)
except OSError as err:
    said(errno.errorcode.get(err.errno or 0, 'EIO'), err)
`;

export type Checked = { status: number } | { code: string; said: string };

export interface AnsweredByName {
  what: string;
  ask: () => Promise<Checked>;
  watching: Source<Listed>;
  service: string;
  pod: string;
  ending: Ending;
  wait?: Reopening;
}

const ENDED = new Set(['Succeeded', 'Failed']);

export async function answeredByName(options: AnsweredByName): Promise<void> {
  const { what, ask, watching, service, pod, ending } = options;
  let serviceThere = false;
  let over = false;
  let finish: () => void = () => undefined;
  const finished: Ending = (listener) => {
    finish = () => listener.broke('answered');
    return { close: () => undefined };
  };
  const stopped = new AbortController();
  const watched = until(what, endedBy(watching, [ending, finished]), (listed: Listed) => {
    serviceThere = listed.items.some((item) => item.kind === 'Service' && item.metadata?.name === service);
    const own = listed.items.find((item) => item.kind === 'Pod' && item.metadata?.name === pod) as { status?: { phase?: string } } | undefined;
    if (!own) return { hopeless: `pod/${pod} is gone` };
    const phase = own.status?.phase ?? '';
    if (ENDED.has(phase)) return { hopeless: `pod/${pod} has ended ${phase}` };
    if (!serviceThere) return { hopeless: `service/${service} is gone` };
    return { waiting: `service/${service} sends to pod/${pod}` };
  });
  watched.catch((err: unknown) => { if (!over) stopped.abort(err); });
  try {
    const answer = await untilAnswered(async () => {
      const checked = await ask();
      if ('status' in checked) return new Response(null, { status: checked.status });
      if (NAME_NOT_FOUND.has(checked.code)) {
        if (serviceThere) throw stillDown(`its name does not resolve yet, though service/${service} is there (${checked.said})`);
        throw new Error(`service/${service} is gone, and its name does not resolve (${checked.said})`);
      }
      throw Object.assign(new Error(checked.said), { code: checked.code });
    }, options.wait ?? reopening(), () => undefined, stopped.signal).catch((err: unknown) => {
      throw err instanceof Error && err.message.startsWith(`${what}:`) ? err : new Error(`${what}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    });
    if (!answer.ok) throw new Error(`${what}: it answered ${answer.status}`);
  } finally {
    over = true;
    finish();
  }
}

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
  const watchedHere: Resource[] = [
    { kind: 'Service', path: `/api/v1/namespaces/${namespace}/services` },
    { kind: 'Pod', path: `/api/v1/namespaces/${namespace}/pods` },
  ];
  await answeredByName({
    what: `the Hugging Face stand-in in ${namespace} to answer by its name`,
    ask: async () => JSON.parse(await access.kubectl(reach, ['exec', '-n', namespace, 'hf', '--', 'python3', '-c', ASKED_BY_NAME, `${endpoint}/api/models/acme/tiny/tree/main`, String(CONNECT_MS / 1000)])) as Checked,
    watching: informers(cluster, watchedHere),
    service: 'hf',
    pod: 'hf',
    ending,
  });
  return {
    endpoint,
    stop: async () => { await access.kubectl(reach, ['delete', 'namespace', namespace, '--wait=false', '--ignore-not-found']); },
  };
}
