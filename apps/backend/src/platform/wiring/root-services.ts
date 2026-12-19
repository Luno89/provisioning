import { join } from 'node:path';
import { composeEndedSince, composeProvider, composeRestarts, composeStep, type ComposeContext, type ComposeProject, type Progress, type Restarts, type Step, type StepState } from '@koala/provision';
import { answersHttp } from './dependencies.js';
import { rootCaddyStep, type CaddyAdmin } from '@koala/environments/caddy';
import { composedMongoAdmin, MONGO_TITLE, mongoStep } from '@koala/environments/mongo';
import { TEMPORAL_TITLE, temporalJwksStep, temporalSetUpStep, temporalStep, temporalTlsStep, type FilesOwner, type TemporalAt } from '@koala/environments/temporal';

export type { FilesOwner } from '@koala/environments/temporal';

export const ROOT_SERVICE_NAMES = ['temporal-keys', 'temporal', 'mongo', 'headscale', 'registry', 'caddy', 'mailpit'] as const;
export type RootServiceName = typeof ROOT_SERVICE_NAMES[number];

export interface RootServices {
  program: ComposeProject['program'];
  project?: string;
  tlsOwner?: FilesOwner;
  temporal: TemporalAt & { files: string[]; jwksFile: string };
  mongo: { files: string[]; address: string };
  headscale: { files: string[]; url: string };
  registry: { files: string[]; push: string };
  caddy: { files: string[]; admin: CaddyAdmin; caddyfile: string; routes: string[] };
  mailpit: { files: string[]; smtp: string; api: string };
}

export type RootServicePlaces = Omit<RootServices, 'program' | 'tlsOwner' | 'temporal'> & { temporal: Omit<RootServices['temporal'], 'key'> };

export function rootServicesIn(repo: string): RootServicePlaces {
  return {
    temporal: {
      files: [join(repo, 'docker-compose.temporal.yml')],
      address: '127.0.0.1:7233',
      namespace: 'default',
      tlsDir: join(repo, 'apps/backend/data/temporal-tls'),
      jwksFile: join(repo, 'apps/backend/data/temporal-keys/temporal-jwks.json'),
    },
    mongo: { files: [join(repo, 'docker-compose.mongo.yml')], address: '127.0.0.1:27017' },
    headscale: { files: [join(repo, 'docker-compose.headscale.yml')], url: 'http://127.0.0.1:8080' },
    registry: { files: [join(repo, 'docker-compose.registry.yml')], push: '127.0.0.1:5000' },
    caddy: {
      files: [join(repo, 'docker-compose.caddy.yml')],
      admin: { socket: '/run/koala-caddy/admin.sock' },
      caddyfile: join(repo, 'Caddyfile'),
      routes: ['apps', 'instances', 'instance-sites'].map((inner) => join(repo, 'apps', 'backend', 'data', 'caddy', inner)),
    },
    mailpit: { files: [join(repo, 'docker-compose.mailpit.yml')], smtp: '127.0.0.1:1025', api: 'http://127.0.0.1:8025' },
  };
}

export function rootServicesAt(places: RootServicePlaces, program: ComposeProject['program'], temporalKey: () => string, tlsOwner?: FilesOwner): RootServices {
  return { ...places, program, temporal: { ...places.temporal, key: temporalKey }, ...(tlsOwner ? { tlsOwner } : {}) };
}

const project = (services: RootServices, files: string[]): ComposeProject => ({
  program: services.program,
  files,
  ...(services.project !== undefined ? { project: services.project } : {}),
});

export function httpAnswers(url: string): () => Promise<StepState> {
  return async () => {
    await answersHttp(url)();
    return { done: true };
  };
}

function stepsOf(services: RootServices, name: RootServiceName): Step<ComposeContext>[] {
  const keys = [temporalTlsStep(services.temporal.tlsDir, services.tlsOwner), temporalJwksStep(services.temporal.jwksFile, services.temporal.key)];
  switch (name) {
    case 'temporal-keys':
      return keys;
    case 'temporal':
      return [...keys, temporalStep(composeProvider(TEMPORAL_TITLE, project(services, services.temporal.files)), services.temporal), temporalSetUpStep<ComposeContext>(services.temporal)];
    case 'mongo':
      return [mongoStep(composeProvider(MONGO_TITLE, project(services, services.mongo.files)), () => services.mongo.address, composedMongoAdmin(project(services, services.mongo.files)))];
    case 'headscale':
      return [composeStep({ id: 'headscale', title: 'Headscale, the mesh\'s coordination server', compose: project(services, services.headscale.files), answers: httpAnswers(`${services.headscale.url}/health`) })];
    case 'caddy':
      return [rootCaddyStep(composeProvider('Caddy', project(services, services.caddy.files)), { admin: () => services.caddy.admin, caddyfile: services.caddy.caddyfile, routes: services.caddy.routes })];
    case 'registry':
      return [composeStep({ id: 'registry', title: 'The image registry for instances', compose: project(services, services.registry.files), answers: httpAnswers(`http://${services.registry.push}/v2/`) })];
    case 'mailpit':
      return [composeStep({ id: 'mailpit', title: 'Mailpit, the mailbox dev\'s root sends its mail to', compose: project(services, services.mailpit.files), answers: httpAnswers(`${services.mailpit.api}/api/v1/info`) })];
  }
}

const COMPOSED = ['temporal', 'mongo', 'headscale', 'registry', 'caddy'] as const satisfies readonly RootServiceName[];

export function rootComposeProjects(places: RootServicePlaces, program: ComposeProject['program']): ComposeProject[] {
  return COMPOSED.map((name) => ({ program, files: places[name].files }));
}

export async function rootServicesRestarts(ctx: ComposeContext, projects: readonly ComposeProject[]): Promise<Restarts> {
  const read = await Promise.all(projects.map((compose) => composeRestarts(ctx, compose)));
  return new Map(read.flatMap((restarts) => [...restarts]));
}

export async function rootServiceEnded(ctx: ComposeContext, projects: readonly ComposeProject[], before: Restarts, progress: Progress): Promise<string | undefined> {
  for (const compose of projects) {
    const ended = await composeEndedSince(ctx, compose, before, progress);
    if (ended !== undefined) return ended;
  }
  return undefined;
}

export function rootServiceSteps(services: RootServices, names: readonly RootServiceName[]): Step<ComposeContext>[] {
  const steps = names.flatMap((name) => stepsOf(services, name));
  return steps.filter((step, at) => steps.findIndex((other) => other.id === step.id) === at);
}

const USAGE = `usage: root-services.ts --compose <compose program> <${ROOT_SERVICE_NAMES.join('|')}>...`;

const isServiceName = (name: string): name is RootServiceName => (ROOT_SERVICE_NAMES as readonly string[]).includes(name);

export function rootServicesAsked(argv: readonly string[]): { program: ComposeProject['program']; names: RootServiceName[] } {
  const at = argv.indexOf('--compose');
  const words = at >= 0 ? (argv[at + 1] ?? '').split(' ').filter((word) => word !== '') : [];
  const [first, ...rest] = words;
  if (first === undefined) throw new Error(`name the compose program to run them with; ${USAGE}`);
  const names = argv.filter((_arg, index) => index !== at && index !== at + 1);
  if (names.length === 0) throw new Error(`name at least one service; ${USAGE}`);
  const unknown = names.find((name) => !isServiceName(name));
  if (unknown !== undefined) throw new Error(`${unknown} is not one of root's services; ${USAGE}`);
  return { program: [first, ...rest], names: names.filter(isServiceName) };
}
