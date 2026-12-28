import { at } from '../../platform/lib/json-shapes.js';
import { describe, it, expect } from 'vitest';
import {
  renderApp, JELLYFIN_SPEC, type AppSpec,
  CONSTRUCT_BACKED_TYPES, APP_CATALOGUE_META, NATIVE_APP_UI_DEFAULTS,
  constructBackedToSeed, seedConstructBackedTypes, seedAppSpecs, BUILT_IN_SPECS, appTypeFromName,
  type StoredAppSpec,
} from './app-spec.js';

const store = (existing: StoredAppSpec[] = []) => {
  const rows = [...existing];
  return {
    getAppSpecs: async () => rows,
    saveAppSpec: async (spec: StoredAppSpec) => {
      const i = rows.findIndex((r) => r.id === spec.id);
      if (i >= 0) rows[i] = spec; else rows.push(spec);
    },
    deleteAppSpec: async (id: string) => {
      const i = rows.findIndex((r) => r.id === id);
      if (i >= 0) rows.splice(i, 1);
    },
    rows,
  };
};

const STORE_SPEC: AppSpec = {
  id: 'minio',
  image: 'pgsty/minio:RELEASE.2026-03-14T12-00-00Z',
  args: ['server', '/data', '--console-address', ':9001'],
  ports: [{ name: 's3', port: 9000 }, { name: 'console', port: 9001 }],
  env: [
    { name: 'MINIO_ROOT_USER', fromSecret: 'root_user', generate: 'username' },
    { name: 'MINIO_ROOT_PASSWORD', fromSecret: 'root_password', generate: 'password' },
  ],
  volumes: [{ path: '/data', size: '100Gi' }],
  liveness: { path: '/minio/health/live', port: 9000, initialDelaySeconds: 10, periodSeconds: 20 },
  readiness: { path: '/minio/health/ready', port: 9000, initialDelaySeconds: 5, periodSeconds: 10 },
  resources: { limits: { memory: '2Gi', cpu: '2000m' }, requests: { memory: '256Mi', cpu: '100m' } },
  ingressPort: 9001,
};

const ctx = {
  id: 'abc123',
  namespace: 'minio',
  serviceType: 'NodePort',
  secrets: { root_user: 'koala', root_password: 'deadbeef' },
};

describe('an S3 store with a disk, secrets and probes, rendered from a spec', () => {
  const out = renderApp(STORE_SPEC,ctx);

  it('creates the namespace the construct does', () => {
    expect(out.namespace).toEqual({ metadata: { name: 'minio' } });
  });

  it('creates the same Secret, plaintext for the provider to encode', () => {
    expect(out.secret).toEqual({
      metadata: { name: 'minio-secret', namespace: 'minio' },
      data: { root_user: 'koala', root_password: 'deadbeef' },
      type: 'Opaque',
    });
  });

  it('creates the same PVC', () => {
    expect(out.pvcs).toEqual([{
      metadata: { name: 'minio-data-pvc', namespace: 'minio' },
      spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '100Gi' } } },
      waitUntilBound: false,
    }]);
  });

  it('builds the same container, down to the args and probes', () => {
    const container = at(out.deployment, 'spec', 'template', 'spec', 'container', 0);
    expect(at(container, 'name')).toBe('minio');
    expect(at(container, 'image')).toBe('pgsty/minio:RELEASE.2026-03-14T12-00-00Z');
    expect(at(container, 'args')).toEqual(['server', '/data', '--console-address', ':9001']);
    expect(at(container, 'port')).toEqual([
      { containerPort: 9000, name: 's3' },
      { containerPort: 9001, name: 'console' },
    ]);
    expect(at(container, 'volumeMount')).toEqual([{ name: 'data', mountPath: '/data' }]);
    expect(at(container, 'resources')).toEqual({
      limits: { memory: '2Gi', cpu: '2000m' },
      requests: { memory: '256Mi', cpu: '100m' },
    });
    expect(at(container, 'livenessProbe')).toEqual({
      httpGet: { path: '/minio/health/live', port: '9000' },
      initialDelaySeconds: 10,
      periodSeconds: 20,
    });
    expect(at(container, 'readinessProbe')).toEqual({
      httpGet: { path: '/minio/health/ready', port: '9000' },
      initialDelaySeconds: 5,
      periodSeconds: 10,
    });
  });

  it('reads generated credentials from the Secret, never inline', () => {
    const env = at(out.deployment, 'spec', 'template', 'spec', 'container', 0, 'env');
    expect(env).toEqual([
      { name: 'MINIO_ROOT_USER', valueFrom: { secretKeyRef: { name: 'minio-secret', key: 'root_user' } } },
      { name: 'MINIO_ROOT_PASSWORD', valueFrom: { secretKeyRef: { name: 'minio-secret', key: 'root_password' } } },
    ]);
    expect(JSON.stringify(env)).not.toContain('deadbeef');
  });

  it('builds the same Deployment shell, with labels and selector agreeing', () => {
    const dep = out.deployment;
    expect(at(dep, 'metadata')).toEqual({ name: 'minio', namespace: 'minio', labels: { app: 'minio-abc123' } });
    expect(at(dep, 'spec', 'replicas')).toBe('1');
    expect(at(dep, 'spec', 'selector')).toEqual({ matchLabels: { app: 'minio-abc123' } });
    expect(at(dep, 'spec', 'template', 'metadata', 'labels')).toEqual({ app: 'minio-abc123' });
  });

  it('builds the same Service', () => {
    expect(out.service).toEqual({
      metadata: { name: 'minio', namespace: 'minio' },
      spec: {
        type: 'NodePort',
        selector: { app: 'minio-abc123' },
        port: [
          { port: 9000, targetPort: '9000', name: 's3' },
          { port: 9001, targetPort: '9001', name: 'console' },
        ],
      },
    });
  });
});

