import type { UpdateSetting } from './instance-updates.js';
import type { SignInKey } from './oidc.js';
import type { KoalaInstallRecord } from './koala-installs.js';
import type { InstanceSetup, SetupAsked } from './instance-setup.js';
import type { MeshRefusal } from '../../platform/index.js';

export type InstanceStatus = 'waiting' | 'joined' | 'installing' | 'ready' | 'failed';

export const INSTANCE_STATUSES: readonly InstanceStatus[] = ['waiting', 'joined', 'installing', 'ready', 'failed'];

export interface Removing {
  at: string;
  why: string;
}

export interface ServiceState {
  status?: InstanceStatus | string | undefined;
  servedAt?: string | undefined;
  removing?: Removing | undefined;
}

export const inService = (instance: ServiceState): boolean =>
  instance.removing === undefined && (instance.status === undefined
  || instance.status === 'ready'
  || (Boolean(instance.servedAt) && (instance.status === 'installing' || instance.status === 'failed')));

export const servingOf = <T extends ServiceState>(instances: readonly T[]): T | undefined => instances.find(inService);

export interface MachinesKoalaState extends ServiceState {
  url: string;
  install?: Pick<KoalaInstallRecord, 'state' | 'revision'> | undefined;
}

export const putOnItsMachine = (install: MachinesKoalaState['install']): boolean =>
  install?.revision !== undefined && install.state !== 'failed';

export const machinesKoala = (instance: MachinesKoalaState): boolean =>
  instance.removing === undefined && Boolean(instance.url) && (inService(instance) || putOnItsMachine(instance.install));

export const machinesKoalaOf = <T extends MachinesKoalaState>(instances: readonly T[]): T | undefined => instances.find(machinesKoala);

export const stampServed = <T extends ServiceState & { updatedAt: string }>(instance: T): T & { servedAt?: string | undefined } =>
  instance.status === 'ready' && !instance.servedAt ? { ...instance, servedAt: instance.updatedAt } : instance;

export interface MachineMeshHeld {
  meshIp?: string | undefined;
  meshRefusal?: MeshRefusal | undefined;
}

export interface MachineAddress extends MachineMeshHeld {
  id: string;
  ownerId: string;
}

export function addressFollowed(instance: MachineMeshHeld, machine: MachineMeshHeld): { meshIp: string | undefined; meshRefusal: MeshRefusal | undefined } | undefined {
  const meshRefusal = machine.meshIp ? undefined : machine.meshRefusal;
  const same = instance.meshIp === machine.meshIp && JSON.stringify(instance.meshRefusal) === JSON.stringify(meshRefusal);
  return same ? undefined : { meshIp: machine.meshIp, meshRefusal };
}

export interface InstanceRecord {
  id: string;
  ownerId: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  status?: InstanceStatus | undefined;
  detail?: string | undefined;
  servedAt?: string | undefined;
  machine?: string | undefined;
  machineId?: string | undefined;
  name?: string | undefined;
  meshIp?: string | undefined;
  meshRefusal?: MeshRefusal | undefined;
  addresses?: InstanceAddresses | undefined;
  groups?: InstanceGroup[] | undefined;
  updates?: UpdateSetting | undefined;
  running?: string | undefined;
  dataVersion?: number | undefined;
  previous?: string | undefined;
  signIn?: SignInKey | undefined;
  install?: KoalaInstallRecord | undefined;
  setup?: InstanceSetup | undefined;
  setupAsked?: SetupAsked | undefined;
  route?: RouteProof | undefined;
  removing?: Removing | undefined;
}

export interface RouteProof {
  meshIp?: string | undefined;
  answeredAt?: string | undefined;
  why?: string | undefined;
}

export const routeUnproven = (instance: { meshIp?: string | undefined; route?: RouteProof | undefined }): boolean =>
  instance.route !== undefined && (!instance.route.answeredAt || instance.route.meshIp !== instance.meshIp);

export interface InstanceGroup {
  projectId: string;
  name: string;
}

export type NestedState = 'issuing' | 'ready';

export interface InstanceAddresses {
  nested: boolean;
  state?: NestedState | undefined;
  detail?: string | undefined;
}
