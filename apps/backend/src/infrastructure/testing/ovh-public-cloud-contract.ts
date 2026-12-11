import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { DependencyStates } from '../../platform/index.js';
import { backupBucketName, type MadeBackup } from '../lib/backup-targets.js';
import type { OvhAccount } from '../lib/ovh-api.js';
import { OvhClient, type FetchLike } from '../services/OvhClient.js';
import { OvhObjectStorage } from '../services/backup/OvhObjectStorage.js';

export interface OvhReach {
  account: OvhAccount;
  fetch: FetchLike;
}

const OWNER = 'contract';

export function ovhPublicCloudContract(against: string, reach: (() => OvhReach) | { off: string }): void {
  const runs = typeof reach === 'function';
  const suite = runs ? describe : describe.skip;
  suite(`OVHcloud's Public Cloud as root's backup target uses it, against ${against}${runs ? '' : ` (not run: ${reach.off})`}`, () => {
    const states = new DependencyStates({ process: 'worker-host', described: ['ovhcloud', 'ovh-object-storage'], log: () => undefined });
    const made: MadeBackup[] = [];
    let reached: { target: OvhObjectStorage; client: OvhClient } | undefined;

    const at = (): { target: OvhObjectStorage; client: OvhClient } => {
      if (reached) return reached;
      if (!runs) throw new Error(reach.off);
      const { account, fetch } = reach();
      reached = {
        target: new OvhObjectStorage({
          accountOf: async () => account,
          checkBucketKeys: async () => { throw new Error('the Public Cloud contract checks no keys over S3; the files area\'s key check is held to a real S3 by its own test'); },
          fetchImpl: fetch,
          reporter: states,
        }),
        client: new OvhClient(account, fetch),
      };
      return reached;
    };

    const bucketAt = (one: MadeBackup): string => `/cloud/project/${one.held.project ?? ''}/region/${encodeURIComponent(one.held.region ?? '')}/storage/${one.place.bucket}`;

    const make = async (): Promise<MadeBackup> => {
      const name = `contract-${randomUUID().slice(0, 8)}`;
      const one = await at().target.create(OWNER, name);
      made.push(one);
      expect(one.place.bucket).toBe(backupBucketName(name));
      return one;
    };

    afterAll(async () => {
      for (const one of made.splice(0)) await at().target.remove(OWNER, one);
      states.stop();
    });

    it('makes a bucket in a region offering S3, owned by a user of its own with S3 keys for it', async () => {
      const one = await make();
      expect(one.target).toBe('ovh');
      expect(one.place.endpoint).toMatch(/^https:\/\/s3\.[a-z0-9-]+\.io\.cloud\.ovh\.net\/?$/);
      expect(one.place.region).toBe((one.held.region ?? '').toLowerCase());
      expect(one.held.user).toMatch(/^\d+$/);
      expect(one.held.project).toMatch(/\w/);
      expect(one.credentials.accessKeyId).toMatch(/\w/);
      expect(one.credentials.secretAccessKey).toMatch(/\w/);
      expect(await at().client.get<{ name: string }>(bucketAt(one))).toMatchObject({ name: one.place.bucket });
      expect(states.down()).toEqual([]);
    });

    it('removes the bucket and its user, and a second removal finds nothing left to remove', async () => {
      const one = await make();
      await at().target.remove(OWNER, one);
      made.splice(made.indexOf(one), 1);
      await expect(at().client.get(bucketAt(one))).rejects.toMatchObject({ status: 404 });
      await at().target.remove(OWNER, one);
    });
  });
}
