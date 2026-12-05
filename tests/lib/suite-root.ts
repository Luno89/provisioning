import { readFileSync } from 'node:fs';
import { devFile, devTemporalCaFile } from './dev-temporal.js';
import { DEV_TEMPORAL_ADDRESS, suiteNamespaceSettings } from './suite-namespace.js';
import { temporalSetupStep } from '../../apps/backend/src/scripts/temporal-setup.js';
import { hostContainers } from './dead-states.js';
import { pinnedImage } from './pinned-image.js';
import { randomBytes } from 'node:crypto';
import { leaseMongo } from '../../apps/backend/src/platform/lib/mongo-lease.js';
import { signInWithPassword } from '../../apps/backend/src/accounts/services/sign-in/password-at-root.js';

export interface SuiteRoot {
  suite: string;
  database: string;
  mongoUri: string;
  setupCode: string;
  namespace: string;
  metricsPort: number;
  env: string[];
}

export interface FirstAdmin {
  id: string;
  email: string;
  password: string;
  cookie: string;
}

export function withDatabase(uri: string, database: string): string {
  const match = /^(mongodb(?:\+srv)?:\/\/[^/?]+)(\/[^?]*)?(\?.*)?$/.exec(uri);
  if (!match) throw new Error(`not a MongoDB URI: ${uri}`);
  return `${match[1]}/${database}${match[3] ?? ''}`;
}

export function suiteRoot(suite: string, metricsPort: number): SuiteRoot {
  const stamp = Date.now().toString(36);
  const database = `koala_${suite.replace(/-/g, '_')}_${stamp}`;
  const base = process.env.MONGO_URI?.trim();
  if (!base) throw new Error(`${suite} makes its root a database of its own beside MONGO_URI, which is not set: run it with the dev stack's apps/backend/.env, which names it`);
  const mongoUri = withDatabase(base, database);
  const setupCode = randomBytes(12).toString('base64url');
  const namespace = `${suite}-${stamp}`;
  return {
    suite, database, mongoUri, setupCode, namespace, metricsPort,
    env: [
      '-e', 'ROLE=root', '-e', `MONGO_URI=${mongoUri}`, '-e', `ADMIN_SETUP_CODE=${setupCode}`, '-e', 'CERTIFICATES=internal',
      '-e', `TEMPORAL_CONNECTION_ADDRESS=${DEV_TEMPORAL_ADDRESS}`, '-e', `TEMPORAL_NAMESPACE=${namespace}`, '-e', 'TERRAFORM_STATE=local', '-e', 'DATA_DIR=/app/apps/backend/data', '-e', `HEADSCALE_URL=${DEV_HEADSCALE}`,
    ],
  };
}

export { DEV_TEMPORAL_ADDRESS };

export const DEV_HEADSCALE = 'http://127.0.0.1:8080';

export async function firstAdmin(rootUrl: string, root: SuiteRoot): Promise<FirstAdmin> {
  const email = `${root.suite}-owner-${Date.now().toString(36)}@example.com`;
  const password = randomBytes(18).toString('base64url');
  const post = (path: string, body: unknown) => fetch(`${rootUrl}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const registered = await post('/auth/register', { email, password, inviteCode: root.setupCode });
  if (registered.status !== 200) throw new Error(`the first admin could not sign up on ${rootUrl}: ${registered.status} ${await registered.text()}`);
  const { cookie } = await signInWithPassword(rootUrl, { email, password });
  const me = await fetch(`${rootUrl}/api/auth/me`, { headers: { cookie } });
  const body = await me.json() as { id?: string; email?: string; error?: string };
  if (me.status !== 200 || !body.id || !body.email) throw new Error(`the first admin signed in on ${rootUrl} but root does not read it: ${me.status} ${body.error ?? ''}`);
  return { id: body.id, email: body.email, password, cookie };
}

export async function temporalContainer(): Promise<string> {
  const name = (await hostContainers.named('label=com.docker.compose.service=temporal'))[0];
  if (!name) throw new Error('the dev stack\'s Temporal is not running');
  return name;
}

export const temporalCli = async (args: string[]): Promise<string> =>
  hostContainers.runToEnd(['--network', `container:${await temporalContainer()}`, pinnedImage('temporalio/admin-tools'), 'temporal', ...args, '--address', '127.0.0.1:7236']);

export const temporal = (args: string[]): Promise<string> => temporalCli(['operator', ...args]);

export async function readySuiteNamespace(namespace: string): Promise<void> {
  await temporalSetupStep(suiteNamespaceSettings(readFileSync(devFile('apps/backend/.env'), 'utf8'), namespace, devTemporalCaFile()), (line) => console.log(`  ${line}`));
}

export async function dropSuiteDatabase(root: SuiteRoot): Promise<void> {
  if (!root.database.startsWith('koala_')) throw new Error(`${root.database} is not a suite's database`);
  const { client, release } = await leaseMongo(root.mongoUri);
  try {
    await client.db(root.database).dropDatabase();
  } finally {
    await release();
  }
}
