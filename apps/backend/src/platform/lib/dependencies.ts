import { temporaryStatus } from '@koala/engine-core/failures';
export { failureOf, GONE_STATUSES, NAME_NOT_FOUND, refusedByServer, statusFailure, stillDown, temporaryStatus, tokenAlreadyGone, type Failure } from '@koala/engine-core/failures';
import type { BackendSettings, ClusterWorkerSettings, EngineWorkerSettings, HostWorkerSettings, KoalaProcess, MemoryIndex, WebToolSettings } from './settings.js';
import { koalasClusterId, ownReach } from '../../infrastructure/lib/cluster-places.js';

export type DependencyId =
  | 'mongo' | 'temporal' | 'cluster' | 'minio' | 'gitea' | 'infisical' | 'registry'
  | 'huggingface' | 'searxng' | 'crawl4ai' | 'quickwit' | 'qdrant' | 'tei' | 'root' | 'collector' | 'twilio' | 'ovhcloud' | 'ovh-object-storage';

export interface DependencyDescription {
  name: string;
  checkedBy: string;
}

export const DEPENDENCIES: { readonly [D in DependencyId]: DependencyDescription } = {
  mongo: { name: 'the database', checkedBy: 'a ping on the connection this process holds, and the driver\'s own heartbeats' },
  temporal: { name: 'Temporal', checkedBy: 'asking its frontend for its system information' },
  cluster: { name: 'this Koala\'s own cluster (Kubernetes)', checkedBy: 'GET /readyz on its API server, through ClusterAccess; on root also each of its node ports taking a connection on root\'s loopback' },
  minio: { name: 'file storage (MinIO)', checkedBy: 'GET /minio/health/ready' },
  gitea: { name: 'Gitea', checkedBy: 'GET /api/healthz' },
  infisical: { name: 'Infisical', checkedBy: 'GET /api/status' },
  registry: { name: 'the image registry', checkedBy: 'GET /v2/, which answers whoever asks, signed in or not' },
  huggingface: { name: 'Hugging Face', checkedBy: 'GET https://huggingface.co/api/models?limit=1' },
  searxng: { name: 'web search (SearXNG)', checkedBy: 'GET /healthz' },
  crawl4ai: { name: 'page reading (Crawl4AI)', checkedBy: 'GET /health' },
  quickwit: { name: 'the memory index\'s words (Quickwit)', checkedBy: 'GET /health/readyz' },
  qdrant: { name: 'the memory index\'s meanings (Qdrant)', checkedBy: 'GET /readyz' },
  tei: { name: 'the memory index\'s embeddings (TEI)', checkedBy: 'GET /health' },
  root: { name: 'Koala\'s root', checkedBy: 'whether this instance\'s connection to root is open, and for its cluster worker GET /oidc/.well-known/openid-configuration' },
  collector: { name: 'the telemetry collector', checkedBy: 'whether its OTLP receiver answers' },
  twilio: { name: 'Twilio, which sends sign-in codes by SMS', checkedBy: 'GET https://api.twilio.com/2010-04-01, and every code it is asked to send' },
  ovhcloud: { name: 'OVHcloud\'s API', checkedBy: 'GET /1.0/auth/time on each of its API hosts (Europe, Canada and the US), and every call Koala makes to it' },
  'ovh-object-storage': { name: 'OVHcloud Object Storage, where root\'s backups are kept', checkedBy: 'GET on the S3 endpoint of every root backed up there, and every check of its backup keys' },
};

export const DEPENDENCY_IDS = Object.keys(DEPENDENCIES) as DependencyId[];

export const isDependencyId = (value: unknown): value is DependencyId =>
  typeof value === 'string' && (DEPENDENCY_IDS as string[]).includes(value);


export interface DependencyReporter {
  failed(dependency: DependencyId, error: unknown): unknown;
  answered(dependency: DependencyId): void;
}

const sinceAt = (since: string): string => `${new Date(since).toISOString().slice(11, 16)} UTC`;

export class DependencyDownError extends Error {
  readonly status = 503;

  constructor(
    readonly dependency: DependencyId,
    readonly since: string,
    readonly reason: string,
    options: { cause?: unknown } = {},
  ) {
    super(`${DEPENDENCIES[dependency].name.replace(/^./, (first) => first.toUpperCase())} isn't answering since ${sinceAt(since)}: ${reason}`, options);
    this.name = 'DependencyDownError';
  }
}

export const thrownFor = (reporter: DependencyReporter | undefined, dependency: DependencyId, error: unknown): unknown =>
  reporter?.failed(dependency, error) ?? error;

export type DependencyState =
  | { state: 'answering' }
  | { state: 'down'; since: string; reason: string }
  | { state: 'refused'; since: string; reason: string };

export interface DependencyRefusals {
  refused(dependency: DependencyId, reason: string): void;
}

export interface DependencyStateRow {
  process: KoalaProcess;
  dependency: DependencyId;
  state: DependencyState['state'];
  since?: string | undefined;
  reason?: string | undefined;
  at: string;
}

export interface DependencyDown {
  dependency: DependencyId;
  name: string;
  since: string;
  reason: string;
  process: KoalaProcess;
  where?: string | undefined;
  refused?: true | undefined;
}

export const answerFailure = (status: number, retryAfter?: string | null): Error =>
  Object.assign(new Error(`it answered ${status}`), { status, ...(retryAfter ? { retryAfter } : {}) });

