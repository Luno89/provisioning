import path from 'path';
import {
  asPerson, authorize, type ClusterMetadata, type DeploymentMetadata, type LocalAgentDeviceMetadata,
  type Principal, type ProjectMetadata,
} from '../../platform/index.js';
import type { SignedFrom } from '../../accounts/index.js';
import type { MachineChoice } from '@koala/agent-engine/procedure';
import {
  MACHINE_MODELS_LIST, MACHINE_MODELS_REMOVE, validateCacheName, validateModelFolder,
  type MachineModelsList,
} from '@koala/engine-core/downloaded-models';
import {
  agentSignInProblem, hiddenFoldersOf, hiddenFoldersProblem, machineAgentsReportFrom, machineChoiceProblem, manualAgentsOf, manualAgentsProblem, type HomeReach,
  type MachineAgent, type ManualMachineAgent,
} from '../lib/machines.js';
import {
  annotateDownloadedModels, appsUsingModel, deploymentModelCache, extraCachesOnMachine,
  parsedModelRemoveAnswer, parsedModelsListAnswer,
} from '../lib/machine-models.js';
import type { AccountMachine } from './MachineAccounts.js';
import type { GpuReportOf } from './MachineClusters.js';
import { agentUpdateReportFrom, agentUpdateView, reportedBundle, type AgentUpdateView } from '../lib/agent-updates.js';
import type { MachinesStore } from '../store.js';
import { machineClusterId } from '../lib/machine-clusters.js';

type Store = Pick<MachinesStore, 'getLocalAgentDevices' | 'saveLocalAgentDevice' | 'updateLocalAgentDevice' | 'deleteLocalAgentDevice'>;

export interface MachineAccountSide {
  createJoinCode(ownerId: string): Promise<{ code: string; command: string; expiresAt: string }>;
  remove(ownerId: string, deviceId: string, from?: SignedFrom): Promise<boolean>;
}

export interface MachineDevices {
  status(deviceId: string): { online: boolean; connectedAt?: string | undefined };
  tell(deviceId: string, event: string): boolean;
  ask<T>(deviceId: string, ownerId: string, event: string, payload: unknown): Promise<T>;
  drop(deviceId: string): void;
}

export interface MachineDeps {
  store: Store;
  devices: MachineDevices;
  accounts: MachineAccountSide;
  projects: {
    register(ownerId: string, name: string, opts: { executionTarget?: ProjectMetadata['executionTarget'] }): Promise<ProjectMetadata>;
    keptOnlyOn(ownerId: string, deviceId: string): Promise<{ id: string; name: string }[]>;
    removeFor?(ownerId: string, deviceId: string): Promise<void>;
  };
  bundle?: { sha256(): Promise<string> } | undefined;
  clusters?: { forget(machine: { id: string; ownerId: string }): Promise<void>; gpuReports(): Promise<Map<string, GpuReportOf>> } | undefined;
  deployments?: (() => Promise<DeploymentMetadata[]>) | undefined;
  onModelsChanged?: ((ownerId: string, deviceId: string) => void) | undefined;
  now?: (() => Date) | undefined;
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 401 | 403 | 404 | 409 | 500 | 503; error: string };

export type DestroyedModelRemoval =
  | { removed: true }
  | { removed: false; kept: string }
  | { removed: false; error: string };

export interface MachineView {
  id: string;
  name: string;
  rootDir: string;
  os?: string | undefined;
  createdAt: string;
  lastSeenAt?: string | undefined;
  online: boolean;
  connectedAt?: string | undefined;
  agents: MachineAgent[];
  agentsAt?: string | undefined;
  agentsNotSetUp?: string | undefined;
  agentsConfined?: boolean | undefined;
  agentsRefused?: string | undefined;
  agentsReach?: HomeReach | undefined;
  hiddenFolders: string[];
  manualAgents: ManualMachineAgent[];
  agentSignIns: Record<string, string>;
  agentUpdate?: AgentUpdateView | undefined;
  gpus?: ClusterMetadata['gpus'];
  gpuProblems?: string[] | undefined;
  gpusWithoutDriver?: ClusterMetadata['gpusWithoutDriver'];
}

export class MachineService {
  private readonly forgottenListeners: ((deviceId: string) => void)[] = [];

  constructor(private readonly deps: MachineDeps) {}

