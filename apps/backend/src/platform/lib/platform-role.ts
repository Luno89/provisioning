import crypto from 'crypto';
import {
  appSigningKeysFrom,
  identityKeysFrom,
  trustedKeys,
  type IdentityKeyPair,
} from '../../instances/lib/identity-token.js';
import { plaintextProblem } from './lab.js';

export type PlatformRole = 'root' | 'instance';

export interface InstanceIdentity {
  id: string;
  ownerId: string;
  rootUrl: string;
}

export interface RoleConfig {
  role: PlatformRole;
  signing?: IdentityKeyPair | undefined;
  appSigning?: IdentityKeyPair | undefined;
  appSigningPrevious?: readonly IdentityKeyPair[] | undefined;
  trusted?: ReadonlyMap<string, crypto.KeyObject> | undefined;
  instance?: InstanceIdentity | undefined;
}

export class RoleConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleConfigError';
  }
}

const ROLES: readonly PlatformRole[] = ['root', 'instance'];

export const pemOf = (value: string): string => {
  const trimmed = value.trim();
  return trimmed.includes('-----BEGIN') ? trimmed.replace(/\\n/g, '\n') : Buffer.from(trimmed, 'base64').toString('utf8');
};

export const pemList = (value: string): string[] =>
  pemOf(value).split(/(?=-----BEGIN PUBLIC KEY-----)/).map((pem) => pem.trim()).filter(Boolean);

const privatePemList = (value: string): string[] =>
  pemOf(value).split(/(?=-----BEGIN (?:RSA )?PRIVATE KEY-----)/).map((pem) => pem.trim()).filter(Boolean);

function signingKeys(env: Readonly<Record<string, string | undefined>>): IdentityKeyPair {
  if (env.ROOT_IDENTITY_KEY?.trim()) return identityKeysFrom(pemOf(env.ROOT_IDENTITY_KEY));
  throw new RoleConfigError('ROOT_IDENTITY_KEY is not set. Run `npm run keys -w apps/backend -- --write-env` to generate it.');
}

function appSigningKey(env: Readonly<Record<string, string | undefined>>): IdentityKeyPair {
  if (!env.ROOT_APP_SIGNING_KEY?.trim()) {
    throw new RoleConfigError('ROOT_APP_SIGNING_KEY is not set. Run `npm run keys -w apps/backend -- --write-env` to generate it.');
  }
  try {
    return appSigningKeysFrom(pemOf(env.ROOT_APP_SIGNING_KEY));
  } catch (err) {
    throw new RoleConfigError(`ROOT_APP_SIGNING_KEY holds no RSA private key Koala can read: ${(err as Error).message}`);
  }
}

function previousAppSigningKeys(env: Readonly<Record<string, string | undefined>>): readonly IdentityKeyPair[] | undefined {
  if (!env.ROOT_APP_SIGNING_PREVIOUS?.trim()) return undefined;
  try {
    return privatePemList(env.ROOT_APP_SIGNING_PREVIOUS).map((pem) => appSigningKeysFrom(pem));
  } catch (err) {
    throw new RoleConfigError(`ROOT_APP_SIGNING_PREVIOUS holds no RSA private key Koala can read: ${(err as Error).message}`);
  }
}

function rootKeysFrom(value: string): ReadonlyMap<string, crypto.KeyObject> {
  try {
    return trustedKeys(pemList(value));
  } catch (err) {
    throw new RoleConfigError(`ROOT_PUBLIC_KEYS holds no public key Koala can read: ${(err as Error).message}`);
  }
}

export function roleNamed(env: Readonly<Record<string, string | undefined>>): PlatformRole {
  const given = env.ROLE?.trim();
  if (!given) throw new RoleConfigError(`ROLE is not set; it has to be one of ${ROLES.join(', ')}`);
  if (!(ROLES as readonly string[]).includes(given)) throw new RoleConfigError(`ROLE is "${env.ROLE}"; it has to be one of ${ROLES.join(', ')}`);
  return given as PlatformRole;
}

export function roleFromEnv(env: Readonly<Record<string, string | undefined>>): RoleConfig {
  const role = roleNamed(env);

  if (role === 'instance') {
    const missing = ['INSTANCE_ID', 'INSTANCE_OWNER_ID', 'ROOT_URL', 'ROOT_PUBLIC_KEYS'].filter((name) => !env[name]?.trim());
    if (missing.length > 0) throw new RoleConfigError(`an instance needs ${missing.join(', ')}`);
    const plaintext = plaintextProblem('ROOT_URL', env.ROOT_URL!.trim(), env);
    if (plaintext) throw new RoleConfigError(plaintext);
    return {
      role,
      trusted: rootKeysFrom(env.ROOT_PUBLIC_KEYS!),
      instance: { id: env.INSTANCE_ID!.trim(), ownerId: env.INSTANCE_OWNER_ID!.trim(), rootUrl: env.ROOT_URL!.trim().replace(/\/+$/, '') },
    };
  }

  const appSigningPrevious = previousAppSigningKeys(env);
  return {
    role,
    signing: signingKeys(env),
    appSigning: appSigningKey(env),
    ...(appSigningPrevious ? { appSigningPrevious } : {}),
  };
}

export const claimSettingsFrom = (config: RoleConfig): { role: PlatformRole; instanceOwnerId?: string | undefined } =>
  ({ role: config.role, ...(config.instance ? { instanceOwnerId: config.instance.ownerId } : {}) });

export const servesTenants = (config: RoleConfig): boolean => config.role === 'instance';
export const holdsAccounts = (config: RoleConfig): boolean => config.role === 'root';
export const signsInThroughRoot = (role: PlatformRole): boolean => role === 'instance';
