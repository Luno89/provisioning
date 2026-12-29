import fs from 'fs/promises';
import path from 'path';
import type { Server as SocketServer } from 'socket.io';
import { BaseService, listAt, numberAt, textAt, type ClusterMetadata, type Database, type DeploymentMetadata } from '../../platform/index.js';
import { ODOO_PROJECT_APP } from '../../releases/index.js';
import {
  addressScope, appLabel, appSignInSpecOf, edgeSite, flatHost, freeLabel, inScope, labelOfFlat, labelOfLocal, localHost, nestedHost, offersNested,
  type AddressScope, type AppSignIn,
} from '../../instances/index.js';
import { namespaceOf } from '../lib/app-namespace.js';
import type { Reach } from '../lib/cluster-places.js';
import { assertUpstreamTarget } from '../lib/upstream-target.js';
import { nextcloudBeforeRoot } from '../lib/nextcloud-before-root.js';
import { EXPOSED, EXPOSED_PREVIEW, ROUTE_BEFORE, WEB_MARKER, exposedIngress, markerFromRouteBefore, webServiceOf, type WebService } from '../lib/exposed-ingress.js';
import { nextcloudTrusts, wordpressMoved } from '../lib/told-address.js';
import { koalaSetsUp } from '../lib/sign-in-spec.js';
import { tellDeploymentChanged } from './deployment-told.js';
import { ClusterUnreachable, type ClusterAccess } from './ClusterAccess.js';

export interface InstanceEdge {
  name: string | undefined;
  localPort: number | undefined;
  sites: string;
  nestedReady(): boolean;
  reload(): Promise<void>;
  endLive(): Promise<void>;
}

export interface AppAddressing {
  edge?: InstanceEdge | undefined;
  groupOf?: ((dep: DeploymentMetadata) => Promise<string | undefined>) | undefined;
  domain?: (() => string | undefined) | undefined;
  authBackend?: string | undefined;
  signIn?: (() => Pick<AppSignIn, 'syncHosts'> | undefined) | undefined;
  onSignInChanged?: ((deploymentId: string, why: 'changed' | 'asked') => Promise<void>) | undefined;
  onNotPlaced?: ((dep: DeploymentMetadata, why: string) => Promise<void>) | undefined;
}

export const NO_SIGN_IN_HERE = 'this Koala holds no client of root, so it cannot sign anyone in to an app';

export const PLACED_AT_NEXT_START = 'an app that cannot be placed again is said to its owner, so only Koala\'s own database being away ends here, and every exposed app is placed again when Koala starts';

export interface AppExposureDb {
  infrastructure: Pick<Database['infrastructure'], 'getDeployments' | 'saveDeployment' | 'saveDeploymentInfo' | 'getAppSpecs'>;
}

export interface ExposureClusters {
  access: Pick<ClusterAccess, 'reach' | 'kubectl' | 'apply'>;
  getByIdUnscoped(id: string): Promise<ClusterMetadata | undefined>;
}

interface Upstream { namespace: string; backendTarget: string; reach: Reach; web: WebService; unnamed?: string | undefined }

type SiteKind = 'local' | 'public';
interface Site { of: 'app' | 'preview'; kind: SiteKind; hosts: string[] }

const hostsOf = (sites: readonly Site[], of: Site['of']): string[] =>
  sites.filter((site) => site.of === of).flatMap((site) => site.hosts.map((host) => host.replace(/:\d+$/, '')));

const NO_EDGE = 'Apps are exposed through an instance\'s edge, the Caddy beside its backend, and this Koala has none.';
const NO_LOCAL_PORT = 'This instance runs on Koala\'s servers, so there is no computer of yours for an app to answer on; expose it publicly instead.';
const NO_DOMAIN = 'This instance has no domain of its own, so an app cannot have a public address here. It can still be exposed on this computer.';
const isMissingFile = (err: unknown): boolean => textAt(err, 'code') === 'ENOENT';
const hasPreview = (dep: Pick<DeploymentMetadata, 'appType'>): boolean => dep.appType === ODOO_PROJECT_APP;

const EXPOSURE_FIELDS = [
  'isExposed', 'isExposedLocally', 'isExposedPublicly', 'publicAccess', 'publicHostname',
  'localExposureUrl', 'previewLocalUrl', 'publicExposureUrl', 'previewPublicUrl', 'exposureUrl',
] as const satisfies readonly (keyof DeploymentMetadata)[];