describe('the rules that stay code', () => {
  it('forces Recreate when there is a volume', () => {
    expect(at(renderApp(STORE_SPEC,ctx).deployment, 'spec', 'strategy')).toEqual({ type: 'Recreate' });
  });

  it('leaves the strategy default when there is none', () => {
    const stateless: AppSpec = { id: 'tei', image: 'tei:1', ports: [{ name: 'http', port: 80 }], resources: { requests: { memory: '512Mi' } } };
    const out = renderApp(stateless, { ...ctx, namespace: 'tei' });
    expect(at(out.deployment, 'spec', 'strategy')).toBeUndefined();
    expect(out.pvcs).toEqual([]);
    expect(out.secret).toBeUndefined();
  });

  it('tells no built-in app to sign anyone in from a trusted header', () => {
    expect(BUILT_IN_SPECS.map((spec) => spec.id)).toContain('navidrome');
    for (const spec of BUILT_IN_SPECS) {
      expect(JSON.stringify(renderApp(spec, ctx)), spec.id).not.toMatch(/X-Koala|AUTH_TRUSTED|ND_EXTAUTH|ND_REVERSEPROXY|auth\.proxy|Remote-User/i);
    }
  });
});

describe('what a deployment may override', () => {
  it('takes a bigger disk without touching the spec', () => {
    const out = renderApp(STORE_SPEC,{ ...ctx, storage: { '/data': '500Gi' } });
    expect(at(out.pvcs[0]!.spec, 'resources', 'requests', 'storage')).toBe('500Gi');
  });

  it('takes a memory limit, leaving the requests alone', () => {
    const container = at(renderApp(STORE_SPEC,{ ...ctx, memoryLimit: '8Gi' }).deployment, 'spec', 'template', 'spec', 'container', 0);
    expect(at(container, 'resources', 'limits', 'memory')).toBe('8Gi');
    expect(at(container, 'resources', 'limits', 'cpu')).toBe('2000m');
    expect(at(container, 'resources', 'requests', 'memory')).toBe('256Mi');
  });
});

describe('what this means for adding MongoDB', () => {
  it('is a record, with no code at all', () => {
    const mongo: AppSpec = {
      id: 'mongo',
      image: 'mongo:7',
      ports: [{ name: 'mongo', port: 27017 }],
      env: [
        { name: 'MONGO_INITDB_ROOT_USERNAME', fromSecret: 'username', generate: 'username' },
        { name: 'MONGO_INITDB_ROOT_PASSWORD', fromSecret: 'password', generate: 'password' },
      ],
      volumes: [{ path: '/data/db', size: '10Gi' }],
      resources: { limits: { memory: '1Gi', cpu: '1000m' }, requests: { memory: '256Mi', cpu: '100m' } },
    };
    const out = renderApp(mongo, { ...ctx, namespace: 'mongo', secrets: { username: 'koala', password: 'x' } });

    expect(at(out.deployment, 'spec', 'strategy')).toEqual({ type: 'Recreate' });
    expect(out.pvcs[0]!.metadata.name).toBe('mongo-data-pvc');
    expect(at(out.service, 'spec', 'port')).toEqual([{ port: 27017, targetPort: '27017', name: 'mongo' }]);
    const env = at(out.deployment, 'spec', 'template', 'spec', 'container', 0, 'env');
    expect(at(env, 1, 'valueFrom', 'secretKeyRef')).toEqual({ name: 'mongo-secret', key: 'password' });
  });
});

