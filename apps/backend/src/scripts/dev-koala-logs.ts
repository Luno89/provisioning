import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { informer, lineSplitter, type Item, type Listed, type Resource } from '@koala/provision';
import type { Source } from '@koala/engine-core/until';
import { clusterAccessOfKubeconfig } from '../infrastructure/index.js';
import type { Followed } from '../platform/index.js';

const NAMESPACE = 'nowrinkles';
const TAIL = 100;

export const KOALA_PODS: Resource = {
  kind: 'Pod',
  path: `/api/v1/namespaces/${NAMESPACE}/pods`,
  labelSelector: 'app.kubernetes.io/part-of=nowrinkles-instance,app.kubernetes.io/component in (backend,worker-host,worker-cluster,worker-engine)',
};

export interface LogFollow {
  key: string;
  name: string;
  args: string[];
}

interface PodShape {
  metadata?: { name?: string; namespace?: string; uid?: string; deletionTimestamp?: string };
  spec?: { containers?: { name: string }[] };
  status?: { phase?: string; containerStatuses?: { name: string; state?: { running?: unknown } }[] };
}

export function koalaLogFollows(items: readonly Item[]): LogFollow[] {
  return items.flatMap((item) => {
    const pod = item as PodShape;
    const name = pod.metadata?.name;
    if (!name || pod.metadata?.deletionTimestamp || pod.status?.phase !== 'Running') return [];
    const running = new Set((pod.status.containerStatuses ?? []).filter((status) => status.state?.running).map((status) => status.name));
    return (pod.spec?.containers ?? []).filter((container) => running.has(container.name)).map((container) => ({
      key: `${pod.metadata?.uid ?? name}/${container.name}`,
      name: `${name}/${container.name}`,
      args: ['logs', '-n', pod.metadata?.namespace ?? NAMESPACE, name, '-c', container.name, '--prefix', `--tail=${TAIL}`, '-f'],
    }));
  });
}

export interface KoalaLogsDeps {
  pods: Source<Listed>;
  follow(args: readonly string[], hear: (chunk: string) => void): Promise<Followed>;
  write(text: string): void;
}

export function followKoalaLogs(deps: KoalaLogsDeps): Promise<string> {
  return new Promise((resolve) => {
    const following = new Map<string, { stop(): void }>();
    const begin = (wanted: LogFollow): void => {
      let stopped = false;
      let handle: Followed | undefined;
      following.set(wanted.key, { stop: () => { stopped = true; handle?.stop(); } });
      const ended = (why: string): void => {
        if (stopped) return;
        following.delete(wanted.key);
        deps.write(`stopped following ${wanted.name}: ${why}\n`);
      };
      const lines = lineSplitter((line) => deps.write(`${line}\n`));
      deps.follow(wanted.args, (chunk) => lines.push(chunk)).then((followed) => {
        handle = followed;
        if (stopped) followed.stop();
        return followed.ended.then(({ code, stderr }) => {
          lines.end();
          ended(stderr.trim() || `kubectl logs ended with ${code}`);
        });
      }).catch((err: unknown) => ended(err instanceof Error ? err.message : String(err)));
    };
    const subscription = deps.pods({
      change: ({ items }) => {
        const wanted = koalaLogFollows(items);
        const keys = new Set(wanted.map((one) => one.key));
        for (const [key, one] of following) {
          if (keys.has(key)) continue;
          following.delete(key);
          one.stop();
        }
        for (const one of wanted) if (!following.has(one.key)) begin(one);
      },
      broke: (why) => {
        subscription.close();
        for (const one of following.values()) one.stop();
        following.clear();
        resolve(`your Koala's pods could not be watched: ${why}`);
      },
    });
  });
}

export async function followDevKoalaLogs(kubeconfig: string, out: NodeJS.WritableStream): Promise<string> {
  const { access, target } = clusterAccessOfKubeconfig(await readFile(kubeconfig, 'utf8'), 'dev-koala');
  return followKoalaLogs({
    pods: informer(access.chartCluster(target), KOALA_PODS),
    follow: (args, hear) => access.follow(target, args, hear),
    write: (text) => out.write(text),
  });
}

export async function whyLogsEnded(args: readonly string[], out: NodeJS.WritableStream): Promise<string> {
  const [kubeconfig] = args;
  if (!kubeconfig) return 'dev-koala-logs needs the kubeconfig of the k3s your Koala runs on';
  try {
    return await followDevKoalaLogs(kubeconfig, out);
  } catch (err) {
    return `your Koala's logs could not be followed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.error(await whyLogsEnded(process.argv.slice(2), process.stdout));
  process.exitCode = 1;
}
