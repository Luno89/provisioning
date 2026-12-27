import { testAppSigningKey, testIdentityKey, testKeyEnv } from '../testing/keys.js';
import { generateKeyPairSync } from 'node:crypto';
import { identityKeysFrom } from '../../instances/lib/identity-token.js';
import { pemOf } from './platform-role.js';
import { describe, expect, it } from 'vitest';
import {
  backendSettingsFrom, clusterWorkerSettingsFrom, engineWorkerSettingsFrom, hostWorkerSettingsFrom, memoryIndexOf, operatorCredentialsFrom,
  selfUpgradeSettingsFrom, SettingsError,
} from './settings.js';

const saying = (text: string): unknown => expect.stringContaining(text);
const ANY_TEXT: unknown = expect.any(String);

const clientKey = testIdentityKey();
const clientKid = identityKeysFrom(pemOf(clientKey)).kid;

const rootKey = Buffer.from(String(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }))).toString('base64');

const CONNECTION = {
  ...testKeyEnv('settings'),
  ROOT_IDENTITY_KEY: testIdentityKey(), ROOT_APP_SIGNING_KEY: testAppSigningKey(),
  MONGO_URI: 'mongodb://admin:admin@127.0.0.1:27017/provisioning?authSource=admin',
  TEMPORAL_CONNECTION_ADDRESS: '127.0.0.1:7233',
  TEMPORAL_NAMESPACE: 'default',
  TEMPORAL_TLS_CA: '/etc/koala/temporal-tls/ca.crt',
  DATA_DIR: '/app/apps/backend/data',
};

const BACKEND = { ...CONNECTION, PORT: '3001', PUBLIC_URL: 'https://luno.koala.app/', APP_URL: 'https://luno.koala.app', TRUST_PROXY: '1' };

const ROOT = { ...BACKEND, ROLE: 'root', TERRAFORM_STATE: 'local', INSTANCE_IMAGE_TAG: 'a1b2c3d4e5f6', INSTANCE_REGISTRY: '100.64.0.1:5001' };

const TENANT = {
  GITEA_URL: 'http://gitea-http.gitea.svc.cluster.local:3000', GITEA_REACHES_KOALA_AT: 'http://instance.nowrinkles.svc.cluster.local',
  INFISICAL_URL: 'http://infisical.infisical.svc.cluster.local:8080',
  MINIO_ENDPOINT: 'instance-minio:9000', MINIO_ROOT_USER: 'koala', MINIO_ROOT_PASSWORD: 'minio-secret', MINIO_BUCKET: 'koala',
  KOALA_REGISTRY: '127.0.0.1:31737', KOALA_REGISTRY_PUSH: 'gitea-http.gitea.svc.cluster.local:3000', REGISTRY_PULL_HOST: '127.0.0.1:31737',
  SEARXNG_URL: 'http://searxng.searxng.svc.cluster.local:8080', CRAWL4AI_URL: 'http://crawl4ai.crawl4ai.svc.cluster.local:11235', CRAWL4AI_API_TOKEN: 'crawl-token',
  QDRANT_API_KEY: 'qdrantKey40',
  QUICKWIT_URL: 'http://quickwit.quickwit.svc.cluster.local:7280', QDRANT_URL: 'http://qdrant.qdrant.svc.cluster.local:6333', TEI_URL: 'http://tei.tei.svc.cluster.local:80',
  CHECKS_API_URL: 'http://instance.nowrinkles.svc.cluster.local/api',
};

const INSTANCE = {
  ...BACKEND, ...TENANT, ROLE: 'instance', INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: 'owner-1', ROOT_URL: 'https://app.koala.dev', ROOT_PUBLIC_KEYS: rootKey,
  INSTANCE_CLIENT_KEY: clientKey, INSTANCE_REGISTRATION_TOKEN: 'code', INSTANCE_MACHINE_ID: 'desk', MACHINE_GATEWAY_PORT: '7234', TERRAFORM_STATE: 'local', KOALA_RELEASE_REVISION: '7',
  POD_NAME: 'luno-worker-7d9f-abcde', POD_NAMESPACE: 'nowrinkles',
};

const WORKER = { HEALTH_PORT: '8090', TEMPORAL_METRICS_PORT: '9464' };

const problemsOf = (read: () => unknown): string[] => {
  try {
    read();
  } catch (err) {
    if (err instanceof SettingsError) return [...err.problems];
    throw err;
  }
  throw new Error('the settings were taken');
};

