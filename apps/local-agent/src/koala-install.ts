import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { withScratch, writePrivate } from '@koala/engine-core/files';
import { holding, type IdleGate } from './idle-gate.js';
import { KOALA_INSTALL_LAST_STAGE, koalaInstallProgressPath, koalaStopOf, type PlacedKoala } from '@koala/engine-core/koala-install';
import type { Reopening } from '@koala/engine-core/reopening';
import { boundedWhy } from '@koala/engine-core/machine-progress';
import { allReporters, chartInputs, chartStep, Hopeless, releaseRevision, runSteps, StepFailed, type ChartRelease, type ChartContext, type Reporter, type StepName, type Step } from '@koala/provision';
import { clusterState, machineChartCluster, machineClusterOp, stoppableHost, type ClusterHost, type MachineHost } from './machine-cluster.js';
import { reasonOf, rootProgress, rootReporter, rootUrlOf } from './root-progress.js';

export type { PlacedKoala };

export const KOALA_NAMESPACE = 'nowrinkles';
export const KOALA_RELEASE = 'instance';
export const BACKEND_NODE_PORT = 30320;
export const EDGE_NODE_PORT = 30321;

const TEXT_FIELDS = ['installId', 'instanceId', 'ownerId', 'machineId', 'rootUrl', 'rootPublicKeys', 'meshLoginServer', 'meshAddress', 'image', 'imageTag', 'chartUrl', 'registrationCode'] as const;

export function placedFrom(raw: unknown): PlacedKoala | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (!TEXT_FIELDS.every((field) => typeof record[field] === 'string' && record[field])) return undefined;
  const optional = (field: string) => (typeof record[field] === 'string' && record[field] ? record[field] : undefined);
  return {
    ...Object.fromEntries(TEXT_FIELDS.map((field) => [field, record[field]])),
    imageDigest: optional('imageDigest'),
    chartSha256: optional('chartSha256'),
    name: typeof record.name === 'string' ? record.name : '',
    domain: typeof record.domain === 'string' ? record.domain : '',
  } as PlacedKoala;
}

export const koalaUrlOf = (placed: Pick<PlacedKoala, 'domain' | 'name' | 'meshAddress'>): string =>
  (placed.domain && placed.name ? `https://${placed.name}.${placed.domain}` : `http://${placed.meshAddress}:${BACKEND_NODE_PORT}`);

export const MACHINE_STORES_SIZE = '100Gi';

export function koalaValues(placed: PlacedKoala): Record<string, unknown> {
  const routed = Boolean(placed.domain && placed.name);
  return {
    image: { repository: placed.image, tag: placed.imageTag, ...(placed.imageDigest ? { digest: placed.imageDigest } : {}) },
    instance: { id: placed.instanceId, ownerId: placed.ownerId, rootUrl: placed.rootUrl, registrationCode: placed.registrationCode, machineId: placed.machineId },
    publicUrl: koalaUrlOf(placed),
    backend: { nodePort: BACKEND_NODE_PORT },
    mesh: { loginServer: placed.meshLoginServer, address: placed.meshAddress },
    storage: { total: MACHINE_STORES_SIZE },
    ...(routed ? { routing: { name: placed.name, domain: placed.domain }, edge: { nodePort: EDGE_NODE_PORT } } : {}),
  };
}

export const ownValuesFile = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'koala', 'koala-values.yaml');

export function ownPublicUrl(ownValuesYaml: string): string | undefined {
  const parsed: unknown = parse(ownValuesYaml);
  const value = parsed && typeof parsed === 'object' ? (parsed as { publicUrl?: unknown }).publicUrl : undefined;
  return typeof value === 'string' && value ? value : undefined;
}

export interface InstallContext {
  placed: PlacedKoala;
  host: MachineHost;
  helm: string;
  fetch: typeof fetch;
  work: string;
  own?: { file: string; yaml: string } | undefined;
  chart?: Buffer | undefined;
}

const chartFile = (ctx: InstallContext): string => path.join(ctx.work, 'instance-chart.tgz');
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const startCluster: Step<InstallContext> = {
  id: 'cluster',
  title: 'Starting this machine\'s cluster',
  check: async (ctx) => (await clusterState(ctx.host) === 'running' ? { done: true } : { done: false, why: 'k3s is not running on this machine' }),
  apply: async (ctx, progress) => {
    await machineClusterOp(ctx.host, { kind: 'start' });
    progress.line('k3s answers on this machine');
  },
};

