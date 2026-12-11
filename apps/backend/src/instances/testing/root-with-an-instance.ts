import type { NextFunction, Request, Response, Router } from 'express';
import type { Database } from '../../platform/index.js';
import { harnessApp, mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { instancesRouter } from '../routes/instances.js';
import { InstanceService } from '../services/InstanceService.js';
import type { InstanceRecord } from '../lib/instances.js';
import { koalaPlacedAndUp, testInstanceClients } from './placed-koala.js';
import { rootProviderAt } from './registration-code.js';
import type { RootProvider } from '../services/RootProvider.js';
import { generateIdentityKey, identityKeysFrom } from '../lib/identity-token.js';
import { serveInProcess } from './serve-in-process.js';

export interface RootAndInstance {
  db: Database;
  instance: { rootUrl: string; instanceId: string; token: () => Promise<string> };
  fetch: typeof fetch;
  record: () => Promise<InstanceRecord>;
  close: () => Promise<void>;
}

export interface RootWithAnInstance extends RootAndInstance {
  harness: Harness;
}

const PREFIX = '/api/instances';

function rootOfInstances() {
  let service: InstanceService | undefined;
  let appClients: RootProvider | undefined;
  const settings = {
    rootUrl: '', rootPublicKeys: () => ['PEM'], registry: 'r', imageTag: 'new222', domain: 'koala.dev', meshLoginServer: 'https://mesh.koala.dev', ...testInstanceClients,
    releases: { hasChart: () => false, releases: async () => [
      { imageTag: 'old111', version: 'v2026.10.29', servedAt: '2026-10-29T00:00:00Z' },
      { imageTag: 'new222', version: 'v2026.10.30', servedAt: '2026-10-30T00:00:00Z' },
    ] },
  };
  const router = (db: Database): Router => {
    service = new InstanceService(db, settings);
    return instancesRouter({ instances: service, chart: async () => '', operatorOnly: (_req: Request, _res: Response, next: NextFunction) => next(), get appClients() { return appClients; } });
  };
  const joined = async (db: Database, url: string, doFetch: typeof fetch, close: () => Promise<void>): Promise<RootAndInstance> => {
    settings.rootUrl = url;
    appClients = rootProviderAt({ db, url, signing: identityKeysFrom(generateIdentityKey()) });
    const placed = await koalaPlacedAndUp(service!, db, TEST_USER.id, { id: 'box', name: 'box', meshIp: '100.64.0.9' }, 'luno');
    await service!.report(placed.instanceId, placed.token, { status: 'ready', detail: 'Installed', imageTag: 'old111', meshIp: '100.64.0.9', presence: true });
    return {
      db,
      instance: { rootUrl: url, instanceId: placed.instanceId, token: async () => placed.token },
      fetch: doFetch,
      record: async () => (await db.instances.getInstances()).find((entry) => entry.id === placed.instanceId)!,
      close,
    };
  };
  return { router, joined };
}

export async function rootWithAnInstance(): Promise<RootWithAnInstance> {
  const root = rootOfInstances();
  const harness = await mountRouter({ db: 'own', prefix: PREFIX, router: root.router });
  return { ...await root.joined(harness.db, harness.url(''), globalThis.fetch, () => harness.close()), harness };
}

export async function rootWithAnInstanceInProcess(): Promise<RootAndInstance> {
  const root = rootOfInstances();
  const db = memoryDatabase();
  const app = await harnessApp({ prefix: PREFIX, router: root.router }, db, () => TEST_USER);
  const served: typeof fetch = async (input, init) => serveInProcess(app, new Request(input, init));
  return root.joined(db, 'http://root.test', served, async () => undefined);
}