describe('the settings a backend reads once, at start', () => {
  it('takes root\'s, with every feature it was not given off and saying why', () => {
    const settings = backendSettingsFrom(ROOT);
    expect(settings).toMatchObject({ koalaProcess: 'backend', port: 3001, publicUrl: 'https://luno.koala.app', production: false, temporal: { address: '127.0.0.1:7233', namespace: 'default', caPath: '/etc/koala/temporal-tls/ca.crt' }, terraform: { kind: 'local' }, dataDir: '/app/apps/backend/data' });
    expect(settings.root).toMatchObject({ imageTag: 'a1b2c3d4e5f6', registry: '100.64.0.1:5001', routing: { off: saying('INGRESS_DOMAIN') } });
    expect(settings.mesh).toEqual({ off: 'MESH_LOGIN_SERVER is not set, so machines and instances join no mesh' });
    expect(settings.metricsToken).toEqual({ off: 'METRICS_TOKEN is not set, so /api/metrics serves nothing' });
    expect(settings.twilio).toMatchObject({ off: saying('Twilio') });
    expect(settings.operator.googleDrive).toMatchObject({ off: saying('GOOGLE_CLIENT_ID') });
    expect(settings.operator.ovhSubsidiary).toMatchObject({ off: saying('OVH_SUBSIDIARY') });
    expect(settings.mail).toEqual({ kind: 'none', why: 'email is not set up on this platform (MAIL_SMTP_URL is unset)' });
    expect(settings.tenant).toBeUndefined();
    expect(settings.instance).toBeUndefined();
  });

  it('stops naming every setting root lacks or holds malformed, all at once', () => {
    const problems = problemsOf(() => backendSettingsFrom({ ROLE: 'root', ...testKeyEnv('settings'), ROOT_IDENTITY_KEY: CONNECTION.ROOT_IDENTITY_KEY, ROOT_APP_SIGNING_KEY: testAppSigningKey(), PORT: 'eighty', TEMPORAL_CONNECTION_ADDRESS: 'http://localhost:7233' }));
    for (const name of ['MONGO_URI', 'TEMPORAL_NAMESPACE', 'TEMPORAL_TLS_CA', 'DATA_DIR', 'PUBLIC_URL', 'APP_URL', 'TERRAFORM_STATE', 'INSTANCE_IMAGE_TAG', 'INSTANCE_REGISTRY']) {
      expect(problems.some((problem) => problem.includes(name)), name).toBe(true);
    }
    expect(problems).toContain('PORT is not a port: eighty');
    expect(problemsOf(() => backendSettingsFrom({ ...ROOT, DATA_DIR: 'data' }))).toContain('DATA_DIR is not an absolute path: data');
    expect(problems).toContain('TEMPORAL_CONNECTION_ADDRESS is not a host and port: http://localhost:7233');
    expect(() => backendSettingsFrom({})).toThrow(/the backend cannot start; its settings are not right:\n {2}- ROLE is not set/);
  });

  it('root trusts exactly the Caddy beside it on loopback, whatever an operator sets', () => {
    const { TRUST_PROXY: _left, ...without } = ROOT;
    expect(backendSettingsFrom(without).trustProxy).toBe('loopback');
    expect(backendSettingsFrom({ ...without, NODE_ENV: 'production' }).trustProxy).toBe('loopback');
    expect(backendSettingsFrom({ ...without, TRUST_PROXY: '1' }).trustProxy).toBe('loopback');
  });

  it('an instance trusts exactly the edge its writer names, and a missing one is refused', () => {
    expect(backendSettingsFrom(INSTANCE).trustProxy).toBe(1);
    expect(backendSettingsFrom({ ...INSTANCE, TRUST_PROXY: 'loopback' }).trustProxy).toBe('loopback');
    const { TRUST_PROXY: _left, ...without } = INSTANCE;
    expect(problemsOf(() => backendSettingsFrom(without))).toContainEqual(saying('TRUST_PROXY is not set'));
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, TRUST_PROXY: 'true' }))).toContainEqual(saying('TRUST_PROXY is "true"'));
  });

  it('guesses no address: root routing instances needs its Caddy named, and the mesh needs Headscale', () => {
    const problems = problemsOf(() => backendSettingsFrom({ ...ROOT, INGRESS_DOMAIN: 'nowrinkles.app', MESH_LOGIN_SERVER: 'https://mesh.koala.dev' }));
    for (const name of ['CADDY_ADMIN_SOCKET', 'CADDY_CONFIG', 'CADDY_LOG', 'CADDY_TLS_ADDRESS', 'HEADSCALE_URL']) expect(problems.some((problem) => problem.startsWith(`${name} is not set`)), name).toBe(true);
    const routed = backendSettingsFrom({ ...ROOT, INGRESS_DOMAIN: 'nowrinkles.app', APP_DOMAIN: 'app.koala.dev', CADDY_ADMIN_SOCKET: '/run/koala-caddy/admin.sock', CADDY_CONFIG: '/opt/nowrinkles/Caddyfile', CADDY_LOG: '/var/log/koala-caddy/caddy.log', CADDY_TLS_ADDRESS: '127.0.0.1:443' });
    expect(routed.root?.routing).toEqual({ domain: 'nowrinkles.app', caddy: { adminSocket: '/run/koala-caddy/admin.sock', config: '/opt/nowrinkles/Caddyfile', log: '/var/log/koala-caddy/caddy.log', tlsAddress: '127.0.0.1:443' }, siteDomains: ['app.koala.dev'] });
    expect(routed.reach).toMatchObject({ domain: 'nowrinkles.app', ownCaddy: { host: '127.0.0.1', port: 443 } });
  });

  it('sends mail from a named address only, never from a guessed domain', () => {
    expect(problemsOf(() => backendSettingsFrom({ ...ROOT, MAIL_SMTP_URL: 'smtp://127.0.0.1:2525' }))).toContain('MAIL_SMTP_URL is set, but neither MAIL_FROM nor DOMAIN is, so mail would go out from no address of this platform\'s');
    expect(backendSettingsFrom({ ...ROOT, MAIL_SMTP_URL: 'smtp://127.0.0.1:2525', DOMAIN: 'koala.dev' }).mail).toEqual({ kind: 'smtp', url: 'smtp://127.0.0.1:2525', from: 'Koala <alerts@koala.dev>' });
  });

  it('refuses half of a feature: half of Twilio, half of Google Drive, OVHcloud keys without their subsidiary', () => {
    const problems = problemsOf(() => backendSettingsFrom({ ...ROOT, TWILIO_ACCOUNT_SID: 'sid', GOOGLE_CLIENT_ID: 'id', OVH_APPLICATION_KEY: 'k', OVH_APPLICATION_SECRET: 's', OVH_CONSUMER_KEY: 'c' }));
    expect(problems.some((problem) => problem.startsWith('TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_PHONE_NUMBER go together'))).toBe(true);
    expect(problems.some((problem) => problem.startsWith('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET go together'))).toBe(true);
    expect(problems.some((problem) => problem.startsWith('OVH_SUBSIDIARY is not set beside the operator\'s OVHcloud keys'))).toBe(true);
  });

  it('takes an instance\'s, with the services the chart names and nothing guessed for the ones it does not', () => {
    const settings = backendSettingsFrom(INSTANCE);
    expect(settings.tenant).toMatchObject({ checksApi: 'http://instance.nowrinkles.svc.cluster.local/api', registryPullHost: '127.0.0.1:31737', webTools: { searxngUrl: TENANT.SEARXNG_URL, crawl4aiUrl: TENANT.CRAWL4AI_URL, crawl4aiToken: 'crawl-token' } });
    expect(settings.instance).toMatchObject({ client: { keys: { kid: clientKid }, registrationCode: 'code' }, gatewayPort: 7234, revision: 7, edge: { off: saying('no edge') }, selfUpgrade: { off: ANY_TEXT }, machineTemporalAddress: { off: saying('MACHINE_TEMPORAL_ADDRESS') }, gatewayTls: { off: saying('MACHINE_GATEWAY_TLS_CERT') } });
    const gateway = { MACHINE_TEMPORAL_ADDRESS: '100.64.0.7:30322', MACHINE_GATEWAY_TLS_CERT: '/etc/koala/temporal-tls/tls.crt', MACHINE_GATEWAY_TLS_KEY: '/etc/koala/temporal-tls/tls.key' };
    expect(backendSettingsFrom({ ...INSTANCE, ...gateway }).instance).toMatchObject({ machineTemporalAddress: '100.64.0.7:30322', gatewayTls: { certPath: '/etc/koala/temporal-tls/tls.crt', keyPath: '/etc/koala/temporal-tls/tls.key' } });
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, MACHINE_TEMPORAL_ADDRESS: gateway.MACHINE_TEMPORAL_ADDRESS }))).toContain('MACHINE_TEMPORAL_ADDRESS, MACHINE_GATEWAY_TLS_CERT and MACHINE_GATEWAY_TLS_KEY go together: a machine reaches Temporal only over TLS, through a gateway that holds a certificate the install\'s own authority signed');
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, MACHINE_GATEWAY_TLS_CERT: gateway.MACHINE_GATEWAY_TLS_CERT }))).toContain('MACHINE_TEMPORAL_ADDRESS, MACHINE_GATEWAY_TLS_CERT and MACHINE_GATEWAY_TLS_KEY go together: a machine reaches Temporal only over TLS, through a gateway that holds a certificate the install\'s own authority signed');
    expect(settings.endpointRules).toEqual({ scriptedBase: 'http://instance.nowrinkles.svc.cluster.local/api/checks/scripted', lab: false });
    expect(settings.clusters.here).toEqual({ koalaMachineId: 'desk', root: false });
    expect(settings.mesh).toEqual({ off: 'instance runs no mesh; root does' });
    const missing = problemsOf(() => backendSettingsFrom({ ...INSTANCE, MINIO_BUCKET: '', SEARXNG_URL: '', CRAWL4AI_API_TOKEN: '', CHECKS_API_URL: '', INSTANCE_CLIENT_KEY: '', INSTANCE_REGISTRATION_TOKEN: '', MACHINE_GATEWAY_PORT: '' }));
    for (const name of ['MINIO_BUCKET', 'SEARXNG_URL', 'CRAWL4AI_API_TOKEN', 'CHECKS_API_URL', 'INSTANCE_CLIENT_KEY', 'INSTANCE_REGISTRATION_TOKEN', 'MACHINE_GATEWAY_PORT']) expect(missing.some((problem) => problem.includes(name)), name).toBe(true);
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, INSTANCE_CLIENT_KEY: 'not a key' }))).toContain('INSTANCE_CLIENT_KEY is not the Ed25519 private key the instance chart makes for this instance to sign in to root with');
  });

  it('takes an instance backend\'s own namespace, where the cluster worker its setup is given a share of the machine through runs, and stops without one', () => {
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, POD_NAMESPACE: '' })).some((problem) => problem.startsWith('POD_NAMESPACE is not set'))).toBe(true);
    expect(backendSettingsFrom(INSTANCE).instance?.namespace).toBe('nowrinkles');
  });

  it('takes the name of an instance backend\'s own pod, which the Gitea tokens it makes carry so they go when Kubernetes says the pod is gone, and stops without one', () => {
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, POD_NAME: '' })).some((problem) => problem.startsWith('POD_NAME is not set'))).toBe(true);
    expect(backendSettingsFrom({ ...INSTANCE, POD_NAME: 'luno-backend-5c8d-xyz12' }).instance?.podName).toBe('luno-backend-5c8d-xyz12');
  });

  it('takes the chart revision an instance runs, a whole number from 1, and stops without one', () => {
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, KOALA_RELEASE_REVISION: '' })).some((problem) => problem.startsWith('KOALA_RELEASE_REVISION is not set'))).toBe(true);
    for (const wrong of ['0', '-2', '1.5', 'seven']) expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, KOALA_RELEASE_REVISION: wrong })), wrong).toContain(`KOALA_RELEASE_REVISION is not a chart revision, a whole number from 1: ${wrong}`);
    expect(backendSettingsFrom({ ...INSTANCE, KOALA_RELEASE_REVISION: '12' }).instance?.revision).toBe(12);
  });

  it('takes an instance with no machine named as one with no cluster of its own, and a trial on Koala\'s servers only with its name', () => {
    expect(backendSettingsFrom({ ...INSTANCE, INSTANCE_MACHINE_ID: '' }).clusters.here).toEqual({ koalaMachineId: undefined, poolName: undefined, root: false });
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, POOL: 'true' }))).toContain('INSTANCE_NAME is not set: a trial instance on Koala\'s servers is named by it');
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, POOL: 'yes' }))).toContain('POOL is "yes"; it is "true" on a trial instance on Koala\'s servers and unset anywhere else');
  });

  it('takes no hub, which is archived, naming the roles there are', () => {
    expect(problemsOf(() => backendSettingsFrom({ ...BACKEND, ROLE: 'hub', ROOT_URL: 'https://app.koala.dev', ROOT_PUBLIC_KEYS: rootKey, HUB_CREDENTIAL: 'hub-cred' }))).toContain('ROLE is "hub"; it has to be one of root, instance');
  });

  it('takes no queue names from the environment, which name where work runs in one place, and keeps test parameters at the product\'s value unless a suite shortens them', () => {
    expect(backendSettingsFrom(ROOT)).toMatchObject({ tests: { unreachableAfterMs: 600_000, openRouterUrl: 'https://openrouter.ai' } });
    const named = backendSettingsFrom({ ...ROOT, POOL_TASK_QUEUE: 'suite-queue', TEMPORAL_TASK_QUEUE: 'q', TEMPORAL_ENGINE_TASK_QUEUE: 'q', WATCH_UNREACHABLE_MINUTES: '1' });
    expect('queues' in named).toBe(false);
    expect(named).toMatchObject({ tests: { unreachableAfterMs: 60_000 } });
    expect(problemsOf(() => backendSettingsFrom({ ...ROOT, WATCH_UNREACHABLE_MINUTES: 'soon' }))).toContain('WATCH_UNREACHABLE_MINUTES is not a number of minutes: soon');
    expect(backendSettingsFrom(ROOT).tests.dependencySources).toEqual({ osv: 'https://api.osv.dev/v1', npm: 'https://registry.npmjs.org', github: 'https://api.github.com', ghcr: 'https://ghcr.io', dockerHub: 'https://registry-1.docker.io', dockerAuth: 'https://auth.docker.io' });
    expect(backendSettingsFrom({ ...ROOT, DEPENDENCY_SOURCES: 'http://127.0.0.1:4100/' }).tests.dependencySources).toEqual({ osv: 'http://127.0.0.1:4100/osv', npm: 'http://127.0.0.1:4100/npm', github: 'http://127.0.0.1:4100/github', ghcr: 'http://127.0.0.1:4100/ghcr', dockerHub: 'http://127.0.0.1:4100/docker-hub', dockerAuth: 'http://127.0.0.1:4100/docker-auth' });
    expect(problemsOf(() => backendSettingsFrom({ ...ROOT, DEPENDENCY_SOURCES: 'somewhere' })).some((problem) => problem.includes('DEPENDENCY_SOURCES'))).toBe(true);
    expect(backendSettingsFrom(ROOT).clusters.chartSources).toBeUndefined();
    expect(backendSettingsFrom({ ...ROOT, CHART_SOURCES: 'http://127.0.0.1:4100' }).clusters.chartSources).toBe('http://127.0.0.1:4100');
    expect(problemsOf(() => backendSettingsFrom({ ...ROOT, CHART_SOURCES: 'somewhere' })).some((problem) => problem.includes('CHART_SOURCES'))).toBe(true);
  });
});

