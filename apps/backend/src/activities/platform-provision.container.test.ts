import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import type { ClusterAccess, InfrastructureService, Reach } from '../infrastructure/index.js';
import { INGRESS_WEBHOOK, platformStackName } from '../infrastructure/lib/platform-provision.js';
import type { PrivateCluster } from '../infrastructure/testing/private-cluster.js';
import { podsRefused } from '../infrastructure/testing/no-pods.js';
import { CannotRollOut } from './watched-apply.js';
import { platformStackEnvOn, provisionPlatformService, type PlatformPlace } from './platform-provision.js';
import { platformCluster, platformPlan as service } from './testing/platform-cluster.js';

const PROXY_MANIFEST = resolve(import.meta.dirname, '../../../../k8s/koala-egress/egress-proxy.yaml');
const MIRROR_MANIFEST = resolve(import.meta.dirname, '../../../../k8s/verdaccio/verdaccio.yaml');

let k3s: PrivateCluster;
let access: ClusterAccess;
let own: Reach;
let place: PlatformPlace;
let infra: InfrastructureService;

beforeAll(async () => {
  ({ k3s, access, own, place, infra } = await platformCluster(import.meta.filename));
});

afterAll(async () => { await k3s?.stop(); });

interface Pods { metadata: { annotations?: Record<string, string> }; spec: { containers: { readinessProbe?: unknown }[] } }
interface Applied { kind: string; spec?: { template?: Pods } }

async function appliedByTheReleaseBefore(manifest: string, asItWas: (pods: Pods) => void): Promise<void> {
  for (const document of parseAllDocuments(readFileSync(manifest, 'utf8'))) {
    const object = document.toJSON() as Applied;
    if (object.kind === 'Deployment' && object.spec?.template) asItWas(object.spec.template);
    await access.kubectl(own, ['apply', '--server-side', '--force-conflicts', '--field-manager=Terraform', '-f', '-'], JSON.stringify(object));
  }
}

const deploymentSays = (namespace: string, name: string, path: string): Promise<string> =>
  access.kubectl(own, ['get', 'deployment', name, '-n', namespace, '-o', `jsonpath={${path}}`]);

async function lastToldApplying(key: string): Promise<string | undefined> {
  const told: string[] = [];
  await provisionPlatformService({ access, infra }, place, service(key), (line) => told.push(line));
  return told.at(-1);
}

