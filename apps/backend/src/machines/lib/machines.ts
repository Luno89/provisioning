import crypto from 'crypto';
import path from 'path';
import { machineAgentProblem, type MachineAgent, type MachineAgentState, type ManualMachineAgent } from '@koala/engine-core';
import { JOIN_LAST_STAGE, type MachineJoinView } from '@koala/engine-core/machine-join';
import type { MachineProgress } from '@koala/engine-core/machine-progress';
import { commandSafeCode } from '../../platform/lib/invite-codes.js';

export const MACHINE_CODE_TTL_SECONDS = 3600;

export interface MachineJoinStage extends MachineProgress {
  at: string;
}

export interface MachineJoinCode {
  hash: string;
  id: string;
  ownerId: string;
  expiresAt: string;
  keptUntil?: string | undefined;
  koalaName?: string | undefined;
  usedAt?: string | undefined;
  deviceId?: string | undefined;
  connectedAt?: string | undefined;
  progress?: MachineJoinStage | undefined;
}

export const joinShown = (join: MachineJoinCode): join is MachineJoinCode & { progress: MachineJoinStage } =>
  Boolean(join.progress) && (!join.connectedAt || join.progress?.state === 'failed');

export const machineJoinView = (join: MachineJoinCode & { progress: MachineJoinStage }): MachineJoinView => ({
  id: join.id,
  stage: join.progress.stage,
  title: join.progress.title,
  state: join.progress.state,
  ...(join.progress.why ? { why: join.progress.why } : {}),
  at: join.progress.at,
  expiresAt: join.expiresAt,
  joined: join.usedAt !== undefined,
});

export const joinCodeLapsed = (join: Pick<MachineJoinCode, 'expiresAt' | 'usedAt'>, now: Date): boolean =>
  join.usedAt === undefined && join.expiresAt <= now.toISOString();

export const joinReportingEnded = (join: Pick<MachineJoinCode, 'progress' | 'usedAt'>): boolean =>
  join.usedAt !== undefined && join.progress !== undefined && (join.progress.state === 'failed' || joinEndsOnConnecting(join));

export const joinDismissable = (join: Pick<MachineJoinCode, 'expiresAt' | 'usedAt' | 'progress'>, now: Date): boolean =>
  join.progress?.state === 'failed' || join.usedAt !== undefined || joinCodeLapsed(join, now);

export const joinEndsOnConnecting = (join: Pick<MachineJoinCode, 'progress'>): boolean =>
  join.progress === undefined || (join.progress.stage === JOIN_LAST_STAGE && (join.progress.state === 'done' || join.progress.state === 'already-done'));

export type { MachineAgent, MachineAgentState, ManualMachineAgent };

export const hashMachineCode = (code: string): string => crypto.createHash('sha256').update(code).digest('hex');

export const newMachineCode = (): string => commandSafeCode(24);

export const machineCommand = (url: string, code: string): string => `curl -fsSL ${url}/machine.sh | sh -s -- ${code}`;

const STATES: readonly MachineAgentState[] = ['checking', 'ready', 'needs-adapter', 'not-answering', 'refused'];
const AGENT_ID = /^[a-z][a-z0-9-]{0,39}$/;
const LIMIT = 300;

const short = (value: unknown, limit = LIMIT): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : undefined;

const words = (value: unknown, count = 20): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const kept = value.flatMap((entry) => (typeof entry === 'string' ? [entry.slice(0, LIMIT)] : [])).slice(0, count);
  return kept;
};

