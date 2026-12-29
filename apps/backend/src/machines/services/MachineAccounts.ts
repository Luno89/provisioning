import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { JOIN_PROGRESS, type MachineJoinView } from '@koala/engine-core/machine-join';
import { progressOf } from '@koala/engine-core/machine-progress';
import { allowed, asPerson, type AskWaiting, type LocalAgentDeviceMetadata, type MeshRefusal, type Tx } from '../../platform/index.js';
import { failureOf } from '@koala/engine-core/failures';
import { meshRechecked, meshReported, type MeshChange } from '../lib/mesh-trust.js';
import { runResourceOf, type MachineCaller } from '../../instances/index.js';
import type { SecurityRecorder, SignedFrom } from '../../accounts/index.js';
import { machineKeyEnds, type KeyReplacement } from '@koala/engine-core/root-client';
import type { KeyReplaced } from '../lib/machines.js';
import type { KoalaInstalls } from './KoalaInstalls.js';
import { MACHINE_CODE_TTL_SECONDS, hashMachineCode, joinCodeLapsed, joinDismissable, joinEndsOnConnecting, joinReportingEnded, joinShown, machineCommand, machineJoinView, meshAddress, newMachineCode } from '../lib/machines.js';
import type { MachinesStore } from '../store.js';

type Store = Pick<MachinesStore, 'getLocalAgentDevices' | 'saveLocalAgentDevice' | 'updateLocalAgentDevice' | 'deleteLocalAgentDevice'
  | 'saveMachineJoinCode' | 'takeMachineJoinCode' | 'getMachineJoin' | 'getReportedMachineJoins' | 'getMachineJoinsOf' | 'updateMachineJoin' | 'deleteMachineJoin' | 'deleteMachineJoinsOf'>;

const JOIN_GONE = 'that command has expired, or its join has finished or was dismissed: make a new one on My Machines';
const NO_SUCH_JOIN = 'no such join on your account';


export type Outcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 401 | 404 | 409 | 503; error: string };

export interface AccountMachine {
  id: string;
  ownerId: string;
  name: string;
  rootDir: string;
  os?: string | undefined;
  meshIp?: string | undefined;
  meshRefusal?: MeshRefusal | undefined;
  createdAt: string;
  lastSeenAt?: string | undefined;
}

export interface KoalaPlace {
  url: string;
  audience: string;
}

export interface MachineKoala {
  url: string;
  resource: string;
}

export interface MachineMessages {
  removed(deviceId: string): boolean;
  koala(deviceId: string, koala: MachineKoala | null): boolean;
  online?(deviceId: string): boolean;
}

export interface MachineFollowers {
  joined(machine: AccountMachine): Promise<void>;
  removed(machine: AccountMachine): Promise<void>;
  changed(ownerId: string): Promise<void>;
}

export interface MachineRemovals {
  uninstalled(ownerId: string, word: { id: string; problem?: string | undefined }): Promise<void>;
}

export interface MachineClients {
  machineRegistrationCode(machine: { id: string; ownerId: string }): Promise<string>;
  machineCaller(token: string): Promise<MachineCaller | undefined>;
  machineOfKey(token: string): Promise<MachineCaller | undefined>;
  keyReplacement(deviceId: string): Promise<KeyReplacement>;
}

export interface OwnerBrowsers {
  machinesChanged(ownerId: string): void;
}

export interface MachineAccountsDeps {
  store: Store;
  settings: { url: string; meshLoginServer?: string | undefined; registry?: string | undefined };
  koala: { of(ownerId: string): Promise<KoalaPlace | undefined>; machineAddress(machine: AccountMachine): Promise<void> };
  followers: MachineFollowers;
  toMachines: MachineMessages;
  toOwner: OwnerBrowsers;
  installs?: Pick<KoalaInstalls, 'start' | 'machineRemoved' | 'unregisteredOn'> | undefined;
  removals?: MachineRemovals | undefined;
  clients: MachineClients;
  security: SecurityRecorder;
  mesh?: {
    createPreAuthKey(ownerId: string, opts?: { reusable?: boolean; expirySeconds?: number }): Promise<{ key: string }>;
    removeNode?(ownerId: string, meshIp: string): Promise<void>;
    meshAddresses(ownerId: string): Promise<string[]>;
  } | undefined;
  now?: (() => Date) | undefined;
}