describe('Koala\'s platform services applied as stacks on a real cluster', () => {
  it('takes over the egress proxy an older install applied by hand, keeps the grants Koala wrote, and brings it up with its rules stamped', async () => {
    await access.kubectl(own, ['create', 'namespace', 'koala-egress']);
    await access.kubectl(own, ['create', 'configmap', 'egress-grants', '-n', 'koala-egress', '--from-literal=passwd=', '--from-literal=acls.conf=# granted by Koala']);
    await access.apply(own, readFileSync(PROXY_MANIFEST, 'utf8'));
    const told: string[] = [];

    await provisionPlatformService({ access, infra }, place, service('egress'), (line) => told.push(line));

    expect(told.at(-1)).toBe('the egress proxy: ready');
    expect(await access.kubectl(own, ['get', 'configmap', 'egress-grants', '-n', 'koala-egress', '-o', 'jsonpath={.data.acls\\.conf}'])).toBe('# granted by Koala');
    expect(await access.kubectl(own, ['get', 'deployment', 'egress-proxy', '-n', 'koala-egress', '-o', 'jsonpath={.status.availableReplicas}'])).toBe('1');
    expect(await access.kubectl(own, ['get', 'deployment', 'egress-proxy', '-n', 'koala-egress', '-o', 'jsonpath={.spec.template.metadata.annotations.koala\\.dev/egress-config}'])).toMatch(/^[0-9a-f]{16}$/);

    await provisionPlatformService({ access, infra }, place, service('egress'), () => undefined);
    expect(await access.kubectl(own, ['get', 'configmap', 'egress-grants', '-n', 'koala-egress', '-o', 'jsonpath={.data.acls\\.conf}'])).toBe('# granted by Koala');
  });

  it('brings the egress proxy the release before applied up to date: its squid gains the readiness probe and comes up', async () => {
    await appliedByTheReleaseBefore(PROXY_MANIFEST, (pods) => {
      for (const container of pods.spec.containers) delete container.readinessProbe;
      pods.metadata.annotations = { 'koala.dev/egress-config': 'the-release-before' };
    });
    await access.kubectl(own, ['apply', '--server-side', '--force-conflicts', '--field-manager=koala-grants', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'egress-grants', namespace: 'koala-egress' }, data: { passwd: '', 'acls.conf': '' } }));
    const proxy = (path: string) => deploymentSays('koala-egress', 'egress-proxy', path);
    expect(await proxy('.spec.template.spec.containers[0].readinessProbe')).toBe('');

    expect(await lastToldApplying('egress')).toBe('the egress proxy: ready');

    expect(await proxy('.spec.template.spec.containers[0].readinessProbe.tcpSocket.port')).toBe('8888');
    expect(await proxy('.status.availableReplicas')).toBe('1');
  });

  it('takes the npm registry mirror the release before applied as it is: its probes read back as planned and its Deployment is not changed, with no pod of it run', async () => {
    await access.kubectl(own, ['create', 'namespace', 'koala-registry']);
    await podsRefused((args, input) => access.kubectl(own, args, input), 'koala-registry');
    await appliedByTheReleaseBefore(MIRROR_MANIFEST, () => undefined);
    const mirror = (path: string) => deploymentSays('koala-registry', 'verdaccio', path);
    const before = await mirror('.metadata.generation');

    await infra.deploy(platformStackName('verdaccio'), { env: await platformStackEnvOn({ access, infra }, place, service('verdaccio')), logFile: infra.getLogPath(platformStackName('verdaccio')) });

    expect(await mirror('.metadata.generation')).toBe(before);
    expect(await mirror('.spec.template.spec.containers[0].readinessProbe.httpGet.scheme')).toBe('HTTP');
    expect(await access.kubectl(own, ['get', 'pods', '-n', 'koala-registry', '-o', 'name'])).toBe('');
  });

  it('stops the moment a service can never start, saying which workload and why', async () => {
    await access.kubectl(own, ['create', 'namespace', 'searxng']);
    await podsRefused((args, input) => access.kubectl(own, args, input), 'searxng');

    const failed = await provisionPlatformService({ access, infra }, place, service('searxng'), () => undefined).then(() => undefined, (err: unknown) => err);

    expect(failed, `the apply ended otherwise: ${String((failed as Error | undefined)?.message ?? failed)}`).toBeInstanceOf(CannotRollOut);
    expect((failed as CannotRollOut).what).toBe('SearXNG');
    expect((failed as CannotRollOut).why).toMatch(/^searxng cannot make its pods: .*exceeded quota/);
    expect(await access.kubectl(own, ['get', 'secret', 'searxng-secret', '-n', 'searxng', '-o', 'name'])).toBe('secret/searxng-secret\n');
  });

  it('refuses Infisical while an ingress webhook with no certificate authority refuses every Ingress, saying how to remove it, and applies nothing', async () => {
    await access.apply(own, JSON.stringify({
      apiVersion: 'admissionregistration.k8s.io/v1', kind: 'ValidatingWebhookConfiguration', metadata: { name: INGRESS_WEBHOOK },
      webhooks: [{
        name: 'validate.nginx.ingress.kubernetes.io', admissionReviewVersions: ['v1'], sideEffects: 'None', failurePolicy: 'Fail',
        clientConfig: { service: { name: 'infisical-ingress-nginx-controller-admission', namespace: 'infisical', path: '/networking/v1/ingresses' } },
        rules: [{ apiGroups: ['networking.k8s.io'], apiVersions: ['v1'], operations: ['CREATE', 'UPDATE'], resources: ['ingresses'] }],
      }],
    }));

    const failed = await provisionPlatformService({ access, infra }, place, service('infisical'), () => undefined).then(() => undefined, (err: unknown) => err);

    expect((failed as Error | undefined)?.message).toBe(`Infisical cannot be applied: the webhook ${INGRESS_WEBHOOK} has no certificate authority, so every Ingress on the cluster is refused and no app can deploy; remove it with: kubectl delete validatingwebhookconfiguration ${INGRESS_WEBHOOK}`);
    expect(await access.kubectl(own, ['get', 'namespaces', '-o', 'name'])).not.toContain('namespace/infisical');
  });
});
