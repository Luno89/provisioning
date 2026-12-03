import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { k3sMirror, type K3sMirror } from './lib/k3s-mirror.js';
import { attachDisposableVm, createDisposableVm, findFreePort, type DisposableVm } from './lib/disposable-vm.js';
import { buildAppImage } from './lib/gate-runs.js';
import { UPGRADE_WORDS } from '../apps/backend/src/instances/lib/self-upgrade.js';
import { dataVersionOf } from '../apps/backend/src/instances/lib/instance-updates.js';
import { LAB_CA, UPDATE_COPIES, endsWith, failedUpgradeReports, imageTagOf, inFlightRefusal, unsignedRefusal, labDnsmasq, labFirewall, labHostsLine, noted, revisionRunning, selinuxDenials, STAND_IN_REF, temporalCli, unhostable, upgradedToReady, carriedFrom, type Carried, type Report } from './lib/release-lab.js';
import { fetchSide, handOff, sessionFrom, type Hop, type Side, signedInLanding } from './lib/handoff.js';
import { nodePortsOf } from './lib/node-ports.js';
import { until, Hopeless, waiting } from './lib/until.js';
import { labFetch } from './lib/lab-fetch.js';
import { signInWithPassword } from '../apps/backend/src/accounts/services/sign-in/password-at-root.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const PREVIOUS_REF = process.env.RELEASE_LIVE_PREVIOUS ?? execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
const UNHOSTED = unhostable(PREVIOUS_REF);
const PREVIOUS_LABEL = UNHOSTED ? STAND_IN_REF : PREVIOUS_REF;
const DOMAIN = 'koala.internal';
const ROOT_LAN = '10.77.0.1';
const LAN = '10.77.0.0/24';
const INSTANCE_LAN = '10.77.0.2';
const ROOT_PORT = 3001;
const ROOT_URL = `http://app.${DOMAIN}:${ROOT_PORT}`;
const TLS_PORT = 18443;
const IMAGE_REPO = 'nowrinkles/app';
const REPO_DIR = '/opt/nowrinkles';
const ORIGIN = '/opt/nowrinkles-origin.git';
const UPDATE_SH = '/opt/koala-release/update.sh';
const NAMESPACE = 'nowrinkles';
const RESUME_FILE = join(REPO, 'tests', '.vm-work', 'release-live-resume.json');
const BEFORE_CANDIDATE = 'before-candidate';
const resumed: Carried | undefined = process.argv.includes('--from-candidate') ? carriedFrom(readFileSync(RESUME_FILE, 'utf8')) : undefined;
const STAMP = resumed?.stamp ?? Date.now().toString(36);
const NAME = `rl${STAMP}`;
const EMAIL = `release-live-${STAMP}@example.com`;
const PASSWORD = resumed?.password ?? randomBytes(18).toString('base64url');
const CANDIDATE_REF = 'v2099.12.31';
const LYNIS_FLOOR = 54;
const LYNIS_GROUPS = 'accounting authentication boot_services file_integrity file_permissions firewalls kernel kernel_hardening logging malware networking ports_packages scheduling shells ssh storage time tooling';
const UNSIGNED_REF = 'v2099.12.30';
const SIGNERS = '/etc/koala/release-signers';
const MANIFESTS = 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json';

