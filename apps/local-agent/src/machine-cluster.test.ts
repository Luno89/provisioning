import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { MACHINE_CLUSTER_ABSENT, MACHINE_CLUSTER_KEPT, MACHINE_OFF_MESH } from '@koala/engine-core';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectReadyOnlySinceStart } from '@koala/provision/testing/ready-since';
import { K3S_BINARY, K3S_KILLALL, K3S_KUBECONFIG, K3S_MARKER, K3S_UNINSTALL, METRICS_CLIENT_MISSING, clusterOnConnect, machineClusterOp, metricsClientInto, stoppableHost, clusterState, kubeconfigOnMesh, machineChartCluster, readySince, runMachineCluster, startIfWanted, uninstallMachineCluster, type MachineHost } from './machine-cluster.js';

const START = Date.parse('2026-11-05T10:00:00Z');
const KUBECONFIG = 'apiVersion: v1\nclusters:\n- cluster:\n    server: https://127.0.0.1:6443\n';
const at = (ms: number) => new Date(ms).toISOString();

const METRICS_CLIENT = '/home/bo/.config/koala/metrics-client.json';

function host(opts: { installed?: boolean; active?: string; meshIp?: string | undefined; addressLater?: boolean; tailscale?: string; readyAt?: number[]; failsAfter?: number; wanted?: boolean; koala?: boolean; metricsClient?: boolean; tailscaled?: string; silent?: boolean; paced?: boolean } = {}) {
  const machine = mock<MachineHost>();
  machine.metricsClient.mockResolvedValue(opts.metricsClient === false ? undefined : METRICS_CLIENT);
  const calls: string[] = [];
  const readyAt = [...(opts.readyAt ?? [START + 5000])];
  let state = opts.active ?? 'inactive';
  let sub = state === 'active' ? 'running' : 'dead';
  let asked = 0;
  const journals: Array<{ args: string[]; say(line: string): void; end(code: number, stderr: string): void }> = [];
  machine.exists.mockImplementation(async (path) => (opts.installed ?? true) && [K3S_MARKER, K3S_UNINSTALL].includes(path));
  machine.read.mockImplementation(async (path) => { if (path !== K3S_KUBECONFIG) throw new Error(path); return KUBECONFIG; });
  const meshIp = 'meshIp' in opts ? opts.meshIp : '100.64.0.7';
  machine.meshIp.mockResolvedValue(meshIp);
  machine.tailscaleSocket = join(mkdtempSync(join(tmpdir(), 'koala-tailscaled-')), 'tailscaled.sock');
  writeFileSync(machine.tailscaleSocket, '');
  const notice = (said: object): string => `${JSON.stringify(said, null, '\t')}\n`;
  machine.follow.mockImplementation(async (file, args, heard) => {
    if (file === 'sudo' && args.includes('journalctl')) {
      let ended: (end: { code: number; stderr: string }) => void = () => undefined;
      const promised = new Promise<{ code: number; stderr: string }>((resolve) => { ended = resolve; });
      journals.push({ args: [file, ...args], say: (line) => heard(`${line}\n`), end: (code, stderr) => ended({ code, stderr }) });
      return { stop: () => ended({ code: 143, stderr: '' }), ended: promised };
    }
    if (file !== 'tailscale' || args.slice(0, 2).join(' ') !== 'debug watch-ipn') throw new Error(`${file} ${args.join(' ')} is not followed here`);
    if (opts.silent) return { stop: () => undefined, ended: Promise.resolve({ code: 1, stderr: 'failed to connect to local tailscaled; it doesn\'t appear to be running\n' }) };
    const addresses = meshIp && !opts.addressLater ? [meshIp] : null;
    const backend = opts.tailscale ?? 'Running';
    heard(notice({ State: ['NoState', 'InUseOtherUser', 'NeedsLogin', 'NeedsMachineAuth', 'Stopped', 'Starting', 'Running'].indexOf(backend), InitialStatus: { BackendState: backend, Self: { TailscaleIPs: addresses } } }));
    if (opts.addressLater && meshIp) {
      void Promise.resolve().then(() => {
        heard(notice({ SelfChange: { Addresses: [`${meshIp}/32`], Online: true } }));
        heard(notice({ State: 6 }));
      });
    }
    let stop = (): void => undefined;
    const ended = new Promise<{ code: number; stderr: string }>((resolve) => { stop = () => resolve({ code: 137, stderr: '' }); });
    return { stop, ended };
  });
  machine.now.mockReturnValue(START);
  const paces: Array<() => void> = [];
  if (opts.paced) machine.pause.mockImplementation(() => new Promise<void>((resolve) => { paces.push(resolve); }));
  else machine.pause.mockResolvedValue(undefined);
  let wanted = opts.wanted ?? false;
  machine.wanted.mockImplementation(async (running) => { wanted = running; calls.push(`wanted ${running}`); });
  machine.isWanted.mockImplementation(async () => wanted);
  machine.holdsKoala.mockResolvedValue(opts.koala ?? false);
  machine.run.mockImplementation(async (file, args) => {
    if (file === 'systemctl' && args.join(' ') === 'show tailscaled --property=ActiveState,UnitFileState --value') return `${opts.tailscaled ?? 'active\nenabled'}\n`;
    calls.push([file, ...args].join(' '));
    if (file === 'systemctl' && args.join(' ') === 'show k3s --property=ActiveState,SubState --value') return `${state}\n${sub}\n`;
    if (file === 'systemctl' && args[0] === 'show') return `${state}\n`;
    if (file === 'systemctl' && args[0] === 'status') return 'k3s.service - failed: no space left';
    if (file === 'sudo' && args.includes('start')) { state = 'active'; sub = 'running'; return ''; }
    if (file === 'sudo' && args.includes('stop')) { state = 'inactive'; sub = 'dead'; return ''; }
    if (file === K3S_BINARY) {
      asked += 1;
      if (opts.failsAfter !== undefined && asked > opts.failsAfter) state = 'failed';
      const when = readyAt.length > 1 ? readyAt.shift()! : readyAt[0]!;
      return `True ${at(when)}`;
    }
    return '';
  });
  const systemd = (message: string): string => JSON.stringify({ SYSLOG_IDENTIFIER: 'systemd', _PID: '1', MESSAGE: message });
  const unit = (active: string, now: string, message: string): void => {
    state = active;
    sub = now;
    for (const journal of journals) journal.say(systemd(message));
  };
  const k3s = {
    journals: () => journals.map((journal) => journal.args),
    opened: async (): Promise<void> => {
      while (journals.length === 0 || paces.length === 0) await new Promise((resolve) => { setImmediate(resolve); });
    },
    fails: () => unit('failed', 'failed', 'k3s.service: Failed with result \'exit-code\'.'),
    stops: () => unit('inactive', 'dead', 'Stopped k3s.service - Lightweight Kubernetes.'),
    restarts: () => unit('activating', 'auto-restart', 'k3s.service: Scheduled restart job, restart counter is at 1.'),
    runs: () => unit('active', 'running', 'Started k3s.service - Lightweight Kubernetes.'),
    refused: () => journals[0]!.end(1, 'sudo: a password is required\n'),
    prints: (line: string) => { for (const journal of journals) journal.say(line); },
    lookAgain: () => paces.shift()?.(),
    looks: () => asked,
  };
  return { machine, calls, k3s };
}