describe('config files (render a ConfigMap, mount it read-only, copy-then-substitute at startup)', () => {
  const spec: AppSpec = {
    id: 'searxng',
    image: 'searxng/searxng:latest',
    command: ['/bin/sh', '-c'],
    args: ['cp /config-src/settings.yml /etc/searxng/settings.yml && exec entrypoint.sh'],
    configFiles: [{ name: 'settings.yml', content: 'use_default_settings: true\n', mountPath: '/config-src' }],
    ports: [{ name: 'http', port: 8080 }],
    resources: { limits: { memory: '1Gi', cpu: '1' }, requests: { memory: '256Mi' } },
  };
  const out = renderApp(spec, { ...ctx, namespace: 'searxng' });
  const container = at(out.deployment, 'spec', 'template', 'spec', 'container', 0);

  it('creates a ConfigMap keyed by the file name', () => {
    expect(out.configMap).toEqual({
      metadata: { name: 'searxng-config', namespace: 'searxng' },
      data: { 'settings.yml': 'use_default_settings: true\n' },
    });
  });

  it('overrides the entrypoint with command, keeping args', () => {
    expect(at(container, 'command')).toEqual(['/bin/sh', '-c']);
    expect(at(container, 'args')).toEqual(['cp /config-src/settings.yml /etc/searxng/settings.yml && exec entrypoint.sh']);
  });

  it('mounts the ConfigMap read-only at the declared path', () => {
    expect(at(container, 'volumeMount')).toEqual([{ name: 'config-src', mountPath: '/config-src', readOnly: true }]);
    expect(at(out.deployment, 'spec', 'template', 'spec', 'volume')).toEqual([
      { name: 'config-src', configMap: { name: 'searxng-config' } },
    ]);
  });

  it('does not create a ConfigMap when there are no config files', () => {
    expect(renderApp(STORE_SPEC,ctx).configMap).toBeUndefined();
  });
});

const SHM_SPEC: AppSpec = {
  id: 'crawl4ai', image: 'unclecode/crawl4ai:latest', ports: [{ name: 'http', port: 11235 }],
  volumes: [{ path: '/dev/shm', type: 'ephemeral', medium: 'Memory', size: '1Gi' }],
  resources: { limits: { memory: '4Gi', cpu: '2' }, requests: { memory: '256Mi' } },
};

describe('ephemeral volumes (no PVC, no data survives a restart)', () => {
  it('renders a plain emptyDir and skips the PVC entirely', () => {
    const spec: AppSpec = {
      id: 'verdaccio', image: 'verdaccio/verdaccio:6', ports: [{ name: 'http', port: 4873 }],
      volumes: [{ path: '/verdaccio/storage', size: '20Gi' }, { path: '/verdaccio/conf', type: 'ephemeral' }],
      resources: { limits: { memory: '1Gi', cpu: '1' }, requests: { memory: '256Mi' } },
    };
    const out = renderApp(spec, { ...ctx, namespace: 'verdaccio' });
    const podSpec = at(out.deployment, 'spec', 'template', 'spec');
    expect(out.pvcs).toHaveLength(1);
    expect(out.pvcs[0]!.metadata.name).toBe('verdaccio-data-pvc');
    expect(at(podSpec, 'volume')).toEqual([
      { name: 'data', persistentVolumeClaim: { claimName: 'verdaccio-data-pvc' } },
      { name: 'data-1', emptyDir: {} },
    ]);
  });

  it('renders a Memory-backed emptyDir with sizeLimit for a real /dev/shm', () => {
    const spec = SHM_SPEC;
    const out = renderApp(spec, { ...ctx, namespace: 'crawl4ai' });
    const podSpec = at(out.deployment, 'spec', 'template', 'spec');
    expect(out.pvcs).toEqual([]);
    expect(at(podSpec, 'volume')).toEqual([{ name: 'data', emptyDir: { medium: 'Memory', sizeLimit: '1Gi' } }]);
  });

  it('does not force Recreate strategy when every volume is ephemeral', () => {
    const spec = SHM_SPEC;
    expect(at(renderApp(spec, { ...ctx, namespace: 'crawl4ai' }).deployment, 'spec', 'strategy')).toBeUndefined();
  });
});

