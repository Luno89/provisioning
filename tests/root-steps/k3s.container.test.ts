import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { rolloutOfOne, runSteps, type CommandRunner, type CrashTries } from '@koala/provision';
import { memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { SELINUX_DENIALS } from '../lib/release-lab.js';
import { inStepVm, rebootStepVm, runStep, stepVm, stepVmCommands, STEP_REPO } from '../lib/root-steps.js';
import { rootK3sIn, rootK3sStep } from '../../apps/backend/src/scripts/root-k3s.js';
import { answeringIn, nodePortsOf, probeCommand } from '../lib/node-ports.js';
import { Hopeless, until, waiting } from '../lib/until.js';
import { k3sMirror, type K3sMirror } from '../lib/k3s-mirror.js';
import { keptCharts, type KeptCharts } from '../../apps/backend/src/infrastructure/testing/kept-charts.js';
import { PROMTAIL_VALUES } from '../../packages/cdktf-infra/lib/logging-values.js';
import { COLLECTOR_NAME, COLLECTOR_VALUES } from '../../packages/cdktf-infra/constructs/telemetry-values.js';

const DATA = '/var/lib/rancher/k3s-provisioning-lunorica';

const quiet = { line: () => undefined };

const rootK3sOnVm = (commands: CommandRunner) => rootK3sStep(rootK3sIn(STEP_REPO), (root) => async (args) => (await commands.run({ command: `${STEP_REPO}/bin/kubectl`, args: ['--kubeconfig', root.kubeconfig, ...args] }, quiet)).stdout);

let k3s: K3sMirror;
let charts: KeptCharts;

async function chartInVm(vm: DisposableVm, name: string): Promise<string> {
  const path = `/tmp/${name}.tgz`;
  const put = await inStepVm(vm, `cat > ${path}`, readFileSync(await charts.file(name)));
  if (put.code !== 0) throw new Error(`the chart ${name} could not be put on ${vm.state.name}: ${put.out}`);
  return path;
}

async function setUpThenStarted(vm: DisposableVm): Promise<CommandRunner> {
  const ran = await runStep(vm, 'scripts/root-node/k3s.sh', { K3S_MIRROR: k3s.url });
  expect(ran.code, ran.out).toBe(0);
  expect((await inStepVm(vm, 'systemctl is-active k3s-provisioning-lunorica')).out.trim()).toBe('inactive');
  const commands = stepVmCommands(vm);
  const reporter = memoryReporter();
  await runSteps([rootK3sOnVm(commands)], { commands }, reporter);
  expect(reporter.reported.at(-1)).toEqual({ kind: 'done', id: 'k3s' });
  return commands;
}

describe('root\'s k3s on AlmaLinux', () => {
  let vm: DisposableVm;
  beforeAll(async () => {
    k3s = await k3sMirror();
    charts = await keptCharts();
    vm = await stepVm('step-k3s', { reboots: true, pullsImages: true });
    const firewall = await runStep(vm, 'scripts/root-node/firewall.sh');
    if (firewall.code !== 0) throw new Error(`root's firewall, which the install sets up before k3s, did not apply:\n${firewall.out}`);
  });
  afterAll(async () => {
    await vm?.destroy();
    await charts?.close();
    await k3s?.close();
  });

  it('is set up by k3s.sh and started only by root\'s k3s step, through cluster.sh, ready once the description\'s check answers', async () => {
    const commands = await setUpThenStarted(vm);
    expect((await inStepVm(vm, 'systemctl is-active k3s-provisioning-lunorica')).out.trim()).toBe('active');
    const again = memoryReporter();
    await runSteps([rootK3sOnVm(commands)], { commands }, again);
    expect(again.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
  });

  it('runs with its data in its own folder, confines its pods with SELinux, and is denied nothing', async () => {
    const runtime = await inStepVm(vm, `sudo /usr/local/bin/k3s --data-dir ${DATA} crictl info`);
    expect(runtime.out).toMatch(/"enableSelinux": true/);
    expect((await inStepVm(vm, `sudo ls -Zd ${DATA}`)).out).toMatch(/container_var_lib_t/);
    expect((await inStepVm(vm, SELINUX_DENIALS)).out).toMatch(/<no matches>/);
  });

  it('starts again with root, which runs its monitoring on it, unlike a person\'s machine, whose k3s starts only when Koala has work there', async () => {
    expect((await inStepVm(vm, 'systemctl is-enabled k3s-provisioning-lunorica')).out.trim()).toBe('enabled');
  });

  it('changes nothing and keeps k3s running when run again, as an update runs it', async () => {
    const before = (await inStepVm(vm, 'systemctl show -p MainPID --value k3s-provisioning-lunorica')).out.trim();
    const ran = await runStep(vm, 'scripts/root-node/k3s.sh');
    expect(ran.code, ran.out).toBe(0);
    expect((await inStepVm(vm, 'systemctl show -p MainPID --value k3s-provisioning-lunorica')).out.trim()).toBe(before);
  });

  it('is stopped by k3s.sh when a setting it reads changed, and started again by root\'s k3s step, done once its node and DNS report Ready since that start, though its pods kept running', async () => {
    const before = (await inStepVm(vm, 'systemctl show -p MainPID --value k3s-provisioning-lunorica')).out.trim();
    const dns = async () => (await inStepVm(vm, `sudo /usr/local/bin/k3s --data-dir ${DATA} crictl ps --name coredns -q`)).out.trim();
    const dnsBefore = await dns();
    expect(dnsBefore).not.toBe('');
    await inStepVm(vm, 'sudo rm /etc/rancher/k3s/config.yaml.d/koala-node-ports.yaml');
    await setUpThenStarted(vm);
    expect((await inStepVm(vm, 'systemctl show -p MainPID --value k3s-provisioning-lunorica')).out.trim()).not.toBe(before);
    expect(await dns()).toBe(dnsBefore);
  });

  it('lets root\'s log collector, the one pod SELinux leaves unconfined, read every pod\'s log and keep its place', async () => {
    const chart = await chartInVm(vm, 'promtail');
    const values = Buffer.from(JSON.stringify(PROMTAIL_VALUES)).toString('base64');
    const kube = `sudo env KUBECONFIG=${DATA}/kubeconfig.yaml ${STEP_REPO}/bin/kubectl -n monitoring`;
    const installed = await inStepVm(vm, [
      `echo ${values} | base64 -d > /tmp/promtail-values.json`,
      `sudo env KUBECONFIG=${DATA}/kubeconfig.yaml ${STEP_REPO}/bin/helm upgrade --install promtail ${chart} -n monitoring --create-namespace -f /tmp/promtail-values.json --set 'config.clients[0].url=http://127.0.0.1:3100/loki/api/v1/push'`,
      `${kube} wait --for=jsonpath='{.status.currentNumberScheduled}'=1 ds/promtail --timeout=-1s`,
      `${kube} wait --for=jsonpath='{.status.containerStatuses[0].started}'=true pod -l app.kubernetes.io/name=promtail --timeout=-1s`,
    ].join(' && '));
    expect(installed.code, installed.out).toBe(0);
    const logs = (await inStepVm(vm, `${kube} logs -f ds/promtail | grep -m1 -E 'tail routine: started|Unable to find any logs|permission denied'`)).out;
    expect(logs).toMatch(/tail routine: started/);
    const first = await inStepVm(vm, 'sudo bash -s', Buffer.from([
      'set -m',
      `${kube} logs -f ds/promtail 2>&1 | grep -m1 'permission denied' & denied=$(ps -o pgid= -p $! | tr -d ' ')`,
      "tail -F -n +1 /run/promtail/positions.yaml 2>/dev/null | grep -m1 '^positions:' & kept=$(ps -o pgid= -p $! | tr -d ' ')",
      'wait -n',
      'kill -- "-$denied" "-$kept" 2>/dev/null',
      'exit 0',
    ].join('\n')));
    expect(first.out).toMatch(/^positions:/m);
    expect(first.out).not.toMatch(/permission denied/);
  });

  it('runs the collector Koala reports to as Koala sets it up, and SELinux denies it nothing', async () => {
    const chart = await chartInVm(vm, 'opentelemetry-collector');
    const kube = `sudo env KUBECONFIG=${DATA}/kubeconfig.yaml`;
    const installed = await inStepVm(vm, [
      'cat > /tmp/collector-values.json',
      `${kube} ${STEP_REPO}/bin/helm upgrade --install ${COLLECTOR_NAME} ${chart} -n monitoring --create-namespace -f /tmp/collector-values.json`,
    ].join(' && '), Buffer.from(JSON.stringify(COLLECTOR_VALUES)));
    expect(installed.code, installed.out).toBe(0);
    const crashes: CrashTries = {};
    expect(await until('the collector running', async () => {
      const listed = await inStepVm(vm, `${kube} ${STEP_REPO}/bin/kubectl -n monitoring get deployments,replicasets,pods -o json`);
      if (listed.code !== 0) return waiting(`root's cluster does not say: ${listed.out.trim()}`);
      const rollout = rolloutOfOne(JSON.parse(listed.out), `deployment/${COLLECTOR_NAME}`, crashes);
      if (rollout.state === 'hopeless') throw new Hopeless(rollout.reason);
      return rollout.state === 'done' ? true : waiting(String(rollout.waiting));
    }, () => vm.gone())).toBe(true);
    expect((await inStepVm(vm, SELINUX_DENIALS)).out).toMatch(/<no matches>/);
  });

  it('answers on its node ports on root\'s loopback again after root reboots, its cluster started with root', async () => {
    const kube = `sudo env KUBECONFIG=${DATA}/kubeconfig.yaml ${STEP_REPO}/bin/kubectl -n monitoring`;
    const service = Buffer.from(JSON.stringify({
      apiVersion: 'v1', kind: 'Service', metadata: { name: 'reboot-probe', namespace: 'monitoring' },
      spec: { type: 'NodePort', selector: { 'app.kubernetes.io/name': 'promtail' }, ports: [{ port: 3101, targetPort: 3101 }] },
    }));
    const exposed = await inStepVm(vm, `${kube} apply -f -`, service);
    expect(exposed.code, exposed.out).toBe(0);
    const ports = nodePortsOf({ items: [JSON.parse((await inStepVm(vm, `${kube} get svc reboot-probe -o json`)).out)] }).map((entry) => entry.port);
    expect(ports).toHaveLength(1);
    const k3sDown = async () => {
      const state = (await inStepVm(vm, 'systemctl is-active k3s-provisioning-lunorica')).out.trim();
      return state === 'active' || state === 'activating' ? vm.gone() : `root's k3s is ${state}, so nothing will answer on its node ports`;
    };
    const answering = () => until('the probe\'s node port answering on root\'s loopback', async () => {
      const open = answeringIn((await inStepVm(vm, probeCommand('127.0.0.1', ports))).out);
      return open.length > 0 ? open : waiting(`root's pods: ${(await inStepVm(vm, `${kube} get pods --no-headers`)).out.trim()}`);
    }, k3sDown);
    expect(await answering()).toEqual(ports);
    expect(await rebootStepVm(vm)).toMatch(/^(running|degraded)$/);
    expect((await inStepVm(vm, 'systemctl is-active k3s-provisioning-lunorica')).out.trim(), 'root\'s k3s did not start again with root').toBe('active');
    expect(await answering()).toEqual(ports);
  });

  it('says why and ends, never waiting on, when k3s cannot start', async () => {
    await inStepVm(vm, 'sudo systemctl stop k3s-provisioning-lunorica && printf "cluster-cidr: not-a-cidr\\n" | sudo tee /etc/rancher/k3s/config.yaml.d/zz-broken.yaml >/dev/null');
    const ran = await runStep(vm, 'scripts/cluster.sh', {}, ['create', 'provisioning-lunorica']);
    expect(ran.code).not.toBe(0);
    expect(ran.out).toMatch(/journalctl -u k3s-provisioning-lunorica|did not start/);
    const failure = await stepFailureOf(runSteps([rootK3sOnVm(stepVmCommands(vm))], { commands: stepVmCommands(vm) }, memoryReporter()));
    expect(failure.stepId).toBe('k3s');
    expect(failure.why).toMatch(/cluster\.sh create provisioning-lunorica exited with 1/);
  });
});
