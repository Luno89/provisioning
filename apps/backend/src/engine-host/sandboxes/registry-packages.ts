import type { RegistryImageTag } from './prune-images.js';
import { apiPath } from '@koala/engine-core/url-path';

export const WORKSPACE_REPOSITORY = 'workspace';

const MAX_PAGES = 20;

export interface RegistryAccount {
  owner: string;
  username: string;
  password: string;
}

export interface RegistryPackagesOptions {
  registry(): Promise<string>;
  account(): Promise<RegistryAccount>;
  repository?: string;
  fetchImpl?: typeof fetch;
  pageSize?: number;
}

export interface RegistryPackages {
  list(): Promise<RegistryImageTag[]>;
  remove(fingerprint: string): Promise<void>;
}

export function createRegistryPackages(options: RegistryPackagesOptions): RegistryPackages {
  const repository = options.repository ?? WORKSPACE_REPOSITORY;
  const pageSize = options.pageSize ?? 50;
  const take = options.fetchImpl ?? fetch;

  const address = async () => {
    const account = await options.account();
    return {
      account,
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${account.username}:${account.password}`).toString('base64')}`,
      },
      url: `http://${await options.registry()}/api/v1/packages/${account.owner}`,
    };
  };

  return {
    async list(): Promise<RegistryImageTag[]> {
      const { url, headers } = await address();
      const tags: RegistryImageTag[] = [];
      const seen = new Set<string>();

      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const response = await take(
          url + apiPath`?type=container&q=${repository}&limit=${pageSize}&page=${page}`,
          { headers },
        );

        if (!response.ok) {
          throw new Error(`Could not list the workspace images: ${response.status} ${response.statusText}`);
        }

        const rows = await response.json() as { name?: string; version?: string; created_at?: string }[];
        for (const row of rows) {
          if (row.name !== repository || !row.version || seen.has(row.version)) continue;
          seen.add(row.version);
          tags.push({ fingerprint: row.version, createdAt: row.created_at ?? '' });
        }

        if (rows.length < pageSize) break;
      }

      return tags;
    },

    async remove(fingerprint: string): Promise<void> {
      const { url, headers } = await address();
      const response = await take(
        url + apiPath`/container/${repository}/${fingerprint}`,
        { method: 'DELETE', headers },
      );

      if (response.ok || response.status === 404) return;

      throw new Error(`Could not delete the workspace image ${fingerprint.slice(0, 12)}: ${response.status} ${response.statusText}`);
    },
  };
}
