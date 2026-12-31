import { constants, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { nodeProcesses } from '@koala/engine-core/node-processes';
import { confinementProblem, type ConfinementCheck } from './confinement-problem.js';
import { present } from './file-present.js';
import os from 'node:os';
import path from 'node:path';
import type { MachineAgent, MachineAgentState, ManualMachineAgent } from '@koala/engine-core';
import type { Named } from '@koala/engine-core/processes';
import type { AcpLaunch, AcpProbe, AgentStart } from './acp-session.js';
import { signInFolderProblem } from './agent-reach.js';
import { reachSaid, type ReachSaid } from './home-reach.js';
import type { PinnedAgentId } from './agent-pins.js';

export interface AgentInstall {
  pin: PinnedAgentId;
  into: string;
}

export interface KnownAgent {
  id: string;
  title: string;
  launches: AcpLaunch[];
  cli?: string | undefined;
  setUp?: string[] | undefined;
  adapter?: string | undefined;
  install?: AgentInstall | undefined;
  offered?: boolean | undefined;
}

const AGENTS_HOME = '~/.local/share/koala/agents';
export const ANTIGRAVITY_HOME = `${AGENTS_HOME}/antigravity-acp`;
const CLAUDE_HOME = `${AGENTS_HOME}/claude-agent-acp`;
const CODEX_HOME = `${AGENTS_HOME}/codex-acp`;
const GOOSE_HOME = `${AGENTS_HOME}/goose`;
const ANTIGRAVITY_ARGS = process.platform === 'linux' ? ['--uid='] : [];

export const KNOWN_AGENTS: readonly KnownAgent[] = [
  { id: 'gemini', title: 'Gemini CLI', launches: [{ command: 'gemini', args: ['--acp'] }, { command: 'gemini', args: ['--experimental-acp'] }] },
  {
    id: 'antigravity',
    title: 'Antigravity',
    launches: [{ command: 'agy_acp_server.par', args: ANTIGRAVITY_ARGS }, { command: `${ANTIGRAVITY_HOME}/agy_acp_server.par`, args: ANTIGRAVITY_ARGS }],
    cli: 'agy',
    setUp: ['~/.gemini/antigravity-acp', '~/.gemini/antigravity', '~/.antigravity-ide', '~/.antigravity'],
    adapter: "Google's Antigravity ACP server",
    install: { pin: 'antigravity-acp', into: ANTIGRAVITY_HOME },
  },
  {
    id: 'claude',
    title: 'Claude Code',
    launches: [{ command: 'claude-agent-acp', args: [] }, { command: 'claude-code-acp', args: [] }, { command: `${CLAUDE_HOME}/claude-agent-acp`, args: [] }],
    cli: 'claude',
    adapter: '@agentclientprotocol/claude-agent-acp',
    install: { pin: 'claude-agent-acp', into: CLAUDE_HOME },
  },
  {
    id: 'codex',
    title: 'Codex',
    launches: [{ command: 'codex-acp', args: [] }, { command: `${CODEX_HOME}/node_modules/.bin/codex-acp`, args: [] }],
    cli: 'codex',
    adapter: '@agentclientprotocol/codex-acp',
    install: { pin: 'codex-acp', into: CODEX_HOME },
  },
  {
    id: 'goose',
    title: 'Goose',
    launches: [{ command: 'goose', args: ['acp'] }, { command: `${GOOSE_HOME}/goose`, args: ['acp'] }],
    adapter: 'Goose',
    install: { pin: 'goose', into: GOOSE_HOME },
    offered: true,
  },
];

export type AgentState = MachineAgentState;
export type FoundAgent = MachineAgent;
export type ManualAgent = ManualMachineAgent;

export interface DiscoveryDeps {
  which(command: string): Promise<string | undefined>;
  exists(place: string): Promise<boolean>;
  refused(): Promise<string | undefined>;
  probe(launch: AcpLaunch, agent: string): Promise<AcpProbe>;
  reach(hides: readonly string[]): ReachSaid;
}

const AGENT_ID = /^[a-z][a-z0-9-]{0,39}$/;

export function manualAgentsFrom(raw: unknown): ManualAgent[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): ManualAgent[] => {
    const candidate = entry as Partial<ManualAgent> | null;
    if (!candidate || typeof candidate.id !== 'string' || !AGENT_ID.test(candidate.id)) return [];
    if (typeof candidate.command !== 'string' || !candidate.command.trim()) return [];
    const args = Array.isArray(candidate.args) ? candidate.args.filter((arg): arg is string => typeof arg === 'string') : [];
    const signInFolder = typeof candidate.signInFolder === 'string' ? candidate.signInFolder.trim() : '';
    return [{ id: candidate.id, ...(typeof candidate.title === 'string' && candidate.title.trim() ? { title: candidate.title.trim() } : {}), command: candidate.command.trim(), args, ...(signInFolder ? { signInFolder } : {}) }];
  });
}