export const meshUsable = (server: string | undefined): server is string => Boolean(server);

export const NO_MESH = 'Koala\'s root runs no private network (MESH_LOGIN_SERVER is not set), and a machine takes work only over it, so none can be added';

const text = (value: unknown, limit: number): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : undefined;

export const accountMachineOf = (device: LocalAgentDeviceMetadata): AccountMachine => ({
  id: device.id,
  ownerId: device.ownerId,
  name: device.name,
  rootDir: device.rootDir,
  ...(device.os ? { os: device.os } : {}),
  ...(device.meshIp ? { meshIp: device.meshIp } : {}),
  ...(device.meshRefusal ? { meshRefusal: device.meshRefusal } : {}),
  createdAt: device.createdAt,
  ...(device.lastSeenAt ? { lastSeenAt: device.lastSeenAt } : {}),
});

const ADOPTED_TEXT = ['id', 'name', 'rootDir', 'createdAt', 'os', 'meshIp'] as const;

interface AdoptedMachine {
  id: string;
  name: string;
  rootDir: string;
  createdAt: string;
  os?: string | undefined;
  meshIp?: string | undefined;
}

function adoptable(raw: unknown): AdoptedMachine | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  const picked = Object.fromEntries(ADOPTED_TEXT.flatMap((field) => {
    const value = text(record[field], field === 'rootDir' ? 500 : 200);
    return value ? [[field, value]] : [];
  })) as Partial<Record<(typeof ADOPTED_TEXT)[number], string>>;
  if (!picked.id || !picked.name || !picked.rootDir || !path.isAbsolute(picked.rootDir) || !picked.createdAt) return undefined;
  return picked as AdoptedMachine;
}

export class MachineAccounts {
  constructor(private readonly deps: MachineAccountsDeps) {}

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  private async byId(id: string): Promise<LocalAgentDeviceMetadata | undefined> {
    return (await this.deps.store.getLocalAgentDevices()).find((device) => device.id === id);
  }

  async list(ownerId: string): Promise<AccountMachine[]> {
    return (await this.deps.store.getLocalAgentDevices()).filter((device) => device.ownerId === ownerId).map(accountMachineOf);
  }

  async listOnline(ownerId: string): Promise<Array<AccountMachine & { online: boolean; koalaWanted: boolean; koalaWaiting?: AskWaiting; koalaRefused?: { reason: string; at: string }; keyReplacement?: { reason: string; failedAt: string; stopsAt: string } }>> {
    return (await this.deps.store.getLocalAgentDevices()).filter((device) => device.ownerId === ownerId)
      .map((device) => ({
        ...accountMachineOf(device),
        online: this.deps.toMachines.online?.(device.id) ?? false,
        koalaWanted: Boolean(device.koalaWanted),
        ...(device.koalaWanted?.waiting ? { koalaWaiting: device.koalaWanted.waiting } : {}),
        ...(device.koalaRefused ? { koalaRefused: device.koalaRefused } : {}),
        ...(device.keyReplacement && device.signIn ? { keyReplacement: { ...device.keyReplacement, stopsAt: new Date(machineKeyEnds(device.signIn.since)).toISOString() } } : {}),
      }));
  }

  async mine(ownerId: string): Promise<{ machines: Array<AccountMachine & { online: boolean; koalaWanted: boolean }>; joins: MachineJoinView[] }> {
    const [machines, joins] = await Promise.all([this.listOnline(ownerId), this.joins(ownerId)]);
    return { machines, joins };
  }

  async joins(ownerId: string): Promise<MachineJoinView[]> {
    return (await this.deps.store.getReportedMachineJoins(ownerId))
      .filter((join) => allowed(asPerson(ownerId), 'see', { kind: 'record', noun: 'machine join', ownerId: join.ownerId }))
      .filter(joinShown)
      .map(machineJoinView);
  }

  async createJoinCode(ownerId: string, koalaName?: string): Promise<{ code: string; command: string; expiresAt: string }> {
    if (!meshUsable(this.deps.settings.meshLoginServer)) throw Object.assign(new Error(NO_MESH), { status: 409 });
    const code = newMachineCode();
    const expiresAt = new Date(this.now().getTime() + MACHINE_CODE_TTL_SECONDS * 1000).toISOString();
    await this.deps.store.saveMachineJoinCode({ hash: hashMachineCode(code), id: uuidv4(), ownerId, expiresAt, keptUntil: expiresAt, ...(koalaName ? { koalaName } : {}) });
    return { code, expiresAt, command: machineCommand(this.deps.settings.url, code) };
  }

