import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { createHash } from 'node:crypto';
import { reopening } from '@koala/engine-core/reopening';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { KOALA_INSTALL_PROGRESS, koalaInstallProgressPath } from '@koala/engine-core/koala-install';
import { progressOf } from '@koala/engine-core/machine-progress';
import { INPUTS_VALUE, SETUP_LABEL } from '@koala/provision';
import { scriptedRollout, type Snapshot } from '@koala/provision/testing';
import { K3S_BINARY, K3S_MARKER, type MachineHost } from './machine-cluster.js';
import type { KoalaHeld } from '@koala/engine-core/koala-here';
import { IdleGate } from './idle-gate.js';
import { AGENT_STOPPED, installKoala, installNoteFile, installNotesAt, koalaPlacements, koalaUrlOf, koalaValues, placedFrom, type InstallNotes, type PlacedKoala } from './koala-install.js';

const CHART = Buffer.from('a chart');
const PLACED: PlacedKoala = {
  installId: 'install-7', instanceId: 'inst-1', ownerId: 'bo', machineId: 'desk', rootUrl: 'https://app.koala.test', rootPublicKeys: '-----BEGIN PUBLIC KEY-----',
  meshLoginServer: 'https://mesh.koala.test', meshAddress: '100.64.0.7', image: '100.64.0.1:5001/nowrinkles/app', imageTag: 'v1',
  imageDigest: 'sha256:abc', chartUrl: 'https://app.koala.test/api/instances/chart.tgz', chartSha256: createHash('sha256').update(CHART).digest('hex'),
  registrationCode: 'code', name: 'bobby', domain: '',
};
const HELM = '/home/bo/.local/share/koala/bin/helm';
const PROGRESS_URL = `${PLACED.rootUrl}${koalaInstallProgressPath(PLACED.installId)}`;

const rolledOut = (ready: boolean) => ({ items: [
  { kind: 'Deployment', metadata: { name: 'instance-backend', generation: 1, annotations: { 'deployment.kubernetes.io/revision': '1' } }, spec: { replicas: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, availableReplicas: ready ? 1 : 0 } },
  { kind: 'Job', metadata: { name: 'instance-seed-1', labels: { [SETUP_LABEL]: 'seed' } }, status: ready ? { succeeded: 1 } : { active: 1 } },
] });

function machine(rounds: Snapshot[][] = [[rolledOut(false), rolledOut(true)]]) {
  const host = mock<MachineHost>();
  const rollout = scriptedRollout(rounds);
  host.follow.mockImplementation(async (_file, args, heard) => {
    if (args.includes('journalctl')) {
      let stop = (): void => undefined;
      return { stop: () => stop(), ended: new Promise((resolve) => { stop = () => resolve({ code: 143, stderr: '' }); }) };
    }
    return rollout.watch(args.find((arg) => arg.startsWith('--raw='))!.slice('--raw='.length), heard);
  });
  host.metricsClient.mockResolvedValue('/home/bo/.config/koala/metrics-client.json');
  const ran: string[][] = [];
  let state = 'inactive';
  let release: { inputs: string } | undefined;
  let held: KoalaHeld | undefined;
  host.exists.mockImplementation(async (path) => path === K3S_MARKER);
  host.read.mockResolvedValue('server: https://127.0.0.1:6443\n');
  host.meshIp.mockResolvedValue('100.64.0.7');
  host.now.mockReturnValue(Date.parse('2026-11-05T10:00:00Z'));
  host.holdKoala.mockImplementation(async (instanceId, installId, readyAt) => { held = { instanceId, installId, ...(readyAt ? { readyAt } : {}) }; });
  host.heldKoala.mockImplementation(async () => held);
  host.wanted.mockResolvedValue(undefined);
  host.run.mockImplementation(async (file, args) => {
    ran.push([file, ...args]);
    if (file === 'systemctl') return `${state}\n`;
    if (file === 'sudo' && args.includes('start')) state = 'active';
    if (file === HELM && args[0] === 'list') return JSON.stringify(release ? [{ name: 'instance', revision: '1', status: 'deployed' }] : []);
    if (file === HELM && args[0] === 'history') return JSON.stringify([{ revision: 1, status: 'deployed', description: 'Install complete' }]);
    if (file === HELM && args[0] === 'get') return JSON.stringify(release ? { [INPUTS_VALUE]: release.inputs } : {});
    if (file === HELM && args[0] === 'upgrade') {
      release = { inputs: args.find((arg) => arg.startsWith(`${INPUTS_VALUE}=`))!.slice(INPUTS_VALUE.length + 1) };
      return '';
    }
    if (file === K3S_BINARY && args.some((arg) => arg.startsWith(READY_CONDITION))) return 'True 2026-11-05T10:00:05Z';
    if (file === K3S_BINARY && args.some((arg) => arg.startsWith('--raw='))) return rollout.kubectl(args.slice(args.indexOf('get')));
    return '';
  });
  return { host, ran, held: () => held };
}

