import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { NEXTCLOUD_IMAGE } from 'cdktf-infra/nextcloud-images';
import type { ClusterMetadata, DeploymentMetadata } from '../../platform/index.js';
import { ACCOUNT_APP, saveAccountApp } from '../testing/account-app.js';
import { MemoryInfrastructureStore } from '../testing/memory-store.js';
import { ClusterUnreachable } from './ClusterAccess.js';
import { AppExposureService, type ExposureClusters, type InstanceEdge } from './AppExposureService.js';
import type { Server as SocketServer } from 'socket.io';

const WEB = JSON.stringify({ data: { service: 'shop-live', port: '8069', 'preview-service': 'shop-preview' } });
const TRAEFIK = JSON.stringify({ spec: { ports: [{ name: 'web', port: 80, nodePort: 31080 }] } });
const KOALA = 'machine-dev1';
const DESK = 'machine-desk';

const app = (over: Partial<DeploymentMetadata> = {}): DeploymentMetadata =>
  ({ id: 'd1abcdef', name: 'Shop', clusterId: KOALA, namespace: 'shop-d1abcd', strategy: 'helm', status: 'running', ...over }) as DeploymentMetadata;

const desk: ClusterMetadata = { id: DESK, name: 'desk', status: 'healthy', meshIp: '100.64.0.7', machineId: 'desk' } as ClusterMetadata;

function edgeOn(sites: string, over: Partial<InstanceEdge> = {}): InstanceEdge & { reloads: number } {
  const edge = { name: 'luno', localPort: 8000, sites, reloads: 0, nestedReady: () => false, async reload() { edge.reloads += 1; }, endLive: async () => undefined, ...over };
  return edge;
}

async function setUp(
  deployments: DeploymentMetadata[],
  options: {
    edge?: Partial<InstanceEdge> | 'none';
    traefikIn?: 'traefik' | 'kube-system';
    web?: string;
    before?: string;
    deaf?: string;
    groups?: Map<string, string>;
    told?: string[];
    signIn?: { syncHosts: (id: string) => Promise<{ synced: boolean; needsConfigSync: boolean }> };
    onSignInChanged?: (id: string, why: 'changed' | 'asked') => Promise<void>;
    onNotPlaced?: (dep: DeploymentMetadata, why: string) => Promise<void>;
  } = {},
) {
  const store = new MemoryInfrastructureStore();
  for (const dep of deployments) await store.saveDeployment(dep);
  await store.saveCluster(desk);
  const access = mock<ExposureClusters['access']>();
  access.reach.mockImplementation(async (clusterId) => {
    if (clusterId === KOALA) return { clusterId, kind: 'koala' };
    if (clusterId === DESK) return { clusterId, kind: 'machine', kubeconfig: 'apiVersion: v1' };
    throw new ClusterUnreachable(clusterId, 'stopped', `${clusterId} is stopped until something runs on it`);
  });
  const ingresses = new Map<string, { hosts: string[]; to: string }>();
  const order: string[] = [];
  const cluster = { web: options.web ?? WEB };
  access.kubectl.mockImplementation(async (_target, args) => {
    if (args[1] === 'svc' && args[2] === 'traefik') return args[4] === (options.traefikIn ?? 'kube-system') ? TRAEFIK : '';
    if (args[0] === 'get' && args[1] === 'configmap' && args[2] === 'koala-web') return cluster.web;
    if (args[0] === 'get' && args[1] === 'ingress' && args[2] === 'app') return options.before ?? '';
    if (args[0] === 'exec') {
      if (options.deaf) throw new Error(options.deaf);
      order.push(`tell ${args[3]} ${args.slice(args[3] === 'deployment/nextcloud' ? -1 : -2).join(' ')}`);
      return '';
    }
    if (args[0] === 'delete' && args[1] === 'ingress') {
      ingresses.delete(`${args[4]}/${args[2]}`);
      order.push(`delete ${args[2]}`);
      return '';
    }
    throw new Error(`no answer for kubectl ${args.join(' ')}`);
  });
  access.apply.mockImplementation(async (_target, manifest) => {
    if ((JSON.parse(manifest) as { kind: string }).kind === 'ConfigMap') {
      cluster.web = manifest;
      order.push('name the web Service');
      return '';
    }
    const ingress = JSON.parse(manifest) as { kind: string; metadata: { name: string; namespace: string }; spec: { ingressClassName: string; rules: { host: string; http: { paths: { path: string; backend: { service: { name: string; port: { number: number } } } }[] } }[] } };
    expect(ingress).toMatchObject({ kind: 'Ingress', spec: { ingressClassName: 'traefik' } });
    const to = new Set(ingress.spec.rules.flatMap((rule) => rule.http.paths.map((path) => `${path.path} ${path.backend.service.name}:${path.backend.service.port.number}`)));
    ingresses.set(`${ingress.metadata.namespace}/${ingress.metadata.name}`, { hosts: ingress.spec.rules.map((rule) => rule.host), to: [...to].join(', ') });
    order.push(`apply ${ingress.metadata.name}`);
    return '';
  });
  const sites = mkdtempSync(join(tmpdir(), 'koala-edge-sites-'));
  const edge = options.edge === 'none' ? undefined : edgeOn(sites, { ...options.edge, ...(options.edge?.reload ? {} : { reload: async () => { order.push('reload'); if (edge) (edge as { reloads: number }).reloads += 1; } }) });
  const groups = options.groups ?? new Map<string, string>();
  const told = options.told;
  const io = told ? { to: (room: string) => ({ emit: (event: string) => { told.push(`${room} ${event}`); return true; } }) } as unknown as SocketServer : undefined;
  const service = new AppExposureService({ infrastructure: store }, { access, getByIdUnscoped: async (id) => (await store.getClusters()).find((c) => c.id === id) }, io, {
    edge,
    groupOf: async (dep) => (dep.gitappProjectId ? groups.get(dep.gitappProjectId) : undefined),
    domain: () => domain,
    authBackend: '127.0.0.1:3001',
    ...(options.signIn ? { signIn: () => options.signIn } : {}),
    ...(options.onSignInChanged ? { onSignInChanged: options.onSignInChanged } : {}),
    ...(options.onNotPlaced ? { onNotPlaced: options.onNotPlaced } : {}),
  });
  const site = (file: string): string => readFileSync(join(sites, file), 'utf8');
  const files = (): string[] => readdirSync(sites).sort();
  const stored = async (id = 'd1abcdef') => (await store.getDeployments()).find((d) => d.id === id)!;
  const routes = () => Object.fromEntries(ingresses);
  return { service, edge, site, files, sites, stored, access, routes, order, store, cluster };
}