const run = (cmd: string, args: string[], env: Record<string, string> = {}) =>
  execFileSync(cmd, args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
const step = (message: string) => console.log(`\n▶ ${message}`);
const note = (message: string) => console.log(`  ${message}`);
const minutes = (since: number) => `${((Date.now() - since) / 60_000).toFixed(1)} min`;

const sshArgs = (vm: DisposableVm) => ['-i', vm.privateKeyPath, '-p', String(vm.port), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ServerAliveInterval=30', `${vm.username}@${vm.host}`];

function inVm(vm: DisposableVm, command: string, stream = false, input?: NodeJS.ReadableStream): Promise<{ code: number; out: string }> {
  return new Promise((resolveP) => {
    const child = spawn('ssh', [...sshArgs(vm), command], { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    if (input) input.pipe(child.stdin!);
    let out = '';
    child.stdout!.on('data', (chunk) => { out += chunk; if (stream) process.stdout.write(`    ${String(chunk).replace(/\n(?!$)/g, '\n    ')}`); });
    child.stderr!.on('data', (chunk) => { out += chunk; if (stream) process.stderr.write(`    ${chunk}`); });
    child.on('close', (code) => resolveP({ code: code ?? 1, out }));
  });
}

async function sh(vm: DisposableVm, command: string, stream = false): Promise<string> {
  const { code, out } = await inVm(vm, command, stream);
  if (code !== 0) throw new Error(`exited ${code} running: ${command}\n${out.slice(-3000)}`);
  return out;
}

async function noSelinuxDenials(vm: DisposableVm, after: string): Promise<void> {
  const { code, out } = await inVm(vm, 'sudo ausearch -m AVC,USER_AVC,SELINUX_ERR -ts boot');
  if (code !== 0 && !out.includes('<no matches>')) throw new Error(`ausearch could not read root's audit log: ${out.slice(-1000)}`);
  assert.deepEqual(selinuxDenials(out), [], `SELinux denied root something after ${after}:\n${out.slice(-4000)}`);
}

interface UpdatesSeen { auto: boolean; picked?: string; running?: string; target: string; checking?: string; releases: { imageTag: string; current: boolean; choosable: boolean; withdrawn?: { at: string; by: string } }[] }

let work = '';
let mirror: K3sMirror | undefined;
let root: DisposableVm | undefined;
let instance: DisposableVm | undefined;
const gone = async (): Promise<string | undefined> => (await root?.gone()) ?? (await instance?.gone());
let previousTag = '';

const httpsSide = (host: string): Side => fetchSide(`https://${host}:${TLS_PORT}`, undefined, labFetch(join(work, 'ca.crt')));
const https = async (host: string, path: string, init: { method?: string; body?: unknown; cookie?: string } = {}): Promise<Hop> => httpsSide(host)(path, init);

const json = <T>(answer: Hop): T => JSON.parse(answer.body) as T;

async function buildImage(commit: string, label: string): Promise<string> {
  await buildAppImage(REPO, commit, (line) => note(`${label}: ${line}`));
  return imageTagOf(commit);
}

const SANDBOX_PROCEDURE = (id: string) => ({ schema: 2, id, version: '1', name: 'Release rehearsal', describe: 'runs code in a sandbox', budget: {}, start: 'provision', cleanup: 'release',
  nodes: [
    { id: 'provision', kind: 'provision-sandbox', settings: {}, position: { x: 0, y: 0 } },
    { id: 'stamp', kind: 'run-code', settings: { body: "return { host: (await import('node:os')).hostname() }", inputs: [], outputs: [{ name: 'host', type: 'text' }] }, position: { x: 260, y: 0 } },
    { id: 'done', kind: 'finish', settings: { outcome: 'ok' }, position: { x: 520, y: 0 } },
    { id: 'broke', kind: 'finish', settings: { outcome: 'failed' }, position: { x: 520, y: 160 } },
    { id: 'unavailable', kind: 'finish', settings: { outcome: 'failed' }, position: { x: 260, y: 160 } },
    { id: 'release', kind: 'release-sandbox', settings: {}, position: { x: 0, y: 320 } },
    { id: 'cleaned', kind: 'finish', settings: { outcome: 'ok' }, position: { x: 260, y: 320 } }],
  wires: [
    { from: { node: 'provision', socket: 'environment' }, to: { node: 'stamp', socket: 'environment' } },
    { from: { node: 'provision', socket: 'environment' }, to: { node: 'release', socket: 'environment' } },
    { from: { node: 'provision', socket: 'reason' }, to: { node: 'unavailable', socket: 'reason' } },
    { from: { node: 'stamp', socket: 'host' }, to: { node: 'done', socket: 'result' } },
    { from: { node: 'stamp', socket: 'error' }, to: { node: 'broke', socket: 'reason' } }],
  flow: [{ from: 'provision', exit: 'ready', to: 'stamp' }, { from: 'provision', exit: 'unavailable', to: 'unavailable' }, { from: 'stamp', exit: 'ok', to: 'done' }, { from: 'stamp', exit: 'failed', to: 'broke' }, { from: 'release', exit: 'done', to: 'cleaned' }],
  groups: [] });

async function teardown(): Promise<void> {
  await instance?.destroy();
  await root?.destroy();
  await mirror?.close();
  if (work) rmSync(work, { recursive: true, force: true });
}

async function releaseTagsOnRoot(vm: DisposableVm, previous: string, candidate: string, candidateTag: string, fresh: boolean): Promise<void> {
  const labKey = join(work, 'release-key');
  if (fresh) run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'the release rehearsal\'s throwaway key', '-f', labKey]);
  const signing = ['-c', 'gpg.format=ssh', '-c', `user.signingkey=${labKey}`];
  const previousMessage = UNHOSTED
    ? `${STAND_IN_REF}\n\nShipped and released from ${imageTagOf(previous)}: the release rehearsal's stand-in for ${PREVIOUS_REF}, which a hardened root cannot run.`
    : run('git', ['tag', '--list', '--format=%(contents:subject)%0a%0a%(contents:body)', PREVIOUS_REF]).trim();
  const tagClone = join(work, 'tags.git');
  if (fresh) run('git', ['clone', '-q', '--bare', '--shared', REPO, tagClone]);
  const inTags = (args: string[], env: Record<string, string> = {}) => run('git', ['-C', tagClone, ...args], env);
  if (fresh && !UNHOSTED) inTags(['tag', '-d', PREVIOUS_LABEL]);
  if (fresh) inTags([...signing, 'tag', '-s', PREVIOUS_LABEL, previous, '-m', previousMessage]);
  inTags([...signing, 'tag', '-f', '-s', CANDIDATE_REF, candidate, '-m', `${CANDIDATE_REF}\n\nShipped and released from ${candidateTag} after ${PREVIOUS_LABEL}: the release rehearsal's own tag, signed by its throwaway key.`]);
  inTags(['tag', '-f', '-a', UNSIGNED_REF, candidate, '-m', `${UNSIGNED_REF}\n\nShipped and released from ${candidateTag} after ${PREVIOUS_LABEL}: signed by nobody.`],
    { GIT_COMMITTER_DATE: new Date(Date.now() - 86_400_000).toISOString() });
  inTags(['push', '-q', '--force', `ssh://${vm.username}@127.0.0.1:${vm.port}${ORIGIN}`, `${previous}:refs/heads/previous`, `${candidate}:refs/heads/candidate`,
    ...[PREVIOUS_LABEL, CANDIDATE_REF, UNSIGNED_REF].map((name) => `refs/tags/${name}:refs/tags/${name}`)],
    { GIT_SSH_COMMAND: `ssh -i ${vm.privateKeyPath} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR` });
  if (!fresh) {
    await sh(vm, `sudo git -C ${REPO_DIR} fetch -q --force origin candidate 'refs/tags/*:refs/tags/*' && ${UPDATE_COPIES.map((name) => `sudo git -C ${REPO_DIR} show ${candidate}:scripts/root-node/${name} | sudo tee $(dirname ${UPDATE_SH})/${name} >/dev/null`).join(' && ')}`);
    return;
  }
  await sh(vm, `sudo git clone -q ${ORIGIN} ${REPO_DIR} && sudo git -C ${REPO_DIR} checkout -q --detach ${candidate} && sudo mkdir -p $(dirname ${UPDATE_SH}) && sudo cp ${UPDATE_COPIES.map((name) => `${REPO_DIR}/scripts/root-node/${name}`).join(' ')} $(dirname ${UPDATE_SH})/${UNHOSTED ? ` && sudo git -C ${REPO_DIR} checkout -q --detach ${previous}` : ''}`);
  const signer = Buffer.from(`koala-release namespaces="git" ${readFileSync(`${labKey}.pub`, 'utf8').trim()}\n`).toString('base64');
  await sh(vm, `sudo mkdir -p $(dirname ${SIGNERS}) && echo ${signer} | base64 -d | sudo tee ${SIGNERS} >/dev/null`);
  note(`${REPO_DIR} is a clone of this repository with ${PREVIOUS_LABEL}, the candidate as ${CANDIDATE_REF} and ${UNSIGNED_REF}; root trusts only the rehearsal's throwaway key, which signed all but ${UNSIGNED_REF}; the candidate's update.sh is kept at ${UPDATE_SH}`);
}

async function main(): Promise<void> {
  const k3s = mirror = await k3sMirror();
  const begun = Date.now();
  work = resumed?.work ?? mkdtempSync(join(tmpdir(), 'release-live-'));
  const dirty = run('git', ['status', '--porcelain']).trim().split('\n').filter((line) => line && !/last-passed\.json|LAST-PASSED\.md/.test(line));
  if (dirty.length) note(`uncommitted changes are not part of the candidate: ${dirty.join(', ')}`);
  const candidate = run('git', ['rev-parse', 'HEAD']).trim();
  if (UNHOSTED) {
    step(`${PREVIOUS_REF} is not rehearsed: ${UNHOSTED.why}, and no real root ever ran it. The candidate's parent commit stands in for it as ${STAND_IN_REF}: root bootstraps on it, then updates, refuses, upgrades its instance and rolls back between it and the candidate`);
  }
  const previous = resumed?.previous ?? (UNHOSTED ? run('git', ['rev-parse', `${candidate}^`]).trim() : run('git', ['rev-parse', `${PREVIOUS_REF}^{commit}`]).trim());
  assert.notEqual(candidate, previous, `the candidate is ${PREVIOUS_LABEL} itself; commit something to rehearse an update`);
  const candidateTag = imageTagOf(candidate);

  const instanceHost = `${NAME}.${DOMAIN}`;
  const appHost = `books-${NAME}.${DOMAIN}`;
  const c = { rootCookie: resumed?.rootCookie ?? '', cookie: resumed?.cookie ?? '', instanceId: resumed?.instanceId ?? '', projectId: resumed?.projectId ?? '', repoFile: resumed?.repoFile ?? '', deploymentId: resumed?.deploymentId ?? '', registry: resumed?.registry ?? '' };
  const rootHead = async () => (await sh(root!, `sudo git -C ${REPO_DIR} rev-parse HEAD`)).trim();
  const rootReleaseTag = async () => (await sh(root!, `sudo grep '^INSTANCE_IMAGE_TAG=' ${REPO_DIR}/apps/backend/.env | cut -d= -f2-`)).trim();
  const rootAnswers = async () => { const answer = await https(`app.${DOMAIN}`, '/api/identity/keys'); return answer.status === 200 ? true as const : waiting(`app.${DOMAIN} answered ${answer.status}: ${answer.body.slice(0, 200)}`); };
  const signInAtRoot = async (): Promise<string> =>
    (await signInWithPassword(`https://app.${DOMAIN}:${TLS_PORT}`, { email: EMAIL, password: PASSWORD }, labFetch(join(work, 'ca.crt')))).cookie;
  const keepRootSession = async (on: string) => {
    if ((await https(`app.${DOMAIN}`, '/api/auth/me', { cookie: c.rootCookie })).status !== 401) return;
    c.rootCookie = await signInAtRoot();
    note(`root on ${on} does not take the session the release before it signed, so the owner signs in again`);
  };
  const asOwner = (path: string, init: { method?: string; body?: unknown } = {}) => https(`app.${DOMAIN}`, path, { ...init, cookie: c.rootCookie });
  const koala = async () => json<{ instance: { id: string; status: string; detail?: string; url: string; name?: string } | null }>(await asOwner('/api/instances/mine')).instance;
  const mine = async () => {
    const found = await koala();
    if (!found) throw new Hopeless('root has no Koala for the owner any more');
    return found;
  };
  const kubectl = (args: string) => sh(instance!, `sudo kubectl -n ${NAMESPACE} ${args}`);
  const helm = (args: string) => sh(instance!, `{ sudo ~/.local/share/koala/bin/helm -n ${NAMESPACE} --kubeconfig /etc/rancher/k3s/k3s.yaml ${args} 2>/tmp/helm.err; } || { s=$?; cat /tmp/helm.err; exit $s; }`);
  const handoff = async (): Promise<string> => {
    const atRoot: Side = (path, init = {}) => httpsSide(`app.${DOMAIN}`)(path, { ...init, cookie: [c.rootCookie, init.cookie].filter(Boolean).join('; ') });
    const { exchange, location } = await handOff(atRoot, httpsSide(instanceHost), '/api/identity/go');
    assert.ok(location.startsWith(`https://${instanceHost}/`), `root sent the owner to ${location}`);
    assert.ok(signedInLanding(exchange), `the instance did not sign the owner in: ${exchange.status} ${exchange.body.slice(0, 300)}`);
    return (sessionFrom(exchange.setCookies) ?? '');
  };
  const onInstance = (path: string, init: { method?: string; body?: unknown } = {}) => https(instanceHost, path, { ...init, cookie: c.cookie });
  const repositoryWorks = async (mark: string) => {
    const opened = json<{ content: string; sha: string }>(await onInstance(`/api/projects/${c.projectId}/files/content?path=${encodeURIComponent(c.repoFile)}`));
    const wrote = await onInstance(`/api/projects/${c.projectId}/files/content`, { method: 'PUT', body: { path: c.repoFile, content: `${opened.content}\n${mark}\n`, sha: opened.sha } });
    assert.ok(wrote.status < 300, `the repository took no commit: ${wrote.body}`);
    const read = json<{ content: string }>(await onInstance(`/api/projects/${c.projectId}/files/content?path=${encodeURIComponent(c.repoFile)}`));
    assert.ok(read.content.endsWith(`${mark}\n`), 'the repository does not hold the commit');
  };
  const appAnswers = () => until(`the app at https://${appHost}`, async () => { const answer = await https(appHost, '/'); return answer.status < 400 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, gone);
  const sandboxedRun = async (id: string) => {
    const saved = await onInstance(`/api/procedures/${id}`, { method: 'PUT', body: SANDBOX_PROCEDURE(id) });
    assert.equal(saved.status, 200, saved.body);
    const started = json<{ runId: string }>(await onInstance('/api/engine/runs', { method: 'POST', body: { agent: 'executor', message: 'live', procedure: id } }));
    const traces = await until(`the sandboxed run ${id} finishing`, async () => {
      const list = json<{ traces: Array<{ node: string; exit?: string; outputs?: { host?: string }; finish?: { outcome: string } }> }>(await onInstance(`/api/engine/runs/${started.runId}/traces`)).traces;
      return list.some((trace) => trace.node === 'cleaned') ? list : waiting(`${list.length} traces, the last at ${list.at(-1)?.node ?? 'none'}`);
    }, gone);
    assert.equal(traces.find((trace) => trace.node === 'stamp')?.exit, 'ok', 'the code did not run');
    assert.equal(traces.find((trace) => trace.node === 'done')?.finish?.outcome, 'ok', 'the run did not finish ok');
    assert.equal(traces.find((trace) => trace.node === 'stamp')?.outputs?.host, 'workspace', 'the code did not run in a sandbox pod');
  };
  const watchReports = async () => {
    let trail: Report[] = [noted([], await mine())[0]!];
    const timer = setInterval(() => { mine().then((seen) => { trail = noted(trail, seen); }, () => undefined); }, 2000);
    return async () => { clearInterval(timer); trail = noted(trail, await mine()); return trail; };
  };
  const jobEnds = (name: string) => until(`the self-upgrade job ${name} ending`, async () => {
    const conditions = (await kubectl(`get job ${name} -o jsonpath='{.status.conditions[*].type}'`)).trim();
    return conditions.includes('Complete') || conditions.includes('Failed') ? conditions : waiting(`its conditions: ${conditions || 'none yet'}`);
  }, gone);
  const checkIn = async (name: string) => {
    const stop = await watchReports();
    await kubectl(`create job --from=cronjob/instance-self-upgrade ${name}`);
    const ended = await jobEnds(name);
    await until(`root showing the instance settled after ${name}`, async () => {
      const seen = await mine();
      return seen.status === 'installing' ? waiting(`root shows it ${seen.status}: ${seen.detail ?? ''}`) : true;
    }, gone);
    return { ended, trail: await stop() };
  };
  const rolledOut = async () => {
    const names = (await kubectl(`get deploy -o jsonpath='{range .items[*]}{.metadata.name}{"\\n"}{end}'`)).trim().split('\n').filter(Boolean);
    for (const name of names) await kubectl(`rollout status deploy/${name}`);
  };
  const deploymentImages = async () => Object.fromEntries((await kubectl(`get deploy -o jsonpath='{range .items[*]}{.metadata.name}={.spec.template.spec.containers[0].image}{"\\n"}{end}'`)).trim().split('\n').map((line) => line.split('=') as [string, string]));
  const allOn = async (tag: string) => {
    const images = await deploymentImages();
    for (const process of ['backend', 'worker-engine', 'worker-cluster', 'worker-host']) assert.equal(images[`instance-${process}`]?.replace(/@sha256:[0-9a-f]+$/, ''), `${c.registry}:${tag}`, `instance-${process} is not on ${tag}`);
    await until(`every deployment ready on ${tag}`, async () => {
      const ready = (await kubectl(`get deploy -o jsonpath='{range .items[*]}{.metadata.name}={.status.readyReplicas}{"\\n"}{end}'`)).trim().split('\n');
      const notReady = ready.filter((line) => line.startsWith('instance-') && !line.endsWith('=1'));
      return notReady.length === 0 ? true : waiting(`not ready: ${notReady.join(', ')}`);
    }, gone);
  };

  step(`the image is built at ${PREVIOUS_LABEL} (${imageTagOf(previous)}) and at the candidate (${candidateTag})`);
  previousTag = resumed?.previousTag ?? await buildImage(previous, PREVIOUS_LABEL);
  await buildImage(candidate, 'candidate');

  if (!resumed) {
    step('root: a disposable AlmaLinux 10 VM on a lab network, bootstrapped by the real bootstrap.sh in lab mode');
    const lanPort = await findFreePort();
    root = await createDisposableVm('release-root', { memoryMB: 12288, cpus: 4, diskGB: 80, forwards: [{ host: TLS_PORT, guest: 443 }], lan: { listen: lanPort, address: `${ROOT_LAN}/24` }, os: 'almalinux-10' });
    await sh(root, [
      `echo '${labHostsLine(DOMAIN, ROOT_LAN)}' | sudo tee -a /etc/hosts >/dev/null`,
      'sudo dnf install -y -q dnsmasq git >/dev/null',
      `printf '%s' '${labDnsmasq(DOMAIN, ROOT_LAN)}' | sudo tee /etc/dnsmasq.d/koala-lab.conf >/dev/null`,
      'sudo systemctl enable --quiet --now dnsmasq',
      'sudo systemctl restart dnsmasq',
      `sudo git init -q --bare ${ORIGIN} && sudo chown -R ${root.username} ${ORIGIN} && sudo git config --system --add safe.directory ${ORIGIN}`,
    ].join(' && '));
    note(`lab DNS answers *.${DOMAIN} with ${ROOT_LAN}`);
    await releaseTagsOnRoot(root, previous, candidate, candidateTag, true);
    const bootstrapped = Date.now();
    await sh(root, `sudo env K3S_MIRROR=${k3s.url} CERTIFICATES=internal DOMAIN=${DOMAIN} PUBLIC_URL=${ROOT_URL} bash ${REPO_DIR}/scripts/root-node/bootstrap.sh`, true);
    note(`bootstrap.sh finished in ${minutes(bootstrapped)}${UNHOSTED ? `, on ${STAND_IN_REF} (${imageTagOf(previous)})` : ''}`);
    writeFileSync(join(work, 'ca.crt'), await sh(root, `sudo cat ${LAB_CA}`));
    await sh(root, [...labFirewall(LAN, ROOT_PORT).map((rule) => `sudo firewall-cmd --permanent --zone=public --add-rich-rule='${rule}' >/dev/null`), 'sudo firewall-cmd --reload >/dev/null'].join(' && '));
    note(`root's firewall opens the lab DNS and root's API at ${ROOT_URL} to the lan alone`);
    const hardened = await sh(root, [
      'getenforce',
      'sudo sysctl -n net.ipv4.conf.all.accept_redirects kernel.kptr_restrict kernel.dmesg_restrict fs.protected_symlinks',
      'sudo sshd -T | grep -E "^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|allowusers|x11forwarding) "',
      'sudo docker info --format "{{.LoggingDriver}} {{.LiveRestoreEnabled}} {{json .SecurityOptions}}"',
      'systemctl is-enabled dnf-automatic.timer',
      'grep -E "^(upgrade_type|apply_updates) = " /etc/dnf/automatic.conf',
      'sudo stat -c %a /var/lib/rancher/k3s-provisioning-lunorica/kubeconfig.yaml',
      'sudo find /var/log/journal -name system.journal | grep -q . && echo journal-kept',
    ].join(' && '));
    for (const line of ['Enforcing\n', '0\n2\n1\n1', 'permitrootlogin no', 'passwordauthentication no', 'kbdinteractiveauthentication no', `allowusers ${root.username}`, 'x11forwarding no', 'local true', 'name=selinux', 'no-new-privileges', '\nenabled\n', 'upgrade_type = security', 'apply_updates = yes', '\n600\n', 'journal-kept']) {
      assert.ok(hardened.includes(line), `root's hardening is missing ${JSON.stringify(line)}:\n${hardened}`);
    }
    note(`root keeps its hardening: SELinux enforcing, no redirects, kernel pointers and dmesg hidden, SSH by key for ${root.username} only, Docker confined by SELinux without new privileges and with rotating logs, daily security updates, a private kubeconfig and a kept journal`);
    await noSelinuxDenials(root, 'bootstrap.sh');
    note('SELinux denied nothing while bootstrap.sh installed root');
    await sh(root, `sudo dnf install -y -q epel-release >/dev/null && sudo dnf install -y -q lynis >/dev/null && sudo lynis audit system --quiet --no-colors --tests-from-group "${LYNIS_GROUPS}" >/dev/null 2>&1; true`);
    const lynis = Number((await sh(root, "sudo grep '^hardening_index=' /var/log/lynis-report.dat | cut -d= -f2")).trim());
    assert.ok(lynis >= LYNIS_FLOOR, `Lynis scores root's hardening ${lynis}, below the floor of ${LYNIS_FLOOR}: sudo lynis show details on the lab root, or /var/log/lynis-report.dat`);
    note(`Lynis scores root's hardening ${lynis} (the release needs at least ${LYNIS_FLOOR})`);

    step(`root's registry is given the ${PREVIOUS_LABEL} image, and release-watch.sh, as npm run release runs it over SSH, moves root onto ${PREVIOUS_LABEL} with the real update.sh`);
    const saved = spawn('docker', ['save', `${IMAGE_REPO}:${previousTag}`], { stdio: ['ignore', 'pipe', 'inherit'] });
    const loaded = await inVm(root, 'sudo docker load -q', false, saved.stdout);
    assert.equal(loaded.code, 0, `the image did not load on root: ${loaded.out.slice(-500)}`);
    await sh(root, `sudo docker tag ${IMAGE_REPO}:${previousTag} 127.0.0.1:5000/${IMAGE_REPO}:${previousTag} && sudo docker push -q 127.0.0.1:5000/${IMAGE_REPO}:${previousTag} >/dev/null`);
    if (UNHOSTED) {
      await sh(root, 'sudo systemctl start nowrinkles');
      note(`root started as bootstrap.sh tells its operator to, since it already runs ${PREVIOUS_LABEL}`);
    }
    const toPrevious = Date.now();
    await sh(root, `sudo bash ${REPO_DIR}/scripts/root-node/release-watch.sh ${PREVIOUS_LABEL}`, true);
    note(`release-watch.sh ${PREVIOUS_LABEL} took ${minutes(toPrevious)}`);
    assert.equal(await rootHead(), previous, 'root is not on the previous release');
    assert.equal(await rootReleaseTag(), previousTag, 'root does not offer instances the previous image');
    assert.equal((await sh(root, 'systemctl is-active nowrinkles')).trim(), 'active');
    await until('root answering through its Caddy', rootAnswers, gone);
    note(`https://app.${DOMAIN} answers through Caddy with a certificate from its own authority`);

    step('the first account signs up on root with the setup code bootstrap made, and becomes its admin');
    const setupCode = (await sh(root, `sudo grep '^ADMIN_SETUP_CODE=' ${REPO_DIR}/apps/backend/.env | cut -d= -f2-`)).trim();
    assert.match(setupCode, /^[0-9a-f]{32}$/, 'bootstrap made no setup code');
    const registered = await https(`app.${DOMAIN}`, '/api/auth/register', { method: 'POST', body: { email: EMAIL, password: PASSWORD, inviteCode: setupCode } });
    assert.equal(registered.status, 200, registered.body);
    c.rootCookie = await signInAtRoot();
    const me = json<{ permissions?: { 'manage-accounts'?: boolean }; isAdmin?: boolean }>(await asOwner('/api/auth/me'));
    assert.ok(me.permissions?.['manage-accounts'] ?? me.isAdmin, 'the first account is not the admin');

    step(`an instance: a second VM on the lab network joins as the owner's machine with root's machine command at ${PREVIOUS_LABEL}, and its agent puts the owner's Koala on it`);
    const adding = await asOwner('/api/my-machines/join-code', { method: 'POST', body: { koalaName: NAME } });
    assert.equal(adding.status, 201, adding.body);
    const addCommand = json<{ command: string }>(adding).command;
    assert.match(addCommand, /\/machine\.sh \| sh -s -- /);
    instance = await createDisposableVm('release-instance', { memoryMB: 12288, cpus: 4, diskGB: 60, lan: { connect: lanPort, address: `${INSTANCE_LAN}/24`, nameservers: [ROOT_LAN] } });
    await sh(instance, [
      `echo '${labHostsLine(DOMAIN, ROOT_LAN)}' | sudo tee -a /etc/hosts >/dev/null`,
      `printf '%s' '${await sh(root, `sudo cat ${LAB_CA}`)}' | sudo tee /usr/local/share/ca-certificates/koala-lab.crt >/dev/null`,
      'sudo update-ca-certificates >/dev/null',
      `curl -fsS -o /dev/null ${ROOT_URL}/api/identity/keys`,
      `curl -fsS -o /dev/null https://mesh.${DOMAIN}/health`,
    ].join(' && '));
    note('the machine resolves the lab names through root, reaches root on the lan and trusts the lab authority');
    const installed = Date.now();
    await sh(instance, `${addCommand} --yes --k3s-mirror ${k3s.url}`, true);
    const placed = await until('the owner\'s Koala installed on the machine and reporting ready to root', async () => {
      const found = await koala();
      if (found?.status === 'failed') throw new Hopeless(`putting Koala on the machine failed: ${found.detail}`);
      return found?.status === 'ready' ? found : waiting(`its Koala is ${found?.status ?? 'not placed yet'}`);
    }, gone);
    note(`the machine join and putting Koala on the machine took ${minutes(installed)}`);
    c.instanceId = placed.id;
    assert.equal(placed.url, `https://${NAME}.${DOMAIN}`);
    const machines = json<{ machines: Array<{ id: string; holdsKoala: boolean }> }>(await asOwner('/api/my-machines')).machines;
    assert.equal(machines.filter((machine) => machine.holdsKoala).length, 1, `root does not list the machine holding Koala: ${JSON.stringify(machines)}`);
    await until(`https://${instanceHost} through root's Caddy over the mesh`, async () => { const answer = await https(instanceHost, '/api/auth/sign-in'); return answer.status === 200 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, gone);

    c.registry = (await sh(instance, `sudo kubectl -n ${NAMESPACE} get deploy instance-backend -o jsonpath='{.spec.template.spec.containers[0].image}'`)).trim().replace(/@sha256:[0-9a-f]+$/, '').replace(/:[^:/]+$/, '');
    note(`the instance pulls ${c.registry} over the mesh`);

    c.cookie = await handoff();
    note('signing in at root lands on the instance');

    step('from the network, root answers only on SSH, HTTP, HTTPS and the two ports the lab opens itself');
    const rootKubectl = `sudo ${REPO_DIR}/bin/kubectl --kubeconfig /var/lib/rancher/k3s-provisioning-lunorica/kubeconfig.yaml`;
    const listening = (await sh(root, 'sudo ss -Htln')).split('\n').map((line) => line.trim().split(/\s+/)[3] ?? '').filter(Boolean).map((address) => Number(address.slice(address.lastIndexOf(':') + 1)));
    const nodePorts = nodePortsOf(JSON.parse(await sh(root, `${rootKubectl} get svc -A -o json`))).map((entry) => entry.port);
    const pods = JSON.parse(await sh(root, `${rootKubectl} get pods -A -o json`)) as { items: { spec: { containers: { ports?: { hostPort?: number }[] }[] } }[] };
    const hostPorts = pods.items.flatMap((pod) => pod.spec.containers.flatMap((container) => (container.ports ?? []).map((port) => port.hostPort ?? 0))).filter((port) => port > 0);
    const candidates = [...new Set([...listening, ...nodePorts, ...hostPorts])].filter((port) => Number.isInteger(port) && port > 0).sort((a, b) => a - b);
    const scanner = Buffer.from([
      'import asyncio, sys',
      'async def probe(port):',
      '    try:',
      '        _, writer = await asyncio.open_connection(sys.argv[1], port)',
      '        writer.close()',
      '        return port',
      '    except OSError:',
      '        return None',
      'async def scan():',
      '    found = await asyncio.gather(*(probe(int(port)) for port in sys.argv[2:]))',
      '    print(" ".join(str(port) for port in found if port))',
      'asyncio.run(scan())',
    ].join('\n')).toString('base64');
    const answering = (await sh(instance, `echo ${scanner} | base64 -d > /tmp/scan.py && python3 /tmp/scan.py ${ROOT_LAN} ${candidates.join(' ')}`)).trim().split(/\s+/).filter(Boolean).map(Number);
    assert.deepEqual(answering, [22, 53, 80, 443, ROOT_PORT].sort((a, b) => a - b), `of the ${candidates.length} ports root listens on or its cluster serves (${candidates.join(', ')}), root answers the instance on ${answering.join(', ')}`);
    note(`every port root listens on or its cluster serves (${candidates.length}) probed from the instance: only ${answering.join(', ')} answer, the cluster's NodePorts, Mongo, Temporal, Headscale and k3s among the closed`);

    step('the instance holds a project with a repository, a deployed app at its address through root, and runs code in a sandbox');
    const project = json<{ id: string }>(await onInstance('/api/projects', { method: 'POST', body: { name: 'Rehearsal', giteaRepo: `rehearsal-${NAME}`, createRepo: true } }));
    assert.ok(project.id, 'the project was not made');
    c.projectId = project.id;
    const listing = await until("the project's repository", async () => {
      const answer = await onInstance(`/api/projects/${project.id}/files`);
      const entries = answer.status === 200 ? json<{ entries: Array<{ path: string; type: string }> }>(answer).entries.filter((entry) => entry.type === 'file') : [];
      return entries.length ? entries : waiting(`the files answered ${answer.status} with no file`);
    }, gone);
    c.repoFile = listing[0]!.path;
    (await repositoryWorks(`installed at ${PREVIOUS_LABEL}`));
    const clusters = json<Array<{ id: string }>>(await onInstance('/api/clusters'));
    assert.equal(clusters.length, 1, `the instance should know its machine's cluster alone, and knows ${JSON.stringify(clusters)}`);
    const deployed = await onInstance('/api/deployments', { method: 'POST', body: { name: 'books', clusterId: clusters[0]!.id, appType: 'audiobookshelf', strategy: 'native' } });
    assert.equal(deployed.status, 202, deployed.body);
    c.deploymentId = json<{ id: string }>(deployed).id;
    await until('the app running', async () => {
      const found = json<Array<{ id: string; status: string }>>(await onInstance('/api/deployments')).find((entry) => entry.id === c.deploymentId);
      if (!found) throw new Hopeless('the deployment is gone from the list');
      if (found.status === 'failed') throw new Hopeless('the app failed to deploy');
      return found.status === 'running' ? found : waiting(`it is ${found.status}`);
    }, gone);
    const exposed = await onInstance(`/api/deployments/${c.deploymentId}/expose`, { method: 'POST', body: { mode: 'public' } });
    assert.equal(exposed.status, 200, exposed.body);
    assert.equal(json<{ publicExposureUrl: string }>(exposed).publicExposureUrl, `https://${appHost}`);
    await appAnswers();
    note(`https://${appHost} answers through root's Caddy and the instance's edge`);
    await sandboxedRun('release-live-before');
    note('a sandboxed run finished ok on the instance');
    const checkedIn = await checkIn('check-in-before');
    assert.ok(checkedIn.ended.includes('Complete'), `the first check-in did not complete: ${checkedIn.ended}`);
    assert.deepEqual(checkedIn.trail[checkedIn.trail.length - 1], { status: 'ready', detail: `Running ${previousTag}` });
    note(`the instance checked in with root and runs ${previousTag}`);
    if (process.argv.includes('--keep')) {
      await root.snapshot(BEFORE_CANDIDATE);
      await instance.snapshot(BEFORE_CANDIDATE);
      writeFileSync(RESUME_FILE, JSON.stringify({ stamp: STAMP, password: PASSWORD, work, previous, previousTag, root: root.state, instance: instance.state, ...c } satisfies Carried));
      note(`kept: both VMs saved as ${BEFORE_CANDIDATE}; once a fix is committed, npm run test:release-live -- --keep --from-candidate starts again from here with the new candidate`);
    }
  } else {
    step(`the kept rehearsal goes back to before root's update, with the candidate at ${candidateTag}`);
    root = await attachDisposableVm(resumed.root);
    instance = await attachDisposableVm(resumed.instance);
    if (!root || !instance) throw new Error('the kept rehearsal\'s VMs are gone, so its candidate steps cannot resume: run it again with --keep from the start');
    await root.restore(BEFORE_CANDIDATE);
    await instance.restore(BEFORE_CANDIDATE);
    await releaseTagsOnRoot(root, previous, candidate, candidateTag, false);
    await keepRootSession(`the kept ${PREVIOUS_LABEL}`);
    c.cookie = await handoff();
    note(`root and the instance are back on ${PREVIOUS_LABEL} as they were before root's update; ${CANDIDATE_REF} and its update.sh are the candidate's`);
  }

  step(`root: update.sh ${candidateTag} refuses while a workflow runs on root's Temporal, then updates`);
  const temporal = (await sh(root, "sudo docker ps --filter label=com.docker.compose.service=temporal --format '{{.Names}}'")).trim().split('\n')[0]!;
  assert.ok(temporal, 'root has no Temporal container');
  const adminTools = (await sh(root, "sudo docker ps -a --filter label=com.docker.compose.service=temporal-schema --format '{{.Image}}'")).trim().split('\n')[0]!;
  assert.ok(adminTools, "root has no container of Temporal's admin tools");
  const cli = `sudo ${temporalCli(temporal, adminTools)}`;
  await sh(root, `for address in 127.0.0.1:7236 temporal:7233; do ${cli} workflow start --address $address --task-queue release-live-in-flight --type ReleaseRehearsalInFlight --workflow-id release-live-in-flight >/dev/null && exit 0; done; exit 1`);
  await until('root\'s Temporal listing the workflow in flight', async () => {
    const listed = await sh(root!, `${cli} workflow list --address 127.0.0.1:7236 --query 'WorkflowId="release-live-in-flight" AND ExecutionStatus="Running"'`);
    return /\brelease-live-in-flight\b/.test(listed) ? true : waiting(`the list: ${listed.trim().slice(0, 200) || 'empty'}`);
  }, gone);
  const refused = await inVm(root, `sudo bash ${UPDATE_SH} ${candidate}`);
  assert.notEqual(refused.code, 0, `update.sh went ahead with a workflow in flight:\n${refused.out.slice(-1500)}`);
  assert.ok(refused.out.includes(inFlightRefusal(1)), `update.sh did not refuse with the expected words:\n${refused.out.slice(-800)}`);
  assert.equal(await rootHead(), previous, 'the refused update moved root');
  note(`refused: ${inFlightRefusal(1)}`);
  await sh(root, `for address in 127.0.0.1:7236 temporal:7233; do ${cli} workflow terminate --address $address --workflow-id release-live-in-flight --reason rehearsal >/dev/null && exit 0; done; exit 1`);
  const unsigned = await inVm(root, `sudo bash ${UPDATE_SH} ${UNSIGNED_REF}`);
  assert.notEqual(unsigned.code, 0, `update.sh moved root onto ${UNSIGNED_REF}, which nobody signed`);
  assert.ok(unsigned.out.includes(unsignedRefusal(UNSIGNED_REF, SIGNERS)), `update.sh did not refuse ${UNSIGNED_REF} with the expected words:\n${unsigned.out.slice(-800)}`);
  assert.equal(await rootHead(), previous, 'the refused unsigned tag moved root');
  note(`refused: ${unsignedRefusal(UNSIGNED_REF, SIGNERS)}`);
  const toCandidate = Date.now();
  await sh(root, `sudo bash ${UPDATE_SH} ${CANDIDATE_REF}`, true);
  note(`update.sh ${CANDIDATE_REF} (${candidateTag}) took ${minutes(toCandidate)}`);
  assert.equal(await rootHead(), candidate, 'root is not on the candidate');
  assert.equal(await rootReleaseTag(), candidateTag, 'root does not offer instances the candidate image');
  assert.equal((await sh(root, 'systemctl is-active nowrinkles')).trim(), 'active');
  await until('root answering on the candidate', rootAnswers, gone);
  await keepRootSession(candidateTag);
  const tags = JSON.parse(await sh(root, `curl -fsS http://127.0.0.1:5000/v2/${IMAGE_REPO}/tags/list`)) as { tags: string[] };
  assert.ok(tags.tags.includes(candidateTag), `root's registry holds ${tags.tags.join(', ')}, not ${candidateTag}`);
  const registryDigest = (await sh(root, `curl -fsSI -H 'Accept: ${MANIFESTS}' http://127.0.0.1:5000/v2/${IMAGE_REPO}/manifests/${candidateTag} | tr -d '\\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: *//p'`)).trim();
  assert.match(registryDigest, /^sha256:[0-9a-f]{64}$/, `root's registry gives no digest for ${candidateTag}`);
  assert.equal((await sh(root, `sudo grep '^INSTANCE_IMAGE_DIGEST=' ${REPO_DIR}/apps/backend/.env | cut -d= -f2-`)).trim(), registryDigest, 'update.sh did not record the digest it pushed');
  const chartSha = (await sh(root, `sudo sha256sum ${REPO_DIR}/apps/backend/data/instance-charts/${candidateTag}.tgz | cut -d' ' -f1`)).trim();
  const recorded = await until(`root recording ${candidateTag} with its digest and chart`, async () => {
    const found = JSON.parse((await sh(root!, `sudo docker exec $(sudo docker ps --filter label=com.docker.compose.service=mongodb --format '{{.Names}}' | head -1) mongosh --quiet "mongodb://admin:$(sudo grep '^MONGO_ROOT_PASSWORD=' ${REPO_DIR}/.env | cut -d= -f2-)@127.0.0.1:27017/provisioning?authSource=admin" --eval 'JSON.stringify(db.instanceReleases.findOne({ _id: "${candidateTag}" }) ?? {})'`)).trim()) as { digest?: string; chartSha256?: string };
    return found.chartSha256 ? found : waiting(`the release record has no chart digest yet: ${JSON.stringify(found).slice(0, 200)}`);
  }, gone);
  assert.deepEqual({ digest: recorded.digest, chartSha256: recorded.chartSha256 }, { digest: registryDigest, chartSha256: chartSha }, 'root does not hand instances the digest and chart sha256 it released');
  note(`root offers ${candidateTag} as ${registryDigest}, its chart as sha256 ${chartSha.slice(0, 12)}…`);
  assert.equal((await mine()).status, 'ready', 'root lost sight of the instance across the update');
  note(`root runs ${candidateTag}, its registry holds ${tags.tags.join(', ')}`);

  const split = (await sh(root, [
    'systemctl show -p User --value nowrinkles',
    'systemctl is-active nowrinkles-workers',
    "ps -o user= -p $(pgrep -f '[s]rc/index.ts' | head -1)",
    "ps -o user= -p $(pgrep -f '[s]rc/worker-host.ts' | head -1)",
    'sudo -u koala docker ps >/dev/null 2>&1 && echo koala-reaches-docker || echo koala-has-no-docker',
    "curl -s http://127.0.0.1:2019/config/ | head -c 1 | grep -q '{' && echo admin-on-localhost || echo admin-off-localhost",
    `sudo -u koala ${REPO_DIR}/bin/kubectl --kubeconfig /etc/koala/backend-kubeconfig auth can-i get secrets -n gitea || true`,
    `sudo -u koala ${REPO_DIR}/bin/kubectl --kubeconfig /etc/koala/backend-kubeconfig auth can-i get services/kube-prometheus-stack-prometheus:9090 --subresource=proxy -n monitoring || true`,
  ].join(' ; '))).trim().split('\n').map((line) => line.trim());
  assert.deepEqual(split, ['koala', 'active', 'koala', 'root', 'koala-has-no-docker', 'admin-off-localhost', 'no', 'yes'], 'root does not run its backend apart from its workers as it should');
  const routes = `${REPO_DIR}/apps/backend/data/caddy/instances`;
  const routeFile = `${routes}/${(await sh(root, `sudo ls ${routes}`)).split('\n').map((name) => name.trim()).find((name) => name.includes(NAME))}`;
  const since = Number((await sh(root, 'date +%s')).trim());
  await sh(root, `sudo rm ${routeFile}`);
  await until("the backend writing the instance's route again, as koala", async () => { const owner = (await sh(root!, `sudo stat -c %U ${routeFile} 2>/dev/null || true`)).trim(); return owner === 'koala' ? true : waiting(owner ? `the route is ${owner}'s` : 'no route file'); }, gone);
  await until("Caddy taking the backend's reload on its admin socket", async () => {
    const loads = (await sh(root!, `sudo grep '"uri":"/load"' /var/log/koala-caddy/caddy.log || true`)).trim().split('\n').filter(Boolean);
    return loads.some((line) => (JSON.parse(line) as { ts: number }).ts >= since) ? true : waiting(`${loads.length} loads in the log, none since the restart`);
  }, gone);
  await until(`https://${instanceHost} through root's Caddy again`, async () => { const answer = await https(instanceHost, '/api/auth/sign-in'); return answer.status === 200 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, gone);
  note('root runs its backend as koala, without Docker, beside its workers as root; Caddy\'s admin API is off localhost, the backend reloads it through its socket, and its cluster account reaches the pool\'s Prometheus but not Gitea\'s secrets');

  step(`the instance upgrades itself through the real check-in, from ${previousTag} to ${candidateTag}`);
  const upgraded = await checkIn('upgrade-to-candidate');
  note(`root heard: ${upgraded.trail.map((report) => `${report.status} "${report.detail}"`).join(' → ')}`);
  assert.ok(upgraded.ended.includes('Complete'), `the upgrade job did not complete: ${upgraded.ended}`);
  assert.ok(upgradedToReady(upgraded.trail, previousTag, candidateTag), 'root did not hear the upgrade, then its setup, then ready');
  await allOn(candidateTag);
  c.cookie = await handoff();
  await appAnswers();
  (await repositoryWorks(`upgraded to ${candidateTag}`));
  await sandboxedRun('release-live-upgraded');
  const settled = await checkIn('check-in-upgraded');
  assert.deepEqual(settled.trail[settled.trail.length - 1], { status: 'ready', detail: `Running ${candidateTag}` });
  note(`on ${candidateTag}: sign-in through root, the handoff, the app's address, the repository, a sandboxed run and the check-in work`);

  step(`automatic updates off in the instance's Settings, with root and the instance on ${candidateTag}: root offers a newer release and the instance stays where it is`);
  const updatesAnswer = (answer: Hop): UpdatesSeen => {
    assert.equal(answer.status, 200, `the instance's updates answered ${answer.status}: ${answer.body}`);
    return json<UpdatesSeen>(answer);
  };
  const updatesNow = async () => updatesAnswer(await onInstance('/api/instance-updates'));
  const changeUpdates = async (body: { auto: boolean } | { version: string }) => updatesAnswer(await onInstance('/api/instance-updates', { method: 'PUT', body }));
  const seen = await updatesNow();
  assert.deepEqual({ auto: seen.auto, running: seen.running, target: seen.target }, { auto: true, running: candidateTag, target: candidateTag }, `the instance's updates read ${JSON.stringify(seen)}`);
  const held = await changeUpdates({ auto: false });
  assert.deepEqual({ auto: held.auto, picked: held.picked, checking: held.checking }, { auto: false, picked: candidateTag, checking: undefined });
  const nothing = `nothing-${STAMP}`;
  await sh(root, `sudo sed -i 's|^INSTANCE_IMAGE_TAG=.*|INSTANCE_IMAGE_TAG=${nothing}|' ${REPO_DIR}/apps/backend/.env && sudo systemctl restart nowrinkles`);
  await until('root answering with the newer release', rootAnswers, gone);
  await sh(instance, `curl -fsSL ${ROOT_URL}/api/instances/chart.tgz -o /tmp/current-chart.tgz`);
  await helm('upgrade instance /tmp/current-chart.tgz --reuse-values');
  await rolledOut();
  const stayed = await checkIn('check-in-held');
  assert.deepEqual(stayed.trail[stayed.trail.length - 1], { status: 'ready', detail: `Running ${candidateTag}` }, 'the instance moved with automatic updates off');
  const offered = (await updatesNow()).releases.find((row) => row.imageTag === nothing);
  assert.ok(offered?.current && offered.choosable, `the instance is not offered ${nothing}: ${JSON.stringify(offered)}`);
  const person = json<{ people: { instance?: { name?: string; version?: string; autoUpdates?: boolean } }[] }>(await asOwner('/api/admin/people')).people.find((entry) => entry.instance?.name === NAME);
  assert.deepEqual({ version: person?.instance?.version, autoUpdates: person?.instance?.autoUpdates }, { version: CANDIDATE_REF, autoUpdates: false }, `root's People does not show what the instance runs and how it updates: ${JSON.stringify(person?.instance)}`);
  note(`root offers ${nothing}; with automatic updates off the instance checked in and stayed on ${candidateTag}, and root's People says so`);

  step(`${nothing} picked in the instance's Settings: the instance starts its check-in at once, the release fails, it rolls itself back, tells root, and stays at its addresses`);
  const stopWatching = await watchReports();
  const picked = await changeUpdates({ version: nothing });
  assert.equal(picked.target, nothing);
  assert.match(picked.checking ?? '', /^instance-self-upgrade-/, `picking a release started no check-in: ${JSON.stringify(picked)}`);
  const broken = { ended: await jobEnds(picked.checking!), trail: await stopWatching() };
  note(`the instance started ${picked.checking}; root heard: ${broken.trail.map((report) => `${report.status} "${report.detail}"`).join(' → ')}`);
  assert.ok(broken.ended.includes('Failed'), `the job for a missing release ended ${broken.ended}`);
  assert.ok(endsWith(broken.trail, failedUpgradeReports(candidateTag, nothing)), 'root did not hear installing then failed');
  await allOn(candidateTag);
  assert.equal((await https(instanceHost, '/api/auth/sign-in')).status, 200, 'the instance stopped answering at its address after the failed upgrade');
  assert.equal((await mine()).status, 'failed');
  assert.ok((await mine()).detail?.startsWith(`${UPGRADE_WORDS.rolledBack(nothing, candidateTag)}: `), `root shows ${(await mine()).detail}`);
  c.cookie = await handoff();
  await appAnswers();
  note(`after the failed upgrade: root shows it failed and rolled back, and sign-in through root, the handoff and the app's address still work`);
  const helmHistory = await helm('history instance');
  note(helmHistory.trim().split('\n').slice(-4).join('\n  '));
  await sh(root, `sudo sed -i 's|^INSTANCE_IMAGE_TAG=.*|INSTANCE_IMAGE_TAG=${candidateTag}|' ${REPO_DIR}/apps/backend/.env && sudo systemctl restart nowrinkles`);
  await until('root answering with the candidate release again', rootAnswers, gone);
  const following = await changeUpdates({ auto: true });
  assert.deepEqual({ auto: following.auto, target: following.target, checking: following.checking }, { auto: true, target: candidateTag, checking: undefined }, 'automatic updates back on moved the instance off the release root runs');
  note(`automatic updates are back on, following root's ${candidateTag} without another check-in`);

  step(`both roll back: update.sh ${PREVIOUS_LABEL} on root, helm rollback on the instance`);
  const back = Date.now();
  await sh(root, `sudo bash ${UPDATE_SH} ${previous}`, true);
  note(`update.sh ${PREVIOUS_LABEL} took ${minutes(back)}`);
  assert.equal(await rootHead(), previous, 'root is not back on the previous release');
  assert.equal(await rootReleaseTag(), previousTag, 'root does not offer instances the previous image again');
  await until('root answering on the previous release', rootAnswers, gone);
  await keepRootSession(previousTag);
  const previousSplits = run('git', ['ls-tree', '--name-only', previous, 'scripts/root-node/units.sh']).trim() !== ''
    && run('git', ['show', `${previous}:scripts/root-node/units.sh`]).includes('nowrinkles-workers');
  if (previousSplits) {
    assert.equal((await sh(root, 'test -f /etc/systemd/system/nowrinkles-workers.service && echo split || systemctl show -p User --value nowrinkles')).trim(), 'split', 'root lost its split units moving back to a release that has them');
    note(`back on ${PREVIOUS_LABEL}, root keeps its backend apart from its workers`);
  } else {
    assert.equal((await sh(root, 'test -f /etc/systemd/system/nowrinkles-workers.service && echo split || systemctl show -p User --value nowrinkles')).trim(), '', 'root kept the split units on a release from before them');
    note('back on a release from before the split, root runs its single unit as root again');
  }
  const dataAt = (ref: string): number => dataVersionOf(run('git', ['show', `${ref}:charts/instance/values.yaml`]));
  const raised = dataAt(candidate) > dataAt(previous) ? dataAt(candidate) : undefined;
  if (raised !== undefined) {
    const held = await checkIn('check-in-held-by-data');
    assert.ok(held.ended.includes('Failed'), `the check-in offered a release below the instance's data did not refuse it: ${held.ended}`);
    assert.deepEqual(held.trail[held.trail.length - 1], { status: 'failed', detail: UPGRADE_WORDS.belowData(previousTag, raised) });
    await allOn(candidateTag);
    c.cookie = await handoff();
    note(`${candidateTag} moved the instance's data forward for good (data version ${raised}), so root's rollback to ${previousTag} leaves it on ${candidateTag}: its check-in refused the older release and changed nothing`);
  } else {
    const revisions = (JSON.parse(await helm('history instance -o json')) as Array<{ revision: number }>).map((entry) => entry.revision);
    const history = [];
    for (const revision of revisions) history.push({ revision, values: JSON.parse(await helm(`get values instance --revision ${revision} -o json`)) as { image?: { tag?: string } } });
    const target = revisionRunning(history, previousTag);
    assert.ok(target, `no helm revision ran ${previousTag}`);
    await helm(`rollback instance ${target}`);
    await rolledOut();
    note(`helm rolled the instance back to revision ${target}`);
    const rolledBack = await checkIn('check-in-rolled-back');
    assert.ok(rolledBack.ended.includes('Complete'), `the check-in after the rollback did not complete: ${rolledBack.ended}`);
    assert.deepEqual(rolledBack.trail[rolledBack.trail.length - 1], { status: 'ready', detail: `Running ${previousTag}` });
    await allOn(previousTag);
    c.cookie = await handoff();
    const pulled = (await updatesNow()).releases.find((row) => row.imageTag === candidateTag);
    assert.ok(pulled?.withdrawn && !pulled.choosable, `root did not withdraw ${candidateTag} when it rolled back: ${JSON.stringify(pulled)}`);
    note(`root withdrew ${candidateTag} (${pulled.withdrawn.by}), so the instance on automatic updates followed it down and is not offered it`);
  }
  await appAnswers();
  (await repositoryWorks(`rolled back to ${previousTag}`));
  await sandboxedRun('release-live-rolled-back');
  note(`root shows the instance ${(await mine()).status}: "${(await mine()).detail}"; everything works on ${previousTag}`);
  const runtime = await sh(root, 'sudo /usr/local/bin/k3s --data-dir /var/lib/rancher/k3s-provisioning-lunorica crictl info');
  assert.match(runtime, /"enableSelinux": true/, `root's k3s runs its pods without SELinux:\n${runtime.slice(0, 2000)}`);
  note('root\'s k3s runs its pods confined by SELinux');
  await noSelinuxDenials(root, 'the whole rehearsal');
  note('SELinux denied root nothing through the whole rehearsal');

  console.log(`\nrelease live — PASS in ${minutes(begun)} (instance ${c.instanceId})`);
  passed = true;
}

let stopping = false;
let passed = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.error(`\n${signal}: tearing down`);
    void teardown().finally(() => process.exit(passed ? 0 : 130));
  });
}

main()
  .catch(async (err) => {
    console.error(err);
    process.exitCode = 1;
    if (root) {
      const seen = await inVm(root, 'cd /opt/nowrinkles && sudo docker compose -f docker-compose.temporal.yml ps -a; sudo docker compose -f docker-compose.temporal.yml logs --no-color --tail 120 temporal');
      console.error(`\nroot's Temporal when it failed:\n${seen.out}`);
    }
  })
  .finally(async () => {
    if (process.argv.includes('--keep')) {
      console.log(`\nkept: root ssh -i ${root?.privateKeyPath} -p ${root?.port} ${root?.username}@127.0.0.1; instance ssh -i ${instance?.privateKeyPath} -p ${instance?.port} ${instance?.username}@127.0.0.1`);
      return;
    }
    await teardown();
  });