const READY_CONDITION = 'jsonpath={.items[0].status.conditions[?(@.type=="Ready")].status} ';

function root(chart = CHART, answer: (body: Record<string, unknown>) => Response | undefined = () => undefined) {
  const heard: Array<{ auth: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === PLACED.chartUrl) return new Response(chart);
    if (String(url) !== PROGRESS_URL) return new Response('not here', { status: 404 });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const forced = answer(body);
    if (forced) return forced;
    heard.push({ auth: (init?.headers as Record<string, string>).authorization!, body });
    const read = progressOf(body, KOALA_INSTALL_PROGRESS);
    return read.ok ? new Response(null, { status: 204 }) : new Response(read.problem, { status: 400 });
  }) as typeof fetch;
  return { fetchImpl, heard };
}

const noteFile = (): string => join(mkdtempSync(join(tmpdir(), 'koala-install-notes-')), 'koala-installing');
const notesHere = (): InstallNotes => installNotesAt(noteFile());
const deps = (host: MachineHost, fetchImpl: typeof fetch, more: Record<string, unknown> = {}) => ({ cluster: host, notes: notesHere(), gate: new IdleGate(), helm: HELM, fetch: fetchImpl, token: async () => 'key-token', say: () => undefined, reopening: reopening(1), ...more });
const said = (heard: Array<{ body: Record<string, unknown> }>) => heard.map(({ body }) => [body.stage, body.state, body.line ?? body.why ?? body.url].filter((part) => part !== undefined).join(' '));

