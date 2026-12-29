import type { OvhAccount } from '../../lib/ovh-api.js';
import {
  backupBucketName, BackupTargetRefusal, s3RegionOf, type BackupTarget, type CheckBucketKeys, type MadeBackup, type RegionOffer,
} from '../../lib/backup-targets.js';
import { OvhClient, OvhError, type FetchLike } from '../OvhClient.js';
import { thrownFor, type DependencyReporter } from '../../../platform/index.js';
import { apiPath } from '@koala/engine-core/url-path';

export interface OvhObjectStorageDeps {
  accountOf: (ownerId: string) => Promise<OvhAccount | undefined>;
  checkBucketKeys: CheckBucketKeys;
  fetchImpl?: FetchLike | undefined;
  reporter: DependencyReporter;
}

const refusedForGood = (error: unknown): never => {
  if (error instanceof OvhError && error.status < 500) throw new BackupTargetRefusal(`OVHcloud refused: ${error.message}`, false);
  throw error;
};

const gone = (error: unknown): void => {
  if (error instanceof OvhError && error.status === 404) return;
  throw error;
};

export class OvhObjectStorage implements BackupTarget {
  readonly name = 'ovh';
  readonly label = 'OVHcloud Object Storage';

  constructor(private readonly deps: OvhObjectStorageDeps) {}

  private async client(ownerId: string): Promise<OvhClient> {
    const account = await this.deps.accountOf(ownerId);
    if (!account) throw new BackupTargetRefusal('Add your OVHcloud keys under Settings › Connections; root\'s backups go to OVHcloud Object Storage on that account.', true);
    return new OvhClient(account, this.deps.fetchImpl ?? fetch, this.deps.reporter);
  }

  async create(ownerId: string, name: string): Promise<MadeBackup> {
    const client = await this.client(ownerId);
    const projects = [...await client.get<string[]>('/cloud/project')].sort();
    const project = projects[0];
    if (!project) {
      throw new BackupTargetRefusal('Your OVHcloud account has no Public Cloud project, where Object Storage lives. Make one in OVHcloud\'s control panel (Public Cloud), and backups are set up once it is there.', true);
    }
    const regions: RegionOffer[] = [];
    for (const region of await client.get<string[]>(apiPath`/cloud/project/${project}/region`)) {
      const offer = await client.get<{ name?: string; services?: RegionOffer['services'] }>(apiPath`/cloud/project/${project}/region/${region}`);
      regions.push({ name: offer.name ?? region, services: offer.services ?? [] });
    }
    const region = s3RegionOf(regions);
    if (!region) throw new BackupTargetRefusal(`OVHcloud offers no region with S3 Object Storage up in Public Cloud project ${project}.`, false);
    const user = await client.post<{ id: number }>(apiPath`/cloud/project/${project}/user`, { description: `Koala backups: ${name}`, role: 'objectstore_operator' }).catch(refusedForGood);
    const bucket = backupBucketName(name);
    try {
      const keys = await client.post<{ access: string; secret: string }>(apiPath`/cloud/project/${project}/user/${user.id}/s3Credentials`);
      await client.post(apiPath`/cloud/project/${project}/region/${region.name}/storage`, { name: bucket, ownerId: user.id });
      await client.post(apiPath`/cloud/project/${project}/region/${region.name}/storage/${bucket}/policy/${user.id}`, { roleName: 'readWrite', objectKey: '*' });
      return {
        target: this.name,
        place: { endpoint: region.endpoint, region: region.name.toLowerCase(), bucket },
        credentials: { accessKeyId: keys.access, secretAccessKey: keys.secret },
        held: { project, user: String(user.id), region: region.name },
      };
    } catch (error) {
      await client.delete(apiPath`/cloud/project/${project}/user/${user.id}`).catch(gone);
      return refusedForGood(error);
    }
  }

  async check(made: MadeBackup): Promise<void> {
    const checked = await this.deps.checkBucketKeys(made.place, made.credentials).catch((error: unknown) => {
      throw thrownFor(this.deps.reporter, 'ovh-object-storage', error);
    });
    this.deps.reporter.answered('ovh-object-storage');
    if ('refused' in checked) throw new BackupTargetRefusal(checked.refused, false);
  }

  async remove(ownerId: string, made: MadeBackup): Promise<void> {
    const client = await this.client(ownerId);
    const { project, user, region } = made.held;
    if (!project || !user) throw new Error(`the backup at ${made.place.bucket} names no OVHcloud ${project ? 'user' : 'project'} to remove it from`);
    await client.delete(apiPath`/cloud/project/${project}/region/${region ?? ''}/storage/${made.place.bucket}`).catch(gone);
    await client.delete(apiPath`/cloud/project/${project}/user/${user}`).catch(gone);
  }
}
