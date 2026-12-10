import { appResourceOf, OIDC_PATH, type AppOAuthClientView } from '../lib/oidc.js';
import { rootAnswer } from '../lib/root-answer.js';

export interface AppOAuthClientsSettings {
  rootUrl: string;
  instanceId: string;
  token: () => Promise<string>;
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

export class AppOAuthClients {
  constructor(
    private readonly settings: AppOAuthClientsSettings,
    private readonly onRevoked?: (clientId: string) => Promise<void>,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  private async headers(): Promise<Record<string, string>> {
    return {
      'content-type': 'application/json',
      'x-instance-id': this.settings.instanceId,
      authorization: `Bearer ${await this.settings.token()}`,
    };
  }

  private async request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.settings.rootUrl.replace(/\/+$/, '')}${path}`, {
      method,
      headers: await this.headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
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
    const query = deploymentId ? `?deploymentId=${encodeURIComponent(deploymentId)}` : '';
    const answer = await this.request<{ clients: AppOAuthClientView[] }>('GET', `/api/instances/app-clients${query}`);
    return answer.clients;
  }

  async create(input: {
    deploymentId: string;
    kind: 'app-api' | 'app-sso';
    name: string;
    redirectUris?: string[] | undefined;
    authMethod?: 'client_secret_basic' | 'client_secret_post' | undefined;
  }): Promise<CreatedAppOAuthClient> {
    return this.request<CreatedAppOAuthClient>('POST', '/api/instances/app-clients', input);
  }

  async revoke(clientId: string): Promise<void> {
    await this.request<{ revoked: true }>('DELETE', `/api/instances/app-clients/${encodeURIComponent(clientId)}`);
    if (this.onRevoked) await this.onRevoked(clientId);
  }

  async revokeForDeployment(deploymentId: string): Promise<void> {
    const existing = await this.list(deploymentId);
    await this.request<{ deleted: number }>('DELETE', `/api/instances/app-clients/deployment/${encodeURIComponent(deploymentId)}`);
    if (this.onRevoked) {
      for (const client of existing) await this.onRevoked(client.clientId);
    }
  }
}