  async reportJoinProgress(code: unknown, body: unknown): Promise<Outcome<{ recorded: true }>> {
    if (typeof code !== 'string' || !code) return { ok: false, status: 401, error: 'send the code from My Machines as the bearer credential' };
    const join = await this.deps.store.getMachineJoin(hashMachineCode(code));
    if (!join || joinCodeLapsed(join, this.now()) || joinReportingEnded(join)) return { ok: false, status: 401, error: JOIN_GONE };
    const read = progressOf(body, JOIN_PROGRESS);
    if (!read.ok) return { ok: false, status: 400, error: read.problem };
    const progress = { ...read.value, at: this.now().toISOString() };
    const recorded = join.connectedAt !== undefined && joinEndsOnConnecting({ progress })
      ? await this.deps.store.deleteMachineJoin(join.hash)
      : await this.deps.store.updateMachineJoin(join.hash, { set: { progress }, unset: ['keptUntil'] });
    if (!recorded) return { ok: false, status: 401, error: JOIN_GONE };
    this.deps.toOwner.machinesChanged(join.ownerId);
    return { ok: true, value: { recorded: true } };
  }

  async dismissJoin(ownerId: string, id: string): Promise<Outcome<{ dismissed: true }>> {
    const join = (await this.deps.store.getReportedMachineJoins(ownerId)).filter(joinShown).find((candidate) => candidate.id === id);
    if (!join || !allowed(asPerson(ownerId), 'change', { kind: 'record', noun: 'machine join', ownerId: join.ownerId })) return { ok: false, status: 404, error: NO_SUCH_JOIN };
    if (!joinDismissable(join, this.now())) return { ok: false, status: 409, error: 'that command can still join a machine; it can be dismissed once it fails, its command expires or a machine joins with it' };
    await this.deps.store.deleteMachineJoin(join.hash);
    this.deps.toOwner.machinesChanged(join.ownerId);
    return { ok: true, value: { dismissed: true } };
  }

  async joinFinished(deviceId: string): Promise<void> {
    const device = await this.byId(deviceId);
    if (!device) return;
    const finishing = (await this.deps.store.getMachineJoinsOf(device.id)).filter((join) => !join.connectedAt);
    const connectedAt = this.now().toISOString();
    for (const join of finishing) {
      if (joinEndsOnConnecting(join)) await this.deps.store.deleteMachineJoin(join.hash);
      else await this.deps.store.updateMachineJoin(join.hash, { set: { connectedAt } });
    }
    if (finishing.length) this.deps.toOwner.machinesChanged(device.ownerId);
  }

  private async replaced(ownerId: string, replaces: unknown, neverRegistered: unknown): Promise<LocalAgentDeviceMetadata | undefined> {
    const devices = async () => (await this.deps.store.getLocalAgentDevices()).filter((device) => device.ownerId === ownerId);
    if (typeof replaces === 'string' && replaces) {
      const caller = await this.deps.clients.machineOfKey(replaces);
      if (!caller || caller.ownerId !== ownerId) return undefined;
      return (await devices()).find((device) => device.id === caller.deviceId);
    }
    if (typeof neverRegistered !== 'string' || !neverRegistered) return undefined;
    return (await devices()).find((device) => device.id === neverRegistered && !device.signIn);
  }

