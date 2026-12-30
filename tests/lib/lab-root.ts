import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createDisposableVm, findFreePort, type DisposableVm, type VmIdentity } from './disposable-vm.js';
import { startLabSwitch } from './lab-switch.js';
import { LAB_CA, LAB_DOMAIN, ROOT_LAN, ROOT_ORIGIN, ROOT_REPO, ROOT_URL, LAB_LAN, ROOT_API_PORT, bootstrapScript, labDnsmasq, labFirewall, labHostsLine, setupCodeFrom } from './release-lab.js';
import { fetchSide, type Hop, type Side } from './handoff.js';
import { labFetch } from './lab-fetch.js';
import { Hopeless, until, waiting } from './until.js';
import type { Waiting } from '@koala/provision';
import { readyAt } from '../../apps/backend/src/platform/testing/ready-at.js';
import { rootSnapshot } from './root-snapshot.js';
import { bootstrapInputsOf } from './bootstrap-inputs.js';
import { KOALA_MACHINE_MB, LAB_ROOT_MB } from './vm-memory.js';

const VM_CACHE = resolve(import.meta.dirname, '..', '.vm-cache');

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

export interface RootReach { vm: DisposableVm; lanPort: number }

export interface LabRootVm extends RootReach { vm: DisposableVm & { identity: VmIdentity }; tlsPort: number }

