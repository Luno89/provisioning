import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { k3sMirror, type K3sMirror } from './lib/k3s-mirror.js';
import { createDisposableVm, findFreePort, type DisposableVm } from './lib/disposable-vm.js';
import { LAB_CA, labDnsmasq, labHostsLine, temporalCli } from './lib/release-lab.js';
import { answeringIn, answersThrough, nodePortsOf, probeCommand } from './lib/node-ports.js';
import { restoreRunNames, restoreRunStamp } from './lib/restore-lab.js';
import { mailCheckFrom } from '../apps/backend/src/platform/lib/mail-reputation.js';
import { until, waiting } from './lib/until.js';
import { labFetch } from './lib/lab-fetch.js';
import { fetchSide, type Hop } from './lib/handoff.js';
import { browsing } from './lib/browsing.js';
import { signInWithPassword } from '../apps/backend/src/accounts/services/sign-in/password-at-root.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const DOMAIN = 'koala.internal';
const ROOT_LAN = '10.77.0.1';
const ROOT_PORT = 3001;
const ROOT_URL = `http://app.${DOMAIN}:${ROOT_PORT}`;
const REPO_DIR = '/opt/nowrinkles';
const ORIGIN = '/opt/nowrinkles-origin.git';
const MINIO_IMAGE = 'pgsty/minio:RELEASE.2026-03-14T12-00-00Z';
const TAILSCALE_IMAGE = 'tailscale/tailscale:v1.88.2';
const NAMES = restoreRunNames(restoreRunStamp(Date.now(), randomBytes(3).toString('hex')));
const MINIO = NAMES.minio;
const PROBE = NAMES.probe;
const EMAIL = NAMES.email;
const PASSWORD = randomBytes(18).toString('base64url');
const MACHINE_NAME = NAMES.instanceId;
const BACKUP = {
  user: NAMES.backupUser,
  secret: randomBytes(18).toString('base64url'),
  password: randomBytes(24).toString('base64url'),
};

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const step = (message: string) => console.log(`\n▶ ${message}`);
const note = (message: string) => console.log(`  ${message}`);
const minutes = (since: number) => `${((Date.now() - since) / 60_000).toFixed(1)} min`;

const sshArgs = (vm: DisposableVm) => ['-i', vm.privateKeyPath, '-p', String(vm.port), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ServerAliveInterval=30', `${vm.username}@${vm.host}`];

function inVm(vm: DisposableVm, command: string, stream = false, input?: string): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    const child = spawn('ssh', [...sshArgs(vm), command], { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (input !== undefined) child.stdin!.end(input);
    let out = '';
    child.stdout!.on('data', (chunk) => { out += chunk; if (stream) process.stdout.write(`    ${String(chunk).replace(/\n(?!$)/g, '\n    ')}`); });
    child.stderr!.on('data', (chunk) => { out += chunk; if (stream) process.stderr.write(`    ${chunk}`); });
    child.on('close', (code) => done({ code: code ?? 1, out }));
  });
}

async function sh(vm: DisposableVm, command: string, stream = false, input?: string): Promise<string> {
  const { code, out } = await inVm(vm, command, stream, input);
  if (code !== 0) throw new Error(`exited ${code} running: ${command}\n${out.slice(-3000)}`);
  return out;
}

const https = async (tlsPort: number, ca: string, path: string, init: { method?: string; body?: unknown; cookie?: string } = {}): Promise<Hop> =>
  fetchSide(`https://app.${DOMAIN}:${tlsPort}`, undefined, labFetch(ca))(path, init);

interface Root { vm: DisposableVm; tlsPort: number }

let work = '';
const roots: Root[] = [];
const tunnels: ChildProcess[] = [];
interface Issuer { issuer: string; clientId: string; clientSecret: string }
let issuer: Issuer | undefined;
let issuerProcess: ChildProcess | undefined;

