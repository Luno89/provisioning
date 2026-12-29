import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { peopleAtRoot, type PeopleAtRoot } from '../../accounts/testing/people.js';
import { SecurityEvents, type AppOnKoala } from '../../accounts/index.js';
import { instancesRouter } from '../../instances/routes/instances.js';
import type { InstanceService } from '../../instances/services/InstanceService.js';
import type { Database } from '../../platform/index.js';
import { ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';

export const KOALA_ID = 'inst-ann';
const SERVICE_TOKEN = 'service-token';

export const KOALA_OWNER = { id: 'ann', email: 'ann@example.com' };
export const COLLABORATOR = { id: 'bo', email: 'bo@example.com' };

export const koalaAt = (rootUrl: string): ProjectPeopleAtRoot => new ProjectPeopleAtRoot({ rootUrl, instanceId: KOALA_ID, token: async () => SERVICE_TOKEN });

export const BOOKS: AppOnKoala = { app: 'dep-books', name: 'Books', normal: 'user', admin: 'admin', choices: ['user', 'admin'], address: 'https://books.ann.example' };

export function rootsClosedAfterEach(): (apps?: readonly AppOnKoala[]) => Promise<RootServingPeople> {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const close of closers.splice(0)) await close(); });
  return async (apps = []) => {
    const root = await rootServingPeople(KOALA_OWNER, apps);
    closers.push(root.close);
    return root;
  };
}

export interface RootServingPeople {
  url: string;
  db: Database;
  sent: PeopleAtRoot['sent'];
  narrowed: PeopleAtRoot['narrowed'];
  removed: PeopleAtRoot['removed'];
  people: PeopleAtRoot['people'];
  security: SecurityEvents;
  ownerIs(owner: { id: string; email: string }): Promise<void>;
  koala(): ProjectPeopleAtRoot;
  close(): Promise<void>;
}

export async function rootServingPeople(owner?: { id: string; email: string }, apps: readonly AppOnKoala[] = []): Promise<RootServingPeople> {
  const db = memoryDatabase();
  const { people, sent, narrowed, removed } = peopleAtRoot(db, { apps: { [KOALA_ID]: apps } });
  const instances = mock<Pick<InstanceService, 'ownerOf'>>();
  const ownerIs = async (who: { id: string; email: string }): Promise<void> => {
    await db.accounts.saveUser({ ...who, twoFactorEnabled: false, createdAt: 't', emailVerified: true });
    instances.ownerOf.calledWith(KOALA_ID, SERVICE_TOKEN).mockResolvedValue({ ok: true, value: { ownerId: who.id } });
  };
  if (owner) await ownerIs(owner);
  const app = express();
  app.use(express.json());
  const security = new SecurityEvents({ store: db.accounts });
  app.use('/api/instances', instancesRouter({ instances: instances as never, chart: async () => '', people, security }));
  const server = http.createServer(app);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    db,
    sent,
    narrowed,
    removed,
    people,
    security,
    ownerIs,
    koala: () => koalaAt(url),
    close: () => new Promise<void>((done) => { server.close(() => done()); }),
  };
}