let domain: string | undefined;
beforeEach(() => { domain = undefined; });
afterEach(() => { domain = undefined; });

describe('an app Koala learnt to sign people in to after it was deployed, when Koala starts on its new release', () => {
  it('has its sign-in brought up to date as something Koala found changed, not as something its owner asked for', async () => {
    const followed: string[] = [];
    const { service } = await setUp([app({ appType: 'audiobookshelf', ownerId: 'bo', isExposedLocally: true, localExposureUrl: 'http://shop.localhost:8000' })], {
      signIn: { syncHosts: async () => ({ synced: true, needsConfigSync: true }) },
      onSignInChanged: async (id, why) => { followed.push(`${id} ${why}`); },
    });
    await service.syncExposedApps();
    expect(followed).toEqual(['d1abcdef changed']);
  });
});

describe('setting an app\'s own sign-in up again', () => {
  it('says at once that sign-in is being set up, then makes the client and runs the same setup as a deploy, even when the address did not change', async () => {
    const told: string[] = [];
    const synced: string[] = [];
    const configSynced: string[] = [];
    const { service, stored } = await setUp([app({ appType: 'odoo', ownerId: 'bo', signInStatus: 'failed', signInReason: 'Name or service not known' })], {
      told,
      signIn: { syncHosts: async (id) => { synced.push(id); return { synced: true, needsConfigSync: false }; } },
      onSignInChanged: async (id, why) => { configSynced.push(id); expect(why).toBe('asked'); },
    });
    expect(await service.signInAgain('d1abcdef')).toMatchObject({ id: 'd1abcdef', signInStatus: 'running', signInReason: '' });
    expect(await stored()).toMatchObject({ signInStatus: 'running', signInReason: '' });
    expect(told).toEqual(['user:bo deployment-updated']);
    expect(synced).toEqual(['d1abcdef']);
    expect(configSynced).toEqual(['d1abcdef']);
  });

  it('leaves the setup alone while the app has no address yet, saying so as the sign-in sync recorded it', async () => {
    const configSynced: string[] = [];
    const { service } = await setUp([app({ appType: 'odoo', ownerId: 'bo' })], {
      signIn: { syncHosts: async () => ({ synced: false, needsConfigSync: false }) },
      onSignInChanged: async (id) => { configSynced.push(id); },
    });
    await service.signInAgain('d1abcdef');
    expect(configSynced).toEqual([]);
  });

  it('says on the app why the setup could not be started', async () => {
    const { service, stored } = await setUp([app({ appType: 'odoo', ownerId: 'bo' })], {
      signIn: { syncHosts: async () => ({ synced: true, needsConfigSync: false }) },
      onSignInChanged: async () => { throw new Error('Temporal refused the connection'); },
    });
    await expect(service.signInAgain('d1abcdef')).rejects.toThrow('Temporal refused the connection');
    expect(await stored()).toMatchObject({ signInStatus: 'failed', signInReason: 'Temporal refused the connection' });
  });

  it('refuses an app Koala does not sign anyone in to itself, and a Koala that holds no client of root, changing nothing', async () => {
    const own = await setUp([app({ appType: 'wordpress', ownerId: 'bo' })], { signIn: { syncHosts: async () => ({ synced: true, needsConfigSync: true }) }, onSignInChanged: async () => undefined });
    await expect(own.service.signInAgain('d1abcdef')).rejects.toMatchObject({ status: 409, message: 'Koala does not set sign-in up inside wordpress itself, so there is nothing to set up again' });
    expect((await own.stored()).signInStatus).toBeUndefined();
    const none = await setUp([app({ appType: 'odoo', ownerId: 'bo' })]);
    await expect(none.service.signInAgain('d1abcdef')).rejects.toMatchObject({ status: 503, message: 'this Koala holds no client of root, so it cannot sign anyone in to an app' });
    expect((await none.stored()).signInStatus).toBeUndefined();
  });
});

