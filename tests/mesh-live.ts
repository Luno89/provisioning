import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ACP_STUB, chatsOnTheMachine } from './lib/machine-chat.js';
import { k3sMirror, type K3sMirror } from './lib/k3s-mirror.js';
import { type DisposableVm } from './lib/disposable-vm.js';
import { buildAppImage } from './lib/gate-runs.js';
import { handOff, sessionFrom, signedInLanding, type Hop, type Side } from './lib/handoff.js';
import { firstAccount, imageOnRoot, inVm, labMachineVm, labSide, openRootToLan, ownersKoala, sh, standUpRoot, type StoodUp } from './lib/lab-root.js';
import { LAB_DOMAIN, imageTagOf } from './lib/release-lab.js';
import { labFetch } from './lib/lab-fetch.js';
import { until, waiting } from './lib/until.js';
import { signInWithPassword } from '../apps/backend/src/accounts/services/sign-in/password-at-root.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const GATEWAY_PORT = 30322;
const STAMP = Date.now().toString(36);
const NAME = `mesh${STAMP}`;
const EMAIL = `mesh-live-${STAMP}@example.com`;
const PASSWORD = randomBytes(18).toString('base64url');
const IMAGE_REPO = 'nowrinkles/app';
const INSTANCE_LAN = '10.77.0.2';
const MACHINE_LAN = '10.77.0.3';
const OTHER_LAN = '10.77.0.4';
const OTHER_USER = `mesh-live-other-${STAMP}`;
const MESH = `https://mesh.${LAB_DOMAIN}`;

const step = (message: string) => console.log(`\n▶ ${message}`);
const note = (message: string) => console.log(`  ${message}`);

const login = (vm: DisposableVm, command: string, stream = false) => sh(vm, `bash -lc ${JSON.stringify(command)}`, stream);
const reaches = async (vm: DisposableVm, address: string, port: number): Promise<boolean> => (await inVm(vm, `nc -z -w 5 ${address} ${port}`)).code === 0;
const meshIp = async (vm: DisposableVm): Promise<string> => (await login(vm, 'tailscale ip -4 | head -n1')).trim();
const json = <T>(answer: Hop): T => JSON.parse(answer.body) as T;

let work = '';
let mirror: K3sMirror | undefined;
const vms: DisposableVm[] = [];
const keep = (vm: DisposableVm) => { vms.push(vm); };
const gone = async (): Promise<string | undefined> => {
  for (const vm of vms) {
    const reason = await vm.gone();
    if (reason) return reason;
  }
  return undefined;
};

