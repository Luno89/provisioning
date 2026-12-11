import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withScratch } from '@koala/engine-core/files';
import { reopening, untilAnswered, type Reopening } from '@koala/engine-core/reopening';
import { parseAllDocuments } from 'yaml';
import { bytes as sizeOf, chartInputs, chartStep, followRelease, releaseRevision, runSteps, sideBySideNeeds, StepFailed, unclaimedMemory, type ChartCluster, type ChartRelease, type ManifestDoc, type NodeListed, type PodListed, type PodUsage, type Progress, type Reporter } from '@koala/provision';
import { InstanceReporter, RootClient, UPGRADE_WORDS, withWhy, type InstanceStatus } from '../instances/index.js';
import { clusterAccessFrom } from '../infrastructure/index.js';
import { selfUpgradeSettingsFrom } from '../platform/index.js';

export interface SelfUpgradeDeps {
  root: { url: string; instanceId: string; token: () => Promise<string> };
  release: { name: string; namespace: string; current: string; dataVersion: number; pod: string };
  cluster: ChartCluster;
  fetch?: typeof fetch;
  wait?: Reopening;
  log?: (line: string) => void;
  now?: () => Date;
}

interface Released { imageTag: string; chartUrl: string; digest?: string; chartSha256?: string; dataVersion?: number; askedAt?: string }

interface DiedOn { target: string; at: string }

async function upgradeThatDied(cluster: ChartCluster, namespace: string, cronJob: string): Promise<DiedOn | undefined> {
  const listed = JSON.parse(await cluster.kubectl(['get', 'cronjob', cronJob, '-n', namespace, '-o', 'json'])) as { metadata: { annotations?: Record<string, string> } };
  const [target, at] = (listed.metadata.annotations?.[UPGRADE_FAILED_MARK] ?? '').split(' ');
  return target && at ? { target, at } : undefined;
}

type Ended = { state: 'done' } | { state: 'hopeless'; reason: string };

const DIGEST = /^sha256:[0-9a-f]{64}$/;

type Room = { fits: true } | { fits: false; unclaimed: number; needs: number } | { fits: false; unmeasured: string };

async function listedRaw<T>(cluster: ChartCluster, path: string): Promise<T[]> {
  return (JSON.parse(await cluster.kubectl(['get', '--raw', path])) as { items: T[] }).items;
}

async function upgradeRoom(cluster: ChartCluster, release: ChartRelease): Promise<Room> {
  const planned = JSON.parse(await cluster.helm(['upgrade', release.release, release.chart, '-n', release.namespace, ...release.values, '--set', 'upgrade.sideBySide=true', '--dry-run=server', '-o', 'json'])) as { manifest?: string; hooks?: Array<{ manifest?: string }> };
  const sources = [planned.manifest ?? '', ...(planned.hooks ?? []).map((hook) => hook.manifest ?? '')];
  const manifest = sources.flatMap((source) => parseAllDocuments(source).map((doc) => doc.toJSON() as ManifestDoc | null)).filter((doc): doc is ManifestDoc => doc !== null);
  try {
    const [nodes, pods, usage] = await Promise.all([
      listedRaw<NodeListed>(cluster, '/api/v1/nodes'),
      listedRaw<PodListed>(cluster, '/api/v1/pods'),
      listedRaw<PodUsage>(cluster, '/apis/metrics.k8s.io/v1beta1/pods'),
    ]);
    const unclaimed = unclaimedMemory(nodes, pods, usage);
    const needs = sideBySideNeeds(manifest);
    return needs <= unclaimed ? { fits: true } : { fits: false, unclaimed, needs };
  } catch (err) {
    return { fits: false, unmeasured: err instanceof Error ? err.message : String(err) };
  }
}

interface CheckInJob { metadata: { name: string; creationTimestamp?: string; annotations?: Record<string, string>; ownerReferences?: Array<{ kind: string; name: string }> }; status?: { active?: number } }
interface CheckInPod { metadata: { labels?: Record<string, string> } }

const JOB_LABEL = 'batch.kubernetes.io/job-name';

export const UPGRADE_MARK = 'koala.app/upgrading';

interface Unfinished { job: string; from: string; to: string }

interface CheckIns { mine: string; cronJob: string; before?: string | undefined; unfinished: Unfinished[] }

export const UPGRADE_FAILED_MARK = 'koala.app/upgrade-failed';

const unfinishedOf = (job: CheckInJob): Unfinished | undefined => {
  const [from, to] = (job.metadata.annotations?.[UPGRADE_MARK] ?? '').split(' ');
  return from && to ? { job: job.metadata.name, from, to } : undefined;
};

