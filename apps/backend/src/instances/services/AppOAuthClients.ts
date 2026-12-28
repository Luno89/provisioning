import { answerFailure, reportingFetch, temporaryStatus, thrownFor, type DependencyReporter } from '../../platform/index.js';
import { appResourceOf, OIDC_PATH, type AppLogoutWaiting, type AppOAuthClientView } from '../lib/oidc.js';
import { rootAnswer } from '../lib/root-answer.js';
import { apiPath } from '@koala/engine-core/url-path';
import type { EdgeRevocations } from './EdgeRevocations.js';

export interface AppOAuthClientsSettings {
  rootUrl: string;
  instanceId: string;
  token: () => Promise<string>;
  dependency?: DependencyReporter | undefined;
}

export interface CreatedAppOAuthClient extends AppOAuthClientView {
  clientSecret: string;
  issuer: string;
  tokenEndpoint: string;
}

export class AppOAuthClientError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface AppClientAbout {
  projectId?: string | undefined;
  backChannelPath?: string | undefined;
}

export type CreateAppOAuthClientInput =
  | { deploymentId: string; kind: 'app-api'; name: string }
  | ({ deploymentId: string; kind: 'app-sso'; name: string; appType: string; hosts: string[] } & AppClientAbout);

export class AppOAuthClients {
  private readonly send: typeof fetch;

  constructor(
    private readonly settings: AppOAuthClientsSettings,
    private readonly edge: Pick<EdgeRevocations, 'recordClientRevocation'>,
    fetchImpl: typeof fetch = globalThis.fetch,
  ) {
    this.send = settings.dependency ? reportingFetch(settings.dependency, 'root', fetchImpl) : fetchImpl;
  }

  private async headers(): Promise<Record<string, string>> {
    return {
      'content-type': 'application/json',
      'x-instance-id': this.settings.instanceId,
      authorization: `Bearer ${await this.settings.token()}`,
    };
  }

  private async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const response = await this.send(`${this.settings.rootUrl.replace(/\/+$/, '')}${path}`, {
      method,
      headers: await this.headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (temporaryStatus(response.status)) throw thrownFor(this.settings.dependency, 'root', answerFailure(response.status, response.headers.get('retry-after')));
    const parsed = rootAnswer(response.ok, response.status, await response.text());
    if (!response.ok) throw new AppOAuthClientError(response.status, parsed.error ?? `root answered ${response.status}`);
    return parsed.body as T;
  }

  info(deploymentId: string): { issuer: string; tokenEndpoint: string; resource: string } {
    const issuer = `${this.settings.rootUrl.replace(/\/+$/, '')}${OIDC_PATH}`;
    return {
      issuer,
      tokenEndpoint: `${issuer}/token`,
      resource: appResourceOf(this.settings.instanceId, deploymentId),
    };
  }

  async list(deploymentId?: string): Promise<AppOAuthClientView[]> {
    const query = deploymentId ? apiPath`?deploymentId=${deploymentId}` : '';
    const answer = await this.request<{ clients: AppOAuthClientView[] }>('GET', `/api/instances/app-clients${query}`);
    return answer.clients;
  }

  async create(input: CreateAppOAuthClientInput): Promise<CreatedAppOAuthClient> {
    return this.request<CreatedAppOAuthClient>('POST', '/api/instances/app-clients', input);
  }

  async updateHosts(clientId: string, hosts: string[], about: AppClientAbout): Promise<AppOAuthClientView> {
    return this.request<AppOAuthClientView>('PUT', apiPath`/api/instances/app-clients/${clientId}/hosts`, { hosts, ...about });
  }

  async logoutsWaiting(): Promise<AppLogoutWaiting[]> {
    return (await this.request<{ waiting: AppLogoutWaiting[] }>('GET', '/api/instances/app-clients/logouts-waiting')).waiting;
  }

  async revoke(clientId: string): Promise<void> {
    await this.request<{ revoked: true }>('DELETE', apiPath`/api/instances/app-clients/${clientId}`);
    await this.edge.recordClientRevocation(clientId);
  }

  async revokeForDeployment(deploymentId: string): Promise<void> {
    const existing = await this.list(deploymentId);
    await this.request<{ deleted: number }>('DELETE', apiPath`/api/instances/app-clients/deployment/${deploymentId}`);
    for (const client of existing) await this.edge.recordClientRevocation(client.clientId);
  }
}