describe('putting Koala on this machine', () => {
  it('takes only a placement that names its install and everything an install needs', () => {
    expect(placedFrom(PLACED)).toEqual(PLACED);
    expect(placedFrom({ ...PLACED, installId: '' })).toBeUndefined();
    expect(placedFrom({ ...PLACED, registrationCode: '' })).toBeUndefined();
    expect(placedFrom('nope')).toBeUndefined();
  });

  it('gives the chart root released the machine\'s address and id and no Docker', () => {
    expect(koalaValues(PLACED)).toEqual({
      image: { repository: '100.64.0.1:5001/nowrinkles/app', tag: 'v1', digest: 'sha256:abc' },
      instance: { id: 'inst-1', ownerId: 'bo', rootUrl: 'https://app.koala.test', registrationCode: 'code', machineId: 'desk' },
      publicUrl: 'http://100.64.0.7:30320',
      backend: { nodePort: 30320 },
      mesh: { loginServer: 'https://mesh.koala.test', address: '100.64.0.7' },
      storage: { total: '100Gi' },
    });
    expect(JSON.stringify(koalaValues(PLACED))).not.toContain('hostDocker');
  });

  it('is reached at its own name under the people\'s domain when root has one', () => {
    const named = { ...PLACED, domain: 'koala.app' };
    expect(koalaUrlOf(named)).toBe('https://bobby.koala.app');
    expect(koalaValues(named)).toMatchObject({ publicUrl: 'https://bobby.koala.app', routing: { name: 'bobby', domain: 'koala.app' }, edge: { nodePort: 30321 } });
  });

  it('holds the cluster for Koala, starts it, applies root\'s chart with helm waiting on nothing, follows it until all is up, and tells root each stage with this machine\'s own token', async () => {
    const { host, ran } = machine();
    const { fetchImpl, heard } = root();
    await installKoala(PLACED, deps(host, fetchImpl));
    expect(host.holdKoala).toHaveBeenCalledWith('inst-1', 'install-7');
    expect(ran).toContainEqual(['sudo', '-n', 'systemctl', 'start', 'k3s']);
    const upgrade = ran.find(([file, verb]) => file === HELM && verb === 'upgrade')!;
    expect(upgrade.slice(0, 8)).toEqual([HELM, 'upgrade', '--install', 'instance', expect.stringMatching(/instance-chart\.tgz$/), '-n', 'nowrinkles', '--create-namespace']);
    expect(upgrade).not.toContain('--wait');
    expect(upgrade).not.toContain('--timeout');
    expect(said(heard)).toEqual([
      'cluster started', 'cluster started k3s answers on this machine', 'cluster done',
      'chart started', 'chart done',
      'koala started', 'koala started waiting for deployment/instance-backend has 0 of 1 available; job/instance-seed-1 runs', 'koala started waiting for job/instance-seed-1 runs', 'koala done http://100.64.0.7:30320',
    ]);
    expect(new Set(heard.map(({ auth }) => auth))).toEqual(new Set(['Bearer key-token']));
  });

  it('finds what is already so when asked again, and says so to root, so a repeated request is safe', async () => {
    const { host, ran } = machine([[rolledOut(true)]]);
    const { fetchImpl, heard } = root();
    await installKoala(PLACED, deps(host, fetchImpl));
    await installKoala(PLACED, deps(host, fetchImpl));
    expect(ran.filter(([file, verb]) => file === HELM && verb === 'upgrade')).toHaveLength(1);
    expect(said(heard).slice(-6)).toEqual(['cluster started', 'cluster already-done', 'chart started', 'chart done', 'koala started', 'koala already-done http://100.64.0.7:30320']);
  });

  it('lays the machine\'s own values for its Koala over root\'s, and tells root the address they give it', async () => {
    const { host, ran } = machine();
    host.exists.mockImplementation(async (path) => path === K3S_MARKER || path === '/home/bo/.config/koala/koala-values.yaml');
    host.read.mockImplementation(async (path) => (path.endsWith('koala-values.yaml') ? 'publicUrl: "http://127.0.0.1:3252"\n' : 'server: https://127.0.0.1:6443\n'));
    const { fetchImpl, heard } = root();
    await installKoala(PLACED, deps(host, fetchImpl, { ownValues: '/home/bo/.config/koala/koala-values.yaml' }));
    const args = ran.find(([file, verb]) => file === HELM && verb === 'upgrade') ?? [];
    const own = args.indexOf('/home/bo/.config/koala/koala-values.yaml');
    expect(args.slice(own - 3, own + 1)).toEqual(['-f', expect.stringMatching(/koala-values\.json$/), '-f', '/home/bo/.config/koala/koala-values.yaml']);
    expect(heard.at(-1)?.body).toMatchObject({ stage: 'koala', state: 'done', url: 'http://127.0.0.1:3252', revision: 1 });
  });

  it('installs nothing from a chart that is not the one root released, and tells root where and why it stopped', async () => {
    const { host, ran } = machine();
    const { fetchImpl, heard } = root(Buffer.from('something else'));
    await installKoala(PLACED, deps(host, fetchImpl));
    expect(ran.some(([file, verb]) => file === HELM && verb === 'upgrade')).toBe(false);
    expect(heard.at(-1)?.body).toEqual({ stage: 'chart', title: 'Fetching Koala\'s chart from root', state: 'failed', why: 'the chart root sent is not the one it released (its sha256 differs); nothing was installed' });
  });

  it('tells root once it answers again when it was restarting, and goes on', async () => {
    const { host } = machine();
    let busy = 2;
    const { fetchImpl, heard } = root(CHART, (body) => (body.stage === 'koala' && body.state === 'done' && busy-- > 0 ? new Response('restarting', { status: 503 }) : undefined));
    await installKoala(PLACED, deps(host, fetchImpl));
    expect(said(heard).at(-1)).toBe('koala done http://100.64.0.7:30320');
  });

  it('stops when root says the install it was asked for has ended, rather than going on unheard', async () => {
    const { host, ran } = machine();
    const lines: string[] = [];
    const { fetchImpl } = root(CHART, (body) => (body.stage === 'chart' ? new Response('that install has ended failed', { status: 409 }) : undefined));
    await installKoala(PLACED, deps(host, fetchImpl, { say: (line: string) => lines.push(line) }));
    expect(ran.some(([file, verb]) => file === HELM && verb === 'upgrade')).toBe(false);
    expect(lines.at(-1)).toBe('Koala could not be put on this machine: root did not take this machine\'s progress (409): that install has ended failed');
  });
});

