import { markFailing } from './lib/failure-evidence.js';
import { liveSteps, StepsFailed } from './lib/live-steps.js';
import { keepPortEvidence, rootPublicPorts, scanCommand, scanned } from './lib/port-evidence.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { inspect } from 'node:util';
import { k3sMirror, type K3sMirror } from './lib/k3s-mirror.js';
import { attachDisposableVm, type DisposableVm } from './lib/disposable-vm.js';
import { buildAppImage } from './lib/app-image.js';
import { sweptAfter } from './lib/leftovers-sweep.js';
import { readRehearsedRoot, recordRehearsedRoot } from './lib/rehearsed-root.js';
import { firstAccount, gitSshTo, imageOnRoot, inVm, labRootVm, openRootToLan, originOf, ownersKoala, sh, untilRootReady } from './lib/lab-root.js';
import { UPGRADE_WORDS } from '../apps/backend/src/instances/lib/self-upgrade.js';
import { dataVersionOf } from '../apps/backend/src/instances/lib/instance-updates.js';
import { LAB_CA, LAB_DOMAIN, ROOT_API_PORT, ROOT_LAN, ROOT_ORIGIN, ROOT_REPO, ROOT_URL, UPDATE_COPIES, endsWith, failedUpgradeReports, imageTagOf, inFlightRefusal, unsignedRefusal, noted, platformLogsNamed, revisionRunning, selinuxDenials, SELINUX_DENIALS, STAND_IN_REF, setupCodeFrom, standIn, temporalCli, unhostable, upgradedToReady, carriedFrom, type Carried, type Report } from './lib/release-lab.js';
import { fetchSide, handOff, sessionFrom, type Hop, type Side, signedInLanding } from './lib/handoff.js';
import { answeringIn, nodePortsOf, probeCommand } from './lib/node-ports.js';
import { activeSince } from '../apps/local-agent/src/join/steps/service.js';
import { until, Hopeless, waiting } from './lib/until.js';
import { labFetch } from './lib/lab-fetch.js';
import { procedureSavePath } from './lib/save-procedure.js';
import { droppedPastGap, type Miss } from './lib/dropped-requests.js';
import { temporalProbeProblems, temporalProbeScript, type TemporalProbeResult } from './lib/temporal-probe.js';
import { instanceServiceToken } from './lib/instance-token.js';
import { readyAt } from '../apps/backend/src/platform/testing/ready-at.js';
import { rootServicesIn } from '../apps/backend/src/platform/wiring/root-services.js';
import { headscaleAddressCommand } from '../apps/backend/src/platform/testing/headscale-address.js';
import { signInWithPassword } from '../apps/backend/src/accounts/services/sign-in/password-at-root.js';

const UPGRADE_GAP_ALLOWED_MS = 10_000;
const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const PREVIOUS_REF = process.env.RELEASE_LIVE_PREVIOUS ?? execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
const UNHOSTED = unhostable(PREVIOUS_REF);
const PREVIOUS_LABEL = UNHOSTED ? STAND_IN_REF : PREVIOUS_REF;
const STAND_IN = UNHOSTED ? standIn(process.env.RELEASE_LIVE_STAND_IN, readRehearsedRoot(REPO)) : { commit: '', why: '' };
const DOMAIN = LAB_DOMAIN;
const INSTANCE_LAN = '10.77.0.2';
const ROOT_PORT = ROOT_API_PORT;
const TLS_PORT = 18443;
const IMAGE_REPO = 'nowrinkles/app';
const REPO_DIR = ROOT_REPO;
const ROOT_HEADSCALE = rootServicesIn(REPO_DIR).headscale.url;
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
const ROOT_KUBECTL = `sudo ${REPO_DIR}/bin/kubectl --kubeconfig /var/lib/rancher/k3s-provisioning-lunorica/kubeconfig.yaml`;
const ROOT_SERVICES = ['caddy', 'mongo', 'postgres', 'temporal', 'headscale', 'registry', 'mail'];
const AGENT_DIR = '~/.local/share/koala/machine';
const USER_UNITS = 'XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user';
const MACHINE_WHEN_FAILED: readonly (readonly [string, string])[] = [
  ['memory, uptime and boots', 'free -m; uptime; sudo journalctl --list-boots --no-pager | tail -5'],
  ["k3s's unit", 'sudo systemctl show k3s -p ActiveState,SubState,Result,NRestarts,ExecMainStatus,ActiveEnterTimestamp,InactiveEnterTimestamp; sudo systemctl status k3s --no-pager --lines=0'],
  ['the node, its conditions and events', 'sudo kubectl describe nodes'],
  ['every pod', 'sudo kubectl get pods -A -o wide'],
  ['the last 200 events', 'sudo kubectl get events -A --sort-by=.lastTimestamp | tail -200'],
  ['the self-upgrade and check-in jobs\' logs', `for job in $(sudo kubectl -n ${NAMESPACE} get jobs -o name | grep -iE 'upgrade|check-in'); do echo "== $job"; sudo kubectl -n ${NAMESPACE} logs "$job" --tail 150 --all-containers; done`],
  ['the kernel\'s kills for memory', "sudo journalctl -k --no-pager | grep -i -E 'out of memory|oom|killed process' | tail -40"],
  ["k3s's journal", 'sudo journalctl -u k3s --no-pager -n 300'],
  ["the agent's journal", `${USER_UNITS} status koala-machine --no-pager --lines=0; XDG_RUNTIME_DIR=/run/user/$(id -u) journalctl --user -u koala-machine --no-pager -n 200`],
];
const SERVED_AGENT = '/app/apps/backend/data/machine-agent/machine-agent.tgz';

