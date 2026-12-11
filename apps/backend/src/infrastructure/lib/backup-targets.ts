export interface BackupPlace {
  endpoint: string;
  region: string;
  bucket: string;
}

export interface BackupCredentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface MadeBackup {
  target: string;
  place: BackupPlace;
  credentials: BackupCredentials;
  held: Record<string, string>;
}

export interface BackupTarget {
  readonly name: string;
  readonly label: string;
  create(ownerId: string, name: string): Promise<MadeBackup>;
  check(made: MadeBackup): Promise<void>;
  remove(ownerId: string, made: MadeBackup): Promise<void>;
}

export type CheckBucketKeys = (place: BackupPlace, credentials: BackupCredentials) => Promise<{ ok: true } | { refused: string }>;

export class BackupTargetRefusal extends Error {
  constructor(message: string, readonly waits: boolean) {
    super(message);
    this.name = 'BackupTargetRefusal';
  }
}

export const BACKUP_SETTINGS = ['BACKUP_REPOSITORY', 'BACKUP_PASSWORD', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] as const;

export type BackupSettings = Record<(typeof BACKUP_SETTINGS)[number], string>;

export function backupEndpointsOf(orders: readonly { backups?: { state: string; repository?: string | undefined } | undefined }[]): string[] {
  const endpoints = orders.flatMap((order) => {
    const repository = order.backups?.state === 'on' ? order.backups.repository : undefined;
    const endpoint = repository?.startsWith('s3:') ? repository.slice(3).replace(/\/[^/]*$/, '') : undefined;
    return endpoint ? [endpoint] : [];
  });
  return [...new Set(endpoints)].sort();
}

export const resticRepositoryOf = (place: BackupPlace): string => `s3:${place.endpoint.replace(/\/+$/, '')}/${place.bucket}`;

export function backupEnvOf(made: MadeBackup, password: string): BackupSettings {
  return {
    BACKUP_REPOSITORY: resticRepositoryOf(made.place),
    BACKUP_PASSWORD: password,
    AWS_ACCESS_KEY_ID: made.credentials.accessKeyId,
    AWS_SECRET_ACCESS_KEY: made.credentials.secretAccessKey,
  };
}

export const S3_SERVICE = 'storage-s3-standard';

export interface RegionOffer {
  name: string;
  services: readonly { name: string; status: string; endpoint: string }[];
}

export function s3RegionOf(regions: readonly RegionOffer[]): { name: string; endpoint: string } | undefined {
  return [...regions]
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((region) => region.services.filter((service) => service.name === S3_SERVICE && service.status === 'UP').map((service) => ({ name: region.name, endpoint: service.endpoint })))[0];
}

export function backupBucketName(name: string): string {
  return `koala-backups-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 63).replace(/-+$/, '');
}