function startIssuer(redirectUri: string): Promise<Issuer> {
  const tsx = join(REPO, 'node_modules/.bin/tsx');
  issuerProcess = spawn(tsx, [join(REPO, 'tests/lib/stand-in-issuer-serve.ts'), redirectUri], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((done, fail) => {
    let said = '';
    issuerProcess!.stdout!.on('data', (chunk) => {
      said += chunk;
      const line = said.split('\n').find((candidate) => candidate.startsWith('{"issuer"'));
      if (line) done(JSON.parse(line) as Issuer);
    });
    issuerProcess!.on('exit', (code) => fail(new Error(`the stand-in issuer ended with ${code} before it answered`)));
  });
}
const SIGN_IN_LABEL = 'Restore stand-in';
const CALLBACK = `${ROOT_URL}/api/auth/provider/oidc/callback`;

const quoted = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

function reachIssuer(vm: DisposableVm, port: number): void {
  const tunnel = spawn('ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-R', `127.0.0.1:${port}:127.0.0.1:${port}`, ...sshArgs(vm)], { stdio: 'ignore' });
  tunnels.push(tunnel);
}

async function offeredBy(root: Root, ca: string): Promise<{ id: string; label: string }[]> {
  const answer = await https(root.tlsPort, ca, '/api/auth/sign-in');
  assert.equal(answer.status, 200, answer.body);
  return (JSON.parse(answer.body) as { providers?: { id: string; label: string }[] }).providers ?? [];
}

async function signsInWithStandIn(root: Root, ca: string, label: string): Promise<void> {
  assert.deepEqual(await offeredBy(root, ca), [{ id: 'oidc', label: SIGN_IN_LABEL }], `${label} does not offer the stand-in issuer`);
  const started = await until(`${label} starting a sign-in with the stand-in issuer`, async () => {
    const browser = browsing(`https://app.${DOMAIN}:${root.tlsPort}`, { send: labFetch(ca) });
    const resumed = await browser.resume().catch((err: Error) => err);
    if (resumed instanceof Error) return waiting(resumed.message.slice(0, 200));
    const answer = await browser.hop(`${resumed}/provider/oidc`);
    const location = answer.headers.get('location') ?? '';
    return answer.status === 302 && location.startsWith(`${issuer!.issuer}/auth?`) ? { location } : waiting(`HTTP ${answer.status}, location ${location.slice(0, 200)}`);
  }, () => root.vm.gone());
  const asked = new URL(started.location).searchParams;
  assert.equal(asked.get('client_id'), issuer!.clientId, `${label} asked the issuer as another client`);
  assert.equal(asked.get('redirect_uri'), CALLBACK, `${label} asked the issuer to send people back elsewhere`);
  assert.equal(asked.get('code_challenge_method'), 'S256');
}

let mirror: Promise<K3sMirror> | undefined;

