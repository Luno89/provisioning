import { Hopeless, untilFound, waiting, type CommandRunner, type Probing } from '@koala/provision';
import { here } from './processes.js';

export interface DockerAnswer { code: number; stdout: string; stderr: string }
export type AskDocker = (...args: string[]) => Promise<DockerAnswer>;

const FILES_GONE = /rw layer snapshot not found for container ([0-9a-f]{12})[0-9a-f]*/;

const askHere: AskDocker = (...args) => here.run({ command: 'docker', args });

export const askedThrough = (commands: CommandRunner): AskDocker => async (...args) => {
  const told: string[] = [];
  const ran = await commands.run({ command: 'docker', args, accept: [0, 1] }, { line: (line) => { told.push(line); } });
  return { ...ran, stderr: told.join('\n') };
};

const refusal = (what: string, { code, stderr }: DockerAnswer): Hopeless => new Hopeless(`${what} failed (exit ${code}): ${stderr.trim()}`);

export async function dockerUsage(args: readonly string[], ask: AskDocker = askHere, probing: Probing = {}): Promise<string> {
  let leaving = '';
  const { said } = await untilFound('Docker to list what takes its room', async () => {
    const answer = await ask('system', 'df', ...args);
    if (answer.code === 0) return { said: answer.stdout.trim() };
    const [, container] = FILES_GONE.exec(answer.stderr) ?? [];
    if (container === undefined) throw refusal('docker system df', answer);
    leaving = container;
    return waiting(`container ${leaving} was being removed while Docker listed it`);
  }, async () => {
    const answer = await ask('container', 'inspect', '-f', '{{.State.Status}}', leaving);
    if (answer.code !== 0) {
      if (/No such container/.test(answer.stderr)) return undefined;
      throw refusal(`docker container inspect ${leaving}`, answer);
    }
    const status = answer.stdout.trim();
    return status === 'removing' ? undefined : `container ${leaving} is ${status} and its files are gone, so Docker cannot list what takes its room until it is removed`;
  }, probing);
  return said;
}