export function machineAgentsFrom(raw: unknown): MachineAgent[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 50).flatMap((entry): MachineAgent[] => {
    const candidate = entry as Record<string, unknown> | null;
    if (!candidate || typeof candidate !== 'object') return [];
    const id = short(candidate.id, 40);
    const title = short(candidate.title, 80);
    const state = STATES.find((known) => known === candidate.state);
    const source = candidate.source === 'by-hand' ? 'by-hand' : candidate.source === 'found' ? 'found' : undefined;
    if (!id || !AGENT_ID.test(id) || !title || !state || !source) return [];
    const args = words(candidate.args);
    const signIn = Array.isArray(candidate.signIn)
      ? candidate.signIn.slice(0, 20).flatMap((method: unknown) => {
        const entry = method as Record<string, unknown> | null;
        const methodId = short(entry?.id, 120);
        return methodId ? [{ id: methodId, name: short(entry?.name, 120) ?? methodId }] : [];
      })
      : [];
    const models = Array.isArray(candidate.models)
      ? candidate.models.slice(0, 40).flatMap((model: unknown) => {
        const entry = model as Record<string, unknown> | null;
        const modelId = short(entry?.id, 120);
        return modelId && !modelId.includes(':') ? [{ id: modelId, name: short(entry?.name, 120) ?? modelId }] : [];
      })
      : [];
    const optional = {
      command: short(candidate.command, 500),
      name: short(candidate.name, 80),
      version: short(candidate.version, 40),
      reason: short(candidate.reason, 1000),
      adapter: short(candidate.adapter, 120),
      model: models.length ? short(candidate.model, 120) : undefined,
      noSession: models.length ? undefined : short(candidate.noSession, 1000),
    };
    return [{
      id, title, state, source,
      ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
      ...(args ? { args } : {}),
      ...(signIn.length ? { signIn } : {}),
      ...(models.length ? { models } : {}),
    }];
  });
}

export interface HomeReach {
  hidden: string[];
  writable: string[];
}

const MOST_HIDDEN = 100;
const LONGEST_FOLDER = 500;
const MOST_PLACES_SAID = 500;
const LONGEST_PLACE_SAID = 600;
const PROGRAMS_NEED = ['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/lib64'];
const PROGRAMS_NEED_ALL_OF = ['/dev', '/etc', '/proc'];
const WHOLE_FOLDER = /^(~|~\/[^\0\r\n]*|\/[^\0\r\n]*)$/;

const tidyFolder = (folder: string): string => path.posix.normalize(folder.trim()).replace(/(.)\/$/, '$1');

const everyProgramNeeds = (folder: string): boolean =>
  folder === '/' || folder === '/usr' || PROGRAMS_NEED.includes(folder) || PROGRAMS_NEED_ALL_OF.some((kept) => folder === kept || folder.startsWith(`${kept}/`));

export function hiddenFoldersProblem(raw: unknown): string | null {
  if (!Array.isArray(raw)) return 'send the hidden folders as a list';
  if (raw.length > MOST_HIDDEN) return `at most ${MOST_HIDDEN} folders can be hidden`;
  for (const folder of raw as unknown[]) {
    if (typeof folder !== 'string' || !folder.trim()) return 'each hidden folder is a path, like ~/clients';
    if (folder.trim().length > LONGEST_FOLDER) return `a hidden folder's path is at most ${LONGEST_FOLDER} characters`;
    if (!WHOLE_FOLDER.test(tidyFolder(folder))) return `write ${JSON.stringify(folder.trim())} as a full path, like ~/clients or /data/clients`;
    if (everyProgramNeeds(tidyFolder(folder))) return `${tidyFolder(folder)} cannot be hidden: every program on the machine needs it`;
  }
  return null;
}

export const hiddenFoldersOf = (folders: readonly string[]): string[] => [...new Set(folders.map(tidyFolder))];

function homeReachFrom(raw: unknown): HomeReach | undefined {
  const { hidden, writable } = (raw && typeof raw === 'object' ? raw : {}) as { hidden?: unknown; writable?: unknown };
  if (!Array.isArray(hidden) || !Array.isArray(writable)) return undefined;
  const places = (said: unknown[]): string[] => said.slice(0, MOST_PLACES_SAID).flatMap((place) => short(place, LONGEST_PLACE_SAID) ?? []);
  return { hidden: places(hidden), writable: places(writable) };
}

export interface MachineAgentsReport {
  agents: MachineAgent[];
  notSetUp?: string;
  confined?: true;
  reach?: HomeReach;
  refused?: string;
}

export function machineAgentsReportFrom(raw: unknown): MachineAgentsReport | { unreadable: string } {
  if (!raw || typeof raw !== 'object') return { unreadable: 'it sent no report' };
  const report = raw as { agents?: unknown; notSetUp?: unknown; confined?: unknown; refused?: unknown; reach?: unknown };
  if (!Array.isArray(report.agents)) return { unreadable: 'its report names its agents in no list' };
  const notSetUp = short(report.notSetUp, 1000);
  const refused = short(report.refused, 1000);
  const reach = homeReachFrom(report.reach);
  return {
    agents: machineAgentsFrom(report.agents),
    ...(notSetUp ? { notSetUp } : {}),
    ...(refused ? { refused } : {}),
    ...(report.confined === true && !refused ? { confined: true as const, ...(reach ? { reach } : {}) } : {}),
  };
}