describe('measuring what a process runs, a test parameter', () => {
  const MEASURED = { COUPLING_LIVE_DIR: '/opt/nowrinkles/tests/.coupling/live' };
  const REFUSED = 'COUPLING_LIVE_DIR measures what this process runs for the coupler, a test parameter only a lab (CERTIFICATES=internal under a lab name) or the dev stack (DEV_STACK=true, which npm run dev writes) may set';

  it('stops a process asked to measure itself anywhere but a lab or the dev stack', () => {
    expect(problemsOf(() => backendSettingsFrom({ ...ROOT, ...MEASURED }))).toContain(REFUSED);
    expect(problemsOf(() => hostWorkerSettingsFrom({ ...ROOT, ...WORKER, ...MEASURED }))).toContain(REFUSED);
    expect(problemsOf(() => backendSettingsFrom({ ...INSTANCE, ...MEASURED, DEV_STACK: 'yes' }))).toContain(REFUSED);
  });

  it('measures root in a lab, and root and the instance on the dev stack', () => {
    expect(backendSettingsFrom({ ...ROOT, ...MEASURED, CERTIFICATES: 'internal', DOMAIN: 'koala.internal' }).lab).toBe(true);
    expect(hostWorkerSettingsFrom({ ...ROOT, ...WORKER, ...MEASURED, DEV_STACK: 'true' }).koalaProcess).toBe('worker-host');
    expect(backendSettingsFrom({ ...INSTANCE, ...MEASURED, DEV_STACK: 'true' }).koalaProcess).toBe('backend');
  });
});