export async function labRootVm(label: string, tlsPort: number, diskGB: number, keep: (vm: DisposableVm) => void, bootstrapped?: { disk: string; identity: VmIdentity }): Promise<LabRootVm> {
  const lanPort = (await startLabSwitch()).port;
  const vm = await createDisposableVm(label, { memoryMB: LAB_ROOT_MB, cpus: 4, diskGB, forwards: [{ host: tlsPort, guest: 443 }], lan: { connect: lanPort, address: `${ROOT_LAN}/24` }, os: 'almalinux-10', ...(bootstrapped ? { baseImage: bootstrapped.disk, identity: bootstrapped.identity } : {}) });
  keep(vm);
  if (bootstrapped) return { vm, tlsPort, lanPort };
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

export interface RootWatch { ended: () => Promise<string | undefined>; stop: () => void }

export function rootsOwnWait(vm: DisposableVm): RootWatch {
  const child = spawn('ssh', [...sshArgs(vm), `sudo REPO_DIR=${ROOT_REPO} bash ${ROOT_REPO}/scripts/root-node/root-ready.sh wait`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let stopped = false;
  let said: string | undefined;
  child.stdout!.on('data', (chunk) => { out += chunk; });
  child.stderr!.on('data', (chunk) => { out += chunk; });
  child.on('close', (code, signal) => {
    if (!stopped && code !== 0) said = `root's own wait (root-ready.sh wait) ended ${signal ?? `with ${code}`}, so root will not say it is ready:\n${out.trimEnd()}`;
  });
  return {
    ended: async () => (await vm.gone()) ?? said,
    stop: () => { stopped = true; child.kill(); },
  };
}

export async function untilRootReady(what: string, look: () => Promise<true | Waiting>, vm: DisposableVm, gone: () => Promise<string | undefined> = () => vm.gone()): Promise<void> {
  const watch = rootsOwnWait(vm);
  try {
    await until(what, look, async () => (await gone()) ?? (await watch.ended()));
  } finally {
    watch.stop();
  }
}

export interface StoodUp extends LabRootVm { ca: string; setupCode: string; commit: string }

export interface StandUp { repo: string; commit: string; work: string; k3sUrl: string; env?: Record<string, string>; composeEnv?: Record<string, string>; backendEnv?: Record<string, string>; keep: (vm: DisposableVm) => void }

async function bootstrappedDisk(label: string, into: string, { repo, commit, k3sUrl, env = {}, composeEnv = {}, backendEnv = {} }: StandUp): Promise<{ setupCode: string; identity: VmIdentity }> {
  const { vm } = await labRootVm(label, await findFreePort(), 60, () => undefined);
  try {
    execFileSync('git', ['-C', repo, 'push', '-q', '--force', originOf(vm), `${commit}:refs/heads/candidate`], { env: { ...process.env, ...gitSshTo(vm) } });
    await sh(vm, `sudo git clone -q ${ROOT_ORIGIN} ${ROOT_REPO} && sudo git -C ${ROOT_REPO} checkout -q --detach ${commit}`);
    await sh(vm, 'sudo bash -s', false, bootstrapScript(k3sUrl, env, composeEnv, backendEnv));
    const setupCode = setupCodeFrom(await sh(vm, 'sudo cat /tmp/bootstrap.log'));
    if (!vm.exited) throw new Error('the bootstrapped root was not started by this process, so its power-off cannot be heard');
    await inVm(vm, 'sudo sync && sudo systemctl poweroff');
    await vm.exited;
    copyFileSync(join(vm.state.workDir, 'disk.qcow2'), into);
    return { setupCode, identity: vm.identity };
  } finally {
    await vm.destroy();
  }
}

export async function standUpRoot(label: string, stand: StandUp): Promise<StoodUp> {
  const { repo, commit, env = {}, composeEnv = {}, backendEnv = {}, work, keep } = stand;
  const snapshot = await rootSnapshot(VM_CACHE, commit, bootstrapInputsOf(repo, commit), { env, composeEnv, backendEnv }, (line) => console.log(`  ${line}`), (into) => bootstrappedDisk(`${label}-bootstrap`, into, stand));
  const root = await labRootVm(label, await findFreePort(), 60, keep, { disk: snapshot.disk, identity: snapshot.record.identity });
  const { vm } = root;
  const setupCode = snapshot.record.setupCode;
  await sh(vm, 'sudo systemctl start nowrinkles.service nowrinkles-workers.service');
  const ca = join(work, `${label}-ca.crt`);
  writeFileSync(ca, await sh(vm, `sudo cat ${LAB_CA}`));
  await untilRootReady(`${label} saying it is ready`, readyAt(labSide(root.tlsPort, ca), label), vm);
  return { ...root, ca, setupCode, commit: snapshot.record.commit };
}

export const ROOT_REACHED_AT = '/api/identity/keys';

export interface LabMachineOptions { memoryMB: number; diskGB: number; address: string; reboots?: boolean; keep: (vm: DisposableVm) => void }

export async function labMachineVm(label: string, root: RootReach, options: LabMachineOptions): Promise<DisposableVm> {
  const vm = await createDisposableVm(label, { memoryMB: options.memoryMB, cpus: 4, diskGB: options.diskGB, ...(options.reboots ? { reboots: true } : {}), lan: { connect: root.lanPort, address: `${options.address}/24`, nameservers: [ROOT_LAN] } });
  options.keep(vm);
  await sh(vm, [
    `echo '${labHostsLine(LAB_DOMAIN, ROOT_LAN)}' | sudo tee -a /etc/hosts >/dev/null`,
    `printf '%s' '${await sh(root.vm, `sudo cat ${LAB_CA}`)}' | sudo tee /usr/local/share/ca-certificates/koala-lab.crt >/dev/null`,
    'sudo update-ca-certificates >/dev/null',
    `curl -fsS -o /dev/null ${ROOT_URL}${ROOT_REACHED_AT}`,
    `curl -fsS -o /dev/null https://mesh.${LAB_DOMAIN}/health`,
  ].join(' && '));
  return vm;
}

export function imageOnRoot(vm: DisposableVm, image: string, tag: string): Promise<string> {
  const saved = spawn('docker', ['save', `${image}:${tag}`], { stdio: ['ignore', 'pipe', 'inherit'] });
  return inVm(vm, 'sudo docker load -q', false, saved.stdout).then(({ code, out }) => {
    if (code !== 0) throw new Error(`the image did not load on root: ${out.slice(-500)}`);
    return sh(vm, `sudo docker tag ${image}:${tag} 127.0.0.1:5000/${image}:${tag} && sudo docker push -q 127.0.0.1:5000/${image}:${tag} >/dev/null`);
  });
}

export async function firstAccount(atRoot: Side, setupCode: string, account: { email: string; password: string }, signIn: () => Promise<string>): Promise<string> {
  const registered = await atRoot('/api/auth/register', { method: 'POST', body: { ...account, inviteCode: setupCode } });
  if (registered.status !== 200) throw new Error(`the first account was not made: ${registered.status} ${registered.body}`);
  const cookie = await signIn();
  const me = JSON.parse((await atRoot('/api/auth/me', { cookie })).body) as { permissions?: { 'manage-accounts'?: boolean }; isAdmin?: boolean };
  if (!(me.permissions?.['manage-accounts'] ?? me.isAdmin)) throw new Error('the first account is not the admin');
  return cookie;
}

export interface KoalaPlaced { vm: DisposableVm; id: string; joined: string }

export interface PlaceKoala { name: string; label: string; address: string; k3sUrl: string; reboots?: boolean; keep: (vm: DisposableVm) => void; gone: () => Promise<string | undefined> }

export async function ownersKoala(root: RootReach, asOwner: Side, atKoala: Side, place: PlaceKoala): Promise<KoalaPlaced> {
  const adding = await asOwner('/api/my-machines/join-code', { method: 'POST', body: { koalaName: place.name } });
  if (adding.status !== 201) throw new Error(`root gave no machine command: ${adding.status} ${adding.body}`);
  const command = (JSON.parse(adding.body) as { command: string }).command;
  if (!/\/machine\.sh \| sh -s -- /.test(command)) throw new Error(`root's machine command is not the join: ${command}`);
  const vm = await labMachineVm(place.label, root, { memoryMB: KOALA_MACHINE_MB, diskGB: 60, address: place.address, ...(place.reboots ? { reboots: true } : {}), keep: place.keep });
  const joined = await sh(vm, `${command} --yes --k3s-mirror ${place.k3sUrl}`, true);
  const placed = await until('the owner\'s Koala installed on the machine and reporting ready to root', async () => {
    const found = (JSON.parse((await asOwner('/api/instances/mine')).body) as { instance: { id: string; status: string; detail?: string; url: string } | null }).instance;
    if (found?.status === 'failed') throw new Hopeless(`putting Koala on the machine failed: ${found.detail}`);
    return found?.status === 'ready' ? found : waiting(`its Koala is ${found?.status ?? 'not placed yet'}`);
  }, place.gone);
  if (placed.url !== `https://${place.name}.${LAB_DOMAIN}`) throw new Error(`the owner's Koala is at ${placed.url}, not https://${place.name}.${LAB_DOMAIN}`);
  const machines = (JSON.parse((await asOwner('/api/my-machines')).body) as { machines: Array<{ holdsKoala: boolean }> }).machines;
  if (machines.filter((machine) => machine.holdsKoala).length !== 1) throw new Error(`root does not list the machine holding Koala: ${JSON.stringify(machines)}`);
  await until(`https://${place.name}.${LAB_DOMAIN} through root's Caddy over the mesh`, async () => { const answer = await atKoala('/api/auth/sign-in'); return answer.status === 200 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, place.gone);
  return { vm, id: placed.id, joined };
}

export const openRootToLan = (vm: DisposableVm): Promise<string> =>
  sh(vm, [...labFirewall(LAB_LAN, ROOT_API_PORT).map((rule) => `sudo firewall-cmd --permanent --zone=public --add-rich-rule='${rule}' >/dev/null`), 'sudo firewall-cmd --reload >/dev/null'].join(' && '));

export interface Tunnel { port: number; gone: () => string | undefined; close: () => void }

export async function tunnelTo(vm: DisposableVm, address: string, port: number): Promise<Tunnel> {
  const local = await findFreePort();
  const child = spawn('ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${local}:${address}:${port}`, ...sshArgs(vm)], { stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  let ended: string | undefined;
  child.stderr!.on('data', (chunk) => { said += chunk; });
  child.on('exit', (code, signal) => { ended = `the ssh tunnel to ${address}:${port} on ${vm.host}:${vm.port} ended (${signal ?? `exit ${code}`})${said.trim() ? `: ${said.trim().slice(-500)}` : ''}`; });
  return { port: local, gone: () => ended, close: () => { if (ended === undefined) child.kill(); } };
}
