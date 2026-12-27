import { describe, it, expect } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { IdentityService } from './IdentityService.js';
import { generateIdentityKey, identityKeysFrom } from '../lib/identity-token.js';
import type { RoleConfig } from '../../platform/lib/platform-role.js';
import { signingInAtRoot } from '../testing/identity-service-behaviour.js';

const containing = (text: string): unknown => expect.stringContaining(text);

signingInAtRoot(async () => memoryDatabase());

const signing = identityKeysFrom(generateIdentityKey());
const rootRole: RoleConfig = { role: 'root', signing };
const rootDb = memoryDatabase();

describe('what root and an instance say about each other', () => {
  it('publishes the key root signs with, and none when it signs nothing', () => {
    expect(new IdentityService(rootRole, rootDb).publicKeys()).toEqual([{ kid: signing.kid, publicKey: containing('BEGIN PUBLIC KEY') }]);
    expect(new IdentityService({ role: 'instance' } as RoleConfig, rootDb).publicKeys()).toEqual([]);
  });

  it('hands an instance the addresses at root for removing an account and for the projects its person is on', () => {
    const instance = new IdentityService({ role: 'instance', instance: { id: 'inst-u1', ownerId: 'u1', rootUrl: 'https://app.example.com', rootPublicKeys: [] } } as unknown as RoleConfig, rootDb);
    expect(instance.rootPageUrl('remove-account')).toBe('https://app.example.com/#/remove-account');
    expect(instance.rootPageUrl('projects-on')).toBe('https://app.example.com/#/projects-on');
    expect(new IdentityService(rootRole, rootDb).rootPageUrl('remove-account')).toBeUndefined();
  });

  it('sends someone on a project to the Koala that holds it, to land on the project, and nobody else there', async () => {
    const db = memoryDatabase();
    const signIn = { jwk: { kty: 'OKP' as const, crv: 'Ed25519' as const, x: 'x', kid: 'k' }, since: '2026-12-01T00:00:00.000Z' };
    await db.instances.saveInstance({ id: 'inst-ann', ownerId: 'ann', url: 'https://ann.example.com', createdAt: 'x', updatedAt: 'x', signIn } as never);
    await db.accounts.saveInvite({ id: 'i1', codeHash: 'h1', createdBy: 'ann', createdAt: 'x', email: 'bo@example.com', project: { instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', role: 'collaborator' } });
    await db.accounts.joinByInvite('h1', 'bo', '2026-12-18T00:00:00.000Z');
    const identity = new IdentityService(rootRole, db);
    expect(await identity.goUrl({ id: 'bo', email: 'bo@example.com' }, 'p1')).toEqual({ url: 'https://ann.example.com/api/auth/oidc/start?next=%2Fprojects%2Fproject%2Fp1' });
    expect(await identity.goUrl({ id: 'cy', email: 'cy@example.com' }, 'p1')).toBeUndefined();
    await db.accounts.saveInvite({ id: 'i2', codeHash: 'h2', createdBy: 'ann', createdAt: 'x', email: 'bo@example.com', project: { instanceId: 'inst-ann', projectId: 'a/b?c#d e%f', name: 'Odd', role: 'collaborator' } });
    await db.accounts.joinByInvite('h2', 'bo', '2026-12-18T00:00:00.000Z');
    const landing = await identity.goUrl({ id: 'bo', email: 'bo@example.com' }, 'a/b?c#d e%f');
    expect(landing && 'url' in landing ? new URL(landing.url).searchParams.get('next') : landing).toBe('/projects/project/a%2Fb%3Fc%23d%20e%25f');
    expect(await identity.standingOf('inst-ann')).toEqual({ open: true, koalaAddress: 'https://ann.example.com' });
    await db.instances.saveReach({ id: 'inst-ann', ownerId: 'ann' }, { reachable: false, unreachableSince: '2026-12-18T09:00:00.000Z' });
    expect(await identity.standingOf('inst-ann')).toEqual({ open: false, koalaAddress: 'https://ann.example.com', offlineSince: '2026-12-18T09:00:00.000Z' });
    expect(await identity.standingOf('inst-gone')).toEqual({ open: false });
  });

  it('sends nobody on where it holds no signing key', async () => {
    expect(await new IdentityService({ role: 'instance' } as RoleConfig, rootDb).goUrl({ id: 'u1', email: 'e' })).toBeUndefined();
  });
});