const run = (cmd: string, args: string[], env: Record<string, string> = {}) =>
  execFileSync(cmd, args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
const note = (message: string) => console.log(`  ${message}`);
const minutes = (since: number) => `${((Date.now() - since) / 60_000).toFixed(1)} min`;

async function noSelinuxDenials(vm: DisposableVm, after: string): Promise<void> {
  const { code, out } = await inVm(vm, SELINUX_DENIALS);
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
const https = async (host: string, path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}): Promise<Hop> => httpsSide(host)(path, init);

const json = <T>(answer: Hop): T => JSON.parse(answer.body) as T;

const base64 = (text: string) => Buffer.from(text).toString('base64');

interface Series { labels: Record<string, string>; value: number }
const seriesNamed = (exposition: string, name: string): Series[] => exposition.split('\n').flatMap((line) => {
  const parsed = /^([A-Za-z_:][\w:]*)(?:\{(.*)\})?\s+(\S+)/.exec(line);
  if (parsed?.[1] !== name) return [];
  const labels = Object.fromEntries([...(parsed[2] ?? '').matchAll(/([A-Za-z_]\w*)="((?:[^"\\]|\\.)*)"/g)].map((pair) => [pair[1]!, pair[2]!]));
  return [{ labels, value: Number(parsed[3]) }];
});

interface AgentUpdate { state: string; current: string; running?: string; reason?: string; busyWith?: string[] }
interface Machine { id: string; name: string; online: boolean; connectedAt?: string; agents: { id: string; state: string; version?: string }[]; agentUpdate?: AgentUpdate }

const KNOCK = (targets: readonly (readonly [string, number])[]) => `const net = require('net');
const knock = ([host, port]) => new Promise((done) => {
  const socket = net.connect({ host, port, timeout: 5000 });
  const end = (said) => { socket.destroy(); done(said); };
  socket.once('connect', () => end('reached'));
  socket.once('timeout', () => end('no answer'));
  socket.once('error', (err) => end(err.code));
});
Promise.all(${JSON.stringify(targets)}.map(knock)).then((said) => console.log('KNOCKED ' + JSON.stringify(said)));`;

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
  inTags(['push', '-q', '--force', `${originOf(vm)}`, `${previous}:refs/heads/previous`, `${candidate}:refs/heads/candidate`,
    ...[PREVIOUS_LABEL, CANDIDATE_REF, UNSIGNED_REF].map((name) => `refs/tags/${name}:refs/tags/${name}`)],
    gitSshTo(vm));
  if (!fresh) {
    await sh(vm, `sudo git -C ${REPO_DIR} fetch -q --force origin candidate 'refs/tags/*:refs/tags/*' && ${UPDATE_COPIES.map((name) => `sudo git -C ${REPO_DIR} show ${candidate}:scripts/root-node/${name} | sudo tee $(dirname ${UPDATE_SH})/${name} >/dev/null`).join(' && ')}`);
    return;
  }
  await sh(vm, `sudo git clone -q ${ROOT_ORIGIN} ${REPO_DIR} && sudo git -C ${REPO_DIR} checkout -q --detach ${candidate} && sudo mkdir -p $(dirname ${UPDATE_SH}) && sudo cp ${UPDATE_COPIES.map((name) => `${REPO_DIR}/scripts/root-node/${name}`).join(' ')} $(dirname ${UPDATE_SH})/${UNHOSTED ? ` && sudo git -C ${REPO_DIR} checkout -q --detach ${previous}` : ''}`);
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
    note(`${PREVIOUS_REF} is not rehearsed: ${UNHOSTED.why}, and no real root ever ran it. ${imageTagOf(STAND_IN.commit)}, ${STAND_IN.why}, stands in for it as ${STAND_IN_REF}: root bootstraps on it, then updates, refuses, upgrades its instance and rolls back between it and the candidate`);
  }
  const previous = resumed?.previous ?? (UNHOSTED ? run('git', ['rev-parse', `${STAND_IN.commit}^{commit}`]).trim() : run('git', ['rev-parse', `${PREVIOUS_REF}^{commit}`]).trim());
  assert.notEqual(candidate, previous, `the candidate is ${PREVIOUS_LABEL} itself; commit something to rehearse an update`);
  const candidateTag = imageTagOf(candidate);

  const instanceHost = `${NAME}.${DOMAIN}`;
  const appHost = `books-${NAME}.${DOMAIN}`;
  const c = { rootCookie: resumed?.rootCookie ?? '', cookie: resumed?.cookie ?? '', instanceId: resumed?.instanceId ?? '', projectId: resumed?.projectId ?? '', repoFile: resumed?.repoFile ?? '', deploymentId: resumed?.deploymentId ?? '', registry: resumed?.registry ?? '' };
  const rootHead = async () => (await sh(root!, `sudo git -C ${REPO_DIR} rev-parse HEAD`)).trim();
  const rootReleaseTag = async () => (await sh(root!, `sudo grep '^INSTANCE_IMAGE_TAG=' ${REPO_DIR}/apps/backend/.env | cut -d= -f2-`)).trim();
  const previousRootAnswers = async () => { const answer = await https(`app.${DOMAIN}`, '/api/identity/keys'); return answer.status === 200 ? true as const : waiting(`app.${DOMAIN} answered ${answer.status}: ${answer.body.slice(0, 200)}`); };
  const rootReady = () => readyAt(httpsSide(`app.${DOMAIN}`))();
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
  const handedOff = async () => {
    const atRoot: Side = (path, init = {}) => httpsSide(`app.${DOMAIN}`)(path, { ...init, cookie: [c.rootCookie, init.cookie].filter(Boolean).join('; ') });
    const { exchange, location, startCookie } = await handOff(atRoot, httpsSide(instanceHost), '/api/identity/go');
    assert.ok(location.startsWith(`https://${instanceHost}/`), `root sent the owner to ${location}`);
    assert.ok(signedInLanding(exchange), `the instance did not sign the owner in: ${exchange.status} ${exchange.body.slice(0, 300)}`);
    return { cookie: sessionFrom(exchange.setCookies) ?? '', setCookies: exchange.setCookies, startCookie };
  };
  const handoff = async (): Promise<string> => (await handedOff()).cookie;
  const onInstance = (path: string, init: { method?: string; body?: unknown } = {}) => https(instanceHost, path, { ...init, cookie: c.cookie });
  const repositoryWorks = async (mark: string) => {
    const opened = json<{ content: string; sha: string }>(await onInstance(`/api/projects/${c.projectId}/files/content?path=${encodeURIComponent(c.repoFile)}`));
    const wrote = await onInstance(`/api/projects/${c.projectId}/files/content`, { method: 'PUT', body: { path: c.repoFile, content: `${opened.content}\n${mark}\n`, sha: opened.sha } });
    assert.ok(wrote.status < 300, `the repository took no commit: ${wrote.body}`);
    const read = json<{ content: string }>(await onInstance(`/api/projects/${c.projectId}/files/content?path=${encodeURIComponent(c.repoFile)}`));
    assert.ok(read.content.endsWith(`${mark}\n`), 'the repository does not hold the commit');
  };
  const edgeSignIn = async (host: string): Promise<string> => {
    const start = await until(`edge handoff redirect at https://${host}`, async () => {
      const answer = await https(host, '/', { headers: { accept: 'text/html' } });
      return answer.status === 302 && answer.location.includes('/api/edge/start?')
        ? answer
        : waiting(`${answer.status} loc=${answer.location || 'none'}: ${answer.body.slice(0, 120)}`);
    }, gone);
    const startUrl = new URL(start.location);
    const handoff = await onInstance(`${startUrl.pathname}${startUrl.search}`);
    assert.equal(handoff.status, 302, `edge start did not hand off: ${handoff.status} ${handoff.body}`);
    const cbUrl = new URL(handoff.location);
    const cb = await https(host, `${cbUrl.pathname}${cbUrl.search}`);
    assert.equal(cb.status, 302, `edge callback answered ${cb.status}: ${cb.body}`);
    const edgeLine = cb.setCookies.find((line) => /^__Host-koala_edge=/.test(line)) ?? '';
    assert.ok(edgeLine.startsWith('__Host-koala_edge='), `edge callback set no __Host-koala_edge cookie: ${cb.setCookies.join(' | ')}`);
    return edgeLine.split(';')[0]!;
  };
  const appAnswers = async (mode: 'any' | 'edge' = 'any') => {
    if (mode === 'edge') {
      await until(`unauthenticated API refused at https://${appHost}`, async () => {
        const answer = await https(appHost, '/', { headers: { accept: 'application/json' } });
        return answer.status === 401 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 120)}`);
      }, gone);
      const edgeCookie = await edgeSignIn(appHost);
      appEdgeCookie = edgeCookie;
      await until(`the app at https://${appHost} with edge cookie`, async () => {
        const answer = await https(appHost, '/', { cookie: edgeCookie, headers: { accept: 'text/html' } });
        return answer.status < 400 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`);
      }, gone);
      return;
    }
    let edgeCookie = '';
    await until(`the app at https://${appHost}`, async () => {
      const answer = await https(appHost, '/', edgeCookie ? { cookie: edgeCookie, headers: { accept: 'text/html' } } : { headers: { accept: 'text/html' } });
      if (answer.status === 302 && answer.location.includes('/api/edge/start?')) {
        edgeCookie = await edgeSignIn(appHost);
        return waiting('completed edge sign-in, retrying');
      }
      return answer.status < 400 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`);
    }, gone);
  };
  const sandboxedRun = async (id: string) => {
    const saved = await onInstance(procedureSavePath(id, await onInstance(`/api/procedures/${id}`)), { method: 'PUT', body: SANDBOX_PROCEDURE(id) });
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
    if ((await kubectl(`get job ${name} --ignore-not-found -o name`)).trim() === '') {
      const reasons = (await kubectl(`get events --field-selector involvedObject.kind=Job,involvedObject.name=${name} -o jsonpath='{range .items[*]}{.reason}{"\\n"}{end}'`)).trim().split('\n');
      if (reasons.includes('Completed')) return 'Complete';
      if (reasons.some((reason) => reason === 'BackoffLimitExceeded' || reason === 'DeadlineExceeded')) return 'Failed';
      throw new Hopeless(`the self-upgrade job ${name} is gone, removed by its CronJob once it ended, and the cluster kept no event saying how it ended: ${reasons.join(', ') || 'none'}`);
    }
    const conditions = (await kubectl(`get job ${name} -o jsonpath='{.status.conditions[*].type}'`)).trim();
    return conditions.includes('Complete') || conditions.includes('Failed') ? conditions : waiting(`its conditions: ${conditions || 'none yet'}`);
  }, gone);
  const checkIn = async (name: string) => {
    const stop = await watchReports();
    await kubectl(`create job --from=cronjob/instance-self-upgrade ${name}`);
    const ended = await jobEnds(name);
    await until(`root showing the instance settled after ${name}`, async () => {
      const seen = await mine();
      if (seen.status !== 'installing') return true;
      if (ended.includes('Failed')) throw new Hopeless(`the check-in ${name} failed, and root still shows the instance installing: ${seen.detail ?? ''}`);
      return waiting(`root shows it ${seen.status}: ${seen.detail ?? ''}`);
    }, gone);
    return { ended, trail: await stop() };
  };
  const rolledOut = async () => {
    for (const kind of ['deploy', 'statefulset'] as const) {
      const names = (await kubectl(`get ${kind} -o jsonpath='{range .items[*]}{.metadata.name}{"\\n"}{end}'`)).trim().split('\n').filter(Boolean);
      for (const name of names) await kubectl(`rollout status ${kind}/${name}`);
    }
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
  let appEdgeCookie = '';
  const keepAsking = (during: string, allowedGapMs: number) => {
    const misses: Miss[] = [];
    const pending = new Set<Promise<void>>();
    let asked = 0;
    const ask = () => {
      for (const [host, path] of [[instanceHost, '/api/auth/sign-in'], [appHost, '/']] as const) {
        asked += 1;
        const when = new Date();
        const at = when.toISOString();
        const answered: Promise<void> = https(host, path, host === appHost && appEdgeCookie ? { cookie: appEdgeCookie } : {}).then(
          (answer) => { if (answer.status >= 400) misses.push({ at: when, status: answer.status, what: `${at} https://${host}${path} answered ${answer.status}: ${answer.body.slice(0, 120)}` }); },
          (err: Error) => { misses.push({ at: when, what: `${at} https://${host}${path} failed: ${err.message}` }); },
        ).finally(() => { pending.delete(answered); });
        pending.add(answered);
      }
    };
    ask();
    const timer = setInterval(ask, 1000).unref();
    return async () => {
      clearInterval(timer);
      await until(`every request asked while ${during} answered`, async () => (pending.size ? waiting(`${pending.size} still unanswered`) : true), gone);
      note(`${asked - misses.length} of ${asked} requests through root's Caddy to the instance and its app answered while ${during}`);
      assert.deepEqual(droppedPastGap(misses, allowedGapMs), [], `requests through root's Caddy were dropped for ${allowedGapMs / 1000} s or more while ${during}`);
    };
  };
  const instanceMachine = async (id: string): Promise<Machine | undefined> => json<Machine[]>(await onInstance('/api/mesh/local-agents')).find((machine) => machine.id === id);
  const rootMachine = async (id: string) => json<{ machines: Array<{ id: string; online: boolean; holdsKoala: boolean }> }>(await asOwner('/api/my-machines')).machines.find((machine) => machine.id === id);
  const updateIs = (id: string, state: string, running?: string) => async (): Promise<Machine | ReturnType<typeof waiting>> => {
    const found = await instanceMachine(id);
    if (found?.online && found.agentUpdate?.state === state && (running === undefined || found.agentUpdate.running === running)) return found;
    return waiting(!found ? `${id} is not listed on the instance` : `${found.online ? 'online' : 'offline'}, its agent update ${found.agentUpdate ? `${found.agentUpdate.state}, running ${found.agentUpdate.running?.slice(0, 12) ?? 'unknown'}` : 'not reported'}`);
  };
  const onMachine = async (command: string) => (await sh(instance!, command)).trim();
  const agentOnMachine = async () => ({
    bundle: await onMachine(`cat ${AGENT_DIR}/bundle.sha256 2>/dev/null || echo none`),
    pid: await onMachine(`${USER_UNITS} show -p MainPID --value koala-machine`),
    active: await onMachine(`${USER_UNITS} is-active koala-machine || true`),
    next: await onMachine(`test -e ${AGENT_DIR}.next && echo left || echo clean`),
  });
  const inBackend = (script: string) => kubectl(`exec deploy/instance-backend -c backend -- sh -c "echo ${base64(script)} | base64 -d | sh"`);
  const temporalHeldToTheInstance = async () => {
    const temporalIp = (await kubectl("get pod -l app.kubernetes.io/component=temporal -o jsonpath='{.items[0].status.podIP}'")).trim();
    const probeFile = '/app/apps/backend/data/release-live-temporal-probe.mts';
    const probed = await inVm(instance!, `sudo kubectl -n ${NAMESPACE} exec -i deploy/instance-backend -c backend -- sh -c 'cat > ${probeFile} && cd /app/apps/backend && node --import tsx ${probeFile}; status=$?; rm -f ${probeFile}; exit $status'`, false, Readable.from([temporalProbeScript('release-live', temporalIp)]));
    assert.ok(probed.code === 0 && probed.out.includes('TEMPORAL '), `the Temporal probe did not run in the instance's backend pod: ${probed.out.slice(-1500)}`);
    const temporalSaid = JSON.parse(probed.out.split('TEMPORAL ')[1]!.split('\n')[0]!) as TemporalProbeResult;
    note(`from the instance's backend pod: ${Object.entries(temporalSaid).map(([what, answer]) => `${what} ${answer}`).join(' · ')}`);
    assert.deepEqual(temporalProbeProblems(temporalSaid), []);
  };

  const steps = liveSteps('release-live', { whenFailed: whatTheVmsSaid });
  const rootVm = (): DisposableVm => {
    if (!root) throw new Error('there is no root VM: the step that makes it did not run');
    return root;
  };
  const instanceVm = (): DisposableVm => {
    if (!instance) throw new Error('there is no instance VM: the step that makes it did not run');
    return instance;
  };
  let labRoot!: Awaited<ReturnType<typeof labRootVm>>;
  let operatorSaw!: string;
  let landed!: Awaited<ReturnType<typeof handedOff>>;
  let appNamespace!: string;
  let joinedMachine!: string;
  let restarted!: Machine;
  let registryDigest!: string;
  let koalasMachine!: string;
  let previousAgent!: string;
  let ranBefore!: Awaited<ReturnType<typeof agentOnMachine>>;

  steps.dependent('images', `the image is built at ${PREVIOUS_LABEL} (${imageTagOf(previous)}) and at the candidate (${candidateTag})`, async () => {
  previousTag = resumed?.previousTag ?? await buildImage(previous, PREVIOUS_LABEL);
  await buildImage(candidate, 'candidate');
  });

  if (!resumed) {
    steps.dependent('root-bootstrap', 'root: a disposable AlmaLinux 10 VM on a lab network, bootstrapped by the real bootstrap.sh in lab mode', async () => {
    labRoot = await labRootVm('release-root', TLS_PORT, 12288, 80, (vm) => { root = vm; });
    root = labRoot.vm;
    note(`lab DNS answers *.${DOMAIN} with ${ROOT_LAN}`);
    await releaseTagsOnRoot(root, previous, candidate, candidateTag, true);
    const bootstrapped = Date.now();
    operatorSaw = await sh(root, `sudo env K3S_MIRROR=${k3s.url} CERTIFICATES=internal DOMAIN=${DOMAIN} PUBLIC_URL=${ROOT_URL} bash ${REPO_DIR}/scripts/root-node/bootstrap.sh`, true);
    note(`bootstrap.sh finished in ${minutes(bootstrapped)}${UNHOSTED ? `, on ${STAND_IN_REF} (${imageTagOf(previous)})` : ''}`);
    writeFileSync(join(work, 'ca.crt'), await sh(root, `sudo cat ${LAB_CA}`));
    await openRootToLan(root);
    note(`root's firewall opens the lab DNS and root's API at ${ROOT_URL} to the lan alone`);
    });

    steps.independent('root-hardening', 'root keeps its hardening, SELinux denied nothing while bootstrap.sh installed it, and Lynis scores it at or above the floor', async () => {
    const root = rootVm();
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
    });

    steps.independent('root-collector', "root's collector, set up by root-telemetry.sh in bootstrap, hears each of root's services up, and the monitoring accounts it made may only watch", async () => {
    const root = rootVm();
    const collected = async (): Promise<string | ReturnType<typeof waiting>> => {
      const scraped = await inVm(root!, `${ROOT_KUBECTL} get --raw /api/v1/namespaces/monitoring/services/otel-collector:8889/proxy/metrics`);
      return scraped.code === 0 ? scraped.out : waiting(`root's cluster collector did not answer: ${scraped.out.trim().slice(-200)}`);
    };
    for (const [name, service] of [...ROOT_SERVICES.map((each) => ['up', each] as const), ['mongodb_up', 'mongo'] as const, ['pg_up', 'postgres'] as const]) {
      const ups = await until(`root's collector reporting ${name}{service="${service}"} = 1`, async () => {
        const scraped = await collected();
        if (typeof scraped !== 'string') return scraped;
        const found = seriesNamed(scraped, name).filter((series) => series.labels.service === service);
        return found.length && found.every((series) => series.value === 1) ? found : waiting(found.length ? `${name}{service="${service}"} is ${found.map((series) => series.value).join(', ')}` : `the collector has no ${name}{service="${service}"} yet`);
      }, gone);
      note(`${name}{service="${service}"} = 1${ups.length > 1 ? ` for each of its ${ups.length} targets` : ''}`);
    }
    const exporterPassword = (key: string) => `"$(sudo grep '^${key}=' ${REPO_DIR}/.env | cut -d= -f2-)"`;
    const composeContainer = (service: string) => `$(sudo docker ps --filter label=com.docker.compose.service=${service} --format '{{.Names}}' | head -1)`;
    const mongoAsMonitor = await inVm(root, `p=${exporterPassword('MONGO_EXPORTER_PASSWORD')}; printf '%s\\n' "db.getSiblingDB('admin').auth('koala-metrics', '$p'); print('SERVER STATUS ' + db.getSiblingDB('admin').serverStatus().ok); db.getSiblingDB('provisioning').releaseLiveMonitorWrite.insertOne({ written: true });" | sudo docker exec -i ${composeContainer('mongodb')} mongosh --quiet 'mongodb://127.0.0.1:27017/admin?directConnection=true'`);
    assert.match(mongoAsMonitor.out, /SERVER STATUS 1/, `root's Mongo monitoring account could not read the server's status: ${mongoAsMonitor.out.slice(-600)}`);
    assert.match(mongoAsMonitor.out, /not authorized/, `root's Mongo monitoring account wrote to the provisioning database: ${mongoAsMonitor.out.slice(-600)}`);
    const postgresAsMonitor = (sql: string) => inVm(root!, `echo ${base64(sql)} | base64 -d | sudo docker exec -i -e PGPASSWORD=${exporterPassword('POSTGRES_EXPORTER_PASSWORD')} ${composeContainer('postgresql')} psql -h 127.0.0.1 -v ON_ERROR_STOP=1 -U koala_metrics -d temporal -tA`);
    const watching = await postgresAsMonitor('SELECT count(*) > 0 FROM pg_stat_activity;\n');
    assert.equal(watching.out.trim(), 't', `root's Postgres monitoring account could not read pg_stat_activity: ${watching.out.slice(-600)}`);
    const tableWrite = await postgresAsMonitor('UPDATE executions SET shard_id = shard_id WHERE false;\n');
    assert.match(tableWrite.out, /permission denied for table executions/, `root's Postgres monitoring account may write Temporal's executions table: ${tableWrite.out.slice(-600)}`);
    const roleMade = await postgresAsMonitor('CREATE ROLE release_live_intruder;\n');
    assert.match(roleMade.out, /permission denied to create role/, `root's Postgres monitoring account may create a role: ${roleMade.out.slice(-600)}`);
    note('koala-metrics reads Mongo\'s server status and is refused a write; koala_metrics reads pg_stat_activity and is refused a write to Temporal\'s executions and CREATE ROLE');
    });

    steps.dependent('root-on-previous', `root's registry is given the ${PREVIOUS_LABEL} image, and release-watch.sh, as npm run release runs it over SSH, moves root onto ${PREVIOUS_LABEL} with the real update.sh`, async () => {
    const root = rootVm();
    await imageOnRoot(root, IMAGE_REPO, previousTag);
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
    await until(`root answering through its Caddy on ${PREVIOUS_LABEL}, which says nothing of its own readiness`, previousRootAnswers, gone);
    note(`https://app.${DOMAIN} answers through Caddy with a certificate from its own authority`);
    });

    steps.dependent('first-account', 'the first account signs up on root with the setup code bootstrap made, and becomes its admin', async () => {
    c.rootCookie = await firstAccount(httpsSide(`app.${DOMAIN}`), setupCodeFrom(operatorSaw), { email: EMAIL, password: PASSWORD }, signInAtRoot);
    });

    steps.dependent('instance-joins', `an instance: a second VM on the lab network joins as the owner's machine with root's machine command at ${PREVIOUS_LABEL}, and its agent puts the owner's Koala on it`, async () => {
    const installed = Date.now();
    const placed = await ownersKoala(labRoot, (path, init = {}) => asOwner(path, init), httpsSide(instanceHost), { name: NAME, label: 'release-instance', address: INSTANCE_LAN, k3sUrl: k3s.url, reboots: true, keep: (vm) => { instance = vm; }, gone });
    instance = placed.vm;
    note(`the machine resolved the lab names through root, reached root on the lan and trusted the lab authority; the join and putting Koala on it took ${minutes(installed)}`);
    c.instanceId = placed.id;

    c.registry = (await sh(instance, `sudo kubectl -n ${NAMESPACE} get deploy instance-backend -o jsonpath='{.spec.template.spec.containers[0].image}'`)).trim().replace(/@sha256:[0-9a-f]+$/, '').replace(/:[^:/]+$/, '');
    note(`the instance pulls ${c.registry} over the mesh`);

    landed = await handedOff();
    c.cookie = landed.cookie;
    note('signing in at root lands on the instance');
    });

    steps.independent('owner-address', 'the owner\'s Koala, reached through root\'s Caddy and across the mesh, records the address the owner came from, as root does, never root\'s own', async () => {
    const signedInFrom = async (session: Promise<Hop>) => (json<{ sessions: { current: boolean; address: string | null }[] }>(await session)).sessions.find((entry) => entry.current)?.address ?? null;
    const rootSaw = await signedInFrom(asOwner('/api/auth/sessions'));
    const koalaSaw = await signedInFrom(onInstance('/api/auth/sessions'));
    assert.ok(rootSaw, 'root recorded no address for the owner\'s session');
    assert.equal(koalaSaw, rootSaw, `the owner's Koala recorded ${String(koalaSaw)} for the session root recorded from ${rootSaw}`);
    assert.ok(!/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(koalaSaw ?? ''), `the owner's Koala recorded the mesh address ${String(koalaSaw)}, so it saw root's Caddy rather than the visitor`);
    note(`both root and the owner's Koala show the session signed in from ${rootSaw}`);
    assert.ok(landed.startCookie?.startsWith('__Host-koala_sid='), `the sign-in was not bound to this browser with a __Host- cookie: ${landed.startCookie}`);
    const sessionLine = landed.setCookies.find((line) => /^__Host-koala_sid=/.test(line)) ?? '';
    const attributes = sessionLine.split(';').slice(1).map((part) => part.trim().toLowerCase());
    assert.ok(c.cookie.startsWith('__Host-koala_sid='), `over https the instance set no __Host- session cookie: ${landed.setCookies.join(' | ')}`);
    assert.ok(attributes.includes('secure') && attributes.includes('path=/') && !attributes.some((part) => part.startsWith('domain=')), `the instance's session cookie is not Secure, for / and without a Domain: ${attributes.join('; ')}`);
    assert.equal((await https(instanceHost, '/api/auth/me', { cookie: c.cookie })).status, 200, 'the instance does not take its own __Host- session cookie');
    assert.equal((await https(instanceHost, '/api/auth/me', { cookie: c.cookie.replace('__Host-koala_sid=', 'koala_sid=') })).status, 401, 'over https the instance reads a plain koala_sid cookie, which a site next door could plant');
    note('over real https the session is a __Host- cookie, Secure, for / with no Domain, and the plain koala_sid name is not read');
    });

    steps.independent('root-ports', 'from the network, root answers only on SSH, HTTPS and the two ports the lab opens itself', async () => {
    const root = rootVm();
    const instance = instanceVm();
    const listening = (await sh(root, 'sudo ss -Htln')).split('\n').map((line) => line.trim().split(/\s+/)[3] ?? '').filter(Boolean).map((address) => Number(address.slice(address.lastIndexOf(':') + 1)));
    const nodePorts = nodePortsOf(JSON.parse(await sh(root, `${ROOT_KUBECTL} get svc -A -o json`))).map((entry) => entry.port);
    const pods = JSON.parse(await sh(root, `${ROOT_KUBECTL} get pods -A -o json`)) as { items: { spec: { containers: { ports?: { hostPort?: number }[] }[] } }[] };
    const hostPorts = pods.items.flatMap((pod) => pod.spec.containers.flatMap((container) => (container.ports ?? []).map((port) => port.hostPort ?? 0))).filter((port) => port > 0);
    const candidates = [...new Set([80, ...listening, ...nodePorts, ...hostPorts])].filter((port) => Number.isInteger(port) && port > 0).sort((a, b) => a - b);
    const scan = scanned(await sh(instance, scanCommand(ROOT_LAN, candidates)));
    const answering = scan.filter((each) => each.answered).map((each) => each.port);
    const allowed = [...rootPublicPorts(), 53, ROOT_PORT].sort((a, b) => a - b);
    const beyond = scan.filter((each) => each.answered && !allowed.includes(each.port));
    const kept = beyond.length ? `; ${beyond.map((each) => `${each.port} answered ${each.after} s into the scan`).join(', ')}; ${await keepPortEvidence({ host: ROOT_LAN, scan, beyond: beyond.map((each) => each.port), root: async (command) => (await inVm(root, command)).out, prober: async (command) => (await inVm(instance, command)).out })}` : '';
    assert.deepEqual(answering, allowed, `of the ${candidates.length} ports root listens on or its cluster serves (${candidates.join(', ')}), root answers the instance on ${answering.join(', ')}${kept}`);
    note(`every port root listens on or its cluster serves (${candidates.length}), HTTP (80) included, probed from the instance: only ${answering.join(', ')} answer, HTTP (80), the cluster's NodePorts, Mongo, Temporal, Headscale and k3s among the closed`);
    });

    steps.dependent('project-and-app', 'the instance holds a project with a repository, a deployed app at its address through root, and runs code in a sandbox', async () => {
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
    const books = await until('the app running', async () => {
      const found = json<Array<{ id: string; status: string; namespace?: string; clusterId?: string }>>(await onInstance('/api/deployments')).find((entry) => entry.id === c.deploymentId);
      if (!found) throw new Hopeless('the deployment is gone from the list');
      if (found.status === 'failed') throw new Hopeless('the app failed to deploy');
      return found.status === 'running' ? found : waiting(`it is ${found.status}`);
    }, gone);
    assert.equal(books.clusterId, clusters[0]!.id, `the app's record names ${books.clusterId}, not the machine's cluster`);
    appNamespace = books.namespace ?? '';
    assert.match(appNamespace, /^books-[a-f0-9]{6}$/, `the app has no namespace of its own carrying its id: ${books.namespace}`);
    note(`books runs in ${appNamespace} on the machine's cluster, ${books.clusterId}`);
    });

    steps.independent('app-monitoring', "the machine's cluster had its monitoring before the app was deployed, and the app has its probe in its own namespace before it is published", async () => {
    const instance = instanceVm();
    note(`the app's namespace is ${appNamespace}`);
    const monitoring = await sh(instance, `sudo kubectl get probe app -n ${appNamespace} -o name && sudo kubectl -n monitoring get service blackbox-exporter -o name && sudo ~/.local/share/koala/bin/helm --kubeconfig /etc/rancher/k3s/k3s.yaml list -n monitoring -q`);
    assert.match(monitoring, /probe\.monitoring\.coreos\.com\/app/, `the app has no probe in ${appNamespace}: ${monitoring}`);
    assert.match(monitoring, /kube-prometheus-stack/, `the machine's cluster has no monitoring: ${monitoring}`);
    const made = Object.fromEntries((await sh(instance, `sudo kubectl get namespace monitoring ${appNamespace} -o jsonpath='{range .items[*]}{.metadata.name}={.metadata.creationTimestamp}{"\\n"}{end}'`)).trim().split('\n').map((line) => line.split('=') as [string, string]));
    assert.ok(Date.parse(made.monitoring ?? '') <= Date.parse(made[appNamespace] ?? ''), `the app's namespace was made at ${made[appNamespace]}, before the cluster's monitoring at ${made.monitoring}`);
    note(`${monitoring.trim().split('\n').join(', ')}; monitoring since ${made.monitoring}, the app since ${made[appNamespace]}`);
    });

    steps.dependent('app-published', "the app is published at its address through root's Caddy and the instance's edge, a name that is not the owner's gets nothing, and code runs in a sandbox", async () => {
    const exposed = await onInstance(`/api/deployments/${c.deploymentId}/expose`, { method: 'POST', body: { mode: 'public' } });
    assert.equal(exposed.status, 200, exposed.body);
    assert.equal(json<{ publicExposureUrl: string }>(exposed).publicExposureUrl, `https://${appHost}`);
    await appAnswers();
    const madePublic = await onInstance(`/api/deployments/${c.deploymentId}/public-access`, { method: 'PUT', body: { access: 'public' } });
    assert.equal(madePublic.status, 200, `the owner could not open the app to anyone on ${previousTag}: ${madePublic.status} ${madePublic.body}`);
    await until(`the app at https://${appHost} answering anyone`, async () => { const answer = await https(appHost, '/', { headers: { accept: 'application/json' } }); return answer.status < 400 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, gone);
    note(`https://${appHost} answers through root's Caddy and the instance's edge, signed in while private and to anyone once its owner opened it`);
    const nobody = await https(`books-nobody${NAME}.${DOMAIN}`, '/');
    assert.equal(nobody.status, 404, `an address under a name that is not the owner's answered ${nobody.status}: ${nobody.body.slice(0, 200)}`);
    note(`https://books-nobody${NAME}.${DOMAIN}, under a name that is not the owner's, gets 404 from root's Caddy`);
    await sandboxedRun('release-live-before');
    note('a sandboxed run finished ok on the instance');
    });

    steps.independent('groups', "root routes a group the instance claims to the instance's edge, and stops routing it once the instance lets it go", async () => {
    const instance = instanceVm();
    const clientKey = (await sh(instance, `sudo kubectl -n ${NAMESPACE} get secret instance-keys -o jsonpath='{.data.INSTANCE_CLIENT_KEY}' | base64 -d`)).trim();
    assert.ok(clientKey, 'the instance keeps no key of its own to sign in to root with');
    const rootThroughCaddy = `https://app.${DOMAIN}:${TLS_PORT}`;
    const lab = labFetch(join(work, 'ca.crt'));
    const asInstance = async (path: string, init: { method?: string; body?: unknown } = {}) => {
      const token = await instanceServiceToken({ rootForHost: rootThroughCaddy, rootIssuedAs: ROOT_URL }, c.instanceId, clientKey, lab);
      const answer = await lab(`${rootThroughCaddy}${path}`, { method: init.method ?? 'GET', headers: { 'content-type': 'application/json', 'x-instance-id': c.instanceId, authorization: `Bearer ${token}` }, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
      return { status: answer.status, body: await answer.text() };
    };
    const group = `g${NAME}`;
    const ownName = await asInstance(`/api/instances/groups/check?name=${NAME}`);
    assert.equal(ownName.status, 200, ownName.body);
    assert.equal((JSON.parse(ownName.body) as { ok: boolean }).ok, false, "root offers the instance's own name as a group");
    const claimed = await asInstance('/api/instances/groups', { method: 'PUT', body: { projectId: 'release-live', name: group } });
    assert.equal(claimed.status, 200, claimed.body);
    const instanceRoutes = `sudo cat ${REPO_DIR}/apps/backend/data/caddy/instances/${NAME}.caddy`;
    await until(`root's matcher for ${group}`, async () => ((await sh(root!, instanceRoutes)).includes(`@apps_${group}`) ? true : waiting(`${NAME}.caddy has no @apps_${group} yet`)), gone);
    const viaGroup = await until(`https://books-${group}.${DOMAIN} routed to the instance's edge`, async () => {
      const answer = await https(`books-${group}.${DOMAIN}`, '/');
      return answer.status === 404 && answer.headers?.['x-koala-edge'] === NAME ? answer : waiting(`${answer.status}, edge ${answer.headers?.['x-koala-edge'] ?? 'none'}`);
    }, gone);
    note(`${viaGroup.status} from https://books-${group}.${DOMAIN}, answered by the edge of ${NAME}`);
    const freed = await asInstance('/api/instances/groups/release-live', { method: 'DELETE' });
    assert.equal(freed.status, 200, freed.body);
    await until(`root's matcher for ${group} gone`, async () => ((await sh(root!, instanceRoutes)).includes(`@apps_${group}`) ? waiting(`${NAME}.caddy still has @apps_${group}`) : true), gone);
    await until(`https://books-${group}.${DOMAIN} answering nothing again`, async () => {
      const answer = await https(`books-${group}.${DOMAIN}`, '/');
      return answer.status === 404 && answer.headers?.['x-koala-edge'] === undefined ? true : waiting(`${answer.status}, edge ${answer.headers?.['x-koala-edge'] ?? 'none'}`);
    }, gone);
    note(`once the instance let ${group} go, root's Caddy answers it with nothing`);
    });

    steps.independent('nested-addresses', 'the owner switches to nested addresses: issuing, then ready, and the app answers at both its nested and its flat address', async () => {
    const switched = await onInstance('/api/instance-addresses', { method: 'PUT', body: { nested: true } });
    assert.equal(switched.status, 200, switched.body);
    assert.deepEqual(json<unknown>(switched), { nested: true, state: 'issuing', name: NAME, domain: DOMAIN });
    await until('the nested certificate', async () => { const state = json<{ state?: string }>(await onInstance('/api/instance-addresses')).state; return state === 'ready' ? true : waiting(`the certificate is ${state ?? 'not asked for'}`); }, gone);
    const nestedHost = `books.${NAME}.${DOMAIN}`;
    await until('the app showing its nested address', async () => {
      const found = json<Array<{ id: string; publicExposureUrl?: string }>>(await onInstance('/api/deployments')).find((entry) => entry.id === c.deploymentId);
      return found?.publicExposureUrl === `https://${nestedHost}` ? true : waiting(`it shows ${found?.publicExposureUrl ?? 'no address'}`);
    }, gone);
    await until(`the app at https://${nestedHost}`, async () => { const answer = await https(nestedHost, '/'); if (answer.status === 401) throw new Hopeless(`the app its owner opened to anyone asks for sign-in at its nested address: ${answer.body.slice(0, 200)}`); return answer.status < 400 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, gone);
    const flatAgain = await https(appHost, '/');
    assert.ok(flatAgain.status < 400, `the flat address stopped answering once addresses were nested: ${flatAgain.status} ${flatAgain.body.slice(0, 200)}`);
    note(`the app shows https://${nestedHost}, which answers, and https://${appHost} still answers`);
    });

    steps.independent('network-policies', "the instance's network policies hold on its machine: its stores answer only its own pods, SearXNG and Crawl4AI only its namespace, and none of them is published on the machine", async () => {
    const instance = instanceVm();
    const services = {
      backend: [`instance.${NAMESPACE}.svc`, 80], temporal: [`instance-temporal.${NAMESPACE}.svc`, 7233], 'temporal-db': [`instance-temporal-db.${NAMESPACE}.svc`, 5432],
      mongo: [`instance-mongo.${NAMESPACE}.svc`, 27017], minio: [`instance-minio.${NAMESPACE}.svc`, 9000], searxng: ['searxng.searxng.svc', 8080], crawl4ai: ['crawl4ai.crawl4ai.svc', 11235],
    } as const;
    type Knocked = keyof typeof services;
    const stores: Knocked[] = ['temporal', 'temporal-db', 'mongo', 'minio'];
    for (const service of ['searxng', 'crawl4ai']) await sh(instance, `sudo kubectl -n ${service} rollout status deployment/${service}`);
    const knockerImage = (await kubectl("get deploy instance-backend -o jsonpath='{.spec.template.spec.containers[0].image}'")).trim();
    const knockFrom = [`default`, NAMESPACE];
    for (const namespace of knockFrom) await sh(instance, `sudo kubectl -n ${namespace} run release-live-knocker --restart=Never --image=${knockerImage} --image-pull-policy=IfNotPresent --command -- sleep infinity`);
    for (const namespace of knockFrom) {
      await until(`the knocker running in ${namespace}`, async () => {
        const phase = (await sh(instance!, `sudo kubectl -n ${namespace} get pod release-live-knocker -o jsonpath='{.status.phase}'`)).trim();
        if (phase === 'Failed' || phase === 'Succeeded') throw new Hopeless(`the knocker in ${namespace} ended ${phase}`);
        return phase === 'Running' ? true : waiting(`it is ${phase || 'not scheduled yet'}`);
      }, gone);
    }
    const knock = async (namespace: string, names: readonly Knocked[] = Object.keys(services) as Knocked[]): Promise<Record<string, string>> => {
      const said = await sh(instance!, `sudo kubectl -n ${namespace} exec release-live-knocker -- node -e "$(echo ${base64(KNOCK(names.map((name) => services[name])))} | base64 -d)"`);
      assert.ok(said.includes('KNOCKED '), `the knocker in ${namespace} said nothing it could read: ${said.slice(-500)}`);
      const answers = JSON.parse(said.split('KNOCKED ')[1]!.split('\n')[0]!) as string[];
      return Object.fromEntries(names.map((name, index) => [name, answers[index]!]));
    };
    await until('the network policies knowing the knockers', async () => {
      const answer = (await knock(NAMESPACE, ['searxng'])).searxng;
      return answer === 'reached' ? true : waiting(`searxng from ${NAMESPACE} answers ${answer}`);
    }, gone);
    const fromElsewhere = await knock('default');
    note(`from default: ${Object.entries(fromElsewhere).map(([name, answer]) => `${name} ${answer}`).join(' · ')}`);
    assert.equal(fromElsewhere.backend, 'reached', "a pod in another namespace could not reach the instance's backend, so the cluster's network proves nothing here");
    for (const closed of [...stores, 'searxng', 'crawl4ai']) assert.notEqual(fromElsewhere[closed], 'reached', `a pod in another namespace reached the instance's ${closed}`);
    const fromBeside = await knock(NAMESPACE);
    note(`from a pod in ${NAMESPACE} that is not the instance's: ${Object.entries(fromBeside).map(([name, answer]) => `${name} ${answer}`).join(' · ')}`);
    for (const open of ['backend', 'searxng', 'crawl4ai']) assert.equal(fromBeside[open], 'reached', `a pod in the instance's namespace could not reach ${open}`);
    for (const closed of stores) assert.notEqual(fromBeside[closed], 'reached', `a pod in the instance's namespace that is not the instance's own reached its ${closed}`);
    for (const namespace of knockFrom) await sh(instance, `sudo kubectl -n ${namespace} delete pod release-live-knocker --wait=false`);
    for (const [namespace, service] of [['searxng', 'searxng'], ['crawl4ai', 'crawl4ai'], ['infisical', 'infisical-infisical-standalone-infisical']]) {
      assert.equal((await sh(instance, `sudo kubectl -n ${namespace} get service ${service} -o jsonpath='{.spec.type}'`)).trim(), 'ClusterIP', `${service} is published on the machine's interfaces`);
    }
    note('SearXNG, Crawl4AI and Infisical are ClusterIP only');
    });

    steps.independent('machine-ports', "on the machine, the instance's Temporal answers neither on the mesh nor on the machine's network, the machine gateway answers on the mesh, and its NodePorts answer on loopback and the mesh, never its network", async () => {
    const instance = instanceVm();
    const meshAddress = (await sh(instance, 'sudo tailscale ip -4 | head -n1')).trim();
    assert.match(meshAddress, /^100\.\d+\.\d+\.\d+$/, `the machine has no mesh address: ${meshAddress}`);
    const networkAddresses = (await sh(instance, 'hostname -I')).trim().split(/\s+/).filter((address) => address === INSTANCE_LAN || /^10\.0\.2\.\d+$/.test(address));
    assert.ok(networkAddresses.includes(INSTANCE_LAN), `the machine is not at ${INSTANCE_LAN} on the lab network: ${networkAddresses.join(', ')}`);
    const gatewayPort = Number((await kubectl("get service instance-machine-gateway -o jsonpath='{.spec.ports[0].nodePort}'")).trim());
    const backendPort = Number((await kubectl("get service instance -o jsonpath='{.spec.ports[0].nodePort}'")).trim());
    const opens = async (address: string, port: number) => (await inVm(instance!, `nc -z -w 5 ${address} ${port}`)).code === 0;
    for (const address of [meshAddress, ...networkAddresses]) assert.equal(await opens(address, 7233), false, `the instance's Temporal answers on ${address}:7233`);
    assert.equal(await opens(meshAddress, gatewayPort), true, `the machine gateway does not answer on ${meshAddress}:${gatewayPort}`);
    for (const address of networkAddresses) assert.equal(await opens(address, gatewayPort), false, `the machine gateway answers on ${address}:${gatewayPort}, the machine's network`);
    const machinePorts = nodePortsOf(JSON.parse(await sh(instance, 'sudo kubectl get svc -A -o json'))).map((entry) => entry.port);
    const answeringAt = async (address: string) => answeringIn(await sh(instance!, probeCommand(address, machinePorts)));
    const onLoopback = await answeringAt('127.0.0.1');
    assert.ok(onLoopback.includes(backendPort), `the instance's backend does not answer on 127.0.0.1:${backendPort}; of ${machinePorts.join(', ')} these answer: ${onLoopback.join(', ')}`);
    assert.deepEqual(await answeringAt(meshAddress), onLoopback, `the machine's NodePorts do not answer on the mesh at ${meshAddress} as they do on loopback`);
    for (const address of networkAddresses) assert.deepEqual(await answeringAt(address), [], `the machine's NodePorts answer on ${address}, its network address`);
    note(`Temporal answers on none of ${[meshAddress, ...networkAddresses].join(', ')}:7233; the gateway answers on ${meshAddress}:${gatewayPort}; NodePorts ${onLoopback.join(', ')} answer on loopback and the mesh and none on ${networkAddresses.join(', ')}`);

    });

    steps.dependent('machine-restarts', "the machine restarts and nobody logs in: its agent connects again on its own, and the owner's Koala and app answer again", async () => {
    const instance = instanceVm();
    const machineId = json<{ machines: Array<{ id: string; holdsKoala: boolean }> }>(await asOwner('/api/my-machines')).machines.find((machine) => machine.holdsKoala)?.id;
    assert.ok(machineId, 'root lists no machine holding the owner\'s Koala');
    joinedMachine = machineId;
    const beforeRestart = await instanceMachine(machineId);
    assert.ok(beforeRestart?.online, `the instance does not list its machine ${machineId} online: ${JSON.stringify(beforeRestart)}`);
    await inVm(instance, 'sudo systemctl reboot');
    await until('root seeing the machine go offline', async () => ((await rootMachine(machineId))?.online ? waiting('root still shows it online') : true), gone);
    await until('root seeing the machine online again', async () => {
      const seen = await rootMachine(machineId);
      if (!seen) throw new Hopeless(`root no longer lists the machine ${machineId}`);
      return seen.online ? true : waiting('root shows it offline');
    }, gone);
    await until(`https://${instanceHost} through root's Caddy after the restart`, async () => { const answer = await https(instanceHost, '/api/auth/sign-in'); return answer.status === 200 ? true : waiting(`${answer.status}: ${answer.body.slice(0, 200)}`); }, gone);
    c.cookie = await handoff();
    restarted = await until("the instance's Machines showing the machine connected again", async () => {
      const seen = await instanceMachine(machineId);
      return seen?.online && seen.connectedAt !== beforeRestart.connectedAt ? seen : waiting(seen ? `${seen.online ? 'online' : 'offline'}, connected at ${seen.connectedAt}` : 'it is not listed');
    }, gone);
    await appAnswers();
    note(`the machine came back by itself at ${restarted.connectedAt}; sign-in through root and the app answer again`);
    });

    steps.dependent('join-again', 'running the join command again on the machine replaces it rather than adding another, keeping its id, and Koala stays on it', async () => {
    const root = rootVm();
    const instance = instanceVm();
    const machineId = joinedMachine;
    const joinAgain = await onInstance('/api/mesh/local-agents/join-code', { method: 'POST', body: {} });
    assert.equal(joinAgain.status, 201, joinAgain.body);
    await sh(instance, `${json<{ command: string }>(joinAgain).command} --yes --k3s-mirror ${k3s.url}`, true);
    const [shownSince, settingsAt] = (await sh(instance, 'systemctl --user show koala-machine.service -p ActiveEnterTimestamp --timestamp=utc --value; stat -c %Y ~/.config/koala/machine.json')).trim().split('\n');
    const agentSince = activeSince(shownSince ?? '');
    assert.ok(agentSince !== undefined, `systemd named no time the machine's agent started: ${JSON.stringify(shownSince)}`);
    assert.ok(agentSince >= Number(settingsAt), `the join wrote the machine's settings at ${settingsAt} but left its agent running from ${agentSince}, so the agent goes on with the settings from before`);
    const rejoined = await until('the machine connecting again after the join ran again', async () => {
      const named = json<Machine[]>(await onInstance('/api/mesh/local-agents')).filter((machine) => machine.name === restarted.name);
      return named.length === 1 && named[0]!.online && named[0]!.connectedAt !== restarted.connectedAt ? named[0]! : waiting(`${named.length} machines named ${restarted.name}${named[0] ? `, ${named[0].online ? 'online' : 'offline'}, connected at ${named[0].connectedAt}` : ''}`);
    }, gone);
    assert.equal(rejoined.id, machineId, `running the join again made a new machine, ${rejoined.id}, in place of ${machineId}`);
    const atRoot = json<{ machines: Array<{ id: string; holdsKoala: boolean }> }>(await asOwner('/api/my-machines')).machines;
    assert.deepEqual(atRoot.map((machine) => [machine.id, machine.holdsKoala]), [[machineId, true]], `root's Machines does not list the one machine holding Koala: ${JSON.stringify(atRoot)}`);
    assert.equal((await https(instanceHost, '/api/auth/sign-in')).status, 200, 'the instance stopped answering once the join ran again');
    note(`still one machine, ${machineId}, holding the owner's Koala`);

    const checkedIn = await checkIn('check-in-before');
    assert.ok(checkedIn.ended.includes('Complete'), `the first check-in did not complete: ${checkedIn.ended}`);
    assert.deepEqual(checkedIn.trail[checkedIn.trail.length - 1], { status: 'ready', detail: `Running ${previousTag}` });
    note(`the instance checked in with root and runs ${previousTag}`);
    if (process.argv.includes('--keep')) {
      await root.snapshot(BEFORE_CANDIDATE);
      await instance.snapshot(BEFORE_CANDIDATE);
      mkdirSync(dirname(RESUME_FILE), { recursive: true });
      writeFileSync(RESUME_FILE, JSON.stringify({ stamp: STAMP, password: PASSWORD, work, previous, previousTag, root: root.state, instance: instance.state, ...c } satisfies Carried));
      note(`kept: both VMs saved as ${BEFORE_CANDIDATE}; once a fix is committed, npm run test:release-live -- --keep --from-candidate starts again from here with the new candidate`);
    }
    });
  } else {
    steps.dependent('resume', `the kept rehearsal goes back to before root's update, with the candidate at ${candidateTag}`, async () => {
    root = await attachDisposableVm(resumed.root);
    instance = await attachDisposableVm(resumed.instance);
    if (!root || !instance) throw new Error('the kept rehearsal\'s VMs are gone, so its candidate steps cannot resume: run it again with --keep from the start');
    await root.restore(BEFORE_CANDIDATE);
    await instance.restore(BEFORE_CANDIDATE);
    await releaseTagsOnRoot(root, previous, candidate, candidateTag, false);
    await keepRootSession(`the kept ${PREVIOUS_LABEL}`);
    c.cookie = await handoff();
    note(`root and the instance are back on ${PREVIOUS_LABEL} as they were before root's update; ${CANDIDATE_REF} and its update.sh are the candidate's`);
    });
  }

  steps.dependent('root-update', `root: update.sh ${candidateTag} refuses while a workflow runs on root's Temporal, then updates`, async () => {
  const root = rootVm();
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
  await sh(root, `sudo bash ${REPO_DIR}/scripts/root-node/release-watch.sh ${CANDIDATE_REF}`, true);
  note(`release-watch.sh ${CANDIDATE_REF} (${candidateTag}), with the update.sh ${PREVIOUS_LABEL} brought as a real root runs it, took ${minutes(toCandidate)}`);
  assert.equal((await sh(root, headscaleAddressCommand(ROOT_HEADSCALE))).trim(), `https://mesh.${DOMAIN}`, 'root\'s Headscale lost its mesh address in the update');
  assert.equal(await rootHead(), candidate, 'root is not on the candidate');
  assert.equal(await rootReleaseTag(), candidateTag, 'root does not offer instances the candidate image');
  assert.equal((await sh(root, 'systemctl is-active nowrinkles')).trim(), 'active');
  await untilRootReady('root saying it is ready on the candidate', rootReady, root, gone);
  await keepRootSession(candidateTag);
  const tags = JSON.parse(await sh(root, `curl -fsS http://127.0.0.1:5000/v2/${IMAGE_REPO}/tags/list`)) as { tags: string[] };
  assert.ok(tags.tags.includes(candidateTag), `root's registry holds ${tags.tags.join(', ')}, not ${candidateTag}`);
  registryDigest = (await sh(root, `curl -fsSI -H 'Accept: ${MANIFESTS}' http://127.0.0.1:5000/v2/${IMAGE_REPO}/manifests/${candidateTag} | tr -d '\\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: *//p'`)).trim();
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

  const machineId = json<{ machines: Array<{ id: string; holdsKoala: boolean }> }>(await asOwner('/api/my-machines')).machines.find((machine) => machine.holdsKoala)?.id;
  assert.ok(machineId, 'root lists no machine holding the owner\'s Koala');
  koalasMachine = machineId;
  const onPrevious = await until(`the instance on ${previousTag} saying its machine's agent is up to date`, updateIs(machineId, 'current'), gone);
  previousAgent = onPrevious.agentUpdate!.current;
  ranBefore = await agentOnMachine();
  assert.deepEqual({ bundle: ranBefore.bundle, active: ranBefore.active }, { bundle: previousAgent, active: 'active' }, `the machine does not run the agent ${previousTag} names as its service`);
  note(`on ${previousTag} the machine runs the agent its Koala names, ${previousAgent.slice(0, 12)}, as pid ${ranBefore.pid}`);
  });

  steps.independent('root-watched', "root, watched since the update, tells its operator of an SSH sign-in, a sudo, a planted key, a new user and a new port, each once", async () => {
  const root = rootVm();
  await untilRootTold(root, 'Root is watched from now on');
  await sh(root, 'sudo /usr/bin/uptime >/dev/null');
  await untilRootTold(root, 'signed in to root over SSH from ');
  await untilRootTold(root, 'used sudo on root to run /usr/bin/uptime as root');
  await sh(root, [
    'sudo useradd rehearsal-eve',
    'sudo mkdir -p /home/rehearsal-eve/.ssh',
    'rm -f /tmp/planted /tmp/planted.pub && ssh-keygen -q -t ed25519 -N "" -f /tmp/planted && sudo cp /tmp/planted.pub /home/rehearsal-eve/.ssh/authorized_keys',
    'sudo systemd-run --quiet --unit=rehearsal-listener python3 -m http.server 4444',
    'until ss -Hltn "( sport = :4444 )" | grep -q 4444; do sleep 0.2; done',
  ].join(' && '));
  await sh(root, 'sudo systemctl start koala-watch-check.service && sudo systemctl start koala-watch-check.service');
  for (const planted of ['a new user, rehearsal-eve', 'a new SSH key in /home/rehearsal-eve/.ssh/authorized_keys', 'something new listens on tcp 0.0.0.0:4444 by rehearsal-listener.service']) {
    assert.equal(await toldByRoot(root, planted), 1, `root's watch did not tell once of "${planted}"`);
  }
  await sh(root, 'sudo systemctl stop rehearsal-listener && sudo userdel -r rehearsal-eve && sudo bash /usr/local/libexec/koala-watch/root-watch.sh accept');
  note('root told of the sign-in, the sudo, and once each of the planted key, user and port');
  });

  steps.independent('root-access-log', "root's web access log holds a request with who, what and how it ended, and neither its query nor the token in its path", async () => {
  const root = rootVm();
  const secret = `t${Date.now().toString(36)}`;
  await https(`app.${DOMAIN}`, `/api/people/invitation/${secret}?code=${secret}`, { headers: { 'user-agent': 'rehearsal-access-log' } });
  const line = await until("the request in root's access log", async () => {
    const found = (await inVm(root, `sudo grep -h rehearsal-access-log /var/log/koala-caddy/access.log | tail -1`)).out.trim();
    return found.startsWith('{') ? found : waiting('no line names the request yet');
  }, gone);
  assert.ok(line.includes('/api/people/invitation/REDACTED') && !line.includes(secret), `root's access log keeps what it should mask: ${line}`);
  note(`root's access log says ${line}`);
  });

  steps.dependent('instance-upgrades', 'the instance upgrades itself through the real check-in, from the release before to the candidate', async () => {
  note(`from ${previousTag} to ${candidateTag}`);
  const askedThroughUpgrade = keepAsking(`the instance upgraded from ${previousTag} to ${candidateTag}`, UPGRADE_GAP_ALLOWED_MS);
  const upgraded = await checkIn('upgrade-to-candidate');
  note(`root heard: ${upgraded.trail.map((report) => `${report.status} "${report.detail}"`).join(' → ')}`);
  assert.ok(upgraded.ended.includes('Complete'), `the upgrade job did not complete: ${upgraded.ended}`);
  assert.ok(upgradedToReady(upgraded.trail, previousTag, candidateTag), 'root did not hear the upgrade, then its setup, then ready');
  await allOn(candidateTag);
  await askedThroughUpgrade();
  c.cookie = await handoff();
  });

  steps.independent('instance-temporal', `on ${candidateTag}, the instance's own pods reach its Temporal only over TLS with a token signed by the instance's key, and none reaches its internal frontend`, temporalHeldToTheInstance);

  steps.independent('agent-update', `the instance on ${candidateTag} offers its machine the agent it serves, and the agent takes it under its service, keeping the one before`, async () => {
  const machineId = koalasMachine;
  const named = await until(`the instance on ${candidateTag} naming its machine's agent`, async () => {
    const seen = await instanceMachine(machineId);
    return seen?.agentUpdate ? seen.agentUpdate : waiting(seen ? `${seen.online ? 'online' : 'offline'}, no agent named yet` : `${machineId} is not listed`);
  }, gone);
  const served = (await inBackend(`cut -d' ' -f1 ${SERVED_AGENT}.sha256`)).trim();
  assert.match(served, /^[0-9a-f]{64}$/, `the instance on ${candidateTag} serves no agent: ${served}`);
  assert.equal(named.current, served, `the instance on ${candidateTag} names an agent other than the one it serves`);
  const candidateAgentVersion = (JSON.parse(run('git', ['show', `${candidate}:apps/local-agent/package.json`])) as { version: string }).version;
  const agentSays = async () => JSON.parse((await onMachine(`$(ls -d $HOME/.local/share/koala/node-*/bin/node | head -1) ${AGENT_DIR}/agent.mjs version`)).split('\n').pop() ?? '{}') as { bundle?: string; version?: string };
  if (served === previousAgent) {
    await until(`the machine's agent up to date on ${candidateTag}`, updateIs(machineId, 'current', previousAgent), gone);
    const stayed = await agentOnMachine();
    assert.deepEqual({ bundle: stayed.bundle, active: stayed.active, next: stayed.next }, { bundle: previousAgent, active: 'active', next: 'clean' }, 'the machine changed an agent its Koala did not change');
    assert.deepEqual(await agentSays(), { bundle: previousAgent, version: candidateAgentVersion }, `the agent does not say it is ${previousAgent.slice(0, 12)} at ${candidateAgentVersion}`);
    note(`${candidateTag} serves the very agent ${previousTag} did (${previousAgent.slice(0, 12)}): the candidate changes nothing the agent is built from, so the machine keeps running it as pid ${stayed.pid}`);
  } else {
    const updated = await until(`the machine on the agent ${candidateTag} serves`, updateIs(machineId, 'current', served), gone);
    assert.equal(updated.online, true, 'the agent did not connect again after taking the update');
    const after = await agentOnMachine();
    assert.deepEqual({ bundle: after.bundle, active: after.active, next: after.next }, { bundle: served, active: 'active', next: 'clean' }, `the agent is not running ${served.slice(0, 12)} as its service, or left its download behind`);
    assert.notEqual(after.pid, ranBefore.pid, 'the service is still the process that ran before the update');
    assert.equal(await onMachine(`cat ${AGENT_DIR}.previous/bundle.sha256`), previousAgent, 'the agent before the update was not kept to go back to');
    assert.deepEqual(await agentSays(), { bundle: served, version: candidateAgentVersion }, `the agent does not say it is ${served.slice(0, 12)} at ${candidateAgentVersion}`);
    note(`the agent went from ${previousAgent.slice(0, 12)} to ${candidateTag}'s ${served.slice(0, 12)} (${candidateAgentVersion}) as pid ${after.pid}, and kept ${previousAgent.slice(0, 12)} in ${AGENT_DIR}.previous`);
  }
  });

  steps.dependent('app-made-private', `the app its owner opened to anyone on the release before still answers anyone on ${candidateTag}; once its owner makes it private, the edge asks for sign-in`, async () => {
  const keptPublic = await https(appHost, '/', { headers: { accept: 'application/json' } });
  assert.ok(keptPublic.status < 400, `the app opened to anyone on ${previousTag} stopped answering anyone after the upgrade: ${keptPublic.status} ${keptPublic.body.slice(0, 200)}`);
  const madePrivate = await onInstance(`/api/deployments/${c.deploymentId}/public-access`, { method: 'PUT', body: { access: 'private' } });
  assert.equal(madePrivate.status, 200, `the owner could not make the app private: ${madePrivate.status} ${madePrivate.body}`);
  await appAnswers('edge');
  (await repositoryWorks(`upgraded to ${candidateTag}`));
  await sandboxedRun('release-live-upgraded');
  const settled = await checkIn('check-in-upgraded');
  assert.deepEqual(settled.trail[settled.trail.length - 1], { status: 'ready', detail: `Running ${candidateTag}` });
  note(`on ${candidateTag}: sign-in through root, the handoff, the app's address, the repository, a sandboxed run and the check-in work`);
  });

  const updatesAnswer = (answer: Hop): UpdatesSeen => {
    assert.equal(answer.status, 200, `the instance's updates answered ${answer.status}: ${answer.body}`);
    return json<UpdatesSeen>(answer);
  };
  const updatesNow = async () => updatesAnswer(await onInstance('/api/instance-updates'));
  const changeUpdates = async (body: { auto: boolean } | { version: string }) => updatesAnswer(await onInstance('/api/instance-updates', { method: 'PUT', body }));
  const PULL_FAILED = /ErrImagePull|ImagePullBackOff/;
  const serve = async (tag: string, digest: string) => {
    await sh(root!, `sudo sed -i -e 's|^INSTANCE_IMAGE_TAG=.*|INSTANCE_IMAGE_TAG=${tag}|' -e 's|^INSTANCE_IMAGE_DIGEST=.*|INSTANCE_IMAGE_DIGEST=${digest}|' ${REPO_DIR}/apps/backend/.env && sudo systemctl restart nowrinkles`);
    await untilRootReady(`root saying it is ready with ${tag}`, rootReady, root!, gone);
  };
  const offeredOnly = async (tag: string) => {
    const offered = (await updatesNow()).releases.find((row) => row.imageTag === tag);
    assert.ok(offered?.current && offered.choosable, `the instance is not offered ${tag}: ${JSON.stringify(offered)}`);
  };
  const pickedFailsAndRollsBack = async (tag: string, how: string, pullFails: boolean) => {
    const stopWatching = await watchReports();
    const askedThroughRollback = keepAsking(`${tag} ${how} and the instance rolled itself back to ${candidateTag}`, 0);
    const picked = await changeUpdates({ version: tag });
    assert.equal(picked.target, tag);
    assert.match(picked.checking ?? '', /^instance-self-upgrade-/, `picking a release started no check-in: ${JSON.stringify(picked)}`);
    const failed = { ended: await jobEnds(picked.checking!), trail: await stopWatching() };
    note(`the instance started ${picked.checking}; root heard: ${failed.trail.map((report) => `${report.status} "${report.detail}"`).join(' → ')}`);
    assert.ok(failed.ended.includes('Failed'), `the job for ${tag}, which ${how}, ended ${failed.ended}`);
    assert.ok(endsWith(failed.trail, failedUpgradeReports(candidateTag, tag)), 'root did not hear installing then failed');
    await allOn(candidateTag);
    await askedThroughRollback();
    assert.equal((await https(instanceHost, '/api/auth/sign-in')).status, 200, `the instance stopped answering at its address after ${tag} failed`);
    const failedState = await mine();
    assert.equal(failedState.status, 'failed');
    assert.ok(failedState.detail?.startsWith(`${UPGRADE_WORDS.rolledBack(tag, candidateTag)}: `), `root shows ${failedState.detail}`);
    assert.equal(PULL_FAILED.test(failedState.detail ?? ''), pullFails, pullFails ? `${tag} did not fail on pulling its image: ${failedState.detail}` : `${tag} failed to pull instead of crashing after starting: ${failedState.detail}`);
    c.cookie = await handoff();
    await appAnswers('edge');
    note(`after ${tag} failed: root shows it failed and rolled back, and sign-in through root, the handoff and the app's address still work`);
    const helmHistory = await helm('history instance');
    note(helmHistory.trim().split('\n').slice(-4).join('\n  '));
  };
  const nothing = `nothing-${STAMP}`;
  const brokenTag = `broken-${STAMP}`;

  steps.dependent('updates-held', `automatic updates off in the instance's Settings, with root and the instance on ${candidateTag}: root offers a newer release and the instance stays where it is`, async () => {
  const seen = await updatesNow();
  assert.deepEqual({ auto: seen.auto, running: seen.running, target: seen.target }, { auto: true, running: candidateTag, target: candidateTag }, `the instance's updates read ${JSON.stringify(seen)}`);
  const held = await changeUpdates({ auto: false });
  assert.deepEqual({ auto: held.auto, picked: held.picked, checking: held.checking }, { auto: false, picked: candidateTag, checking: undefined });
  await serve(nothing, registryDigest);
  const stayed = await checkIn('check-in-held');
  assert.deepEqual(stayed.trail[stayed.trail.length - 1], { status: 'ready', detail: `Running ${candidateTag}` }, 'the instance moved with automatic updates off');
  await offeredOnly(nothing);
  const person = json<{ people: { instance?: { name?: string; version?: string; autoUpdates?: boolean } }[] }>(await asOwner('/api/admin/people')).people.find((entry) => entry.instance?.name === NAME);
  assert.deepEqual({ version: person?.instance?.version, autoUpdates: person?.instance?.autoUpdates }, { version: CANDIDATE_REF, autoUpdates: false }, `root's People does not show what the instance runs and how it updates: ${JSON.stringify(person?.instance)}`);
  note(`root offers ${nothing}, whose image its registry does not hold; with automatic updates off the instance checked in and stayed on ${candidateTag}, and root's People says so`);
  });

  steps.dependent('pull-fails', `${nothing} picked in the instance's Settings: the instance starts its check-in at once, its image cannot be pulled, it rolls itself back, tells root, and stays at its addresses`, async () => {
  await pickedFailsAndRollsBack(nothing, 'could not be pulled', true);
  });

  steps.dependent('crash-rolls-back', `root serves ${brokenTag}, whose backend crashes after starting, and it is picked in the instance's Settings: the instance rolls itself back, tells root, and stays at its addresses`, async () => {
  const root = rootVm();
  await sh(root, `printf '%s\\n' 'FROM 127.0.0.1:5000/${IMAGE_REPO}:${candidateTag}' 'ENTRYPOINT ["sh", "-c", "if [ \\"$1\\" = backend ]; then echo broken release on purpose >&2; exit 1; fi; exec tini -- entrypoint \\"$@\\"", "--"]' | sudo docker build -q -t 127.0.0.1:5000/${IMAGE_REPO}:${brokenTag} - >/dev/null && sudo docker push -q 127.0.0.1:5000/${IMAGE_REPO}:${brokenTag} >/dev/null`);
  const brokenDigest = (await sh(root, `curl -fsSI -H 'Accept: ${MANIFESTS}' http://127.0.0.1:5000/v2/${IMAGE_REPO}/manifests/${brokenTag} | tr -d '\\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: *//p'`)).trim();
  assert.match(brokenDigest, /^sha256:[0-9a-f]{64}$/, `root's registry gives no digest for ${brokenTag}`);
  await serve(brokenTag, brokenDigest);
  await offeredOnly(brokenTag);
  note(`root offers ${brokenTag} (${brokenDigest.slice(0, 19)}…), its backend crashing on purpose`);
  await pickedFailsAndRollsBack(brokenTag, 'crashed after starting', false);
  await serve(candidateTag, registryDigest);
  const following = await changeUpdates({ auto: true });
  assert.deepEqual({ auto: following.auto, target: following.target, checking: following.checking }, { auto: true, target: candidateTag, checking: undefined }, 'automatic updates back on moved the instance off the release root runs');
  note(`automatic updates are back on, following root's ${candidateTag} without another check-in`);
  });

  steps.dependent('both-roll-back', `both roll back: update.sh ${PREVIOUS_LABEL} on root, helm rollback on the instance`, async () => {
  const root = rootVm();
  const back = Date.now();
  await sh(root, 'sudo systemctl start koala-watch-check.service');
  const toldBefore = await toldByRoot(root, 'Root changed');
  await sh(root, `sudo bash ${UPDATE_SH} ${previous}`, true);
  note(`update.sh ${PREVIOUS_LABEL} took ${minutes(back)}`);
  await sh(root, 'sudo systemctl start koala-watch-check.service');
  assert.equal(await toldByRoot(root, 'Root changed'), toldBefore, `root's watch told of what update.sh changed: ${await sh(root, `sudo sh -c 'ls -t /var/lib/koala-watch/queue/*-change-* /var/lib/koala-watch/sent/*-change-* 2>/dev/null | head -1 | xargs cat'`)}`);
  note('root\'s watch told nothing of what the update changed');
  assert.equal(await rootHead(), previous, 'root is not back on the previous release');
  assert.equal(await rootReleaseTag(), previousTag, 'root does not offer instances the previous image again');
  assert.equal((await sh(root, headscaleAddressCommand(ROOT_HEADSCALE))).trim(), `https://mesh.${DOMAIN}`, 'root\'s Headscale lost its mesh address in the rollback');
  await until(`root answering on ${PREVIOUS_LABEL}, which says nothing of its own readiness`, previousRootAnswers, gone);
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
  });

  steps.independent('root-selinux', "root's k3s runs its pods confined by SELinux, and SELinux denied root nothing through the whole rehearsal", async () => {
  const root = rootVm();
  const runtime = await sh(root, 'sudo /usr/local/bin/k3s --data-dir /var/lib/rancher/k3s-provisioning-lunorica crictl info');
  assert.match(runtime, /"enableSelinux": true/, `root's k3s runs its pods without SELinux:\n${runtime.slice(0, 2000)}`);
  note('root\'s k3s runs its pods confined by SELinux');
  await noSelinuxDenials(root, 'the whole rehearsal');
  note('SELinux denied root nothing through the whole rehearsal');
  });

  await steps.run();

  console.log(`\nrelease live — PASS in ${minutes(begun)} (instance ${c.instanceId})`);
  recordRehearsedRoot(REPO, candidate, new Date());
  note(`${imageTagOf(candidate)} passed the rehearsal, so the next one stands it in for a release no root can run`);
  passed = true;
}

async function toldByRoot(vm: DisposableVm, what: string): Promise<number> {
  return Number((await sh(vm, `sudo sh -c 'cat /var/lib/koala-watch/queue/* /var/lib/koala-watch/sent/* 2>/dev/null | grep -cF -- "$1" || true' _ ${JSON.stringify(what)}`)).trim());
}

const untilRootTold = (vm: DisposableVm, what: string): Promise<true> =>
  until(`root telling its operator "${what}"`, async () => ((await toldByRoot(vm, what)) > 0 ? true : waiting('no event says so yet')), gone);

async function whatTheVmsSaid(err: unknown): Promise<void> {
  if (root) {
    const seen = await inVm(root, 'cd /opt/nowrinkles && sudo docker compose -f docker-compose.temporal.yml ps -a; sudo docker compose -f docker-compose.temporal.yml logs --no-color --tail 120 temporal');
    console.error(`\nroot's Temporal when it failed:\n${seen.out}`);
    const backend = await inVm(root, 'sudo journalctl -u nowrinkles --no-pager -n 200');
    console.error(`\nroot's backend when it failed${backend.code === 0 ? '' : ` (exited ${backend.code})`}:\n${backend.out}`);
  }
  if (instance) {
    for (const [what, command] of MACHINE_WHEN_FAILED) {
      const seen = await inVm(instance, command);
      console.error(`\n${what} on the machine${seen.code === 0 ? '' : ` (exited ${seen.code})`}:\n${seen.out}`);
    }
    for (const log of platformLogsNamed(inspect(err, { depth: 8 }))) {
      const tail = await inVm(instance, `sudo kubectl -n ${NAMESPACE} exec deploy/instance-backend -c backend -- tail -n 60 ${log}`);
      console.error(`\nthe last 60 lines of ${log} on the instance${tail.code === 0 ? '' : ` (exited ${tail.code})`}:\n${tail.out}`);
    }
  }
}

let stopping = false;
let passed = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    if (process.argv.includes('--keep')) {
      console.error(`\n${signal}: stopped, keeping both VMs and ${work} as --keep asks`);
      process.exit(130);
    }
    console.error(`\n${signal}: tearing down`);
    void teardown().finally(() => process.exit(passed ? 0 : 130));
  });
}

const rehearsed = (): Promise<void> => main()
  .catch(async (err) => {
    console.error(err);
    markFailing();
    process.exitCode = 1;
    if (!(err instanceof StepsFailed)) await whatTheVmsSaid(err);
  })
  .finally(async () => {
    if (process.argv.includes('--keep')) {
      await mirror?.close();
      console.log(`\nkept: root ssh -i ${root?.privateKeyPath} -p ${root?.port} ${root?.username}@127.0.0.1; instance ssh -i ${instance?.privateKeyPath} -p ${instance?.port} ${instance?.username}@127.0.0.1`);
      return;
    }
    await teardown();
  });

await (process.argv.includes('--keep') ? rehearsed() : sweptAfter('rehearsal', REPO, rehearsed));
