import type { Command, CommandRunner } from './commands.js';
import { serviceStep, type Provider } from './service.js';
import type { Progress, Step, StepState } from './steps.js';
import type { Probing } from '@koala/engine-core/probed';

export interface ComposeProject {
  program: readonly [string, ...string[]];
  files: readonly string[];
  project?: string;
}

export interface ComposeContext {
  commands: CommandRunner;
  probing?: Probing;
}

export interface ComposeService {
  id: string;
  title: string;
  compose: ComposeProject;
  answers: (ctx: ComposeContext) => Promise<StepState>;
}

interface Container {
  service: string;
  state: string;
  oneShot: boolean;
  exitCode: string;
  hash: string;
  id: string;
}

export type Restarts = ReadonlyMap<string, number>;

const LOG_LINES = 40;
const LAST_SAID_LINES = 5;
const ENDED_FOR_GOOD = new Set(['exited', 'dead']);
const ONE_SHOT = 'koala.one-shot';
const completed = (container: Container): boolean => container.oneShot && container.state === 'exited' && container.exitCode === '0';
const quiet: Progress = { line: () => undefined };

export function composeCommand(compose: ComposeProject, args: readonly string[]): Command {
  const [program, ...before] = compose.program;
  return {
    command: program,
    args: [...before, ...(compose.project !== undefined ? ['-p', compose.project] : []), ...compose.files.flatMap((file) => ['-f', file]), ...args],
  };
}

export async function composedEnvironment(ctx: ComposeContext, compose: ComposeProject, service: string): Promise<Record<string, string>> {
  const { stdout } = await ctx.commands.run(composeCommand(compose, ['config', '--format', 'json']), quiet);
  const environment = (JSON.parse(stdout) as { services?: Record<string, { environment?: Record<string, string> }> }).services?.[service]?.environment;
  if (!environment) throw new Error(`compose has no service ${service} in ${compose.files.join(', ')}`);
  return environment;
}

async function configured(ctx: ComposeContext, compose: ComposeProject): Promise<Map<string, string>> {
  const { stdout } = await ctx.commands.run(composeCommand(compose, ['config', '--hash', '*']), quiet);
  return new Map(stdout.split('\n').filter((line) => line.trim() !== '').map((line) => {
    const [service = '', hash = ''] = line.trim().split(/\s+/);
    return [service, hash];
  }));
}

async function containers(ctx: ComposeContext, compose: ComposeProject): Promise<Container[]> {
  const format = `{{.Service}}\t{{.State}}\t{{.ExitCode}}\t{{.Label "com.docker.compose.config-hash"}}\t{{.Label "${ONE_SHOT}"}}\t{{.ID}}`;
  const { stdout } = await ctx.commands.run(composeCommand(compose, ['ps', '-a', '--format', format]), quiet);
  return stdout.split('\n').filter((line) => line.trim() !== '').map((line) => {
    const [service = '', state = '', exitCode = '', hash = '', oneShot = '', id = ''] = line.split('\t');
    return { service, state, exitCode, hash, id: id.trim(), oneShot: oneShot.trim() === 'true' };
  });
}

async function containersState(ctx: ComposeContext, compose: ComposeProject): Promise<StepState> {
  const [wanted, found] = await Promise.all([configured(ctx, compose), containers(ctx, compose)]);
  for (const [service, hash] of wanted) {
    const own = found.filter((container) => container.service === service);
    if (own.length === 0) return { done: false, why: `${service} has no container` };
    const stopped = own.find((container) => container.state !== 'running' && !completed(container));
    if (stopped) return { done: false, why: ENDED_FOR_GOOD.has(stopped.state) ? `${service} exited with ${stopped.exitCode}` : `${service} is ${stopped.state}` };
    if (own.some((container) => container.hash !== hash)) return { done: false, why: `${service} runs with settings older than its compose file's` };
  }
  return { done: true };
}

async function restartsOf(ctx: ComposeContext, found: readonly Container[]): Promise<Restarts> {
  const ids = found.map((container) => container.id).filter((id) => id !== '');
  if (ids.length === 0) return new Map();
  const { stdout } = await ctx.commands.run({ command: 'docker', args: ['inspect', '--format', '{{.Id}} {{.RestartCount}}', ...ids] }, quiet);
  const counted = stdout.split('\n').filter((line) => line.trim() !== '').map((line) => line.trim().split(/\s+/));
  return new Map(ids.flatMap((id) => {
    const [, count] = counted.find(([full = '']) => full.startsWith(id)) ?? [];
    return count === undefined ? [] : [[id, Number(count)]];
  }));
}

export async function composeRestarts(ctx: ComposeContext, compose: ComposeProject): Promise<Restarts> {
  return restartsOf(ctx, await containers(ctx, compose));
}

export async function composeEndedSince(ctx: ComposeContext, compose: ComposeProject, before: Restarts, progress: Progress): Promise<string | undefined> {
  const [wanted, found] = await Promise.all([configured(ctx, compose), containers(ctx, compose)]);
  const restarts = await restartsOf(ctx, found);
  const lastSaid = async (service: string): Promise<string> => {
    const { stdout } = await ctx.commands.run(composeCommand(compose, ['logs', '--no-color', '--tail', String(LOG_LINES), service]), progress);
    return `last said: ${stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '').slice(-LAST_SAID_LINES).join(' | ') || 'nothing'}`;
  };
  for (const service of wanted.keys()) {
    const own = found.filter((container) => container.service === service);
    if (own.length === 0) return `${service} has no container after it was started`;
    const ended = own.find((container) => ENDED_FOR_GOOD.has(container.state) && !completed(container));
    if (ended) {
      return `${service} exited with ${ended.exitCode} (${await lastSaid(service)})`;
    }
    if (own.some((container) => (restarts.get(container.id) ?? 0) > (before.get(container.id) ?? 0))) {
      return `${service} keeps exiting as it starts (${await lastSaid(service)})`;
    }
  }
  return undefined;
}

export function composeProvider(title: string, compose: ComposeProject): Provider<ComposeContext> {
  let before: Restarts = new Map();
  return {
    running: (ctx) => containersState(ctx, compose),
    async start(ctx, progress, unanswered) {
      before = await composeRestarts(ctx, compose);
      if (unanswered !== undefined) progress.line(`${title} runs with the compose file's settings but does not answer (${unanswered}), so its containers are made again`);
      await ctx.commands.run(composeCommand(compose, ['up', '-d', ...(unanswered !== undefined ? ['--force-recreate'] : [])]), progress);
    },
    ended: (ctx, progress) => composeEndedSince(ctx, compose, before, progress),
  };
}

export function composeStep(service: ComposeService): Step<ComposeContext> {
  return serviceStep({ id: service.id, title: service.title, provider: composeProvider(service.title, service.compose), answers: service.answers });
}