  async join(code: unknown, machine: { hostname?: unknown; rootDir?: unknown; os?: unknown; replaces?: unknown; neverRegistered?: unknown }, from: SignedFrom = {}): Promise<Outcome<{ deviceId: string; env: Record<string, string> }>> {
    if (typeof code !== 'string' || !code) return { ok: false, status: 400, error: 'send the code from My Machines as "code"' };
    const rootDir = text(machine.rootDir, 500);
    if (!rootDir || !path.isAbsolute(rootDir)) return { ok: false, status: 400, error: 'send the folder Koala may work in as "rootDir", a full path' };
    const meshLoginServer = this.deps.settings.meshLoginServer;
    if (!meshUsable(meshLoginServer)) return { ok: false, status: 409, error: NO_MESH };
    if (!this.deps.mesh) return { ok: false, status: 503, error: 'this Koala has a mesh address but cannot reach Headscale to let the machine join it' };
    const found = await this.deps.store.takeMachineJoinCode(hashMachineCode(code), this.now().toISOString());
    if (!found || found.expiresAt <= this.now().toISOString()) return { ok: false, status: 401, error: 'that command has expired or was already used: make a new one on My Machines' };

    const replaced = await this.replaced(found.ownerId, machine.replaces, machine.neverRegistered);
    const id = replaced?.id ?? uuidv4();
    const name = text(machine.hostname, 80) ?? 'machine';
    const os = text(machine.os, 80);
    const { os: _formerOs, signIn: _formerKey, previousSignIn: _formerPreviousKey, metricsClient: _formerMetrics, previousMetricsClient: _formerPreviousMetrics, ...kept } = replaced ?? { os: undefined };
    const koalaName = found.koalaName ?? (replaced ? await this.deps.installs?.unregisteredOn(replaced.id) : undefined);
    const device: LocalAgentDeviceMetadata = {
      ...kept,
      id,
      ownerId: found.ownerId,
      name,
      rootDir,
      joinedAt: this.now().toISOString(),
      createdAt: replaced?.createdAt ?? this.now().toISOString(),
      ...(os ? { os } : {}),
      ...(koalaName !== undefined ? { koalaWanted: { name: koalaName, at: this.now().toISOString() } } : {}),
    };
    if (replaced) await this.deps.store.saveLocalAgentDevice(device);
    else await this.deps.security.record({ ownerId: found.ownerId, kind: 'machine-joined', machine: name, ...(from.address ? { address: from.address } : {}), ...(os ? { device: os } : {}) }, (tx) => this.deps.store.saveLocalAgentDevice(device, tx));
    await this.deps.store.updateMachineJoin(found.hash, { set: { deviceId: id }, unset: ['keptUntil'] });
    await this.deps.store.deleteMachineJoinsOf(id, found.hash);
    this.deps.toOwner.machinesChanged(found.ownerId);
    if (!replaced) await this.deps.followers.joined(accountMachineOf(device)).catch((err: Error) => console.warn(`[machines] ${name} joined, but its Koala could not be told: ${err.message}`));
    const preAuthKey = (await this.deps.mesh.createPreAuthKey(found.ownerId, { reusable: false, expirySeconds: MACHINE_CODE_TTL_SECONDS })).key;
    const registrationCode = await this.deps.clients.machineRegistrationCode({ id, ownerId: found.ownerId });
    return {
      ok: true,
      value: {
        deviceId: id,
        env: {
          KOALA_ROOT_URL: this.deps.settings.url,
          KOALA_DEVICE_ID: id,
          KOALA_REGISTRATION_TOKEN: registrationCode,
          KOALA_ROOT_DIR: rootDir,
          MESH_LOGIN_SERVER: meshLoginServer,
          MESH_AUTH_KEY: preAuthKey,
          KOALA_REGISTRY: this.deps.settings.registry ?? '',
        },
      },
    };
  }

  async adoptFrom(ownerId: string, raw: unknown): Promise<{ adopted: number }> {
    const records = Array.isArray(raw) ? raw : [];
    const known = new Set((await this.deps.store.getLocalAgentDevices()).map((device) => device.id));
    let adopted = 0;
    for (const record of records) {
      const machine = adoptable(record);
      if (!machine || known.has(machine.id)) continue;
      await this.deps.security.record({ ownerId, kind: 'machine-joined', machine: machine.name }, (tx) => this.deps.store.saveLocalAgentDevice({ ...machine, ownerId }, tx));
      known.add(machine.id);
      adopted += 1;
    }
    return { adopted };
  }

  async koalaFor(deviceId: string): Promise<MachineKoala | undefined> {
    const device = await this.byId(deviceId);
    if (!device) return undefined;
    const place = await this.deps.koala.of(device.ownerId);
    if (!place) return undefined;
    return { url: place.url, resource: runResourceOf(place.audience) };
  }

