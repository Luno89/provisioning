import express, { type Express, type Router, type Request, type Response, type NextFunction } from 'express';
import http from 'http';
import axios from 'axios';
import { emptiedEachTime, testDatabase } from '../lib/test-database.js';
import type { Database } from '../lib/db-interface.js';
import { errorResponder } from '../middleware/async-route.js';
import { principalOf, type Claim, type ClaimSettings, type Principal } from '../lib/permissions.js';
import type { UserMetadata } from '../lib/types.js';

type Membership = Omit<Extract<Claim, { role: 'collaborator' }>, 'role'>;

export type HarnessUser = Pick<UserMetadata, 'id' | 'email'> & Partial<UserMetadata> & { collaboratesOn?: readonly (string | Membership)[] };

const harnessPrincipal = (user: HarnessUser, settings: ClaimSettings): Principal => {
  const principal = principalOf(user, settings);
  return { ...principal, claims: [...principal.claims, ...(user.collaboratesOn ?? []).map((on): Claim => ({ role: 'collaborator', ...(typeof on === 'string' ? { project: on } : on) }))] };
};

export const TEST_USER: HarnessUser = { id: 'test-user', email: 'test@example.com' };

export interface HarnessOptions {
  router: (db: Database) => Router | Promise<Router>;
  prefix: string;
  user?: HarnessUser | null;
  claims?: ClaimSettings | undefined;
  open?: boolean | undefined;
  db?: Database | 'own' | undefined;
}

export interface Harness {
  url: (path: string) => string;
  db: Database;
  setUser: (user: HarnessUser | null) => void;
  close: () => Promise<void>;
}

export async function harnessApp(opts: HarnessOptions, db: Database, user: (req: Request) => HarnessUser | null): Promise<Express> {
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    const current = user(req);
    if (!current) return opts.open ? next() : res.status(401).json({ error: 'Session missing' });
    (req as unknown as { user: HarnessUser }).user = current;
    (req as unknown as { principal: Principal }).principal = harnessPrincipal(current, opts.claims ?? { role: 'root' });
    next();
  });
  app.use(opts.prefix, await opts.router(db));
  app.use(errorResponder);
  return app;
}

let fileDatabase: ReturnType<typeof emptiedEachTime> | undefined;

export async function mountRouter(opts: HarnessOptions): Promise<Harness> {
  axios.defaults.proxy = false;
  const db = opts.db === 'own' ? await testDatabase() : opts.db ?? await (await (fileDatabase ??= emptiedEachTime()))();

  let current: HarnessUser | null = opts.user === undefined ? TEST_USER : opts.user;
  const app = await harnessApp(opts, db, () => current);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };

  return {
    url: (path: string) => `http://localhost:${port}${path}`,
    db,
    setUser: (user) => { current = user; },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
