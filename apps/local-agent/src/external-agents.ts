import { basename } from 'node:path';
import {
  EXTERNAL_SEGMENT_MS, machineAgentProblem,
  type ExternalAgentAsk, type MachineAgent, type ExternalAgentStepArgs, type ExternalAgentStepResult, type ExternalAgentWireEvent, type ExternalServedTool, type ExternalToolCall,
} from '@koala/engine-core';
import { randomUUID } from 'node:crypto';
import { insideRoot, modelName, openAcpSession, type AcpLaunch, type AcpSession, type PermissionAnswer } from './acp-session.js';
import type { Confined } from './confinement.js';
import type { LocalMcpServer, LocalTool, Mounted } from './local-mcp.js';
import type { IdleGate, Release } from './idle-gate.js';
import { folderInside } from './workspace-path.js';

export const KOALA_TOOLS_INSTRUCTIONS = 'Koala\'s own tools, served to you for this session. Each runs in Koala exactly as it would for Koala itself, so a proposal becomes a card for the person, and a call that changes something may wait for the person to allow it.';

export const TOOLS_LINE = 'Koala\'s tools are served to you through the MCP server named koala. When your instructions name one of Koala\'s tools, call it there; do not describe calling it, and do not do its work another way. Some of them take a long time: a call still running after a couple of minutes answers with a job id instead of its result, and keeps running in Koala; call wait_for with that job until it gives you the result, rather than calling the tool again.';

export const CALL_ANSWER_MS = 150_000;

export const JOB_WAIT_MS = 150_000;

export const WAIT_FOR = 'wait_for';

export const stillRunning = (tool: string, job: string): string =>
  `${tool} is still running in Koala as job ${job}. Call ${WAIT_FOR} with job "${job}" to get its result; do not call ${tool} again for it.`;

export const HEARTBEAT_EVERY_MS = 5000;

export const KOALA_SERVER = 'koala';

export function servesCall(served: readonly { name: string }[], tool: { title: string; kind: string }): boolean {
  if (tool.kind !== 'other') return false;
  const called = tool.title.trim().split(/\s/)[0] ?? '';
  return served.some((tool) => [`${KOALA_SERVER}_${tool.name}`, `mcp__${KOALA_SERVER}__${tool.name}`, `${KOALA_SERVER}.${tool.name}`, `${KOALA_SERVER}/${tool.name}`].includes(called));
}

const WORKING_DIR_FIELDS = ['workingDir', 'working_dir', 'WorkingDirectory', 'cwd', 'Cwd'];

export const workspaceLine = (folder: string): string =>
  `Your folder is ${folder}. Run every command from it (cd into it first) and keep every file you write inside it; nothing outside it is yours to change. You can read the rest of the person's home, except the places Koala knows keep secrets and the folders the person hid. A secret kept anywhere else can be read: do not look for one, and never print or send one you come across.`;

const fieldOf = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  for (const field of WORKING_DIR_FIELDS) {
    const found = (value as Record<string, unknown>)[field];
    if (typeof found === 'string' && found) return found;
  }
  return undefined;
};

export function workingDirOf(tool: { input?: unknown; output?: string | undefined }): string | undefined {
  const fromInput = fieldOf(tool.input);
  if (fromInput) return fromInput;
  if (!tool.output?.trimStart().startsWith('{')) return undefined;
  try {
    return fieldOf(JSON.parse(tool.output));
  } catch {
    return undefined;
  }
}

export type ExternalAgentLaunches = Record<string, AcpLaunch>;

interface Live {
  session: AcpSession;
  mounted?: Mounted | undefined;
  events: ExternalAgentWireEvent[];
  ask?: { ask: ExternalAgentAsk; answer: (answer: PermissionAnswer) => void } | undefined;
  calls: ExternalToolCall[];
  held: Map<string, { resolve: (content: string) => void; reject: (err: Error) => void }>;
  jobs: Map<string, Promise<{ content: string } | { error: Error }>>;
  ended?: { stopReason: string } | { error: string } | undefined;
  wake: () => void;
  release?: Release | undefined;
  workflowId?: string | undefined;
  program?: string | undefined;
}

interface Opening {
  agent: string;
  live: Pick<Live, 'events'>;
  started: Promise<Live | ExternalAgentStepResult>;
  stop: AbortController;
  workflowId?: string | undefined;
  program: string;
  waitsFor: () => string;
}

