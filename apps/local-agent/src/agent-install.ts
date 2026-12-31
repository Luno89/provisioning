import { access, chmod, constants, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { passedOn, PERSON_SESSION } from '@koala/engine-core/child-env';
import { nodeProcesses } from '@koala/engine-core/node-processes';
import { ProcessFailed, ProcessNotStarted, type Processes } from '@koala/engine-core/processes';
import { savedHashed } from './agent-bundle.js';
import { expandHome, type AgentInstall } from './agent-discovery.js';
import { AGENT_PINS, agentTarget, type AgentPin, type AgentPins, type PinnedBuild } from './agent-pins.js';

export interface InstallOutcome {
  ok: boolean;
  output: string;
}

export interface InstallDeps {
  fetch: typeof fetch;
  platform: string;
  arch: string;
  pins: AgentPins;
  unpack(archive: string, kind: 'zip' | 'tar', into: string): Promise<void>;
  npm(tarball: string, into: string, before: string | undefined): Promise<string>;
  nodeVersion: string;
}

const tail = (text: string) => text.trim().split('\n').slice(-20).join('\n');

const UNPACKERS = {
  zip: (archive: string, into: string) => ({ command: 'unzip', args: ['-o', '-q', archive, '-d', into] }),
  tar: (archive: string, into: string) => ({ command: 'tar', args: ['-xzf', archive, '-C', into] }),
};

export const systemInstallDeps = (processes: Processes = nodeProcesses): InstallDeps => ({
  fetch: globalThis.fetch,
  platform: process.platform,
  arch: process.arch,
  pins: AGENT_PINS,
  nodeVersion: process.version,
  unpack: async (archive, kind, into) => {
    const run = UNPACKERS[kind](archive, into);
    const result = await processes.run(run).catch((err: unknown) => {
      if (err instanceof ProcessNotStarted && err.code === 'ENOENT') throw new Error(`${run.command} is not installed on this machine`);
      throw err;
    });
    if (result.code !== 0) throw new ProcessFailed(run, result);
  },
  npm: async (tarball, into, before) => {
    const run = {
      command: 'npm',
      args: ['install', '--prefix', into, '--no-save', '--omit=dev', '--ignore-scripts', '--engine-strict', '--no-audit', '--no-fund', '--no-update-notifier', ...(before ? [`--before=${before}`] : []), tarball],
      env: passedOn(PERSON_SESSION),
    };
    const result = await processes.run(run);
    if (result.code !== 0) throw new ProcessFailed(run, result);
    return `${result.stdout}${result.stderr}`;
  },
});

const SUFFIXES: Record<PinnedBuild['unpack'], string> = { zip: 'zip', tar: 'tar.gz', npm: 'tgz' };

class Refused extends Error {}

async function download(build: PinnedBuild, pin: AgentPin, to: string, deps: InstallDeps): Promise<void> {
  const answer = await deps.fetch(build.url);
  if (!answer.ok || !answer.body) throw new Refused(`downloading ${build.url} failed (${answer.status})`);
  const got = await savedHashed(answer.body, to);
  if (got !== build.sha256) {
    throw new Refused(`the download of ${pin.name} ${pin.version} from ${build.url} is not the pinned build (its sha256 is ${got}, the pin is ${build.sha256}), so nothing was installed`);
  }
}

function npmRefusal(err: unknown, pin: AgentPin, deps: InstallDeps): Refused {
  const said = err instanceof ProcessFailed ? tail(`${err.result.stdout}${err.result.stderr}`) : '';
  const what = err instanceof ProcessFailed ? `${err.run.command} ${err.run.args.join(' ')} exited ${err.result.code}` : (err as Error).message;
  const engine = /EBADENGINE|Unsupported engine/.test(`${what}${said}`) ? `${pin.name} needs a newer Node.js than this machine's ${deps.nodeVersion}\n` : '';
  return new Refused(`${engine}${what}\n${said}`.trim());
}

async function unpacked(build: PinnedBuild, pin: AgentPin, archive: string, into: string, deps: InstallDeps): Promise<void> {
  await mkdir(into, { recursive: true });
  if (build.unpack !== 'npm') return deps.unpack(archive, build.unpack, into);
  try {
    await deps.npm(archive, into, pin.before);
  } catch (err) {
    throw npmRefusal(err, pin, deps);
  }
}

export async function installAgent(install: AgentInstall, deps: InstallDeps = systemInstallDeps()): Promise<InstallOutcome> {
  const pin = deps.pins[install.pin] as AgentPin | undefined;
  if (!pin) return { ok: false, output: `Koala holds no pin for ${install.pin}, so it installs nothing for it` };
  const target = agentTarget(deps.platform, deps.arch);
  const build = target ? pin.builds[target] : undefined;
  if (!build) return { ok: false, output: `${pin.name} ${pin.version} has no pinned build for ${deps.platform} on ${deps.arch}` };
  const home = expandHome(install.into);
  const next = `${home}.next`;
  const archive = `${home}.download.${SUFFIXES[build.unpack]}`;
  try {
    await rm(next, { recursive: true, force: true });
    await mkdir(path.dirname(home), { recursive: true });
    await download(build, pin, archive, deps);
    await unpacked(build, pin, archive, next, deps);
    const command = path.join(next, pin.command);
    await chmod(command, 0o755);
    await access(command, constants.X_OK);
    await rm(home, { recursive: true, force: true });
    await rename(next, home);
  } catch (err) {
    await rm(next, { recursive: true, force: true });
    if (err instanceof Refused) return { ok: false, output: err.message };
    return { ok: false, output: `installing ${pin.name} ${pin.version} failed: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    await rm(archive, { force: true });
  }
  return { ok: true, output: `Installed ${pin.name} ${pin.version} in ${install.into}` };
}
