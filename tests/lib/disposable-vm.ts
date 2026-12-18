/**
 * Boots a real, disposable QEMU/KVM virtual machine — used by
 * tests/remote-host-integration.ts to prove the distributed-systems plan's Phase 2
 * ("generic SSH-based k3s bootstrap for remote hosts") actually works, without needing a real
 * VPS or touching the developer's own machine. A real VM (not a container) is required here:
 * k3s's install script manages itself via systemd, which a plain Docker container's init
 * doesn't run — confirmed while investigating this test, a container-based target isn't a
 * faithful stand-in for what Phase 2 actually targets (a real VPS or bare-metal workstation).
 *
 * Shells out to `qemu-system-x86_64`/`qemu-img`/`xorriso`/`ssh-keygen` — matches this
 * codebase's existing convention of shelling out to CLI tools rather than pulling in SDKs.
 */
import { untilFileSays } from '@koala/environments/testing/watch-file';
import { spawn } from 'child_process';
import { succeeded, type Followed } from '@koala/engine-core/processes';
import { here } from './processes.js';
import fs from 'fs/promises';
import fssync from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import { calculateRequiredVmMemoryMB } from './memory-budget.js';
import { DISK_TESTS, vmFolderOf } from '@koala/environments';
import { lanNicArgument, macFor, netplanFor, type LanSocket } from './vm-network.js';
import { ensureImageCaches, hostFromVm, registriesYamlForVm } from './image-cache.js';
import { randomBytes } from 'crypto';
import { cachedDownload } from './cached-download.js';
import { createHash } from 'crypto';
import { vmImageOf, type VmImage, type VmOs } from './vm-images.js';
import { monitorRefusal } from './vm-monitor.js';
import { keepThen, VM_FACTS_FILE } from './failure-evidence.js';

const CACHE_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '.vm-cache');
const PINS_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'dependencies.pins.json');

export interface DisposableVm {
  host: string;
  port: number;
  /**
   * The HOST-side port forwarded to the VM's k3s API server (VM port 6443). Confirmed live this
   * is required, not optional: with only SSH forwarded, CDKTF's kubectl-equivalent call to
   * "https://127.0.0.1:6443" silently hit THIS machine's own real management cluster (also
   * listening on 127.0.0.1:6443) instead of the VM's — a TLS cert mismatch, not a connection
   * error, so it looked like a k3s misconfiguration until traced to the missing port-forward.
   * A real remote target (a real VPS/workstation with its own mesh IP) never has this collision;
   * it's purely an artifact of this VM living on the same host as the thing testing it.
   */
  k3sApiPort: number;
  username: string;
  privateKeyPath: string;
  privateKey: string;
  forward: (hostPort: number, guestPort: number) => Promise<void>;
  snapshot: (label: string) => Promise<void>;
  restore: (label: string) => Promise<void>;
  gone: () => Promise<string | undefined>;
  destroy: () => Promise<void>;
  state: VmState;
  exited?: Promise<string>;
}

export interface VmIdentity { privateKey: string; macs: { uplink: string; lan: string } }

export interface VmState {
  name: string;
  workDir: string;
  port: number;
  k3sApiPort: number;
  username: string;
  monitorPath: string;
}

function monitorCommand(socketPath: string, command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let out = '';
    let sent = false;
    socket.on('data', (chunk) => {
      out += chunk.toString();
      const prompts = out.split('(qemu)').length - 1;
      if (!sent && prompts >= 1) {
        sent = true;
        socket.write(`${command}\n`);
      } else if (sent && prompts >= 2) {
        socket.end();
        resolve(out);
      }
    });
    socket.on('error', reject);
  });
}

export const VM_TOOLS = ['qemu-system-x86_64', 'qemu-img', 'xorriso', 'ssh-keygen', 'ssh'] as const;

export interface SeedFiles { userData: string; metaData: string; networkConfig?: string }