  async putKoalaOn(ownerId: string, deviceId: string, name?: string): Promise<Outcome<{ placing: boolean }>> {
    const device = await this.byId(deviceId);
    if (!device || device.ownerId !== ownerId) return { ok: false, status: 404, error: 'no such machine on your account' };
    if (!this.deps.installs) return { ok: false, status: 503, error: 'this Koala does not put Koala on machines' };
    await this.deps.store.updateLocalAgentDevice(device.id, { set: { koalaWanted: { name: name ?? device.koalaWanted?.name ?? '', at: this.now().toISOString() } }, unset: ['koalaRefused'] });
    return this.deliverKoala(device.id);
  }

  async deliverWanted(): Promise<void> {
    for (const device of await this.deps.store.getLocalAgentDevices()) {
      if (device.koalaWanted) await this.deliverKoala(device.id);
    }
  }

  async deliverKoala(deviceId: string): Promise<Outcome<{ placing: boolean }>> {
    const found = await this.byId(deviceId);
    if (!found?.koalaWanted) return { ok: true, value: { placing: false } };
    const device = found.koalaWanted.at ? found : { ...found, koalaWanted: { ...found.koalaWanted, at: this.now().toISOString() } };
    if (!found.koalaWanted.at) await this.deps.store.updateLocalAgentDevice(device.id, { set: { koalaWanted: device.koalaWanted } });
    if (!this.deps.installs) return { ok: false, status: 503, error: 'this Koala does not put Koala on machines' };
    if (!device.meshIp && device.meshRefusal) {
      const error = `${device.name} is not on your private network: ${device.meshRefusal.reason}`;
      await this.deps.store.updateLocalAgentDevice(device.id, { set: { koalaRefused: { reason: error, at: this.now().toISOString() } }, unset: ['koalaWanted'] });
      this.deps.toOwner.machinesChanged(device.ownerId);
      return { ok: false, status: 409, error };
    }
    const refused = async (refusal: { status: number; error: string }): Promise<void> => {
      if (refusal.status !== 409 || device.meshIp) {
        await this.deps.store.updateLocalAgentDevice(device.id, { set: { koalaRefused: { reason: refusal.error, at: this.now().toISOString() } }, unset: ['koalaWanted'] });
        this.deps.toOwner.machinesChanged(device.ownerId);
      }
    };
    const placed = await this.deps.installs.start(device.ownerId, device, device.koalaWanted?.name || undefined, refused);
    if (!placed.ok && placed.waiting && device.koalaWanted) {
      await this.deps.store.updateLocalAgentDevice(device.id, { set: { koalaWanted: { ...device.koalaWanted, waiting: placed.waiting } } });
      this.deps.toOwner.machinesChanged(device.ownerId);
    }
    if (!placed.ok) return placed;
    await this.deps.store.updateLocalAgentDevice(device.id, { unset: ['koalaWanted', 'koalaRefused'] });
    return { ok: true, value: { placing: true } };
  }

  async tellKoala(ownerId: string): Promise<void> {
    for (const device of (await this.deps.store.getLocalAgentDevices()).filter((candidate) => candidate.ownerId === ownerId)) {
      const koala = await this.koalaFor(device.id);
      this.deps.toMachines.koala(device.id, koala ?? null);
    }
  }

  async remove(ownerId: string, deviceId: string, from: SignedFrom = {}): Promise<boolean> {
    const device = await this.byId(deviceId);
    if (!device || device.ownerId !== ownerId) return false;
    await this.deps.installs?.machineRemoved(device.id);
    await this.deps.security.record({ ownerId, kind: 'machine-removed', machine: device.name, ...from }, (tx) => this.deleted(device.id, tx));
    this.deps.toMachines.removed(device.id);
    await this.leaves(device);
    return true;
  }

  async uninstalled(deviceId: string, problem?: string): Promise<void> {
    const device = await this.byId(deviceId);
    if (!device?.removal) return;
    if (!this.deps.removals) throw new Error('this server removes no accounts, so a machine has no removal to tell');
    await this.deps.installs?.machineRemoved(device.id);
    await this.deps.removals.uninstalled(device.ownerId, { id: device.id, ...(problem ? { problem } : {}) });
    await this.deleted(device.id);
    await this.leaves(device);
  }

