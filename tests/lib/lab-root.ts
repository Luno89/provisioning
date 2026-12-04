import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDisposableVm, findFreePort, type DisposableVm } from './disposable-vm.js';
import { LAB_CA, LAB_DOMAIN, ROOT_LAN, ROOT_ORIGIN, ROOT_REPO, ROOT_URL, bootstrapScript, labDnsmasq, labHostsLine } from './release-lab.js';
import { fetchSide, type Hop } from './handoff.js';
import { labFetch } from './lab-fetch.js';
import { until, waiting } from './until.js';

export interface Ran { code: number; out: string }

export const sshArgs = (vm: DisposableVm): string[] => ['-i', vm.privateKeyPath, '-p', String(vm.port), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ServerAliveInterval=30', `${vm.username}@${vm.host}`];

export function inVm(vm: DisposableVm, command: string, stream = false, input?: string | NodeJS.ReadableStream): Promise<Ran> {
  return new Promise((done) => {
    const child = spawn('ssh', [...sshArgs(vm), command], { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (typeof input === 'string') child.stdin!.end(input);
    else if (input) input.pipe(child.stdin!);
    let out = '';
    child.stdout!.on('data', (chunk) => { out += chunk; if (stream) process.stdout.write(`    ${String(chunk).replace(/\n(?!$)/g, '\n    ')}`); });
    child.stderr!.on('data', (chunk) => { out += chunk; if (stream) process.stderr.write(`    ${chunk}`); });
    child.on('close', (code) => done({ code: code ?? 1, out }));
  });
}

export async function sh(vm: DisposableVm, command: string, stream = false, input?: string | NodeJS.ReadableStream): Promise<string> {
  const { code, out } = await inVm(vm, command, stream, input);
  if (code !== 0) throw new Error(`exited ${code} running: ${command}\n${out.slice(-3000)}`);
  return out;
}

export const gitSshTo = (vm: DisposableVm): Record<string, string> =>
  ({ GIT_SSH_COMMAND: `ssh -i ${vm.privateKeyPath} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR` });

export const originOf = (vm: DisposableVm): string => `ssh://${vm.username}@127.0.0.1:${vm.port}${ROOT_ORIGIN}`;

export interface LabRootVm { vm: DisposableVm; tlsPort: number; lanPort: number }

export async function labRootVm(label: string, tlsPort: number, memoryMB: number, diskGB: number, keep: (vm: DisposableVm) => void): Promise<LabRootVm> {
  const lanPort = await findFreePort();
  const vm = await createDisposableVm(label, { memoryMB, cpus: 4, diskGB, forwards: [{ host: tlsPort, guest: 443 }], lan: { listen: lanPort, address: `${ROOT_LAN}/24` }, os: 'almalinux-10' });
  keep(vm);
  await sh(vm, [
    `echo '${labHostsLine(LAB_DOMAIN, ROOT_LAN)}' | sudo tee -a /etc/hosts >/dev/null`,
    'sudo dnf install -y -q dnsmasq git >/dev/null',
    `printf '%s' '${labDnsmasq(LAB_DOMAIN, ROOT_LAN)}' | sudo tee /etc/dnsmasq.d/koala-lab.conf >/dev/null`,
    'sudo systemctl enable --quiet --now dnsmasq',
    'sudo systemctl restart dnsmasq',
    `sudo git init -q --bare ${ROOT_ORIGIN} && sudo chown -R ${vm.username} ${ROOT_ORIGIN} && sudo git config --system --add safe.directory ${ROOT_ORIGIN}`,
  ].join(' && '));
  return { vm, tlsPort, lanPort };
}

export const labSide = (tlsPort: number, ca: string, host = `app.${LAB_DOMAIN}`) => async (path: string, init: { method?: string; body?: unknown; cookie?: string } = {}): Promise<Hop> =>
  fetchSide(`https://${host}:${tlsPort}`, undefined, labFetch(ca))(path, init);

export interface StoodUp extends LabRootVm { ca: string }

export interface StandUp { repo: string; commit: string; work: string; k3sUrl: string; env?: Record<string, string>; keep: (vm: DisposableVm) => void }

export async function standUpRoot(label: string, { repo, commit, work, k3sUrl, env = {}, keep }: StandUp): Promise<StoodUp> {
  const root = await labRootVm(label, await findFreePort(), 12288, 60, keep);
  const { vm } = root;
  execFileSync('git', ['-C', repo, 'push', '-q', '--force', originOf(vm), `${commit}:refs/heads/candidate`], { env: { ...process.env, ...gitSshTo(vm) } });
  await sh(vm, `sudo git clone -q ${ROOT_ORIGIN} ${ROOT_REPO} && sudo git -C ${ROOT_REPO} checkout -q --detach ${commit}`);
  await sh(vm, 'sudo bash -s', false, bootstrapScript(k3sUrl, env));
  await sh(vm, 'sudo systemctl start nowrinkles.service nowrinkles-workers.service');
  const ca = join(work, `${label}-ca.crt`);
  writeFileSync(ca, await sh(vm, `sudo cat ${LAB_CA}`));
  await until(`${label} answering through its Caddy`, async () => {
    const status = (await labSide(root.tlsPort, ca)('/api/identity/keys')).status;
    return status === 200 ? true : waiting(`HTTP ${status} through its Caddy`);
  }, () => vm.gone());
  return { ...root, ca };
}

export interface LabMachineOptions { memoryMB: number; diskGB: number; address: string; reboots?: boolean; keep: (vm: DisposableVm) => void }

export async function labMachineVm(label: string, root: LabRootVm, options: LabMachineOptions): Promise<DisposableVm> {
  const vm = await createDisposableVm(label, { memoryMB: options.memoryMB, cpus: 4, diskGB: options.diskGB, ...(options.reboots ? { reboots: true } : {}), lan: { connect: root.lanPort, address: `${options.address}/24`, nameservers: [ROOT_LAN] } });
  options.keep(vm);
  await sh(vm, [
    `echo '${labHostsLine(LAB_DOMAIN, ROOT_LAN)}' | sudo tee -a /etc/hosts >/dev/null`,
    `printf '%s' '${await sh(root.vm, `sudo cat ${LAB_CA}`)}' | sudo tee /usr/local/share/ca-certificates/koala-lab.crt >/dev/null`,
    'sudo update-ca-certificates >/dev/null',
    `curl -fsS -o /dev/null ${ROOT_URL}/api/identity/keys`,
    `curl -fsS -o /dev/null https://mesh.${LAB_DOMAIN}/health`,
  ].join(' && '));
  return vm;
}