  onForgotten(listener: (deviceId: string) => void): void {
    this.forgottenListeners.push(listener);
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  private async owned(ownerId: string, id: string): Promise<LocalAgentDeviceMetadata | undefined> {
    return (await this.deps.store.getLocalAgentDevices()).find((device) => device.id === id && device.ownerId === ownerId);
  }

  private async authorizedMachine(principal: Principal, action: 'see' | 'change', id: string): Promise<Outcome<LocalAgentDeviceMetadata>> {
    const device = (await this.deps.store.getLocalAgentDevices()).find((candidate) => candidate.id === id);
    const decision = authorize(principal, action, { kind: 'machine', ownerId: device?.ownerId });
    if (!device || !decision.allowed) {
      return { ok: false, status: decision.allowed ? 404 : decision.status, error: decision.allowed ? 'no such machine' : decision.error };
    }
    return { ok: true, value: device };
  }

  private view(device: LocalAgentDeviceMetadata, current?: string): MachineView {
    const status = this.deps.devices.status(device.id);
    const agentUpdate = agentUpdateView(device, current);
    return {
      id: device.id,
      name: device.name,
      rootDir: device.rootDir,
      ...(device.os ? { os: device.os } : {}),
      createdAt: device.createdAt,
      ...(device.lastSeenAt ? { lastSeenAt: device.lastSeenAt } : {}),
      online: status.online,
      ...(status.connectedAt ? { connectedAt: status.connectedAt } : {}),
      agents: device.agents ?? [],
      ...(device.agentsAt ? { agentsAt: device.agentsAt } : {}),
      ...(device.agentsNotSetUp ? { agentsNotSetUp: device.agentsNotSetUp } : {}),
      ...(device.agentsConfined ? { agentsConfined: true } : {}),
      ...(device.agentsRefused ? { agentsRefused: device.agentsRefused } : {}),
      ...(device.agentsReach ? { agentsReach: device.agentsReach } : {}),
      hiddenFolders: device.hiddenFolders ?? [],
      manualAgents: device.manualAgents ?? [],
      agentSignIns: device.agentSignIns ?? {},
      ...(agentUpdate ? { agentUpdate } : {}),
    };
  }

  async currentBundle(): Promise<string | undefined> {
    if (!this.deps.bundle) return undefined;
    return this.deps.bundle.sha256().catch((err: Error) => {
      console.warn(`[machines] which machine agent Koala serves is not known: ${err.message}`);
      return undefined;
    });
  }

  async choiceProblem(ownerId: string, choice: MachineChoice): Promise<string | undefined> {
    const device = await this.owned(ownerId, choice.deviceId);
    return machineChoiceProblem(device ? this.view(device) : undefined, choice.agent, { model: choice.model });
  }

  async list(ownerId: string): Promise<MachineView[]> {
    const devices = (await this.deps.store.getLocalAgentDevices()).filter((device) => device.ownerId === ownerId);
    const current = devices.length ? await this.currentBundle() : undefined;
    const reports = devices.length && this.deps.clusters ? await this.deps.clusters.gpuReports() : new Map<string, GpuReportOf>();
    return devices.map((device) => ({ ...this.view(device, current), ...reports.get(machineClusterId(device.id)) }));
  }

  createJoinCode(ownerId: string): Promise<{ code: string; command: string; expiresAt: string }> {
    return this.deps.accounts.createJoinCode(ownerId);
  }



  async seen(deviceId: string): Promise<void> {
    await this.deps.store.updateLocalAgentDevice(deviceId, { set: { lastSeenAt: this.now().toISOString() } });
  }

  async recordAgents(deviceId: string, raw: unknown): Promise<void> {
    const device = (await this.deps.store.getLocalAgentDevices()).find((candidate) => candidate.id === deviceId);
    if (!device) return;
    const report = machineAgentsReportFrom(raw);
    if ('unreadable' in report) throw new Error(`${device.name}'s report of its agents was refused, so the agents recorded before are kept: ${report.unreadable}`);
    const said = { agentsNotSetUp: report.notSetUp, agentsConfined: report.confined, agentsRefused: report.refused, agentsReach: report.reach };
    const unsaid = (Object.keys(said) as (keyof typeof said)[]).filter((field) => said[field] === undefined);
    await this.deps.store.updateLocalAgentDevice(device.id, {
      set: { agents: report.agents, agentsAt: this.now().toISOString(), ...Object.fromEntries(Object.entries(said).filter(([, value]) => value !== undefined)) },
      unset: unsaid,
    });
  }

  async recordAgentBundle(deviceId: string, auth: unknown): Promise<void> {
    const bundle = reportedBundle(auth);
    await this.deps.store.updateLocalAgentDevice(deviceId, bundle ? { set: { agentBundle: bundle } } : { unset: ['agentBundle'] });
  }

  async recordAgentUpdate(deviceId: string, raw: unknown): Promise<void> {
    const report = agentUpdateReportFrom(raw, this.now().toISOString());
    if (!report) return;
    await this.deps.store.updateLocalAgentDevice(deviceId, { set: { agentUpdate: report } });
  }

  async agentSettings(deviceId: string): Promise<{ manual: ManualMachineAgent[]; signIns: Record<string, string>; hiddenFolders: string[] }> {
    const device = (await this.deps.store.getLocalAgentDevices()).find((candidate) => candidate.id === deviceId);
    return { manual: device?.manualAgents ?? [], signIns: device?.agentSignIns ?? {}, hiddenFolders: device?.hiddenFolders ?? [] };
  }

  async setHiddenFolders(ownerId: string, deviceId: string, raw: unknown): Promise<Outcome<MachineView>> {
    const device = await this.owned(ownerId, deviceId);
    if (!device) return { ok: false, status: 404, error: 'no such machine' };
    const problem = hiddenFoldersProblem(raw);
    if (problem) return { ok: false, status: 400, error: problem };
    const next = { ...device, hiddenFolders: hiddenFoldersOf(raw as string[]) };
    await this.deps.store.updateLocalAgentDevice(device.id, { set: { hiddenFolders: next.hiddenFolders } });
    this.deps.devices.tell(deviceId, 'agents:changed');
    return { ok: true, value: this.view(next, await this.currentBundle()) };
  }

  async setAgentSignIn(ownerId: string, deviceId: string, agentId: string, method: unknown): Promise<Outcome<MachineView>> {
    const device = await this.owned(ownerId, deviceId);
    if (!device) return { ok: false, status: 404, error: 'no such machine' };
    const problem = agentSignInProblem({ name: device.name, agents: device.agents ?? [] }, agentId, method);
    if (problem) return { ok: false, status: 400, error: problem };
    const next = { ...device, agentSignIns: { ...device.agentSignIns, [agentId]: method as string } };
    await this.deps.store.updateLocalAgentDevice(device.id, { set: { agentSignIns: next.agentSignIns } });
    this.deps.devices.tell(deviceId, 'agents:changed');
    return { ok: true, value: this.view(next, await this.currentBundle()) };
  }

  async setManualAgents(ownerId: string, deviceId: string, raw: unknown): Promise<Outcome<MachineView>> {
    const device = await this.owned(ownerId, deviceId);
    if (!device) return { ok: false, status: 404, error: 'no such machine' };
    const problem = manualAgentsProblem(raw);
    if (problem) return { ok: false, status: 400, error: problem };
    const next = { ...device, manualAgents: manualAgentsOf(raw) };
    await this.deps.store.updateLocalAgentDevice(device.id, { set: { manualAgents: next.manualAgents } });
    this.deps.devices.tell(deviceId, 'agents:changed');
    return { ok: true, value: this.view(next, await this.currentBundle()) };
  }

  async installAdapter(ownerId: string, deviceId: string, agentId: string): Promise<Outcome<{ ok: boolean; output: string }>> {
    const device = await this.owned(ownerId, deviceId);
    if (!device) return { ok: false, status: 404, error: 'no such machine' };
    const agent = (device.agents ?? []).find((candidate) => candidate.id === agentId);
    if (!agent || agent.state !== 'needs-adapter') return { ok: false, status: 409, error: `${agentId} has nothing waiting to be installed on ${device.name}` };
    if (!this.deps.devices.status(deviceId).online) return { ok: false, status: 409, error: `${device.name} is not connected, so nothing can be installed on it` };
    const answer = await this.deps.devices.ask<{ ok?: unknown; output?: unknown }>(deviceId, ownerId, 'agents:install', { id: agentId });
    return { ok: true, value: { ok: answer?.ok === true, output: typeof answer?.output === 'string' ? answer.output : '' } };
  }

  async listDownloadedModels(principal: Principal, deviceId: string): Promise<Outcome<MachineModelsList>> {
    const found = await this.authorizedMachine(principal, 'see', deviceId);
    if (!found.ok) return found;
    const device = found.value;
    if (!this.deps.devices.status(deviceId).online) {
      return { ok: false, status: 409, error: `${device.name} is not connected, so its downloaded models cannot be read` };
    }
    const deployments = this.deps.deployments ? await this.deps.deployments() : [];
    const extraCaches = extraCachesOnMachine(deployments, deviceId);
    let raw: unknown;
    try {
      raw = await this.deps.devices.ask(deviceId, device.ownerId, MACHINE_MODELS_LIST, { extraCaches });
    } catch (err) {
      return { ok: false, status: 503, error: `${device.name} did not answer when asked for its downloaded models: ${(err as Error).message}` };
    }
    const parsed = parsedModelsListAnswer(raw);
    if (!parsed.ok) return { ok: false, status: 503, error: parsed.error };
    return { ok: true, value: annotateDownloadedModels(parsed.models, deployments, deviceId) };
  }

  async removeDownloadedModel(
    principal: Principal,
    deviceId: string,
    cache: string,
    folder: string,
    opts?: { excludingDeploymentId?: string | undefined },
  ): Promise<Outcome<{ removed: true }>> {
    const found = await this.authorizedMachine(principal, 'change', deviceId);
    if (!found.ok) return found;
    const device = found.value;
    const cacheProblem = validateCacheName(cache);
    if (cacheProblem) return { ok: false, status: 400, error: cacheProblem };
    const folderProblem = validateModelFolder(folder);
    if (folderProblem) return { ok: false, status: 400, error: folderProblem };
    const deployments = this.deps.deployments ? await this.deps.deployments() : [];
    const inUse = appsUsingModel(deployments, deviceId, cache, folder, opts?.excludingDeploymentId);
    if (inUse.length > 0) {
      return {
        ok: false,
        status: 409,
        error: `${folder} is still used by ${inUse.map((app) => app.name).join(', ')} on ${device.name}; destroy ${inUse.length === 1 ? 'that app' : 'those apps'} first`,
      };
    }
    if (!this.deps.devices.status(deviceId).online) {
      return { ok: false, status: 409, error: `${device.name} is not connected, so ${folder} cannot be removed from it` };
    }
    let raw: unknown;
    try {
      raw = await this.deps.devices.ask(deviceId, device.ownerId, MACHINE_MODELS_REMOVE, { cache, folder });
    } catch (err) {
      return { ok: false, status: 503, error: `${device.name} did not answer when removing ${folder}: ${(err as Error).message}` };
    }
    const parsed = parsedModelRemoveAnswer(raw);
    if (!parsed.ok) {
      return { ok: false, status: parsed.error.includes('was not found') ? 404 : 500, error: parsed.error };
    }
    this.deps.onModelsChanged?.(device.ownerId, deviceId);
    return { ok: true, value: { removed: true } };
  }

  async removeModelOfDestroyedApp(dep: DeploymentMetadata, deviceId: string): Promise<DestroyedModelRemoval | undefined> {
    const ref = deploymentModelCache(dep);
    if (!ref || !dep.ownerId) return undefined;
    const found = await this.authorizedMachine(asPerson(dep.ownerId), 'change', deviceId);
    if (!found.ok) return { removed: false, error: found.error };
    const device = found.value;
    const deployments = this.deps.deployments ? await this.deps.deployments() : [];
    const inUse = appsUsingModel(deployments, deviceId, ref.cache, ref.folder, dep.id);
    if (inUse.length > 0) {
      return { removed: false, kept: `${inUse.map((app) => app.name).join(', ')} on ${device.name} still ${inUse.length === 1 ? 'uses' : 'use'} ${ref.model}` };
    }
    const outcome = await this.removeDownloadedModel(asPerson(dep.ownerId), deviceId, ref.cache, ref.folder, { excludingDeploymentId: dep.id });
    if (outcome.ok) return { removed: true };
    if (outcome.status === 404) return { removed: false, kept: `${ref.model} was already absent from ${device.name}` };
    return { removed: false, error: outcome.error };
  }

  async goesWith(ownerId: string, deviceId: string): Promise<{ projects: { id: string; name: string }[] } | undefined> {
    return await this.owned(ownerId, deviceId) ? { projects: await this.deps.projects.keptOnlyOn(ownerId, deviceId) } : undefined;
  }

  remove(ownerId: string, deviceId: string, from?: SignedFrom): Promise<boolean> {
    return this.deps.accounts.remove(ownerId, deviceId, from);
  }

  async adopt(machine: AccountMachine): Promise<void> {
    await this.deps.projects.register(machine.ownerId, `${machine.name} - ${path.basename(machine.rootDir) || machine.rootDir}`, { executionTarget: { kind: 'local-device', deviceId: machine.id } });
  }

  async forget(machine: AccountMachine): Promise<void> {
    this.deps.devices.drop(machine.id);
    for (const listener of this.forgottenListeners) listener(machine.id);
    await this.deps.projects.removeFor?.(machine.ownerId, machine.id);
    await this.deps.clusters?.forget(machine);
  }
}
