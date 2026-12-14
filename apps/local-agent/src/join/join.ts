import path from 'node:path';
import type { Reopening } from '@koala/engine-core/reopening';
import { stopsWith } from '@koala/engine-core/stops-with';
import { allReporters, keptSudo, runSteps, StepFailed, terminalReporter, type CommandRunner, type Every, type Reporter, type StepName, type Terminal } from '@koala/provision';
import type { AdapterChoice } from '../agent-setup.js';
import { agentSearchPath } from './agent-path.js';
import { followInstall, type FollowEnd } from './follow-install.js';
import { folderProblem } from '../machine-config.js';
import { joinArgsOf, JoinUsage, type JoinArgs } from './args.js';
import { joinedOf, type JoinContext } from './context.js';
import type { JoinHost } from './host.js';
import { joinPins, type JoinPins } from './pins.js';
import { JoinStopped, planJoin } from './plan.js';
import { keepAgentsNotSetUp } from './steps/join-root.js';
import { stopRunningAgent } from './steps/service.js';
import { machineClientOf } from '@koala/engine-core/root-client';
import { joinRootReporter } from '../root-progress.js';

export interface JoinAsking {
  yesNo(question: string): Promise<boolean>;
  text(question: string, offered: string): Promise<string>;
}

export interface JoinDeps {
  host: JoinHost;
  commands: CommandRunner;
  terminal: Terminal;
  ask: JoinAsking;
  agentDir: string;
  node: string;
  setUpAgents(choice: AdapterChoice, folder: string, agentPath: string): Promise<void>;
  rootReporter?: (url: string, code: string) => Reporter;
  pins?: (args: JoinArgs) => JoinPins;
  every?: Every;
  onInterrupt?: (stop: () => void) => () => void;
  followReopening?: Reopening;
  rootReopening?: Reopening;
  onStop?: (stop: (signal: string) => void) => () => void;
}

const BOLD = (terminal: Terminal, text: string): string => (terminal.isTTY ? `\u001b[1m${text}\u001b[0m` : text);

async function folderOf(args: JoinArgs, deps: JoinDeps, say: (line: string) => void): Promise<string> {
  const offered = path.join(deps.host.home, 'koala');
  const given = args.folder ?? (args.yes ? offered : await deps.ask.text('Which folder may Koala work in?', offered));
  const expanded = given === '~' || given.startsWith('~/') ? path.join(deps.host.home, given.slice(1)) : given;
  const folder = path.resolve(expanded);
  const problem = folderProblem(folder, deps.host.home);
  if (problem) throw new JoinStopped(problem);
  await deps.host.makeFolder(folder);
  say(`Koala works in ${folder}, and nowhere else`);
  return folder;
}

const FOLLOWED_EXIT: Record<Exclude<FollowEnd, 'none'>, number> = { ready: 0, failed: 1, stopped: 1, interrupted: 130 };

async function followKoala(args: JoinArgs, token: () => Promise<string>, deps: JoinDeps, say: (line: string) => void, section: (title: string) => void): Promise<FollowEnd> {
  const watching = new AbortController();
  const release = deps.onInterrupt?.(() => { watching.abort(new Error('the person stopped watching')); });
  try {
    const end = await followInstall({ rootUrl: args.url, token, fetch: deps.host.fetch, say, section, interrupted: watching.signal, ...(deps.followReopening ? { reopening: deps.followReopening } : {}) });
    if (end === 'interrupted') say('Putting Koala on this machine carries on; My Machines shows it');
    return end;
  } finally {
    release?.();
  }
}

interface StageTracking {
  reporter: Reporter;
  stopped(why: string): Promise<void>;
}

function trackedStage(root: Reporter, stoppedBy: () => string | undefined): StageTracking {
  let at: { step: StepName; finished: boolean } | undefined;
  const told = (step: StepName, finished: boolean) => { at = { step, finished }; };
  return {
    reporter: {
      started: (step) => {
        const signal = stoppedBy();
        if (signal) throw new JoinSignalled(signal);
        told(step, false);
        return root.started(step);
      },
      alreadyDone: (step) => { told(step, true); return root.alreadyDone(step); },
      line: (step, text) => { root.line(step, text); },
      done: (step) => { told(step, true); return root.done(step); },
      failed: (step, failure) => {
        at = undefined;
        const signal = stoppedBy();
        return root.failed(step, signal ? new StepFailed(step.id, step.title, JOIN_STOPPED_BY(signal), failure.tail) : failure);
      },
    },
    stopped: async (why) => {
      const was = at;
      if (!was) return;
      const said = was.finished ? `after ${was.step.title} was done, the join stopped: ${why}` : why;
      await root.failed(was.step, new StepFailed(was.step.id, was.step.title, said, []));
    },
  };
}

