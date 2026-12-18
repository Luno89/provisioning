import { proxyActivities } from '@temporalio/workflow';
import type { CacheOwner } from '@koala/engine-core';
import type { DownloadModelArgs, DownloadModelResult } from '../activities/DownloadModelActivity.js';
import type { Reach } from '../infrastructure/index.js';
import { LIVE_ACTIVITY } from '../platform/lib/activity-liveness.js';
import { ACTIVITY_RETRY } from '../platform/lib/activity-retry.js';

const { DownloadModelActivity } = proxyActivities<{ DownloadModelActivity: (args: DownloadModelArgs) => Promise<DownloadModelResult> }>({ retry: ACTIVITY_RETRY, ...LIVE_ACTIVITY });

export interface ModelToReady {
  appType: string;
  clusterId: string;
  deploymentRecordId?: string | undefined;
  reach?: Reach | undefined;
  logFile?: string | undefined;
  modelCacheHostPath?: string | undefined;
  modelCacheOwner?: CacheOwner | undefined;
  modelImage?: string | undefined;
  vllmModel?: string | undefined;
  vllmHfToken?: string | undefined;
  tabbyModel?: string | undefined;
  tabbyRevision?: string | undefined;
  tabbyHfToken?: string | undefined;
  downloadImage?: string | undefined;
  radianceModel?: string | undefined;
  radianceFile?: string | undefined;
  radianceHfToken?: string | undefined;
}

export async function readyModel(args: ModelToReady): Promise<boolean> {
  const model = args.appType === 'tabbyapi' ? { repo: args.tabbyModel, revision: args.tabbyRevision, file: undefined, token: args.tabbyHfToken, image: args.modelImage }
    : args.appType === 'vllm' ? { repo: args.vllmModel, revision: undefined, file: undefined, token: args.vllmHfToken, image: args.modelImage }
      : args.appType === 'radiance' ? { repo: args.radianceModel, revision: undefined, file: args.radianceFile, token: args.radianceHfToken, image: args.downloadImage } : undefined;
  if (!model?.repo || !args.modelCacheHostPath || !model.image) return false;
  await DownloadModelActivity({
    clusterId: args.clusterId,
    deploymentRecordId: args.deploymentRecordId,
    reach: args.reach,
    image: model.image,
    modelRepo: model.repo,
    revision: model.revision,
    file: model.file,
    hfToken: model.token,
    cacheHostPath: args.modelCacheHostPath,
    ...(args.modelCacheOwner ? { cacheOwner: args.modelCacheOwner } : {}),
    logFile: args.logFile,
  });
  return true;
}