describe('a Nextcloud deployed before Koala signed people in to it through root', () => {
  const old = (over: Partial<DeploymentMetadata> = {}) => app({ appType: 'nextcloud', ownerId: 'bo', isExposedLocally: true, localExposureUrl: 'http://shop.localhost:8000', ...over });
  const cloudOn = async (image: string, over: Partial<DeploymentMetadata> = {}) => {
    const followed: string[] = [];
    const world = await setUp([old(over)], {
      signIn: { syncHosts: async (id) => { followed.push(`client ${id}`); return { synced: true, needsConfigSync: true }; } },
      onSignInChanged: async (id) => { followed.push(`set up ${id}`); },
    });
    const answer = world.access.kubectl.getMockImplementation()!;
    world.access.kubectl.mockImplementation(async (reach, args) => (args[1] === 'deployments'
      ? JSON.stringify({ items: [{ spec: { template: { spec: { containers: [{ name: 'nextcloud', image }] } } } }] })
      : answer(reach, args)));
    return { ...world, followed };
  };

  it('keeps its address and keeps running as it is when Koala starts, its page saying why sign-in through Koala is not set up in it', async () => {
    const { service, stored, files, followed } = await cloudOn('library/nextcloud:30.0-apache');
    await service.syncExposedApps();
    expect(followed).toEqual([]);
    expect(files()).toEqual(['shop-d1abcd.local.caddy']);
    expect(await stored()).toMatchObject({ status: 'running', signInStatus: 'failed', signInReason: expect.stringContaining('Koala leaves it and its files as they are') as unknown });
  });

  it('refuses to set its sign-in up again, changing nothing', async () => {
    const { service, stored, followed } = await cloudOn('docker.io/bitnamilegacy/nextcloud:latest');
    await expect(service.signInAgain('d1abcdef')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Koala leaves it and its files as they are') as unknown });
    expect(followed).toEqual([]);
    expect((await stored()).signInStatus).toBeUndefined();
  });

  it('is told from one on Koala\'s own image, whose sign-in follows its address', async () => {
    const { service, followed } = await cloudOn(NEXTCLOUD_IMAGE);
    await service.syncExposedApps();
    expect(followed).toEqual(['client d1abcdef', 'set up d1abcdef']);
  });

  it('can lose its address while its machine is stopped, when what runs there cannot be read', async () => {
    const { service, stored } = await cloudOn('library/nextcloud:30.0-apache', { clusterId: 'machine-off' });
    await service.unexposeLocal('d1abcdef');
    expect(await stored()).toMatchObject({ isExposedLocally: false });
  });
});

describe('exposing an app on this computer, through the instance\'s edge', () => {
  it('serves it at <app>.localhost on the edge\'s local port, through Traefik on Koala\'s own cluster by its service name, routed there by that address to the Service the app names, and reloads the edge', async () => {
    const { service, edge, site, files, routes, order } = await setUp([app()]);
    const exposed = await service.exposeLocal('d1abcdef');
    expect(exposed).toMatchObject({ isExposedLocally: true, isExposed: true, localExposureUrl: 'http://shop.localhost:8000', exposureUrl: 'http://shop.localhost:8000' });
    expect(files()).toEqual(['shop-d1abcd.local.caddy']);
    expect(site('shop-d1abcd.local.caddy')).toMatch(/^http:\/\/shop\.localhost:8000 \{/);
    expect(site('shop-d1abcd.local.caddy')).toContain('reverse_proxy traefik.kube-system.svc.cluster.local:80');
    expect(site('shop-d1abcd.local.caddy')).not.toContain('header_up Host');
    expect(site('shop-d1abcd.local.caddy')).toContain('header_up X-Forwarded-Proto http\n');
    expect(routes()).toEqual({ 'shop-d1abcd/exposed': { hosts: ['shop.localhost'], to: '/ shop-live:8069' } });
    expect(order).toEqual(['apply exposed', 'reload']);
    expect(edge?.reloads).toBe(1);
  });

  it('keeps what a job wrote about the app while its address was being placed or taken away', async () => {
    const written = { status: 'unhealthy', healthReason: 'its database is down', signInStatus: 'applied', signInReason: '' } as const;
    const { service, store, stored, edge } = await setUp([app({ status: 'deploying', signInStatus: 'waiting', signInReason: 'no address yet' })]);
    const reload = edge!.reload;
    edge!.reload = async () => { await store.saveDeploymentInfo({ id: 'd1abcdef', ...written }); await reload(); };
    expect(await service.exposeLocal('d1abcdef')).toMatchObject({ ...written, isExposedLocally: true, localExposureUrl: 'http://shop.localhost:8000' });
    expect(await stored()).toMatchObject({ ...written, isExposed: true, localExposureUrl: 'http://shop.localhost:8000' });
    await store.saveDeploymentInfo({ id: 'd1abcdef', status: 'deploying', signInStatus: 'waiting' });
    await service.unexposeLocal('d1abcdef');
    expect(await stored()).toMatchObject({ ...written, isExposed: false, isExposedLocally: false });
    expect(await stored()).not.toHaveProperty('localExposureUrl');
    expect(await stored()).not.toHaveProperty('exposureUrl');
  });

  it('keeps the address an app already had, so a saved link keeps working', async () => {
    const { service, site } = await setUp([app({ localExposureUrl: 'http://tabbyapi-production.localhost:8000' })]);
    expect((await service.exposeLocal('d1abcdef')).localExposureUrl).toBe('http://tabbyapi-production.localhost:8000');
    expect(site('shop-d1abcd.local.caddy')).toMatch(/^http:\/\/tabbyapi-production\.localhost:8000 \{/);
  });

  it('gives a second app of the same name an address of its own', async () => {
    const other = app({ id: 'other', name: 'shop', namespace: 'shop-other0', isExposedLocally: true, localExposureUrl: 'http://shop.localhost:8000' });
    const { service } = await setUp([app(), other]);
    expect((await service.exposeLocal('d1abcdef')).localExposureUrl).toBe('http://shop-2.localhost:8000');
  });

  it('reaches an app on another of the person\'s machines at its mesh address and Traefik\'s node port', async () => {
    const { service, site } = await setUp([app({ clusterId: DESK })], { traefikIn: 'traefik' });
    await service.exposeLocal('d1abcdef');
    expect(site('shop-d1abcd.local.caddy')).toContain('reverse_proxy 100.64.0.7:31080');
  });

  it('refuses, saying why, an app on a stopped machine, with no web service, or on a cluster without Traefik, writing nothing', async () => {
    const stopped = await setUp([app({ clusterId: 'machine-off' })]);
    await expect(stopped.service.exposeLocal('d1abcdef')).rejects.toThrow('machine-off is stopped until something runs on it');
    expect(stopped.files()).toEqual([]);

    const unnamed = await setUp([app()], { web: '' });
    await expect(unnamed.service.exposeLocal('d1abcdef')).rejects.toThrow('Shop has no web page to give an address: nothing in its namespace shop-d1abcd names a web Service. An app that is still being deployed can be exposed once it runs.');
    expect(unnamed.files()).toEqual([]);
    expect(unnamed.routes()).toEqual({});

    const noTraefik = await setUp([app()], { traefikIn: 'traefik' });
    noTraefik.access.kubectl.mockImplementation(async (_t, args) => (args[2] === 'traefik' ? '' : WEB));
    await expect(noTraefik.service.exposeLocal('d1abcdef')).rejects.toThrow(`${KOALA} has no Traefik`);
    expect(noTraefik.files()).toEqual([]);
  });

  it('refuses on Koala\'s servers, where there is no computer of the person\'s to answer on, and where there is no edge at all', async () => {
    const pool = await setUp([app()], { edge: { localPort: undefined } });
    await expect(pool.service.exposeLocal('d1abcdef')).rejects.toThrow('This instance runs on Koala\'s servers');
    const none = await setUp([app()], { edge: 'none' });
    await expect(none.service.exposeLocal('d1abcdef')).rejects.toThrow('this Koala has none');
  });

  it('takes the site away again, leaving a public address alone', async () => {
    domain = 'koala.dev';
    const { service, files, stored, routes } = await setUp([app()]);
    await service.exposeLocal('d1abcdef');
    await service.exposePublic('d1abcdef');
    expect(routes()).toEqual({ 'shop-d1abcd/exposed': { hosts: ['shop.localhost', 'shop-luno.koala.dev'], to: '/ shop-live:8069' } });
    const hidden = await service.unexposeLocal('d1abcdef');
    expect(routes()).toEqual({ 'shop-d1abcd/exposed': { hosts: ['shop-luno.koala.dev'], to: '/ shop-live:8069' } });
    expect(hidden).toMatchObject({ isExposedLocally: false, isExposed: true, exposureUrl: 'https://shop-luno.koala.dev' });
    expect(hidden.localExposureUrl).toBeUndefined();
    expect(files()).toEqual(['shop-d1abcd.public.caddy']);
    expect((await stored()).localExposureUrl).toBeUndefined();
  });

  it('takes the address away even while the app\'s machine cannot be reached, since the edge is what answers there', async () => {
    const { service, files, sites, stored } = await setUp([app({ clusterId: 'machine-off', isExposedLocally: true, localExposureUrl: 'http://shop.localhost:8000' })]);
    writeFileSync(join(sites, 'shop-d1abcd.local.caddy'), 'as it was');
    expect(await service.unexposeLocal('d1abcdef')).toMatchObject({ isExposed: false });
    expect(files()).toEqual([]);
    expect((await stored()).isExposedLocally).toBe(false);
  });
});

const ruleTo = (host: string, service: string, port: number) => ({ host, http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: service, port: { number: port } } } }] } });
const byTerraform = JSON.stringify({ kind: 'Ingress', metadata: { name: 'app', namespace: 'shop-d1abcd' }, spec: { rules: [ruleTo('shop-d1abcd.apps.local', 'wordpress', 80)] } });
const byHelm = (...rules: ReturnType<typeof ruleTo>[]) => JSON.stringify({
  kind: 'Ingress',
  metadata: { name: 'app', namespace: 'shop-d1abcd', labels: { 'app.kubernetes.io/managed-by': 'Helm', 'app.kubernetes.io/name': 'odoo-project' }, annotations: { 'meta.helm.sh/release-name': 'shop-d1abcd', 'meta.helm.sh/release-namespace': 'shop-d1abcd' } },
  spec: { rules: [ruleTo('shop-d1abcd.apps.local', 'shop-d1abcd-live', 8069), ...rules] },
});
const named = (web: string) => JSON.parse(web) as { metadata: { labels?: Record<string, string>; annotations?: Record<string, string> }; data: Record<string, string> };

