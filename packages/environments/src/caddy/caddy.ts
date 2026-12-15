import { request } from 'node:http';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serviceStep, type Progress, type Provider, type ServiceContext, type ServiceStep, type Step, type StepState, type WipeScope } from '@koala/provision';
import { containerProvider, containersOn, throwawayLabel, type ContainerContext } from '@koala/provision/testing';
import { defineDependency } from '../dependency.js';
import { gone, readOr } from '../run.js';
import { wipeScoped } from '../wipe.js';

export const CADDY_TITLE = 'Caddy, answering on its admin API';

export const ROOT_CADDY_ADMIN_SOCKET = 'unix//run/caddy-admin/admin.sock|0660';

export type CaddyAdmin = { socket: string } | { url: string };

export interface Answer { status: number; body: string }

export function caddyAdminAnswer(admin: CaddyAdmin, method: string, path: string, body?: string, headers: Record<string, string> = {}): Promise<Answer> {
  if ('url' in admin) {
    return fetch(`${admin.url}${path}`, { method, headers, ...(body !== undefined ? { body } : {}) }).then(async (answer) => ({ status: answer.status, body: await answer.text() }));
  }
  return new Promise((done, failed) => {
    const asked = request({ socketPath: admin.socket, method, path, headers }, (answer) => {
      let said = '';
      answer.setEncoding('utf8');
      answer.on('data', (chunk: string) => { said += chunk; });
      answer.on('end', () => { done({ status: answer.statusCode ?? 0, body: said }); });
      answer.on('error', failed);
    });
    asked.on('error', failed);
    asked.end(body);
  });
}

export const loadCaddyfile = (admin: CaddyAdmin, caddyfile: string): Promise<Answer> =>
  caddyAdminAnswer(admin, 'POST', '/load', caddyfile, { 'Content-Type': 'text/caddyfile', 'Cache-Control': 'must-revalidate' });

const UNIX_SOCKET_PATH_BYTES = 107;

const PERMANENT_CODES: ReadonlySet<string> = new Set(['ENAMETOOLONG', 'EACCES', 'EPERM', 'ENOTDIR', 'EINVAL']);

export function socketPathProblem(socket: string): string | undefined {
  const bytes = Buffer.byteLength(socket);
  return bytes > UNIX_SOCKET_PATH_BYTES ? `Caddy's admin socket would be ${socket}, which is ${bytes} bytes, and a unix socket's path holds at most ${UNIX_SOCKET_PATH_BYTES}; the test folder root (TMPDIR) is too long for a unix socket, so run the tests with a shorter TMPDIR` : undefined;
}

export function adminFailureOf(error: unknown, admin: CaddyAdmin): Error | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !PERMANENT_CODES.has(code)) return undefined;
  return new Error(`Caddy's admin API at ${'socket' in admin ? admin.socket : admin.url} cannot be reached by waiting (${code}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
}

export function caddyAnswers(admin: CaddyAdmin): () => Promise<StepState> {
  return async () => {
    const problem = 'socket' in admin ? socketPathProblem(admin.socket) : undefined;
    if (problem) throw new Error(problem);
    const answer = await caddyAdminAnswer(admin, 'GET', '/config/').catch((err: unknown) => { throw adminFailureOf(err, admin) ?? err; });
    if (answer.status !== 200) throw Object.assign(new Error(`it answered ${answer.status}`), { status: answer.status });
    return { done: true };
  };
}

export function caddyStep<Context extends ServiceContext>(provider: Provider<Context>, admin: () => CaddyAdmin): ServiceStep<Context> {
  return serviceStep({ id: 'caddy', title: CADDY_TITLE, provider, answers: () => caddyAnswers(admin())() });
}

export interface RootCaddy {
  admin: () => CaddyAdmin;
  caddyfile: string;
  routes: readonly string[];
}

async function routesTaken(caddy: RootCaddy, scope: WipeScope): Promise<string[]> {
  const taken = wipeScoped(scope, 'remove every route');
  const routes: string[] = [];
  for (const folder of caddy.routes) routes.push(...taken(await readOr(() => readdir(folder), gone) ?? []).map((name) => join(folder, name)));
  return routes;
}

export function caddyGone<Context>(caddy: RootCaddy): (ctx: Context, scope: WipeScope) => Promise<StepState> {
  return async (_ctx, scope) => {
    const left = await routesTaken(caddy, scope);
    return left.length === 0 ? { done: true } : { done: false, why: `still there: ${left.join(', ')}` };
  };
}

export function caddyWipe<Context>(caddy: RootCaddy): (ctx: Context, progress: Progress, scope: WipeScope) => Promise<void> {
  return async (_ctx, progress, scope) => {
    const removed = await routesTaken(caddy, scope);
    for (const route of removed) await rm(route, { recursive: true, force: true });
    const answer = await loadCaddyfile(caddy.admin(), await readFile(caddy.caddyfile, 'utf8'));
    if (answer.status !== 200) throw new Error(`Caddy refused its base config from ${caddy.caddyfile} (${answer.status}): ${answer.body.trim()}`);
    if (scope.mark === undefined) {
      progress.line(`removed every person's route and reloaded the base config${removed.length > 0 ? ` (${removed.join(', ')})` : ' (there were none)'}`);
      return;
    }
    progress.line(removed.length > 0 ? `removed the routes stamped ${scope.mark}: ${removed.join(', ')}; reloaded the base config` : `the routes stamped ${scope.mark}: none to remove; reloaded the base config`);
  };
}