const fetchChart: Step<InstallContext> = {
  id: 'chart',
  title: 'Fetching Koala\'s chart from root',
  check: async (ctx) => {
    if (!ctx.chart) return { done: false, why: 'the chart has not been fetched in this install' };
    if (ctx.placed.chartSha256 && sha256(ctx.chart) !== ctx.placed.chartSha256) return { done: false, why: 'the chart root sent is not the one it released (its sha256 differs); nothing was installed' };
    return { done: true };
  },
  apply: async (ctx) => {
    const answer = await ctx.fetch(ctx.placed.chartUrl);
    if (!answer.ok) throw new Error(`root's chart answered ${answer.status}`);
    ctx.chart = Buffer.from(await answer.arrayBuffer());
    await writeFile(chartFile(ctx), ctx.chart);
  },
};

async function releaseOf(ctx: InstallContext): Promise<ChartRelease> {
  if (!ctx.chart) throw new Error('Koala\'s chart was not fetched before it was applied');
  const values = path.join(ctx.work, 'koala-values.json');
  const keys = path.join(ctx.work, 'root-keys.pem');
  const rootValues = JSON.stringify(koalaValues(ctx.placed));
  await writePrivate(values, rootValues);
  await writePrivate(keys, ctx.placed.rootPublicKeys);
  return {
    release: KOALA_RELEASE,
    namespace: KOALA_NAMESPACE,
    chart: chartFile(ctx),
    values: ['-f', values, ...(ctx.own ? ['-f', ctx.own.file] : []), '--set-file', `instance.rootPublicKeys=${keys}`],
    inputs: chartInputs([ctx.chart, rootValues, ctx.own?.yaml ?? '', ctx.placed.rootPublicKeys]),
  };
}

const chartContext = (ctx: InstallContext): ChartContext => ({ cluster: machineChartCluster(ctx.host, ctx.helm) });

const KOALA_STEP = { id: KOALA_INSTALL_LAST_STAGE, title: 'Putting Koala on this machine' };

const putKoala: Step<InstallContext> = {
  ...KOALA_STEP,
  check: async (ctx, progress) => chartStep(KOALA_STEP, await releaseOf(ctx)).check(chartContext(ctx), progress),
  apply: async (ctx, progress) => chartStep(KOALA_STEP, await releaseOf(ctx)).apply(chartContext(ctx), progress),
};

export const KOALA_INSTALL_STEPS: readonly Step<InstallContext>[] = [startCluster, fetchChart, putKoala];

export interface InstallNote {
  installId: string;
  instanceId: string;
  rootUrl: string;
  stage: string;
  title: string;
  why?: string | undefined;
}

export interface InstallNotes {
  read(): Promise<InstallNote | undefined>;
  write(note: InstallNote): Promise<void>;
  clear(installId: string): Promise<void>;
  discard(): Promise<void>;
}

export const installNoteFile = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'koala', 'koala-installing');

const NOTE_FIELDS = ['installId', 'instanceId', 'rootUrl', 'stage', 'title'] as const;

export function installNoteOf(raw: unknown): InstallNote | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (!NOTE_FIELDS.every((field) => typeof record[field] === 'string' && record[field])) return undefined;
  const why = typeof record.why === 'string' && record.why ? record.why : undefined;
  return { ...Object.fromEntries(NOTE_FIELDS.map((field) => [field, record[field]])), ...(why ? { why } : {}) } as InstallNote;
}

export function installNotesAt(file: string): InstallNotes {
  const read = async (): Promise<InstallNote | undefined> => {
    const text = await readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return undefined;
      throw err;
    });
    if (text === undefined) return undefined;
    const notNote = (why: string): Error => new Error(`${file} is not the note Koala writes of the install it is working on (${why}); delete it and put Koala on this machine again`);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      throw notNote(reasonOf(err));
    }
    const note = installNoteOf(raw);
    if (!note) throw notNote('it names no install, instance, root or stage');
    return note;
  };
  return {
    read,
    write: async (note) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writePrivate(file, `${JSON.stringify(note)}\n`);
    },
    clear: async (installId) => {
      if ((await read())?.installId === installId) await rm(file, { force: true });
    },
    discard: () => rm(file, { force: true }),
  };
}

export interface KoalaInstallDeps {
  cluster: MachineHost;
  notes: InstallNotes;
  gate: IdleGate;
  helm: string;
  fetch: typeof fetch;
  token: () => Promise<string>;
  say: (line: string) => void;
  ownValues?: string | undefined;
  reopening?: Reopening | undefined;
}

const saying = (say: (line: string) => void): Reporter => ({
  started: (step) => say(`${step.title}…`),
  alreadyDone: (step) => say(`${step.title}: already so`),
  line: (_step, text) => say(`  ${text}`),
  done: (step) => say(`${step.title}: done`),
  failed: (step, failure) => say(`${step.title} failed: ${failure.why}`),
});

const stoppableFetch = (fetcher: typeof fetch, stop: AbortSignal): typeof fetch => async (input, init) => {
  stop.throwIfAborted();
  return fetcher(input, { ...init, signal: stop });
};