async function main(): Promise<void> {
  const k3s = mirror = await k3sMirror();
  work = mkdtempSync(join(tmpdir(), 'mesh-live-'));
  const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
  const tag = imageTagOf(candidate);

  step(`the image is built at ${tag}`);
  await buildAppImage(REPO, candidate, (line) => note(line));

  step('root: a disposable AlmaLinux 10 VM bootstrapped by the real bootstrap.sh in lab mode, its registry given the image and its API opened to the lab');
  const root: StoodUp = await standUpRoot(`mesh-root-${STAMP}`, { repo: REPO, commit: candidate, work, k3sUrl: k3s.url, keep });
  await imageOnRoot(root.vm, IMAGE_REPO, tag);
  await openRootToLan(root.vm);
  const headscale = (args: string) => sh(root.vm, `sudo docker exec provisioning-headscale headscale ${args}`);
  const atRoot = labSide(root.tlsPort, root.ca);
  const rootCookie = await firstAccount(atRoot, root.setupCode, { email: EMAIL, password: PASSWORD },
    async () => (await signInWithPassword(`https://app.${LAB_DOMAIN}:${root.tlsPort}`, { email: EMAIL, password: PASSWORD }, labFetch(root.ca))).cookie);
  const asOwner: Side = (path, init = {}) => atRoot(path, { ...init, cookie: [rootCookie, init.cookie].filter(Boolean).join('; ') });
  const atKoala = labSide(root.tlsPort, root.ca, `${NAME}.${LAB_DOMAIN}`);

  step('the owner adds a machine at root that puts their Koala on itself; it joins the mesh, installs k3s and helm, and its agent installs Koala there');
  const placed = await ownersKoala(root, asOwner, atKoala, { name: NAME, label: `mesh-inst-${STAMP}`, address: INSTANCE_LAN, k3sUrl: k3s.url, keep, gone });
  const instanceVm = placed.vm;
  assert.match(placed.joined, /helm v[0-9.]+ installed/, 'the join brought no helm');
  assert.doesNotMatch(await sh(instanceVm, 'sudo k3s kubectl -n nowrinkles get deploy instance-worker-host -o yaml'), /docker\.sock/, 'Koala\'s host worker mounts the machine\'s Docker');
  const instanceMeshIp = await meshIp(instanceVm);
  const envOf = JSON.parse(await sh(instanceVm, 'sudo k3s kubectl -n nowrinkles get configmap instance-env -o jsonpath="{.data}"')) as Record<string, string>;
  assert.equal(envOf.MACHINE_TEMPORAL_ADDRESS, `${instanceMeshIp}:${GATEWAY_PORT}`);
  assert.equal(envOf.MESH_LOGIN_SERVER, MESH);
  note(`the owner's Koala is ${instanceMeshIp} on the mesh, its machine gateway on :${GATEWAY_PORT}`);

  step('the owner signs in to their Koala through root');
  const { exchange } = await handOff(asOwner, atKoala, '/api/identity/go');
  assert.ok(signedInLanding(exchange), `the owner's Koala did not sign them in: ${exchange.status} ${exchange.body.slice(0, 300)}`);
  const cookie = sessionFrom(exchange.setCookies) ?? '';
  const onKoala: Side = (path, init = {}) => atKoala(path, { ...init, cookie });

  step('a second machine of the owner\'s runs the command from their Koala\'s My Machines, and joins the mesh with it');
  const machineVm = await labMachineVm(`mesh-mach-${STAMP}`, root, { memoryMB: 6144, diskGB: 20, address: MACHINE_LAN, keep });
  const node = process.version;
  await login(machineVm, `mkdir -p ~/.local/node ~/agents && curl -fsSL https://nodejs.org/dist/${node}/node-${node}-linux-x64.tar.xz | tar -xJf - -C ~/.local/node --strip-components=1`);
  await login(machineVm, `printf '%s\\n' 'export PATH="$HOME/.local/node/bin:$HOME/agents:$PATH"' >> ~/.profile`);
  await login(machineVm, `echo ${Buffer.from(ACP_STUB).toString('base64')} | base64 -d > ~/agents/gemini && chmod 755 ~/agents/gemini`);
  const made = await onKoala('/api/mesh/local-agents/join-code', { method: 'POST', body: {} });
  assert.equal(made.status, 201, made.body);
  const { command } = json<{ command: string }>(made);
  const installed = await login(machineVm, `${command} --yes --k3s-mirror ${k3s.url}`, true);
  assert.match(installed, /on the private network as 100\./);
  const machineMeshIp = await meshIp(machineVm);
  const settings = JSON.parse(await login(machineVm, 'cat ~/.config/koala/machine.json')) as { deviceId: string };

  step('the machine shows on the owner\'s Koala, and its worker reaches the Koala\'s Temporal through the gateway on the mesh, never Temporal itself');
  assert.equal(await reaches(machineVm, instanceMeshIp, 7233), false, 'the machine reaches the Koala\'s Temporal itself');
  const machine = await until('the machine connecting to the owner\'s Koala', async () => {
    const list = json<{ id: string; online: boolean; agents: { id: string; state: string }[] }[]>(await onKoala('/api/mesh/local-agents'));
    const found = list.find((entry) => entry.id === settings.deviceId);
    return found?.online && found.agents.some((agent) => agent.id === 'gemini' && agent.state === 'ready') ? found : waiting(found ? `${found.online ? 'online' : 'offline'}, agents ${found.agents.map((agent) => `${agent.id} ${agent.state}`).join(', ') || 'none'}` : `${list.length} machines listed, not this one`);
  }, gone);
  await until('the machine\'s worker polling through the gateway', async () => {
    const text = await login(machineVm, 'journalctl --user -u koala-machine --no-pager');
    return text.includes(`engine worker polling device-${machine.id} at ${instanceMeshIp}:${GATEWAY_PORT}`) ? true : waiting(`the journal's last line: ${text.trim().split('\n').at(-1)?.slice(0, 200) ?? ''}`);
  }, gone);
  const temporalPod = (await sh(instanceVm, 'sudo k3s kubectl -n nowrinkles get pod -l app.kubernetes.io/component=temporal -o jsonpath="{.items[0].metadata.name}"')).trim();
  const adminTools = (await sh(instanceVm, `sudo k3s kubectl -n nowrinkles get pod ${temporalPod} -o jsonpath="{.spec.initContainers[?(@.name=='temporal-schema')].image}"`)).trim();
  assert.match(adminTools, /^temporalio\/admin-tools:[\w.]+@sha256:[0-9a-f]{64}$/, `the Koala's Temporal pod names no pinned admin tools: ${adminTools}`);
  const pollers = await until('the Koala\'s Temporal seeing the machine\'s worker', async () => {
    const described = await sh(instanceVm, `sudo k3s kubectl -n nowrinkles debug ${temporalPod} --quiet --attach --image=${adminTools} --target=temporal -- temporal task-queue describe --address 127.0.0.1:7236 --namespace ${envOf.TEMPORAL_NAMESPACE} --task-queue device-${machine.id} --task-queue-type activity 2>&1`);
    return described.includes(`mesh-mach-${STAMP}`) ? described : waiting(`the task queue lists: ${described.trim().slice(0, 200)}`);
  }, gone);
  note(`${machineMeshIp} polls device-${machine.id} through ${instanceMeshIp}:${GATEWAY_PORT}; the Koala's Temporal lists it:\n    ${pollers.trim().split('\n').join('\n    ')}`);

  step('a chat on the machine\'s agent runs there, through the Koala\'s Temporal over the mesh, with the Koala\'s payload key');
  const said = await chatsOnTheMachine(async (method, path, body) => {
    const answer = await onKoala(`/api${path}`, { method, ...(body === undefined ? {} : { body }) });
    return { status: answer.status, data: answer.body ? JSON.parse(answer.body) as unknown : undefined };
  }, machine.id);
  note(said.join('\n  '));

  step('the join installed k3s on the machine, stopped, and the Koala keeps its cluster as stopped until something runs on it');
  assert.match(installed, /k3s v[0-9.]+\+k3s[0-9]+ installed, stopped until Koala has work here/);
  assert.match(await login(machineVm, 'systemctl is-active k3s || true'), /inactive|unknown/);
  const clusterId = `machine-${machine.id}`;
  const clusterOf = async () => json<Array<{ id: string; status: string; provider: string }>>(await onKoala('/api/clusters')).find((entry) => entry.id === clusterId);
  assert.deepEqual(await until('the Koala recording the machine\'s cluster', async () => {
    const found = await clusterOf();
    return found ? { provider: found.provider, status: found.status } : waiting(`no ${clusterId} yet`);
  }, gone), { provider: 'machine', status: 'stopped' });
  const kubectlOnMachine = (args: string) => login(machineVm, `k3s kubectl --kubeconfig /etc/rancher/k3s/k3s.yaml ${args}`);

  step('an app deployed to the machine\'s cluster starts its k3s, runs there, and its ingress answers over the mesh where the Koala\'s edge reaches it');
  const deployOn = async (name: string) => {
    const answer = await onKoala('/api/deployments', { method: 'POST', body: { name, clusterId, appType: 'audiobookshelf', strategy: 'native' } });
    assert.equal(answer.status, 202, answer.body);
    return json<{ id: string }>(answer).id;
  };
  const appOf = async (id: string) => json<Array<{ id: string; status: string; namespace?: string }>>(await onKoala('/api/deployments')).find((entry) => entry.id === id);
  const running = (id: string) => until(`${id} running on the machine`, async () => {
    const found = await appOf(id);
    return found?.status === 'running' ? found : waiting(found ? `it is ${found.status}` : 'it is not listed');
  }, async () => (await gone()) ?? ((await appOf(id))?.status === 'failed' ? `${id} failed to deploy on the machine` : undefined));
  const books = await deployOn('books');
  const booksApp = await running(books);
  assert.equal((await clusterOf())?.status, 'healthy');
  assert.match(await login(machineVm, 'systemctl is-active k3s'), /^active/);
  const pods = await kubectlOnMachine(`get pods -n ${booksApp.namespace} -o jsonpath="{.items[*].status.phase}"`);
  assert.match(pods, /Running/, `the app's pods on the machine are ${pods}`);
  const nodePort = (await kubectlOnMachine('get service -n traefik traefik -o jsonpath="{.spec.ports[?(@.name==\'web\')].nodePort}"')).trim();
  assert.match(nodePort, /^\d+$/, 'the machine\'s cluster has no ingress for the edge to reach');
  const viaMesh = (await sh(instanceVm, `curl -s -o /dev/null -w "%{http_code}" -H "Host: ${booksApp.namespace}.apps.local" http://${machineMeshIp}:${nodePort}/`)).trim();
  assert.ok(Number(viaMesh) > 0 && Number(viaMesh) < 400, `the app answered ${viaMesh} over the mesh`);
  assert.equal(await reaches(instanceVm, machineMeshIp, 6443), true, 'the Koala does not reach the machine\'s cluster over the mesh');
  note(`books runs in ${booksApp.namespace} on ${machineMeshIp}, answering ${viaMesh} through its ingress on :${nodePort}`);

  step('the machine keeps only collectors, sending to the Koala\'s Prometheus, which reads books and alerts when it stops answering');
  const monitoringPods = await kubectlOnMachine('get pods -n monitoring -o name');
  assert.match(monitoringPods, /prom-agent/, `the machine runs no Prometheus agent: ${monitoringPods}`);
  assert.doesNotMatch(monitoringPods, /grafana|alertmanager|pod\/prometheus-/, `the machine runs a monitoring stack of its own: ${monitoringPods}`);
  const health = await until('the Koala reading books from what the machine sends', async () => {
    const view = json<{ app: { state: string; numbers: { probed?: number; up?: number; podsRunning?: number } } }>(await onKoala(`/api/monitoring/apps/${books}`));
    return view.app.numbers.probed && view.app.numbers.up === 1 && view.app.numbers.podsRunning ? view.app : waiting(`state ${view.app.state}, probed ${view.app.numbers.probed ?? 'unmeasured'}, up ${view.app.numbers.up ?? 'unmeasured'}, pods running ${view.app.numbers.podsRunning ?? 'unmeasured'}`);
  }, gone);
  const firingOnMachine = async () => json<{ firing: Array<{ clusterId: string; name: string; about: { kind: string; deploymentId?: string } }> }>(await onKoala('/api/monitoring/alerts')).firing
    .filter((alert) => alert.clusterId === clusterId && alert.about.kind === 'app' && alert.about.deploymentId === books);
  await kubectlOnMachine(`scale deployment --all -n ${booksApp.namespace} --replicas=0`);
  const fired = await until('an alert on the Koala about books, stopped on the machine', async () => {
    const alerts = await firingOnMachine();
    return alerts.length ? alerts : waiting('nothing firing on the machine');
  }, gone);
  await kubectlOnMachine(`scale deployment --all -n ${booksApp.namespace} --replicas=1`);
  await until('the alert about books resolving once it answers again', async () => { const firing = await firingOnMachine(); return firing.length ? waiting(`${firing.length} still firing`) : true; }, gone);
  await running(books);
  note(`books read on the Koala as ${health.state} (${JSON.stringify(health.numbers)}); stopped, ${fired.map((alert) => alert.name).join(', ')} fired for it and resolved once it answered`);

  step('with the machine offline, a deploy waits and Needs attention says so; when it connects again the app deploys');
  await login(machineVm, 'systemctl --user stop koala-machine');
  await until('the Koala seeing the machine offline', async () => {
    const found = json<{ id: string; online: boolean }[]>(await onKoala('/api/mesh/local-agents')).find((entry) => entry.id === machine.id);
    return found?.online === false ? true : waiting(found ? 'it is still online' : 'it is not listed');
  }, gone);
  const notes = await deployOn('notes');
  const attention = await until('Needs attention naming the offline machine', async () => {
    const overview = json<{ attention: Array<{ subject: { id: string }; state: string; reasons: string[] }> }>(await onKoala('/api/monitoring'));
    return overview.attention.find((entry) => entry.subject.id === notes && entry.reasons.some((reason) => reason.includes('offline'))) ?? waiting(`attention names ${overview.attention.map((entry) => `${entry.subject.id}: ${entry.reasons.join('; ')}`).join(' | ').slice(0, 200) || 'nothing'}`);
  }, gone);
  note(`${attention.state}: ${attention.reasons.join('; ')}`);
  await login(machineVm, 'systemctl --user start koala-machine');
  await running(notes);

  step('destroying the apps stops k3s once nothing is left on it');
  for (const id of [books, notes]) {
    const destroyed = await onKoala(`/api/deployments/${id}`, { method: 'DELETE' });
    assert.ok(destroyed.status < 300, destroyed.body);
  }
  await until('both apps gone', async () => { const left = [await appOf(books), await appOf(notes)].filter((app) => app !== undefined); return left.length ? waiting(left.map((app) => `${app.id}: ${app.status}`).join(', ')) : true; }, gone);
  await until('k3s stopped on the machine', async () => { const state = (await login(machineVm, 'systemctl is-active k3s || true')).trim(); return /inactive|failed/.test(state) ? true : waiting(`k3s is ${state}`); }, gone);
  assert.equal((await clusterOf())?.status, 'stopped');
  assert.equal(await reaches(instanceVm, machineMeshIp, 6443), false, 'the machine\'s cluster still answers after it was stopped');
  note('k3s is stopped and the machine\'s cluster shows stopped');

  step('someone else\'s machine on the same mesh reaches neither of the owner\'s, and neither of the owner\'s reaches it');
  await headscale(`users create ${OTHER_USER}`);
  const otherUser = (JSON.parse(await headscale('users list -o json')) as Array<{ id: number; name: string }>).find((user) => user.name === OTHER_USER);
  assert.ok(otherUser, `headscale did not make ${OTHER_USER}`);
  const otherKey = (JSON.parse(await headscale(`preauthkeys create --user ${otherUser.id} --expiration 1h -o json`)) as { key: string }).key;
  const otherVm = await labMachineVm(`mesh-other-${STAMP}`, root, { memoryMB: 2048, diskGB: 10, address: OTHER_LAN, keep });
  await login(otherVm, `curl -fsSL https://tailscale.com/install.sh | sh >/dev/null && sudo tailscale up --login-server=${MESH} --authkey=${otherKey} --accept-dns=false`);
  const otherMeshIp = await meshIp(otherVm);
  note(`the other person's machine is ${otherMeshIp}`);
  const matrix: Array<[string, DisposableVm, string, number, boolean]> = [
    ['the owner\'s machine → the owner\'s machine gateway', machineVm, instanceMeshIp, GATEWAY_PORT, true],
    ['the owner\'s machine → the owner\'s Temporal itself', machineVm, instanceMeshIp, 7233, false],
    ['someone else → the owner\'s machine gateway', otherVm, instanceMeshIp, GATEWAY_PORT, false],
    ['someone else → the owner\'s Temporal', otherVm, instanceMeshIp, 7233, false],
    ['someone else → the owner\'s Koala', otherVm, instanceMeshIp, 22, false],
    ['someone else → the owner\'s machine', otherVm, machineMeshIp, 22, false],
    ['the owner\'s machine → someone else', machineVm, otherMeshIp, 22, false],
    ['someone else → the owner\'s machine\'s cluster', otherVm, machineMeshIp, 6443, false],
  ];
  for (const [what, from, address, port, wanted] of matrix) {
    const got = await reaches(from, address, port);
    note(`${got === wanted ? '✓' : '✗'} ${what}: ${got ? 'reached' : 'blocked'}`);
    assert.equal(got, wanted, `${what} was ${got ? 'reached' : 'blocked'}`);
  }

  step('removing the machine on the Koala takes it off the mesh through root, stops its agent, uninstalls its k3s and deletes its token, project and cluster');
  const projectsBefore = json<{ id: string; executionTarget?: { deviceId?: string } }[]>(await onKoala('/api/projects'));
  assert.ok(projectsBefore.some((project) => project.executionTarget?.deviceId === machine.id), 'the machine was added without a project');
  const removed = await onKoala(`/api/mesh/local-agents/${machine.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200, removed.body);
  await until('the machine\'s node leaving the mesh', async () => {
    const nodes = JSON.parse(await headscale('nodes list -o json')) as Array<{ ip_addresses?: string[] }>;
    return nodes.some((entry) => entry.ip_addresses?.includes(machineMeshIp)) ? waiting(`headscale still lists ${machineMeshIp}`) : true;
  }, gone);
  const stopped = await until('the machine\'s agent stopping', async () => {
    const state = (await login(machineVm, 'systemctl --user is-active koala-machine; test -e ~/.config/koala/machine.json && echo token-kept || echo token-gone; test -e ~/.config/systemd/user/koala-machine.service && echo unit-kept || echo unit-gone')).trim();
    return /^(inactive|failed|unknown)/.test(state) ? state : waiting(state.split('\n').join(', '));
  }, gone);
  assert.match(stopped, /token-gone/, stopped);
  assert.match(stopped, /unit-gone/, stopped);
  const projectsAfter = json<{ id: string; executionTarget?: { deviceId?: string } }[]>(await onKoala('/api/projects'));
  assert.ok(!projectsAfter.some((project) => project.executionTarget?.deviceId === machine.id), 'the machine\'s project is still there');
  const k3sLeft = (await login(machineVm, 'for f in /usr/local/bin/k3s /etc/sudoers.d/koala-k3s /etc/koala/machine-k3s /etc/systemd/system/k3s.service.d/koala-firewall.conf; do sudo test -e $f && echo $f; done; true')).trim();
  assert.equal(k3sLeft, '', `the machine kept ${k3sLeft}`);
  assert.equal(await clusterOf(), undefined, 'the Koala still lists the removed machine\'s cluster');
  await until('the Koala dropping the removed machine from the mesh, so it no longer reaches the machine gateway', async () => ((await reaches(machineVm, instanceMeshIp, GATEWAY_PORT)) ? waiting(`the machine still reaches ${instanceMeshIp}:${GATEWAY_PORT}`) : true), gone);
  note(`${machineMeshIp} is off the mesh, its agent ${stopped.split('\n').join(', ')}, its project gone`);

  console.log('\nmesh live — PASS');
}

async function whatWasThere(): Promise<void> {
  const [, instanceVm, machineVm] = vms;
  const looks: Array<[DisposableVm | undefined, string, string]> = [
    [instanceVm, 'the Koala\'s pods', 'sudo k3s kubectl get pods -A -o wide'],
    [instanceVm, 'the Koala\'s backend', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-backend --tail=150'],
    [instanceVm, 'the Koala\'s cluster worker', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-worker-cluster --tail=150'],
    [instanceVm, 'the Koala\'s engine worker', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-worker-engine --tail=80'],
    [machineVm, 'the machine\'s agent', 'journalctl --user -u koala-machine --no-pager -n 150'],
    [machineVm, 'the machine\'s k3s', 'systemctl status k3s --no-pager -n 40; sudo k3s kubectl get pods -A 2>&1 | head -40'],
    [machineVm, 'what the machine\'s cluster did', 'sudo k3s kubectl get deploy,rs,quota,limitrange -A 2>&1 | grep -v kube-system | head -40; sudo k3s kubectl get events -A --sort-by=.lastTimestamp 2>&1 | grep -v Normal | tail -40'],
  ];
  for (const [vm, what, command] of looks) {
    if (!vm) continue;
    const seen = await inVm(vm, `bash -lc ${JSON.stringify(`${command} 2>&1 || true`)}`);
    console.error(`\n── ${what} ──\n${seen.out}`);
  }
}

async function teardown(): Promise<void> {
  for (const vm of vms) await vm.destroy().catch(() => undefined);
  await mirror?.close();
  if (work) rmSync(work, { recursive: true, force: true });
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    console.error(`\n${signal}: tearing down`);
    void teardown().finally(() => process.exit(130));
  });
}

main()
  .then(async () => { await teardown(); process.exit(0); })
  .catch(async (err) => {
    console.error(err);
    await whatWasThere().catch((reason: Error) => console.error(`  what the VMs said could not be read: ${reason.message}`));
    if (process.argv.includes('--keep')) {
      for (const vm of vms) console.error(`kept: ssh -i ${vm.privateKeyPath} -p ${vm.port} ${vm.username}@${vm.host}`);
      return;
    }
    await teardown();
    process.exit(1);
  });