export type CaddyStep<Context> = Step<Context> & Required<Pick<Step<Context>, 'wipe' | 'gone' | 'ended'>>;

export function rootCaddyStep<Context extends ServiceContext>(provider: Provider<Context>, caddy: RootCaddy): CaddyStep<Context> {
  return { ...caddyStep(provider, caddy.admin), wipe: caddyWipe(caddy), gone: caddyGone(caddy) };
}

export type CaddyPlace = { image: string; name: string; folder: string; caddyfile: string; tls: string; env: string; args: string };

const PLACE_KEYS = ['image', 'name', 'folder', 'caddyfile', 'tls', 'env', 'args'] as const;

export function caddyPlaceOf(place: Readonly<Record<string, string>>): CaddyPlace {
  const { image, name, folder, caddyfile, tls, env, args } = place;
  if (image === undefined || name === undefined || folder === undefined || caddyfile === undefined || tls === undefined || env === undefined || args === undefined) {
    throw new Error(`a Caddy container is placed by its ${PLACE_KEYS.join(', ')}; ${JSON.stringify(place)} lacks ${PLACE_KEYS.filter((key) => place[key] === undefined).join(', ')}`);
  }
  return { image, name, folder, caddyfile, tls, env, args };
}

export const ROOT_CADDY_FOLDERS = ['tls', 'apps', 'instances', 'instance-sites', 'log', 'admin'] as const;

export interface CaddyMount { folder: (typeof ROOT_CADDY_FOLDERS)[number]; inside: string; writable: boolean }

export const ROOT_CADDYFILE_INSIDE = '/etc/caddy/Caddyfile';

export const ROOT_CADDY_MOUNTS: readonly CaddyMount[] = [
  { folder: 'tls', inside: '/etc/caddy/tls', writable: false },
  { folder: 'apps', inside: '/etc/caddy/apps', writable: false },
  { folder: 'instances', inside: '/etc/caddy/instances', writable: false },
  { folder: 'instance-sites', inside: '/etc/caddy/instance-sites', writable: false },
  { folder: 'admin', inside: '/run/caddy-admin', writable: true },
  { folder: 'log', inside: '/var/log/caddy', writable: true },
];

const recordOfStrings = (text: string, what: string): Record<string, string> => {
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== 'string')) throw new Error(`a Caddy container's ${what} is a JSON object of strings; ${text} is not`);
  return parsed as Record<string, string>;
};

export const caddyAdminOf = (place: CaddyPlace): { socket: string } => ({ socket: join(place.folder, 'admin', 'admin.sock') });

export interface CaddyContainer extends Provider<ContainerContext> {
  place: CaddyPlace;
  admin(): CaddyAdmin;
  remove(ctx: ContainerContext, progress: Progress): Promise<void>;
}

async function prepare(place: CaddyPlace): Promise<void> {
  for (const inner of ROOT_CADDY_FOLDERS) await mkdir(join(place.folder, inner), { recursive: true });
  await copyFile(place.caddyfile, join(place.folder, 'Caddyfile'));
  await writeFile(join(place.folder, 'tls', 'koala.caddy'), place.tls);
}

export function caddyContainer(place: CaddyPlace): CaddyContainer {
  const problem = socketPathProblem(caddyAdminOf(place).socket);
  if (problem) throw new Error(problem);
  const args = JSON.parse(place.args) as string[];
  const env = recordOfStrings(place.env, 'env');
  const inside = containerProvider({
    name: place.name,
    image: place.image,
    run: [
      ...throwawayLabel(), ...args,
      ...Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
      '-v', `${join(place.folder, 'Caddyfile')}:${ROOT_CADDYFILE_INSIDE}:ro,z`,
      ...ROOT_CADDY_MOUNTS.flatMap((mount) => ['-v', `${join(place.folder, mount.folder)}:${mount.inside}:${mount.writable ? 'z' : 'ro,z'}`]),
    ],
    command: ['caddy', 'run', '--adapter', 'caddyfile', '--config', '/etc/caddy/Caddyfile'],
  });
  return {
    place,
    admin: () => caddyAdminOf(place),
    running: inside.running,
    async start(ctx, progress, unanswered) {
      await prepare(place);
      await inside.start(ctx, progress, unanswered);
    },
    ended: inside.ended,
    async remove(ctx, progress) {
      await containersOn(ctx.commands).remove(place.name);
      await rm(place.folder, { recursive: true, force: true });
      progress.line(`removed the container ${place.name} and ${place.folder}`);
    },
  };
}

export function caddyContainerStep(caddy: CaddyContainer): CaddyStep<ContainerContext> & Required<Pick<Step<ContainerContext>, 'remove'>> {
  const { place } = caddy;
  return {
    ...rootCaddyStep(caddy, { admin: caddy.admin, caddyfile: join(place.folder, 'Caddyfile'), routes: ['apps', 'instances', 'instance-sites'].map((inner) => join(place.folder, inner)) }),
    remove: (ctx, progress) => caddy.remove(ctx, progress),
  };
}

export const CADDY_DESCRIPTION = 'caddy';

export const caddy = defineDependency<CaddyPlace>({ id: CADDY_DESCRIPTION, module: '@koala/environments/caddy', title: CADDY_TITLE, placeOf: caddyPlaceOf, step: (place) => caddyContainerStep(caddyContainer(place)) });