export class AppExposureService extends BaseService<AppExposureDb> {
  private readonly turns = new Map<string, Promise<unknown>>();
  private readonly edge: InstanceEdge | undefined;
  private readonly groupOf: (dep: DeploymentMetadata) => Promise<string | undefined>;
  private readonly ingressDomain: () => string | undefined;
  private readonly authBackend: string | undefined;
  private readonly signIn: () => Pick<AppSignIn, 'syncHosts'> | undefined;
  private readonly onSignInChanged: AppAddressing['onSignInChanged'];
  private readonly onNotPlaced: AppAddressing['onNotPlaced'];

  constructor(db: AppExposureDb, private readonly clusters: ExposureClusters, private readonly io?: SocketServer, addressing: AppAddressing = {}) {
    super(db);
    this.edge = addressing.edge;
    this.groupOf = addressing.groupOf ?? (async () => undefined);
    this.ingressDomain = addressing.domain ?? (() => undefined);
    this.authBackend = addressing.authBackend;
    this.signIn = addressing.signIn ?? (() => undefined);
    this.onSignInChanged = addressing.onSignInChanged;
    this.onNotPlaced = addressing.onNotPlaced;
  }

  private theEdge(): InstanceEdge {
    if (!this.edge) throw new Error(NO_EDGE);
    return this.edge;
  }

  private async deployment(id: string): Promise<DeploymentMetadata> {
    const dep = (await this.db.infrastructure.getDeployments()).find((d) => d.id === id);
    if (!dep) throw new Error('Deployment not found');
    return dep;
  }

  private async traefikOn(reach: Reach): Promise<{ namespace: string; spec: unknown }> {
    for (const namespace of ['traefik', 'kube-system']) {
      const found = await this.clusters.access.kubectl(reach, ['get', 'svc', 'traefik', '-n', namespace, '--ignore-not-found', '-o', 'json']);
      if (found.trim()) return { namespace, spec: JSON.parse(found) as unknown };
    }
    throw new Error(`${reach.clusterId} has no Traefik (looked in the traefik and kube-system namespaces), so its apps cannot be reached.`);
  }

  private async webOf(dep: DeploymentMetadata, reach: Reach): Promise<{ web: WebService; unnamed?: string | undefined }> {
    const namespace = namespaceOf(dep);
    const read = (kind: string, name: string) => this.clusters.access.kubectl(reach, ['get', kind, name, '-n', namespace, '--ignore-not-found', '-o', 'json']);
    const named = webServiceOf(await read('configmap', WEB_MARKER));
    const unnamed = named ? undefined : markerFromRouteBefore(await read('ingress', ROUTE_BEFORE), namespace, hasPreview(dep));
    const web = named ?? webServiceOf(unnamed ?? '');
    if (!web) throw new Error(`${dep.name} has no web page to give an address: nothing in its namespace ${namespace} names a web Service. An app that is still being deployed can be exposed once it runs.`);
    if (hasPreview(dep) && !web.preview) throw new Error(`${dep.name} names no preview Service in its ${WEB_MARKER}, so its preview could not be given an address`);
    return { web, unnamed };
  }

  private async tell(dep: DeploymentMetadata, reach: Reach, args: string[] | undefined, address: string): Promise<void> {
    if (!args) return;
    try {
      await this.clusters.access.kubectl(reach, args);
    } catch (err) {
      throw new Error(`${dep.name} could not be told it answers at ${address} now: ${(err as Error).message}`, { cause: err });
    }
  }

  private async nameItsWeb(dep: DeploymentMetadata, { namespace, reach, unnamed }: Upstream): Promise<void> {
    if (!unnamed) return;
    const address = dep.publicExposureUrl ?? dep.localExposureUrl;
    if (address) await this.tell(dep, reach, wordpressMoved({ ...dep, namespace }, address), address);
    await this.clusters.access.apply(reach, unnamed);
    console.log(`[edge] ${dep.id} was deployed before apps named their web Service, so ${WEB_MARKER} was written from the route it was deployed with`);
  }

