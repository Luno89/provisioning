import { describe, expect, it } from 'vitest';
import { backupBucketName, backupEnvOf, backupEndpointsOf, resticRepositoryOf, s3RegionOf, type MadeBackup } from './backup-targets.js';

const MADE: MadeBackup = {
  target: 'ovh',
  place: { endpoint: 'https://s3.gra.io.cloud.ovh.net/', region: 'gra', bucket: 'koala-root-1' },
  credentials: { accessKeyId: 'AKIA-made', secretAccessKey: 'secret-made' },
  held: { project: 'p-1', user: '7', region: 'GRA' },
};

describe('where a backup target keeps root\'s backups', () => {
  it('names the restic repository from the endpoint and the bucket, with no doubled slash', () => {
    expect(resticRepositoryOf(MADE.place)).toBe('s3:https://s3.gra.io.cloud.ovh.net/koala-root-1');
    expect(resticRepositoryOf({ ...MADE.place, endpoint: 'http://127.0.0.1:9000' })).toBe('s3:http://127.0.0.1:9000/koala-root-1');
  });

  it('gives backup.sh its four settings, the password beside the target\'s keys', () => {
    expect(backupEnvOf(MADE, 'the-password')).toEqual({
      BACKUP_REPOSITORY: 's3:https://s3.gra.io.cloud.ovh.net/koala-root-1',
      BACKUP_PASSWORD: 'the-password',
      AWS_ACCESS_KEY_ID: 'AKIA-made',
      AWS_SECRET_ACCESS_KEY: 'secret-made',
    });
  });

  it('picks the first region by name whose standard S3 storage is up, and none when no region offers it', () => {
    const regions = [
      { name: 'SYD', services: [{ name: 'instance', status: 'UP', endpoint: 'https://compute.syd' }] },
      { name: 'WAW', services: [{ name: 'storage-s3-standard', status: 'UP', endpoint: 'https://s3.waw.io.cloud.ovh.net/' }] },
      { name: 'GRA', services: [{ name: 'storage-s3-standard', status: 'UP', endpoint: 'https://s3.gra.io.cloud.ovh.net/' }] },
      { name: 'BHS', services: [{ name: 'storage-s3-standard', status: 'DOWN', endpoint: 'https://s3.bhs.io.cloud.ovh.net/' }] },
    ];
    expect(s3RegionOf(regions)).toEqual({ name: 'GRA', endpoint: 'https://s3.gra.io.cloud.ovh.net/' });
    expect(s3RegionOf(regions.slice(0, 1))).toBeUndefined();
  });

  it('names a bucket S3 takes: lower case, letters, digits and dashes, at most 63', () => {
    expect(backupBucketName('Root 0F2A_9c3e')).toBe('koala-backups-root-0f2a-9c3e');
    expect(backupBucketName('x'.repeat(80))).toHaveLength(63);
    expect(backupBucketName('x'.repeat(80))).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
  });

  it('reads where each root is backed up from its restic repository, once per endpoint, and nothing from a root with no backups', () => {
    expect(backupEndpointsOf([
      { backups: { state: 'on', repository: resticRepositoryOf(MADE.place) } },
      { backups: { state: 'on', repository: 's3:https://s3.gra.io.cloud.ovh.net/koala-root-2' } },
      { backups: { state: 'on', repository: 's3:https://s3.waw.io.cloud.ovh.net/koala-root-3' } },
      { backups: { state: 'waiting' } },
      {},
    ])).toEqual(['https://s3.gra.io.cloud.ovh.net', 'https://s3.waw.io.cloud.ovh.net']);
  });
});