describe('securityContext (pod-level UID/GID only)', () => {
  it('renders it on the pod spec when set', () => {
    const spec: AppSpec = {
      id: 'verdaccio', image: 'verdaccio/verdaccio:6', ports: [{ name: 'http', port: 4873 }],
      securityContext: { runAsUser: '10001', runAsGroup: '65533', fsGroup: '65533' },
      resources: { limits: { memory: '1Gi', cpu: '1' }, requests: { memory: '256Mi' } },
    };
    const out = renderApp(spec, { ...ctx, namespace: 'verdaccio' });
    expect(at(out.deployment, 'spec', 'template', 'spec', 'securityContext')).toEqual({
      runAsUser: '10001', runAsGroup: '65533', fsGroup: '65533',
    });
  });

  it('is absent when not set', () => {
    expect(at(renderApp(STORE_SPEC,ctx).deployment, 'spec', 'template', 'spec', 'securityContext')).toBeUndefined();
  });
});

describe('the contract with the construct', () => {
  const out = renderApp(STORE_SPEC,ctx);

  it('survives the JSON round trip it actually makes', () => {
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
  });

  it('provides every field the construct reads', () => {
    expect(out.namespace.metadata.name).toBeTruthy();
    expect(out.secret?.metadata.name).toBeTruthy();
    expect(Array.isArray(out.pvcs)).toBe(true);
    expect(at(out.deployment, 'spec', 'template', 'spec')).toBeTruthy();
    expect(at(out.service, 'metadata', 'name')).toBeTruthy();
  });

  it('tells the platform where to probe, using LIVENESS', () => {
    expect(out.health).toEqual({ port: 9000, path: '/minio/health/live' });
  });

  it('exposes the console, not the API, to a browser', () => {
    expect(out.ingressPort).toBe(9001);
  });

  it('asks for no ingress when there is nothing to open', () => {
    const db: AppSpec = {
      id: 'mongo', image: 'mongo:7', ports: [{ name: 'mongo', port: 27017 }],
      resources: { limits: { memory: '1Gi', cpu: '1' }, requests: { memory: '256Mi' } },
    };
    const rendered = renderApp(db, { ...ctx, namespace: 'mongo' });
    expect(rendered.ingressPort).toBeUndefined();
    expect(rendered.health).toBeUndefined();
  });
});