async function standUpRoot(label: string, commit: string, signInEnv: Record<string, string> = {}): Promise<Root> {
  const k3s = await (mirror ??= k3sMirror());
  const tlsPort = await findFreePort();
  const vm = await createDisposableVm(label, { memoryMB: 12288, cpus: 4, diskGB: 60, forwards: [{ host: tlsPort, guest: 443 }], lan: { listen: await findFreePort(), address: `${ROOT_LAN}/24` }, os: 'almalinux-10' });
  const root = { vm, tlsPort };
  roots.push(root);
  await sh(vm, [
    `echo '${labHostsLine(DOMAIN, ROOT_LAN)}' | sudo tee -a /etc/hosts >/dev/null`,
    'sudo dnf install -y -q dnsmasq git >/dev/null',
    `printf '%s' '${labDnsmasq(DOMAIN, ROOT_LAN)}' | sudo tee /etc/dnsmasq.d/koala-lab.conf >/dev/null`,
    'sudo systemctl enable --quiet --now dnsmasq',
    'sudo systemctl restart dnsmasq',
    `sudo git init -q --bare ${ORIGIN} && sudo chown -R ${vm.username} ${ORIGIN} && sudo git config --system --add safe.directory ${ORIGIN}`,
  ].join(' && '));
  execFileSync('git', ['-C', REPO, 'push', '-q', '--force', `ssh://${vm.username}@127.0.0.1:${vm.port}${ORIGIN}`, `${commit}:refs/heads/candidate`],
    { env: { ...process.env, GIT_SSH_COMMAND: `ssh -i ${vm.privateKeyPath} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR` } });
  await sh(vm, `sudo git clone -q ${ORIGIN} ${REPO_DIR} && sudo git -C ${REPO_DIR} checkout -q --detach ${commit}`);
  const begun = Date.now();
  await sh(vm, 'sudo bash -s', false, [
    'set -euo pipefail',
    `export K3S_MIRROR=${k3s.url} CERTIFICATES=internal DOMAIN=${DOMAIN} PUBLIC_URL=${ROOT_URL}`,
    ...Object.entries(signInEnv).map(([name, value]) => `export ${name}=${quoted(value)}`),
    `bash ${REPO_DIR}/scripts/root-node/bootstrap.sh > /tmp/bootstrap.log 2>&1 || { tail -60 /tmp/bootstrap.log; exit 1; }`,
  ].join('\n'));
  await sh(vm, 'sudo systemctl start nowrinkles.service nowrinkles-workers.service');
  const ca = join(work, `${label}-ca.crt`);
  writeFileSync(ca, await sh(vm, `sudo cat ${LAB_CA}`));
  await until(`${label} answering through its Caddy`, async () => {
    const status = (await https(tlsPort, ca, '/api/identity/keys')).status;
    return status === 200 ? true : waiting(`HTTP ${status} through its Caddy`);
  }, () => vm.gone());
  note(`${label}: bootstrapped and answering in ${minutes(begun)}`);
  return root;
}

const headscale = (root: Root, args: string) => sh(root.vm, `sudo docker exec provisioning-headscale headscale ${args}`);
const nodeNames = async (root: Root) => (JSON.parse(await headscale(root, 'nodes list -o json')) as { given_name?: string; name?: string }[]).map((node) => node.given_name ?? node.name ?? '');
const temporal = async (root: Root, args: string) => {
  const server = (await sh(root.vm, "sudo docker ps --filter label=com.docker.compose.service=temporal --format '{{.Names}}'")).trim().split('\n')[0]!;
  assert.ok(server, 'root has no Temporal container');
  const adminTools = (await sh(root.vm, "sudo docker ps -a --filter label=com.docker.compose.service=temporal-schema --format '{{.Image}}'")).trim().split('\n')[0]!;
  assert.ok(adminTools, "root has no container of Temporal's admin tools");
  return sh(root.vm, `{ sudo ${temporalCli(server, adminTools)} ${args} --address 127.0.0.1:7236 2>/tmp/temporal-cli.err; } || { s=$?; cat /tmp/temporal-cli.err; exit $s; }`);
};
const WORKFLOW = NAMES.workflow;

async function teardown(): Promise<void> {
  for (const tunnel of tunnels) tunnel.kill();
  issuerProcess?.kill('SIGTERM');
  for (const root of roots) await root.vm.destroy().catch(() => undefined);
  if (mirror) await (await mirror).close();
  try { run('docker', ['rm', '-f', MINIO]); } catch { /* gone */ }
  if (work) rmSync(work, { recursive: true, force: true });
}

