import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localCommands } from '@koala/provision';
import { recordOf, runStamp } from '@koala/environments';
import { k3s, k3sKubeconfig, type K3sPlace } from '@koala/environments/k3s';
import { applyWorld, testK3sPlace } from '@koala/environments/testing';
import type { ServiceAccount } from '../lib/cluster-places.js';
import { clusterAccessOfKubeconfig } from '../services/ClusterAccess.js';

declare module 'vitest' {
  export interface ProvidedContext {
    k3s: { admin: string; account: ServiceAccount; place: K3sPlace };
  }
}

export interface SharedK3s {
  place: K3sPlace;
  admin: string;
  account: ServiceAccount;
  folder: string;
  remove(): Promise<void>;
}

export const sharedK3sFolder = (project: string, env: NodeJS.ProcessEnv = process.env): string => join(tmpdir(), `k3s-${runStamp(env)}-${project}`);

export async function sharedK3s(project: string): Promise<SharedK3s> {
  const place = await testK3sPlace(sharedK3sFolder(project));
  const remove = await applyWorld([{ record: recordOf(k3s, place) }]);
  try {
    const admin = await k3sKubeconfig(place, localCommands(process.env));
    writeFileSync(join(place.folder, 'admin.yaml'), admin, { mode: 0o600 });
    const { access, target } = clusterAccessOfKubeconfig(admin, place.name);
    await access.kubectl(target, ['create', 'serviceaccount', 'koala', '-n', 'default']);
    await access.kubectl(target, ['create', 'clusterrolebinding', 'koala', '--clusterrole=cluster-admin', '--serviceaccount=default:koala']);
    const token = (await access.kubectl(target, ['create', 'token', 'koala', '-n', 'default', '--duration=1h'])).trim();
    const account: ServiceAccount = { host: '127.0.0.1', port: place.port, caFile: join(place.folder, 'ca.crt'), tokenFile: join(place.folder, 'token') };
    writeFileSync(account.caFile, Buffer.from(/certificate-authority-data: (\S+)/.exec(admin)![1]!, 'base64').toString('utf8'), { mode: 0o600 });
    writeFileSync(account.tokenFile, token, { mode: 0o600 });
    return { place, admin, account, folder: place.folder, remove };
  } catch (failure) {
    await remove();
    throw failure;
  }
}
