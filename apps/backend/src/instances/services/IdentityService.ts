import { apiPath } from '@koala/engine-core/url-path';
import type { Database, RoleConfig } from '../../platform/index.js';
import type { KoalaStanding } from '../../accounts/index.js';
import { publicKeyPem } from '../lib/identity-token.js';
import { inService, type InstanceRecord } from '../lib/instances.js';
import { signInWaitingFor, START_PATH } from '../lib/oidc.js';

type Store = Pick<Database, 'instances' | 'accounts'>;

export type GoTo = { url: string } | { waiting: string };

export const projectPath = (projectId: string): string => apiPath`/projects/${projectId}`;

export type RootPage = 'remove-account' | 'projects-on' | 'account';

export class IdentityService {
  constructor(
    private readonly role: RoleConfig,
    private readonly store: Store,
  ) {}

  publicKeys(): { kid: string; publicKey: string }[] {
    return this.role.signing ? [{ kid: this.role.signing.kid, publicKey: publicKeyPem(this.role.signing.publicKey) }] : [];
  }

  async instanceOf(ownerId: string): Promise<InstanceRecord | undefined> {
    return (await this.store.instances.getInstances(ownerId)).find((instance) => instance.url && inService(instance));
  }

  private async holding(personId: string, projectId: string): Promise<InstanceRecord | undefined> {
    const share = (await this.store.accounts.shares({ personId })).find((held) => held.to.kind === 'project' && held.to.id === projectId);
    if (!share) return undefined;
    return (await this.store.instances.getInstances()).find((instance) => instance.id === share.instanceId && instance.url && inService(instance));
  }

  async goUrl(user: { id: string; email: string }, projectId?: string | undefined): Promise<GoTo | undefined> {
    if (!this.role.signing) return undefined;
    const instance = projectId ? await this.holding(user.id, projectId) : await this.instanceOf(user.id);
    if (!instance) return undefined;
    const waiting = signInWaitingFor(instance);
    if (waiting) return { waiting };
    const start = `${instance.url.replace(/\/+$/, '')}${START_PATH}`;
    return { url: projectId ? `${start}?${new URLSearchParams({ next: projectPath(projectId) }).toString()}` : start };
  }

  async standingOf(instanceId: string): Promise<KoalaStanding> {
    const instance = (await this.store.instances.getInstances()).find((held) => held.id === instanceId);
    if (!instance?.url || !inService(instance) || signInWaitingFor(instance)) return { open: false };
    const reach = (await this.store.instances.getWatch(instanceId))?.reach;
    const koalaAddress = instance.url;
    if (reach && !reach.reachable) return { open: false, koalaAddress, ...(reach.unreachableSince ? { offlineSince: reach.unreachableSince } : {}) };
    return { open: true, koalaAddress };
  }

  rootPageUrl(page: RootPage): string | undefined {
    return this.role.instance ? `${this.role.instance.rootUrl}/#/${page}` : undefined;
  }
}
