import { randomBytes } from 'node:crypto';
import { inject } from 'vitest';
import { localCommands, type ComposeContext, type Progress } from '@koala/provision';
import { runStamp } from '@koala/environments';
import { k3sWipe } from '@koala/environments/k3s';
import type { K3sPlace } from '@koala/environments/testing';
import { k3sEndOf } from './k3s-ending.js';
import { clusterAccessOfKubeconfig } from '../services/ClusterAccess.js';

export interface SharedK3sOf {
  admin: string;
  place: K3sPlace;
}

export interface TestNamespaces {
  name(prefix: string): string;
  removeAll(): Promise<void>;
}

export const FILE_MARK = `${runStamp(process.env)}-${randomBytes(3).toString('hex')}`;

export const NAMESPACE_MARK_LENGTH = `${FILE_MARK}00000-`.length;

const quiet: Progress = { line: () => undefined };

export async function wipedOn(shared: SharedK3sOf, mark: string): Promise<void> {
  const commands = localCommands(process.env);
  const { access, target } = clusterAccessOfKubeconfig(shared.admin, shared.place.name);
  const wipe = k3sWipe<ComposeContext>(() => (args) => access.kubectl(target, args), async () => k3sEndOf(shared.place));
  await wipe({ commands }, quiet, { mark });
}

export function testNamespaces(shared: SharedK3sOf): TestNamespaces {
  const mark = `${FILE_MARK}${randomBytes(2).toString('hex')}`;
  let named = 0;
  return {
    name: (prefix) => `${mark}${(named++).toString(36)}-${prefix}`,
    removeAll: () => wipedOn(shared, mark),
  };
}

export const wipeFileNamespaces = (): Promise<void> => wipedOn(inject('k3s'), `${FILE_MARK}`);