describe('the settings each worker reads once, at start', () => {
  it('asks every worker for its health and metrics ports, 0 meaning none', () => {
    expect(hostWorkerSettingsFrom({ ...ROOT, HEALTH_PORT: '0', TEMPORAL_METRICS_PORT: '9465' })).toMatchObject({ healthPort: 0, temporalMetricsPort: 9465, publicUrl: 'https://luno.koala.app', root: { imageTag: 'a1b2c3d4e5f6' } });
    const problems = problemsOf(() => hostWorkerSettingsFrom(ROOT));
    expect(problems).toEqual(expect.arrayContaining([expect.stringMatching(/^HEALTH_PORT is not set/), expect.stringMatching(/^TEMPORAL_METRICS_PORT is not set/)]));
    expect(problemsOf(() => hostWorkerSettingsFrom({ ...ROOT, ...WORKER, HEALTH_PORT: 'any' }))).toContain('HEALTH_PORT is not a port: any');
  });

  it('listens on loopback on a computer, and on its own pod\'s address in a pod, never on every address the machine has', () => {
    expect(hostWorkerSettingsFrom({ ...ROOT, HEALTH_PORT: '0', TEMPORAL_METRICS_PORT: '9465' }).listenHost).toBe('127.0.0.1');
    expect(hostWorkerSettingsFrom({ ...ROOT, HEALTH_PORT: '0', TEMPORAL_METRICS_PORT: '9465', POD_IP: '10.42.0.9' }).listenHost).toBe('10.42.0.9');
    expect(backendSettingsFrom(INSTANCE).listenHost).toBe('127.0.0.1');
    expect(backendSettingsFrom({ ...INSTANCE, POD_IP: '10.42.0.9' }).listenHost).toBe('10.42.0.9');
  });

  it('names each worker of an instance by its own pod, which Temporal knows it by, and a worker of root by none, saying why', () => {
    const cluster = { ...INSTANCE, ...WORKER, POD_NAMESPACE: 'nowrinkles', CRAWL4AI_API_TOKEN: 'crawlToken40' };
    expect(clusterWorkerSettingsFrom(cluster).pod).toBe('luno-worker-7d9f-abcde');
    expect(engineWorkerSettingsFrom({ ...INSTANCE, HEALTH_PORT: '8090', TEMPORAL_ENGINE_METRICS_PORT: '9467' }).pod).toBe('luno-worker-7d9f-abcde');
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...cluster, POD_NAME: '' }))).toContain('POD_NAME is not set: it is the name of this worker\'s own pod, which Temporal knows it by, so a deletion can restart it when it stops answering; the instance chart sets it');
    expect(problemsOf(() => engineWorkerSettingsFrom({ ...INSTANCE, POD_NAME: '', HEALTH_PORT: '8090', TEMPORAL_ENGINE_METRICS_PORT: '9467' }))).toContain('POD_NAME is not set: it is the name of this worker\'s own pod, which Temporal knows it by, so a deletion can restart it when it stops answering; the instance chart sets it');
    expect(hostWorkerSettingsFrom({ ...ROOT, ...WORKER }).pod).toEqual({ off: saying('root\'s workers run as processes') });
  });

  it('judges a root whose keys are missing as root, naming the key and nothing only an instance needs', () => {
    const { ROOT_APP_SIGNING_KEY: _key, TRUST_PROXY: _trust, ...keyless } = ROOT;
    const worker = problemsOf(() => hostWorkerSettingsFrom({ ...keyless, ...WORKER }));
    const backend = problemsOf(() => backendSettingsFrom(keyless));
    for (const problems of [worker, backend]) {
      expect(problems).toContainEqual(saying('ROOT_APP_SIGNING_KEY is not set'));
      expect(problems).not.toContainEqual(saying('POD_NAME'));
      expect(problems).not.toContainEqual(saying('TRUST_PROXY'));
    }
  });

  it('asks an instance\'s host worker for nothing of root\'s, nor for the web tools or the memory index', () => {
    expect(hostWorkerSettingsFrom({ ...CONNECTION, ...WORKER, ROLE: 'instance', INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: 'owner-1', ROOT_URL: 'https://app.koala.dev', ROOT_PUBLIC_KEYS: rootKey, POD_NAME: INSTANCE.POD_NAME })).toMatchObject({ root: undefined, publicUrl: undefined, mesh: { off: ANY_TEXT } });
  });

  it('gives an instance\'s backend and engine worker the memory index at the addresses the chart names, with Qdrant\'s key, and root none', () => {
    const index = { index: { base: TENANT.QUICKWIT_URL }, vectors: { base: TENANT.QDRANT_URL, apiKey: TENANT.QDRANT_API_KEY }, embeddings: { base: TENANT.TEI_URL } };
    const engine = { ...INSTANCE, HEALTH_PORT: '8090', TEMPORAL_ENGINE_METRICS_PORT: '9467' };
    expect(backendSettingsFrom(INSTANCE).tenant?.memoryIndex).toEqual(index);
    expect(engineWorkerSettingsFrom(engine).tenant.memoryIndex).toEqual(index);
    expect(memoryIndexOf(backendSettingsFrom(ROOT).tenant, 'root')).toEqual({ off: saying('root keeps no memories') });
    expect(problemsOf(() => engineWorkerSettingsFrom({ ...engine, QUICKWIT_URL: '' }))).toContain('QUICKWIT_URL is not set: it is where the memory index keeps and finds words; the instance chart sets it');
    expect(problemsOf(() => engineWorkerSettingsFrom({ ...engine, QDRANT_URL: '' }))).toContain('QDRANT_URL is not set: it is where the memory index keeps and finds meanings; the instance chart sets it');
    expect(problemsOf(() => engineWorkerSettingsFrom({ ...engine, TEI_URL: '' }))).toContain('TEI_URL is not set: it is where the memory index turns text into meanings; the instance chart sets it');
    expect(problemsOf(() => engineWorkerSettingsFrom({ ...engine, QDRANT_API_KEY: '' }))).toContain('QDRANT_API_KEY is not set: Qdrant answers only a caller holding it, and the instance chart makes it');
  });

  it('gives the cluster worker its services, its Terraform and the address machines send metrics to, or why there is none', () => {
    const env = { ...INSTANCE, ...WORKER, POD_NAMESPACE: 'nowrinkles', CRAWL4AI_API_TOKEN: 'crawlToken40' };
    expect(clusterWorkerSettingsFrom(env)).toMatchObject({ gitea: { url: TENANT.GITEA_URL }, terraform: { kind: 'local' }, registryPullHost: '127.0.0.1:31737', machineMetricsUrl: { off: saying('MACHINE_METRICS_URL') } });
    expect(clusterWorkerSettingsFrom({ ...env, MACHINE_METRICS_URL: 'http://100.64.0.7:30320/api/machines/metrics' }).machineMetricsUrl).toEqual({
      url: 'http://100.64.0.7:30320/api/machines/metrics', tokenUrl: 'https://app.koala.dev/oidc/token', resource: 'urn:koala:instance:inst-1',
    });
    expect(clusterWorkerSettingsFrom(env).edgeFrom).toEqual({ off: saying('MESH_ADDRESS') });
    expect(clusterWorkerSettingsFrom({ ...env, MESH_ADDRESS: '100.64.0.7' }).edgeFrom).toBe('100.64.0.7');
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, MESH_ADDRESS: 'desk.mesh' }))).toContain('MESH_ADDRESS is desk.mesh, which is no IP address; the instance chart sets it from mesh.address');
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, TERRAFORM_STATE: '' }))).toContain('TERRAFORM_STATE is not set: it says where Terraform keeps each stack\'s state, local (in the data folder) or kubernetes (in this pod\'s namespace)');
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, PUBLIC_URL: '' }))).toContain('PUBLIC_URL is not set: it is the instance\'s own address, which the cluster worker\'s client of root names');
  });

  it('gives the cluster worker what Koala\'s own setup applies with: its namespace and Crawl4AI\'s token, and refuses a token the chart never makes', () => {
    const env = { ...INSTANCE, ...WORKER, POD_NAMESPACE: 'nowrinkles', CRAWL4AI_API_TOKEN: 'crawlToken40' };
    expect(clusterWorkerSettingsFrom(env)).toMatchObject({ podNamespace: 'nowrinkles', crawl4aiToken: 'crawlToken40', dataDir: '/app/apps/backend/data' });
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, CRAWL4AI_API_TOKEN: '' }))).toContain('CRAWL4AI_API_TOKEN is not set: Crawl4AI reads pages only for a caller holding it, and the instance chart makes it');
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, CRAWL4AI_API_TOKEN: 'a b' }))).toContain('CRAWL4AI_API_TOKEN holds more than letters and digits, which the instance chart never makes');
    expect(clusterWorkerSettingsFrom(env)).toMatchObject({ qdrantApiKey: TENANT.QDRANT_API_KEY });
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, QDRANT_API_KEY: '' }))).toContain('QDRANT_API_KEY is not set: Qdrant answers only a caller holding it, and the instance chart makes it');
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, QDRANT_API_KEY: 'a b' }))).toContain('QDRANT_API_KEY holds more than letters and digits, which the instance chart never makes');
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, POD_NAMESPACE: '' }))).toContain('POD_NAMESPACE is not set: it is this instance\'s own namespace, which the platform services answer and where Terraform keeps their state');
  });

  it('gives the cluster worker whose Koala it asks to set up a cluster, and the chart revision the setup is for', () => {
    const env = { ...INSTANCE, ...WORKER, POD_NAMESPACE: 'nowrinkles', CRAWL4AI_API_TOKEN: 'crawlToken40' };
    expect(clusterWorkerSettingsFrom(env).koala).toEqual({ ownerId: 'owner-1', revision: 7 });
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, KOALA_RELEASE_REVISION: '' })).some((problem) => problem.startsWith('KOALA_RELEASE_REVISION is not set'))).toBe(true);
    expect(problemsOf(() => clusterWorkerSettingsFrom({ ...env, KOALA_RELEASE_REVISION: 'seven' }))).toContain('KOALA_RELEASE_REVISION is not a chart revision, a whole number from 1: seven');
  });

  it('runs the engine worker only in an instance, with everything its runs reach', () => {
    const env = { ...INSTANCE, HEALTH_PORT: '8090', TEMPORAL_ENGINE_METRICS_PORT: '9467' };
    expect(engineWorkerSettingsFrom(env)).toMatchObject({ temporalMetricsPort: 9467, client: { keys: { kid: clientKid }, registrationCode: 'code' }, tenant: { checksApi: TENANT.CHECKS_API_URL } });
    expect(problemsOf(() => engineWorkerSettingsFrom({ ...env, ...ROOT, ...WORKER, TEMPORAL_ENGINE_METRICS_PORT: '9467' }))).toContain('the engine worker runs only in an instance, and ROLE is root');
  });
});