export const JOIN_STOPPED_BY = (signal: string): string => `the join was stopped on this machine (${signal}) before it finished`;

class JoinSignalled extends Error {
  constructor(readonly signal: string) {
    super(JOIN_STOPPED_BY(signal));
  }
}

export async function runJoin(argv: readonly string[], deps: JoinDeps): Promise<number> {
  const out = (text: string): void => { deps.terminal.write(text); };
  const say = (line: string): void => out(`  ${line}\n`);
  const section = (title: string): void => out(`\n${BOLD(deps.terminal, title)}\n`);
  let args: JoinArgs;
  try {
    args = joinArgsOf(argv);
  } catch (err) {
    if (!(err instanceof JoinUsage)) throw err;
    say(err.message);
    return 2;
  }
  if (deps.host.uid === 0) {
    say('run this as yourself, not root: the agents it finds are yours');
    return 1;
  }
  const commands = keptSudo(deps.commands, { lost: say, ...(deps.every ? { every: deps.every } : {}) });
  const ask = { yesNo: (question: string) => (args.yes ? Promise.resolve(true) : deps.ask.yesNo(question)) };
  let tracking: StageTracking | undefined;
  const stop = new AbortController();
  let stoppedBy: string | undefined;
  const release = deps.onStop?.((signal) => {
    stoppedBy ??= signal;
    stop.abort();
  });
  const stopped = new Promise<void>((done) => {
    if (stop.signal.aborted) done();
    else stop.signal.addEventListener('abort', () => done(), { once: true });
  });
  const goOn = (): void => { if (stoppedBy) throw new JoinSignalled(stoppedBy); };
  const unlessStopped = async <T>(work: Promise<T>): Promise<T> => {
    const ended = await Promise.race([work.then((value) => ({ value })), stopped.then(() => undefined)]);
    if (!ended) throw new JoinSignalled(stoppedBy ?? 'a signal');
    return ended.value;
  };
  const stepping = <T>(work: () => Promise<T>): Promise<T> => stopsWith(stop.signal, work);
  try {
    goOn();
    section('Checking this machine');
    const folder = await unlessStopped(folderOf(args, deps, say));
    const agentPath = await unlessStopped(agentSearchPath(deps.host, commands, say));
    const ctx: JoinContext = { args, host: deps.host, commands, pins: (deps.pins ?? ((given) => joinPins(given.k3sMirror)))(args), folder, agentDir: deps.agentDir, node: deps.node, agentPath };
    const plan = await unlessStopped(planJoin(ctx, ask, say));
    goOn();
    tracking = trackedStage((deps.rootReporter ?? joinRootReporter(deps.host.fetch, say, deps.rootReopening))(args.url, args.code), () => stoppedBy);
    const reporter = allReporters(tracking.reporter, terminalReporter(deps.terminal));
    await stepping(() => stopRunningAgent(ctx, say));
    goOn();
    await stepping(() => runSteps(plan.steps, ctx, reporter));
    goOn();
    section('Coding agents on this machine');
    const notSetUp = await stepping(() => deps.setUpAgents(args.adapters, folder, ctx.agentPath).then(() => undefined, (err: Error) => err.message));
    goOn();
    if (notSetUp) {
      await keepAgentsNotSetUp(ctx, notSetUp);
      say(`The coding agents are not set up: ${notSetUp}. My Machines shows them so; run this command again to set them up.`);
    }
    const { service } = plan;
    if (service) {
      await stepping(() => runSteps([service], ctx, reporter));
      release?.();
      const joined = joinedOf(ctx);
      const client = machineClientOf({ rootUrl: joined.rootUrl, deviceId: joined.deviceId, key: joined.key, reach: deps.host.fetch });
      const followed = await followKoala(args, () => client.token(), deps, say, section);
      if (followed !== 'none') return FOLLOWED_EXIT[followed];
    } else {
      section('Start it with');
      say(`${deps.node} ${path.join(deps.agentDir, 'agent.mjs')}`);
    }
    section('Done');
    say('This machine shows on My Machines in a moment, with the coding agents it found.');
    return 0;
  } catch (err) {
    const signal = stoppedBy;
    if (err instanceof StepFailed && !signal) return 1;
    commands.end();
    const why = signal ? JOIN_STOPPED_BY(signal) : (err as Error).message;
    say(err instanceof JoinStopped && !signal ? err.message : `stopped: ${why}`);
    await tracking?.stopped(why).catch((told: Error) => say(`root could not be told the join stopped: ${told.message}`));
    return signal ? 130 : 1;
  } finally {
    release?.();
    commands.end();
  }
}
