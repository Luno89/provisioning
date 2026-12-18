import fsp from 'fs/promises';
import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { failureOf, ignore } from '@koala/engine-core/failures';
import type { CacheOwner } from '@koala/engine-core';
import { ALREADY_HERE, heardDownload, worthTelling, HUGGING_FACE, HUGGING_FACE_NOT_REACHED, judgedDownload, MODEL_DOWNLOADS, modelDownloadJob, modelJobName, reportedIn, type DownloadHeard, type Reach } from '../infrastructure/index.js';
import { computeModelFolderName } from '../models/index.js';
import type { DownloadShown, Followed, ModelStartup } from '../platform/index.js';
import { namespacedOn, runClusterJob } from './cluster-jobs.js';
import type { ClusterSteps } from './cluster-steps.js';
import { handedReach } from './handed-reach.js';
import type { StartupTold } from './startup-told.js';

export interface DownloadModelArgs {
  clusterId: string;
  deploymentRecordId?: string | undefined;
  reach?: Reach | undefined;
  image: string;
  modelRepo: string;
  revision?: string | undefined;
  file?: string | undefined;
  hfToken?: string | undefined;
  cacheHostPath: string;
  cacheOwner?: CacheOwner | undefined;
  logFile?: string | undefined;
}

export interface DownloadModelResult {
  skipped: boolean;
  modelDir: string;
}

const heartbeat = (detail: unknown): void => {
  try {
    Context.current().heartbeat(detail);
  } catch (failure) {
    ignore('outside an activity, as in a test, there is nobody to tell it still runs')(failure);
  }
};

interface Progress {
  beat(): void;
  done(): Promise<void>;
}

function followedProgress(steps: DownloadSteps, reach: Reach, name: string, deploymentRecordId: string | undefined): Progress {
  let heard: DownloadHeard = { pending: '', reports: [] };
  let told: DownloadShown | undefined;
  let telling = Promise.resolve();
  let following: Promise<Followed> | undefined;
  const hear = (chunk: string): void => {
    heard = heardDownload(heard, chunk);
    const now = heard.shown;
    if (!deploymentRecordId || !now || !worthTelling(told, now)) return;
    told = now;
    const startup: ModelStartup = { phase: 'downloading', download: now };
    telling = telling.then(() => steps.startups.tell(deploymentRecordId, startup)).catch(ignore('the download is only shown as it goes, and goes on without being shown'));
  };
  return {
    beat: () => {
      if (following) return;
      const started = steps.access.follow(reach, ['-n', MODEL_DOWNLOADS, 'logs', '-f', `job/${name}`], hear);
      following = started;
      void started.then((followed) => followed.ended)
        .catch(ignore('the job\'s log is followed again at the job\'s next look: its pod may not have started yet, or its log stream ended'))
        .finally(() => { if (following === started) following = undefined; });
    },
    done: async () => {
      await following?.then((followed) => followed.stop(), ignore('a log that could not be followed has nothing to stop'));
      await telling;
    },
  };
}

export interface DownloadSteps extends Pick<ClusterSteps, 'access'> {
  startups: StartupTold;
}

export async function DownloadModelActivity(args: DownloadModelArgs, steps: DownloadSteps, endpoint: string = HUGGING_FACE, watch: { pollMs?: number | undefined } = {}): Promise<DownloadModelResult> {
  const reach = handedReach(args);
  const folder = computeModelFolderName(args.modelRepo, args.revision, args.file);
  const name = modelJobName(folder);
  const said = `${args.modelRepo}${args.revision ? `@${args.revision}` : ''}${args.file ? ` (${args.file})` : ''}`;
  const note = (line: string) => (args.logFile ? fsp.appendFile(args.logFile, `[model-download] ${line}\n`).catch(ignore('the log only shows progress, and the download goes on without it')) : Promise.resolve());
  const cluster = namespacedOn(steps.access, reach, MODEL_DOWNLOADS);

  await steps.access.apply(reach, JSON.stringify({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: MODEL_DOWNLOADS } }));
  const tokenSecret = args.hfToken ? `${name}-token` : undefined;
  if (tokenSecret) await cluster.apply({ apiVersion: 'v1', kind: 'Secret', metadata: { name: tokenSecret, namespace: MODEL_DOWNLOADS }, type: 'Opaque', stringData: { HF_TOKEN: args.hfToken } });
  await note(`${said} is downloaded on the machine into ${args.cacheHostPath}/${folder}, by the job ${name} in ${MODEL_DOWNLOADS}`);
  const progress = followedProgress(steps, reach, name, args.deploymentRecordId);
  try {
    await runClusterJob(cluster, { name, namespace: MODEL_DOWNLOADS, manifest: modelDownloadJob({ name, image: args.image, repo: args.modelRepo, revision: args.revision, file: args.file, folder, cacheHostPath: args.cacheHostPath, cacheOwner: args.cacheOwner, endpoint, tokenSecret }) }, {
      beat: (detail) => {
        heartbeat(detail);
        progress.beat();
      },
      pollMs: watch.pollMs,
    });
  } catch (failed) {
    const logs = await cluster.kubectl(['logs', `job/${name}`, '--tail=5']).catch((unread: unknown) => {
      const failure = failureOf(unread);
      if (failure.kind === 'final') throw failed;
      throw ApplicationFailure.retryable(`the log of the job that downloads ${said} could not be read just now: ${failure.reason}; it is asked again`, HUGGING_FACE_NOT_REACHED);
    });
    const reported = reportedIn(logs);
    if (!reported) throw failed;
    const judged = judgedDownload(said, reported);
    await note(judged.why);
    throw judged.final ? ApplicationFailure.nonRetryable(judged.why) : ApplicationFailure.retryable(judged.why, HUGGING_FACE_NOT_REACHED);
  } finally {
    await progress.done();
    if (tokenSecret) await cluster.kubectl(['delete', 'secret', tokenSecret, '--ignore-not-found']);
  }
  const logs = await cluster.kubectl(['logs', `job/${name}`, '--tail=5']);
  const skipped = logs.includes(ALREADY_HERE);
  await note(skipped ? `${said} was already on the machine` : `${said} is on the machine`);
  return { skipped, modelDir: `${args.cacheHostPath}/${folder}` };
}