describe('root stopping Koala on this machine', () => {
  const STOPPED_LINE = 'Putting Koala on this machine stopped: root stopped it before it finished';
  it('stops at its next command or wait when root stops it, tells root nothing more, and says it stopped', async () => {
    const { host, ran } = machine([[rolledOut(false)]]);
    const stop = new AbortController();
    const lines: string[] = [];
    let at = 0;
    const { fetchImpl, heard } = root(CHART, (body) => {
      if (typeof body.line === 'string' && body.line.startsWith('waiting')) {
        stop.abort();
        at = ran.length;
      }
      return undefined;
    });
    await installKoala(PLACED, deps(host, fetchImpl, { say: (line: string) => lines.push(line) }), stop.signal);
    expect(said(heard).at(-1)).toBe('koala started waiting for deployment/instance-backend has 0 of 1 available; job/instance-seed-1 runs');
    expect(heard.some(({ body }) => body.state === 'failed')).toBe(false);
    expect(lines.at(-1)).toBe(STOPPED_LINE);
    expect(ran).toHaveLength(at);
  });

  it('starts nothing for an install root stopped before it began', async () => {
    const { host, ran } = machine();
    const stop = new AbortController();
    stop.abort();
    const lines: string[] = [];
    const { fetchImpl, heard } = root();
    await installKoala(PLACED, deps(host, fetchImpl, { say: (line: string) => lines.push(line) }), stop.signal);
    expect(ran).toEqual([]);
    expect(heard).toEqual([]);
    expect(lines.at(-1)).toBe(STOPPED_LINE);
  });

  it('notes on the machine when its Koala is ready, before root hears it, and keeps that note when the same install is asked again', async () => {
    const { host, held } = machine([[rolledOut(true)]]);
    const noted: Array<KoalaHeld | undefined> = [];
    const { fetchImpl } = root(CHART, (body) => {
      if (body.stage === 'koala' && body.state === 'done') noted.push(held());
      return undefined;
    });
    await installKoala(PLACED, deps(host, fetchImpl));
    await installKoala(PLACED, deps(host, fetchImpl));
    expect(noted).toEqual([{ instanceId: 'inst-1', installId: 'install-7', readyAt: '2026-11-05T10:00:00.000Z' }]);
    expect(held()).toEqual({ instanceId: 'inst-1', installId: 'install-7', readyAt: '2026-11-05T10:00:00.000Z' });
    expect(host.holdKoala.mock.calls.filter((call) => call[2] === undefined)).toHaveLength(1);
  });

  it('stops the install it runs for a Koala when root places that Koala again under a newer install', async () => {
    const { host } = machine([[rolledOut(false)]]);
    const lines: string[] = [];
    let newer: Promise<void> | undefined;
    const placements = koalaPlacements(deps(host, root(CHART, (body) => {
      if (!newer && typeof body.line === 'string' && body.line.startsWith('waiting')) {
        placements.place({ ...PLACED, installId: 'install-8' });
        newer = placements.stop({ installId: 'install-8' });
      }
      return undefined;
    }).fetchImpl, { say: (line: string) => lines.push(line) }));
    placements.place(PLACED);
    while (!newer) await new Promise((done) => setImmediate(done));
    await newer;
    expect(lines.filter((line) => line === STOPPED_LINE)).toHaveLength(2);
  });
});