  private async upstream(dep: DeploymentMetadata): Promise<Upstream> {
    const namespace = namespaceOf(dep);
    const reach = await this.clusters.access.reach(dep.clusterId);
    if (reach.kind === 'root') throw new Error(`${dep.clusterId} is root's own cluster, which runs no one's apps.`);
    const named = await this.webOf(dep, reach);
    const traefik = await this.traefikOn(reach);
    const ports = listAt(traefik.spec, 'spec', 'ports');
    const webPort = ports.find((p) => textAt(p, 'name') === 'web') ?? ports[0];
    if (reach.kind === 'koala') {
      const port = numberAt(webPort, 'port') || 80;
      return { namespace, ...named, reach, backendTarget: assertUpstreamTarget(`traefik.${traefik.namespace}.svc.cluster.local:${port}`, namespace) };
    }
    const cluster = await this.clusters.getByIdUnscoped(dep.clusterId);
    if (!cluster?.meshIp) throw new Error(`${dep.clusterId} has no mesh address, so this instance's edge cannot reach its apps.`);
    const nodePort = numberAt(webPort, 'nodePort');
    if (!nodePort) throw new Error(`Traefik on ${dep.clusterId} has no node port, so this instance's edge cannot reach its apps.`);
    return { namespace, ...named, reach, backendTarget: assertUpstreamTarget(`${cluster.meshIp}:${nodePort}`, namespace) };
  }

  private previewKeyOf(dep: DeploymentMetadata): string {
    return `${namespaceOf(dep)}-preview`;
  }

  private keysOf(dep: DeploymentMetadata): string[] {
    return [namespaceOf(dep), ...(hasPreview(dep) ? [this.previewKeyOf(dep)] : [])];
  }

  private previewPublicHostname(dep: DeploymentMetadata, domain: string, publicHostname: string, scope: AddressScope): string {
    const label = labelOfFlat(publicHostname, scope.name, domain);
    if (!label) throw new Error(`${dep.name}'s address ${publicHostname} is not under ${scope.name}.${domain}`);
    return flatHost(`${label}-preview`, scope.name, domain);
  }

  private syncDerivedFields(dep: DeploymentMetadata): void {
    dep.isExposed = !!(dep.isExposedLocally || dep.isExposedPublicly);
    if (dep.publicExposureUrl) dep.exposureUrl = dep.publicExposureUrl;
    else if (dep.localExposureUrl) dep.exposureUrl = dep.localExposureUrl;
    else delete dep.exposureUrl;
  }

  private sitePath(key: string, kind: SiteKind): string {
    return path.join(this.theEdge().sites, `${key}.${kind}.caddy`);
  }