export const seedImageCommand = (seed: string, files: SeedFiles): { command: string; args: string[] } => ({
  command: 'xorriso',
  args: [
    '-as', 'mkisofs', '-output', seed, '-volid', 'cidata', '-joliet', '-rock', '-graft-points',
    `user-data=${files.userData}`,
    `meta-data=${files.metaData}`,
    ...(files.networkConfig === undefined ? [] : [`network-config=${files.networkConfig}`]),
  ],
});

async function checkPrereqs(): Promise<void> {
  const missing: string[] = [];
  for (const bin of VM_TOOLS) {
    if ((await here.run({ command: 'which', args: [bin] })).code !== 0) missing.push(bin);
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required tools for disposable-VM testing: ${missing.join(', ')}. ` +
      `Install them with: npm run setup`,
    );
  }
  if (!fssync.existsSync('/dev/kvm')) {
    throw new Error('/dev/kvm not found — hardware virtualization is required (check BIOS/VM settings and that the kvm kernel module is loaded).');
  }
  try {
    await fs.access('/dev/kvm', fssync.constants.R_OK | fssync.constants.W_OK);
  } catch {
    throw new Error('/dev/kvm exists but is not accessible to this user — check its permissions/group.');
  }
}

const ensureBaseImage = (image: VmImage): Promise<string> => cachedDownload(path.join(CACHE_DIR, image.file), async (to) => {
  console.log(`  ⬇  Downloading ${image.file} (cached at ${CACHE_DIR} for future runs)...`);
  await succeeded(here, { command: 'curl', args: ['-fL', '-o', to, image.url] });
  if (image.sha256) {
    const hash = createHash('sha256');
    for await (const chunk of fssync.createReadStream(to)) hash.update(chunk as Buffer);
    const sha256 = hash.digest('hex');
    if (sha256 !== image.sha256) throw new Error(`${image.file} has sha256 ${sha256}, not the pinned ${image.sha256}`);
  }
});

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw err;
  }
}

export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('Could not allocate a free port'))));
    });
    srv.on('error', reject);
  });
}

/**
 * Boots a fresh VM of the chosen OS reachable at 127.0.0.1:<forwarded-port> over SSH as a
 * passwordless-sudo user — everything ProvisionRemoteHostActivity needs from a real target.
 */
export interface DisposableVmOptions {
  memoryMB?: number;
  cpus?: number;
  diskGB?: number;
  forwards?: Array<{ host: number; guest: number }>;
  loopback?: Array<{ host: number; guest: number }>;
  reboots?: boolean;
  network?: string;
  lan?: LanSocket & { address: string; nameservers?: string[] };
  os?: VmOs;
  baseImage?: string;
  imageCaches?: boolean;
  identity?: VmIdentity;
}

export async function createDisposableVm(name: string, options: DisposableVmOptions = {}): Promise<DisposableVm & { identity: VmIdentity }> {
  await checkPrereqs();
  const image = vmImageOf(options.os ?? 'ubuntu-22.04', JSON.parse(await fs.readFile(PINS_FILE, 'utf8')) as Parameters<typeof vmImageOf>[1]);
  const baseImage = options.baseImage ?? await ensureBaseImage(image);
  const caches = options.imageCaches ?? true;
  if (caches) await ensureImageCaches();

  const vms = vmFolderOf(process.env, DISK_TESTS);
  await fs.mkdir(vms, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(vms, `disposable-vm-${name}-`));
  const overlayPath = path.join(workDir, 'disk.qcow2');
  const seedPath = path.join(workDir, 'seed.iso');
  const userDataPath = path.join(workDir, 'user-data.yaml');
  const metaDataPath = path.join(workDir, 'meta-data.yaml');
  const networkConfigPath = path.join(workDir, 'network-config.yaml');
  const keyPath = path.join(workDir, 'id_ed25519');
  const pidPath = path.join(workDir, 'qemu.pid');
  const serialLogPath = path.join(workDir, 'serial.log');
  const monitorPath = path.join(os.tmpdir(), `koala-vm-${randomBytes(6).toString('hex')}.sock`);

  if (options.identity) {
    console.log(`  🔑 ${name} keeps the SSH key of the VM whose disk it boots`);
    await fs.writeFile(keyPath, options.identity.privateKey, { mode: 0o600 });
  } else {
    console.log(`  🔑 Generating throwaway SSH keypair for ${name}...`);
    await succeeded(here, { command: 'ssh-keygen', args: ['-t', 'ed25519', '-N', '', '-f', keyPath, '-C', `disposable-vm-${name}`] });
  }
  const publicKey = options.identity ? '' : (await fs.readFile(`${keyPath}.pub`, 'utf8')).trim();
  const privateKey = await fs.readFile(keyPath, 'utf8');

  // Without an explicit size, the overlay inherits the base image's tiny ~2.2GB virtual size —
  // confirmed live: k3s's install ran fine but the k3s service itself then failed on every
  // startup with "no space left on device" partway through extracting its bundled images.
  // Ubuntu cloud images run cloud-init's growpart/resizefs modules by default on first boot, so
  // giving the overlay a real virtual size here is all that's needed — no extra cloud-init config.
  const diskGB = options.diskGB ?? 20;
  console.log(`  💽 Creating copy-on-write overlay disk for ${name} (${diskGB}G, auto-grown by cloud-init)...`);
  await succeeded(here, { command: 'qemu-img', args: ['create', '-f', 'qcow2', '-F', 'qcow2', '-b', baseImage, overlayPath, `${diskGB}G`] });

  await fs.writeFile(userDataPath, [
    '#cloud-config',
    'users:',
    `  - name: ${image.user}`,
    '    sudo: ALL=(ALL) NOPASSWD:ALL',
    '    shell: /bin/bash',
    '    ssh_authorized_keys:',
    `      - ${publicKey}`,
    'ssh_pwauth: false',
    'package_update: false',
    'package_upgrade: false',
    ...(caches ? [
      'write_files:',
      '  - path: /etc/rancher/k3s/registries.yaml',
      '    content: |',
      ...registriesYamlForVm(hostFromVm(options.network)).split('\n').map((line) => `      ${line}`),
    ] : []),
    ...(options.network ? [
      '  - path: /etc/systemd/resolved.conf.d/public.conf',
      '    content: |',
      '      [Resolve]',
      '      DNS=1.1.1.1 8.8.8.8',
      'runcmd:',
      '  - systemctl restart systemd-resolved',
    ] : []),
  ].join('\n'));
  await fs.writeFile(metaDataPath, [
    `instance-id: ${name}-${Date.now()}`,
    `local-hostname: ${name}`,
  ].join('\n'));

  const macs = options.identity?.macs ?? { uplink: macFor(randomBytes(3)), lan: macFor(randomBytes(3)) };
  if (options.lan) {
    await fs.writeFile(networkConfigPath, netplanFor({ uplinkMac: macs.uplink, lan: { mac: macs.lan, address: options.lan.address, ...(options.lan.nameservers ? { nameservers: options.lan.nameservers } : {}) } }));
  }
  if (!options.identity) {
    console.log(`  📀 Building cloud-init seed image for ${name}...`);
    await succeeded(here, seedImageCommand(seedPath, { userData: userDataPath, metaData: metaDataPath, ...(options.lan ? { networkConfig: networkConfigPath } : {}) }));
  }

  const sshPort = await findFreePort();
  const k3sApiPort = await findFreePort();

  // -cpu host: without it, QEMU defaults to a conservative virtual CPU model that doesn't expose
  // the host's real instruction set — confirmed live this made loki's minio sub-component crash
  // outright ("Fatal glibc error: CPU does not support x86-64-v2"), not a resource-pressure issue.
  // `-cpu host` passes the real host CPU's features straight through under KVM, matching what
  // every other pod on this platform already gets on bare metal.
  //
  // Memory is calculated (see tests/lib/memory-budget.ts), not guessed — repeatedly guessing
  // round numbers (2048 → 4096 → 6144 → 8192MB) here previously burned several full
  // deploy-and-fail cycles chasing a real "Insufficient memory" scheduling failure that turned
  // out to be an unconstrained Loki chart default (~9.8Gi for one sub-component alone, now fixed
  // in constructs/logging.ts) — no amount of guessing the VM size upward would have reliably
  // found that; measuring what's actually requested did.
  const memoryMB = options.memoryMB ?? await calculateRequiredVmMemoryMB();
  console.log(`  🚀 Booting ${name} (KVM-accelerated, ${memoryMB}MB RAM, SSH on 127.0.0.1:${sshPort}, k3s API on 127.0.0.1:${k3sApiPort})...`);
  const qemuErr = path.join(workDir, 'qemu.err');
  const qemu = spawn('qemu-system-x86_64', [
    '-enable-kvm',
    '-cpu', 'host',
    '-m', String(memoryMB),
    '-smp', String(options.cpus ?? 2),
    '-display', 'none',
    '-serial', `file:${serialLogPath}`,
    '-monitor', `unix:${monitorPath},server,nowait`,
    ...(options.reboots ? [] : ['-no-reboot']),
    '-drive', `file=${overlayPath},if=virtio,format=qcow2`,
    ...(options.identity ? [] : ['-drive', `file=${seedPath},if=virtio,format=raw,readonly=on`]),
    '-nic', `user,${options.network ? `net=${options.network},` : ''}${options.lan ? `mac=${macs.uplink},` : ''}hostfwd=tcp::${sshPort}-:22,hostfwd=tcp::${k3sApiPort}-:6443${(options.forwards ?? []).map((forward) => `,hostfwd=tcp::${forward.host}-:${forward.guest}`).join('')}`,
    ...(options.lan ? ['-nic', lanNicArgument(options.lan, macs.lan)] : []),
  ], { detached: true, stdio: ['ignore', 'ignore', fssync.openSync(qemuErr, 'w')] });
  const exited = new Promise<string>((resolve) => {
    qemu.on('exit', (code, signal) => {
      const said = fssync.existsSync(qemuErr) ? fssync.readFileSync(qemuErr, 'utf8').trim() : '';
      resolve(`${name}'s QEMU ended (${signal ?? code})${said ? `: ${said}` : ''}; see ${serialLogPath} for its console`);
    });
    qemu.on('error', (error) => resolve(`${name}'s QEMU could not start: ${error.message}`));
  });
  qemu.unref();
  if (qemu.pid === undefined) throw new Error(await exited);
  await fs.writeFile(pidPath, String(qemu.pid));

  const qemuPid = async (): Promise<number | undefined> =>
    (fssync.existsSync(pidPath) ? Number((await fs.readFile(pidPath, 'utf8')).trim()) || undefined : undefined);
  const tunnels: Followed[] = [];
  await fs.writeFile(path.join(workDir, VM_FACTS_FILE), JSON.stringify({ name, port: sshPort, username: image.user }));
  const destroy = () => keepThen(workDir, async () => {
    for (const tunnel of tunnels) tunnel.stop('SIGTERM');
    const pid = await qemuPid();
    if (pid && running(pid)) process.kill(pid, 'SIGKILL');
    await fs.rm(workDir, { recursive: true, force: true });
    await fs.rm(monitorPath, { force: true });
  });

  console.log(`  ⏳ Waiting for ${name} to finish booting and accept SSH...`);
  const gone = async (): Promise<string | undefined> => {
    const pid = await qemuPid();
    if (!pid) return `${name}'s QEMU left no process id; see ${serialLogPath} for boot console output`;
    return running(pid) ? undefined : `${name}'s QEMU process ${pid} is gone; see ${serialLogPath} for boot console output`;
  };
  const sshTo = (command: string) => ['-i', keyPath, '-p', String(sshPort), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', `${image.user}@127.0.0.1`, command];
  try {
    if (options.identity) {
      let ended: string | undefined;
      void exited.then((why) => { ended = why; });
      for (;;) {
        if (ended) throw new Error(ended);
        if ((await here.run({ command: 'ssh', args: sshTo('true') })).code === 0) break;
        await new Promise((done) => { setTimeout(done, 1000); });
      }
    } else {
    await untilFileSays(serialLogPath, /Cloud-init v\. \S+ finished at/, exited);
    await succeeded(here, { command: 'ssh', args: [
      '-i', keyPath,
      '-p', String(sshPort),
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=/dev/null',
      '-o', 'BatchMode=yes',
      `${image.user}@127.0.0.1`,
      'cloud-init status --wait',
    ] });
    }
  } catch (err) {
    await destroy();
    throw err;
  }
  console.log(`  ✅ ${name} is up and SSH-reachable`);
  for (const forward of options.loopback ?? []) {
    tunnels.push(here.start({ command: 'ssh', args: [
      '-i', keyPath, '-p', String(sshPort), '-N',
      '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'BatchMode=yes',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15',
      '-L', `127.0.0.1:${forward.host}:127.0.0.1:${forward.guest}`,
      `${image.user}@127.0.0.1`,
    ] }));
    console.log(`  ↔ 127.0.0.1:${forward.host} reaches ${name}'s own 127.0.0.1:${forward.guest}`);
  }

  return { ...handleOf({ name, workDir, port: sshPort, k3sApiPort, username: image.user, monitorPath }, privateKey, destroy, gone), exited, identity: { privateKey, macs } };
}

