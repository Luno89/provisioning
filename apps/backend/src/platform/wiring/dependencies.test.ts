import { describe, expect, it } from 'vitest';
import { objectStorageAnswers, ovhcloudAnswers } from './dependencies.js';

const answering = (status: (url: string) => number) => {
  const asked: string[] = [];
  const doFetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    asked.push(url);
    return new Response('', { status: status(url) });
  }) as typeof fetch;
  return { asked, doFetch };
};

describe('checking OVHcloud', () => {
  it('asks every OVHcloud API host its time, and names the one that does not answer', async () => {
    const all = answering(() => 200);
    await ovhcloudAnswers(all.doFetch)();
    expect(all.asked.sort()).toEqual(['https://api.us.ovhcloud.com/1.0/auth/time', 'https://ca.api.ovh.com/1.0/auth/time', 'https://eu.api.ovh.com/1.0/auth/time']);
    const canada = answering((url) => (url.startsWith('https://ca.') ? 503 : 200));
    await expect(ovhcloudAnswers(canada.doFetch)()).rejects.toMatchObject({ status: 503, message: 'https://ca.api.ovh.com/1.0/auth/time answered 503' });
  });

  it('reaches the S3 endpoint of every root backed up there, taking a refusal of an unsigned request as an answer, and has nothing to reach before any is', async () => {
    const all = answering(() => 403);
    await objectStorageAnswers(async () => ['https://s3.gra.io.cloud.ovh.net', 'https://s3.waw.io.cloud.ovh.net'], all.doFetch)();
    expect(all.asked).toEqual(['https://s3.gra.io.cloud.ovh.net/', 'https://s3.waw.io.cloud.ovh.net/']);
    const busy = answering((url) => (url.includes('waw') ? 503 : 403));
    await expect(objectStorageAnswers(async () => ['https://s3.gra.io.cloud.ovh.net', 'https://s3.waw.io.cloud.ovh.net'], busy.doFetch)()).rejects.toMatchObject({ status: 503, message: 'https://s3.waw.io.cloud.ovh.net/ answered 503' });
    const none = answering(() => 200);
    await objectStorageAnswers(async () => [], none.doFetch)();
    expect(none.asked).toEqual([]);
  });
});
