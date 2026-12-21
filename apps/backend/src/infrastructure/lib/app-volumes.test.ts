import { describe, expect, it } from 'vitest';
import { JELLYFIN_SPEC, VERDACCIO_SPEC } from './app-spec.js';
import { appVolumesOf, claimChangeRefusal, storageChangeRefusal } from './app-volumes.js';

describe('the volumes an app keeps', () => {
  it('are, for an app deployed from a spec, the spec\'s own disks by where they are mounted, each at its size', () => {
    expect(appVolumesOf({ appType: 'jellyfin', strategy: 'native' }, JELLYFIN_SPEC)).toEqual([
      { key: '/config', size: '2Gi' },
      { key: '/cache', size: '2Gi' },
      { key: '/media', size: '10Gi' },
    ]);
  });

  it('say the size a resize is growing one to while it runs, beside the size it has', () => {
    expect(appVolumesOf({ appType: 'jellyfin', strategy: 'native', storage: { '/media': '20Gi' } }, JELLYFIN_SPEC, { '/media': '50Gi' })).toEqual([
      { key: '/config', size: '2Gi' },
      { key: '/cache', size: '2Gi' },
      { key: '/media', size: '20Gi', growingTo: '50Gi' },
    ]);
    expect(appVolumesOf({ appType: 'immich', strategy: 'native' }, undefined, { db: '8Gi' })).toEqual([{ key: 'library', size: '10Gi' }, { key: 'db', size: '5Gi', growingTo: '8Gi' }]);
  });

  it('are at the size the person grew one to, and never list a disk that does not outlive the pod', () => {
    expect(appVolumesOf({ appType: 'verdaccio', strategy: 'native', storage: { '/verdaccio/storage': '40Gi' } }, VERDACCIO_SPEC)).toEqual([
      { key: '/verdaccio/storage', size: '40Gi' },
    ]);
  });

  it('are, for an app Koala deploys with its own construct, the ones that construct names, with the size the person set', () => {
    expect(appVolumesOf({ appType: 'wordpress', strategy: 'helm', storage: { db: '8Gi' } }, undefined)).toEqual([{ key: 'db', size: '8Gi' }, { key: 'web' }]);
    expect(appVolumesOf({ appType: 'prometheus', strategy: 'native' }, undefined)).toEqual([]);
  });

  it('are, until the person sets one, at the size the app\'s own construct makes them, and with no size where a chart picks it', () => {
    expect(appVolumesOf({ appType: 'odoo', strategy: 'native' }, undefined)).toEqual([{ key: 'db', size: '2Gi' }]);
    expect(appVolumesOf({ appType: 'wordpress', strategy: 'native' }, undefined)).toEqual([{ key: 'db', size: '2Gi' }]);
    expect(appVolumesOf({ appType: 'nextcloud', strategy: 'native' }, undefined)).toEqual([{ key: 'db', size: '2Gi' }, { key: 'web', size: '10Gi' }]);
    expect(appVolumesOf({ appType: 'palworld', strategy: 'native' }, undefined)).toEqual([{ key: 'data', size: '20Gi' }]);
    expect(appVolumesOf({ appType: 'nextcloud', strategy: 'helm' }, undefined)).toEqual([{ key: 'db' }, { key: 'web' }]);
  });

  it('are, for Immich, its photos and its database, at the sizes its construct makes them until the person grows one', () => {
    expect(appVolumesOf({ appType: 'immich', strategy: 'native' }, undefined)).toEqual([{ key: 'library', size: '10Gi' }, { key: 'db', size: '5Gi' }]);
    expect(appVolumesOf({ appType: 'immich', strategy: 'native', storage: { library: '40Gi' } }, undefined)).toEqual([{ key: 'library', size: '40Gi' }, { key: 'db', size: '5Gi' }]);
  });

  it('refuse, for Immich, a shrink below the size its construct made a volume', () => {
    const photos = appVolumesOf({ appType: 'immich', strategy: 'native' }, undefined);
    expect(storageChangeRefusal('photos', photos, { db: '2Gi' })).toBe('db of photos holds 5Gi, and a volume can only grow: give 5Gi or more');
  });
});

describe('a change of an app\'s volume sizes', () => {
  const jellyfin = appVolumesOf({ appType: 'jellyfin', strategy: 'native', storage: { '/media': '20Gi' } }, JELLYFIN_SPEC);

  it('is taken when it grows a volume the app keeps', () => {
    expect(storageChangeRefusal('films', jellyfin, { '/media': '50Gi', '/config': '2Gi' })).toBeUndefined();
  });

  it('is refused when it would shrink a volume, since Kubernetes only grows one', () => {
    expect(storageChangeRefusal('films', jellyfin, { '/media': '15Gi' })).toBe('/media of films holds 20Gi, and a volume can only grow: give 20Gi or more');
  });

  it('is refused for a volume the app does not keep, naming the ones it does', () => {
    expect(storageChangeRefusal('films', jellyfin, { media: '50Gi' })).toBe('films keeps no volume media; its volumes are /config, /cache, /media');
    expect(storageChangeRefusal('metrics', [], { server: '50Gi' })).toBe('metrics keeps no volume server; it keeps no volumes');
  });

  it('is refused for a size Kubernetes does not read', () => {
    expect(storageChangeRefusal('films', jellyfin, { '/media': 'lots' })).toBe('lots is not a size: give one such as 20Gi');
  });
});

describe('a volume on the machine, asked to change size', () => {
  const claim = { what: 'films', machine: 'desk', volume: '/media', claim: 'jellyfin-data-2-pvc' };

  it('is applied when it is new, unchanged, or grows on a storage class that lets a volume grow', () => {
    expect(claimChangeRefusal({ ...claim, size: '10Gi', live: undefined })).toBeUndefined();
    expect(claimChangeRefusal({ ...claim, size: '10Gi', live: { size: '10Gi', storageClass: 'local-path', classGrows: false } })).toBeUndefined();
    expect(claimChangeRefusal({ ...claim, size: '20Gi', live: { size: '10Gi', storageClass: 'longhorn', classGrows: true } })).toBeUndefined();
  });

  it('is refused, saying why, when the machine\'s storage class does not let a volume grow', () => {
    expect(claimChangeRefusal({ ...claim, size: '20Gi', live: { size: '10Gi', storageClass: 'local-path', classGrows: false } }))
      .toBe('/media of films stays 10Gi: desk keeps it on the storage class local-path, which does not let a volume grow');
  });

  it('is refused, saying why, when the machine keeps the volume on no storage class at all', () => {
    expect(claimChangeRefusal({ ...claim, size: '20Gi', live: { size: '10Gi', storageClass: '', classGrows: false } }))
      .toBe('/media of films stays 10Gi: desk keeps it on no storage class, and only a storage class that lets a volume grow can grow it');
  });

  it('is refused when it would shrink what the machine holds, since Kubernetes only grows a volume', () => {
    expect(claimChangeRefusal({ ...claim, size: '5Gi', live: { size: '10Gi', storageClass: 'longhorn', classGrows: true } }))
      .toBe('/media of films holds 10Gi on desk, and a volume can only grow: give 10Gi or more');
  });
});