export interface AgentSettings {
  manual: ManualAgent[];
  signIns: Record<string, string>;
  hiddenFolders: string[];
}

export const NO_AGENT_SETTINGS: AgentSettings = { manual: [], signIns: {}, hiddenFolders: [] };

export const hidesOf = ({ manual, hiddenFolders }: AgentSettings, env: Named = process.env, home: string = os.homedir()): string[] => [
  ...hiddenFolders,
  ...manual.flatMap(({ id, signInFolder }) => (signInFolder && signInFolderProblem(id, signInFolder, env, home) === undefined ? [signInFolder] : [])),
];

const signInsFrom = (raw: unknown): Record<string, string> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((entry): entry is [string, string] => AGENT_ID.test(entry[0]) && typeof entry[1] === 'string' && entry[1].length > 0));
};

export function agentSettingsOf(answer: unknown): AgentSettings {
  const record = (answer ?? {}) as { error?: unknown; manual?: unknown; signIns?: unknown; hiddenFolders?: unknown };
  if (typeof record.error === 'string') throw new Error(`Koala could not say which agents were added to this machine by hand, how they sign in or which folders are hidden: ${record.error}`);
  const { hiddenFolders } = record;
  if (!Array.isArray(hiddenFolders) || !hiddenFolders.every((folder) => typeof folder === 'string')) throw new Error('Koala did not say which folders of this machine are hidden');
  return { manual: manualAgentsFrom(record.manual), signIns: signInsFrom(record.signIns), hiddenFolders };
}

export const expandHome = (command: string): string => (command === '~' || command.startsWith('~/') ? path.join(os.homedir(), command.slice(1)) : command);

const executable = (file: string): Promise<boolean> => present(file, constants.X_OK);