describe('an app deployed before apps named their web Service, on a Koala that was upgraded', () => {
  const exposedBefore = { isExposedLocally: true, localExposureUrl: 'http://shop.localhost:8000' };

  it('keeps answering at its address: its Service is named from the route it was deployed with, and it is routed there before the edge changes', async () => {
    const { service, routes, order, site, cluster, stored } = await setUp([app(exposedBefore)], { web: '', before: byTerraform });
    await service.syncExposedApps();
    expect(named(cluster.web)).toMatchObject({ metadata: { name: 'koala-web', namespace: 'shop-d1abcd' }, data: { service: 'wordpress', port: '80' } });
    expect(named(cluster.web).data['preview-service']).toBeUndefined();
    expect(order).toEqual(['apply exposed', 'name the web Service', 'reload']);
    expect(routes()).toEqual({ 'shop-d1abcd/exposed': { hosts: ['shop.localhost'], to: '/ wordpress:80' } });
    expect(site('shop-d1abcd.local.caddy')).not.toContain('header_up Host');
    expect((await stored()).localExposureUrl).toBe('http://shop.localhost:8000');
    await service.syncExposedApps();
    expect(order).toEqual(['apply exposed', 'name the web Service', 'reload', 'apply exposed', 'reload']);
  });

  it('keeps an Odoo project and its waiting preview answering, naming them so the release that applies its chart takes the name over', async () => {
    const waiting = await setUp([app({ appType: 'odoo-project', ...exposedBefore })], { web: '', before: byHelm(ruleTo('shop-d1abcd-preview.apps.local', 'shop-d1abcd-odoo-b', 8069)) });
    await waiting.service.syncExposedApps();
    expect(named(waiting.cluster.web)).toMatchObject({
      metadata: { labels: { 'app.kubernetes.io/managed-by': 'Helm' }, annotations: { 'meta.helm.sh/release-name': 'shop-d1abcd', 'meta.helm.sh/release-namespace': 'shop-d1abcd' } },
      data: { service: 'shop-d1abcd-live', port: '8069', 'preview-service': 'shop-d1abcd-odoo-b' },
    });
    expect(waiting.routes()).toEqual({
      'shop-d1abcd/exposed': { hosts: ['shop.localhost'], to: '/ shop-d1abcd-live:8069' },
      'shop-d1abcd/exposed-preview': { hosts: ['shop-preview.localhost'], to: '/ shop-d1abcd-odoo-b:8069' },
    });
    const none = await setUp([app({ appType: 'odoo-project', ...exposedBefore })], { web: '', before: byHelm() });
    await none.service.syncExposedApps();
    expect(named(none.cluster.web).data['preview-service']).toBe('shop-d1abcd-preview');
  });
});