  private async writeSite(key: string, kind: SiteKind, content: string): Promise<void> {
    const file = this.sitePath(key, kind);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  private async removeSite(key: string, kind: SiteKind): Promise<void> {
    try {
      await fs.unlink(this.sitePath(key, kind));
    } catch (err) {
      if (!isMissingFile(err)) throw err;
    }
  }

  private async reload(): Promise<void> {
    try {
      await this.theEdge().reload();
    } catch (err) {
      throw new Error(`The edge did not take its new sites: ${(err as Error).message}`);
    }
  }

  private domain(): string {
    const domain = this.ingressDomain();
    if (!domain || !this.theEdge().name) throw new Error(NO_DOMAIN);
    return domain;
  }

  private localPort(): number {
    const port = this.theEdge().localPort;
    if (!port) throw new Error(NO_LOCAL_PORT);
    return port;
  }

  private async scopeOf(dep: DeploymentMetadata): Promise<AddressScope> {
    const instance = this.theEdge().name;
    if (!instance) throw new Error(NO_DOMAIN);
    return addressScope({ group: await this.groupOf(dep), instance });
  }

  private async hostnameFor(dep: DeploymentMetadata, domain: string, scope: AddressScope): Promise<string> {
    if (dep.publicHostname && inScope(dep.publicHostname, scope, domain)) return dep.publicHostname;
    const taken = new Set((await this.db.infrastructure.getDeployments())
      .filter((other) => other.id !== dep.id && other.publicHostname)
      .map((other) => labelOfFlat(other.publicHostname!, scope.name, domain))
      .filter((label): label is string => Boolean(label)));
    return flatHost(freeLabel(appLabel(dep.name), scope.name, taken), scope.name, domain);
  }

  private async localLabelFor(dep: DeploymentMetadata, port: number): Promise<string> {
    const kept = labelOfLocal(dep.localExposureUrl, port);
    if (kept) return kept;
    const taken = new Set((await this.db.infrastructure.getDeployments())
      .filter((other) => other.id !== dep.id && other.isExposedLocally)
      .flatMap((other) => {
        const label = labelOfLocal(other.localExposureUrl, port);
        return label ? [label, `${label}-preview`] : [];
      }));
    return freeLabel(appLabel(dep.name), '', taken);
  }

  private publicHosts(flat: string, domain: string, scope: AddressScope): { hosts: string[]; shown: string } {
    const label = labelOfFlat(flat, scope.name, domain);
    if (!label || !offersNested(scope) || !this.theEdge().nestedReady()) return { hosts: [flat], shown: flat };
    const nested = nestedHost(label, scope.name, domain);
    return { hosts: [flat, nested], shown: nested };
  }

  private async localSites(dep: DeploymentMetadata): Promise<Site[]> {
    const port = this.localPort();
    const label = await this.localLabelFor(dep, port);
    dep.localExposureUrl = `http://${localHost(label, port)}`;
    const app: Site = { of: 'app', kind: 'local', hosts: [localHost(label, port)] };
    if (!hasPreview(dep)) return [app];
    const previewHost = localHost(`${label}-preview`, port);
    dep.previewLocalUrl = `http://${previewHost}`;
    return [app, { of: 'preview', kind: 'local', hosts: [previewHost] }];
  }

  private async publicSites(dep: DeploymentMetadata): Promise<Site[]> {
    const domain = this.domain();
    const scope = await this.scopeOf(dep);
    const publicHostname = await this.hostnameFor(dep, domain, scope);
    const { hosts, shown } = this.publicHosts(publicHostname, domain, scope);
    dep.publicHostname = publicHostname;
    dep.publicExposureUrl = `https://${shown}`;
    const app: Site = { of: 'app', kind: 'public', hosts };
    if (!hasPreview(dep)) return [app];
    const preview = this.publicHosts(this.previewPublicHostname(dep, domain, publicHostname, scope), domain, scope);
    dep.previewPublicUrl = `https://${preview.shown}`;
    return [app, { of: 'preview', kind: 'public', hosts: preview.hosts }];
  }

  private async sitesOf(dep: DeploymentMetadata): Promise<Site[]> {
    return [...(dep.isExposedLocally ? await this.localSites(dep) : []), ...(dep.isExposedPublicly ? await this.publicSites(dep) : [])];
  }

  private async route(up: Pick<Upstream, 'namespace' | 'reach' | 'web'>, sites: readonly Site[]): Promise<void> {
    await this.clusters.access.apply(up.reach, exposedIngress(up.namespace, EXPOSED, hostsOf(sites, 'app'), up.web.service, up.web.port));
    const preview = hostsOf(sites, 'preview');
    if (preview.length && up.web.preview) await this.clusters.access.apply(up.reach, exposedIngress(up.namespace, EXPOSED_PREVIEW, preview, up.web.preview, up.web.port));
  }

  private async place(dep: DeploymentMetadata, up: Upstream): Promise<void> {
    const access: 'private' | 'public' = dep.publicAccess === 'public' ? 'public' : 'private';
    dep.publicAccess = access;
    const sites = await this.sitesOf(dep);
    const hosts = hostsOf(sites, 'app');
    await this.route(up, sites);
    await this.tell(dep, up.reach, nextcloudTrusts({ ...dep, namespace: up.namespace }, hosts), hosts.join(', '));
    await this.nameItsWeb(dep, up);
    const signsIn = (await appSignInSpecOf(this.db, dep.appType))?.method === 'account';
    for (const site of sites) {
      const key = site.of === 'app' ? up.namespace : this.previewKeyOf(dep);
      await this.writeSite(key, site.kind, edgeSite(site.hosts, up.backendTarget, site.kind === 'local' ? 'http' : 'https', { auth: access, authBackend: this.authBackend, signsIn }));
    }
  }

  private async leftAsItIs(dep: DeploymentMetadata): Promise<string | undefined> {
    const { access } = this.clusters;
    try {
      return await nextcloudBeforeRoot(async (args) => access.kubectl(await access.reach(dep.clusterId), args), { name: dep.name, namespace: namespaceOf(dep), appType: dep.appType });
    } catch (err) {
      if (err instanceof ClusterUnreachable) return undefined;
      throw err;
    }
  }

  private async routeOnlyWhatIsLeft(dep: DeploymentMetadata): Promise<void> {
    try {
      const reach = await this.clusters.access.reach(dep.clusterId);
      const namespace = namespaceOf(dep);
      const sites = await this.sitesOf(dep);
      if (sites.length) {
        await this.route({ namespace, reach, ...await this.webOf(dep, reach) }, sites);
        return;
      }
      for (const name of [EXPOSED, ...(hasPreview(dep) ? [EXPOSED_PREVIEW] : [])]) {
        await this.clusters.access.kubectl(reach, ['delete', 'ingress', name, '-n', namespace, '--ignore-not-found']);
      }
    } catch (err) {
      if (!(err instanceof ClusterUnreachable)) throw err;
      console.log(`[edge] ${dep.id} no longer answers at the address it had, though the route for it stays on ${dep.clusterId}, which could not be reached: ${err.message}`);
    }
  }

  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.turns.get(id) ?? Promise.resolve()).then(work, work);
    this.turns.set(id, mine);
    const done = () => { if (this.turns.get(id) === mine) this.turns.delete(id); };
    mine.then(done, done);
    return mine;
  }

  private async syncSignIn(dep: DeploymentMetadata): Promise<void> {
    const signIn = this.signIn();
    if (!signIn) {
      if (!koalaSetsUp(await appSignInSpecOf(this.db, dep.appType))) return;
      await this.db.infrastructure.saveDeploymentInfo({ id: dep.id, signInStatus: 'failed', signInReason: NO_SIGN_IN_HERE });
      return;
    }
    const refused = await this.leftAsItIs(dep);
    if (refused) {
      await this.db.infrastructure.saveDeploymentInfo({ id: dep.id, signInStatus: 'failed', signInReason: refused });
      tellDeploymentChanged(this.io, dep.ownerId);
      return;
    }
    const result = await signIn.syncHosts(dep.id);
    if (result.needsConfigSync && this.onSignInChanged) {
      await this.onSignInChanged(dep.id, 'changed');
    }
  }

  async signInAgain(id: string): Promise<DeploymentMetadata> {
    const dep = await this.deployment(id);
    if (!koalaSetsUp(await appSignInSpecOf(this.db, dep.appType))) {
      throw Object.assign(new Error(`Koala does not set sign-in up inside ${dep.appType ?? dep.name} itself, so there is nothing to set up again`), { status: 409 });
    }
    const signIn = this.signIn();
    if (!signIn) throw Object.assign(new Error(NO_SIGN_IN_HERE), { status: 503 });
    const following = this.onSignInChanged;
    if (!following) throw new Error('this Koala cannot start an app\'s sign-in setup before it has finished starting');
    const refused = await this.leftAsItIs(dep);
    if (refused) throw Object.assign(new Error(refused), { status: 409 });
    await this.db.infrastructure.saveDeploymentInfo({ id, signInStatus: 'running', signInReason: '' });
    tellDeploymentChanged(this.io, dep.ownerId);
    try {
      const result = await signIn.syncHosts(dep.id);
      if (result.synced) await following(dep.id, 'asked');
    } catch (err) {
      await this.db.infrastructure.saveDeploymentInfo({ id, signInStatus: 'failed', signInReason: (err as Error).message });
      tellDeploymentChanged(this.io, dep.ownerId);
      throw err;
    }
    return this.deployment(id);
  }

  private async saved(placed: DeploymentMetadata): Promise<DeploymentMetadata> {
    this.syncDerivedFields(placed);
    const now = await this.deployment(placed.id);
    const elsewhere = Object.fromEntries(Object.entries(now).filter(([field]) => !(EXPOSURE_FIELDS as readonly string[]).includes(field)));
    const exposure = Object.fromEntries(EXPOSURE_FIELDS.filter((field) => placed[field] !== undefined).map((field) => [field, placed[field]]));
    const dep = { ...elsewhere, ...exposure } as DeploymentMetadata;
    await this.db.infrastructure.saveDeployment(dep);
    tellDeploymentChanged(this.io, dep.ownerId);
    return dep;
  }

  private async expose(id: string, exposed: Pick<DeploymentMetadata, 'isExposedLocally' | 'isExposedPublicly'>): Promise<DeploymentMetadata> {
    const stored = await this.inTurn(id, async () => {
      const dep = Object.assign(await this.deployment(id), exposed);
      await this.place(dep, await this.upstream(dep));
      await this.reload();
      return this.saved(dep);
    });
    await this.syncSignIn(stored);
    return stored;
  }

  async exposeLocal(id: string): Promise<DeploymentMetadata> {
    this.localPort();
    return this.expose(id, { isExposedLocally: true });
  }

  async exposePublic(id: string): Promise<DeploymentMetadata> {
    this.domain();
    return this.expose(id, { isExposedPublicly: true });
  }

  async setPublicAccess(id: string, access: 'private' | 'public'): Promise<DeploymentMetadata> {
    return this.inTurn(id, async () => {
      const dep = await this.deployment(id);
      dep.publicAccess = access;
      if (dep.isExposedPublicly || dep.isExposedLocally) {
        await this.place(dep, await this.upstream(dep));
        await this.reload();
      }
      return this.saved(dep);
    });
  }

  async placeAgain(id: string): Promise<void> {
    await this.inTurn(id, async () => {
      const dep = (await this.db.infrastructure.getDeployments()).find((entry) => entry.id === id);
      if (!dep?.isExposedLocally && !dep?.isExposedPublicly) return;
      try {
        await this.place(dep, await this.upstream(dep));
        await this.reload();
        this.syncDerivedFields(dep);
        const { publicAccess, localExposureUrl, previewLocalUrl, publicHostname, publicExposureUrl, previewPublicUrl, exposureUrl } = dep;
        await this.db.infrastructure.saveDeploymentInfo({ id, publicAccess, localExposureUrl, previewLocalUrl, publicHostname, publicExposureUrl, previewPublicUrl, exposureUrl });
        tellDeploymentChanged(this.io, dep.ownerId);
      } catch (err) {
        if (!this.onNotPlaced) throw err;
        await this.onNotPlaced(dep, (err as Error).message);
      }
    });
  }

  private async unexpose(id: string, kind: SiteKind): Promise<DeploymentMetadata> {
    const stored = await this.inTurn(id, async () => {
      const dep = await this.deployment(id);
      for (const key of this.keysOf(dep)) await this.removeSite(key, kind);
      await this.reload();
      if (kind === 'local') {
        dep.isExposedLocally = false;
        delete dep.localExposureUrl;
        delete dep.previewLocalUrl;
      } else {
        dep.isExposedPublicly = false;
        delete dep.publicExposureUrl;
        delete dep.previewPublicUrl;
      }
      return this.saved(dep);
    });
    await this.syncSignIn(stored);
    await this.inTurn(id, async () => this.routeOnlyWhatIsLeft({ ...await this.deployment(id) }));
    return stored;
  }

  async unexposeLocal(id: string): Promise<DeploymentMetadata> {
    return this.unexpose(id, 'local');
  }

  async unexposePublic(id: string): Promise<DeploymentMetadata> {
    return this.unexpose(id, 'public');
  }

  async syncExposedApps(): Promise<void> {
    const exposed = (await this.db.infrastructure.getDeployments()).filter((d) => d.isExposedLocally || d.isExposedPublicly);
    if (!this.edge) {
      if (exposed.length) throw new Error(`${NO_EDGE} These apps are marked exposed and answer nowhere: ${exposed.map((d) => d.name).join(', ')}`);
      return;
    }
    const sites = this.edge.sites;
    const wanted = new Set<string>();
    const failed: string[] = [];
    for (const dep of exposed) {
      for (const key of this.keysOf(dep)) {
        if (dep.isExposedLocally) wanted.add(`${key}.local.caddy`);
        if (dep.isExposedPublicly) wanted.add(`${key}.public.caddy`);
      }
      try {
        const stored = await this.inTurn(dep.id, async () => {
          await this.place(dep, await this.upstream(dep));
          return this.saved(dep);
        });
        await this.syncSignIn(stored);
      } catch (err) {
        failed.push(`${dep.name}: ${(err as Error).message}`);
        if (!(err instanceof ClusterUnreachable)) await this.onNotPlaced?.(dep, (err as Error).message);
      }
    }
    const present = await fs.readdir(sites).catch((err: unknown) => {
      if (isMissingFile(err)) return [] as string[];
      throw err;
    });
    for (const file of present) {
      if (file.endsWith('.caddy') && !wanted.has(file)) await fs.unlink(path.join(sites, file));
    }
    await this.reload();
    if (failed.length) throw new Error(`The edge kept these apps' sites as they were, since they could not be placed again: ${failed.join('; ')}`);
  }

  async updateExposurePath(id: string, exposurePath: string): Promise<DeploymentMetadata> {
    const dep = await this.deployment(id);
    const trimmed = exposurePath.trim();
    dep.exposurePath = trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed;
    await this.db.infrastructure.saveDeployment(dep);
    tellDeploymentChanged(this.io, dep.ownerId);
    return dep;
  }
}