export async function onPath(command: string, envPath: string | undefined = process.env.PATH): Promise<string | undefined> {
  const expanded = expandHome(command);
  if (expanded.includes('/')) return (await executable(expanded)) ? path.resolve(expanded) : undefined;
  for (const dir of (envPath ?? '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, expanded);
    if (await executable(candidate)) return candidate;
  }
  return undefined;
}

const textIfThere = async (file: string): Promise<string | undefined> => (await present(file) ? readFile(file, 'utf8') : undefined);

export interface ThisComputer extends Omit<ConfinementCheck, 'read'> {
  env: Named;
}

const thisComputer = (): ThisComputer => ({ platform: process.platform, home: os.homedir(), env: process.env, processes: nodeProcesses });

export const systemDeps = (folder: string, probe: (launch: AcpLaunch, cwd: string, start: AgentStart) => Promise<AcpProbe>, searched: string | undefined, { env, ...computer }: ThisComputer = thisComputer()): DiscoveryDeps => ({
  which: (command) => onPath(command, searched),
  exists: (place) => present(expandHome(place)),
  refused: () => confinementProblem({ ...computer, read: textIfThere }),
  probe: async (launch, agent) => {
    await mkdir(folder, { recursive: true });
    const empty = await mkdtemp(path.join(folder, '.koala-check-'));
    try {
      return await probe(launch, empty, { agent });
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  },
  reach: (hides) => reachSaid({ home: computer.home, env, hides }),
});

interface Candidate {
  agent: FoundAgent;
  launches: AcpLaunch[];
}

async function candidateOf(known: KnownAgent, deps: DiscoveryDeps): Promise<Candidate | undefined> {
  const launches: AcpLaunch[] = [];
  for (const launch of known.launches) {
    const found = await deps.which(launch.command);
    if (found) launches.push({ ...launch, command: found });
  }
  if (launches.length) return { agent: { id: known.id, title: known.title, state: 'checking', source: 'found', command: launches[0]!.command, args: launches[0]!.args }, launches };
  if (!known.adapter || !known.install) return undefined;
  const needs = (reason: string): Candidate => ({ agent: { id: known.id, title: known.title, state: 'needs-adapter', source: 'found', adapter: known.adapter, reason }, launches: [] });
  if (known.cli && await deps.which(known.cli)) return needs(`${known.title} is installed, but it speaks ACP through ${known.adapter}, which is not installed`);
  for (const place of known.setUp ?? []) {
    if (await deps.exists(place)) return needs(`${known.title} is set up here, but Koala reaches it through ${known.adapter}, which is not installed`);
  }
  if (known.offered) return needs(`${known.title} is not installed here, and Koala can install it`);
  return undefined;
}

async function manualCandidate(manual: ManualAgent, deps: DiscoveryDeps): Promise<Candidate> {
  const title = manual.title ?? manual.id;
  const found = await deps.which(manual.command);
  if (!found) return { agent: { id: manual.id, title, state: 'not-answering', source: 'by-hand', command: manual.command, args: manual.args, reason: `${manual.command} is not on this machine` }, launches: [] };
  return { agent: { id: manual.id, title, state: 'checking', source: 'by-hand', command: found, args: manual.args }, launches: [{ command: found, args: manual.args, ...(manual.signInFolder ? { signInFolder: manual.signInFolder } : {}) }] };
}

async function confirm(candidate: Candidate, deps: DiscoveryDeps, signIn: string | undefined, hides: readonly string[]): Promise<{ agent: FoundAgent; launch?: AcpLaunch | undefined }> {
  let reason = '';
  for (const found of candidate.launches) {
    const launch = { ...found, ...(signIn ? { signIn } : {}), hides };
    try {
      const probed = await deps.probe(launch, candidate.agent.id);
      return {
        agent: {
          ...candidate.agent,
          state: 'ready',
          command: launch.command,
          args: launch.args,
          name: probed.identity.title ?? probed.identity.name,
          ...(probed.identity.version ? { version: probed.identity.version } : {}),
          ...(probed.signIn.length ? { signIn: probed.signIn } : {}),
          ...(probed.models?.available.length ? { models: probed.models.available, model: probed.models.current } : {}),
          ...(probed.noSession ? { noSession: probed.noSession } : {}),
          reason: undefined,
        },
        launch,
      };
    } catch (err) {
      reason = (err as Error).message.split('\n')[0] ?? 'it did not answer';
    }
  }
  return { agent: { ...candidate.agent, state: 'not-answering', reason: reason || candidate.agent.reason } };
}

export interface Discovered {
  agents: FoundAgent[];
  launches: Record<string, AcpLaunch>;
}

export interface AgentsReport {
  agents: FoundAgent[];
  notSetUp?: string;
  confined?: true;
  reach?: ReachSaid;
  refused?: string;
}

export async function reportAgents(
  deps: DiscoveryDeps,
  settings: AgentSettings,
  notSetUp: () => Promise<string | undefined>,
  tell: (report: AgentsReport, launches: Record<string, AcpLaunch>) => void,
): Promise<Discovered> {
  const refused = await deps.refused().catch((err: Error) => `Koala could not tell whether coding agents can run inside bubblewrap here: ${err.message}`);
  const confinement = refused ? { refused } : { confined: true as const, reach: deps.reach(hidesOf(settings)) };
  try {
    const why = await notSetUp();
    return await discoverAgents({ ...deps, refused: async () => refused }, settings, (agents, launches) => tell({ agents, ...confinement, ...(why ? { notSetUp: why } : {}) }, launches));
  } catch (err) {
    tell({ agents: [], ...confinement, notSetUp: `Koala could not look for the coding agents here: ${(err as Error).message}` }, {});
    return { agents: [], launches: {} };
  }
}

export async function discoverAgents(deps: DiscoveryDeps, settings: AgentSettings, report: (agents: FoundAgent[], launches: Record<string, AcpLaunch>) => void = () => {}): Promise<Discovered> {
  const { manual, signIns } = settings;
  const hides = hidesOf(settings);
  const byHand = new Set(manual.map((entry) => entry.id));
  const candidates: Candidate[] = [];
  for (const known of KNOWN_AGENTS) {
    if (byHand.has(known.id)) continue;
    const candidate = await candidateOf(known, deps);
    if (candidate) candidates.push(candidate);
  }
  for (const entry of manual) candidates.push(await manualCandidate(entry, deps));

  const refused = await deps.refused();
  const agents = candidates.map(({ agent }): FoundAgent => (refused && agent.state === 'checking' ? { ...agent, state: 'refused', reason: refused } : agent));
  const launches: Record<string, AcpLaunch> = {};
  report([...agents], { ...launches });
  await Promise.all(candidates.map(async (candidate, index) => {
    if (agents[index]?.state !== 'checking') return;
    const settled = await confirm(candidate, deps, signIns[candidate.agent.id], hides);
    agents[index] = settled.agent;
    if (settled.launch) launches[candidate.agent.id] = settled.launch;
    report([...agents], { ...launches });
  }));
  return { agents, launches };
}