describe('an app that keeps the addresses it answers at itself', () => {
  const exposedBefore = { strategy: 'native' as const, isExposedLocally: true, localExposureUrl: 'http://shop.localhost:8000' };

  it('is told its address before the edge sends people there by it: Nextcloud every time, WordPress once, from the address apps had before', async () => {
    const cloud = await setUp([app({ appType: 'nextcloud', strategy: 'native' })], { web: JSON.stringify({ data: { service: 'nextcloud', port: '80' } }) });
    await cloud.service.exposeLocal('d1abcdef');
    expect(cloud.order).toEqual(['apply exposed', 'tell deployment/nextcloud shop.localhost', 'reload']);

    const blog = await setUp([app({ appType: 'wordpress', ...exposedBefore })], { web: '', before: byTerraform });
    await blog.service.syncExposedApps();
    await blog.service.syncExposedApps();
    expect(blog.order).toEqual(['apply exposed', 'tell deployment/wordpress shop-d1abcd.apps.local http://shop.localhost:8000', 'name the web Service', 'reload','apply exposed', 'reload']);
  });

  it('keeps answering as it did, saying why, when an upgraded Koala cannot tell it', async () => {
    const said: string[] = [];
    const { service, sites, site, routes, cluster } = await setUp([app({ appType: 'wordpress', ...exposedBefore })], { web: '', before: byTerraform, deaf: 'Error establishing a database connection', onNotPlaced: async (dep, why) => { said.push(`${dep.name}: ${why}`); } });
    writeFileSync(join(sites, 'shop-d1abcd.local.caddy'), 'as it was');
    const why = 'Shop: Shop could not be told it answers at http://shop.localhost:8000 now: Error establishing a database connection';
    await expect(service.syncExposedApps()).rejects.toThrow(why);
    expect(said).toEqual([why]);
    expect(site('shop-d1abcd.local.caddy')).toBe('as it was');
    expect(routes()).toEqual({ 'shop-d1abcd/exposed': { hosts: ['shop.localhost'], to: '/ wordpress:80' } });
    expect(cluster.web).toBe('');
  });
});

