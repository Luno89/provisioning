import { until, type Judged, type Source } from '@koala/engine-core/until';
import { apiPath } from '@koala/engine-core/url-path';
import { rolledOut, type ClusterWatch, type Listed } from '@koala/provision';

export type MongoHeard = { answered: true } | { failed: { code?: unknown; message: string } };

export interface SetupWaitsDeps {
  cluster: ClusterWatch;
  namespace: string;
  mongo: Source<MongoHeard>;
  say?: ((what: string, waiting: string) => void) | undefined;
}

interface JobLike {
  metadata?: { name?: string };
  status?: { succeeded?: number; conditions?: Array<{ type?: string; status?: string; reason?: string; message?: string }> };
}

const AUTHENTICATION_FAILED = 18;

const failure = (job: JobLike) => job.status?.conditions?.find((condition) => condition.type === 'Failed' && condition.status === 'True');

function mongoAnswered(heard: MongoHeard): Judged<true> {
  if ('answered' in heard) return { done: true };
  if (heard.failed.code === AUTHENTICATION_FAILED) return { hopeless: `it refused its own password: ${heard.failed.message}` };
  return { waiting: heard.failed.message };
}

const jobFinished = (name: string, step: string) => (listed: Listed): Judged<true> => {
  const job = listed.items.find((item) => item.metadata?.name === name) as JobLike | undefined;
  if (!job) return { waiting: `${name}: not found yet, helm has not made it` };
  if ((job.status?.succeeded ?? 0) > 0) return { done: true };
  const failed = failure(job);
  if (failed) return { hopeless: `${name} failed, so ${step} cannot run after it: ${failed.message ?? failed.reason ?? 'its pod ended in failure'}` };
  return { waiting: `${name}: ${(job.status?.conditions ?? []).map((condition) => `${condition.type}=${condition.status}`).join(', ') || 'running, not succeeded yet'}` };
};

export async function setupWaits(step: string, after: readonly string[], deps: SetupWaitsDeps): Promise<void> {
  const sayOf = (what: string) => (waiting: string) => deps.say?.(what, waiting);
  const mongo = `the instance's Mongo to answer before ${step}`;
  await until(mongo, deps.mongo, mongoAnswered, sayOf(mongo));
  const jobs = { kind: 'Job', path: apiPath`/apis/batch/v1/namespaces/${deps.namespace}/jobs` };
  for (const name of after) {
    const what = `${name} to finish before ${step}`;
    await rolledOut(deps.cluster, what, [jobs], jobFinished(name, step), sayOf(what));
  }
}
