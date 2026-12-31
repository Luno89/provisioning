import type express from 'express';
import type { Database } from '../../platform/index.js';
import { TEST_DATA_KEY } from '../../platform/lib/test-database.js';
import { createAuth, type Auth } from '../../platform/middleware/auth.js';
import { browserSessionsFor, type BrowserSessions } from '../../platform/services/BrowserSessions.js';
import { signedInWithPassword } from '../../accounts/testing/password-sign-in.js';
import { AuthService } from '../../accounts/services/AuthService.js';
import type { DependencyId } from '../../platform/lib/dependencies.js';
import type { AccessRevocations } from '../../platform/services/AccessRevocations.js';
import { rootAuthOver } from '../../platform/testing/root-auth.js';
import { generateIdentityKey, identityKeysFrom, publicKeyPem, trustedKeys, type IdentityKeyPair } from '../lib/identity-token.js';
import type { RootProvider } from '../services/RootProvider.js';
import type { InstanceReach } from '../services/InstanceReach.js';
import { RootSignIn } from '../services/RootSignIn.js';
import { runBearersFor } from '../wiring/sign-in.js';
import { InstanceService } from '../services/InstanceService.js';
import { EdgeRevocations } from '../services/EdgeRevocations.js';
import { cspHeader } from '../../platform/lib/csp.js';
import { signInRouter } from '../routes/sign-in.js';
import { IdentityService } from '../services/IdentityService.js';
import { openRoutesOf } from '../../open-routes.js';

export const rootSigning = identityKeysFrom(generateIdentityKey());
const INSTANCE_SESSION ='instance-session-key-for-the-round-trip';
const DATA_KEY = 'instance-data-key-for-the-round-trip-0001';

export interface Served { url: string; app: express.Express }

export type Jar = Map<string, string>;

export const SESSION_ID_COOKIE = 'koala_sid';