describe('construct-backed catalogue entries (Odoo, WordPress, vLLM, ...)', () => {
  it('leaves none undescribed, so adding one to CONSTRUCT_BACKED_TYPES cannot skip this', () => {
    for (const id of CONSTRUCT_BACKED_TYPES) {
      expect(APP_CATALOGUE_META[id]?.is, id).toBeTruthy();
      expect(APP_CATALOGUE_META[id]?.provides.length, id).toBeGreaterThan(0);
      expect(NATIVE_APP_UI_DEFAULTS[id], id).toBeTruthy();
    }
  });

  it('gates vLLM and TabbyAPI to GPU clusters only', () => {
    expect(NATIVE_APP_UI_DEFAULTS.vllm?.gpuOnly).toBe(true);
    expect(NATIVE_APP_UI_DEFAULTS.tabbyapi?.gpuOnly).toBe(true);
    expect(NATIVE_APP_UI_DEFAULTS.odoo?.gpuOnly).toBeFalsy();
  });

  it('seeds a catalogue-only row per construct-backed type, with no renderable spec', async () => {
    const db = store();
    const n = await seedConstructBackedTypes(db);
    expect(n).toBe(CONSTRUCT_BACKED_TYPES.length);
    const odoo = db.rows.find((r) => r.id === 'odoo');
    expect(odoo?.spec).toBeUndefined();
    expect(odoo?.uiDefaults?.strategies).toEqual(['native']);
    expect(odoo?.is).toBe(APP_CATALOGUE_META.odoo?.is);
  });

  it('deploys Immich through its construct, on the pinned release with its database and cache, replacing the single-image spec an earlier seed stored', async () => {
    expect(NATIVE_APP_UI_DEFAULTS.immich).toEqual({ native: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' }, hasDatabase: false, strategies: ['native'], pinned: 'Immich v3.4.2' });
    const db = store();
    const now = new Date().toISOString();
    db.rows.push({ id: 'immich', label: 'Immich Photo & Video Backup', is: 'a photo and video library', provides: ['media', 'photos'], spec: { id: 'immich', image: 'ghcr.io/immich-app/immich-server:release', ports: [{ name: 'http', port: 2283 }], volumes: [], resources: { requests: { memory: '256Mi' } } }, builtIn: true, createdAt: now, updatedAt: now });
    await seedConstructBackedTypes(db);
    const immich = db.rows.find((r) => r.id === 'immich');
    expect(immich?.spec).toBeUndefined();
    expect(immich?.uiDefaults?.pinned).toBe('Immich v3.4.2');
    expect(immich?.createdAt).toBe(now);
  });

  it('deploys Nextcloud only through its own construct on the pinned release, signing in through root, replacing the chart choice and own login an earlier seed stored', async () => {
    expect(NATIVE_APP_UI_DEFAULTS.nextcloud).toEqual({ native: { webRepo: '', webTag: '', dbRepo: '', dbTag: '' }, hasDatabase: true, strategies: ['native'], pinned: 'Nextcloud 35.0.3' });
    const db = store();
    const now = new Date().toISOString();
    db.rows.push({
      id: 'nextcloud', label: APP_CATALOGUE_META.nextcloud!.label, is: APP_CATALOGUE_META.nextcloud!.is, provides: APP_CATALOGUE_META.nextcloud!.provides,
      uiDefaults: { helm: { webRepo: 'bitnamilegacy/nextcloud', webTag: 'latest', dbRepo: 'bitnamilegacy/mariadb', dbTag: 'latest' }, hasDatabase: true, strategies: ['helm', 'native'] },
      signIn: { method: 'own-login', why: 'Nextcloud keeps its own login behind Koala\'s edge check until its OIDC adapter lands.' },
      builtIn: true, createdAt: now, updatedAt: now,
    });
    await seedConstructBackedTypes(db);
    const cloud = db.rows.find((r) => r.id === 'nextcloud');
    expect(cloud?.uiDefaults?.strategies).toEqual(['native']);
    expect(cloud?.signIn).toMatchObject({ method: 'oidc' });
    expect(cloud?.createdAt).toBe(now);
  });

  it('does nothing on a second seed pass', async () => {
    const db = store();
    await seedConstructBackedTypes(db);
    expect(await seedConstructBackedTypes(db)).toBe(0);
  });

  it('never touches a row a user has edited', () => {
    const now = new Date().toISOString();
    const edited: StoredAppSpec = {
      id: 'odoo', label: 'My Odoo', is: 'custom', provides: [], builtIn: true,
      editedAt: now, createdAt: now, updatedAt: now,
    };
    expect(constructBackedToSeed([edited], ['odoo'])).toEqual([]);
  });
});

describe('seeding the built-in specs', () => {
  it('saves a built-in row for each shipped spec with its catalogue words, and says how many it saved', async () => {
    const db = store();
    expect(await seedAppSpecs(db)).toBe(BUILT_IN_SPECS.length);
    expect(db.rows.map((row) => row.id).sort()).toEqual(BUILT_IN_SPECS.map((spec) => spec.id).sort());
    const jellyfin = db.rows.find((row) => row.id === 'jellyfin');
    expect(jellyfin).toMatchObject({ builtIn: true, spec: JELLYFIN_SPEC, label: APP_CATALOGUE_META['jellyfin']?.label ?? 'jellyfin', is: APP_CATALOGUE_META['jellyfin']?.is ?? '' });
    expect(jellyfin?.createdAt).toBe(jellyfin?.updatedAt);
  });

  it('offers no MinIO app, and takes the MinIO row an earlier Koala seeded out of the catalogue, edited or not, leaving a person\'s own spec alone', async () => {
    const old = '2026-01-01T00:00:00.000Z';
    const seeded: StoredAppSpec = { id: 'minio', label: 'MinIO Object Storage', is: 'S3-compatible object storage', provides: [], spec: { ...STORE_SPEC, image: 'pgsty/minio:old' }, builtIn: true, editedAt: old, createdAt: old, updatedAt: old };
    const theirs: StoredAppSpec = { id: 'my-store', label: 'mine', spec: { ...STORE_SPEC, id: 'my-store', image: 'someone/store:1' }, builtIn: false, ownerId: 'ann', createdAt: old, updatedAt: old };
    const db = store([seeded, theirs]);
    await seedAppSpecs(db);
    expect(BUILT_IN_SPECS.map((spec) => spec.id)).not.toContain('minio');
    expect(APP_CATALOGUE_META['minio']).toBeUndefined();
    expect(db.rows.map((row) => row.id)).not.toContain('minio');
    expect(db.rows.find((row) => row.id === 'my-store')).toEqual(theirs);
  });

  it('seeds nothing on a second pass', async () => {
    const db = store();
    await seedAppSpecs(db);
    expect(await seedAppSpecs(db)).toBe(0);
  });

  it('refreshes a row whose spec changed, keeping when it was first made', async () => {
    const old = '2026-01-01T00:00:00.000Z';
    const stale: StoredAppSpec = { id: 'jellyfin', label: 'old', is: 'old', provides: [], spec: { ...JELLYFIN_SPEC, image: 'old:1' }, builtIn: true, createdAt: old, updatedAt: old };
    const db = store([stale]);
    expect(await seedAppSpecs(db)).toBe(BUILT_IN_SPECS.length);
    const row = db.rows.find((one) => one.id === 'jellyfin');
    expect(row?.spec).toEqual(JELLYFIN_SPEC);
    expect(row?.createdAt).toBe(old);
    expect(row?.updatedAt).not.toBe(old);
  });

  it('leaves a row the person edited alone', async () => {
    const old = '2026-01-01T00:00:00.000Z';
    const edited: StoredAppSpec = { id: 'jellyfin', label: 'mine', is: 'mine', provides: [], spec: { ...JELLYFIN_SPEC, image: 'mine:1' }, builtIn: true, editedAt: old, createdAt: old, updatedAt: old };
    const db = store([edited]);
    await seedAppSpecs(db);
    expect(db.rows.find((one) => one.id === 'jellyfin')).toEqual(edited);
  });
});

describe('appTypeFromName', () => {
  const knownIds = ['minio', 'qdrant', 'odoo', 'wordpress'];

  it('matches a release or pod name against known catalogue ids', () => {
    expect(appTypeFromName('odoo-1', knownIds)).toBe('odoo');
    expect(appTypeFromName('nothing-here', knownIds)).toBeUndefined();
  });

  it('prefers the longest match', () => {
    expect(appTypeFromName('wordpress-db', knownIds)).toBe('wordpress');
  });
});

describe('a spec deploy\'s secrets', () => {
  it('use the value the platform recorded for its clients, and generate only what nobody recorded', async () => {
    const { specSecrets } = await import('./app-spec.js');
    const spec = { env: [
      { name: 'CRAWL4AI_API_TOKEN', fromSecret: 'api_token', generate: 'password' as const },
      { name: 'OTHER', fromSecret: 'other', generate: 'password' as const },
    ] };
    const secrets = specSecrets('crawl4ai', spec, { crawl4aiApiToken: 'recorded-token' }, {}, () => 'generated');
    expect(secrets).toEqual({ api_token: 'recorded-token', other: 'generated' });
    expect(specSecrets('crawl4ai', spec, {}, {}, () => 'generated').api_token).toBe('generated');
    expect(specSecrets('searxng', { env: [{ name: 'K', fromSecret: 'secret_key', generate: 'password' }, { name: 'U', fromSecret: 'root_user', generate: 'username' }] },
      { searxngSecretKey: 'recorded-key' }, {}, (kind) => kind)).toEqual({ secret_key: 'recorded-key', root_user: 'username' });
  });

  it('keep what the app already has on its machine, so applying it again changes no password its clients hold', async () => {
    const { specSecrets, MARIADB_SPEC } = await import('./app-spec.js');
    expect(specSecrets('mariadb', MARIADB_SPEC, {}, { root_password: 'held-by-its-clients' }, () => 'generated')).toEqual({ root_password: 'held-by-its-clients' });
    expect(specSecrets('crawl4ai', { env: [{ name: 'T', fromSecret: 'api_token', generate: 'password' }] }, { crawl4aiApiToken: 'recorded-token' }, { api_token: 'on-the-machine' }, () => 'generated'))
      .toEqual({ api_token: 'recorded-token' });
  });
});