describe('an app applied again while it has an address', () => {
  it('is routed to the Service it names now, touching nothing else recorded about it', async () => {
    const { service, routes, cluster, store, stored, access, edge } = await setUp([app({ ownerId: 'bo' })]);
    await service.exposeLocal('d1abcdef');
    cluster.web = JSON.stringify({ data: { service: 'shop-next', port: '8080' } });
    const kubectl = access.kubectl.getMockImplementation()!;
    access.kubectl.mockImplementation(async (target, args) => {
      await store.saveDeploymentInfo({ id: 'd1abcdef', gitappImageTag: 'reg/shop:two' });
      return kubectl(target, args);
    });
    await service.placeAgain('d1abcdef');
    expect(routes()).toEqual({ 'shop-d1abcd/exposed': { hosts: ['shop.localhost'], to: '/ shop-next:8080' } });
    expect(edge?.reloads).toBe(2);
    expect(await stored()).toMatchObject({ gitappImageTag: 'reg/shop:two', localExposureUrl: 'http://shop.localhost:8000' });
  });

  it('is said to its owner, with why, when it cannot be placed again, and keeps answering as it did', async () => {
    const said: string[] = [];
    const { service, site, cluster } = await setUp([app({ ownerId: 'bo' })], { onNotPlaced: async (dep, why) => { said.push(`${dep.name}: ${why}`); } });
    await service.exposeLocal('d1abcdef');
    const before = site('shop-d1abcd.local.caddy');
    cluster.web = '';
    await service.placeAgain('d1abcdef');
    expect(said).toEqual([expect.stringMatching(/^Shop: Shop has no web page to give an address/)]);
    expect(site('shop-d1abcd.local.caddy')).toBe(before);
  });

  it('is left alone when it has no address, or was removed meanwhile', async () => {
    const { service, order, access } = await setUp([app()]);
    await service.placeAgain('d1abcdef');
    await service.placeAgain('gone');
    expect(order).toEqual([]);
    expect(access.reach).not.toHaveBeenCalled();
  });
});

