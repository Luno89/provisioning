import { listAt, numberAt, recordAt, textAt } from '../../platform/lib/json-shapes.js';
import { previewServiceOf } from '../../releases/lib/odoo-release.js';

export const EXPOSED = 'exposed';
export const EXPOSED_PREVIEW = 'exposed-preview';
export const WEB_MARKER = 'koala-web';
export const ROUTE_BEFORE = 'app';

export interface WebService {
  service: string;
  port: number;
  preview?: string | undefined;
}

export function webServiceOf(found: string): WebService | undefined {
  if (!found.trim()) return undefined;
  const marker = JSON.parse(found) as unknown;
  const service = textAt(marker, 'data', 'service');
  const port = Number(textAt(marker, 'data', 'port'));
  if (!service || !Number.isInteger(port) || port <= 0) throw new Error(`its ${WEB_MARKER} names no Service and port: ${JSON.stringify(recordAt(marker, 'data'))}`);
  const preview = textAt(marker, 'data', 'preview-service');
  return { service, port, ...(preview ? { preview } : {}) };
}

const HELM_OWNS = { label: 'app.kubernetes.io/managed-by', annotations: ['meta.helm.sh/release-name', 'meta.helm.sh/release-namespace'] };

const STAND_IN = { label: 'koala.dev/web-named-from', value: 'route-before' };

export const standInGone = (namespace: string): string[] =>
  ['delete', 'configmap', '-n', namespace, '-l', `${STAND_IN.label}=${STAND_IN.value}`, '--ignore-not-found'];

export function markerFromRouteBefore(found: string, namespace: string, withPreview: boolean): string | undefined {
  if (!found.trim()) return undefined;
  const route = JSON.parse(found) as unknown;
  const [live, waiting] = listAt(route, 'spec', 'rules').map((rule) => listAt(rule, 'http', 'paths')[0]);
  const service = textAt(live, 'backend', 'service', 'name');
  const port = numberAt(live, 'backend', 'service', 'port', 'number');
  if (!service || !port) return undefined;
  const helm = textAt(route, 'metadata', 'labels', HELM_OWNS.label) === 'Helm';
  const annotations = Object.fromEntries(Object.entries(recordAt(route, 'metadata', 'annotations')).filter(([name]) => HELM_OWNS.annotations.includes(name)));
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: WEB_MARKER, namespace, ...(helm ? { labels: { [HELM_OWNS.label]: 'Helm' }, annotations } : { labels: { [STAND_IN.label]: STAND_IN.value } }) },
    data: {
      service,
      port: String(port),
      ...(withPreview ? { 'preview-service': textAt(waiting, 'backend', 'service', 'name') ?? previewServiceOf(namespace) } : {}),
    },
  });
}

export function exposedIngress(namespace: string, name: string, hosts: readonly string[], service: string, port: number): string {
  return JSON.stringify({
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    metadata: { name, namespace, labels: { 'app.kubernetes.io/managed-by': 'koala-exposure' } },
    spec: {
      ingressClassName: 'traefik',
      rules: hosts.map((host) => ({
        host,
        http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: service, port: { number: port } } } }] },
      })),
    },
  });
}
