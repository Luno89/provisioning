import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createDisposableVm, type DisposableVm } from './disposable-vm.js';
import { until, waiting } from './until.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const CACHE = join(ROOT, 'tests', '.vm-cache');
export const STEP_REPO = '/opt/koala-steps';
const STEP_TRACE = '/tmp/koala-step-trace';
const BUILT_FROM = ['scripts/root-node/almalinux.sh', 'scripts/root-node/packages.sh', 'dependencies.pins.json'];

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

function scriptsTar(): Promise<Buffer> {
  return new Promise((done, failed) => {
    const child = spawn('tar', ['-C', ROOT, '-cz', 'scripts', 'bin/kubectl', 'dependencies.pins.json'], { stdio: ['ignore', 'pipe', 'inherit'] });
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

const builtFrom = (): string => {
  const hash = createHash('sha256');
  for (const file of BUILT_FROM) hash.update(readFileSync(join(ROOT, file)));
  return hash.digest('hex').slice(0, 16);
};

export async function rootBase(): Promise<string> {
  const base = join(CACHE, `root-base-${builtFrom()}.qcow2`);
  if (existsSync(base)) return base;
  const vm = await createDisposableVm('root-base', { os: 'almalinux-10', memoryMB: 4096, cpus: 2, diskGB: 40, imageCaches: false });
  try {
    await pushScripts(vm);
    const built = await inStepVm(vm, `sudo bash ${STEP_REPO}/scripts/root-node/almalinux.sh /etc/os-release && sudo bash ${STEP_REPO}/scripts/root-node/packages.sh`);
    if (built.code !== 0) throw new Error(`root's packages did not install on the base image (${built.code}):\n${built.out.slice(-4000)}`);
    await inStepVm(vm, 'sudo rm -rf /opt/koala-steps && sudo sync && sudo poweroff');
    await until('the base image VM to power off', async () => ((await vm.gone()) !== undefined ? true : waiting('still running')));
    copyFileSync(join(vm.state.workDir, 'disk.qcow2'), `${base}.partial`);
    renameSync(`${base}.partial`, base);
    return base;
  } finally {
    await vm.destroy();
  }
}

export async function stepVm(name: string): Promise<DisposableVm> {
  const vm = await createDisposableVm(name, { os: 'almalinux-10', memoryMB: 4096, cpus: 2, diskGB: 40, baseImage: await rootBase(), imageCaches: false });
  await pushScripts(vm);
  return vm;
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