export function reportStatus(reporter: DependencyReporter, dependency: DependencyId, status: number, retryAfter?: string | null): void {
  if (temporaryStatus(status)) reporter.failed(dependency, answerFailure(status, retryAfter));
  else reporter.answered(dependency);
}

export function reportingFetch(reporter: DependencyReporter, dependency: DependencyId, doFetch: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    let response: Response;
    try {
      response = await doFetch(input, init);
    } catch (err) {
      throw thrownFor(reporter, dependency, err);
    }
    reportStatus(reporter, dependency, response.status, response.headers.get('retry-after'));
    return response;
  }) as typeof fetch;
}

type AnyProcessSettings = BackendSettings | HostWorkerSettings | ClusterWorkerSettings | EngineWorkerSettings;

const sendsTelemetry = (settings: AnyProcessSettings): boolean =>
  Boolean(settings.telemetry.otlpEndpoint) || ownReach(settings.clusters.here) !== undefined;

const webDependencies = (web: WebToolSettings): DependencyId[] =>
  [...(web.searxngUrl ? ['searxng' as const] : []), ...(web.crawl4aiUrl ? ['crawl4ai' as const] : [])];

export const HUGGING_FACE_CHECK = 'https://huggingface.co/api/models?limit=1';

export const TWILIO_API = 'https://api.twilio.com';

export const OVH_API_HOSTS = { eu: 'https://eu.api.ovh.com/1.0', ca: 'https://ca.api.ovh.com/1.0', us: 'https://api.us.ovhcloud.com/1.0' } as const;

export const OVH_API_CHECKS: readonly string[] = Object.values(OVH_API_HOSTS).map((host) => `${host}/auth/time`);

export const TWILIO_CHECK = `${TWILIO_API}/2010-04-01`;

const sendsBySms = (settings: BackendSettings): DependencyId[] =>
  settings.twilio !== undefined && !('off' in settings.twilio) ? ['twilio'] : [];

export const MEMORY_INDEX_DEPENDENCIES = ['quickwit', 'qdrant', 'tei'] as const satisfies readonly DependencyId[];

export interface Reaching {
  fetch: typeof fetch;
  failed(error: unknown): unknown;
}

export interface MemoryIndexReach {
  index: MemoryIndex['index'] & Reaching;
  vectors: MemoryIndex['vectors'] & Reaching;
  embeddings: MemoryIndex['embeddings'] & Reaching;
}

export const reachingDependency = (reporter: DependencyReporter, dependency: DependencyId, doFetch: typeof fetch): Reaching => ({
  fetch: reportingFetch(reporter, dependency, doFetch),
  failed: (error) => thrownFor(reporter, dependency, error),
});

export const reachingMemoryIndex = (index: MemoryIndex, reporter: DependencyReporter, doFetch: typeof fetch): MemoryIndexReach => ({
  index: { ...index.index, ...reachingDependency(reporter, 'quickwit', doFetch) },
  vectors: { ...index.vectors, ...reachingDependency(reporter, 'qdrant', doFetch) },
  embeddings: { ...index.embeddings, ...reachingDependency(reporter, 'tei', doFetch) },
});

export function dependenciesOf(settings: AnyProcessSettings): DependencyId[] {
  const always: DependencyId[] = ['mongo', 'temporal', ...(sendsTelemetry(settings) ? ['collector' as const] : [])];
  const ownCluster: DependencyId[] = koalasClusterId(settings.clusters.here) ? ['cluster'] : [];
  switch (settings.koalaProcess) {
    case 'backend': {
      if (settings.tenant) return [...always, ...ownCluster, 'minio', 'gitea', 'infisical', 'registry', 'huggingface', 'ovhcloud', ...webDependencies(settings.tenant.webTools), ...MEMORY_INDEX_DEPENDENCIES, 'root', ...sendsBySms(settings)];
      return [...always, ...(settings.clusters.here.root && typeof settings.clusters.rootKubeconfig === 'string' ? ['cluster' as const] : []), ...sendsBySms(settings)];
    }
    case 'worker-engine':
      return [...always, ...ownCluster, 'minio', 'gitea', 'infisical', 'registry', 'huggingface', ...webDependencies(settings.tenant.webTools), ...MEMORY_INDEX_DEPENDENCIES];
    case 'worker-cluster':
      return [...always, ...ownCluster, 'gitea', 'infisical', 'huggingface', ...(settings.role.instance ? ['root' as const] : [])];
    case 'worker-host':
      return settings.role.role === 'instance' ? [...always, 'ovhcloud', 'ovh-object-storage'] : always;
  }
}

export function downAcross(own: readonly DependencyDown[], rows: readonly DependencyStateRow[]): DependencyDown[] {
  const elsewhere = rows.flatMap((row): DependencyDown[] => {
    if (row.state === 'answering' || row.process === 'backend') return [];
    return [{ dependency: row.dependency, name: DEPENDENCIES[row.dependency].name, since: row.since ?? row.at, reason: row.reason ?? 'no reason was recorded', process: row.process, ...(row.state === 'refused' ? { refused: true as const } : {}) }];
  });
  return [...own, ...elsewhere].sort((a, b) => a.since.localeCompare(b.since) || a.process.localeCompare(b.process));
}

export interface MinioPlace {
  endPoint: string;
  port: number;
  useSSL: boolean;
}

export const minioHealthUrl = (at: MinioPlace): string => `${at.useSSL ? 'https' : 'http'}://${at.endPoint}:${at.port}/minio/health/ready`;
