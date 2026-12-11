import { randomUUID } from 'node:crypto';
import { minioClient } from './ObjectStore.js';

export interface BucketAt {
  endpoint: string;
  region: string;
  bucket: string;
}

export interface BucketKeys {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface S3Address {
  endPoint: string;
  port: number;
  useSSL: boolean;
}

export function s3AddressOf(endpoint: string): S3Address {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`${endpoint} is not an http or https address`);
  const useSSL = url.protocol === 'https:';
  return { endPoint: url.hostname, port: url.port ? Number(url.port) : useSSL ? 443 : 80, useSSL };
}

const REFUSED = new Set(['InvalidAccessKeyId', 'SignatureDoesNotMatch', 'AccessDenied', 'AllAccessDisabled', 'NoSuchBucket', 'AuthorizationHeaderMalformed']);

export async function checkBucketKeys(at: BucketAt, keys: BucketKeys): Promise<{ ok: true } | { refused: string }> {
  const client = minioClient({ ...s3AddressOf(at.endpoint), region: at.region, accessKey: keys.accessKeyId, secretKey: keys.secretAccessKey });
  try {
    if (!(await client.bucketExists(at.bucket))) return { refused: `${at.bucket} is not at ${at.endpoint}` };
    const key = `.koala-check-${randomUUID()}`;
    await client.putObject(at.bucket, key, Buffer.from('koala'), 5);
    await client.removeObject(at.bucket, key);
    return { ok: true };
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && REFUSED.has(code)) return { refused: `${at.endpoint} refused these keys for ${at.bucket}: ${code}` };
    throw err;
  }
}
