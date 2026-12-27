import { volumesMade } from '../lib/app-volumes.js';

export class StorageAdapter {
  static getStorageEnv(appType: string, strategy: string, storage: Record<string, string | undefined> = {}): Record<string, string> {
    const env: Record<string, string> = {};
    for (const { key } of volumesMade({ appType, strategy }, undefined)) {
      const val = storage[key];
      if (val) {
        env[`STORAGE_${key.toUpperCase()}`] = val;
      }
    }
    return env;
  }
}
