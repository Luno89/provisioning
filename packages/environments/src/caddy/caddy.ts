import { request } from 'node:http';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serviceStep, type Progress, type Provider, type ServiceContext, type Step, type StepState, type WipeScope } from '@koala/provision';
import { containerProvider, containersOn, throwawayLabel, type ContainerContext } from '@koala/provision/testing';
import { defineDependency } from '../dependency.js';
import { gone, readOr } from '../run.js';

export const CADDY_TITLE = 'Caddy, answering on its admin API';

export const ROOT_CADDY_ADMIN_SOCKET = 'unix//run/caddy-admin/admin.sock|0666';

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

export function caddyAnswers(admin: CaddyAdmin): () => Promise<StepState> {
  return async () => {
    const answer = await caddyAdminAnswer(admin, 'GET', '/config/');
    if (answer.status !== 200) throw Object.assign(new Error(`it answered ${answer.status}`), { status: answer.status });
    return { done: true };
  };
}

export function caddyStep<Context extends ServiceContext>(provider: Provider<Context>, admin: () => CaddyAdmin): Step<Context> {
  return serviceStep({ id: 'caddy', title: CADDY_TITLE, provider, answers: () => caddyAnswers(admin())() });
}

export interface RootCaddy {
  admin: () => CaddyAdmin;
  caddyfile: string;
  routes: readonly string[];
}

export function caddyWipe<Context>(caddy: RootCaddy): (ctx: Context, progress: Progress, scope: WipeScope) => Promise<void> {
  return async (_ctx, progress, scope) => {
    if (scope.mark === '') throw new Error('a wipe scoped by an empty stamp would remove every route; name the stamp, or no scope to wipe everything');
    const removed: string[] = [];
    for (const folder of caddy.routes) {
      const names = await readOr(() => readdir(folder), gone) ?? [];
      for (const name of names.filter((one) => scope.mark === undefined || one.startsWith(scope.mark)).sort()) {
        await rm(join(folder, name), { recursive: true, force: true });
        removed.push(join(folder, name));
      }
    }
    const answer = await loadCaddyfile(caddy.admin(), await readFile(caddy.caddyfile, 'utf8'));
    if (answer.status !== 200) throw new Error(`Caddy refused its base config from ${caddy.caddyfile} (${answer.status}): ${answer.body.trim()}`);
    const which = scope.mark === undefined ? 'every route' : `the routes stamped ${scope.mark}`;
    progress.line(removed.length > 0 ? `removed ${which}: ${removed.join(', ')}; loaded the base config` : `${which}: none to remove; loaded the base config`);
  };
}

export type CaddyStep<Context> = Step<Context> & Required<Pick<Step<Context>, 'wipe'>>;

export function rootCaddyStep<Context extends ServiceContext>(provider: Provider<Context>, caddy: RootCaddy): CaddyStep<Context> {
  return { ...caddyStep(provider, caddy.admin), wipe: caddyWipe(caddy) };
}

export type CaddyPlace = { image: string; name: string; folder: string; caddyfile: string; tls: string; env: string; args: string };

const UNIX_SOCKET_PATH_BYTES = 107;

const PLACE_KEYS = ['image', 'name', 'folder', 'caddyfile', 'tls', 'env', 'args'] as const;

export function caddyPlaceOf(place: Readonly<Record<string, string>>): CaddyPlace {
  const { image, name, folder, caddyfile, tls, env, args } = place;
  if (image === undefined || name === undefined || folder === undefined || caddyfile === undefined || tls === undefined || env === undefined || args === undefined) {
    throw new Error(`a Caddy container is placed by its ${PLACE_KEYS.join(', ')}; ${JSON.stringify(place)} lacks ${PLACE_KEYS.filter((key) => place[key] === undefined).join(', ')}`);
  }
  const socket = join(folder, 'admin', 'admin.sock');
  if (Buffer.byteLength(socket) > UNIX_SOCKET_PATH_BYTES) throw new Error(`Caddy's admin socket would be ${socket}, which is ${Buffer.byteLength(socket)} bytes, and a unix socket's path holds at most ${UNIX_SOCKET_PATH_BYTES}; place Caddy in a shorter folder`);
  return { image, name, folder, caddyfile, tls, env, args };
}

export const ROOT_CADDY_FOLDERS = ['tls', 'apps', 'instances', 'instance-sites', 'log', 'admin'] as const;

const READ_ONLY = new Set(['tls', 'apps', 'instances', 'instance-sites']);

const recordOfStrings = (text: string, what: string): Record<string, string> => {
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== 'string')) throw new Error(`a Caddy container's ${what} is a JSON object of strings; ${text} is not`);
  return parsed as Record<string, string>;
};

export const caddyAdminOf = (place: CaddyPlace): CaddyAdmin => ({ socket: join(place.folder, 'admin', 'admin.sock') });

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
  const args = JSON.parse(place.args) as string[];
  const env = recordOfStrings(place.env, 'env');
  const inside = containerProvider({
    name: place.name,
    image: place.image,
    run: [
      ...throwawayLabel(), ...args,
      ...Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
      '-v', `${join(place.folder, 'Caddyfile')}:/etc/caddy/Caddyfile:ro,z`,
      ...ROOT_CADDY_FOLDERS.flatMap((inner) => ['-v', `${join(place.folder, inner)}:${inner === 'admin' ? '/run/caddy-admin' : inner === 'log' ? '/var/log/caddy' : `/etc/caddy/${inner}`}${READ_ONLY.has(inner) ? ':ro,z' : ':z'}`]),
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