function quietOnceStopped(reporter: Reporter, stop: AbortSignal): Reporter {
  return {
    started: (step: StepName) => (stop.aborted ? undefined : reporter.started(step)),
    alreadyDone: (step: StepName) => (stop.aborted ? undefined : reporter.alreadyDone(step)),
    line: (step, text) => { if (!stop.aborted) reporter.line(step, text); },
    done: (step: StepName) => (stop.aborted ? undefined : reporter.done(step)),
    failed: (step: StepName, failure: StepFailed) => (stop.aborted ? undefined : reporter.failed(step, failure)),
  };
}

function notesReady(host: ClusterHost, placed: PlacedKoala): Reporter {
  const note = async (step: StepName): Promise<void> => {
    if (step.id !== KOALA_INSTALL_LAST_STAGE) return;
    const held = await host.heldKoala();
    if (held?.installId !== placed.installId || held.readyAt) return;
    await host.holdKoala(placed.instanceId, placed.installId, new Date(host.now()).toISOString());
  };
  return { started: () => undefined, alreadyDone: note, line: () => undefined, done: note, failed: () => undefined };
}

const STOPPED_LINE = 'Putting Koala on this machine stopped: root stopped it before it finished';

export const AGENT_STOPPED = 'this machine\'s agent stopped before it finished';

const unreadWhy = (installId: string): string => `this machine's agent could not read its note of install ${installId}; it is marked failed`;

const noteOf = (placed: PlacedKoala, step: StepName): InstallNote =>
  ({ installId: placed.installId, instanceId: placed.instanceId, rootUrl: placed.rootUrl, stage: step.id, title: step.title });

const NOTE_UNKEPT = 'this machine could not keep its note of the install it works on';

interface Stage {
  at: InstallNote;
}

function notesStage(deps: KoalaInstallDeps, placed: PlacedKoala, stage: Stage): Reporter {
  const started = async (step: StepName): Promise<void> => {
    stage.at = noteOf(placed, step);
    await deps.notes.write(stage.at).catch((err: unknown) => deps.say(`${NOTE_UNKEPT} (${reasonOf(err)}); root still hears each stage`));
  };
  return { started, alreadyDone: () => undefined, line: () => undefined, done: () => undefined, failed: () => undefined };
}

async function tellRoot(note: InstallNote, deps: KoalaInstallDeps): Promise<void> {
  const root = rootProgress(rootUrlOf(note.rootUrl, koalaInstallProgressPath(note.installId)), deps.token, deps.fetch, { waiting: (why, seconds) => { deps.say(`root cannot be reached yet (${why}); telling it again in ${seconds} s`); }, ...(deps.reopening ? { reopening: deps.reopening } : {}) });
  try {
    await root.tell({ stage: note.stage, title: note.title, state: 'failed', why: boundedWhy(note.why ?? AGENT_STOPPED) });
  } catch (err) {
    if (!(err instanceof Hopeless)) throw err;
  }
}

const letGo = (deps: KoalaInstallDeps, installId: string): Promise<void> =>
  deps.notes.clear(installId).catch((err: unknown) => deps.say(`this machine could not let go of its note of install ${installId} (${reasonOf(err)})`));

async function endedUnheard(deps: KoalaInstallDeps, ended: InstallNote): Promise<void> {
  let untold: { err: unknown } | undefined;
  try {
    await tellRoot(ended, deps);
  } catch (err) {
    untold = { err };
  }
  if (!untold) {
    await letGo(deps, ended.installId);
    return;
  }
  deps.say(`root could not be told yet that putting Koala on this machine ended (${reasonOf(untold.err)}); it is told when this machine next connects`);
  await deps.notes.write(ended).catch((unkept: unknown) => deps.say(`${NOTE_UNKEPT} (${reasonOf(unkept)}), so root hears this install ended only when it asks for it again`));
}