const startingK3s = async (readyAt: number[] = [START - 60_000]) => {
  const made = host({ paced: true, readyAt });
  let over = false;
  const starting = runMachineCluster(made.machine, { kind: 'start' });
  void starting.then(() => { over = true; }, () => { over = true; });
  await made.k3s.opened();
  return { ...made, starting, over: () => over };
};

describe('a machine\'s own cluster', () => {
  it('starts k3s through its sudo rule and answers with a kubeconfig on its mesh address once node and DNS are ready since this start', async () => {
    const { machine, calls } = host({ readyAt: [START - 60_000, START - 60_000, START + 4000] });
    const result = await runMachineCluster(machine, { kind: 'start' });
    expect(result).toEqual({ state: 'running', meshIp: '100.64.0.7', kubeconfig: KUBECONFIG.replace('127.0.0.1', '100.64.0.7') });
    expect(calls).toContain('sudo -n systemctl start k3s');
    expect(machine.pause).toHaveBeenCalled();
  });

  it('takes a cluster already running as it is, without starting it again', async () => {
    const { machine, calls } = host({ active: 'active', readyAt: [START - 3_600_000] });
    expect(await runMachineCluster(machine, { kind: 'start' })).toMatchObject({ state: 'running' });
    expect(calls.some((call) => call.includes('systemctl start'))).toBe(false);
  });

  it('puts its Prometheus\'s client at root into k3s as the Secret monitoring reads, each time it starts k3s or finds it running, and starts nothing without one', async () => {
    const apply = `${K3S_BINARY} kubectl --kubeconfig ${K3S_KUBECONFIG} apply -f ${METRICS_CLIENT}`;
    const started = host();
    expect(await machineClusterOp(started.machine, { kind: 'start' })).toMatchObject({ state: 'running' });
    expect(started.calls.indexOf(apply)).toBeGreaterThan(started.calls.indexOf('sudo -n systemctl start k3s'));
    const running = host({ active: 'active', readyAt: [START - 3_600_000] });
    await machineClusterOp(running.machine, { kind: 'start' });
    expect(running.calls).toContain(apply);
    const without = host({ metricsClient: false });
    await expect(machineClusterOp(without.machine, { kind: 'start' })).rejects.toThrow(METRICS_CLIENT_MISSING);
    expect(without.calls.some((call) => call.includes('systemctl start') || call.includes('wanted true'))).toBe(false);
    const stopping = host({ active: 'active', metricsClient: false });
    expect(await machineClusterOp(stopping.machine, { kind: 'stop' })).toEqual({ state: 'stopped' });
    await expect(machineClusterOp(host({ installed: false }).machine, { kind: 'start' })).rejects.toThrow(MACHINE_CLUSTER_ABSENT);
  });

  it('puts a client root just replaced into a running k3s at once, and leaves a stopped one for its next start', async () => {
    const apply = `${K3S_BINARY} kubectl --kubeconfig ${K3S_KUBECONFIG} apply -f ${METRICS_CLIENT}`;
    const running = host({ active: 'active' });
    await metricsClientInto(running.machine);
    expect(running.calls).toContain(apply);
    const stopped = host();
    await metricsClientInto(stopped.machine);
    expect(stopped.calls).not.toContain(apply);
  });

  it('stops k3s and every container it left, and says a machine without k3s has none', async () => {
    const { machine, calls } = host({ active: 'active' });
    expect(await runMachineCluster(machine, { kind: 'stop' })).toEqual({ state: 'stopped' });
    expect(calls).toEqual(['sudo -n systemctl stop k3s', `sudo -n ${K3S_KILLALL}`, 'wanted false']);
    expect(await runMachineCluster(host({ installed: false }).machine, { kind: 'stop' })).toEqual({ state: 'absent' });
  });

  it('keeps its cluster when asked to stop while Koala is on it, saying why, and starts or stops nothing', async () => {
    for (const active of ['active', 'inactive']) {
      const { machine, calls } = host({ active, koala: true, readyAt: [START - 3_600_000] });
      expect(await machineClusterOp(machine, { kind: 'stop' })).toEqual({ state: 'kept', why: MACHINE_CLUSTER_KEPT });
      expect(calls).toEqual([]);
    }
  });

  it('refuses to start without k3s or off the mesh, and fails with k3s\'s own words when its unit fails while starting', async () => {
    await expect(runMachineCluster(host({ installed: false }).machine, { kind: 'start' })).rejects.toThrow(MACHINE_CLUSTER_ABSENT);
    await expect(runMachineCluster(host({ meshIp: undefined }).machine, { kind: 'start' })).rejects.toThrow(MACHINE_OFF_MESH);
    await expect(runMachineCluster(host({ readyAt: [START - 60_000], failsAfter: 2 }).machine, { kind: 'start' })).rejects.toThrow(/no space left/);
  });

  it('hears k3s\'s unit fail from its journal, read through the one entry the join\'s sudo rule gives it, and ends saying why without waiting for its next look', async () => {
    const { k3s, starting } = await startingK3s();
    expect(k3s.journals()).toEqual([['sudo', '-n', 'journalctl', '--unit', 'k3s', '--follow', '--lines', '1', '--output', 'json', '--no-pager']]);
    k3s.fails();
    await expect(starting).rejects.toThrow(/k3s stopped while it started on this machine:\nk3s.service - failed: no space left/);
  });

  it('notes in the agent\'s own log, once, a line k3s\'s journal printed that is not a journal entry, and goes on starting', async () => {
    const { machine, k3s, starting } = await startingK3s();
    k3s.prints('-- No entries --');
    k3s.prints('-- No entries --');
    k3s.fails();
    await expect(starting).rejects.toThrow(/k3s stopped while it started on this machine/);
    expect(machine.log.mock.calls.map(([line]) => line)).toEqual([expect.stringMatching(/^the journal of k3s printed a line that is not a journal entry \(.+\), which is skipped, as are any more like it: -- No entries --$/)]);
  });

  it('ends saying k3s stopped when its unit goes inactive while it starts, which nothing restarts', async () => {
    const { k3s, starting } = await startingK3s();
    k3s.stops();
    await expect(starting).rejects.toThrow(/k3s stopped while it started on this machine/);
  });

  it('keeps waiting while systemd restarts k3s after it exited, leaving crash loops to the judge of workloads', async () => {
    const { k3s, calls, starting, over } = await startingK3s([START - 60_000, START - 60_000, START + 4000]);
    k3s.restarts();
    const asked = calls.length;
    k3s.lookAgain();
    while (!calls.slice(asked).includes('systemctl show k3s --property=ActiveState,SubState --value')) await new Promise((resolve) => { setImmediate(resolve); });
    await k3s.opened();
    expect(over()).toBe(false);
    k3s.runs();
    while (!over()) {
      k3s.lookAgain();
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    expect(await starting).toMatchObject({ state: 'running' });
  });

  it('ends saying to run the command from My Machines again when the sudo rule does not let it read k3s\'s journal', async () => {
    const { k3s, starting } = await startingK3s();
    k3s.refused();
    await expect(starting).rejects.toThrow('this machine\'s sudo rule does not let Koala read the journal of k3s yet, so the end of its unit cannot be heard: run the command from My Machines again (sudo: a password is required)');
  });

  it('takes a k3s Koala did not install as none of its own, and never starts or stops it', async () => {
    const { machine, calls } = host();
    machine.exists.mockImplementation(async (path) => path === K3S_BINARY);
    expect(await clusterState(machine)).toBe('absent');
    expect(await runMachineCluster(machine, { kind: 'stop' })).toEqual({ state: 'absent' });
    await expect(runMachineCluster(machine, { kind: 'start' })).rejects.toThrow(MACHINE_CLUSTER_ABSENT);
    expect(calls).toEqual([]);
  });

  it('reads its state, and uninstalls k3s when the machine is removed', async () => {
    expect(await clusterState(host({ installed: false }).machine)).toBe('absent');
    expect(await clusterState(host({ active: 'active' }).machine)).toBe('running');
    expect(await clusterState(host().machine)).toBe('stopped');
    const { machine, calls } = host();
    const said: string[] = [];
    await uninstallMachineCluster(machine, (line) => said.push(line));
    expect(calls).toEqual(['wanted false', `sudo -n ${K3S_UNINSTALL}`]);
    expect(said[0]).toMatch(/removed/);
  });

  it('remembers it should run, so a machine that restarted starts it again for the apps on it, and one stopped on purpose stays stopped', async () => {
    const started = host();
    await runMachineCluster(started.machine, { kind: 'start' });
    expect(started.calls.indexOf('wanted true')).toBeLessThan(started.calls.indexOf('sudo -n systemctl start k3s'));
    const rebooted = host({ wanted: true });
    const said: string[] = [];
    await startIfWanted(rebooted.machine, (line) => said.push(line));
    expect(rebooted.calls).toContain('sudo -n systemctl start k3s');
    expect(said).toHaveLength(2);
    const quiet = host({ wanted: false });
    await startIfWanted(quiet.machine, () => undefined);
    expect(quiet.calls.some((call) => call.includes('start k3s'))).toBe(false);
    const running = host({ wanted: true, active: 'active' });
    await startIfWanted(running.machine, () => undefined);
    expect(running.calls.some((call) => call.includes('start k3s'))).toBe(false);
  });

  it('after a restart, waits for the machine to be back on the private network before starting the cluster the apps on it need, rather than giving up because Tailscale came up after the agent', async () => {
    const rebooted = host({ wanted: true, addressLater: true, tailscale: 'Starting' });
    const said: string[] = [];
    await startIfWanted(rebooted.machine, (line) => said.push(line));
    expect(rebooted.calls).toContain('sudo -n systemctl start k3s');
    expect(said.at(-1)).toBe('this machine\'s cluster is running again');
  });

  it('on connecting, starts a cluster that should run and says how it stands, and still says how it stands when starting it failed', async () => {
    const rebooted = host({ wanted: true });
    expect(await clusterOnConnect(rebooted.machine, () => undefined)).toBe('running');
    const signedOut = host({ wanted: true, meshIp: undefined, tailscale: 'NeedsLogin' });
    const said: string[] = [];
    expect(await clusterOnConnect(signedOut.machine, (line) => said.push(line))).toBe('stopped');
    expect(said.at(-1)).toBe(`this machine's cluster could not start again: ${MACHINE_OFF_MESH}: Tailscale is NeedsLogin, so it will not join by itself; run the command from My Machines again`);
    expect(await clusterOnConnect(host({ installed: false }).machine, () => undefined)).toBe('absent');
    const tailscaledDown = host({ wanted: true, silent: true, tailscaled: 'failed\nenabled' });
    expect(await clusterOnConnect(tailscaledDown.machine, (line) => said.push(line))).toBe('stopped');
    expect(said.at(-1)).toBe(`this machine's cluster could not start again: ${MACHINE_OFF_MESH}: tailscaled failed to start: journalctl -u tailscaled says why (Tailscale's bus said: failed to connect to local tailscaled; it doesn't appear to be running)`);
    expect(tailscaledDown.calls.some((call) => call.includes('start k3s'))).toBe(false);
    const tailscaledOff = host({ wanted: true, silent: true, tailscaled: 'inactive\ndisabled' });
    expect(await clusterOnConnect(tailscaledOff.machine, (line) => said.push(line))).toBe('stopped');
    expect(said.at(-1)).toBe(`this machine's cluster could not start again: ${MACHINE_OFF_MESH}: tailscaled is stopped and disabled, so nothing starts it again (Tailscale's bus said: failed to connect to local tailscaled; it doesn't appear to be running)`);
  });

  it('judges readiness only from a transition since the start, and points the kubeconfig at the mesh', () => {
    expectReadyOnlySinceStart(readySince);
    expect(kubeconfigOnMesh('server: https://localhost:6443', '100.64.0.2')).toBe('server: https://100.64.0.2:6443');
  });
});

describe('a machine host that can be told to stop', () => {
  it('passes work to the machine, and waits on its clock, until it is stopped', async () => {
    const { machine } = host();
    const stop = new AbortController();
    const stoppable = stoppableHost(machine, stop.signal);
    await stoppable.pause(30);
    expect(machine.pause).toHaveBeenCalledWith(30);
    await stoppable.run('uname', ['-a']);
    expect(machine.run).toHaveBeenCalledWith('uname', ['-a']);
  });

  it('refuses new work and cuts a wait short the moment it is stopped', async () => {
    const { machine } = host();
    const stop = new AbortController();
    const stoppable = stoppableHost(machine, stop.signal);
    let release = (): void => undefined;
    machine.pause.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const waiting = stoppable.pause(60_000);
    const reason = new Error('the run was stopped');
    stop.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    release();
    await expect(stoppable.pause(1)).rejects.toBe(reason);
    await expect(stoppable.run('uname', [])).rejects.toBe(reason);
  });

  it('still notes in the agent\'s own log what happened after it was stopped', () => {
    const { machine } = host();
    const stop = new AbortController();
    const stoppable = stoppableHost(machine, stop.signal);
    stop.abort(new Error('the run was stopped'));
    stoppable.log('k3s was left starting when the run was stopped');
    expect(machine.log).toHaveBeenCalledWith('k3s was left starting when the run was stopped');
  });
});

describe('Koala\'s chart on this machine\'s own k3s', () => {
  it('reaches this machine\'s k3s with helm and kubectl through its own kubeconfig', async () => {
    const { machine, calls } = host();
    const cluster = machineChartCluster(machine, '/home/bo/.local/share/koala/bin/helm');
    await cluster.helm(['list', '-n', 'nowrinkles']);
    await cluster.kubectl(['get', 'pods']);
    expect(calls).toEqual([`/home/bo/.local/share/koala/bin/helm list -n nowrinkles --kubeconfig ${K3S_KUBECONFIG}`, `${K3S_BINARY} kubectl --kubeconfig ${K3S_KUBECONFIG} get pods`]);
  });
});
