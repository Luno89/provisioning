import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, copyFileSync } from 'node:fs';
import { succeeded } from '@koala/engine-core/processes';
import { keptOnce } from './file-lock.js';
import { here } from './processes.js';
import { basesNoCheckoutWants, checkoutsIn, removeBases, rootBaseName, VM_CACHE } from './vm-cache.js';
import { join, resolve } from 'node:path';
import { inject } from 'vitest';
import { argvOf, commandOutput, shown, type CommandRunner, type Step } from '@koala/provision';
import { createDisposableVm, type DisposableVm } from './disposable-vm.js';
import { dockerDaemonForVm, hostFromVm, registriesYamlForVm } from './image-cache.js';
import { until, waiting } from './until.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
export const STEP_REPO = '/opt/koala-steps';
const STEP_TRACE = '/tmp/koala-step-trace';
const BUILT_FROM = ['scripts/root-node/almalinux.sh', 'scripts/root-node/packages.sh', 'scripts/lib/fetched.sh', 'dependencies.pins.json'];

export function mappedTrace(trace: string, from: string, to: string): string {
  return trace.split(`@@${from}`).join(`@@${to}`);
}

export interface Ran { code: number; out: string }

const sshArgs = (vm: DisposableVm): string[] => [
  '-i', vm.privateKeyPath, '-p', String(vm.port),
  '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR',
  `${vm.username}@127.0.0.1`,
];