export function manualAgentsProblem(raw: unknown): string | null {
  if (!Array.isArray(raw)) return 'send the agents as a list';
  const seen = new Set<string>();
  for (const entry of raw as Partial<ManualMachineAgent>[]) {
    if (!entry || typeof entry !== 'object') return 'each agent needs an id and a command';
    if (typeof entry.id !== 'string' || !AGENT_ID.test(entry.id)) return 'an agent\'s id is lowercase letters, digits and dashes, starting with a letter (like antigravity)';
    if (seen.has(entry.id)) return `${entry.id} is listed twice`;
    seen.add(entry.id);
    if (typeof entry.command !== 'string' || !entry.command.trim()) return `${entry.id} needs the command that starts it`;
    if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some((arg) => typeof arg !== 'string'))) return `${entry.id}'s arguments must be words`;
    if (entry.title !== undefined && typeof entry.title !== 'string') return `${entry.id}'s title must be text`;
    if (entry.signInFolder !== undefined && typeof entry.signInFolder !== 'string') return `${entry.id}'s sign-in folder must be text`;
  }
  return null;
}

export function manualAgentsOf(raw: unknown): ManualMachineAgent[] {
  if (manualAgentsProblem(raw) !== null) return [];
  return (raw as ManualMachineAgent[]).map((entry) => ({
    id: entry.id,
    ...(entry.title?.trim() ? { title: entry.title.trim() } : {}),
    command: entry.command.trim(),
    args: entry.args ?? [],
    ...(entry.signInFolder?.trim() ? { signInFolder: entry.signInFolder.trim() } : {}),
  }));
}



export interface ChosenMachine {
  name: string;
  online: boolean;
  agents: readonly MachineAgent[];
  agentSignIns: Readonly<Record<string, string>>;
}

export const recordedMachine = (device: { name: string; agents?: readonly MachineAgent[] | undefined; agentSignIns?: Readonly<Record<string, string>> | undefined }): ChosenMachine =>
  ({ name: device.name, online: false, agents: device.agents ?? [], agentSignIns: device.agentSignIns ?? {} });

export function agentSignInProblem(machine: Pick<ChosenMachine, 'name' | 'agents'>, agent: string, method: unknown): string | undefined {
  const found = machine.agents.find((candidate) => candidate.id === agent);
  if (!found) return `${machine.name} has no agent called ${agent}`;
  if (typeof method !== 'string' || !method) return `say which way ${found.title} signs in`;
  const offered = found.signIn ?? [];
  if (!offered.length) return `${found.title} on ${machine.name} has no way to sign in to choose from`;
  if (!offered.some((candidate) => candidate.id === method)) return `${found.title} on ${machine.name} does not sign in with ${method} (it offers ${offered.map((candidate) => candidate.name).join(', ')})`;
  return undefined;
}

export function machineChoiceProblem(machine: ChosenMachine | undefined, agent: string, opts: { waitsToConnect?: boolean; model?: string | undefined } = {}): string | undefined {
  if (!machine) return 'that machine is not one of yours any more; pick another on My Machines or in the model list';
  const found = machine.agents.find((candidate) => candidate.id === agent);
  if (!found) return `${machine.name} has no agent called ${agent}`;
  const problem = found.state === 'checking' ? undefined : machineAgentProblem(found, machine.name, Boolean(machine.agentSignIns[agent]));
  if (problem) return problem;
  if (opts.model && found.models && !found.models.some((model) => model.id === opts.model)) {
    return `${found.title} on ${machine.name} no longer offers the model ${opts.model} (it offers ${found.models.map((model) => model.name).join(', ')}); pick another in the model list`;
  }
  if (!machine.online && !opts.waitsToConnect) return `${machine.name} is not connected, so ${found.title} cannot answer`;
  return undefined;
}

export type KeyReplaced = { replaced: true } | { replaced: false; problem: string };

export function keyReplacedOf(raw: unknown): KeyReplaced {
  const { replaced, problem } = (raw ?? {}) as { replaced?: unknown; problem?: unknown };
  if (replaced === true) return { replaced: true };
  if (replaced === false && typeof problem === 'string' && problem.trim()) return { replaced: false, problem: problem.trim().slice(0, 500) };
  return { replaced: false, problem: 'the machine did not say whether it replaced its key' };
}

export function meshAddress(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const parts = raw.trim().split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return undefined;
  return parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127 ? parts.join('.') : undefined;
}