describe('the settings of a step run in an instance\'s pod', () => {
  it('gives the self-upgrade the release it upgrades and root to ask, and refuses one that is not named', () => {
    const env = { ...INSTANCE, RELEASE_NAME: 'instance', RELEASE_NAMESPACE: 'nowrinkles', CURRENT_IMAGE_TAG: 'a1b2c3d4e5f6', DATA_VERSION: '1', HOSTNAME: 'instance-self-upgrade-a-x7k2p' };
    expect(problemsOf(() => selfUpgradeSettingsFrom({ ...env, HOSTNAME: '' }))).toContain('HOSTNAME is not set: it is the check-in\'s own pod, through whose job a check-in leaves the upgrade to one that started before it');
    expect(selfUpgradeSettingsFrom(env)).toMatchObject({  root: { url: 'https://app.koala.dev', instanceId: 'inst-1', client: { keys: { kid: clientKid }, registrationCode: 'code' } }, release: { name: 'instance', namespace: 'nowrinkles', current: 'a1b2c3d4e5f6', dataVersion: 1, pod: 'instance-self-upgrade-a-x7k2p' } });
    expect(problemsOf(() => selfUpgradeSettingsFrom({ ...env, DATA_VERSION: '' }))).toContain('DATA_VERSION is not set: it is the data version the installed release brought, below which this instance never moves');
    expect(problemsOf(() => selfUpgradeSettingsFrom({ ...env, DATA_VERSION: 'one' }))).toContain('DATA_VERSION is one, not a whole number');
    expect(problemsOf(() => selfUpgradeSettingsFrom({ ...env, RELEASE_NAME: '' }))).toContain('RELEASE_NAME is not set: the self-upgrade CronJob names the release it upgrades');
  });

});

describe('the operator\'s own credentials', () => {
  it('hands on only the names Koala resolves credentials from', () => {
    expect(operatorCredentialsFrom({ OVH_APPLICATION_KEY: 'k', OVH_SUBSIDIARY: 'FR', PORKBUN_API_KEY: 'pk', SESSION_KEY: 'never' }).env).toEqual({ OVH_APPLICATION_KEY: 'k', OVH_SUBSIDIARY: 'FR', PORKBUN_API_KEY: 'pk' });
  });

  it('takes no Hugging Face or GitHub token from the environment', () => {
    expect(operatorCredentialsFrom({ HF_TOKEN: 'hf', VLLM_HF_TOKEN: 'hf', HUGGING_FACE_HUB_TOKEN: 'hf', GITHUB_TOKEN: 'gh', GH_TOKEN: 'gh' }).env).toEqual({});
  });
});