describe('an install that ends on this machine before root hears how', () => {
  const NOTED = { installId: PLACED.installId, instanceId: PLACED.instanceId, rootUrl: PLACED.rootUrl, stage: 'koala', title: 'Putting Koala on this machine' };

  it('keeps a note of the stage it is at while it works, and lets it go once root heard how it ended, done or failed', async () => {
    const notes = notesHere();
    const seen: unknown[] = [];
    const { host } = machine();
    const { fetchImpl } = root(CHART, (body) => {
      if (body.stage === 'chart' && body.state === 'started') void notes.read().then((note) => seen.push(note));
      return undefined;
    });
    await installKoala(PLACED, deps(host, fetchImpl, { notes }));
    expect(seen).toEqual([{ ...NOTED, stage: 'chart', title: 'Fetching Koala\'s chart from root' }]);
    expect(await notes.read()).toBeUndefined();
    await installKoala(PLACED, deps(machine().host, root(Buffer.from('something else')).fetchImpl, { notes }));
    expect(await notes.read()).toBeUndefined();
  });

  it('tells root at once that it failed at the stage it was at, with why, when it ends with an error that is not a stage failing', async () => {
    const notes = notesHere();
    const { host } = machine();
    host.holdKoala.mockRejectedValue(new Error('no space left on device'));
    const { fetchImpl, heard } = root();
    await installKoala(PLACED, deps(host, fetchImpl, { notes }));
    expect(heard.at(-1)?.body).toEqual({ stage: 'cluster', title: 'Starting this machine\'s cluster', state: 'failed', why: 'Koala could not be put on this machine: no space left on device' });
    expect(await notes.read()).toBeUndefined();
  });

  it('tells root, on connecting, that the install it was working on when its agent stopped ended at that stage, and lets the note go', async () => {
    const notes = notesHere();
    await notes.write(NOTED);
    const { host, ran } = machine();
    const { fetchImpl, heard } = root();
    await koalaPlacements(deps(host, fetchImpl, { notes })).connected();
    expect(heard.map(({ body }) => body)).toEqual([{ stage: 'koala', title: 'Putting Koala on this machine', state: 'failed', why: AGENT_STOPPED }]);
    expect(ran).toEqual([]);
    expect(await notes.read()).toBeUndefined();
  });

  it('tells root the noted install ended rather than starting it again when root asks for it again, and starts nothing for it after', async () => {
    const notes = notesHere();
    await notes.write({ ...NOTED, why: 'Koala could not be put on this machine: no space left on device' });
    const { host, ran } = machine();
    const { fetchImpl, heard } = root();
    const placements = koalaPlacements(deps(host, fetchImpl, { notes }));
    expect(placements.place(PLACED)).toBe(true);
    await placements.connected();
    expect(placements.place(PLACED)).toBe(true);
    await placements.connected();
    expect(heard.map(({ body }) => body)).toEqual([{ stage: 'koala', title: 'Putting Koala on this machine', state: 'failed', why: 'Koala could not be put on this machine: no space left on device' }]);
    expect(ran).toEqual([]);
  });

  it('says root cannot be reached yet while it restarts, tells it again until it answers, and then lets the note go', async () => {
    const notes = notesHere();
    await notes.write(NOTED);
    const lines: string[] = [];
    let restarting = true;
    const { fetchImpl, heard } = root(CHART, () => {
      if (!restarting) return undefined;
      restarting = false;
      return new Response('restarting', { status: 503 });
    });
    await koalaPlacements(deps(machine().host, fetchImpl, { notes, say: (line: string) => lines.push(line) })).connected();
    expect(lines).toEqual(['root cannot be reached yet (it answered 503); telling it again in 0 s']);
    expect(heard.map(({ body }) => body)).toEqual([{ stage: 'koala', title: 'Putting Koala on this machine', state: 'failed', why: AGENT_STOPPED }]);
    expect(await notes.read()).toBeUndefined();
  });

  it('keeps the note, saying root is told when this machine next connects, when root cannot be told yet', async () => {
    const notes = notesHere();
    await notes.write(NOTED);
    const lines: string[] = [];
    const { fetchImpl, heard } = root();
    await koalaPlacements(deps(machine().host, fetchImpl, { notes, token: async () => { throw new Error('this machine holds no key'); }, say: (line: string) => lines.push(line) })).connected();
    expect(lines).toEqual(['root could not be told yet that putting Koala on this machine ended (this machine holds no key); it is told when this machine next connects']);
    expect(heard).toEqual([]);
    expect(await notes.read()).toEqual(NOTED);
  });

  it('says root hears the install ended only when it asks again, when the install fails, root cannot be told yet and the note cannot be kept either', async () => {
    const notes: InstallNotes = {
      read: async () => undefined,
      write: async () => { throw new Error('read-only file system'); },
      clear: async () => undefined,
      discard: async () => undefined,
    };
    const { host } = machine();
    host.holdKoala.mockRejectedValue(new Error('no space left on device'));
    const lines: string[] = [];
    await installKoala(PLACED, deps(host, root().fetchImpl, { notes, token: async () => { throw new Error('this machine holds no key'); }, say: (line: string) => lines.push(line) }));
    expect(lines).toEqual([
      'Koala could not be put on this machine: no space left on device',
      'root could not be told yet that putting Koala on this machine ended (this machine holds no key); it is told when this machine next connects',
      'this machine could not keep its note of the install it works on (read-only file system), so root hears this install ended only when it asks for it again',
    ]);
  });

  it('lets the note go without a word when root already holds how that install ended', async () => {
    const notes = notesHere();
    await notes.write(NOTED);
    const lines: string[] = [];
    const { fetchImpl } = root(CHART, () => new Response('that install has ended failed', { status: 409 }));
    await koalaPlacements(deps(machine().host, fetchImpl, { notes, say: (line: string) => lines.push(line) })).connected();
    expect(await notes.read()).toBeUndefined();
    expect(lines).toEqual([]);
  });
});

