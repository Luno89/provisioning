import { describe, expect, it } from 'vitest';
import { NEXTCLOUD_DATABASE_IMAGE, NEXTCLOUD_IMAGE } from 'cdktf-infra/nextcloud-images';
import { nextcloudBeforeRoot } from './nextcloud-before-root.js';

const CLOUD = { name: 'cloud', namespace: 'cloud-1a2b3c', appType: 'nextcloud' };

const running = (...pods: Array<Record<string, string>>): string => JSON.stringify({
  items: pods.map((containers) => ({ spec: { template: { spec: { containers: Object.entries(containers).map(([name, image]) => ({ name, image })) } } } })),
});

async function refusedWith(found: string, app: { name: string; namespace: string; appType: string } = CLOUD): Promise<{ refused: string | undefined; asked: string[] }> {
  const asked: string[] = [];
  const refused = await nextcloudBeforeRoot(async (args) => { asked.push(args.join(' ')); return found; }, app);
  return { refused, asked };
}

describe('a Nextcloud a person deployed before Koala signed people in to it through root', () => {
  it.each([
    ['Koala\'s own construct put up on Nextcloud 30', 'library/nextcloud:30.0-apache'],
    ['followed the moving tag', 'library/nextcloud:stable-apache'],
    ['the chart put up', 'docker.io/bitnamilegacy/nextcloud:latest'],
  ])('is never changed when %s, with the reason and what to do, its files staying where they are', async (_how, image) => {
    const { refused, asked } = await refusedWith(running({ 'nextcloud-db': 'library/mariadb:11.4' }, { nextcloud: image }));
    expect(refused).toBe(`cloud runs ${image}, a Nextcloud from before Koala signed people in to it, and Nextcloud moves its files up only one major version at a time, so Koala leaves it and its files as they are. To have Nextcloud 35 with sign-in through Koala, deploy a new Nextcloud under another name, copy your files over, and remove this one once they are there`);
    expect(asked).toEqual(['get deployments -n cloud-1a2b3c -o json']);
  });

  it('is told from one on Koala\'s own image, behind a VPN or not, and from one not on the cluster yet, which Koala deploys', async () => {
    expect((await refusedWith(running({ 'nextcloud-db': NEXTCLOUD_DATABASE_IMAGE }, { gluetun: 'qmcgaw/gluetun:v3', nextcloud: NEXTCLOUD_IMAGE }))).refused).toBeUndefined();
    expect((await refusedWith(running())).refused).toBeUndefined();
    expect((await refusedWith(running({ 'nextcloud-db': NEXTCLOUD_DATABASE_IMAGE }))).refused).toBeUndefined();
  });

  it('is told from one on another build of Koala\'s own image, so a later image never leaves it behind', async () => {
    for (const other of ['35.0.3-fa2867d2750c', `35.0.2-0123456789ab@sha256:${'a'.repeat(64)}`]) {
      expect((await refusedWith(running({ nextcloud: `ghcr.io/luno89/nowrinkles/nextcloud:${other}` }))).refused, other).toBeUndefined();
    }
  });

  it('is not looked for in an app of another kind', async () => {
    expect(await refusedWith(running({ nextcloud: 'library/nextcloud:30.0-apache' }), { ...CLOUD, appType: 'wordpress' })).toEqual({ refused: undefined, asked: [] });
  });
});