export function inStepVm(vm: DisposableVm, command: string, input?: Buffer): Promise<Ran> {
  return new Promise((done, failed) => {
    const child = spawn('ssh', [...sshArgs(vm), command], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.on('error', failed);
    child.on('close', (code) => done({ code: code ?? 1, out }));
    child.stdin.end(input);
  });
}

export function stepVmCommands(vm: DisposableVm): CommandRunner {
  return {
    run: (command, progress) => new Promise((done, failed) => {
      const output = commandOutput(command, progress);
      const child = spawn('ssh', [...sshArgs(vm), shown(argvOf({ ...command, sudo: true }))], { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout.on('data', (chunk: Buffer) => { output.stdout(chunk.toString()); });
      child.stderr.on('data', (chunk: Buffer) => { output.stderr(chunk.toString()); });
      child.on('error', failed);
      child.on('close', (code) => {
        try {
          done(output.ended({ code: code ?? 1 }));
        } catch (err) {
          failed(err);
        }
      });
      child.stdin.end(command.stdin ?? '');
    }),
  };
}

function scriptsTar(): Promise<Buffer> {
  return new Promise((done, failed) => {
    const child = spawn('tar', ['-C', ROOT, '-cz', 'scripts', 'bin/kubectl', 'bin/helm', 'dependencies.pins.json'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', failed);
    child.on('close', (code) => (code === 0 ? done(Buffer.concat(chunks)) : failed(new Error(`tar of scripts/ ended with ${code}`))));
  });
}

async function pushScripts(vm: DisposableVm): Promise<void> {
  const pushed = await inStepVm(vm, `sudo rm -rf ${STEP_REPO} && sudo mkdir -p ${STEP_REPO} && sudo tar -C ${STEP_REPO} -xz`, await scriptsTar());
  if (pushed.code !== 0) throw new Error(`the scripts could not be put on ${vm.state.name}: ${pushed.out}`);
}

const ALMALINUX_IMAGE = 'almalinux-10-genericcloud';

export function revisionOf(repomd: string, name: string): string {
  const revision = /<revision>\s*([^<\s]+)\s*<\/revision>/.exec(repomd)?.[1];
  if (!revision) throw new Error(`${name}'s repository metadata names no revision, so whether the base image is current cannot be told`);
  return revision;
}

export function repositoriesOf(source: string): { name: string; url: string }[] {
  const at = source.indexOf('/cloud/');
  if (at < 0) throw new Error(`the AlmaLinux image ${source} is not in a release's cloud folder, so the release's repositories cannot be found`);
  const release = source.slice(0, at + 1);
  return ['BaseOS', 'AppStream'].map((name) => ({ name, url: `${release}${name}/x86_64/os/repodata/repomd.xml` }));
}

async function repositoryRevisions(): Promise<string[]> {
  const pins = JSON.parse(readFileSync(join(ROOT, 'dependencies.pins.json'), 'utf8')) as { components: { name: string; source?: string }[] };
  const source = pins.components.find((pin) => pin.name === ALMALINUX_IMAGE)?.source;
  if (!source) throw new Error(`dependencies.pins.json pins no ${ALMALINUX_IMAGE} with a source, so the base image cannot be held to AlmaLinux's repositories`);
  const revisions: string[] = [];
  for (const repository of repositoriesOf(source)) {
    const answer = await fetch(repository.url);
    if (!answer.ok) throw new Error(`AlmaLinux's ${repository.name} repository answered ${answer.status} at ${repository.url}, so whether the base image is current cannot be told`);
    revisions.push(revisionOf(await answer.text(), repository.name));
  }
  return revisions;
}

declare module 'vitest' {
  export interface ProvidedContext {
    rootBase?: string;
  }
}

export const NO_ROOT_BASE = 'no base image of root was built for this layer: the container layer builds it once before its tests (tests/root-steps/root-base-setup.ts), and a hook never builds one';

async function buildRootBase(into: string): Promise<void> {
  const vm = await createDisposableVm('root-base', { os: 'almalinux-10', memoryMB: 4096, cpus: 2, diskGB: 40, imageCaches: false });
  try {
    await pushScripts(vm);
    const built = await inStepVm(vm, `sudo bash ${STEP_REPO}/scripts/root-node/almalinux.sh /etc/os-release && sudo bash ${STEP_REPO}/scripts/root-node/packages.sh && sudo dnf -y -q upgrade --security 'kernel*'`);
    if (built.code !== 0) throw new Error(`root's packages did not install on the base image (${built.code}):\n${built.out.slice(-4000)}`);
    await inStepVm(vm, 'sudo rm -rf /opt/koala-steps && sudo sync && sudo poweroff');
    if (!vm.exited) throw new Error('the base image VM was not started by this process, so its power-off cannot be heard');
    await vm.exited;
    copyFileSync(join(vm.state.workDir, 'disk.qcow2'), into);
  } finally {
    await vm.destroy();
  }
}

export interface RootBase { path: string; step: Step<unknown> }

export async function rootBase(): Promise<RootBase> {
  const revisions = await repositoryRevisions();
  const name = rootBaseName(ROOT, BUILT_FROM, revisions);
  if (!name) throw new Error(`${ROOT} lacks one of ${BUILT_FROM.join(', ')}, which root's base image is built from`);
  const path = join(VM_CACHE, name);
  return {
    path,
    step: {
      id: 'root-base-image',
      title: `root's base image ${name}, kept between runs`,
      check: async () => (existsSync(path) ? { done: true } : { done: false, why: `${path} is not built for today's scripts, pins and AlmaLinux repositories` }),
      async apply() {
        await keptOnce(path, "root's base image", buildRootBase);
        const checkouts = checkoutsIn(await succeeded(here, { command: 'git', args: ['-C', ROOT, 'worktree', 'list', '--porcelain'] }));
        removeBases(VM_CACHE, basesNoCheckoutWants(readdirSync(VM_CACHE), checkouts, BUILT_FROM, revisions));
      },
    },
  };
}

async function pullThroughThisComputer(vm: DisposableVm): Promise<void> {
  const host = hostFromVm();
  const files = [
    { path: '/etc/rancher/k3s/registries.yaml', text: registriesYamlForVm(host), then: 'true' },
    { path: '/etc/docker/daemon.json', text: JSON.stringify(dockerDaemonForVm(host)), then: 'sudo systemctl reload docker' },
  ];
  for (const { path, text, then } of files) {
    const put = await inStepVm(vm, `sudo install -D -m 600 /dev/stdin ${path} && ${then}`, Buffer.from(text));
    if (put.code !== 0) throw new Error(`${vm.state.name} could not be told in ${path} to pull images through this computer: ${put.out}`);
  }
}

export async function stepVm(name: string, options: { reboots?: boolean; pullsImages?: boolean } = {}): Promise<DisposableVm> {
  const baseImage = inject('rootBase');
  if (!baseImage) throw new Error(NO_ROOT_BASE);
  const vm = await createDisposableVm(name, { os: 'almalinux-10', memoryMB: 4096, cpus: 2, diskGB: 40, baseImage, imageCaches: false, ...(options.reboots ? { reboots: true } : {}) });
  await pushScripts(vm);
  if (options.pullsImages) await pullThroughThisComputer(vm);
  return vm;
}

const BOOT_ID = 'cat /proc/sys/kernel/random/boot_id';

export async function rebootStepVm(vm: DisposableVm): Promise<string> {
  const before = await inStepVm(vm, BOOT_ID);
  if (before.code !== 0) throw new Error(`${vm.state.name}'s boot could not be read before its reboot: ${before.out}`);
  await inStepVm(vm, 'sudo systemctl reboot');
  await until(`${vm.state.name} booting again`, async () => {
    const now = await inStepVm(vm, BOOT_ID);
    return now.code === 0 && now.out.trim() !== before.out.trim() ? true : waiting(now.code === 0 ? 'still on the boot before its reboot' : `not answering yet: ${now.out.trim()}`);
  }, () => vm.gone());
  return (await inStepVm(vm, 'systemctl is-system-running --wait')).out.trim();
}

export async function runStep(vm: DisposableVm, script: string, env: Record<string, string> = {}, args: readonly string[] = []): Promise<Ran> {
  const traceTo = process.env['COUPLING_SHELL_TRACE'];
  const prelude = process.env['COUPLING_SHELL_PRELUDE'];
  const tracing = traceTo !== undefined && prelude !== undefined;
  if (tracing) {
    const put = await inStepVm(vm, `sudo tee ${STEP_REPO}/.prelude.sh >/dev/null && sudo rm -f ${STEP_TRACE}`, readFileSync(prelude));
    if (put.code !== 0) throw new Error(`the trace prelude could not be put on ${vm.state.name}: ${put.out}`);
  }
  const vars = Object.entries({ ...env, ...(tracing ? { BASH_ENV: `${STEP_REPO}/.prelude.sh`, COUPLING_SHELL_TRACE: STEP_TRACE } : {}) })
    .map(([name, value]) => `${name}='${value.replace(/'/g, `'\\''`)}'`).join(' ');
  const ran = await inStepVm(vm, `cd ${STEP_REPO} && sudo env ${vars} bash ${STEP_REPO}/${script}${args.map((arg) => ` '${arg.replace(/'/g, `'\\''`)}'`).join('')}`);
  if (tracing) {
    const trace = await inStepVm(vm, `sudo cat ${STEP_TRACE}`);
    if (trace.code !== 0) throw new Error(`${script} left no trace on ${vm.state.name}: ${trace.out}`);
    appendFileSync(traceTo, mappedTrace(trace.out, STEP_REPO, ROOT));
  }
  return ran;
}