describe('the note an install keeps on this machine', () => {
  it('lives in the person\'s own data folder, under XDG_DATA_HOME when they set one', () => {
    expect(installNoteFile({ XDG_DATA_HOME: '/data/bo' })).toBe('/data/bo/koala/koala-installing');
    expect(installNoteFile({ XDG_DATA_HOME: '' })).toBe(join(homedir(), '.local', 'share', 'koala', 'koala-installing'));
  });

  const UNREAD = 'this machine\'s agent could not read its note of install install-7; it is marked failed';

  it('is written whole and readable only by this machine\'s person', async () => {
    const file = noteFile();
    const modes: number[] = [];
    const { fetchImpl } = root(CHART, (body) => {
      if (body.stage === 'chart' && body.state === 'started') modes.push(statSync(file).mode & 0o777);
      return undefined;
    });
    await installKoala(PLACED, deps(machine().host, fetchImpl, { notes: installNotesAt(file) }));
    expect(modes).toEqual([0o600]);
  });

  it('when it cannot be read, tells root the install root asks for failed, saying so, removes it, and blocks no later install', async () => {
    const file = noteFile();
    writeFileSync(file, '{"installId": "insta');
    const { host, ran } = machine([[rolledOut(true)]]);
    const { fetchImpl, heard } = root();
    const eitherInstall = ((url: string | URL | Request, init?: RequestInit) => fetchImpl(String(url).replace('install-8', 'install-7'), init)) as typeof fetch;
    const placements = koalaPlacements(deps(host, eitherInstall, { notes: installNotesAt(file) }));
    expect(placements.place(PLACED)).toBe(true);
    await placements.connected();
    expect(heard.map(({ body }) => body)).toEqual([{ stage: 'cluster', title: 'Starting this machine\'s cluster', state: 'failed', why: UNREAD }]);
    expect(ran).toEqual([]);
    expect(() => statSync(file)).toThrow();
    expect(placements.place({ ...PLACED, installId: 'install-8' })).toBe(true);
    await placements.connected();
    expect(ran.some(([file2, verb]) => file2 === HELM && verb === 'upgrade')).toBe(true);
  });

  it('never stops root hearing why an install ended when the note itself cannot be written', async () => {
    const blocked = noteFile();
    writeFileSync(blocked, 'a file where the note\'s folder would be');
    const { host } = machine();
    host.holdKoala.mockRejectedValue(new Error('no space left on device'));
    const { fetchImpl, heard } = root();
    await installKoala(PLACED, deps(host, fetchImpl, { notes: installNotesAt(join(blocked, 'koala-installing')) }));
    expect(heard.at(-1)?.body).toEqual({ stage: 'cluster', title: 'Starting this machine\'s cluster', state: 'failed', why: 'Koala could not be put on this machine: no space left on device' });
  });

  it('puts Koala on the machine all the same, saying the note could not be kept, when the note cannot be written', async () => {
    const blocked = noteFile();
    writeFileSync(blocked, 'a file where the note\'s folder would be');
    const lines: string[] = [];
    const { fetchImpl, heard } = root();
    await installKoala(PLACED, deps(machine().host, fetchImpl, { notes: installNotesAt(join(blocked, 'koala-installing')), say: (line: string) => lines.push(line) }));
    expect(said(heard).at(-1)).toBe('koala done http://100.64.0.7:30320');
    expect(lines.filter((line) => line.startsWith('this machine could not keep its note of the install it works on ('))).toHaveLength(3);
    expect(lines.every((line) => !line.startsWith('this machine could not keep') || line.endsWith('; root still hears each stage'))).toBe(true);
  });

  it('holds the machine busy while Koala is put on it, so the agent never updates itself mid-install', async () => {
    const gate = new IdleGate();
    const busy: string[][] = [];
    const { fetchImpl } = root(CHART, (body) => {
      if (body.stage === 'chart' && body.state === 'started') busy.push(gate.busyWith());
      return undefined;
    });
    const placements = koalaPlacements(deps(machine([[rolledOut(true)]]).host, fetchImpl, { gate }));
    placements.place(PLACED);
    await placements.connected();
    expect(busy).toEqual([['putting Koala on this machine']]);
    expect(gate.idle).toBe(true);
  });

  it('lets the note go without telling root when the install reached its end before the agent stopped', async () => {
    const notes = notesHere();
    await notes.write({ installId: PLACED.installId, instanceId: PLACED.instanceId, rootUrl: PLACED.rootUrl, stage: 'koala', title: 'Putting Koala on this machine' });
    const { host } = machine();
    host.heldKoala.mockResolvedValue({ instanceId: PLACED.instanceId, installId: PLACED.installId, readyAt: '2026-11-05T10:00:00.000Z' });
    const { fetchImpl, heard } = root();
    await koalaPlacements(deps(host, fetchImpl, { notes })).connected();
    expect(heard).toEqual([]);
    expect(await notes.read()).toBeUndefined();
  });
});