  private async deleted(deviceId: string, tx?: Tx): Promise<void> {
    await this.deps.store.deleteLocalAgentDevice(deviceId, tx);
    await this.deps.store.deleteMachineJoinsOf(deviceId, undefined, tx);
  }

  private async leaves(device: LocalAgentDeviceMetadata): Promise<void> {
    const ownerId = device.ownerId;
    this.deps.toOwner.machinesChanged(device.ownerId);
    if (device.meshIp && this.deps.mesh?.removeNode) {
      await this.deps.mesh.removeNode(ownerId, device.meshIp).catch((err: Error) => console.warn(`[machines] ${device.name} is removed, but its mesh node ${device.meshIp} could not be: ${err.message}`));
    }
    await this.deps.followers.removed(accountMachineOf(device)).catch((err: Error) => console.warn(`[machines] ${device.name} is removed, but its Koala could not be told: ${err.message}`));
  }

  async seen(deviceId: string): Promise<void> {
    await this.deps.store.updateLocalAgentDevice(deviceId, { set: { lastSeenAt: this.now().toISOString() }, unset: ['offSince'] });
    await this.ownerTold(deviceId);
  }

  async wentOff(deviceId: string): Promise<void> {
    const at = this.now().toISOString();
    await this.deps.store.updateLocalAgentDevice(deviceId, { set: { lastSeenAt: at, offSince: at } });
    await this.ownerTold(deviceId);
  }

  private async ownerTold(deviceId: string): Promise<void> {
    const device = await this.byId(deviceId);
    if (device) this.deps.toOwner.machinesChanged(device.ownerId);
  }

  async keyReplaced(deviceId: string, outcome: KeyReplaced): Promise<void> {
    const device = await this.byId(deviceId);
    if (!device) return;
    if (outcome.replaced) await this.deps.store.updateLocalAgentDevice(deviceId, { unset: ['keyReplacement'] });
    else await this.deps.store.updateLocalAgentDevice(deviceId, { set: { keyReplacement: { reason: outcome.problem, failedAt: this.now().toISOString() } } });
    this.deps.toOwner.machinesChanged(device.ownerId);
  }

  async recordMeshIp(deviceId: string, raw: unknown): Promise<void> {
    const meshIp = meshAddress(raw);
    if (!meshIp) return;
    const device = await this.byId(deviceId);
    if (!device) return;
    const asked = await this.heldMeshAddresses(device, meshIp);
    if ('held' in asked) await this.meshChanged(device, meshReported(device, meshIp, asked.held, this.now().toISOString()));
  }

  async checkMeshAddress(device: LocalAgentDeviceMetadata): Promise<void> {
    if (!device.meshIp) return;
    const asked = await this.heldMeshAddresses(device, device.meshIp);
    if ('held' in asked) await this.meshChanged(device, meshRechecked(device, asked.held, this.now().toISOString()));
  }

  private async heldMeshAddresses(device: LocalAgentDeviceMetadata, meshIp: string): Promise<{ held: string[] } | { notAskedYet: string }> {
    if (!this.deps.mesh) throw new Error(`${device.name}'s mesh address ${meshIp} cannot be checked: ${NO_MESH}`);
    try {
      return { held: await this.deps.mesh.meshAddresses(device.ownerId) };
    } catch (err) {
      const failure = failureOf(err);
      if (failure.kind === 'final') throw new Error(`${device.name}'s mesh address ${meshIp} cannot be checked: the private network refused to say which addresses are its owner's (${failure.reason})`);
      console.warn(`[machines] ${device.name}'s mesh address ${meshIp} is left as it was: the private network could not be asked just now (${failure.reason})`);
      return { notAskedYet: failure.reason };
    }
  }

  private async meshChanged(device: LocalAgentDeviceMetadata, change: MeshChange | undefined): Promise<void> {
    if (!change || !await this.deps.store.updateLocalAgentDevice(device.id, change)) return;
    const { meshIp: _formerIp, meshRefusal: _formerRefusal, ...rest } = device;
    await this.deps.koala.machineAddress(accountMachineOf({ ...rest, ...change.set }));
    this.deps.toOwner.machinesChanged(device.ownerId);
    await this.deps.followers.changed(device.ownerId).catch((err: Error) => console.warn(`[machines] ${device.name}'s mesh address changed, but its Koala could not be told: ${err.message}`));
  }
}