const isLive = (settled: Live | ExternalAgentStepResult): settled is Live => 'session' in settled;

export interface ExternalAgentSessionsOptions {
  rootDir: string;
  launches?: ExternalAgentLaunches | undefined;
  segmentMs?: number | undefined;
  mcp?: LocalMcpServer | undefined;
  callAnswerMs?: number | undefined;
  jobWaitMs?: number | undefined;
  gate?: IdleGate | undefined;
  onRunsChanged?: ((runIds: string[]) => void) | undefined;
  confined?: Confined | undefined;
}

const NOT_ANSWERED = 'the run that offered this tool stopped before it answered';

export function runOfSession(key: string): string {
  const parts = key.split(':');
  return parts.length > 2 ? parts.slice(0, -2).join(':') : key;
}

function releaseHeld(live: Pick<Live, 'held' | 'calls' | 'jobs'>, why: string): void {
  for (const held of live.held.values()) held.reject(new Error(why));
  live.held.clear();
  live.calls.splice(0);
  live.jobs.clear();
}

const within = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => resolve(undefined), ms);
  promise.then(
    (value) => { clearTimeout(timer); resolve(value); },
    (err: unknown) => { clearTimeout(timer); reject(err); },
  );
});

export class ExternalAgentSessions {
  private readonly live = new Map<string, Live>();
  private readonly opening = new Map<string, Opening>();
  private launches: ExternalAgentLaunches = {};
  private reported: readonly MachineAgent[] = [];
  private readonly reports = new Set<() => void>();
  private looked = false;
  private found: Promise<string | undefined>;
  private find: (failure: string | undefined) => void = () => {};

  constructor(private readonly options: ExternalAgentSessionsOptions) {
    this.found = new Promise((resolve) => { this.find = resolve; });
    if (options.launches) this.setLaunches(options.launches, []);
  }

  agents(): string[] {
    return Object.keys(this.launches).sort();
  }

  setLaunches(launches: ExternalAgentLaunches, agents: readonly MachineAgent[]): void {
    this.launches = { ...launches };
    this.reported = [...agents];
    this.looked = true;
    this.settle(undefined);
    for (const heard of [...this.reports]) heard();
  }

  private checking(agent: string): boolean {
    return this.reported.some((reported) => reported.id === agent && reported.state === 'checking');
  }