async function checkIns(cluster: ChartCluster, namespace: string, pod: string): Promise<CheckIns> {
  const own = JSON.parse(await cluster.kubectl(['get', 'pod', pod, '-n', namespace, '-o', 'json'])) as CheckInPod;
  const job = own.metadata.labels?.[JOB_LABEL];
  if (!job) throw new Error(`this check-in's pod ${pod} names no job, so it cannot tell whether another check-in started first`);
  const listed = JSON.parse(await cluster.kubectl(['get', 'jobs', '-n', namespace, '-o', 'json'])) as { items: CheckInJob[] };
  const mine = listed.items.find((each) => each.metadata.name === job);
  const cronJob = mine?.metadata.ownerReferences?.find((owner) => owner.kind === 'CronJob')?.name;
  if (!mine || !cronJob) throw new Error(`this check-in's job ${job} is not a job of the self-upgrade's CronJob in ${namespace}, so it cannot tell whether another check-in started first`);
  const order = (each: CheckInJob): string => `${each.metadata.creationTimestamp ?? ''} ${each.metadata.name}`;
  const earlier = listed.items.filter((each) => each.metadata.ownerReferences?.some((owner) => owner.kind === 'CronJob' && owner.name === cronJob) && order(each) < order(mine))
    .sort((one, other) => order(one).localeCompare(order(other)));
  return {
    mine: job,
    cronJob,
    before: earlier.find((each) => (each.status?.active ?? 0) > 0)?.metadata.name,
    unfinished: earlier.filter((each) => (each.status?.active ?? 0) === 0).flatMap((each) => unfinishedOf(each) ?? []),
  };
}

const marking = (namespace: string, job: string, mark?: string): string[] =>
  ['annotate', 'job', job, '-n', namespace, ...(mark === undefined ? [`${UPGRADE_MARK}-`] : ['--overwrite', `${UPGRADE_MARK}=${mark}`])];

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const logged = (log: (line: string) => void): Reporter => ({
  started: () => undefined,
  alreadyDone: () => undefined,
  line: (_step, text) => log(text),
  done: () => undefined,
  failed: () => undefined,
});