export const remember = (jar: Jar, answer: Response): void => {
  for (const line of answer.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const at = pair!.indexOf('=');
    const name = pair!.slice(0, at);
    const value = pair!.slice(at + 1);
    if (value === '' || /expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
};

export const cookieOf = (jar: Jar): string => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');

export const sessionIdOf = (jar: Jar): string | undefined => {
  const held = jar.get(SESSION_ID_COOKIE);
  return held ? /^s:([^.]+)\./.exec(decodeURIComponent(held))?.[1] : undefined;
};

export interface ThroughRootOptions {
  rootDb: Database;
  instanceDb: Database;
  root: Served;
  instance: Served;
  reach: InstanceReach;
  instanceId: string;
  ownerId: string;
  revocations: AccessRevocations;
  dependency: { failed(dependency: DependencyId, err: unknown): unknown };
  now?: () => number;
}

export interface ThroughRoot {
  provider: RootProvider;
  rootService: InstanceService;
  sessions: BrowserSessions;
  signIn: RootSignIn;
  instanceAuth: Auth;
  clientKeys: IdentityKeyPair;
  registrationCode: string;
  rootAuth: Auth;
  rootRevocations: AccessRevocations;
  signInAtRoot(person: { id: string; email: string }): Promise<Jar>;
  koalaProcess(): { sessions: BrowserSessions; signIn: RootSignIn };
}

export async function servedThroughRoot(options: ThroughRootOptions): Promise<ThroughRoot> {
  const { rootDb, instanceDb, root, instance, instanceId, ownerId } = options;
  await rootDb.instances.saveInstance({ id: instanceId, ownerId, url: instance.url, createdAt: 'x', updatedAt: 'x', status: 'ready' });

  const world = rootAuthOver(rootDb, { publicUrl: root.url, open: openRoutesOf('root'), signing: rootSigning, instanceReach: options.reach });
  const { provider, auth: rootAuth, revocations: rootRevocations } = world;
  const rootService = new InstanceService(rootDb, { rootUrl: root.url, rootPublicKeys: () => [], registry: '', imageTag: 'dev', serviceCaller: (token) => provider.serviceCaller(token), registrationCode: (placed) => provider.registrationCode(placed), dataKey: TEST_DATA_KEY });
  const csp = cspHeader('enforce')!;
  root.app.use((_req, res, next) => { res.setHeader(csp.name, csp.value); next(); });
  world.mount(root.app);
  options.revocations.listen((event) => new EdgeRevocations(instanceDb).recordUserRevocation(event));
  const signInAtRoot = async (person: { id: string; email: string }): Promise<Jar> => (await signedInWithPassword(root.url, rootDb.accounts, person.id)).jar;
  const registrationCode = await provider.registrationCode({ id: instanceId, ownerId });
  const clientKeys = identityKeysFrom(generateIdentityKey());

  const koalaProcess = (): { sessions: BrowserSessions; signIn: RootSignIn } => {
    const sessionsHere = browserSessionsFor('instance', instance.url, { store: instanceDb.platform, secret: INSTANCE_SESSION });
    return {
      sessions: sessionsHere,
      signIn: new RootSignIn({
        kind: 'instance',
        clientId: instanceId,
        rootUrl: root.url,
        publicUrl: instance.url,
        owner: ownerId,
        clientKeys,
        registrationCode,
        dataKey: DATA_KEY,
      }, { store: instanceDb, sessions: sessionsHere, revocations: options.revocations, dependency: options.dependency }, options.now),
    };
  };
  const { sessions, signIn } = koalaProcess();
  const instanceAuth = createAuth({ db: instanceDb, publicUrl: instance.url, role: 'instance', open: openRoutesOf('instance'), instanceOwnerId: ownerId, throughRoot: { sessions, signIn }, bearer: runBearersFor(signIn, instanceDb, { role: 'instance', instanceOwnerId: ownerId }) });
  const identity = new IdentityService({ role: 'instance', trusted: trustedKeys([publicKeyPem(rootSigning.publicKey)]), instance: { id: instanceId, ownerId, rootUrl: root.url } }, instanceDb);
  instance.app.use('/api', instanceAuth.requireAuth);
  const confirmations = new AuthService(instanceDb, { codeKey: DATA_KEY, security: undefined, happenings: undefined, ...(options.now ? { now: options.now } : {}) });
  instance.app.use('/api/auth', signInRouter({ signIn, sessions, identity, publicUrl: instance.url, confirmations }));

  return { provider, rootService, sessions, signIn, instanceAuth, clientKeys, registrationCode, rootAuth, rootRevocations, signInAtRoot, koalaProcess };
}

export async function walkedThroughRoot(appAt: string, start: string, stops: (at: string, next: string) => boolean, headers: Record<string, string> = {}): Promise<{ appJar: Jar; at: string }> {
  const appJar: Jar = new Map();
  const rootJar: Jar = new Map();
  const follow = async (at: string): Promise<string> => {
    const jar = at.startsWith(appAt) ? appJar : rootJar;
    const res = await fetch(at, { redirect: 'manual', headers: { ...headers, ...(jar.size ? { cookie: cookieOf(jar) } : {}) } });
    remember(jar, res);
    const location = res.headers.get('location');
    if (!location || ![302, 303].includes(res.status)) throw new Error(`${at} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const next = new URL(location, at).toString();
    return stops(at, next) ? next : follow(next);
  };
  return { appJar, at: await follow(start) };
}

export async function signInThroughRoot(rootUrl: string, at: string, rootJar: Jar, from: Record<string, string> = {}): Promise<{ instanceJar: Jar; landed: Response }> {
  const instanceJar: Jar = new Map();
  const rootOrigin = new URL(rootUrl).origin;
  const atOrigin = new URL(at).origin;
  let answer = await fetch(`${at}/api/auth/oidc/start`, { redirect: 'manual', headers: from });
  remember(instanceJar, answer);
  for (;;) {
    const location = answer.headers.get('location');
    if (answer.status < 300 || answer.status >= 400 || !location) return { instanceJar, landed: answer };
    const next = new URL(location, answer.url);
    if (next.hash.startsWith('#/')) return { instanceJar, landed: answer };
    if (next.origin !== rootOrigin && next.origin !== atOrigin) return { instanceJar, landed: answer };
    const jar = next.origin === rootOrigin ? rootJar : instanceJar;
    answer = await fetch(next, { redirect: 'manual', headers: { ...(next.origin === rootOrigin ? {} : from), cookie: cookieOf(jar) } });
    remember(jar, answer);
  }
}
