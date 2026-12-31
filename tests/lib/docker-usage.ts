import { Hopeless, untilFound, waiting, type CommandRunner, type Probing } from '@koala/provision';
import { here } from './processes.js';

export interface DockerAnswer { code: number; stdout: string; stderr: string }
export type AskDocker = (...args: string[]) => Promise<DockerAnswer>;

const FILES_GONE = /rw layer snapshot not found for container ([0-9a-f]{12})[0-9a-f]*/;
const FILE_GONE = /snapshotter\.Usage failed for ([0-9a-f]{12})[0-9a-f]*: \w+ \/\S*?\/snapshots\/\d+\/fs(\/.+)?: no such file or directory/;
const LEAVING = new Set(['removing', 'gone']);
const CHANGING = new Set(['running', 'restarting']);

const askHere: AskDocker = (...args) => here.run({ command: 'docker', args });

export const askedThrough = (commands: CommandRunner): AskDocker => async (...args) => {
  const told: string[] = [];
  const ran = await commands.run({ command: 'docker', args, accept: [0, 1] }, { line: (line) => { told.push(line); } });
  return { ...ran, stderr: told.join('\n') };
};

const refusal = (what: string, { code, stderr }: DockerAnswer): Hopeless => new Hopeless(`${what} failed (exit ${code}): ${stderr.trim()}`);

interface Missing { container: string; file: string | undefined }

function missingIn(said: string): Missing | undefined {
  const [, container, file] = FILES_GONE.exec(said) ?? FILE_GONE.exec(said) ?? [];
  return container === undefined ? undefined : { container, file };
}

async function statusOf(container: string, ask: AskDocker): Promise<string> {
  const answer = await ask('container', 'inspect', '-f', '{{.State.Status}}', container);
  if (answer.code === 0) return answer.stdout.trim();
  if (/No such container/.test(answer.stderr)) return 'gone';
  throw refusal(`docker container inspect ${container}`, answer);
}

export async function dockerUsage(args: readonly string[], ask: AskDocker = askHere, probing: Probing = {}): Promise<string> {
  let missing: Missing = { container: '', file: undefined };
  let missingAtRest: Missing | undefined;
  const { said } = await untilFound('Docker to list what takes its room', async () => {
    const answer = await ask('system', 'df', ...args);
    if (answer.code === 0) return { said: answer.stdout.trim() };
    const found = missingIn(answer.stderr);
    if (found === undefined) throw refusal('docker system df', answer);
    missing = found;
    return waiting(`${found.file ?? 'all it wrote'} went from container ${found.container} while Docker measured it`);
  }, async () => {
    const { container, file } = missing;
    const status = await statusOf(container, ask);
    if (LEAVING.has(status)) return undefined;
    if (file === undefined) return `container ${container} is ${status} and its files are gone, so Docker cannot list what takes its room until it is removed`;
    if (CHANGING.has(status)) {
      missingAtRest = undefined;
      return undefined;
    }
    if (missingAtRest?.container === container && missingAtRest.file === file) return `container ${container} is ${status}, so nothing changes its files, and Docker again found ${file} listed there and missing`;
    missingAtRest = missing;
    return undefined;
  }, probing);
  return said;
}
