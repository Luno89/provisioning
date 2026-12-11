import { describe, expect, inject, it } from 'vitest';
import { testBucket } from '../testing/real-minio.js';
import { checkBucketKeys } from './bucket-keys.js';
import { minioClient } from './ObjectStore.js';

describe('checking that keys reach a bucket, on a real S3', () => {
  const minio = inject('minio');
  const endpoint = `http://${minio.endPoint}:${minio.port}`;
  const keys = { accessKeyId: minio.accessKey, secretAccessKey: minio.secretKey };

  const made = async (): Promise<string> => {
    const bucket = testBucket();
    await minioClient({ ...minio, useSSL: false }).makeBucket(bucket);
    return bucket;
  };

  it('passes keys that can write to the bucket and take back what they wrote', async () => {
    const bucket = await made();
    expect(await checkBucketKeys({ endpoint, region: 'us-east-1', bucket }, keys)).toEqual({ ok: true });
    const left: string[] = [];
    for await (const object of minioClient({ ...minio, useSSL: false }).listObjectsV2(bucket, '', true)) left.push((object as { name: string }).name);
    expect(left).toEqual([]);
  });

  it('refuses keys S3 does not know, and a bucket that is not there, saying which', async () => {
    const bucket = await made();
    expect(await checkBucketKeys({ endpoint, region: 'us-east-1', bucket }, { ...keys, secretAccessKey: 'not-the-secret' })).toEqual({ refused: `${endpoint} refused these keys for ${bucket}: AccessDenied` });
    expect(await checkBucketKeys({ endpoint, region: 'us-east-1', bucket: `${bucket}-gone` }, keys)).toEqual({ refused: `${bucket}-gone is not at ${endpoint}` });
  });
});
