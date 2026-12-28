import { untilFound, waiting, type Pace } from '@koala/engine-core/probed';
import type { CommandRunner } from './commands.js';
import { composeCommand, type ComposeProject } from './compose.js';

export type DockerEnv = Readonly<Record<string, string>>;

const STILL_ENDING = /did not receive an exit event/;
const NOT_THERE = /no such (object|container)/i;
const REMOVING_ELSEWHERE = /removal of container .+ is already in progress/;

interface Answered { ok: boolean; said: string }

export async function removeDockerContainer(commands: CommandRunner, name: string, env?: DockerEnv, pace?: Pace): Promise<void> {
  const docker = async (args: readonly string[]): Promise<Answered> => {
    const told: string[] = [];
    const ran = await commands.run({ command: 'docker', args, accept: [0, 1], ...(env !== undefined ? { env } : {}) }, { line: (line) => { told.push(line); } });
    return { ok: ran.code === 0, said: told.join('\n').trim() };
  };
  const there = async (): Promise<boolean> => {
    const found = await docker(['inspect', '-f', '{{.State.Status}}', name]);
    if (found.ok) return true;
    if (NOT_THERE.test(found.said)) return false;
    throw new Error(`docker could not say whether ${name} is there: ${found.said}`);
  };
  const goneElseRefused = async (args: readonly string[], said: string): Promise<false> => {
    if (await there()) throw new Error(`docker ${args.join(' ')} failed and ${name} is still there: ${said}`);
    return false;
  };
  const done = async (args: readonly string[]): Promise<boolean> => {
    const answer = await docker(args);
    return answer.ok || goneElseRefused(args, answer.said);
  };
  const statusNow = async (): Promise<string | undefined> => {
    const found = await docker(['inspect', '-f', '{{.State.Status}}', name]);
    if (found.ok) return found.said;
    if (NOT_THERE.test(found.said)) return undefined;
    throw new Error(`docker could not say whether ${name} is there: ${found.said}`);
  };
  const removedElsewhere = async (): Promise<void> => {
    let left: string | undefined;
    await untilFound(`${name} removed by the removal another run has under way`, async () => {
      left = await statusNow();
      return left === undefined ? true : waiting(`${name} is ${left}`);
    }, async () => (left !== undefined && left !== 'removing' ? `another removal of ${name} ended and left it ${left}` : undefined), { pace });
  };
  if (!await there()) return;
  const stop = ['stop', '--signal', 'KILL', '--timeout', '-1', name];
  const stopped = await docker(stop);
  const ended = stopped.ok || (STILL_ENDING.test(stopped.said) ? await done(['wait', name]) : await goneElseRefused(stop, stopped.said));
  if (!ended) return;
  const rm = ['rm', '--volumes', name];
  const removed = await docker(rm);
  if (removed.ok) return;
  if (REMOVING_ELSEWHERE.test(removed.said)) return removedElsewhere();
  await goneElseRefused(rm, removed.said);
}

export async function removeComposed(commands: CommandRunner, compose: ComposeProject): Promise<string[]> {
  const listed = await commands.run(composeCommand(compose, ['ps', '--all', '--orphans=false', '--format', '{{.Name}}']), { line: () => undefined });
  const names = listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  for (const name of names) await removeDockerContainer(commands, name);
  await commands.run(composeCommand(compose, ['down', '--volumes']), { line: () => undefined });
  return names;
}