  private untilChecked(agent: string, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const heard = (): void => {
        if (!signal.aborted && this.checking(agent)) return;
        this.reports.delete(heard);
        signal.removeEventListener('abort', heard);
        resolve(!signal.aborted);
      };
      this.reports.add(heard);
      signal.addEventListener('abort', heard);
      heard();
    });
  }

  private launchProblem(agent: string, notFound: string | undefined): string | undefined {
    const reported = this.reported.find((candidate) => candidate.id === agent);
    const launch = this.launches[agent];
    const problem = reported ? machineAgentProblem(reported, 'this machine', Boolean(launch?.signIn)) : undefined;
    if (problem) return problem;
    if (launch) return undefined;
    if (notFound) return notFound;
    const known = this.agents();
    return `this machine has no agent called ${agent}${known.length ? ` (it has ${known.join(', ')})` : ''}`;
  }

  notFound(why: string): void {
    if (this.looked) return;
    this.settle(`this machine could not find its agents: ${why}`);
  }

  private settle(failure: string | undefined): void {
    this.find(failure);
    this.found = Promise.resolve(failure);
  }

  openKeys(): string[] {
    return [...new Set([...this.live.keys(), ...this.opening.keys()])];
  }

  openRuns(): string[] {
    return [...new Set(this.openKeys().map(runOfSession))].sort();
  }

  async closeRun(runId: string): Promise<number> {
    const keys = this.openKeys().filter((key) => runOfSession(key) === runId);
    await Promise.all(keys.map((key) => this.shut(key)));
    if (keys.length) this.runsChanged();
    return keys.length;
  }

  async stopWorkflows(workflowIds: readonly string[]): Promise<string[]> {
    const named = new Set(workflowIds);
    const keys = [...this.live.entries(), ...this.opening.entries()].filter(([, held]) => held.workflowId !== undefined && named.has(held.workflowId)).map(([key]) => key);
    const killed = await Promise.all([...new Set(keys)].map((key) => this.shut(key, 'kill')));
    if (keys.length) this.runsChanged();
    return [...new Set(killed.flatMap((program) => (program ? [program] : [])))];
  }

  private async shut(key: string, ending: 'close' | 'kill' = 'close'): Promise<string | undefined> {
    const opening = this.opening.get(key);
    if (opening) {
      this.opening.delete(key);
      opening.stop.abort();
      if (!isLive(await opening.started)) return opening.program;
    }
    const live = this.live.get(key);
    if (!live) return undefined;
    this.live.delete(key);
    releaseHeld(live, NOT_ANSWERED);
    live.ask?.answer({ cancelled: true });
    live.ask = undefined;
    live.mounted?.unmount();
    await (ending === 'kill' ? live.session.kill() : live.session.close()).finally(() => live.release?.());
    return live.program;
  }

  private runsChanged(): void {
    this.options.onRunsChanged?.(this.openRuns());
  }

  async step(args: ExternalAgentStepArgs, beat: () => void = () => {}, workflowId?: string): Promise<ExternalAgentStepResult> {
    const { op } = args;
    if (op.kind === 'open') return this.open(args.key, args.agent, op, beat, workflowId);
    const opening = this.opening.get(args.key);
    if (opening) return this.whileOpening(args, opening, beat);
    const live = this.live.get(args.key);
    if (!live) return { state: 'failed', error: 'that session is no longer open on this machine', events: [] };
    if (op.kind === 'close') {
      await this.shut(args.key);
      this.runsChanged();
      return { ...this.about(live), state: 'closed', events: live.events.splice(0) };
    }
    const answers = op.kind === 'result' ? [op] : op.kind === 'results' ? op.results : [];
    for (const answer of answers) {
      const held = live.held.get(answer.callId);
      live.held.delete(answer.callId);
      if (!held) continue;
      if (answer.ok) held.resolve(answer.content);
      else held.reject(new Error(answer.content));
    }
    if (op.kind === 'cancel') {
      releaseHeld(live, 'the run was cancelled');
      live.ask?.answer({ cancelled: true });
      live.ask = undefined;
      await live.session.cancel();
    }
    if (op.kind === 'prompt') {
      if (!live.ended) return { ...this.about(live), state: 'failed', error: 'the agent is still working on its last prompt', events: live.events.splice(0) };
      live.ended = undefined;
      live.session.prompt(op.text).then(
        (reply) => { live.ended = { stopReason: reply.stopReason }; },
        (err: unknown) => { live.ended = { error: (err as Error).message }; },
      ).finally(() => live.wake());
    }
    if (op.kind === 'answer' && live.ask) {
      const pending = live.ask;
      live.ask = undefined;
      pending.answer(op.optionId ? { optionId: op.optionId } : { cancelled: true });
    }
    return this.segment(live, beat, op.kind === 'continue' ? op.within : undefined);
  }

  async closeAll(): Promise<void> {
    const openings = [...this.opening.values()];
    this.opening.clear();
    for (const opening of openings) opening.stop.abort();
    await Promise.all(openings.map((opening) => opening.started));
    const open = [...this.live.values()];
    this.live.clear();
    for (const live of open) {
      releaseHeld(live, NOT_ANSWERED);
      live.mounted?.unmount();
    }
    await Promise.all(open.map((live) => live.session.close().finally(() => live.release?.())));
    if (open.length || openings.length) this.runsChanged();
  }

  private async open(key: string, agent: string, op: Extract<ExternalAgentStepArgs['op'], { kind: 'open' }>, beat: () => void, workflowId: string | undefined): Promise<ExternalAgentStepResult> {
    if (this.live.has(key) || this.opening.has(key)) return { state: 'failed', error: 'that session is already open on this machine', events: [] };
    const notFound = await this.found;
    const checked = !this.checking(agent);
    const refused = checked ? this.launchProblem(agent, notFound) : undefined;
    if (refused) return { state: 'failed', error: refused, events: [] };
    let waitsFor = checked ? 'the person to sign it in' : 'its check to end';
    const cwd = await folderInside(this.options.rootDir, op.path ?? '.');
    if (!cwd) return { state: 'failed', error: `${op.path} is outside this machine's folder`, events: [] };

    const live: Partial<Live> & Pick<Live, 'events' | 'wake' | 'calls' | 'held' | 'jobs'> = { events: [], calls: [], held: new Map(), jobs: new Map(), wake: () => {} };
    const strays = new Set<string>();
    let linkShown: () => void = () => {};
    const waitsForPerson = new Promise<'waits'>((resolve) => { linkShown = () => resolve('waits'); });
    const watch = (event: ExternalAgentWireEvent) => {
      live.events.push(event);
      if (event.type === 'sign-in') linkShown();
      if (event.type !== 'tool' || strays.has(event.tool.callId)) return;
      const workingDir = workingDirOf(event.tool);
      if (!workingDir || insideRoot(cwd, workingDir)) return;
      strays.add(event.tool.callId);
      live.events.push({ type: 'stray', callId: event.tool.callId, title: event.tool.title, workingDir, folder: cwd });
    };
    const offered = (op.tools ?? []).map((tool): LocalTool => this.serve(live, tool));
    const served = offered.length ? [...offered, this.waitFor(live)] : offered;
    const mounted = this.options.mcp && served.length ? this.options.mcp.mount(served, KOALA_TOOLS_INSTRUCTIONS) : undefined;
    const stop = new AbortController();
    const release = this.options.gate?.hold(`a session of ${agent}`);
    const program = basename(this.launches[agent]?.command ?? this.reported.find((reported) => reported.id === agent)?.command ?? agent);
    const given = (error: string): ExternalAgentStepResult => {
      mounted?.unmount();
      release?.();
      return { state: 'failed', error, events: [] };
    };
    const begin = async (): Promise<Live | ExternalAgentStepResult> => {
      if (!checked) {
        if (!(await this.untilChecked(agent, stop.signal))) return given(`the run was stopped while ${agent} waited for its check to end`);
        const problem = this.launchProblem(agent, undefined);
        if (problem) return given(problem);
        waitsFor = 'the person to sign it in';
      }
      const launch = this.launches[agent]!;
      let session: AcpSession;
      try {
        session = await openAcpSession({
          launch,
          agent,
          cwd,
          confined: this.options.confined,
          signal: stop.signal,
          ...(mounted ? { mcpServers: [{ type: 'http', name: KOALA_SERVER, url: mounted.url, headers: [] }] } : {}),
          ...(op.resume ? { resume: op.resume } : {}),
          onEvent: watch,
          onPermission: (ask) => {
            const allow = ask.options.find((option) => option.kind === 'allow_once');
            if (allow && servesCall(served, ask.tool)) return Promise.resolve({ optionId: allow.optionId });
            return new Promise<PermissionAnswer>((resolve) => {
              live.ask = { ask, answer: resolve };
              live.wake();
            });
          },
        });
      } catch (err) {
        return given((err as Error).message);
      }
      const opened = Object.assign(live, { session, mounted, workflowId, program }) as Live;

      if (op.model) {
        try {
          await session.setModel(op.model);
        } catch (err) {
          await session.close();
          return given((err as Error).message);
        }
      }

      if (op.mode && session.modes && op.mode !== session.modes.current) {
        if (!session.modes.available.some((mode) => mode.id === op.mode)) {
          await session.close();
          return given(`${agent} has no ${op.mode} mode (it has ${session.modes.available.map((mode) => mode.id).join(', ')})`);
        }
        try {
          await session.setMode(op.mode);
        } catch (err) {
          await session.close();
          return given((err as Error).message);
        }
      }

      this.live.set(key, opened);
      opened.release = release;
      this.runsChanged();
      const opening = [workspaceLine(cwd), mounted ? TOOLS_LINE : '', op.context].filter(Boolean).join('\n\n');
      const text = session.resumed ? op.brief : `${opening}\n\n${op.brief}`;
      session.prompt(text).then(
        (reply) => { opened.ended = { stopReason: reply.stopReason }; },
        (err: unknown) => { opened.ended = { error: (err as Error).message }; },
      ).finally(() => opened.wake());
      return opened;
    };
    const started = begin();

    const first = checked ? await Promise.race([started, waitsForPerson]) : 'waits';
    if (first !== 'waits') return isLive(first) ? this.segment(first, beat) : first;
    this.opening.set(key, { agent, live, started, stop, workflowId, program, waitsFor: () => waitsFor });
    this.runsChanged();
    return { state: 'running', events: live.events.splice(0) };
  }

  private async whileOpening(args: ExternalAgentStepArgs, opening: Opening, beat: () => void): Promise<ExternalAgentStepResult> {
    const { key, op } = args;
    if (op.kind === 'cancel' || op.kind === 'close') {
      opening.stop.abort();
      const ended = await opening.started;
      this.opening.delete(key);
      if (isLive(ended)) return this.step(args, beat);
      this.runsChanged();
      return { state: 'failed', error: `the run was stopped while ${opening.agent} waited for ${opening.waitsFor()}`, events: opening.live.events.splice(0) };
    }
    const settled = await this.untilStarted(opening, beat, op.kind === 'continue' ? op.within : undefined);
    if (!settled) return { state: 'running', events: opening.live.events.splice(0) };
    this.opening.delete(key);
    if (isLive(settled)) return this.step(args, beat);
    this.runsChanged();
    return { ...settled, events: opening.live.events.splice(0) };
  }

  private untilStarted(opening: Opening, beat: () => void, within?: number): Promise<Live | ExternalAgentStepResult | undefined> {
    return this.paced<Live | ExternalAgentStepResult | undefined>(beat, within, (done) => { void opening.started.then(done); }, () => undefined);
  }

  private segment(live: Live, beat: () => void, within?: number): Promise<ExternalAgentStepResult> {
    const ended = (): ExternalAgentStepResult => {
      live.wake = () => {};
      return this.result(live);
    };
    return this.paced(beat, within, (done) => {
      const ready = () => Boolean(live.ask || live.calls.length || live.ended);
      live.wake = () => { if (ready()) done(ended()); };
      if (ready()) done(ended());
    }, ended);
  }

  private paced<T>(beat: () => void, within: number | undefined, waiting: (done: (value: T) => void) => void, timedOut: () => T): Promise<T> {
    const limit = Math.min(this.options.segmentMs ?? EXTERNAL_SEGMENT_MS, within ?? Number.POSITIVE_INFINITY);
    return new Promise((resolve) => {
      let settled = false;
      const done = (value: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(beating);
        resolve(value);
      };
      const timer = setTimeout(() => done(timedOut()), limit);
      const beating = setInterval(beat, Math.min(HEARTBEAT_EVERY_MS, limit / 2));
      waiting(done);
    });
  }

  private result(live: Live): ExternalAgentStepResult {
    const base = { ...this.about(live), events: live.events.splice(0) };
    if (live.ask) return { ...base, state: 'asks', ask: live.ask.ask };
    const calls = live.calls.splice(0);
    if (calls.length) return { ...base, state: 'calls', calls };
    if (live.ended && 'error' in live.ended) return { ...base, state: 'failed', error: live.ended.error };
    if (live.ended) return { ...base, state: 'ended', stopReason: live.ended.stopReason };
    return { ...base, state: 'running' };
  }

  private about(live: Live) {
    const models = live.session.models;
    return {
      identity: live.session.identity,
      sessionId: live.session.sessionId,
      ...(models ? { model: { id: models.current, name: modelName(models) ?? models.current } } : {}),
    };
  }

  private serve(live: Pick<Live, 'calls' | 'held' | 'wake' | 'jobs'>, tool: ExternalServedTool): LocalTool {
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      run: async (args) => {
        const callId = randomUUID();
        const answered = new Promise<string>((resolve, reject) => {
          live.held.set(callId, { resolve, reject });
          live.calls.push({ callId, name: tool.name, arguments: JSON.stringify(args) });
          live.wake();
        });
        const settled = answered.then((content) => ({ content }), (error: Error) => ({ error }));
        const done = await within(settled, this.options.callAnswerMs ?? CALL_ANSWER_MS);
        if (!done) {
          live.jobs.set(callId, settled);
          return stillRunning(tool.name, callId);
        }
        if ('error' in done) throw done.error;
        return done.content;
      },
    };
  }

  private waitFor(live: Pick<Live, 'jobs'>): LocalTool {
    return {
      name: WAIT_FOR,
      description: 'Waits for a Koala tool call that is still running, given the job its first answer named, and gives you its result. If it is still running after a couple of minutes, it says so; call it again.',
      inputSchema: { type: 'object', properties: { job: { type: 'string', description: 'The job id a call answered with.' } }, required: ['job'] },
      run: async (args) => {
        const job = String(args.job ?? '');
        const pending = live.jobs.get(job);
        if (!pending) throw new Error(`there is no running job ${job}; it may already have been collected`);
        const done = await within(pending, this.options.jobWaitMs ?? JOB_WAIT_MS);
        if (!done) return `job ${job} is still running in Koala; call ${WAIT_FOR} with it again.`;
        live.jobs.delete(job);
        if ('error' in done) throw done.error;
        return done.content;
      },
    };
  }
}
