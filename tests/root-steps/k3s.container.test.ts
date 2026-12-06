import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DisposableVm } from '../lib/disposable-vm.js';
import { inStepVm, runStep, stepVm, STEP_REPO } from '../lib/root-steps.js';
import { PROMTAIL_VALUES } from '../../packages/cdktf-infra/lib/logging-values.js';

const DATA = '/var/lib/rancher/k3s-provisioning-lunorica';

describe('root\'s k3s on AlmaLinux', () => {
  let vm: DisposableVm;
  beforeAll(async () => {
    vm = await stepVm('step-k3s');
    const firewall = await runStep(vm, 'scripts/root-node/firewall.sh');
    if (firewall.code !== 0) throw new Error(`root's firewall, which the install sets up before k3s, did not apply:\n${firewall.out}`);
  });
  afterAll(async () => { await vm?.destroy(); });

  it('runs with its data in its own folder, confines its pods with SELinux, and is denied nothing', async () => {
    const ran = await runStep(vm, 'scripts/root-node/k3s.sh');
    expect(ran.code, ran.out).toBe(0);
    const runtime = await inStepVm(vm, `sudo /usr/local/bin/k3s --data-dir ${DATA} crictl info`);
    expect(runtime.out).toMatch(/"enableSelinux": true/);
    expect((await inStepVm(vm, `sudo ls -Zd ${DATA}`)).out).toMatch(/container_var_lib_t/);
    expect((await inStepVm(vm, 'sudo ausearch -m AVC,USER_AVC,SELINUX_ERR -ts boot')).out).toMatch(/<no matches>/);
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

  it('lets root\'s log collector, the one pod SELinux leaves unconfined, read every pod\'s log and keep its place', async () => {
    const values = Buffer.from(JSON.stringify(PROMTAIL_VALUES)).toString('base64');
    const kube = `sudo env KUBECONFIG=${DATA}/kubeconfig.yaml ${STEP_REPO}/bin/kubectl -n monitoring`;
    const installed = await inStepVm(vm, [
      `echo ${values} | base64 -d > /tmp/promtail-values.json`,
      `sudo env KUBECONFIG=${DATA}/kubeconfig.yaml ${STEP_REPO}/bin/helm upgrade --install promtail promtail --repo https://grafana.github.io/helm-charts --version 6.17.1 -n monitoring --create-namespace -f /tmp/promtail-values.json --set 'config.clients[0].url=http://127.0.0.1:3100/loki/api/v1/push'`,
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

  it('says why and ends, never waiting on, when k3s cannot start', async () => {
    await inStepVm(vm, 'sudo systemctl stop k3s-provisioning-lunorica && printf "cluster-cidr: not-a-cidr\\n" | sudo tee /etc/rancher/k3s/config.yaml.d/zz-broken.yaml >/dev/null');
    const ran = await runStep(vm, 'scripts/cluster.sh', {}, ['create', 'provisioning-lunorica']);
    expect(ran.code).not.toBe(0);
    expect(ran.out).toMatch(/journalctl -u k3s-provisioning-lunorica|did not start/);
  });
});