export async function selfUpgrade(deps: SelfUpgradeDeps): Promise<boolean> {
  const call = deps.fetch ?? fetch;
  const log = deps.log ?? ((line: string) => console.log(line));
  const headers = async () => ({ 'X-Instance-Id': deps.root.instanceId, Authorization: `Bearer ${await deps.root.token()}` });
  const { name, namespace, current, dataVersion: installed } = deps.release;
  const wait = deps.wait ?? reopening();
  const ctx = { cluster: deps.cluster };
  const progress: Progress = { line: log };
  const ofRoot = (doing: string, ask: () => Promise<Response>): Promise<Response> =>
    untilAnswered(ask, wait, (why, seconds) => log(`root isn't answering when this instance ${doing} (${why}); asking again in ${seconds} s`));

  const reporter = new InstanceReporter({ root: deps.root, fetch: call, wait, log });
  const report = async (status: InstanceStatus, detail: string, imageTag?: string, dataVersion = installed, revision?: number): Promise<void> => {
    const answer = await reporter.status({ status, detail, imageTag, dataVersion, revision });
    if (!answer.ok) log(`root refused hearing that this instance is ${status} (${answer.status}): ${answer.error}`);
  };
  const runs = (): Promise<number> => releaseRevision(ctx, { release: name, namespace });

  const { mine, cronJob, before, unfinished } = await checkIns(deps.cluster, namespace, deps.release.pod);
  if (before) {
    log(`the check-in ${before} started before this one and is still upgrading this Koala, so this one leaves it to it`);
    return true;
  }
  let diedHere: DiedOn | undefined;
  for (const ended of unfinished) {
    if (ended.to !== current) {
      await report('failed', UPGRADE_WORDS.endedUnfinished(ended.from, ended.to, ended.job));
      diedHere = { target: ended.to, at: (deps.now ?? (() => new Date()))().toISOString() };
      await deps.cluster.kubectl(['annotate', 'cronjob', cronJob, '-n', namespace, '--overwrite', `${UPGRADE_FAILED_MARK}=${diedHere.target} ${diedHere.at}`]);
    }
    await deps.cluster.kubectl(marking(namespace, ended.job));
  }

  const asked = await ofRoot('asks which release to run', async () => call(`${deps.root.url}/api/instances/release`, { headers: await headers() }));
  if (!asked.ok) throw new Error(`root did not say which release this instance should run (${asked.status}): ${await asked.text()}`);
  const wanted = await asked.json() as Released;
  if (wanted.imageTag === current) {
    await report('installing', UPGRADE_WORDS.running(current), current, installed, await runs());
    return true;
  }
  const wantedData = wanted.dataVersion ?? 0;
  if (wantedData < installed) {
    await report('failed', UPGRADE_WORDS.belowData(wanted.imageTag, installed));
    return false;
  }

  if (wanted.digest && !DIGEST.test(wanted.digest)) {
    await report('failed', UPGRADE_WORDS.notADigest(wanted.digest, wanted.imageTag));
    return false;
  }
  const died = diedHere ?? await upgradeThatDied(deps.cluster, namespace, cronJob);
  if (died?.target === wanted.imageTag && !(wanted.askedAt && wanted.askedAt > died.at)) {
    log(`the upgrade to ${wanted.imageTag} died before it finished at ${died.at}, so this check-in does not try it again until root names a newer release or the owner asks for an update`);
    return true;
  }

  const upgrading = async (): Promise<boolean> => {
    const chart = await ofRoot(`downloads the chart for ${wanted.imageTag}`, () => call(wanted.chartUrl));
    if (!chart.ok) throw new Error(`root's chart for ${wanted.imageTag} could not be downloaded (${chart.status})`);
    const bytes = Buffer.from(await chart.arrayBuffer());
    if (wanted.chartSha256 && createHash('sha256').update(bytes).digest('hex') !== wanted.chartSha256) {
      await report('failed', UPGRADE_WORDS.wrongChart(wanted.imageTag));
      return false;
    }

    return withScratch('self-upgrade', async (dir) => {
      const chartFile = join(dir, 'chart.tgz');
      await writeFile(chartFile, bytes);
      const release: ChartRelease = {
        release: name,
        namespace,
        chart: chartFile,
        values: ['--reset-then-reuse-values', '--set', `image.tag=${wanted.imageTag}`, '--set-string', `image.digest=${wanted.digest ?? ''}`],
        inputs: chartInputs([bytes, wanted.imageTag, wanted.digest ?? '']),
      };
      const room = await upgradeRoom(deps.cluster, release);
      if (!room.fits) await report('installing', 'unmeasured' in room ? UPGRADE_WORDS.unmeasured(current, wanted.imageTag, room.unmeasured) : UPGRADE_WORDS.withoutRoom(current, wanted.imageTag, room.unclaimed > 0 ? sizeOf(room.unclaimed) : undefined, sizeOf(room.needs)));
      const placed: ChartRelease = { ...release, values: [...release.values, '--set', `upgrade.sideBySide=${room.fits}`] };
      const upgraded = await runSteps([chartStep({ id: 'upgrade', title: UPGRADE_WORDS.upgrading(current, wanted.imageTag) }, placed)], ctx, logged(log)).then(
        (): Ended => ({ state: 'done' }),
        (err: unknown): Ended => {
          if (err instanceof StepFailed) return { state: 'hopeless', reason: err.why };
          throw err;
        },
      );
      if (upgraded.state === 'done') {
        await report('installing', UPGRADE_WORDS.upgraded(wanted.imageTag), wanted.imageTag, wantedData, await runs());
        return true;
      }
      if (wantedData > installed) {
        log(`the upgrade to ${wanted.imageTag} cannot finish: ${upgraded.reason}; it is not rolled back to ${current}, which cannot run the data it may have moved forward`);
        await report('failed', withWhy(UPGRADE_WORDS.keptForData(wanted.imageTag, current, wantedData), upgraded.reason), undefined, wantedData);
        return false;
      }
      log(`the upgrade to ${wanted.imageTag} cannot finish: ${upgraded.reason}; rolling back to ${current}`);
      const back = await deps.cluster.helm(['rollback', name, '-n', namespace])
        .then(() => followRelease(ctx, release, `the rollback to ${current}`, progress))
        .then((): Ended => ({ state: 'done' }), (err: Error): Ended => ({ state: 'hopeless', reason: err.message }));
      await report('failed', back.state === 'done'
        ? withWhy(UPGRADE_WORDS.rolledBack(wanted.imageTag, current), upgraded.reason)
        : withWhy(UPGRADE_WORDS.notRolledBack(wanted.imageTag, current), `${upgraded.reason}; rolling back: ${back.reason}`));
      return false;
    });
  };
  await deps.cluster.kubectl(marking(namespace, mine, `${current} ${wanted.imageTag}`));
  await report('installing', UPGRADE_WORDS.upgrading(current, wanted.imageTag));
  let ended: boolean;
  try {
    ended = await upgrading();
  } catch (err) {
    await report('failed', withWhy(UPGRADE_WORDS.stopped(current, wanted.imageTag), reasonOf(err)));
    ended = false;
  }
  await deps.cluster.kubectl(marking(namespace, mine));
  return ended;
}

export async function selfUpgradeStep(env: Readonly<Record<string, string | undefined>>, serviceAccountDir?: string, log?: (line: string) => void): Promise<boolean> {
  const settings = selfUpgradeSettingsFrom(env, serviceAccountDir);
  const access = clusterAccessFrom(settings.clusters, { role: settings.role.role });
  const { url, instanceId, ownerId, publicUrl, client } = settings.root;
  const rootClient = new RootClient({ kind: 'instance', clientId: instanceId, rootUrl: url, publicUrl, owner: ownerId, keys: client.keys, registrationCode: client.registrationCode });
  rootClient.keepRegistering(log ?? ((line) => console.log(line)));
  return selfUpgrade({ root: { url, instanceId, token: () => rootClient.serviceToken() }, release: settings.release, cluster: access.chartCluster(access.own()), ...(log ? { log } : {}) });
}

if (process.argv[1]?.endsWith('self-upgrade.ts')) {
  selfUpgradeStep(process.env).then((ok) => { process.exitCode = ok ? 0 : 1; }, (err: Error) => { console.error(err.message); process.exitCode = 1; });
}
