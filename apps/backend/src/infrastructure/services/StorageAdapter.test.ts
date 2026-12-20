import { describe, expect, it } from 'vitest';
import { StorageAdapter } from './StorageAdapter.js';

describe('which volume sizes a deploy hands the app stack', () => {
  it('hands none for Audiobookshelf, whose stored spec fixes the size of each volume it keeps', () => {
    for (const strategy of ['helm', 'native']) {
      expect(StorageAdapter.getSupportedVolumes('audiobookshelf', strategy)).toEqual([]);
      expect(StorageAdapter.getStorageEnv('audiobookshelf', strategy, { library: '20Gi', metadata: '4Gi', config: '2Gi' })).toEqual({});
    }
  });

  it('hands a construct app the sizes asked for the volumes it keeps, and nothing for others', () => {
    expect(StorageAdapter.getStorageEnv('wordpress', 'helm', { db: '20Gi', web: '8Gi', library: '1Gi' })).toEqual({ STORAGE_DB: '20Gi', STORAGE_WEB: '8Gi' });
  });
});
