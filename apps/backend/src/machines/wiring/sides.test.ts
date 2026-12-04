import { describe, expect, it } from 'vitest';
import { roleFromEnv } from '../../platform/lib/platform-role.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { generateIdentityKey, identityKeysFrom, publicKeyPem } from '../../instances/lib/identity-token.js';
import { machineSides, type MachineSidesDeps } from './sides.js';

const instanceRole = () => roleFromEnv({
  ROLE: 'instance',
  INSTANCE_ID: 'inst-1',
  INSTANCE_OWNER_ID: 'bo',
  ROOT_URL: 'https://root.example.com',
  ROOT_PUBLIC_KEYS: publicKeyPem(identityKeysFrom(generateIdentityKey()).publicKey),
});

describe('an instance\'s machine side', () => {
  it('refuses to be wired without a token for root, saying why, rather than call root with an empty one', () => {
    const deps = {
      role: instanceRole(),
      db: {} as Database,
      io: { of: () => undefined, to: () => undefined },
      dataKey: 'key',
      publicUrl: 'https://bo.example.com',
      mesh: { createPreAuthKey: async () => ({ key: 'k' }), removeNode: async () => undefined },
      devices: {},
      projects: {},
      instances: () => undefined,
      dependencies: { whenAnswering: () => undefined },
    } as unknown as MachineSidesDeps;
    expect(() => machineSides(deps)).toThrow('an instance reaches its owner\'s machines through root with a token for root, and this instance was given none');
  });
});