describe('exposing an app publicly, at an address root routes to the edge', () => {
  it('refuses without a domain of the instance\'s own, saying it can still be exposed on this computer', async () => {
    const { service, files } = await setUp([app()]);
    await expect(service.exposePublic('d1abcdef')).rejects.toThrow('It can still be exposed on this computer');
    expect(files()).toEqual([]);
  });

  it('gives an app a flat address under the instance\'s name, free among its other apps, over plain http to the edge', async () => {
    domain = 'koala.dev';
    const taken = app({ id: 'other', name: 'shop!', publicHostname: 'shop-luno.koala.dev' });
    const { service, site, edge } = await setUp([app(), taken]);
    expect(await service.exposePublic('d1abcdef')).toMatchObject({ publicHostname: 'shop-2-luno.koala.dev', publicExposureUrl: 'https://shop-2-luno.koala.dev' });
    expect(site('shop-d1abcd.public.caddy')).toMatch(/^http:\/\/shop-2-luno\.koala\.dev \{/);
    expect(site('shop-d1abcd.public.caddy')).toContain('header_up X-Forwarded-Proto https');
    expect(edge?.reloads).toBe(1);
  });

  it('shows the nested address once root says it is ready, the flat one still answering', async () => {
    domain = 'koala.dev';
    const { service, site, routes } = await setUp([app({ publicHostname: 'shop-luno.koala.dev' })], { edge: { nestedReady: () => true } });
    expect(await service.exposePublic('d1abcdef')).toMatchObject({ publicHostname: 'shop-luno.koala.dev', publicExposureUrl: 'https://shop.luno.koala.dev' });
    expect(site('shop-d1abcd.public.caddy')).toMatch(/^http:\/\/shop-luno\.koala\.dev, http:\/\/shop\.luno\.koala\.dev \{/);
    expect(routes()['shop-d1abcd/exposed']?.hosts).toEqual(['shop-luno.koala.dev', 'shop.luno.koala.dev']);
  });

  it('addresses a shared project\'s app under its group, never nested, and moves it back once the project is taken back', async () => {
    domain = 'koala.dev';
    const groups = new Map([['p1', 'acme']]);
    const { service, stored } = await setUp([app({ gitappProjectId: 'p1', isExposedPublicly: true, publicHostname: 'shop-luno.koala.dev' })], { edge: { nestedReady: () => true }, groups });
    await service.syncExposedApps();
    expect(await stored()).toMatchObject({ publicHostname: 'shop-acme.koala.dev', publicExposureUrl: 'https://shop-acme.koala.dev' });
    groups.clear();
    await service.syncExposedApps();
    expect(await stored()).toMatchObject({ publicHostname: 'shop-luno.koala.dev', publicExposureUrl: 'https://shop.luno.koala.dev' });
  });
  it('says on the app that sign-in failed, and why, when this Koala cannot sign anyone in to an app that signs in through root', async () => {
    const { service, stored } = await setUp([app({ appType: 'odoo', ownerId: 'bo' })]);
    await service.exposeLocal('d1abcdef');
    expect(await stored()).toMatchObject({ signInStatus: 'failed', signInReason: 'this Koala holds no client of root, so it cannot sign anyone in to an app' });
  });

  it('defaults both local and public exposure to private with forward_auth, toggles cleanly, and syncs OIDC sign-in', async () => {
    domain = 'koala.dev';
    const synced: string[] = [];
    const configSynced: string[] = [];
    const { service, site, edge } = await setUp([app({ appType: 'odoo-project', ownerId: 'bo' })], {
      signIn: { syncHosts: async (id) => { synced.push(id); return { synced: true, needsConfigSync: true }; } },
      onSignInChanged: async (id) => { configSynced.push(id); },
    });
    const localExposed = await service.exposeLocal('d1abcdef');
    expect(localExposed.publicAccess).toBe('private');
    expect(site('shop-d1abcd.local.caddy')).toContain('forward_auth 127.0.0.1:3001');
    expect(site('shop-d1abcd-preview.local.caddy')).toContain('forward_auth 127.0.0.1:3001');

    const exposed = await service.exposePublic('d1abcdef');
    expect(exposed.publicAccess).toBe('private');
    expect(site('shop-d1abcd.public.caddy')).toContain('forward_auth 127.0.0.1:3001');
    expect(site('shop-d1abcd-preview.public.caddy')).toContain('forward_auth 127.0.0.1:3001');
    expect(synced).toEqual(['d1abcdef', 'd1abcdef']);
    expect(configSynced).toEqual(['d1abcdef', 'd1abcdef']);

    const opened = await service.setPublicAccess('d1abcdef', 'public');
    expect(opened.publicAccess).toBe('public');
    expect(site('shop-d1abcd.public.caddy')).not.toContain('forward_auth');
    expect(site('shop-d1abcd.local.caddy')).not.toContain('forward_auth');
    expect(site('shop-d1abcd.public.caddy')).toContain('request_header -X-Koala-*');
    expect(site('shop-d1abcd-preview.public.caddy')).not.toContain('forward_auth');
    expect(edge?.reloads).toBe(3);

    const locked = await service.setPublicAccess('d1abcdef', 'private');
    expect(locked.publicAccess).toBe('private');
    expect(site('shop-d1abcd.public.caddy')).toContain('forward_auth 127.0.0.1:3001');
    expect(site('shop-d1abcd.local.caddy')).toContain('forward_auth 127.0.0.1:3001');
    expect(edge?.reloads).toBe(4);
  });
});

describe('an app with no OpenID Connect that Koala makes accounts in', () => {
  const music = (over: Partial<DeploymentMetadata> = {}) => app({ appType: ACCOUNT_APP, ownerId: 'bo', name: 'Music', namespace: 'music-d1abcd', ...over });

  it('takes people back through Koala from its own address, whether everyone may open it or not', async () => {
    domain = 'luno.koala.dev';
    const { service, site, store } = await setUp([music()]);
    await saveAccountApp({ infrastructure: store });
    await service.exposePublic('d1abcdef');
    expect(site('music-d1abcd.public.caddy')).toContain('handle /.koala/auth/start');
    await service.setPublicAccess('d1abcdef', 'public');
    expect(site('music-d1abcd.public.caddy')).toContain('handle /.koala/auth/start');
    expect(site('music-d1abcd.public.caddy')).not.toContain('forward_auth');
  });

  it('has its sign-in set up again as any app Koala sets sign-in up in, and says so where this Koala cannot', async () => {
    const synced: string[] = [];
    const { service, store } = await setUp([music()], {
      signIn: { syncHosts: async (id) => { synced.push(id); return { synced: true, needsConfigSync: false }; } },
      onSignInChanged: async (id) => { synced.push(`set up ${id}`); },
    });
    await saveAccountApp({ infrastructure: store });
    expect(await service.signInAgain('d1abcdef')).toMatchObject({ signInStatus: 'running' });
    expect(synced).toEqual(['d1abcdef', 'set up d1abcdef']);

    const none = await setUp([music()]);
    await saveAccountApp({ infrastructure: none.store });
    await none.service.exposeLocal('d1abcdef');
    expect(await none.stored()).toMatchObject({ signInStatus: 'failed', signInReason: 'this Koala holds no client of root, so it cannot sign anyone in to an app' });
  });
});

describe('the path an app\'s link opens at', () => {
  it('keeps the path the person sets, starting it with a slash, and tells their other pages', async () => {
    const told: string[] = [];
    const { service, stored } = await setUp([app({ ownerId: 'bo' })], { told });
    expect(await service.updateExposurePath('d1abcdef', ' admin ')).toMatchObject({ exposurePath: '/admin' });
    expect((await stored()).exposurePath).toBe('/admin');
    expect(await service.updateExposurePath('d1abcdef', '/web/login')).toMatchObject({ exposurePath: '/web/login' });
    expect(await service.updateExposurePath('d1abcdef', '  ')).toMatchObject({ exposurePath: '' });
    expect(told).toEqual(['user:bo deployment-updated', 'user:bo deployment-updated', 'user:bo deployment-updated']);
  });
});

describe('an Odoo project\'s preview', () => {
  const odoo = () => app({ appType: 'odoo-project' });

  it('is served beside the app, on this computer and publicly, and taken away with it', async () => {
    domain = 'koala.dev';
    const { service, files, site, routes } = await setUp([odoo()]);
    expect(await service.exposeLocal('d1abcdef')).toMatchObject({ localExposureUrl: 'http://shop.localhost:8000', previewLocalUrl: 'http://shop-preview.localhost:8000' });
    expect(site('shop-d1abcd-preview.local.caddy')).not.toContain('header_up Host');
    expect(await service.exposePublic('d1abcdef')).toMatchObject({ previewPublicUrl: 'https://shop-preview-luno.koala.dev' });
    expect(files()).toEqual(['shop-d1abcd-preview.local.caddy', 'shop-d1abcd-preview.public.caddy', 'shop-d1abcd.local.caddy', 'shop-d1abcd.public.caddy']);
    expect(routes()).toEqual({
      'shop-d1abcd/exposed': { hosts: ['shop.localhost', 'shop-luno.koala.dev'], to: '/ shop-live:8069' },
      'shop-d1abcd/exposed-preview': { hosts: ['shop-preview.localhost', 'shop-preview-luno.koala.dev'], to: '/ shop-preview:8069' },
    });
    await service.unexposeLocal('d1abcdef');
    expect((await service.unexposePublic('d1abcdef')).previewPublicUrl).toBeUndefined();
    expect(files()).toEqual([]);
    expect(routes()).toEqual({});
  });

  it('refuses an Odoo project whose chart names no preview Service, writing nothing', async () => {
    const { service, files, routes } = await setUp([odoo()], { web: JSON.stringify({ data: { service: 'shop-live', port: '8069' } }) });
    await expect(service.exposeLocal('d1abcdef')).rejects.toThrow('Shop names no preview Service in its koala-web, so its preview could not be given an address');
    expect(files()).toEqual([]);
    expect(routes()).toEqual({});
  });

  it('is nothing for an app that is not an Odoo project', async () => {
    const { service, files, routes } = await setUp([app()]);
    expect((await service.exposeLocal('d1abcdef')).previewLocalUrl).toBeUndefined();
    expect(files()).toEqual(['shop-d1abcd.local.caddy']);
    expect(Object.keys(routes())).toEqual(['shop-d1abcd/exposed']);
  });
});

describe('publishing every exposed app again, as the backend starts', () => {
  it('writes each exposed app\'s sites, removes every other site, and reloads the edge once', async () => {
    const { service, files, sites, edge, routes } = await setUp([app({ isExposedLocally: true, localExposureUrl: 'http://tabbyapi-production.localhost:8000' }), app({ id: 'quiet', name: 'quiet', namespace: 'quiet-0' })]);
    writeFileSync(join(sites, 'gone-123456.local.caddy'), 'old');
    writeFileSync(join(sites, 'shop-d1abcd.caddy'), 'from before local and public had files of their own');
    await service.syncExposedApps();
    expect(files()).toEqual(['shop-d1abcd.local.caddy']);
    expect(routes()).toEqual({ 'shop-d1abcd/exposed': { hosts: ['tabbyapi-production.localhost'], to: '/ shop-live:8069' } });
    expect(edge?.reloads).toBe(1);
  });

  it('keeps the site of an app whose cluster cannot be read as it was, and says which', async () => {
    const { service, files, sites } = await setUp([app({ clusterId: 'machine-off', isExposedLocally: true, localExposureUrl: 'http://shop.localhost:8000' })]);
    writeFileSync(join(sites, 'shop-d1abcd.local.caddy'), 'as it was');
    await expect(service.syncExposedApps()).rejects.toThrow('Shop: machine-off is stopped until something runs on it');
    expect(files()).toEqual(['shop-d1abcd.local.caddy']);
  });

  it('says which apps answer nowhere on a Koala with no edge, and is quiet when none is exposed', async () => {
    await expect((await setUp([app({ isExposedLocally: true })], { edge: 'none' })).service.syncExposedApps()).rejects.toThrow('answer nowhere: Shop');
    await expect((await setUp([app()], { edge: 'none' })).service.syncExposedApps()).resolves.toBeUndefined();
  });

  it('reloads an edge that has made no sites folder yet with nothing to remove, and stops on a sites folder it cannot read', async () => {
    const missing = await setUp([app()], { edge: { sites: join(tmpdir(), `koala-edge-never-made-${Math.random().toString(36).slice(2, 8)}`) } });
    await missing.service.syncExposedApps();
    expect(missing.edge?.reloads).toBe(1);

    const notAFolder = join(mkdtempSync(join(tmpdir(), 'koala-edge-file-')), 'sites');
    writeFileSync(notAFolder, 'a file where the sites folder should be');
    const unreadable = await setUp([app()], { edge: { sites: notAFolder } });
    await expect(unreadable.service.syncExposedApps()).rejects.toThrow(/ENOTDIR/);
    expect(unreadable.edge?.reloads).toBe(0);
  });

  it('says the edge refused its sites when it did', async () => {
    const { service } = await setUp([app()], { edge: { reload: async () => { throw new Error('the edge refused its config (400): adapting'); } } });
    await expect(service.exposeLocal('d1abcdef')).rejects.toThrow('The edge did not take its new sites: the edge refused its config (400): adapting');
  });
});