async function main(): Promise<void> {
  work = mkdtempSync(join(tmpdir(), 'restore-live-'));
  note(`this drill's containers, VMs, workflow and accounts end in ${NAMES.stamp}, and its teardown removes only those`);
  const commit = run('git', ['rev-parse', 'HEAD']).trim();
  const minioPort = await findFreePort();
  const repository = `s3:http://10.0.2.2:${minioPort}/koala-backup`;
  const backupEnv = `BACKUP_REPOSITORY=${repository} BACKUP_PASSWORD=${BACKUP.password} AWS_ACCESS_KEY_ID=${BACKUP.user} AWS_SECRET_ACCESS_KEY=${BACKUP.secret}`;

  step('an S3 store on this computer stands in for the provider\'s object storage');
  run('docker', ['run', '-d', '--name', MINIO, '-p', `127.0.0.1:${minioPort}:9000`, '-e', `MINIO_ROOT_USER=${BACKUP.user}`, '-e', `MINIO_ROOT_PASSWORD=${BACKUP.secret}`, MINIO_IMAGE, 'server', '/data']);
  note(`MinIO at 127.0.0.1:${minioPort}, which the VMs reach at 10.0.2.2`);

  step('a stand-in OpenID issuer in a process of its own on this computer, which each root reaches on its own loopback through an SSH tunnel');
  issuer = await startIssuer(CALLBACK);
  const issuerPort = Number(new URL(issuer.issuer).port);
  const signInEnv = { OIDC_ISSUER: issuer.issuer, OIDC_CLIENT_ID: issuer.clientId, OIDC_CLIENT_SECRET: issuer.clientSecret, OIDC_LABEL: SIGN_IN_LABEL };
  note(`issuer ${issuer.issuer}, client ${issuer.clientId}`);

  step('two fresh roots, each bootstrapped by the real bootstrap.sh in lab mode, side by side; the first given the issuer\'s settings on stdin, as a bought root is');
  const [first, second] = await Promise.all([standUpRoot(NAMES.firstRoot, commit, signInEnv), standUpRoot(NAMES.secondRoot, commit)]);
  const firstCa = join(work, `${NAMES.firstRoot}-ca.crt`);
  const secondFreshCa = join(work, `${NAMES.secondRoot}-ca.crt`);
  for (const root of [first, second]) reachIssuer(root.vm, issuerPort);

  step('the first root offers sign-in with the issuer it was given and starts one with it; the second, given none, offers passwords only');
  assert.equal((await sh(first.vm, `sudo stat -c %a ${REPO_DIR}/apps/backend/.env`)).trim(), '600');
  assert.equal((await sh(first.vm, `sudo grep -c '^OIDC_CLIENT_SECRET=' ${REPO_DIR}/apps/backend/.env`)).trim(), '1');
  assert.equal((await inVm(first.vm, `sudo grep -c -F ${quoted(issuer.clientSecret)} /tmp/bootstrap.log`)).out.trim(), '0', 'bootstrap.sh printed the client secret');
  await signsInWithStandIn(first, firstCa, 'the first root');
  assert.deepEqual(await offeredBy(second, secondFreshCa), [], 'the second root offers a sign-in provider it was never given');
  note(`the first root reads ${Object.keys(signInEnv).join(', ')} from its .env (mode 600), offers "${SIGN_IN_LABEL}", and sends a sign-in to the issuer as ${issuer.clientId} with ${CALLBACK}`);

  step('root checks its own mail: the blocklists\' own test address is listed through root\'s resolver, and its name, reverse DNS and port 25 are read');
  const mailChecked = sh(first.vm, `cd ${REPO_DIR} && sudo npx tsx scripts/root-node/mail-check.ts ${DOMAIN} --ip 127.0.0.2 --json`).then((out) => ({ out }), (error: Error) => ({ error }));

  step('root\'s node ports answer on its loopback and its mesh, where Koala reaches them, and say nothing on its network address, where kube-proxy would answer before ufw');
  const kubectl = `sudo ${REPO_DIR}/bin/kubectl --kubeconfig /var/lib/rancher/k3s-provisioning-lunorica/kubeconfig.yaml`;
  const nodePorts = nodePortsOf(JSON.parse(await sh(first.vm, `${kubectl} get svc -A -o json`)));
  assert.ok(nodePorts.length > 0, 'root\'s cluster has no node ports to probe');
  const meshIp = (await sh(first.vm, 'tailscale ip -4')).trim().split('\n')[0]!;
  const inside = async (address: string) => answeringIn(await sh(first.vm, probeCommand(address, nodePorts.map((entry) => entry.port))));
  const onLoopback = await inside('127.0.0.1');
  assert.ok(onLoopback.length > 0, `none of root's node ports (${nodePorts.map((entry) => `${entry.service}:${entry.port}`).join(', ')}) answers on its own loopback`);
  assert.deepEqual(await inside(meshIp), onLoopback, 'root\'s node ports do not answer on its mesh address as they do on its loopback');
  const forwards = new Map<number, number>();
  for (const port of onLoopback) {
    const hostPort = await findFreePort();
    await first.vm.forward(hostPort, port);
    forwards.set(port, hostPort);
  }
  const fromOutside = async () => (await Promise.all([...forwards].map(async ([port, hostPort]) => ((await answersThrough(hostPort)) ? port : undefined)))).filter((port): port is number => port !== undefined);
  assert.deepEqual(await fromOutside(), [], 'a node port of root answers on its network address');
  note(`${onLoopback.length} node ports (${nodePorts.filter((entry) => onLoopback.includes(entry.port)).map((entry) => `${entry.service}:${entry.port}`).join(', ')}) answer on 127.0.0.1 and ${meshIp}; from this computer, through the VM's own address, none says anything`);

  step('taken away, as on a root from before the setting, the same node ports answer from outside; harden-host.sh and k3s.sh, as update.sh runs them, close them again');
  await sh(first.vm, 'sudo rm /etc/rancher/k3s/config.yaml.d/koala-node-ports.yaml && sudo systemctl restart k3s-provisioning-lunorica');
  const exposed = await until('a node port of root answering from outside', async () => {
    const open = await fromOutside();
    return open.length ? open : waiting(`none of ${forwards.size} node ports answers from outside`);
  }, () => first.vm.gone());
  note(`without it, ${exposed.join(', ')} answered this computer through the VM's own address`);
  await sh(first.vm, `cd ${REPO_DIR} && sudo LAB=1 bash scripts/root-node/harden-host.sh`);
  const settled = await sh(first.vm, `cd ${REPO_DIR} && sudo bash scripts/root-node/k3s.sh`);
  assert.match(settled, /k3s restarted to take its new settings/, `k3s.sh did not write the node port setting back:\n${settled.slice(-1500)}`);
  await until('root\'s node ports to close to the outside again', async () => {
    const open = await fromOutside();
    return open.length === 0 ? true : waiting(`node ports ${open.join(', ')} still answer from outside`);
  }, () => first.vm.gone());
  await until('root\'s node ports answering on its loopback and mesh again', async () => {
    const [loopback, mesh] = await Promise.all([inside('127.0.0.1'), inside(meshIp)]);
    return loopback.length === onLoopback.length && mesh.length === onLoopback.length ? true : waiting(`${loopback.length} of ${onLoopback.length} answer on loopback, ${mesh.length} on the mesh`);
  }, () => first.vm.gone());
  note('k3s.sh wrote the setting back and restarted k3s: nothing answers from outside, everything answers on loopback and the mesh');

  const mailRun = await mailChecked;
  if ('error' in mailRun) throw mailRun.error;
  const mail = mailCheckFrom(mailRun.out);
  assert.ok(mail, `mail-check.ts printed no result:\n${mailRun.out}`);
  const listedOn = mail.blocklists.filter((list) => list.state === 'listed').map((list) => list.name);
  assert.ok(listedOn.length > 0, `no blocklist named its own test address through root's resolver: ${JSON.stringify(mail.blocklists)}`);
  assert.ok(mail.blocklists.every((list) => list.state !== 'clear'), `a blocklist read its own test address as clear: ${JSON.stringify(mail.blocklists)}`);
  note(`127.0.0.2, every list's test address, is on ${listedOn.join(', ')} through root's resolver${mail.blocklists.some((list) => list.state === 'unknown') ? `; ${mail.blocklists.filter((list) => list.state === 'unknown').map((list) => list.said).join('; ')}` : ''}; reverse DNS: ${mail.reverseDns?.said}; ${mail.port25.said}`);

  step('the first root holds an account, a machine joined through its real join, that machine on its mesh, and Temporal\'s history');
  const setupCode = (await sh(first.vm, `sudo grep '^ADMIN_SETUP_CODE=' ${REPO_DIR}/apps/backend/.env | cut -d= -f2-`)).trim();
  assert.equal((await https(first.tlsPort, firstCa, '/api/auth/register', { method: 'POST', body: { email: EMAIL, password: PASSWORD, inviteCode: setupCode } })).status, 200);
  const signedIn = await signInWithPassword(`https://app.${DOMAIN}:${first.tlsPort}`, { email: EMAIL, password: PASSWORD }, labFetch(firstCa));
  const owner = (JSON.parse((await https(first.tlsPort, firstCa, '/api/auth/me', { cookie: signedIn.cookie })).body) as { user?: { id: string }; id?: string });
  const ownerId = owner.user?.id ?? owner.id;
  assert.ok(ownerId, 'the account has no id');
  const made = await https(first.tlsPort, firstCa, '/api/my-machines/join-code', { method: 'POST', body: {}, cookie: signedIn.cookie });
  assert.equal(made.status, 201, made.body);
  const joined = await https(first.tlsPort, firstCa, '/api/machines/join', { method: 'POST', body: { code: (JSON.parse(made.body) as { code: string }).code, hostname: MACHINE_NAME, rootDir: '/home/restore/koala', os: 'restore drill' } });
  assert.equal(joined.status, 200, joined.body);
  const { deviceId, env: joinedEnv } = JSON.parse(joined.body) as { deviceId: string; env: Record<string, string> };
  const key = joinedEnv.MESH_AUTH_KEY;
  assert.ok(key, `root's join gave the machine no mesh key: ${Object.keys(joinedEnv).join(', ')}`);
  await sh(first.vm, `sudo install -m 644 ${LAB_CA} /var/tmp/${PROBE}-ca.crt`);
  await sh(first.vm, [
    `sudo docker run -d --name ${PROBE} --network host -v /var/tmp/${PROBE}-ca.crt:/lab-ca.crt:ro,z -e SSL_CERT_FILE=/lab-ca.crt`,
    `-e TS_AUTHKEY=${key} -e TS_HOSTNAME=${PROBE} -e TS_USERSPACE=true -e TS_STATE_DIR=/var/lib/tailscale`,
    `-e "TS_EXTRA_ARGS=--login-server=https://mesh.${DOMAIN}" -e TS_SOCKET=/tmp/probe.sock -e TS_TAILSCALED_EXTRA_ARGS=--port=0 ${TAILSCALE_IMAGE} >/dev/null`,
  ].join(' '));
  await until('the probe node on the first root\'s mesh', async () => {
    const names = await nodeNames(first);
    return names.includes(PROBE) ? true : waiting(`mesh nodes: ${names.join(', ') || 'none'}`);
  }, () => first.vm.gone());
  const firstMeshIp = (await sh(first.vm, 'tailscale ip -4')).trim().split('\n')[0]!;
  await temporal(first, `workflow start --type RestoreLiveProbe --task-queue restore-live --workflow-id ${WORKFLOW} --search-attribute 'KoalaOwner="platform"'`);
  note(`${EMAIL} is its admin, ${MACHINE_NAME} (${deviceId}) joined as their machine, ${PROBE} is on its mesh with that machine's key beside root at ${firstMeshIp}, and Temporal holds workflow ${WORKFLOW}`);

  step('the first root backs up: units.sh turns the nightly timer on once a repository is set, and backup.sh sends one encrypted snapshot');
  await sh(first.vm, `sudo bash -c 'for pair in ${backupEnv}; do echo "$pair" >> ${REPO_DIR}/apps/backend/.env; done'`);
  await sh(first.vm, `sudo REPO_DIR=${REPO_DIR} bash ${REPO_DIR}/scripts/root-node/units.sh`);
  assert.equal((await sh(first.vm, 'systemctl is-enabled koala-backup.timer koala-backup-check.timer')).trim(), 'enabled\nenabled');
  const backedUp = await sh(first.vm, `sudo REPO_DIR=${REPO_DIR} bash ${REPO_DIR}/scripts/root-node/backup.sh`, true);
  assert.match(backedUp, /backed up to .* snapshot [0-9a-f]{8}/);
  const checked = await sh(first.vm, `sudo REPO_DIR=${REPO_DIR} bash ${REPO_DIR}/scripts/root-node/backup.sh check`, true);
  assert.match(checked, /no errors were found/, 'restic found the repository damaged');
  note('restic read the snapshot back from the object store and found it whole');

  step('the second root, bootstrapped fresh, restores that snapshot with restore.sh');
  const restored = Date.now();
  await sh(second.vm, `sudo env ${backupEnv} REPO_DIR=${REPO_DIR} bash ${REPO_DIR}/scripts/root-node/restore.sh latest`, true);
  note(`restore.sh took ${minutes(restored)}`);
  const secondCa = join(work, 'restore-second-restored-ca.crt');
  writeFileSync(secondCa, await sh(second.vm, `sudo cat ${LAB_CA}`));
  await until('the restored root answering through its Caddy', async () => {
    const status = (await https(second.tlsPort, secondCa, '/api/identity/keys')).status;
    return status === 200 ? true : waiting(`HTTP ${status} through its Caddy`);
  }, () => second.vm.gone());

  step('the restored root is the first one: the same certificate authority, account, machine, mesh and history');
  const throughFirstCa = await https(second.tlsPort, firstCa, '/api/identity/keys');
  assert.equal(throughFirstCa.status, 200, `the restored root, reached with the first root's certificate authority, answered ${throughFirstCa.status}: ${throughFirstCa.body.slice(0, 300)}`);
  const again = await signInWithPassword(`https://app.${DOMAIN}:${second.tlsPort}`, { email: EMAIL, password: PASSWORD }, labFetch(firstCa)).catch((err: Error) => assert.fail(`the owner could not sign in on the restored root: ${err.message}`));
  const old = await https(second.tlsPort, firstCa, '/api/auth/me', { cookie: signedIn.cookie });
  assert.equal(old.status, 200, 'a session the first root signed is refused by the restored one, so its session key was not restored');
  const mine = JSON.parse((await https(second.tlsPort, firstCa, '/api/my-machines', { cookie: again.cookie })).body) as { machines?: { id: string; name: string }[] };
  assert.deepEqual(mine.machines?.map((machine) => `${machine.id} ${machine.name}`), [`${deviceId} ${MACHINE_NAME}`], `the restored root does not know the owner's machine: ${JSON.stringify(mine)}`);
  assert.ok((await nodeNames(second)).includes(PROBE), 'the restored Headscale does not know the probe node');
  const secondMeshIp = (await sh(second.vm, 'tailscale ip -4')).trim().split('\n')[0]!;
  assert.equal(secondMeshIp, firstMeshIp, 'the restored root is not the old root on its mesh');
  const described = JSON.parse(await temporal(second, `workflow describe --workflow-id ${WORKFLOW} -o json`)) as { workflowExecutionInfo?: { type?: { name?: string } } };
  assert.equal(described.workflowExecutionInfo?.type?.name, 'RestoreLiveProbe', 'the restored Temporal does not hold the workflow started before the backup');
  assert.equal((await sh(second.vm, 'systemctl is-active nowrinkles.service')).trim(), 'active');
  await signsInWithStandIn(second, firstCa, 'the restored root');
  note(`signed in with the old password and the old session, ${MACHINE_NAME} listed, ${PROBE} on the mesh, root at ${secondMeshIp} again, ${WORKFLOW} in Temporal, sign-in with "${SIGN_IN_LABEL}" back`);

  console.log('\nrestore live — PASS');
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    console.error(`\n${signal}: tearing down`);
    void teardown().finally(() => process.exit(1));
  });
}

async function whatWasThere(): Promise<void> {
  for (const root of roots) {
    const said = await inVm(root.vm, 'sudo systemctl status nowrinkles.service nowrinkles-workers.service --no-pager -l | head -30; sudo journalctl -u nowrinkles.service -u nowrinkles-workers.service --no-pager -n 120');
    console.error(`\n── ${root.vm.state.name}: its services and their last lines ──\n${said.out}`);
  }
}

main().then(async () => { await teardown(); process.exit(0); }, async (err) => {
  console.error(err);
  await whatWasThere().catch((reason: Error) => console.error(`  what the roots said could not be read: ${reason.message}`));
  await teardown();
  process.exit(1);
});
