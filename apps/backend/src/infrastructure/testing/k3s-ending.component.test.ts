import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { k3sEnding, publishK3sEnd } from './k3s-ending.js';

const made: string[] = [];
afterEach(() => { for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const placeIn = async () => {
  const folder = mkdtempSync(join(tmpdir(), 'koala-k3s-ending-'));
  made.push(folder);
  return { image: 'rancher/k3s', name: 'koala-k3s-test', folder, port: '6443' };
};

const brokenBy = (ending: ReturnType<typeof k3sEnding>): { why: Promise<string>; close(): void } => {
  let close = (): void => undefined;
  const why = new Promise<string>((resolve) => { close = ending({ change: () => undefined, broke: resolve }).close; });
  return { why, close };
};

describe('the end of the layer\'s shared k3s, published by its setup and heard by the files', () => {
  it('breaks a wait the moment the setup publishes the end, with the reason it gave', async () => {
    const place = await placeIn();
    const heard = brokenBy(k3sEnding(place));
    publishK3sEnd(place, 'k3s\'s container koala-k3s-test said die');
    expect(await heard.why).toBe('k3s\'s container koala-k3s-test said die');
  });

  it('breaks a wait at once when the end was published before it began', async () => {
    const place = await placeIn();
    publishK3sEnd(place, 'k3s\'s container koala-k3s-test is gone');
    expect(await brokenBy(k3sEnding(place)).why).toBe('k3s\'s container koala-k3s-test is gone');
  });

  it('keeps the first end it was told, since the cluster ends once', async () => {
    const place = await placeIn();
    publishK3sEnd(place, 'k3s\'s container koala-k3s-test said die');
    publishK3sEnd(place, 'k3s\'s container koala-k3s-test said destroy');
    expect(await brokenBy(k3sEnding(place)).why).toBe('k3s\'s container koala-k3s-test said die');
  });

  it('says nothing to a wait that was closed before the end', async () => {
    const place = await placeIn();
    const said: string[] = [];
    const { close } = k3sEnding(place)({ change: () => undefined, broke: (why) => { said.push(why); } });
    close();
    publishK3sEnd(place, 'k3s\'s container koala-k3s-test said die');
    const after = brokenBy(k3sEnding(place));
    await after.why;
    expect(said).toEqual([]);
  });
});