export async function installKoala(placed: PlacedKoala, deps: KoalaInstallDeps, stop: AbortSignal = new AbortController().signal): Promise<void> {
  if (stop.aborted) {
    deps.say(STOPPED_LINE);
    return;
  }
  const own = deps.ownValues && await deps.cluster.exists(deps.ownValues) ? { file: deps.ownValues, yaml: await deps.cluster.read(deps.ownValues) } : undefined;
  const url = (own ? ownPublicUrl(own.yaml) : undefined) ?? koalaUrlOf(placed);
  const host = stoppableHost(deps.cluster, stop);
  const fetcher = stoppableFetch(deps.fetch, stop);
  const root = rootReporter(
    rootProgress(rootUrlOf(placed.rootUrl, koalaInstallProgressPath(placed.installId)), deps.token, fetcher, { waiting: (why, seconds) => { deps.say(`root cannot be reached yet (${why}); telling it again in ${seconds} s`); }, signal: stop, ...(deps.reopening ? { reopening: deps.reopening } : {}) }),
    { lines: true, ending: { stage: KOALA_INSTALL_LAST_STAGE, url, revision: () => releaseRevision({ cluster: machineChartCluster(host, deps.helm) }, { release: KOALA_RELEASE, namespace: KOALA_NAMESPACE }) } },
  );
  const stage: Stage = { at: noteOf(placed, KOALA_INSTALL_STEPS[0]!) };
  let failed: { err: unknown } | undefined;
  try {
    await withScratch('koala-install', async (work) => {
      if ((await deps.cluster.heldKoala())?.installId !== placed.installId) await deps.cluster.holdKoala(placed.instanceId, placed.installId);
      if (own) deps.say(`Koala takes this machine's own values from ${own.file}`);
      await runSteps(KOALA_INSTALL_STEPS, { placed, host, helm: deps.helm, fetch: fetcher, work, own }, quietOnceStopped(allReporters(saying(deps.say), notesReady(deps.cluster, placed), notesStage(deps, placed, stage), root), stop));
    });
  } catch (err) {
    failed = { err };
  }
  if (!failed) {
    await letGo(deps, placed.installId);
    deps.say(`Koala runs on this machine at ${url}`);
  } else if (stop.aborted || failed.err instanceof StepFailed) {
    await letGo(deps, placed.installId);
    if (stop.aborted) deps.say(STOPPED_LINE);
  } else {
    const why = `Koala could not be put on this machine: ${reasonOf(failed.err)}`;
    deps.say(why);
    await endedUnheard(deps, { ...stage.at, why });
  }
}

export interface KoalaPlacements {
  place(raw: unknown): boolean;
  stop(raw: unknown): Promise<void>;
  connected(): Promise<void>;
}

interface Running {
  instanceId: string;
  stop: AbortController;
  runs: number;
}

export function koalaPlacements(deps: KoalaInstallDeps): KoalaPlacements {
  let chain: Promise<void> = Promise.resolve();
  const running = new Map<string, Running>();
  const ended = new Set<string>();
  let unreadableTold = false;
  const unreadable = async (placed: PlacedKoala | undefined, err: unknown): Promise<'none' | 'told'> => {
    if (!placed || unreadableTold) return 'none';
    unreadableTold = true;
    deps.say(`this machine's agent could not read its note of the install it was working on: ${reasonOf(err)}`);
    await tellRoot({ ...noteOf(placed, KOALA_INSTALL_STEPS[0]!), why: unreadWhy(placed.installId) }, deps);
    ended.add(placed.installId);
    await deps.notes.discard();
    return 'told';
  };
  const telling = async (placed?: PlacedKoala): Promise<'none' | 'told' | { untold: string }> => {
    try {
      let note: InstallNote | undefined;
      try {
        note = await deps.notes.read();
      } catch (err) {
        return await unreadable(placed, err);
      }
      if (!note || (placed !== undefined && note.installId !== placed.installId)) return 'none';
      const held = await deps.cluster.heldKoala();
      if (held?.installId === note.installId && held.readyAt) {
        await letGo(deps, note.installId);
        return 'none';
      }
      await tellRoot(note, deps);
      ended.add(note.installId);
      await letGo(deps, note.installId);
      return 'told';
    } catch (err) {
      const untold = reasonOf(err);
      deps.say(`root could not be told yet that putting Koala on this machine ended (${untold}); it is told when this machine next connects`);
      return { untold };
    }
  };
  const after = (work: () => Promise<void>): Promise<void> => {
    chain = chain.then(work).catch((err: unknown) => deps.say(`Koala could not be removed from this machine: ${err instanceof Error ? err.message : String(err)}`));
    return chain;
  };
  return {
    place: (raw) => {
      const placed = placedFrom(raw);
      if (!placed) return false;
      for (const [installId, other] of running) if (installId !== placed.installId && other.instanceId === placed.instanceId) other.stop.abort();
      const entry = running.get(placed.installId) ?? { instanceId: placed.instanceId, stop: new AbortController(), runs: 0 };
      entry.runs += 1;
      running.set(placed.installId, entry);
      deps.say(`root asks for Koala on this machine (${placed.instanceId}, install ${placed.installId})`);
      void after(async () => {
        try {
          if (ended.has(placed.installId)) return;
          if (await telling(placed) !== 'none') return;
          await holding(deps.gate, 'putting Koala on this machine', () => installKoala(placed, deps, entry.stop.signal));
        } finally {
          entry.runs -= 1;
          if (entry.runs === 0 && running.get(placed.installId) === entry) running.delete(placed.installId);
        }
      });
      return true;
    },
    stop: (raw) => {
      const stop = koalaStopOf(raw);
      if (!stop) return Promise.resolve();
      running.get(stop.installId)?.stop.abort();
      return after(async () => undefined);
    },
    connected: () => after(async () => { await telling(); }),
  };
}