function handleOf(state: VmState, privateKey: string, destroy: () => Promise<void>, gone: () => Promise<string | undefined>): DisposableVm {
  const { name, monitorPath } = state;
  const said = async (command: string, failure: string): Promise<void> => {
    const refused = monitorRefusal(await monitorCommand(monitorPath, command), command);
    if (refused) throw new Error(`${name} ${failure}: ${refused}`);
  };
  return {
    host: '127.0.0.1',
    port: state.port,
    k3sApiPort: state.k3sApiPort,
    username: state.username,
    privateKeyPath: path.join(state.workDir, 'id_ed25519'),
    privateKey,
    forward: (hostPort, guestPort) => said(`hostfwd_add tcp:127.0.0.1:${hostPort}-:${guestPort}`, `would not forward 127.0.0.1:${hostPort} to its port ${guestPort}`),
    snapshot: (label) => said(`savevm ${label}`, `could not save its state as ${label}`),
    restore: (label) => said(`loadvm ${label}`, `could not go back to ${label}`),
    gone,
    destroy,
    state,
  };
}

async function pidIn(workDir: string): Promise<number | undefined> {
  const file = path.join(workDir, 'qemu.pid');
  return fssync.existsSync(file) ? Number((await fs.readFile(file, 'utf8')).trim()) || undefined : undefined;
}

export async function attachDisposableVm(state: VmState): Promise<DisposableVm | undefined> {
  const pid = await pidIn(state.workDir);
  if (!pid || !running(pid) || !fssync.existsSync(state.monitorPath)) return undefined;
  const destroy = () => keepThen(state.workDir, async () => {
    if (running(pid)) process.kill(pid, 'SIGKILL');
    await fs.rm(state.workDir, { recursive: true, force: true });
    await fs.rm(state.monitorPath, { force: true });
  });
  const gone = async () => (running(pid) ? undefined : `${state.name}'s QEMU process ${pid} is gone; see ${path.join(state.workDir, 'serial.log')}`);
  return handleOf(state, await fs.readFile(path.join(state.workDir, 'id_ed25519'), 'utf8'), destroy, gone);
}
