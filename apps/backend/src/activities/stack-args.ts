import type { CacheOwner } from '@koala/engine-core';
import type { ImmichMlDevice } from 'cdktf-infra/immich-images';
import type { SignInBundle } from '../infrastructure/index.js';

export interface AppStackArgs {
  logFile: string;
  deploymentId?: string | undefined;
  deploymentRecordId?: string | undefined;
  modelCacheHostPath?: string | undefined;
  modelCacheOwner?: CacheOwner | undefined;
  modelImage?: string | undefined;
  downloadImage?: string | undefined;
  gpuResource?: string | undefined;
  immichMlDevice?: ImmichMlDevice | undefined;
  modelPreDownloaded?: boolean | undefined;
  openaiApiBaseUrl?: string | undefined;
  signInBundle?: SignInBundle | undefined;
  storage?: Record<string, string> | undefined;
  growing?: Record<string, string> | undefined;
}
