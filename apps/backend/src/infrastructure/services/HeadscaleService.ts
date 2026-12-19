import { ignore } from '@koala/engine-core/failures';
import { writePrivate } from '@koala/engine-core/files';
import { apiPath } from '@koala/engine-core/url-path';
import path from 'path';
import fs from 'fs/promises';
import { decryptValue, DOCKER_CLIENT, encryptValue, nodeProcesses, passedOn, succeeded, type Processes, type SecretKey } from '../../platform/index.js';

const CONTAINER_NAME = 'provisioning-headscale';

export interface MeshDevice {
  id: string;
  name: string;
  ipAddresses: string[];
  online: boolean;
  lastSeen?: string;
}

export class HeadscaleService {
  private apiKeyCache: string | null = null;
  private userIdCache = new Map<string, string>();

  constructor(
    private readonly masterKey: SecretKey,
    private readonly mesh: { headscaleUrl: string; headscaleApiKey?: string | undefined } | { off: string },
    private readonly dataDir: string,
    private readonly processes: Processes = nodeProcesses,
  ) {}

  private get baseUrl(): string {
    if ('off' in this.mesh) throw new Error(this.mesh.off);
    return this.mesh.headscaleUrl;
  }

  private get givenApiKey(): string | undefined {
    return 'off' in this.mesh ? undefined : this.mesh.headscaleApiKey;
  }

  private async getApiKey(): Promise<string> {
    if ('off' in this.mesh) throw new Error(this.mesh.off);
    if (this.apiKeyCache) return this.apiKeyCache;
    if (this.givenApiKey?.trim()) return (this.apiKeyCache = this.givenApiKey.trim());

    try {
      const encrypted = await fs.readFile(path.join(this.dataDir, '.headscale-api-key'), 'utf8');
      const candidate = decryptValue(encrypted.trim(), this.masterKey);
      const res = await fetch(`${this.baseUrl}/api/v1/apikey`, {
        headers: { Authorization: `Bearer ${candidate}` },
      });
      if (res.ok) {
        this.apiKeyCache = candidate;
        return candidate;
      }
    } catch (failure) {
      ignore('a stored key that is missing, unreadable or refused is replaced by a new one')(failure);
    }

    const stdout = await succeeded(this.processes, {
      command: 'docker',
      args: ['exec', CONTAINER_NAME, 'headscale', 'apikeys', 'create', '--expiration', '87600h'],
      env: passedOn(DOCKER_CLIENT),
    });
    const key = stdout.trim();
    if (!key) throw new Error('"headscale apikeys create" returned no key — is the container running?');
    this.apiKeyCache = key;

    await fs.mkdir(this.dataDir, { recursive: true });
    await writePrivate(path.join(this.dataDir, '.headscale-api-key'), encryptValue(key, this.masterKey));

    return key;
  }

