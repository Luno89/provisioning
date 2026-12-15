import { createHash, randomBytes } from 'node:crypto';
import { inject } from 'vitest';
import { localCommands, wipeSteps, type Reporter } from '@koala/provision';
import { asSetup } from '@koala/provision/testing/setup-failed';
import { runStamp } from '@koala/environments';
import { k3sServiceStep } from '@koala/environments/k3s';
import { k3sContainer, type K3sPlace } from '@koala/environments/testing';
import { clusterAccessOfKubeconfig } from '../services/ClusterAccess.js';
import { k3sEndOf } from './k3s-ending.js';

export interface SharedK3sOf {
  admin: string;
  place: K3sPlace;
}

export interface TestNamespaces {
  name(prefix: string): string;
  removeAll(): Promise<void>;
}

export const FILE_MARK = `${runStamp(process.env)}-${randomBytes(3).toString('hex')}`;

const KUBERNETES_NAME = 63;
const HASH = 8;

export function fittedName(mark: string, readable: string): string {
  const clean = readable.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!clean) throw new Error(`a test's name under ${mark} needs a readable part of letters or digits, and ${JSON.stringify(readable)} has none`);
  const whole = `${mark}-${clean}`;
  if (whole.length <= KUBERNETES_NAME) return whole;
  const room = KUBERNETES_NAME - mark.length - 2 - HASH;
  if (room < 1) throw new Error(`the stamp ${mark} leaves no room in Kubernetes' ${KUBERNETES_NAME} characters for a readable name`);
  return `${mark}-${clean.slice(0, room).replace(/-+$/, '')}-${createHash('sha256').update(whole).digest('hex').slice(0, HASH)}`;
}

const quiet: Reporter = { started: () => undefined, alreadyDone: () => undefined, line: () => undefined, done: () => undefined, failed: () => undefined };

export async function wipedOn(shared: SharedK3sOf, mark: string): Promise<void> {
  const commands = localCommands(process.env);
  const { access, target } = clusterAccessOfKubeconfig(shared.admin, shared.place.name);
  const step = { ...k3sServiceStep(k3sContainer(shared.place), () => (args) => access.kubectl(target, args)), ended: async () => k3sEndOf(shared.place) };
  await asSetup(() => wipeSteps([step], { commands }, quiet, { mark }));
}

export function testNamespaces(shared: SharedK3sOf): TestNamespaces {
  const mark = `${FILE_MARK}${randomBytes(2).toString('hex')}`;
  let named = 0;
  return {
    name: (prefix) => fittedName(`${mark}${(named++).toString(36)}`, prefix),
    removeAll: () => wipedOn(shared, mark),
  };
}

export const wipeFileNamespaces = (): Promise<void> => wipedOn(inject('k3s'), `${FILE_MARK}`);
