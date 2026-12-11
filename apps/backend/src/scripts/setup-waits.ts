import { fileURLToPath } from 'node:url';
import type { MongoClient } from 'mongodb';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import type { Source } from '@koala/engine-core/until';
import type { ClusterWatch } from '@koala/provision';
import { clusterAccessFrom } from '../infrastructure/index.js';
import { setupWaits, type MongoHeard } from '../instances/index.js';
import { mongoClientFor, setupWaitsSettingsFrom, type SetupWaitsSettings } from '../platform/index.js';

const failedWith = (err: unknown): MongoHeard => ({ failed: { code: (err as { code?: unknown }).code, message: err instanceof Error ? err.message : String(err) } });

export function mongoHeard(uri: string, reopen: Reopening = reopening()): Source<MongoHeard> {
  return (listener) => {
    let closed = false;
    let client: MongoClient | undefined;
    const open = async (): Promise<void> => {
      while (!closed) {
        const made = mongoClientFor(uri, { serverSelectionTimeoutMS: 0 });
        client = made;
        made.on('serverHeartbeatFailed', (event) => { if (!closed) listener.change(failedWith(event.failure)); });
        try {
          await made.connect();
          await made.db('admin').command({ ping: 1 });
          if (!closed) listener.change({ answered: true });
          return;
        } catch (err) {
          await made.close();
          if (closed) return;
          listener.change(failedWith(err));
          if (!closed) await reopen.after();
        }
      }
    };
    open().catch((err: unknown) => listener.broke(err instanceof Error ? err.message : String(err)));
    return {
      close: () => {
        closed = true;
        void client?.close();
      },
    };
  };
}

export async function setupWaitsOn(settings: Pick<SetupWaitsSettings, 'step' | 'after' | 'podNamespace'>, cluster: ClusterWatch, mongo: Source<MongoHeard>, say: (line: string) => void): Promise<void> {
  say(`[setup] ${settings.step} waits for the instance's Mongo${settings.after.length ? ` and for ${settings.after.join(', ')}` : ''}`);
  await setupWaits(settings.step, settings.after, {
    cluster,
    namespace: settings.podNamespace,
    mongo,
    say: (what, waiting) => say(`[setup] still waiting for ${what} (${waiting})`),
  });
  say(`[setup] ${settings.step} may run`);
}

export async function setupWaitsStep(env: Readonly<Record<string, string | undefined>>, say: (line: string) => void, serviceAccountDir?: string): Promise<void> {
  const settings = setupWaitsSettingsFrom(env, serviceAccountDir);
  const access = clusterAccessFrom(settings.clusters, { role: settings.role.role });
  await setupWaitsOn(settings, access.chartCluster(access.own()), mongoHeard(settings.mongo.uri), say);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  setupWaitsStep(process.env, (line) => console.log(line)).catch((err: Error) => {
    console.error(`[setup] ${err.message}`);
    process.exitCode = 1;
  });
}