  private async apiFetch(pathSuffix: string, init: RequestInit = {}): Promise<Response> {
    const apiKey = await this.getApiKey();
    return fetch(`${this.baseUrl}${pathSuffix}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${apiKey}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  }

  private async ensureHeadscaleUser(platformUserId: string): Promise<string> {
    const cached = this.userIdCache.get(platformUserId);
    if (cached) return cached;

    const name = `platform-${platformUserId}`;
    const listRes = await this.apiFetch(apiPath`/api/v1/user?name=${name}`);
    if (!listRes.ok) throw new Error(`Failed to list Headscale users: HTTP ${listRes.status}`);
    const listBody = (await listRes.json()) as { users?: Array<{ id: string; name: string }> };
    const existing = listBody.users?.find((u) => u.name === name);
    if (existing) {
      this.userIdCache.set(platformUserId, existing.id);
      return existing.id;
    }

    const createRes = await this.apiFetch('/api/v1/user', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    if (!createRes.ok) {
      throw new Error(`Failed to create Headscale user "${name}": HTTP ${createRes.status} ${await createRes.text()}`);
    }
    const createBody = (await createRes.json()) as { user: { id: string } };
    this.userIdCache.set(platformUserId, createBody.user.id);
    return createBody.user.id;
  }

  async createPreAuthKey(
    platformUserId: string,
    opts: { reusable?: boolean; expirySeconds?: number } = {},
  ): Promise<{ key: string; expiration: string }> {
    const headscaleUserId = await this.ensureHeadscaleUser(platformUserId);
    const expiration = new Date(Date.now() + (opts.expirySeconds ?? 3600) * 1000).toISOString();
    const res = await this.apiFetch('/api/v1/preauthkey', {
      method: 'POST',
      body: JSON.stringify({
        user: headscaleUserId,
        reusable: opts.reusable ?? false,
        ephemeral: false,
        expiration,
      }),
    });
    if (!res.ok) {
      throw new Error(`Failed to create Headscale pre-auth key: HTTP ${res.status} ${await res.text()}`);
    }
    const body = (await res.json()) as { preAuthKey: { key: string; expiration: string } };
    return { key: body.preAuthKey.key, expiration: body.preAuthKey.expiration };
  }

  private async nodesOf(platformUserId: string): Promise<Array<{ id: string; name: string; ipAddresses?: string[]; online?: boolean; lastSeen?: string }>> {
    const res = await this.apiFetch(apiPath`/api/v1/node?user=${`platform-${platformUserId}`}`);
    if (!res.ok) throw Object.assign(new Error(`Failed to list Headscale nodes: HTTP ${res.status}`), { status: res.status });
    const body = (await res.json()) as {
      nodes?: Array<{ id: string; name: string; ipAddresses?: string[]; online?: boolean; lastSeen?: string }>;
    };
    return body.nodes ?? [];
  }

  async meshAddresses(platformUserId: string): Promise<string[]> {
    return (await this.nodesOf(platformUserId)).flatMap((node) => node.ipAddresses ?? []);
  }

  async listUserDevices(platformUserId: string): Promise<MeshDevice[]> {
    await this.ensureHeadscaleUser(platformUserId);
    return (await this.nodesOf(platformUserId)).map((n) => ({
      id: n.id,
      name: n.name,
      ipAddresses: n.ipAddresses ?? [],
      online: n.online ?? false,
      ...(n.lastSeen !== undefined ? { lastSeen: n.lastSeen } : {}),
    }));
  }

  async removeUser(platformUserId: string): Promise<{ devices: number; user: boolean }> {
    const name = `platform-${platformUserId}`;
    const listRes = await this.apiFetch(apiPath`/api/v1/user?name=${name}`);
    if (!listRes.ok) throw new Error(`Failed to list Headscale users: HTTP ${listRes.status}`);
    const user = ((await listRes.json()) as { users?: Array<{ id: string; name: string }> }).users?.find((entry) => entry.name === name);
    this.userIdCache.delete(platformUserId);
    if (!user) return { devices: 0, user: false };

    const nodesRes = await this.apiFetch(apiPath`/api/v1/node?user=${name}`);
    if (!nodesRes.ok) throw new Error(`Failed to list Headscale nodes: HTTP ${nodesRes.status}`);
    const nodes = ((await nodesRes.json()) as { nodes?: Array<{ id: string }> }).nodes ?? [];
    for (const node of nodes) await this.removeNodeIfThere(node.id);

    const deleted = await this.apiFetch(apiPath`/api/v1/user/${user.id}`, { method: 'DELETE' });
    if (!deleted.ok && deleted.status !== 404) throw new Error(`Failed to delete Headscale user "${name}": HTTP ${deleted.status} ${await deleted.text()}`);
    return { devices: nodes.length, user: true };
  }

  async removeNode(platformUserId: string, meshIp: string): Promise<void> {
    const node = (await this.listUserDevices(platformUserId)).find((device) => device.ipAddresses.includes(meshIp));
    if (node) await this.removeNodeIfThere(node.id);
  }

  private async removeNodeIfThere(nodeId: string): Promise<void> {
    const res = await this.apiFetch(apiPath`/api/v1/node/${nodeId}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw new Error(`Failed to revoke Headscale node ${nodeId}: HTTP ${res.status} ${await res.text()}`);
  }

  async taggedAddresses(tag: string): Promise<string[]> {
    const res = await this.apiFetch('/api/v1/node');
    if (!res.ok) throw new Error(`Failed to list Headscale nodes: HTTP ${res.status}`);
    const body = (await res.json()) as { nodes?: Array<{ ipAddresses?: string[]; tags?: string[] }> };
    return (body.nodes ?? []).filter((node) => node.tags?.includes(tag)).flatMap((node) => node.ipAddresses ?? []);
  }

  async resolveDeviceMeshIp(nodeId: string): Promise<string | undefined> {
    const res = await this.apiFetch(apiPath`/api/v1/node/${nodeId}`);
    if (!res.ok) throw new Error(`Failed to get Headscale node ${nodeId}: HTTP ${res.status}`);
    const body = (await res.json()) as { node?: { ipAddresses?: string[] } };
    return body.node?.ipAddresses?.find((ip) => ip.startsWith('100.'));
  }
}
